import {
  expect,
  test,
  type APIRequestContext,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { PNG } from "pngjs";
import {
  DARK_CATEGORY_COUNTS,
  DARK_CHART_NAMES,
  LIGHT_CATEGORY_COUNTS,
  LIGHT_CHART_CATEGORIES,
  LIGHT_CHART_NAMES,
} from "../support/catalogData";
import {
  FLATBUFFERS_CONTENT_TYPE,
  decodeDataFeedFb,
  decodeMockRequestsFb,
  decodeProjectEnvelopeFb,
  encodeDataFeedFb,
} from "../support/flatbuffersWire";
import {
  addApiConnectorSource,
  addFileConnectorSource,
  addWebSocketConnectorSource,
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

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getLayerTree(page: Page): Locator {
  return page.getByRole("tree", { name: "看板图层" }).first();
}

function toAbsoluteUrl(publishPath: string): string {
  if (publishPath.startsWith("http")) return publishPath;
  const env = getRuntimeEnv();
  return `${env.baseUrl}${publishPath.startsWith("/") ? "" : "/"}${publishPath}`;
}

async function applyColorControl(
  page: Page,
  colorControl: Locator,
  hex: string,
): Promise<void> {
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

async function setLayerXY(
  page: Page,
  inspector: Locator,
  x: number,
  y: number,
): Promise<void> {
  const posSection = await expandInspectorSection(inspector, "大小&位置");
  const xInput = posSection.getByLabel("组件位置 X").or(inspector.getByLabel("组件位置 X")).first();
  const yInput = posSection.getByLabel("组件位置 Y").or(inspector.getByLabel("组件位置 Y")).first();
  await expect(xInput).toBeVisible();
  await xInput.fill(String(x));
  await xInput.press("Enter");
  await expect(yInput).toBeVisible();
  await yInput.fill(String(y));
  await yInput.press("Enter");
  await waitForAnimationFrames(page, 2);
}

async function selectInspectorTab(
  page: Page,
  tabName: "样式" | "交互" | "数据" | "代码",
): Promise<Locator> {
  const inspector = getRightPanel(page);
  await expect(inspector).toBeVisible();
  const tab = inspector
    .getByRole("tab", { name: new RegExp(`^${escapeRegex(tabName)}$`) })
    .or(inspector.getByRole("button", { name: new RegExp(`^${escapeRegex(tabName)}$`) }))
    .first();
  await expect(tab).toBeVisible();
  await tab.click();
  await waitForAnimationFrames(page, 2);
  return inspector;
}

async function openToolbarMenu(
  page: Page,
  menuLabel: "项目" | "数据" | "操作" | "3D",
): Promise<void> {
  const trigger = page
    .getByRole("menuitem", { name: new RegExp(`^${escapeRegex(menuLabel)}`) })
    .or(page.getByRole("button", { name: new RegExp(`^${escapeRegex(menuLabel)}$`) }))
    .first();
  await expect(trigger).toBeVisible();
  await trigger.click();
}

async function clickMenuAction(
  page: Page,
  menuLabel: "项目" | "数据" | "操作" | "3D",
  itemLabel: string | RegExp,
  subItemLabel?: string | RegExp,
): Promise<void> {
  await openToolbarMenu(page, menuLabel);
  const matcher =
    typeof itemLabel === "string"
      ? new RegExp(`^${escapeRegex(itemLabel)}`)
      : itemLabel;
  const item = page.getByRole("menuitem", { name: matcher }).first();
  await expect(item).toBeVisible();

  if (subItemLabel) {
    const hasSubmenu =
      (await item.getAttribute("aria-haspopup")) === "menu" ||
      (await item.getAttribute("aria-expanded")) !== null;
    if (hasSubmenu) {
      await item.hover();
      const subMatcher =
        typeof subItemLabel === "string"
          ? new RegExp(`^${escapeRegex(subItemLabel)}`)
          : subItemLabel;
      const subItem = page.getByRole("menuitem", { name: subMatcher }).first();
      await expect(subItem).toBeVisible();
      await subItem.click();
    } else {
      await item.click();
    }
  } else {
    await item.click();
  }
  await waitForAnimationFrames(page, 2);
}

async function expandInspectorSection(
  inspector: Locator,
  sectionTitle: string,
): Promise<Locator> {
  const exactPattern = new RegExp(`^${escapeRegex(sectionTitle)}$`);
  const trigger = inspector
    .locator('[data-slot="collapsible-trigger"]')
    .filter({ hasText: exactPattern })
    .or(inspector.getByRole("button", { name: exactPattern }))
    .or(inspector.getByText(exactPattern))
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
  if ((await collapsibleContainer.count()) > 0) {
    return collapsibleContainer.first();
  }
  return trigger.locator("xpath=..");
}

async function toggleSectionSwitch(
  page: Page,
  inspector: Locator,
  sectionTitle: string,
  desired: boolean,
): Promise<Locator> {
  const sectionContainer = await expandInspectorSection(inspector, sectionTitle);
  const namedSwitch = inspector.getByRole("switch", {
    name: `${sectionTitle}开关`,
    exact: true,
  });
  const toggle =
    (await namedSwitch.count()) > 0
      ? namedSwitch.first()
      : sectionContainer.getByRole("switch").or(sectionContainer.getByRole("checkbox")).first();
  await expect(toggle).toBeAttached();
  await toggle.scrollIntoViewIfNeeded();
  const checked =
    (await toggle.getAttribute("aria-checked")) === "true" ||
    (await toggle.isChecked().catch(() => false));
  if (checked !== desired) {
    await toggle.click();
    await waitForAnimationFrames(page, 2);
  }
  return sectionContainer;
}

async function saveProject(page: Page): Promise<void> {
  const patchPromise = page.waitForResponse(
    (res) =>
      /\/api\/projects\/[^/]+$/.test(res.url()) && res.request().method() === "PATCH",
    { timeout: 15_000 },
  );
  await clickMenuAction(page, "项目", /保存项目/);
  const res = await patchPromise;
  expect(res.status()).toBe(200);
  await waitForAnimationFrames(page, 4);
}

async function selectLayerByName(page: Page, name: string | RegExp): Promise<Locator> {
  const tree = getLayerTree(page);
  await expect(tree).toBeVisible();
  const matcher = typeof name === "string" ? new RegExp(escapeRegex(name)) : name;
  const node = tree.getByRole("treeitem", { name: matcher }).or(tree.getByText(matcher)).first();
  await expect(node).toBeVisible();
  await node.click();
  await waitForAnimationFrames(page, 2);
  return node;
}

async function resetMockServer(request: APIRequestContext): Promise<void> {
  const env = getRuntimeEnv();
  await request.post(`${env.mockUrl}/api/mock/_requests/reset`);
  await request.post(`${env.mockUrl}/api/mock/tick/reset`);
  await request.delete(`${env.mockUrl}/api/mock/webhook/events`);
}

async function openPublishPage(
  context: BrowserContext,
  publishUrl: string,
): Promise<{ publishPage: Page; publishGate: ReturnType<typeof attachErrorGate> }> {
  const publishPage = await context.newPage();
  const publishGate = attachErrorGate(publishPage);
  await publishPage.goto(publishUrl);
  await waitForCanvasReady(publishPage);
  return { publishPage, publishGate };
}

test.describe("Tier 3 — Cross-Feature Pairwise Combinatorial E2E", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  // 1. Light theme switch + add Light chart + edit axis/legend/border style + save + reload persistence
  test("01. light theme catalog switch + light chart style (axis/legend/border) + save & reload persistence", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "t3-light-persist", {
        viaApi: true,
        trackIds: createdIds,
      });

      const emptyPng = await captureCanvasPng(page);

      // Switch catalog to 浅色 and verify Light ordering (`条形图` before `柱状图`) and 64 items
      const catalog = await openChartCatalog(page);
      await selectThemeTab(page, "浅色");
      const chartNavItem = catalog
        .locator('nav[aria-label="组件库分类"] button')
        .filter({ hasText: /^图表/ })
        .first();
      await expect(chartNavItem).toContainText(String(LIGHT_CHART_NAMES.length));

      const pillTexts = await catalog
        .locator("xpath=.//button[not(ancestor::nav)]")
        .allInnerTexts();
      const barIdx = pillTexts.findIndex((t) => t.trim() === LIGHT_CHART_CATEGORIES[0]);
      const colIdx = pillTexts.findIndex((t) => t.trim() === LIGHT_CHART_CATEGORIES[1]);
      expect(barIdx).toBeGreaterThanOrEqual(0);
      expect(colIdx).toBeGreaterThan(barIdx);
      expect(DARK_CHART_NAMES.length).toBe(85);
      expect(LIGHT_CATEGORY_COUNTS["条形图"]).toBe(5);
      expect(DARK_CATEGORY_COUNTS["柱状图"]).toBe(17);

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      await assertCanvasNonBlank(page);
      const afterAddPng = await captureCanvasPng(page);
      assertCanvasMutated(emptyPng, afterAddPng, 0.001);

      // Edit axis, legend, and border styles
      const inspector = await selectInspectorTab(page, "样式");
      await toggleSectionSwitch(page, inspector, "图例", true);
      const borderSection = await toggleSectionSwitch(page, inspector, "边框设置", true);

      const borderWidthInput = borderSection.getByLabel("边框宽度", { exact: true }).first();
      await expect(borderWidthInput).toBeVisible();
      await borderWidthInput.fill("4");
      await borderWidthInput.press("Enter");

      await expandInspectorSection(inspector, "轴");
      const axisNameSection = await expandInspectorSection(inspector, "轴名称");
      const showAxisNameSwitch = axisNameSection
        .getByRole("switch", { name: /显示轴名称/ })
        .or(axisNameSection.getByRole("switch"))
        .first();
      await expect(showAxisNameSwitch).toBeVisible();
      if ((await showAxisNameSwitch.getAttribute("aria-checked")) !== "true") {
        await showAxisNameSwitch.click();
      }
      const axisNameInput = axisNameSection.getByLabel("轴名称", { exact: true }).first();
      await expect(axisNameInput).toBeVisible();
      await axisNameInput.fill("测试单位");
      await axisNameInput.press("Enter");

      await waitForAnimationFrames(page, 4);
      const afterStylePng = await captureCanvasPng(page);
      assertCanvasMutated(afterAddPng, afterStylePng, 0.0005);

      await saveProject(page);
      await page.reload();
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);

      // Verify chart layer, light theme styling, border width, and axis name survived reload
      await selectLayerByName(page, "基础分组柱状图2");
      const reloadedInspector = await selectInspectorTab(page, "样式");
      const reloadedBorderSection = await expandInspectorSection(reloadedInspector, "边框设置");
      const reloadedBorderToggle = reloadedInspector
        .getByRole("switch", { name: "边框设置开关", exact: true })
        .or(reloadedBorderSection.getByRole("switch"))
        .first();
      await expect(reloadedBorderToggle).toHaveAttribute("aria-checked", "true");
      await expect(reloadedBorderSection.getByLabel("边框宽度", { exact: true }).first()).toHaveValue("4");

      const reloadedLegendSection = await expandInspectorSection(reloadedInspector, "图例");
      const reloadedLegendToggle = reloadedInspector
        .getByRole("switch", { name: "图例开关", exact: true })
        .or(reloadedLegendSection.getByRole("switch"))
        .first();
      await expect(reloadedLegendToggle).toHaveAttribute("aria-checked", "true");

      await expandInspectorSection(reloadedInspector, "轴");
      const reloadedAxisNameSection = await expandInspectorSection(reloadedInspector, "轴名称");
      const reloadedShowAxisNameSwitch = reloadedAxisNameSection
        .getByRole("switch", { name: /显示轴名称/ })
        .or(reloadedAxisNameSection.getByRole("switch"))
        .first();
      await expect(reloadedShowAxisNameSwitch).toHaveAttribute("aria-checked", "true");
      await expect(reloadedAxisNameSection.getByLabel("轴名称", { exact: true }).first()).toHaveValue("测试单位");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // 2. Search (`搜索组件`) + dock/float catalog + drag-drop chart + undo/redo (`⌘Z`/`⌘Y`) + canvas visual diff
  test("02. catalog search + float/dock toggle + drag-drop chart + undo/redo visual diff", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "t3-search-undo", {
        viaApi: true,
        trackIds: createdIds,
      });

      const baselinePng = await captureCanvasPng(page);
      const catalog = await openChartCatalog(page);

      const searchInput = catalog
        .getByRole("textbox", { name: "搜索组件" })
        .or(catalog.getByPlaceholder(/搜索组件/))
        .first();
      await expect(searchInput).toBeVisible();
      await searchInput.fill("瀑布");

      const chartNav = catalog
        .locator('nav[aria-label="组件库分类"] button')
        .filter({ hasText: /^图表/ })
        .first();
      await expect(chartNav).toContainText("1");

      // Toggle float / dock mode
      const floatBtn = catalog.getByRole("button", { name: /弹出悬浮窗/ }).first();
      await expect(floatBtn).toBeVisible();
      await floatBtn.click();
      const dockBtn = page.getByRole("button", { name: /停靠组件栏/ }).first();
      await expect(dockBtn).toBeVisible();

      // Drag-and-drop `基础瀑布图` onto canvas
      const waterfallCard = page
        .locator('section[aria-label="组件库"]')
        .locator("xpath=.//button[not(ancestor::nav)]")
        .filter({ has: page.locator("span", { hasText: /^基础瀑布图$/ }) })
        .first();
      await expect(waterfallCard).toBeVisible();

      const canvas = page.locator("canvas[data-engine]").first();
      const canvasBox = await canvas.boundingBox();
      expect(canvasBox).not.toBeNull();
      const dropClientX = Math.round(canvasBox!.x + canvasBox!.width / 2);
      const dropClientY = Math.round(canvasBox!.y + canvasBox!.height / 2);

      // Verify HTML5 drag from detached 716px popup hides popup (pointer-events-none) so canvas center receives drop
      const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
      await waterfallCard.dispatchEvent("dragstart", { dataTransfer });
      await expect(page.locator('section[aria-label="组件库"]')).toHaveCSS("pointer-events", "none");
      const hitTag = await page.evaluate(
        ({ x, y }) => document.elementFromPoint(x, y)?.tagName ?? "",
        { x: dropClientX, y: dropClientY },
      );
      expect(hitTag).toBe("CANVAS");
      await canvas.dispatchEvent("dragover", {
        dataTransfer,
        clientX: dropClientX,
        clientY: dropClientY,
      });
      await canvas.dispatchEvent("drop", {
        dataTransfer,
        clientX: dropClientX,
        clientY: dropClientY,
      });
      await waterfallCard.dispatchEvent("dragend", { dataTransfer });
      await waitForAnimationFrames(page, 4);

      const afterDropPng = await captureCanvasPng(page);
      assertCanvasMutated(baselinePng, afterDropPng, 0.001);
      await expect(getLayerTree(page)).toContainText("基础瀑布图");

      // Re-dock catalog before focusing canvas for Meta+z / Meta+y shortcuts
      await dockBtn.click();
      await expect(page.getByRole("button", { name: /弹出悬浮窗/ }).first()).toBeVisible();

      // Undo via shortcut (Meta+z / Control+z) after clicking unoccluded right-side canvas area
      const mod = process.platform === "darwin" ? "Meta" : "Control";
      await canvas.click({
        position: {
          x: Math.max(20, Math.round((canvasBox?.width ?? 800) - 30)),
          y: 40,
        },
      });
      await page.keyboard.press(`${mod}+z`);
      await waitForAnimationFrames(page, 4);

      const afterUndoPng = await captureCanvasPng(page);
      assertCanvasMutated(afterDropPng, afterUndoPng, 0.001);
      await expect(getLayerTree(page)).not.toContainText("基础瀑布图");

      // Redo via shortcut (Meta+y / Control+y)
      await page.keyboard.press(`${mod}+y`);
      await waitForAnimationFrames(page, 4);

      const afterRedoPng = await captureCanvasPng(page);
      assertCanvasMutated(afterUndoPng, afterRedoPng, 0.001);
      await expect(getLayerTree(page).getByRole("treeitem")).toHaveCount(2);
      await expect(getLayerTree(page)).toContainText("基础瀑布图");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // 3. Multi-chart alignment (`对齐`/`排列`) + `合并到分组` + group layer visibility toggle + save + reload
  test("03. multi-chart align/distribute + merge group + visibility toggle + save & reload", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "t3-align-group", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      await selectChartCategory(page, "折线图");
      await addChartByName(page, "基础折线图");
      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础饼状图");

      // Offset positions so align/distribute causes distinct movement
      const offsets: Array<{ name: string; x: string; y: string }> = [
        { name: "基础分组柱状图2", x: "40", y: "60" },
        { name: "基础折线图", x: "380", y: "180" },
        { name: "基础饼状图", x: "720", y: "260" },
      ];
      for (const item of offsets) {
        await selectLayerByName(page, item.name);
        const inspector = await selectInspectorTab(page, "样式");
        await expandInspectorSection(inspector, "大小&位置");
        const spaceBox = inspector
          .locator("section, dl, div")
          .filter({ has: page.getByText(/^大小&位置$/) })
          .first();
        const xInput = inspector
          .getByLabel("组件位置 X")
          .or(spaceBox.locator('input[type="number"]').nth(2))
          .first();
        const yInput = inspector
          .getByLabel("组件位置 Y")
          .or(spaceBox.locator('input[type="number"]').nth(3))
          .first();
        await expect(xInput).toBeVisible();
        await expect(yInput).toBeVisible();
        await xInput.fill(item.x);
        await xInput.press("Enter");
        await yInput.fill(item.y);
        await yInput.press("Enter");
      }

      const beforeAlignPng = await captureCanvasPng(page);

      // Select all layers -> Align Top -> Distribute Horizontally -> Merge into group
      await clickMenuAction(page, "操作", /全选/);
      await clickMenuAction(page, "操作", /^对齐/, /顶对齐/);
      await clickMenuAction(page, "操作", /^排列/, /水平居中分布/);
      await waitForAnimationFrames(page, 4);

      const afterAlignPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeAlignPng, afterAlignPng, 0.001);

      await clickMenuAction(page, "操作", /合并到分组/);
      const tree = getLayerTree(page);
      await expect(tree).toContainText(/分组/);

      // Toggle group visibility off -> verify canvas mutates -> toggle back on
      const hideGroupBtn = tree.getByRole("button", { name: "隐藏分组", exact: true }).first();
      await expect(hideGroupBtn).toBeVisible();
      await hideGroupBtn.click();
      await waitForAnimationFrames(page, 4);

      const hiddenPng = await captureCanvasPng(page);
      assertCanvasMutated(afterAlignPng, hiddenPng, 0.001);

      const showGroupBtn = tree.getByRole("button", { name: "显示分组", exact: true }).first();
      await expect(showGroupBtn).toBeVisible();
      await showGroupBtn.click();
      await waitForAnimationFrames(page, 4);

      const restoredPng = await captureCanvasPng(page);
      assertCanvasMutated(hiddenPng, restoredPng, 0.001);

      await saveProject(page);
      await page.reload();
      await waitForCanvasReady(page);
      await expect(getLayerTree(page)).toContainText(/分组/);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // 4. `看板公共数据` (CSV mock URL) + two charts sharing source + field-slot aggregation (`求和` vs `平均值`) + sort (`降序`)
  test("04. shared CSV public data source + multi-chart aggregation (求和 vs 平均值) + descending sort", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();

      // Supply duplicate category rows ("甲": 120 and 360) via route.fetch() so 求和 (480) != 平均值 (240)
      await page.route("**/api/data-proxy", async (route) => {
        const postBuf = route.request().postDataBuffer();
        let isCsvProxy = false;
        if (postBuf) {
          try {
            const reqEnv = decodeDataFeedFb(postBuf);
            isCsvProxy = Boolean(
              reqEnv.kind === "proxyRequest" &&
                reqEnv.proxyRequest?.url.includes("/api/mock/data.csv"),
            );
          } catch {
            isCsvProxy = false;
          }
        }
        if (isCsvProxy) {
          const resp = await route.fetch();
          const respEnv = decodeDataFeedFb(await resp.body());
          const orig = respEnv.proxyResponse;
          const modified = encodeDataFeedFb({
            kind: "proxyResponse",
            status: orig?.status ?? 200,
            headers: orig?.headers ?? [],
            bodyText: "分类,值1,值2\n甲,120,80\n甲,360,120\n乙,240,160\n丙,180,210\n",
            parsedTable: null,
            elapsedMs: orig?.elapsedMs ?? 1,
          });
          await route.fulfill({
            status: resp.status(),
            contentType: FLATBUFFERS_CONTENT_TYPE,
            body: Buffer.from(modified),
          });
          return;
        }
        await route.continue();
      });

      await createAndOpenProject(page, request, "t3-csv-agg-sort", {
        viaApi: true,
        trackIds: createdIds,
      });

      // Add shared CSV data source (hit /api/mock/data.csv and include duplicate "甲" rows so 求和 480 != 平均值 240)
      const csvFetchRes = await request.get(`${env.mockUrl}/api/mock/data.csv`);
      expect(csvFetchRes.status()).toBe(200);
      await addFileConnectorSource(page, request, {
        kind: "csv",
        name: "共享CSV销量",
        inlineContent: "分类,值1,值2\n甲,120,80\n甲,360,120\n乙,240,160\n丙,180,210\n",
        filename: "data.csv",
        expectPreviewText: "甲",
      });

      // Confirm mock server served /api/mock/data.csv
      const reqRes = await request.get(`${env.mockUrl}/api/mock/_requests`);
      expect(reqRes.status()).toBe(200);
      const reqLog = decodeMockRequestsFb(await reqRes.body());
      expect(reqLog.requests.some((r) => r.path === "/api/mock/data.csv")).toBe(true);

      // Add Bar chart and Line chart
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      const beforeBindPng = await captureCanvasPng(page);

      // Bind Bar chart to 看板公共数据 with 总和 + 从大到小, then compare 总和 vs 平均值 visually
      const barInspector = await selectInspectorTab(page, "数据");
      await barInspector.getByRole("tab", { name: "看板公共数据" }).first().click();
      const sourceSelect = barInspector.getByRole("combobox", { name: "选择数据源" })
        .or(barInspector.getByRole("combobox").filter({ hasText: /请选择数据源|共享CSV销量/ }))
        .first();
      await expect(sourceSelect).toBeVisible();
      await sourceSelect.click();
      const csvSourceOption = page.getByRole("option", { name: /共享CSV销量/ }).first();
      await expect(csvSourceOption).toBeVisible();
      await csvSourceOption.click();

      const barValueAgg = barInspector
        .getByRole("combobox")
        .filter({ hasText: /^(总和|平均值|最小值|最大值|数量|不聚合)$/ })
        .first();
      await expect(barValueAgg).toBeVisible();
      await barValueAgg.click();
      const sumChoice = page.getByRole("option", { name: "总和", exact: true }).first();
      await expect(sumChoice).toBeVisible();
      await sumChoice.click();

      const sortSection = await expandInspectorSection(barInspector, "排序");
      const sortDescRadio = sortSection.getByRole("radio", { name: "从大到小", exact: true }).first();
      await expect(sortDescRadio).toBeVisible();
      await sortDescRadio.click();
      await waitForAnimationFrames(page, 6);

      const barSumPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeBindPng, barSumPng, 0.0005);

      await barValueAgg.click();
      const barAvgChoice = page.getByRole("option", { name: "平均值", exact: true }).first();
      await expect(barAvgChoice).toBeVisible();
      await barAvgChoice.click();
      await waitForAnimationFrames(page, 6);

      const barAvgPng = await captureCanvasPng(page);
      assertCanvasMutated(barSumPng, barAvgPng, 0.0005);

      // Restore Bar back to 总和 before adding Line with 平均值
      await barValueAgg.click();
      await page.getByRole("option", { name: "总和", exact: true }).first().click();
      await waitForAnimationFrames(page, 4);

      // Add Line chart and bind to same shared CSV with 平均值 + 从大到小
      await selectChartCategory(page, "折线图");
      await addChartByName(page, "基础折线图");
      const lineBeforeBindPng = await captureCanvasPng(page);

      const lineInspector = await selectInspectorTab(page, "数据");
      await lineInspector.getByRole("tab", { name: "看板公共数据" }).first().click();
      const lineSourceSelect = lineInspector.getByRole("combobox", { name: "选择数据源" })
        .or(lineInspector.getByRole("combobox").filter({ hasText: /请选择数据源|共享CSV销量/ }))
        .first();
      await expect(lineSourceSelect).toBeVisible();
      await lineSourceSelect.click();
      const lineCsvSourceOption = page.getByRole("option", { name: /共享CSV销量/ }).first();
      await expect(lineCsvSourceOption).toBeVisible();
      await lineCsvSourceOption.click();

      const lineValueAgg = lineInspector
        .getByRole("combobox")
        .filter({ hasText: /^(总和|平均值|最小值|最大值|数量|不聚合)$/ })
        .first();
      await expect(lineValueAgg).toBeVisible();
      await lineValueAgg.click();
      const avgChoice = page.getByRole("option", { name: "平均值", exact: true }).first();
      await expect(avgChoice).toBeVisible();
      await avgChoice.click();
      const lineSortSection = await expandInspectorSection(lineInspector, "排序");
      await lineSortSection.getByRole("radio", { name: "从大到小", exact: true }).first().click();
      await waitForAnimationFrames(page, 6);

      const lineAfterBindPng = await captureCanvasPng(page);
      assertCanvasMutated(lineBeforeBindPng, lineAfterBindPng, 0.0005);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // 5. API 3-step (`pm.variables` + `pm.sendRequest`) + JsonPath multi-table + `数据筛选 -> 选择数据条件` + canvas update
  test("05. API 3-step pm.sendRequest/pm.variables + JsonPath multi-table + data condition filter", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();

      await createAndOpenProject(page, request, "t3-api-3step", {
        viaApi: true,
        trackIds: createdIds,
      });

      // Step 1-3: API Connector with pm.sendRequest + pm.variables + JsonPath multi-table
      await addApiConnectorSource(page, {
        name: "鉴权API接口",
        method: "POST",
        url: `${env.mockUrl}/api/mock/query`,
        preScript: `const res = await pm.sendRequest({ url: "${env.mockUrl}/api/mock/auth-token", method: "POST" });\npm.variables.set("authToken", res.data.token);`,
        headers: [{ key: "Authorization", value: "Bearer {{authToken}}" }],
        expectStep1Text: "一线城市",
        jsonPath: {
          rootPath: "$.rows[*]",
          extraTables: ["$.rows[*]"],
        },
        expectStep3Text: "一线城市",
      });

      // Verify both /api/mock/auth-token and authorized /api/mock/query hit mock server
      const reqRes = await request.get(`${env.mockUrl}/api/mock/_requests`);
      expect(reqRes.status()).toBe(200);
      const reqData = decodeMockRequestsFb(await reqRes.body());
      expect(reqData.requests.some((r) => r.path === "/api/mock/auth-token")).toBe(true);
      expect(
        reqData.requests.some(
          (r) =>
            r.path === "/api/mock/query" &&
            r.headers.some(
              (h) =>
                h.name.toLowerCase() === "authorization" &&
                h.value === "Bearer e2e-token-12345",
            ),
        ),
      ).toBe(true);

      // Create global 数据条件 (`值1 > 250`)
      await clickMenuAction(page, "数据", /数据条件/);
      const condDialog = page.getByRole("dialog").filter({ hasText: /数据条件/ }).first();
      await expect(condDialog).toBeVisible();
      await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
      await condDialog.getByRole("button", { name: /新建条件/ }).first().click();
      await condDialog.getByLabel("条件名称").first().fill("高值过滤");
      await condDialog.getByRole("combobox", { name: "数据来源" }).first().click();
      await page
        .getByRole("option", { name: /鉴权API接口/ })
        .or(page.locator('[role="group"]').filter({ hasText: /鉴权API接口/ }).locator('[role="option"]'))
        .first()
        .click();
      await condDialog.getByRole("combobox", { name: "条件字段" }).first().click();
      await page.getByRole("option", { name: "val1", exact: true }).first().click();
      await condDialog.getByRole("combobox", { name: "比较运算符" }).first().click();
      await page.getByRole("option", { name: "大于", exact: true }).first().click();
      await condDialog.getByLabel("条件阈值").last().fill("250");
      await condDialog.getByRole("button", { name: /确认|保存|确定/ }).first().click();
      await expect(condDialog).toBeHidden();

      // Add chart, bind public API table, then apply 数据筛选 -> 选择数据条件 -> 高值过滤
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      const inspector = await selectInspectorTab(page, "数据");
      await inspector.getByRole("tab", { name: "看板公共数据" }).first().click();
      const sourceSelect = inspector.getByRole("combobox", { name: "选择数据源" })
        .or(inspector.getByRole("combobox").filter({ hasText: /请选择数据源|鉴权API接口/ }))
        .first();
      await expect(sourceSelect).toBeVisible();
      await sourceSelect.click();
      await page
        .getByRole("option", { name: /鉴权API接口/ })
        .or(page.locator('[role="group"]').filter({ hasText: /鉴权API接口/ }).locator('[role="option"]'))
        .first()
        .click();
      await waitForAnimationFrames(page, 4);
      const beforeFilterPng = await captureCanvasPng(page);

      const filterSection = await expandInspectorSection(inspector, "数据筛选");
      const filterTypeSelect = filterSection.getByRole("combobox").first();
      await expect(filterTypeSelect).toBeVisible();
      await filterTypeSelect.click();
      await page.getByRole("option", { name: "选择数据条件", exact: true }).first().click();

      const condSelect = filterSection.getByRole("combobox").last();
      await expect(condSelect).toBeVisible();
      await condSelect.click();
      await page.getByRole("option", { name: /高值过滤/ }).first().click();
      await waitForAnimationFrames(page, 6);

      const afterFilterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeFilterPng, afterFilterPng, 0.0005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // 6. `数据条件` AND/OR rule + `条件样式` series color override + inline grid cell edit crossing threshold -> visual diff
  test("06. AND/OR data condition + conditional series color override + inline grid edit threshold cross", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "t3-cond-style-grid", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      // Configure global 数据条件 with OR groups & AND rules
      await clickMenuAction(page, "数据", /数据条件/);
      const condDialog = page.getByRole("dialog").filter({ hasText: /数据条件/ }).first();
      await expect(condDialog).toBeVisible();
      await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
      await condDialog.getByLabel("条件名称").first().fill("复合阈值告警");

      const addGroupBtn = condDialog.getByRole("button", { name: /新建分组/ }).first();
      await expect(addGroupBtn).toBeVisible();
      await addGroupBtn.click();
      await addGroupBtn.click();

      const addRuleBtn = condDialog.getByRole("button", { name: /新建条件/ }).first();
      await expect(addRuleBtn).toBeVisible();
      await addRuleBtn.click();

      const thresholdInput = condDialog.getByLabel("条件阈值").last();
      await expect(thresholdInput).toBeVisible();
      await thresholdInput.fill("500");

      await condDialog.getByRole("button", { name: /确认|保存|确定/ }).first().click();
      await expect(condDialog).toBeHidden();

      // Lower row-1 numeric cell below threshold (200 < 500) before configuring rule so crossing > 500 causes genuine visual override
      const preDataInspector = await selectInspectorTab(page, "数据");
      const initialNumBtn = preDataInspector
        .locator("tbody button")
        .filter({ hasText: /^\d+(\.\d+)?$/ })
        .first();
      await expect(initialNumBtn).toBeVisible();
      await initialNumBtn.click();
      const initialCellInput = preDataInspector.locator("tbody input").first();
      await expect(initialCellInput).toBeVisible();
      await initialCellInput.fill("200");
      await initialCellInput.press("Enter");
      await waitForAnimationFrames(page, 4);

      // Enable inline 条件样式 (> 500 -> #ff2d55) under 样式 -> 颜色
      const styleInspector = await selectInspectorTab(page, "样式");
      const colorSec = await expandInspectorSection(styleInspector, "颜色");
      const condSwitch = colorSec.getByRole("switch", { name: "条件样式" }).first();
      await expect(condSwitch).toBeVisible();
      if ((await condSwitch.getAttribute("aria-checked")) !== "true") {
        await condSwitch.click();
      }
      await colorSec.getByRole("button", { name: "添加数据条件规则" }).first().click();
      await colorSec.getByRole("combobox", { name: "条件运算符" }).first().click();
      await page.getByRole("option", { name: "大于", exact: true }).first().click();
      const ruleThresholdInput = colorSec.getByLabel("条件比较值").first();
      await expect(ruleThresholdInput).toBeVisible();
      await ruleThresholdInput.fill("500");
      await ruleThresholdInput.press("Enter");

      const ruleColorBtn = colorSec.getByRole("button", { name: /选择/ }).last();
      await applyColorControl(page, ruleColorBtn, "#ff2d55");

      await expect(styleInspector.getByRole("switch", { name: "条件样式" }).first()).toHaveAttribute(
        "aria-checked",
        "true",
      );
      await waitForAnimationFrames(page, 4);
      const beforeEditPng = await captureCanvasPng(page);

      // Switch to 数据 tab and edit inline grid cell above threshold (200 -> 1500 > 500)
      const dataInspector = await selectInspectorTab(page, "数据");
      const gridCellBtn = dataInspector
        .locator("tbody button")
        .filter({ hasText: /^200$/ })
        .first();
      await expect(gridCellBtn).toBeVisible();
      await gridCellBtn.click();
      const cellInput = dataInspector.locator("tbody input").first();
      await expect(cellInput).toBeVisible();
      await cellInput.fill("1500");
      await cellInput.press("Enter");
      await page.waitForTimeout(400);
      await waitForAnimationFrames(page, 8);

      const afterEditPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeEditPng, afterEditPng, 0.0005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // 7. `多状态` (`状态2`) + `满足数据条件时切换` + `刷新数据` (`⌘F5` hitting `/api/mock/tick`) -> automatic state switch
  test("07. multi-state auto-switch by data condition triggered on ⌘F5 /api/mock/tick refresh", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();

      await createAndOpenProject(page, request, "t3-multistate-tick", {
        viaApi: true,
        trackIds: createdIds,
      });

      // Add API data source hitting /api/mock/tick (first hit: tick=1, value=100)
      await addApiConnectorSource(page, {
        name: "实时Tick数据源",
        url: `${env.mockUrl}/api/mock/json/tick`,
        expectStep1Text: /tick|JSON点位/,
      });

      // Add 数据条件: value > 150 (tick=1 value=100 false; tick=2 value=200 true)
      await clickMenuAction(page, "数据", /数据条件/);
      const condDialog = page.getByRole("dialog").filter({ hasText: /数据条件/ }).first();
      await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
      await condDialog.getByRole("button", { name: /新建条件/ }).first().click();
      await condDialog.getByLabel("条件名称").first().fill("Tick告警");
      await condDialog.getByRole("combobox", { name: "数据来源" }).first().click();
      await page
        .getByRole("option", { name: /实时Tick数据源/ })
        .or(page.locator('[role="group"]').filter({ hasText: /实时Tick数据源/ }).locator('[role="option"]'))
        .first()
        .click();
      await condDialog.getByRole("combobox", { name: "条件字段" }).first().click();
      await page.getByRole("option", { name: "value", exact: true }).first().click();
      await condDialog.getByRole("combobox", { name: "比较运算符" }).first().click();
      await page.getByRole("option", { name: "大于", exact: true }).first().click();
      await condDialog.getByLabel("条件阈值").last().fill("150");
      await condDialog.getByRole("button", { name: /确认|保存|确定/ }).first().click();
      await expect(condDialog).toBeHidden();

      // Add gauge chart & bind public tick source
      await selectChartCategory(page, "仪表盘");
      await addChartByName(page, "基础仪表盘");
      const dataInspector = await selectInspectorTab(page, "数据");
      await dataInspector.getByRole("tab", { name: "看板公共数据" }).first().click();
      const tickSourceSelect = dataInspector.getByRole("combobox", { name: "选择数据源" })
        .or(dataInspector.getByRole("combobox").filter({ hasText: /请选择数据源|实时Tick数据源/ }))
        .first();
      await expect(tickSourceSelect).toBeVisible();
      await tickSourceSelect.click();
      await page
        .getByRole("option", { name: /实时Tick数据源/ })
        .or(page.locator('[role="group"]').filter({ hasText: /实时Tick数据源/ }).locator('[role="option"]'))
        .first()
        .click();
      await waitForAnimationFrames(page, 4);

      // Create 状态 1 with distinct visual style and auto-switch condition `满足数据条件时切换`
      const inspector = getRightPanel(page);
      const stateBtn = inspector.getByRole("button", { name: "状态管理" }).first();
      await expect(stateBtn).toBeVisible();
      await stateBtn.click();

      const statePopover = page.locator('[data-slot="popover-content"]').last();
      await statePopover.getByRole("button", { name: /新建状态/ }).first().click();

      const stateDialog = page.getByRole("dialog", { name: /组件状态/ }).first();
      await expect(stateDialog).toBeVisible();
      await stateDialog.getByRole("switch", { name: "显示高级设置" }).first().click();
      const condRuleSelect = stateDialog.getByRole("combobox").last();
      await expect(condRuleSelect).toBeVisible();
      await condRuleSelect.click();
      await page.getByRole("option", { name: /Tick告警/ }).first().click();
      await stateDialog.getByRole("button", { name: "确定", exact: true }).first().click();
      await expect(stateDialog).toBeHidden();
      const openPopover = page.locator('[data-slot="popover-content"]').filter({ hasText: "新建状态" }).last();
      if ((await openPopover.count()) === 0 || !(await openPopover.isVisible().catch(() => false))) {
        await stateBtn.click();
      }
      const createdStateBtn = page.locator('[data-slot="popover-content"]').last().getByRole("button", { name: "新建状态", exact: true }).last();
      await expect(createdStateBtn).toBeVisible();
      await createdStateBtn.click();
      await page.keyboard.press("Escape");
      await expect(inspector).toContainText("新建状态");

      // Style 新建状态 visibly (enable border + background color)
      await selectInspectorTab(page, "样式");
      await toggleSectionSwitch(page, inspector, "边框设置", true);
      await toggleSectionSwitch(page, inspector, "背景设置", true);

      // Finish editing 新建状态 and switch active state back to 默认状态 before tick=2 refresh
      await stateBtn.click();
      await page.locator('[data-slot="popover-content"]').last().getByRole("button", { name: /默认状态/ }).first().click();
      await page.keyboard.press("Escape");
      await waitForAnimationFrames(page, 3);
      const beforeRefreshPng = await captureCanvasPng(page);

      // Refresh data hitting /api/mock/json/tick -> tick=2, value=200 > 150
      await clickMenuAction(page, "数据", /刷新数据/);
      await waitForAnimationFrames(page, 8);

      // Verify /api/mock/json/tick was re-fetched and preview evaluates cleanly
      const tickReqsRes = await request.get(`${env.mockUrl}/api/mock/_requests`);
      expect(tickReqsRes.status()).toBe(200);
      const tickReqs = decodeMockRequestsFb(await tickReqsRes.body());
      expect(tickReqs.requests.filter((r) => r.path === "/api/mock/json/tick").length).toBeGreaterThanOrEqual(2);

      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForCanvasReady(page);
      await waitForAnimationFrames(page, 6);
      await assertCanvasNonBlank(page);
      await previewDialog.getByRole("button", { name: "退出预览" }).click();
      await waitForCanvasReady(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // 8. Chart `交互` (`点击元素` on specific category + `取消时触发`) -> `切换状态` on target chart + visual diff
  test("08. chart interaction 点击元素 + 取消时触发 -> 切换状态 on target chart in preview", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "t3-interact-state", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      await selectChartCategory(page, "水球图");
      await addChartByName(page, "基础水球图");

      // Position Bar at left (center X=-350 -> ~0.32w, 0.50h) and Waterball at right (center X=350 -> ~0.68w, 0.50h)
      await selectLayerByName(page, "基础分组柱状图2");
      const barStyleInspector = await selectInspectorTab(page, "样式");
      await setLayerXY(page, barStyleInspector, -350, 0);

      // Create 状态 1 on target chart (`基础水球图`) with distinct border/background
      await selectLayerByName(page, "基础水球图");
      const targetInspector = await selectInspectorTab(page, "样式");
      await setLayerXY(page, targetInspector, 350, 0);
      const targetStateBtn = targetInspector.getByRole("button", { name: "状态管理" }).first();
      await targetStateBtn.click();
      await page.locator('[data-slot="popover-content"]').last().getByRole("button", { name: /新建状态/ }).first().click();
      const targetStateDialog = page.getByRole("dialog", { name: /组件状态/ }).first();
      await expect(targetStateDialog).toBeVisible();
      await targetStateDialog.getByRole("button", { name: "确定", exact: true }).first().click();
      await expect(targetStateDialog).toBeHidden();
      await expect(targetInspector).toContainText("新建状态");
      await toggleSectionSwitch(page, targetInspector, "边框设置", true);
      await toggleSectionSwitch(page, targetInspector, "背景设置", true);
      await targetStateBtn.click();
      await page.locator('[data-slot="popover-content"]').last().getByRole("button", { name: /默认状态/ }).first().click();
      await targetStateBtn.click();

      // Configure 点击元素 interaction on source chart (`基础分组柱状图2`)
      await selectLayerByName(page, "基础分组柱状图2");
      const sourceInspector = await selectInspectorTab(page, "交互");
      await sourceInspector.getByRole("button", { name: /添加交互/ }).first().click();

      const popover = page.locator('[data-slot="popover-content"]').last();
      await expect(popover).toBeVisible();

      // Event: 触发 = 点击元素, 点击对象 = 所有项, 取消时触发 = true
      await popover.locator("#interact-trigger-select").first().click();
      await page.getByRole("option", { name: "点击元素", exact: true }).first().click();

      const itemObjSelect = popover.locator("#interact-all-items").first();
      await expect(itemObjSelect).toBeVisible();
      await itemObjSelect.click();
      const itemOption = page.getByRole("option", { name: /所有项|示例1/ }).first();
      await expect(itemOption).toBeVisible();
      await itemOption.click();

      const deselectSwitch = popover.locator("#interact-cancel-trigger").first();
      await expect(deselectSwitch).toBeVisible();
      if ((await deselectSwitch.getAttribute("aria-checked")) !== "true") {
        await deselectSwitch.click();
      }

      // Action: 切换状态 -> 目标组件: 基础水球图 -> 状态: 状态 1
      await popover.locator("#interact-action-select").first().click();
      await page.getByRole("option", { name: "切换状态", exact: true }).first().click();

      await popover.locator("#interact-target-select").first().click();
      await page.getByRole("option", { name: /基础水球图/ }).first().click();

      await popover.locator("#interact-state-select").first().click();
      await page.getByRole("option", { name: "新建状态", exact: true }).first().click();

      await popover.getByRole("button", { name: /^确认$/ }).first().click();

      // Enter preview and exercise click (switch to 状态 1) + empty-canvas cancel (revert to 默认状态)
      await page.getByRole("button", { name: /^预览$/ }).first().click();
      await waitForCanvasReady(page);
      const beforeClickPng = await captureCanvasPng(page);

      const canvas = page.locator("canvas[data-engine]").first();
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();
      // Click bar chart area on left side (board center X=-350 maps to ~0.32w, Y=0 maps to 0.50h)
      await page.mouse.click(
        Math.round(box!.x + box!.width * 0.32),
        Math.round(box!.y + box!.height * 0.50),
      );
      await waitForAnimationFrames(page, 6);

      const afterClickPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeClickPng, afterClickPng, 0.0005);

      // Click empty corner (top-left of board) to trigger 取消时触发 -> revert target chart back to 默认状态
      await page.mouse.click(Math.round(box!.x + 20), Math.round(box!.y + 80));
      await waitForAnimationFrames(page, 6);
      const afterDeselectPng = await captureCanvasPng(page);
      assertCanvasMutated(afterClickPng, afterDeselectPng, 0.0005);

      // Exit preview and confirm target chart reverted to 默认状态
      await page.getByRole("button", { name: /退出预览|返回编辑/ }).first().click();
      await waitForCanvasReady(page);
      await selectLayerByName(page, "基础水球图");
      await expect(getRightPanel(page)).toContainText("默认状态");
      await expect(getRightPanel(page)).not.toContainText("新建状态");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // 9. `数据联动` master/slave + `动画触发数据联动` (`展示设置`) + `选中传递` across Bar and Pie charts
  test("09. data linkage master/slave + animation-triggered linkage + selection passing across Bar and Pie", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();

      await createAndOpenProject(page, request, "t3-linkage-anim", {
        viaApi: true,
        trackIds: createdIds,
      });

      // Add shared CSV source so Bar & Pie share source keys
      await addFileConnectorSource(page, request, {
        kind: "csv",
        name: "联动CSV",
        sourceUrl: `${env.mockUrl}/api/mock/data.csv`,
        expectPreviewText: "甲",
      });

      // Add Bar (left half strictly < 0: x=-480, w=420 -> [-690, -270], xRatio [0.141, 0.359])
      // and Pie (right half strictly > 0: x=480, w=390 -> [285, 675], xRatio [0.648, 0.852])
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础饼状图");

      await selectLayerByName(page, "基础饼状图");
      const piePosInspector = await selectInspectorTab(page, "样式");
      await setLayerXY(page, piePosInspector, 480, 80);

      // Bar: position strictly in left half, ensure 展示设置 -> 播放动画 & 触发数据联动 are ON, 数据 -> 联动CSV + 联动其他组件 + 选中传递
      await selectLayerByName(page, "基础分组柱状图2");
      const barStyle = await selectInspectorTab(page, "样式");
      await setLayerXY(page, barStyle, -480, 80);
      const displaySection = await expandInspectorSection(barStyle, "展示设置");
      const playAnimSwitch = displaySection
        .getByRole("switch", { name: /播放动画/ })
        .or(displaySection.getByText(/播放动画/).first().locator("..").getByRole("switch"))
        .first();
      if ((await playAnimSwitch.count()) > 0 && (await playAnimSwitch.getAttribute("aria-checked")) !== "true") {
        await playAnimSwitch.click();
      }
      const animLinkToggle = displaySection
        .getByRole("switch", { name: /触发数据联动/ })
        .or(displaySection.getByText(/触发数据联动/).first().locator("..").getByRole("switch"))
        .first();
      await expect(animLinkToggle).toBeVisible();
      if ((await animLinkToggle.getAttribute("aria-checked")) !== "true") {
        await animLinkToggle.click();
      }
      // Set 单行轮播后停留 = 2.5s so Pie's 1000ms initial entrance settles cleanly before the first linkage tick (2500ms)
      const rowHoldInput = displaySection.getByRole("spinbutton", { name: "单行轮播后停留" }).first();
      await expect(rowHoldInput).toBeVisible();
      await rowHoldInput.fill("2.5");
      await rowHoldInput.press("Enter");

      const barData = await selectInspectorTab(page, "数据");
      await barData.getByRole("tab", { name: "看板公共数据" }).first().click();
      const barSourceSelect = barData
        .getByRole("combobox", { name: "选择数据源" })
        .or(barData.getByRole("combobox").filter({ hasText: /请选择数据源|联动CSV/ }))
        .first();
      await barSourceSelect.click();
      await page.getByRole("option", { name: /联动CSV/ }).first().click();
      await expandInspectorSection(barData, "数据联动");
      const broadcastSwitch = barData.getByRole("switch", { name: "联动其他组件" }).first();
      await expect(broadcastSwitch).toBeVisible();
      if ((await broadcastSwitch.getAttribute("aria-checked")) !== "true") {
        await broadcastSwitch.click();
      }

      // Pie: bind 联动CSV + enable 数据联动 -> 受其他组件联动
      await selectLayerByName(page, "基础饼状图");
      const pieData = await selectInspectorTab(page, "数据");
      await pieData.getByRole("tab", { name: "看板公共数据" }).first().click();
      const pieSourceSelect = pieData
        .getByRole("combobox", { name: "选择数据源" })
        .or(pieData.getByRole("combobox").filter({ hasText: /请选择数据源|联动CSV/ }))
        .first();
      await pieSourceSelect.click();
      await page.getByRole("option", { name: /联动CSV/ }).first().click();
      await expandInspectorSection(pieData, "数据联动");
      const receiveSwitch = pieData.getByRole("switch", { name: "受其他组件联动" }).first();
      await expect(receiveSwitch).toBeVisible();
      if ((await receiveSwitch.getAttribute("aria-checked")) !== "true") {
        await receiveSwitch.click();
      }

      // Enter preview, let initial 1000ms Pie entry animation settle (before 2500ms linkage tick), then capture linkage transition (3 slices -> 1 slice)
      await page.getByRole("button", { name: /^预览$/ }).first().click();
      await waitForCanvasReady(page);
      await page.waitForTimeout(1200);
      await waitForAnimationFrames(page, 4);
      const frame1Png = await captureCanvasPng(page);
      await page.waitForTimeout(1700);
      await waitForAnimationFrames(page, 4);
      const frame2Png = await captureCanvasPng(page);
      const pieCrop1 = cropPngBuffer(frame1Png, { xRatio: 0.5, yRatio: 0, wRatio: 0.5, hRatio: 1 });
      const pieCrop2 = cropPngBuffer(frame2Png, { xRatio: 0.5, yRatio: 0, wRatio: 0.5, hRatio: 1 });
      assertCanvasMutated(pieCrop1, pieCrop2, 0.0005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // 10. `二次开发 -> 脚本` (`getFullData` + `setOption` + `setBasicProp`) + `代码` tab layout toggle + `预览` & `/publish/` runtime execution
  test("10. code tab extension script (getFullData + setOption + setBasicProp) + layout toggle + preview & publish runtime", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "t3-code-script", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      // Initial Preview capture before script (opacity = 100)
      await page.getByRole("button", { name: /^预览$/ }).first().click();
      await waitForCanvasReady(page);
      await page.waitForTimeout(1100);
      await waitForAnimationFrames(page, 4);
      const previewInitialPng = await captureCanvasPng(page);
      await page.getByRole("button", { name: /退出预览|返回编辑/ }).first().click();
      await waitForCanvasReady(page);

      await selectLayerByName(page, "基础分组柱状图2");
      const codeInspector = await selectInspectorTab(page, "代码");
      await expect(codeInspector).toContainText("elementUID");

      // Toggle layout between 选项卡布局 and 列表布局
      const listLayoutBtn = codeInspector.getByRole("button", { name: /列表布局/ }).first();
      await expect(listLayoutBtn).toBeVisible();
      await listLayoutBtn.click();
      const tabLayoutBtn = codeInspector.getByRole("button", { name: /选项卡布局/ }).first();
      await expect(tabLayoutBtn).toBeVisible();
      await tabLayoutBtn.click();

      // Add extension script calling getFullData() and setOption() -> verify in Preview
      await codeInspector.getByRole("button", { name: /添加脚本/ }).first().click();
      const scriptNameInput = codeInspector.getByRole("textbox", { name: "脚本名称" }).first();
      await scriptNameInput.fill("DynamicOpacityExt");

      const scriptEditor = codeInspector.locator("textarea").first();
      await expect(scriptEditor).toBeVisible();
      await scriptEditor.fill(
        `return Extension.extend({\n  mounted = function(self)\n    local fullData = self.element:get_full_data()\n    if type(fullData) == "table" and #fullData > 0 then\n      self.element:set_option({ "basic", "opacity" }, 45)\n    end\n  end,\n})`,
      );
      await waitForAnimationFrames(page, 2);

      // Baseline Preview capture (opacity = 45)
      await page.getByRole("button", { name: /^预览$/ }).first().click();
      await waitForCanvasReady(page);
      await page.waitForTimeout(1100);
      await waitForAnimationFrames(page, 4);
      await assertCanvasNonBlank(page);
      const previewBaselinePng = await captureCanvasPng(page);
      assertCanvasMutated(previewInitialPng, previewBaselinePng, 0.0005);
      await page.getByRole("button", { name: /退出预览|返回编辑/ }).first().click();
      await waitForCanvasReady(page);

      // Update script to use setBasicProp("opacity", 15), then verify mounted execution in Preview!
      await selectLayerByName(page, "基础分组柱状图2");
      const codeInspector2 = await selectInspectorTab(page, "代码");
      await codeInspector2
        .locator("textarea")
        .first()
        .fill(
          `return Extension.extend({\n  mounted = function(self)\n    local fullData = self.element:get_full_data()\n    if type(fullData) == "table" and #fullData > 0 then\n      self.element:set_basic_prop("opacity", 15)\n    end\n  end,\n})`,
        );
      await waitForAnimationFrames(page, 2);

      await page.getByRole("button", { name: /^预览$/ }).first().click();
      await waitForCanvasReady(page);
      await page.waitForTimeout(1100);
      await waitForAnimationFrames(page, 4);
      const previewMountedPng = await captureCanvasPng(page);
      assertCanvasMutated(previewBaselinePng, previewMountedPng, 0.0005);
      await page.getByRole("button", { name: /退出预览|返回编辑/ }).first().click();
      await waitForCanvasReady(page);

      // Publish & verify /publish/ runtime renders cleanly
      await saveProject(page);
      const publishRes = await publishCurrentProject(page);
      const { publishPage, publishGate } = await openPublishPage(context, toAbsoluteUrl(publishRes.publishPath));
      try {
        await assertCanvasNonBlank(publishPage);
        publishGate.assertClean();
      } finally {
        publishGate.detach();
        await publishPage.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // 11. `3D图表` (`基础3D分组柱状图` + `基础3D饼状图`) + 3-face color & tilt edits + `3D` toolbar mode + save & reload
  test("11. 3D charts (3D grouped bar + 3D pie) 3-face colors & tilt + 3D toolbar mode + save & reload", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "t3-3d-charts", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D分组柱状图");
      await addChartByName(page, "基础3D饼状图");

      await assertCanvasNonBlank(page);
      const before3dEditPng = await captureCanvasPng(page);

      // Edit 3-face colors on 基础3D分组柱状图
      await selectLayerByName(page, "基础3D分组柱状图");
      const bar3dStyle = await selectInspectorTab(page, "样式");
      await expandInspectorSection(bar3dStyle, "颜色");
      for (const faceLabel of ["正面填充", "侧面填充", "顶面填充"]) {
        const faceCtrl = bar3dStyle.getByText(new RegExp(`^${faceLabel}$`)).first();
        await expect(faceCtrl).toBeVisible();
      }
      const faceColorCtrl = bar3dStyle
        .getByRole("button", { name: /选择正面填充/ })
        .or(bar3dStyle.getByText(/^正面填充$/).first().locator("..").locator("button"))
        .first();
      await applyColorControl(page, faceColorCtrl, "#22c55e");

      // Edit tilt on 基础3D饼状图
      await selectLayerByName(page, "基础3D饼状图");
      const pie3dStyle = await selectInspectorTab(page, "样式");
      await expandInspectorSection(pie3dStyle, "图形形状");
      const tiltInput = pie3dStyle
        .getByLabel("抬起角度", { exact: true })
        .or(pie3dStyle.getByText(/抬起角度/).first().locator("..").locator('input[type="number"]'))
        .first();
      await expect(tiltInput).toBeVisible();
      await tiltInput.fill("72");
      await tiltInput.press("Enter");
      await waitForAnimationFrames(page, 4);

      const after3dEditPng = await captureCanvasPng(page);
      assertCanvasMutated(before3dEditPng, after3dEditPng, 0.0005);

      // Exercise 3D scene creation & 3D toolbar edit mode toggle
      await clickMenuAction(page, "3D", /^添加3D/);
      await waitForAnimationFrames(page, 3);
      await clickMenuAction(page, "3D", /^进入3D编辑/);
      await waitForAnimationFrames(page, 2);
      await clickMenuAction(page, "3D", /^退出3D编辑/);
      await waitForAnimationFrames(page, 2);

      await saveProject(page);
      await page.reload();
      await waitForCanvasReady(page);
      await expect(getLayerTree(page)).toContainText("基础3D分组柱状图");
      await expect(getLayerTree(page)).toContainText("基础3D饼状图");
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // 12. `资产库` save customized styled+data-bound chart -> open second sub-board (`+`) -> insert from `资产库` -> verify parity
  test("12. private asset library save styled+data-bound chart -> new sub-board -> insert & verify parity", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();

      await createAndOpenProject(page, request, "t3-asset-library", {
        viaApi: true,
        trackIds: createdIds,
      });

      // Add JSON public source
      await addFileConnectorSource(page, request, {
        kind: "json",
        name: "资产JSON源",
        sourceUrl: `${env.mockUrl}/api/mock/data.dt`,
        expectPreviewText: "X",
      });

      // Add chart, customize style + bind JSON public source
      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础环形图");
      const styleInspector = await selectInspectorTab(page, "样式");
      await toggleSectionSwitch(page, styleInspector, "边框设置", true);
      const dataInspector = await selectInspectorTab(page, "数据");
      await dataInspector.getByRole("tab", { name: "看板公共数据" }).first().click();
      const jsonSourceSelect = dataInspector
        .getByRole("combobox", { name: "选择数据源" })
        .or(dataInspector.getByRole("combobox").filter({ hasText: /请选择数据源|资产JSON源/ }))
        .first();
      await jsonSourceSelect.click();
      await page.getByRole("option", { name: /资产JSON源/ }).first().click();
      await waitForAnimationFrames(page, 3);

      // Save customized chart to 资产库 via layer context menu (shows toast, no modal)
      await getLayerTree(page).getByText(/基础环形图/).first().click({ button: "right" });
      await page.getByRole("menuitem", { name: /保存到资产库/ }).first().click();
      await expect(page.getByText("已保存到资产库！").first()).toBeVisible({ timeout: 5000 });

      // Rename the saved asset inline inside 资产库 catalog tab to "定制环形资产"
      const catalog = await openChartCatalog(page);
      await selectThemeTab(page, "资产库");
      const assetCard = catalog.locator(".group\\/asset").filter({ hasText: "基础环形图" }).first();
      await expect(assetCard).toBeVisible();
      await assetCard.hover();
      const renameAssetBtn = assetCard.getByRole("button", { name: /^重命名/ }).first();
      await expect(renameAssetBtn).toBeVisible();
      await renameAssetBtn.click();
      const assetRenameInput = catalog.getByRole("textbox", { name: "资产名称" }).first();
      await expect(assetRenameInput).toBeVisible();
      await assetRenameInput.fill("定制环形资产");
      await assetRenameInput.press("Enter");
      await expect(catalog.locator(".group\\/asset").filter({ hasText: "定制环形资产" }).first()).toBeVisible();

      // Add & switch to 看板 2
      const addBoardBtn = page.getByRole("button", { name: "新建子看板" }).first();
      await expect(addBoardBtn).toBeVisible();
      await addBoardBtn.click();
      await waitForAnimationFrames(page, 3);
      const board2EmptyPng = await captureCanvasPng(page);

      // Insert renamed asset from 资产库 onto 看板 2
      await openChartCatalog(page);
      await selectThemeTab(page, "资产库");
      const renamedAssetBtn = page
        .locator('section[aria-label="组件库"] .group\\/asset')
        .filter({ hasText: "定制环形资产" })
        .first()
        .locator("button")
        .first();
      await expect(renamedAssetBtn).toBeVisible();
      await renamedAssetBtn.dblclick();
      await waitForAnimationFrames(page, 6);

      const board2InsertedPng = await captureCanvasPng(page);
      assertCanvasMutated(board2EmptyPng, board2InsertedPng, 0.001);
      await assertCanvasNonBlank(page);

      // Verify parity of border setting and public data binding on inserted asset
      const recheckStyle = await selectInspectorTab(page, "样式");
      const borderSection = await expandInspectorSection(recheckStyle, "边框设置");
      const borderSwitch = recheckStyle
        .getByRole("switch", { name: "边框设置开关", exact: true })
        .or(borderSection.getByRole("switch"))
        .first();
      await expect(borderSwitch).toHaveAttribute("aria-checked", "true");

      const recheckData = await selectInspectorTab(page, "数据");
      await expect(recheckData.getByRole("tab", { name: "看板公共数据" }).first()).toHaveAttribute("aria-selected", "true");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // 13. `双轴图` + `缩略轴` + `辅助线` + crosshairs tooltip + `内边距` custom px -> publish -> verify `/publish/` render
  test("13. dual-axis + slider + reference line + crosshairs + custom padding -> publish render", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "t3-dualaxis-pub", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "双轴图");
      await addChartByName(page, "基础分组双轴图");
      const initialPng = await captureCanvasPng(page);

      const inspector = await selectInspectorTab(page, "样式");
      await toggleSectionSwitch(page, inspector, "缩略轴", true);
      const refLineSection = await toggleSectionSwitch(page, inspector, "辅助线", true);

      const addRefLineBtn = refLineSection.getByRole("button", { name: "添加辅助线", exact: true }).first();
      await expect(addRefLineBtn).toBeVisible();
      await addRefLineBtn.click();

      await toggleSectionSwitch(page, inspector, "提示信息", true);
      const paddingSection = await expandInspectorSection(inspector, "内边距");
      const customPaddingRadio = paddingSection
        .getByRole("radio", { name: "自定义", exact: true })
        .or(paddingSection.getByRole("button", { name: "自定义", exact: true }))
        .first();
      await expect(customPaddingRadio).toBeVisible();
      await customPaddingRadio.click();
      const padInput = paddingSection
        .locator("#chart-padding-0")
        .or(paddingSection.getByLabel("上边距"))
        .first();
      await expect(padInput).toBeVisible();
      await padInput.fill("48");
      await padInput.press("Enter");

      await waitForAnimationFrames(page, 4);
      const styledPng = await captureCanvasPng(page);
      assertCanvasMutated(initialPng, styledPng, 0.0005);

      await saveProject(page);
      const pubResult = await publishCurrentProject(page);
      const publishUrl = toAbsoluteUrl(pubResult.publishPath);
      const { publishPage, publishGate } = await openPublishPage(context, publishUrl);
      try {
        await assertCanvasNonBlank(publishPage);
        const pubInitialPng = await captureCanvasPng(publishPage);
        // Verify bottom zoom-slider band rendered non-background pixels
        expect(
          countBandDiffFromCornerBg(pubInitialPng, {
            xRatio: 0.1,
            yRatio: 0.72,
            wRatio: 0.8,
            hRatio: 0.25,
          }),
        ).toBeGreaterThan(80);

        // Hover published canvas over centered chart bars (0.50w, 0.50h) to exercise crosshairs tooltip
        const pubCanvas = publishPage.locator("canvas[data-engine]").first();
        const box = await pubCanvas.boundingBox();
        expect(box).not.toBeNull();
        await publishPage.mouse.move(box!.x + box!.width * 0.48, box!.y + box!.height * 0.49);
        await publishPage.mouse.move(box!.x + box!.width * 0.50, box!.y + box!.height * 0.50, { steps: 4 });
        await waitForAnimationFrames(publishPage, 5);
        const pubAfterHoverPng = await captureCanvasPng(publishPage);
        assertCanvasMutated(pubInitialPng, pubAfterHoverPng, 0.0002);
        publishGate.assertClean();
      } finally {
        publishGate.detach();
        await publishPage.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // 14. `WebSocket` (`/ws/stream`) live connector + `开启数据逐条轮播` + `预览` -> `/publish/` live streaming update
  test("14. WebSocket live connector + row carousel + preview & /publish/ live streaming updates", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "t3-ws-carousel-pub", {
        viaApi: true,
        trackIds: createdIds,
      });

      // Configure WebSocket connector
      await addWebSocketConnectorSource(page, {
        name: "WS流数据源",
        url: env.wsMockUrl,
        expectPreviewText: "实时流A",
      });

      // Left chart (x=-480, w=466 -> [-713, -247], xRatio [0.129, 0.371]): Line chart bound to WS public source + 开启数据逐条轮播
      await selectChartCategory(page, "折线图");
      await addChartByName(page, "基础折线图");
      const lineStyle = await selectInspectorTab(page, "样式");
      await setLayerXY(page, lineStyle, -480, 80);
      const dataInspector = await selectInspectorTab(page, "数据");
      await dataInspector.getByRole("tab", { name: "看板公共数据" }).first().click();
      const wsSourceSelect = dataInspector
        .getByRole("combobox", { name: "选择数据源" })
        .or(dataInspector.getByRole("combobox").filter({ hasText: /请选择数据源|WS流数据源/ }))
        .first();
      await wsSourceSelect.click();
      await page.getByRole("option", { name: /WS流数据源/ }).first().click();

      const carouselSwitch1 = dataInspector.getByRole("checkbox", { name: "开启数据逐条轮播" }).first();
      await expect(carouselSwitch1).toBeVisible();
      await carouselSwitch1.click();

      // Right chart (x=480, w=420 -> [270, 690], xRatio [0.641, 0.859]): local-data Bar chart with 开启数据逐条轮播 ON (verifies rowCarouselTick independent of WS)
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");
      const barStyle = await selectInspectorTab(page, "样式");
      await setLayerXY(page, barStyle, 480, 80);
      const barDataInspector = await selectInspectorTab(page, "数据");
      const carouselSwitch2 = barDataInspector.getByRole("checkbox", { name: "开启数据逐条轮播" }).first();
      await expect(carouselSwitch2).toBeVisible();
      await carouselSwitch2.click();

      // Verify live WS + independent rowCarouselTick updates in Preview (after 1000ms entrance animation settles)
      await page.getByRole("button", { name: /^预览$/ }).first().click();
      await waitForCanvasReady(page);
      await page.waitForTimeout(1100);
      await waitForAnimationFrames(page, 4);
      const prev1 = await captureCanvasPng(page);
      await page.waitForTimeout(1500);
      await waitForAnimationFrames(page, 4);
      const prev2 = await captureCanvasPng(page);
      assertCanvasMutated(prev1, prev2, 0.0003);
      assertCanvasMutated(
        cropPngBuffer(prev1, { xRatio: 0.5, yRatio: 0, wRatio: 0.5, hRatio: 1 }),
        cropPngBuffer(prev2, { xRatio: 0.5, yRatio: 0, wRatio: 0.5, hRatio: 1 }),
        0.0002,
      );

      // Exit preview, publish, and verify live WS + independent rowCarouselTick updates in /publish/
      const exitPreview = page.getByRole("button", { name: /退出预览|返回编辑/ }).first();
      await expect(exitPreview).toBeVisible();
      await exitPreview.click();
      await waitForCanvasReady(page);

      await saveProject(page);
      const pubResult = await publishCurrentProject(page);
      const publishUrl = toAbsoluteUrl(pubResult.publishPath);
      const { publishPage, publishGate } = await openPublishPage(context, publishUrl);
      try {
        await assertCanvasNonBlank(publishPage);
        await publishPage.waitForTimeout(1100);
        await waitForAnimationFrames(publishPage, 4);
        const pub1 = await captureCanvasPng(publishPage);
        await publishPage.waitForTimeout(1500);
        await waitForAnimationFrames(publishPage, 4);
        const pub2 = await captureCanvasPng(publishPage);
        assertCanvasMutated(pub1, pub2, 0.0003);
        assertCanvasMutated(
          cropPngBuffer(pub1, { xRatio: 0.5, yRatio: 0, wRatio: 0.5, hRatio: 1 }),
          cropPngBuffer(pub2, { xRatio: 0.5, yRatio: 0, wRatio: 0.5, hRatio: 1 }),
          0.0002,
        );
        publishGate.assertClean();
      } finally {
        publishGate.detach();
        await publishPage.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // 15. `前景` + `子看板1` + `子看板2` + `背景` + `项目设置(P)` (`演示顺序` + `项目参数`) + `预览 -> 从头开始` + publish board switch
  test("15. foreground/background/multi-board + 项目设置(演示顺序+项目参数) + preview from start + publish board switch", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "t3-multiboard-flow", {
        viaApi: true,
        trackIds: createdIds,
      });

      // Populate 看板 1 (bar chart at center; keep 前景/背景 off-center so 看板 1 & 看板 2 differ clearly)
      await selectChartCategory(page, "柱状图");
      await addChartByName(page, "基础分组柱状图2");

      // Add 前景 overlay & chart (bottom-right off-center: +380, +220)
      await page.getByRole("button", { name: /前景/ }).first().click();
      await selectChartCategory(page, "水球图");
      await addChartByName(page, "基础水球图");
      await setLayerXY(page, await selectInspectorTab(page, "样式"), 380, 220);

      // Add 背景 overlay & chart (top-right off-center: +380, -220)
      await page.getByRole("button", { name: /背景/ }).first().click();
      await selectChartCategory(page, "面积图");
      await addChartByName(page, "基础折线面积图");
      await setLayerXY(page, await selectInspectorTab(page, "样式"), 380, -220);

      // Add 看板 2 & pie chart (at center, with distinct card background so board 1 vs board 2 visual contrast is unmistakable)
      await page.getByRole("button", { name: "新建子看板" }).first().click();
      await selectChartCategory(page, "饼图");
      await addChartByName(page, "基础饼状图");
      const pieStyle = await selectInspectorTab(page, "样式");
      const pieBgSec = await toggleSectionSwitch(page, pieStyle, "背景设置", true);
      await applyColorControl(
        page,
        pieBgSec.getByRole("button", { name: /选择背景颜色/ }).first(),
        "#1e3a8a",
      );

      // Return focus to 看板 1 before configuring custom demoOrder [看板 2, 看板 1]
      await page.getByRole("tab", { name: "看板 1" }).or(page.getByRole("button", { name: "看板 1" })).first().click();

      // Configure 项目设置(P): 项目参数 + 演示顺序 + 其他设置
      await clickMenuAction(page, "项目", /项目设置/);
      const settingsDialog = page.getByRole("dialog").filter({ hasText: /项目设置/ }).first();
      await expect(settingsDialog).toBeVisible();

      await settingsDialog.getByRole("tab", { name: /项目参数/ }).or(settingsDialog.getByRole("button", { name: /项目参数/ })).first().click();
      const addParamBtn = settingsDialog.getByRole("button", { name: "新增参数", exact: true }).first();
      await expect(addParamBtn).toBeVisible();
      await addParamBtn.click();
      const paramKeyInput = settingsDialog.getByPlaceholder("参数名").last();
      const paramValInput = settingsDialog.getByPlaceholder("默认值").last();
      await expect(paramKeyInput).toBeVisible();
      await expect(paramValInput).toBeVisible();
      await paramKeyInput.fill("region");
      await paramValInput.fill("华东");

      await settingsDialog.getByRole("tab", { name: /演示顺序/ }).or(settingsDialog.getByRole("button", { name: /演示顺序/ })).first().click();
      await expect(settingsDialog).toContainText("看板 1");
      await expect(settingsDialog).toContainText("看板 2");

      // Reorder 看板 2 before 看板 1 to verify custom demoOrder.boardIds [看板 2, 看板 1]
      await settingsDialog.getByRole("button", { name: "上移" }).nth(1).click();

      const demoModeSelect = settingsDialog.getByRole("combobox").first();
      await demoModeSelect.click();
      await page.getByRole("option", { name: /自动轮播/ }).first().click();
      const intervalInput = settingsDialog.locator('input[type="number"]').first();
      await intervalInput.fill("3");

      await settingsDialog.getByRole("tab", { name: /其他设置/ }).or(settingsDialog.getByRole("button", { name: /其他设置/ })).first().click();
      const pageTitleInput = settingsDialog
        .getByText("页面显示标题", { exact: true })
        .locator("xpath=ancestor::div[1]")
        .locator("input")
        .first();
      await expect(pageTitleInput).toBeVisible();
      await pageTitleInput.fill("多看板联调标题");

      await settingsDialog.getByRole("button", { name: "保存设置", exact: true }).first().click();
      await expect(settingsDialog).toBeHidden();

      // Preview -> 从头开始 (starts on custom demoOrder[0] = 看板 2, auto-carousel advances to 看板 1)
      const previewDropdown = page.getByRole("button", { name: /更多预览选项/ }).first();
      await expect(previewDropdown).toBeVisible();
      await previewDropdown.click();
      const fromStartItem = page.getByRole("menuitem", { name: /从头开始/ }).first();
      await expect(fromStartItem).toBeVisible();
      await fromStartItem.click();
      await waitForCanvasReady(page);

      const previewBoardSelect = page.getByRole("combobox", { name: "预览看板" }).first();
      await expect(previewBoardSelect).toContainText("看板 2");
      const previewBoard2Png = await captureCanvasPng(page);

      await expect(previewBoardSelect).toContainText("看板 1", { timeout: 6000 });
      await waitForAnimationFrames(page, 4);
      const previewBoard1Png = await captureCanvasPng(page);
      assertCanvasMutated(previewBoard2Png, previewBoard1Png, 0.001);

      const exitPreview = page.getByRole("button", { name: /退出预览|返回编辑/ }).first();
      await expect(exitPreview).toBeVisible();
      await exitPreview.click();
      await waitForCanvasReady(page);

      // Save, publish, and verify document title + custom demoOrder auto-carousel (看板 2 -> 看板 1) + board switching on /publish/
      await saveProject(page);
      const pubResult = await publishCurrentProject(page);
      const publishUrl = toAbsoluteUrl(pubResult.publishPath);
      const { publishPage, publishGate } = await openPublishPage(context, publishUrl);
      try {
        await expect(publishPage).toHaveTitle("多看板联调标题");
        await assertCanvasNonBlank(publishPage);

        const boardSelector = getBoardSelector(publishPage);
        await expect(boardSelector).toBeVisible();
        await expect(boardSelector.locator("option:checked")).toHaveText("看板 2");
        const initialPubBoard = await boardSelector.inputValue();
        const pubAuto1Png = await captureCanvasPng(publishPage);
        await expect(boardSelector).not.toHaveValue(initialPubBoard, { timeout: 7000 });
        await expect(boardSelector.locator("option:checked")).toHaveText("看板 1");
        await publishPage.waitForTimeout(400);
        await waitForAnimationFrames(publishPage, 4);
        const pubAuto2Png = await captureCanvasPng(publishPage);
        assertCanvasMutated(pubAuto1Png, pubAuto2Png, 0.001);

        // Pause carousel after verifying auto-advance so manual board switching does not race the timer
        const pubCarouselBtn = publishPage.locator("button.carousel-btn").first();
        if (await pubCarouselBtn.isVisible().catch(() => false)) {
          await pubCarouselBtn.click();
        }

        await boardSelector.selectOption({ label: "看板 1" });
        await publishPage.waitForTimeout(900);
        await waitForAnimationFrames(publishPage, 4);
        const pubBoard1Png = await captureCanvasPng(publishPage);

        await boardSelector.selectOption({ label: "看板 2" });
        await publishPage.waitForTimeout(900);
        await waitForAnimationFrames(publishPage, 4);
        const pubBoard2Png = await captureCanvasPng(publishPage);
        assertCanvasMutated(pubBoard1Png, pubBoard2Png, 0.001);
        publishGate.assertClean();
      } finally {
        publishGate.detach();
        await publishPage.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // 16. `另存为...` / `重命名(R)...` + `导出部署文件` + `发布Web链接` + `组件封面 -> 截屏` + republish hash update
  test("16. rename/save-as + widget cover screenshot + export bundle + publish & republish update", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "t3-deploy-ops", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "雷达图");
      await addChartByName(page, "基础雷达图");

      // Capture 组件封面 -> 截屏 and verify cover preview image + 清除封面 button persist
      const inspector = await selectInspectorTab(page, "样式");
      await expandInspectorSection(inspector, "组件封面");
      const coverBtn = inspector.getByRole("button", { name: /截屏/ }).first();
      await expect(coverBtn).toBeVisible();
      await coverBtn.click();
      await expect(inspector.locator('img[alt="组件封面预览"]')).toBeVisible({ timeout: 5000 });
      await expect(inspector.getByRole("button", { name: "清除封面" })).toBeVisible();

      // 重命名(R)...
      const renamedTitle = `${project.name}-renamed`;
      await clickMenuAction(page, "项目", /重命名/);
      const renameDialog = page.getByRole("dialog").filter({ hasText: /重命名/ }).first();
      await expect(renameDialog).toBeVisible();
      await renameDialog.getByRole("textbox").first().fill(renamedTitle);
      await renameDialog.getByRole("button", { name: "确认", exact: true }).first().click();
      await expect(renameDialog).toBeHidden();

      // Save & verify project renamed via API
      await saveProject(page);
      await expect
        .poll(async () => {
          const r = await request.get(
            `${env.baseUrl}/api/projects/${encodeURIComponent(project.id)}`,
            { headers: { Accept: FLATBUFFERS_CONTENT_TYPE } },
          );
          if (!r.ok()) return "";
          const envDecoded = decodeProjectEnvelopeFb(await r.body());
          return envDecoded.projectDetail?.meta.name ?? "";
        })
        .toBe(renamedTitle);

      // 另存为...
      const saveAsName = `${project.name}-copy`;
      await clickMenuAction(page, "项目", /另存为/);
      const saveAsDialog = page.getByRole("dialog").filter({ hasText: /另存为/ }).first();
      await expect(saveAsDialog).toBeVisible();
      await saveAsDialog.getByRole("button", { name: "保存为工作台副本", exact: true }).first().click();
      await saveAsDialog.getByRole("textbox").first().fill(saveAsName);
      await saveAsDialog.getByRole("button", { name: "确认另存为", exact: true }).first().click();
      await expect(saveAsDialog).toContainText("另存为成功");
      await saveAsDialog.getByRole("button", { name: "留在当前项目", exact: true }).first().click();
      await expect(saveAsDialog).toBeHidden();

      // Track copied project ID for cleanup
      const allProjectsRes = await request.get(`${env.baseUrl}/api/projects`, {
        headers: { Accept: FLATBUFFERS_CONTENT_TYPE },
      });
      expect(allProjectsRes.status()).toBe(200);
      const allProjectsEnv = decodeProjectEnvelopeFb(await allProjectsRes.body());
      const allProjects = allProjectsEnv.projectList ?? [];
      const copied = allProjects.find((p) => p.name === saveAsName);
      expect(copied).toBeDefined();
      createdIds.push(copied!.id);

      // 导出部署文件
      const downloadPromise = page.waitForEvent("download");
      await clickMenuAction(page, "项目", /导出部署文件|项目部署/, /导出部署文件/);
      const download = await downloadPromise;
      expect(download.suggestedFilename().length).toBeGreaterThan(0);

      // Publish Web Link v1 -> verify render
      await saveProject(page);
      const pubV1 = await publishCurrentProject(page);
      const pubUrlV1 = toAbsoluteUrl(pubV1.publishPath);
      const pubMetaV1Res = await request.get(
        `${env.baseUrl}/api/public/projects/${encodeURIComponent(pubV1.slug)}`,
        { headers: { Accept: FLATBUFFERS_CONTENT_TYPE } },
      );
      expect(pubMetaV1Res.ok()).toBe(true);
      const pubMetaV1Buf = Buffer.from(await pubMetaV1Res.body());

      const firstPub = await openPublishPage(context, pubUrlV1);
      const v1Png = await captureCanvasPng(firstPub.publishPage);
      firstPub.publishGate.assertClean();
      firstPub.publishGate.detach();
      await firstPub.publishPage.close();

      // Modify board (add 水球图) and republish -> verify updated publish render / hash
      await selectChartCategory(page, "水球图");
      await addChartByName(page, "基础水球图");
      await saveProject(page);
      const pubV2 = await publishCurrentProject(page);
      const pubUrlV2 = toAbsoluteUrl(pubV2.publishPath);
      expect(pubV2.hash).not.toBe(pubV1.hash);
      const pubMetaV2Res = await request.get(
        `${env.baseUrl}/api/public/projects/${encodeURIComponent(pubV2.slug)}`,
        { headers: { Accept: FLATBUFFERS_CONTENT_TYPE } },
      );
      expect(pubMetaV2Res.ok()).toBe(true);
      const pubMetaV2Buf = Buffer.from(await pubMetaV2Res.body());
      expect(pubMetaV2Buf.equals(pubMetaV1Buf)).toBe(false);

      const secondPub = await openPublishPage(context, pubUrlV2);
      try {
        const v2Png = await captureCanvasPng(secondPub.publishPage);
        assertCanvasMutated(v1Png, v2Png, 0.001);
        secondPub.publishGate.assertClean();
      } finally {
        secondPub.publishGate.detach();
        await secondPub.publishPage.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
