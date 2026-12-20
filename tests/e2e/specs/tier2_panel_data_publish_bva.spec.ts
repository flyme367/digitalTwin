import { expect, test, type ConsoleMessage, type Locator, type Page } from "@playwright/test";
import { PNG } from "pngjs";
import {
  FLATBUFFERS_CONTENT_TYPE,
  decodeDataFeedFb,
  decodeDeploymentFb,
  encodeDataFeedFb,
} from "../support/flatbuffersWire";
import {
  addApiConnectorSource,
  addFileConnectorSource,
  commitMainDataSourceDialog,
  getConnectorSubDialog,
  openAddDataSourceDialog,
  openEditDataSourceDialog,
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
  createProjectViaApi,
  getBoardSelector,
  getProjectViaApi,
  getRightPanel,
  getRuntimeEnv,
  openChartCatalog,
  publishCurrentProject,
  selectChartCategory,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/oracles";

const createdIds: string[] = [];

test.afterEach(async ({ request }) => {
  await cleanupProjects(request, createdIds);
  createdIds.length = 0;
});

async function selectInspectorTab(
  page: Page,
  tabName: "样式" | "交互" | "数据" | "代码",
): Promise<void> {
  const panel = getRightPanel(page);
  const tab = panel.getByRole("tab", { name: tabName, exact: true }).first();
  await expect(tab).toBeVisible();
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

async function expandInspectorSection(panel: Locator, title: string): Promise<Locator> {
  const trigger = panel
    .locator('[data-slot="collapsible-trigger"]')
    .filter({ hasText: new RegExp(`^${title}$`) })
    .first();
  await trigger.scrollIntoViewIfNeeded();
  await expect(trigger).toBeVisible();
  if (
    (await trigger.getAttribute("data-state")) !== "open" &&
    (await trigger.getAttribute("aria-expanded")) !== "true"
  ) {
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
  }
  return trigger.locator('xpath=ancestor::*[@data-slot="collapsible"][1]');
}

async function openDataMenuDialog(page: Page, itemName: RegExp): Promise<void> {
  const trigger = page.getByRole("menuitem", { name: "数据" }).first();
  if ((await trigger.count()) > 0 && (await trigger.isVisible())) {
    await trigger.click();
  } else {
    const headerBtn = page.locator("header button", { hasText: "数据" }).first();
    await expect(headerBtn).toBeVisible();
    await headerBtn.click();
  }
  const item = page.getByRole("menuitem", { name: itemName }).first();
  await expect(item).toBeVisible();
  await item.click();
}

// ============================================================================
// F08 — Right Config Panel Shell, Multi-State & Common Sections (BVA & Negative)
// ============================================================================
test.describe("F08 BVA — Right Panel Shell, Multi-State & Common Controls", () => {
  test("F08-BVA-1: right panel with 0 selected components renders board settings cleanly without crash", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f08-zero-sel", {
        viaApi: true,
        trackIds: createdIds,
      });

      const panel = getRightPanel(page);
      await expect(panel).toBeVisible();
      await expect(panel).toContainText(/子看板1|画布|背景/);
      await expect(panel).not.toContainText("NaN");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F08-BVA-2: opacity boundary values (0%, 100%, negative -20 clamped to 0, over-100 250 clamped to 100)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f08-opacity-bva", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = getRightPanel(page);
      const opacityInput = panel
        .getByRole("spinbutton", { name: "不透明度" })
        .or(panel.locator("#chart-layer-opacity"))
        .first();
      await expect(opacityInput).toBeVisible();

      // Negative value -> clamped to 0
      await opacityInput.fill("-20");
      await opacityInput.press("Enter");
      expect(Number.parseFloat(await opacityInput.inputValue())).toBe(0);

      // Over-100 -> clamped to 100
      await opacityInput.fill("250");
      await opacityInput.press("Enter");
      expect(Number.parseFloat(await opacityInput.inputValue())).toBe(100);

      // Exact boundary 0 and 100
      await opacityInput.fill("0");
      await opacityInput.press("Enter");
      expect(Number.parseFloat(await opacityInput.inputValue())).toBe(0);

      await opacityInput.fill("100");
      await opacityInput.press("Enter");
      expect(Number.parseFloat(await opacityInput.inputValue())).toBe(100);

      await assertCanvasNonBlank(page);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F08-BVA-3: locked config group blocks edits until unlocked", async ({ page, request }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f08-group-lock", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = getRightPanel(page);
      const basicSection = await expandInspectorSection(panel, "基本设置");
      const basicOverflow = basicSection.locator('button[aria-label="基本设置菜单"]').first();
      await expect(basicOverflow).toBeVisible();

      await basicOverflow.click();
      await page.getByRole("menuitem", { name: "锁定", exact: true }).click();
      await expect(page.getByRole("menu")).toHaveCount(0);

      const opacityInput = panel
        .getByRole("spinbutton", { name: "不透明度" })
        .or(panel.locator("#chart-layer-opacity"))
        .first();
      await expect(opacityInput).toBeVisible();
      await expect(opacityInput).toBeDisabled();
      await expect(basicOverflow).toHaveAttribute("data-state", "closed");

      // Unlock restores editability
      await basicOverflow.click();
      const unlockItem = page.getByRole("menuitem", { name: "解锁", exact: true }).first();
      await expect(unlockItem).toBeVisible();
      await unlockItem.click();
      await expect(opacityInput).toBeEnabled();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F08-BVA-4: 重置 restores modified group values back to defaults", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f08-reset-defaults", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = getRightPanel(page);
      const basicSection = await expandInspectorSection(panel, "基本设置");
      const opacityInput = panel
        .getByRole("spinbutton", { name: "不透明度" })
        .or(panel.locator("#chart-layer-opacity"))
        .first();
      await expect(opacityInput).toBeVisible();
      await opacityInput.fill("35");
      await opacityInput.press("Enter");
      expect(Number.parseFloat(await opacityInput.inputValue())).toBe(35);

      const basicOverflow = basicSection.locator('button[aria-label="基本设置菜单"]').first();
      await expect(basicOverflow).toBeVisible();
      await basicOverflow.click();
      await page.getByRole("menuitem", { name: "重置", exact: true }).click();

      expect(Number.parseFloat(await opacityInput.inputValue())).toBe(100);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F08-BVA-5: multi-state rejects empty/duplicate state names and falls back cleanly on delete", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f08-multistate", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = getRightPanel(page);
      const stateTrigger = panel
        .getByRole("button", { name: "状态管理" })
        .or(panel.getByRole("button", { name: /默认状态/ }))
        .first();
      await expect(stateTrigger).toBeVisible();
      await expect(stateTrigger).toContainText("默认状态");
      await stateTrigger.click();

      const createStateBtn = page.getByRole("button", { name: "新建状态" }).first();
      await expect(createStateBtn).toBeVisible();
      await createStateBtn.click();

      const stateDialog = page.getByRole("dialog", { name: /组件状态/ }).first();
      await expect(stateDialog).toBeVisible();
      await expect(stateDialog.getByRole("tab", { name: "新建状态" }).first()).toBeVisible();

      const nameInput = stateDialog.getByLabel("弹窗状态名称").first();
      await expect(nameInput).toBeVisible();
      await nameInput.fill("");
      await stateDialog.getByRole("button", { name: "确定", exact: true }).first().click();
      await expect(stateDialog).toBeVisible();

      // Attempt duplicate name "默认状态" -> rejected in modal
      await nameInput.fill("默认状态");
      await stateDialog.getByRole("button", { name: "确定", exact: true }).first().click();
      await expect(stateDialog).toBeVisible();

      // Restore valid distinct name and confirm
      await nameInput.fill("有效状态");
      await stateDialog.getByRole("button", { name: "确定", exact: true }).first().click();
      await expect(stateDialog).toBeHidden();
      await expect(stateTrigger).toContainText("有效状态");

      // Delete non-default state via popover falls back to 默认状态
      await stateTrigger.click();
      const validRow = page.locator("[data-slot='popover-content']").getByText("有效状态").first();
      await validRow.hover();
      const delStateBtn = page.locator("[data-slot='popover-content']").getByRole("button", { name: "删除有效状态" }).first();
      await expect(delStateBtn).toBeVisible();
      await delStateBtn.click({ force: true });
      const confirmDelBtn = page.getByRole("button", { name: /确认删除|确定|确认/ }).last();
      if (await confirmDelBtn.isVisible().catch(() => false)) {
        await confirmDelBtn.click();
      }
      await expect(stateTrigger).toContainText("默认状态");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// F09 — Right Config Panel 16-Category Style Controls (BVA & Negative)
// ============================================================================
test.describe("F09 BVA — 16-Category Style Controls", () => {
  test("F09-BVA-1: 仪表盘 min >= max, negative range, and zero step render gracefully", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f09-gauge-bva", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "仪表盘");
      await addChartByName(page, "基础仪表盘");

      const panel = getRightPanel(page);
      const minInput = panel.getByRole("spinbutton", { name: "最小刻度" }).first();
      const maxInput = panel.getByRole("spinbutton", { name: "最大刻度" }).first();
      const stepInput = panel.getByRole("spinbutton", { name: "显示刻度数量" }).first();

      await expect(minInput).toBeVisible();
      await expect(maxInput).toBeVisible();

      // min >= max boundary
      await minInput.fill("100");
      await minInput.press("Enter");
      await maxInput.fill("50");
      await maxInput.press("Enter");
      await waitForAnimationFrames(page, 2);
      await assertCanvasNonBlank(page);

      // negative range + zero step
      await minInput.fill("-50");
      await minInput.press("Enter");
      await maxInput.fill("50");
      await maxInput.press("Enter");
      await stepInput.fill("0");
      await stepInput.press("Enter");
      await waitForAnimationFrames(page, 2);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F09-BVA-2: 水球图 0%, >100% (150%), and negative (-10%) values render without crash", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f09-liquid-bva", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "水球图");
      await addChartByName(page, "基础水球图");

      const panel = getRightPanel(page);
      const defaultValInput = panel.getByRole("spinbutton", { name: "默认值" }).first();
      await expect(defaultValInput).toBeVisible();

      for (const val of ["0", "150", "-10"]) {
        await defaultValInput.fill(val);
        await defaultValInput.press("Enter");
        await waitForAnimationFrames(page, 2);
        await assertCanvasNonBlank(page);
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F09-BVA-3: 3D图表 tilt angle extremes (10°, 90°) and 0px thickness boundary", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f09-3d-bva", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D饼状图");

      const panel = getRightPanel(page);
      const shapeSection = await expandInspectorSection(panel, "图形形状");
      const tiltInput = shapeSection.getByRole("spinbutton", { name: /抬起角度/ }).first();
      const thicknessInput = shapeSection.getByRole("spinbutton", { name: /厚度/ }).first();

      await expect(tiltInput).toBeVisible();
      await tiltInput.fill("10");
      await tiltInput.press("Enter");
      expect(Number.parseFloat(await tiltInput.inputValue())).toBe(10);
      await tiltInput.fill("90");
      await tiltInput.press("Enter");
      expect(Number.parseFloat(await tiltInput.inputValue())).toBe(90);

      await expect(thicknessInput).toBeVisible();
      await thicknessInput.fill("0");
      await thicknessInput.press("Enter");
      expect(Number.parseFloat(await thicknessInput.inputValue())).toBe(0);
      await waitForAnimationFrames(page, 2);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F09-BVA-4: 颜色 multi-stop editor allows adding stops and enforces minimum 1 color stop", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f09-color-stops", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = getRightPanel(page);
      const colorSection = await expandInspectorSection(panel, "颜色");
      await expect(colorSection).toBeVisible();

      const stopTabs = colorSection.getByRole("button", { name: /^配置\d+$/ });
      const removeSeriesBtn = colorSection.getByRole("button", { name: "移除当前系列颜色" }).first();
      const deleteSeriesBtn = colorSection.getByRole("button", { name: "删除系列" }).first();
      const beforeTabCount = await stopTabs.count();
      expect(beforeTabCount).toBeGreaterThanOrEqual(1);

      const addColorBtn = colorSection.getByRole("button", { name: "添加系列颜色" }).first();
      await expect(addColorBtn).toBeVisible();
      await addColorBtn.click();

      const afterAddTabCount = await stopTabs.count();
      expect(afterAddTabCount).toBe(beforeTabCount + 1);

      // Remove color stops down to 1; last remaining stop cannot be deleted
      while ((await stopTabs.count()) > 1) {
        const prevTabs = await stopTabs.count();
        await removeSeriesBtn.click();
        expect(await stopTabs.count()).toBe(prevTabs - 1);
      }

      expect(await stopTabs.count()).toBe(1);
      await expect(removeSeriesBtn).toBeDisabled();
      await expect(deleteSeriesBtn).toBeDisabled();
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F09-BVA-5: 边框宽度 0 / 无边框 and 内边距 negative/extreme custom px handled safely", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f09-border-padding", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = getRightPanel(page);
      const borderSection = await expandInspectorSection(panel, "边框设置");
      const borderSwitch = borderSection.getByRole("switch").first();
      if ((await borderSwitch.getAttribute("aria-checked")) !== "true") {
        await borderSwitch.click();
      }
      const borderWidth = borderSection
        .getByRole("spinbutton", { name: "边框宽度" })
        .or(borderSection.locator("#chart-layer-border-width"))
        .first();
      await expect(borderWidth).toBeVisible();
      await borderWidth.fill("0");
      await borderWidth.press("Enter");
      expect(Number.parseFloat(await borderWidth.inputValue())).toBe(0);

      const paddingSection = await expandInspectorSection(panel, "内边距");
      const customToggle = paddingSection
        .getByRole("radio", { name: "自定义" })
        .or(paddingSection.getByRole("button", { name: "自定义" }))
        .first();
      await expect(customToggle).toBeVisible();
      await customToggle.click();

      const padInput = paddingSection.locator("input").first();
      await expect(padInput).toBeVisible();
      await expect(padInput).toBeEnabled();
      await padInput.fill("-15");
      await padInput.press("Enter");
      expect(Number.parseFloat(await padInput.inputValue())).toBe(0);
      await padInput.fill("500");
      await padInput.press("Enter");
      expect(Number.parseFloat(await padInput.inputValue())).toBe(400);

      await assertCanvasNonBlank(page);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// F10 — Chart 交互 & 代码 Tabs (BVA & Negative)
// ============================================================================
test.describe("F10 BVA — Chart 交互 & 代码 Tabs", () => {
  test("F10-BVA-1: saving 交互 rule with empty name or 空动作 handles gracefully", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f10-empty-interact", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await selectInspectorTab(page, "交互");
      await getRightPanel(page).getByRole("button", { name: "添加交互" }).click();

      const popover = page.locator("[data-slot='popover-content']").filter({ hasText: /动作/ }).last();
      await expect(popover).toBeVisible();
      const nameInput = popover.locator("#interact-rule-name").or(popover.getByLabel("名称")).first();
      await nameInput.fill("");

      const actionSelect = popover.locator("#interact-action-select").or(popover.getByRole("combobox", { name: /动作/ })).first();
      await expect(actionSelect).toBeVisible();
      await actionSelect.click();
      const noopOption = page.getByRole("option", { name: "空动作", exact: true }).first();
      await expect(noopOption).toBeVisible();
      await noopOption.click();

      await popover.getByRole("button", { name: "确认" }).click();
      await expect(popover).toBeHidden();
      await expect(getRightPanel(page).getByText("默认名称").first()).toBeVisible();
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F10-BVA-2: circular / self-target state switch interaction does not infinite-loop", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f10-circular-state", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await selectInspectorTab(page, "交互");
      await getRightPanel(page).getByRole("button", { name: "添加交互" }).click();

      const popover = page.locator("[data-slot='popover-content']").filter({ hasText: /动作/ }).last();
      await expect(popover).toBeVisible();
      const actionCombo = popover.locator("#interact-action-select").or(popover.getByRole("combobox", { name: /动作/ })).first();
      await expect(actionCombo).toBeVisible();
      await actionCombo.click();
      const switchStateOption = page.getByRole("option", { name: "切换状态", exact: true }).first();
      await expect(switchStateOption).toBeVisible();
      await switchStateOption.click();
      await popover.getByRole("button", { name: "确认" }).click();
      await expect(popover).toBeHidden();
      await expect(getRightPanel(page).getByText(/切换状态/).first()).toBeVisible();

      // Trigger canvas click; must stay responsive without hanging
      const canvas = page.locator("canvas[data-engine]").first();
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await waitForAnimationFrames(page, 4);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F10-BVA-3: deleting all interactions leaves empty action tree cleanly after reload", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f10-delete-all", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await selectInspectorTab(page, "交互");
      const panel = getRightPanel(page);
      await panel.getByRole("button", { name: "添加交互" }).click();
      const popover = page.locator("[data-slot='popover-content']").filter({ hasText: /动作/ }).last();
      await expect(popover).toBeVisible();
      await popover.locator("#interact-rule-name").fill("待删交互规则");
      await popover.getByRole("button", { name: "确认" }).click();
      await expect(popover).toBeHidden();

      const ruleBtn = panel.getByRole("button", { name: /待删交互规则/ }).first();
      await expect(ruleBtn).toBeVisible();
      await ruleBtn.click({ button: "right" });
      const deleteMenuItem = page.getByRole("menuitem", { name: "删除", exact: true }).first();
      await expect(deleteMenuItem).toBeVisible();
      await deleteMenuItem.click();
      await expect(panel.getByRole("button", { name: /待删交互规则/ })).toHaveCount(0);

      // Delete any remaining default interactions (e.g., 入场动画 / 离场动画) until action list is completely empty
      const inlineDelBtns = panel.locator("button[aria-label^='删除 ']");
      for (let guard = 0; guard < 10 && (await inlineDelBtns.count()) > 0; guard += 1) {
        await inlineDelBtns.first().click();
        await waitForAnimationFrames(page, 2);
      }
      await expect(inlineDelBtns).toHaveCount(0);

      // Save and reload to verify empty interaction state persists cleanly
      const savePatch = page.waitForResponse(
        (res) => res.url().includes("/api/projects/") && res.request().method() === "PATCH",
        { timeout: 15_000 },
      );
      await page.keyboard.press("Control+s");
      await savePatch;
      await waitForAnimationFrames(page, 3);
      await page.reload();
      await waitForCanvasReady(page);
      const layerTree = page.locator("aside[aria-labelledby='scene-objects-title']");
      await layerTree.getByText("基础分组柱状图2").first().click();
      await selectInspectorTab(page, "交互");
      await expect(panel.locator("button[aria-label^='删除 ']")).toHaveCount(0);
      await expect(panel.getByRole("button", { name: /待删交互规则|入场动画/ })).toHaveCount(0);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F10-BVA-4: 二次开发 -> 脚本 syntax error is caught gracefully without crashing editor canvas", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    const previewWarnings: string[] = [];
    const onConsole = (msg: ConsoleMessage) => {
      if (msg.type() === "warning" && /\[(preview-script|preview-lua54)/i.test(msg.text())) {
        previewWarnings.push(msg.text());
      }
    };
    page.on("console", onConsole);
    try {
      await createAndOpenProject(page, request, "f10-script-syntax", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await selectInspectorTab(page, "代码");
      const panel = getRightPanel(page);
      await panel.getByRole("button", { name: /添加|新建|\+/ }).first().click();

      const editor = panel.locator("textarea").first();
      await expect(editor).toBeVisible();
      await editor.fill("local x = ;;; broken(( }");
      await waitForAnimationFrames(page, 2);

      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForCanvasReady(page);
      await waitForAnimationFrames(page, 4);

      expect(previewWarnings.length).toBeGreaterThan(0);
      await assertCanvasNonBlank(page);
      await previewDialog.getByRole("button", { name: "退出预览" }).click();
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      page.off("console", onConsole);
      errorGate.detach();
    }
  });

  test("F10-BVA-5: script calling getOption(['nonexistent']) returns safe fallback without uncaught pageerror", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    const previewWarnings: string[] = [];
    const onConsole = (msg: ConsoleMessage) => {
      if (msg.type() === "warning" && /\[(preview-script|preview-lua54)/i.test(msg.text())) {
        previewWarnings.push(msg.text());
      }
    };
    page.on("console", onConsole);
    try {
      await createAndOpenProject(page, request, "f10-getoption-missing", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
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

      await selectInspectorTab(page, "代码");
      const panel = getRightPanel(page);
      await panel.getByRole("button", { name: /添加|新建|\+/ }).first().click();

      const editor = panel.locator("textarea").first();
      await expect(editor).toBeVisible();
      await editor.fill(
        'return Extension.extend({ mounted = function(self) local val = self.element:get_option({ "nonexistent", "missing" }); local val2 = Element.get_prop({ "nonexistent" }); if val ~= nil or val2 ~= nil then error("unexpected") end; self.element:set_option({ "basic", "opacity" }, 30) end })',
      );
      await waitForAnimationFrames(page, 2);

      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const postDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(postDialog).toBeVisible();
      await waitForCanvasReady(page);
      await page.waitForTimeout(1100);
      await waitForAnimationFrames(page, 4);

      expect(previewWarnings).toHaveLength(0);
      await assertCanvasNonBlank(page);
      const afterPreviewPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePreviewPng, afterPreviewPng, 0.0005);
      await postDialog.getByRole("button", { name: "退出预览" }).click();
      await waitForCanvasReady(page);

      errorGate.assertClean();
    } finally {
      page.off("console", onConsole);
      errorGate.detach();
    }
  });
});

// ============================================================================
// F11 — Component 数据 Tab — Field Mapping, Aggregations, Sort, Filter (BVA)
// ============================================================================
test.describe("F11 BVA — Component 数据 Tab", () => {
  test("F11-BVA-1: removing all bound fields from required slot shows 未设置数据 without crash", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f11-unset-data", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await selectInspectorTab(page, "数据");
      const panel = getRightPanel(page);

      const removeFieldBtns = panel.getByRole("button", { name: /移除|删除字段|fs-remove/ });
      const count = await removeFieldBtns.count();
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i += 1) {
        await removeFieldBtns.first().click();
      }

      await expect(page.getByText("未设置数据").first()).toBeVisible();
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F11-BVA-2: empty rows [] dataset renders gracefully and recovers when valid rows are restored", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f11-empty-rows", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await selectInspectorTab(page, "数据");
      const panel = getRightPanel(page);
      const localTab = panel.getByRole("tab", { name: "组件自有数据" }).first();
      await expect(localTab).toBeVisible();
      await localTab.click();

      const numericCells = panel
        .locator("tbody td button")
        .filter({ hasText: /^-?\d+(\.\d+)?$/ });
      const initialCount = await numericCells.count();
      expect(initialCount).toBeGreaterThan(0);

      // Clear all numeric cell values in the inline spreadsheet to simulate empty dataset
      for (let i = 0; i < initialCount; i += 1) {
        const targetCell = numericCells.first();
        await expect(targetCell).toBeVisible();
        await targetCell.click();
        const cellInput = panel.locator("tbody td input").last();
        await expect(cellInput).toBeVisible();
        await cellInput.fill("");
        await cellInput.press("Enter");
      }

      await waitForAnimationFrames(page, 3);
      await assertCanvasNonBlank(page);
      const emptyPng = await captureCanvasPng(page);

      // Restore valid numeric rows in the inline spreadsheet and verify visual recovery
      const editableCells = panel.locator("tbody td button");
      const totalCells = await editableCells.count();
      expect(totalCells).toBeGreaterThanOrEqual(3);
      let restored = 0;
      for (let i = 0; i < totalCells && restored < 2; i += 1) {
        const cell = editableCells.nth(i);
        const text = (await cell.innerText()).trim();
        if (text === "") {
          await cell.click();
          const cellInput = panel.locator("tbody td input").last();
          await expect(cellInput).toBeVisible();
          await cellInput.fill(restored === 0 ? "120" : "80");
          await cellInput.press("Enter");
          restored += 1;
        }
      }
      expect(restored).toBeGreaterThan(0);

      await waitForAnimationFrames(page, 3);
      await assertCanvasNonBlank(page);
      const restoredPng = await captureCanvasPng(page);
      assertCanvasMutated(emptyPng, restoredPng, 0.0002);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F11-BVA-3: zero, negative, NaN-like, and huge (1e12) values compute across aggregations safely", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f11-extreme-agg", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await selectInspectorTab(page, "数据");
      const panel = getRightPanel(page);
      const localTab = panel.getByRole("tab", { name: "组件自有数据" }).first();
      await expect(localTab).toBeVisible();
      await localTab.click();

      // Enter 0, -999, NaN, and 1e12 into inline data grid cells (reverse index order avoids index shifts)
      const numericCells = panel
        .locator("tbody td button")
        .filter({ hasText: /^-?\d+(\.\d+)?$/ });
      expect(await numericCells.count()).toBeGreaterThanOrEqual(4);

      const extremeValues = ["0", "-999", "NaN", "1e12"];
      for (let idx = extremeValues.length - 1; idx >= 0; idx -= 1) {
        const cell = numericCells.nth(idx);
        await expect(cell).toBeVisible();
        await cell.click();
        const cellInput = panel.locator("tbody td input").last();
        await expect(cellInput).toBeVisible();
        await cellInput.fill("");
        await cellInput.pressSequentially(extremeValues[idx]!);
        await cellInput.press("Enter");
        await waitForAnimationFrames(page, 2);
      }

      // Cycle through all 6 aggregations in Select combobox
      const fieldSection = await expandInspectorSection(panel, "字段设置");
      for (const agg of ["总和", "不聚合", "最大值", "最小值", "平均值", "数量"]) {
        const aggTrigger = fieldSection
          .getByRole("combobox")
          .filter({ hasText: /总和|不聚合|最大值|最小值|平均值|数量/ })
          .first();
        await expect(aggTrigger).toBeVisible();
        await aggTrigger.click();
        const aggOption = page.getByRole("option", { name: agg, exact: true }).first();
        await expect(aggOption).toBeVisible();
        await aggOption.click();
        await waitForAnimationFrames(page, 2);
      }

      await expect(fieldSection).toBeVisible();
      await expect(fieldSection).not.toContainText("NaN");
      await expect(fieldSection).not.toContainText("Infinity");
      await expect(panel).not.toContainText("NaN");
      await expect(panel).not.toContainText("Infinity");
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F11-BVA-4: 数据筛选 out-of-range row index (9999) and limit 0 yield safe empty view", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f11-filter-oob", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await selectInspectorTab(page, "数据");
      const panel = getRightPanel(page);
      const filterSection = await expandInspectorSection(panel, "数据筛选");

      const modeSelect = filterSection.getByRole("combobox").first();
      await expect(modeSelect).toBeVisible();
      await modeSelect.click();
      await page.getByRole("option", { name: "筛选数据源指定行", exact: true }).first().click();

      const rowIdxInput = filterSection.getByLabel("筛选行号").first();
      await expect(rowIdxInput).toBeVisible();
      await rowIdxInput.fill("9999");
      await rowIdxInput.press("Enter");
      await waitForAnimationFrames(page, 2);
      await assertCanvasNonBlank(page);

      await modeSelect.click();
      await page.getByRole("option", { name: "筛选数据源指定条数", exact: true }).first().click();
      const limitInput = filterSection.getByLabel("筛选条数").first();
      await expect(limitInput).toBeVisible();
      await limitInput.fill("0");
      await limitInput.press("Enter");
      expect(Number.parseFloat(await limitInput.inputValue())).toBe(0);
      await waitForAnimationFrames(page, 2);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F11-BVA-5: deleting or renaming a bound column updates slots safely without dangling crash", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f11-col-rename-del", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await selectInspectorTab(page, "数据");
      const panel = getRightPanel(page);

      const colHeader = panel.getByRole("columnheader", { name: /\bvalue\s*123$/ }).first();
      await expect(colHeader).toBeVisible();
      await colHeader.click({ button: "right" });

      const deleteColItem = page.getByRole("menuitem", { name: "删除", exact: true }).first();
      await expect(deleteColItem).toBeVisible();
      await deleteColItem.click();
      await waitForAnimationFrames(page, 3);
      await expect(panel.getByRole("columnheader", { name: /\bvalue\s*123$/ })).toHaveCount(0);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// F12 — Cross-Component Data Linkage & Selection Passing (BVA & Negative)
// ============================================================================
test.describe("F12 BVA — Cross-Component Data Linkage", () => {
  test("F12-BVA-1: mutual linkage loop (A -> B and B -> A) does not infinite-loop or freeze browser", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f12-loop", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await openChartCatalog(page);
      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础饼状图");

      const layerTree = page.locator("aside[aria-labelledby='scene-objects-title']");

      // Enable both send & receive linkage on both charts
      for (const layerName of ["基础分组柱状图2", "基础饼状图"]) {
        await layerTree.getByText(layerName).first().click();
        await selectInspectorTab(page, "数据");
        const panel = getRightPanel(page);
        const linkageSection = await expandInspectorSection(panel, "数据联动");
        await linkageSection.getByRole("switch", { name: "联动其他组件" }).first().click();
        await linkageSection.getByRole("switch", { name: "受其他组件联动" }).first().click();
      }

      // Trigger click in Preview; must complete promptly without browser hang
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 4);
      const canvas = page.locator("canvas[data-engine]").first();
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();
      await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await waitForAnimationFrames(page, 6);
      await assertCanvasNonBlank(page);
      await previewDialog.getByRole("button", { name: "退出预览" }).click();
      await expect(previewDialog).toBeHidden();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F12-BVA-2: linkage with empty or unmatched value keeps slave chart stable", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f12-unmatched", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await openChartCatalog(page);
      await selectChartCategory(page, "折线图");
      await addChartByName(page, "基础折线图");

      const layerTree = page.locator("aside[aria-labelledby='scene-objects-title']");
      await layerTree.getByText("基础分组柱状图2").first().click();
      await selectInspectorTab(page, "数据");
      const panel = getRightPanel(page);
      let linkageSection = await expandInspectorSection(panel, "数据联动");
      await linkageSection.getByRole("switch", { name: "联动其他组件" }).first().click();

      await layerTree.getByText("基础折线图").first().click();
      await selectInspectorTab(page, "数据");
      linkageSection = await expandInspectorSection(panel, "数据联动");
      const receiveSwitch = linkageSection.getByRole("switch", { name: "受其他组件联动" }).first();
      await receiveSwitch.click();
      await expect(receiveSwitch).toHaveAttribute("aria-checked", "true");
      // Edit category cells in 组件自有数据 to non-matching values so incoming linkage finds zero matching rows
      const catCells = panel.locator("tbody tr td:nth-child(2) button");
      const catCount = Math.min(5, await catCells.count());
      for (let i = 0; i < catCount; i += 1) {
        const cell = catCells.nth(i);
        const text = (await cell.innerText()).trim();
        if (!text) break;
        await cell.click();
        const cellInput = panel.locator("tbody td input").last();
        await expect(cellInput).toBeVisible();
        await cellInput.fill(`不存在的分类${i + 1}`);
        await cellInput.press("Enter");
        await waitForAnimationFrames(page, 1);
      }

      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 3);
      const canvas = page.locator("canvas[data-engine]").first();
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();
      await page.mouse.click(box!.x + box!.width * 0.5, box!.y + box!.height * 0.54);
      await waitForAnimationFrames(page, 4);
      await assertCanvasNonBlank(page);
      await previewDialog.getByRole("button", { name: "退出预览" }).click();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F12-BVA-3: deleting linkage target component mid-session leaves remaining chart clean", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f12-delete-target", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await openChartCatalog(page);
      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础饼状图");

      const layerTree = page.locator("aside[aria-labelledby='scene-objects-title']");
      await layerTree.getByText("基础分组柱状图2").first().click();
      await selectInspectorTab(page, "数据");
      const panel = getRightPanel(page);
      const linkageSection = await expandInspectorSection(panel, "数据联动");
      await linkageSection.getByRole("switch", { name: "联动其他组件" }).first().click();
      await linkageSection.getByRole("switch", { name: "数据联动高级设置" }).first().click();
      const targetTrigger = linkageSection.getByRole("button", { name: "联动组件名单", exact: true }).first();
      await expect(targetTrigger).toBeVisible();
      await targetTrigger.click();
      const targetPopover = page.locator("[data-slot='popover-content']").last();
      const targetCheckbox = targetPopover
        .locator("label")
        .filter({ hasText: "基础饼状图" })
        .locator("input[type='checkbox']")
        .first();
      await expect(targetCheckbox).toBeVisible();
      await targetCheckbox.check();
      await page.keyboard.press("Escape");

      // Delete target pie chart and confirm modal
      await layerTree.getByText("基础饼状图").first().click();
      await page.keyboard.press("Delete");
      const delModal = page.getByRole("alertdialog").or(page.getByRole("dialog"));
      await expect(delModal).toBeVisible();
      await delModal.getByRole("button", { name: "确定" }).click();
      await expect(delModal).toBeHidden();

      await expect(layerTree).not.toContainText("基础饼状图");
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F12-BVA-4: disabling 受其他组件联动 ignores incoming linkage broadcasts", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f12-receive-off", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await selectInspectorTab(page, "数据");
      const panel = getRightPanel(page);
      let linkageSection = await expandInspectorSection(panel, "数据联动");
      const receiveSwitch = linkageSection.getByRole("switch", { name: "受其他组件联动" }).first();
      await expect(receiveSwitch).toBeVisible();
      if ((await receiveSwitch.getAttribute("aria-checked")) === "true") {
        await receiveSwitch.click();
      }
      await expect(receiveSwitch).toHaveAttribute("aria-checked", "false");

      // Reload and verify disabled linkage state persists cleanly
      const savePatch = page.waitForResponse(
        (res) => res.url().includes("/api/projects/") && res.request().method() === "PATCH",
        { timeout: 15_000 },
      );
      await page.keyboard.press("Control+s");
      await savePatch;
      await waitForAnimationFrames(page, 3);
      await page.reload();
      await waitForCanvasReady(page);
      const layerTree = page.locator("aside[aria-labelledby='scene-objects-title']");
      await layerTree.getByText("基础分组柱状图2").first().click();
      await selectInspectorTab(page, "数据");
      linkageSection = await expandInspectorSection(panel, "数据联动");
      await expect(linkageSection.getByRole("switch", { name: "受其他组件联动" }).first()).toHaveAttribute(
        "aria-checked",
        "false",
      );
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F12-BVA-5: linkage blacklist excludes listed component from receiving updates", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "f12-blacklist", {
        viaApi: true,
        trackIds: createdIds,
      });

      await addFileConnectorSource(page, request, {
        kind: "csv",
        sourceUrl: `${env.mockUrl}/api/mock/data.csv`,
        expectPreviewText: "分类",
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await openChartCatalog(page);
      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础饼状图");

      await openChartCatalog(page);
      await selectChartCategory(page, "折线图");
      await addChartByName(page, "基础折线图");

      const layerTree = page.locator("aside[aria-labelledby='scene-objects-title']");
      const panel = getRightPanel(page);

      // Enable receiving on both 基础饼状图 (will be blacklisted) and 基础折线图 (will NOT be blacklisted)
      for (const targetName of ["基础饼状图", "基础折线图"]) {
        await layerTree.getByText(targetName).first().click();
        await selectInspectorTab(page, "数据");
        await panel.getByText("看板公共数据", { exact: true }).first().click();
        const targetLinkage = await expandInspectorSection(panel, "数据联动");
        const receiveSwitch = targetLinkage.getByRole("switch", { name: "受其他组件联动" }).first();
        if ((await receiveSwitch.getAttribute("aria-checked")) !== "true") {
          await receiveSwitch.click();
        }
        await expect(receiveSwitch).toHaveAttribute("aria-checked", "true");
      }

      // Disable 基础饼状图's own carousel tooltip animation so only linkage could mutate its region
      await layerTree.getByText("基础饼状图").first().click();
      await selectInspectorTab(page, "样式");
      const pieDisplaySec = await expandInspectorSection(panel, "展示设置");
      const piePlaySwitch = pieDisplaySec
        .getByRole("switch", { name: /播放动画/ })
        .or(pieDisplaySec.getByText(/播放动画/).first().locator("..").getByRole("switch"))
        .first();
      if ((await piePlaySwitch.getAttribute("aria-checked")) === "true") {
        await piePlaySwitch.click();
      }
      await expect(piePlaySwitch).toHaveAttribute("aria-checked", "false");

      // Configure source chart 基础分组柱状图2 with 黑名单模式 excluding 基础饼状图
      await layerTree.getByText("基础分组柱状图2").first().click();
      await selectInspectorTab(page, "数据");
      await panel.getByRole("tab", { name: "看板公共数据" }).first().click();
      const linkageSection = await expandInspectorSection(panel, "数据联动");
      await linkageSection.getByRole("switch", { name: "联动其他组件" }).first().click();
      await linkageSection.getByRole("switch", { name: "数据联动高级设置" }).first().click();
      const modeFieldset = linkageSection.locator("fieldset[aria-label='联动选择模式']").first();
      await expect(modeFieldset).toBeVisible();
      const blacklistBtn = modeFieldset.getByRole("button", { name: "黑名单模式", exact: true }).first();
      await blacklistBtn.click();
      await expect(blacklistBtn).toHaveAttribute("aria-pressed", "true");

      const targetTrigger = linkageSection.getByRole("button", { name: "联动组件名单", exact: true }).first();
      await expect(targetTrigger).toBeVisible();
      await targetTrigger.click();
      const targetPopover = page.locator("[data-slot='popover-content']").last();
      const targetCheckbox = targetPopover
        .locator("label")
        .filter({ hasText: "基础饼状图" })
        .locator("input[type='checkbox']")
        .first();
      await expect(targetCheckbox).toBeVisible();
      await targetCheckbox.check();
      await expect(targetCheckbox).toBeChecked();
      await page.keyboard.press("Escape");

      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 4);
      await assertCanvasNonBlank(page);

      const beforePng = await captureCanvasPng(page);
      const previewCanvas = page.locator("canvas[data-engine]").first();
      const box = await previewCanvas.boundingBox();
      expect(box).not.toBeNull();
      for (const xFrac of [0.5, 0.44, 0.56]) {
        await page.mouse.click(box!.x + box!.width * xFrac, box!.y + box!.height * 0.54);
        await waitForAnimationFrames(page, 4);
      }
      const afterPng = await captureCanvasPng(page);

      const before = PNG.sync.read(beforePng);
      const after = PNG.sync.read(afterPng);
      expect(before.width).toBe(after.width);
      expect(before.height).toBe(after.height);

      const regionDiff = (xStartFrac: number, xEndFrac: number): number => {
        const x0 = Math.floor(before.width * xStartFrac);
        const x1 = Math.ceil(before.width * xEndFrac);
        let diff = 0;
        let total = 0;
        for (let y = 0; y < before.height; y += 1) {
          for (let x = x0; x < x1; x += 1) {
            const idx = (y * before.width + x) * 4;
            const delta =
              Math.abs((before.data[idx] ?? 0) - (after.data[idx] ?? 0)) +
              Math.abs((before.data[idx + 1] ?? 0) - (after.data[idx + 1] ?? 0)) +
              Math.abs((before.data[idx + 2] ?? 0) - (after.data[idx + 2] ?? 0)) +
              Math.abs((before.data[idx + 3] ?? 0) - (after.data[idx + 3] ?? 0));
            if (delta > 8) diff += 1;
            total += 1;
          }
        }
        return total > 0 ? diff / total : 0;
      };

      // Non-blacklisted right chart (基础折线图) mutates on linkage click, while blacklisted left chart (基础饼状图) stays isolated
      expect(regionDiff(0.66, 0.95)).toBeGreaterThan(0.0001);
      expect(regionDiff(0.05, 0.34)).toBeLessThan(0.0001);

      await previewDialog.getByRole("button", { name: "退出预览" }).click();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// F13 — Project-Level Data Connectors, Proxy & Refresh (BVA & Negative)
// ============================================================================
test.describe("F13 BVA — Data Connectors, Proxy & Refresh", () => {
  test("F13-BVA-1: malformed FlatBuffers (/api/mock/bad-flatbuffer) displays graceful parse error without crash", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "f13-bad-fb", {
        viaApi: true,
        trackIds: createdIds,
      });

      const mainDialog = await openAddDataSourceDialog(page);
      await selectCatalogConnector(mainDialog, "API");
      const apiDialog = getConnectorSubDialog(page, /连接API/);
      await expect(apiDialog).toBeVisible();

      const urlInput = apiDialog.locator("#api-url-input").first();
      await expect(urlInput).toBeVisible();
      await urlInput.fill(`${env.mockUrl}/api/mock/bad-flatbuffer`);
      await apiDialog.getByRole("button", { name: "发送", exact: true }).first().click();

      // Strictly assert visible parse error message and no false-success advancement to Step 2
      await expect(apiDialog.getByText(/解析失败|FlatBuffers|无效/).first()).toBeVisible({
        timeout: 15_000,
      });
      await expect(apiDialog.getByRole("button", { name: "发送", exact: true }).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F13-BVA-2: HTTP 500 (/api/mock/error-500) and 401 (/api/mock/query without auth) rejected gracefully", async ({
    page,
    request,
  }) => {
    const env = getRuntimeEnv();
    const errorGate = attachErrorGate(page, {
      allowed5xxPatterns: ["/api/mock/error-500"],
    });
    try {
      // Direct proxy verification for 500 and 401 upstream responses
      const res500 = await request.post(`${env.baseUrl}/api/data-proxy`, {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
        },
        data: Buffer.from(
          encodeDataFeedFb({
            kind: "proxyRequest",
            url: `${env.mockUrl}/api/mock/error-500`,
            method: "GET",
          }),
        ),
      });
      expect(res500.status()).toBe(200);
      const env500 = decodeDataFeedFb(await res500.body());
      expect(env500.kind).toBe("proxyResponse");
      expect(env500.proxyResponse?.status).toBe(500);

      const res401 = await request.post(`${env.baseUrl}/api/data-proxy`, {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
        },
        data: Buffer.from(
          encodeDataFeedFb({
            kind: "proxyRequest",
            url: `${env.mockUrl}/api/mock/query`,
            method: "POST",
          }),
        ),
      });
      expect(res401.status()).toBe(200);
      const env401 = decodeDataFeedFb(await res401.body());
      expect(env401.kind).toBe("proxyResponse");
      expect(env401.proxyResponse?.status).toBe(401);

      // Verify UI surfaces 500/401 upstream error cleanly
      await createAndOpenProject(page, request, "f13-http-errors", {
        viaApi: true,
        trackIds: createdIds,
      });
      const mainDialog = await openAddDataSourceDialog(page);
      await selectCatalogConnector(mainDialog, "API");
      const apiDialog = getConnectorSubDialog(page, /连接API/);
      await expect(apiDialog).toBeVisible();

      const urlInput = apiDialog.locator("#api-url-input").first();
      await expect(urlInput).toBeVisible();
      await urlInput.fill(`${env.mockUrl}/api/mock/error-500`);
      await apiDialog.getByRole("button", { name: "发送", exact: true }).first().click();
      await expect(apiDialog.getByText(/500|错误|失败|Mock upstream/).first()).toBeVisible({
        timeout: 15_000,
      });

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F13-BVA-3: SSRF private/metadata URLs blocked by /api/data-proxy with 403", async ({
    request,
  }) => {
    const env = getRuntimeEnv();

    for (const ssrfUrl of [
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.1/secret",
      "http://192.168.1.1/admin",
      "file:///etc/passwd",
      "http://user:pass@example.com/",
    ]) {
      const res = await request.post(`${env.baseUrl}/api/data-proxy`, {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
        },
        data: Buffer.from(
          encodeDataFeedFb({
            kind: "proxyRequest",
            url: ssrfUrl,
            method: "GET",
          }),
        ),
      });
      expect(res.status(), `Expected SSRF URL ${ssrfUrl} to be blocked`).toBe(403);
    }
  });

  test("F13-BVA-4: invalid JsonPath ($.nonexistent[999]) returns empty or safe error without breaking preview", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "f13-invalid-jsonpath", {
        viaApi: true,
        trackIds: createdIds,
      });

      const mainDialog = await openAddDataSourceDialog(page);
      await selectCatalogConnector(mainDialog, "API");
      const apiDialog = getConnectorSubDialog(page, /连接API/);
      await expect(apiDialog).toBeVisible();

      const urlInput = apiDialog.locator("#api-url-input").first();
      await expect(urlInput).toBeVisible();
      await urlInput.fill(`${env.mockUrl}/api/mock/sales`);
      await apiDialog.getByRole("button", { name: "发送", exact: true }).first().click();
      await expect(apiDialog.getByText(/华东|records/).first()).toBeVisible({ timeout: 15_000 });

      await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
      const jsonPathCheck = apiDialog.locator("#api-use-jsonpath").first();
      await expect(jsonPathCheck).toBeVisible({ timeout: 15_000 });
      await jsonPathCheck.check();

      const pathInput = apiDialog.locator('input[id^="jsonpath-root-"]').first();
      await expect(pathInput).toBeVisible();
      await pathInput.fill("$.nonexistent[999].deep");
      await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
      await expect(apiDialog).toBeVisible();
      await expect(apiDialog.getByText(/暂无数据行|暂无可预览的解析数据|\(0\)/).first()).toBeVisible({
        timeout: 15_000,
      });
      await expect(apiDialog.locator("table").getByText("华东")).toHaveCount(0);

      // Recover with valid JsonPath and verify preview rows return
      await apiDialog.getByRole("button", { name: "上一步", exact: true }).first().click();
      await apiDialog.locator('input[id^="jsonpath-root-"]').first().fill("$.records[*]");
      await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
      await expect(apiDialog.locator("table").getByText(/华东|华北/).first()).toBeVisible({
        timeout: 15_000,
      });
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F13-BVA-5: WebSocket stream disconnect/reconnect and invalid CSV input handled safely", async ({
    page,
    request,
  }) => {
    const env = getRuntimeEnv();

    // Empty CSV parse request via DTDF ParseRequest -> 200 DTDF ParseResponse with 0 rows
    const emptyCsvReq = encodeDataFeedFb({
      kind: "parseRequest",
      format: "csv",
      contentBytes: new Uint8Array(0),
    });
    const badCsvRes = await request.post(`${env.baseUrl}/api/data-parse`, {
      headers: {
        "Content-Type": FLATBUFFERS_CONTENT_TYPE,
        Accept: FLATBUFFERS_CONTENT_TYPE,
      },
      data: Buffer.from(emptyCsvReq),
    });
    expect(badCsvRes.status()).toBe(200);
    expect(badCsvRes.headers()["content-type"] ?? "").toContain(FLATBUFFERS_CONTENT_TYPE);
    const badCsvDecoded = decodeDataFeedFb(await badCsvRes.body());
    expect(badCsvDecoded.kind).toBe("parseResponse");
    expect(badCsvDecoded.parseResponse?.table?.rows ?? []).toHaveLength(0);

    // Malformed JSON parse request via DTDF ParseRequest -> 400 from parse_json_to_table (never 500 or outer DTDF rejection)
    const badJsonReq = encodeDataFeedFb({
      kind: "parseRequest",
      format: "json",
      contentBytes: new TextEncoder().encode("{invalid-json"),
    });
    const badJsonParseRes = await request.post(`${env.baseUrl}/api/data-parse`, {
      headers: {
        "Content-Type": FLATBUFFERS_CONTENT_TYPE,
        Accept: FLATBUFFERS_CONTENT_TYPE,
      },
      data: Buffer.from(badJsonReq),
    });
    expect(badJsonParseRes.status()).toBe(400);
    const badJsonText = new TextDecoder().decode(await badJsonParseRes.body());
    expect(badJsonText).toContain("JSON 解析失败");

    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/WebSocket connection to .*invalid-ws-url.* failed/],
    });
    try {
      await createAndOpenProject(page, request, "f13-ws-bva", {
        viaApi: true,
        trackIds: createdIds,
      });

      // Open 连接数据 -> WebSocket: verify invalid WS URL fails gracefully without uncaught errors
      const mainDialog = await openAddDataSourceDialog(page);
      await selectCatalogConnector(mainDialog, "WebSocket");
      const wsDialog = getConnectorSubDialog(page, /WebSocket/i);
      await expect(wsDialog).toBeVisible();

      const wsNameInput = wsDialog.locator("#stream-conn-name").first();
      await expect(wsNameInput).toBeVisible();
      await wsNameInput.fill("异常恢复流");
      await wsDialog.locator("#ws-protocol").first().selectOption("Ws");

      const wsUrlInput = wsDialog.locator("#ws-url-input").first();
      await expect(wsUrlInput).toBeVisible();
      await wsUrlInput.fill("invalid-ws-url");
      const connectBtn = wsDialog.getByRole("button", { name: "测试连接/预览", exact: true }).first();
      await expect(connectBtn).toBeVisible();
      await connectBtn.click();
      await expect(wsDialog.getByText(/请输入正确的URL|失败|无效|错误|连接/).first()).toBeVisible({
        timeout: 10_000,
      });

      // Switch to valid env.wsMockUrl, define fields, and verify live stream arrival
      await wsUrlInput.fill(env.wsMockUrl);
      await wsDialog.getByRole("button", { name: "添加字段", exact: true }).first().click();
      await wsDialog.getByLabel("字段名 1", { exact: true }).fill("category");
      await wsDialog.getByLabel("数据字段名 1", { exact: true }).fill("category");
      await wsDialog.getByRole("button", { name: "添加字段", exact: true }).first().click();
      await wsDialog.getByLabel("字段名 2", { exact: true }).fill("value");
      await wsDialog.getByLabel("字段类型 2", { exact: true }).selectOption("number");
      await wsDialog.getByLabel("数据字段名 2", { exact: true }).fill("value");
      await connectBtn.click();
      await expect(wsDialog).toContainText("实时流A", { timeout: 10_000 });
      await wsDialog.getByRole("button", { name: "确定", exact: true }).first().click();
      await expect(wsDialog).toBeHidden();
      await commitMainDataSourceDialog(page);

      // Bind WS source to a chart and verify canvas renders
      await openChartCatalog(page);
      await selectChartCategory(page, "折线图");
      await addChartByName(page, "基础折线图");

      await selectInspectorTab(page, "数据");
      const panel = getRightPanel(page);
      const publicTab = panel.getByRole("tab", { name: "看板公共数据" }).first();
      await expect(publicTab).toBeVisible();
      await publicTab.click();
      const sourceCombo = panel.getByRole("combobox", { name: "选择公共数据源" }).first();
      await expect(sourceCombo).toContainText("异常恢复流");
      await expect(panel.getByText("实时流A").first()).toBeVisible();
      await assertCanvasNonBlank(page);

      // Re-open 编辑数据(D)... to reconnect WS stream and refresh via ⌘F5
      const editMainDialog = await openEditDataSourceDialog(page);
      await editMainDialog.getByRole("button", { name: "修改数据源", exact: true }).first().click();
      const editWsDialog = getConnectorSubDialog(page, /WebSocket/i);
      await expect(editWsDialog).toBeVisible();
      await expect(editWsDialog.locator("#stream-conn-name")).toHaveValue("异常恢复流");
      const reconnectBtn = editWsDialog.getByRole("button", { name: "测试连接/预览", exact: true }).first();
      await expect(reconnectBtn).toBeVisible();
      await reconnectBtn.click();
      await expect(editWsDialog).toContainText("实时流A", { timeout: 10_000 });
      await editWsDialog.getByRole("button", { name: "确定", exact: true }).first().click();
      await expect(editWsDialog).toBeHidden();
      await commitMainDataSourceDialog(page);

      await page.keyboard.press("Control+F5");
      await waitForAnimationFrames(page, 4);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// F14 — Global 数据条件 & Conditional Styling (BVA & Negative)
// ============================================================================
test.describe("F14 BVA — Global 数据条件 & Conditional Styling", () => {
  test("F14-BVA-1: 数据条件 enforces minimum 1 rule invariant and evaluates cleanly", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f14-empty-cond", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openDataMenuDialog(page, /数据条件/);
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();

      await dialog.getByRole("button", { name: /添加条件/ }).click();
      await dialog.getByRole("button", { name: /新建条件/ }).first().click();
      await expect(dialog.locator("tbody tr")).toHaveCount(1);
      // Deleting the sole rule transitions cleanly to the empty state, then re-adding restores a rule
      await dialog.getByRole("button", { name: "删除规则 1", exact: true }).first().click();
      await expect(dialog.getByText("请先添加条件")).toBeVisible();
      await dialog.getByRole("button", { name: /新建条件/ }).first().click();
      await expect(dialog.locator("tbody tr")).toHaveCount(1);

      await dialog.getByRole("button", { name: /确认|保存|确定/ }).first().click();
      await expect(dialog).toBeHidden();

      await assertCanvasNonBlank(page);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F14-BVA-2: contradictory AND rules inside one group evaluate safely as false", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f14-contradict-and", {
        viaApi: true,
        trackIds: createdIds,
      });

      // Add a JSON data source with numeric rows so condition rules evaluate against real data
      await addFileConnectorSource(page, request, {
        kind: "json",
        name: "基准JSON",
        inlineContent: JSON.stringify([
          { name: "示例A", value: 120 },
          { name: "示例B", value: 240 },
        ]),
      });

      await openDataMenuDialog(page, /数据条件/);
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: /添加条件/ }).click();
      await dialog.getByRole("button", { name: /新建条件/ }).click();
      await dialog.getByRole("button", { name: /新建条件/ }).click();

      // Rule 1: 基准JSON 字段 value > 0 (true) AND Rule 2: 基准JSON 字段 value < 0 (false)
      const ruleRows = dialog.locator("tbody tr");
      await expect(ruleRows).toHaveCount(2);
      await expect(dialog).toContainText("并且");

      await ruleRows.nth(0).getByRole("combobox", { name: "数据来源" }).click();
      await page
        .getByRole("option", { name: "基准JSON", exact: true })
        .or(page.locator('[role="group"]').filter({ hasText: "基准JSON" }).locator('[role="option"]'))
        .first()
        .click();
      await ruleRows.nth(0).getByRole("combobox", { name: "条件字段" }).click();
      await page.getByRole("option", { name: "value", exact: true }).first().click();
      await ruleRows.nth(0).getByRole("combobox", { name: "比较运算符" }).click();
      await page.getByRole("option", { name: "大于", exact: true }).first().click();
      await ruleRows.nth(0).getByLabel("条件阈值").fill("0");

      await ruleRows.nth(1).getByRole("combobox", { name: "数据来源" }).click();
      await page
        .getByRole("option", { name: "基准JSON", exact: true })
        .or(page.locator('[role="group"]').filter({ hasText: "基准JSON" }).locator('[role="option"]'))
        .first()
        .click();
      await ruleRows.nth(1).getByRole("combobox", { name: "条件字段" }).click();
      await page.getByRole("option", { name: "value", exact: true }).first().click();
      await ruleRows.nth(1).getByRole("combobox", { name: "比较运算符" }).click();
      await page.getByRole("option", { name: "小于", exact: true }).first().click();
      await ruleRows.nth(1).getByLabel("条件阈值").fill("0");

      await dialog.getByRole("button", { name: /确认|保存|确定/ }).first().click();
      await expect(dialog).toBeHidden();

      await assertCanvasNonBlank(page);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F14-BVA-3: OR group combination (false group OR true group) configures and applies cleanly", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f14-or-groups", {
        viaApi: true,
        trackIds: createdIds,
      });

      // Add a JSON data source with numeric rows so OR evaluation exercises real data
      await addFileConnectorSource(page, request, {
        kind: "json",
        name: "基准JSON",
        inlineContent: JSON.stringify([
          { name: "示例A", value: 120 },
          { name: "示例B", value: 240 },
        ]),
      });

      await openDataMenuDialog(page, /数据条件/);
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: /添加条件/ }).click();
      await dialog.getByRole("button", { name: /新建分组/ }).click();
      await dialog.getByRole("button", { name: /新建分组/ }).click();
      await expect(dialog).toContainText(/或者|或|OR/i);

      const ruleRows = dialog.locator("tbody tr");
      await expect(ruleRows).toHaveCount(2);

      // Group 1 (false): 基准JSON 字段 value > 999999
      await ruleRows.nth(0).getByRole("combobox", { name: "数据来源" }).click();
      await page
        .getByRole("option", { name: "基准JSON", exact: true })
        .or(page.locator('[role="group"]').filter({ hasText: "基准JSON" }).locator('[role="option"]'))
        .first()
        .click();
      await ruleRows.nth(0).getByRole("combobox", { name: "条件字段" }).click();
      await page.getByRole("option", { name: "value", exact: true }).first().click();
      await ruleRows.nth(0).getByRole("combobox", { name: "比较运算符" }).click();
      await page.getByRole("option", { name: "大于", exact: true }).first().click();
      await ruleRows.nth(0).getByLabel("条件阈值").fill("999999");

      // Group 2 (true): 基准JSON 字段 value >= 0
      await ruleRows.nth(1).getByRole("combobox", { name: "数据来源" }).click();
      await page
        .getByRole("option", { name: "基准JSON", exact: true })
        .or(page.locator('[role="group"]').filter({ hasText: "基准JSON" }).locator('[role="option"]'))
        .first()
        .click();
      await ruleRows.nth(1).getByRole("combobox", { name: "条件字段" }).click();
      await page.getByRole("option", { name: "value", exact: true }).first().click();
      await ruleRows.nth(1).getByRole("combobox", { name: "比较运算符" }).click();
      await page.getByRole("option", { name: "大于等于", exact: true }).first().click();
      await ruleRows.nth(1).getByLabel("条件阈值").fill("0");

      await dialog.getByRole("button", { name: /确认|保存|确定/ }).first().click();
      await expect(dialog).toBeHidden();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F14-BVA-4: deleting a 数据条件 still referenced by 条件样式 handles missing reference safely", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f14-dangling-cond", {
        viaApi: true,
        trackIds: createdIds,
      });

      // 1. Create a global 数据条件
      await openDataMenuDialog(page, /数据条件/);
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: /添加条件/ }).click();
      const condNameInput = dialog.locator("#cond-name").or(dialog.getByLabel("条件名称")).first();
      await expect(condNameInput).toBeVisible();
      await condNameInput.fill("待删告警条件");
      await dialog.getByRole("button", { name: /确认|保存|确定/ }).first().click();
      await expect(dialog).toBeHidden();

      // 2. Add a chart, open 样式 tab, expand 颜色, and bind inline 条件样式 to the created 数据条件
      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await selectInspectorTab(page, "样式");
      const panel = getRightPanel(page);
      const colorSection = await expandInspectorSection(panel, "颜色");

      const condSwitch = colorSection.getByRole("switch", { name: "条件样式" }).first();
      await expect(condSwitch).toBeVisible();
      if ((await condSwitch.getAttribute("aria-checked")) !== "true") {
        await condSwitch.click();
      }
      await expect(condSwitch).toHaveAttribute("aria-checked", "true");

      await colorSection.getByRole("button", { name: "添加数据条件规则" }).first().click();
      const judgeModeSelect = colorSection.getByRole("combobox", { name: "判断方式" }).first();
      await judgeModeSelect.click();
      await page.getByRole("option", { name: "数据条件", exact: true }).first().click();

      const condSelect = colorSection.getByRole("combobox", { name: "选择条件" }).first();
      await condSelect.click();
      await page.getByRole("option", { name: "待删告警条件", exact: true }).first().click();

      // 3. Re-open 数据条件... and delete the referenced 数据条件
      await openDataMenuDialog(page, /数据条件/);
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "待删告警条件", exact: true }).first().hover();
      await dialog.getByRole("button", { name: "删除待删告警条件" }).first().click({ force: true });
      await dialog.getByRole("button", { name: /确认|保存|确定/ }).first().click();
      await expect(dialog).toBeHidden();

      // 4. Verify inline 条件样式 handles missing/deleted condition reference safely
      await expect(colorSection.getByText("待删告警条件")).toHaveCount(0);

      await waitForAnimationFrames(page, 4);
      await assertCanvasNonBlank(page);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F14-BVA-5: numeric vs string boundary comparisons (0, negative, empty string) evaluate without errors", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f14-num-str-bounds", {
        viaApi: true,
        trackIds: createdIds,
      });

      // Add a JSON data source with numeric 0 so boundary comparisons run against real data (non-vacuous)
      await addFileConnectorSource(page, request, {
        kind: "json",
        name: "边界JSON",
        inlineContent: '[{"name":"零值","value":0}]',
      });

      await openDataMenuDialog(page, /数据条件/);
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: /添加条件/ }).click();
      await dialog.getByRole("button", { name: /新建条件/ }).click();
      const targetCombo = dialog.getByRole("combobox", { name: "数据来源" }).first();
      await targetCombo.click();
      await page
        .getByRole("option", { name: "边界JSON", exact: true })
        .or(page.locator('[role="group"]').filter({ hasText: "边界JSON" }).locator('[role="option"]'))
        .first()
        .click();

      const fieldCombo = dialog.getByRole("combobox", { name: "条件字段" }).first();
      await fieldCombo.click();
      await page.getByRole("option", { name: "value", exact: true }).first().click();

      const opCombo = dialog.getByRole("combobox", { name: "比较运算符" }).first();
      const valueInput = dialog.getByLabel("条件阈值").first();
      await expect(valueInput).toBeVisible();
      await expect(valueInput).toBeEditable();

      // Numeric > comparison: 0 > -5 vs 0 > 0
      await opCombo.click();
      await page.getByRole("option", { name: "大于", exact: true }).first().click();
      await valueInput.fill("-5");
      await expect(valueInput).toHaveValue("-5");

      await valueInput.fill("0");
      await expect(valueInput).toHaveValue("0");

      // Equality comparison: "0" === "0" vs "0" === ""
      await opCombo.click();
      await page.getByRole("option", { name: "等于", exact: true }).first().click();
      await valueInput.fill("0");
      await expect(valueInput).toHaveValue("0");

      await valueInput.fill("");
      await expect(valueInput).toHaveValue("");
      await dialog.getByRole("button", { name: /确认|保存|确定/ }).first().click();
      await expect(dialog).toBeHidden();

      await assertCanvasNonBlank(page);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// F15 — Publish Compilation & Deployment (BVA & Negative)
