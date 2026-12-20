import { expect, test, type APIRequestContext, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { PNG } from "pngjs";
import {
  decodeDataFeedFb,
  decodeMockRequestsFb,
} from "../support/flatbuffersWire";
import {
  CHART_FIELD_SCHEMAS,
  DARK_CHART_CATEGORIES,
  LIGHT_CHART_CATEGORIES,
  LIGHT_CHART_NAMES,
} from "../support/catalogData";
import {
  addApiConnectorSource,
  addFileConnectorSource,
  addWebSocketConnectorSource,
  commitMainDataSourceDialog,
  openEditDataSourceDialog,
  setSourceRefreshInDetail,
} from "../support/dataSourceModalHelpers";
import {
  addChartByName,
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  createAndOpenProject,
  getRuntimeEnv,
  openChartCatalog,
  selectChartCategory,
  selectThemeTab,
  waitForAnimationFrames,
  waitForCanvasReady,
  type ErrorGate,
} from "../support/oracles";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function inspectorPanel(page: Page): Locator {
  return page.locator('aside[aria-label="属性检查器"]');
}

function layerTreePanel(page: Page): Locator {
  return page.getByRole("tree", { name: "看板图层" }).first();
}

function cropPngBuffer(
  pngBuf: Buffer,
  region: { xRatio: number; yRatio: number; wRatio: number; hRatio: number },
): Buffer {
  const src = PNG.sync.read(pngBuf);
  const x0 = Math.max(0, Math.floor(src.width * region.xRatio));
  const y0 = Math.max(0, Math.floor(src.height * region.yRatio));
  const w = Math.max(1, Math.min(src.width - x0, Math.floor(src.width * region.wRatio)));
  const h = Math.max(1, Math.min(src.height - y0, Math.floor(src.height * region.hRatio)));
  const dst = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y += 1) {
    const srcStart = ((y0 + y) * src.width + x0) * 4;
    const dstStart = y * w * 4;
    src.data.copy(dst.data, dstStart, srcStart, srcStart + w * 4);
  }
  return PNG.sync.write(dst);
}

function countBandDiffFromCornerBg(
  pngBuf: Buffer,
  region: { xRatio: number; yRatio: number; wRatio: number; hRatio: number },
): number {
  const img = PNG.sync.read(pngBuf);
  const bgR = img.data[0] ?? 0;
  const bgG = img.data[1] ?? 0;
  const bgB = img.data[2] ?? 0;
  const x0 = Math.max(0, Math.floor(img.width * region.xRatio));
  const y0 = Math.max(0, Math.floor(img.height * region.yRatio));
  const x1 = Math.min(img.width, Math.ceil(img.width * (region.xRatio + region.wRatio)));
  const y1 = Math.min(img.height, Math.ceil(img.height * (region.yRatio + region.hRatio)));
  let nonBg = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const idx = (y * img.width + x) * 4;
      if (
        Math.abs((img.data[idx] ?? 0) - bgR) +
          Math.abs((img.data[idx + 1] ?? 0) - bgG) +
          Math.abs((img.data[idx + 2] ?? 0) - bgB) >
        24
      ) {
        nonBg += 1;
      }
    }
  }
  return nonBg;
}

async function openInspectorTab(
  page: Page,
  tab: "样式" | "交互" | "数据" | "代码",
): Promise<Locator> {
  const inspector = inspectorPanel(page);
  await expect(inspector).toBeVisible();
  const tabBtn = inspector.getByRole("tab", { name: tab, exact: true });
  await expect(tabBtn).toBeVisible();
  await tabBtn.click();
  await expect(tabBtn).toHaveAttribute("aria-selected", "true");
  return inspector;
}

async function triggerTopMenu(
  page: Page,
  menuLabel: "项目" | "数据" | "操作" | "3D",
  itemLabel: string,
  subItemLabel?: string,
): Promise<void> {
  const trigger = page
    .locator("header")
    .getByRole("menubar")
    .getByRole("menuitem", { name: new RegExp(`^${escapeRegExp(menuLabel)}$`) })
    .first();
  await expect(trigger).toBeVisible();
  await trigger.click();

  const item = page.getByRole("menuitem", { name: new RegExp(escapeRegExp(itemLabel)) }).first();
  await expect(item).toBeVisible();
  if (subItemLabel) {
    await item.hover();
    const subItem = page.getByRole("menuitem", { name: new RegExp(escapeRegExp(subItemLabel)) }).first();
    await expect(subItem).toBeVisible();
    await subItem.click();
  } else {
    await item.click();
  }
}

async function addChartsFromCatalog(
  page: Page,
  theme: "深色" | "浅色",
  items: ReadonlyArray<{ category: string; name: string }>,
): Promise<void> {
  for (const item of items) {
    await openChartCatalog(page);
    await selectThemeTab(page, theme);
    await selectChartCategory(page, item.category);
    await addChartByName(page, item.name);
    await expect(layerTreePanel(page).getByText(item.name).first()).toBeVisible();
  }
}

async function selectLayerInTree(page: Page, layerName: string): Promise<void> {
  const tree = layerTreePanel(page);
  const item = tree.getByRole("treeitem", { name: new RegExp(escapeRegExp(layerName)) }).or(tree.getByText(layerName, { exact: false })).first();
  await expect(item).toBeVisible();
  await item.click();
  await expect(inspectorPanel(page)).toContainText(layerName);
}

async function ensureSectionExpanded(container: Locator, sectionTitle: string): Promise<Locator> {
  const exactPattern = new RegExp(`^${escapeRegExp(sectionTitle)}$`);
  const trigger = container
    .locator('[data-slot="collapsible-trigger"]')
    .filter({ hasText: exactPattern })
    .or(container.getByRole("button", { name: exactPattern }))
    .or(container.getByText(exactPattern))
    .first();
  await expect(trigger).toBeAttached();
  await trigger.scrollIntoViewIfNeeded();
  await expect(trigger).toBeVisible();

  const expandedAttr = await trigger.getAttribute("aria-expanded");
  if (expandedAttr === "false") {
    await trigger.click();
  } else if (expandedAttr === null) {
    const parentTrigger = trigger.locator("xpath=ancestor-or-self::*[@aria-expanded][1]");
    if (
      (await parentTrigger.count()) > 0 &&
      (await parentTrigger.getAttribute("aria-expanded")) === "false"
    ) {
      await parentTrigger.click();
    }
  }

  const collapsibleContainer = trigger.locator('xpath=ancestor-or-self::*[@data-slot="collapsible"][1]');
  await expect(collapsibleContainer.first()).toBeVisible();
  return collapsibleContainer.first();
}

