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
  getClosedPort,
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

async function selectConnectionNode(dialog: Locator, name: string | RegExp): Promise<void> {
  const item = getConnectionTreeItem(dialog, name);
  await expect(item).toBeVisible();
  const btn =
    typeof name === "string"
      ? item.getByRole("button", { name, exact: true }).first()
      : item
          .locator("button:not([aria-label^='收起']):not([aria-label^='展开']):not(.table-rename)")
          .filter({ hasText: name })
          .first();
  if ((await btn.count()) > 0 && (await btn.isVisible().catch(() => false))) {
    await btn.click();
    return;
  }
  await item.click();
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
  const byLabel = container
    .locator('select, [role="combobox"], button[aria-haspopup]')
    .and(container.getByLabel(labelPattern))
    .first();
  const trigger =
    (await byLabel.count()) > 0 && (await byLabel.isVisible().catch(() => false))
      ? byLabel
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
    const existingFolderMenu = container.getByRole("button", { name: `分组菜单 ${folderName}` }).first();
    if ((await existingFolderMenu.count()) === 0) {
      await groupPlusBtn.click();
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

async function uploadFileSource(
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
  await subDialog.getByRole("button", { name: /^确定$/ }).last().click();
  await expect(subDialog).toBeHidden();
}

test.describe("Tier 4 — 数据连接 Real-World Multi-Feature Application Scenarios", () => {
  test.describe.configure({ timeout: 120_000 });

  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  // T4.1
  test("T4.1 Prototype-to-Production Migration (Excel原型法 multi-sheet -> 项目参数 & 数据条件 -> Live MySQL 连接历史/表/视图/SQL -> 替换数据源 cutover -> Save/Reload/⌘F5)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "dc-t4-01-proto-to-prod", {
        viaApi: true,
        trackIds: createdIds,
      });

      // 1. Configure project parameters for later SQL parameterization
      await setProjectParamsAndConcurrency(page, {
        params: [
          { name: "targetRegion", defaultValue: "华东", type: "文本", description: "重点监控大区" },
          { name: "minAmount", defaultValue: "200", type: "数字", description: "最小金额阈值" },
        ],
      });

      // 2. Excel原型法: multi-sheet workbook matching production schema
      const xlsx = dataFixtures.createMultiSheetXlsx(undefined, "enterprise_proto.xlsx", [
        {
          name: "SalesProto",
          rows: [
            ["region", "category", "amount", "orders"],
            ["华东", "服务器", 420.5, 18],
            ["华南", "存储设备", 310, 12],
            ["华北", "网络设备", 360, 21],
          ],
        },
        {
          name: "DeviceProto",
          rows: [
            ["device_code", "zone", "temperature", "status"],
            ["DEV-001", "A区机房", 23.4, "normal"],
            ["DEV-003", "B区配电", 31.2, "alarm"],
          ],
        },
      ]);

      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /^Excel$/);
      await uploadFileSource(getSubDialog(page, /连接Excel/i), "业务原型Excel", xlsx.filePath);
      await expect(getTableTreeItem(dialog, "SalesProto")).toBeVisible();
      await expect(getTableTreeItem(dialog, "DeviceProto")).toBeVisible();
      await commitMainDataDialog(dialog);

      // 3. Create reusable 数据条件 referencing prototype table
      const condDialog = await openDataConditionsDialog(page);
      await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
      await fillControl(condDialog, /条件名称/, "高额订单监控");
      await setConditionRuleSource(page, condDialog, /业务原型Excel/, 0);
      await setConditionRuleField(page, condDialog, "amount", 0);
      await setConditionRuleOperator(page, condDialog, /^大于$/, 0);
      await setConditionRuleValue(condDialog, "300", 0);
      await condDialog.getByRole("button", { name: /保存条件|确定/ }).last().click();
      await expect(condDialog).toBeHidden();

      // Bind prototype SalesProto table to a chart so it is active/used in 替换数据源
      await bindChartToPublicSource(page, /业务原型Excel/, /SalesProto/);

      // 4. Add Live MySQL connections: (a) 表/视图 + 连接历史 save, (b) SQL mode with {:projectParam} & {param:default}
      const editDialog = await openDataModal(page, "edit");
      await editDialog.getByRole("button", { name: /添加新数据/ }).first().click();
      await selectConnectorCard(editDialog, /Mysql数据库/i);
      const mysqlTablesDialog = getSubDialog(page, /连接Mysql/i);
      await fillControl(mysqlTablesDialog, /连接名称/, "生产MySQL主库");
      await fillControl(mysqlTablesDialog, /主机号/, "127.0.0.1");
      await fillControl(mysqlTablesDialog, /端口号/, "3307");
      await fillControl(mysqlTablesDialog, /用户名/, "root");
      await fillControl(mysqlTablesDialog, /密码/, "digitaltwin-root-local");
      await mysqlTablesDialog.getByRole("button", { name: /^连接$/ }).first().click();
      await selectControlOption(page, mysqlTablesDialog, /^数据库$/, env.fixtureDbName);

      const saveHistBtn = mysqlTablesDialog
        .getByRole("button", { name: /保存连接|添加到连接历史|保存历史/ })
        .first();
      if ((await saveHistBtn.count()) > 0 && (await saveHistBtn.isVisible().catch(() => false))) {
        await saveHistBtn.click();
      }

      const tblCheckbox = mysqlTablesDialog
        .getByRole("checkbox", { name: /sales_records/ })
        .or(mysqlTablesDialog.locator("label, li, div").filter({ hasText: /^sales_records$/ }).locator('input[type="checkbox"]'))
        .first();
      await expect(tblCheckbox).toBeVisible();
      if (!(await tblCheckbox.isChecked().catch(() => false))) {
        await tblCheckbox.click();
      }
      await mysqlTablesDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(mysqlTablesDialog).toBeHidden();

      // Add second MySQL connection reusing 连接历史 in SQL mode
      await editDialog.getByRole("button", { name: /添加新数据/ }).first().click();
      await selectConnectorCard(editDialog, /Mysql数据库/i);
      const mysqlSqlDialog = getSubDialog(page, /连接Mysql/i);
      await fillControl(mysqlSqlDialog, /连接名称/, "生产MySQL_SQL视图");
      await fillControl(mysqlSqlDialog, /主机号/, "127.0.0.1");
      await fillControl(mysqlSqlDialog, /端口号/, "3307");
      await fillControl(mysqlSqlDialog, /用户名/, "root");
      await fillControl(mysqlSqlDialog, /密码/, "digitaltwin-root-local");
      await mysqlSqlDialog.getByRole("button", { name: /^连接$/ }).first().click();
      await selectControlOption(page, mysqlSqlDialog, /^数据库$/, env.fixtureDbName);

      await mysqlSqlDialog.getByRole("radio", { name: "SQL", exact: true }).first().click();
      const addSqlBtn = mysqlSqlDialog.getByRole("button", { name: /添加SQL语句/ }).first();
      if ((await addSqlBtn.count()) > 0 && (await addSqlBtn.isVisible().catch(() => false))) {
        await addSqlBtn.click();
      }
      await mysqlSqlDialog
        .locator("textarea")
        .last()
        .fill("SELECT region, category, amount, orders FROM sales_records WHERE region = '{:targetRegion}' AND amount >= {minAmt:200}");
      await mysqlSqlDialog.getByRole("button", { name: /^预览$/ }).first().click();
      await expect(mysqlSqlDialog).toContainText("华东", { timeout: 15_000 });
      await mysqlSqlDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(mysqlSqlDialog).toBeHidden();

      // 5. Cutover via 替换数据源 (SalesProto -> sales_records)
      await editDialog.getByRole("button", { name: /替换数据源/ }).first().click();
      const protoCheck = editDialog
        .getByRole("checkbox", { name: /SalesProto/ })
        .or(editDialog.locator("label").filter({ hasText: /SalesProto/ }).locator('input[type="checkbox"]'))
        .first();
      await expect(protoCheck).toBeVisible();
      if (!(await protoCheck.isChecked().catch(() => false))) {
        await protoCheck.click();
      }
      await editDialog.getByRole("button", { name: /^下一步$/ }).first().click();
      const mapDialog = getSubDialog(page, /设置数据字段映射|替换数据源/);
      await selectDropdownByLabel(page, mapDialog, /目标表|替换表|目标数据表/, /sales_records/);
      await mapDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(mapDialog).toBeHidden();

      await commitMainDataDialog(editDialog);
      await clearCanvasSelection(page);

      // 6. Save -> Reload -> ⌘F5 refresh -> verify persisted state
      await saveAndReloadProject(page, project.id);
      const refreshPromise = page
        .waitForResponse(
          (res) => res.url().includes("/api/data-db/query") && res.status() === 200,
          { timeout: 15_000 },
        )
        .catch(() => null);
      await pressWorkbenchShortcut(page, "refresh-data");
      await refreshPromise;
      await waitForAnimationFrames(page, 4);

      const snapshot = await fetchProjectSnapshot(request, project.id);
      const serialized = JSON.stringify(snapshot.dataSources);
      expect(serialized).toContain("生产MySQL主库");
      expect(serialized).toContain("生产MySQL_SQL视图");
      expect(snapshot.dataConditions.length).toBeGreaterThanOrEqual(1);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T4.2
  test("T4.2 Authenticated Multi-Table Enterprise API Pipeline (项目设置 params + 并发数量=2 -> Auth-chained POST API + JSONPath multi-table + 数据结构 overrides + 看板公共数据 sync + Save/Reload)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "dc-t4-02-enterprise-api", {
        viaApi: true,
        trackIds: createdIds,
      });

      await setProjectParamsAndConcurrency(page, {
        params: [{ name: "salesArea", defaultValue: "华东", type: "文本" }],
        concurrency: 2,
      });

      const dialog = await openDataModal(page, "add");

      // Source 1: Auth-chained POST API via pm.sendRequest
      await selectConnectorCard(dialog, /^API$/);
      const authApi = getSubDialog(page, /连接API/i);
      await selectControlOption(page, authApi, /请求方式|Method/i, "POST");
      await authApi
        .getByPlaceholder(/https:\/\/ or http:\/\/|URL/i)
        .first()
        .fill(`${env.mockUrl}/api/mock/json/protected?mode=bearer`);
      await authApi.getByRole("tab", { name: /认证/ }).or(authApi.getByText("认证", { exact: true })).first().click();
      await selectControlOption(page, authApi, /认证类型|^认证$/i, /Bearer Token/i);
      await fillControl(authApi, /^Token$/i, "{{bearerToken}}");

      await fillApiScript(
        authApi,
        "pre",
        `const r = await pm.sendRequest({ method: "POST", url: "${env.mockUrl}/api/mock/json/auth-token" });\n` +
          `pm.variables.set("bearerToken", r.data.token);`,
      );

      await authApi.getByRole("button", { name: /^发送$/ }).first().click();
      await expect(authApi).toContainText("受保护指标A", { timeout: 15_000 });
      await authApi.getByRole("button", { name: /^下一步$/ }).first().click();
      await authApi.getByRole("button", { name: /^下一步$/ }).first().click();
      await authApi.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(authApi).toBeHidden();

      // Source 2: Multi-table JSONPath API using {:salesArea}
      await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
      await selectConnectorCard(dialog, /^API$/);
      const salesApi = getSubDialog(page, /连接API/i);
      await salesApi
        .getByPlaceholder(/https:\/\/ or http:\/\/|URL/i)
        .first()
        .fill(`${env.mockUrl}/api/mock/json/sales?region={:salesArea}`);
      await salesApi.getByRole("button", { name: /^发送$/ }).first().click();
      await expect(salesApi).toContainText("服务器", { timeout: 15_000 });
      await salesApi.getByRole("button", { name: /^下一步$/ }).first().click();

      const jpCheck = salesApi
        .getByRole("checkbox", { name: /使用JSONPath解析/ })
        .or(salesApi.getByLabel(/使用JSONPath解析/))
        .first();
      if (!(await jpCheck.isChecked())) {
        await jpCheck.click();
      }
      await salesApi.getByRole("button", { name: /选择JSON节点/ }).first().click();
      const nodeModal = getSubDialog(page, /选择JSON节点/);
      await expect(nodeModal).toBeVisible();
      const recordsNode = nodeModal.getByText(/records/).first();
      await expect(recordsNode).toBeVisible();
      await recordsNode.click();
      await nodeModal.getByRole("button", { name: /全选下一层/ }).first().click();
      await nodeModal.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(nodeModal).toBeHidden();
      await salesApi.getByRole("button", { name: /添加数据表/ }).first().click();
      await salesApi.getByRole("button", { name: /^下一步$/ }).first().click();
      await salesApi.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(salesApi).toBeHidden();

      // Override type & alias in 数据结构
      const anyTable = getTableTreeItem(dialog, /table|data/i);
      await anyTable.click();
      const schemaTab = dialog.getByRole("tab", { name: /数据结构/ }).or(dialog.getByRole("button", { name: /数据结构/ })).first();
      await schemaTab.click();
      const typeSelect = dialog.locator("table select, table [role='combobox']").first();
      if ((await typeSelect.count()) > 0) {
        const tag = await typeSelect.evaluate((el) => el.tagName.toLowerCase());
        if (tag === "select") {
          await typeSelect.selectOption({ label: "字符串" });
        } else {
          await typeSelect.click();
          await page.getByRole("option", { name: "字符串", exact: true }).first().click();
        }
      }

      await commitMainDataDialog(dialog);

      // Verify InspectorPanel 看板公共数据 sync
      await clearCanvasSelection(page);
      await expectPublicDataSourceVisible(page, /apiv2|API/i);

      await saveAndReloadProject(page, project.id);
      await resetMockServer(request);
      await pressWorkbenchShortcut(page, "refresh-data");

      await expect
        .poll(
          async () => {
            const res = await request.get(`${env.mockUrl}/api/mock/_requests`);
            if (res.status() !== 200) return false;
            const log = decodeMockRequestsFb(await res.body());
            const hitAuth = log.requests.some((r) => r.path === "/api/mock/json/auth-token");
            const hitProtected = log.requests.some((r) => r.path === "/api/mock/json/protected");
            const hitSales = log.requests.some((r) => r.path === "/api/mock/json/sales");
            return hitAuth && hitProtected && hitSales;
          },
          { timeout: 20_000 },
        )
        .toBe(true);

      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(snapshot.dataSources.length).toBeGreaterThanOrEqual(2);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T4.3
  test("T4.3 Real-Time IoT & Event Operations Hub (WebSocket push/pull + real HTTP Webhook 实时更新/累积更新 FIFO + PostMessage linkId + composite OR/AND 数据条件)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "dc-t4-03-iot-realtime-hub", {
        viaApi: true,
        trackIds: createdIds,
      });

      const dialog = await openDataModal(page, "add");

      // 1. WebSocket Push (等待推送数据 + 累积更新)
      await selectConnectorCard(dialog, /WebSocket/i);
      const wsPush = getSubDialog(page, /添加Websocket连接|WebSocket/i);
      await fillControl(wsPush, /连接名称/, "WS推送流");
      await selectControlOption(page, wsPush, /^协议$/, "Ws");
      await selectControlOption(page, wsPush, /^模式$/, "等待推送数据");
      await selectControlOption(page, wsPush, /数据响应/, "累积更新");
      await fillControl(wsPush, /^url$/i, env.wsJsonPushUrl || "");
      await fillControl(wsPush, /表名/, "table");
      await fillControl(wsPush, /最大数据量/, "20");
      await wsPush.getByRole("button", { name: "添加字段", exact: true }).first().click();
      await wsPush.getByLabel("字段名 1", { exact: true }).fill("metric");
      await wsPush.getByLabel("数据字段名 1", { exact: true }).fill("metric");
      await wsPush.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(wsPush).toBeHidden();

      // 2. WebSocket Pull (主动拉取数据)
      await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
      await selectConnectorCard(dialog, /WebSocket/i);
      const wsPull = getSubDialog(page, /添加Websocket连接|WebSocket/i);
      await fillControl(wsPull, /连接名称/, "WS拉取流");
      await selectControlOption(page, wsPull, /^协议$/, "Ws");
      await selectControlOption(page, wsPull, /^模式$/, "主动拉取数据");
      await fillControl(wsPull, /^url$/i, env.wsJsonPullUrl || "");
      await fillControl(wsPull, /事件名/, "telemetry");
      await fillControl(wsPull, /事件参数/, "zone=A");
      await wsPull.getByRole("button", { name: "添加字段", exact: true }).first().click();
      await wsPull.getByLabel("字段名 1", { exact: true }).fill("key");
      await wsPull.getByLabel("数据字段名 1", { exact: true }).fill("key");
      await wsPull.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(wsPull).toBeHidden();

      // 3. Webhook (累积更新 maxRows=4)
      await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
      await selectConnectorCard(dialog, /Webhook/i);
      const whDialog = getSubDialog(page, /添加Webhook连接|Webhook/i);
      await fillControl(whDialog, /连接名称/, "事件Webhook");
      await selectControlOption(page, whDialog, /数据响应/, "累积更新");
      await fillControl(whDialog, /最大数据量/, "4");
      await fillControl(whDialog, /表名/, "events");
      const whUrl = await whDialog.locator("input[readonly], input[disabled]").first().inputValue();
      const whAddFieldBtn = whDialog.getByRole("button", { name: "添加字段", exact: true }).first();
      await whAddFieldBtn.click();
      await whDialog.getByLabel("字段名 1", { exact: true }).fill("severity");
      await whDialog.getByLabel("数据字段名 1", { exact: true }).fill("severity");
      await whAddFieldBtn.click();
      await whDialog.getByLabel("字段名 2", { exact: true }).fill("temp");
      await whDialog.getByLabel("字段类型 2", { exact: true }).selectOption({ label: "数字" });
      await whDialog.getByLabel("数据字段名 2", { exact: true }).fill("temp");
      await whDialog.getByRole("button", { name: /^(确认|确定)$/ }).last().click();
      await expect(whDialog).toBeHidden();

      // 4. PostMessage (实时更新 + linkId)
      await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
      await selectConnectorCard(dialog, /PostMessage/i);
      const pmDialog = getSubDialog(page, /postMessageTips|PostMessage/i);
      await fillControl(pmDialog, /连接名称/, "父窗口消息");
      const pmLinkIdInput = pmDialog
        .getByLabel("linkId", { exact: true })
        .or(pmDialog.locator("#pm-link-id, input[readonly], input[disabled]"))
        .first();
      await expect(pmLinkIdInput).toBeVisible();
      const linkId = await pmLinkIdInput.inputValue();
      await fillControl(pmDialog, /表名/, "cmds");
      await pmDialog.getByRole("button", { name: "添加字段", exact: true }).first().click();
      await pmDialog.getByLabel("字段名 1", { exact: true }).fill("cmd");
      await pmDialog.getByLabel("数据字段名 1", { exact: true }).fill("cmd");
      await pmDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(pmDialog).toBeHidden();

      await commitMainDataDialog(dialog);

      // Push real HTTP Webhook payloads (6 total -> FIFO cap 4) & PostMessage payload
      const chMatch = whUrl.match(/\/api\/webhooks\/[^/]+\/([^/?#]+)/);
      const whTarget = chMatch?.[1]
        ? { projectId: project.id, channel: decodeURIComponent(chMatch[1]) }
        : whUrl;
      await sendWebhookPayload(request, whTarget, {
        events: [
          { severity: "info", temp: 22 },
          { severity: "warn", temp: 29 },
          { severity: "info", temp: 24 },
        ],
      });
      await sendWebhookPayload(request, whTarget, {
        events: [
          { severity: "critical", temp: 42 },
          { severity: "critical", temp: 45 },
          { severity: "warn", temp: 33 },
        ],
      });
      await dispatchPostMessage(page, { linkId, cmds: [{ cmd: "RESET_ALARM" }] });

      const reopen = await openDataModal(page, "edit");
      await getTableTreeItem(reopen, "events").click();
      await expect(reopen).toContainText("全部4条");
      await commitMainDataDialog(reopen);

      // Composite OR/AND 数据条件
      const condDialog = await openDataConditionsDialog(page);
      await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
      await fillControl(condDialog, /条件名称/, "IoT高温复合告警");
      await setConditionRuleSource(page, condDialog, /事件Webhook/, 0);
      await setConditionRuleField(page, condDialog, "severity", 0);
      await setConditionRuleOperator(page, condDialog, /^等于$/, 0);
      await setConditionRuleValue(condDialog, "critical", 0);
      await condDialog.getByRole("button", { name: /新建条件/ }).first().click();
      await setConditionRuleSource(page, condDialog, /事件Webhook/);
      await setConditionRuleField(page, condDialog, "temp");
      await setConditionRuleOperator(page, condDialog, /^大于$/);
      await setConditionRuleValue(condDialog, "40");
      await condDialog.getByRole("button", { name: /新建分组/ }).first().click();
      await setConditionRuleSource(page, condDialog, /事件Webhook/);
      await setConditionRuleField(page, condDialog, "temp");
      await setConditionRuleOperator(page, condDialog, /^大于$/);
      await setConditionRuleValue(condDialog, "50");
      await condDialog.getByRole("button", { name: /保存条件|确定/ }).last().click();
      await expect(condDialog).toBeHidden();

      await saveProject(page, project.id);
      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(snapshot.dataSources.length).toBeGreaterThanOrEqual(4);
      expect(snapshot.dataConditions.length).toBeGreaterThanOrEqual(1);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T4.4
  test("T4.4 Heterogeneous Multi-Source Warehouse Inspection (SQLite .db + UTF-8 CSV + JSON with B/S copy lock + Pgsql/SQL Server/MongoDB/InfluxDB forms & contracts + .connections search + read-only 数据明细 + Save/Reload)", async ({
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
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "dc-t4-04-warehouse-inspect", {
        viaApi: true,
        trackIds: createdIds,
      });

      const sqliteDb = dataFixtures.createSqliteDbFixture(undefined, "warehouse_t4.db");
      const csvFile = dataFixtures.createCsvFixture(undefined, "warehouse_t4.csv");
      const jsonFile = dataFixtures.createJsonFixture(undefined, "warehouse_t4.json");

      const dialog = await openDataModal(page, "add");

      // 1. SQLite .db
      await selectConnectorCard(dialog, /SQLite数据库/i);
      await uploadFileSource(getSubDialog(page, /连接sqlite|SQLite/i), "本地SQLite", sqliteDb.filePath, false);

      // 2. UTF-8 CSV (verify B/S copy lock)
      await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
      await selectConnectorCard(dialog, /^CSV$/);
      await uploadFileSource(getSubDialog(page, /连接CSV/i), "本地CSV", csvFile.filePath, true);

      // 3. JSON (verify B/S copy lock)
      await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
      await selectConnectorCard(dialog, /^JSON$/);
      await uploadFileSource(getSubDialog(page, /连接JSON/i), "本地JSON", jsonFile.filePath, true);

      // 4. InfluxDB v3 SQL mock
      await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
      await selectConnectorCard(dialog, /InfluxDB数据库/i);
      const influxV3 = getSubDialog(page, /连接InfluxDB/i);
      await fillControl(influxV3, /连接名称/, "时序Influx3");
      await fillControl(influxV3, /主机号/, `${env.mockUrl}/api/mock/influx/v3`);
      await selectControlOption(page, influxV3, /^部署$/, "Cloud");
      await selectControlOption(page, influxV3, /^版本$/, "InfluxDB 3");
      await fillControl(influxV3, /^token$/i, "e2e-v3-token");
      await influxV3.getByRole("button", { name: /^连接$/ }).first().click();
      await expect(influxV3).toContainText("已连接", { timeout: 15_000 });
      await selectDropdownByLabel(page, influxV3, /数据库/, "telemetry");
      await influxV3.getByRole("radio", { name: "SQL", exact: true }).first().click();
      const addSqlBtn = influxV3.getByRole("button", { name: /添加SQL语句/ }).first();
      if ((await addSqlBtn.count()) > 0 && (await addSqlBtn.isVisible().catch(() => false))) {
        await addSqlBtn.click();
      }
      await influxV3.locator("textarea").last().fill("SELECT time, sensor, temp FROM census");
      await influxV3.getByRole("button", { name: /^预览$/ }).first().click();
      await expect(influxV3).toContainText("temp-01", { timeout: 15_000 });
      await influxV3.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(influxV3).toBeHidden();

      // 5. Inspect Pgsql, SQL Server, MongoDB form fields & wire contract errors
      for (const dbSpec of [
        { card: /Pgsql数据库/i, title: /连接Pgsql/i, host: pgMock.host, port: pgMock.port, user: "postgres" },
        { card: /SQL Server数据库/i, title: /连接SQL Server/i, host: mssqlMock.host, port: mssqlMock.port, user: "sa" },
        { card: /MongoDB数据库/i, title: /连接MongoDB/i, host: mongoMock.host, port: mongoMock.port, user: "root" },
      ]) {
        await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
        await selectConnectorCard(dialog, dbSpec.card);
        const sub = getSubDialog(page, dbSpec.title);
        await expect(sub).toBeVisible();
        await fillControl(sub, /主机号/, dbSpec.host);
        await fillControl(sub, /端口号/, String(dbSpec.port));
        await fillControl(sub, /用户名/, dbSpec.user);
        await fillControl(sub, /密码/, "wrong-pass");
        await sub.getByRole("button", { name: /^连接$/ }).first().click();
        await expectErrorFeedback(page, sub, /failed|失败|错误|Auth|Login|拒绝/i);
        await sub.getByRole("button", { name: /^取消$/ }).first().click();
        await expect(sub).toBeHidden();
      }

      expect(errorGate.getErrors().filter((e) => e.kind === "pageerror")).toHaveLength(0);
      errorGate.clear();

      // 6. Sidebar search 🔍 + read-only 数据明细 verification
      const searchInput = await getSidebarSearchInput(dialog);
      await searchInput.fill("sensors");
      await expect(getTableTreeItem(dialog, "sensors")).toBeVisible();
      await searchInput.fill("");

      await getTableTreeItem(dialog, "sensors").click();
      await expect(dialog).toContainText("数据明细");
      await expect(dialog).toContainText("A区机房");
      const editableCells = dialog.locator("table tbody input[contenteditable='true'], table tbody td[contenteditable='true']");
      expect(await editableCells.count()).toBe(0);

      await commitMainDataDialog(dialog);
      await saveAndReloadProject(page, project.id);

      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(snapshot.dataSources.length).toBeGreaterThanOrEqual(4);
      errorGate.assertClean();
    } finally {
      await Promise.all([pgMock.stop(), mssqlMock.stop(), mongoMock.stop()]);
      errorGate.detach();
    }
  });

  // T4.5
  test("T4.5 Fault-Tolerance, Validation & Error Recovery (empty file/password/API URL/WS URL, HTTP 500, malformed FlatBuffers, SSRF 403, GBK CSV -> clean recovery)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/400|403|422|500|502|Failed to load resource|flatbuffer|utf-?8/i],
      allowed5xxPatterns: [/\/api\/data-proxy/, /\/api\/data-parse/, /\/api\/mock\/error-500/],
    });
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "dc-t4-05-fault-recovery", {
        viaApi: true,
        trackIds: createdIds,
      });

      const dialog = await openDataModal(page, "add");

      // 1. Empty file -> "请先选择文件"
      await selectConnectorCard(dialog, /^Excel$/);
      const emptyExcel = getSubDialog(page, /连接Excel/i);
      await emptyExcel.getByRole("button", { name: /^确定$/ }).last().click();
      await expectErrorFeedback(page, emptyExcel, "请先选择文件");
      await emptyExcel.getByRole("button", { name: /^取消$/ }).first().click();

      // 2. Empty MySQL password -> "请输入密码"
      await selectConnectorCard(dialog, /Mysql数据库/i);
      const emptyPwdMysql = getSubDialog(page, /连接Mysql/i);
      await fillControl(emptyPwdMysql, /密码/, "");
      await emptyPwdMysql.getByRole("button", { name: /^连接$/ }).first().click();
      await expectErrorFeedback(page, emptyPwdMysql, "请输入密码");
      await emptyPwdMysql.getByRole("button", { name: /^取消$/ }).first().click();

      // 3. Empty API URL -> "请输入API地址"
      await selectConnectorCard(dialog, /^API$/);
      const emptyApi = getSubDialog(page, /连接API/i);
      await emptyApi.getByPlaceholder(/https:\/\/ or http:\/\/|URL/i).first().fill("");
      await emptyApi.getByRole("button", { name: /^发送$/ }).first().click();
      await expectErrorFeedback(page, emptyApi, "请输入API地址");
      await emptyApi.getByRole("button", { name: /^取消$/ }).first().click();

      // 4. Invalid WS URL -> "请输入正确的URL"
      await selectConnectorCard(dialog, /WebSocket/i);
      const badWs = getSubDialog(page, /添加Websocket连接|WebSocket/i);
      await fillControl(badWs, /^url$/i, "not-a-valid-ws-url");
      await badWs.getByRole("button", { name: /^确定$/ }).last().click();
      await expectErrorFeedback(page, badWs, "请输入正确的URL");
      await badWs.getByRole("button", { name: /^取消$/ }).first().click();

      // 5. HTTP 500 upstream error
      await selectConnectorCard(dialog, /^API$/);
      const err500Api = getSubDialog(page, /连接API/i);
      await err500Api.getByPlaceholder(/https:\/\/ or http:\/\/|URL/i).first().fill(`${env.mockUrl}/api/mock/error-500`);
      await err500Api.getByRole("button", { name: /^发送$/ }).first().click();
      await expectErrorFeedback(page, err500Api, /500|失败|错误|error/i);
      await err500Api.getByRole("button", { name: /^取消$/ }).first().click();

      // 6. Malformed FlatBuffers response on /api/data-proxy
      await page.route("**/api/data-proxy", async (route) => {
        await route.fulfill({
          status: 200,
          contentType: "application/x-flatbuffers",
          body: Buffer.from("CORRUPT_DTDF_BYTES_PAYLOAD"),
        });
      });
      await selectConnectorCard(dialog, /^API$/);
      const badFbApi = getSubDialog(page, /连接API/i);
      try {
        await badFbApi.getByPlaceholder(/https:\/\/ or http:\/\/|URL/i).first().fill(`${env.mockUrl}/api/mock/json/sales`);
        await badFbApi.getByRole("button", { name: /^发送$/ }).first().click();
        await expectErrorFeedback(page, badFbApi, /失败|错误|解析|FlatBuffers|corrupt/i);
      } finally {
        await page.unroute("**/api/data-proxy");
      }
      await badFbApi.getByRole("button", { name: /^取消$/ }).first().click();

      // 7. SSRF 403 target
      await selectConnectorCard(dialog, /^API$/);
      const ssrfApi = getSubDialog(page, /连接API/i);
      await ssrfApi.getByPlaceholder(/https:\/\/ or http:\/\/|URL/i).first().fill("http://169.254.169.254/latest/meta-data/");
      await ssrfApi.getByRole("button", { name: /^发送$/ }).first().click();
      await expectErrorFeedback(page, ssrfApi, /403|禁止|拦截|允许|SSRF|失败/i);
      await ssrfApi.getByRole("button", { name: /^取消$/ }).first().click();

      // 8. Non-UTF-8 GBK CSV rejection
      const gbkCsv = dataFixtures.createNonUtf8CsvFixture(undefined, "gbk_bad.csv");
      await selectConnectorCard(dialog, /^CSV$/);
      const gbkDialog = getSubDialog(page, /连接CSV/i);
      await gbkDialog.locator('input[type="file"]').first().setInputFiles(gbkCsv.filePath);
      await gbkDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expectErrorFeedback(page, gbkDialog, /UTF-?8|编码|解析失败|错误/i);
      if (await gbkDialog.isVisible().catch(() => false)) {
        await gbkDialog.getByRole("button", { name: /^取消$/ }).first().click();
      }

      // Verify zero uncaught pageerrors during all fault injections, then clear expected network warnings and recover cleanly
      expect(errorGate.getErrors().filter((e) => e.kind === "pageerror")).toHaveLength(0);
      errorGate.clear();

      // Check closed TCP port helper works and recovers cleanly when uploading valid UTF-8 CSV
      const closedPort = await getClosedPort();
      expect(closedPort).toBeGreaterThan(0);

      const goodCsv = dataFixtures.createCsvFixture(undefined, "recovered_utf8.csv");
      await selectConnectorCard(dialog, /^CSV$/);
      await uploadFileSource(getSubDialog(page, /连接CSV/i), "健康恢复CSV", goodCsv.filePath);
      await commitMainDataDialog(dialog);

      await saveAndReloadProject(page, project.id);
      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(JSON.stringify(snapshot.dataSources)).toContain("健康恢复CSV");
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // T4.6
  test("T4.6 Full Governance Lifecycle (数据刷新频率 unified & per-table 自定义, folder-grouped & searched 数据条件, inline rename, delete cancel/confirm, 看板公共数据 sync, GET /api/projects/{id} parity)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "dc-t4-06-governance", {
        viaApi: true,
        trackIds: createdIds,
      });

      const xlsx = dataFixtures.createMultiSheetXlsx(undefined, "gov_sheets.xlsx");
      const json = dataFixtures.createJsonFixture(undefined, "gov_extra.json");

      const dialog = await openDataModal(page, "add");

      // Add API source + Excel source + temporary JSON source
      await selectConnectorCard(dialog, /^API$/);
      const apiDialog = getSubDialog(page, /连接API/i);
      await apiDialog.getByPlaceholder(/https:\/\/ or http:\/\/|URL/i).first().fill(`${env.mockUrl}/api/mock/json/sales`);
      await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
      await expect(apiDialog).toContainText("服务器", { timeout: 15_000 });
      await apiDialog.getByRole("button", { name: /^下一步$/ }).first().click();
      await apiDialog.getByRole("button", { name: /^下一步$/ }).first().click();
      await apiDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(apiDialog).toBeHidden();

      await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
      await selectConnectorCard(dialog, /^Excel$/);
      await uploadFileSource(getSubDialog(page, /连接Excel/i), "治理Excel", xlsx.filePath);

      await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
      await selectConnectorCard(dialog, /^JSON$/);
      await uploadFileSource(getSubDialog(page, /连接JSON/i), "待清理JSON", json.filePath);

      // Unified & per-table 自定义 refresh frequency
      await selectConnectionNode(dialog, "治理Excel");
      await selectControlOption(page, dialog, /数据刷新频率/, "自定义");
      const connSecInput = await fillControl(dialog, /自定义|秒数|间隔/, "30");
      await connSecInput.press("Enter");

      await getTableTreeItem(dialog, "Sales").click();
      await expect(dialog.getByLabel("数据刷新频率").first()).toBeDisabled();

      // Per-table 自定义 refresh frequency on non-static API source table
      await selectConnectionNode(dialog, /^API/i);
      await getTableTreeItem(dialog, /默认数据表|sales|table/i).click();
      await selectControlOption(page, dialog, /数据刷新频率/, "自定义");
      const tblSecInput = await fillControl(dialog, /自定义|秒数|间隔/, "10");
      await tblSecInput.press("Enter");

      // Inline rename connection & table
      await selectConnectionNode(dialog, "治理Excel");
      const excelConn = getConnectionTreeItem(dialog, "治理Excel");
      const connRenameBtn = excelConn
        .locator(".table-rename, [aria-label='重命名数据源'], button[title='重命名数据源']")
        .first();
      await connRenameBtn.click();
      const renameInput = dialog
        .locator("input[aria-label='编辑数据源名称'], input:focus, input[aria-label*='重命名']")
        .first();
      await expect(renameInput).toBeVisible();
      await renameInput.fill("核心治理Excel");
      await renameInput.press("Enter");
      await expect(getConnectionTreeItem(dialog, "核心治理Excel")).toBeVisible();

      // Delete cancel then confirm on 待清理JSON
      await selectConnectionNode(dialog, "待清理JSON");
      await dialog.getByRole("button", { name: /删除数据源/ }).first().click();
      const cancelModal = getSubDialog(page, /删除数据源/);
      await expect(cancelModal).toContainText(/你确定要删除这个数据源吗/);
      await cancelModal.getByRole("button", { name: /^取消$/ }).first().click();
      await expect(cancelModal).toBeHidden();
      await expect(getConnectionTreeItem(dialog, "待清理JSON")).toBeVisible();

      await dialog.getByRole("button", { name: /删除数据源/ }).first().click();
      const confirmModal = getSubDialog(page, /删除数据源/);
      await expect(confirmModal).toContainText(/你确定要删除这个数据源吗/);
      await confirmModal.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(confirmModal).toBeHidden();
      await expect(getConnectionTreeItem(dialog, "待清理JSON")).toBeHidden();

      await commitMainDataDialog(dialog);

      // Folder-grouped & searched 数据条件
      const condDialog = await openDataConditionsDialog(page);
      await setConditionFolder(condDialog, "财务治理");
      await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
      const folderPicker1 = condDialog.locator('dialog[aria-label="添加条件分组选择"]');
      await expect(folderPicker1).toBeVisible();
      await folderPicker1.getByRole("combobox", { name: "选择条件所属分组" }).click();
      await page.getByRole("option", { name: "财务治理", exact: true }).first().click();
      await folderPicker1.getByRole("button", { name: "确认", exact: true }).click();
      await expect(folderPicker1).toBeHidden();
      await fillControl(condDialog, /条件名称/, "核心营收规则");
      await ensureConditionHasRule(condDialog);
      await setConditionRuleSource(page, condDialog, /核心治理Excel/);
      await setConditionRuleField(page, condDialog, "amount");
      await setConditionRuleOperator(page, condDialog, /^大于$/);
      await setConditionRuleValue(condDialog, "100");

      await setConditionFolder(condDialog, "仓储治理");
      await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
      const folderPicker2 = condDialog.locator('dialog[aria-label="添加条件分组选择"]');
      await expect(folderPicker2).toBeVisible();
      await folderPicker2.getByRole("combobox", { name: "选择条件所属分组" }).click();
      await page.getByRole("option", { name: "仓储治理", exact: true }).first().click();
      await folderPicker2.getByRole("button", { name: "确认", exact: true }).click();
      await expect(folderPicker2).toBeHidden();
      await fillControl(condDialog, /条件名称/, "库存预警规则");
      await ensureConditionHasRule(condDialog);
      await setConditionRuleSource(page, condDialog, /核心治理Excel/);
      await setConditionRuleField(page, condDialog, "orders");
      await setConditionRuleOperator(page, condDialog, /^大于$/);
      await setConditionRuleValue(condDialog, "5");

      const condSearch = condDialog.getByPlaceholder(/搜索/).first();
      await condSearch.fill("库存预警");
      const listPane = condDialog
        .locator('input[aria-label="搜索条件关键词"]')
        .locator("xpath=ancestor::div[3]")
        .first();
      await expect(listPane).toContainText("库存预警规则");
      await expect(listPane.getByText("核心营收规则")).toBeHidden();
      await condSearch.fill("");
      await condDialog.getByRole("button", { name: /保存条件|确定/ }).last().click();
      await expect(condDialog).toBeHidden();

      // Verify InspectorPanel 看板公共数据 sync
      await clearCanvasSelection(page);
      await expectPublicDataSourceVisible(page, "核心治理Excel");

      // Save -> Reload -> GET /api/projects/{id} parity
      await saveAndReloadProject(page, project.id);
      const snapshot = await fetchProjectSnapshot(request, project.id);
      const serializedSources = JSON.stringify(snapshot.dataSources);
      const serializedConds = JSON.stringify(snapshot.dataConditions);
      expect(serializedSources).toContain("核心治理Excel");
      expect(serializedSources).not.toContain("待清理JSON");
      expect(serializedConds).toContain("核心营收规则");
      expect(serializedConds).toContain("库存预警规则");
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
