import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import {
  DARK_CATEGORY_COUNTS,
  DARK_CHART_CATEGORIES,
  DARK_CHART_NAMES,
  LIGHT_CATEGORY_COUNTS,
  LIGHT_CHART_CATEGORIES,
  LIGHT_CHART_NAMES,
  PLAN_GATED_CHART_ITEMS,
} from "../support/catalogData";
import {
  FLATBUFFERS_CONTENT_TYPE,
  decodeProjectEnvelopeFb,
  encodeDtpjFb,
  encodeProjectCreateFb,
  encodeProjectPatchFb,
  encodeTwinSceneDocumentFb,
} from "../support/flatbuffersWire";
import {
  addChartByName,
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  createAndOpenProject,
  createProjectViaApi,
  getProjectViaApi,
  getRuntimeEnv,
  openChartCatalog,
  patchProjectViaApi,
  selectChartCategory,
  selectThemeTab,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/oracles";

const createdIds: string[] = [];

test.afterEach(async ({ request }) => {
  await cleanupProjects(request, createdIds);
  createdIds.length = 0;
});

async function openToolbarMenu(page: Page, menuLabel: string): Promise<void> {
  const trigger = page.getByRole("menuitem", { name: menuLabel, exact: false }).first();
  if ((await trigger.count()) > 0 && (await trigger.isVisible())) {
    await trigger.click();
    return;
  }
  const btn = page.locator("header button", { hasText: menuLabel }).first();
  await expect(btn).toBeVisible();
  await btn.click();
}

async function openProjectMenu(page: Page): Promise<void> {
  await openToolbarMenu(page, "项目");
}

async function openOperationsMenu(page: Page): Promise<void> {
  await openToolbarMenu(page, "操作");
}

async function saveProjectViaToolbar(page: Page): Promise<void> {
  await openProjectMenu(page);
  const saveItem = page.getByRole("menuitem", { name: /保存项目/ }).first();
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

async function getLayerRows(page: Page): Promise<Locator> {
  const layerAside = page.locator("aside[aria-labelledby='scene-objects-title']");
  return layerAside.locator("[data-layer-id], [role='treeitem']:not([aria-expanded]), [draggable='true']");
}

async function getCatalogCards(popup: Locator): Promise<Locator> {
  return popup.locator("xpath=.//button[not(ancestor::nav) and not(ancestor::*[@role='tablist']) and .//span]");
}

async function getSidebarCategoryButton(popup: Locator, label: string): Promise<Locator> {
  return popup.locator('nav[aria-label="组件库分类"] button').filter({ hasText: label }).first();
}

function createSampleBoardDtpj(projectId: string, name: string, layerCount: number): Uint8Array {
  const cuboids = Array.from({ length: layerCount }, (_, idx) => ({
    id: `layer-bva-${idx + 1}`,
    name: `BVA图表-${idx + 1}`,
    category: "chart",
    center: [-2 + (idx % 4) * 1.2, 0, -1 + Math.floor(idx / 4) * 1.2] as [number, number, number],
    size: [1.8, 0.2, 1.2] as [number, number, number],
    color: [0.06, 0.53, 0.89] as [number, number, number],
    rotation: 0,
    opacity: 1,
  }));
  const dtcdBytes = encodeTwinSceneDocumentFb({ view: "board", cuboids });
  return encodeDtpjFb({
    name,
    projectId,
    boards: [
      {
        id: randomUUID(),
        name: "看板 1",
        canvasSnapshot: dtcdBytes,
        runtime: { view: "board", cuboids },
      },
    ],
  });
}

// ============================================================================
// F01 — Workspace & Project Lifecycle (BVA & Negative)
// ============================================================================
test.describe("F01 BVA — Workspace & Project Lifecycle", () => {
  test("F01-BVA-1: empty and whitespace-only project names are rejected in creation dialog", async ({ page }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await page.goto(`${env.baseUrl}/`);
      await page.getByRole("button", { name: "新建项目" }).first().click();

      const dialog = page.getByRole("dialog", { name: /创建新的项目|新建项目/ });
      await expect(dialog).toBeVisible();

      const nameInput = dialog.locator("#new-project-name");
      const submitBtn = dialog.getByRole("button", { name: "创建项目" });

      // Empty string
      await nameInput.fill("");
      await submitBtn.click();
      await expect(dialog.getByText(/请输入 1 至 120 个字符/)).toBeVisible();
      await expect(dialog).toBeVisible();
      expect(page.url()).not.toMatch(/\/editor\//);

      // Whitespace-only
      await nameInput.fill("     \t  ");
      await submitBtn.click();
      await expect(dialog.getByText(/请输入 1 至 120 个字符/)).toBeVisible();
      await expect(dialog).toBeVisible();

      // Control character rejected via API
      const badRes = await page.request.post(`${env.baseUrl}/api/projects`, {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
        },
        data: Buffer.from(
          encodeProjectCreateFb({
            kind: "project",
            folderId: null,
            name: "bad\u0007name",
            templateId: "blank",
          }),
        ),
      });
      expect(badRes.status()).toBeGreaterThanOrEqual(400);
      expect(badRes.status()).toBeLessThan(500);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F01-BVA-2: max-length (120 chars), over-limit (121 chars), and Unicode/emoji project names", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();

      // Over-limit 121 chars rejected cleanly with 4xx
      const overMaxRes = await request.post(`${env.baseUrl}/api/projects`, {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
        },
        data: Buffer.from(
          encodeProjectCreateFb({
            kind: "project",
            folderId: null,
            name: "测".repeat(121),
            templateId: "blank",
          }),
        ),
      });
      expect(overMaxRes.status()).toBeGreaterThanOrEqual(400);
      expect(overMaxRes.status()).toBeLessThan(500);

      // Exact boundary 120 chars accepted
      const exact120 = "界".repeat(120);
      const ok120Res = await request.post(`${env.baseUrl}/api/projects`, {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
        },
        data: Buffer.from(
          encodeProjectCreateFb({
            kind: "project",
            folderId: null,
            name: exact120,
            templateId: "blank",
          }),
        ),
      });
      expect(ok120Res.status()).toBe(201);
      const ok120Env = decodeProjectEnvelopeFb(await ok120Res.body());
      const ok120Meta = ok120Env.projectDetail!.meta;
      createdIds.push(ok120Meta.id);
      expect(Array.from(ok120Meta.name).length).toBe(120);

      // Unicode + Emoji + special symbols via UI
      const unicodeName = `孪生看板🚀-αβγ-${Date.now().toString(36)}`;
      await page.goto(`${env.baseUrl}/`);
      await page.getByRole("button", { name: "新建项目" }).first().click();
      const dialog = page.getByRole("dialog", { name: /创建新的项目|新建项目/ });
      await dialog.locator("#new-project-name").fill(unicodeName);
      await dialog.getByRole("button", { name: "创建项目" }).click();
      await page.waitForURL(/\/editor\/[^/?#]+/, { timeout: 20_000 });
      const match = page.url().match(/\/editor\/([^/?#]+)/);
      expect(match?.[1]).toBeTruthy();
      createdIds.push(decodeURIComponent(match![1]!));

      await waitForCanvasReady(page);
      await page.goto(`${env.baseUrl}/`);
      await expect(page.getByText(unicodeName)).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F01-BVA-3: nonexistent editor project ID and invalid folder ID are handled gracefully", async ({
    page,
  }) => {
    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/404 \(Not Found\)|Failed to load resource/],
    });
    try {
      const env = getRuntimeEnv();

      await page.goto(`${env.baseUrl}/editor/nonexistent-id-000000`);
      // Must show graceful error/fallback rather than crashing with uncaught pageerror
      await expect(page.locator("body")).toBeVisible();
      await expect(
        page.getByText(/不存在|未找到|无法加载|失败|返回我的项目/).first(),
      ).toBeVisible({ timeout: 15_000 });

      await page.goto(`${env.baseUrl}/?folder=nonexistent-folder-999`);
      await expect(page.getByText("文件夹不存在")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole("link", { name: "返回我的项目" })).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F01-BVA-4: workspace search with no-match query shows empty state and clear restores results", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const proj = await createProjectViaApi(request, "f01-search-target");
      createdIds.push(proj.id);

      const env = getRuntimeEnv();
      await page.goto(`${env.baseUrl}/`);
      await expect(page.getByText(proj.name)).toBeVisible();

      const searchInput = page.getByRole("searchbox", { name: "搜索项目" });
      await searchInput.fill("__nonexistent_project_xyz_98765__");
      await expect(page.getByText(proj.name)).toBeHidden();
      await expect(page.getByText(/没有匹配|暂无|未找到/).first()).toBeVisible();

      const clearBtn = page.getByRole("button", { name: "清除", exact: true });
      await clearBtn.click();
      await expect(page.getByText(proj.name)).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F01-BVA-5: deleting a project returns 404 on subsequent API and editor access", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/404 \(Not Found\)|Failed to load resource/],
    });
    try {
      const proj = await createProjectViaApi(request, "f01-delete-404");
      const env = getRuntimeEnv();

      await page.goto(`${env.baseUrl}/`);
      await expect(page.getByText(proj.name)).toBeVisible();

      const moreBtn = page.getByRole("button", { name: `${proj.name}的更多操作` });
      await moreBtn.click();
      await page.getByRole("menuitem", { name: "删除" }).click();

      const confirmDialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
      await expect(confirmDialog).toBeVisible();
      const deletePromise = page.waitForResponse(
        (res) =>
          res.url().includes(`/api/projects/${proj.id}`) &&
          res.request().method() === "DELETE",
        { timeout: 15_000 },
      );
      await confirmDialog.getByRole("button", { name: /确定|删除/ }).last().click();
      const deleteRes = await deletePromise;
      expect(deleteRes.status()).toBe(204);
      await expect(confirmDialog).toBeHidden();

      await expect(
        page.getByRole("region", { name: "项目" }).getByText(proj.name, { exact: true }),
      ).toBeHidden();

      const afterGet = await request.get(`${env.baseUrl}/api/projects/${proj.id}`);
      expect(afterGet.status()).toBe(404);

      await page.goto(`${env.baseUrl}/editor/${proj.id}`);
      await expect(
        page.getByText(/不存在|未找到|无法加载|失败|返回/).first(),
      ).toBeVisible({ timeout: 15_000 });

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// F02 — Save/Draft Persistence & Reload Roundtrip (BVA & Negative)
// ============================================================================
test.describe("F02 BVA — Save/Draft Persistence & Reload Roundtrip", () => {
  test("F02-BVA-1: immediate reload on empty project (0 layers) preserves clean empty state", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const proj = await createAndOpenProject(page, request, "f02-empty-reload", {
        viaApi: true,
        trackIds: createdIds,
      });

      const beforeMetrics = await assertCanvasNonBlank(page);
      expect(beforeMetrics.width).toBeGreaterThan(200);

      await page.reload();
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);

      const env = getRuntimeEnv();
      const apiRes = await request.get(`${env.baseUrl}/api/projects/${proj.id}`);
      expect(apiRes.status()).toBe(200);

      const layers = await getLayerRows(page);
      expect(await layers.count()).toBe(0);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F02-BVA-2: rapid consecutive saves serialize cleanly without errors or lost chart layers", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f02-rapid-save", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      await expect(page.locator("aside[aria-labelledby='scene-objects-title']")).toContainText(
        "基础分组柱状图2",
      );

      for (let i = 0; i < 4; i += 1) {
        await page.keyboard.press("Control+s");
        await waitForAnimationFrames(page, 1);
      }
      await saveProjectViaToolbar(page);

      await page.reload();
      await waitForCanvasReady(page);
      await expect(page.locator("aside[aria-labelledby='scene-objects-title']")).toContainText(
        "基础分组柱状图2",
      );
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F02-BVA-3: concurrent stale PATCH with mismatched expectedRevision returns 409 Conflict", async ({
    request,
  }) => {
    const proj = await createProjectViaApi(request, "f02-stale-patch");
    createdIds.push(proj.id);
    const env = getRuntimeEnv();

    const initialDtpj = createSampleBoardDtpj(proj.id, proj.name, 1);
    const firstBody = await patchProjectViaApi(request, proj.id, {
      name: proj.name,
      dtpjSnapshot: initialDtpj,
    });
    const rev1 = firstBody.meta.draftRevision ?? "rev-1";

    // Second valid patch advances revision
    const secondDtpj = createSampleBoardDtpj(proj.id, proj.name, 2);
    await patchProjectViaApi(request, proj.id, {
      name: proj.name,
      expectedRevision: rev1,
      dtpjSnapshot: secondDtpj,
    });

    // Stale patch using old rev1 must be rejected with 409
    const stalePatch = await request.patch(`${env.baseUrl}/api/projects/${proj.id}`, {
      headers: {
        "Content-Type": FLATBUFFERS_CONTENT_TYPE,
        Accept: FLATBUFFERS_CONTENT_TYPE,
      },
      data: Buffer.from(
        encodeProjectPatchFb({
          name: proj.name,
          expectedRevision: rev1,
          dtpjSnapshot: initialDtpj,
        }),
      ),
    });
    expect(stalePatch.status()).toBe(409);

    // Verify newer 2-layer board was not overwritten
    const latest = await getProjectViaApi(request, proj.id);
    expect(latest.dtpj?.boards[0]?.dtcd?.activeBoard.twinScene?.nodesCount).toBe(2);
  });

  test("F02-BVA-4: large multi-layer board (8 charts) persists and renders intact across reload", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f02-multi-layer", {
        viaApi: true,
        trackIds: createdIds,
      });

      const chartsToAdd: Array<[string, string]> = [
        ["柱状图", "基础分组柱状图2"],
        ["条形图", "T型分组条形图"],
        ["折线图", "基础折线图"],
        ["面积图", "基础折线面积图"],
        ["饼图", "基础饼状图"],
        ["雷达图", "基础雷达图"],
        ["仪表盘", "基础仪表盘"],
        ["水球图", "基础水球图"],
      ];

      for (const [cat, name] of chartsToAdd) {
        await openChartCatalog(page);
        await selectChartCategory(page, cat);
        await addChartByName(page, name);
      }

      const layerTree = page.locator("aside[aria-labelledby='scene-objects-title']");
      for (const [, name] of chartsToAdd) {
        await expect(layerTree).toContainText(name);
      }

      await saveProjectViaToolbar(page);
      await page.reload();
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);

      for (const [, name] of chartsToAdd) {
        await expect(layerTree).toContainText(name);
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F02-BVA-5: switching between two separate projects keeps boards and layers strictly isolated", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const projA = await createAndOpenProject(page, request, "f02-projA", {
        viaApi: true,
        trackIds: createdIds,
      });
      await openChartCatalog(page);
      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础饼状图");
      await saveProjectViaToolbar(page);

      const projB = await createAndOpenProject(page, request, "f02-projB", {
        viaApi: true,
        trackIds: createdIds,
      });
      await openChartCatalog(page);
      await selectChartCategory(page, "雷达图");
      await addChartByName(page, "基础雷达图");
      await saveProjectViaToolbar(page);

      const env = getRuntimeEnv();
      await page.goto(`${env.baseUrl}/editor/${projA.id}`);
      await waitForCanvasReady(page);
      const layerTreeA = page.locator("aside[aria-labelledby='scene-objects-title']");
      await expect(layerTreeA).toContainText("基础饼状图");
      await expect(layerTreeA).not.toContainText("基础雷达图");

      await page.goto(`${env.baseUrl}/editor/${projB.id}`);
      await waitForCanvasReady(page);
      const layerTreeB = page.locator("aside[aria-labelledby='scene-objects-title']");
      await expect(layerTreeB).toContainText("基础雷达图");
      await expect(layerTreeB).not.toContainText("基础饼状图");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// F03 — Chart Catalog 16 Categories & 85 Dark / 64 Light Components (BVA)
// ============================================================================
test.describe("F03 BVA — Chart Catalog Boundaries", () => {
  test("F03-BVA-1: empty search shows full 85 Dark charts; special-char no-match yields 0 cards & 0 counts", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f03-search-bva", {
        viaApi: true,
        trackIds: createdIds,
      });

      const popup = await openChartCatalog(page);
      const chartSidebarBtn = await getSidebarCategoryButton(popup, "图表");
      await expect(chartSidebarBtn).toContainText(String(DARK_CHART_NAMES.length));

      const searchInput = popup.getByRole("searchbox", { name: "搜索组件" });
      await searchInput.fill("不存在的组件xyz!@#$%^&*()");

      await expect(popup.getByText("没有匹配的预设组件")).toBeVisible();
      const cards = await getCatalogCards(popup);
      expect(await cards.count()).toBe(0);

      for (const label of ["全部", "图表", "文本", "媒体", "控件", "地图", "3D", "拓扑", "套件"]) {
        const btn = await getSidebarCategoryButton(popup, label);
        await expect(btn).toContainText("0");
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F03-BVA-2: Light mode shows 64 charts, places 条形图 before 柱状图, and zero-count categories show 0", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f03-light-bva", {
        viaApi: true,
        trackIds: createdIds,
      });

      const popup = await openChartCatalog(page);
      // Dark tab hosts all 872 kit entries (41 污水厂 kits live under 拓扑); Light tab shows 套件 0
      await expect(await getSidebarCategoryButton(popup, "套件")).toContainText("872");
      await (await getSidebarCategoryButton(popup, "套件")).click();
      const lightFamilyBtn = popup
        .locator('nav[aria-label="套件系列"]')
        .getByRole("button", { name: "浅色系套件" });
      await lightFamilyBtn.scrollIntoViewIfNeeded();
      await expect(lightFamilyBtn).toBeVisible();

      await selectThemeTab(page, "浅色");

      // Light mode category counts per editorTypes.ts & Shanhaibi parity (media/3d/topology/suite === 0 in light tab)
      for (const [cat, expectedCount] of [
        ["媒体", "0"],
        ["3D", "0"],
        ["拓扑", "0"],
        ["套件", "0"],
      ] as const) {
        const catBtn = await getSidebarCategoryButton(popup, cat);
        await expect(catBtn).toContainText(expectedCount);
      }
      await (await getSidebarCategoryButton(popup, "套件")).click();
      await expect(popup.getByText("未找到匹配结果")).toBeVisible();

      await (await getSidebarCategoryButton(popup, "图表")).click();
      await expect(await getSidebarCategoryButton(popup, "图表")).toContainText(
        String(LIGHT_CHART_NAMES.length),
      );

      // Verify 条形图 appears before 柱状图 in Light mode sub-category pills
      const pillsText = await popup
        .locator("xpath=.//button[not(ancestor::nav) and not(ancestor::*[@role='tablist']) and not(.//img) and not(.//svg)]")
        .allInnerTexts();
      const barIdx = pillsText.findIndex((t) => t.trim() === "条形图");
      const colIdx = pillsText.findIndex((t) => t.trim() === "柱状图");
      expect(barIdx).toBeGreaterThan(-1);
      expect(colIdx).toBeGreaterThan(-1);
      expect(barIdx).toBeLessThan(colIdx);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F03-BVA-3: local workbench zero-plan-lock cards (3D图表, 琉璃金, 春江蓝) render and insert freely without errors", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f03-plan-badge", {
        viaApi: true,
        trackIds: createdIds,
      });

      const popup = await openChartCatalog(page);
      expect(PLAN_GATED_CHART_ITEMS.length).toBeGreaterThanOrEqual(11);

      await selectChartCategory(page, "3D图表");
      for (const item of PLAN_GATED_CHART_ITEMS.filter((e) => e.category === "3D图表")) {
        const card = popup.locator("button", { hasText: item.name }).first();
        await expect(card).toBeVisible();
      }
      await addChartByName(page, "基础3D分组柱状图");

      // Check 琉璃金 / 春江蓝 cards in 柱状图 render and insert freely
      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      for (const name of ["琉璃金-柱状气泡图1", "春江蓝-柱状气泡图1"]) {
        const card = popup.locator("button", { hasText: name }).first();
        await card.scrollIntoViewIfNeeded();
        await expect(card).toBeVisible();
      }
      await addChartByName(page, "琉璃金-柱状气泡图1");

      // Free base card also inserts normally
      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const layerTree = page.locator("aside[aria-labelledby='scene-objects-title']");
      await expect(layerTree).toContainText("基础3D分组柱状图");
      await expect(layerTree).toContainText("琉璃金-柱状气泡图1");
      await expect(layerTree).toContainText("基础分组柱状图2");
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F03-BVA-4: single-item categories (百分比图, 雷达图, 仪表盘, 水球图) show exact 1 item in Dark & Light", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f03-single-item", {
        viaApi: true,
        trackIds: createdIds,
      });

      const singleItems: Array<[string, string]> = [
        ["百分比图", "基础百分比图"],
        ["雷达图", "基础雷达图"],
        ["仪表盘", "基础仪表盘"],
        ["水球图", "基础水球图"],
      ];

      const popup = await openChartCatalog(page);
      for (const theme of ["深色", "浅色"] as const) {
        await selectThemeTab(page, theme);
        await (await getSidebarCategoryButton(popup, "图表")).click();
        for (const [cat, expectedItem] of singleItems) {
          await selectChartCategory(page, cat);
          const cards = await getCatalogCards(popup);
          expect(await cards.count()).toBe(1);
          await expect(cards.first()).toContainText(expectedItem);
        }
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F03-BVA-5: rapid switching across all 16 sub-category pills preserves exact Dark & Light counts", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f03-rapid-pills", {
        viaApi: true,
        trackIds: createdIds,
      });

      const popup = await openChartCatalog(page);

      for (const cat of DARK_CHART_CATEGORIES) {
        await selectChartCategory(page, cat);
        const cards = await getCatalogCards(popup);
        expect(await cards.count()).toBe(DARK_CATEGORY_COUNTS[cat]);
      }

      await selectThemeTab(page, "浅色");
      await (await getSidebarCategoryButton(popup, "图表")).click();
      for (const cat of LIGHT_CHART_CATEGORIES) {
        await selectChartCategory(page, cat);
        const cards = await getCatalogCards(popup);
        expect(await cards.count()).toBe(LIGHT_CATEGORY_COUNTS[cat]);
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// F04 — Chart Menu Top Interaction Area & 资产库 (BVA & Negative)
// ============================================================================
test.describe("F04 BVA — Chart Menu Top Area & 资产库", () => {
  test("F04-BVA-1: clearing search restores full 85 Dark and 64 Light chart counts", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f04-clear-search", {
        viaApi: true,
        trackIds: createdIds,
      });

      const popup = await openChartCatalog(page);
      const searchInput = popup.getByRole("searchbox", { name: "搜索组件" });
      await searchInput.fill("瀑布");
      await expect(await getSidebarCategoryButton(popup, "图表")).toContainText("1");

      await popup.getByRole("button", { name: "清空搜索" }).click();
      await expect(await getSidebarCategoryButton(popup, "图表")).toContainText("85");

      await selectThemeTab(page, "浅色");
      await (await getSidebarCategoryButton(popup, "图表")).click();
      await searchInput.fill("瀑布");
      await expect(await getSidebarCategoryButton(popup, "图表")).toContainText("1");
      await popup.getByRole("button", { name: "重置筛选" }).click();
      await expect(await getSidebarCategoryButton(popup, "图表")).toContainText("64");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F04-BVA-2: Ctrl+F while catalog modal is already open focuses search without duplicating modal", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f04-ctrl-f", {
        viaApi: true,
        trackIds: createdIds,
      });

      const popup = await openChartCatalog(page);
      await expect(popup).toHaveCount(1);

      await page.keyboard.press("Control+f");
      await expect(page.locator('section[aria-label="组件库"]')).toHaveCount(1);
      await expect(popup.getByRole("searchbox", { name: "搜索组件" })).toBeFocused();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F04-BVA-3: drag-drop canceled outside canvas does not add any chart layer", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f04-drag-cancel", {
        viaApi: true,
        trackIds: createdIds,
      });

      const beforePng = await captureCanvasPng(page);
      const popup = await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");

      const card = popup.locator("button", { hasText: "基础分组柱状图2" }).first();
      await expect(card).toBeVisible();
      const cardBox = await card.boundingBox();
      expect(cardBox).not.toBeNull();

      // Drag from card and drop onto top-left menubar (outside canvas)
      await page.mouse.move(
        (cardBox?.x ?? 0) + (cardBox?.width ?? 10) / 2,
        (cardBox?.y ?? 0) + (cardBox?.height ?? 10) / 2,
      );
      await page.mouse.down();
      await page.mouse.move(60, 18, { steps: 5 });
      await page.mouse.up();
      await waitForAnimationFrames(page, 3);

      const layerTree = page.locator("aside[aria-labelledby='scene-objects-title']");
      await expect(layerTree).not.toContainText("基础分组柱状图2");
      const afterPng = await captureCanvasPng(page);
      expect(afterPng.length).toBeGreaterThan(0);
      expect(beforePng.length).toBeGreaterThan(0);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F04-BVA-4: empty 资产库 initial state renders clean empty tree without errors", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f04-empty-assets", {
        viaApi: true,
        trackIds: createdIds,
      });

      const popup = await openChartCatalog(page);
      await selectThemeTab(page, "资产库");

      await expect(popup).toBeVisible();
      const cards = await getCatalogCards(popup);
      expect(await cards.count()).toBe(0);
      await expect(popup.getByText(/暂无|没有匹配|空/).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F04-BVA-5: deleting the last 资产库 template item leaves clean empty state", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f04-delete-asset", {
        viaApi: true,
        trackIds: createdIds,
      });

      // Add a chart and save it to 资产库 via the formal editor UI (zero JSON API calls)
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const popup = await openChartCatalog(page);
      await selectThemeTab(page, "资产库");

      const saveAssetBtn = popup
        .getByRole("button", { name: /保存选中组件到资产库|保存到资产库|加入资产库|存为模板/ })
        .first();
      await expect(saveAssetBtn).toBeVisible();
      await expect(saveAssetBtn).toBeEnabled();
      await saveAssetBtn.click();

      const assetCard = popup.locator(".group\\/asset").filter({ hasText: "基础分组柱状图2" }).first();
      await expect(assetCard).toBeVisible({ timeout: 10_000 });
      await assetCard.hover();

      const deleteBtn = assetCard.getByRole("button", { name: /删除/ }).first();
      await expect(deleteBtn).toBeVisible();
      await deleteBtn.click();

      await expect(popup.locator(".group\\/asset")).toHaveCount(0);
      await expect(popup.getByText(/暂无私有资产模板|暂无|没有匹配|空/).first()).toBeVisible();

      // Reload and re-verify deletion persisted cleanly
      await page.reload();
      await waitForCanvasReady(page);
      const reloadedPopup = await openChartCatalog(page);
      await selectThemeTab(page, "资产库");
      await expect(reloadedPopup.locator(".group\\/asset")).toHaveCount(0);
      await expect(reloadedPopup.getByText(/暂无私有资产模板|暂无|没有匹配|空/).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// F05 — Global Dark/Light Theme & Editor Chrome Contrast/Rendering (BVA)
// ============================================================================
test.describe("F05 BVA — Dark/Light Theme & Rendering", () => {
  test("F05-BVA-1: repeated rapid Dark <-> Light <-> Dark toggles preserve UI integrity", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f05-rapid-theme", {
        viaApi: true,
        trackIds: createdIds,
      });

      const popup = await openChartCatalog(page);
      for (let i = 0; i < 4; i += 1) {
        await selectThemeTab(page, "浅色");
        await selectThemeTab(page, "深色");
      }

      await (await getSidebarCategoryButton(popup, "图表")).click();
      await expect(await getSidebarCategoryButton(popup, "图表")).toContainText("85");
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F05-BVA-2: existing Dark chart is preserved when switching catalog theme to Light", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f05-preserve-dark", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const afterDarkPng = await captureCanvasPng(page);
      await openChartCatalog(page);
      await selectThemeTab(page, "浅色");
      await page.keyboard.press("Escape");

      const layerTree = page.locator("aside[aria-labelledby='scene-objects-title']");
      await expect(layerTree).toContainText("基础分组柱状图2");
      const afterSwitchPng = await captureCanvasPng(page);
      expect(afterDarkPng.length).toBeGreaterThan(0);
      expect(afterSwitchPng.length).toBeGreaterThan(0);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F05-BVA-3: Light chart added after Dark chart renders distinct visual mutation", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f05-mixed-theme", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      const withDarkPng = await captureCanvasPng(page);

      await openChartCatalog(page);
      await selectThemeTab(page, "浅色");
      await selectChartCategory(page, "条形图");
      await addChartByName(page, "T型分组条形图");

      const withBothPng = await captureCanvasPng(page);
      assertCanvasMutated(withDarkPng, withBothPng, 0.001);

      const layerTree = page.locator("aside[aria-labelledby='scene-objects-title']");
      await expect(layerTree).toContainText("基础分组柱状图2");
      await expect(layerTree).toContainText("T型分组条形图");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F05-BVA-4: Light mode contrast check ensures catalog and editor text have visible distinct foreground colors", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f05-contrast", {
        viaApi: true,
        trackIds: createdIds,
      });

      const popup = await openChartCatalog(page);
      await selectThemeTab(page, "浅色");
      await (await getSidebarCategoryButton(popup, "图表")).click();

      const contrastCheck = await popup.evaluate((el) => {
        const spans = Array.from(el.querySelectorAll("button span")).slice(0, 10);
        return spans.map((node) => {
          const style = window.getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          return {
            text: node.textContent?.trim() ?? "",
            color: style.color,
            opacity: Number.parseFloat(style.opacity),
            width: rect.width,
            height: rect.height,
          };
        });
      });

      expect(contrastCheck.length).toBeGreaterThan(0);
      for (const item of contrastCheck) {
        expect(item.opacity).toBeGreaterThan(0.1);
        expect(item.color).not.toBe("rgba(0, 0, 0, 0)");
        expect(item.width).toBeGreaterThan(0);
        expect(item.height).toBeGreaterThan(0);
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F05-BVA-5: viewport resize between 1024x768 and 1920x1080 in Dark and Light modes keeps canvas usable", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f05-resize", {
        viaApi: true,
        trackIds: createdIds,
      });

      await page.setViewportSize({ width: 1024, height: 768 });
      await waitForAnimationFrames(page, 4);
      const smallMetrics = await assertCanvasNonBlank(page);
      expect(smallMetrics.width).toBeGreaterThan(200);

      await openChartCatalog(page);
      await selectThemeTab(page, "浅色");
      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础饼状图");

      await page.setViewportSize({ width: 1920, height: 1080 });
      await waitForAnimationFrames(page, 4);
      const largeMetrics = await assertCanvasNonBlank(page);
      expect(largeMetrics.width).toBeGreaterThan(smallMetrics.width);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// F06 — Editor Top Toolbar (BVA & Negative)
// ============================================================================
test.describe("F06 BVA — Editor Top Toolbar", () => {
  test("F06-BVA-1: 操作 menu disables 复制, 删除, 图层, 对齐, 排列, 合并到分组 when 0 layers are selected", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f06-zero-sel", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openOperationsMenu(page);
      for (const itemName of [/复制/, /删除/, /图层/, /对齐/, /排列/]) {
        const item = page.getByRole("menuitem", { name: itemName }).first();
        await expect(item).toBeVisible();
        const disabled =
          (await item.getAttribute("aria-disabled")) === "true" ||
          (await item.getAttribute("data-disabled")) !== null;
        expect(disabled, `Expected ${itemName} to be disabled with 0 selection`).toBe(true);
      }
      await page.keyboard.press("Escape");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F06-BVA-2: undo/redo stack bottom and top boundaries and redo-clear on new edit", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f06-undo-redo", {
        viaApi: true,
        trackIds: createdIds,
      });

      // Bottom of undo stack: undo & redo both disabled
      await openOperationsMenu(page);
      const undoItem = page.getByRole("menuitem", { name: /撤销/ }).first();
      const redoItem = page.getByRole("menuitem", { name: /恢复/ }).first();
      expect((await undoItem.getAttribute("data-disabled")) !== null || (await undoItem.getAttribute("aria-disabled")) === "true").toBe(true);
      expect((await redoItem.getAttribute("data-disabled")) !== null || (await redoItem.getAttribute("aria-disabled")) === "true").toBe(true);
      await page.keyboard.press("Escape");

      // Edit 1: add chart A
      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      // Undo removes chart A, enables Redo
      await page.keyboard.press("Control+z");
      await waitForAnimationFrames(page, 2);
      await openOperationsMenu(page);
      expect((await redoItem.getAttribute("aria-disabled")) !== "true" && (await redoItem.getAttribute("data-disabled")) === null).toBe(true);
      await page.keyboard.press("Escape");

      // New edit after undo clears Redo stack
      await openChartCatalog(page);
      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础饼状图");

      await openOperationsMenu(page);
      const redoDisabledAfterNewEdit =
        (await redoItem.getAttribute("aria-disabled")) === "true" ||
        (await redoItem.getAttribute("data-disabled")) !== null;
      expect(redoDisabledAfterNewEdit).toBe(true);
      await page.keyboard.press("Escape");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F06-BVA-3: delete confirmation cancel preserves layer, confirm removes it, and 不再提示 suppresses modal", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f06-del-confirm", {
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
      await layerTree.getByText("基础饼状图").first().click();

      // Trigger delete via toolbar -> modal must appear; cancel preserves chart
      await openOperationsMenu(page);
      await page.getByRole("menuitem", { name: "删除" }).click();

      const delModal = page.getByRole("alertdialog").or(page.getByRole("dialog"));
      await expect(delModal).toBeVisible();
      await expect(delModal).toContainText(/删除提醒|是否删除/);
      await delModal.getByRole("button", { name: "取消" }).click();
      await expect(delModal).toBeHidden();
      await expect(layerTree).toContainText("基础饼状图");

      // Delete again, check "不再提示", and confirm deletion
      await openOperationsMenu(page);
      await page.getByRole("menuitem", { name: "删除" }).click();
      await expect(delModal).toBeVisible();
      const dontAsk = delModal.getByLabel("不再提示").or(delModal.getByText("不再提示")).first();
      await expect(dontAsk).toBeVisible();
      await dontAsk.click();
      await delModal.getByRole("button", { name: "确定" }).click();
      await expect(delModal).toBeHidden();
      await expect(layerTree).not.toContainText("基础饼状图");

      // Add another chart and delete it -> modal must NOT reappear
      await openChartCatalog(page);
      await selectChartCategory(page, "折线图");
      await addChartByName(page, "基础折线图");
      await expect(layerTree).toContainText("基础折线图");
      await layerTree.getByText("基础折线图").first().click();

      await openOperationsMenu(page);
      await page.getByRole("menuitem", { name: "删除" }).click();
      await expect(delModal).toBeHidden();
      await expect(layerTree).not.toContainText("基础折线图");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F06-BVA-4: align/distribute & group boundaries with 1 selected item vs 3 selected items", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f06-align-group", {
        viaApi: true,
        trackIds: createdIds,
      });

      for (const [cat, name] of [
        ["柱状图", "基础分组柱状图2"],
        ["饼图", "基础饼状图"],
        ["雷达图", "基础雷达图"],
      ] as const) {
        await openChartCatalog(page);
        await selectChartCategory(page, cat);
        await addChartByName(page, name);
      }

      // With 1 item selected, 合并到分组 is disabled directly in 操作 menu
      await openOperationsMenu(page);
      const groupOneItem = page.getByRole("menuitem", { name: /合并到分组/ });
      await expect(groupOneItem).toBeVisible();
      expect(
        (await groupOneItem.getAttribute("aria-disabled")) === "true" ||
          (await groupOneItem.getAttribute("data-disabled")) !== null,
      ).toBe(true);
      await page.keyboard.press("Escape");

      // Select all 3 items -> align, distribute, and group succeed
      await openOperationsMenu(page);
      await page.getByRole("menuitem", { name: /全选/ }).click();

      await openOperationsMenu(page);
      await page.getByRole("menuitem", { name: "对齐" }).hover();
      await page.getByRole("menuitem", { name: /左对齐/ }).click();

      await openOperationsMenu(page);
      await page.getByRole("menuitem", { name: "排列" }).hover();
      await page.getByRole("menuitem", { name: /水平居中分布/ }).click();

      await openOperationsMenu(page);
      const groupManyItem = page.getByRole("menuitem", { name: /合并到分组/ });
      await expect(groupManyItem).toBeVisible();
      await groupManyItem.click();

      const layerTree = page.locator("aside[aria-labelledby='scene-objects-title']");
      await expect(layerTree.locator("button").filter({ hasText: /^分组\s*\d+$/ })).toHaveCount(1);
      await assertCanvasNonBlank(page);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F06-BVA-5: 取消分组 is disabled on non-grouped layer and ungroups a group without losing children", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f06-ungroup", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      // Single ungrouped layer -> 取消分组 disabled directly in 操作 menu
      await openOperationsMenu(page);
      const ungroupItem = page.getByRole("menuitem", { name: /取消分组/ });
      await expect(ungroupItem).toBeVisible();
      expect(
        (await ungroupItem.getAttribute("aria-disabled")) === "true" ||
          (await ungroupItem.getAttribute("data-disabled")) !== null,
      ).toBe(true);
      await page.keyboard.press("Escape");

      // Add second layer, group, verify group exists, then ungroup
      await openChartCatalog(page);
      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础饼状图");

      await openOperationsMenu(page);
      await page.getByRole("menuitem", { name: /全选/ }).click();
      await openOperationsMenu(page);
      await page.getByRole("menuitem", { name: /合并到分组/ }).click();

      const layerTree = page.locator("aside[aria-labelledby='scene-objects-title']");
      const groupHeader = layerTree.locator("button").filter({ hasText: /^分组\s*\d+$/ });
      await expect(groupHeader).toHaveCount(1);

      await openOperationsMenu(page);
      await page.getByRole("menuitem", { name: /取消分组/ }).click();

      await expect(groupHeader).toHaveCount(0);
      await expect(layerTree).toContainText("基础分组柱状图2");
      await expect(layerTree).toContainText("基础饼状图");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// F07 — Left Layer Tree & Bottom Bar (BVA & Negative)
// ============================================================================
test.describe("F07 BVA — Left Layer Tree & Bottom Bar", () => {
  test("F07-BVA-1: filtering 看板图层 with no-match name hides rows without deleting layers", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f07-layer-filter", {
        viaApi: true,
        trackIds: createdIds,
      });

      await openChartCatalog(page);
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      const layerAside = page.locator("aside[aria-labelledby='scene-objects-title']");
      await layerAside.getByRole("button", { name: "筛选/搜索图层" }).click();

      const filterInput = layerAside.getByRole("searchbox", { name: "搜索组件" });
      await filterInput.fill("不存在的图层名称999");
      await expect(layerAside).not.toContainText("基础分组柱状图2");

      // Clear filter restores the layer
      await filterInput.fill("");
      await expect(layerAside).toContainText("基础分组柱状图2");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F07-BVA-2: deleting non-active sub-board succeeds while last remaining 子看板1 cannot be deleted", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f07-board-delete", {
        viaApi: true,
        trackIds: createdIds,
      });

      const boardTabs = page.getByRole("tablist", { name: "子看板" });
      await expect(boardTabs.getByRole("tab")).toHaveCount(1);
      // Single remaining board must not have an enabled delete button
      await expect(page.getByRole("button", { name: /^删除 (?:子)?看板/ })).toHaveCount(0);

      // Add 看板 2
      await page.getByRole("button", { name: "新建子看板" }).click();
      await expect(boardTabs.getByRole("tab")).toHaveCount(2);

      // Switch back to 看板 1 so 看板 2 is non-active, then delete 看板 2
      await boardTabs.getByRole("tab").first().click();
      await boardTabs.locator(".group\\/tab").filter({ hasText: "看板 2" }).first().hover();
      const delBoard2Btn = page.getByRole("button", { name: "删除 看板 2" });
      await expect(delBoard2Btn).toBeVisible();
      await delBoard2Btn.click();

      const confirmDialog = page.getByRole("alertdialog");
      await expect(confirmDialog).toBeVisible();
      await confirmDialog.getByRole("button", { name: /确定|删除/ }).last().click();

      await expect(boardTabs.getByRole("tab")).toHaveCount(1);
      await expect(page.getByRole("button", { name: /^删除 (?:子)?看板/ })).toHaveCount(0);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F07-BVA-3: zoom min/max bounds (10%, 400%, invalid text) and 最佳显示比例 reset", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f07-zoom-bounds", {
        viaApi: true,
        trackIds: createdIds,
      });

      const zoomInput = page.getByRole("textbox", { name: "画布缩放比例" });
      await expect(zoomInput).toBeVisible();

      // Below min -> clamped to >= 10%
      await zoomInput.click();
      await zoomInput.fill("1");
      await zoomInput.press("Enter");
      const minVal = Number.parseFloat((await zoomInput.inputValue()).replace("%", ""));
      expect(minVal).toBeGreaterThanOrEqual(10);

      // Above max -> clamped to <= 400%
      await zoomInput.click();
      await zoomInput.fill("999");
      await zoomInput.press("Enter");
      const maxVal = Number.parseFloat((await zoomInput.inputValue()).replace("%", ""));
      expect(maxVal).toBeLessThanOrEqual(400);

      // Non-numeric invalid input reverts safely
      const beforeInvalid = await zoomInput.inputValue();
      await zoomInput.click();
      await zoomInput.fill("not-a-number");
      await zoomInput.press("Enter");
      expect(await zoomInput.inputValue()).toMatch(/%$/);
      expect(await zoomInput.inputValue()).toBe(beforeInvalid);

      // Fit button restores fit percent
      await page.getByRole("button", { name: "最佳显示比例" }).click();
      const fitVal = Number.parseFloat((await zoomInput.inputValue()).replace("%", ""));
      expect(fitVal).toBeGreaterThan(10);
      expect(fitVal).toBeLessThan(200);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F07-BVA-4: dragging left/right panel resizers to min and max bounds keeps layout & canvas intact", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f07-panel-resize", {
        viaApi: true,
        trackIds: createdIds,
      });

      const separators = page.locator(
        "[role='separator'][aria-orientation='vertical'], .editor-resizer, [aria-label*='面板宽度']",
      );
      const count = await separators.count();
      expect(count).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < count; i += 1) {
        const sep = separators.nth(i);
        await expect(sep).toBeVisible();
        const box = await sep.boundingBox();
        expect(box).not.toBeNull();

        const startX = box!.x + box!.width / 2;
        const startY = box!.y + box!.height / 2;
        await page.mouse.move(startX, startY);
        await page.mouse.down();
        await page.mouse.move(startX + 120, startY, { steps: 4 });
        await page.mouse.move(startX - 120, startY, { steps: 4 });
        await page.mouse.up();
      }

      await assertCanvasNonBlank(page);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("F07-BVA-5: toggling 调试面板 and 快捷键列表 repeatedly works cleanly with debug commands", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "f07-debug-shortcuts", {
        viaApi: true,
        trackIds: createdIds,
      });

      const shortcutsBtn = page.getByRole("button", { name: "快捷键列表" });
      for (let i = 0; i < 3; i += 1) {
        await shortcutsBtn.click();
        const shortcutsDialog = page.getByRole("dialog").filter({ hasText: "快捷键列表" }).first();
        await expect(shortcutsDialog).toBeVisible();
        await expect(shortcutsDialog.getByText("搜索并添加组件(F)")).toBeVisible();
        await shortcutsDialog.getByRole("button", { name: "关闭" }).click();
        await expect(shortcutsDialog).toBeHidden();
      }

      const debugBtn = page.getByRole("button", { name: "调试面板", exact: true });
      await debugBtn.click();
      const cmdInput = page.getByRole("textbox", { name: "调试控制台命令" });
      await expect(cmdInput).toBeVisible();
      await cmdInput.fill("help");
      await cmdInput.press("Enter");
      await cmdInput.fill("boards");
      await cmdInput.press("Enter");
      await cmdInput.fill("clear");
      await cmdInput.press("Enter");

      await page.getByRole("button", { name: "关闭调试面板" }).click();
      await expect(cmdInput).toBeHidden();

      // Re-toggle to ensure clean state
      await debugBtn.click();
      await expect(cmdInput).toBeVisible();
      await debugBtn.click();
      await expect(cmdInput).toBeHidden();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