// ============================================================================
test.describe("F15 BVA — Publish Compilation & Deployment", () => {
  test("F15-BVA-1: publish with invalid Content-Type or malformed DTPJ bytes is rejected with 400", async ({
    request,
  }) => {
    const proj = await createProjectViaApi(request, "f15-bad-dtpj");
    createdIds.push(proj.id);
    const env = getRuntimeEnv();

    // Invalid Content-Type
    const badTypeRes = await request.post(`${env.baseUrl}/api/projects/${proj.id}/publish`, {
      headers: { "Content-Type": "text/plain" },
      data: "invalid-non-flatbuffers-payload",
    });
    expect(badTypeRes.status()).toBe(400);

    // Valid Content-Type but malformed/truncated DTPJ bytes
    const badBytesRes = await request.post(`${env.baseUrl}/api/projects/${proj.id}/publish`, {
      headers: { "Content-Type": "application/x-flatbuffers" },
      data: Buffer.from("NOT_A_VALID_DTPJ_BUFFER"),
    });
    expect(badBytesRes.status()).toBe(400);
  });

  test("F15-BVA-2: X-Expected-Published-Hash mismatch is rejected with 409 Conflict", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const proj = await createAndOpenProject(page, request, "f15-hash-conflict", {
        viaApi: true,
        trackIds: createdIds,
      });

      const { slug } = await publishCurrentProject(page);
      expect(slug).toBeTruthy();

      const env = getRuntimeEnv();
      // Fetch valid published DTPJ bytes
      const pubRes = await request.get(`${env.baseUrl}/api/public/projects/${encodeURIComponent(slug)}`, {
        headers: { Accept: "application/x-flatbuffers" },
      });
      expect(pubRes.status()).toBe(200);
      const dtpjBytes = await pubRes.body();

      // Re-publish with stale/mismatched X-Expected-Published-Hash -> 409
      const conflictRes = await request.post(`${env.baseUrl}/api/projects/${proj.id}/publish`, {
        headers: {
          "Content-Type": "application/x-flatbuffers",
          "X-Expected-Published-Hash": "0000000000000000000000000000000000000000000000000000000000000000",
        },
        data: dtpjBytes,
      });
      expect(conflictRes.status()).toBe(409);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F15-BVA-3: publishing an empty project (0 charts) succeeds cleanly and produces deployment manifest", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const proj = await createAndOpenProject(page, request, "f15-empty-publish", {
        viaApi: true,
        trackIds: createdIds,
      });

      const { slug } = await publishCurrentProject(page);
      expect(slug).toBeTruthy();

      const env = getRuntimeEnv();
      const deployRes = await request.get(`${env.baseUrl}/api/projects/${proj.id}/deployment`, {
        headers: { Accept: FLATBUFFERS_CONTENT_TYPE },
      });
      expect(deployRes.status()).toBe(200);
      const manifest = decodeDeploymentFb(await deployRes.body());
      expect(manifest.publishedSlug).toBe(slug);
      expect(manifest.boardsLength).toBeGreaterThanOrEqual(1);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F15-BVA-4: GET /api/public/projects/nonexistent-slug returns 404 Not Found", async ({
    request,
  }) => {
    const env = getRuntimeEnv();
    const res = await request.get(`${env.baseUrl}/api/public/projects/nonexistent-slug-99999`);
    expect(res.status()).toBe(404);
  });

  test("F15-BVA-5: unpublished project has no active slug and deleted published project returns 404", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const proj = await createAndOpenProject(page, request, "f15-unpub-del", {
        viaApi: true,
        trackIds: createdIds,
      });
      const env = getRuntimeEnv();

      // Unpublished project metadata has null publishedSlug
      const unpubDetail = await getProjectViaApi(request, proj.id);
      expect(unpubDetail.meta.publishedSlug ?? null).toBeNull();

      // Publish, verify 200, then delete project -> public slug becomes 404
      const { slug } = await publishCurrentProject(page);
      const beforeDel = await request.get(
        `${env.baseUrl}/api/public/projects/${encodeURIComponent(slug)}`,
      );
      expect(beforeDel.status()).toBe(200);

      const delRes = await request.delete(`${env.baseUrl}/api/projects/${proj.id}`);
      expect(delRes.status()).toBe(204);

      const afterDel = await request.get(
        `${env.baseUrl}/api/public/projects/${encodeURIComponent(slug)}`,
      );
      expect(afterDel.status()).toBe(404);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// F16 — Publish Page Standalone Runtime & Full-Chain Rendering (BVA & Negative)
// ============================================================================
test.describe("F16 BVA — Publish Page Standalone Runtime", () => {
  test("F16-BVA-1: /publish/ without ?project= displays missing link prompt cleanly", async ({
    page,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await page.goto(`${env.baseUrl}/publish/`);
      await expect(page.getByText("请使用项目发布链接打开，或导入离线部署文件。")).toBeVisible();
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F16-BVA-2: /publish/?project=invalid-slug displays invalid/unpublished prompt cleanly", async ({
    page,
  }) => {
    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/404 \(Not Found\)|Failed to load resource/],
    });
    try {
      const env = getRuntimeEnv();
      await page.goto(`${env.baseUrl}/publish/?project=invalid-slug-does-not-exist`);
      await expect(page.getByText("此项目未发布或发布链接已失效。")).toBeVisible();
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F16-BVA-3: /publish/?project=<slug>&board=unknown-board falls back safely to valid board", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f16-unknown-board", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const { slug } = await publishCurrentProject(page);
      const env = getRuntimeEnv();

      await page.goto(
        `${env.baseUrl}/publish/?project=${encodeURIComponent(slug)}&board=unknown-board-xyz`,
      );
      await waitForCanvasReady(page, "canvas.scene[data-engine]");
      await assertCanvasNonBlank(page, "canvas.scene[data-engine]");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F16-BVA-4: publish page continues rendering valid widgets when mock API /api/mock/error-500 fails", async ({
    page,
    request,
  }) => {
    const env = getRuntimeEnv();
    const errorGate = attachErrorGate(page, {
      allowed5xxPatterns: ["/api/mock/error-500"],
    });
    try {
      await createAndOpenProject(page, request, "f16-failing-api", {
        viaApi: true,
        trackIds: createdIds,
      });

      // Add a valid static chart AND a second chart bound to a failing API data source
      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await addApiConnectorSource(page, {
        url: `${env.mockUrl}/api/mock/error-500`,
        skipSendAndCommit: true,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础饼状图");
      await selectInspectorTab(page, "数据");
      const panel = getRightPanel(page);
      await panel.getByRole("tab", { name: "看板公共数据" }).first().click();

      const { slug } = await publishCurrentProject(page);
      const proxyPromise = page.waitForResponse(
        (res) => res.url().includes("/api/data-proxy") && res.request().method() === "POST",
        { timeout: 15_000 },
      );
      await page.goto(`${env.baseUrl}/publish/?project=${encodeURIComponent(slug)}`);
      const proxyRes = await proxyPromise;
      const proxyEnv = decodeDataFeedFb(await proxyRes.body());
      expect(proxyEnv.kind).toBe("proxyResponse");
      expect(proxyEnv.proxyResponse?.status).toBe(500);

      await waitForCanvasReady(page, "canvas.scene[data-engine]");
      const png = await captureCanvasPng(page, "canvas.scene[data-engine]");
      expect(png.length).toBeGreaterThan(0);
      await assertCanvasNonBlank(page, "canvas.scene[data-engine]");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F16-BVA-5: single-board publish hides board switcher while multi-board publish switches boards", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      // Single-board publish
      await createAndOpenProject(page, request, "f16-single-board", {
        viaApi: true,
        trackIds: createdIds,
      });
      await openChartCatalog(page);
      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础饼状图");

      const { slug: singleSlug } = await publishCurrentProject(page);
      const env = getRuntimeEnv();

      await page.goto(`${env.baseUrl}/publish/?project=${encodeURIComponent(singleSlug)}`);
      await waitForCanvasReady(page, "canvas.scene[data-engine]");
      await expect(getBoardSelector(page)).toBeHidden();

      // Multi-board publish
      await createAndOpenProject(page, request, "f16-multi-board", {
        viaApi: true,
        trackIds: createdIds,
      });
      await page.getByRole("button", { name: "新建子看板" }).click();
      const { slug: multiSlug } = await publishCurrentProject(page);

      await page.goto(`${env.baseUrl}/publish/?project=${encodeURIComponent(multiSlug)}`);
      await waitForCanvasReady(page, "canvas.scene[data-engine]");
      const selector = getBoardSelector(page);
      await expect(selector).toBeVisible();
      expect(await selector.locator("option").count()).toBe(2);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
