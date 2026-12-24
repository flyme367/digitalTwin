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
import {
  startMongoMockServer,
  startMssqlMockServer,
  startPostgresMockServer,
} from "../support/dbMockServers";
import { decodeMockRequestsFb } from "../support/flatbuffersWire";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getSubDialog(page: Page, titlePattern: RegExp): Locator {
  return page
    .locator('[role="dialog"], [role="alertdialog"]')
    .filter({ has: page.getByRole("heading", { level: 2, name: titlePattern }) })
    .last();
}

async function openDataModal(page: Page, mode: "add" | "edit"): Promise<Locator> {
  await clickDataMenuItem(page, mode === "add" ? /添加数据/ : /编辑数据/);
  const dialog = getDataSourceDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

async function commitMainDataDialog(dialog: Locator): Promise<void> {
  const footerConfirm = dialog
    .locator('footer, [data-slot="dialog-footer"]')
    .getByRole("button", { name: /^确定$/ })
    .last();
  const confirmBtn =
    (await footerConfirm.count()) > 0
      ? footerConfirm
      : dialog.getByRole("button", { name: /^确定$/ }).last();
  await expect(confirmBtn).toBeVisible();
  await confirmBtn.click();
  await expect(dialog).toBeHidden();
}

async function fillControl(
  container: Locator,
  labelPattern: RegExp,
  value: string,
): Promise<Locator> {
  const byLabel = container.getByLabel(labelPattern).first();
  if ((await byLabel.count()) > 0 && (await byLabel.isVisible().catch(() => false))) {
    await byLabel.fill(value);
    return byLabel;
  }
  const bySibling = container
    .locator("label, span, div")
    .filter({ hasText: labelPattern })
    .locator("xpath=following::input[1] | following::textarea[1]")
    .first();
  await expect(bySibling).toBeVisible();
  await bySibling.fill(value);
  return bySibling;
}

async function selectControlOption(
  page: Page,
  container: Locator,
  labelPattern: RegExp,
  optionPattern: RegExp | string,
): Promise<void> {
  const byRoleOrLabel = container
    .getByRole("combobox", { name: labelPattern })
    .or(container.locator("select").and(container.getByLabel(labelPattern)))
    .first();
  const trigger =
    (await byRoleOrLabel.count()) > 0 && (await byRoleOrLabel.isVisible().catch(() => false))
      ? byRoleOrLabel
      : container
          .locator("label, span, div")
          .filter({ hasText: labelPattern })
          .locator("xpath=following::*[@role='combobox' or self::select][1]")
          .first();
  await expect(trigger).toBeVisible();
  const tagName = await trigger.evaluate((el) => el.tagName.toLowerCase());
  const optionMatcher =
    typeof optionPattern === "string"
      ? new RegExp(`^${escapeRegExp(optionPattern)}$`)
      : optionPattern;
  if (tagName === "select") {
    let matched: string | undefined;
    await expect
      .poll(
        async () => {
          const options = await trigger.locator("option").allTextContents();
          matched = options.find((text) => optionMatcher.test(text.trim()));
          return Boolean(matched);
        },
        {
          timeout: 15_000,
          message: `No <option> matching ${optionMatcher} found in select`,
        },
      )
      .toBe(true);
    await trigger.selectOption({ label: matched!.trim() });
    return;
  }
  await trigger.click();
  const option = page.getByRole("option", { name: optionMatcher }).first();
  await expect(option).toBeVisible();
  await option.click();
}

async function bindChartToPublicSource(
  page: Page,
  sourcePattern: RegExp | string,
  tablePattern?: RegExp | string,
): Promise<void> {
  await page.locator('nav[aria-label="组件分类"]').getByRole("button", { name: "图表", exact: true }).click();
  await page.locator('section[aria-label="组件库"]').getByText("基础分组柱状图2", { exact: true }).first().dblclick();
  await waitForAnimationFrames(page, 3);

  const panel = getRightPanel(page);
  await expect(panel).toBeVisible();
  const dataTab = panel.getByRole("tab", { name: "数据", exact: true }).first();
  if ((await dataTab.count()) > 0 && (await dataTab.isVisible().catch(() => false))) {
    await dataTab.click();
  }
  const publicDataTab = panel
    .getByRole("tab", { name: "看板公共数据" })
    .or(panel.getByText("看板公共数据", { exact: true }))
    .first();
  await expect(publicDataTab).toBeVisible();
  await publicDataTab.click();

  const dockTablist = panel.locator('[role="tablist"][aria-label="数据来源切换"]').first();
  const dockScope = (await dockTablist.count()) > 0 ? dockTablist.locator("xpath=..") : panel;
  const sourceSelect = dockScope.getByRole("combobox").first();
  await expect(sourceSelect).toBeVisible();
  await sourceSelect.click();
  const sourceMatcher =
    typeof sourcePattern === "string"
      ? new RegExp(escapeRegExp(sourcePattern))
      : sourcePattern;
  const sourceOpt = page.getByRole("option", { name: sourceMatcher }).first();
  await expect(sourceOpt).toBeVisible();
  await sourceOpt.click();

  if (tablePattern) {
    const combos = dockScope.getByRole("combobox");
    if ((await combos.count()) > 1 && (await combos.nth(1).isVisible().catch(() => false))) {
      await combos.nth(1).click();
      const tblMatcher =
        typeof tablePattern === "string"
          ? new RegExp(escapeRegExp(tablePattern))
          : tablePattern;
      const tblOpt = page.getByRole("option", { name: tblMatcher }).first();
      await expect(tblOpt).toBeVisible();
      await tblOpt.click();
    }
  }
}

async function fillApiScript(
  apiDialog: Locator,
  kind: "pre" | "post",
  code: string,
): Promise<void> {
  const scriptsTab = apiDialog
    .getByRole("tab", { name: /脚本/ })
    .or(apiDialog.getByText("脚本", { exact: true }))
    .first();
  await expect(scriptsTab).toBeVisible();
  await scriptsTab.click();

  const subTabName = kind === "pre" ? /Pre-request/i : /Post-response/i;
  const subTab = apiDialog
    .getByRole("tab", { name: subTabName })
    .or(apiDialog.getByText(kind === "pre" ? "Pre-request" : "Post-response", { exact: true }))
    .first();
  if ((await subTab.count()) > 0 && (await subTab.isVisible().catch(() => false))) {
    await subTab.click();
  }

  const byLabel = apiDialog
    .getByLabel(kind === "pre" ? /Pre-request|请求前脚本/i : /Post-response|请求后脚本/i)
    .first();
  if ((await byLabel.count()) > 0 && (await byLabel.isVisible().catch(() => false))) {
    await byLabel.fill(code);
    return;
  }

  const scriptsPanel = apiDialog
    .locator('[role="tabpanel"]:visible')
    .filter({ hasText: /Pre-request|Post-response/i })
    .first();
  const nestedPanel = scriptsPanel.locator('[role="tabpanel"]:visible').first();
  const scope =
    (await nestedPanel.count()) > 0
      ? nestedPanel
      : (await scriptsPanel.count()) > 0
        ? scriptsPanel
        : apiDialog.locator('[role="tabpanel"]:visible').first();

  const editors = scope.locator("textarea:visible, [contenteditable='true']:visible");
  const editorCount = await editors.count();
  const target = editorCount > 1 && kind === "post" ? editors.nth(1) : editors.first();
  await expect(target).toBeVisible();
  await target.fill(code);
}

async function setConditionRuleSource(
  page: Page,
  container: Locator,
  sourceMatcher: RegExp | string,
  ruleIndex?: number,
): Promise<void> {
  if ((await container.getByLabel(/数据来源|数据表/).count()) === 0) {
    await ensureConditionHasRule(container);
  }
  const controls = container
    .getByRole("combobox", { name: /数据来源|数据表/ })
    .or(container.locator('select[aria-label*="数据来源"], select[aria-label*="数据表"]'));
  const target = ruleIndex !== undefined ? controls.nth(ruleIndex) : controls.last();
  await expect(target).toBeVisible();
  const matcher =
    typeof sourceMatcher === "string"
      ? new RegExp(escapeRegExp(sourceMatcher))
      : sourceMatcher;
  const tag = await target.evaluate((el) => el.tagName.toLowerCase());
  if (tag === "select") {
    const opts = await target.locator("option").allTextContents();
    const matched = opts.find((t) => matcher.test(t.trim()));
    if (!matched) throw new Error(`No <option> matching ${matcher} in 数据来源`);
    await target.selectOption({ label: matched.trim() });
    return;
  }
  await target.click();
  const opt = page
    .getByRole("option", { name: matcher })
    .or(page.locator('[role="listbox"] [role="option"], .el-select-dropdown__item').filter({ hasText: matcher }))
    .or(page.locator('[role="group"]').filter({ hasText: matcher }).locator('[role="option"]'))
    .first();
  await expect(opt).toBeVisible();
  await opt.click();
}

async function setConditionRuleField(
  page: Page,
  container: Locator,
  fieldValue: string | RegExp,
  ruleIndex?: number,
): Promise<void> {
  if (typeof fieldValue === "string") {
    const inputControls = container.locator('input[aria-label="条件字段"], input[placeholder*="字段"]');
    if ((await inputControls.count()) > 0) {
      const target = ruleIndex !== undefined ? inputControls.nth(ruleIndex) : inputControls.last();
      await expect(target).toBeVisible();
      await target.fill(fieldValue);
      return;
    }
  }

  const controls = container
    .getByRole("combobox", { name: /条件字段|选择条件字段/ })
    .or(container.locator('select[aria-label*="字段"]'));
  const target = ruleIndex !== undefined ? controls.nth(ruleIndex) : controls.last();
  await expect(target).toBeVisible();

  const matcher =
    typeof fieldValue === "string"
      ? new RegExp(`^${escapeRegExp(fieldValue)}(?:\\s|$|\\()`)
      : fieldValue;
  const tag = await target.evaluate((el) => el.tagName.toLowerCase());
  if (tag === "select") {
    const opts = await target.locator("option").allTextContents();
    const matched = opts.find((t) => matcher.test(t.trim()));
    if (!matched) throw new Error(`No <option> matching ${matcher} in 条件字段`);
    await target.selectOption({ label: matched.trim() });
    return;
  }
  await target.click();
  const opt = page
    .getByRole("option", { name: matcher })
    .or(page.locator('[role="listbox"] [role="option"], .el-select-dropdown__item').filter({ hasText: matcher }))
    .or(page.locator('[role="group"]').filter({ hasText: matcher }).locator('[role="option"]'))
    .first();
  await expect(opt).toBeVisible();
  await opt.click();
}

async function setConditionRuleOperator(
  page: Page,
  container: Locator,
  opMatcher: RegExp | string,
  ruleIndex?: number,
): Promise<void> {
  const controls = container
    .getByRole("combobox", { name: /比较运算符|运算符/ })
    .or(container.locator('select[aria-label*="运算符"]'));
  const target = ruleIndex !== undefined ? controls.nth(ruleIndex) : controls.last();
  await expect(target).toBeVisible();

  const matcher =
    typeof opMatcher === "string"
      ? new RegExp(`^${escapeRegExp(opMatcher)}$`)
      : opMatcher;
  const tag = await target.evaluate((el) => el.tagName.toLowerCase());
  if (tag === "select") {
    const opts = await target.locator("option").allTextContents();
    const matched = opts.find((t) => matcher.test(t.trim()));
    if (!matched) throw new Error(`No <option> matching ${matcher} in 比较运算符`);
    await target.selectOption({ label: matched.trim() });
    return;
  }
  await target.click();
  const opt = page
    .getByRole("option", { name: matcher })
    .or(page.locator('[role="listbox"] [role="option"], .el-select-dropdown__item').filter({ hasText: matcher }))
    .or(page.locator('[role="group"]').filter({ hasText: matcher }).locator('[role="option"]'))
    .first();
  await expect(opt).toBeVisible();
  await opt.click();
}

async function setConditionRuleValue(
  container: Locator,
  value: string,
  ruleIndex?: number,
): Promise<void> {
  const controls = container.locator('input[aria-label*="阈值"], input[placeholder*="值"], input[placeholder*="输入值"]');
  const target = ruleIndex !== undefined ? controls.nth(ruleIndex) : controls.last();
  await expect(target).toBeVisible();
  await target.fill(value);
}

async function ensureConditionHasRule(container: Locator): Promise<void> {
  const ruleField = container.locator('[aria-label*="条件字段"], [aria-label*="字段/参数"], input[aria-label*="阈值"], input[placeholder*="值"]');
  if ((await ruleField.count()) === 0) {
    const addRuleBtn = container.getByRole("button", { name: /新建条件|添加规则/ }).first();
    await expect(addRuleBtn).toBeVisible();
    await addRuleBtn.click();
  }
}

async function setConditionFolder(container: Locator, folderName: string): Promise<void> {
  const page = container.page();
  const groupPlusBtn = container.getByRole("button", { name: "新建数据条件分组" }).first();
  if ((await groupPlusBtn.count()) > 0 && (await groupPlusBtn.isVisible().catch(() => false))) {
    // Check if folder already exists in sidebar
    const existingFolderMenu = container.getByRole("button", { name: `分组菜单 ${folderName}` }).first();
    if ((await existingFolderMenu.count()) === 0) {
      await groupPlusBtn.click();
      // Find the newly created 分组N menu button and rename it to folderName
      const newMenuBtn = container.locator('button[aria-label^="分组菜单 分组"]').last();
      await expect(newMenuBtn).toBeVisible();
      await newMenuBtn.click();
      await page.getByRole("button", { name: "重命名", exact: true }).first().click();
      const renameDlg = container.locator('dialog[aria-label="重命名分组"]');
      await expect(renameDlg).toBeVisible();
      await renameDlg.getByLabel("分组名称").fill(folderName);
      await renameDlg.getByRole("button", { name: "确认", exact: true }).click();
      await expect(renameDlg).toBeHidden();
    }
    return;
  }

  const folderInput = container
    .getByLabel(/文件夹|所属文件夹/)
    .or(container.getByPlaceholder(/文件夹|分组名称/))
    .or(
      container
        .locator("label, span, div")
        .filter({ hasText: /^(?:所属)?文件夹$/ })
        .locator("xpath=following::input[1]"),
    )
    .first();
  if ((await folderInput.count()) > 0 && (await folderInput.isVisible().catch(() => false))) {
    await folderInput.fill(folderName);
    return;
  }

  const addFolderBtn = container.getByRole("button", { name: /新建文件夹|添加文件夹/ }).first();
  await expect(addFolderBtn, "Expected 数据条件 folder input or 新建文件夹 button").toBeVisible();
  await addFolderBtn.click();
  const revealedInput = container
    .locator("input:focus, input[placeholder*='文件夹'], input[aria-label*='文件夹']")
    .first();
  await expect(revealedInput).toBeVisible();
  await revealedInput.fill(folderName);
  await revealedInput.press("Enter");
}

async function expectErrorFeedback(
  page: Page,
  dialogScope: Locator | null,
  pattern: RegExp | string,
): Promise<void> {
  const globalAlert = page.locator(
    '[role="alert"], [data-sonner-toast], [data-radix-toast-viewport] > *, .el-message, .el-notification, .el-form-item__error, [data-slot="field-error"], [data-testid*="error"], .text-destructive',
  );
  const target = dialogScope
    ? globalAlert
        .or(
          dialogScope.locator(
            '[role="alert"], .el-form-item__error, [data-slot="field-error"], [data-testid*="error"], .text-destructive, [class*="error"], [class*="Error"]',
          ),
        )
        .filter({ hasText: pattern })
        .first()
    : globalAlert.filter({ hasText: pattern }).first();
  await expect(target).toBeVisible({ timeout: 15_000 });
}

async function saveProject(page: Page, projectId: string): Promise<void> {
  const patchPromise = page
    .waitForResponse(
      (res) =>
        res.url().includes(`/api/projects/${encodeURIComponent(projectId)}`) &&
        res.request().method() === "PATCH",
      { timeout: 15_000 },
    )
    .catch(() => null);
  await pressWorkbenchShortcut(page, "save");
  const patchRes = await patchPromise;
  if (patchRes) {
    expect(patchRes.status(), "PATCH /api/projects/{id} must return 200").toBe(200);
  }
  await waitForAnimationFrames(page, 3);
}

async function saveAndReloadProject(page: Page, projectId: string): Promise<void> {
  await saveProject(page, projectId);
  await page.reload();
  await waitForCanvasReady(page);
}

async function uploadFileAndVerifyCopyLock(
  subDialog: Locator,
  name: string,
  filePath: string,
  verifyBsCopyLock = true,
): Promise<void> {
  await fillControl(subDialog, /连接名称/, name);
  const fileInput = subDialog.locator('input[type="file"]').first();
  await expect(fileInput).toBeAttached();
  await fileInput.setInputFiles(filePath);
  if (verifyBsCopyLock) {
    const copyCheckbox = subDialog
      .getByRole("checkbox", { name: /是否拷贝数据文件到项目根目录/ })
      .or(subDialog.getByLabel(/是否拷贝数据文件到项目根目录/))
      .first();
    await expect(copyCheckbox).toBeVisible();
    await expect(copyCheckbox).toBeChecked();
    await expect(copyCheckbox).toBeDisabled();
  }
  const confirmBtn = subDialog.getByRole("button", { name: /^确定$/ }).last();
  await expect(confirmBtn).toBeEnabled();
  await confirmBtn.click();
  await expect(subDialog).toBeHidden();
}

async function addMysqlSource(
  page: Page,
  mainDialog: Locator,
  opts: {
    name: string;
    host: string;
    port: string;
    username: string;
    password: string;
    database: string;
    mode: "表/视图" | "SQL";
    tables?: string[];
    sql?: string;
    saveHistoryAlias?: string;
  },
): Promise<Locator> {
  await selectConnectorCard(mainDialog, /Mysql数据库/i);
  const dbDialog = getSubDialog(page, /连接Mysql/i);
  await expect(dbDialog).toBeVisible();

  await fillControl(dbDialog, /连接名称/, opts.name);
  await fillControl(dbDialog, /主机号/, opts.host);
  await fillControl(dbDialog, /端口号/, opts.port);
  await fillControl(dbDialog, /用户名/, opts.username);
  await fillControl(dbDialog, /密码/, opts.password);

  const connectBtn = dbDialog.getByRole("button", { name: /^连接$/ }).first();
  await expect(connectBtn).toBeVisible();
  await connectBtn.click();

  await selectControlOption(page, dbDialog, /^数据库$/, opts.database);

  if (opts.saveHistoryAlias) {
    const saveHistBtn = dbDialog
      .getByRole("button", { name: /保存连接|添加到连接历史|保存历史/ })
      .first();
    if ((await saveHistBtn.count()) > 0 && (await saveHistBtn.isVisible().catch(() => false))) {
      await saveHistBtn.click();
    }
  }

  const modeRadio = dbDialog.getByRole("radio", { name: opts.mode, exact: true }).first();
  if ((await modeRadio.count()) > 0) {
    await modeRadio.click();
  } else {
    await dbDialog.getByText(opts.mode, { exact: true }).first().click();
  }

  if (opts.mode === "表/视图" && opts.tables) {
    for (const tbl of opts.tables) {
      const tblCheck = dbDialog
        .getByRole("checkbox", { name: new RegExp(escapeRegExp(tbl)) })
        .or(dbDialog.locator("label, li, div").filter({ hasText: new RegExp(`^${escapeRegExp(tbl)}$`) }).locator('input[type="checkbox"]'))
        .first();
      await expect(tblCheck).toBeVisible();
      if (!(await tblCheck.isChecked().catch(() => false))) {
        await tblCheck.click();
      }
    }
  }

  if (opts.mode === "SQL" && opts.sql) {
    const addSqlBtn = dbDialog.getByRole("button", { name: /添加SQL语句/ }).first();
    if ((await addSqlBtn.count()) > 0 && (await addSqlBtn.isVisible().catch(() => false))) {
      await addSqlBtn.click();
    }
    const sqlInput = dbDialog.locator("textarea").last();
    await expect(sqlInput).toBeVisible();
    await sqlInput.fill(opts.sql);
    const previewBtn = dbDialog.getByRole("button", { name: /^预览$/ }).first();
    await expect(previewBtn).toBeVisible();
    await previewBtn.click();
  }

  return dbDialog;
}

test.describe("Tier 3 — 数据连接 Cross-Feature Pairwise Combinatorial E2E", () => {
  test.describe.configure({ timeout: 120_000 });

  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  // T3.01
  test("T3.01 Excel multi-sheet prototype + 替换数据源 live MySQL fixtureDbName cutover via 2-step 设置数据字段映射", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "dc-t3-01-excel-mysql-replace", {
        viaApi: true,
        trackIds: createdIds,
      });

      const xlsx = dataFixtures.createMultiSheetXlsx(undefined, "prototype_sales.xlsx", [
        {
          name: "Sales",
          rows: [
            ["region", "category", "amount", "orders"],
            ["华东", "服务器", 420.5, 18],
            ["华南", "存储设备", 310, 12],
          ],
        },
        {
          name: "KPI",
          rows: [
            ["metric", "target", "actual"],
            ["营收", 1000, 1090.5],
          ],
        },
      ]);

      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /^Excel$/);
      const excelDialog = getSubDialog(page, /连接Excel/i);
      await uploadFileAndVerifyCopyLock(excelDialog, "Excel原型", xlsx.filePath);

      await expect(getConnectionTreeItem(dialog, "Excel原型")).toBeVisible();
      await expect(getTableTreeItem(dialog, "Sales")).toBeVisible();
      await expect(getTableTreeItem(dialog, "KPI")).toBeVisible();
      await getTableTreeItem(dialog, "Sales").click();
      await expect(dialog).toContainText("华东");
      await expect(dialog).toContainText("服务器");

      // Add Live MySQL source pointing to isolated fixtureDbName
      const backToAdd = dialog.getByRole("button", { name: /添加新数据/ }).first();
      await backToAdd.click();
      const mysqlDialog = await addMysqlSource(page, dialog, {
        name: "生产MySQL",
        host: "127.0.0.1",
        port: "3307",
        username: "root",
        password: "digitaltwin-root-local",
        database: env.fixtureDbName,
        mode: "表/视图",
        tables: ["sales_records", "v_sales_summary"],
      });
      await mysqlDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(mysqlDialog).toBeHidden();

      await expect(getConnectionTreeItem(dialog, "生产MySQL")).toBeVisible();
      await expect(getTableTreeItem(dialog, "sales_records")).toBeVisible();
      await commitMainDataDialog(dialog);

      // Bind prototype Sales table to a chart so it is active/used in 替换数据源
      await bindChartToPublicSource(page, /Excel原型/, /Sales/);

      // Switch to 替换数据源 -> Step 1 select Sales -> Step 2 设置数据字段映射 -> map to sales_records
      const editDialog = await openDataModal(page, "edit");
      await editDialog.getByRole("button", { name: /替换数据源/ }).first().click();
      const replaceArea = editDialog;
      const salesRowCheckbox = replaceArea
        .locator("label")
        .filter({ hasText: /Sales/ })
        .locator('input[type="checkbox"]')
        .first();
      await expect(salesRowCheckbox).toBeVisible();
      if (!(await salesRowCheckbox.isChecked().catch(() => false))) {
        await salesRowCheckbox.click();
      }

      await replaceArea.getByRole("button", { name: /^下一步$/ }).first().click();
      await expect(page.getByText(/设置数据字段映射/)).toBeVisible();

      const mappingDialog = getSubDialog(page, /设置数据字段映射|替换数据源/);
      await selectDropdownByLabel(page, mappingDialog, /目标表|替换表|目标数据表/, /sales_records/);

      for (const fieldName of ["region", "category", "amount", "orders"]) {
        const fieldRow = mappingDialog.locator("tr, div").filter({ hasText: fieldName }).first();
        await expect(fieldRow).toBeVisible();
        await expect(fieldRow).toContainText(new RegExp(`${fieldName}|不替换`));
      }

      await mappingDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await commitMainDataDialog(editDialog);
      await clearCanvasSelection(page);

      await saveAndReloadProject(page, project.id);
      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(snapshot.dataSources.length).toBeGreaterThanOrEqual(2);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T3.02
  test("T3.02 API Pre-request/Post-response pm.sendRequest + 使用JSONPath解析 (全选下一层 + 添加数据表) + 数据结构 type override + reload", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "dc-t3-02-api-jsonpath-schema", {
        viaApi: true,
        trackIds: createdIds,
      });

      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /^API$/);
      const apiDialog = getSubDialog(page, /连接API/i);
      await expect(apiDialog).toBeVisible();

      await selectControlOption(page, apiDialog, /请求方式|Method/i, "POST");
      await apiDialog.getByPlaceholder(/https:\/\/ or http:\/\/|URL/i).first().fill(
        `${env.mockUrl}/api/mock/json/protected?mode=bearer`,
      );

      // Auth: Bearer Token {{apiToken}}
      await apiDialog.getByRole("tab", { name: /认证/ }).or(apiDialog.getByText("认证", { exact: true })).first().click();
      await selectControlOption(page, apiDialog, /认证类型|^认证$/i, /Bearer Token/i);
      await fillControl(apiDialog, /^Token$/i, "{{apiToken}}");

      // Scripts: Pre-request pm.sendRequest -> /api/mock/json/auth-token & Post-response inspection
      await fillApiScript(
        apiDialog,
        "pre",
        `const tokenRes = await pm.sendRequest({ method: "POST", url: "${env.mockUrl}/api/mock/json/auth-token" });\n` +
          `pm.variables.set("apiToken", tokenRes.data.token);`,
      );
      await fillApiScript(
        apiDialog,
        "post",
        `if (pm.response && pm.response.data && Array.isArray(pm.response.data.rows)) {\n` +
          `  pm.response.data.meta = { source: "post-script", count: pm.response.data.rows.length };\n` +
          `}`,
      );

      await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
      await expect(apiDialog).toContainText("受保护指标A", { timeout: 15_000 });
      await apiDialog.getByRole("button", { name: /^下一步$/ }).first().click();

      // Step 2: 使用JSONPath解析 + 选择JSON节点 (全选下一层) + 添加数据表
      const jsonPathCheckbox = apiDialog
        .getByRole("checkbox", { name: /使用JSONPath解析/ })
        .or(apiDialog.getByLabel(/使用JSONPath解析/))
        .first();
      await expect(jsonPathCheckbox).toBeVisible();
      if (!(await jsonPathCheckbox.isChecked())) {
        await jsonPathCheckbox.click();
      }

      await apiDialog.getByRole("button", { name: /选择JSON节点/ }).first().click();
      const nodeModal = getSubDialog(page, /选择JSON节点/);
      await expect(nodeModal).toBeVisible();

      const metaNode = nodeModal.getByText(/meta|rows/).first();
      await expect(metaNode).toBeVisible();
      await metaNode.click();
      const selectNextLayerBtn = nodeModal.getByRole("button", { name: /全选下一层/ }).first();
      await expect(selectNextLayerBtn).toBeVisible();
      await selectNextLayerBtn.click();
      await nodeModal.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(nodeModal).toBeHidden();

      // Add second table in JSONPath mode
      const addTableBtn = apiDialog.getByRole("button", { name: /添加数据表/ }).first();
      await expect(addTableBtn).toBeVisible();
      await addTableBtn.click();

      await apiDialog.getByRole("button", { name: /^下一步$/ }).first().click();
      await expect(apiDialog).toContainText(/数据预览|3 步骤三/);
      await apiDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(apiDialog).toBeHidden();

      // Override column type in 数据结构 tab
      const apiConn = getConnectionTreeItem(dialog, /apiv2|protected|API/i);
      await expect(apiConn).toBeVisible();
      const firstTable = getTableTreeItem(dialog, /table/i);
      await firstTable.click();

      const schemaTab = dialog.getByRole("tab", { name: /数据结构/ }).or(dialog.getByRole("button", { name: /数据结构/ })).first();
      await expect(schemaTab).toBeVisible();
      await schemaTab.click();
      await expect(dialog).toContainText("原始字段名");

      const firstTypeSelect = dialog
        .locator("table select, table [role='combobox']")
        .first();
      await expect(firstTypeSelect).toBeVisible();
      const tagName = await firstTypeSelect.evaluate((el) => el.tagName.toLowerCase());
      if (tagName === "select") {
        await firstTypeSelect.selectOption({ label: "字符串" });
      } else {
        await firstTypeSelect.click();
        await page.getByRole("option", { name: "字符串", exact: true }).first().click();
      }

      await commitMainDataDialog(dialog);
      await saveAndReloadProject(page, project.id);

      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(snapshot.dataSources.length).toBeGreaterThanOrEqual(1);
      const reopened = await openDataModal(page, "edit");
      await expect(reopened).toContainText(/apiv2|protected/i);
      await commitMainDataDialog(reopened);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T3.03
  test("T3.03 项目参数 ({:param}) shared across API URL/params & 数据条件 (项目参数 rule) + reactive re-evaluation", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "dc-t3-03-project-params", {
        viaApi: true,
        trackIds: createdIds,
      });

      await setProjectParamsAndConcurrency(page, {
        params: [{ name: "regionParam", defaultValue: "华东", type: "文本", description: "区域筛选" }],
      });

      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /^API$/);
      const apiDialog = getSubDialog(page, /连接API/i);
      await apiDialog
        .getByPlaceholder(/https:\/\/ or http:\/\/|URL/i)
        .first()
        .fill(`${env.mockUrl}/api/mock/json/sales?region={:regionParam}`);
      await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
      await expect(apiDialog).toContainText("华东", { timeout: 15_000 });
      await expect(apiDialog).not.toContainText("华北");

      await apiDialog.getByRole("button", { name: /^下一步$/ }).first().click();
      await apiDialog.getByRole("button", { name: /^下一步$/ }).first().click();
      await apiDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await commitMainDataDialog(dialog);

      // Create 数据条件 referencing 项目参数 regionParam == "华东"
      const condDialog = await openDataConditionsDialog(page);
      await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
      await fillControl(condDialog, /条件名称/, "区域华东判断");
      await setConditionRuleSource(page, condDialog, /项目参数/);
      await setConditionRuleField(page, condDialog, /regionParam/);
      await setConditionRuleOperator(page, condDialog, /^等于$/);
      await setConditionRuleValue(condDialog, "华东");
      await condDialog.getByRole("button", { name: /保存条件|确定/ }).last().click();
      await expect(condDialog).toBeHidden();

      // Update 项目参数 defaultValue -> "华北" -> refresh -> verify reactive API data + condition re-evaluation
      const settingsDialog = await openProjectSettings(page, "项目参数");
      const defaultInputs = settingsDialog.locator('input[placeholder="默认值"], input[placeholder*="默认值"]');
      await defaultInputs.first().fill("华北");
      await settingsDialog.getByRole("button", { name: /保存设置|确定/ }).first().click();
      await expect(settingsDialog).toBeHidden();
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);

      await resetMockServer(request);
      await pressWorkbenchShortcut(page, "refresh-data");
      await expect
        .poll(
          async () => {
            const res = await request.get(`${env.mockUrl}/api/mock/_requests`);
            if (res.status() !== 200) return false;
            const log = decodeMockRequestsFb(await res.body());
            return log.requests.some(
              (r) =>
                r.path === "/api/mock/json/sales" &&
                r.query.some((q) => q.key === "region" && q.value === "华北"),
            );
          },
          { timeout: 15_000, message: "Expected ⌘F5 to trigger /api/mock/json/sales?region=华北" },
        )
        .toBe(true);
      await waitForAnimationFrames(page, 4);

      const editDialog = await openDataModal(page, "edit");
      await getTableTreeItem(editDialog, /table|data|sales/i).click();
      await expect(editDialog).toContainText("华北", { timeout: 15_000 });
      await commitMainDataDialog(editDialog);

      const condReopen = await openDataConditionsDialog(page);
      await condReopen.getByText("区域华东判断").first().click();
      await expect(condReopen.locator('input[aria-label="条件阈值"]').first()).toHaveValue("华东");
      await condReopen.getByRole("button", { name: /保存条件|取消|确定/ }).last().click();
      await expect(condReopen).toBeHidden();

      await saveProject(page, project.id);
      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(snapshot.dataConditions.length).toBeGreaterThanOrEqual(1);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T3.04
  test("T3.04 Concurrency limit (请求数据并发数量 = 1) + multi-source manual refresh (⌘F5) hitting /api/mock/json/tick across 3 sources", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "dc-t3-04-concurrency-tick", {
        viaApi: true,
        trackIds: createdIds,
      });

      await setProjectParamsAndConcurrency(page, { concurrency: 1 });

      const dialog = await openDataModal(page, "add");
      for (const idx of [1, 2, 3]) {
        if (idx > 1) {
          await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
        }
        await selectConnectorCard(dialog, /^API$/);
        const apiDialog = getSubDialog(page, /连接API/i);
        await apiDialog
          .getByPlaceholder(/https:\/\/ or http:\/\/|URL/i)
          .first()
          .fill(`${env.mockUrl}/api/mock/json/tick?src=${idx}`);
        await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDialog).toContainText("JSON点位", { timeout: 15_000 });
        await apiDialog.getByRole("button", { name: /^下一步$/ }).first().click();
        await apiDialog.getByRole("button", { name: /^下一步$/ }).first().click();
        await apiDialog.getByRole("button", { name: /^确定$/ }).last().click();
      }
      await commitMainDataDialog(dialog);

      await saveAndReloadProject(page, project.id);

      await resetMockServer(request);
      await pressWorkbenchShortcut(page, "refresh-data");

      await expect
        .poll(
          async () => {
            const res = await request.get(`${env.mockUrl}/api/mock/_requests`);
            if (res.status() !== 200) return false;
            const log = decodeMockRequestsFb(await res.body());
            const ticks = log.requests.filter((r) => r.path === "/api/mock/json/tick");
            const seen = new Set(
              ticks.map((r) => r.query.map((q) => `${q.key}=${q.value}`).sort().join("&")),
            );
            return seen.size >= 3;
          },
          { timeout: 20_000, message: "Expected all 3 tick sources to execute on ⌘F5 refresh" },
        )
        .toBe(true);

      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(snapshot.dataSources.length).toBeGreaterThanOrEqual(3);
      expect(snapshot.settings?.requestConcurrency).toBe(1);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T3.05
  test("T3.05 MySQL SQL mode ({param:default} + {:projectParam}) + 数据条件 (<倒数行号> & <数据条数>)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "dc-t3-05-mysql-sql-conditions", {
        viaApi: true,
        trackIds: createdIds,
      });

      await setProjectParamsAndConcurrency(page, {
        params: [{ name: "targetZone", defaultValue: "A区机房", type: "文本" }],
      });

      const dialog = await openDataModal(page, "add");
      const mysqlDialog = await addMysqlSource(page, dialog, {
        name: "MySQL参数SQL",
        host: "127.0.0.1",
        port: "3307",
        username: "root",
        password: "digitaltwin-root-local",
        database: env.fixtureDbName,
        mode: "SQL",
        sql: "SELECT device_code, zone, temperature, status FROM device_metrics WHERE zone = '{:targetZone}' AND temperature >= {minTemp:20}",
      });
      await expect(mysqlDialog).toContainText("DEV-001", { timeout: 15_000 });
      await expect(mysqlDialog).toContainText("DEV-002");
      await mysqlDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(mysqlDialog).toBeHidden();
      await commitMainDataDialog(dialog);

      // Build 数据条件 with <倒数行号> and <数据条数>
      const condDialog = await openDataConditionsDialog(page);
      await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
      await fillControl(condDialog, /条件名称/, "SQL行数校验");

      await setConditionRuleSource(page, condDialog, /MySQL参数SQL/, 0);
      await setConditionRuleField(page, condDialog, /<倒数行号>|倒数行号|\$reverse-row/i, 0);
      const modeCombo = condDialog.getByRole("combobox", { name: "匹配行方式" }).first();
      await expect(modeCombo).toBeVisible();
      await modeCombo.click();
      await page.getByRole("option", { name: /最后一条数据/ }).first().click();
      await setConditionRuleOperator(page, condDialog, /^等于$/, 0);
      await setConditionRuleValue(condDialog, "1", 0);

      await condDialog.getByRole("button", { name: /新建条件/ }).first().click();
      await setConditionRuleSource(page, condDialog, /MySQL参数SQL/);
      await setConditionRuleField(page, condDialog, /<数据条数>|数据条数|\$count/i);
      await setConditionRuleOperator(page, condDialog, /^等于$/);
      await setConditionRuleValue(condDialog, "2");

      await condDialog.getByRole("button", { name: /保存条件|确定/ }).last().click();
      await expect(condDialog).toBeHidden();

      await saveProject(page, project.id);
      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(snapshot.dataConditions.length).toBeGreaterThanOrEqual(1);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T3.06
  test("T3.06 WebSocket (主动拉取数据 /ws/json-pull + {:param}) + 数据刷新频率 (自定义 & per-table override) + playback-only notice", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "dc-t3-06-ws-pull-refresh", {
        viaApi: true,
        trackIds: createdIds,
      });

      await setProjectParamsAndConcurrency(page, {
        params: [{ name: "wsSite", defaultValue: "east-1", type: "文本" }],
      });

      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /WebSocket/i);
      const wsDialog = getSubDialog(page, /添加Websocket连接|WebSocket/i);
      await expect(wsDialog).toBeVisible();

      await fillControl(wsDialog, /连接名称/, "WS拉取源");
      await selectControlOption(page, wsDialog, /^协议$/, "Ws");
      await selectControlOption(page, wsDialog, /^模式$/, "主动拉取数据");
      await fillControl(wsDialog, /^url$/i, env.wsJsonPullUrl || "");
      await fillControl(wsDialog, /事件名/, "telemetry");
      await fillControl(wsDialog, /事件参数/, "site={:wsSite}");

      // Define fields (key, event, site)
      const addFieldBtn = wsDialog.getByRole("button", { name: "添加字段", exact: true }).first();
      const fieldPairs = [
        ["key", "key"],
        ["event", "event"],
        ["site", "site"],
      ];
      for (let i = 0; i < fieldPairs.length; i += 1) {
        await addFieldBtn.click();
        await wsDialog.getByLabel(`字段名 ${i + 1}`, { exact: true }).fill(fieldPairs[i]![0]!);
        await wsDialog.getByLabel(`数据字段名 ${i + 1}`, { exact: true }).fill(fieldPairs[i]![1]!);
      }

      await wsDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(wsDialog).toBeHidden();

      // Connection view: verify playback-only notice + set unified 自定义 15s
      await getConnectionTreeItem(dialog, "WS拉取源").click();
      await expect(dialog).toContainText("数据自动刷新只在项目全屏播放或打开项目链接时才起作用");

      await selectControlOption(page, dialog, /数据刷新频率/, "自定义");
      const connSecInput = await fillControl(dialog, /自定义|秒数|间隔/, "15");
      await connSecInput.press("Enter");

      // Table view: set per-table override 自定义 5s
      await getTableTreeItem(dialog, "telemetry").click();
      await selectControlOption(page, dialog, /数据刷新频率/, "自定义");
      const tblSecInput = await fillControl(dialog, /自定义|秒数|间隔/, "5");
      await tblSecInput.press("Enter");

      await commitMainDataDialog(dialog);
      await saveAndReloadProject(page, project.id);

      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(JSON.stringify(snapshot.dataSources)).toContain("WS拉取源");
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T3.07
  test("T3.07 Webhook (累积更新 + maxRows=5, real sendWebhookPayload batches) + 数据条件 (multi-group OR + intra-group AND)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const project = await createAndOpenProject(page, request, "dc-t3-07-webhook-fifo-cond", {
        viaApi: true,
        trackIds: createdIds,
      });

      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /Webhook/i);
      const whDialog = getSubDialog(page, /添加Webhook连接|Webhook/i);
      await expect(whDialog).toBeVisible();

      await fillControl(whDialog, /连接名称/, "告警Webhook");
      await selectControlOption(page, whDialog, /数据响应/, "累积更新");
      await fillControl(whDialog, /最大数据量/, "5");
      await fillControl(whDialog, /表名/, "alerts");

      const urlInput = whDialog.locator('input[readonly], input[disabled]').filter({ hasText: /^$/ }).first();
      await expect(urlInput).toBeVisible();
      const generatedUrl = await urlInput.inputValue();
      expect(generatedUrl).toMatch(/webhook/i);

      // Define level (字符串) & score (数字)
      const addFieldBtn = whDialog.getByRole("button", { name: "添加字段", exact: true }).first();
      await addFieldBtn.click();
      await whDialog.getByLabel("字段名 1", { exact: true }).fill("level");
      await whDialog.getByLabel("数据字段名 1", { exact: true }).fill("level");
      await addFieldBtn.click();
      await whDialog.getByLabel("字段名 2", { exact: true }).fill("score");
      await whDialog.getByLabel("字段类型 2", { exact: true }).selectOption({ label: "数字" });
      await whDialog.getByLabel("数据字段名 2", { exact: true }).fill("score");

      await whDialog.getByRole("button", { name: /^(确认|确定)$/ }).last().click();
      await expect(whDialog).toBeHidden();
      await commitMainDataDialog(dialog);

      // Send 2 real HTTP POST batches totaling 7 rows -> maxRows=5 keeps newest 5
      const channelMatch = generatedUrl.match(/\/api\/webhooks\/[^/]+\/([^/?#]+)/);
      const target = channelMatch?.[1]
        ? { projectId: project.id, channel: decodeURIComponent(channelMatch[1]) }
        : generatedUrl;

      const res1 = await sendWebhookPayload(request, target, {
        alerts: [
          { level: "info", score: 10 },
          { level: "warn", score: 45 },
          { level: "info", score: 20 },
        ],
      });
      expect(res1.status()).toBeLessThan(300);

      const res2 = await sendWebhookPayload(request, target, {
        alerts: [
          { level: "critical", score: 88 },
          { level: "warn", score: 60 },
          { level: "info", score: 30 },
          { level: "critical", score: 97 },
        ],
      });
      expect(res2.status()).toBeLessThan(300);

      const editDialog = await openDataModal(page, "edit");
      await getTableTreeItem(editDialog, "alerts").click();
      await expect(editDialog).toContainText("全部5条");
      await expect(editDialog).toContainText("97");
      await commitMainDataDialog(editDialog);

      // Multi-group OR + intra-group AND 数据条件
      const condDialog = await openDataConditionsDialog(page);
      await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
      await fillControl(condDialog, /条件名称/, "复合告警条件");
      await setConditionRuleSource(page, condDialog, /告警Webhook/, 0);
      await setConditionRuleField(page, condDialog, "level", 0);
      await setConditionRuleOperator(page, condDialog, /^等于$/, 0);
      await setConditionRuleValue(condDialog, "critical", 0);

      await condDialog.getByRole("button", { name: /新建条件/ }).first().click();
      await setConditionRuleSource(page, condDialog, /告警Webhook/);
      await setConditionRuleField(page, condDialog, "score");
      await setConditionRuleOperator(page, condDialog, /^大于$/);
      await setConditionRuleValue(condDialog, "80");

      await condDialog.getByRole("button", { name: /新建分组/ }).first().click();
      await setConditionRuleSource(page, condDialog, /告警Webhook/);
      await setConditionRuleField(page, condDialog, "score");
      await setConditionRuleOperator(page, condDialog, /^大于$/);
      await setConditionRuleValue(condDialog, "95");

      await condDialog.getByRole("button", { name: /保存条件|确定/ }).last().click();
      await expect(condDialog).toBeHidden();

      await saveProject(page, project.id);
      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(snapshot.dataConditions.length).toBeGreaterThanOrEqual(1);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T3.08
  test("T3.08 PostMessage (实时更新 -> 修改数据源 -> 累积更新, dispatchPostMessage with linkId) + InspectorPanel 看板公共数据 sync", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const project = await createAndOpenProject(page, request, "dc-t3-08-postmessage-sync", {
        viaApi: true,
        trackIds: createdIds,
      });

      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /PostMessage/i);
      const pmDialog = getSubDialog(page, /postMessageTips|PostMessage/i);
      await expect(pmDialog).toBeVisible();

      await fillControl(pmDialog, /连接名称/, "实时消息源");
      await selectControlOption(page, pmDialog, /数据响应/, "实时更新");

      const linkIdInput = pmDialog
        .getByLabel("linkId", { exact: true })
        .or(pmDialog.locator('#pm-link-id, input[readonly], input[disabled]'))
        .first();
      await expect(linkIdInput).toBeVisible();
      const linkId = await linkIdInput.inputValue();
      expect(linkId.trim().length).toBeGreaterThan(3);

      await fillControl(pmDialog, /表名/, "events");
      const addFieldBtn = pmDialog.getByRole("button", { name: "添加字段", exact: true }).first();
      await addFieldBtn.click();
      await pmDialog.getByLabel("字段名 1", { exact: true }).fill("code");
      await pmDialog.getByLabel("数据字段名 1", { exact: true }).fill("code");
      await addFieldBtn.click();
      await pmDialog.getByLabel("字段名 2", { exact: true }).fill("val");
      await pmDialog.getByLabel("数据字段名 2", { exact: true }).fill("val");

      await pmDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(pmDialog).toBeHidden();
      await commitMainDataDialog(dialog);

      // Dispatch PostMessage in 实时更新 mode
      await dispatchPostMessage(page, { linkId, events: [{ code: "E1", val: 10 }] });

      // Edit source via 修改数据源 -> switch to 累积更新 (maxRows=3)
      const editDialog = await openDataModal(page, "edit");
      await getConnectionTreeItem(editDialog, "实时消息源").click();
      await editDialog.getByRole("button", { name: /修改数据源/ }).first().click();

      const pmEditDialog = getSubDialog(page, /postMessageTips|PostMessage/i);
      await selectControlOption(page, pmEditDialog, /数据响应/, "累积更新");
      await fillControl(pmEditDialog, /最大数据量/, "3");
      await pmEditDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(pmEditDialog).toBeHidden();
      await commitMainDataDialog(editDialog);

      await dispatchPostMessage(page, { linkId, events: [{ code: "E2", val: 20 }] });
      await dispatchPostMessage(page, { linkId, events: [{ code: "E3", val: 30 }] });

      // Verify InspectorPanel 看板公共数据 sync when no layer selected
      await clearCanvasSelection(page);
      await expectPublicDataSourceVisible(page, "实时消息源");

      await saveProject(page, project.id);
      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(JSON.stringify(snapshot.dataSources)).toContain("实时消息源");
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T3.09
  test("T3.09 SQLite .db multi-table upload + 搜索关键词 + inline rename (connection & table alias) + 数据结构 alias + DTPJ reload persistence", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const project = await createAndOpenProject(page, request, "dc-t3-09-sqlite-rename", {
        viaApi: true,
        trackIds: createdIds,
      });

      const dbFixture = dataFixtures.createSqliteDbFixture(undefined, "warehouse.db");
      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /SQLite数据库/i);
      const sqliteDialog = getSubDialog(page, /连接sqlite|SQLite/i);
      await uploadFileAndVerifyCopyLock(sqliteDialog, "临时SQLite", dbFixture.filePath, false);

      await expect(getTableTreeItem(dialog, "sensors")).toBeVisible();
      await expect(getTableTreeItem(dialog, "alerts")).toBeVisible();
      await expect(getTableTreeItem(dialog, "empty_table")).toBeVisible();

      // Filter sidebar via 搜索关键词
      const searchInput = await getSidebarSearchInput(dialog);
      await searchInput.fill("alerts");
      await expect(getTableTreeItem(dialog, "alerts")).toBeVisible();
      await expect(getTableTreeItem(dialog, "sensors")).toBeHidden();
      await searchInput.fill("");
      await expect(getTableTreeItem(dialog, "sensors")).toBeVisible();

      // Inline rename connection
      await getConnectionTreeItem(dialog, "临时SQLite").click();
      const connRenameBtn = dialog
        .locator(".table-rename, [aria-label*='重命名'], button[title*='重命名']")
        .first();
      await expect(connRenameBtn).toBeVisible();
      await connRenameBtn.click();
      const renameInput = dialog.locator("input:focus, input[aria-label*='重命名']").first();
      await expect(renameInput).toBeVisible();
      await renameInput.fill("仓库SQLite");
      await renameInput.press("Enter");
      await expect(getConnectionTreeItem(dialog, "仓库SQLite")).toBeVisible();

      // Inline rename table & edit column alias in 数据结构
      const sensorsItem = getTableTreeItem(dialog, "sensors");
      await sensorsItem.click();
      const tblRenameBtn = sensorsItem
        .locator(".edit-alias-icon, button[aria-label='重命名数据表'], button[title='重命名数据表']")
        .first();
      await expect(tblRenameBtn).toBeVisible();
      await tblRenameBtn.click();
      const tblRenameInput = dialog.locator("input:focus, input[aria-label='编辑数据表名称']").first();
      await expect(tblRenameInput).toBeVisible();
      await tblRenameInput.fill("传感器台账");
      await tblRenameInput.press("Enter");

      const schemaTab = dialog.getByRole("tab", { name: /数据结构/ }).or(dialog.getByRole("button", { name: /数据结构/ })).first();
      await schemaTab.click();
      const zoneInput = dialog.locator("table tr").filter({ hasText: "zone" }).locator("input").first();
      if ((await zoneInput.count()) > 0) {
        await zoneInput.fill("所在区域");
        await zoneInput.press("Enter");
      }

      await commitMainDataDialog(dialog);
      await saveAndReloadProject(page, project.id);

      const snapshot = await fetchProjectSnapshot(request, project.id);
      const serialized = JSON.stringify(snapshot.dataSources);
      expect(serialized).toContain("仓库SQLite");
      expect(serialized).toContain("传感器台账");
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T3.10
  test("T3.10 CSV UTF-8 + B/S 是否拷贝数据文件到项目根目录 lock + 替换数据源 (API -> CSV partial mapping with 不替换)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "dc-t3-10-csv-replace", {
        viaApi: true,
        trackIds: createdIds,
      });

      const csv = dataFixtures.createCsvFixture(
        undefined,
        "utf8_sales.csv",
        "region,category,amount,orders\n华东,服务器,500,25\n华南,网络设备,380,19\n",
      );

      // 1. Add API source (id, region, category, amount, orders)
      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /^API$/);
      const apiDialog = getSubDialog(page, /连接API/i);
      await apiDialog.getByPlaceholder(/https:\/\/ or http:\/\/|URL/i).first().fill(`${env.mockUrl}/api/mock/json/sales`);
      await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
      await expect(apiDialog).toContainText("华东", { timeout: 15_000 });
      await apiDialog.getByRole("button", { name: /^下一步$/ }).first().click();
      await apiDialog.getByRole("button", { name: /^下一步$/ }).first().click();
      await apiDialog.getByRole("button", { name: /^确定$/ }).last().click();

      // 2. Add CSV source and verify B/S copy lock
      await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
      await selectConnectorCard(dialog, /^CSV$/);
      const csvDialog = getSubDialog(page, /连接CSV/i);
      await uploadFileAndVerifyCopyLock(csvDialog, "新CSV源", csv.filePath, true);
      await commitMainDataDialog(dialog);

      // Bind the API source to a chart so it is active/used in 替换数据源
      await bindChartToPublicSource(page, /apiv2|API|sales/i);

      // 3. Replace API source with CSV partial mapping (leave at least one field as 不替换)
      const editDialog = await openDataModal(page, "edit");
      await editDialog.getByRole("button", { name: /替换数据源/ }).first().click();
      const apiCheck = editDialog
        .locator('[data-testid^="replace-source-card-"]')
        .filter({ hasNotText: "新CSV源" })
        .locator('input[type="checkbox"]')
        .first();
      await expect(apiCheck).toBeVisible();
      if (!(await apiCheck.isChecked().catch(() => false))) {
        await apiCheck.click();
      }
      await editDialog.getByRole("button", { name: /^下一步$/ }).first().click();

      const mapDialog = getSubDialog(page, /设置数据字段映射|替换数据源/);
      await expect(mapDialog).toBeVisible();
      await selectDropdownByLabel(page, mapDialog, /目标表|替换表|目标数据表/, /utf8_sales|新CSV源/);
      await expect(mapDialog).toContainText("不替换");
      const idSelect = mapDialog.getByRole("combobox", { name: "映射字段 id" }).or(mapDialog.locator('select[aria-label="映射字段 id"]')).first();
      if ((await idSelect.count()) > 0) {
        await idSelect.selectOption({ label: "orders" });
      }
      await mapDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(mapDialog).toBeHidden();
      await commitMainDataDialog(editDialog);
      await clearCanvasSelection(page);

      await saveAndReloadProject(page, project.id);
      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(JSON.stringify(snapshot.dataSources)).toContain("新CSV源");
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T3.11
  test("T3.11 MySQL 连接历史 save/reuse + 修改数据源 (表/视图 -> SQL mode switch + 预览)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "dc-t3-11-mysql-history-edit", {
        viaApi: true,
        trackIds: createdIds,
      });

      const dialog = await openDataModal(page, "add");
      const mysqlDialog = await addMysqlSource(page, dialog, {
        name: "历史MySQL",
        host: "127.0.0.1",
        port: "3307",
        username: "root",
        password: "digitaltwin-root-local",
        database: env.fixtureDbName,
        mode: "表/视图",
        tables: ["sales_records"],
        saveHistoryAlias: "本地MySQL",
      });
      await mysqlDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(mysqlDialog).toBeHidden();

      // Re-open via 修改数据源 -> verify 连接历史 -> switch to SQL mode + 预览
      await getConnectionTreeItem(dialog, "历史MySQL").click();
      await dialog.getByRole("button", { name: /修改数据源/ }).first().click();
      const editMysql = getSubDialog(page, /连接Mysql/i);
      await expect(editMysql).toBeVisible();

      // Check 连接历史 select contains saved entry
      const historyTrigger = editMysql.getByRole("combobox", { name: "连接历史" }).first();
      await expect(historyTrigger).toBeVisible();
      await historyTrigger.click();
      await expect(page.getByText(/127\.0\.0\.1----3307----root/).first()).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(editMysql).toBeVisible();
      await expect(historyTrigger).toHaveAttribute("aria-expanded", "false");

      const sqlRadio = editMysql.getByRole("radio", { name: "SQL", exact: true }).first();
      await sqlRadio.click();
      const addSqlBtn = editMysql.getByRole("button", { name: /添加SQL语句/ }).first();
      if ((await addSqlBtn.count()) > 0 && (await addSqlBtn.isVisible().catch(() => false))) {
        await addSqlBtn.click();
      }
      await editMysql
        .locator("textarea")
        .last()
        .fill("SELECT region, SUM(amount) AS total_amount FROM sales_records GROUP BY region");
      await editMysql.getByRole("button", { name: /^预览$/ }).first().click();
      await expect(editMysql).toContainText("华东", { timeout: 15_000 });
      await editMysql.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(editMysql).toBeHidden();
      await commitMainDataDialog(dialog);

      await saveAndReloadProject(page, project.id);
      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(JSON.stringify(snapshot.dataSources)).toContain("历史MySQL");
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T3.12
  test("T3.12 InfluxDB (OSS + 组织名 + InfluxDB 2 Flux /api/mock/influx/v2/api/v2/query) + 数据条件 (为空/不为空/包含)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "dc-t3-12-influx-v2-oss", {
        viaApi: true,
        trackIds: createdIds,
      });

      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /InfluxDB数据库/i);
      const influxDialog = getSubDialog(page, /连接InfluxDB/i);
      await expect(influxDialog).toBeVisible();

      await fillControl(influxDialog, /连接名称/, "时序Influx2");
      await fillControl(influxDialog, /主机号/, `${env.mockUrl}/api/mock/influx/v2`);
      await selectControlOption(page, influxDialog, /^部署$/, "OSS");
      const orgInput = await fillControl(influxDialog, /组织名/, "e2e-org");
      await expect(orgInput).toBeVisible();

      await selectControlOption(page, influxDialog, /^版本$/, "InfluxDB 2");
      await fillControl(influxDialog, /^token$/i, "e2e-influx-token");

      await influxDialog.getByRole("button", { name: /^连接$/ }).first().click();
      await selectControlOption(page, influxDialog, /^数据库$/, "iot_metrics");

      const sqlRadio = influxDialog.getByRole("radio", { name: "SQL", exact: true }).first();
      await sqlRadio.click();
      const addSqlBtn = influxDialog.getByRole("button", { name: /添加SQL语句/ }).first();
      if ((await addSqlBtn.count()) > 0 && (await addSqlBtn.isVisible().catch(() => false))) {
        await addSqlBtn.click();
      }
      await influxDialog
        .locator("textarea")
        .last()
        .fill('from(bucket: "iot_metrics") |> range(start: -1h)');
      await influxDialog.getByRole("button", { name: /^预览$/ }).first().click();
      await expect(influxDialog).toContainText("temp-01", { timeout: 15_000 });
      await influxDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await commitMainDataDialog(dialog);

      // 数据条件 with 包含 / 不为空 / 为空
      const condDialog = await openDataConditionsDialog(page);
      await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
      await fillControl(condDialog, /条件名称/, "传感器文本条件");
      await setConditionRuleSource(page, condDialog, /时序Influx2/, 0);
      await setConditionRuleField(page, condDialog, "sensor", 0);
      await setConditionRuleOperator(page, condDialog, /^包含$/, 0);
      await setConditionRuleValue(condDialog, "temp", 0);

      await condDialog.getByRole("button", { name: /新建条件/ }).first().click();
      await setConditionRuleSource(page, condDialog, /时序Influx2/);
      await setConditionRuleField(page, condDialog, "sensor");
      await setConditionRuleOperator(page, condDialog, /^不为空$/);

      await condDialog.getByRole("button", { name: /新建分组/ }).first().click();
      await setConditionRuleSource(page, condDialog, /时序Influx2/);
      await setConditionRuleField(page, condDialog, "sensor");
      await setConditionRuleOperator(page, condDialog, /^为空$/);

      await condDialog.getByRole("button", { name: /保存条件|确定/ }).last().click();
      await expect(condDialog).toBeHidden();

      await saveProject(page, project.id);
      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(snapshot.dataConditions.length).toBeGreaterThanOrEqual(1);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T3.13
  test("T3.13 Multi-file sources (.xlsx + .xls + .json) + folder-grouped & keyword-searched 数据条件", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const project = await createAndOpenProject(page, request, "dc-t3-13-files-folders", {
        viaApi: true,
        trackIds: createdIds,
      });

      const xlsx = dataFixtures.createMultiSheetXlsx(undefined, "t3_xlsx.xlsx");
      const xls = dataFixtures.createBiff8Xls(undefined, "t3_legacy.xls");
      const json = dataFixtures.createJsonFixture(undefined, "t3_data.json");

      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /^Excel$/);
      await uploadFileAndVerifyCopyLock(getSubDialog(page, /连接Excel/i), "文件XLSX", xlsx.filePath);

      await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
      await selectConnectorCard(dialog, /^Excel$/);
      await uploadFileAndVerifyCopyLock(getSubDialog(page, /连接Excel/i), "文件XLS", xls.filePath);

      await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
      await selectConnectorCard(dialog, /^JSON$/);
      await uploadFileAndVerifyCopyLock(getSubDialog(page, /连接JSON/i), "文件JSON", json.filePath);

      await commitMainDataDialog(dialog);

      // Folder-grouped & keyword-searched 数据条件
      const condDialog = await openDataConditionsDialog(page);
      await setConditionFolder(condDialog, "销售监控");
      await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
      const folderPicker1 = condDialog.locator('dialog[aria-label="添加条件分组选择"]');
      await expect(folderPicker1).toBeVisible();
      await folderPicker1.getByRole("combobox", { name: "选择条件所属分组" }).click();
      await page.getByRole("option", { name: "销售监控", exact: true }).first().click();
      await folderPicker1.getByRole("button", { name: "确认", exact: true }).click();
      await expect(folderPicker1).toBeHidden();
      await fillControl(condDialog, /条件名称/, "销量达标");
      await ensureConditionHasRule(condDialog);
      await setConditionRuleSource(page, condDialog, /文件XLSX/);
      await setConditionRuleField(page, condDialog, "amount");
      await setConditionRuleOperator(page, condDialog, /^大于$/);
      await setConditionRuleValue(condDialog, "100");

      await setConditionFolder(condDialog, "设备告警");
      await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
      const folderPicker2 = condDialog.locator('dialog[aria-label="添加条件分组选择"]');
      await expect(folderPicker2).toBeVisible();
      await folderPicker2.getByRole("combobox", { name: "选择条件所属分组" }).click();
      await page.getByRole("option", { name: "设备告警", exact: true }).first().click();
      await folderPicker2.getByRole("button", { name: "确认", exact: true }).click();
      await expect(folderPicker2).toBeHidden();
      await fillControl(condDialog, /条件名称/, "订单告警");
      await ensureConditionHasRule(condDialog);
      await setConditionRuleSource(page, condDialog, /文件XLSX/);
      await setConditionRuleField(page, condDialog, "orders");
      await setConditionRuleOperator(page, condDialog, /^大于$/);
      await setConditionRuleValue(condDialog, "5");

      const searchBox = condDialog.getByPlaceholder(/搜索/).first();
      await expect(searchBox).toBeVisible();
      await searchBox.fill("订单告警");
      const listPane = condDialog
        .locator('input[aria-label="搜索条件关键词"]')
        .locator("xpath=ancestor::div[3]")
        .first();
      await expect(listPane).toBeVisible();
      await expect(listPane).toContainText("订单告警");
      await expect(listPane.getByText("销量达标")).toBeHidden();
      await searchBox.fill("");

      await condDialog.getByRole("button", { name: /保存条件|确定/ }).last().click();
      await expect(condDialog).toBeHidden();

      await saveAndReloadProject(page, project.id);
      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(snapshot.dataSources.length).toBeGreaterThanOrEqual(3);
      expect(snapshot.dataConditions.length).toBeGreaterThanOrEqual(2);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T3.14
  test("T3.14 Staged unsaved source + 修改数据源 + 删除数据源 (confirm modal) + Ctrl+S save & reload roundtrip", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const project = await createAndOpenProject(page, request, "dc-t3-14-staged-delete", {
        viaApi: true,
        trackIds: createdIds,
      });

      const json = dataFixtures.createJsonFixture(undefined, "staged.json");
      const csv = dataFixtures.createCsvFixture(undefined, "to_delete.csv");

      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /^JSON$/);
      await uploadFileAndVerifyCopyLock(getSubDialog(page, /连接JSON/i), "临时JSON", json.filePath);

      const stagedNode = getConnectionTreeItem(dialog, "临时JSON");
      await expect(stagedNode).toBeVisible();
      await expect(stagedNode).toContainText(/unsaved/i);

      await stagedNode.click();
      await dialog.getByRole("button", { name: /修改数据源/ }).first().click();
      const editJson = getSubDialog(page, /连接JSON/i);
      await fillControl(editJson, /连接名称/, "已修改JSON");
      await editJson.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(getConnectionTreeItem(dialog, "已修改JSON")).toBeVisible();

      // Add second CSV source, test delete cancel then delete confirm
      await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
      await selectConnectorCard(dialog, /^CSV$/);
      await uploadFileAndVerifyCopyLock(getSubDialog(page, /连接CSV/i), "待删CSV", csv.filePath);

      await getConnectionTreeItem(dialog, "待删CSV").click();
      await dialog.getByRole("button", { name: /删除数据源/ }).first().click();
      const confirmDelete = getSubDialog(page, /删除数据源/);
      await expect(confirmDelete).toBeVisible();
      await expect(confirmDelete).toContainText(/你确定要删除这个数据源吗/);
      await confirmDelete.getByRole("button", { name: /^取消$/ }).first().click();
      await expect(getConnectionTreeItem(dialog, "待删CSV")).toBeVisible();

      await dialog.getByRole("button", { name: /删除数据源/ }).first().click();
      const confirmDelete2 = getSubDialog(page, /删除数据源/);
      await expect(confirmDelete2).toBeVisible();
      await expect(confirmDelete2).toContainText(/你确定要删除这个数据源吗/);
      await confirmDelete2.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(getConnectionTreeItem(dialog, "待删CSV")).toBeHidden();

      await commitMainDataDialog(dialog);
      await saveAndReloadProject(page, project.id);

      const snapshot = await fetchProjectSnapshot(request, project.id);
      const serialized = JSON.stringify(snapshot.dataSources);
      expect(serialized).toContain("已修改JSON");
      expect(serialized).not.toContain("待删CSV");
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T3.15
  test("T3.15 API ts/md5 auto-signing + 请求参数 + 项目参数 verified via /api/mock/_requests", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "dc-t3-15-api-md5-sign", {
        viaApi: true,
        trackIds: createdIds,
      });

      await setProjectParamsAndConcurrency(page, {
        params: [{ name: "apiRegion", defaultValue: "华南", type: "文本" }],
      });

      const signKey = "secret-e2e-key";
      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /^API$/);
      const apiDialog = getSubDialog(page, /连接API/i);

      await apiDialog
        .getByPlaceholder(/https:\/\/ or http:\/\/|URL/i)
        .first()
        .fill(`${env.mockUrl}/api/mock/json/sales`);

      // Query params: region={:apiRegion}
      await apiDialog.getByRole("tab", { name: /请求参数/ }).or(apiDialog.getByText("请求参数", { exact: true })).first().click();
      await apiDialog.getByPlaceholder(/请输入/).nth(0).fill("region");
      await apiDialog.getByPlaceholder(/请输入/).nth(1).fill("{:apiRegion}");

      // Configure auto-signing (ts/md5)
      const signKeyInput = apiDialog
        .getByLabel(/签名密钥|Sign Key|md5/i)
        .or(apiDialog.getByPlaceholder(/签名密钥|signKey|secret/i))
        .first();
      await expect(signKeyInput).toBeVisible();
      await signKeyInput.fill(signKey);

      await resetMockServer(request);
      await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
      await expect(apiDialog).toContainText("华南", { timeout: 15_000 });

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

      await apiDialog.getByRole("button", { name: /^下一步$/ }).first().click();
      await apiDialog.getByRole("button", { name: /^下一步$/ }).first().click();
      await apiDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await commitMainDataDialog(dialog);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T3.16
  test("T3.16 Enterprise DB contract error recovery (dbMockServers PG/MSSQL/MongoDB auth failure -> valid state/clean errorGate) + 数据条件 test", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/400|401|500|502|Authentication|Login failed|Failed to load resource/i],
    });
    const pgMock = await startPostgresMockServer({ rejectAuth: true });
    const mssqlMock = await startMssqlMockServer({ rejectLogin: true });
    const mongoMock = await startMongoMockServer({ rejectAuth: true });

    try {
      await resetMockServer(request);
      const project = await createAndOpenProject(page, request, "dc-t3-16-db-contract-recovery", {
        viaApi: true,
        trackIds: createdIds,
      });

      const dialog = await openDataModal(page, "add");

      // 1. PostgreSQL auth failure
      await selectConnectorCard(dialog, /Pgsql数据库/i);
      const pgDialog = getSubDialog(page, /连接Pgsql/i);
      await fillControl(pgDialog, /主机号/, pgMock.host);
      await fillControl(pgDialog, /端口号/, String(pgMock.port));
      await fillControl(pgDialog, /用户名/, "postgres");
      await fillControl(pgDialog, /密码/, "bad-pass");
      await pgDialog.getByRole("button", { name: /^连接$/ }).first().click();
      await expectErrorFeedback(page, pgDialog, /failed|失败|错误|拒绝|28P01|password|auth/i);
      await pgDialog.getByRole("button", { name: /^取消$/ }).first().click();
      await expect(pgDialog).toBeHidden();

      // 2. SQL Server login failure
      await selectConnectorCard(dialog, /SQL Server数据库/i);
      const mssqlDialog = getSubDialog(page, /连接SQL Server/i);
      await fillControl(mssqlDialog, /主机号/, mssqlMock.host);
      await fillControl(mssqlDialog, /端口号/, String(mssqlMock.port));
      await fillControl(mssqlDialog, /用户名/, "sa");
      await fillControl(mssqlDialog, /密码/, "bad-pass");
      await mssqlDialog.getByRole("button", { name: /^连接$/ }).first().click();
      await expectErrorFeedback(page, mssqlDialog, /failed|失败|错误|Login|18456/i);
      await mssqlDialog.getByRole("button", { name: /^取消$/ }).first().click();
      await expect(mssqlDialog).toBeHidden();

      // 3. MongoDB auth failure
      await selectConnectorCard(dialog, /MongoDB数据库/i);
      const mongoDialog = getSubDialog(page, /连接MongoDB/i);
      await fillControl(mongoDialog, /主机号/, mongoMock.host);
      await fillControl(mongoDialog, /端口号/, String(mongoMock.port));
      await fillControl(mongoDialog, /用户名/, "mongo_user");
      await fillControl(mongoDialog, /密码/, "bad-pass");
      await mongoDialog.getByRole("button", { name: /^连接$/ }).first().click();
      await expectErrorFeedback(page, mongoDialog, /failed|失败|错误|Auth|AuthenticationFailed/i);
      await mongoDialog.getByRole("button", { name: /^取消$/ }).first().click();
      await expect(mongoDialog).toBeHidden();

      // Clear expected negative-probe console/network errors, then recover cleanly with CSV + 数据条件
      expect(errorGate.getErrors().filter((e) => e.kind === "pageerror")).toHaveLength(0);
      errorGate.clear();

      const csv = dataFixtures.createCsvFixture(undefined, "recovery.csv");
      await selectConnectorCard(dialog, /^CSV$/);
      await uploadFileAndVerifyCopyLock(getSubDialog(page, /连接CSV/i), "恢复CSV", csv.filePath);
      await commitMainDataDialog(dialog);

      const condDialog = await openDataConditionsDialog(page);
      await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
      await fillControl(condDialog, /条件名称/, "恢复校验");
      await setConditionRuleSource(page, condDialog, /恢复CSV/, 0);
      await setConditionRuleField(page, condDialog, "amount", 0);
      await setConditionRuleOperator(page, condDialog, /^大于$/, 0);
      await setConditionRuleValue(condDialog, "300", 0);
      await condDialog.getByRole("button", { name: /保存条件|确定/ }).last().click();
      await expect(condDialog).toBeHidden();

      await saveProject(page, project.id);
      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(snapshot.dataSources.length).toBeGreaterThanOrEqual(1);
      expect(snapshot.dataConditions.length).toBeGreaterThanOrEqual(1);
      errorGate.assertClean();
    } finally {
      await Promise.all([pgMock.stop(), mssqlMock.stop(), mongoMock.stop()]);
      errorGate.detach();
    }
  });
});
