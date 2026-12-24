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
  resetMockServer,
  selectConnectorCard,
  selectDropdownByLabel,
  sendWebhookPayload,
  setProjectParamsAndConcurrency,
  waitForAnimationFrames,
} from "../support/dataConnectionOracles";
import { saveProjectViaMenu } from "../support/twin3dOracles";
import {
  getClosedPort,
  startMongoMockServer,
  startMssqlMockServer,
  startPostgresMockServer,
} from "../support/dbMockServers";
import {
  FLATBUFFERS_CONTENT_TYPE,
  decodeMockRequestsFb,
  encodeDataFeedFb,
} from "../support/flatbuffersWire";

const MYSQL_FIXTURE_HOST = "127.0.0.1";
const MYSQL_FIXTURE_PORT = "3307";
const MYSQL_FIXTURE_USER = "digitaltwin";
const MYSQL_FIXTURE_PASS = "digitaltwin-local";

function getSubDialog(page: Page, titlePattern: RegExp): Locator {
  return page
    .getByRole("dialog")
    .filter({ has: page.getByRole("heading", { name: titlePattern }) })
    .last();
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
  const byLabel = container.getByLabel(labelPattern);
  const input =
    (await byLabel.count()) > 0
      ? byLabel.first()
      : container
          .locator("label, span, div")
          .filter({ hasText: labelPattern })
          .locator(
            'xpath=self::*[not(ancestor-or-self::*[@role="alert" or @data-testid="modal-toast-banner"])]/following::input[1]',
          )
          .first();
  await expect(input).toBeVisible();
  await input.fill(value);
  return input;
}

const ERROR_CONTAINER_SELECTOR =
  '[role="alert"], [data-sonner-toast], [data-sonner-toaster] li, .text-destructive, .text-red-500, .el-message--error, .el-form-item__error';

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
  fieldName: string | RegExp,
  ruleIndex = -1,
): Promise<void> {
  if (typeof fieldName === "string") {
    const inputFields = condDialog.locator(
      'input[aria-label="条件字段"], input[placeholder*="字段"]',
    );
    if ((await inputFields.count()) > 0) {
      const fieldCtrl = ruleIndex >= 0 ? inputFields.nth(ruleIndex) : inputFields.last();
      await expect(fieldCtrl).toBeVisible();
      await fieldCtrl.fill(fieldName);
      return;
    }
  }
  const fields = condDialog.locator(
    'select[aria-label*="字段"], [role="combobox"][aria-label*="字段"]',
  );
  if ((await fields.count()) > 0) {
    const fieldCtrl = ruleIndex >= 0 ? fields.nth(ruleIndex) : fields.last();
    await expect(fieldCtrl).toBeVisible();
    const meta = await fieldCtrl.evaluate((el) => ({
      tagName: el.tagName.toLowerCase(),
      role: el.getAttribute("role"),
    }));
    if (meta.tagName === "select") {
      if (typeof fieldName === "string") {
        await fieldCtrl.selectOption({ label: fieldName });
      } else {
        const val = await fieldCtrl.evaluate(
          (el, p) => {
            const re = new RegExp(p.source, p.flags);
            const opt = Array.from((el as HTMLSelectElement).options).find(
              (o) => re.test(o.label.trim()) || re.test(o.text.trim()) || re.test(o.value),
            );
            return opt ? opt.value : null;
          },
          { source: fieldName.source, flags: fieldName.flags },
        );
        expect(val).toBeTruthy();
        await fieldCtrl.selectOption(val!);
      }
      return;
    }
    await fieldCtrl.click();
    const option =
      typeof fieldName === "string"
        ? page
            .getByRole("option", { name: fieldName, exact: true })
            .or(page.getByRole("option", { name: new RegExp(fieldName) }))
            .first()
        : page.getByRole("option", { name: fieldName }).first();
    await expect(option).toBeVisible();
    await option.click();
    return;
  }
  await selectDropdownByLabel(page, condDialog, /字段|参数/, fieldName);
}

async function selectConditionOperator(
  page: Page,
  condDialog: Locator,
  opName: string,
  ruleIndex = -1,
): Promise<void> {
  const opControls = condDialog
    .getByRole("combobox", { name: "比较运算符" })
    .or(condDialog.locator('select[aria-label="比较运算符"]'));
  const ctrl = ruleIndex >= 0 ? opControls.nth(ruleIndex) : opControls.last();
  await expect(ctrl).toBeVisible();
  const tag = await ctrl.evaluate((el) => el.tagName.toLowerCase());
  if (tag === "select") {
    await ctrl.selectOption({ label: opName });
    return;
  }
  await ctrl.click();
  const opt = page
    .getByRole("option", { name: opName, exact: true })
    .or(page.locator('[role="listbox"] [role="option"], .el-select-dropdown__item').filter({ hasText: new RegExp(`^\\s*${opName}\\s*$`) }))
    .first();
  await expect(opt).toBeVisible();
  await opt.click();
}

async function commitMainDataSourceDialog(dialog: Locator): Promise<void> {
  const confirmBtn = dialog
    .locator("footer, [class*='footer']")
    .getByRole("button", { name: "确定", exact: true })
    .or(dialog.getByRole("button", { name: "确定", exact: true }).last())
    .first();
  await expect(confirmBtn).toBeVisible();
  await confirmBtn.click();
  await expect(dialog).toBeHidden();
}

async function addCsvFileSource(
  page: Page,
  filePath: string,
  connName: string,
): Promise<void> {
  const dialog = await openAddDataDialog(page);
  await selectConnectorCard(dialog, /^CSV$/);
  const sub = getSubDialog(page, /连接CSV/);
  await fillFieldByLabel(sub, /连接名称/, connName);
  await sub.locator('input[type="file"]').first().setInputFiles(filePath);
  await sub.getByRole("button", { name: "确定", exact: true }).first().click();
  await expect(sub).toBeHidden();
  await commitMainDataSourceDialog(dialog);
}

async function addJsonFileSource(
  page: Page,
  filePath: string,
  connName: string,
): Promise<void> {
  const dialog = await openAddDataDialog(page);
  await selectConnectorCard(dialog, /^JSON$/);
  const sub = getSubDialog(page, /连接JSON/);
  await fillFieldByLabel(sub, /连接名称/, connName);
  await sub.locator('input[type="file"]').first().setInputFiles(filePath);
  await sub.getByRole("button", { name: "确定", exact: true }).first().click();
  await expect(sub).toBeHidden();
  await commitMainDataSourceDialog(dialog);
}

