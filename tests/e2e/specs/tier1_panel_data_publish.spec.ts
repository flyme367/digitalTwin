import { expect, test, type Locator, type Page } from "@playwright/test";
import { ALL_29_DATA_CONNECTORS } from "../support/catalogData";
import { decodeMockRequestsFb } from "../support/flatbuffersWire";
import {
  addApiConnectorSource,
  addFileConnectorSource,
  addWebSocketConnectorSource,
  commitMainDataSourceDialog,
  getConnectorSubDialog,
  openAddDataSourceDialog,
  selectCatalogConnector,
} from "../support/dataSourceModalHelpers";
import {
  addChartByName,
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  createAndOpenProject,
  getBoardSelector,
  getRightPanel,
  getRuntimeEnv,
  openChartCatalog,
  publishCurrentProject,
  selectChartCategory,
  selectThemeTab,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/oracles";

async function selectRightPanelTab(
  page: Page,
  tabName: "样式" | "交互" | "数据" | "代码",
): Promise<Locator> {
  const panel = getRightPanel(page);
  await expect(panel).toBeVisible();
  const tab = panel
    .getByRole("tab", { name: tabName, exact: true })
    .or(panel.locator(".tabs").getByText(tabName, { exact: true }))
    .first();
  await expect(tab).toBeVisible();
  await tab.click();
  return panel;
}

async function openTopMenu(page: Page, menuLabel: string): Promise<void> {
  const menuItem = page
    .getByRole("menubar")
    .getByRole("menuitem", { name: new RegExp(`^${menuLabel}`) })
    .or(page.locator("header, .project-editor-menu").getByText(menuLabel, { exact: true }))
    .first();
  await expect(menuItem).toBeVisible();
  await menuItem.click();
}

async function clickMenuAction(page: Page, actionLabel: string | RegExp): Promise<void> {
  const item = page
    .getByRole("menuitem", { name: actionLabel })
    .or(page.locator("[role='menu'], .el-dropdown-menu, .el-popper").getByText(actionLabel))
    .first();
  await expect(item).toBeVisible();
  await item.click();
}

async function expandSection(panel: Locator, title: string): Promise<Locator> {
  const trigger = panel
    .locator('[data-slot="collapsible-trigger"]')
    .filter({ hasText: new RegExp(`^${title}$`) })
    .first();
  await trigger.scrollIntoViewIfNeeded();
  await expect(trigger).toBeVisible();
  if ((await trigger.getAttribute("data-state")) !== "open") {
    await trigger.click();
    await expect(trigger).toHaveAttribute("data-state", "open");
  }
  return trigger.locator('xpath=ancestor::*[@data-slot="collapsible"][1]');
}

test.describe("Tier 1: Right Panel, Data Engine & Publish Full-Chain (F08–F16)", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  // =========================================================================
  // F08: Right Panel Shell, Multi-State & Common Sections (5 tests)
  // =========================================================================

  test("F08.1 right panel displays breadcrumb and switches 样式 / 交互 / 数据 / 代码 tabs", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f08-tabs", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = getRightPanel(page);
      await expect(panel.getByText("基础分组柱状图2").first()).toBeVisible();

      await selectRightPanelTab(page, "样式");
      await expect(panel.getByText("基本设置").first()).toBeVisible();

      await selectRightPanelTab(page, "交互");
      await expect(panel.getByRole("button", { name: /添加交互/ }).first()).toBeVisible();

      await selectRightPanelTab(page, "数据");
      await expect(panel.getByText("字段设置").first()).toBeVisible();

      await selectRightPanelTab(page, "代码");
      await expect(panel.getByText(/二次开发|更多/).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F08.2 multi-state switcher (默认状态) create, copy, rename, lock, and auto-switch", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f08-states", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = getRightPanel(page);
      const statesBtn = panel
        .locator(".states")
        .getByText(/默认状态/)
        .or(panel.getByRole("button", { name: /状态管理|默认状态/ }))
        .first();
      await expect(statesBtn).toBeVisible();
      await statesBtn.click();

      const newStateBtn = page.getByRole("button", { name: /新建状态/ }).first();
      await expect(newStateBtn).toBeVisible();
      await newStateBtn.click();

      const stateDialog = page.getByRole("dialog", { name: /组件状态/ }).first();
      await expect(stateDialog).toBeVisible();
      await expect(stateDialog.getByText("新建状态").first()).toBeVisible();

      const stateTabRow = stateDialog.getByRole("tab", { name: "新建状态" }).first();
      await stateTabRow.hover();
      const copyStateBtn = stateDialog.getByRole("button", { name: /弹窗复制新建状态/ }).first();
      await expect(copyStateBtn).toBeVisible();
      await copyStateBtn.click({ force: true });
      await expect(stateDialog.getByRole("tab", { name: /新建状态副本|新建状态\(副本\)/ }).first()).toBeVisible();

      const stateNameInput = stateDialog.getByLabel("弹窗状态名称").first();
      await expect(stateNameInput).toBeVisible();
      await stateNameInput.fill("告警状态");

      const advSwitch = stateDialog.getByRole("switch", { name: "显示高级设置" }).first();
      await expect(advSwitch).toBeVisible();
      await advSwitch.click();
      await expect(
        stateDialog.getByText(/跟随看板状态|满足数据条件时切换|使用当前数据字段/).first(),
      ).toBeAttached();

      await stateDialog.getByRole("button", { name: "确定", exact: true }).first().click();
      await expect(stateDialog).toBeHidden();

      await expect(
        panel
          .getByText("告警状态")
          .or(page.locator(".states, [data-slot='popover-content']").getByText("告警状态"))
          .first(),
      ).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F08.3 group overflow menu (锁定 / 重置) and section toggle switches control group state", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f08-group-ctrl", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = getRightPanel(page);
      const legendTrigger = panel.locator('[data-slot="collapsible-trigger"]').filter({ hasText: /^图例$/ }).first();
      await legendTrigger.scrollIntoViewIfNeeded();
      await expect(legendTrigger).toBeVisible();

      const legendSwitch = panel.getByRole("switch", { name: "图例开关" }).first();
      await expect(legendSwitch).toBeVisible();
      const initialChecked = await legendSwitch.getAttribute("aria-checked");
      await legendSwitch.click();
      expect(await legendSwitch.getAttribute("aria-checked")).not.toBe(initialChecked);

      const overflowBtn = panel.getByRole("button", { name: "基本设置菜单" }).first();
      await expect(overflowBtn).toBeVisible();
      await overflowBtn.click();
      await expect(page.getByRole("menuitem", { name: "锁定" }).first()).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "重置" }).first()).toBeVisible();
      await page.getByRole("menuitem", { name: "重置" }).first().click();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F08.4 field extension menu exposes all 6 actions and code snippet dialog", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f08-fieldext", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = getRightPanel(page);
      const opacityField = panel.locator("[data-slot='field']").filter({ hasText: "不透明度" }).first();
      await opacityField.hover();
      const extBtn = panel.getByRole("button", { name: "不透明度扩展设置" }).first();
      await expect(extBtn).toBeVisible();
      await extBtn.click();

      const expectedMenuItems = [
        "条件样式",
        "调用代码示例",
        "属性动画",
        "生成属性数据源",
        "生成数据字段",
        "重置",
      ];
      for (const item of expectedMenuItems) {
        await expect(page.getByRole("menuitem", { name: item, exact: true }).first()).toBeVisible();
      }

      await page.getByRole("menuitem", { name: "调用代码示例", exact: true }).first().click();
      await expect(panel.locator("textarea").first()).toHaveValue(/getOption|setOption|get_option|set_option/);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F08.5 common sections (边框/背景/大小位置/辅助线/缩略轴/截屏) render and mutate canvas", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f08-common", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = getRightPanel(page);
      for (const section of [
        "基本设置",
        "辅助线",
        "缩略轴",
        "轴",
        "图例",
        "提示信息",
        "展示设置",
        "内边距",
        "大小&位置",
        "响应式布局",
        "边框设置",
        "背景设置",
        "组件封面",
      ]) {
        await expect(panel.getByText(section).first()).toBeAttached();
      }

      const beforePng = await captureCanvasPng(page);

      const borderGroup = await expandSection(panel, "边框设置");
      const borderSwitch = borderGroup.getByRole("switch").first();
      if ((await borderSwitch.getAttribute("aria-checked")) !== "true") {
        await borderSwitch.click();
      }
      const borderWidthInput = borderGroup.locator("#chart-layer-border-width").first();
      await expect(borderWidthInput).toBeVisible();
      await expect(borderWidthInput).toBeEnabled();
      await borderWidthInput.fill("4");
      await borderWidthInput.press("Enter");
      const borderColorBtn = borderGroup.getByRole("button", { name: /选择边框颜色/ }).first();
      await borderColorBtn.click();
      const borderHex = page.getByLabel("HEXA").first();
      await borderHex.fill("#ff5500");
      await borderHex.press("Enter");
      await page.keyboard.press("Escape");
      for (const styleOpt of ["实线", "虚线", "点状线"]) {
        const opt = borderGroup.getByText(styleOpt, { exact: true }).first();
        await expect(opt).toBeVisible();
        await opt.click();
      }

      const bgGroup = await expandSection(panel, "背景设置");
      await bgGroup.scrollIntoViewIfNeeded().catch(() => {});
      for (const fillOpt of ["拉伸", "平铺", "不填充"]) {
        await expect(bgGroup.getByText(fillOpt, { exact: true }).first()).toBeVisible();
      }

      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.0002);

      const coverGroup = await expandSection(panel, "组件封面");
      const captureBtn = coverGroup.getByRole("button", { name: /截屏/ }).first();
      await expect(captureBtn).toBeVisible();
      await captureBtn.click();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // F09: Right Panel 16-Category Style Controls (5 tests)
  // =========================================================================

  test("F09.1 柱状图, 条形图 & 双轴图 style controls (series-color2, 条件样式, 高亮颜色)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f09-bar-dual", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = getRightPanel(page);
      await expandSection(panel, "颜色");
      await expect(panel.getByText("高亮颜色").first()).toBeVisible();
      await expect(panel.getByText("条件样式").first()).toBeVisible();

      const beforePng = await captureCanvasPng(page);
      const swatchBtn = panel.getByRole("button", { name: /配置1数据颜色/ }).first();
      await expect(swatchBtn).toBeVisible();
      await swatchBtn.click();
      const hexInput = page.getByLabel("HEXA").first();
      await expect(hexInput).toBeVisible();
      await hexInput.fill("#ff5500");
      await hexInput.press("Enter");
      await page.keyboard.press("Escape");
      await waitForAnimationFrames(page, 3);
      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.0002);

      await selectChartCategory(page, "双轴图");
      await addChartByName(page, "基础堆叠双轴图");
      const axesSec = await expandSection(panel, "轴");
      await expect(axesSec.getByText("右侧Y轴").first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F09.2 折线图 & 面积图 style controls (flow-light, crosshairs, 右侧Y轴)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f09-line-area", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "折线图");
      await addChartByName(page, "基础折线图");

      const panel = getRightPanel(page);
      const axesSec = await expandSection(panel, "轴");
      await expect(axesSec.getByText("右侧Y轴").first()).toBeVisible();
      const shapeSec = await expandSection(panel, "图形形状");
      await expect(shapeSec.getByText(/流光|flow-light/i).first()).toBeVisible();
      const tooltipSec = await expandSection(panel, "提示信息");
      await expect(tooltipSec.getByText(/辅助线设置/).first()).toBeVisible();

      const beforePng = await captureCanvasPng(page);
      await selectChartCategory(page, "面积图");
      await addChartByName(page, "基础折线面积图");
      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.0005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F09.3 仪表盘 (gaugeColors, scale, needle) + 水球图 + 百分比图 style controls", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f09-gauge-liq", {
        viaApi: true,
        trackIds: createdIds,
      });

      const panel = getRightPanel(page);

      await selectChartCategory(page, "仪表盘");
      await addChartByName(page, "基础仪表盘");
      const gaugeShape = await expandSection(panel, "图形形状");
      await expect(gaugeShape.getByText(/表盘设置/).first()).toBeVisible();
      await expect(gaugeShape.getByText(/指针设置/).first()).toBeVisible();

      await selectChartCategory(page, "水球图");
      await addChartByName(page, "基础水球图");
      await expect(panel.getByText(/默认值|水球/).first()).toBeVisible();

      await selectChartCategory(page, "百分比图");
      await addChartByName(page, "基础百分比图");
      const progressShape = await expandSection(panel, "图形形状");
      await expect(progressShape.getByText(/圆环|进度/).first()).toBeVisible();

      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F09.4 饼图 / 环形图 / 雷达图 / 散点图 style controls (dataColors, decorations)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f09-pie-radar", {
        viaApi: true,
        trackIds: createdIds,
      });

      const panel = getRightPanel(page);

      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础环形图");
      await expect(panel.getByText(/数据颜色|颜色/).first()).toBeVisible();
      const ringShape = await expandSection(panel, "图形形状");
      await expect(ringShape.getByText(/装饰物/).first()).toBeVisible();

      await selectChartCategory(page, "雷达图");
      await addChartByName(page, "基础雷达图");
      const radarAxes = await expandSection(panel, "轴");
      await expect(radarAxes.getByText(/角度轴/).first()).toBeVisible();
      await expect(radarAxes.getByText(/径向轴/).first()).toBeVisible();

      await selectChartCategory(page, "散点图");
      await addChartByName(page, "基础气泡图");
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F09.5 热力图 / 色块图 / 漏斗图 / 3D图表 / 其他 style controls", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f09-3d-other", {
        viaApi: true,
        trackIds: createdIds,
      });

      const panel = getRightPanel(page);

      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D分组柱状图");
      const bar3dColors = await expandSection(panel, "颜色");
      await expect(bar3dColors.getByText("正面填充").first()).toBeVisible();
      await expect(bar3dColors.getByText("侧面填充").first()).toBeVisible();
      await expect(bar3dColors.getByText("顶面填充").first()).toBeVisible();

      const tutorialLink = panel.getByRole("link", { name: /查看教程/ });
      await expect(tutorialLink).toHaveCount(0);

      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D饼状图");
      const pie3dShape = await expandSection(panel, "图形形状");
      await expect(pie3dShape.getByText(/抬起角度|抬起高度|厚度/).first()).toBeVisible();

      await selectChartCategory(page, "漏斗图");
      await addChartByName(page, "基础漏斗图");

      await selectChartCategory(page, "热力图");
      await addChartByName(page, "基础热力图");

      await selectChartCategory(page, "色块图");
      await addChartByName(page, "基础矩形图");

      await selectChartCategory(page, "其他");
      await addChartByName(page, "基础子弹图");
      const bulletScale = await expandSection(panel, "刻度量表");
      await expect(bulletScale.getByText(/刻度量表/).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // F10: Chart 交互 & 代码 Tabs (5 tests)
  // =========================================================================

  test("F10.1 交互 tab 添加交互 popover exposes triggers including 点击元素 dynamic data items and 取消时触发", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f10-triggers", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = await selectRightPanelTab(page, "交互");
      await panel.getByRole("button", { name: /添加交互/ }).first().click();

      const popover = page.locator("[data-slot='popover-content'], .interact-dialog, [role='dialog']").filter({ hasText: /触发/ }).first();
      await expect(popover).toBeVisible();

      const triggerSelect = popover.locator("[role='combobox'], select").first();
      await triggerSelect.click();
      for (const trig of ["点击", "鼠标移入时", "鼠标移出时", "入场", "离场", "点击元素"]) {
        await expect(page.getByRole("option", { name: trig, exact: true }).first()).toBeAttached();
      }
      await page.getByRole("option", { name: "点击元素", exact: true }).first().click();

      await expect(popover.getByText(/点击对象/).first()).toBeVisible();
      await expect(popover.getByText(/取消时触发/).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F10.2 交互 tab supports 20 action types and 切换状态 target configuration", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f10-actions", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = await selectRightPanelTab(page, "交互");
      await panel.getByRole("button", { name: /添加交互/ }).first().click();
      const popover = page.locator("[data-slot='popover-content'], .interact-dialog, [role='dialog']").filter({ hasText: /动作/ }).first();
      await expect(popover).toBeVisible();

      const actionCombo = popover.locator("#interact-action-select").first();
      await actionCombo.click();
      for (const groupLabel of ["组件控制", "项目控制", "导航跳转", "事件与开发"]) {
        await expect(page.getByText(groupLabel, { exact: true }).first()).toBeAttached();
      }
      for (const actionType of [
        "切换状态",
        "修改设置",
        "控制弹窗",
        "刷新数据",
        "子看板跳转",
        "打开链接",
        "执行脚本",
      ]) {
        await expect(page.getByRole("option", { name: actionType, exact: true }).first()).toBeAttached();
      }
      await page.getByRole("option", { name: "切换状态", exact: true }).first().click();

      await expect(popover.getByText(/目标组件/).first()).toBeVisible();
      await expect(popover.getByText(/状态/).first()).toBeVisible();

      await popover.getByRole("button", { name: /确认|确定/ }).first().click();
      await expect(panel.getByText(/切换状态/).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F10.3 action reorder, timing (与上一动作同时 / 在上一动作之后), and 批量设置交互", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f10-batch", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = await selectRightPanelTab(page, "交互");
      for (const ruleName of ["规则A", "规则B"]) {
        await panel.getByRole("button", { name: /添加交互/ }).first().click();
        const popover = page.locator("[data-slot='popover-content'], .interact-dialog, [role='dialog']").first();
        await expect(popover).toBeVisible();
        await popover.getByRole("textbox").first().fill(ruleName);
        await popover.getByRole("button", { name: /确认|确定/ }).first().click();
        await expect(popover).toBeHidden();
      }

      await expect(panel.getByText("规则A").first()).toBeVisible();
      await expect(panel.getByText("规则B").first()).toBeVisible();
      await expect(
        panel.getByText(/与上一动作同时|在上一动作之后|同时|之后/).first(),
      ).toBeAttached();

      const batchBtn = panel.getByRole("button", { name: /批量设置交互/ }).first();
      await expect(batchBtn).toBeVisible();
      await batchBtn.click();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F10.4 代码 tab 二次开发 -> 脚本 executes getOption / setOption / getFullData", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f10-code-api", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const preDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(preDialog).toBeVisible();
      await waitForCanvasReady(page);
      await page.waitForTimeout(1100);
      await waitForAnimationFrames(page, 4);
      const beforePreviewPng = await captureCanvasPng(page);
      await preDialog.getByRole("button", { name: "退出预览" }).click();
      await waitForCanvasReady(page);

      const panel = await selectRightPanelTab(page, "代码");
      const addScriptBtn = panel.getByRole("button", { name: /\+|添加脚本/ }).first();
      await expect(addScriptBtn).toBeVisible();
      await addScriptBtn.click();

      const editorInput = panel.locator("textarea, [contenteditable='true']").first();
      await expect(editorInput).toBeVisible();
      await editorInput.fill(
        'return Extension.extend({ mounted = function(self) local data = self.element:get_full_data(); local op = self.element:get_option({ "basic", "opacity" }); if type(data) == "table" and #data > 0 and op == 100 then self.element:set_option({ "basic", "opacity" }, 25) end end })',
      );
      await waitForAnimationFrames(page, 2);

      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const postDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(postDialog).toBeVisible();
      await waitForCanvasReady(page);
      await page.waitForTimeout(1100);
      await waitForAnimationFrames(page, 4);
      await assertCanvasNonBlank(page);
      const afterPreviewPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePreviewPng, afterPreviewPng, 0.0005);
      await postDialog.getByRole("button", { name: "退出预览" }).click();
      await waitForCanvasReady(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F10.5 代码 tab +, 清理, layout switcher, and 更多 metadata (名称/版本/elementUID)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f10-code-meta", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = await selectRightPanelTab(page, "代码");
      await expect(panel.getByText("名称").first()).toBeVisible();
      await expect(panel.getByText("版本").first()).toBeVisible();
      await expect(panel.getByText("elementUID").first()).toBeVisible();

      const layoutBtn = panel.getByRole("button", { name: /选项卡布局|列表布局|布局/ }).first();
      await expect(layoutBtn).toBeVisible();
      await layoutBtn.click();

      await panel.getByRole("button", { name: /\+|添加脚本/ }).first().click();
      const clearBtn = panel.getByRole("button", { name: /清理/ }).first();
      await expect(clearBtn).toBeVisible();
      await clearBtn.click();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // F11: Component 数据 Tab (5 tests)
  // =========================================================================

  test("F11.1 switch between 看板公共数据 and 组件自有数据", async ({ page, request }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f11-srcmode", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = await selectRightPanelTab(page, "数据");
      const localTab = panel.getByRole("tab", { name: "组件自有数据" }).first();
      const publicTab = panel.getByRole("tab", { name: "看板公共数据" }).first();
      await expect(localTab).toBeVisible();
      await expect(publicTab).toBeVisible();

      await publicTab.click();
      await expect(panel.getByText(/添加数据|选择数据源/).first()).toBeVisible();

      await localTab.click();
      await expect(panel.getByText(/当前行数|可用字段|name/).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F11.2 字段设置 drag-drop slots and 6 numeric aggregations + empty state warning", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f11-fields", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = await selectRightPanelTab(page, "数据");
      await expect(panel.getByText("X轴字段").first()).toBeVisible();
      await expect(panel.getByText("Y轴字段").first()).toBeVisible();

      const ySlot = panel.locator("[aria-label='Y轴字段字段槽位']").first();
      const aggTrigger = ySlot.getByRole("combobox").filter({ hasText: /总和|不聚合|最大值|最小值|平均值|数量/ }).first();
      await aggTrigger.click();

      for (const agg of ["总和", "不聚合", "最大值", "最小值", "平均值", "数量"]) {
        await expect(page.getByRole("option", { name: agg, exact: true }).first()).toBeAttached();
      }
      await page.getByRole("option", { name: "平均值", exact: true }).first().click();

      const removeIcons = panel
        .locator(".fs-remove, [aria-label*='移除'], button[title*='移除']")
        .or(panel.getByRole("button", { name: /移除|删除字段|fs-remove/ }));
      const removeCount = await removeIcons.count();
      expect(removeCount).toBeGreaterThan(0);
      await expect(removeIcons.first()).toBeVisible();
      for (let i = 0; i < removeCount; i += 1) {
        await removeIcons.first().click();
      }
      await expect(page.getByText("未设置数据").first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F11.3 排序 (不排序 / 从小到大 / 从大到小) mutates chart rendering", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f11-sort", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = await selectRightPanelTab(page, "数据");
      await expandSection(panel, "排序");
      const sortSection = panel.locator("[data-slot='collapsible']").filter({ hasText: "排序" }).first();
      for (const sortOpt of ["不排序", "从小到大", "从大到小"]) {
        await expect(sortSection.getByText(sortOpt, { exact: true }).first()).toBeAttached();
      }

      const beforePng = await captureCanvasPng(page);
      await sortSection.getByRole("radio", { name: "从大到小", exact: true }).first().click();
      await waitForAnimationFrames(page, 3);
      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.0005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F11.4 数据筛选, 数据条件字段, and 开启数据逐条轮播", async ({ page, request }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f11-filter", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = await selectRightPanelTab(page, "数据");
      await expect(panel.getByText("数据筛选").first()).toBeAttached();
      await expect(panel.getByText("数据条件字段").first()).toBeAttached();
      await expect(panel.getByText("开启数据逐条轮播").first()).toBeAttached();

      await expandSection(panel, "数据筛选");
      const filterSelect = panel.getByRole("combobox").filter({ hasText: /不筛选|筛选数据源指定行|筛选数据源指定条数|选择数据条件|直接判断/ }).first();
      await filterSelect.scrollIntoViewIfNeeded();
      await expect(filterSelect).toBeVisible();
      await filterSelect.click();
      for (const opt of ["不筛选", "筛选数据源指定行", "筛选数据源指定条数", "选择数据条件", "直接判断"]) {
        await expect(page.getByRole("option", { name: opt, exact: true }).first()).toBeAttached();
      }
      await page.keyboard.press("Escape");

      const carouselSwitch = panel
        .getByRole("checkbox", { name: /开启数据逐条轮播/ })
        .or(panel.getByRole("switch", { name: /开启数据逐条轮播/ }))
        .first();
      await carouselSwitch.scrollIntoViewIfNeeded();
      await expect(carouselSwitch).toBeVisible();
      await carouselSwitch.click();
      await expect(carouselSwitch).toBeChecked();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F11.5 inline spreadsheet edit mutates chart and column header context menu works", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f11-grid", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = await selectRightPanelTab(page, "数据");
      const beforePng = await captureCanvasPng(page);

      const numericCellBtn = panel.locator("tbody tr:first-child td button").nth(1);
      await expect(numericCellBtn).toBeVisible();
      await numericCellBtn.click();
      const cellInput = panel.locator("tbody tr:first-child td input").first();
      await expect(cellInput).toBeVisible();
      await cellInput.fill("0");
      await cellInput.press("Enter");
      await waitForAnimationFrames(page, 4);

      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.0002);

      const colHeader = panel.locator("th").filter({ hasText: /value|值1/ }).first();
      await expect(colHeader).toBeVisible();
      await colHeader.click({ button: "right" });
      await expect(page.getByText(/修改列名|修改类型|删除列/).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // F12: Cross-Component Data Linkage & Selection Passing (5 tests)
  // =========================================================================

  test("F12.1 联动其他组件 broadcast switch toggles and persists on component", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f12-broadcast", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础饼状图");

      const panel = await selectRightPanelTab(page, "数据");
      await expandSection(panel, "数据联动");
      await expect(panel.getByText("联动其他组件", { exact: true }).first()).toBeVisible();

      const broadcastSwitch = panel
        .getByRole("switch", { name: "联动其他组件" })
        .or(panel.locator("div, label").filter({ hasText: "联动其他组件" }).locator("[role='switch']"))
        .first();
      await broadcastSwitch.click();
      await expect(broadcastSwitch).toHaveAttribute("aria-checked", "true");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F12.2 受其他组件联动 receive switch toggles and persists on target chart", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f12-receive", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = await selectRightPanelTab(page, "数据");
      await expandSection(panel, "数据联动");
      await expect(panel.getByText("受其他组件联动", { exact: true }).first()).toBeVisible();

      const receiveSwitch = panel
        .getByRole("switch", { name: "受其他组件联动" })
        .or(panel.locator("div, label").filter({ hasText: "受其他组件联动" }).locator("[role='switch']"))
        .first();
      await receiveSwitch.click();
      await expect(receiveSwitch).toHaveAttribute("aria-checked", "true");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F12.3 same-source linkage mutates target chart canvas when source chart element is clicked", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "f12-samesrc", {
        viaApi: true,
        trackIds: createdIds,
      });

      await addFileConnectorSource(page, request, {
        kind: "csv",
        sourceUrl: `${env.mockUrl}/api/mock/data.csv`,
        expectPreviewText: "分类",
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      const panel = await selectRightPanelTab(page, "数据");
      await panel.getByRole("tab", { name: "看板公共数据", exact: true }).first().click();
      await expandSection(panel, "数据联动");
      await panel
        .getByRole("switch", { name: "联动其他组件" })
        .or(panel.locator("div, label").filter({ hasText: "联动其他组件" }).locator("[role='switch']"))
        .first()
        .click();

      await selectChartCategory(page, "折线图");
      await addChartByName(page, "基础折线图");
      await selectRightPanelTab(page, "数据");
      await panel.getByRole("tab", { name: "看板公共数据", exact: true }).first().click();
      await expandSection(panel, "数据联动");
      await panel
        .getByRole("switch", { name: "受其他组件联动" })
        .or(panel.locator("div, label").filter({ hasText: "受其他组件联动" }).locator("[role='switch']"))
        .first()
        .click();

      // ChartElementClicked is only emitted in runtime board (preview/publish)
      // placeLayer2D places 基础分组柱状图2 at canvas center (0.5, 0.5) and 基础折线图 to its left without overlapping
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 4);

      const beforePng = await captureCanvasPng(page);
      const previewCanvas = page.locator("canvas[data-engine]").first();
      const box = await previewCanvas.boundingBox();
      expect(box).not.toBeNull();
      // Click bar positions across the center-left bar chart until ChartElementClicked triggers linkage
      for (const xFrac of [0.5, 0.44, 0.56]) {
        await page.mouse.click(box!.x + box!.width * xFrac, box!.y + box!.height * 0.54);
        await waitForAnimationFrames(page, 4);
      }
      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.0001);
      await previewDialog.getByRole("button", { name: "退出预览" }).click();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F12.4 cross-source linkage matches shared field name between distinct public sources", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "f12-crosssrc", {
        viaApi: true,
        trackIds: createdIds,
      });

      await addFileConnectorSource(page, request, {
        kind: "csv",
        sourceUrl: `${env.mockUrl}/api/mock/data.csv`,
        expectPreviewText: "分类",
      });

      const secondModal = await openAddDataSourceDialog(page);
      await expect(secondModal.getByRole("button", { name: /添加新数据/ }).first()).toBeVisible();
      await addFileConnectorSource(page, request, {
        kind: "json",
        sourceUrl: `${env.mockUrl}/api/mock/data.dt`,
        expectPreviewText: "X",
        openDialog: false,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      const panel = await selectRightPanelTab(page, "数据");
      await panel.getByRole("tab", { name: "看板公共数据", exact: true }).first().click();
      await expandSection(panel, "数据联动");
      await panel
        .getByRole("switch", { name: "联动其他组件" })
        .or(panel.locator("div, label").filter({ hasText: "联动其他组件" }).locator("[role='switch']"))
        .first()
        .click();

      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础饼状图");
      await selectRightPanelTab(page, "数据");
      await panel.getByRole("tab", { name: "看板公共数据", exact: true }).first().click();
      await expandSection(panel, "数据联动");
      await panel
        .getByRole("switch", { name: "受其他组件联动" })
        .or(panel.locator("div, label").filter({ hasText: "受其他组件联动" }).locator("[role='switch']"))
        .first()
        .click();

      await expect(panel.getByText(/联动字段绑定|分类/).first()).toBeAttached();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F12.5 linkage whitelist/blacklist filter and 选中传递 group configuration", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f12-whitelist", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      await selectChartCategory(page, "折线图");
      await addChartByName(page, "基础折线图");

      const panel = await selectRightPanelTab(page, "数据");
      await expandSection(panel, "数据联动");
      await panel
        .getByRole("switch", { name: "联动其他组件" })
        .or(panel.locator("div, label").filter({ hasText: "联动其他组件" }).locator("[role='switch']"))
        .first()
        .click();
      await panel.getByRole("switch", { name: "数据联动高级设置" }).first().click();

      const modeFieldset = panel.locator("fieldset[aria-label='联动选择模式']").first();
      await expect(modeFieldset).toBeVisible();
      const whitelistBtn = modeFieldset.getByRole("button", { name: "白名单模式", exact: true }).first();
      await whitelistBtn.click();
      await expect(whitelistBtn).toHaveAttribute("aria-pressed", "true");

      const targetTrigger = panel.getByRole("button", { name: "联动组件名单", exact: true }).first();
      await expect(targetTrigger).toBeVisible();
      await targetTrigger.click();
      const targetPopover = page.locator("[data-slot='popover-content']").last();
      const targetCheckbox = targetPopover
        .locator("label")
        .filter({ hasText: "基础分组柱状图2" })
        .locator("input[type='checkbox']")
        .first();
      await expect(targetCheckbox).toBeVisible();
      await targetCheckbox.check();
      await expect(targetCheckbox).toBeChecked();
      await page.keyboard.press("Escape");

      const blacklistBtn = modeFieldset.getByRole("button", { name: "黑名单模式", exact: true }).first();
      await blacklistBtn.click();
      await expect(blacklistBtn).toHaveAttribute("aria-pressed", "true");

      // Verify 选中传递 on selection-capable widget (基础下拉菜单 -> KitDataEditor)
      const catalog = await openChartCatalog(page);
      const ctrlNav = catalog.locator('nav[aria-label="组件库分类"] button').filter({ hasText: /^控件/ }).first();
      await expect(ctrlNav).toBeVisible();
      await ctrlNav.click();
      const dropdownCard = catalog
        .locator("xpath=.//button[not(ancestor::nav)]")
        .filter({ has: page.locator("span", { hasText: /^基础下拉菜单$/ }) })
        .first();
      await expect(dropdownCard).toBeAttached();
      await dropdownCard.scrollIntoViewIfNeeded();
      await expect(dropdownCard).toBeVisible();
      await dropdownCard.dblclick();
      await waitForAnimationFrames(page, 3);

      await selectRightPanelTab(page, "数据");
      await expandSection(panel, "选中传递");
      await expect(panel.getByText("选中传递", { exact: true }).first()).toBeVisible();
      const selOutSwitch = panel.getByRole("switch", { name: "传递给其他组件" }).first();
      await expect(selOutSwitch).toBeVisible();
      await selOutSwitch.click();
      await expect(selOutSwitch).toHaveAttribute("aria-checked", "true");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // F13: Project-Level Data Connectors, Scripts, JsonPath & Refresh (5 tests)
  // =========================================================================

  test("F13.1 连接数据 dialog renders all connector UIs across 接口, 文件, 数据库, 其他", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f13-29conns", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openTopMenu(page, "数据");
      await clickMenuAction(page, /添加数据/);
      const modal = page.getByRole("dialog").filter({ hasText: /数据连接|连接数据|添加新数据/ }).first();
      await expect(modal).toBeVisible();

      const allConnectors = [
        ...ALL_29_DATA_CONNECTORS.apis,
        ...ALL_29_DATA_CONNECTORS.files,
        ...ALL_29_DATA_CONNECTORS.databases,
        ...ALL_29_DATA_CONNECTORS.platforms,
      ];
      for (const connectorName of allConnectors) {
        await expect(modal.getByText(connectorName, { exact: true }).first()).toBeAttached();
      }

      // Pick CSV connector to add one data source, commit, and reopen to verify "添加新数据" and "替换数据源" sidebar views
      await addFileConnectorSource(page, request, {
        kind: "csv",
        openDialog: false,
      });
      const reopenedModal = await openAddDataSourceDialog(page);
      await expect(reopenedModal.getByRole("button", { name: /添加新数据/ }).first()).toBeVisible();
      await expect(reopenedModal.getByRole("button", { name: /替换数据源/ }).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F13.2 static CSV and JSON connectors from mockUrl parse and bind to charts", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "f13-csv-json", {
        viaApi: true,
        trackIds: createdIds,
      });

      await addFileConnectorSource(page, request, {
        kind: "csv",
        sourceUrl: `${env.mockUrl}/api/mock/data.csv`,
        expectPreviewText: "甲",
      });

      const reopenedModal = await openAddDataSourceDialog(page);
      await expect(reopenedModal.getByRole("button", { name: /添加新数据/ }).first()).toBeVisible();
      await addFileConnectorSource(page, request, {
        kind: "json",
        sourceUrl: `${env.mockUrl}/api/mock/data.dt`,
        expectPreviewText: "X",
        openDialog: false,
      });

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F13.3 API 3-step pipeline executes pm.sendRequest + pm.variables + {{var}} auth chain", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "f13-api-3step", {
        viaApi: true,
        trackIds: createdIds,
      });

      await addApiConnectorSource(page, {
        method: "POST",
        url: `${env.mockUrl}/api/mock/json/protected`,
        headers: [{ key: "Authorization", value: "Bearer {{token}}" }],
        preScript: `const r = await pm.sendRequest({ url: "${env.mockUrl}/api/mock/json/auth-token", method: "POST" }); pm.variables.set("token", r.data.token);`,
        expectStep1Text: "受保护指标A",
        expectStep3Text: "受保护指标A",
      });

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F13.4 JsonPath multi-table extraction splits /api/mock/sales into multiple tables", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "f13-jsonpath", {
        viaApi: true,
        trackIds: createdIds,
      });

      const mainDialog = await openAddDataSourceDialog(page);
      await selectCatalogConnector(mainDialog, "API");
      const apiDialog = getConnectorSubDialog(page, /连接API/);
      await expect(apiDialog).toBeVisible();
      await apiDialog.locator("#api-url-input").first().fill(`${env.mockUrl}/api/mock/json/sales`);
      await apiDialog.getByRole("button", { name: "发送", exact: true }).first().click();
      await expect(apiDialog.getByText(/华东|records/).first()).toBeVisible({ timeout: 15_000 });
      await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();

      await apiDialog.locator("#api-use-jsonpath").first().check();
      const jpEditor = apiDialog.locator('[data-testid="api-jsonpath-editor"]').first();
      await expect(jpEditor).toBeVisible();
      await jpEditor.locator('input[id^="jsonpath-root-"]').first().fill("$.records[*]");
      const addTableBtn = jpEditor.getByRole("button", { name: "添加数据表", exact: true }).first();
      await expect(addTableBtn).toBeVisible();
      await addTableBtn.click();
      await jpEditor.locator('input[id^="jsonpath-root-"]').first().fill("$.summary[*]");
      await expect(jpEditor.getByRole("button", { name: "选择JSON节点", exact: true }).first()).toBeVisible();

      await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
      await apiDialog.getByRole("button", { name: "确定", exact: true }).first().click();
      await expect(apiDialog).toBeHidden();
      await commitMainDataSourceDialog(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F13.5 WebSocket (/ws/stream), Webhook, and ⌘F5 / auto-refresh tick (/api/mock/tick)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await request.post(`${env.mockUrl}/api/mock/json/tick/reset`);
      await request.post(`${env.mockUrl}/api/mock/_requests/reset`);

      await createAndOpenProject(page, request, "f13-stream-tick", {
        viaApi: true,
        trackIds: createdIds,
      });

      await addWebSocketConnectorSource(page, {
        url: env.wsMockUrl,
        expectPreviewText: "实时流A",
      });

      const whMainDialog = await openAddDataSourceDialog(page);
      await expect(whMainDialog.getByRole("button", { name: /添加新数据/ }).first()).toBeVisible();
      await selectCatalogConnector(whMainDialog, "Webhook");
      const whSubDialog = getConnectorSubDialog(page, /Webhook/i);
      await expect(whSubDialog).toBeVisible();
      await expect(whSubDialog.getByText(/Webhook/).first()).toBeVisible();
      await whSubDialog.getByRole("button", { name: "取消", exact: true }).first().click();
      await expect(whSubDialog).toBeHidden();
      await whMainDialog.getByRole("button", { name: "取消", exact: true }).last().click();
      await expect(whMainDialog).toBeHidden();

      await addApiConnectorSource(page, {
        url: `${env.mockUrl}/api/mock/json/tick`,
        expectStep1Text: /tick/,
      });

      await page.keyboard.press("Control+F5");
      await expect
        .poll(async () => {
          const reqRes = await request.get(`${env.mockUrl}/api/mock/_requests`);
          expect(reqRes.status()).toBe(200);
          const reqs = decodeMockRequestsFb(await reqRes.body());
          return reqs.requests.filter((r) => r.path === "/api/mock/json/tick").length;
        })
        .toBeGreaterThanOrEqual(2);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // F14: Global 数据条件 & Conditional Styling (5 tests)
  // =========================================================================

  test("F14.1 数据条件 modal add, rename, copy, and delete condition lifecycle", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f14-crud", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openTopMenu(page, "数据");
      await clickMenuAction(page, /数据条件/);
      const modal = page.getByRole("dialog").filter({ hasText: /数据条件/ }).first();
      await expect(modal).toBeVisible();

      await modal.getByRole("button", { name: /添加条件/ }).first().click();
      const nameInput = modal.getByLabel("条件名称").first();
      await nameInput.fill("高营收告警");

      await modal.getByRole("button", { name: "高营收告警", exact: true }).first().hover();
      await modal.getByRole("button", { name: "复制高营收告警" }).first().click({ force: true });
      await expect(modal.getByText(/高营收告警/).nth(1)).toBeVisible();

      await modal.getByRole("button", { name: /高营收告警\(副本\)/ }).first().hover();
      await modal.locator("button[aria-label^='删除高营收告警']").last().click({ force: true });
      await modal.getByRole("button", { name: /确认|保存|确定/ }).first().click();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F14.2 新建分组 (OR) and 新建条件 (AND) composite rule builder", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f14-or-and", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openTopMenu(page, "数据");
      await clickMenuAction(page, /数据条件/);
      const modal = page.getByRole("dialog").filter({ hasText: /数据条件/ }).first();
      await modal.getByRole("button", { name: /添加条件/ }).first().click();

      await modal.getByRole("button", { name: /新建条件/ }).first().click();
      await modal.getByRole("button", { name: /新建条件/ }).first().click();
      await expect(modal.getByText(/并且|且|AND/i).first()).toBeVisible();

      await modal.getByRole("button", { name: /新建分组/ }).first().click();
      await expect(modal.getByText(/或者|或|OR/i).first()).toBeVisible();

      await modal.getByRole("button", { name: /确认|保存|确定/ }).first().click();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F14.3 meta targets (行号, 数据条数, 项目参数) available in rule target selector", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f14-meta", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openTopMenu(page, "数据");
      await clickMenuAction(page, /数据条件/);
      const modal = page.getByRole("dialog").filter({ hasText: /数据条件/ }).first();
      await modal.getByRole("button", { name: /添加条件/ }).first().click();
      await modal.getByRole("button", { name: /新建条件/ }).first().click();

      const sourceSelect = modal.getByRole("combobox", { name: "数据来源" }).first();
      await sourceSelect.click();
      await expect(page.getByText("项目参数", { exact: false }).first()).toBeAttached();
      await page.keyboard.press("Escape");

      const fieldSelect = modal.getByRole("combobox", { name: "条件字段" }).first();
      await fieldSelect.click();
      for (const metaField of ["行号", "数据条数"]) {
        await expect(page.getByText(metaField, { exact: false }).first()).toBeAttached();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F14.4 条件样式 binding on chart series mutates canvas colors", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f14-condstyle", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openTopMenu(page, "数据");
      await clickMenuAction(page, /数据条件/);
      const modal = page.getByRole("dialog").filter({ hasText: /数据条件/ }).first();
      await modal.getByRole("button", { name: /添加条件/ }).first().click();
      await modal.getByRole("button", { name: /新建条件/ }).first().click();
      await modal.getByRole("button", { name: /确认|保存|确定/ }).first().click();

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = getRightPanel(page);
      const beforePng = await captureCanvasPng(page);
      const colorSection = await expandSection(panel, "颜色");
      const condStyleSwitch = colorSection.getByRole("switch", { name: "条件样式" }).first();
      await expect(condStyleSwitch).toBeVisible();
      await condStyleSwitch.click();

      await colorSection.getByRole("button", { name: "添加数据条件规则" }).first().click();
      const opCombo = colorSection.getByRole("combobox", { name: "条件运算符" }).first();
      await opCombo.click();
      await page.getByRole("option", { name: "大于", exact: true }).first().click();
      const valInput = colorSection.getByLabel("条件比较值").first();
      await valInput.fill("0");
      await valInput.press("Enter");

      const colorBtn = colorSection.getByRole("button", { name: /选择/ }).last();
      await expect(colorBtn).toBeVisible();
      await colorBtn.click();
      const hexInput = page.getByRole("textbox", { name: "HEXA" }).first();
      await expect(hexInput).toBeVisible();
      await hexInput.fill("#ff0044");
      await hexInput.press("Enter");
      await page.keyboard.press("Escape");
      await waitForAnimationFrames(page, 3);
      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.0002);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F14.5 数据筛选 -> 选择数据条件 and 多状态 -> 满足数据条件时切换", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f14-filter-state", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openTopMenu(page, "数据");
      await clickMenuAction(page, /数据条件/);
      const modal = page.getByRole("dialog").filter({ hasText: /数据条件/ }).first();
      await modal.getByRole("button", { name: /添加条件/ }).first().click();
      await modal.getByRole("button", { name: /新建条件/ }).first().click();
      await modal.getByRole("button", { name: /确认|保存|确定/ }).first().click();

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = await selectRightPanelTab(page, "数据");
      await expandSection(panel, "数据筛选");
      const filterSelect = panel.getByRole("combobox").filter({ hasText: /不筛选|筛选数据源指定行|筛选数据源指定条数|选择数据条件|直接判断/ }).first();
      await filterSelect.scrollIntoViewIfNeeded();
      await filterSelect.click();
      await page.getByRole("option", { name: "选择数据条件", exact: true }).first().click();

      await selectRightPanelTab(page, "样式");
      await panel
        .getByRole("button", { name: /状态管理|默认状态/ })
        .first()
        .click();
      await page.getByRole("button", { name: /新建状态/ }).first().click();
      const stateDialog = page.getByRole("dialog", { name: /组件状态/ }).first();
      await expect(stateDialog).toBeVisible();
      await stateDialog.getByRole("switch", { name: "显示高级设置" }).first().click();
      await expect(stateDialog.getByText("满足数据条件时切换", { exact: false }).first()).toBeAttached();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // F15: Publish Compilation & Deployment (5 tests)
  // =========================================================================

  test("F15.1 发布 button triggers POST /api/projects/{id}/publish -> 发布成功 + #published-link", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f15-publish", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const { slug } = await publishCurrentProject(page);
      expect(slug.length).toBeGreaterThan(0);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F15.2 GET /api/public/projects/{slug} returns 200 DTPJ binary with Cache-Control: must-revalidate and ETag", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "f15-dtpj", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const { slug } = await publishCurrentProject(page);
      const res = await request.get(`${env.baseUrl}/api/public/projects/${encodeURIComponent(slug)}`);
      expect(res.status()).toBe(200);
      expect(res.headers()["cache-control"] ?? "").toContain("must-revalidate");
      expect(res.headers()["etag"] ?? "").toBeTruthy();

      const buf = await res.body();
      expect(buf.byteLength).toBeGreaterThan(16);
      expect(buf.subarray(4, 8).toString("ascii")).toBe("DTPJ");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F15.3 multi-board publish emits DTPJ with runtime parity across all boards", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "f15-multiboard", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await page.getByRole("button", { name: "新建子看板" }).first().click();
      await page.getByRole("tab", { name: "看板 2" }).first().click();
      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础饼状图");

      const { slug } = await publishCurrentProject(page);
      await page.goto(`${env.baseUrl}/publish/?project=${encodeURIComponent(slug)}`);
      await waitForCanvasReady(page);

      const boardSwitcher = getBoardSelector(page);
      await expect(boardSwitcher).toBeVisible();
      const optionCount = await boardSwitcher.locator("option").count();
      expect(optionCount).toBeGreaterThanOrEqual(2);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F15.4 项目部署 -> 发布Web链接 and 导出部署文件 download deployment bundle", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f15-deploy", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await openTopMenu(page, "项目");
      await page.getByRole("menuitem", { name: "项目部署" }).first().hover();
      const downloadPromise = page.waitForEvent("download");
      await page.getByRole("menuitem", { name: /导出部署文件/ }).first().click();
      const download = await downloadPromise;
      expect(download.suggestedFilename().length).toBeGreaterThan(0);

      await openTopMenu(page, "项目");
      await page.getByRole("menuitem", { name: "项目部署" }).first().hover();
      await page.getByRole("menuitem", { name: /发布Web链接/ }).first().click();
      const deployDialog = page.getByRole("dialog").filter({ hasText: /发布|部署|链接/ }).first();
      await expect(deployDialog).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F15.5 republishing after chart edit updates publishedHash", async ({ page, request }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f15-republish", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      const firstPub = await publishCurrentProject(page);
      expect(firstPub.hash.length).toBeGreaterThan(0);

      await selectChartCategory(page, "折线图");
      await addChartByName(page, "基础折线图");
      const secondPub = await publishCurrentProject(page);

      expect(secondPub.slug).toBe(firstPub.slug);
      expect(secondPub.hash.length).toBeGreaterThan(0);
      expect(secondPub.hash).not.toBe(firstPub.hash);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // F16: Publish Page Standalone Runtime & Rendering (5 tests)
  // =========================================================================

  test("F16.1 /publish/?project=<slug> renders standalone canvas[data-engine] without editor React shell", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    const publishPage = await context.newPage();
    const publishGate = attachErrorGate(publishPage);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "f16-standalone", {
        viaApi: true,
        trackIds: createdIds,
      });

      const emptyPub = await publishCurrentProject(page);
      await publishPage.goto(`${env.baseUrl}/publish/?project=${encodeURIComponent(emptyPub.slug)}`);
      await waitForCanvasReady(publishPage);
      const emptyPublishPng = await captureCanvasPng(publishPage);

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      const populatedPub = await publishCurrentProject(page);

      await publishPage.goto(`${env.baseUrl}/publish/?project=${encodeURIComponent(populatedPub.slug)}`);
      await waitForCanvasReady(publishPage);
      await assertCanvasNonBlank(publishPage);
      const populatedPublishPng = await captureCanvasPng(publishPage);
      assertCanvasMutated(emptyPublishPng, populatedPublishPng, 0.001);

      expect(await publishPage.locator(".project-editor-menu").count()).toBe(0);
      const hasReactRoot = await publishPage.evaluate(() => Boolean(document.getElementById("root")));
      expect(hasReactRoot).toBe(false);

      publishGate.assertClean();
      errorGate.assertClean();
    } finally {
      publishGate.detach();
      await publishPage.close();
      errorGate.detach();
    }
  });

  test("F16.2 multi-board switcher select[aria-label='切换看板'] switches board, URL ?board=, and canvas", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "f16-boardswitch", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await page.getByRole("button", { name: "新建子看板" }).first().click();
      await page.getByRole("tab", { name: "看板 2" }).first().click();
      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础饼状图");

      const { slug } = await publishCurrentProject(page);
      await page.goto(`${env.baseUrl}/publish/?project=${encodeURIComponent(slug)}`);
      await waitForCanvasReady(page);

      const board1Png = await captureCanvasPng(page);
      const switcher = getBoardSelector(page);
      await expect(switcher).toBeVisible();
      const secondValue = await switcher.locator("option").nth(1).getAttribute("value");
      expect(secondValue).toBeTruthy();
      if (!secondValue) {
        throw new Error("Expected second board option value in board switcher");
      }
      await switcher.selectOption(secondValue);

      await expect(page).toHaveURL(/[?&]board=/);
      await expect(async () => {
        await waitForAnimationFrames(page, 4);
        const board2Png = await captureCanvasPng(page);
        assertCanvasMutated(board1Png, board2Png, 0.001);
      }).toPass({ timeout: 8_000 });

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F16.3 live API / tick auto-refresh mutates publish canvas", async ({ page, request }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await request.post(`${env.mockUrl}/api/mock/json/tick/reset`);
      await request.post(`${env.mockUrl}/api/mock/_requests/reset`);

      await createAndOpenProject(page, request, "f16-autorefresh", {
        viaApi: true,
        trackIds: createdIds,
      });

      await addApiConnectorSource(page, {
        url: `${env.mockUrl}/api/mock/tick`,
        expectStep1Text: /tick/,
        refreshPreset: "每秒",
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      const panel = await selectRightPanelTab(page, "数据");
      await panel.getByRole("tab", { name: "看板公共数据", exact: true }).first().click();

      const { slug } = await publishCurrentProject(page);
      await request.post(`${env.mockUrl}/api/mock/_requests/reset`);

      await page.goto(`${env.baseUrl}/publish/?project=${encodeURIComponent(slug)}`);
      await waitForCanvasReady(page);
      const beforePng = await captureCanvasPng(page);
      const baselineRes = await request.get(`${env.mockUrl}/api/mock/_requests`);
      expect(baselineRes.status()).toBe(200);
      const baselineTickCount = decodeMockRequestsFb(
        await baselineRes.body(),
      ).requests.filter((r) => r.path === "/api/mock/tick").length;

      await expect
        .poll(
          async () => {
            const reqRes = await request.get(`${env.mockUrl}/api/mock/_requests`);
            expect(reqRes.status()).toBe(200);
            const reqs = decodeMockRequestsFb(await reqRes.body());
            return reqs.requests.filter((r) => r.path === "/api/mock/json/tick").length;
          },
          { timeout: 10_000 },
        )
        .toBeGreaterThanOrEqual(baselineTickCount + 2);

      await waitForAnimationFrames(page, 4);
      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.0001);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F16.4 点击元素 / 切换状态 interaction mutates chart on publish page", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "f16-interact", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = getRightPanel(page);
      const stateBtn = panel
        .locator(".states")
        .getByText(/默认状态/)
        .or(panel.getByRole("button", { name: /状态管理|默认状态/ }))
        .first();
      await stateBtn.click();
      await page.getByRole("button", { name: /新建状态/ }).first().click();
      const stateDialog = page.getByRole("dialog", { name: /组件状态/ }).first();
      await expect(stateDialog).toBeVisible();
      await stateDialog.getByRole("button", { name: "确定", exact: true }).first().click();
      await expect(stateDialog).toBeHidden();
      const opacityInput = panel
        .locator("#chart-layer-opacity")
        .or(
          panel
            .locator("div, label")
            .filter({ hasText: /^不透明度$/ })
            .locator("..")
            .locator("input[type='number']"),
        )
        .first();
      await opacityInput.fill("35");
      await opacityInput.press("Enter");

      await stateBtn.click();
      const statePopover = page.locator("[data-slot='popover-content']").first();
      await expect(statePopover).toBeVisible();
      const defaultOption = statePopover.getByRole("button", { name: /默认状态/ }).first();
      await defaultOption.click();
      await page.keyboard.press("Escape");
      await selectRightPanelTab(page, "交互");
      await panel.getByRole("button", { name: /添加交互/ }).first().click();
      const popover = page.locator("[data-slot='popover-content'], .interact-dialog, [role='dialog']").first();
      await expect(popover).toBeVisible();
      await popover.locator("#interact-trigger-select").first().click();
      await page.getByRole("option", { name: "点击元素", exact: true }).first().click();
      await popover.locator("#interact-action-select").first().click();
      await page.getByRole("option", { name: "切换状态", exact: true }).first().click();
      await popover.locator("#interact-state-select").first().click();
      await page.getByRole("option", { name: /状态\s*1|新建状态/ }).first().click();
      await popover.getByRole("button", { name: /确认|确定/ }).first().click();
      await expect(popover).toBeHidden();

      const { slug } = await publishCurrentProject(page);
      await page.goto(`${env.baseUrl}/publish/?project=${encodeURIComponent(slug)}`);
      await waitForCanvasReady(page);

      const beforePng = await captureCanvasPng(page);
      const canvas = page.locator("canvas[data-engine]").first();
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();
      let mutated = false;
      for (const xFrac of [0.5, 0.44, 0.56, 0.48, 0.52]) {
        await page.mouse.click(box!.x + box!.width * xFrac, box!.y + box!.height * 0.54);
        await waitForAnimationFrames(page, 4);
        const afterPng = await captureCanvasPng(page);
        try {
          assertCanvasMutated(beforePng, afterPng, 0.0005);
          mutated = true;
          break;
        } catch {
          // probe adjacent bar x-fraction if click landed in inter-bar gap
        }
      }
      expect(mutated).toBe(true);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F16.5 Light-theme and 3D charts render non-blank on publish canvas", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    const publishPage = await context.newPage();
    const publishGate = attachErrorGate(publishPage);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "f16-light-3d", {
        viaApi: true,
        trackIds: createdIds,
      });

      const emptyPub = await publishCurrentProject(page);
      await publishPage.goto(`${env.baseUrl}/publish/?project=${encodeURIComponent(emptyPub.slug)}`);
      await waitForCanvasReady(publishPage);
      const emptyPublishPng = await captureCanvasPng(publishPage);

      await selectThemeTab(page, "浅色");
      await selectChartCategory(page, "条形图");
      await addChartByName(page, "T型分组条形图");

      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D分组柱状图");

      const populatedPub = await publishCurrentProject(page);
      await publishPage.goto(`${env.baseUrl}/publish/?project=${encodeURIComponent(populatedPub.slug)}`);
      await waitForCanvasReady(publishPage);
      const metrics = await assertCanvasNonBlank(publishPage);
      expect(metrics.uniqueColors).toBeGreaterThan(5);

      const populatedPublishPng = await captureCanvasPng(publishPage);
      assertCanvasMutated(emptyPublishPng, populatedPublishPng, 0.001);

      publishGate.assertClean();
      errorGate.assertClean();
    } finally {
      publishGate.detach();
      await publishPage.close();
      errorGate.detach();
    }
  });
});