async function toggleSectionSwitch(
  container: Locator,
  sectionTitle: string,
  desiredState = true,
): Promise<Locator> {
  const sectionContainer = await ensureSectionExpanded(container, sectionTitle);
  const namedSwitch = container.getByRole("switch", {
    name: `${sectionTitle}开关`,
    exact: true,
  });
  const toggle =
    (await namedSwitch.count()) > 0
      ? namedSwitch.first()
      : sectionContainer.getByRole("switch").first();
  await expect(toggle).toBeAttached();
  await toggle.scrollIntoViewIfNeeded();
  await expect(toggle).toBeVisible();
  const checked = (await toggle.getAttribute("aria-checked")) === "true";
  if (checked !== desiredState) {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-checked", desiredState ? "true" : "false");
  return sectionContainer;
}

async function applyColorControl(
  page: Page,
  colorControl: Locator,
  hex: string,
): Promise<void> {
  await expect(colorControl).toBeAttached();
  await colorControl.scrollIntoViewIfNeeded();
  await expect(colorControl).toBeVisible();
  const tagName = await colorControl.evaluate((el) => el.tagName.toLowerCase());
  if (tagName === "input") {
    await colorControl.fill(hex);
    await colorControl.press("Enter");
    return;
  }

  await colorControl.click();
  const hexaInput = page.getByLabel("HEXA").first();
  await expect(hexaInput).toBeVisible();
  await hexaInput.fill(hex);
  await hexaInput.press("Enter");
  const confirmBtn = page.getByRole("button", { name: /^确定$/ }).last();
  if (await confirmBtn.isVisible().catch(() => false)) {
    await confirmBtn.click();
  } else if (await hexaInput.isVisible().catch(() => false)) {
    await colorControl.click();
  }
  if (await hexaInput.isVisible().catch(() => false)) {
    await page.keyboard.press("Escape");
  }
  await expect(hexaInput).toBeHidden({ timeout: 3000 });
}

async function setLayerBounds(
  page: Page,
  bounds: { x: number; y: number; w: number; h: number },
): Promise<void> {
  const inspector = await openInspectorTab(page, "样式");
  const sizeSection = await ensureSectionExpanded(inspector, "大小&位置");

  const pairs: Array<[string, number]> = [
    ["组件大小 W", bounds.w],
    ["组件大小 H", bounds.h],
    ["组件位置 X", bounds.x],
    ["组件位置 Y", bounds.y],
  ];
  for (const [label, val] of pairs) {
    const input = sizeSection.getByLabel(label, { exact: true }).or(inspector.getByLabel(label, { exact: true })).first();
    await expect(input, `Bounds input "${label}" must be visible`).toBeVisible();
    await input.fill(String(val));
    await input.press("Enter");
  }
  await waitForAnimationFrames(page, 2);
}

async function selectPublicDataSource(
  page: Page,
  dataInspector: Locator,
  sourceName: string,
): Promise<void> {
  const publicTab = dataInspector.getByRole("tab", { name: "看板公共数据", exact: true }).first();
  await expect(publicTab).toBeVisible();
  await publicTab.click();
  const sourceSelect = dataInspector
    .getByRole("combobox")
    .filter({ hasText: /请选择数据源|实时|认证|销售|月度|二开|共享|联动|资产|暂无/ })
    .first();
  await expect(sourceSelect).toBeVisible();
  await sourceSelect.click();
  const option = page.getByRole("option", { name: new RegExp(escapeRegExp(sourceName)) }).first();
  await expect(option).toBeVisible();
  await option.click();
  await waitForAnimationFrames(page, 3);
}

async function bindSlotField(page: Page, slot: Locator, colName: string): Promise<void> {
  const removeBtns = slot.locator('button[aria-label^="移除"]');
  while ((await removeBtns.count()) > 0) {
    await removeBtns.first().click();
  }
  const trigger = slot.getByRole("button", { name: "拖入数据字段" }).first();
  await expect(trigger).toBeVisible();
  await trigger.click();
  const item = page.getByRole("menuitem", { name: colName, exact: true }).first();
  await expect(item).toBeVisible();
  await item.click();
}

async function saveProjectAndReload(
  page: Page,
  projectId: string,
): Promise<void> {
  const trigger = page
    .locator("header")
    .getByRole("menubar")
    .getByRole("menuitem", { name: /^项目$/ })
    .first();
  await expect(trigger).toBeVisible();
  await trigger.click();

  const saveItem = page.getByRole("menuitem", { name: /保存项目\(S\)/ }).first();
  await expect(saveItem).toBeVisible();
  const isDisabled =
    (await saveItem.getAttribute("aria-disabled")) === "true" ||
    (await saveItem.getAttribute("data-disabled")) !== null;

  if (isDisabled) {
    await page.keyboard.press("Escape");
  } else {
    const patchPromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/projects/${encodeURIComponent(projectId)}`) &&
        res.request().method() === "PATCH",
      { timeout: 15_000 },
    );
    await saveItem.click();
    const patchRes = await patchPromise;
    expect(patchRes.status(), "Save project PATCH must return 200").toBe(200);
  }

  await page.reload();
  await waitForCanvasReady(page);
  await assertCanvasNonBlank(page);
}

interface PublishedSession {
  publishPage: Page;
  publishErrorGate: ErrorGate;
  publishedLink: string;
  slug: string;
}

async function publishAndOpenStandalone(
  page: Page,
  context: BrowserContext,
  request: APIRequestContext,
  projectId: string,
  projectName: string,
): Promise<PublishedSession> {
  const env = getRuntimeEnv();

  const publishBtn = page.getByRole("button", { name: "发布", exact: true });
  await expect(publishBtn).toBeVisible();
  await publishBtn.click();

  const dialog = page.getByRole("dialog", { name: "发布项目" });
  await expect(dialog).toBeVisible();

  const publishResponsePromise = page.waitForResponse(
    (res) =>
      res.url().includes(`/api/projects/${encodeURIComponent(projectId)}/publish`) &&
      res.request().method() === "POST",
    { timeout: 20_000 },
  );
  const submitBtn = dialog.getByRole("button", { name: /^(发布|更新发布)$/ });
  await expect(submitBtn).toBeEnabled();
  await submitBtn.click();

  const publishRes = await publishResponsePromise;
  expect(publishRes.status(), "POST /publish must return 200").toBe(200);

  await expect(page.getByRole("dialog", { name: "发布成功" })).toBeVisible();
  const linkInput = page.locator("#published-link");
  await expect(linkInput).toBeVisible();
  const publishedLink = await linkInput.inputValue();
  expect(publishedLink).toMatch(/\/publish\/\?project=[^&]+/);

  const slugMatch = publishedLink.match(/project=([^&]+)/);
  if (!slugMatch?.[1]) {
    throw new Error(`Could not parse slug from published link: ${publishedLink}`);
  }
  const slug = decodeURIComponent(slugMatch[1]);

  const dtpjRes = await request.get(`${env.baseUrl}/api/public/projects/${encodeURIComponent(slug)}`, {
    headers: { Accept: "application/x-flatbuffers" },
  });
  expect(dtpjRes.status()).toBe(200);
  expect(dtpjRes.headers()["content-type"]).toContain("application/x-flatbuffers");
  expect(dtpjRes.headers()["cache-control"]).toContain("must-revalidate");
  expect(dtpjRes.headers()["etag"]).toBeTruthy();
  const dtpjBytes = await dtpjRes.body();
  expect(dtpjBytes.byteLength).toBeGreaterThan(32);

  const publishPage = await context.newPage();
  const publishErrorGate = attachErrorGate(publishPage);
  const targetUrl = publishedLink.startsWith("http")
    ? publishedLink
    : `${env.baseUrl}${publishedLink.startsWith("/") ? "" : "/"}${publishedLink}`;

  await publishPage.goto(targetUrl);
  await waitForCanvasReady(publishPage, 'canvas[aria-label="发布场景"]');

  const viewerBar = publishPage.locator('nav[aria-label="发布画面控制栏"]');
  await expect(viewerBar).toBeVisible();
  await expect(viewerBar.locator(".project-title")).toHaveText(projectName);

  const hasReactMount = await publishPage.evaluate(() => {
    const rootEl = document.getElementById("root");
    if (rootEl) return true;
    const keys = Object.keys(document.body);
    return keys.some((k) => k.startsWith("__reactContainer") || k.startsWith("__reactFiber"));
  });
  expect(hasReactMount, "Publish page must run standalone without React").toBe(false);

  await assertCanvasNonBlank(publishPage, 'canvas[aria-label="发布场景"]');

  return { publishPage, publishErrorGate, publishedLink, slug };
}

test.describe("Tier 4 — Real-World End-User Dashboard Applications", () => {
  test.describe.configure({ timeout: 120_000 });

  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("Scenario 1 — Enterprise Dark KPI Command Center (6-chart dark suite, colors, legend, tooltip, reference line, save/reload/publish)", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let published: PublishedSession | null = null;

    try {
      const project = await createAndOpenProject(page, request, "e2e-t4-dark-kpi", {
        trackIds: createdIds,
      });

      const beforeChartsPng = await captureCanvasPng(page);
      // Center-origin 1920x1080 grid: X in [-960..960], Y in [-540..540]
      const dashboardCharts = [
        { category: "柱状图", name: "基础分组柱状图2", bounds: { x: -600, y: -240, w: 560, h: 420 } },
        { category: "双轴图", name: "基础堆叠双轴图", bounds: { x: 0, y: -240, w: 560, h: 420 } },
        { category: "仪表盘", name: "基础仪表盘", bounds: { x: 600, y: -240, w: 560, h: 420 } },
        { category: "水球图", name: "基础水球图", bounds: { x: -600, y: 240, w: 560, h: 420 } },
        { category: "饼图", name: "基础环形图", bounds: { x: 0, y: 240, w: 560, h: 420 } },
        { category: "雷达图", name: "基础雷达图", bounds: { x: 600, y: 240, w: 560, h: 420 } },
      ] as const;

      await addChartsFromCatalog(
        page,
        "深色",
        dashboardCharts.map(({ category, name }) => ({ category, name })),
      );

      for (const chart of dashboardCharts) {
        await selectLayerInTree(page, chart.name);
        await setLayerBounds(page, chart.bounds);
      }

      // Settle entrance animations before capturing baseline diff
      await page.waitForTimeout(1100);
      await waitForAnimationFrames(page, 4);
      const afterChartsPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeChartsPng, afterChartsPng, 0.005);

      // Configure 基础分组柱状图2: custom series color, legend, tooltip, reference line
      await selectLayerInTree(page, "基础分组柱状图2");
      const inspector = await openInspectorTab(page, "样式");
      await expect(inspector.getByRole("link", { name: /查看教程/ })).toHaveCount(0);

      const beforeStylePng = await captureCanvasPng(page);

      const colorSection = await ensureSectionExpanded(inspector, "颜色");
      const seriesColorBtn = colorSection.locator('button[aria-label^="选择"]').first();
      await applyColorControl(page, seriesColorBtn, "#38bdf8");

      await toggleSectionSwitch(inspector, "图例", true);
      await toggleSectionSwitch(inspector, "提示信息", true);
      await toggleSectionSwitch(inspector, "辅助线", true);

      const refSection = await ensureSectionExpanded(inspector, "辅助线");
      const addRefBtn = refSection.getByRole("button", { name: "添加辅助线", exact: true }).first();
      await expect(addRefBtn).toBeVisible();
      await addRefBtn.click();

      // Configure 基础仪表盘 max scale & 基础水球图 default level
      await selectLayerInTree(page, "基础仪表盘");
      const gaugeStyle = await openInspectorTab(page, "样式");
      const gaugeBasic = await ensureSectionExpanded(gaugeStyle, "基本设置");
      const maxScaleInput = gaugeBasic.getByRole("spinbutton", { name: "最大刻度" }).first();
      await expect(maxScaleInput).toBeVisible();
      await maxScaleInput.fill("100");
      await maxScaleInput.press("Enter");

      await selectLayerInTree(page, "基础水球图");
      const liquidStyle = await openInspectorTab(page, "样式");
      const liquidBasic = await ensureSectionExpanded(liquidStyle, "基本设置");
      const defaultLiquidInput = liquidBasic.getByRole("spinbutton", { name: "默认值" }).first();
      await expect(defaultLiquidInput).toBeVisible();
      await defaultLiquidInput.fill("72");
      await defaultLiquidInput.press("Enter");

      await waitForAnimationFrames(page, 6);
      const afterStylePng = await captureCanvasPng(page);
      assertCanvasMutated(beforeStylePng, afterStylePng, 0.001);

      // Save -> reload -> verify full persistence
      await saveProjectAndReload(page, project.id);

      for (const chart of dashboardCharts) {
        await expect(layerTreePanel(page).getByText(chart.name).first()).toBeVisible();
      }

      await selectLayerInTree(page, "基础分组柱状图2");
      const reloadedInspector = await openInspectorTab(page, "样式");
      const refSwitch = reloadedInspector.getByRole("switch", { name: "辅助线开关", exact: true }).first();
      await expect(refSwitch).toHaveAttribute("aria-checked", "true");
      const reloadedColorSection = await ensureSectionExpanded(reloadedInspector, "颜色");
      await expect(reloadedColorSection.locator('button[aria-label^="选择"]').first()).toHaveCSS(
        "background-color",
        "rgb(56, 189, 248)",
      );

      await selectLayerInTree(page, "基础仪表盘");
      const reloadedGauge = await openInspectorTab(page, "样式");
      await ensureSectionExpanded(reloadedGauge, "基本设置");
      await expect(reloadedGauge.getByRole("spinbutton", { name: "最大刻度" }).first()).toHaveValue("100");

      await selectLayerInTree(page, "基础水球图");
      const reloadedLiquid = await openInspectorTab(page, "样式");
      await ensureSectionExpanded(reloadedLiquid, "基本设置");
      await expect(reloadedLiquid.getByRole("spinbutton", { name: "默认值" }).first()).toHaveValue("72");

      // Publish -> verify /publish/?project=<slug> renders all 6 grid sectors non-blank
      published = await publishAndOpenStandalone(page, context, request, project.id, project.name);
      const pubPng = await captureCanvasPng(published.publishPage, 'canvas[aria-label="发布场景"]');
      expect(countBandDiffFromCornerBg(pubPng, { xRatio: 0.08, yRatio: 0.1, wRatio: 0.25, hRatio: 0.35 })).toBeGreaterThan(200);
      expect(countBandDiffFromCornerBg(pubPng, { xRatio: 0.65, yRatio: 0.55, wRatio: 0.25, hRatio: 0.35 })).toBeGreaterThan(200);

      published.publishErrorGate.assertClean();
      errorGate.assertClean();
    } finally {
      if (published) {
        published.publishErrorGate.detach();
        await published.publishPage.close();
      }
      errorGate.detach();
    }
  });

  test("Scenario 2 — Light-Theme Executive Analytics Board (浅色 catalog order 条形图 before 柱状图, 6 light charts, borders/backgrounds, publish)", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let published: PublishedSession | null = null;

    try {
      const project = await createAndOpenProject(page, request, "e2e-t4-light-exec", {
        trackIds: createdIds,
      });

      const popup = await openChartCatalog(page);
      await selectThemeTab(page, "浅色");

      const chartNavBtn = popup.locator('nav[aria-label="组件库分类"] button').filter({ hasText: /^图表/ }).first();
      await chartNavBtn.click();
      await expect(chartNavBtn).toContainText(String(LIGHT_CHART_NAMES.length));

      // Verify Light-mode category tab order puts 条形图 before 柱状图
      const barPill = popup.locator("xpath=.//button[normalize-space()='条形图' and not(ancestor::nav)]").first();
      const colPill = popup.locator("xpath=.//button[normalize-space()='柱状图' and not(ancestor::nav)]").first();
      await expect(barPill).toBeVisible();
      await expect(colPill).toBeVisible();
      const barBox = await barPill.boundingBox();
      const colBox = await colPill.boundingBox();
      expect(barBox && colBox, "Bar and Column pills must have bounding boxes").toBeTruthy();
      expect(barBox!.x, "In 浅色 mode, 条形图 must precede 柱状图").toBeLessThan(colBox!.x);
      expect(LIGHT_CHART_CATEGORIES[0]).toBe("条形图");
      expect(DARK_CHART_CATEGORIES[0]).toBe("柱状图");

      const lightCharts = [
        { category: "条形图", name: "T型分组条形图", bounds: { x: -600, y: -240, w: 560, h: 420 } },
        { category: "折线图", name: "基础平滑折线图", bounds: { x: 0, y: -240, w: 560, h: 420 } },
        { category: "面积图", name: "基础平滑面积图", bounds: { x: 600, y: -240, w: 560, h: 420 } },
        { category: "饼图", name: "基础玫瑰图", bounds: { x: -600, y: 240, w: 560, h: 420 } },
        { category: "百分比图", name: "基础百分比图", bounds: { x: 0, y: 240, w: 560, h: 420 } },
        { category: "漏斗图", name: "基础漏斗图", bounds: { x: 600, y: 240, w: 560, h: 420 } },
      ] as const;

      await addChartsFromCatalog(
        page,
        "浅色",
        lightCharts.map(({ category, name }) => ({ category, name })),
      );

      for (const chart of lightCharts) {
        await selectLayerInTree(page, chart.name);
        await setLayerBounds(page, chart.bounds);
      }

      // Settle entrance animations before capturing baseline diff
      await page.waitForTimeout(1100);
      await waitForAnimationFrames(page, 4);
      const beforeCardStylePng = await captureCanvasPng(page);

      // Style borders & backgrounds on T型分组条形图 and 基础平滑折线图
      for (const styledName of ["T型分组条形图", "基础平滑折线图"]) {
        await selectLayerInTree(page, styledName);
        const inspector = await openInspectorTab(page, "样式");

        const borderSection = await toggleSectionSwitch(inspector, "边框设置", true);
        const borderWidth = borderSection
          .getByRole("spinbutton", { name: "边框宽度" })
          .or(borderSection.locator("#chart-layer-border-width"))
          .first();
        await borderWidth.fill("2");
        await borderWidth.press("Enter");
        const dashedRadio = borderSection.getByRole("radio", { name: "虚线", exact: true }).first();
        await expect(dashedRadio).toBeVisible();
        await dashedRadio.click();

        const bgSection = await toggleSectionSwitch(inspector, "背景设置", true);
        const bgColorBtn = bgSection.getByRole("button", { name: "选择背景颜色" }).first();
        await applyColorControl(page, bgColorBtn, "#f8fafc");
      }

      await waitForAnimationFrames(page, 6);
      const afterCardStylePng = await captureCanvasPng(page);
      assertCanvasMutated(beforeCardStylePng, afterCardStylePng, 0.001);

      await saveProjectAndReload(page, project.id);

      for (const chart of lightCharts) {
        await expect(layerTreePanel(page).getByText(chart.name).first()).toBeVisible();
      }
      await selectLayerInTree(page, "T型分组条形图");
      const reloadedInspector = await openInspectorTab(page, "样式");
      await expect(reloadedInspector.getByRole("switch", { name: "边框设置开关", exact: true }).first()).toHaveAttribute(
        "aria-checked",
        "true",
      );
      const reloadedBorderSec = await ensureSectionExpanded(reloadedInspector, "边框设置");
      await expect(reloadedBorderSec.getByRole("radio", { name: "虚线", exact: true }).first()).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await expect(reloadedInspector.getByRole("switch", { name: "背景设置开关", exact: true }).first()).toHaveAttribute(
        "aria-checked",
        "true",
      );

      published = await publishAndOpenStandalone(page, context, request, project.id, project.name);
      const pubPng = await captureCanvasPng(published.publishPage, 'canvas[aria-label="发布场景"]');
      // Light card background (#f8fafc) in top-left & top-center sectors should produce high non-bg pixel coverage
      expect(countBandDiffFromCornerBg(pubPng, { xRatio: 0.08, yRatio: 0.1, wRatio: 0.55, hRatio: 0.35 })).toBeGreaterThan(500);

      published.publishErrorGate.assertClean();
      errorGate.assertClean();
    } finally {
      if (published) {
        published.publishErrorGate.detach();
        await published.publishPage.close();
      }
      errorGate.detach();
    }
  });

  test("Scenario 3 — Real-Time Hydrology & Streaming Telemetry Dashboard (WS /ws/stream + GET /api/mock/tick auto-refresh + 数据联动 + publish live ticks)", async ({
    page,
    context,
    request,
  }) => {
    const env = getRuntimeEnv();
    const errorGate = attachErrorGate(page);
    let published: PublishedSession | null = null;

    try {
      await request.post(`${env.mockUrl}/api/mock/tick/reset`);
      await request.post(`${env.mockUrl}/api/mock/_requests/reset`);

      const project = await createAndOpenProject(page, request, "e2e-t4-hydrology", {
        trackIds: createdIds,
      });

      const hydroCharts = [
        { category: "其他", name: "雨量关系图", bounds: { x: -460, y: -240, w: 840, h: 420 } },
        { category: "其他", name: "柱形雨量图", bounds: { x: 460, y: -240, w: 840, h: 420 } },
        { category: "折线图", name: "基础折线图", bounds: { x: -460, y: 240, w: 840, h: 420 } },
        { category: "水球图", name: "基础水球图", bounds: { x: 460, y: 240, w: 840, h: 420 } },
      ] as const;

      await addChartsFromCatalog(
        page,
        "深色",
        hydroCharts.map(({ category, name }) => ({ category, name })),
      );
      for (const chart of hydroCharts) {
        await selectLayerInTree(page, chart.name);
        await setLayerBounds(page, chart.bounds);
      }

      // 1. Add WebSocket data source pointing to mockServer /ws/stream
      await addWebSocketConnectorSource(page, {
        name: "实时水文流",
        url: env.wsMockUrl,
        expectPreviewText: "实时流A",
      });

      // 2. Add polling API data source pointing to /api/mock/tick with auto-refresh
      await addApiConnectorSource(page, {
        name: "水位定时采集",
        url: `${env.mockUrl}/api/mock/tick`,
        postScript:
          `const row = Array.isArray(pm.response.data) ? pm.response.data[0] : {};\n` +
          `const t = Number(row.tick || 1);\n` +
          `const level = [15, 88, 30, 70, 48][t % 5];\n` +
          `return [\n` +
          `  { category: "实时点位", value: level, tick: t },\n` +
          `  { category: "上游站点", value: ((level + 29) % 76) + 12, tick: t },\n` +
          `  { category: "下游站点", value: 100 - level, tick: t }\n` +
          `];`,
        expectStep1Text: "实时点位",
      });

      // Configure auto-refresh frequency ("每秒") via 编辑数据(D)...
      const editDataDialog = await openEditDataSourceDialog(page);
      await editDataDialog
        .locator('[data-testid="ds-connection-tree"]')
        .getByRole("button", { name: "水位定时采集", exact: true })
        .first()
        .click();
      await setSourceRefreshInDetail(editDataDialog, "每秒");
      await commitMainDataSourceDialog(page);

      // 3. Bind public data sources + enable cross-chart 数据联动
      await selectLayerInTree(page, "雨量关系图");
      const rainData = await openInspectorTab(page, "数据");
      await selectPublicDataSource(page, rainData, "实时水文流");
      await ensureSectionExpanded(rainData, "数据联动");
      const rainBroadcast = rainData.getByRole("switch", { name: "联动其他组件", exact: true }).first();
      await expect(rainBroadcast).toBeVisible();
      if ((await rainBroadcast.getAttribute("aria-checked")) !== "true") {
        await rainBroadcast.click();
      }
      await expect(rainBroadcast).toHaveAttribute("aria-checked", "true");

      await selectLayerInTree(page, "柱形雨量图");
      const barRainData = await openInspectorTab(page, "数据");
      await selectPublicDataSource(page, barRainData, "实时水文流");
      await ensureSectionExpanded(barRainData, "数据联动");
      const barRainReceive = barRainData.getByRole("switch", { name: "受其他组件联动", exact: true }).first();
      await expect(barRainReceive).toBeVisible();
      if ((await barRainReceive.getAttribute("aria-checked")) !== "true") {
        await barRainReceive.click();
      }
      await expect(barRainReceive).toHaveAttribute("aria-checked", "true");

      await selectLayerInTree(page, "基础折线图");
      const lineData = await openInspectorTab(page, "数据");
      await selectPublicDataSource(page, lineData, "水位定时采集");
      await ensureSectionExpanded(lineData, "数据联动");
      const lineReceive = lineData.getByRole("switch", { name: "受其他组件联动", exact: true }).first();
      await expect(lineReceive).toBeVisible();
      if ((await lineReceive.getAttribute("aria-checked")) !== "true") {
        await lineReceive.click();
      }

      await selectLayerInTree(page, "基础水球图");
      const liquidData = await openInspectorTab(page, "数据");
      await selectPublicDataSource(page, liquidData, "水位定时采集");

      // Settle animations, then manual refresh in editor hits /api/data-proxy and mutates canvas
      await page.waitForTimeout(1100);
      await waitForAnimationFrames(page, 4);
      const beforeRefreshPng = await captureCanvasPng(page);
      const proxyRefreshPromise = page.waitForResponse(
        (res) => res.url().includes("/api/data-proxy") && res.status() === 200,
        { timeout: 15_000 },
      );
      await triggerTopMenu(page, "数据", "刷新数据");
      await proxyRefreshPromise;
      await page.waitForTimeout(200);
      await waitForAnimationFrames(page, 6);
      const afterRefreshPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeRefreshPng, afterRefreshPng, 0.0003);

      await saveProjectAndReload(page, project.id);

      // Publish & verify live ticks + WebSocket stream mutate the standalone publish canvas
      await request.post(`${env.mockUrl}/api/mock/_requests/reset`);
      published = await publishAndOpenStandalone(page, context, request, project.id, project.name);
      const publishPage = published.publishPage;
      await waitForAnimationFrames(publishPage, 4);

      const beforeLiveTickPng = await captureCanvasPng(publishPage, 'canvas[aria-label="发布场景"]');

      // Wait for at least 2 live /api/data-proxy tick responses initiated by the standalone publishPage itself
      let publishTickCount = 0;
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          publishPage.off("response", onResp);
          reject(
            new Error(
              `Publish runtime only received ${publishTickCount} /api/data-proxy tick responses within 12s`,
            ),
          );
        }, 12_000);
        const onResp = (res: import("@playwright/test").Response) => {
          if (res.url().includes("/api/data-proxy") && res.status() === 200) {
            const postBuf = res.request().postDataBuffer();
            let targetUrl = "";
            if (postBuf) {
              try {
                const reqEnv = decodeDataFeedFb(postBuf);
                targetUrl = reqEnv.proxyRequest?.url ?? "";
              } catch {
                targetUrl = "";
              }
            }
            if (targetUrl.includes("/api/mock/tick")) {
              publishTickCount += 1;
              if (publishTickCount >= 2) {
                clearTimeout(timer);
                publishPage.off("response", onResp);
                resolve();
              }
            }
          }
        };
        publishPage.on("response", onResp);
      });

      const reqRes = await request.get(`${env.mockUrl}/api/mock/_requests`);
      expect(reqRes.status()).toBe(200);
      const reqLog = decodeMockRequestsFb(await reqRes.body());
      expect(
        reqLog.requests.filter((r) => r.path === "/api/mock/tick").length,
        "Mock server did not record /api/mock/tick requests",
      ).toBeGreaterThanOrEqual(2);

      await waitForAnimationFrames(publishPage, 6);
      const afterLiveTickPng = await captureCanvasPng(publishPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(beforeLiveTickPng, afterLiveTickPng, 0.0003);

      // Exercise linkage click on top-left 雨量关系图 -> updates top-right 柱形雨量图 on /publish/
      const pubBox = await publishPage.locator('canvas[aria-label="发布场景"]').boundingBox();
      expect(pubBox).toBeTruthy();
      const topRightCrop = { xRatio: 0.5, yRatio: 0, wRatio: 0.5, hRatio: 0.5 };
      const computeCropDiffRatio = (aBuf: Buffer, bBuf: Buffer): number => {
        const a = PNG.sync.read(aBuf);
        const b = PNG.sync.read(bBuf);
        if (a.width !== b.width || a.height !== b.height || a.width === 0) return 0;
        let diff = 0;
        for (let idx = 0; idx < a.data.length; idx += 4) {
          const delta =
            Math.abs((a.data[idx] ?? 0) - (b.data[idx] ?? 0)) +
            Math.abs((a.data[idx + 1] ?? 0) - (b.data[idx + 1] ?? 0)) +
            Math.abs((a.data[idx + 2] ?? 0) - (b.data[idx + 2] ?? 0)) +
            Math.abs((a.data[idx + 3] ?? 0) - (b.data[idx + 3] ?? 0));
          if (delta > 8) diff += 1;
        }
        return diff / (a.width * a.height);
      };
      let linkageBefore = cropPngBuffer(afterLiveTickPng, topRightCrop);
      let linkageAfter = linkageBefore;
      outer: for (const xRatio of [0.18, 0.25, 0.34, 0.4438]) {
        for (const yRatio of [0.277, 0.244, 0.31, 0.215]) {
          const prePng = await captureCanvasPng(publishPage, 'canvas[aria-label="发布场景"]');
          linkageBefore = cropPngBuffer(prePng, topRightCrop);
          await publishPage.mouse.click(pubBox!.x + pubBox!.width * xRatio, pubBox!.y + pubBox!.height * yRatio);
          await waitForAnimationFrames(publishPage, 4);
          const postPng = await captureCanvasPng(publishPage, 'canvas[aria-label="发布场景"]');
          linkageAfter = cropPngBuffer(postPng, topRightCrop);
          if (computeCropDiffRatio(linkageBefore, linkageAfter) >= 0.0005) {
            break outer;
          }
        }
      }
      assertCanvasMutated(linkageBefore, linkageAfter, 0.0005);

      published.publishErrorGate.assertClean();
      errorGate.assertClean();
    } finally {
      if (published) {
        published.publishErrorGate.detach();
        await published.publishPage.close();
      }
      errorGate.detach();
    }
  });

  test("Scenario 4 — Authenticated 3-Step API + JsonPath Multi-Table Sales Funnel (pm.sendRequest + $.records[*]/$.summary[*] + 平均值/降序/筛选 + publish live fetch)", async ({
    page,
    context,
    request,
  }) => {
    const env = getRuntimeEnv();
    const errorGate = attachErrorGate(page);
    let published: PublishedSession | null = null;

    try {
      await request.post(`${env.mockUrl}/api/mock/_requests/reset`);

      const project = await createAndOpenProject(page, request, "e2e-t4-api-funnel", {
        trackIds: createdIds,
      });

      const funnelCharts = [
        { category: "漏斗图", name: "基础漏斗图", bounds: { x: -600, y: 0, w: 540, h: 520 } },
        { category: "柱状图", name: "基础堆叠柱状图2", bounds: { x: 0, y: 0, w: 540, h: 520 } },
        { category: "其他", name: "基础桑基图", bounds: { x: 600, y: 0, w: 540, h: 520 } },
      ] as const;

      await addChartsFromCatalog(
        page,
        "深色",
        funnelCharts.map(({ category, name }) => ({ category, name })),
      );
      for (const chart of funnelCharts) {
        await selectLayerInTree(page, chart.name);
        await setLayerBounds(page, chart.bounds);
      }

      // Source 1: 3-Step Authenticated API using pm.sendRequest + pm.variables + {{authToken}}
      await addApiConnectorSource(page, {
        name: "认证销售查询",
        method: "POST",
        url: `${env.mockUrl}/api/mock/query`,
        variables: [{ name: "region", initialValue: "华东" }],
        preScript:
          `const res = await pm.sendRequest({ url: "${env.mockUrl}/api/mock/auth-token", method: "POST" });\n` +
          `pm.variables.set("authToken", res.data.token);`,
        headers: [{ key: "Authorization", value: "Bearer {{authToken}}" }],
        rawBody: '{"region":"{{region}}"}',
        expectStep1Text: "一线城市",
        jsonPath: { rootPath: "$.rows[*]" },
        expectStep3Text: "一线城市",
      });

      // Source 2: Multi-table JsonPath extraction from /api/mock/sales
      await addApiConnectorSource(page, {
        name: "销售多表接口",
        url: `${env.mockUrl}/api/mock/sales`,
        expectStep1Text: "服务器",
        jsonPath: {
          rootPath: "$.records[*]",
          extraTables: ["$.summary[*]"],
        },
        expectStep3Text: "服务器",
      });

      // Bind charts with field mapping, 平均值 aggregation, 从大到小 sort, and 数据筛选
      await selectLayerInTree(page, "基础漏斗图");
      const funnelData = await openInspectorTab(page, "数据");
      await selectPublicDataSource(page, funnelData, "认证销售查询");
      expect(CHART_FIELD_SCHEMAS["基础漏斗图"]?.slots).toEqual(["分类字段", "取值字段"]);
      const funnelNameSlot = funnelData.locator('[aria-label="分类字段字段槽位"]').first();
      await bindSlotField(page, funnelNameSlot, "category");
      const funnelValSlot = funnelData.locator('[aria-label="取值字段字段槽位"]').first();
      await bindSlotField(page, funnelValSlot, "val1");

      await selectLayerInTree(page, "基础堆叠柱状图2");
      const colData = await openInspectorTab(page, "数据");
      await selectPublicDataSource(page, colData, "销售多表接口");

      // Bind X=category, Y=amount with 平均值 aggregation + 从大到小 + 指定行数范围
      const colXSlot = colData.locator('[aria-label="X轴字段字段槽位"]').first();
      await bindSlotField(page, colXSlot, "category");
      const colYSlot = colData.locator('[aria-label="Y轴字段字段槽位"]').first();
      await bindSlotField(page, colYSlot, "amount");

      const measureAgg = colYSlot
        .getByRole("combobox")
        .filter({ hasText: /^(总和|平均值|最小值|最大值|数量|不聚合)$/ })
        .first();
      await expect(measureAgg).toBeVisible();
      await measureAgg.click();
      await page.getByRole("option", { name: "平均值", exact: true }).first().click();

      const colSort = await ensureSectionExpanded(colData, "排序");
      await colSort.getByRole("radio", { name: "从大到小", exact: true }).first().click();

      const filterSection = await ensureSectionExpanded(colData, "数据筛选");
      const filterModeCombo = filterSection.getByRole("combobox").first();
      await expect(filterModeCombo).toBeVisible();
      await filterModeCombo.click();
      await page.getByRole("option", { name: "筛选数据源指定条数", exact: true }).first().click();
      await expect(filterSection.getByLabel("筛选条数", { exact: true })).toBeVisible();

      await selectLayerInTree(page, "基础桑基图");
      const sankeyData = await openInspectorTab(page, "数据");
      await selectPublicDataSource(page, sankeyData, "销售多表接口");
      const sankeySrc = sankeyData.locator('[aria-label="起点字段字段槽位"]').first();
      await bindSlotField(page, sankeySrc, "region");
      const sankeyDst = sankeyData.locator('[aria-label="终点字段字段槽位"]').first();
      await bindSlotField(page, sankeyDst, "category");
      const sankeyVal = sankeyData.locator('[aria-label="取值字段字段槽位"]').first();
      await bindSlotField(page, sankeyVal, "amount");

      await saveProjectAndReload(page, project.id);

      // Reset request logs before opening /publish/ so we verify live fetch on publish runtime
      await request.post(`${env.mockUrl}/api/mock/_requests/reset`);

      published = await publishAndOpenStandalone(page, context, request, project.id, project.name);

      await expect
        .poll(
          async () => {
            const reqRes = await request.get(`${env.mockUrl}/api/mock/_requests`);
            if (reqRes.status() !== 200) return false;
            const reqLog = decodeMockRequestsFb(await reqRes.body());
            const hasAuth = reqLog.requests.some((r) => r.path === "/api/mock/auth-token");
            const hasQueryWithToken = reqLog.requests.some(
              (r) =>
                r.path === "/api/mock/query" &&
                r.headers.some(
                  (h) =>
                    h.name.toLowerCase() === "authorization" &&
                    h.value === "Bearer e2e-token-12345",
                ),
            );
            const hasSales = reqLog.requests.some((r) => r.path === "/api/mock/sales");
            return hasAuth && hasQueryWithToken && hasSales;
          },
          { timeout: 15_000, message: "Publish page did not execute 3-step authenticated API + sales fetch" },
        )
        .toBe(true);

      await waitForAnimationFrames(published.publishPage, 6);
      await expect(published.publishPage.locator(".missing-data-badge")).toBeHidden();
      const pubPng = await captureCanvasPng(published.publishPage, 'canvas[aria-label="发布场景"]');
      expect(countBandDiffFromCornerBg(pubPng, { xRatio: 0.08, yRatio: 0.25, wRatio: 0.84, hRatio: 0.5 })).toBeGreaterThan(500);

      published.publishErrorGate.assertClean();
      errorGate.assertClean();
    } finally {
      if (published) {
        published.publishErrorGate.detach();
        await published.publishPage.close();
      }
      errorGate.detach();
    }
  });

  test("Scenario 5 — Conditional Alerting & Multi-State Operations Board (数据条件 AND/OR + 条件样式 + 多状态 auto-switch + 点击元素 -> 切换状态)", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let published: PublishedSession | null = null;

    try {
      const project = await createAndOpenProject(page, request, "e2e-t4-alerts", {
        trackIds: createdIds,
      });

      await addChartsFromCatalog(page, "深色", [
        { category: "柱状图", name: "基础分组柱状图3" },
        { category: "仪表盘", name: "基础仪表盘" },
      ]);

      await selectLayerInTree(page, "基础分组柱状图3");
      await setLayerBounds(page, { x: -460, y: 0, w: 800, h: 520 });
      await selectLayerInTree(page, "基础仪表盘");
      await setLayerBounds(page, { x: 460, y: 0, w: 720, h: 520 });

      // 1. Create global 数据条件 with AND + OR groups
      await triggerTopMenu(page, "数据", "数据条件...");
      const condDialog = page.getByRole("dialog").filter({ hasText: /数据条件/ }).first();
      await expect(condDialog).toBeVisible();

      await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
      await condDialog.getByLabel(/条件名称/).first().fill("高负荷告警");

      // Group 1: AND rules (value > 100 AND 行号 > 0)
      await condDialog.getByRole("button", { name: /新建条件/ }).first().click();
      const ruleRows = condDialog.locator("tbody tr");
      await ruleRows.nth(0).getByRole("combobox", { name: "条件字段" }).click();
      await page.getByRole("option", { name: "<数据条数>", exact: true }).first().click();
      await ruleRows.nth(0).getByRole("combobox", { name: "比较运算符" }).click();
      await page.getByRole("option", { name: "大于", exact: true }).first().click();
      await ruleRows.nth(0).getByLabel("条件阈值").fill("100");

      await condDialog.getByRole("button", { name: /新建条件/ }).first().click();
      await ruleRows.nth(1).getByRole("combobox", { name: "条件字段" }).click();
      await page.getByRole("option", { name: /行号/ }).first().click();
      await ruleRows.nth(1).getByRole("combobox", { name: "比较运算符" }).click();
      await page.getByRole("option", { name: "大于", exact: true }).first().click();
      await ruleRows.nth(1).getByLabel("条件阈值").fill("0");

      // Group 2: OR group (value > 500)
      await condDialog.getByRole("button", { name: /新建分组/ }).first().click();
      await ruleRows.nth(2).getByRole("combobox", { name: "条件字段" }).click();
      await page.getByRole("option", { name: "<数据条数>", exact: true }).first().click();
      await ruleRows.nth(2).getByRole("combobox", { name: "比较运算符" }).click();
      await page.getByRole("option", { name: "大于", exact: true }).first().click();
      await ruleRows.nth(2).getByLabel("条件阈值").fill("500");

      await condDialog.getByRole("button", { name: /确认|保存|确定/ }).first().click();
      await expect(condDialog).toBeHidden();

      // 2. Bind inline 条件样式 on 基础分组柱状图3
      await selectLayerInTree(page, "基础分组柱状图3");
      const barStyle = await openInspectorTab(page, "样式");
      await page.waitForTimeout(1100);
      await waitForAnimationFrames(page, 4);
      const beforeCondPng = await captureCanvasPng(page);

      const colorSection = await ensureSectionExpanded(barStyle, "颜色");
      const condStyleSwitch = colorSection.getByRole("switch", { name: "条件样式" }).first();
      await expect(condStyleSwitch).toBeVisible();
      if ((await condStyleSwitch.getAttribute("aria-checked")) !== "true") {
        await condStyleSwitch.click();
      }
      await colorSection.getByRole("button", { name: "添加数据条件规则" }).first().click();
      await colorSection.getByRole("combobox", { name: "判断方式" }).first().click();
      await page.getByRole("option", { name: "数据条件", exact: true }).first().click();
      await colorSection.getByRole("combobox", { name: "选择条件" }).first().click();
      await page.getByRole("option", { name: "高负荷告警", exact: true }).first().click();
      await applyColorControl(page, colorSection.getByRole("button", { name: /选择/ }).last(), "#ef4444");

      await waitForAnimationFrames(page, 6);
      const afterCondPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeCondPng, afterCondPng, 0.001);

      // 3. Create multi-state "告警状态" on 基础分组柱状图3 + auto-switch condition
      const stateBtn = inspectorPanel(page).getByRole("button", { name: "状态管理" });
      await stateBtn.click();
      const statePop1 = page.locator('[data-slot="popover-content"]').last();
      await statePop1.getByRole("button", { name: "新建状态" }).first().click();
      const stateDialog1 = page.getByRole("dialog", { name: /组件状态/ }).first();
      await expect(stateDialog1).toBeVisible();
      await stateDialog1.getByLabel("弹窗状态名称").first().fill("告警状态");
      await stateDialog1.getByRole("switch", { name: "显示高级设置" }).first().click();
      await stateDialog1.getByRole("combobox").last().click();
      await page.getByRole("option", { name: "高负荷告警", exact: true }).first().click();
      await stateDialog1.getByRole("button", { name: "确定", exact: true }).first().click();
      await expect(stateDialog1).toBeHidden();

      const borderSec = await toggleSectionSwitch(barStyle, "边框设置", true);
      await applyColorControl(page, borderSec.getByRole("button", { name: "选择边框颜色" }).first(), "#ef4444");
      const bgSec = await toggleSectionSwitch(barStyle, "背景设置", true);
      await applyColorControl(page, bgSec.getByRole("button", { name: "选择背景颜色" }).first(), "#450a0a");

      // Return to 默认状态 before moving to gauge
      await stateBtn.click();
      await page.locator('[data-slot="popover-content"]').last().getByRole("button", { name: "默认状态", exact: true }).first().click();
      await stateBtn.click();

      // 4. Create multi-state "高危状态" on 基础仪表盘 + 点击元素 -> 切换状态 interaction
      await selectLayerInTree(page, "基础仪表盘");
      await stateBtn.click();
      const statePop2 = page.locator('[data-slot="popover-content"]').last();
      await statePop2.getByRole("button", { name: "新建状态" }).first().click();
      const stateDialog2 = page.getByRole("dialog", { name: /组件状态/ }).first();
      await expect(stateDialog2).toBeVisible();
      await stateDialog2.getByLabel("弹窗状态名称").first().fill("高危状态");
      await stateDialog2.getByRole("button", { name: "确定", exact: true }).first().click();
      await expect(stateDialog2).toBeHidden();

      const gaugeStyle = await openInspectorTab(page, "样式");
      const gaugeBg = await toggleSectionSwitch(gaugeStyle, "背景设置", true);
      await applyColorControl(page, gaugeBg.getByRole("button", { name: "选择背景颜色" }).first(), "#7c2d12");

      await stateBtn.click();
      await page.locator('[data-slot="popover-content"]').last().getByRole("button", { name: "默认状态", exact: true }).first().click();
      await stateBtn.click();

      // Add interaction on 基础分组柱状图3: 点击元素 -> 切换状态 (基础仪表盘 -> 高危状态)
      await selectLayerInTree(page, "基础分组柱状图3");
      await openInspectorTab(page, "交互");
      await inspectorPanel(page).getByRole("button", { name: "添加交互" }).first().click();
      const interactRuleBox = page.locator('[data-slot="popover-content"]').last();
      await expect(interactRuleBox).toBeVisible();
      await interactRuleBox.getByLabel(/名称/).first().fill("点击柱条切换仪表盘告警");
      await interactRuleBox.locator("#interact-trigger-select").first().click();
      await page.getByRole("option", { name: "点击元素", exact: true }).first().click();
      await interactRuleBox.locator("#interact-all-items").first().click();
      await page.getByRole("option", { name: /所有项/ }).first().click();
      await interactRuleBox.locator("#interact-action-select").first().click();
      await page.getByRole("option", { name: "切换状态", exact: true }).first().click();
      await interactRuleBox.locator("#interact-target-select").first().click();
      await page.getByRole("option", { name: /基础仪表盘/ }).first().click();
      await interactRuleBox.locator("#interact-state-select").first().click();
      await page.getByRole("option", { name: "高危状态", exact: true }).first().click();
      await interactRuleBox.getByRole("button", { name: "确认", exact: true }).first().click();

      await saveProjectAndReload(page, project.id);

      // Verify interaction persisted
      await selectLayerInTree(page, "基础分组柱状图3");
      const reloadedInteract = await openInspectorTab(page, "交互");
      await expect(reloadedInteract).toContainText("点击柱条切换仪表盘告警");

      // Publish & click chart element on standalone /publish/ canvas to verify per-layer state switch visual diff on right-half 基础仪表盘
      published = await publishAndOpenStandalone(page, context, request, project.id, project.name);
      const publishPage = published.publishPage;
      const publishCanvas = publishPage.locator('canvas[aria-label="发布场景"]');
      const box = await publishCanvas.boundingBox();
      expect(box).toBeTruthy();

      await publishPage.waitForTimeout(1100);
      await waitForAnimationFrames(publishPage, 4);
      const beforeClickPng = await captureCanvasPng(publishPage, 'canvas[aria-label="发布场景"]');

      // Click directly on a bar inside 基础分组柱状图3 (thin grouped bars centered at ~0.135w, 0.225w, 0.315w, 0.405w)
      const rightBefore = cropPngBuffer(beforeClickPng, { xRatio: 0.5, yRatio: 0, wRatio: 0.5, hRatio: 1 });
      let rightAfter = rightBefore;
      for (const [xFrac, yFrac] of [
        [0.135, 0.60],
        [0.130, 0.55],
        [0.225, 0.60],
        [0.315, 0.60],
        [0.405, 0.60],
      ] as const) {
        await publishPage.mouse.click(box!.x + box!.width * xFrac, box!.y + box!.height * yFrac);
        await waitForAnimationFrames(publishPage, 6);
        const afterClickPng = await captureCanvasPng(publishPage, 'canvas[aria-label="发布场景"]');
        rightAfter = cropPngBuffer(afterClickPng, { xRatio: 0.5, yRatio: 0, wRatio: 0.5, hRatio: 1 });
        try {
          assertCanvasMutated(rightBefore, rightAfter, 0.001);
          break;
        } catch {
          // try next bar coordinate
        }
      }
      assertCanvasMutated(rightBefore, rightAfter, 0.001);

      published.publishErrorGate.assertClean();
      errorGate.assertClean();
    } finally {
      if (published) {
        published.publishErrorGate.detach();
        await published.publishPage.close();
      }
      errorGate.detach();
    }
  });

  test("Scenario 6 — 3D Analytics & Geospatial/Heatmap Showcase (3D柱状/3D饼状/热力图/矩形图/箱型图 + 3-face fills/tilt/leader lines + 3D toolbar toggle + publish)", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let published: PublishedSession | null = null;

    try {
      const project = await createAndOpenProject(page, request, "e2e-t4-3d-heatmap", {
        trackIds: createdIds,
      });

      const showcaseCharts = [
        { category: "3D图表", name: "基础3D分组柱状图", bounds: { x: -600, y: -240, w: 540, h: 420 } },
        { category: "3D图表", name: "基础3D饼状图", bounds: { x: 0, y: -240, w: 540, h: 420 } },
        { category: "热力图", name: "基础热力图", bounds: { x: 600, y: -240, w: 540, h: 420 } },
        { category: "色块图", name: "基础矩形图", bounds: { x: -460, y: 240, w: 820, h: 420 } },
        { category: "其他", name: "基础箱型图", bounds: { x: 460, y: 240, w: 820, h: 420 } },
      ] as const;

      await addChartsFromCatalog(
        page,
        "深色",
        showcaseCharts.map(({ category, name }) => ({ category, name })),
      );
      for (const chart of showcaseCharts) {
        await selectLayerInTree(page, chart.name);
        await setLayerBounds(page, chart.bounds);
      }

      // Settle entrance animations before capturing baseline diff
      await page.waitForTimeout(1100);
      await waitForAnimationFrames(page, 4);

      // Customize 基础3D分组柱状图 3-face colors
      await selectLayerInTree(page, "基础3D分组柱状图");
      const bar3dStyle = await openInspectorTab(page, "样式");
      const before3dPng = await captureCanvasPng(page);

      const bar3dColors = await ensureSectionExpanded(bar3dStyle, "颜色");
      const faceColors: Array<[string, string]> = [
        ["选择正面填充", "#0ea5e9"],
        ["选择侧面填充", "#0284c7"],
        ["选择顶面填充", "#7dd3fc"],
      ];
      for (const [ariaLabel, hex] of faceColors) {
        const faceBtn = bar3dColors.getByRole("button", { name: ariaLabel, exact: true }).first();
        await expect(faceBtn, `3D bar must expose ${ariaLabel}`).toBeVisible();
        await applyColorControl(page, faceBtn, hex);
      }

      // Customize 基础3D饼状图 tilt & leader lines
      await selectLayerInTree(page, "基础3D饼状图");
      const pie3dStyle = await openInspectorTab(page, "样式");
      const pie3dShape = await ensureSectionExpanded(pie3dStyle, "图形形状");
      const tiltInput = pie3dShape.getByRole("spinbutton", { name: /抬起角度/ }).first();
      await expect(tiltInput).toBeVisible();
      await tiltInput.fill("55");
      await tiltInput.press("Enter");

      const pie3dLabel = await ensureSectionExpanded(pie3dStyle, "图形文本");
      const pie3dLabelSwitch = pie3dLabel.getByRole("switch").first();
      if ((await pie3dLabelSwitch.count()) > 0 && (await pie3dLabelSwitch.getAttribute("aria-checked")) !== "true") {
        await pie3dLabelSwitch.click();
      }
      const leaderWidth = pie3dLabel.getByRole("spinbutton", { name: /引导线粗细/ }).first();
      await expect(leaderWidth).toBeVisible();
      await leaderWidth.fill("2");
      await leaderWidth.press("Enter");

      await waitForAnimationFrames(page, 6);
      const after3dPng = await captureCanvasPng(page);
      assertCanvasMutated(before3dPng, after3dPng, 0.001);

      // Verify Heatmap, Treemap, Boxplot controls
      await selectLayerInTree(page, "基础热力图");
      const heatStyle = await openInspectorTab(page, "样式");
      await expect(heatStyle.getByRole("spinbutton", { name: /最大值/ }).first()).toBeVisible();
      await ensureSectionExpanded(heatStyle, "数据颜色");

      await selectLayerInTree(page, "基础矩形图");
      await ensureSectionExpanded(await openInspectorTab(page, "样式"), "矩形样式");

      await selectLayerInTree(page, "基础箱型图");
      await ensureSectionExpanded(await openInspectorTab(page, "样式"), "数据颜色");

      // Insert 鲸孪生 layer (3D -> 添加3D) then toggle 3D toolbar mode: 进入3D编辑 -> verify -> 退出3D编辑
      await triggerTopMenu(page, "3D", "添加3D");
      await waitForAnimationFrames(page, 3);
      await triggerTopMenu(page, "3D", "进入3D编辑");
      await expect(page.locator('section[aria-label="三维画布"]')).toBeVisible();
      await waitForCanvasReady(page);
      await triggerTopMenu(page, "3D", "退出3D编辑");
      await expect(page.locator('section[aria-label="二维画布"]')).toBeVisible();
      await waitForCanvasReady(page);

      await saveProjectAndReload(page, project.id);

      for (const chart of showcaseCharts) {
        await expect(layerTreePanel(page).getByText(chart.name).first()).toBeVisible();
      }
      await selectLayerInTree(page, "基础3D饼状图");
      const reloadedPie = await openInspectorTab(page, "样式");
      await ensureSectionExpanded(reloadedPie, "图形形状");
      await expect(reloadedPie.getByRole("spinbutton", { name: /抬起角度/ }).first()).toHaveValue("55");

      published = await publishAndOpenStandalone(page, context, request, project.id, project.name);
      const pubPng = await captureCanvasPng(published.publishPage, 'canvas[aria-label="发布场景"]');
      expect(countBandDiffFromCornerBg(pubPng, { xRatio: 0.08, yRatio: 0.1, wRatio: 0.84, hRatio: 0.8 })).toBeGreaterThan(800);

      published.publishErrorGate.assertClean();
      errorGate.assertClean();
    } finally {
      if (published) {
        published.publishErrorGate.detach();
        await published.publishPage.close();
      }
      errorGate.detach();
    }
  });

  test("Scenario 7 — Multi-Board Executive Presentation & Overlay Flow (前景/看板 1/看板 2/背景 + 分组对齐 + 项目设置(P) + 预览从头开始 + publish ?board= switching)", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let published: PublishedSession | null = null;

    try {
      const project = await createAndOpenProject(page, request, "e2e-t4-multiboard", {
        trackIds: createdIds,
      });

      // 1. Configure 背景看板
      const backBtn = page.getByRole("button", { name: /^背景$/ }).first();
      await expect(backBtn).toBeVisible();
      await backBtn.click();
      await expect(page.getByRole("button", { name: "背景看板", exact: true }).first()).toBeVisible();
      await addChartsFromCatalog(page, "深色", [{ category: "面积图", name: "基础平滑面积图" }]);

      // 2. Configure 前景看板
      const foreBtn = page.getByRole("button", { name: /^前景$/ }).first();
      await expect(foreBtn).toBeVisible();
      await foreBtn.click();
      await expect(page.getByRole("button", { name: "前景看板", exact: true }).first()).toBeVisible();
      await addChartsFromCatalog(page, "深色", [{ category: "百分比图", name: "基础百分比图" }]);
      await selectLayerInTree(page, "基础百分比图");
      await setLayerBounds(page, { x: -700, y: -380, w: 320, h: 200 });

      // 3. Configure 看板 1 with 2 charts + align + group
      const board1Tab = page.getByRole("tab", { name: "看板 1", exact: true }).first();
      await expect(board1Tab).toBeVisible();
      await board1Tab.click();
      await addChartsFromCatalog(page, "深色", [
        { category: "柱状图", name: "基础分组柱状图2" },
        { category: "饼图", name: "基础环形图" },
      ]);
      await selectLayerInTree(page, "基础分组柱状图2");
      await setLayerBounds(page, { x: -400, y: 0, w: 680, h: 420 });
      await selectLayerInTree(page, "基础环形图");
      await setLayerBounds(page, { x: 400, y: 100, w: 560, h: 420 });

      await triggerTopMenu(page, "操作", "全选(A)");
      await triggerTopMenu(page, "操作", "对齐", "顶对齐(T)");
      await triggerTopMenu(page, "操作", "合并到分组");
      await expect(layerTreePanel(page).getByText(/分组/).first()).toBeVisible();

      // 4. Create 看板 2 with distinctly different charts
      const addBoardBtn = page.getByRole("button", { name: "新建子看板", exact: true }).first();
      await addBoardBtn.click();
      const board2Tab = page.getByRole("tab", { name: "看板 2", exact: true }).first();
      await expect(board2Tab).toBeVisible();
      await board2Tab.click();

      const board2Charts = [
        { category: "雷达图", name: "基础雷达图", bounds: { x: -560, y: 0, w: 520, h: 460 } },
        { category: "漏斗图", name: "基础漏斗图", bounds: { x: 0, y: 0, w: 520, h: 460 } },
        { category: "仪表盘", name: "基础仪表盘", bounds: { x: 560, y: 0, w: 520, h: 460 } },
      ] as const;
      await addChartsFromCatalog(
        page,
        "深色",
        board2Charts.map(({ category, name }) => ({ category, name })),
      );
      for (const c of board2Charts) {
        await selectLayerInTree(page, c.name);
        await setLayerBounds(page, c.bounds);
      }

      // 5. Configure 项目设置(P): 演示顺序 & 项目参数
      await triggerTopMenu(page, "项目", "项目设置(P)...");
      const settingsDialog = page.getByRole("dialog", { name: "项目设置" });
      await expect(settingsDialog).toBeVisible();

      const paramsTab = settingsDialog.getByRole("button", { name: "项目参数", exact: true }).first();
      await expect(paramsTab).toBeVisible();
      await paramsTab.click();
      await settingsDialog.getByRole("button", { name: "新增参数", exact: true }).first().click();
      await settingsDialog.getByPlaceholder("参数名", { exact: true }).first().fill("env");
      await settingsDialog.getByPlaceholder("默认值", { exact: true }).first().fill("prod");

      const demoOrderTab = settingsDialog.getByRole("button", { name: "演示顺序", exact: true }).first();
      await expect(demoOrderTab).toBeVisible();
      await demoOrderTab.click();
      await expect(settingsDialog).toContainText("看板 1");
      await expect(settingsDialog).toContainText("看板 2");

      await settingsDialog.getByRole("button", { name: "保存设置", exact: true }).first().click();
      await expect(settingsDialog).toBeHidden();

      // 6. Preview -> 从头开始
      const morePreviewBtn = page.getByRole("button", { name: "更多预览选项" });
      await expect(morePreviewBtn).toBeVisible();
      await morePreviewBtn.click();
      const startFromBeginItem = page.getByRole("menuitem", { name: /(从头开始|预览首页)/ }).first();
      await expect(startFromBeginItem).toBeVisible();
      await startFromBeginItem.click();

      const previewDialog = page.getByRole("dialog", { name: /项目预览/ }).first();
      await expect(previewDialog).toBeVisible();
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);
      await page.keyboard.press("Escape");
      await expect(previewDialog).toBeHidden();

      // 7. Return to 看板 1, then Save & Reload persistence check
      await page.getByRole("tab", { name: "看板 1", exact: true }).first().click();
      await waitForAnimationFrames(page, 3);
      await saveProjectAndReload(page, project.id);
      await expect(page.getByRole("button", { name: "前景看板", exact: true }).first()).toBeVisible();
      await expect(page.getByRole("button", { name: "背景看板", exact: true }).first()).toBeVisible();
      await expect(page.getByRole("tab", { name: "看板 1", exact: true })).toBeVisible();
      await expect(page.getByRole("tab", { name: "看板 2", exact: true })).toBeVisible();

      // 8. Publish -> verify ?board= switching mutates standalone canvas
      published = await publishAndOpenStandalone(page, context, request, project.id, project.name);
      const publishPage = published.publishPage;
      const boardSelect = publishPage.locator('select[aria-label="切换看板"]');
      await expect(boardSelect).toBeVisible();

      const options = await boardSelect.locator("option").allTextContents();
      expect(options.length).toBeGreaterThanOrEqual(2);
      expect(options).toContain("看板 1");
      expect(options).toContain("看板 2");

      await publishPage.waitForTimeout(1100);
      await waitForAnimationFrames(publishPage, 4);
      const board1Png = await captureCanvasPng(publishPage, 'canvas[aria-label="发布场景"]');
      await boardSelect.selectOption({ label: "看板 2" });
      await expect
        .poll(() => new URL(publishPage.url()).searchParams.get("board"))
        .toBeTruthy();
      const board2Id = new URL(publishPage.url()).searchParams.get("board");
      await publishPage.waitForTimeout(1100);
      await waitForAnimationFrames(publishPage, 5);
      const board2Png = await captureCanvasPng(publishPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(board1Png, board2Png, 0.005);

      await boardSelect.selectOption({ label: "看板 1" });
      await expect
        .poll(() => new URL(publishPage.url()).searchParams.get("board"))
        .not.toBe(board2Id);
      await publishPage.waitForTimeout(1100);
      await waitForAnimationFrames(publishPage, 5);
      const backToBoard1Png = await captureCanvasPng(publishPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(board2Png, backToBoard1Png, 0.005);

      published.publishErrorGate.assertClean();
      errorGate.assertClean();
    } finally {
      if (published) {
        published.publishErrorGate.detach();
        await published.publishPage.close();
      }
      errorGate.detach();
    }
  });

  test("Scenario 8 — Custom 资产库 Template Reuse & ECharts Extension Script (CSV/JSON bind -> save to 资产库 -> reuse on new board -> Echarts二开基础示例 getFullData/setOption + 截屏 + publish)", async ({
    page,
    context,
    request,
  }) => {
    const env = getRuntimeEnv();
    const errorGate = attachErrorGate(page);
    let published: PublishedSession | null = null;
    const assetTemplateName = `资产柱状模板-${Date.now().toString(36)}`;

    try {
      const project = await createAndOpenProject(page, request, "e2e-t4-assets-echarts", {
        trackIds: createdIds,
      });

      // 1. Add CSV & JSON data sources from mockServer
      await addFileConnectorSource(page, request, {
        kind: "csv",
        name: "月度指标CSV",
        sourceUrl: `${env.mockUrl}/api/mock/data.csv`,
        expectPreviewText: "甲",
      });

      await addFileConnectorSource(page, request, {
        kind: "json",
        name: "二开指标JSON",
        sourceUrl: `${env.mockUrl}/api/mock/data.dt`,
        expectPreviewText: "150",
      });

      // 2. Add 基础分组柱状图2, style it, bind CSV, capture cover, save to 资产库
      await addChartsFromCatalog(page, "深色", [{ category: "柱状图", name: "基础分组柱状图2" }]);
      await selectLayerInTree(page, "基础分组柱状图2");

      const barStyle = await openInspectorTab(page, "样式");
      const barColorSection = await ensureSectionExpanded(barStyle, "颜色");
      await applyColorControl(page, barColorSection.locator('button[aria-label^="选择"]').first(), "#10b981");
      await toggleSectionSwitch(barStyle, "边框设置", true);

      const barData = await openInspectorTab(page, "数据");
      await selectPublicDataSource(page, barData, "月度指标CSV");

      // Capture widget cover -> 截屏
      await openInspectorTab(page, "样式");
      const coverSec = await ensureSectionExpanded(inspectorPanel(page), "组件封面");
      const captureBtn = coverSec.getByRole("button", { name: "截屏" }).first();
      await expect(captureBtn).toBeVisible();
      await captureBtn.click();

      // Save styled & bound chart to 资产库 (no modal; shows toast) and rename inline in 资产库
      const layerRow = layerTreePanel(page).getByText("基础分组柱状图2").first();
      await layerRow.click({ button: "right" });
      await page.getByRole("menuitem", { name: /保存到资产库/ }).first().click();
      await expect(page.getByText("已保存到资产库！").first()).toBeVisible({ timeout: 5000 });

      const catalog = await openChartCatalog(page);
      await selectThemeTab(page, "资产库");
      const assetCard = catalog.locator(".group\\/asset").filter({ hasText: "基础分组柱状图2" }).first();
      await expect(assetCard).toBeVisible();
      await assetCard.hover();
      await assetCard.getByRole("button", { name: /^重命名/ }).first().click();
      const assetRenameInput = catalog.getByRole("textbox", { name: "资产名称" }).first();
      await expect(assetRenameInput).toBeVisible();
      await assetRenameInput.fill(assetTemplateName);
      await assetRenameInput.press("Enter");
      await expect(catalog.locator(".group\\/asset").filter({ hasText: assetTemplateName }).first()).toBeVisible();

      // 3. Create new board 看板 2 and insert the saved 资产库 template
      await page.getByRole("button", { name: "新建子看板", exact: true }).first().click();
      const board2Tab = page.getByRole("tab", { name: "看板 2", exact: true }).first();
      await expect(board2Tab).toBeVisible();
      await board2Tab.click();
      await waitForAnimationFrames(page, 3);

      const beforeAssetInsertPng = await captureCanvasPng(page);
      await openChartCatalog(page);
      await selectThemeTab(page, "资产库");
      const renamedAssetBtn = page
        .locator('section[aria-label="组件库"] .group\\/asset')
        .filter({ hasText: assetTemplateName })
        .first()
        .locator("button")
        .first();
      await expect(renamedAssetBtn).toBeVisible();
      await renamedAssetBtn.dblclick();
      await waitForAnimationFrames(page, 6);
      const afterAssetInsertPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeAssetInsertPng, afterAssetInsertPng, 0.001);

      await selectLayerInTree(page, assetTemplateName);
      await setLayerBounds(page, { x: -460, y: 0, w: 760, h: 480 });

      // 4. Add Echarts二开基础示例, bind JSON, add 代码 script using getFullData() + setOption(["color"]/["series", 0, "name"]), run, capture cover
      await addChartsFromCatalog(page, "深色", [{ category: "其他", name: "Echarts二开基础示例" }]);
      await selectLayerInTree(page, "Echarts二开基础示例");
      await setLayerBounds(page, { x: 460, y: 0, w: 760, h: 480 });

      const echartsData = await openInspectorTab(page, "数据");
      await selectPublicDataSource(page, echartsData, "二开指标JSON");

      // Capture baseline Preview before adding 脚本 2
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const preScriptDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(preScriptDialog).toBeVisible();
      await waitForCanvasReady(page);
      await page.waitForTimeout(1100);
      await waitForAnimationFrames(page, 4);
      const beforeScriptPreviewPng = await captureCanvasPng(page);
      await preScriptDialog.getByRole("button", { name: "退出预览" }).click();
      await waitForCanvasReady(page);

      await selectLayerInTree(page, "Echarts二开基础示例");
      const codeTab = await openInspectorTab(page, "代码");
      await codeTab.getByRole("button", { name: "选项卡布局", exact: true }).first().click();
      await codeTab.getByRole("button", { name: "添加脚本" }).first().click();
      // Select the newly created script ("配置2" / "脚本 2")
      const script2Btn = codeTab.getByRole("button", { name: /^(配置2|脚本 2)$/ }).first();
      await expect(script2Btn).toBeVisible();
      await script2Btn.click();
      const scriptArea = codeTab.locator("textarea").first();
      await expect(scriptArea).toBeVisible();
      await scriptArea.fill(
        `return Extension.extend({\n` +
          `  mounted = function(self)\n` +
          `    local rows = self.element:get_full_data()\n` +
          `    self.element:set_option({ "color" }, { "#22d3ee", "#a855f7" })\n` +
          `    if type(rows) == "table" and #rows > 0 then\n` +
          `      self.element:set_option({ "series", 0, "name" }, "自定义二开指标")\n` +
          `    end\n` +
          `  end,\n` +
          `})`,
      );
      await expect(codeTab).toContainText("elementUID");
      await waitForAnimationFrames(page, 2);

      // Execute script in Preview and assert visible canvas mutation
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const postScriptDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(postScriptDialog).toBeVisible();
      await waitForCanvasReady(page);
      await page.waitForTimeout(1100);
      await waitForAnimationFrames(page, 4);
      await assertCanvasNonBlank(page);
      const afterScriptPreviewPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeScriptPreviewPng, afterScriptPreviewPng, 0.0005);
      await postScriptDialog.getByRole("button", { name: "退出预览" }).click();
      await waitForCanvasReady(page);

      await selectLayerInTree(page, "Echarts二开基础示例");
      await openInspectorTab(page, "样式");
      const echartsCoverSec = await ensureSectionExpanded(inspectorPanel(page), "组件封面");
      await echartsCoverSec.getByRole("button", { name: "截屏" }).first().click();

      // 5. Save -> reload -> verify persistence
      await saveProjectAndReload(page, project.id);

      const reloadedBoard2Tab = page.getByRole("tab", { name: "看板 2", exact: true }).first();
      await expect(reloadedBoard2Tab).toBeVisible();
      await reloadedBoard2Tab.click();
      await expect(layerTreePanel(page).getByText("Echarts二开基础示例").first()).toBeVisible();

      await selectLayerInTree(page, "Echarts二开基础示例");
      const reloadedCode = await openInspectorTab(page, "代码");
      await reloadedCode.getByRole("button", { name: "选项卡布局", exact: true }).first().click();
      await reloadedCode.getByRole("button", { name: /^(配置2|脚本 2)$/ }).first().click();
      await expect(reloadedCode.locator("textarea").first()).toHaveValue(/get_full_data/);
      await expect(reloadedCode.locator("textarea").first()).toHaveValue(/set_option/);
      await expect(reloadedCode.locator("textarea").first()).toHaveValue(/自定义二开指标/);

      // 6. Publish -> verify both boards render non-blank + ECharts script colors visibly applied on 看板 2
      published = await publishAndOpenStandalone(page, context, request, project.id, project.name);
      const publishPage = published.publishPage;
      const boardSelect = publishPage.locator('select[aria-label="切换看板"]');
      await expect(boardSelect).toBeVisible();
      await boardSelect.selectOption({ label: "看板 1" });
      await publishPage.waitForTimeout(1100);
      await waitForAnimationFrames(publishPage, 5);
      await assertCanvasNonBlank(publishPage, 'canvas[aria-label="发布场景"]');
      const board1Png = await captureCanvasPng(publishPage, 'canvas[aria-label="发布场景"]');
      await boardSelect.selectOption({ label: "看板 2" });
      await publishPage.waitForTimeout(1100);
      await waitForAnimationFrames(publishPage, 5);
      await assertCanvasNonBlank(publishPage, 'canvas[aria-label="发布场景"]');
      const board2Png = await captureCanvasPng(publishPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(board1Png, board2Png, 0.002);
      expect(
        countBandDiffFromCornerBg(board2Png, { xRatio: 0.5, yRatio: 0.2, wRatio: 0.45, hRatio: 0.6 }),
      ).toBeGreaterThan(200);

      published.publishErrorGate.assertClean();
      errorGate.assertClean();
    } finally {
      if (published) {
        published.publishErrorGate.detach();
        await published.publishPage.close();
      }
      errorGate.detach();
    }
  });
});