test.describe("Tier 2: ShanHaiBi '连接数据' Boundary Value Analysis & Negative Cases", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  // =========================================================================
  // Group 1: Usage Conditions & Concurrency/Interval BVA (5 tests)
  // =========================================================================
  test.describe("Group 1: Usage Conditions & Concurrency/Interval BVA", () => {
    test("T2-01-1: Basic+ connector cards omit corner badges and open cleanly", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t2-g1-plan", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        const basicTargets = [/WebSocket/i, /Webhook/i, /PostMessage/i, /InfluxDB数据库/, /SQLite数据库/];
        for (const pat of basicTargets) {
          const card = await getCatalogCard(dialog, pat);
          await card.scrollIntoViewIfNeeded();
          await expect(card).toBeVisible();
          await expect(card.getByText("基", { exact: true })).toHaveCount(0);
        }

        // Verify clicking Basic+ card opens dialog cleanly or surfaces plan info without crash
        await selectConnectorCard(dialog, /WebSocket/i);
        const wsOrPrompt = page.getByRole("dialog").filter({ hasText: /添加Websocket连接|基础套餐|升级/ }).last();
        await expect(wsOrPrompt).toBeVisible();
        await wsOrPrompt.getByRole("button", { name: /取消|关闭/ }).first().click();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-01-2: 请求数据并发数量 BVA (-5 clamped to 0, 0, 1, 999)", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t2-g1-concurrency-bva", {
          viaApi: true,
          trackIds: createdIds,
        });

        for (const [inputVal, expectedVal] of [
          [-5, "0"],
          [0, "0"],
          [1, "1"],
          [999, "999"],
        ] as const) {
          await setProjectParamsAndConcurrency(page, { concurrency: inputVal });
          const reopened = await openProjectSettings(page, "其他设置");
          const input = reopened
            .getByLabel(/请求数据并发数量/)
            .or(
              reopened
                .locator("label, span, div")
                .filter({ hasText: /请求数据并发数量/ })
                .locator("xpath=following::input[1]"),
            )
            .first();
          await expect(input).toHaveValue(expectedVal);
          await reopened.getByRole("button", { name: /取消|关闭|保存设置/ }).first().click();
          await expect(reopened).toBeHidden();
        }

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-01-3: 自定义 refresh interval BVA (0 and -10 clamped to >= 1 seconds)", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "interval_bva.csv");
        await createAndOpenProject(page, request, "t2-g1-interval-bva", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "间隔边界CSV");
        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "间隔边界CSV").click();
        await selectDropdownByLabel(page, dialog, /数据刷新频率/, "自定义");

        const secInput = dialog.locator("input[type='number']").first();
        await expect(secInput).toBeVisible();

        for (const badVal of ["0", "-10"]) {
          await secInput.fill(badVal);
          await secInput.blur();
          const num = Number(await secInput.inputValue());
          expect(num).toBeGreaterThanOrEqual(1);
        }

        await secInput.fill("5");
        await commitMainDataSourceDialog(dialog);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-01-4: Edit mode does NOT passively poll auto-refresh on /api/mock/json/tick", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await resetMockServer(request);
        await createAndOpenProject(page, request, "t2-g1-no-edit-poll", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^API$/);
        const apiDialog = getSubDialog(page, /连接API/);
        await apiDialog.getByPlaceholder(/https:\/\/ or http:\/\/|http|URL/i).first().fill(`${env.mockUrl}/api/mock/json/tick`);
        await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDialog.getByText(/tick/).first()).toBeVisible({ timeout: 15_000 });
        await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
        await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
        await apiDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(apiDialog).toBeHidden();

        await getConnectionTreeItem(dialog, /apiv2|API/).click();
        await expect(
          dialog.getByText(/数据自动刷新只在项目全屏播放或打开项目链接时才起作用/).first(),
        ).toBeVisible();
        await selectDropdownByLabel(page, dialog, /数据刷新频率/, "每秒");
        await commitMainDataSourceDialog(dialog);

        // Wait for DataRefreshManager's initial mount fetch (runInitial) to settle before measuring
        await expect
          .poll(async () => {
            const res = await request.get(`${env.mockUrl}/api/mock/_requests`);
            return decodeMockRequestsFb(await res.body()).requests.filter(
              (r) => r.path === "/api/mock/json/tick",
            ).length;
          })
          .toBeGreaterThanOrEqual(2);

        const reqBefore = decodeMockRequestsFb(
          await (await request.get(`${env.mockUrl}/api/mock/_requests`)).body(),
        ).requests.filter((r) => r.path === "/api/mock/json/tick").length;

        // Wait 2.5 seconds in edit canvas — no background auto-refresh polling should fire
        await page.waitForTimeout(2_500);
        const reqAfter = decodeMockRequestsFb(
          await (await request.get(`${env.mockUrl}/api/mock/_requests`)).body(),
        ).requests.filter((r) => r.path === "/api/mock/json/tick").length;

        expect(reqAfter).toBe(reqBefore);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-01-5: Read-only 数据明细 grid blocks inline cell editing across File, API & MySQL tables", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const json = dataFixtures.createJsonFixture(undefined, "readonly_bva.json");
        await createAndOpenProject(page, request, "t2-g1-readonly-bva", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addJsonFileSource(page, json.filePath, "只读边界JSON");
        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "只读边界JSON").click();
        await getTableTreeItem(dialog, /readonly_bva|data|table/i).click();

        const firstDataCell = dialog.locator("tbody tr td").filter({ hasText: "华东" }).first();
        await expect(firstDataCell).toBeVisible();
        await firstDataCell.click();
        await firstDataCell.dblclick();
        await expect(dialog.locator("tbody td input, tbody td textarea")).toHaveCount(0);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 2: File & SQLite BVA / Encoding / Corrupt Inputs (5 tests)
  // =========================================================================
  test.describe("Group 2: File & SQLite BVA / Encoding / Corrupt Inputs", () => {
    test("T2-02-1: Empty file submit triggers 请先选择文件 toast across Excel, CSV, JSON & SQLite", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t2-g2-empty-file", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        for (const [cardRe, titleRe] of [
          [/^Excel$/, /连接Excel/],
          [/^CSV$/, /连接CSV/],
          [/^JSON$/, /连接JSON/],
          [/SQLite数据库/, /连接sqlite/i],
        ] as const) {
          await selectConnectorCard(dialog, cardRe);
          const sub = getSubDialog(page, titleRe);
          await expect(sub).toBeVisible();
          await sub.getByRole("button", { name: "确定", exact: true }).first().click();
          await expect(page.getByText("请先选择文件").first()).toBeVisible();
          await expect(sub).toBeVisible();
          await sub.getByRole("button", { name: "取消", exact: true }).first().click();
          await expect(sub).toBeHidden();
        }

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-02-2: Non-UTF-8 GBK CSV rejected cleanly with UTF-8 encoding error", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page, {
        allowedConsolePatterns: [/Failed to load resource/i, /400|422|500|UTF-8/i],
        allowed5xxPatterns: ["/api/data-file"],
      });
      try {
        const gbkCsv = dataFixtures.createNonUtf8CsvFixture(undefined, "gbk_invalid.csv");
        await createAndOpenProject(page, request, "t2-g2-gbk-csv", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^CSV$/);
        const sub = getSubDialog(page, /连接CSV/);
        await sub.locator('input[type="file"]').first().setInputFiles(gbkCsv.filePath);
        await sub.getByRole("button", { name: "确定", exact: true }).first().click();

        const gbkErr = page
          .locator(ERROR_CONTAINER_SELECTOR)
          .filter({ hasText: /UTF-8|编码|解析失败|解码失败|无效/i })
          .or(
            page.getByText(
              /非\s*UTF-8|UTF-8.*(?:错误|失败|无效)|编码(?:错误|失败|不支持|无效)|解析失败|解码失败|Invalid UTF-8/i,
            ),
          )
          .first();
        await expect(gbkErr).toBeVisible({ timeout: 10_000 });
        await expect(sub).toBeVisible();
        await sub.getByRole("button", { name: "取消", exact: true }).first().click();

        expect(errorGate.getErrors().filter((e) => e.kind === "pageerror")).toHaveLength(0);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-02-3: 0-byte CSV, header-only CSV & empty-sheet XLSX produce safe 0-row tables", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const emptyCsv = dataFixtures.createEmptyCsvFixture(undefined, "zero_bytes.csv", false);
        const headerCsv = dataFixtures.createEmptyCsvFixture(undefined, "header_only.csv", true);
        const emptyXlsx = dataFixtures.createEmptySheetXlsx(undefined, "empty_sheet.xlsx");

        await createAndOpenProject(page, request, "t2-g2-empty-tables", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, emptyCsv.filePath, "空字节CSV");
        await addCsvFileSource(page, headerCsv.filePath, "仅表头CSV");

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^Excel$/);
        const sub = getSubDialog(page, /连接Excel/);
        await fillFieldByLabel(sub, /连接名称/, "空SheetExcel");
        await sub.locator('input[type="file"]').first().setInputFiles(emptyXlsx.filePath);
        await sub.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(sub).toBeHidden();

        await getConnectionTreeItem(dialog, "仅表头CSV").click();
        await getTableTreeItem(dialog, /header_only|Sheet1|data/i).click();
        await expect(dialog.getByText(/全部\s*0\s*条/).first()).toBeVisible();
        await expect(dialog.getByText("region").first()).toBeVisible();
        await commitMainDataSourceDialog(dialog);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-02-4: Malformed JSON and corrupt .xlsx / .xls / .db files fail gracefully", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page, {
        allowedConsolePatterns: [/Failed to load resource/i, /400|422|500/i],
        allowed5xxPatterns: ["/api/data-file", "/api/data-db"],
      });
      try {
        const badJson = dataFixtures.createMalformedJsonFixture(undefined, "bad.json");
        const badXlsx = dataFixtures.createCorruptXlsx(undefined, "bad.xlsx");
        const badXls = dataFixtures.createCorruptXls(undefined, "bad.xls");
        const badDb = dataFixtures.createCorruptSqliteFixture(undefined, "bad.db");

        await createAndOpenProject(page, request, "t2-g2-corrupt-files", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        for (const [cardRe, titleRe, filePath] of [
          [/^JSON$/, /连接JSON/, badJson.filePath],
          [/^Excel$/, /连接Excel/, badXlsx.filePath],
          [/^Excel$/, /连接Excel/, badXls.filePath],
          [/SQLite数据库/, /连接sqlite/i, badDb.filePath],
        ] as const) {
          await selectConnectorCard(dialog, cardRe);
          const sub = getSubDialog(page, titleRe);
          await sub.locator('input[type="file"]').first().setInputFiles(filePath);
          await sub.getByRole("button", { name: "确定", exact: true }).first().click();

          const corruptErr = page
            .locator(ERROR_CONTAINER_SELECTOR)
            .filter({
              hasText: /解析失败|文件损坏|无效.*文件|读取失败|不支持.*文件|Invalid|Corrupt|格式错误|格式无效|失败|错误/i,
            })
            .or(
              page.getByText(
                /解析失败|文件损坏|无效.*文件|读取失败|不支持.*文件|Invalid|Corrupt/i,
              ),
            )
            .first();
          await expect(corruptErr).toBeVisible({ timeout: 10_000 });
          await expect(sub).toBeVisible();
          await sub.getByRole("button", { name: "取消", exact: true }).first().click();
          await expect(sub).toBeHidden();
        }

        expect(errorGate.getErrors().filter((e) => e.kind === "pageerror")).toHaveLength(0);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-02-5: Large 1500-row multi-sheet XLSX displays bounded preview (M < 1500) without UI freeze", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const largeXlsx = dataFixtures.createLargeXlsx(undefined, "large_1500.xlsx", 1500);
        await createAndOpenProject(page, request, "t2-g2-large-xlsx", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^Excel$/);
        const sub = getSubDialog(page, /连接Excel/);
        await fillFieldByLabel(sub, /连接名称/, "大表1500行");
        await sub.locator('input[type="file"]').first().setInputFiles(largeXlsx.filePath);
        await sub.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(sub).toBeHidden();

        await getConnectionTreeItem(dialog, "大表1500行").click();
        await getTableTreeItem(dialog, /LargeMetrics/).click();
        const banner = dialog.getByText(/全部\s*1500\s*条，预览\s*\d+\s*条/).first();
        await expect(banner).toBeVisible();
        const bannerText = await banner.innerText();
        const match = bannerText.match(/预览\s*(\d+)\s*条/);
        expect(match?.[1]).toBeTruthy();
        const previewCount = Number(match![1]);
        expect(previewCount).toBeGreaterThan(0);
        expect(previewCount).toBeLessThan(1500);

        await commitMainDataSourceDialog(dialog);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 3: API Connector BVA, Auth, SSRF & Script Errors (5 tests)
  // =========================================================================
  test.describe("Group 3: API Connector BVA, Auth, SSRF & Script Errors", () => {
    test("T2-03-1: Empty API URL on 发送 displays 请输入API地址 and blocks 下一步", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t2-g3-empty-url", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^API$/);
        const apiDialog = getSubDialog(page, /连接API/);

        await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDialog.getByText("请输入API地址").first()).toBeVisible();

        const nextBtn = apiDialog.getByRole("button", { name: "下一步", exact: true }).first();
        if (await nextBtn.isEnabled()) {
          await nextBtn.click();
          await expect(apiDialog.getByText("请输入API地址").first()).toBeVisible();
        } else {
          await expect(nextBtn).toBeDisabled();
        }

        await apiDialog.getByRole("button", { name: "取消", exact: true }).first().click();
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-03-2: HTTP 500, 401, non-JSON & corrupt FlatBuffers handled gracefully without uncaught errors", async ({
      page,
      request,
    }) => {
      const env = getRuntimeEnv();
      const errorGate = attachErrorGate(page, {
        allowed5xxPatterns: ["/api/mock/error-500", "/api/data-proxy"],
        allowedConsolePatterns: [/400|401|422|500|502|Failed to load resource/i],
      });
      try {
        await createAndOpenProject(page, request, "t2-g3-http-errors", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^API$/);
        const apiDialog = getSubDialog(page, /连接API/);
        const urlInput = apiDialog.getByPlaceholder(/https:\/\/ or http:\/\/|http|URL/i).first();

        await urlInput.fill(`${env.mockUrl}/api/mock/error-500`);
        await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDialog.getByText(/500|错误|失败|Mock upstream/).first()).toBeVisible({ timeout: 15_000 });

        await urlInput.fill(`${env.mockUrl}/api/mock/json/protected?mode=bearer`);
        await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDialog.getByText(/401|Unauthorized|错误|失败/).first()).toBeVisible({ timeout: 15_000 });

        await urlInput.fill(`${env.mockUrl}/api/mock/json/non-json`);
        await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDialog.getByText(/NOT_JSON_RESPONSE|非JSON|解析失败/).first()).toBeVisible({ timeout: 15_000 });

        await urlInput.fill(`${env.mockUrl}/api/mock/bad-flatbuffer`);
        await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDialog.getByText(/解析失败|无效|错误|失败/).first()).toBeVisible({ timeout: 15_000 });

        await apiDialog.getByRole("button", { name: "取消", exact: true }).first().click();
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-03-3: SSRF URLs blocked 403 by /api/data-proxy and surfaced safely in 连接API", async ({
      page,
      request,
    }) => {
      const env = getRuntimeEnv();
      const errorGate = attachErrorGate(page, {
        allowedConsolePatterns: [/403|Forbidden/],
      });
      try {
        await createAndOpenProject(page, request, "t2-g3-ssrf", {
          viaApi: true,
          trackIds: createdIds,
        });

        for (const ssrfUrl of [
          "http://169.254.169.254/latest/meta-data",
          "http://10.0.0.1/secret",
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
          expect(res.status(), `SSRF URL ${ssrfUrl} must return 403`).toBe(403);
        }

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^API$/);
        const apiDialog = getSubDialog(page, /连接API/);
        await apiDialog.getByPlaceholder(/https:\/\/ or http:\/\/|http|URL/i).first().fill("http://169.254.169.254/latest/meta-data");
        await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDialog.getByText(/403|禁止|拒绝|不允许|SSRF|失败/).first()).toBeVisible({ timeout: 15_000 });

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-03-4: Nested object [object Object] vs JSONPath recovery, invalid $.nonexistent & last-table delete disabled", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t2-g3-jsonpath-bva", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^API$/);
        const apiDialog = getSubDialog(page, /连接API/);
        await apiDialog.getByPlaceholder(/https:\/\/ or http:\/\/|http|URL/i).first().fill(`${env.mockUrl}/api/mock/json/sales`);
        await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDialog.getByText("华东").first()).toBeVisible({ timeout: 15_000 });

        await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
        const jpCheckbox = apiDialog.getByRole("checkbox", { name: /使用JSONPath解析/ }).or(
          apiDialog.locator("label").filter({ hasText: /使用JSONPath解析/ }).locator('input[type="checkbox"]'),
        ).first();
        await jpCheckbox.check();

        // Last table delete button must be disabled when only 1 table exists
        const deleteTableBtn = apiDialog.locator("button[aria-label*='删除表'], button[title*='删除'], button[aria-label*='删除']").first();
        await expect(deleteTableBtn).toBeVisible();
        await expect(deleteTableBtn).toBeDisabled();

        // Invalid JSONPath produces 0 rows safely without crash
        await apiDialog.getByRole("button", { name: /添加空字段/ }).first().click();
        const rootPathInput = apiDialog.getByLabel("根路径").first();
        await expect(rootPathInput).toBeVisible();
        await rootPathInput.fill("$.nonexistent[999]");
        const pathInputs = apiDialog.locator('input[placeholder*="路径"], input[placeholder*="$."]');
        await expect(pathInputs.last()).toBeVisible();
        await pathInputs.last().fill("$.nonexistent[999]");
        await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
        await expect(apiDialog.getByText(/数据预览/).first()).toBeVisible();
        await expect(apiDialog.getByText("暂无数据行").first()).toBeVisible();
        await expect(apiDialog.locator("tbody tr")).toHaveCount(1);
        await expect(apiDialog.getByRole("button", { name: /\(0\)/ }).first()).toBeVisible();
        await expect(apiDialog).not.toContainText("NaN");

        await apiDialog.getByRole("button", { name: "取消", exact: true }).first().click();
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-03-5: pm.* script syntax/runtime error caught cleanly & missing {:param} fallback", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t2-g3-script-err", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^API$/);
        const apiDialog = getSubDialog(page, /连接API/);
        await apiDialog.getByPlaceholder(/https:\/\/ or http:\/\/|http|URL/i).first().fill(`${env.mockUrl}/api/mock/json/sales?region={:missingParam}`);

        await apiDialog.getByRole("tab", { name: /^脚本$/ }).or(apiDialog.getByText("脚本", { exact: true })).first().click();
        await apiDialog.getByText("Pre-request", { exact: true }).first().click();
        const preEditor = apiDialog.locator("textarea, [contenteditable='true']").first();
        await preEditor.fill("throw new Error('intentional syntax/runtime test error');");

        await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDialog.getByText(/intentional syntax\/runtime test error|脚本.*错误|失败/).first()).toBeVisible({ timeout: 10_000 });

        // Clear broken script and verify missing {:missingParam} resolves safely
        await preEditor.fill("");
        await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDialog.getByText("records").first()).toBeVisible({ timeout: 15_000 });

        await apiDialog.getByRole("button", { name: "取消", exact: true }).first().click();
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 4: WebSocket BVA & Constraints (5 tests)
  // =========================================================================
  test.describe("Group 4: WebSocket BVA & Constraints", () => {
    test("T2-04-1: Empty/invalid WebSocket URL shows 请输入正确的URL and recovers on valid URL", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t2-g4-ws-url", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /WebSocket/i);
        const wsDialog = getSubDialog(page, /添加Websocket连接/);
        await selectDropdownByLabel(page, wsDialog, /^协议$/, "Ws");
        await wsDialog.getByRole("button", { name: /添加字段/ }).first().click();
        await wsDialog.getByLabel("字段名 1", { exact: true }).fill("id");
        await wsDialog.getByLabel("数据字段名 1", { exact: true }).fill("id");

        // Empty URL
        await wsDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(wsDialog.getByText("请输入正确的URL").first()).toBeVisible();

        // Wrong protocol scheme for Ws
        await fillFieldByLabel(wsDialog, /url/i, "http://invalid-scheme");
        await wsDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(wsDialog.getByText("请输入正确的URL").first()).toBeVisible();

        // Recover with valid ws:// URL
        await fillFieldByLabel(wsDialog, /url/i, env.wsJsonPullUrl ?? env.wsMockUrl.replace("/ws/stream", "/ws/json-pull"));
        await wsDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(wsDialog).toBeHidden();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-04-2: {:param} in WebSocket requires 模式 = 主动拉取数据 constraint validation", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t2-g4-ws-param-rule", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /WebSocket/i);
        const wsDialog = getSubDialog(page, /添加Websocket连接/);
        await selectDropdownByLabel(page, wsDialog, /^协议$/, "Ws");
        await selectDropdownByLabel(page, wsDialog, /^模式$/, "等待推送数据");
        await fillFieldByLabel(wsDialog, /url/i, `${env.wsJsonPushUrl ?? env.wsMockUrl}?region={:regionParam}`);
        await wsDialog.getByRole("button", { name: /添加字段/ }).first().click();
        await wsDialog.getByLabel("字段名 1", { exact: true }).fill("id");
        await wsDialog.getByLabel("数据字段名 1", { exact: true }).fill("id");
        await wsDialog.getByRole("button", { name: "确定", exact: true }).first().click();

        const wsParamErr = page
          .locator(ERROR_CONTAINER_SELECTOR)
          .filter({ hasText: /仅.*主动拉取|主动拉取.*支持|不支持.*参数|\{:param\}|参数/ })
          .or(
            page.getByText(
              /仅.*主动拉取|主动拉取.*支持|不支持.*参数|\{:param\}.*主动拉取/,
            ),
          )
          .first();
        await expect(wsParamErr).toBeVisible({ timeout: 10_000 });
        await expect(wsDialog).toBeVisible();
        await wsDialog.getByRole("button", { name: "取消", exact: true }).first().click();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-04-3: Switching 模式 between 主动拉取数据 and 等待推送数据 toggles 事件名/事件参数 vs 表名/数据响应", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t2-g4-ws-toggle", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /WebSocket/i);
        const wsDialog = getSubDialog(page, /添加Websocket连接/);

        await selectDropdownByLabel(page, wsDialog, /^模式$/, "主动拉取数据");
        await expect(wsDialog.getByText("事件名", { exact: true }).first()).toBeVisible();
        await expect(wsDialog.getByText("事件参数", { exact: true }).first()).toBeVisible();
        await expect(wsDialog.getByText("数据响应", { exact: true })).toHaveCount(0);

        await selectDropdownByLabel(page, wsDialog, /^模式$/, "等待推送数据");
        await expect(wsDialog.getByText("数据响应", { exact: true }).first()).toBeVisible();
        await expect(wsDialog.getByText("表名", { exact: true }).first()).toBeVisible();
        await expect(wsDialog.getByText("事件参数", { exact: true })).toHaveCount(0);

        await wsDialog.getByRole("button", { name: "取消", exact: true }).first().click();
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-04-4: WebSocket 累积更新 最大数据量=3 enforces FIFO cap on streaming frames", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t2-g4-ws-fifo", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /WebSocket/i);
        const wsDialog = getSubDialog(page, /添加Websocket连接/);
        await fillFieldByLabel(wsDialog, /连接名称/, "WS_FIFO_CAP");
        await selectDropdownByLabel(page, wsDialog, /^协议$/, "Ws");
        await selectDropdownByLabel(page, wsDialog, /^模式$/, "等待推送数据");
        await selectDropdownByLabel(page, wsDialog, /数据响应/, "累积更新");
        await fillFieldByLabel(wsDialog, /最大数据量/, "3");
        await fillFieldByLabel(wsDialog, /url/i, env.wsJsonPushUrl ?? env.wsMockUrl.replace("/ws/stream", "/ws/json-push"));
        await wsDialog.getByRole("button", { name: /添加字段/ }).first().click();
        await wsDialog.getByLabel("字段名 1", { exact: true }).fill("id");
        await wsDialog.getByLabel("数据字段名 1", { exact: true }).fill("id");
        await wsDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(wsDialog).toBeHidden();
        await commitMainDataSourceDialog(dialog);

        // DataRefreshManager subscribes to live WS frames once committed
        await page.waitForTimeout(2_000);
        const reopened = await openEditDataDialog(page);
        await getConnectionTreeItem(reopened, "WS_FIFO_CAP").click();
        await getTableTreeItem(reopened, /table/).click();
        await expect
          .poll(async () => reopened.locator("tbody tr").count(), { timeout: 10_000 })
          .toBeGreaterThan(0);
        const rowCount = await reopened.locator("tbody tr").count();
        expect(rowCount).toBeLessThanOrEqual(3);
        expect(rowCount).toBeGreaterThan(0);

        await commitMainDataSourceDialog(reopened);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-04-5: Closed-port WebSocket URL fails cleanly without uncaught page errors", async ({
      page,
      request,
    }) => {
      const closedPort = await getClosedPort();
      const errorGate = attachErrorGate(page, {
        allowedConsolePatterns: [/WebSocket connection to .* failed/i],
      });
      try {
        await createAndOpenProject(page, request, "t2-g4-ws-closed", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /WebSocket/i);
        const wsDialog = getSubDialog(page, /添加Websocket连接/);
        await fillFieldByLabel(wsDialog, /连接名称/, "WS关闭端口");
        await selectDropdownByLabel(page, wsDialog, /^协议$/, "Ws");
        await fillFieldByLabel(wsDialog, /url/i, `ws://127.0.0.1:${closedPort}/ws`);
        await wsDialog.getByRole("button", { name: /添加字段/ }).first().click();
        await wsDialog.getByLabel("字段名 1", { exact: true }).fill("id");
        await wsDialog.getByLabel("数据字段名 1", { exact: true }).fill("id");
        await wsDialog.getByRole("button", { name: /测试连接\/预览/ }).first().click();

        const wsCloseErr = page
          .locator(ERROR_CONTAINER_SELECTOR)
          .filter({ hasText: /连接失败|无法连接|断开|WebSocket.*错误|refused|failed|错误|失败/i })
          .or(page.getByText(/连接失败|无法连接|断开|WebSocket.*错误|refused|failed/i))
          .first();
        await expect(wsCloseErr).toBeVisible({ timeout: 10_000 });
        await wsDialog.getByRole("button", { name: "取消", exact: true }).first().click();
        expect(errorGate.getErrors().filter((e) => e.kind === "pageerror")).toHaveLength(0);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 5: Webhook & PostMessage BVA & FIFO Caps (5 tests)
  // =========================================================================
  test.describe("Group 5: Webhook & PostMessage BVA & FIFO Caps", () => {
    test("T2-05-1: Webhook submit without defined fields triggers 请先定义表格字段 toast", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t2-g5-wh-empty", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /Webhook/i);
        const whDialog = getSubDialog(page, /添加Webhook连接/);
        await whDialog.getByRole("button", { name: "确认", exact: true }).first().click();

        await expect(page.getByText("请先定义表格字段").first()).toBeVisible();
        await expect(whDialog).toBeVisible();
        await whDialog.getByRole("button", { name: "取消", exact: true }).first().click();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-05-2: Webhook 累积更新 maxRows=3 FIFO eviction & malformed POST handling", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t2-g5-wh-fifo", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /Webhook/i);
        const whDialog = getSubDialog(page, /添加Webhook连接/);
        await fillFieldByLabel(whDialog, /连接名称/, "WH_FIFO_3");
        await selectDropdownByLabel(page, whDialog, /数据响应/, "累积更新");
        await fillFieldByLabel(whDialog, /最大数据量/, "3");

        const webhookUrl = await whDialog
          .locator("label, span, div")
          .filter({ hasText: /^url$/i })
          .locator("xpath=following::input[1]")
          .first()
          .inputValue();

        await whDialog.getByRole("button", { name: /添加字段/ }).first().click();
        await whDialog.getByLabel("字段名 1", { exact: true }).fill("code");
        await whDialog.getByLabel("数据字段名 1", { exact: true }).fill("code");
        await whDialog.getByRole("button", { name: "确认", exact: true }).first().click();
        await expect(whDialog).toBeHidden();
        await commitMainDataSourceDialog(dialog);

        for (const code of ["R1", "R2", "R3", "R4", "R5"]) {
          const r = await sendWebhookPayload(request, webhookUrl, { table: [{ code }] });
          expect(r.status()).toBe(200);
        }

        // Send malformed JSON directly to webhook URL — must return 400 cleanly without crashing
        const badRes = await request.post(webhookUrl, {
          headers: { "Content-Type": "application/json" },
          data: Buffer.from("{malformed"),
        });
        expect(badRes.status()).toBe(400);

        const reopened = await openEditDataDialog(page);
        await getConnectionTreeItem(reopened, "WH_FIFO_3").click();
        await getTableTreeItem(reopened, /table/).click();
        await expect(reopened.getByText("R3").first()).toBeVisible({ timeout: 10_000 });
        await expect(reopened.getByText("R5").first()).toBeVisible();
        await expect(reopened.getByText("R1")).toHaveCount(0);
        await expect(reopened.getByText("R2")).toHaveCount(0);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-05-3: PostMessage empty table name triggers 表名不能为空 toast", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t2-g5-pm-empty-tbl", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /PostMessage/i);
        const pmDialog = getSubDialog(page, /postMessageTips|PostMessage/);
        await fillFieldByLabel(pmDialog, /表名/, "");
        await pmDialog.getByRole("button", { name: "确定", exact: true }).first().click();

        await expect(page.getByText("表名不能为空").first()).toBeVisible();
        await pmDialog.getByRole("button", { name: "取消", exact: true }).first().click();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-05-4: PostMessage submit without defined fields triggers 请先定义表格字段 toast", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t2-g5-pm-empty-fields", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /PostMessage/i);
        const pmDialog = getSubDialog(page, /postMessageTips|PostMessage/);
        await pmDialog.getByRole("button", { name: "确定", exact: true }).first().click();

        await expect(page.getByText("请先定义表格字段").first()).toBeVisible();
        await pmDialog.getByRole("button", { name: "取消", exact: true }).first().click();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-05-5: PostMessage 累积更新 maxRows=3 FIFO eviction & mismatched linkId ignored", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t2-g5-pm-fifo", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /PostMessage/i);
        const pmDialog = getSubDialog(page, /postMessageTips|PostMessage/);
        await fillFieldByLabel(pmDialog, /连接名称/, "PM_FIFO_3");
        await selectDropdownByLabel(page, pmDialog, /数据响应/, "累积更新");
        await fillFieldByLabel(pmDialog, /最大数据量/, "3");

        const linkId = await pmDialog.getByLabel("linkId", { exact: true }).inputValue();

        await pmDialog.getByRole("button", { name: /添加字段/ }).first().click();
        await pmDialog.getByLabel("字段名 1", { exact: true }).fill("item");
        await pmDialog.getByLabel("数据字段名 1", { exact: true }).fill("item");
        await pmDialog.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(pmDialog).toBeHidden();
        await commitMainDataSourceDialog(dialog);

        // Mismatched linkId must be ignored
        await dispatchPostMessage(page, { linkId: "WRONG_LINK_ID", table: [{ item: "WRONG" }] });
        for (const item of ["PM1", "PM2", "PM3", "PM4", "PM5"]) {
          await dispatchPostMessage(page, { linkId, table: [{ item }] });
        }

        const reopened = await openEditDataDialog(page);
        await getConnectionTreeItem(reopened, "PM_FIFO_3").click();
        await getTableTreeItem(reopened, /table/).click();
        await expect(reopened.getByText("PM3").first()).toBeVisible();
        await expect(reopened.getByText("PM5").first()).toBeVisible();
        await expect(reopened.getByText("PM1")).toHaveCount(0);
        await expect(reopened.getByText("WRONG")).toHaveCount(0);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 6: MySQL Real-DB BVA & Negative (5 tests)
  // =========================================================================
  test.describe("Group 6: MySQL Real-DB BVA & Negative", () => {
    test("T2-06-1: MySQL empty password on 连接 triggers 请输入密码 validation error", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t2-g6-mysql-nopass", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /Mysql数据库/);
        const sub = getSubDialog(page, /连接Mysql/);
        await fillFieldByLabel(sub, /主机号/, MYSQL_FIXTURE_HOST);
        await fillFieldByLabel(sub, /端口号/, MYSQL_FIXTURE_PORT);
        await fillFieldByLabel(sub, /用户名/, MYSQL_FIXTURE_USER);
        await fillFieldByLabel(sub, /密码/, "");
        await sub.getByRole("button", { name: "连接", exact: true }).first().click();

        await expect(sub.getByText("请输入密码").first()).toBeVisible();
        await sub.getByRole("button", { name: "取消", exact: true }).first().click();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-06-2: MySQL closed port via getClosedPort() surfaces connection error cleanly", async ({
      page,
      request,
    }) => {
      const closedPort = await getClosedPort();
      const errorGate = attachErrorGate(page, {
        allowedConsolePatterns: [/Failed to load resource/i, /400|401|500|502/i],
        allowed5xxPatterns: ["/api/data-db/"],
      });
      try {
        await createAndOpenProject(page, request, "t2-g6-mysql-closed", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /Mysql数据库/);
        const sub = getSubDialog(page, /连接Mysql/);
        await fillFieldByLabel(sub, /主机号/, MYSQL_FIXTURE_HOST);
        await fillFieldByLabel(sub, /端口号/, String(closedPort));
        await fillFieldByLabel(sub, /用户名/, MYSQL_FIXTURE_USER);
        await fillFieldByLabel(sub, /密码/, MYSQL_FIXTURE_PASS);
        await sub.getByRole("button", { name: "连接", exact: true }).first().click();

        const closedErr = sub
          .locator(ERROR_CONTAINER_SELECTOR)
          .or(page.locator(ERROR_CONTAINER_SELECTOR))
          .filter({ hasText: /连接失败|拒绝连接|Connection refused|无法连接|失败|错误/i })
          .or(sub.getByText(/连接失败|拒绝连接|Connection refused|无法连接/i))
          .first();
        await expect(closedErr).toBeVisible({ timeout: 10_000 });
        await sub.getByRole("button", { name: "取消", exact: true }).first().click();

        expect(errorGate.getErrors().filter((e) => e.kind === "pageerror")).toHaveLength(0);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-06-3: MySQL wrong password surfaces authentication error cleanly", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page, {
        allowedConsolePatterns: [/Failed to load resource/i, /400|401|500|502/i],
        allowed5xxPatterns: ["/api/data-db/"],
      });
      try {
        await createAndOpenProject(page, request, "t2-g6-mysql-badauth", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /Mysql数据库/);
        const sub = getSubDialog(page, /连接Mysql/);
        await fillFieldByLabel(sub, /主机号/, MYSQL_FIXTURE_HOST);
        await fillFieldByLabel(sub, /端口号/, MYSQL_FIXTURE_PORT);
        await fillFieldByLabel(sub, /用户名/, MYSQL_FIXTURE_USER);
        await fillFieldByLabel(sub, /密码/, "wrong-password-e2e");
        await sub.getByRole("button", { name: "连接", exact: true }).first().click();

        const authErr = sub
          .locator(ERROR_CONTAINER_SELECTOR)
          .or(page.locator(ERROR_CONTAINER_SELECTOR))
          .filter({ hasText: /Access denied|密码|认证|连接失败|失败|错误/i })
          .or(sub.getByText(/Access denied|密码错误|认证失败|连接失败|登录失败/i))
          .first();
        await expect(authErr).toBeVisible({ timeout: 10_000 });
        await sub.getByRole("button", { name: "取消", exact: true }).first().click();

        expect(errorGate.getErrors().filter((e) => e.kind === "pageerror")).toHaveLength(0);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-06-4: MySQL invalid SQL, non-existent table & destructive DROP TABLE rejected cleanly", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page, {
        allowedConsolePatterns: [/Failed to load resource/i, /400|401|500|502/i],
        allowed5xxPatterns: ["/api/data-db/"],
      });
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t2-g6-mysql-badsql", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /Mysql数据库/);
        const sub = getSubDialog(page, /连接Mysql/);
        await fillFieldByLabel(sub, /主机号/, MYSQL_FIXTURE_HOST);
        await fillFieldByLabel(sub, /端口号/, MYSQL_FIXTURE_PORT);
        await fillFieldByLabel(sub, /用户名/, MYSQL_FIXTURE_USER);
        await fillFieldByLabel(sub, /密码/, MYSQL_FIXTURE_PASS);
        await sub.getByRole("button", { name: "连接", exact: true }).first().click();
        await selectDropdownByLabel(page, sub, /数据库/, env.fixtureDbName);

        await sub.getByText("SQL", { exact: true }).first().click();
        await sub.getByRole("button", { name: /添加SQL语句/ }).first().click();
        const sqlEditor = sub.locator("textarea").first();

        for (const badSql of [
          "SELECT * FROM table_does_not_exist",
          "SELEC BROKEN SYNTAX",
          "DROP TABLE sales_records",
        ]) {
          await sqlEditor.fill(badSql);
          await sub.getByRole("button", { name: /预览/ }).first().click();
          const sqlErr = sub
            .locator(ERROR_CONTAINER_SELECTOR)
            .or(page.locator(ERROR_CONTAINER_SELECTOR))
            .filter({ hasText: /失败|错误|仅支持|只读|doesn't exist|syntax/i })
            .or(sub.getByText(/执行失败|查询失败|仅支持|只读|doesn't exist|syntax/i))
            .first();
          await expect(sqlErr).toBeVisible({ timeout: 10_000 });
        }

        // Verify sales_records still intact via valid SELECT
        await sqlEditor.fill("SELECT region FROM sales_records LIMIT 1");
        await sub.getByRole("button", { name: /预览/ }).first().click();
        await expect(sub.getByText("华东").first()).toBeVisible({ timeout: 10_000 });

        await sub.getByRole("button", { name: "取消", exact: true }).first().click();
        expect(errorGate.getErrors().filter((e) => e.kind === "pageerror")).toHaveLength(0);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-06-5: MySQL empty_log & WHERE 1=0 query preserve column headers with 全部0条 rows", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t2-g6-mysql-empty", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /Mysql数据库/);
        const sub = getSubDialog(page, /连接Mysql/);
        await fillFieldByLabel(sub, /连接名称/, "MySQL空表");
        await fillFieldByLabel(sub, /主机号/, MYSQL_FIXTURE_HOST);
        await fillFieldByLabel(sub, /端口号/, MYSQL_FIXTURE_PORT);
        await fillFieldByLabel(sub, /用户名/, MYSQL_FIXTURE_USER);
        await fillFieldByLabel(sub, /密码/, MYSQL_FIXTURE_PASS);
        await sub.getByRole("button", { name: "连接", exact: true }).first().click();
        await selectDropdownByLabel(page, sub, /数据库/, env.fixtureDbName);

        await sub.getByText("empty_log", { exact: true }).first().click();
        await sub.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(sub).toBeHidden();

        await getConnectionTreeItem(dialog, "MySQL空表").click();
        await getTableTreeItem(dialog, /empty_log/).click();
        await expect(dialog.getByText(/全部\s*0\s*条/).first()).toBeVisible();
        await expect(dialog.getByText("level").first()).toBeVisible();
        await expect(dialog.getByText("message").first()).toBeVisible();

        await commitMainDataSourceDialog(dialog);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 7: PG / MSSQL / MongoDB / InfluxDB BVA & Protocol Doubles (5 tests)
  // =========================================================================
  test.describe("Group 7: PG / MSSQL / MongoDB / InfluxDB BVA & Protocol Doubles", () => {
    test("T2-07-1: PG empty credentials, 默认数据库 fallback & rejectAuth mock error", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page, {
        allowedConsolePatterns: [/Failed to load resource/i, /400|401|500|502/i],
        allowed5xxPatterns: ["/api/data-db/"],
      });
      const pgMock = await startPostgresMockServer({ rejectAuth: true });
      try {
        await createAndOpenProject(page, request, "t2-g7-pg-neg", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /Pgsql数据库/);
        const sub = getSubDialog(page, /连接Pgsql/);

        await sub.getByRole("button", { name: "连接", exact: true }).first().click();
        await expect(sub.getByText(/请输入密码|密码不能为空/).first()).toBeVisible();

        await fillFieldByLabel(sub, /主机号/, pgMock.host);
        await fillFieldByLabel(sub, /端口号/, String(pgMock.port));
        await fillFieldByLabel(sub, /密码/, "wrong");
        const defaultDb = sub.getByPlaceholder(/请输入默认数据库/).first();
        await defaultDb.fill("analytics_db");
        await sub.getByRole("button", { name: "连接", exact: true }).first().click();

        const pgErr = sub
          .locator(ERROR_CONTAINER_SELECTOR)
          .or(page.locator(ERROR_CONTAINER_SELECTOR))
          .filter({ hasText: /password authentication failed|认证|连接失败|失败|错误/i })
          .or(sub.getByText(/password authentication failed|认证失败|连接失败|登录失败/i))
          .first();
        await expect(pgErr).toBeVisible({ timeout: 10_000 });
        await sub.getByRole("button", { name: "取消", exact: true }).first().click();

        expect(errorGate.getErrors().filter((e) => e.kind === "pageerror")).toHaveLength(0);
        errorGate.assertClean();
      } finally {
        await pgMock.stop();
        errorGate.detach();
      }
    });

    test("T2-07-2: MSSQL invalid port & rejectLogin mock server failure handling", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page, {
        allowedConsolePatterns: [/Failed to load resource/i, /400|401|500|502/i],
        allowed5xxPatterns: ["/api/data-db/"],
      });
      const mssqlMock = await startMssqlMockServer({ rejectLogin: true });
      try {
        await createAndOpenProject(page, request, "t2-g7-mssql-neg", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /SQL Server数据库/);
        const sub = getSubDialog(page, /连接SQL Server/);

        await fillFieldByLabel(sub, /端口号/, "99999");
        await fillFieldByLabel(sub, /密码/, "Pass123!");
        await sub.getByRole("button", { name: "连接", exact: true }).first().click();
        const portErr = sub
          .locator(ERROR_CONTAINER_SELECTOR)
          .or(page.locator(ERROR_CONTAINER_SELECTOR))
          .filter({ hasText: /端口|无效|失败|错误/i })
          .or(sub.getByText(/无效端口|端口.*(?:无效|超范围|错误|非法|1.*65535)|连接失败|参数错误/i))
          .first();
        await expect(portErr).toBeVisible({ timeout: 10_000 });

        await fillFieldByLabel(sub, /主机号/, mssqlMock.host);
        await fillFieldByLabel(sub, /端口号/, String(mssqlMock.port));
        await sub.getByRole("button", { name: "连接", exact: true }).first().click();
        const loginErr = sub
          .locator(ERROR_CONTAINER_SELECTOR)
          .or(page.locator(ERROR_CONTAINER_SELECTOR))
          .filter({ hasText: /Login failed|登录|认证|连接失败|失败|错误/i })
          .or(sub.getByText(/Login failed|登录失败|认证失败|连接失败/i))
          .first();
        await expect(loginErr).toBeVisible({ timeout: 10_000 });

        await sub.getByRole("button", { name: "取消", exact: true }).first().click();
        expect(errorGate.getErrors().filter((e) => e.kind === "pageerror")).toHaveLength(0);
        errorGate.assertClean();
      } finally {
        await mssqlMock.stop();
        errorGate.detach();
      }
    });

    test("T2-07-3: MongoDB rejectAuth mock error & empty collection search filter", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page, {
        allowedConsolePatterns: [/Failed to load resource/i, /400|401|500|502/i],
        allowed5xxPatterns: ["/api/data-db/"],
      });
      const mongoFail = await startMongoMockServer({ rejectAuth: true });
      const mongoOk = await startMongoMockServer({ rejectAuth: false });
      try {
        await createAndOpenProject(page, request, "t2-g7-mongo-neg", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /MongoDB数据库/);
        const sub = getSubDialog(page, /连接MongoDB/);

        await fillFieldByLabel(sub, /主机号/, mongoFail.host);
        await fillFieldByLabel(sub, /端口号/, String(mongoFail.port));
        await fillFieldByLabel(sub, /用户名/, "admin");
        await fillFieldByLabel(sub, /密码/, "badpass");
        await sub.getByRole("button", { name: "连接", exact: true }).first().click();
        const mongoErr = sub
          .locator(ERROR_CONTAINER_SELECTOR)
          .or(page.locator(ERROR_CONTAINER_SELECTOR))
          .filter({ hasText: /Authentication failed|认证|连接失败|失败|错误/i })
          .or(sub.getByText(/Authentication failed|认证失败|连接失败|登录失败/i))
          .first();
        await expect(mongoErr).toBeVisible({ timeout: 10_000 });

        await fillFieldByLabel(sub, /主机号/, mongoOk.host);
        await fillFieldByLabel(sub, /端口号/, String(mongoOk.port));
        await fillFieldByLabel(sub, /用户名/, "");
        await fillFieldByLabel(sub, /密码/, "");
        await sub.getByRole("button", { name: "连接", exact: true }).first().click();
        await selectDropdownByLabel(page, sub, /数据库/, "e2e_mock_db");
        await expect(sub.getByText("events").first()).toBeVisible({ timeout: 10_000 });

        const searchCol = sub.getByPlaceholder(/搜索/).first();
        await expect(searchCol).toBeVisible();
        await searchCol.fill("no_such_collection_xyz");
        await expect(sub.getByText("events")).toHaveCount(0);
        await searchCol.fill("");
        await expect(sub.getByText("events").first()).toBeVisible();

        await sub.getByRole("button", { name: "取消", exact: true }).first().click();
        expect(errorGate.getErrors().filter((e) => e.kind === "pageerror")).toHaveLength(0);
        errorGate.assertClean();
      } finally {
        await mongoFail.stop();
        await mongoOk.stop();
        errorGate.detach();
      }
    });

    test("T2-07-4: InfluxDB Cloud <-> OSS toggles 组织名 field & empty token error", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page, {
        allowedConsolePatterns: [/Failed to load resource/i, /400|401|422|500|502/i],
        allowed5xxPatterns: ["/api/data-db/", "/api/mock/influx/"],
      });
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t2-g7-influx-toggle", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /InfluxDB数据库/);
        const sub = getSubDialog(page, /连接InfluxDB/);

        await selectDropdownByLabel(page, sub, /部署/, "Cloud");
        await expect(sub.getByText("组织名", { exact: true })).toHaveCount(0);

        await selectDropdownByLabel(page, sub, /部署/, "OSS");
        await expect(sub.getByText("组织名", { exact: true }).first()).toBeVisible();

        await fillFieldByLabel(sub, /主机号/, `${env.mockUrl}/api/mock/influx/v2`);
        await fillFieldByLabel(sub, /组织名/, "e2e-org");
        await fillFieldByLabel(sub, /token/i, "");
        await sub.getByRole("button", { name: "连接", exact: true }).first().click();
        const tokenErr = sub
          .locator(ERROR_CONTAINER_SELECTOR)
          .or(page.locator(ERROR_CONTAINER_SELECTOR))
          .filter({ hasText: /token|Unauthorized|401|认证|失败|错误/i })
          .or(
            sub.getByText(
              /请输入\s*token|token.*(?:不能为空|无效|缺失|错误)|Unauthorized|401|认证失败|连接失败/i,
            ),
          )
          .first();
        await expect(tokenErr).toBeVisible({ timeout: 10_000 });

        await sub.getByRole("button", { name: "取消", exact: true }).first().click();
        expect(errorGate.getErrors().filter((e) => e.kind === "pageerror")).toHaveLength(0);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-07-5: InfluxDB 2 Flux missing range() rejected 400 vs valid InfluxDB 3 SQL", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page, {
        allowedConsolePatterns: [/Failed to load resource/i, /400|401|422|500|502/i],
        allowed5xxPatterns: ["/api/data-db/", "/api/mock/influx/"],
      });
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "t2-g7-influx-flux", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /InfluxDB数据库/);
        const sub = getSubDialog(page, /连接InfluxDB/);

        await fillFieldByLabel(sub, /主机号/, `${env.mockUrl}/api/mock/influx/v2`);
        await selectDropdownByLabel(page, sub, /部署/, "OSS");
        await selectDropdownByLabel(page, sub, /版本/, "InfluxDB 2");
        await fillFieldByLabel(sub, /组织名/, "e2e-org");
        await fillFieldByLabel(sub, /token/i, "e2e-influx-token");
        await sub.getByRole("button", { name: "连接", exact: true }).first().click();

        await sub.getByText("SQL", { exact: true }).first().click();
        await sub.getByRole("button", { name: /添加SQL语句/ }).first().click();
        const fluxEditor = sub.locator("textarea").first();
        await fluxEditor.fill('from(bucket: "iot_metrics") |> filter(fn: (r) => r._measurement == "temp")');
        await sub.getByRole("button", { name: /预览/ }).first().click();
        const fluxErr = sub
          .locator(ERROR_CONTAINER_SELECTOR)
          .or(page.locator(ERROR_CONTAINER_SELECTOR))
          .filter({ hasText: /range\(\)|400|Flux|失败|错误/i })
          .or(sub.getByText(/必须包含.*range|missing.*range|range\(\)|Flux.*(?:错误|失败)|400/i))
          .first();
        await expect(fluxErr).toBeVisible({ timeout: 10_000 });

        await fluxEditor.fill('from(bucket: "iot_metrics") |> range(start: -1h)');
        await sub.getByRole("button", { name: /预览/ }).first().click();
        await expect(sub.getByText("temp-01").first()).toBeVisible({ timeout: 10_000 });

        await sub.getByRole("button", { name: "取消", exact: true }).first().click();
        expect(errorGate.getErrors().filter((e) => e.kind === "pageerror")).toHaveLength(0);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 8: Sidebar, Search, Rename & Delete Confirm BVA (5 tests)
  // =========================================================================
  test.describe("Group 8: Sidebar, Search, Rename & Delete Confirm BVA", () => {
    test("T2-08-1: Sidebar search keyword with zero matches renders empty list and clears cleanly", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "search_zero.csv");
        await createAndOpenProject(page, request, "t2-g8-search-zero", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "存在的数据源");
        const dialog = await openEditDataDialog(page);
        const searchInput = await getSidebarSearchInput(dialog);

        await searchInput.fill("ZZZ_NON_EXISTENT_KEYWORD");
        await expect(getConnectionTreeItem(dialog, "存在的数据源")).toHaveCount(0);

        await searchInput.fill("");
        await expect(getConnectionTreeItem(dialog, "存在的数据源")).toBeVisible();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-08-2: Collapsing and expanding sidebar preserves active connection/table selection", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "collapse_preserve.csv");
        await createAndOpenProject(page, request, "t2-g8-collapse", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "折叠保持CSV");
        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "折叠保持CSV").click();
        await getTableTreeItem(dialog, /collapse_preserve|Sheet1|data/i).click();
        await expect(dialog.getByText("华东").first()).toBeVisible();

        const collapseBtn = dialog.getByRole("button", { name: /点击收起|收起/ }).or(dialog.getByText("点击收起")).first();
        await collapseBtn.click();
        await expect(dialog.getByText("华东").first()).toBeVisible();

        const expandBtn = dialog.getByRole("button", { name: /^展开$|点击展开/ }).first();
        await expandBtn.click();
        await expect(getConnectionTreeItem(dialog, "折叠保持CSV")).toBeVisible();
        await expect(dialog.getByText("华东").first()).toBeVisible();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-08-3: Empty/whitespace inline rename of connection & table is rejected or reverted", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "empty_rename.csv");
        await createAndOpenProject(page, request, "t2-g8-rename-empty", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "不可置空连接");
        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "不可置空连接").click();

        const renameBtn = dialog.locator(".table-rename, [aria-label*='重命名'], button[title*='重命名']").first();
        await renameBtn.click();
        const renameInput = dialog
          .locator('.table-rename input, input[aria-label="编辑数据源名称"], input[aria-label*="重命名"], input:focus')
          .first();
        await renameInput.fill("   ");
        await renameInput.press("Enter");

        await expect(getConnectionTreeItem(dialog, "不可置空连接")).toBeVisible();
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-08-4: 删除数据源 cancel aborts deletion vs confirm removes connection", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "delete_confirm.csv");
        await createAndOpenProject(page, request, "t2-g8-del-confirm", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "确认删除数据源");
        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "确认删除数据源").click();

        await dialog.getByRole("button", { name: "删除数据源", exact: true }).first().click();
        const confirmDlg = page.getByRole("dialog").or(page.getByRole("alertdialog")).filter({ hasText: /你确定要删除这个数据源吗/ }).first();
        await expect(confirmDlg).toBeVisible();
        await confirmDlg.getByRole("button", { name: /取消/ }).first().click();
        await expect(getConnectionTreeItem(dialog, "确认删除数据源")).toBeVisible();

        await dialog.getByRole("button", { name: "删除数据源", exact: true }).first().click();
        await confirmDlg.getByRole("button", { name: /确定|确认/ }).first().click();
        await expect(getConnectionTreeItem(dialog, "确认删除数据源")).toHaveCount(0);
        await commitMainDataSourceDialog(dialog);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-08-5: Cancelling 连接数据 modal discards staged unsaved source", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "discard_unsaved.csv");
        const created = await createAndOpenProject(page, request, "t2-g8-discard", {
          viaApi: true,
          trackIds: createdIds,
        });

        const dialog = await openAddDataDialog(page);
        await selectConnectorCard(dialog, /^CSV$/);
        const sub = getSubDialog(page, /连接CSV/);
        await fillFieldByLabel(sub, /连接名称/, "未提交丢弃CSV");
        await sub.locator('input[type="file"]').first().setInputFiles(csv.filePath);
        await sub.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(sub).toBeHidden();
        await expect(getConnectionTreeItem(dialog, "未提交丢弃CSV")).toBeVisible();

        // Cancel main 连接数据 modal instead of clicking 确定 (handle unsaved confirmation dialog)
        await dialog.locator("footer").getByRole("button", { name: "取消", exact: true }).first().click();
        const unsavedPrompt = page
          .getByRole("alertdialog")
          .filter({ hasText: /是否保存数据源的修改/ })
          .first();
        if (await unsavedPrompt.isVisible({ timeout: 2000 }).catch(() => false)) {
          await unsavedPrompt.getByRole("button", { name: "取消", exact: true }).click();
        }
        await expect(dialog).toBeHidden();

        const reopened = await openEditDataDialog(page);
        await expect(getConnectionTreeItem(reopened, "未提交丢弃CSV")).toHaveCount(0);

        const snapshot = await fetchProjectSnapshot(request, created.id);
        expect(snapshot.dataSources).toHaveLength(0);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 9: 替换数据源 & 数据结构 BVA (5 tests)
  // =========================================================================
  test.describe("Group 9: 替换数据源 & 数据结构 BVA", () => {
    test("T2-09-1: 替换数据源 displays 暂无需要替换的数据 when zero or only (未使用) sources exist", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "unused_replace.csv");
        await createAndOpenProject(page, request, "t2-g9-replace-unused", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "未使用CSV");
        const dialog = await openEditDataDialog(page);
        await dialog.getByRole("button", { name: /替换数据源/ }).or(dialog.getByText("替换数据源", { exact: true })).first().click();
        await expect(dialog.getByText("暂无需要替换的数据", { exact: true }).first()).toBeVisible();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-09-2: 替换数据源 with only 1 source present blocks replacement cleanly", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "single_source.csv");
        await createAndOpenProject(page, request, "t2-g9-single-src", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "唯一数据源");
        await page.locator('nav[aria-label="组件分类"]').getByRole("button", { name: "图表", exact: true }).click();
        await page.locator('section[aria-label="组件库"]').getByText("基础分组柱状图2", { exact: true }).first().dblclick();
        await waitForAnimationFrames(page, 3);
        await bindSelectedChartToPublicSource(page, /唯一数据源/);

        await clearCanvasSelection(page);
        await expectPublicDataSourceVisible(page, "唯一数据源");
        const publicSection = await getPublicDataSection(page);
        await expect(
          publicSection
            .locator('button[aria-label^="配置数据源"], button:has-text("连接数据")')
            .or(publicSection.getByRole("button", { name: /配置数据源|连接数据/ }))
            .first(),
        ).toBeVisible();

        const dialog = await openEditDataDialog(page);
        await dialog.getByRole("button", { name: /替换数据源/ }).or(dialog.getByText("替换数据源", { exact: true })).first().click();
        const nextBtn = dialog.getByRole("button", { name: "下一步", exact: true }).first();
        if (await nextBtn.isVisible().catch(() => false)) {
          if (await nextBtn.isEnabled()) {
            await nextBtn.click();
            await expect(dialog.getByText(/暂无可替换|请先选择|没有其他数据源/).first()).toBeVisible();
          } else {
            await expect(nextBtn).toBeDisabled();
          }
        } else {
          await expect(dialog.getByText(/暂无需要替换的数据|没有其他数据源/).first()).toBeVisible();
        }

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-09-3: 替换数据源 partial/mismatched schemas default unmatched fields to 不替换", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csvOld = dataFixtures.createCsvFixture(undefined, "old_schema.csv");
        const jsonDiff = dataFixtures.createJsonFixture(undefined, "diff_schema.json", [
          { region: "华东", completely_different_col: 99 },
        ]);
        await createAndOpenProject(page, request, "t2-g9-mismatch", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csvOld.filePath, "旧结构数据源");
        await addJsonFileSource(page, jsonDiff.filePath, "差异结构数据源");

        await page.locator('nav[aria-label="组件分类"]').getByRole("button", { name: "图表", exact: true }).click();
        await page.locator('section[aria-label="组件库"]').getByText("基础分组柱状图2", { exact: true }).first().dblclick();
        await waitForAnimationFrames(page, 3);
        await bindSelectedChartToPublicSource(page, /旧结构数据源/);

        await clearCanvasSelection(page);
        await expectPublicDataSourceVisible(page, "旧结构数据源");
        await getPublicDataSection(page);

        const dialog = await openEditDataDialog(page);
        await dialog.getByRole("button", { name: /替换数据源/ }).or(dialog.getByText("替换数据源", { exact: true })).first().click();
        await dialog
          .getByRole("checkbox", { name: "全选 旧结构数据源" })
          .or(
            dialog
              .locator('[data-testid^="replace-source-card-"]')
              .filter({ hasText: "旧结构数据源" })
              .locator("input[type='checkbox']"),
          )
          .first()
          .check();
        await dialog.getByRole("button", { name: "下一步", exact: true }).first().click();

        const mapDialog = getSubDialog(page, /设置数据字段映射/);
        await selectDropdownByLabel(page, mapDialog, /目标数据表|差异结构数据源/, /差异结构数据源/);
        await expect(mapDialog).toContainText("不替换");
        const hasUnmatched = await mapDialog
          .locator("select")
          .evaluateAll((els) => els.some((el) => (el as HTMLSelectElement).value === "__none__"));
        expect(hasUnmatched).toBe(true);
        await mapDialog.getByRole("button", { name: "取消", exact: true }).first().click();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-09-4: 数据结构 empty 字段名 alias edit reverts safely without blanking header", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "schema_empty_alias.csv");
        await createAndOpenProject(page, request, "t2-g9-empty-alias", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "空别名测试CSV");
        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "空别名测试CSV").click();
        await getTableTreeItem(dialog, /schema_empty_alias|Sheet1|data/i).click();

        await dialog.getByRole("tab", { name: "数据结构" }).or(dialog.getByText("数据结构", { exact: true })).first().click();
        const aliasInput = dialog.locator("tbody tr").first().locator("input").first();
        await aliasInput.fill("");
        await aliasInput.blur();
        await expect(aliasInput).not.toHaveValue("");

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-09-5: 数据结构 casting non-numeric string 'abc' -> 数字 performs safe coercion without NaN crash", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const json = dataFixtures.createJsonFixture(undefined, "coerce_abc.json", [
          { label: "abc", val: "42" },
          { label: "100", val: "not_num" },
        ]);
        await createAndOpenProject(page, request, "t2-g9-coerce", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addJsonFileSource(page, json.filePath, "类型强转JSON");
        const dialog = await openEditDataDialog(page);
        await getConnectionTreeItem(dialog, "类型强转JSON").click();
        await getTableTreeItem(dialog, /coerce_abc|data|table/i).click();

        await dialog.getByRole("tab", { name: "数据结构" }).or(dialog.getByText("数据结构", { exact: true })).first().click();
        await selectDropdownByLabel(page, dialog, /label|字段类型/, "数字");
        const labelTypeCtrl = dialog.locator("tbody tr").first().locator("select, [role='combobox']").first();
        await expect(labelTypeCtrl).toBeVisible();
        const coercedType = await labelTypeCtrl.evaluate((el) => {
          if (el.tagName.toLowerCase() === "select") {
            const sel = el as HTMLSelectElement;
            return sel.selectedOptions[0]?.textContent?.trim() ?? sel.value;
          }
          return el.textContent?.trim() ?? "";
        });
        expect(coercedType).toMatch(/数字|number/i);

        await dialog.getByRole("tab", { name: "数据明细" }).or(dialog.getByText("数据明细", { exact: true })).first().click();
        await expect(dialog.locator("tbody tr")).toHaveCount(2);
        await expect(dialog.getByText("100").first()).toBeVisible();
        await expect(dialog).not.toContainText("NaN");
        await expect(dialog).not.toContainText("Infinity");

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // =========================================================================
  // Group 10: 数据条件 BVA & Edge Cases (5 tests)
  // =========================================================================
  test.describe("Group 10: 数据条件 BVA & Edge Cases", () => {
    test("T2-10-1: Saving or testing 数据条件 with empty rules displays 请先添加条件 warning", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        await createAndOpenProject(page, request, "t2-g10-empty-rules", {
          viaApi: true,
          trackIds: createdIds,
        });

        const condDialog = await openDataConditionsDialog(page);
        await condDialog.getByRole("button", { name: /添加条件/ }).first().click();

        // Newly added blank condition with empty rules displays 请先添加条件
        await expect(condDialog.getByText("请先添加条件").first()).toBeVisible();

        // Adding a rule hides 请先添加条件; deleting it restores 请先添加条件
        await condDialog.getByRole("button", { name: "新建条件", exact: true }).first().click();
        await expect(condDialog.getByText("请先添加条件")).toBeHidden();
        const delRuleBtn = condDialog.locator("button[aria-label^='删除规则']").first();
        await expect(delRuleBtn).toBeVisible();
        await delRuleBtn.click();
        await expect(condDialog.getByText("请先添加条件").first()).toBeVisible();
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-10-2: Contradictory intra-group AND rules vs inter-group OR rule structure & persistence", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "cond_logic.csv");
        const created = await createAndOpenProject(page, request, "t2-g10-logic", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "逻辑边界CSV");
        const condDialog = await openDataConditionsDialog(page);
        await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
        await condDialog.getByRole("button", { name: "新建条件", exact: true }).first().click();

        // Group 1: contradictory AND (amount > 1000 AND amount < 10)
        await selectConditionSource(page, condDialog, /逻辑边界CSV/, 0);
        await setConditionRuleField(page, condDialog, "amount", 0);
        await selectConditionOperator(page, condDialog, "大于", 0);
        await condDialog.locator('input[placeholder*="值"], input[aria-label="条件阈值"]').first().fill("1000");

        await condDialog.getByRole("button", { name: /新建条件/ }).first().click();
        await expect(condDialog.getByText("并且").first()).toBeVisible();
        await selectConditionSource(page, condDialog, /逻辑边界CSV/, 1);
        await setConditionRuleField(page, condDialog, "amount", 1);
        await selectConditionOperator(page, condDialog, "小于", 1);
        await condDialog.locator('input[placeholder*="值"], input[aria-label="条件阈值"]').last().fill("10");

        // Group 2 (OR): amount > 100
        await condDialog.getByRole("button", { name: /新建分组/ }).first().click();
        await expect(condDialog.getByText("或者").first()).toBeVisible();
        await selectConditionSource(page, condDialog, /逻辑边界CSV/);
        await setConditionRuleField(page, condDialog, "amount");
        await selectConditionOperator(page, condDialog, "大于");
        await condDialog.locator('input[placeholder*="值"], input[aria-label="条件阈值"]').last().fill("100");

        await condDialog.getByRole("button", { name: /确认|保存|确定/ }).first().click();
        await expect(condDialog).toBeHidden();
        await saveProjectViaMenu(page);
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

    test("T2-10-3: 自定义第几条数据 boundary indices 0, -1, and 9999 evaluate safely without crash", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const csv = dataFixtures.createCsvFixture(undefined, "cond_row_idx.csv");
        await createAndOpenProject(page, request, "t2-g10-row-idx", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, csv.filePath, "行索引边界CSV");
        const condDialog = await openDataConditionsDialog(page);
        await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
        await condDialog.getByRole("button", { name: "新建条件", exact: true }).first().click();
        await selectConditionSource(page, condDialog, /行索引边界CSV/, 0);
        await setConditionRuleField(page, condDialog, "amount", 0);

        const modeSelect = condDialog.getByRole("combobox", { name: "匹配行方式" }).first();
        await modeSelect.click();
        await page
          .getByRole("option", { name: /自定义第几条数据|指定第N行/ })
          .or(page.getByText(/自定义第几条数据|指定第N行/))
          .first()
          .click();

        const customIdxInput = condDialog.locator("input[type='number']").first();
        await expect(customIdxInput).toBeVisible();
        for (const idx of ["0", "-1", "9999"]) {
          await customIdxInput.fill(idx);
          await customIdxInput.blur();
          await expect(condDialog).not.toContainText("NaN");
        }

        await condDialog.getByRole("button", { name: /确认|保存|确定/ }).first().click();
        await expect(condDialog).toBeHidden();
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-10-4: <倒数行号> & <数据条数> on 0-row table vs 1-row table evaluate cleanly", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const emptyCsv = dataFixtures.createEmptyCsvFixture(undefined, "zero_rows.csv", true);
        const oneRowJson = dataFixtures.createJsonFixture(undefined, "one_row.json", [{ id: 1, name: "单行" }]);

        await createAndOpenProject(page, request, "t2-g10-zero-one", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addCsvFileSource(page, emptyCsv.filePath, "零行表");
        await addJsonFileSource(page, oneRowJson.filePath, "单行表");

        const condDialog = await openDataConditionsDialog(page);
        await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
        await condDialog.getByRole("button", { name: "新建条件", exact: true }).first().click();

        // 1. On 0-row table (零行表): configures cleanly without NaN
        await selectConditionSource(page, condDialog, /零行表/, 0);
        await setConditionRuleField(page, condDialog, /数据条数|\$count/, 0);
        await selectConditionOperator(page, condDialog, "等于", 0);
        await condDialog.locator('input[placeholder*="值"], input[aria-label="条件阈值"]').last().fill("0");
        await expect(condDialog).not.toContainText("NaN");

        // 2. On 1-row table (单行表): <数据条数> == 1 and <倒数行号> == 1
        await selectConditionSource(page, condDialog, /单行表/, 0);
        await setConditionRuleField(page, condDialog, /数据条数|\$count/, 0);
        await selectConditionOperator(page, condDialog, "等于", 0);
        await condDialog.locator('input[placeholder*="值"], input[aria-label="条件阈值"]').last().fill("1");
        await expect(condDialog).not.toContainText("NaN");

        // 3. On 1-row table (单行表): <倒数行号> == 1
        await setConditionRuleField(page, condDialog, /倒数行号|\$reverse-row/, 0);
        await condDialog.locator('input[placeholder*="值"], input[aria-label="条件阈值"]').last().fill("1");
        await expect(condDialog).not.toContainText("NaN");

        await condDialog.getByRole("button", { name: /确认|保存|确定/ }).first().click();
        await expect(condDialog).toBeHidden();
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("T2-10-5: Boundary values 0, -5, '', null across 为空, 不为空, 大于, 小于, 包含 operators", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const boundaryJson = dataFixtures.createJsonFixture(undefined, "boundary_vals.json", [
          { num: 0, neg: -5, text: "", nullable: null },
        ]);
        await createAndOpenProject(page, request, "t2-g10-boundary-ops", {
          viaApi: true,
          trackIds: createdIds,
        });

        await addJsonFileSource(page, boundaryJson.filePath, "边界值JSON");
        const condDialog = await openDataConditionsDialog(page);
        await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
        await condDialog.getByRole("button", { name: "新建条件", exact: true }).first().click();
        await selectConditionSource(page, condDialog, /边界值JSON/, 0);

        const cases: Array<{
          field: string;
          op: string;
          val?: string;
        }> = [
          { field: "text", op: "为空" },
          { field: "nullable", op: "为空" },
          { field: "num", op: "不为空" },
          { field: "num", op: "大于", val: "-5" },
          { field: "num", op: "大于", val: "10" },
          { field: "neg", op: "小于", val: "0" },
          { field: "neg", op: "包含", val: "-5" },
        ];

        for (const c of cases) {
          await setConditionRuleField(page, condDialog, c.field, 0);
          await selectConditionOperator(page, condDialog, c.op, 0);
          if (c.val !== undefined) {
            const valInput = condDialog.locator('input[placeholder*="值"], input[aria-label="条件阈值"]').last();
            await valInput.fill(c.val);
          }
          await expect(condDialog).not.toContainText("NaN");
        }

        await condDialog.getByRole("button", { name: /确认|保存|确定/ }).first().click();
        await expect(condDialog).toBeHidden();
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });
});
