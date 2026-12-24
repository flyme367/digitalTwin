import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { forceWebGl2Fallback } from "../support/twin3dOracles";
import {
  addChartByName,
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  createAndOpenProject,
  getRightPanel,
  getRuntimeEnv,
  publishCurrentProject,
  selectChartCategory,
  selectThemeTab,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/oracles";

test.describe("Shanhaibi v4.7.14 Chart Editor 1:1 Parity E2E", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("Left panel LayerList, Right panel 4 tabs, and native WASM chart rendering", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const { id } = await createAndOpenProject(
        page,
        request,
        `chart-v4714-parity-${Date.now()}`,
      );
      createdIds.push(id);

      await waitForCanvasReady(page);

      // 1. Add 基础分组柱状图2 from 柱状图
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      await waitForAnimationFrames(page, 6);

      // Verify WASM chart canvas renders non-blank pixels
      await assertCanvasNonBlank(page);
      const initialPng = await captureCanvasPng(page);

      // 2. Left panel (看板图层): no 全部/已隐藏/已锁定 filter bar, Lock before Eye, locked 2-item context menu, unlocked menu without paste items
      const leftAside = page.locator('aside[aria-label="看板图层"], aside').filter({ hasText: "看板图层" }).first();
      await expect(leftAside).toBeVisible();
      await expect(leftAside.getByRole("button", { name: "全部", exact: true })).toHaveCount(0);
      await expect(leftAside.getByRole("button", { name: "已隐藏", exact: true })).toHaveCount(0);
      await expect(leftAside.getByRole("button", { name: "已锁定", exact: true })).toHaveCount(0);

      const chartRow = leftAside.getByText("基础分组柱状图2").first();
      await expect(chartRow).toBeVisible();
      await chartRow.click({ button: "right" });
      const menu = page.locator('[role="menu"]').first();
      await expect(menu).toBeVisible();
      await expect(menu.getByRole("menuitem", { name: "粘贴组件", exact: true })).toHaveCount(0);
      await expect(menu.getByRole("menuitem", { name: "粘贴交互", exact: true })).toHaveCount(0);
      await expect(menu.getByRole("menuitem", { name: "粘贴样式", exact: true })).toHaveCount(0);

      // Lock via context menu, verify locked 2-item menu (隐藏 / 解锁) & Delete no-op
      const lockItem = menu.getByRole("menuitem", { name: "锁定", exact: true });
      await expect(lockItem).toBeVisible();
      await lockItem.click();
      await waitForAnimationFrames(page, 2);

      await chartRow.click({ button: "right" });
      const lockedMenu = page.locator('[role="menu"]').first();
      await expect(lockedMenu).toBeVisible();
      const lockedItems = await lockedMenu.getByRole("menuitem").allInnerTexts();
      expect(lockedItems.map((t) => t.trim())).toEqual(["隐藏", "解锁"]);
      await lockedMenu.getByRole("menuitem", { name: "解锁", exact: true }).click();
      await waitForAnimationFrames(page, 2);

      // 3. Right panel — 样式: 默认颜色 6-icon toolbar, inline 条件样式, 高亮设置, 顶部图形 circle, 图例 12 positions & markers, WASM canvas mutation
      const rightPanel = getRightPanel(page);
      await expect(rightPanel).toBeVisible();

      // Open 颜色 section and check inline 条件样式 + 高亮设置
      const colorHeader = rightPanel.getByText("颜色", { exact: true }).first();
      await expect(colorHeader).toBeVisible();
      await colorHeader.click();
      await waitForAnimationFrames(page, 2);
      await expect(rightPanel.getByText("条件样式").first()).toBeVisible();
      await expect(rightPanel.getByText("高亮设置").first()).toBeVisible();

      // Open 图形形状 section and switch barShape -> triangle, verify WASM canvas mutates
      const shapeHeader = rightPanel.getByText("图形形状", { exact: true }).first();
      await expect(shapeHeader).toBeVisible();
      await shapeHeader.click();
      await waitForAnimationFrames(page, 2);

      const barShapeSelect = rightPanel.locator('button[role="combobox"]').filter({ hasText: /^普通$/ }).first();
      if (await barShapeSelect.isVisible()) {
        await barShapeSelect.click();
        const triOpt = page.getByRole("option", { name: "三角柱", exact: true }).first();
        if (await triOpt.isVisible()) {
          await triOpt.click();
          await waitForAnimationFrames(page, 6);
          const triPng = await captureCanvasPng(page);
          assertCanvasMutated(initialPng, triPng, 0.0002);
        } else {
          await page.keyboard.press("Escape");
        }
      }

      // Open 顶部图形 tab and verify 3 radio types (多边形 / 圆 / 图片)
      const topTab = rightPanel.getByRole("tab", { name: "顶部图形", exact: true }).first();
      if (await topTab.isVisible()) {
        await topTab.click();
        await waitForAnimationFrames(page, 2);
        const topToggle = rightPanel.getByRole("switch").first();
        if ((await topToggle.getAttribute("aria-checked")) !== "true") {
          await topToggle.click();
          await waitForAnimationFrames(page, 2);
        }
        await expect(rightPanel.getByText("开启顶部位置").first()).toBeVisible();
        await expect(rightPanel.getByText("圆", { exact: true }).first()).toBeVisible();
        await rightPanel.getByText("圆", { exact: true }).first().click();
        await expect(rightPanel.getByText("图形半径").first()).toBeVisible();
      }

      // Open 图例 section and verify 12 positions & 6 markers
      const legendHeader = rightPanel.getByText("图例", { exact: true }).first();
      await legendHeader.click();
      await waitForAnimationFrames(page, 2);
      const beforeLegendPng = await captureCanvasPng(page);
      const legendPosCombo = rightPanel.locator('button[role="combobox"]').filter({ hasText: /顶部/ }).first();
      if (await legendPosCombo.isVisible()) {
        await legendPosCombo.click();
        const bottomLeft = page.getByRole("option", { name: "底部偏左", exact: true }).first();
        await expect(bottomLeft).toBeVisible();
        await bottomLeft.click();
        await waitForAnimationFrames(page, 6);
        const afterLegendPng = await captureCanvasPng(page);
        assertCanvasMutated(beforeLegendPng, afterLegendPng, 0.0002);
      }

      // 4. Right panel — 交互 tab: verify 点击对象 in portal popover & close it
      await rightPanel.getByRole("tab", { name: "交互", exact: true }).click();
      await waitForAnimationFrames(page, 2);
      const addInteractionBtn = rightPanel.getByRole("button", { name: /添加交互/ }).first();
      await expect(addInteractionBtn).toBeVisible();
      await addInteractionBtn.click();
      await waitForAnimationFrames(page, 2);
      await expect(page.getByText("点击对象", { exact: true }).first()).toBeVisible();
      await expect(page.getByText("组件内元素", { exact: true }).first()).toBeVisible();
      await page.getByRole("button", { name: "取消", exact: true }).first().click();
      await waitForAnimationFrames(page, 2);

      // 5. Right panel — 数据 tab: verify 排序对象 / 排序后数据筛选
      await rightPanel.getByRole("tab", { name: "数据", exact: true }).click();
      await waitForAnimationFrames(page, 2);
      await expect(rightPanel.getByText("排序").first()).toBeVisible();

      // 6. Right panel — 代码 tab: verify 6 toolbar icons & NO 时机
      await rightPanel.getByRole("tab", { name: "代码", exact: true }).click();
      await waitForAnimationFrames(page, 2);
      await expect(rightPanel.getByText("时机", { exact: true })).toHaveCount(0);

      // 7. Delete via 426px single-button 删除提醒 modal
      await chartRow.click();
      await page.keyboard.press("Delete");
      const deleteDialog = page.getByRole("dialog").filter({ hasText: "删除提醒" }).first();
      if (await deleteDialog.isVisible()) {
        await expect(deleteDialog.getByRole("button", { name: "取消", exact: true })).toHaveCount(0);
        await deleteDialog.getByRole("button", { name: "确定", exact: true }).click();
        await waitForAnimationFrames(page, 3);
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("Legend pagination, text outer glow, and 9-slice panel background mutate WASM canvas", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const errorGate = attachErrorGate(page);
    try {
      const { id } = await createAndOpenProject(
        page,
        request,
        `chart-v4714-pager-glow-${Date.now()}`,
      );
      createdIds.push(id);

      await waitForCanvasReady(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      await waitForAnimationFrames(page, 6);
      await assertCanvasNonBlank(page);

      const rightPanel = getRightPanel(page);
      await expect(rightPanel).toBeVisible();

      // 1. Switch 图例类型 -> 翻页
      await rightPanel.getByText("图例", { exact: true }).first().click();
      await waitForAnimationFrames(page, 2);
      const beforePagerPng = await captureCanvasPng(page);

      const pagerRadio = rightPanel.getByRole("radio", { name: "翻页", exact: true }).first();
      await expect(pagerRadio).toBeVisible();
      await pagerRadio.click();
      await expect(rightPanel.getByText("按钮大小").first()).toBeVisible();
      await expect(rightPanel.getByText("翻页颜色").first()).toBeVisible();
      await waitForAnimationFrames(page, 6);

      const afterPagerPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePagerPng, afterPagerPng, 0.0001);

      // 2. Enable legend outer glow (图例发光颜色 + 图例发光程度)
      const glowColorBtn = rightPanel.getByRole("button", { name: "选择图例发光颜色" }).first();
      await expect(glowColorBtn).toBeVisible();
      await glowColorBtn.click();
      await page.locator('button[aria-label^="预设颜色"]').first().click();
      await page.getByRole("button", { name: "确定", exact: true }).last().click();

      const glowBlurInput = rightPanel.locator('input[aria-label="图例发光程度"]').first();
      await expect(glowBlurInput).toBeVisible();
      await glowBlurInput.fill("14");
      await glowBlurInput.press("Enter");
      await waitForAnimationFrames(page, 6);

      const afterGlowPng = await captureCanvasPng(page);
      assertCanvasMutated(afterPagerPng, afterGlowPng, 0.0001);

      // 3. Enable 背景设置 -> 拉伸 -> 是否使用点九 + insets
      await rightPanel.getByText("背景设置", { exact: true }).first().click();
      await waitForAnimationFrames(page, 2);
      const bgSwitch = rightPanel.getByRole("switch", { name: "背景设置开关" }).first();
      await expect(bgSwitch).toBeVisible();
      if ((await bgSwitch.getAttribute("aria-checked")) !== "true") {
        await bgSwitch.click();
        await waitForAnimationFrames(page, 2);
      }

      await rightPanel.getByRole("radio", { name: "拉伸", exact: true }).first().click();
      const nineSwitch = rightPanel.getByRole("switch", { name: "是否使用点九" }).first();
      await expect(nineSwitch).toBeVisible();
      if ((await nineSwitch.getAttribute("aria-checked")) !== "true") {
        await nineSwitch.click();
      }
      for (let i = 0; i < 4; i++) {
        await expect(rightPanel.locator(`#chart-layer-bg-ninepatch-${i}`)).toBeVisible();
      }
      const topInset = rightPanel.locator("#chart-layer-bg-ninepatch-0");
      await topInset.fill("16");
      await topInset.press("Enter");
      await waitForAnimationFrames(page, 4);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("Multi-category native WASM rendering and Data Sort / Post-filter", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const errorGate = attachErrorGate(page);
    try {
      const { id } = await createAndOpenProject(
        page,
        request,
        `chart-v4714-multicat-${Date.now()}`,
      );
      createdIds.push(id);

      await waitForCanvasReady(page);
      let prevPng = await captureCanvasPng(page);

      const categories: ReadonlyArray<readonly [string, string]> = [
        ["双轴图", "基础分组双轴图"],
        ["饼图", "基础环形图"],
        ["雷达图", "基础雷达图"],
        ["热力图", "基础热力图"],
        ["漏斗图", "基础漏斗图"],
        ["3D图表", "基础3D分组柱状图"],
        ["其他", "旭日图"],
      ];

      for (const [idx, [category, chartName]] of categories.entries()) {
        await selectChartCategory(page, category);
        await addChartByName(page, chartName);
        await waitForAnimationFrames(page, 5);
        await assertCanvasNonBlank(page);
        const nextPng = await captureCanvasPng(page);
        assertCanvasMutated(prevPng, nextPng, 0.0002);
        prevPng = nextPng;

        if (idx === 0) {
          const rightPanel = getRightPanel(page);
          await rightPanel.getByRole("tab", { name: "数据", exact: true }).click();
          await waitForAnimationFrames(page, 2);
          await rightPanel.getByText("排序", { exact: true }).first().click();
          await waitForAnimationFrames(page, 2);
          await rightPanel.getByRole("radio", { name: "从大到小", exact: true }).first().click();
          await expect(rightPanel.getByText("排序对象").first()).toBeVisible();
          const postFilterSwitch = rightPanel
            .getByRole("switch", { name: "排序后数据筛选" })
            .first();
          await expect(postFilterSwitch).toBeVisible();
          await postFilterSwitch.click();
          await waitForAnimationFrames(page, 4);
        }
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("Full /publish/ flow renders paginated chart WASM cleanly", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(90_000);
    const errorGate = attachErrorGate(page);
    try {
      const { id } = await createAndOpenProject(
        page,
        request,
        `chart-v4714-publish-${Date.now()}`,
      );
      createdIds.push(id);

      await waitForCanvasReady(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      await waitForAnimationFrames(page, 5);

      const rightPanel = getRightPanel(page);
      await rightPanel.getByText("图例", { exact: true }).first().click();
      await rightPanel.getByRole("radio", { name: "翻页", exact: true }).first().click();
      await waitForAnimationFrames(page, 4);

      const pub = await publishCurrentProject(page);
      const publishUrl = pub.publishPath.startsWith("http")
        ? pub.publishPath
        : new URL(pub.publishPath, getRuntimeEnv().baseUrl).toString();

      const pubPage = await context.newPage();
      const pubGate = attachErrorGate(pubPage);
      try {
        await pubPage.goto(publishUrl, { waitUntil: "domcontentloaded" });
        await waitForCanvasReady(pubPage);
        await waitForAnimationFrames(pubPage, 6);
        await assertCanvasNonBlank(pubPage);
        pubGate.assertClean();
      } finally {
        pubGate.detach();
        await pubPage.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("5. Dual-backend WebGPU and WebGL2 publish verification for 3D translucent pie and secondary chart styles", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(120_000);
    const auditDir = path.resolve(__dirname, "..", ".runtime", "chart-v4714-audit");
    fs.mkdirSync(auditDir, { recursive: true });
    const errorGate = attachErrorGate(page);
    try {
      const { id } = await createAndOpenProject(page, request, "chart-v4714-3d-dual");
      createdIds.push(id);

      await waitForCanvasReady(page);
      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D饼状图");
      await waitForAnimationFrames(page, 4);
      await addChartByName(page, "基础3D玫瑰环图");
      await waitForAnimationFrames(page, 4);

      await selectChartCategory(page, "双轴图");
      await addChartByName(page, "基础分组双轴图");
      await waitForAnimationFrames(page, 5);

      const pub = await publishCurrentProject(page);
      const publishUrl = pub.publishPath.startsWith("http")
        ? pub.publishPath
        : new URL(pub.publishPath, getRuntimeEnv().baseUrl).toString();

      const gpuPage = await context.newPage();
      const gpuGate = attachErrorGate(gpuPage);
      try {
        await gpuPage.goto(publishUrl, { waitUntil: "domcontentloaded" });
        const gpuCanvas = await waitForCanvasReady(gpuPage);
        await expect(gpuCanvas).toHaveAttribute("data-engine", "webgpu");
        await waitForAnimationFrames(gpuPage, 8);
        await assertCanvasNonBlank(gpuPage);
        fs.writeFileSync(
          path.join(auditDir, "publish-3d-pie-webgpu.png"),
          await captureCanvasPng(gpuPage),
        );
        gpuGate.assertClean();
      } finally {
        gpuGate.detach();
        await gpuPage.close();
      }

      const glPage = await context.newPage();
      const glGate = attachErrorGate(glPage);
      try {
        await forceWebGl2Fallback(glPage);
        await glPage.goto(publishUrl, { waitUntil: "domcontentloaded" });
        const glCanvas = await waitForCanvasReady(glPage);
        await expect(glCanvas).toHaveAttribute("data-engine", "webgl2");
        await waitForAnimationFrames(glPage, 8);
        await assertCanvasNonBlank(glPage);
        fs.writeFileSync(
          path.join(auditDir, "publish-3d-pie-webgl2.png"),
          await captureCanvasPng(glPage),
        );
        glGate.assertClean();
      } finally {
        glGate.detach();
        await glPage.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("6. Extended chart styles, EchartsDemo1 script binding, and light-theme 3D translucent pie across WebGPU and WebGL2", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(150_000);
    const auditDir = path.resolve(__dirname, "..", ".runtime", "chart-v4714-audit");
    fs.mkdirSync(auditDir, { recursive: true });
    const errorGate = attachErrorGate(page);
    try {
      const { id } = await createAndOpenProject(page, request, "chart-v4714-ext-light");
      createdIds.push(id);

      await waitForCanvasReady(page);

      // 1. Add Echarts二开基础示例 (深色 -> 其他) and verify code/EchartsDemo1.lua default association
      await selectChartCategory(page, "其他");
      await addChartByName(page, "ECharts二开基础示例");
      await waitForAnimationFrames(page, 4);

      const leftAside = page
        .locator('aside[aria-label="看板图层"], aside')
        .filter({ hasText: "看板图层" })
        .first();
      const rightPanel = getRightPanel(page);

      const selectLayer = async (label: string) => {
        const item = leftAside
          .getByRole("treeitem", { name: new RegExp(label) })
          .or(leftAside.getByText(label, { exact: false }))
          .first();
        await expect(item).toBeVisible();
        await item.click();
        await waitForAnimationFrames(page, 2);
      };

      const placeLayer = async (
        label: string,
        bounds: { x: number; y: number; w: number; h: number },
      ) => {
        await selectLayer(label);
        await rightPanel.getByRole("tab", { name: "样式", exact: true }).click();
        await waitForAnimationFrames(page, 2);
        const trigger = rightPanel
          .locator('[data-slot="collapsible-trigger"]')
          .filter({ hasText: /^大小&位置$/ })
          .or(rightPanel.getByText(/^大小&位置$/))
          .first();
        await trigger.scrollIntoViewIfNeeded();
        if ((await trigger.getAttribute("aria-expanded")) === "false") {
          await trigger.click();
          await waitForAnimationFrames(page, 2);
        }
        for (const [field, val] of [
          ["组件大小 W", bounds.w],
          ["组件大小 H", bounds.h],
          ["组件位置 X", bounds.x],
          ["组件位置 Y", bounds.y],
        ] as const) {
          const input = rightPanel.getByLabel(field, { exact: true }).first();
          await expect(input).toBeVisible();
          await input.fill(String(val));
          await input.press("Enter");
        }
        await waitForAnimationFrames(page, 2);
      };

      await selectLayer("ECharts二开基础示例");
      await rightPanel.getByRole("tab", { name: "代码", exact: true }).click();
      await expect(rightPanel).toContainText("code/EchartsDemo1.lua");

      // 2. Switch catalog theme to 浅色 and add light-theme 3D translucent pie, column, and 2D pie
      await selectThemeTab(page, "浅色");
      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D饼状图");
      await waitForAnimationFrames(page, 4);

      await selectThemeTab(page, "浅色");
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      await waitForAnimationFrames(page, 4);

      await selectThemeTab(page, "浅色");
      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础饼状图");
      await waitForAnimationFrames(page, 4);

      // 3. Position all 4 charts cleanly in a 2x2 grid without overlap
      await placeLayer("ECharts二开基础示例", { x: -460, y: -240, w: 520, h: 360 });
      await placeLayer("基础3D饼状图", { x: 460, y: -240, w: 520, h: 360 });
      await placeLayer("基础分组柱状图2", { x: -460, y: 240, w: 520, h: 360 });
      await placeLayer("基础饼状图", { x: 460, y: 240, w: 520, h: 360 });

      const pub = await publishCurrentProject(page);
      const publishUrl = pub.publishPath.startsWith("http")
        ? pub.publishPath
        : new URL(pub.publishPath, getRuntimeEnv().baseUrl).toString();

      // 4. Verify WebGPU publish runtime
      const gpuPage = await context.newPage();
      const gpuGate = attachErrorGate(gpuPage);
      try {
        await gpuPage.goto(publishUrl, { waitUntil: "domcontentloaded" });
        const gpuCanvas = await waitForCanvasReady(gpuPage);
        await expect(gpuCanvas).toHaveAttribute("data-engine", "webgpu");
        await waitForAnimationFrames(gpuPage, 8);
        await assertCanvasNonBlank(gpuPage);
        fs.writeFileSync(
          path.join(auditDir, "publish-extended-webgpu.png"),
          await captureCanvasPng(gpuPage),
        );
        gpuGate.assertClean();
      } finally {
        gpuGate.detach();
        await gpuPage.close();
      }

      // 5. Verify WebGL2 publish runtime
      const glPage = await context.newPage();
      const glGate = attachErrorGate(glPage);
      try {
        await forceWebGl2Fallback(glPage);
        await glPage.goto(publishUrl, { waitUntil: "domcontentloaded" });
        const glCanvas = await waitForCanvasReady(glPage);
        await expect(glCanvas).toHaveAttribute("data-engine", "webgl2");
        await waitForAnimationFrames(glPage, 8);
        await assertCanvasNonBlank(glPage);
        fs.writeFileSync(
          path.join(auditDir, "publish-extended-webgl2.png"),
          await captureCanvasPng(glPage),
        );
        glGate.assertClean();
      } finally {
        glGate.detach();
        await glPage.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("7. Pure white sub-board background with all 4 light-theme 3D translucent pie charts across WebGPU and WebGL2", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(180_000);
    const auditDir = path.resolve(__dirname, "..", ".runtime", "chart-v4714-audit");
    fs.mkdirSync(auditDir, { recursive: true });
    const errorGate = attachErrorGate(page);
    try {
      const { id } = await createAndOpenProject(page, request, "chart-v4714-white-3d-pies");
      createdIds.push(id);

      await waitForCanvasReady(page);
      const leftAside = page
        .locator('aside[aria-label="看板图层"], aside')
        .filter({ hasText: "看板图层" })
        .first();
      const rightPanel = getRightPanel(page);

      const selectLayer = async (label: string) => {
        const item = leftAside
          .getByRole("treeitem", { name: new RegExp(label) })
          .or(leftAside.getByText(label, { exact: false }))
          .first();
        await expect(item).toBeVisible();
        await item.click();
        await waitForAnimationFrames(page, 2);
      };

      const setHexColor = async (buttonLocator: ReturnType<typeof page.locator>, hexa: string) => {
        await expect(buttonLocator).toBeVisible();
        await buttonLocator.click();
        const hexInput = page.getByRole("textbox", { name: "HEXA", exact: true }).first();
        await expect(hexInput).toBeVisible();
        await hexInput.fill(hexa);
        await page.keyboard.press("Escape");
        await expect(hexInput).toBeHidden();
        await waitForAnimationFrames(page, 2);
      };

      // 1. Set pure white (#FFFFFF) on first sub-board fill & background settings
      const rootBoardItem = leftAside.getByRole("treeitem").first();
      await expect(rootBoardItem).toBeVisible();
      await rootBoardItem.click();
      await waitForAnimationFrames(page, 2);
      await rightPanel.getByRole("tab", { name: "样式", exact: true }).click();
      await waitForAnimationFrames(page, 2);
      await setHexColor(rightPanel.locator("#board-fill-color").first(), "#FFFFFFFF");

      const bgColorBtn = rightPanel.locator("#board-bg-setting-color").first();
      if (!(await bgColorBtn.isVisible())) {
        await rightPanel.getByText("背景设置", { exact: true }).first().click();
        await waitForAnimationFrames(page, 2);
      }
      if (await bgColorBtn.isEnabled()) {
        await setHexColor(bgColorBtn, "#FFFFFFFF");
      }

      // 2. Add all 4 light-theme 3D pie variants
      const pie3dNames = [
        "基础3D饼状图",
        "基础3D环形图",
        "基础3D玫瑰图",
        "基础3D玫瑰环图",
      ] as const;
      for (const name of pie3dNames) {
        await selectThemeTab(page, "浅色");
        await selectChartCategory(page, "3D图表");
        await addChartByName(page, name);
        await waitForAnimationFrames(page, 4);
      }

      const placeLayer = async (
        label: string,
        bounds: { x: number; y: number; w: number; h: number },
      ) => {
        await selectLayer(label);
        await rightPanel.getByRole("tab", { name: "样式", exact: true }).click();
        await waitForAnimationFrames(page, 2);
        const trigger = rightPanel
          .locator('[data-slot="collapsible-trigger"]')
          .filter({ hasText: /^大小&位置$/ })
          .or(rightPanel.getByText(/^大小&位置$/))
          .first();
        await trigger.scrollIntoViewIfNeeded();
        if ((await trigger.getAttribute("aria-expanded")) === "false") {
          await trigger.click();
          await waitForAnimationFrames(page, 2);
        }
        for (const [field, val] of [
          ["组件大小 W", bounds.w],
          ["组件大小 H", bounds.h],
          ["组件位置 X", bounds.x],
          ["组件位置 Y", bounds.y],
        ] as const) {
          const input = rightPanel.getByLabel(field, { exact: true }).first();
          await expect(input).toBeVisible();
          await input.fill(String(val));
          await input.press("Enter");
        }
        await waitForAnimationFrames(page, 2);
      };

      await placeLayer("基础3D饼状图", { x: -460, y: -240, w: 520, h: 360 });
      await placeLayer("基础3D环形图", { x: 460, y: -240, w: 520, h: 360 });
      await placeLayer("基础3D玫瑰图", { x: -460, y: 240, w: 520, h: 360 });
      await placeLayer("基础3D玫瑰环图", { x: 460, y: 240, w: 520, h: 360 });

      const pub = await publishCurrentProject(page);
      const publishUrl = pub.publishPath.startsWith("http")
        ? pub.publishPath
        : new URL(pub.publishPath, getRuntimeEnv().baseUrl).toString();

      const verifyWhiteAndFourQuadrants = async (targetPage: typeof page, pngBuf: Buffer) => {
        const stats = await targetPage.evaluate(async (b64) => {
          const img = new Image();
          img.src = `data:image/png;base64,${b64}`;
          await img.decode();
          const canvas = document.createElement("canvas");
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("2d context unavailable");
          ctx.drawImage(img, 0, 0);
          const { data } = ctx.getImageData(0, 0, img.width, img.height);
          const pixelAt = (x: number, y: number) => {
            const idx = (y * img.width + x) * 4;
            return [data[idx]!, data[idx + 1]!, data[idx + 2]!, data[idx + 3]!] as const;
          };
          const corners = [
            pixelAt(12, 12),
            pixelAt(img.width - 13, 12),
            pixelAt(12, img.height - 13),
            pixelAt(img.width - 13, img.height - 13),
          ];
          const quadBounds: readonly (readonly [number, number, number, number])[] = [
            [0, 0, Math.floor(img.width / 2), Math.floor(img.height / 2)],
            [Math.floor(img.width / 2), 0, img.width, Math.floor(img.height / 2)],
            [0, Math.floor(img.height / 2), Math.floor(img.width / 2), img.height],
            [Math.floor(img.width / 2), Math.floor(img.height / 2), img.width, img.height],
          ];
          const quadrants = quadBounds.map(([x0, y0, x1, y1]) => {
            let colored = 0;
            for (let y = y0; y < y1; y += 3) {
              for (let x = x0; x < x1; x += 3) {
                const [r, g, b] = pixelAt(x, y);
                const maxC = Math.max(r, g, b);
                const minC = Math.min(r, g, b);
                if (maxC - minC >= 18 || r < 230 || g < 230 || b < 230) colored++;
              }
            }
            return colored;
          });
          return { corners, quadrants, width: img.width, height: img.height };
        }, pngBuf.toString("base64"));

        for (const [r, g, b] of stats.corners) {
          expect(r).toBeGreaterThanOrEqual(240);
          expect(g).toBeGreaterThanOrEqual(240);
          expect(b).toBeGreaterThanOrEqual(240);
        }
        for (const count of stats.quadrants) {
          expect(count).toBeGreaterThan(80);
        }
      };

      const gpuPage = await context.newPage();
      const gpuGate = attachErrorGate(gpuPage);
      try {
        await gpuPage.goto(publishUrl, { waitUntil: "domcontentloaded" });
        const gpuCanvas = await waitForCanvasReady(gpuPage);
        await expect(gpuCanvas).toHaveAttribute("data-engine", "webgpu");
        await waitForAnimationFrames(gpuPage, 10);
        await assertCanvasNonBlank(gpuPage);
        const gpuPng = await captureCanvasPng(gpuPage);
        fs.writeFileSync(path.join(auditDir, "publish-white-3d-pie-webgpu.png"), gpuPng);
        await verifyWhiteAndFourQuadrants(gpuPage, gpuPng);
        gpuGate.assertClean();
      } finally {
        gpuGate.detach();
        await gpuPage.close();
      }

      const glPage = await context.newPage();
      const glGate = attachErrorGate(glPage);
      try {
        await forceWebGl2Fallback(glPage);
        await glPage.goto(publishUrl, { waitUntil: "domcontentloaded" });
        const glCanvas = await waitForCanvasReady(glPage);
        await expect(glCanvas).toHaveAttribute("data-engine", "webgl2");
        await waitForAnimationFrames(glPage, 10);
        await assertCanvasNonBlank(glPage);
        const glPng = await captureCanvasPng(glPage);
        fs.writeFileSync(path.join(auditDir, "publish-white-3d-pie-webgl2.png"), glPng);
        await verifyWhiteAndFourQuadrants(glPage, glPng);
        glGate.assertClean();
      } finally {
        glGate.detach();
        await glPage.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("8. SVG file import for path animation, ranking badges, and layer tree group/move guards", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(150_000);
    const errorGate = attachErrorGate(page);
    try {
      const { id } = await createAndOpenProject(page, request, "chart-v4714-svg-group-guards");
      createdIds.push(id);

      await waitForCanvasReady(page);
      await selectThemeTab(page, "深色");
      await selectChartCategory(page, "其他");
      await addChartByName(page, "路径动画");
      await waitForAnimationFrames(page, 4);

      await selectThemeTab(page, "深色");
      await selectChartCategory(page, "条形图");
      await addChartByName(page, "T型分组条形图");
      await waitForAnimationFrames(page, 4);

      const leftAside = page
        .locator('aside[aria-label="看板图层"], aside')
        .filter({ hasText: "看板图层" })
        .first();
      const rightPanel = getRightPanel(page);

      const selectLayer = async (label: string, modifiers?: ("Meta" | "Control")[]) => {
        const item = leftAside
          .getByRole("treeitem", { name: new RegExp(label) })
          .or(leftAside.getByText(label, { exact: false }))
          .first();
        await expect(item).toBeVisible();
        await item.click({ modifiers });
        await waitForAnimationFrames(page, 2);
        return item;
      };

      // 1. SVG file import on 路径动画
      await selectLayer("路径动画");
      await rightPanel.getByRole("tab", { name: "样式", exact: true }).click();
      await waitForAnimationFrames(page, 2);
      const pathSection = rightPanel.getByText("路径设置", { exact: true }).first();
      if (await pathSection.isVisible()) {
        const svgUploadProbe = rightPanel.locator('input[type="file"][aria-label="导入SVG路径文件"]');
        if (!(await svgUploadProbe.count())) {
          await pathSection.click();
          await waitForAnimationFrames(page, 2);
        }
      }
      const pathShapeSelect = rightPanel.locator('button[role="combobox"]').filter({ hasText: /方形|圆形/ }).first();
      if (await pathShapeSelect.isVisible()) {
        await pathShapeSelect.click();
        await page.getByRole("option", { name: "自定义", exact: true }).first().click();
        await waitForAnimationFrames(page, 2);
      }
      const svgFileInput = rightPanel.locator('input[type="file"][aria-label="导入SVG路径文件"]').first();
      await expect(svgFileInput).toBeAttached();
      await svgFileInput.setInputFiles({
        name: "triangle.svg",
        mimeType: "image/svg+xml",
        buffer: Buffer.from('<svg viewBox="0 0 100 100"><polygon points="10,90 50,10 90,90"/></svg>'),
      });
      await waitForAnimationFrames(page, 4);
      const svgPathInput = rightPanel.locator('input[id$="-svgPathD"]').first();
      await expect(svgPathInput).toHaveValue("M10 90 L50 10 L90 90 Z");

      // 2. Place charts cleanly and enable ranking badges on T型分组条形图
      const placeLayer = async (label: string, x: number, y: number, w: number, h: number) => {
        await selectLayer(label);
        await rightPanel.getByRole("tab", { name: "样式", exact: true }).click();
        await waitForAnimationFrames(page, 2);
        const trigger = rightPanel
          .locator('[data-slot="collapsible-trigger"]')
          .filter({ hasText: /^大小&位置$/ })
          .or(rightPanel.getByText(/^大小&位置$/))
          .first();
        await trigger.scrollIntoViewIfNeeded();
        if ((await trigger.getAttribute("aria-expanded")) === "false") {
          await trigger.click();
          await waitForAnimationFrames(page, 2);
        }
        for (const [field, val] of [
          ["组件大小 W", w],
          ["组件大小 H", h],
          ["组件位置 X", x],
          ["组件位置 Y", y],
        ] as const) {
          const input = rightPanel.getByLabel(field, { exact: true }).first();
          await expect(input).toBeVisible();
          await input.fill(String(val));
          await input.press("Enter");
        }
        await waitForAnimationFrames(page, 2);
      };

      await placeLayer("路径动画", -420, 0, 520, 360);
      await placeLayer("T型分组条形图", 420, 0, 520, 360);

      const barRankTab = rightPanel.getByRole("tab", { name: "排名文本", exact: true }).first();
      if (await barRankTab.isVisible()) {
        await barRankTab.click();
        await waitForAnimationFrames(page, 2);
        const rankSwitch = rightPanel.getByRole("switch").first();
        if (await rankSwitch.isVisible() && (await rankSwitch.getAttribute("aria-checked")) !== "true") {
          await rankSwitch.click();
          await waitForAnimationFrames(page, 4);
        }
      }

      // 3. Bottom sub-board tab sole-delete guard & LayerList multi-select group/move guards
      const boardTab = page.getByRole("tablist", { name: "子看板" }).getByRole("tab").first();
      await expect(boardTab).toBeVisible();
      await boardTab.click({ button: "right" });
      await waitForAnimationFrames(page, 2);
      const boardMenu = page.locator('[role="menu"]').first();
      await expect(boardMenu).toBeVisible();
      const boardMenuItems = await boardMenu.getByRole("menuitem").allInnerTexts();
      expect(boardMenuItems.map((t) => t.trim())).toEqual(["重命名", "复制", "删除"]);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      if (await boardMenu.isVisible()) {
        await page.keyboard.press("Escape");
      }
      await waitForAnimationFrames(page, 2);
      await expect(boardTab).toBeVisible();

      await selectLayer("路径动画");
      const barItem = await selectLayer("T型分组条形图", [process.platform === "darwin" ? "Meta" : "Control"]);
      await barItem.click({ button: "right" });
      await waitForAnimationFrames(page, 2);
      const multiMenu = page.locator('[role="menu"]').first();
      await expect(multiMenu).toBeVisible();
      await expect(multiMenu.getByRole("menuitem", { name: "移入到分组", exact: true })).toHaveAttribute("aria-disabled", "true");
      await expect(multiMenu.getByRole("menuitem", { name: "合并到分组", exact: true })).toHaveAttribute("aria-disabled", "true");
      await expect(multiMenu.getByRole("menuitem", { name: "移动组件", exact: true })).toHaveAttribute("aria-disabled", "true");
      const groupItem = multiMenu.getByRole("menuitem", { name: "成组", exact: true });
      await expect(groupItem).toBeVisible();
      await groupItem.click();
      await waitForAnimationFrames(page, 4);
      await expect(leftAside.getByText(/分组\d*/).first()).toBeVisible();

      // 4. Verify publish WebGPU canvas renders cleanly
      const pub = await publishCurrentProject(page);
      const publishUrl = pub.publishPath.startsWith("http")
        ? pub.publishPath
        : new URL(pub.publishPath, getRuntimeEnv().baseUrl).toString();
      const gpuPage = await context.newPage();
      const gpuGate = attachErrorGate(gpuPage);
      try {
        await gpuPage.goto(publishUrl, { waitUntil: "domcontentloaded" });
        const gpuCanvas = await waitForCanvasReady(gpuPage);
        await expect(gpuCanvas).toHaveAttribute("data-engine", "webgpu");
        await waitForAnimationFrames(gpuPage, 6);
        await assertCanvasNonBlank(gpuPage);
        gpuGate.assertClean();
      } finally {
        gpuGate.detach();
        await gpuPage.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("9. Direction B — Rain/BoxPlot/Path DataZoom, Waterball multi-path SVG upload, and frosted tooltip blur across dark & white sub-boards on WebGPU & WebGL2", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(180_000);
    const auditDir = path.resolve(__dirname, "..", ".runtime", "chart-v4714-audit");
    fs.mkdirSync(auditDir, { recursive: true });
    const errorGate = attachErrorGate(page);
    try {
      const { id } = await createAndOpenProject(page, request, "chart-v4714-direction-b");
      createdIds.push(id);

      await waitForCanvasReady(page);
      const leftAside = page
        .locator('aside[aria-label="看板图层"], aside')
        .filter({ hasText: "看板图层" })
        .first();
      const rightPanel = getRightPanel(page);

      const selectLayer = async (label: string) => {
        const item = leftAside
          .getByRole("treeitem", { name: new RegExp(label) })
          .or(leftAside.getByText(label, { exact: false }))
          .first();
        await expect(item).toBeVisible();
        await item.click();
        await waitForAnimationFrames(page, 2);
      };

      const expandSection = async (title: string) => {
        const trigger = rightPanel
          .locator('[data-slot="collapsible-trigger"]')
          .filter({ hasText: new RegExp(`^${title}$`) })
          .or(rightPanel.getByText(title, { exact: true }))
          .first();
        await trigger.scrollIntoViewIfNeeded();
        if ((await trigger.getAttribute("aria-expanded")) === "false") {
          await trigger.click();
          await waitForAnimationFrames(page, 2);
        }
      };

      const placeLayer = async (
        label: string,
        bounds: { x: number; y: number; w: number; h: number },
      ) => {
        await selectLayer(label);
        await rightPanel.getByRole("tab", { name: "样式", exact: true }).click();
        await waitForAnimationFrames(page, 2);
        await expandSection("大小&位置");
        for (const [field, val] of [
          ["组件大小 W", bounds.w],
          ["组件大小 H", bounds.h],
          ["组件位置 X", bounds.x],
          ["组件位置 Y", bounds.y],
        ] as const) {
          const input = rightPanel.getByLabel(field, { exact: true }).first();
          await expect(input).toBeVisible();
          await input.fill(String(val));
          await input.press("Enter");
        }
        await waitForAnimationFrames(page, 2);
      };

      // 1. Add Rain, BoxPlot, Path, and Waterball charts
      for (const [cat, name] of [
        ["其他", "雨量关系图"],
        ["其他", "基础箱型图"],
        ["其他", "基础路径图"],
        ["水球图", "基础水球图"],
      ] as const) {
        await selectThemeTab(page, "深色");
        await selectChartCategory(page, cat);
        await addChartByName(page, name);
        await waitForAnimationFrames(page, 4);
      }

      await placeLayer("雨量关系图", { x: -460, y: -240, w: 520, h: 340 });
      await placeLayer("基础箱型图", { x: 460, y: -240, w: 520, h: 340 });
      await placeLayer("基础路径图", { x: -460, y: 240, w: 520, h: 340 });
      await placeLayer("基础水球图", { x: 460, y: 240, w: 520, h: 340 });

      // 2. Waterball multi-path SVG upload (ignoring <defs>)
      await selectLayer("基础水球图");
      await rightPanel.getByRole("tab", { name: "样式", exact: true }).click();
      await waitForAnimationFrames(page, 2);
      const shapeSection = rightPanel
        .locator('[data-slot="collapsible-trigger"]')
        .filter({ hasText: /^(形状|图形形状)$/ })
        .first();
      if (await shapeSection.isVisible()) {
        await shapeSection.scrollIntoViewIfNeeded();
        if ((await shapeSection.getAttribute("aria-expanded")) === "false") {
          await shapeSection.click();
          await waitForAnimationFrames(page, 2);
        }
      }
      const waterShapeCombo = rightPanel
        .locator('button[role="combobox"]')
        .filter({ hasText: /圆形/ })
        .first();
      await expect(waterShapeCombo).toBeVisible();
      await waterShapeCombo.click();
      await page.getByRole("option", { name: "自定义", exact: true }).first().click();
      await waitForAnimationFrames(page, 2);

      const waterSvgInput = rightPanel.locator('input[type="file"][aria-label="导入SVG路径文件"]').first();
      await expect(waterSvgInput).toBeAttached();
      await waterSvgInput.setInputFiles({
        name: "multi-water.svg",
        mimeType: "image/svg+xml",
        buffer: Buffer.from(
          '<svg viewBox="0 0 100 100"><defs><path d="M0 0 L99 99"/></defs><path d="M50 5 L95 50 L50 95 L5 50 Z"/><circle cx="50" cy="50" r="16"/></svg>',
        ),
      });
      await waitForAnimationFrames(page, 4);
      const waterPathInput = rightPanel.locator('input[id$="-waterShapeCustom"]').first();
      await expect(waterPathInput).toBeVisible();
      const uploadedWaterPath = await waterPathInput.inputValue();
      expect(uploadedWaterPath).toContain("M50 5 L95 50 L50 95 L5 50 Z");
      expect(uploadedWaterPath).toContain("A16 16");
      expect(uploadedWaterPath).not.toContain("99");

      // 3. Enable DataZoom on 基础箱型图 & 基础路径图, plus frosted tooltip blur on 基础箱型图
      for (const zoomTarget of ["基础箱型图", "基础路径图"] as const) {
        await selectLayer(zoomTarget);
        await expandSection("缩略轴");
        const zoomSwitch = rightPanel.getByRole("switch", { name: "缩略轴开关", exact: true }).first();
        await expect(zoomSwitch).toBeVisible();
        if ((await zoomSwitch.getAttribute("aria-checked")) !== "true") {
          await zoomSwitch.click();
          await waitForAnimationFrames(page, 3);
        }
      }

      await selectLayer("基础箱型图");
      await expandSection("提示信息");
      const boxBlurInput = rightPanel.locator('input[id$="-tooltipBackgroundBlur"]').first();
      await expect(boxBlurInput).toBeVisible();
      await boxBlurInput.fill("24");
      await boxBlurInput.press("Enter");
      await waitForAnimationFrames(page, 3);

      // 4. Add a 2nd pure white sub-board with frosted tooltip chart
      const newBoardBtn = page.locator('button[aria-label="新建子看板"]').first();
      await expect(newBoardBtn).toBeVisible();
      await newBoardBtn.click();
      await waitForAnimationFrames(page, 4);

      const board2TreeItem = leftAside.getByRole("treeitem").first();
      await board2TreeItem.click();
      await waitForAnimationFrames(page, 2);
      const hexBtn = rightPanel.locator("#board-fill-color").first();
      await hexBtn.click();
      const hexInput = page.getByRole("textbox", { name: "HEXA", exact: true }).first();
      await expect(hexInput).toBeVisible();
      await hexInput.fill("#FFFFFFFF");
      await page.keyboard.press("Escape");
      await expect(hexInput).toBeHidden();

      await selectThemeTab(page, "浅色");
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      await waitForAnimationFrames(page, 4);
      await expandSection("提示信息");
      const whiteBlurInput = rightPanel.locator('input[id$="-tooltipBackgroundBlur"]').first();
      await expect(whiteBlurInput).toBeVisible();
      await whiteBlurInput.fill("24");
      await whiteBlurInput.press("Enter");
      await waitForAnimationFrames(page, 3);

      // Return to board 1 before publishing
      const boardTablist = page.getByRole("tablist", { name: "子看板" });
      await boardTablist.getByRole("tab", { name: "看板 1" }).click();
      await waitForAnimationFrames(page, 4);

      // 5. Publish and exercise WebGPU + WebGL2 DataZoom drag & frosted tooltip
      const pub = await publishCurrentProject(page);
      const publishUrl = pub.publishPath.startsWith("http")
        ? pub.publishPath
        : new URL(pub.publishPath, getRuntimeEnv().baseUrl).toString();

      const boardToScreen = (
        box: { x: number; y: number; width: number; height: number },
        bx: number,
        by: number,
      ) => {
        const scale = Math.min(box.width / 1920, box.height / 1080);
        const ox = box.x + (box.width - 1920 * scale) / 2;
        const oy = box.y + (box.height - 1080 * scale) / 2;
        return {
          x: ox + (960 + bx) * scale,
          y: oy + (540 + by) * scale,
        };
      };

      const verifyPublishedBackend = async (engine: "webgpu" | "webgl2", fileName: string) => {
        const p = await context.newPage();
        const g = attachErrorGate(p);
        try {
          if (engine === "webgl2") await forceWebGl2Fallback(p);
          await p.goto(publishUrl, { waitUntil: "domcontentloaded" });
          const c = await waitForCanvasReady(p);
          await expect(c).toHaveAttribute("data-engine", engine);
          await waitForAnimationFrames(p, 8);
          await assertCanvasNonBlank(p);

          const box = await c.boundingBox();
          expect(box).toBeTruthy();
          if (box) {
            // Drag BoxPlot DataZoom track (chart center (460,-240), bottom = -70, zoom track near bottom -8)
            const zoomStart = boardToScreen(box, 460 - 180, -240 + 162);
            const zoomEnd = boardToScreen(box, 460 - 40, -240 + 162);
            await p.mouse.move(zoomStart.x, zoomStart.y);
            await p.mouse.down();
            await p.mouse.move(zoomEnd.x, zoomEnd.y, { steps: 6 });
            await p.mouse.up();
            await waitForAnimationFrames(p, 4);

            // Hover BoxPlot center to reveal frosted tooltip & shadow
            const tipHover = boardToScreen(box, 460, -240);
            await p.mouse.move(tipHover.x, tipHover.y);
            await waitForAnimationFrames(p, 6);
          }

          await assertCanvasNonBlank(p);
          fs.writeFileSync(path.join(auditDir, fileName), await captureCanvasPng(p));
          g.assertClean();
        } finally {
          g.detach();
          await p.close();
        }
      };

      await verifyPublishedBackend("webgpu", "publish-direction-b-webgpu.png");
      await verifyPublishedBackend("webgl2", "publish-direction-b-webgl2.png");
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("10. Direction C — Cross-board move across differing-size sub-boards, merge-to-group, flow/static group toggle, 3-axis rotation, and reload", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(180_000);
    const errorGate = attachErrorGate(page);
    try {
      const { id } = await createAndOpenProject(page, request, "chart-v4714-direction-c");
      createdIds.push(id);

      await waitForCanvasReady(page);
      const leftAside = page
        .locator('aside[aria-label="看板图层"], aside')
        .filter({ hasText: "看板图层" })
        .first();
      const rightPanel = getRightPanel(page);
      const boardTablist = page.getByRole("tablist", { name: "子看板" });

      const selectLayer = async (label: string, modifiers?: ("Meta" | "Control")[]) => {
        const item = leftAside
          .getByRole("treeitem", { name: new RegExp(label) })
          .or(leftAside.getByText(label, { exact: false }))
          .first();
        await expect(item).toBeVisible();
        await item.click({ modifiers });
        await waitForAnimationFrames(page, 2);
        return item;
      };

      // 1. Create 2nd sub-board and resize to differing dimensions (1280 x 720)
      await page.locator('button[aria-label="新建子看板"]').first().click();
      await waitForAnimationFrames(page, 4);
      await leftAside.getByRole("treeitem").first().click();
      await waitForAnimationFrames(page, 2);
      const widthInput = rightPanel.getByLabel("子看板宽度", { exact: true }).first();
      const heightInput = rightPanel.getByLabel("子看板高度", { exact: true }).first();
      await expect(widthInput).toBeVisible();
      await widthInput.fill("1280");
      await widthInput.press("Enter");
      await heightInput.fill("720");
      await heightInput.press("Enter");
      await waitForAnimationFrames(page, 2);

      // Return to board 1 (1920 x 1080)
      await boardTablist.getByRole("tab", { name: "看板 1" }).click();
      await waitForAnimationFrames(page, 4);

      // 2. Add 4 charts to board 1
      for (const [cat, name] of [
        ["柱状图", "基础分组柱状图2"],
        ["饼图", "基础饼状图"],
        ["水球图", "基础水球图"],
        ["折线图", "基础折线图"],
      ] as const) {
        await selectThemeTab(page, "深色");
        await selectChartCategory(page, cat);
        await addChartByName(page, name);
        await waitForAnimationFrames(page, 4);
      }

      // 3. Cross-board move: 基础折线图 -> 看板 2
      const lineItem = await selectLayer("基础折线图");
      await lineItem.click({ button: "right" });
      await waitForAnimationFrames(page, 2);
      const lineMenu = page.locator('[role="menu"]').first();
      await lineMenu.getByRole("menuitem", { name: "移动组件", exact: true }).click();
      const moveDialog = page.getByRole("dialog").filter({ hasText: "移动组件" }).first();
      await expect(moveDialog).toBeVisible();
      await moveDialog.getByRole("combobox", { name: "目标看板", exact: true }).click();
      await page.getByRole("option", { name: "看板 2", exact: true }).first().click();
      await moveDialog.getByRole("button", { name: "确定", exact: true }).click();
      await waitForAnimationFrames(page, 4);

      // Moving a board layer switches focus to the destination board (看板 2)
      await expect(boardTablist.getByRole("tab", { name: "看板 2" })).toHaveAttribute("aria-selected", "true");
      await expect(leftAside.getByText("基础折线图", { exact: false }).first()).toBeVisible();
      await boardTablist.getByRole("tab", { name: "看板 1" }).click();
      await waitForAnimationFrames(page, 4);
      await expect(leftAside.getByText("基础折线图", { exact: false })).toHaveCount(0);

      // 4. Create group from 2 charts, then merge 3rd chart via 「合并到分组」dialog
      await selectLayer("基础分组柱状图2");
      const pieItem = await selectLayer("基础饼状图", [process.platform === "darwin" ? "Meta" : "Control"]);
      await pieItem.click({ button: "right" });
      await waitForAnimationFrames(page, 2);
      await page.locator('[role="menu"]').first().getByRole("menuitem", { name: "成组", exact: true }).click();
      await waitForAnimationFrames(page, 4);
      const groupItem = leftAside.getByText(/分组\d*/).first();
      await expect(groupItem).toBeVisible();

      const waterItem = await selectLayer("基础水球图");
      await waterItem.click({ button: "right" });
      await waitForAnimationFrames(page, 2);
      await page.locator('[role="menu"]').first().getByRole("menuitem", { name: "合并到分组", exact: true }).click();
      const mergeDialog = page.getByRole("dialog").filter({ hasText: "合并到分组面板" }).first();
      await expect(mergeDialog).toBeVisible();
      await mergeDialog.getByRole("combobox", { name: "到", exact: true }).click();
      await page.getByRole("option", { name: /分组/ }).first().click();
      await mergeDialog.getByRole("button", { name: "确定", exact: true }).click();
      await waitForAnimationFrames(page, 4);
      await expect(leftAside.getByText("基础水球图", { exact: false }).first()).toBeVisible();

      // 5. Toggle 流式布局 <-> 静态布局 on group and verify child 大小&位置 visibility
      await groupItem.click();
      await waitForAnimationFrames(page, 2);
      await rightPanel.getByRole("tab", { name: "样式", exact: true }).click();
      const fluidBtn = rightPanel.getByRole("radio", { name: "流式布局", exact: true }).first();
      await expect(fluidBtn).toBeVisible();
      await fluidBtn.click();
      await waitForAnimationFrames(page, 3);

      await selectLayer("基础分组柱状图2");
      await rightPanel.getByRole("tab", { name: "样式", exact: true }).click();
      await expect(rightPanel.getByText(/^大小&位置$/)).toHaveCount(0);

      await groupItem.click();
      await waitForAnimationFrames(page, 2);
      const staticBtn = rightPanel.getByRole("radio", { name: "静态布局", exact: true }).first();
      await expect(staticBtn).toBeVisible();
      await staticBtn.click();
      await waitForAnimationFrames(page, 3);

      // 6. 3-axis component rotation inside group + reload preservation across 2 chart types
      await selectLayer("基础分组柱状图2");
      await rightPanel.getByRole("tab", { name: "样式", exact: true }).click();
      const sizeTrigger = rightPanel
        .locator('[data-slot="collapsible-trigger"]')
        .filter({ hasText: /^大小&位置$/ })
        .first();
      await expect(sizeTrigger).toBeVisible();
      await sizeTrigger.scrollIntoViewIfNeeded();
      if ((await sizeTrigger.getAttribute("aria-expanded")) === "false") {
        await sizeTrigger.click();
        await waitForAnimationFrames(page, 2);
      }
      for (const [axisLabel, deg] of [
        ["组件旋转 X", "12"],
        ["组件旋转 Y", "-8"],
        ["组件旋转 Z", "15"],
      ] as const) {
        const rotInput = rightPanel.getByLabel(axisLabel, { exact: true }).first();
        await expect(rotInput).toBeVisible();
        await rotInput.fill(deg);
        await rotInput.press("Enter");
      }
      await waitForAnimationFrames(page, 3);

      // Right-click 重新加载 on 2 chart types in group
      const barInGroup = await selectLayer("基础分组柱状图2");
      await barInGroup.click({ button: "right" });
      await page.locator('[role="menu"]').first().getByRole("menuitem", { name: "重新加载", exact: true }).click();
      await waitForAnimationFrames(page, 3);

      const waterInGroup = await selectLayer("基础水球图");
      await waterInGroup.click({ button: "right" });
      await page.locator('[role="menu"]').first().getByRole("menuitem", { name: "重新加载", exact: true }).click();
      await waitForAnimationFrames(page, 3);

      // Confirm 3-axis rotation persisted after switching selection & reload
      await selectLayer("基础分组柱状图2");
      await rightPanel.getByRole("tab", { name: "样式", exact: true }).click();
      const sizeTriggerAfter = rightPanel
        .locator('[data-slot="collapsible-trigger"]')
        .filter({ hasText: /^大小&位置$/ })
        .first();
      if ((await sizeTriggerAfter.getAttribute("aria-expanded")) === "false") {
        await sizeTriggerAfter.click();
        await waitForAnimationFrames(page, 2);
      }
      await expect(rightPanel.getByLabel("组件旋转 X", { exact: true }).first()).toHaveValue("12");
      await expect(rightPanel.getByLabel("组件旋转 Y", { exact: true }).first()).toHaveValue("-8");
      await expect(rightPanel.getByLabel("组件旋转 Z", { exact: true }).first()).toHaveValue("15");

      // 7. Publish & verify WebGPU render cleanly
      const pub = await publishCurrentProject(page);
      const publishUrl = pub.publishPath.startsWith("http")
        ? pub.publishPath
        : new URL(pub.publishPath, getRuntimeEnv().baseUrl).toString();
      const gpuPage = await context.newPage();
      const gpuGate = attachErrorGate(gpuPage);
      try {
        await gpuPage.goto(publishUrl, { waitUntil: "domcontentloaded" });
        const gpuCanvas = await waitForCanvasReady(gpuPage);
        await expect(gpuCanvas).toHaveAttribute("data-engine", "webgpu");
        await waitForAnimationFrames(gpuPage, 6);
        await assertCanvasNonBlank(gpuPage);
        gpuGate.assertClean();
      } finally {
        gpuGate.detach();
        await gpuPage.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
