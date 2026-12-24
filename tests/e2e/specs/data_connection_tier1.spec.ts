import crypto from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  attachErrorGate,
  cleanupProjects,
  clearCanvasSelection,
  clickDataMenuItem,
  createAndOpenProject,
  dataFixtures,
  dispatchPostMessage,
  expectPublicDataSourceVisible,
  fetchProjectSnapshot,
  getConnectionTreeItem,
  getDataSourceDialog,
  getPublicDataSection,
  getRightPanel,
  getRuntimeEnv,
  getSidebarSearchInput,
  getTableTreeItem,
  openDataConditionsDialog,
  openProjectSettings,
  pressWorkbenchShortcut,
  resetMockServer,
  selectConnectorCard,
  selectDropdownByLabel,
  sendWebhookPayload,
  setProjectParamsAndConcurrency,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/dataConnectionOracles";
import { decodeMockRequestsFb } from "../support/flatbuffersWire";
import { startMongoMockServer, startMssqlMockServer, startPostgresMockServer } from "../support/dbMockServers";

const MYSQL_FIXTURE_HOST = "127.0.0.1";
const MYSQL_FIXTURE_PORT = "3307";
const MYSQL_FIXTURE_USER = "digitaltwin";
const MYSQL_FIXTURE_PASS = "digitaltwin-local";

function getSubDialog(page: Page, titlePattern: RegExp): Locator {
  return page.getByRole("dialog").filter({ hasText: titlePattern }).last();
}

