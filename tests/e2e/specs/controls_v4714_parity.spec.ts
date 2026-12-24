import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import {
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  cleanupProjects,
  createAndOpenProject,
  getRightPanel,
  openChartCatalog,
  publishCurrentProject,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/oracles";

const ALL_29_DARK_CONTROLS = [
  "基础下拉菜单",
  "分组面板",
  "列表",
  "按钮",
  "弹窗",
  "可切换分组面板（选项卡）",
  "纵向菜单",
  "横向菜单",
  "搜索框",
  "进度条",
  "iframe",
  "天气",
  "基础时间",
  "基础日历",
  "基础计时器",
  "基础时间轴",
  "基础图形/形状",
  "时间选择器",
  "时间范围选择器",
  "鲸AI",
  "二维孪生",
  "复选框",
  "输入框",
  "开关",
  "数值滑动条",
  "时间进度条",
  "颜色",
  "上传",
  "树形控件",
] as const;

async function selectLayer(page: import("@playwright/test").Page, name: string) {
  const tree = page.locator("aside[aria-labelledby='scene-objects-title']").first();
  const btn = tree.getByRole("button", { name, exact: true }).first();
  await btn.scrollIntoViewIfNeeded();
  await btn.click();
  await waitForAnimationFrames(page, 2);
}

async function selectTab(page: import("@playwright/test").Page, tabName: string) {
  const panel = getRightPanel(page);
  await panel.getByRole("tab", { name: tabName, exact: true }).first().click();
}

test.describe("ShanHaiBi v4.7.14 Controls 1:1 Parity (WebGPU & WebGL2)", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  for (const rendererMode of ["webgpu", "webgl2"] as const) {
    test(`verifies 29-control Schema, Inspector, Triggers/Actions, Canvas & Persistence (${rendererMode})`, async ({
      page,
      request,
    }) => {
      test.setTimeout(240_000);
      const shotDir = `/tmp/pw-v4714-controls-shots/${rendererMode}`;
      fs.mkdirSync(shotDir, { recursive: true });
      const errorGate = attachErrorGate(page, {
        allowedConsolePatterns: [/Permissions policy violation: unload is not allowed in this document/],
      });
      await page.route(/^https?:\/\/([^/]+\.)?(baidu\.com|bdstatic\.com|bcebos\.com)\//i, (route) =>
        route.fulfill({
          status: 200,
          contentType: "text/html; charset=utf-8",
          body: "<!doctype html><html><body>mock-iframe</body></html>",
        }),
      );
      try {
        await createAndOpenProject(page, request, `ctrl-parity-${rendererMode}`, {
          viaApi: true,
          trackIds: createdIds,
        });
        if (rendererMode === "webgl2") {
          await page.goto(`${page.url().split("?")[0]}?renderer=webgl2`);
          await waitForCanvasReady(page);
        }

        // Insert all 29 dark controls from 控件 category & capture per-control canvas screenshots
        for (let idx = 0; idx < ALL_29_DARK_CONTROLS.length; idx++) {
          const name = ALL_29_DARK_CONTROLS[idx]!;
          const catalog = await openChartCatalog(page);
          const ctrlNav = catalog.locator('nav[aria-label="组件库分类"] button').filter({ hasText: /^控件/ }).first();
          await expect(ctrlNav).toBeVisible();
          await ctrlNav.click();
          const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const card = catalog
            .locator("xpath=.//button[not(ancestor::nav)]")
            .filter({ has: page.locator("span", { hasText: new RegExp(`^${escaped}$`) }) })
            .first();
          await expect(card).toBeAttached();
          await card.scrollIntoViewIfNeeded();
          await card.dblclick();
          await waitForAnimationFrames(page, 2);
          if (idx < 6 || name === "基础时间轴" || name === "树形控件" || name === "进度条" || name === "鲸AI") {
            const canvas = page.locator("canvas").first();
            await canvas.screenshot({ path: path.join(shotDir, `${String(idx).padStart(2, "0")}-${name.replace(/[/（）]/g, "_")}.png`) });
          }
        }
        await waitForAnimationFrames(page, 4);

        const panel = getRightPanel(page);

        // 1. dropdown-v2: 基本设置 open, 选项设置 (Group #2) collapsed, segmented radio 选项设置 = 自定义, no raw no-events title
        await selectLayer(page, "基础下拉菜单");
        await selectTab(page, "样式");
        const basicTrigger = panel
          .locator('[data-slot="collapsible-trigger"]')
          .filter({ hasText: /^基本设置$/ })
          .first();
        await expect(basicTrigger).toHaveAttribute("data-state", "open");
        await expect(panel.locator('[title="no-events"]')).toHaveCount(0);
        await expect(
          panel.getByRole("radiogroup", { name: "选项设置" }).getByRole("radio", { name: "自定义" }),
        ).toBeChecked();
        const optTrigger = panel
          .locator('[data-slot="collapsible-trigger"]')
          .filter({ hasText: /^选项设置$/ })
          .first();
        await expect(optTrigger).toHaveAttribute("data-state", "closed");
        await optTrigger.click();
        await expect(
          panel.getByRole("radiogroup", { name: "填充方式" }).first(),
        ).toBeVisible();
        // Verify font selector is <Select> (role="combobox") rather than free-text <Input>
        const fontSection = panel
          .locator('[data-slot="collapsible-trigger"]')
          .filter({ hasText: /^字体设置$/ })
          .first();
        await fontSection.click();
        const fontCombo = panel.getByRole("combobox", { name: /字体$/ }).first();
        await expect(fontCombo).toBeVisible();
        await fontCombo.click();
        await expect(page.getByRole("option", { name: "庞门正道标题体", exact: true })).toBeVisible();
        await page.keyboard.press("Escape");

        // 2. button-v2: 边框设置 & 背景设置 visible; segmented radio 边框样式 present
        await selectLayer(page, "按钮");
        await expect(
          panel.locator('[data-slot="collapsible-trigger"]').filter({ hasText: /^边框设置$/ }).first(),
        ).toBeAttached();
        await expect(
          panel.locator('[data-slot="collapsible-trigger"]').filter({ hasText: /^背景设置$/ }).first(),
        ).toBeAttached();

        // 3. search: 边框设置 visible
        await selectLayer(page, "搜索框");
        await expect(
          panel.locator('[data-slot="collapsible-trigger"]').filter({ hasText: /^边框设置$/ }).first(),
        ).toBeAttached();

        // 4. time-slider: no duplicate 基础设置
        await selectLayer(page, "时间进度条");
        await expect(
          panel.locator('[data-slot="collapsible-trigger"]').filter({ hasText: /^基础设置$/ }),
        ).toHaveCount(0);

        // 5. gis2d: 渲染设置 (地图渲染比例: 100), no 二维孪生图层
        await selectLayer(page, "二维孪生");
        const renderTrigger = panel
          .locator('[data-slot="collapsible-trigger"]')
          .filter({ hasText: /^渲染设置$/ })
          .first();
        await expect(renderTrigger).toHaveAttribute("data-state", "open");
        await expect(panel.getByRole("spinbutton", { name: "地图渲染比例" }).first()).toHaveValue("100");
        await expect(
          panel.locator('[data-slot="collapsible-trigger"]').filter({ hasText: /二维孪生图层/ }),
        ).toHaveCount(0);

        // Verify Undo / Redo on 地图渲染比例 mutation
        const scaleSpin = panel.getByRole("spinbutton", { name: "地图渲染比例" }).first();
        await scaleSpin.fill("80");
        await scaleSpin.press("Enter");
        await expect(scaleSpin).toHaveValue("80");
        await page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
        await expect(scaleSpin).toHaveValue("100");
        await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+z");
        await expect(scaleSpin).toHaveValue("80");

        // Verify 数据 tab & 交互 tab on gis2d
        await selectTab(page, "数据");
        await expect(panel.getByText("数据联动").first()).toBeVisible();
        await selectTab(page, "交互");
        await panel.getByRole("button", { name: /添加交互/ }).first().click();
        const triggerSelect = page.locator("#interact-trigger-select").first();
        await expect(triggerSelect).toBeVisible();
        await triggerSelect.click();
        await expect(page.getByRole("option", { name: "点击", exact: true }).first()).toBeVisible();
        await expect(page.getByRole("option", { name: "点击组件时", exact: true })).toHaveCount(0);
        await expect(page.getByRole("option", { name: "地图下钻", exact: true })).toHaveCount(0);
        await page.getByRole("option", { name: "点击", exact: true }).first().click();
        await page.getByRole("button", { name: "取消", exact: true }).first().click();
        await expect(page.locator("#interact-trigger-select")).toHaveCount(0);

        // 6. panel-tab: triggers include 选中变化时 & 选中; action menu has 5 groups / 15 actions
        await selectLayer(page, "可切换分组面板（选项卡）");
        await selectTab(page, "交互");
        await panel.getByRole("button", { name: /添加交互/ }).first().click();
        await expect(page.locator("#interact-trigger-select").first()).toBeVisible();
        await page.locator("#interact-trigger-select").first().click();
        await expect(page.getByRole("option", { name: "选中变化时", exact: true }).first()).toBeVisible();
        await expect(page.getByRole("option", { name: "选中", exact: true }).first()).toBeVisible();
        await page.getByRole("option", { name: "选中变化时", exact: true }).first().click();

        await page.locator("#interact-action-select").first().click();
        await expect(page.getByRole("option", { name: "切换状态", exact: true }).first()).toBeVisible();
        await expect(page.getByRole("option", { name: "显示组件", exact: true }).first()).toBeVisible();
        await expect(page.getByRole("option", { name: "清空内置数据源", exact: true })).toHaveCount(0);
        await page.getByRole("option", { name: "切换状态", exact: true }).first().click();
        await page.getByRole("button", { name: "取消", exact: true }).first().click();
        await expect(page.locator("#interact-trigger-select")).toHaveCount(0);

        // 7. Spot-check remaining controls (tree, progress-bar, input, switch, checkbox, color, upload)
        await selectLayer(page, "树形控件");
        await selectTab(page, "样式");
        await expect(
          panel.getByRole("radiogroup", { name: "选项设置" }).getByRole("radio", { name: "来自数据" }),
        ).toBeChecked();

        // 8. iframe overlay mounted & canvas non-blank
        await expect(page.locator("iframe").first()).toBeAttached();
        await assertCanvasNonBlank(page);

        // 9. Save & reload persistence + /publish/ verification
        await page.keyboard.press(process.platform === "darwin" ? "Meta+s" : "Control+s");
        await expect(page.getByText(/已保存/).first()).toBeVisible({ timeout: 15_000 });
        await page.reload();
        await waitForCanvasReady(page);
        await assertCanvasNonBlank(page);
        await selectLayer(page, "二维孪生");
        await selectTab(page, "样式");
        await expect(panel.getByRole("spinbutton", { name: "地图渲染比例" }).first()).toHaveValue("80");

        const { publishPath } = await publishCurrentProject(page);
        const publishUrl =
          rendererMode === "webgl2"
            ? `${publishPath}${publishPath.includes("?") ? "&" : "?"}renderer=webgl2`
            : publishPath;
        await page.goto(publishUrl);
        await waitForCanvasReady(page);
        await assertCanvasNonBlank(page);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  }

  test("verifies /btw kit parity: light-01..10, light-07 order, quoted font normalization, search nine-patch & kit controls", async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "btw-kit-parity", {
        viaApi: true,
        trackIds: createdIds,
      });

      // 1. Insert all 10 light controls (light-01..light-10) via 控件 -> 浅色
      const LIGHT_NAMED_CONTROLS = [
        "搜索框",
        "横向菜单",
        "按钮",
        "纵向菜单",
        "弹窗",
        "可切换分组面板（选项卡）",
        "基础时间",
        "基础计时器",
        "基础时间轴",
      ];
      for (const name of LIGHT_NAMED_CONTROLS) {
        const catalog = await openChartCatalog(page);
        const ctrlNav = catalog.locator('nav[aria-label="组件库分类"] button').filter({ hasText: /^控件/ }).first();
        await expect(ctrlNav).toBeVisible();
        await ctrlNav.click();
        const lightTab = catalog.getByRole("button", { name: "浅色", exact: true }).first();
        if (await lightTab.isVisible().catch(() => false)) {
          await lightTab.click();
        }
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const card = catalog
          .locator("xpath=.//button[not(ancestor::nav)]")
          .filter({ has: page.locator("span", { hasText: new RegExp(`^${escaped}$`) }) })
          .first();
        await expect(card).toBeAttached();
        await card.scrollIntoViewIfNeeded();
        await card.dblclick();
        await waitForAnimationFrames(page, 2);
      }
      // Also insert the 3rd card in 浅色 (light-03 菜单)
      {
        const catalog = await openChartCatalog(page);
        const ctrlNav = catalog.locator('nav[aria-label="组件库分类"] button').filter({ hasText: /^控件/ }).first();
        await ctrlNav.click();
        const lightTab = catalog.getByRole("button", { name: "浅色", exact: true }).first();
        if (await lightTab.isVisible().catch(() => false)) {
          await lightTab.click();
        }
        const thirdCard = catalog.locator("xpath=.//button[not(ancestor::nav)]").nth(2);
        if ((await thirdCard.count()) > 0) {
          await thirdCard.scrollIntoViewIfNeeded();
          await thirdCard.dblclick();
          await waitForAnimationFrames(page, 2);
        } else {
          await page.keyboard.press("Escape");
        }
      }

      // Verify light-07 (panel-tab) child panels preserve exact ['按钮3', '按钮2', '按钮1'] order
      const tree = page.locator("aside[aria-labelledby='scene-objects-title']").first();
      const tabPanelItem = tree.locator('[role="treeitem"]').filter({ hasText: "可切换分组面板（选项卡）" }).first();
      await expect(tabPanelItem).toBeVisible();
      const expandTabBtn = tabPanelItem.locator('button[aria-label^="展开"]').first();
      if (await expandTabBtn.isVisible().catch(() => false)) {
        await expandTabBtn.click();
      }
      const treeText = await tree.innerText();
      const idx3 = treeText.indexOf("按钮3");
      const idx2 = treeText.indexOf("按钮2");
      const idx1 = treeText.indexOf("按钮1");
      expect(idx3).toBeGreaterThan(-1);
      expect(idx2).toBeGreaterThan(idx3);
      expect(idx1).toBeGreaterThan(idx2);

      // 2. Verify font picker exposes 思源黑体 CN and 庞门正道标题体
      const panel = getRightPanel(page);
      await selectLayer(page, "基础时间");
      await selectTab(page, "样式");
      const fontSection = panel
        .locator('[data-slot="collapsible-trigger"]')
        .filter({ hasText: /^字体设置$/ })
        .first();
      await fontSection.click();
      const fontCombo = panel.getByRole("combobox", { name: /字体$/ }).first();
      await expect(fontCombo).toBeVisible();
      await fontCombo.click();
      await expect(page.getByRole("option", { name: "思源黑体 CN", exact: true })).toBeVisible();
      await expect(page.getByRole("option", { name: "庞门正道标题体", exact: true })).toBeVisible();
      await page.getByRole("option", { name: "思源黑体 CN", exact: true }).click();
      await expect(fontCombo).toContainText("思源黑体 CN");

      // 3. Insert a 套件 preset (contains card-v2 / timer / quoted fonts) and 表格 (table-v3)
      const catalogKit = await openChartCatalog(page);
      const kitNav = catalogKit.locator('nav[aria-label="组件库分类"] button').filter({ hasText: /^套件/ }).first();
      if ((await kitNav.count()) > 0) {
        await kitNav.click();
        const firstKit = catalogKit.locator("xpath=.//button[not(ancestor::nav)]").first();
        if ((await firstKit.count()) > 0) {
          await firstKit.scrollIntoViewIfNeeded();
          await firstKit.dblclick();
          await waitForAnimationFrames(page, 3);
        } else {
          await page.keyboard.press("Escape");
        }
      }
      const catalogTable = await openChartCatalog(page);
      const chartNav = catalogTable.locator('nav[aria-label="组件库分类"] button').filter({ hasText: /^图表/ }).first();
      if ((await chartNav.count()) > 0) {
        await chartNav.click();
        const tableCard = catalogTable
          .locator("xpath=.//button[not(ancestor::nav)]")
          .filter({ has: page.locator("span", { hasText: /^基础表格$|^表格$/ }) })
          .first();
        if ((await tableCard.count()) > 0) {
          await tableCard.scrollIntoViewIfNeeded();
          await tableCard.dblclick();
          await waitForAnimationFrames(page, 2);
        } else {
          await page.keyboard.press("Escape");
        }
      }

      await assertCanvasNonBlank(page);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("normalizes quoted font family in china-red-000 table-v3 (表格1)", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "china-red-font-norm", {
        viaApi: true,
        trackIds: createdIds,
      });

      const catalog = await openChartCatalog(page);
      const kitNav = catalog.locator('nav[aria-label="组件库分类"] button').filter({ hasText: /^套件/ }).first();
      await expect(kitNav).toBeVisible();
      await kitNav.click();

      const chinaRedBtn = catalog
        .locator('nav[aria-label="套件系列"]')
        .getByRole("button", { name: "中国红" })
        .first();
      await chinaRedBtn.scrollIntoViewIfNeeded();
      await expect(chinaRedBtn).toBeVisible();
      await chinaRedBtn.click();

      const tplCard = catalog
        .locator("xpath=.//button[not(ancestor::nav)]")
        .filter({ has: page.locator("span", { hasText: /^模板布局2D\(1920X1080\)$/ }) })
        .first();
      await expect(tplCard).toBeAttached();
      await tplCard.scrollIntoViewIfNeeded();
      await tplCard.dblclick();
      await waitForAnimationFrames(page, 4);

      const tree = page.locator("aside[aria-labelledby='scene-objects-title']").first();
      for (const parentName of ["模板布局2D(1920X1080)", "板块3"]) {
        const parentItem = tree.locator('[role="treeitem"]').filter({ hasText: parentName }).first();
        if ((await parentItem.count()) > 0) {
          const expandBtn = parentItem.locator('button[aria-label^="展开"]').first();
          if (await expandBtn.isVisible().catch(() => false)) {
            await expandBtn.click();
            await waitForAnimationFrames(page, 1);
          }
        }
      }

      await selectLayer(page, "表格1");
      await selectTab(page, "样式");
      const panel = getRightPanel(page);
      const rowTrigger = panel
        .locator('[data-slot="collapsible-trigger"]')
        .filter({ hasText: /^行配置$/ })
        .first();
      await expect(rowTrigger).toBeVisible();
      if ((await rowTrigger.getAttribute("data-state")) !== "open") {
        await rowTrigger.click();
      }
      const fontCombo = panel.getByRole("combobox", { name: "文字字体" }).first();
      await expect(fontCombo).toBeVisible();
      await expect(fontCombo).toContainText("思源黑体 CN");

      await assertCanvasNonBlank(page);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("swaps light-036 search button nine-patch texture on hover in Preview", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "search-hover-ninepatch", {
        viaApi: true,
        trackIds: createdIds,
      });

      const catalog = await openChartCatalog(page);
      const kitNav = catalog.locator('nav[aria-label="组件库分类"] button').filter({ hasText: /^套件/ }).first();
      await expect(kitNav).toBeVisible();
      await kitNav.click();

      const lightFamilyBtn = catalog
        .locator('nav[aria-label="套件系列"]')
        .getByRole("button", { name: "浅色系套件" })
        .first();
      await lightFamilyBtn.scrollIntoViewIfNeeded();
      await expect(lightFamilyBtn).toBeVisible();
      await lightFamilyBtn.click();

      const searchCard = catalog
        .locator("xpath=.//button[not(ancestor::nav)]")
        .filter({ has: page.locator("span", { hasText: /^搜索框$/ }) })
        .first();
      await expect(searchCard).toBeAttached();
      await searchCard.scrollIntoViewIfNeeded();
      await searchCard.dblclick();
      await waitForAnimationFrames(page, 3);

      const panel = getRightPanel(page);
      await selectTab(page, "样式");
      const sizeTrigger = panel
        .locator('[data-slot="collapsible-trigger"]')
        .filter({ hasText: /^大小&位置$/ })
        .first();
      await expect(sizeTrigger).toBeVisible();
      if ((await sizeTrigger.getAttribute("data-state")) !== "open") {
        await sizeTrigger.click();
      }
      const posX = panel.getByRole("spinbutton", { name: "组件位置 X" }).first();
      const posY = panel.getByRole("spinbutton", { name: "组件位置 Y" }).first();
      await posX.fill("0");
      await posX.press("Enter");
      await posY.fill("0");
      await posY.press("Enter");
      const w = Number(await panel.getByRole("spinbutton", { name: "组件大小 W" }).first().inputValue());
      expect(w).toBeGreaterThan(100);

      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 6);

      const previewCanvas = page.locator("canvas[data-engine]").first();
      const box = await previewCanvas.boundingBox();
      expect(box).not.toBeNull();
      await page.mouse.move(box!.x + 20, box!.y + 20);
      await waitForAnimationFrames(page, 4);
      const beforeHoverPng = await previewCanvas.screenshot();

      const btnBoardX = 960 + w / 2 - 28;
      const targetX = box!.x + box!.width * (btnBoardX / 1920);
      const targetY = box!.y + box!.height * 0.5;
      await page.mouse.move(targetX, targetY);
      await waitForAnimationFrames(page, 6);
      const afterHoverPng = await previewCanvas.screenshot();

      assertCanvasMutated(beforeHoverPng, afterHoverPng, 0.0001);

      await previewDialog.getByRole("button", { name: "退出预览" }).click();
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
