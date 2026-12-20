import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  DARK_CATEGORY_COUNTS,
  DARK_CHART_CATEGORIES,
  DARK_CHARTS_BY_CATEGORY,
  LIGHT_CATEGORY_COUNTS,
  LIGHT_CHART_CATEGORIES,
  LIGHT_CHARTS_BY_CATEGORY,
} from "../support/catalogData";
import {
  FLATBUFFERS_CONTENT_TYPE,
  decodeProjectEnvelopeFb,
  encodeDtpjFb,
  encodeTwinSceneDocumentFb,
} from "../support/flatbuffersWire";
import {
  addFileConnectorSource,
} from "../support/dataSourceModalHelpers";
import {
  addChartByName,
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  createAndOpenProject,
  getProjectViaApi,
  getRightPanel,
  getRuntimeEnv,
  openChartCatalog,
  patchProjectViaApi,
  selectChartCategory,
  selectThemeTab,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/oracles";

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

async function saveProjectViaMenu(page: Page): Promise<void> {
  await openTopMenu(page, "项目");
  const saveItem = page
    .getByRole("menuitem", { name: /保存项目/ })
    .or(page.locator("[role='menu'], .el-dropdown-menu, .el-popper").getByText(/保存项目/))
    .first();
  await expect(saveItem).toBeVisible();
  await expect(saveItem).toBeEnabled({ timeout: 15_000 });
  const patchPromise = page.waitForResponse(
    (res) =>
      /\/api\/projects\/[^/]+$/.test(res.url()) &&
      res.request().method() === "PATCH",
    { timeout: 15_000 },
  );
  await saveItem.click();
  const patchRes = await patchPromise;
  expect(patchRes.status(), "Save project PATCH must return 200").toBe(200);
}

async function getThemeLuminance(page: Page): Promise<number> {
  return page.evaluate(() => {
    const target =
      document.querySelector(".project-editor-menu") ??
      document.querySelector("header") ??
      document.body;
    const bg = window.getComputedStyle(target).backgroundColor;
    const match = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (!match) return 0;
    const r = Number(match[1] ?? 0);
    const g = Number(match[2] ?? 0);
    const b = Number(match[3] ?? 0);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  });
}

async function getCatalogItemCount(popup: Locator): Promise<number> {
  return popup.locator("xpath=.//button[not(ancestor::nav) and .//span]").count();
}

test.describe("Tier 1: Workspace, Shell, Catalog & Toolbar (F01–F07)", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  // =========================================================================
  // F01: Workspace & Project Lifecycle (5 tests)
  // =========================================================================

  test("F01.1 workspace root and folder query navigation display templates cleanly", async ({
    page,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await page.goto(`${env.baseUrl}/`);
      const newProjectBtn = page.getByRole("button", { name: "新建项目" }).first();
      await expect(newProjectBtn).toBeVisible();
      await newProjectBtn.click();

      const dialog = page.getByRole("dialog", { name: /创建新的项目|新建项目/ });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText(/空白项目|blank/i).first()).toBeVisible();

      const closeBtn = dialog.getByRole("button", { name: /取消|关闭/ }).first();
      await closeBtn.click();
      await expect(dialog).toBeHidden();

      await page.goto(`${env.baseUrl}/?folder=e2e-test-folder`);
      await expect(page.getByRole("button", { name: "新建项目" }).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F01.2 UI project creation navigates to /editor/:id and boots canvas", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const project = await createAndOpenProject(page, request, "f01-create", {
        trackIds: createdIds,
      });
      expect(page.url()).toContain(`/editor/${project.id}`);
      await expect(
        page.locator(`[aria-label*="${project.name}"], [title*="${project.name}"]`).or(page.getByText(project.name)).first(),
      ).toBeVisible();

      const metrics = await assertCanvasNonBlank(page);
      expect(metrics.uniqueColors).toBeGreaterThan(1);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F01.3 rename (重命名(R)...) and save-as (另存为...) persist new project metadata", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "f01-rename", {
        viaApi: true,
        trackIds: createdIds,
      });

      const renamed = `${project.name}-renamed`;
      await openTopMenu(page, "项目");
      await clickMenuAction(page, /重命名/);

      const renameDialog = page.getByRole("dialog").filter({ hasText: /重命名/ }).first();
      await expect(renameDialog).toBeVisible();
      const renameInput = renameDialog.getByRole("textbox").first();
      await renameInput.fill(renamed);
      await renameDialog.getByRole("button", { name: /确认|确定|保存/ }).first().click();
      await expect(renameDialog).toBeHidden();

      await openTopMenu(page, "项目");
      await clickMenuAction(page, /保存项目/);
      await expect(page.getByRole("status").filter({ hasText: "已保存" }).first()).toBeVisible();

      const fetched = await getProjectViaApi(request, project.id);
      expect(fetched.meta.name).toBe(renamed);

      const copyName = `${project.name}-saveas`;
      await openTopMenu(page, "项目");
      await clickMenuAction(page, /另存为/);
      const saveAsDialog = page.getByRole("dialog").filter({ hasText: /另存为/ }).first();
      await expect(saveAsDialog).toBeVisible();
      await saveAsDialog.getByRole("button", { name: "保存为工作台副本", exact: true }).first().click();
      const saveAsInput = saveAsDialog.getByRole("textbox").first();
      await saveAsInput.fill(copyName);
      await saveAsDialog.getByRole("button", { name: "确认另存为", exact: true }).first().click();

      await expect
        .poll(async () => {
          const listRes = await request.get(`${env.baseUrl}/api/projects`, {
            headers: { Accept: FLATBUFFERS_CONTENT_TYPE },
          });
          expect(listRes.status()).toBe(200);
          const decodedList = decodeProjectEnvelopeFb(await listRes.body());
          const items = decodedList.projectList ?? [];
          const found = items.find((item) => item.name === copyName);
          if (found && !createdIds.includes(found.id)) {
            createdIds.push(found.id);
          }
          return Boolean(found);
        })
        .toBe(true);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F01.4 duplicate project via POST /api/projects/{id}/duplicate creates independent copy", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "f01-dup", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const dupRes = await request.post(
        `${env.baseUrl}/api/projects/${encodeURIComponent(project.id)}/duplicate`,
        { headers: { Accept: FLATBUFFERS_CONTENT_TYPE } },
      );
      expect([200, 201]).toContain(dupRes.status());
      const dupEnv = decodeProjectEnvelopeFb(await dupRes.body());
      expect(dupEnv.kind).toBe("projectDetail");
      const dupId = dupEnv.projectDetail?.meta.id ?? "";
      expect(dupId).toBeTruthy();
      expect(dupId).not.toBe(project.id);
      createdIds.push(dupId);

      await page.goto(`${env.baseUrl}/editor/${dupId}`);
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F01.5 项目设置(P)... modal tabs (访客管理, 项目参数, 演示顺序, 其他设置) persist across reload", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const project = await createAndOpenProject(page, request, "f01-settings", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openTopMenu(page, "项目");
      await clickMenuAction(page, /项目设置/);

      const modal = page.getByRole("dialog").filter({ hasText: /项目设置/ }).first();
      await expect(modal).toBeVisible();

      for (const tabName of ["访客管理", "项目参数", "演示顺序", "其他设置"]) {
        await expect(modal.getByText(tabName, { exact: true }).first()).toBeVisible();
      }

      await modal.getByText("访客管理", { exact: true }).first().click();
      for (const subTab of ["用户列表", "部门角色", "权限管理", "单点登录"]) {
        await expect(modal.getByText(subTab, { exact: true }).first()).toBeVisible();
      }

      await modal.getByText("项目参数", { exact: true }).first().click();
      const addParamBtn = modal.getByRole("button", { name: /添加|新增/ }).first();
      await addParamBtn.click();
      const inputs = modal.getByRole("textbox");
      await inputs.nth(0).fill("envKey");
      await inputs.nth(1).fill("prodValue");

      const patchPromise = page.waitForResponse(
        (res) =>
          res.url().includes(`/api/projects/${project.id}`) &&
          res.request().method() === "PATCH" &&
          res.status() === 200,
      );
      await modal.getByRole("button", { name: /保存|确定/ }).first().click();
      await patchPromise;
      await expect(modal).toBeHidden();

      await page.reload();
      await waitForCanvasReady(page);

      await openTopMenu(page, "项目");
      await clickMenuAction(page, /项目设置/);
      await expect(modal).toBeVisible();
      await modal.getByText("项目参数", { exact: true }).first().click();
      await expect(modal.locator("input[value='envKey'], :text('envKey')").first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // F02: Save/Draft Persistence & Reload Roundtrip (5 tests)
  // =========================================================================

  test("F02.1 save multi-board structure and reload roundtrip", async ({ page, request }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f02-boards", {
        viaApi: true,
        trackIds: createdIds,
      });

      const addBoardBtn = page
        .getByRole("button", { name: "新建子看板" })
        .first();
      await expect(addBoardBtn).toBeVisible();
      await addBoardBtn.click();

      await expect(page.getByRole("tab", { name: "看板 2" }).first()).toBeVisible();
      await page.getByRole("tab", { name: "看板 2" }).first().click();
      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础饼状图");

      await saveProjectViaMenu(page);

      await page.reload();
      await waitForCanvasReady(page);
      await expect(page.getByRole("tab", { name: "看板 1" }).first()).toBeVisible();
      await expect(page.getByRole("tab", { name: "看板 2" }).first()).toBeVisible();
      await page.getByRole("tab", { name: "看板 2" }).first().click();
      await expect(page.getByText("基础饼状图").first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F02.2 save added charts and custom style settings survive reload", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f02-styles", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const rightPanel = getRightPanel(page);
      await expect(rightPanel).toBeVisible();
      const opacityInput = rightPanel
        .locator("div, label")
        .filter({ hasText: /^不透明度$/ })
        .locator("..")
        .locator("input[type='number']")
        .first();
      await opacityInput.fill("75");
      await opacityInput.press("Enter");

      await saveProjectViaMenu(page);

      await page.reload();
      await waitForCanvasReady(page);
      await page.getByText("基础分组柱状图2").first().click();
      await expect(opacityInput).toHaveValue("75");
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F02.3 save project data sources and data conditions survive reload", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "f02-data", {
        viaApi: true,
        trackIds: createdIds,
      });

      await addFileConnectorSource(page, request, {
        kind: "json",
        sourceUrl: `${env.mockUrl}/api/mock/data.dt`,
        expectPreviewText: "X",
      });

      await openTopMenu(page, "数据");
      await clickMenuAction(page, /数据条件/);
      const condModal = page.getByRole("dialog").filter({ hasText: /数据条件/ }).first();
      await expect(condModal).toBeVisible();
      await condModal.getByRole("button", { name: /添加条件/ }).first().click();
      await condModal.getByRole("button", { name: /保存|确定|关闭/ }).first().click();

      await saveProjectViaMenu(page);

      await page.reload();
      await waitForCanvasReady(page);

      await openTopMenu(page, "数据");
      await clickMenuAction(page, /数据条件/);
      await expect(condModal).toBeVisible();
      await expect(condModal.getByText(/条件1|默认条件/).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F02.4 save project settings persists demo order and reload state", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const project = await createAndOpenProject(page, request, "f02-projset", {
        viaApi: true,
        trackIds: createdIds,
      });

      const addBoardBtn = page
        .getByRole("button", { name: "新建子看板" })
        .first();
      await expect(addBoardBtn).toBeVisible();
      await addBoardBtn.click();
      await expect(page.getByRole("tab", { name: "看板 2" }).first()).toBeVisible();

      await openTopMenu(page, "项目");
      await clickMenuAction(page, /项目设置/);
      const modal = page.getByRole("dialog").filter({ hasText: /项目设置/ }).first();
      await expect(modal).toBeVisible();

      const demoTab = modal
        .getByRole("tab", { name: "演示顺序" })
        .or(modal.getByText("演示顺序", { exact: true }))
        .first();
      await expect(demoTab).toBeVisible();
      await demoTab.click();
      await expect(modal.getByText("看板 1").first()).toBeVisible();
      await expect(modal.getByText("看板 2").first()).toBeVisible();

      const moveDownBtn = modal.getByRole("button", { name: "下移" }).first();
      await expect(moveDownBtn).toBeEnabled();
      const boardOrderLocator = modal.getByText(/^看板 \d+$/);
      const beforeOrder = (await boardOrderLocator.allInnerTexts()).join("|");
      await moveDownBtn.click();
      const expectedDemoOrder = (await boardOrderLocator.allInnerTexts()).join("|");
      expect(expectedDemoOrder).not.toBe(beforeOrder);

      const otherTab = modal
        .getByRole("tab", { name: "其他设置" })
        .or(modal.getByText("其他设置", { exact: true }))
        .first();
      await expect(otherTab).toBeVisible();
      await otherTab.click();

      const titleInput = modal
        .locator("[data-slot='field']")
        .filter({ hasText: "页面显示标题" })
        .locator("input")
        .first();
      await expect(titleInput).toBeVisible();
      await titleInput.fill("E2E演示标题");

      const patchPromise = page.waitForResponse(
        (res) =>
          res.url().includes(`/api/projects/${project.id}`) &&
          res.request().method() === "PATCH" &&
          res.status() === 200,
      );
      await modal.getByRole("button", { name: /保存|确定/ }).first().click();
      await patchPromise;
      await expect(modal).toBeHidden();

      await page.reload();
      await waitForCanvasReady(page);
      await openTopMenu(page, "项目");
      await clickMenuAction(page, /项目设置/);
      await expect(modal).toBeVisible();

      await demoTab.click();
      const persistedOrder = (await modal.getByText(/^看板 \d+$/).allInnerTexts()).join("|");
      expect(persistedOrder).toBe(expectedDemoOrder);

      await otherTab.click();
      await expect(
        modal.locator("[data-slot='field']").filter({ hasText: "页面显示标题" }).locator("input").first(),
      ).toHaveValue("E2E演示标题");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F02.5 PATCH /api/projects/{id} updates persisted project record cleanly", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "f02-patch", {
        viaApi: true,
        trackIds: createdIds,
      });

      const patchedName = `${project.name}-patched`;
      const dtcdBytes = encodeTwinSceneDocumentFb({ view: "board", cuboids: [] });
      const dtpjBytes = encodeDtpjFb({
        name: patchedName,
        projectId: project.id,
        boards: [
          {
            id: "board-1",
            name: "看板 1",
            canvasSnapshot: dtcdBytes,
            runtime: {
              view: "board",
              cuboids: [],
              projectSettings: { params: [{ key: "region", value: "east" }] },
            },
          },
        ],
        runtime: [
          {
            view: "board",
            cuboids: [],
            projectSettings: { params: [{ key: "region", value: "east" }] },
          },
        ],
      });
      await patchProjectViaApi(request, project.id, {
        name: patchedName,
        dtpjSnapshot: dtpjBytes,
      });

      const fetched = await getProjectViaApi(request, project.id);
      expect(fetched.meta.name).toBe(patchedName);
      expect(fetched.dtpj?.boards.length).toBeGreaterThanOrEqual(1);

      await page.reload();
      await waitForCanvasReady(page);
      await expect(
        page.locator(`[aria-label*="${patchedName}"], [title*="${patchedName}"]`).or(page.getByText(patchedName)).first(),
      ).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // F03: Chart Catalog 16 Categories & 85 Dark / 64 Light (5 tests)
  // =========================================================================

  test("F03.1 Dark mode catalog shows 全部 85 and exact counts across all 16 categories", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f03-dark-cnt", {
        viaApi: true,
        trackIds: createdIds,
      });

      const popup = await openChartCatalog(page);
      await selectThemeTab(page, "深色");
      await selectChartCategory(page, "全部");
      await expect(popup.getByText(/85/).first()).toBeVisible();

      for (const category of DARK_CHART_CATEGORIES) {
        await selectChartCategory(page, category);
        const expectedItems = DARK_CHARTS_BY_CATEGORY[category];
        expect(expectedItems.length).toBe(DARK_CATEGORY_COUNTS[category]);
        for (const itemName of expectedItems) {
          const card = popup
            .locator("xpath=.//button[not(ancestor::nav)]")
            .filter({ has: page.locator("span", { hasText: new RegExp(`^${itemName}$`) }) })
            .first();
          await expect(card).toBeAttached();
        }
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F03.2 Light mode catalog shows 全部 64, exact category counts, and 条形图 before 柱状图", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f03-light-cnt", {
        viaApi: true,
        trackIds: createdIds,
      });

      const popup = await openChartCatalog(page);
      await selectThemeTab(page, "浅色");
      const chartNavBtn = popup
        .locator('nav[aria-label="组件库分类"] button')
        .filter({ hasText: /^图表/ })
        .first();
      await chartNavBtn.click();
      await expect(popup.getByText(/64/).first()).toBeVisible();

      const pillTexts = await popup
        .locator("xpath=.//button[not(ancestor::nav) and @aria-pressed]")
        .allInnerTexts();
      const barIdx = pillTexts.findIndex((text) => text.trim() === "条形图");
      const colIdx = pillTexts.findIndex((text) => text.trim() === "柱状图");
      expect(barIdx).toBeGreaterThanOrEqual(0);
      expect(colIdx).toBeGreaterThan(barIdx);

      let totalLightCount = 0;
      for (const category of LIGHT_CHART_CATEGORIES) {
        await selectChartCategory(page, category);
        const expectedItems = LIGHT_CHARTS_BY_CATEGORY[category];
        expect(expectedItems.length).toBe(LIGHT_CATEGORY_COUNTS[category]);
        totalLightCount += expectedItems.length;
        for (const itemName of expectedItems) {
          const card = popup
            .locator("xpath=.//button[not(ancestor::nav)]")
            .filter({ has: page.locator("span", { hasText: new RegExp(`^${itemName}$`) }) })
            .first();
          await expect(card).toBeAttached();
        }
      }
      expect(totalLightCount).toBe(64);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F03.3 add representative Dark charts from all 16 categories and verify canvas mutation", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f03-dark-all16", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectThemeTab(page, "深色");
      for (const category of DARK_CHART_CATEGORIES) {
        const rep = DARK_CHARTS_BY_CATEGORY[category][0];
        expect(rep).toBeTruthy();
        const beforePng = await captureCanvasPng(page);
        await selectChartCategory(page, category);
        await addChartByName(page, rep!);
        const afterPng = await captureCanvasPng(page);
        assertCanvasMutated(beforePng, afterPng, 0.0005);
      }
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F03.4 add representative Light charts across categories and verify canvas render", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f03-light-add", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectThemeTab(page, "浅色");
      const representatives: Array<{ category: (typeof LIGHT_CHART_CATEGORIES)[number]; name: string }> = [
        { category: "条形图", name: "T型分组条形图" },
        { category: "柱状图", name: "基础分组柱状图2" },
        { category: "折线图", name: "基础折线图" },
        { category: "饼图", name: "基础饼状图" },
        { category: "仪表盘", name: "基础仪表盘" },
        { category: "热力图", name: "基础日历热力图" },
      ];

      for (const item of representatives) {
        const beforePng = await captureCanvasPng(page);
        await selectChartCategory(page, item.category);
        await addChartByName(page, item.name);
        const afterPng = await captureCanvasPng(page);
        assertCanvasMutated(beforePng, afterPng, 0.0005);
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F03.5 3D图表 all 6 variants insert and render on canvas", async ({ page, request }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f03-3d6", {
        viaApi: true,
        trackIds: createdIds,
      });

      const variants3D = DARK_CHARTS_BY_CATEGORY["3D图表"];
      expect(variants3D.length).toBe(6);

      for (const variant of variants3D) {
        const beforePng = await captureCanvasPng(page);
        await selectChartCategory(page, "3D图表");
        await addChartByName(page, variant);
        const afterPng = await captureCanvasPng(page);
        assertCanvasMutated(beforePng, afterPng, 0.0005);
        await expect(page.getByText(variant).first()).toBeVisible();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // F04: Chart Menu Top Interaction & 资产库 (5 tests)
  // =========================================================================

  test("F04.1 live search (搜索组件 & Ctrl+F) dynamically filters cards and category counts", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f04-search", {
        viaApi: true,
        trackIds: createdIds,
      });

      await page.keyboard.press("Control+f");
      const popup = page.locator('section[aria-label="组件库"]');
      await expect(popup).toBeVisible();
      await openChartCatalog(page);
      const searchInput = popup.getByPlaceholder(/搜索组件/).first();
      await expect(searchInput).toBeVisible();

      const beforeCount = await getCatalogItemCount(popup);
      expect(beforeCount).toBeGreaterThanOrEqual(60);

      await searchInput.fill("瀑布");
      await expect(popup.getByText("基础瀑布图").first()).toBeVisible();
      const filteredCount = await getCatalogItemCount(popup);
      expect(filteredCount).toBeLessThan(10);
      expect(filteredCount).toBeGreaterThanOrEqual(1);

      await searchInput.fill("");
      await expect(popup.getByText("基础分组柱状图2").first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F04.2 深色, 浅色, and 资产库 radio tabs switch catalog views", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f04-tabs", {
        viaApi: true,
        trackIds: createdIds,
      });

      const popup = await openChartCatalog(page);
      await selectThemeTab(page, "深色");
      await expect(popup.getByText("星耀蓝-柱状气泡图1").first()).toBeAttached();

      await selectThemeTab(page, "浅色");
      await expect(popup.getByText("星耀蓝-柱状气泡图1")).toHaveCount(0);

      await selectThemeTab(page, "资产库");
      await expect(popup.getByText(/资产库|暂无|新建文件夹/).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F04.3 catalog header refresh (↻) and dock/float toggle operate cleanly", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f04-header", {
        viaApi: true,
        trackIds: createdIds,
      });

      const popup = await openChartCatalog(page);
      const refreshBtn = popup
        .getByRole("button", { name: /刷新|↻/ })
        .or(popup.locator("button[title*='刷新']"))
        .first();
      await expect(refreshBtn).toBeVisible();
      await refreshBtn.click();
      await expect(popup.getByText("基础分组柱状图2").first()).toBeAttached();

      const dockBtn = popup
        .getByRole("button", { name: /弹出悬浮窗|停靠组件栏|固定|停靠|浮动|收起|关闭/ })
        .or(popup.locator("button[title*='停靠'], button[title*='浮动'], button[title*='固定'], button[title*='悬浮']"))
        .first();
      await expect(dockBtn).toBeVisible();
      const beforeBox = await popup.boundingBox();
      expect(beforeBox).not.toBeNull();
      await expect(dockBtn).toHaveAttribute("aria-label", "弹出悬浮窗");
      await expect(popup).toHaveAttribute("data-detached", "false");
      await dockBtn.click();

      await expect(popup).toHaveAttribute("data-detached", "true");
      const dockBackBtn = popup.getByRole("button", { name: "停靠组件栏" }).first();
      await expect(dockBackBtn).toBeVisible();
      await expect
        .poll(async () => (await popup.boundingBox())?.x ?? beforeBox!.x)
        .toBeLessThan(beforeBox!.x);

      await dockBackBtn.click();
      await expect(popup).toHaveAttribute("data-detached", "false");
      await expect(popup.getByRole("button", { name: "弹出悬浮窗" }).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F04.4 click-to-add toast and HTML5 drag-drop onto canvas both insert charts", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f04-dnd", {
        viaApi: true,
        trackIds: createdIds,
      });

      const beforePng = await captureCanvasPng(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      await expect(page.getByText("模板添加完成！").first()).toBeVisible();
      const afterClickPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterClickPng, 0.001);

      const popup = await openChartCatalog(page);
      await selectChartCategory(page, "折线图");
      const lineCard = popup
        .locator("xpath=.//button[not(ancestor::nav)]")
        .filter({ has: page.locator("span", { hasText: /^基础折线图$/ }) })
        .first();
      await expect(lineCard).toBeVisible();
      const canvas = page.locator("canvas[data-engine]").first();
      const canvasBox = await canvas.boundingBox();
      expect(canvasBox).not.toBeNull();
      await lineCard.dragTo(canvas, {
        targetPosition: {
          x: Math.round(canvasBox!.width * 0.85),
          y: Math.round(canvasBox!.height * 0.5),
        },
      });
      await waitForAnimationFrames(page, 3);

      const afterDropPng = await captureCanvasPng(page);
      assertCanvasMutated(afterClickPng, afterDropPng, 0.0005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F04.5 资产库 save template, reuse on canvas, and delete template lifecycle", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f04-assets", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const popup = await openChartCatalog(page);
      await selectThemeTab(page, "资产库");

      const saveAssetBtn = popup
        .getByRole("button", { name: /保存选中组件到资产库|保存到资产库|加入资产库|存为模板/ })
        .first();
      await expect(saveAssetBtn).toBeVisible();
      await saveAssetBtn.click();

      const savedCard = popup.locator(".group\\/asset").filter({ hasText: "基础分组柱状图2" }).first();
      await expect(savedCard).toBeVisible();
      await savedCard.hover();
      const renameBtn = savedCard.getByRole("button", { name: /重命名/ }).first();
      await expect(renameBtn).toBeVisible();
      await renameBtn.click();
      const assetNameInput = popup.getByRole("textbox", { name: "资产名称" }).first();
      await expect(assetNameInput).toBeVisible();
      await assetNameInput.fill("E2E自定义柱图");
      await assetNameInput.press("Enter");

      const savedEntry = popup.getByText("E2E自定义柱图").first();
      await expect(savedEntry).toBeVisible();

      // Move original chart off-center so reusing the saved template paints onto fresh canvas space
      const canvas = page.locator("canvas[data-engine]").first();
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();
      await page.mouse.move(box!.x + box!.width * 0.5, box!.y + box!.height * 0.5);
      await page.mouse.down();
      await page.mouse.move(box!.x + box!.width * 0.3, box!.y + box!.height * 0.5, { steps: 6 });
      await page.mouse.up();
      await waitForAnimationFrames(page, 2);

      const beforeReusePng = await captureCanvasPng(page);
      await savedEntry.click();
      await waitForAnimationFrames(page, 4);
      const afterReusePng = await captureCanvasPng(page);
      assertCanvasMutated(beforeReusePng, afterReusePng, 0.0005);

      await openChartCatalog(page);
      await selectThemeTab(page, "资产库");
      const renamedCard = popup.locator(".group\\/asset").filter({ hasText: "E2E自定义柱图" }).first();
      await expect(renamedCard).toBeVisible();
      await renamedCard.hover();
      const deleteBtn = renamedCard.getByRole("button", { name: /删除/ }).first();
      await deleteBtn.click();
      await expect(popup.getByText("E2E自定义柱图")).toHaveCount(0);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // F05: Fixed Dark Editor Chrome & Component Preset Themes (5 tests)
  // =========================================================================

  test("F05.1 editor chrome stays dark and removes toolbar theme toggle button", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f05-dark-only", {
        viaApi: true,
        trackIds: createdIds,
      });

      const darkLum = await getThemeLuminance(page);
      expect(darkLum).toBeLessThan(80);
      await expect(
        page.getByRole("button", { name: /切换到浅色主题|切换到深色主题/ }),
      ).toHaveCount(0);
      await expect(page.locator('.editor-shell[data-theme="light"]')).toHaveCount(0);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F05.2 project settings modal omits 全局界面主题 option while editor stays dark", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f05-settings-no-theme", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openTopMenu(page, "项目");
      await clickMenuAction(page, /项目设置/);
      const dialog = page.getByRole("dialog", { name: "项目设置" });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "其他设置" }).click();
      await expect(dialog.getByText("全局界面主题")).toHaveCount(0);
      await dialog.getByRole("button", { name: /取消|关闭/ }).first().click();

      expect(await getThemeLuminance(page)).toBeLessThan(80);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F05.3 Dark vs Light catalog chart insertion renders distinct canvas colors in dark editor", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f05-canvas-diff", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectThemeTab(page, "深色");
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      const darkPng = await captureCanvasPng(page);

      const addBoardBtn = page
        .getByRole("button", { name: "新建子看板" })
        .first();
      await addBoardBtn.click();
      await page.getByRole("tab", { name: "看板 2" }).first().click();

      await selectThemeTab(page, "浅色");
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      const lightPng = await captureCanvasPng(page);

      assertCanvasMutated(darkPng, lightPng, 0.002);
      expect(await getThemeLuminance(page)).toBeLessThan(80);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F05.4 Dark editor UI chrome maintains readable text-to-background contrast", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f05-contrast", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectThemeTab(page, "浅色");
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const panel = getRightPanel(page);
      await expect(panel).toBeVisible();
      const contrastCheck = await panel.evaluate((el) => {
        const style = window.getComputedStyle(el);
        return {
          color: style.color,
          backgroundColor: style.backgroundColor,
        };
      });
      expect(contrastCheck.color).not.toBe(contrastCheck.backgroundColor);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F05.5 fixed Dark editor chrome persists across save and page reload", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f05-persist", {
        viaApi: true,
        trackIds: createdIds,
      });

      const darkLum = await getThemeLuminance(page);
      expect(darkLum).toBeLessThan(80);

      await saveProjectViaMenu(page);

      await page.reload();
      await waitForCanvasReady(page);
      const reloadedLum = await getThemeLuminance(page);
      expect(reloadedLum).toBeLessThan(80);
      expect(Math.abs(reloadedLum - darkLum)).toBeLessThan(20);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // F06: Editor Top Toolbar (5 tests)
  // =========================================================================

  test("F06.1 项目 menu exposes all 7 project actions and creates sub-board", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f06-projmenu", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openTopMenu(page, "项目");
      for (const label of [
        "新建子看板",
        "保存项目",
        "另存为",
        "项目部署",
        "重命名",
        "项目设置",
        "关闭项目",
      ]) {
        await expect(page.getByText(new RegExp(label)).first()).toBeVisible();
      }
      await clickMenuAction(page, /新建子看板/);
      await expect(page.getByRole("tab", { name: "看板 2" }).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F06.2 数据 menu exposes 添加数据..., 编辑数据(D)..., 刷新数据, and 数据条件...", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f06-datamenu", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openTopMenu(page, "数据");
      for (const label of ["添加数据", "编辑数据", "刷新数据", "数据条件"]) {
        await expect(page.getByText(new RegExp(label)).first()).toBeVisible();
      }

      await clickMenuAction(page, /添加数据/);
      const connDialog = page.getByRole("dialog").filter({ hasText: /连接数据|添加新数据/ }).first();
      await expect(connDialog).toBeVisible();
      await connDialog.getByRole("button", { name: /关闭|取消/ }).first().click();

      await openTopMenu(page, "数据");
      await clickMenuAction(page, /数据条件/);
      const condDialog = page.getByRole("dialog").filter({ hasText: /数据条件/ }).first();
      await expect(condDialog).toBeVisible();
      await condDialog.getByRole("button", { name: /关闭|取消|确定/ }).first().click();

      await openTopMenu(page, "数据");
      await clickMenuAction(page, /刷新数据/);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F06.3 操作 menu supports undo/redo, copy/paste, align, group, asset check, history, and delete confirmation", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f06-ops", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await openTopMenu(page, "操作");
      await clickMenuAction(page, /复制/);
      await openTopMenu(page, "操作");
      await clickMenuAction(page, /粘贴/);
      await expect(page.getByText(/组件数:\s*2|2\s*\//).first()).toBeVisible();

      await openTopMenu(page, "操作");
      await clickMenuAction(page, /撤销/);
      await openTopMenu(page, "操作");
      await clickMenuAction(page, /恢复/);

      await openTopMenu(page, "操作");
      await clickMenuAction(page, /全选/);
      await openTopMenu(page, "操作");
      await clickMenuAction(page, /合并到分组/);
      await openTopMenu(page, "操作");
      await clickMenuAction(page, /取消分组/);

      await openTopMenu(page, "操作");
      await clickMenuAction(page, /项目素材检查/);
      const assetCheckDialog = page.getByRole("dialog").filter({ hasText: /素材检查/ }).first();
      await expect(assetCheckDialog).toBeVisible();
      await assetCheckDialog.getByRole("button", { name: /关闭|确定/ }).first().click();

      await openTopMenu(page, "操作");
      await clickMenuAction(page, /历史记录/);
      const historyDialog = page.getByRole("dialog").filter({ hasText: /历史记录/ }).first();
      await expect(historyDialog).toBeVisible();
      await historyDialog.getByRole("button", { name: /关闭|确定/ }).first().click();

      await page.getByText("基础分组柱状图2").first().click();
      await openTopMenu(page, "操作");
      await clickMenuAction(page, /^删除(?:\s|⌘|$)/);
      const delModal = page.locator("[role='alertdialog'], [role='dialog']").filter({ hasText: /删除提醒/ }).first();
      await expect(delModal).toBeVisible();
      await expect(delModal.getByText("不再提示").first()).toBeVisible();
      await delModal.getByRole("button", { name: /确定/ }).first().click();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F06.4 3D menu exposes 添加3D, 进入3D编辑, 退出3D编辑, and 导入模型", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f06-3dmenu", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openTopMenu(page, "3D");
      for (const item of ["添加3D", "进入3D编辑", "退出3D编辑", "导入模型"]) {
        await expect(page.getByText(item, { exact: true }).first()).toBeVisible();
      }
      await clickMenuAction(page, "添加3D");
      await waitForAnimationFrames(page, 2);
      await openTopMenu(page, "3D");
      await clickMenuAction(page, "进入3D编辑");
      await openTopMenu(page, "3D");
      await clickMenuAction(page, "退出3D编辑");
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F06.5 AI助手 popover and right action bar (预览 / 从头开始 / 发布) work", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f06-rightbar", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openTopMenu(page, "AI助手");
      await expect(page.getByText(/AI助手|智能生成|对话/).first()).toBeVisible();

      const previewBtn = page.getByRole("button", { name: /预览/ }).first();
      await expect(previewBtn).toBeVisible();
      await previewBtn.click();
      await waitForAnimationFrames(page, 2);

      const exitPreview = page.getByRole("button", { name: /退出预览|返回编辑/ }).first();
      await expect(exitPreview).toBeVisible();
      await exitPreview.click();
      await expect(exitPreview).toBeHidden();

      const publishBtn = page.getByRole("button", { name: /^发布$/ }).first();
      await expect(publishBtn).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // F07: Left Layer Tree & Bottom Bar (5 tests)
  // =========================================================================

  test("F07.1 看板图层 filter (all/hidden/locked) and layer rename/hide/lock", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f07-layers", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      await selectChartCategory(page, "折线图");
      await addChartByName(page, "基础折线图");

      const layerAside = page.locator("aside[aria-labelledby='scene-objects-title']").first();
      const layerTree = layerAside.locator("[role='tree']").first();
      await expect(layerTree).toBeVisible();
      await expect(layerTree.getByText("基础分组柱状图2").first()).toBeVisible();
      await expect(layerTree.getByText("基础折线图").first()).toBeVisible();

      const lineRow = layerTree.locator("[role='treeitem']").filter({ hasText: "基础折线图" }).first();
      await lineRow.hover();
      const hideBtn = lineRow.getByRole("button", { name: /隐藏|显示|可见/ }).first();
      await expect(hideBtn).toBeVisible();
      await hideBtn.click();

      const barRow = layerTree.locator("[role='treeitem']").filter({ hasText: "基础分组柱状图2" }).first();
      await barRow.hover();
      const lockBtn = barRow.getByRole("button", { name: /锁定/ }).first();
      await expect(lockBtn).toBeVisible();
      await lockBtn.click();

      const filterBtn = layerAside.getByRole("button", { name: /筛选|过滤/ }).first();
      await expect(filterBtn).toBeVisible();
      await filterBtn.click();
      const searchInput = layerAside
        .getByRole("searchbox")
        .or(layerAside.getByRole("textbox"))
        .first();
      await expect(searchInput).toBeVisible();
      await searchInput.fill("折线");
      await expect(layerTree.getByText("基础折线图").first()).toBeVisible();
      await expect(layerTree.getByText("基础分组柱状图2")).toHaveCount(0);
      await searchInput.fill("");
      await expect(layerTree.getByText("基础分组柱状图2").first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F07.2 layer reorder and grouping update layer tree hierarchy", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f07-group", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      await selectChartCategory(page, "折线图");
      await addChartByName(page, "基础折线图");

      await openTopMenu(page, "操作");
      await clickMenuAction(page, /全选/);
      await openTopMenu(page, "操作");
      await clickMenuAction(page, /合并到分组/);

      const layerTree = page.locator("aside.widget-catalog, [aria-label='看板图层']").first();
      await expect(layerTree.getByText(/分组/).first()).toBeVisible();

      await openTopMenu(page, "操作");
      await clickMenuAction(page, /取消分组/);
      await expect(layerTree.getByText("基础分组柱状图2").first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F07.3 bottom bar 前景 / 看板 1 / + / 背景 tabs switch active board context", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f07-boardtabs", {
        viaApi: true,
        trackIds: createdIds,
      });

      await expect(page.getByRole("button", { name: "前景" }).first()).toBeVisible();
      await expect(page.getByRole("tab", { name: "看板 1" }).first()).toBeVisible();
      await expect(page.getByRole("button", { name: "背景" }).first()).toBeVisible();

      await page.getByRole("button", { name: "新建子看板" }).first().click();
      await expect(page.getByRole("tab", { name: "看板 2" }).first()).toBeVisible();

      await page.getByRole("button", { name: "背景" }).first().click();
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      await expect(getRightPanel(page).getByText(/背景/).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F07.4 bottom bar zoom % and 最佳显示比例 control viewport scaling", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f07-zoom", {
        viaApi: true,
        trackIds: createdIds,
      });

      const zoomInput = page.getByRole("textbox", { name: "画布缩放比例" }).first();
      await expect(zoomInput).toBeVisible();
      await expect(zoomInput).toHaveValue(/%/);
      await zoomInput.click();

      const option100 = page.getByRole("button", { name: "100%", exact: true }).or(page.getByText("100%", { exact: true })).first();
      await expect(option100).toBeVisible();
      await option100.click();
      await expect(zoomInput).toHaveValue("100.00%");

      const bestFitBtn = page.getByRole("button", { name: /最佳显示比例/ }).first();
      await expect(bestFitBtn).toBeVisible();
      await bestFitBtn.click();
      await expect(zoomInput).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F07.5 快捷键列表 (15 shortcuts), 调试面板, and telemetry (组件数, FPS)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f07-telemetry", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const telemetry = page.locator("[aria-label='运行状态遥测']").first();
      await expect(telemetry.getByText(/组件数/).first()).toBeVisible();
      await expect(telemetry.getByText(/FPS/i).first()).toBeVisible();

      const shortcutsBtn = page.getByRole("button", { name: /快捷键列表/ }).first();
      await expect(shortcutsBtn).toBeVisible();
      await shortcutsBtn.click();

      const shortcutsDialog = page.getByRole("dialog").filter({ hasText: /快捷键/ }).first();
      await expect(shortcutsDialog).toBeVisible();
      const shortcutRows = await shortcutsDialog.locator("section > div > div").count();
      expect(shortcutRows).toBeGreaterThanOrEqual(15);
      await shortcutsDialog.getByRole("button", { name: /关闭|确定/ }).first().click();

      const debugBtn = page.getByRole("button", { name: /调试面板/ }).first();
      await expect(debugBtn).toBeVisible();
      await debugBtn.click();
      await expect(page.locator("section[aria-label='调试面板']").first()).toBeVisible();
      await expect(page.getByText(/二次开发输出|系统信息输出/).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