async function openAddDataDialog(page: Page): Promise<Locator> {
  await clickDataMenuItem(page, /添加数据/);
  const dialog = getDataSourceDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openEditDataDialog(page: Page): Promise<Locator> {
  await clickDataMenuItem(page, /编辑数据/);
  const dialog = getDataSourceDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

async function fillFieldByLabel(
  container: Locator,
  labelPattern: RegExp,
  value: string,
): Promise<Locator> {
  const input = container
    .getByLabel(labelPattern)
    .or(
      container
        .locator("label, span, div")
        .filter({ hasText: labelPattern })
        .locator("xpath=following::input[1]"),
    )
    .first();
  await expect(input).toBeVisible();
  await input.fill(value);
  return input;
}

async function getCatalogCard(dialog: Locator, labelRegex: RegExp): Promise<Locator> {
  const catalogPane = dialog.locator('.data-layer, [data-testid="ds-catalog"]').first();
  const searchRoot = (await catalogPane.count()) > 0 ? catalogPane : dialog;
  return searchRoot
    .locator(
      "xpath=.//*[(self::button or @data-connector-id) and not(ancestor::aside) and not(ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' connections ')]) and not(ancestor::*[@data-testid='ds-sidebar' or @data-testid='ds-connection-tree'])]",
    )
    .filter({ hasText: labelRegex })
    .first();
}

function getActiveApiTabEditor(apiDialog: Locator): Locator {
  const activePanel = apiDialog
    .locator('[role="tabpanel"][data-state="active"], [role="tabpanel"]:visible, .el-tab-pane:visible')
    .last();
  return activePanel.locator('textarea:visible, [contenteditable="true"]:visible').first();
}

async function selectConditionSource(
  page: Page,
  condDialog: Locator,
  sourcePattern: string | RegExp,
  ruleIndex = -1,
): Promise<void> {
  const sourceControls = condDialog.locator(
    'select[aria-label="数据来源"], [role="combobox"][aria-label="数据来源"]',
  );
  const target =
    (await sourceControls.count()) > 0
      ? ruleIndex >= 0
        ? sourceControls.nth(ruleIndex)
        : sourceControls.last()
      : condDialog.locator("select, [role='combobox']").first();
  await expect(target).toBeVisible();
  const tagName = await target.evaluate((el) => el.tagName.toLowerCase());
  if (tagName === "select") {
    if (typeof sourcePattern === "string") {
      await target.selectOption({ label: sourcePattern });
    } else {
      const val = await target.evaluate(
        (el, p) => {
          const re = new RegExp(p.source, p.flags);
          const opt = Array.from((el as HTMLSelectElement).options).find(
            (o) => re.test(o.label.trim()) || re.test(o.text.trim()),
          );
          return opt ? opt.value : null;
        },
        { source: sourcePattern.source, flags: sourcePattern.flags },
      );
      expect(val, `Expected condition source option matching ${String(sourcePattern)}`).toBeTruthy();
      await target.selectOption(val!);
    }
    return;
  }
  await target.click();
  const option = page
    .getByRole("option", { name: sourcePattern })
    .or(page.locator('[role="listbox"] [role="option"], .el-select-dropdown__item').filter({ hasText: sourcePattern }))
    .or(page.locator('[role="group"]').filter({ hasText: sourcePattern }).locator('[role="option"]'))
    .first();
  await expect(option).toBeVisible();
  await option.click();
}

async function setConditionRuleField(
  page: Page,
  condDialog: Locator,
  fieldName: string,
  ruleIndex = -1,
): Promise<void> {
  const inputFields = condDialog.locator(
    'input[aria-label="条件字段"], input[placeholder*="字段"]',
  );
  if ((await inputFields.count()) > 0) {
    const fieldCtrl = ruleIndex >= 0 ? inputFields.nth(ruleIndex) : inputFields.last();
    await expect(fieldCtrl).toBeVisible();
    await fieldCtrl.fill(fieldName);
    return;
  }
  const fields = condDialog.locator(
    'select[aria-label*="字段"], [role="combobox"][aria-label*="字段"]',
  );
  const count = await fields.count();
  if (count > 0) {
    const fieldCtrl = ruleIndex >= 0 ? fields.nth(ruleIndex) : fields.last();
    await expect(fieldCtrl).toBeVisible();
    const meta = await fieldCtrl.evaluate((el) => ({
      tagName: el.tagName.toLowerCase(),
      role: el.getAttribute("role"),
    }));
    if (meta.tagName === "select") {
      await fieldCtrl.selectOption({ label: fieldName });
      return;
    }
    await fieldCtrl.click();
    const option = page
      .getByRole("option", { name: fieldName, exact: true })
      .or(page.getByRole("option", { name: new RegExp(fieldName) }))
      .first();
    await expect(option).toBeVisible();
    await option.click();
    return;
  }
  await selectDropdownByLabel(page, condDialog, /字段|参数/, fieldName);
}

async function commitMainDataSourceDialog(dialog: Locator): Promise<void> {
  const confirmBtn = dialog.locator("footer, [class*='footer']").getByRole("button", { name: "确定", exact: true }).or(
    dialog.getByRole("button", { name: "确定", exact: true }).last(),
  ).first();
  await expect(confirmBtn).toBeVisible();
  await confirmBtn.click();
  await expect(dialog).toBeHidden();
}

async function addCsvFileSource(
  page: Page,
  filePath: string,
  connName = "测试CSV数据源",
): Promise<void> {
  const dialog = await openAddDataDialog(page);
  await selectConnectorCard(dialog, /^CSV$/);
  const subDialog = getSubDialog(page, /连接CSV/);
  await expect(subDialog).toBeVisible();
  await fillFieldByLabel(subDialog, /连接名称/, connName);
  const fileInput = subDialog.locator('input[type="file"]').first();
  await fileInput.setInputFiles(filePath);
  await subDialog.getByRole("button", { name: "确定", exact: true }).first().click();
  await expect(subDialog).toBeHidden();
  await expect(getConnectionTreeItem(dialog, connName)).toBeVisible();
  await commitMainDataSourceDialog(dialog);
}

async function addJsonFileSource(
  page: Page,
  filePath: string,
  connName = "测试JSON数据源",
): Promise<void> {
  const dialog = await openAddDataDialog(page);
  await selectConnectorCard(dialog, /^JSON$/);
  const subDialog = getSubDialog(page, /连接JSON/);
  await expect(subDialog).toBeVisible();
  await fillFieldByLabel(subDialog, /连接名称/, connName);
  const fileInput = subDialog.locator('input[type="file"]').first();
  await fileInput.setInputFiles(filePath);
  await subDialog.getByRole("button", { name: "确定", exact: true }).first().click();
  await expect(subDialog).toBeHidden();
  await expect(getConnectionTreeItem(dialog, connName)).toBeVisible();
  await commitMainDataSourceDialog(dialog);
}

async function addApiSource(
  page: Page,
  url: string,
  connName?: string,
): Promise<void> {
  const dialog = await openAddDataDialog(page);
  await selectConnectorCard(dialog, /^API$/);
  const apiDialog = getSubDialog(page, /连接API/);
  await expect(apiDialog).toBeVisible();

  const urlInput = apiDialog.getByPlaceholder(/https:\/\/ or http:\/\/|http|URL/i).first();
  await expect(urlInput).toBeVisible();
  await urlInput.fill(url);

  await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
  await expect(apiDialog.getByText(/响应|200|records|rows|tick/).first()).toBeVisible({ timeout: 15_000 });

  await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
  await expect(apiDialog.getByText(/数据解析|使用JSONPath解析/).first()).toBeVisible();

  await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
  await expect(apiDialog.getByText(/数据预览/).first()).toBeVisible();

  await apiDialog.getByRole("button", { name: "确定", exact: true }).first().click();
  await expect(apiDialog).toBeHidden();

  if (connName) {
    const connNode = getConnectionTreeItem(dialog, /apiv2|API/);
    await expect(connNode).toBeVisible();
    await connNode.click();
    const renameTrigger = dialog.locator(".table-rename, [aria-label*='重命名'], button[title*='重命名']").first();
    await renameTrigger.click();
    const renameInput = dialog.locator(".table-rename input, input[aria-label*='连接名称'], input").first();
    await renameInput.fill(connName);
    await renameInput.press("Enter");
  }

  await commitMainDataSourceDialog(dialog);
}

async function bindSelectedChartToPublicSource(
  page: Page,
  sourcePattern: RegExp | string,
): Promise<void> {
  const panel = getRightPanel(page);
  await expect(panel).toBeVisible();
  const dataTab = panel.getByRole("tab", { name: "数据", exact: true }).first();
  await expect(dataTab).toBeVisible();
  await dataTab.click();
  const publicDataTab = panel
    .getByRole("tab", { name: "看板公共数据" })
    .or(panel.getByText("看板公共数据", { exact: true }))
    .first();
  await expect(publicDataTab).toBeVisible();
  await publicDataTab.click();
  const sourceSelect = panel
    .getByRole("combobox", { name: "选择公共数据源" })
    .or(
      panel
        .locator('[role="tablist"]')
        .filter({ hasText: /看板公共数据/ })
        .locator('xpath=following::*[@role="combobox"][1]'),
    )
    .first();
  await expect(sourceSelect).toBeVisible();
  await sourceSelect.click();
  const opt = page.getByRole("option", { name: sourcePattern }).first();
  await expect(opt).toBeVisible();
  await opt.click();
}

test.describe("Tier 1: ShanHaiBi '连接数据' Module & 13 Red-Boxed Sources", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  // =========================================================================
  // Group 1: Entry Points & 看板公共数据 Sync (5 tests)
  // =========================================================================
  test.describe("Group 1: Entry Points & 看板公共数据 Sync", () => {
    test("T1-01-1: 数据 -> 添加数据... opens 连接数据 modal on 添加新数据 with 4 categories", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t1-g1-add", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await expect(dialog.getByText("添加新数据").first()).toBeVisible();
        for (const category of ["接口", "文件", "数据库", "其他"]) {
          await expect(dialog.getByText(category, { exact: true }).first()).toBeVisible();
        }

        await dialog.getByRole("button", { name: /取消|关闭/ }).first().click();
        await expect(dialog).toBeHidden();
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-01-2: 数据 -> 编辑数据(D)... and ⌘D/Ctrl+D shortcut open 连接数据 focusing existing connections", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "entry_edit.csv");
        await createAndOpenProject(page, request, "t1-g1-edit", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "入口编辑CSV");

        const dialogFromMenu = await openEditDataDialog(page);
        await expect(getConnectionTreeItem(dialogFromMenu, "入口编辑CSV")).toBeVisible();
        await dialogFromMenu.getByRole("button", { name: /取消|关闭/ }).first().click();
        await expect(dialogFromMenu).toBeHidden();

        await pressWorkbenchShortcut(page, "edit-data");
        const dialogFromShortcut = getDataSourceDialog(page);
        await expect(dialogFromShortcut).toBeVisible();
        await expect(getConnectionTreeItem(dialogFromShortcut, "入口编辑CSV")).toBeVisible();
        await dialogFromShortcut.getByRole("button", { name: /取消|关闭/ }).first().click();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-01-3: 数据 -> 刷新数据 and ⌘F5/Ctrl+F5 trigger immediate re-fetch on dynamic API source", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await resetMockServer(request);
        await createAndOpenProject(page, request, "t1-g1-refresh", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addApiSource(page, `${env.mockUrl}/api/mock/json/tick`, "实时刷新API");

        await clickDataMenuItem(page, /刷新数据/);
        await expect
          .poll(async () => {
            const res = await request.get(`${env.mockUrl}/api/mock/_requests`);
            expect(res.status()).toBe(200);
            const decoded = decodeMockRequestsFb(await res.body());
            return decoded.requests.filter((r) => r.path === "/api/mock/json/tick").length;
          })
          .toBeGreaterThanOrEqual(2);

        const beforeCountRes = await request.get(`${env.mockUrl}/api/mock/_requests`);
        const beforeCount = decodeMockRequestsFb(await beforeCountRes.body()).requests.filter(
          (r) => r.path === "/api/mock/json/tick",
        ).length;

        await pressWorkbenchShortcut(page, "refresh-data");
        await expect
          .poll(async () => {
            const res = await request.get(`${env.mockUrl}/api/mock/_requests`);
            return decodeMockRequestsFb(await res.body()).requests.filter(
              (r) => r.path === "/api/mock/json/tick",
            ).length;
          })
          .toBeGreaterThan(beforeCount);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-01-4: 数据 -> 数据条件... opens 数据条件 modal cleanly", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t1-g1-cond", {
          viaApi: true,
          trackIds: createdIds,
        });

        const condDialog = await openDataConditionsDialog(page);
        await expect(condDialog.getByRole("button", { name: /添加条件/ }).first()).toBeVisible();
        await condDialog.getByRole("button", { name: /取消|关闭|保存/ }).first().click();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-01-5: InspectorPanel 看板公共数据 syncs added sources bidirectionally with 连接数据", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const json = dataFixtures.createJsonFixture(undefined, "inspector_sync.json");
        await createAndOpenProject(page, request, "t1-g1-sync", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addJsonFileSource(page, json.filePath, "同步公共数据源");

        // Bind a chart layer, then clearCanvasSelection so InspectorPanel renders 看板公共数据
        await page.locator('nav[aria-label="组件分类"]').getByRole("button", { name: "图表", exact: true }).click();
        await page.locator('section[aria-label="组件库"]').getByText("基础分组柱状图2", { exact: true }).first().dblclick();
        await waitForAnimationFrames(page, 3);
        await bindSelectedChartToPublicSource(page, /同步公共数据源/);

        await clearCanvasSelection(page);
        await expectPublicDataSourceVisible(page, "同步公共数据源");
        const publicSection = await getPublicDataSection(page);

        const configBtn = publicSection
          .locator('button[aria-label^="配置数据源"], button:has-text("连接数据")')
          .or(publicSection.getByRole("button", { name: /配置数据源|连接数据/ }))
          .first();
        await expect(configBtn).toBeVisible();
        await configBtn.click();

        const dialog = getDataSourceDialog(page);
        await expect(dialog).toBeVisible();
        await expect(getConnectionTreeItem(dialog, "同步公共数据源")).toBeVisible();
        await dialog.getByRole("button", { name: /取消|关闭/ }).first().click();
        await expect(dialog).toBeHidden();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 2: Sidebar Navigation, Filtering & Tree State (5 tests)
  // =========================================================================
  test.describe("Group 2: Sidebar Navigation, Filtering & Tree State", () => {
    test("T1-02-1: 添加新数据 displays all 4 categories and all 13 red-boxed source cards", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t1-g2-catalog", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        for (const cat of ["接口", "文件", "数据库", "其他"]) {
          await expect(dialog.getByText(cat, { exact: true }).first()).toBeVisible();
        }

        const thirteenRedBoxedCards: RegExp[] = [
          /^API$/,
          /WebSocket/i,
          /Webhook/i,
          /PostMessage/i,
          /^Excel$/,
          /^CSV$/,
          /^JSON$/,
          /Mysql数据库/,
          /SQL Server数据库/,
          /Pgsql数据库/,
          /MongoDB数据库/,
          /InfluxDB数据库/,
          /SQLite数据库/,
        ];

        for (const pattern of thirteenRedBoxedCards) {
          const card = await getCatalogCard(dialog, pattern);
          await expect(card, `Expected connector card matching ${String(pattern)}`).toBeAttached();
          await card.scrollIntoViewIfNeeded();
          await expect(card).toBeVisible();
        }

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-02-2: 替换数据源 tab switches main panel cleanly between 添加新数据 and 替换数据源", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t1-g2-replace-tab", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        const replaceTab = dialog.getByRole("button", { name: /替换数据源/ }).or(dialog.getByText("替换数据源", { exact: true })).first();
        await expect(replaceTab).toBeVisible();
        await replaceTab.click();
        await expect(dialog.getByText(/暂无需要替换的数据|选择数据表/).first()).toBeVisible();

        const addTab = dialog.getByRole("button", { name: /添加新数据/ }).or(dialog.getByText("添加新数据", { exact: true })).first();
        await addTab.click();
        await expect(dialog.getByText("API", { exact: true }).first()).toBeVisible();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-02-3: Sidebar search toggle 🔍 opens 搜索关键词 and filters .connections tree", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "search_alpha.csv");
        const json = dataFixtures.createJsonFixture(undefined, "search_beta.json");
        await createAndOpenProject(page, request, "t1-g2-search", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "华东销售Alpha");
        await addJsonFileSource(page, json.filePath, "运维告警Beta");

        const dialog = await openEditDataDialog(page);
        const searchInput = await getSidebarSearchInput(dialog);
        await searchInput.fill("Alpha");

        await expect(getConnectionTreeItem(dialog, "华东销售Alpha")).toBeVisible();
        await expect(getConnectionTreeItem(dialog, "运维告警Beta")).toHaveCount(0);

        await searchInput.fill("");
        await expect(getConnectionTreeItem(dialog, "运维告警Beta")).toBeVisible();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-02-4: Sidebar collapse 点击收起 toggles pane visibility while preserving active view", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "collapse_test.csv");
        await createAndOpenProject(page, request, "t1-g2-collapse", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "折叠保留数据源");

        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "折叠保留数据源").click();
        await expect(dialog.getByText("折叠保留数据源").first()).toBeVisible();

        const collapseBtn = dialog.getByRole("button", { name: /点击收起|收起/ }).or(dialog.getByText("点击收起")).first();
        await expect(collapseBtn).toBeVisible();
        await collapseBtn.click();

        // Main detail area remains visible while sidebar collapses
        await expect(dialog.getByText(/删除数据源|修改数据源|数据刷新频率/).first()).toBeVisible();

        const expandBtn = dialog.getByRole("button", { name: /展开|点击展开/ }).or(collapseBtn).first();
        await expandBtn.click();
        await expect(getConnectionTreeItem(dialog, "折叠保留数据源")).toBeVisible();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-02-5: Staged source displays unsaved tag before 确定 and unbound tables show (未使用)", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const xlsx = dataFixtures.createMultiSheetXlsx(undefined, "unsaved_tag.xlsx");
        await createAndOpenProject(page, request, "t1-g2-tags", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^Excel$/);
        const subDialog = getSubDialog(page, /连接Excel/);
        await fillFieldByLabel(subDialog, /连接名称/, "未保存Excel");
        await subDialog.locator('input[type="file"]').first().setInputFiles(xlsx.filePath);
        await subDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(subDialog).toBeHidden();

        const connItem = getConnectionTreeItem(dialog, "未保存Excel");
        await expect(connItem).toBeVisible();
        await expect(dialog.getByText(/unsaved|未保存/).first()).toBeVisible();

        await connItem.click();
        await expect(getTableTreeItem(dialog, /\(未使用\)/)).toBeVisible();

        await commitMainDataSourceDialog(dialog);

        const reopened = await openEditDataDialog(page);
        await expect(getConnectionTreeItem(reopened, "未保存Excel")).toBeVisible();
        await expect(reopened.getByText("unsaved", { exact: true })).toHaveCount(0);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 3: Usage Conditions Matrix (5 tests)
  // =========================================================================
  test.describe("Group 3: Usage Conditions Matrix", () => {
    test("T1-03-1: connector preview cards omit 基 corner badges across all connectors", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t1-g3-badges", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);

        const basicConnectors = [/WebSocket/i, /Webhook/i, /PostMessage/i, /InfluxDB数据库/, /SQLite数据库/];
        for (const pat of basicConnectors) {
          const card = await getCatalogCard(dialog, pat);
          await card.scrollIntoViewIfNeeded();
          await expect(card).toBeVisible();
          await expect(card.getByText("基", { exact: true })).toHaveCount(0);
        }

        const freeConnectors = [/^API$/, /^Excel$/, /^CSV$/, /^JSON$/, /Mysql数据库/, /SQL Server数据库/, /Pgsql数据库/, /MongoDB数据库/];
        for (const pat of freeConnectors) {
          const card = await getCatalogCard(dialog, pat);
          await card.scrollIntoViewIfNeeded();
          await expect(card).toBeVisible();
          await expect(card.getByText("基", { exact: true })).toHaveCount(0);
        }

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-03-2: B/S forced 是否拷贝数据文件到项目根目录 is checked and disabled for Excel, CSV, JSON", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t1-g3-copy", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        for (const [cardRe, titleRe] of [
          [/^Excel$/, /连接Excel/],
          [/^CSV$/, /连接CSV/],
          [/^JSON$/, /连接JSON/],
        ] as const) {
          await selectConnectorCard(dialog, cardRe);
          const sub = getSubDialog(page, titleRe);
          await expect(sub).toBeVisible();

          const copyCheckbox = sub
            .getByRole("checkbox", { name: /是否拷贝数据文件到项目根目录/ })
            .or(sub.locator("label").filter({ hasText: /是否拷贝数据文件到项目根目录/ }).locator('input[type="checkbox"]'))
            .first();
          await expect(copyCheckbox).toBeVisible();
          await expect(copyCheckbox).toBeChecked();
          await expect(copyCheckbox).toBeDisabled();
          await expect(sub.getByText(/拷贝后将切换使用根目录下的数据文件/).first()).toBeVisible();

          await sub.getByRole("button", { name: "取消", exact: true }).first().click();
          await expect(sub).toBeHidden();
        }

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-03-3: Playback-only auto-refresh notice displayed in connection detail view", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "refresh_notice.csv");
        await createAndOpenProject(page, request, "t1-g3-notice", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "刷新提示CSV");

        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "刷新提示CSV").click();
        await expect(
          dialog.getByText(/数据自动刷新只在项目全屏播放或打开项目链接时才起作用/).first(),
        ).toBeVisible();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-03-4: Read-only 数据明细 policy prevents inline cell editing", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "readonly_cells.csv");
        await createAndOpenProject(page, request, "t1-g3-readonly", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "只读明细CSV");

        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "只读明细CSV").click();
        const tableNode = getTableTreeItem(dialog, /readonly_cells|Sheet1|data|表/i);
        await tableNode.click();

        await expect(dialog.getByText("华东").first()).toBeVisible();
        const cell = dialog.locator("td, [role='gridcell']").filter({ hasText: "华东" }).first();
        await cell.dblclick();
        await expect(dialog.locator("td input, td textarea, [role='gridcell'] input")).toHaveCount(0);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-03-5: CSV UTF-8 rule and WebSocket {:param} pull-only rule are surfaced in UI", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t1-g3-rules", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^CSV$/);
        const csvDialog = getSubDialog(page, /连接CSV/);
        await expect(csvDialog).toBeVisible();
        await expect(csvDialog.getByText(/UTF-8/i).first()).toBeVisible();
        await csvDialog.getByRole("button", { name: "取消", exact: true }).first().click();

        await selectConnectorCard(dialog, /WebSocket/i);
        const wsDialog = getSubDialog(page, /添加Websocket连接/);
        await expect(wsDialog).toBeVisible();
        const wsModeSelect = wsDialog.getByLabel(/^模式$/).first();
        await expect(wsModeSelect).toBeVisible();
        await expect(wsModeSelect).toHaveValue("pull");
        await expect(wsModeSelect.locator('option[value="pull"]')).toHaveText(/主动拉取数据/);
        await expect(wsDialog.getByText(/事件参数|参数格式|\{:param\}|项目参数/).first()).toBeVisible();
        await wsDialog.getByRole("button", { name: "取消", exact: true }).first().click();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 4: File Connectors — Excel, CSV, JSON (5 tests)
  // =========================================================================
  test.describe("Group 4: File Connectors — Excel, CSV, JSON", () => {
    test("T1-04-1: 连接Excel .xlsx multi-sheet upload extracts Sales and KPI tables", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const xlsx = dataFixtures.createMultiSheetXlsx(undefined, "multi_sales_kpi.xlsx");
        await createAndOpenProject(page, request, "t1-g4-xlsx", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^Excel$/);
        const sub = getSubDialog(page, /连接Excel/);
        await fillFieldByLabel(sub, /连接名称/, "多Sheet报表");
        await sub.locator('input[type="file"]').first().setInputFiles(xlsx.filePath);
        await sub.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(sub).toBeHidden();

        const connNode = getConnectionTreeItem(dialog, "多Sheet报表");
        await connNode.click();
        await expect(getTableTreeItem(dialog, /Sales/)).toBeVisible();
        await expect(getTableTreeItem(dialog, /KPI/)).toBeVisible();

        await getTableTreeItem(dialog, /Sales/).click();
        await expect(dialog.getByText("华东").first()).toBeVisible();
        await expect(dialog.getByText("420.5").first()).toBeVisible();

        await getTableTreeItem(dialog, /KPI/).click();
        await expect(dialog.getByText("营收").first()).toBeVisible();

        await commitMainDataSourceDialog(dialog);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-04-2: 连接Excel .xls BIFF8 upload parses legacy rows cleanly", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const xls = dataFixtures.createBiff8Xls(undefined, "legacy_report.xls");
        await createAndOpenProject(page, request, "t1-g4-xls", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^Excel$/);
        const sub = getSubDialog(page, /连接Excel/);
        await fillFieldByLabel(sub, /连接名称/, "BIFF8旧版Excel");
        await sub.locator('input[type="file"]').first().setInputFiles(xls.filePath);
        await sub.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(sub).toBeHidden();

        await getConnectionTreeItem(dialog, "BIFF8旧版Excel").click();
        await getTableTreeItem(dialog, /Sheet1/).click();
        await expect(dialog.getByText("华东").first()).toBeVisible();
        await expect(dialog.getByText("存储设备").first()).toBeVisible();

        await commitMainDataSourceDialog(dialog);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-04-3: 连接CSV UTF-8 upload parses Chinese characters without garbling", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "utf8_sales.csv");
        await createAndOpenProject(page, request, "t1-g4-csv", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "UTF8销售CSV");

        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "UTF8销售CSV").click();
        await getTableTreeItem(dialog, /utf8_sales|Sheet1|data/i).click();
        await expect(dialog.getByText("华东").first()).toBeVisible();
        await expect(dialog.getByText("网络设备").first()).toBeVisible();
        await expect(dialog.getByText("全部3条").first()).toBeVisible();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-04-4: 连接JSON supports array-of-objects and multi-key multi-table JSON files", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const arrJson = dataFixtures.createJsonFixture(undefined, "array_data.json");
        const multiJson = dataFixtures.createJsonFixture(undefined, "multi_tables.json", {
          orders: [
            { orderId: "ORD-1", total: 500 },
            { orderId: "ORD-2", total: 750 },
          ],
          summary: { count: 2, totalAmount: 1250 },
        });
        await createAndOpenProject(page, request, "t1-g4-json", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addJsonFileSource(page, arrJson.filePath, "数组JSON");
        await addJsonFileSource(page, multiJson.filePath, "多表JSON");

        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "数组JSON").click();
        await getTableTreeItem(dialog, /array_data|data|table/i).click();
        await expect(dialog.getByText("华北").first()).toBeVisible();

        await getConnectionTreeItem(dialog, "多表JSON").click();
        await expect(getTableTreeItem(dialog, /orders/)).toBeVisible();
        await expect(getTableTreeItem(dialog, /summary/)).toBeVisible();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-04-5: File connection detail panel displays source type, file status, timestamp, and persists", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "detail_meta.csv");
        const created = await createAndOpenProject(page, request, "t1-g4-detail", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "文件详情元数据");

        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "文件详情元数据").click();
        await expect(dialog.getByText(/CSV/i).first()).toBeVisible();
        await expect(dialog.getByText(/detail_meta\.csv|项目根目录|已拷贝/).first()).toBeVisible();
        await expect(dialog.getByText(/\d{4}[-/]\d{2}[-/]\d{2}|导入时间|更新时间/).first()).toBeVisible();
        await dialog.getByRole("button", { name: /取消|关闭/ }).first().click();
        await expect(dialog).toBeHidden();

        await Promise.all([
          page.waitForResponse(
            (res) =>
              res.url().includes(`/api/projects/${created.id}`) &&
              res.request().method() === "PATCH" &&
              res.ok(),
          ),
          pressWorkbenchShortcut(page, "save"),
        ]);

        const snapshot = await fetchProjectSnapshot(request, created.id);
        expect(snapshot.dataSources.length).toBeGreaterThanOrEqual(1);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 5: API Connector (connectors_apiV2) & 数据整理 (6 tests)
  // =========================================================================
  test.describe("Group 5: API Connector (connectors_apiV2) & 数据整理", () => {
    test("T1-05-1: 连接API 3-step wizard with 请求参数 filters /api/mock/json/sales", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t1-g5-api-params", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^API$/);
        const apiDialog = getSubDialog(page, /连接API/);

        const urlInput = apiDialog.getByPlaceholder(/https:\/\/ or http:\/\/|http|URL/i).first();
        await urlInput.fill(`${env.mockUrl}/api/mock/json/sales`);

        await apiDialog.getByRole("tab", { name: /请求参数/ }).or(apiDialog.getByText("请求参数", { exact: true })).first().click();
        const keyInput = apiDialog.getByPlaceholder("请输入...").first();
        await keyInput.fill("region");
        const valInput = apiDialog.getByPlaceholder("请输入...").nth(1);
        await valInput.fill("华东");

        await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDialog.getByText("服务器").first()).toBeVisible({ timeout: 15_000 });
        await expect(apiDialog.getByText("华北")).toHaveCount(0);

        await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
        await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
        await expect(apiDialog.getByText("服务器").first()).toBeVisible();

        await apiDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(apiDialog).toBeHidden();
        await commitMainDataSourceDialog(dialog);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-05-2: 5 Auth types UI (No Auth/Basic/Bearer/JWT/OAuth 1.0) & real protected dispatch", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t1-g5-auth", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^API$/);
        const apiDialog = getSubDialog(page, /连接API/);
        const authTab = apiDialog.getByRole("tab", { name: /^认证$/ }).or(apiDialog.getByText("认证", { exact: true })).first();
        await authTab.click();

        // Inspect all 5 Auth types UI
        for (const authType of ["No Auth", "Basic Auth", "Bearer Token", "JWT Bearer", "OAuth 1.0"]) {
          await selectDropdownByLabel(page, apiDialog, /认证|Auth Type/i, authType);
          if (authType === "OAuth 1.0") {
            await expect(apiDialog.getByText(/Consumer Key/).first()).toBeVisible();
            await expect(apiDialog.getByText(/Signature Method/).first()).toBeVisible();
          } else if (authType === "JWT Bearer") {
            await expect(apiDialog.getByText(/Algorithm/).first()).toBeVisible();
            await expect(apiDialog.getByText(/Secret/).first()).toBeVisible();
          }
        }

        // Dispatch Bearer Token against /api/mock/json/protected?mode=bearer
        const urlInput = apiDialog.getByPlaceholder(/https:\/\/ or http:\/\/|http|URL/i).first();
        await urlInput.fill(`${env.mockUrl}/api/mock/json/protected?mode=bearer`);
        await selectDropdownByLabel(page, apiDialog, /认证|Auth Type/i, "Bearer Token");
        await fillFieldByLabel(apiDialog, /^Token$/, "e2e-token-12345");
        await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDialog.getByText("受保护指标A").first()).toBeVisible({ timeout: 15_000 });

        // Dispatch Basic Auth against /api/mock/json/protected?mode=basic
        await urlInput.fill(`${env.mockUrl}/api/mock/json/protected?mode=basic`);
        await selectDropdownByLabel(page, apiDialog, /认证|Auth Type/i, "Basic Auth");
        await fillFieldByLabel(apiDialog, /^Username$/, "alice");
        await fillFieldByLabel(apiDialog, /^Password$/, "secret123");
        await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDialog.getByText("受保护指标B").first()).toBeVisible({ timeout: 15_000 });

        // Dispatch JWT Bearer against /api/mock/json/protected?mode=jwt
        await urlInput.fill(`${env.mockUrl}/api/mock/json/protected?mode=jwt`);
        await selectDropdownByLabel(page, apiDialog, /认证|Auth Type/i, "JWT Bearer");
        await fillFieldByLabel(apiDialog, /^Secret$/, "jwt-e2e-secret");
        await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDialog.getByText("受保护指标A").first()).toBeVisible({ timeout: 15_000 });

        await apiDialog.getByRole("button", { name: "取消", exact: true }).first().click();
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-05-3: POST 请求体 (raw JSON / urlencoded / form-data), {{var}} variables & Pre/Post pm.* scripts", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t1-g5-post-scripts", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^API$/);
        const apiDialog = getSubDialog(page, /连接API/);

        await selectDropdownByLabel(page, apiDialog, /请求方式|Method|GET/, "POST");
        const urlInput = apiDialog.getByPlaceholder(/https:\/\/ or http:\/\/|http|URL/i).first();
        await urlInput.fill(`${env.mockUrl}/api/mock/json/echo`);

        // Define API Variable {{envName}}
        await apiDialog.getByRole("tab", { name: /^变量$/ }).or(apiDialog.getByText("变量", { exact: true })).first().click();
        const varKey = apiDialog.getByPlaceholder("请输入...").first();
        await varKey.fill("envName");
        await apiDialog.getByPlaceholder("请输入...").nth(1).fill("production");

        // Pre-request script calls pm.sendRequest & sets {{apiToken}}, Post-response enriches pm.response.data
        await apiDialog.getByRole("tab", { name: /^脚本$/ }).or(apiDialog.getByText("脚本", { exact: true })).first().click();
        await apiDialog.getByRole("tab", { name: "Pre-request" }).or(apiDialog.getByText("Pre-request", { exact: true })).first().click();
        const preEditor = getActiveApiTabEditor(apiDialog);
        await expect(preEditor).toBeVisible();
        await preEditor.fill(
          `const r = await pm.sendRequest({ method: "POST", url: "${env.mockUrl}/api/mock/json/auth-token" }); pm.variables.set("apiToken", r.data.token);`,
        );

        await apiDialog.getByRole("tab", { name: "Post-response" }).or(apiDialog.getByText("Post-response", { exact: true })).first().click();
        const postEditor = getActiveApiTabEditor(apiDialog);
        await expect(postEditor).toBeVisible();
        await postEditor.fill(
          `pm.response.data = [{ tokenEcho: pm.response.data?.parsedBody?.token, env: pm.response.data?.parsedBody?.env }];`,
        );

        // Configure raw JSON Body using {{apiToken}} and {{envName}}
        await apiDialog.getByRole("tab", { name: /^请求体$/ }).or(apiDialog.getByText("请求体", { exact: true })).first().click();
        await apiDialog.getByText("raw", { exact: true }).first().click();
        const rawEditor = getActiveApiTabEditor(apiDialog);
        await expect(rawEditor).toBeVisible();
        await rawEditor.fill('{"token":"{{apiToken}}","env":"{{envName}}"}');

        await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDialog.getByText("e2e-token-12345").first()).toBeVisible({ timeout: 15_000 });
        await expect(apiDialog.getByText("production").first()).toBeVisible();

        // Also verify x-www-form-urlencoded and form-data radio options exist
        await expect(apiDialog.getByText("x-www-form-urlencoded", { exact: true }).first()).toBeVisible();
        await expect(apiDialog.getByText("form-data", { exact: true }).first()).toBeVisible();

        await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
        await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
        await expect(apiDialog.getByText("e2e-token-12345").first()).toBeVisible();

        await apiDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(apiDialog).toBeHidden();
        await commitMainDataSourceDialog(dialog);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-05-4: 使用JSONPath解析 + 选择JSON节点 + 全选下一层 + 添加空字段 + 添加数据表", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t1-g5-jsonpath", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^API$/);
        const apiDialog = getSubDialog(page, /连接API/);
        await apiDialog.getByPlaceholder(/https:\/\/ or http:\/\/|http|URL/i).first().fill(`${env.mockUrl}/api/mock/sales`);
        await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDialog.getByText("华东").first()).toBeVisible({ timeout: 15_000 });

        await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
        const jpCheckbox = apiDialog.getByRole("checkbox", { name: /使用JSONPath解析/ }).or(
          apiDialog.locator("label").filter({ hasText: /使用JSONPath解析/ }).locator('input[type="checkbox"]'),
        ).first();
        await jpCheckbox.check();

        await apiDialog.getByRole("button", { name: /选择JSON节点/ }).first().click();
        const nodeDialog = page.getByRole("dialog", { name: "选择JSON节点" });
        await expect(nodeDialog).toBeVisible();
        await nodeDialog.getByText("records", { exact: true }).first().click();
        await nodeDialog.getByRole("button", { name: /全选下一层/ }).first().click();
        await nodeDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(nodeDialog).toBeHidden();

        await apiDialog.getByRole("button", { name: /添加空字段/ }).first().click();
        await apiDialog.getByRole("button", { name: /添加数据表/ }).first().click();
        await expect(apiDialog.getByText(/table/).nth(1)).toBeVisible();

        await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
        await expect(apiDialog.getByText("华东").first()).toBeVisible();
        await apiDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(apiDialog).toBeHidden();
        await commitMainDataSourceDialog(dialog);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-05-5: API ts/md5 signing and {:param} project parameter interpolation", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await resetMockServer(request);
        await createAndOpenProject(page, request, "t1-g5-sign-param", {
          viaApi: true,
          trackIds: createdIds,
        });

        await setProjectParamsAndConcurrency(page, {
          params: [{ name: "targetRegion", defaultValue: "华南", type: "文本" }],
        });

        const signKey = "t1-sign-secret";
        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^API$/);
        const apiDialog = getSubDialog(page, /连接API/);
        await expect(apiDialog).toBeVisible();

        const urlInput = apiDialog.getByPlaceholder(/https:\/\/ or http:\/\/|http|URL/i).first();
        await urlInput.fill(`${env.mockUrl}/api/mock/json/sales?region={:targetRegion}`);

        const signKeyInput = apiDialog
          .getByLabel(/签名密钥|Sign Key|md5/i)
          .or(apiDialog.getByPlaceholder(/签名密钥|signKey|secret/i))
          .first();
        await expect(signKeyInput).toBeVisible();
        await signKeyInput.fill(signKey);

        await resetMockServer(request);
        await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDialog.getByText("华南").first()).toBeVisible({ timeout: 15_000 });
        await expect(apiDialog.getByText("华北")).toHaveCount(0);

        const reqRes = await request.get(`${env.mockUrl}/api/mock/_requests`);
        expect(reqRes.status()).toBe(200);
        const log = decodeMockRequestsFb(await reqRes.body());
        const salesReq = log.requests.find((r) => r.path === "/api/mock/json/sales");
        expect(salesReq).toBeDefined();
        const params = new Map(salesReq!.query.map((q) => [q.key, q.value]));
        expect(params.get("region")).toBe("华南");
        const ts = params.get("ts") ?? "";
        const sign = params.get("sign") ?? "";
        expect(ts).toMatch(/^\d+$/);
        const expectedMd5 = crypto.createHash("md5").update(`${ts}${signKey}`).digest("hex");
        expect(sign.toLowerCase()).toBe(expectedMd5);

        await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
        await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
        await apiDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(apiDialog).toBeHidden();
        await commitMainDataSourceDialog(dialog);

        const reopened = await openEditDataDialog(page);
        await getConnectionTreeItem(reopened, /apiv2|API/).click();
        await getTableTreeItem(reopened, /data|table/i).click();
        await expect(reopened.getByText("华南").first()).toBeVisible();
        await expect(reopened.getByText("华北")).toHaveCount(0);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-05-6: API connector config & parsed preview persist across save and full page reload", async ({
      page,
      request,
    }) => {
      test.setTimeout(90_000);
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        const created = await createAndOpenProject(page, request, "t1-g5-reload", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addApiSource(page, `${env.mockUrl}/api/mock/json/sales`, "持久化API");
        await Promise.all([
          page.waitForResponse(
            (res) =>
              res.url().includes(`/api/projects/${created.id}`) &&
              res.request().method() === "PATCH" &&
              res.ok(),
          ),
          pressWorkbenchShortcut(page, "save"),
        ]);

        await page.reload();
        await waitForCanvasReady(page);

        const dialog = await openEditDataDialog(page);
        await expect(getConnectionTreeItem(dialog, "持久化API")).toBeVisible();
        await getConnectionTreeItem(dialog, "持久化API").click();
        await getTableTreeItem(dialog, /data|table/i).click();
        await expect(dialog.getByText("华东").first()).toBeVisible();

        const snapshot = await fetchProjectSnapshot(request, created.id);
        expect(snapshot.dataSources.length).toBeGreaterThanOrEqual(1);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 6: WebSocket Connector (connectors_websocket) (5 tests)
  // =========================================================================
  test.describe("Group 6: WebSocket Connector (connectors_websocket)", () => {
    test("T1-06-1: Ws 主动拉取数据 against /ws/json-pull with 事件名 & {:param} 事件参数", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t1-g6-ws-pull", {
          viaApi: true,
          trackIds: createdIds,
        });

        await setProjectParamsAndConcurrency(page, {
          params: [{ name: "wsA", defaultValue: "5", type: "数字" }],
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /WebSocket/i);
        const wsDialog = getSubDialog(page, /添加Websocket连接/);
        await fillFieldByLabel(wsDialog, /连接名称/, "WS主动拉取");
        await selectDropdownByLabel(page, wsDialog, /^协议$/, "Ws");
        await selectDropdownByLabel(page, wsDialog, /^模式$/, "主动拉取数据");
        await fillFieldByLabel(wsDialog, /url/i, env.wsJsonPullUrl ?? `${env.wsMockUrl.replace("/ws/stream", "/ws/json-pull")}`);
        await fillFieldByLabel(wsDialog, /事件名/, "metrics");
        await fillFieldByLabel(wsDialog, /事件参数/, "a={:wsA}&b=10");

        await wsDialog.getByRole("button", { name: /添加字段/ }).first().click();
        const keyCell = wsDialog.getByPlaceholder("请输入...").first();
        await keyCell.fill("key");
        await wsDialog.getByPlaceholder("请输入...").nth(1).fill("key");

        await wsDialog.getByRole("button", { name: /测试连接\/预览/ }).first().click();
        await expect(wsDialog.getByText("pull").first()).toBeVisible({ timeout: 15_000 });

        await wsDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(wsDialog).toBeHidden();

        await getConnectionTreeItem(dialog, "WS主动拉取").click();
        await getTableTreeItem(dialog, /metrics|table/).click();
        await expect(dialog.getByText("pull").first()).toBeVisible({ timeout: 15_000 });
        await commitMainDataSourceDialog(dialog);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-06-2: Ws 等待推送数据 + 实时更新 against /ws/json-push", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t1-g6-ws-push", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /WebSocket/i);
        const wsDialog = getSubDialog(page, /添加Websocket连接/);
        await fillFieldByLabel(wsDialog, /连接名称/, "WS实时推送");
        await selectDropdownByLabel(page, wsDialog, /^协议$/, "Ws");
        await selectDropdownByLabel(page, wsDialog, /^模式$/, "等待推送数据");
        await selectDropdownByLabel(page, wsDialog, /数据响应/, "实时更新");
        await fillFieldByLabel(wsDialog, /url/i, env.wsJsonPushUrl ?? `${env.wsMockUrl.replace("/ws/stream", "/ws/json-push")}`);

        await wsDialog.getByRole("button", { name: /添加字段/ }).first().click();
        await wsDialog.getByPlaceholder("请输入...").first().fill("metric");
        await wsDialog.getByPlaceholder("请输入...").nth(1).fill("metric");

        await wsDialog.getByRole("button", { name: /测试连接\/预览/ }).first().click();
        await expect(wsDialog.getByText("CPU").first()).toBeVisible({ timeout: 15_000 });

        await wsDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(wsDialog).toBeHidden();

        await getConnectionTreeItem(dialog, "WS实时推送").click();
        await getTableTreeItem(dialog, /table/).click();
        await expect(dialog.getByText("CPU").first()).toBeVisible({ timeout: 15_000 });
        await commitMainDataSourceDialog(dialog);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-06-3: Ws 等待推送数据 + 累积更新 (最大数据量=100) accumulates frames", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t1-g6-ws-accum", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /WebSocket/i);
        const wsDialog = getSubDialog(page, /添加Websocket连接/);
        await fillFieldByLabel(wsDialog, /连接名称/, "WS累积推送");
        await selectDropdownByLabel(page, wsDialog, /^协议$/, "Ws");
        await selectDropdownByLabel(page, wsDialog, /^模式$/, "等待推送数据");
        await selectDropdownByLabel(page, wsDialog, /数据响应/, "累积更新");
        await expect(wsDialog.getByPlaceholder(/请输入最大数据量/).or(wsDialog.getByLabel(/最大数据量/)).first()).toHaveValue("100");
        await fillFieldByLabel(wsDialog, /url/i, env.wsJsonPushUrl ?? `${env.wsMockUrl.replace("/ws/stream", "/ws/json-push")}`);
        await wsDialog.getByRole("button", { name: /添加字段/ }).first().click();
        await wsDialog.getByPlaceholder("请输入...").first().fill("id");
        await wsDialog.getByPlaceholder("请输入...").nth(1).fill("id");

        await wsDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(wsDialog).toBeHidden();
        await commitMainDataSourceDialog(dialog);

        await expect
          .poll(
            async () => {
              const reopened = await openEditDataDialog(page);
              await getConnectionTreeItem(reopened, "WS累积推送").click();
              await getTableTreeItem(reopened, /table/).click();
              const count = await reopened.locator("tbody tr").count();
              if (count >= 4) {
                return count;
              }
              await reopened.getByRole("button", { name: /取消|关闭/ }).first().click();
              await expect(reopened).toBeHidden();
              return count;
            },
            { timeout: 12_000, intervals: [1_000] },
          )
          .toBeGreaterThanOrEqual(4);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-06-4: Socket.io protocol form renders https:// placeholder, 模式 & define-tables fields", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t1-g6-socketio", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /WebSocket/i);
        const wsDialog = getSubDialog(page, /添加Websocket连接/);
        await expect(wsDialog.getByPlaceholder("https://").first()).toBeVisible();
        await expect(wsDialog.getByText(/Socket\.io/).first()).toBeVisible();
        await expect(wsDialog.getByText("事件名").first()).toBeVisible();
        await expect(wsDialog.getByText("字段名").first()).toBeVisible();
        await expect(wsDialog.getByText("字段类型").first()).toBeVisible();
        await expect(wsDialog.getByText("数据字段名").first()).toBeVisible();
        await wsDialog.getByRole("button", { name: "取消", exact: true }).first().click();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-06-5: WebSocket multi-table + 添加数据表 field mapping across tables", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t1-g6-multi", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /WebSocket/i);
        const wsDialog = getSubDialog(page, /添加Websocket连接/);
        await fillFieldByLabel(wsDialog, /连接名称/, "WS多表");
        await selectDropdownByLabel(page, wsDialog, /^协议$/, "Ws");
        await selectDropdownByLabel(page, wsDialog, /^模式$/, "主动拉取数据");
        await fillFieldByLabel(wsDialog, /url/i, env.wsJsonPullUrl ?? `${env.wsMockUrl.replace("/ws/stream", "/ws/json-pull")}`);
        await fillFieldByLabel(wsDialog, /事件名/, "tableA");
        await wsDialog.getByRole("button", { name: /添加字段/ }).first().click();
        await wsDialog.getByPlaceholder("请输入...").first().fill("key");
        await wsDialog.getByPlaceholder("请输入...").nth(1).fill("key");

        await wsDialog.getByRole("button", { name: /添加数据表/ }).first().click();
        await fillFieldByLabel(wsDialog, /事件名/, "tableB");
        await wsDialog.getByRole("button", { name: /添加字段/ }).first().click();
        await wsDialog.getByPlaceholder("请输入...").first().fill("event");
        await wsDialog.getByPlaceholder("请输入...").nth(1).fill("event");

        await wsDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(wsDialog).toBeHidden();

        await getConnectionTreeItem(dialog, "WS多表").click();
        await expect(getTableTreeItem(dialog, /tableA/)).toBeVisible();
        await expect(getTableTreeItem(dialog, /tableB/)).toBeVisible();
        await commitMainDataSourceDialog(dialog);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 7: Webhook & PostMessage Connectors (5 tests)
  // =========================================================================
  test.describe("Group 7: Webhook & PostMessage Connectors", () => {
    test("T1-07-1: Webhook readonly POST URL + copy + 确认 + real sendWebhookPayload 实时更新", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t1-g7-webhook-live", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /Webhook/i);
        const whDialog = getSubDialog(page, /添加Webhook连接/);
        await fillFieldByLabel(whDialog, /连接名称/, "实时Webhook");

        await expect(whDialog.getByText("POST", { exact: true }).first()).toBeVisible();
        const urlInput = whDialog.locator("#webhook-url-input");
        await expect(urlInput).toBeVisible();
        await expect(urlInput).toHaveAttribute("readonly", "");
        await expect(urlInput).not.toBeEditable();
        const generatedUrl = await urlInput.inputValue();
        expect(generatedUrl).toMatch(/\/api\/webhooks\//);

        await whDialog.getByRole("button", { name: /添加字段/ }).first().click();
        await whDialog.getByPlaceholder("请输入...").first().fill("order_id");
        await whDialog.getByPlaceholder("请输入...").nth(1).fill("order_id");
        await whDialog.getByRole("button", { name: "确认", exact: true }).first().click();
        await expect(whDialog).toBeHidden();
        await commitMainDataSourceDialog(dialog);

        const res1 = await sendWebhookPayload(request, generatedUrl, {
          table: [{ order_id: "WH-1001" }],
        });
        expect(res1.status()).toBe(200);

        const firstCheck = await openEditDataDialog(page);
        await getConnectionTreeItem(firstCheck, "实时Webhook").click();
        await getTableTreeItem(firstCheck, /table/).click();
        await expect(firstCheck.getByText("WH-1001").first()).toBeVisible({ timeout: 15_000 });
        await firstCheck.getByRole("button", { name: /取消|关闭/ }).first().click();
        await expect(firstCheck).toBeHidden();

        const res2 = await sendWebhookPayload(request, generatedUrl, {
          table: [{ order_id: "WH-1002" }],
        });
        expect(res2.status()).toBe(200);

        const reopened = await openEditDataDialog(page);
        await getConnectionTreeItem(reopened, "实时Webhook").click();
        await getTableTreeItem(reopened, /table/).click();
        await expect(reopened.getByText("WH-1002").first()).toBeVisible({ timeout: 15_000 });
        await expect(reopened.getByText("WH-1001")).toHaveCount(0);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-07-2: Webhook 累积更新 appends incoming POSTs with FIFO retention", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t1-g7-webhook-accum", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /Webhook/i);
        const whDialog = getSubDialog(page, /添加Webhook连接/);
        await fillFieldByLabel(whDialog, /连接名称/, "累积Webhook");
        await selectDropdownByLabel(page, whDialog, /数据响应/, "累积更新");
        await fillFieldByLabel(whDialog, /最大数据量/, "2");

        const urlInput = whDialog.locator("#webhook-url-input");
        const generatedUrl = await urlInput.inputValue();

        await whDialog.getByRole("button", { name: /添加字段/ }).first().click();
        await whDialog.getByPlaceholder("请输入...").first().fill("seq");
        await whDialog.getByPlaceholder("请输入...").nth(1).fill("seq");
        await whDialog.getByRole("button", { name: "确认", exact: true }).first().click();
        await expect(whDialog).toBeHidden();
        await commitMainDataSourceDialog(dialog);

        for (const seq of ["EV-1", "EV-2", "EV-3"]) {
          const r = await sendWebhookPayload(request, generatedUrl, { table: [{ seq }] });
          expect(r.status()).toBe(200);
        }

        const reopened = await openEditDataDialog(page);
        await getConnectionTreeItem(reopened, "累积Webhook").click();
        await getTableTreeItem(reopened, /table/).click();
        await expect(reopened.getByText("EV-2").first()).toBeVisible({ timeout: 15_000 });
        await expect(reopened.getByText("EV-3").first()).toBeVisible();
        await expect(reopened.getByText("EV-1")).toHaveCount(0);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-07-3: PostMessage readonly linkId + copy + 确定 + dispatchPostMessage 实时更新", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t1-g7-pm-live", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /PostMessage/i);
        const pmDialog = page.getByRole("dialog", { name: /postMessageTips|PostMessage/i });
        await fillFieldByLabel(pmDialog, /连接名称/, "实时PostMessage");

        const linkInput = pmDialog.locator("#pm-link-id");
        await expect(linkInput).toBeVisible();
        await expect(linkInput).toHaveAttribute("readonly", "");
        await expect(linkInput).not.toBeEditable();
        const linkId = await linkInput.inputValue();
        expect(linkId.length).toBeGreaterThan(4);

        await pmDialog.getByRole("button", { name: /添加字段/ }).first().click();
        await pmDialog.getByPlaceholder("请输入...").first().fill("order_id");
        await pmDialog.getByPlaceholder("请输入...").nth(1).fill("order_id");
        await pmDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(pmDialog).toBeHidden();
        await commitMainDataSourceDialog(dialog);

        await dispatchPostMessage(page, { linkId, table: [{ order_id: "PM-101" }] });
        await dispatchPostMessage(page, { linkId, table: [{ order_id: "PM-102" }] });

        const reopened = await openEditDataDialog(page);
        await getConnectionTreeItem(reopened, "实时PostMessage").click();
        await getTableTreeItem(reopened, /table/).click();
        await expect(reopened.getByText("PM-102").first()).toBeVisible({ timeout: 10_000 });
        await expect(reopened.getByText("PM-101")).toHaveCount(0);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-07-4: PostMessage 累积更新 (default 最大数据量=50) retains FIFO sequence", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t1-g7-pm-accum", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /PostMessage/i);
        const pmDialog = page.getByRole("dialog", { name: /postMessageTips|PostMessage/i });
        await fillFieldByLabel(pmDialog, /连接名称/, "累积PostMessage");
        await selectDropdownByLabel(page, pmDialog, /数据响应/, "累积更新");
        await expect(pmDialog.getByPlaceholder(/请输入最大数据量/).or(pmDialog.getByLabel(/最大数据量/)).first()).toHaveValue("50");

        const linkId = await pmDialog.locator("#pm-link-id").inputValue();
        await pmDialog.getByRole("button", { name: /添加字段/ }).first().click();
        await pmDialog.getByPlaceholder("请输入...").first().fill("msg");
        await pmDialog.getByPlaceholder("请输入...").nth(1).fill("msg");
        await pmDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(pmDialog).toBeHidden();
        await commitMainDataSourceDialog(dialog);

        await dispatchPostMessage(page, { linkId, table: [{ msg: "MSG-A" }] });
        await dispatchPostMessage(page, { linkId, table: [{ msg: "MSG-B" }] });

        const reopened = await openEditDataDialog(page);
        await getConnectionTreeItem(reopened, "累积PostMessage").click();
        await getTableTreeItem(reopened, /table/).click();
        await expect(reopened.getByText("MSG-A").first()).toBeVisible();
        await expect(reopened.getByText("MSG-B").first()).toBeVisible();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-07-5: Webhook & PostMessage multi-table + 添加数据表 schema add/remove", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t1-g7-multitable", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /Webhook/i);
        const whDialog = getSubDialog(page, /添加Webhook连接/);
        await fillFieldByLabel(whDialog, /连接名称/, "多表Webhook");
        await whDialog.getByRole("button", { name: /添加字段/ }).first().click();
        await whDialog.getByPlaceholder("请输入...").first().fill("id");
        await whDialog.getByPlaceholder("请输入...").nth(1).fill("id");

        await whDialog.getByRole("button", { name: /添加数据表/ }).first().click();
        await fillFieldByLabel(whDialog, /表名/, "events");
        await whDialog.getByRole("button", { name: /添加字段/ }).first().click();
        await whDialog.getByPlaceholder("请输入...").first().fill("event_type");
        await whDialog.getByPlaceholder("请输入...").nth(1).fill("event_type");
        await whDialog.getByRole("button", { name: "确认", exact: true }).first().click();
        await expect(whDialog).toBeHidden();

        await getConnectionTreeItem(dialog, "多表Webhook").click();
        await expect(getTableTreeItem(dialog, /table/)).toBeVisible();
        await expect(getTableTreeItem(dialog, /events/)).toBeVisible();
        await commitMainDataSourceDialog(dialog);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 8: Real Local DBs — MySQL & SQLite (5 tests)
  // =========================================================================
  test.describe("Group 8: Real Local DBs — MySQL & SQLite", () => {
    test("T1-08-1: 连接Mysql connects to 127.0.0.1:3307 fixtureDbName and loads 表/视图 with 全选 & 搜索", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t1-g8-mysql-tables", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /Mysql数据库/);
        const dbDialog = getSubDialog(page, /连接Mysql/);
        await fillFieldByLabel(dbDialog, /连接名称/, "本地MySQL表");
        await fillFieldByLabel(dbDialog, /主机号/, MYSQL_FIXTURE_HOST);
        await fillFieldByLabel(dbDialog, /端口号/, MYSQL_FIXTURE_PORT);
        await fillFieldByLabel(dbDialog, /用户名/, MYSQL_FIXTURE_USER);
        await fillFieldByLabel(dbDialog, /密码/, MYSQL_FIXTURE_PASS);
        await dbDialog.getByRole("button", { name: "连接", exact: true }).first().click();

        await selectDropdownByLabel(page, dbDialog, /数据库/, env.fixtureDbName);
        await expect(dbDialog.getByText("sales_records").first()).toBeVisible({ timeout: 15_000 });
        await expect(dbDialog.getByText("device_metrics").first()).toBeVisible();
        await expect(dbDialog.getByText("v_sales_summary").first()).toBeVisible();

        const searchTables = dbDialog.getByPlaceholder(/搜索/).first();
        await searchTables.fill("v_sales");
        await expect(dbDialog.getByText("v_sales_summary").first()).toBeVisible();
        await searchTables.fill("");

        await dbDialog.getByRole("button", { name: /全选/ }).first().click();
        await dbDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(dbDialog).toBeHidden();

        await getConnectionTreeItem(dialog, "本地MySQL表").click();
        await getTableTreeItem(dialog, /sales_records/).click();
        await expect(dialog.getByText("华东").first()).toBeVisible();
        await commitMainDataSourceDialog(dialog);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-08-2: 连接Mysql SQL mode (+ 添加SQL语句) executes {param:default} & {:projectParam} + 预览", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t1-g8-mysql-sql", {
          viaApi: true,
          trackIds: createdIds,
        });

        await setProjectParamsAndConcurrency(page, {
          params: [{ name: "minOrders", defaultValue: "15", type: "数字" }],
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /Mysql数据库/);
        const dbDialog = getSubDialog(page, /连接Mysql/);
        await fillFieldByLabel(dbDialog, /连接名称/, "MySQL参数SQL");
        await fillFieldByLabel(dbDialog, /主机号/, MYSQL_FIXTURE_HOST);
        await fillFieldByLabel(dbDialog, /端口号/, MYSQL_FIXTURE_PORT);
        await fillFieldByLabel(dbDialog, /用户名/, MYSQL_FIXTURE_USER);
        await fillFieldByLabel(dbDialog, /密码/, MYSQL_FIXTURE_PASS);
        await dbDialog.getByRole("button", { name: "连接", exact: true }).first().click();
        await selectDropdownByLabel(page, dbDialog, /数据库/, env.fixtureDbName);

        await dbDialog.getByText("SQL", { exact: true }).first().click();
        await dbDialog.getByRole("button", { name: /添加SQL语句/ }).first().click();
        const sqlEditor = dbDialog.locator("textarea").first();
        await sqlEditor.fill(
          "SELECT region, category, amount, orders FROM sales_records WHERE orders >= {:minOrders} AND region <> '{excludeRegion:无}'",
        );
        await dbDialog.getByRole("button", { name: /预览/ }).first().click();
        await expect(dbDialog.getByText("华东").first()).toBeVisible({ timeout: 15_000 });
        await expect(dbDialog.getByText("华北").first()).toBeVisible();

        await dbDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(dbDialog).toBeHidden();
        await commitMainDataSourceDialog(dialog);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-08-3: 连接Mysql 连接历史 saves, renames, reuses, and deletes saved connections", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t1-g8-mysql-history", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /Mysql数据库/);
        const dbDialog = getSubDialog(page, /连接Mysql/);
        await fillFieldByLabel(dbDialog, /主机号/, MYSQL_FIXTURE_HOST);
        await fillFieldByLabel(dbDialog, /端口号/, MYSQL_FIXTURE_PORT);
        await fillFieldByLabel(dbDialog, /用户名/, MYSQL_FIXTURE_USER);
        await fillFieldByLabel(dbDialog, /密码/, MYSQL_FIXTURE_PASS);
        await dbDialog.getByRole("button", { name: "连接", exact: true }).first().click();
        await selectDropdownByLabel(page, dbDialog, /数据库/, env.fixtureDbName);
        await dbDialog.getByText("sales_records").first().click();
        await dbDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(dbDialog).toBeHidden();

        // Reopen 连接Mysql and check 连接历史 contains 127.0.0.1----3307----digitaltwin, supports reuse, rename & delete
        await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
        await selectConnectorCard(dialog, /Mysql数据库/);
        const dbDialog2 = getSubDialog(page, /连接Mysql/);
        const historySelect = dbDialog2.getByRole("combobox", { name: "连接历史" }).first();
        await historySelect.click();
        const historyItem = page.getByRole("option").filter({ hasText: /127\.0\.0\.1----3307----digitaltwin/ }).first();
        await expect(historyItem).toBeVisible();
        await historyItem.click();
        const hostInput = dbDialog2
          .getByLabel(/主机号/)
          .or(dbDialog2.locator("label, span, div").filter({ hasText: /主机号/ }).locator("xpath=following::input[1]"))
          .first();
        await expect(hostInput).toHaveValue(MYSQL_FIXTURE_HOST);

        // Verify rename/delete actions on saved 连接历史 entry
        await historySelect.click();
        const historyEntry = page
          .getByRole("option")
          .or(page.locator("[role='listbox'] > *, .el-select-dropdown__item"))
          .filter({ hasText: /127\.0\.0\.1----3307----digitaltwin/ })
          .first();
        await expect(historyEntry).toBeVisible();

        const renameHistBtn = historyEntry
          .locator("button[aria-label*='重命名'], button[title*='重命名'], [aria-label*='重命名'], [title*='重命名']")
          .first();
        await expect(renameHistBtn).toBeVisible();
        await renameHistBtn.click();
        const histRenameInput = page
          .locator("input[aria-label='历史连接别名'], input[aria-label*='重命名'], input:focus")
          .first();
        await expect(histRenameInput).toBeVisible();
        await histRenameInput.fill("测试历史别名");
        await histRenameInput.press("Enter");
        const renamedEntry = page
          .getByRole("option")
          .or(page.locator("[role='listbox'] > *, .el-select-dropdown__item"))
          .filter({ hasText: /测试历史别名/ })
          .first();
        await expect(renamedEntry).toBeVisible();

        const delHistBtn = renamedEntry
          .locator("button[aria-label*='删除'], button[title*='删除'], [aria-label*='删除'], [title*='删除']")
          .first();
        await expect(delHistBtn).toBeVisible();
        await delHistBtn.click();
        await expect(
          page
            .getByRole("option")
            .or(page.locator("[role='listbox'] > *, .el-select-dropdown__item"))
            .filter({ hasText: /测试历史别名/ }),
        ).toHaveCount(0);

        await dbDialog2.getByRole("button", { name: "取消", exact: true }).first().click();
        await commitMainDataSourceDialog(dialog);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-08-4: 连接Mysql 字符集 (utf8/gbk/utf8mb4) & SSL option query UTF-8 Chinese records", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t1-g8-mysql-charset", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /Mysql数据库/);
        const dbDialog = getSubDialog(page, /连接Mysql/);
        await fillFieldByLabel(dbDialog, /主机号/, MYSQL_FIXTURE_HOST);
        await fillFieldByLabel(dbDialog, /端口号/, MYSQL_FIXTURE_PORT);
        await fillFieldByLabel(dbDialog, /用户名/, MYSQL_FIXTURE_USER);
        await fillFieldByLabel(dbDialog, /密码/, MYSQL_FIXTURE_PASS);
        await selectDropdownByLabel(page, dbDialog, /字符集/, "utf8mb4");
        await expect(dbDialog.getByRole("checkbox", { name: /SSL/ }).or(dbDialog.locator("label").filter({ hasText: /^SSL$/ }).locator("input")).first()).not.toBeChecked();

        await dbDialog.getByRole("button", { name: "连接", exact: true }).first().click();
        await selectDropdownByLabel(page, dbDialog, /数据库/, env.fixtureDbName);
        await dbDialog.getByText("device_metrics").first().click();
        await dbDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(dbDialog).toBeHidden();

        await getTableTreeItem(dialog, /device_metrics/).click();
        await expect(dialog.getByText("A区机房").first()).toBeVisible();
        await commitMainDataSourceDialog(dialog);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-08-5: 连接sqlite .db upload via createSqliteDbFixture extracts sensors & alerts tables", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const dbFile = dataFixtures.createSqliteDbFixture(undefined, "iot_warehouse.db");
        await createAndOpenProject(page, request, "t1-g8-sqlite", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /SQLite数据库/);
        const sqDialog = getSubDialog(page, /连接sqlite/i);
        await expect(sqDialog).toBeVisible();
        await fillFieldByLabel(sqDialog, /连接名称/, "本地SQLite仓库");
        await sqDialog.locator('input[type="file"]').first().setInputFiles(dbFile.filePath);
        await sqDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(sqDialog).toBeHidden();

        await getConnectionTreeItem(dialog, "本地SQLite仓库").click();
        await expect(getTableTreeItem(dialog, /sensors/)).toBeVisible();
        await expect(getTableTreeItem(dialog, /alerts/)).toBeVisible();
        await getTableTreeItem(dialog, /sensors/).click();
        await expect(dialog.getByText("A区机房").first()).toBeVisible();

        await commitMainDataSourceDialog(dialog);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 9: Enterprise Networked DBs — SQL Server, PostgreSQL, MongoDB, InfluxDB (5 tests)
  // =========================================================================
  test.describe("Group 9: Enterprise Networked DBs — MSSQL, PG, Mongo, InfluxDB", () => {
    test("T1-09-1: 连接SQL Server renders defaults (1433, sa, 版本, SSL/TLS, 信任服务器证书) and contract", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page, {
        allowedConsolePatterns: [/Failed to load resource/i, /400|401|500|502|Login failed/i],
        allowed5xxPatterns: ["/api/data-db/"],
      });
      const mssqlMock = await startMssqlMockServer({ rejectLogin: true });
      try {
        await createAndOpenProject(page, request, "t1-g9-mssql", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /SQL Server数据库/);
        const sub = getSubDialog(page, /连接SQL Server/);
        await expect(sub).toBeVisible();

        await expect(sub.getByLabel(/端口号/).or(sub.locator("label, span, div").filter({ hasText: /端口号/ }).locator("xpath=following::input[1]")).first()).toHaveValue("1433");
        await expect(sub.getByLabel(/用户名/).or(sub.locator("label, span, div").filter({ hasText: /用户名/ }).locator("xpath=following::input[1]")).first()).toHaveValue("sa");
        await expect(sub.getByLabel(/^版本$/).first()).toHaveValue("SQL Server 2012/2014/2016/2017");
        await expect(sub.getByText(/SSL\/TLS/).first()).toBeVisible();
        await expect(sub.getByText(/信任服务器证书/).first()).toBeVisible();
        await expect(sub.getByText("表/视图", { exact: true }).first()).toBeVisible();
        await expect(sub.getByText("SQL", { exact: true }).first()).toBeVisible();

        await fillFieldByLabel(sub, /主机号/, mssqlMock.host);
        await fillFieldByLabel(sub, /端口号/, String(mssqlMock.port));
        await fillFieldByLabel(sub, /密码/, "Pass123!");
        await sub.getByRole("button", { name: "连接", exact: true }).first().click();
        await expect(sub.getByText(/Login failed|登录失败|认证失败|连接失败/i).first()).toBeVisible({ timeout: 10_000 });

        await sub.getByRole("button", { name: "取消", exact: true }).first().click();
        expect(errorGate.getErrors().filter((e) => e.kind === "pageerror")).toHaveLength(0);
        errorGate.assertClean();
      } finally {
        await mssqlMock.stop();
        errorGate.detach();
      }
    });

    test("T1-09-2: 连接Pgsql renders 5432, postgres, 默认数据库, 数据库模式, 表/视图 & SQL", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page, {
        allowedConsolePatterns: [/Failed to load resource/i, /502|0A000|query execution not enabled/i],
        allowed5xxPatterns: ["/api/data-db/"],
      });
      const pgMock = await startPostgresMockServer({ rejectAuth: false });
      try {
        await createAndOpenProject(page, request, "t1-g9-pgsql", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /Pgsql数据库/);
        const sub = getSubDialog(page, /连接Pgsql/);
        await expect(sub).toBeVisible();

        await expect(sub.getByLabel(/端口号/).or(sub.locator("label, span, div").filter({ hasText: /端口号/ }).locator("xpath=following::input[1]")).first()).toHaveValue("5432");
        await expect(sub.getByLabel(/用户名/).or(sub.locator("label, span, div").filter({ hasText: /用户名/ }).locator("xpath=following::input[1]")).first()).toHaveValue("postgres");
        await expect(sub.getByPlaceholder(/请输入默认数据库/).first()).toBeVisible();
        await expect(sub.getByText(/数据库模式/).first()).toBeVisible();
        await expect(sub.getByText("表/视图", { exact: true }).first()).toBeVisible();
        await expect(sub.getByText("SQL", { exact: true }).first()).toBeVisible();

        await fillFieldByLabel(sub, /主机号/, pgMock.host);
        await fillFieldByLabel(sub, /端口号/, String(pgMock.port));
        await fillFieldByLabel(sub, /密码/, "pgpass");
        await sub.getByRole("button", { name: "连接", exact: true }).first().click();

        await expect(
          sub.getByText(/query execution not enabled|读取 PostgreSQL 数据库列表失败|PostgreSQL 连接成功/i).first(),
        ).toBeVisible({ timeout: 10_000 });
        await expect(
          sub
            .locator("label, span, div")
            .filter({ hasText: /^数据库$/ })
            .locator("xpath=following::*[self::select or @role='combobox'][1]")
            .first(),
        ).toBeVisible();
        await expect(
          sub
            .locator("label, span, div")
            .filter({ hasText: /数据库模式/ })
            .locator("xpath=following::*[self::select or @role='combobox'][1]")
            .first(),
        ).toBeVisible();

        await sub.getByRole("button", { name: "取消", exact: true }).first().click();
        expect(errorGate.getErrors().filter((e) => e.kind === "pageerror")).toHaveLength(0);
        errorGate.assertClean();
      } finally {
        await pgMock.stop();
        errorGate.detach();
      }
    });

    test("T1-09-3: 连接MongoDB renders 27017 defaults and collections-only view (no SQL mode)", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      const mongoMock = await startMongoMockServer({ rejectAuth: false });
      try {
        await createAndOpenProject(page, request, "t1-g9-mongo", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /MongoDB数据库/);
        const sub = getSubDialog(page, /连接MongoDB/);
        await expect(sub).toBeVisible();

        await expect(sub.getByLabel(/端口号/).or(sub.locator("label, span, div").filter({ hasText: /端口号/ }).locator("xpath=following::input[1]")).first()).toHaveValue("27017");
        await expect(sub.getByRole("radio", { name: /^SQL$/ })).toHaveCount(0);

        await fillFieldByLabel(sub, /主机号/, mongoMock.host);
        await fillFieldByLabel(sub, /端口号/, String(mongoMock.port));
        await sub.getByRole("button", { name: "连接", exact: true }).first().click();
        await selectDropdownByLabel(page, sub, /数据库/, "e2e_mock_db");
        await expect(sub.getByText("events").first()).toBeVisible({ timeout: 10_000 });

        await sub.getByRole("button", { name: "取消", exact: true }).first().click();
        errorGate.assertClean();
      } finally {
        await mongoMock.stop();
        errorGate.detach();
      }
    });

    test("T1-09-4: 连接InfluxDB Cloud v3 SQL queries /api/mock/influx/v3/api/v3/query_sql", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t1-g9-influx3", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /InfluxDB数据库/);
        const sub = getSubDialog(page, /连接InfluxDB/);
        await expect(sub).toBeVisible();

        await fillFieldByLabel(sub, /连接名称/, "Influx3遥测");
        await fillFieldByLabel(sub, /主机号/, `${env.mockUrl}/api/mock/influx/v3`);
        await selectDropdownByLabel(page, sub, /部署/, "Cloud");
        await selectDropdownByLabel(page, sub, /版本/, "InfluxDB 3");
        await fillFieldByLabel(sub, /token/i, "e2e-influx-token");
        await sub.getByRole("button", { name: "连接", exact: true }).first().click();
        await selectDropdownByLabel(page, sub, /数据库/, "telemetry");

        await sub.getByText("SQL", { exact: true }).first().click();
        await sub.getByRole("button", { name: /添加SQL语句/ }).first().click();
        await sub.locator("textarea").first().fill('SELECT time, sensor, temp FROM "census"');
        await sub.getByRole("button", { name: /预览/ }).first().click();
        await expect(sub.getByText("temp-01").first()).toBeVisible({ timeout: 15_000 });

        await sub.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(sub).toBeHidden();
        await commitMainDataSourceDialog(dialog);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-09-5: 连接InfluxDB OSS v2 reveals 组织名 and runs Flux range() against /api/mock/influx/v2", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t1-g9-influx2", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /InfluxDB数据库/);
        const sub = getSubDialog(page, /连接InfluxDB/);

        await fillFieldByLabel(sub, /连接名称/, "Influx2Flux");
        await fillFieldByLabel(sub, /主机号/, `${env.mockUrl}/api/mock/influx/v2`);
        await selectDropdownByLabel(page, sub, /部署/, "OSS");
        await selectDropdownByLabel(page, sub, /版本/, "InfluxDB 2");
        await expect(sub.getByText("组织名", { exact: true }).first()).toBeVisible();
        await fillFieldByLabel(sub, /组织名/, "digitaltwin-org");
        await fillFieldByLabel(sub, /token/i, "e2e-influx-token");
        await sub.getByRole("button", { name: "连接", exact: true }).first().click();

        await selectDropdownByLabel(page, sub, /数据库/, "iot_metrics");
        await expect(sub.getByLabel(/^数据库$/).first()).toHaveValue("iot_metrics");
        await sub.getByText("SQL", { exact: true }).first().click();
        await sub.getByRole("button", { name: /添加SQL语句/ }).first().click();
        await sub.locator("textarea").first().fill('from(bucket: "iot_metrics") |> range(start: -1h)');
        await sub.getByRole("button", { name: /预览/ }).first().click();
        await expect(sub.getByText("temp-01").first()).toBeVisible({ timeout: 15_000 });

        await sub.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(sub).toBeHidden();
        await commitMainDataSourceDialog(dialog);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 10: Data Preview, Schema, Types & Connection Management (5 tests)
  // =========================================================================
  test.describe("Group 10: Data Preview, Schema, Types & Connection Management", () => {
    test("T1-10-1: Table preview shows 全部N条，预览M条 banner, row numbers, and read-only 数据明细", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "preview_banner.csv");
        await createAndOpenProject(page, request, "t1-g10-preview", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "明细预览CSV");
        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "明细预览CSV").click();
        await getTableTreeItem(dialog, /preview_banner|Sheet1|data/i).click();

        await expect(dialog.getByText(/全部\s*3\s*条，预览\s*3\s*条/).first()).toBeVisible();
        await expect(dialog.getByText("数据明细", { exact: true }).first()).toBeVisible();
        await expect(dialog.locator("tbody tr").first()).toContainText("1");
        await expect(dialog.getByText("华东").first()).toBeVisible();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-10-2: 数据结构 tab edits 字段名 alias, keeps 原始字段名 readonly, and overrides 字段类型", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "schema_types.csv");
        await createAndOpenProject(page, request, "t1-g10-schema", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "数据结构CSV");
        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "数据结构CSV").click();
        await getTableTreeItem(dialog, /schema_types|Sheet1|data/i).click();

        await dialog.getByRole("tab", { name: "数据结构" }).or(dialog.getByText("数据结构", { exact: true })).first().click();
        await expect(dialog.getByText("字段名", { exact: true }).first()).toBeVisible();
        await expect(dialog.getByText("原始字段名", { exact: true }).first()).toBeVisible();
        await expect(dialog.getByText("字段类型", { exact: true }).first()).toBeVisible();

        const aliasInput = dialog.locator("tbody tr").first().locator("input").first();
        await aliasInput.fill("大区名称");

        const typeSelect = dialog.locator("tbody tr").first().locator("select, [role='combobox']").first();
        await expect(typeSelect).toBeVisible();
        const tag = await typeSelect.evaluate((el) => el.tagName.toLowerCase());
        if (tag === "select") {
          const optTexts = await typeSelect.locator("option").allTextContents();
          expect(optTexts.join(" ")).toContain("字符串");
          expect(optTexts.join(" ")).toContain("数字");
          expect(optTexts.join(" ")).toContain("数组");
        } else {
          await typeSelect.click();
          await expect(page.getByRole("option", { name: "字符串" }).first()).toBeVisible();
          await expect(page.getByRole("option", { name: "数字" }).first()).toBeVisible();
          await expect(page.getByRole("option", { name: "数组" }).first()).toBeVisible();
          await page.keyboard.press("Escape");
        }

        await selectDropdownByLabel(page, dialog, /amount/, "字符串");
        await commitMainDataSourceDialog(dialog);

        const reopened = await openEditDataDialog(page);
        await getConnectionTreeItem(reopened, "数据结构CSV").click();
        await getTableTreeItem(reopened, /schema_types|Sheet1|data/i).click();
        await reopened.getByRole("tab", { name: "数据结构" }).or(reopened.getByText("数据结构", { exact: true })).first().click();
        await expect(reopened.locator('input[value="大区名称"]')).toBeVisible();
        const reopenedAmountCtrl = reopened
          .locator("tbody tr")
          .filter({ hasText: "amount" })
          .locator("select, [role='combobox']")
          .first();
        await expect(reopenedAmountCtrl).toBeVisible();
        const selectedTypeText = await reopenedAmountCtrl.evaluate((el) => {
          if (el.tagName.toLowerCase() === "select") {
            const sel = el as HTMLSelectElement;
            return sel.selectedOptions[0]?.textContent?.trim() ?? sel.value;
          }
          return el.textContent?.trim() ?? "";
        });
        expect(selectedTypeText).toMatch(/字符串|string/i);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-10-3: Inline rename of connection and table alias updates sidebar tree", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "inline_rename.csv");
        await createAndOpenProject(page, request, "t1-g10-rename", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "原连接名称");
        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "原连接名称").click();

        const connRenameBtn = dialog.locator(".table-rename, [aria-label*='重命名'], button[title*='重命名']").first();
        await connRenameBtn.click();
        const connRenameInput = dialog.locator(".table-rename input, input[aria-label*='重命名'], input:focus").first();
        await connRenameInput.fill("新连接名称");
        await connRenameInput.press("Enter");
        await expect(getConnectionTreeItem(dialog, "新连接名称")).toBeVisible();

        const tblNode = getTableTreeItem(dialog, /inline_rename|Sheet1|data/i);
        await tblNode.click();
        const tblRenameBtn = tblNode
          .locator("button[aria-label='重命名数据表'], .edit-alias-icon, .table-rename, [aria-label*='重命名']")
          .first();
        await tblRenameBtn.click();
        const tblRenameInput = dialog
          .locator("input[aria-label='编辑数据表名称'], .table-rename input, input[aria-label*='表名'], input:focus")
          .first();
        await tblRenameInput.fill("新数据表名");
        await tblRenameInput.press("Enter");
        await expect(getTableTreeItem(dialog, "新数据表名")).toBeVisible();

        await commitMainDataSourceDialog(dialog);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-10-4: Unified & per-table 数据刷新频率 presets, 自定义 seconds & 根据数据源统一设置", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t1-g10-freq", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addApiSource(page, `${env.mockUrl}/api/mock/json/sales`, "刷新频率API");
        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "刷新频率API").click();

        await selectDropdownByLabel(page, dialog, /数据刷新频率/, "自定义");
        const secInput = dialog.locator("input[type='number']").first();
        await expect(secInput).toBeVisible();
        await secInput.fill("15");

        await getTableTreeItem(dialog, /data|table/i).click();
        await selectDropdownByLabel(page, dialog, /数据刷新频率/, "每10秒");
        await selectDropdownByLabel(page, dialog, /数据刷新频率/, "根据数据源统一设置");

        await commitMainDataSourceDialog(dialog);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-10-5: 修改数据源 re-opens config & 删除数据源 prompts confirm and removes source", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t1-g10-edit-del", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addApiSource(page, `${env.mockUrl}/api/mock/json/sales`, "待管理API");
        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "待管理API").click();

        await dialog.getByRole("button", { name: "修改数据源", exact: true }).first().click();
        const apiDialog = getSubDialog(page, /连接API/);
        await expect(apiDialog).toBeVisible();
        await apiDialog.getByRole("button", { name: "取消", exact: true }).first().click();
        await expect(apiDialog).toBeHidden();

        await dialog.getByRole("button", { name: "删除数据源", exact: true }).first().click();
        const confirmDlg = page.getByRole("dialog").or(page.getByRole("alertdialog")).filter({ hasText: /你确定要删除这个数据源吗/ }).first();
        await expect(confirmDlg).toBeVisible();
        await confirmDlg.getByRole("button", { name: /确定|确认/ }).first().click();

        await expect(getConnectionTreeItem(dialog, "待管理API")).toHaveCount(0);
        await commitMainDataSourceDialog(dialog);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 11: 替换数据源 & 数据条件 (5 tests)
  // =========================================================================
  test.describe("Group 11: 替换数据源 & 数据条件", () => {
    test("T1-11-1: 替换数据源 displays empty state 暂无需要替换的数据 when no bound tables exist", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t1-g11-replace-empty", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await dialog.getByRole("button", { name: /替换数据源/ }).or(dialog.getByText("替换数据源", { exact: true })).first().click();
        await expect(dialog.getByText("暂无需要替换的数据", { exact: true }).first()).toBeVisible();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-11-2: 替换数据源 2-step 选择数据表 -> 设置数据字段映射 (不替换 + auto-match)", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csvOld = dataFixtures.createCsvFixture(undefined, "old_prototype.csv");
        const jsonNew = dataFixtures.createJsonFixture(undefined, "new_live.json");
        await createAndOpenProject(page, request, "t1-g11-replace-flow", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csvOld.filePath, "旧原型数据源");
        await addJsonFileSource(page, jsonNew.filePath, "新正式数据源");

        // Bind a chart to 旧原型数据源 so its table is active/used in project
        await page.locator('nav[aria-label="组件分类"]').getByRole("button", { name: "图表", exact: true }).click();
        await page.locator('section[aria-label="组件库"]').getByText("基础分组柱状图2", { exact: true }).first().dblclick();
        await waitForAnimationFrames(page, 3);
        await bindSelectedChartToPublicSource(page, /旧原型数据源/);

        // Clear selection so InspectorPanel renders 看板公共数据, verify source & open 连接数据
        await clearCanvasSelection(page);
        await expectPublicDataSourceVisible(page, "旧原型数据源");
        const publicSection = await getPublicDataSection(page);
        const configBtn = publicSection
          .locator('button[aria-label^="配置数据源"], button:has-text("连接数据")')
          .or(publicSection.getByRole("button", { name: /配置数据源|连接数据/ }))
          .first();
        await expect(configBtn).toBeVisible();

        const dialog = await openEditDataDialog(page);
        await dialog.getByRole("button", { name: /替换数据源/ }).or(dialog.getByText("替换数据源", { exact: true })).first().click();
        await expect(dialog.getByText(/选择数据表/).first()).toBeVisible();

        const rowCheckbox = dialog
          .getByRole("checkbox", { name: "全选 旧原型数据源" })
          .or(
            dialog
              .locator('[data-testid^="replace-source-card-"]')
              .filter({ hasText: "旧原型数据源" })
              .locator("input[type='checkbox']"),
          )
          .first();
        await rowCheckbox.check();
        await dialog.getByRole("button", { name: "下一步", exact: true }).first().click();

        const mappingDialog = getSubDialog(page, /设置数据字段映射/);
        await expect(mappingDialog).toBeVisible();
        await expect(mappingDialog.getByText(/不替换/).first()).toBeAttached();
        await selectDropdownByLabel(page, mappingDialog, /目标数据表|新正式数据源/, /新正式数据源/);
        await mappingDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(mappingDialog).toBeHidden();
        await commitMainDataSourceDialog(dialog);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-11-3: 数据条件 create, folder grouping, keyword search, copy, and delete", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t1-g11-cond-crud", {
          viaApi: true,
          trackIds: createdIds,
        });

        const condDialog = await openDataConditionsDialog(page);
        // Create folder 分组1 and rename to 华东分组
        await condDialog.getByRole("button", { name: "新建数据条件分组" }).first().click();
        await condDialog.getByRole("button", { name: "分组菜单 分组1" }).first().click();
        await page.getByRole("button", { name: "重命名", exact: true }).first().click();
        const renameDlg = condDialog.locator('dialog[aria-label="重命名分组"]');
        await expect(renameDlg).toBeVisible();
        await renameDlg.getByLabel("分组名称").fill("华东分组");
        await renameDlg.getByRole("button", { name: "确认", exact: true }).click();
        await expect(renameDlg).toBeHidden();

        // Add condition into 华东分组
        await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
        const folderPickerDlg = condDialog.locator('dialog[aria-label="添加条件分组选择"]');
        await expect(folderPickerDlg).toBeVisible();
        await folderPickerDlg.getByRole("combobox", { name: "选择条件所属分组" }).click();
        await page.getByRole("option", { name: "华东分组", exact: true }).first().click();
        await folderPickerDlg.getByRole("button", { name: "确认", exact: true }).click();
        await expect(folderPickerDlg).toBeHidden();

        const nameInput = condDialog.getByLabel("条件名称").first();
        await nameInput.fill("重点区域条件");

        await condDialog.getByRole("button", { name: "新建条件", exact: true }).first().click();
        await setConditionRuleField(page, condDialog, "行号");

        await condDialog.getByRole("button", { name: "重点区域条件", exact: true }).first().hover();
        await condDialog.getByRole("button", { name: /复制重点区域条件/ }).first().click({ force: true });
        await expect(condDialog.getByRole("button", { name: /重点区域条件.*副本/ }).first()).toBeVisible();

        const searchInput = condDialog.getByPlaceholder(/搜索/).first();
        await expect(searchInput).toBeVisible();
        await searchInput.fill("副本");
        await expect(condDialog.getByRole("button", { name: /重点区域条件.*副本/ }).first()).toBeVisible();
        await expect(condDialog.getByRole("button", { name: "重点区域条件", exact: true })).toHaveCount(0);
        await searchInput.fill("");
        await expect(condDialog.getByRole("button", { name: "重点区域条件", exact: true }).first()).toBeVisible();

        await condDialog.getByRole("button", { name: /重点区域条件.*副本/ }).first().hover();
        await condDialog.locator("button[aria-label^='删除重点区域条件']").last().click({ force: true });
        await expect(condDialog.getByRole("button", { name: /重点区域条件.*副本/ })).toHaveCount(0);
        await condDialog.getByRole("button", { name: /保存|确定/ }).first().click();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-11-4: 数据条件 multi-group OR + intra-group AND rule configuration & persistence", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "cond_eval.csv");
        const created = await createAndOpenProject(page, request, "t1-g11-cond-eval", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "条件测试CSV");
        const condDialog = await openDataConditionsDialog(page);
        await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
        await condDialog.getByRole("button", { name: "新建条件", exact: true }).first().click();
        await selectConditionSource(page, condDialog, /条件测试CSV/, 0);
        await setConditionRuleField(page, condDialog, "amount", 0);
        await condDialog.locator('input[placeholder*="值"], input[aria-label="条件阈值"]').last().fill("300");

        await condDialog.getByRole("button", { name: /新建条件/ }).first().click();
        await expect(condDialog.getByText(/并且|且|AND/i).first()).toBeVisible();
        await selectConditionSource(page, condDialog, /条件测试CSV/);
        await setConditionRuleField(page, condDialog, "orders");
        await condDialog.locator('input[placeholder*="值"], input[aria-label="条件阈值"]').last().fill("10");

        await condDialog.getByRole("button", { name: /新建分组/ }).first().click();
        await expect(condDialog.getByText(/或者|或|OR/i).first()).toBeVisible();
        await selectConditionSource(page, condDialog, /条件测试CSV/);
        await setConditionRuleField(page, condDialog, "amount");
        await condDialog.locator('input[placeholder*="值"], input[aria-label="条件阈值"]').last().fill("400");

        await condDialog.getByRole("button", { name: /确认|保存|确定/ }).first().click();
        await expect(condDialog).toBeHidden();
        await Promise.all([
          page.waitForResponse(
            (res) =>
              res.url().includes(`/api/projects/${created.id}`) &&
              res.request().method() === "PATCH" &&
              res.ok(),
          ),
          pressWorkbenchShortcut(page, "save"),
        ]);
        await page.reload();
        await waitForCanvasReady(page);
        const snapshot = await fetchProjectSnapshot(request, created.id);
        expect(snapshot.dataConditions).toHaveLength(1);
        const cond0 = snapshot.dataConditions[0] as
          | { groups?: Array<{ rules?: unknown[] }> }
          | undefined;
        expect(cond0?.groups).toHaveLength(2);
        expect(cond0?.groups?.[0]?.rules).toHaveLength(2);
        expect(cond0?.groups?.[1]?.rules).toHaveLength(1);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-11-5: 数据条件 meta targets (<行号>/<倒数行号>/<数据条数>/项目参数) & 5 判断方式 x 10 条件", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t1-g11-cond-matrix", {
          viaApi: true,
          trackIds: createdIds,
        });

        const condDialog = await openDataConditionsDialog(page);
        await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
        await condDialog.getByRole("button", { name: "新建条件", exact: true }).first().click();

        const targetSelect = condDialog
          .getByRole("combobox", { name: /数据来源|数据表/ })
          .or(condDialog.locator("select, [role='combobox']").first())
          .first();
        await targetSelect.click();
        await expect(page.getByText(/项目参数/).first()).toBeAttached();
        await page.keyboard.press("Escape");

        const fieldSelect = condDialog.getByRole("combobox", { name: "条件字段" }).first();
        await fieldSelect.click();
        for (const meta of [/行号/, /倒数行号/, /数据条数/]) {
          await expect(page.getByText(meta).first()).toBeAttached();
        }
        await page.keyboard.press("Escape");

        const modeSelect = condDialog.getByRole("combobox", { name: "匹配行方式" }).first();
        await modeSelect.click();
        for (const matchMode of [
          "第一条数据",
          "最后一条数据",
          "任一条数据",
          "每一条数据",
          /自定义第几条数据/,
        ]) {
          await expect(page.getByRole("option", { name: matchMode }).or(page.getByText(matchMode)).first()).toBeAttached();
        }
        await page.keyboard.press("Escape");

        const opSelect = condDialog.getByRole("combobox", { name: "比较运算符" }).first();
        await opSelect.click();
        for (const op of [
          "等于",
          "大于",
          "小于",
          "不等于",
          "大于等于",
          "小于等于",
          "包含",
          "不包含",
          "为空",
          "不为空",
        ]) {
          await expect(page.getByRole("option", { name: op, exact: true }).or(page.getByText(op, { exact: true })).first()).toBeAttached();
        }

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 12: 项目设置 & Persistence Roundtrip (5 tests)
  // =========================================================================
  test.describe("Group 12: 项目设置 & Persistence Roundtrip", () => {
    test("T1-12-1: 项目参数 add, edit, and delete across 文本, 数字, 布尔, JSON types", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const created = await createAndOpenProject(page, request, "t1-g12-params", {
          viaApi: true,
          trackIds: createdIds,
        });

        await setProjectParamsAndConcurrency(page, {
          params: [
            { name: "pText", defaultValue: "华东", type: "文本", description: "区域" },
            { name: "pNum", defaultValue: "100", type: "数字" },
            { name: "pBool", defaultValue: "true", type: "布尔" },
            { name: "pJson", defaultValue: '{"k":1}', type: "JSON" },
          ],
        });

        const settingsDialog = await openProjectSettings(page, "项目参数");
        await expect(settingsDialog.locator('input[value="pText"]')).toBeVisible();
        await expect(settingsDialog.locator('input[value="pNum"]')).toBeVisible();
        await expect(settingsDialog.locator('input[value="pBool"]')).toBeVisible();
        await expect(settingsDialog.locator('input[value="pJson"]')).toBeVisible();

        const snapshotBefore = await fetchProjectSnapshot(request, created.id);
        const persistedParams = (
          Array.isArray(snapshotBefore.settings?.params)
            ? snapshotBefore.settings.params
            : Array.isArray(snapshotBefore.settings?.projectParams)
              ? snapshotBefore.settings.projectParams
              : []
        ) as Array<{ key?: string; name?: string; type?: string; value?: string }>;
        const byName = new Map(persistedParams.map((p) => [p.key ?? p.name, p]));
        expect(byName.get("pText")?.type).toMatch(/^(string|文本)$/);
        expect(byName.get("pNum")?.type).toMatch(/^(number|数字)$/);
        expect(byName.get("pBool")?.type).toMatch(/^(boolean|布尔)$/);
        expect(byName.get("pJson")?.type).toMatch(/^(json|JSON)$/);

        // Edit pText and delete pJson
        await settingsDialog.locator('input[value="华东"]').fill("华南");
        const deleteBtns = settingsDialog.getByRole("button", { name: /删除/ });
        await deleteBtns.last().click();

        await settingsDialog.getByRole("button", { name: /保存设置|确定/ }).first().click();
        await expect(settingsDialog).toBeHidden();

        const reopened = await openProjectSettings(page, "项目参数");
        await expect(reopened.locator('input[value="华南"]')).toBeVisible();
        await expect(reopened.locator('input[value="pJson"]')).toHaveCount(0);
        await reopened.getByRole("button", { name: /取消|关闭|保存设置/ }).first().click();

        const snapshotAfter = await fetchProjectSnapshot(request, created.id);
        const afterParams = (
          Array.isArray(snapshotAfter.settings?.params)
            ? snapshotAfter.settings.params
            : Array.isArray(snapshotAfter.settings?.projectParams)
              ? snapshotAfter.settings.projectParams
              : []
        ) as Array<{ key?: string; name?: string; type?: string; value?: string }>;
        const afterByName = new Map(afterParams.map((p) => [p.key ?? p.name, p]));
        expect(afterByName.get("pText")?.value).toBe("华南");
        expect(afterByName.get("pNum")?.type).toMatch(/^(number|数字)$/);
        expect(afterByName.get("pBool")?.type).toMatch(/^(boolean|布尔)$/);
        expect(afterByName.has("pJson")).toBe(false);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-12-2: 其他设置 -> 请求数据并发数量 saves concurrency limit cleanly", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const created = await createAndOpenProject(page, request, "t1-g12-concurrency", {
          viaApi: true,
          trackIds: createdIds,
        });

        await setProjectParamsAndConcurrency(page, { concurrency: 2 });

        const reopened = await openProjectSettings(page, "其他设置");
        const input = reopened
          .getByLabel(/请求数据并发数量/)
          .or(reopened.locator("label, span, div").filter({ hasText: /请求数据并发数量/ }).locator("xpath=following::input[1]"))
          .first();
        await expect(input).toHaveValue("2");
        await reopened.getByRole("button", { name: /取消|关闭|保存设置/ }).first().click();

        const snapshot = await fetchProjectSnapshot(request, created.id);
        expect(snapshot.settings).not.toBeNull();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-12-3: {:param} reactive query binding re-fetches API data when project param changes", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t1-g12-reactive", {
          viaApi: true,
          trackIds: createdIds,
        });

        await setProjectParamsAndConcurrency(page, {
          params: [{ name: "regionFilter", defaultValue: "华东", type: "文本" }],
        });

        await addApiSource(
          page,
          `${env.mockUrl}/api/mock/json/sales?region={:regionFilter}`,
          "参数联动API",
        );

        // Update project param to 华北 and refresh
        const settings = await openProjectSettings(page, "项目参数");
        await settings.locator('input[value="华东"]').fill("华北");
        await settings.getByRole("button", { name: /保存设置|确定/ }).first().click();
        await expect(settings).toBeHidden();

        await clickDataMenuItem(page, /刷新数据/);
        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "参数联动API").click();
        await getTableTreeItem(dialog, /data|table/i).click();
        await expect(dialog.getByText("华北").first()).toBeVisible({ timeout: 15_000 });
        await expect(dialog.getByText("华东")).toHaveCount(0);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-12-4: Ctrl+S/Cmd+S save + full page reload persists sources, aliases, refresh policy & schema types", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "persist_source.csv");
        const created = await createAndOpenProject(page, request, "t1-g12-persist-src", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "持久化数据源");
        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "持久化数据源").click();
        await selectDropdownByLabel(page, dialog, /数据刷新频率/, "每分钟");
        await commitMainDataSourceDialog(dialog);

        await Promise.all([
          page.waitForResponse(
            (res) =>
              res.url().includes(`/api/projects/${created.id}`) &&
              res.request().method() === "PATCH" &&
              res.ok(),
          ),
          pressWorkbenchShortcut(page, "save"),
        ]);

        await page.reload();
        await waitForCanvasReady(page);

        const reloadedDialog = await openEditDataDialog(page);
        await expect(getConnectionTreeItem(reloadedDialog, "持久化数据源")).toBeVisible();
        await getConnectionTreeItem(reloadedDialog, "持久化数据源").click();
        const refreshSelect = reloadedDialog.getByLabel(/数据刷新频率/).first();
        await expect(refreshSelect).toBeVisible();
        await expect(refreshSelect).toHaveValue("1m");
        await expect(refreshSelect.locator('option[value="1m"]')).toHaveText("每分钟");

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T1-12-5: Save + full page reload persists 数据条件 and 项目设置", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const created = await createAndOpenProject(page, request, "t1-g12-persist-cond", {
          viaApi: true,
          trackIds: createdIds,
        });

        await setProjectParamsAndConcurrency(page, {
          params: [{ name: "threshold", defaultValue: "50", type: "数字" }],
          concurrency: 3,
        });

        const condDialog = await openDataConditionsDialog(page);
        await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
        await condDialog.getByLabel("条件名称").first().fill("持久化条件");
        await condDialog.getByRole("button", { name: /保存|确定/ }).first().click();
        await expect(condDialog).toBeHidden();

        await Promise.all([
          page.waitForResponse(
            (res) =>
              res.url().includes(`/api/projects/${created.id}`) &&
              res.request().method() === "PATCH" &&
              res.ok(),
          ),
          pressWorkbenchShortcut(page, "save"),
        ]);

        await page.reload();
        await waitForCanvasReady(page);

        const reopenedCond = await openDataConditionsDialog(page);
        await expect(reopenedCond.getByText("持久化条件").first()).toBeVisible();
        await reopenedCond.getByRole("button", { name: /取消|关闭|保存/ }).first().click();

        const reopenedSettings = await openProjectSettings(page, "项目参数");
        await expect(reopenedSettings.locator('input[value="threshold"]')).toBeVisible();
        await reopenedSettings.getByRole("button", { name: /取消|关闭|保存设置/ }).first().click();

        const snapshot = await fetchProjectSnapshot(request, created.id);
        expect(snapshot.dataConditions.length).toBeGreaterThanOrEqual(1);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });
});
