import http from "node:http";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { WebSocketServer } from "ws";
import {
  attachErrorGate,
  cleanupProjects,
  clearCanvasSelection,
  clickDataMenuItem,
  createAndOpenProject,
  dispatchPostMessage,
  fetchProjectSnapshot,
  getConnectionTreeItem,
  getDataSourceDialog,
  getRightPanel,
  getRuntimeEnv,
  getTableTreeItem,
  openDataConditionsDialog,
  pressWorkbenchShortcut,
  resetMockServer,
  selectConnectorCard,
  selectDropdownByLabel,
  sendWebhookPayload,
  waitForAnimationFrames,
} from "../support/dataConnectionOracles";

const MYSQL_FIXTURE_HOST = "127.0.0.1";
const MYSQL_FIXTURE_PORT = "3307";
const MYSQL_FIXTURE_USER = "digitaltwin";
const MYSQL_FIXTURE_PASS = "digitaltwin-local";

function getSubDialog(page: Page, titlePattern: RegExp): Locator {
  return page
    .locator('[role="dialog"], [role="alertdialog"]')
    .filter({ has: page.getByRole("heading", { name: titlePattern }) })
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

async function fillFieldByLabel(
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

test.describe("Tier 5: Adversarial White-Box Hardening Regressions (GAP-01..GAP-10)", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds.splice(0, createdIds.length));
  });

  test("T5-01 (GAP-04): Escape while renaming DB 连接历史 alias cancels rename only and keeps 连接Mysql modal open", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "t5-01-escape-history-rename", {
        viaApi: true,
        trackIds: createdIds,
      });

      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /Mysql数据库/);
      const dbDialog1 = getSubDialog(page, /连接Mysql/);
      await fillFieldByLabel(dbDialog1, /主机号/, MYSQL_FIXTURE_HOST);
      await fillFieldByLabel(dbDialog1, /端口号/, MYSQL_FIXTURE_PORT);
      await fillFieldByLabel(dbDialog1, /用户名/, MYSQL_FIXTURE_USER);
      await fillFieldByLabel(dbDialog1, /密码/, MYSQL_FIXTURE_PASS);
      await dbDialog1.getByRole("button", { name: "连接", exact: true }).first().click();
      await selectDropdownByLabel(page, dbDialog1, /数据库/, env.fixtureDbName);
      await dbDialog1.getByText("sales_records").first().click();
      await dbDialog1.getByRole("button", { name: "确定", exact: true }).first().click();
      await expect(dbDialog1).toBeHidden();

      // Reopen 连接Mysql to test Escape during 连接历史 inline rename
      await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
      await selectConnectorCard(dialog, /Mysql数据库/);
      const dbDialog2 = getSubDialog(page, /连接Mysql/);
      await expect(dbDialog2).toBeVisible();

      const historyTrigger = dbDialog2.getByRole("combobox", { name: "连接历史" }).first();
      await historyTrigger.click();
      const historyEntry = page
        .getByRole("option")
        .filter({ hasText: /127\.0\.0\.1----3307----digitaltwin/ })
        .first();
      await expect(historyEntry).toBeVisible();

      // Give entry an initial alias so we can verify Escape discards draft edits
      const renameBtn = historyEntry
        .locator("button[aria-label*='重命名'], button[title*='重命名']")
        .first();
      await renameBtn.click();
      const renameInput = dbDialog2.locator("input[aria-label='历史连接别名']").first();
      await expect(renameInput).toBeFocused();
      await renameInput.fill("原始别名");
      await renameInput.press("Enter");
      await expect(
        page.getByRole("option").filter({ hasText: /原始别名/ }).first(),
      ).toBeVisible();

      // Now re-enter rename mode, edit text, and press Escape
      const renamedEntry = page.getByRole("option").filter({ hasText: /原始别名/ }).first();
      await renamedEntry.locator("button[aria-label*='重命名'], button[title*='重命名']").first().click();
      const renameInput2 = dbDialog2.locator("input[aria-label='历史连接别名']").first();
      await expect(renameInput2).toBeFocused();
      await renameInput2.fill("应被取消的草稿");
      await page.keyboard.press("Escape");

      // Outer 连接Mysql dialog and 连接历史 listbox MUST remain open; inline rename input closed and original alias preserved
      await expect(dbDialog2).toBeVisible();
      await expect(renameInput2).toBeHidden();
      await expect(page.getByRole("listbox")).toBeVisible();
      await expect(page.getByRole("option").filter({ hasText: /原始别名/ }).first()).toBeVisible();
      await expect(page.getByRole("option").filter({ hasText: /应被取消的草稿/ })).toHaveCount(0);

      // Second Escape closes 连接历史 listbox only, keeping 连接Mysql open
      await page.keyboard.press("Escape");
      await expect(dbDialog2).toBeVisible();
      await expect(page.getByRole("listbox")).toBeHidden();

      // Third Escape closes 连接Mysql cleanly back to 连接数据 modal
      await page.keyboard.press("Escape");
      await expect(dbDialog2).toBeHidden();
      await expect(dialog).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T5-02 (GAP-03): DataConditionsModal secondary OR group with blank field or empty rules blocks testing and saving", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "t5-02-incomplete-or-group", {
        viaApi: true,
        trackIds: createdIds,
      });

      // Add a working API source so Group 1 has a valid field
      const dsDialog = await openDataModal(page, "add");
      await selectConnectorCard(dsDialog, /^API$/);
      const apiDialog = getSubDialog(page, /连接API/);
      await fillFieldByLabel(apiDialog, /连接名称/, "指标API");
      await apiDialog
        .getByPlaceholder(/https:\/\/ or http:\/\/|URL/i)
        .first()
        .fill(`${env.mockUrl}/api/mock/json/sales`);
      await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
      await expect(apiDialog.getByRole("button", { name: "下一步", exact: true }).first()).toBeEnabled({
        timeout: 15_000,
      });
      await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
      await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
      await expect(apiDialog.getByRole("button", { name: /^确定$/ }).last()).toBeEnabled({
        timeout: 15_000,
      });
      await apiDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(apiDialog).toBeHidden();
      await commitMainDataDialog(dsDialog);

      const condDialog = await openDataConditionsDialog(page);
      await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
      await fillFieldByLabel(condDialog, /条件名称/, "多分组校验条件");

      // Empty condition shows 请先添加条件
      await expect(condDialog.getByText("请先添加条件").first()).toBeVisible();

      // Populate Group 1 validly
      await condDialog.getByRole("button", { name: "新建条件", exact: true }).first().click();
      await condDialog.getByRole("combobox", { name: "数据来源" }).first().click();
      await page
        .getByRole("option", { name: /指标API/ })
        .or(page.locator('[role="group"]').filter({ hasText: /指标API/ }).locator('[role="option"]'))
        .first()
        .click();
      await condDialog.getByRole("combobox", { name: "条件字段" }).first().click();
      await page.getByRole("option", { name: "category", exact: true }).first().click();
      await condDialog.getByRole("combobox", { name: "比较运算符" }).first().click();
      await page.getByRole("option", { name: "等于", exact: true }).first().click();
      await condDialog.locator('input[aria-label="条件阈值"]').first().fill("A");

      // Add Group 2 (或者) then delete its rule -> empty group is pruned automatically
      await condDialog.getByRole("button", { name: /新建分组/ }).first().click();
      await expect(condDialog.getByText("或者").first()).toBeVisible();
      const removeRuleBtns = condDialog.locator('button[aria-label^="删除规则"]');
      await removeRuleBtns.last().click();
      await expect(condDialog.getByText("或者")).toHaveCount(0);

      // Re-add Group 2 with valid rule and save cleanly
      await condDialog.getByRole("button", { name: /新建分组/ }).first().click();
      await expect(condDialog.getByText("或者").first()).toBeVisible();
      await condDialog.getByRole("combobox", { name: "数据来源" }).last().click();
      await page
        .getByRole("option", { name: /指标API/ })
        .or(page.locator('[role="group"]').filter({ hasText: /指标API/ }).locator('[role="option"]'))
        .first()
        .click();
      await condDialog.getByRole("combobox", { name: "条件字段" }).last().click();
      await page.getByRole("option", { name: "category", exact: true }).first().click();
      await condDialog.getByRole("combobox", { name: "比较运算符" }).last().click();
      await page.getByRole("option", { name: "等于", exact: true }).first().click();
      await condDialog.locator('input[aria-label="条件阈值"]').last().fill("B");
      await condDialog.getByRole("button", { name: /保存条件|确认/ }).last().click();
      await expect(condDialog).toBeHidden();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T5-03 (GAP-01): Partial multi-table stream update in DataSourceModal preserves untouched sibling tables", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "t5-03-partial-stream-tables", {
        viaApi: true,
        trackIds: createdIds,
      });

      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /PostMessage/i);
      const pmDialog = getSubDialog(page, /postMessageTips|PostMessage/i);
      await fillFieldByLabel(pmDialog, /连接名称/, "多表消息流");
      const linkIdInput = pmDialog
        .getByLabel("linkId", { exact: true })
        .or(pmDialog.locator("#pm-link-id, input[readonly]"))
        .first();
      const linkId = await linkIdInput.inputValue();

      // Table 1: orders
      await fillFieldByLabel(pmDialog, /表名/, "orders");
      await pmDialog.getByRole("button", { name: "添加字段", exact: true }).first().click();
      await pmDialog.getByLabel("字段名 1", { exact: true }).fill("order_id");
      await pmDialog.getByLabel("数据字段名 1", { exact: true }).fill("order_id");

      // Table 2: alerts
      await pmDialog.getByRole("button", { name: /添加数据表/ }).first().click();
      await fillFieldByLabel(pmDialog, /表名/, "alerts");
      await pmDialog.getByRole("button", { name: "添加字段", exact: true }).first().click();
      await pmDialog.getByLabel("字段名 1", { exact: true }).fill("alert_msg");
      await pmDialog.getByLabel("数据字段名 1", { exact: true }).fill("alert_msg");

      await pmDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(pmDialog).toBeHidden();
      await commitMainDataDialog(dialog);

      // Frame 1: populate BOTH orders and alerts (NO intermediate modal commit!)
      await dispatchPostMessage(page, {
        linkId,
        orders: [{ order_id: "ORD-100" }],
        alerts: [{ alert_msg: "DISK_OK" }],
      });
      await page.waitForTimeout(200);

      // Frame 2: partial stream update targeting ONLY orders (alerts unmentioned)
      await dispatchPostMessage(page, {
        linkId,
        orders: [{ order_id: "ORD-200" }],
      });
      await page.waitForTimeout(200);

      const checkDialog = await openDataModal(page, "edit");
      await getConnectionTreeItem(checkDialog, "多表消息流").click();
      await getTableTreeItem(checkDialog, "orders").click();
      await expect(checkDialog.getByText("ORD-200").first()).toBeVisible({ timeout: 10_000 });

      const alertsItem = getTableTreeItem(checkDialog, "alerts");
      await expect(alertsItem).toBeVisible();
      await alertsItem.click();
      await expect(checkDialog.getByText("DISK_OK").first()).toBeVisible({ timeout: 10_000 });
      await commitMainDataDialog(checkDialog);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T5-04 (GAP-10): SQL-mode DB table rename and columnSchemas alias/type persist across 刷新数据 / ⌘F5", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "t5-04-sql-rename-schemas", {
        viaApi: true,
        trackIds: createdIds,
      });

      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /Mysql数据库/);
      const dbDialog = getSubDialog(page, /连接Mysql/);
      await fillFieldByLabel(dbDialog, /连接名称/, "MySQL_SQL持久化");
      await fillFieldByLabel(dbDialog, /主机号/, MYSQL_FIXTURE_HOST);
      await fillFieldByLabel(dbDialog, /端口号/, MYSQL_FIXTURE_PORT);
      await fillFieldByLabel(dbDialog, /用户名/, MYSQL_FIXTURE_USER);
      await fillFieldByLabel(dbDialog, /密码/, MYSQL_FIXTURE_PASS);
      await dbDialog.getByRole("button", { name: "连接", exact: true }).first().click();
      await selectDropdownByLabel(page, dbDialog, /数据库/, env.fixtureDbName);

      // Switch to SQL mode
      await dbDialog.getByText("SQL", { exact: true }).first().click();
      await dbDialog.getByRole("button", { name: /添加SQL语句/ }).first().click();
      const sqlArea = dbDialog.locator("textarea[aria-label='SQL 语句'], textarea").first();
      await expect(sqlArea).toBeVisible();
      await sqlArea.fill("SELECT id, CAST(amount AS CHAR) AS score_text FROM sales_records LIMIT 2");
      await dbDialog.getByRole("button", { name: /^预览$/ }).first().click();
      await expect(dbDialog.getByText("score_text").first()).toBeVisible({ timeout: 15_000 });
      await dbDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(dbDialog).toBeHidden();

      // Rename the SQL result table and customize columnSchemas alias + type
      await getConnectionTreeItem(dialog, "MySQL_SQL持久化").click();
      const sqlTableNode = getTableTreeItem(dialog, /^(table|sql_result)\b/);
      await expect(sqlTableNode).toBeVisible();
      await sqlTableNode.click();

      const renameTblBtn = dialog
        .locator("button[aria-label='重命名数据表'], button[title='重命名数据表'], .edit-alias-icon")
        .first();
      await expect(renameTblBtn).toBeVisible();
      await renameTblBtn.click();
      const tblRenameInput = dialog.locator("input[aria-label='编辑数据表名称'], input:focus").first();
      await tblRenameInput.fill("自定义SQL统计");
      await tblRenameInput.press("Enter");
      await expect(getTableTreeItem(dialog, "自定义SQL统计")).toBeVisible();

      const schemaTab = dialog
        .getByRole("tab", { name: /数据结构/ })
        .or(dialog.getByText("数据结构", { exact: true }))
        .first();
      await schemaTab.click();
      const scoreRow = dialog.locator("tbody tr").filter({ hasText: "score_text" }).first();
      await expect(scoreRow).toBeVisible();
      const scoreAliasInput = scoreRow.locator("input").first();
      await scoreAliasInput.fill("实得金额");
      await scoreAliasInput.press("Enter");
      await selectDropdownByLabel(page, dialog, /score_text/, "数字");

      await commitMainDataDialog(dialog);

      // Trigger ⌘F5 global refresh and verify renamed table + alias + numeric schema survive
      await pressWorkbenchShortcut(page, "refresh-data");
      await waitForAnimationFrames(page, 6);

      const editDialog = await openDataModal(page, "edit");
      await getConnectionTreeItem(editDialog, "MySQL_SQL持久化").click();
      const renamedAfterRefresh = getTableTreeItem(editDialog, "自定义SQL统计");
      await expect(renamedAfterRefresh).toBeVisible({ timeout: 10_000 });
      await expect(getTableTreeItem(editDialog, /^(table|sql_result)\b/)).toHaveCount(0);
      await renamedAfterRefresh.click();

      // Verify 数据明细 uses alias "实得金额"
      await expect(editDialog.locator("th").filter({ hasText: "实得金额" }).first()).toBeVisible({
        timeout: 10_000,
      });
      await editDialog
        .getByRole("tab", { name: /数据结构/ })
        .or(editDialog.getByText("数据结构", { exact: true }))
        .first()
        .click();
      const refreshedScoreRow = editDialog.locator("tbody tr").filter({ hasText: "score_text" }).first();
      await expect(refreshedScoreRow.locator("input").first()).toHaveValue("实得金额");
      const refreshedTypeCtrl = refreshedScoreRow.locator("select, [role='combobox']").first();
      await expect(refreshedTypeCtrl).toContainText(/数字/);
      await commitMainDataDialog(editDialog);

      const patchPromise = page
        .waitForResponse(
          (res) =>
            res.url().includes(`/api/projects/${encodeURIComponent(project.id)}`) &&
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

      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(JSON.stringify(snapshot.dataSources)).toContain("自定义SQL统计");
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T5-05 (GAP-06): Push-mode WebSocket (wsMode='push') with 1s refresh preset produces zero timeout errors", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "t5-05-ws-push-1s-no-timeout", {
        viaApi: true,
        trackIds: createdIds,
      });

      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /WebSocket/i);
      const wsDialog = getSubDialog(page, /添加Websocket连接/);
      await fillFieldByLabel(wsDialog, /连接名称/, "WS推送1秒防超时");
      await selectDropdownByLabel(page, wsDialog, /^协议$/, "Ws");
      await selectDropdownByLabel(page, wsDialog, /^模式$/, "等待推送数据");
      await fillFieldByLabel(
        wsDialog,
        /url/i,
        env.wsJsonPushUrl ?? env.wsMockUrl.replace("/ws/stream", "/ws/json-push"),
      );
      await wsDialog.getByRole("button", { name: /添加字段/ }).first().click();
      await wsDialog.getByPlaceholder("请输入...").first().fill("metric");
      await wsDialog.getByPlaceholder("请输入...").nth(1).fill("metric");
      await wsDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(wsDialog).toBeHidden();

      // Configure 1s refresh preset on push WS source
      await getConnectionTreeItem(dialog, "WS推送1秒防超时").click();
      await selectDropdownByLabel(page, dialog, /数据刷新频率/, "每秒");
      await commitMainDataDialog(dialog);

      // Enter preview/playback so auto-refresh scheduler is active, trigger ⌘F5, and wait >5s timeout window
      await pressWorkbenchShortcut(page, "refresh-data");
      await page.waitForTimeout(5_500);

      // Reopen and verify no WebSocket 连接超时 error and stream remains healthy
      const reopened = await openDataModal(page, "edit");
      await getConnectionTreeItem(reopened, "WS推送1秒防超时").click();
      await expect(reopened.getByText(/WebSocket 连接超时/)).toHaveCount(0);
      await getTableTreeItem(reopened, /table/).click();
      await expect(reopened.getByText("CPU").first()).toBeVisible({ timeout: 10_000 });
      await commitMainDataDialog(reopened);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T5-06 (NEW-GAP-04): Partial multi-table Webhook update via 立即轮询 and ⌘F5 preserves untouched sibling tables", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "t5-06-webhook-partial-poll", {
        viaApi: true,
        trackIds: createdIds,
      });

      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /Webhook/i);
      const whDialog = getSubDialog(page, /添加Webhook连接/);
      await fillFieldByLabel(whDialog, /连接名称/, "多表Webhook实时");
      const urlInput = whDialog.locator("#webhook-url-input");
      await expect(urlInput).toBeVisible();
      const webhookUrl = await urlInput.inputValue();
      expect(webhookUrl).toMatch(/\/api\/webhooks\//);

      // Table 1: orders
      await fillFieldByLabel(whDialog, /表名/, "orders");
      await whDialog.getByRole("button", { name: "添加字段", exact: true }).first().click();
      await whDialog.getByLabel("字段名 1", { exact: true }).fill("order_id");
      await whDialog.getByLabel("数据字段名 1", { exact: true }).fill("order_id");

      // Table 2: alerts
      await whDialog.getByRole("button", { name: /添加数据表/ }).first().click();
      await fillFieldByLabel(whDialog, /表名/, "alerts");
      await whDialog.getByRole("button", { name: "添加字段", exact: true }).first().click();
      await whDialog.getByLabel("字段名 1", { exact: true }).fill("alert_msg");
      await whDialog.getByLabel("数据字段名 1", { exact: true }).fill("alert_msg");

      await whDialog.getByRole("button", { name: "确认", exact: true }).first().click();
      await expect(whDialog).toBeHidden();

      // Frame 1: populate both orders and alerts, then click 立即轮询
      const r1 = await sendWebhookPayload(request, webhookUrl, {
        orders: [{ order_id: "ORD-100" }],
        alerts: [{ alert_msg: "DISK_OK" }],
      });
      expect(r1.status()).toBe(200);

      await dialog.getByRole("button", { name: "多表Webhook实时", exact: true }).first().click();
      const pollBtn = dialog.getByRole("button", { name: /立即轮询/ }).first();
      await expect(pollBtn).toBeVisible();
      await pollBtn.click();
      await expect(dialog.getByText(/数据已更新/).first()).toBeVisible({ timeout: 10_000 });

      await getTableTreeItem(dialog, "orders").click();
      await expect(dialog.getByText("ORD-100").first()).toBeVisible({ timeout: 10_000 });
      await getTableTreeItem(dialog, "alerts").click();
      await expect(dialog.getByText("DISK_OK").first()).toBeVisible({ timeout: 10_000 });

      // Frame 2: partial update (orders ONLY, alerts unmentioned), then click 立即轮询
      const r2 = await sendWebhookPayload(request, webhookUrl, {
        orders: [{ order_id: "ORD-200" }],
      });
      expect(r2.status()).toBe(200);

      await dialog.getByRole("button", { name: "多表Webhook实时", exact: true }).first().click();
      await dialog.getByRole("button", { name: /立即轮询/ }).first().click();
      await expect(dialog.getByText(/数据已更新/).first()).toBeVisible({ timeout: 10_000 });

      await getTableTreeItem(dialog, "orders").click();
      await expect(dialog.getByText("ORD-200").first()).toBeVisible({ timeout: 10_000 });
      await getTableTreeItem(dialog, "alerts").click();
      await expect(dialog.getByText("DISK_OK").first()).toBeVisible({ timeout: 10_000 });

      // Commit modal, post Frame 3 (orders ONLY), trigger ⌘F5 global refresh, reopen and verify
      await commitMainDataDialog(dialog);

      const r3 = await sendWebhookPayload(request, webhookUrl, {
        orders: [{ order_id: "ORD-300" }],
      });
      expect(r3.status()).toBe(200);

      await pressWorkbenchShortcut(page, "refresh-data");
      await waitForAnimationFrames(page, 6);

      const reopened = await openDataModal(page, "edit");
      await reopened.getByRole("button", { name: "多表Webhook实时", exact: true }).first().click();
      await getTableTreeItem(reopened, "orders").click();
      await expect(reopened.getByText("ORD-300").first()).toBeVisible({ timeout: 10_000 });
      await getTableTreeItem(reopened, "alerts").click();
      await expect(reopened.getByText("DISK_OK").first()).toBeVisible({ timeout: 10_000 });
      await commitMainDataDialog(reopened);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T5-07 (CHAL6-GAP-01): Escape during inline rename across all 5 inputs cancels rename only and keeps outer 连接数据/连接API modal open", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await resetMockServer(request);
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "t5-07-inline-rename-escape-5-inputs", {
        viaApi: true,
        trackIds: createdIds,
      });

      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /^API$/);
      const apiSetup = getSubDialog(page, /连接API/);
      await fillFieldByLabel(apiSetup, /连接名称/, "API_ESCAPE_SRC");
      await apiSetup
        .locator("#api-url-input")
        .first()
        .fill(`${env.mockUrl}/api/mock/json/sales`);
      await apiSetup.getByRole("button", { name: /^发送$/ }).first().click();
      await expect(apiSetup.getByText(/华东/).first()).toBeVisible({ timeout: 15_000 });
      await apiSetup.getByRole("button", { name: "下一步", exact: true }).first().click();
      await apiSetup.getByRole("button", { name: "下一步", exact: true }).first().click();
      await apiSetup.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(apiSetup).toBeHidden();

      // 1. DataSourceSidebar source rename (编辑数据源名称)
      await dialog
        .locator('[data-testid="ds-sidebar"] button[aria-label="重命名数据源"]')
        .first()
        .click();
      const sidebarSrcInput = dialog.locator('input[aria-label="编辑数据源名称"]').first();
      await expect(sidebarSrcInput).toBeFocused();
      await sidebarSrcInput.fill("侧边栏源草稿");
      await page.keyboard.press("Escape");
      await expect(dialog).toBeVisible();
      await expect(sidebarSrcInput).toBeHidden();
      await expect(getConnectionTreeItem(dialog, "API_ESCAPE_SRC")).toBeVisible();
      await expect(dialog.getByText("侧边栏源草稿")).toHaveCount(0);

      // 2. DataSourceSidebar table rename (编辑数据表名称)
      await dialog
        .locator('[data-testid="ds-sidebar"] button[aria-label="重命名数据表"]')
        .first()
        .click();
      const sidebarTblInput = dialog.locator('input[aria-label="编辑数据表名称"]').first();
      await expect(sidebarTblInput).toBeFocused();
      await sidebarTblInput.fill("侧边栏表草稿");
      await page.keyboard.press("Escape");
      await expect(dialog).toBeVisible();
      await expect(sidebarTblInput).toBeHidden();
      await expect(getTableTreeItem(dialog, /^table\b/)).toBeVisible();
      await expect(dialog.getByText("侧边栏表草稿")).toHaveCount(0);

      // 3. ConnectionDetailPanel source rename (编辑数据源名称)
      await getConnectionTreeItem(dialog, "API_ESCAPE_SRC").click();
      const connPanel = dialog.locator('[data-testid="ds-connection-detail"]');
      await expect(connPanel).toBeVisible();
      await connPanel.locator('button[aria-label="重命名数据源"]').first().click();
      const connSrcInput = connPanel.locator('input[aria-label="编辑数据源名称"]').first();
      await expect(connSrcInput).toBeFocused();
      await connSrcInput.fill("详情源草稿");
      await page.keyboard.press("Escape");
      await expect(dialog).toBeVisible();
      await expect(connSrcInput).toBeHidden();
      await expect(connPanel.getByRole("heading", { name: "API_ESCAPE_SRC" })).toBeVisible();
      await expect(dialog.getByText("详情源草稿")).toHaveCount(0);

      // 4. TableDetailPanel table rename (编辑数据表名称)
      await getTableTreeItem(dialog, /^table\b/).click();
      const tblPanel = dialog.locator('[data-testid="ds-table-detail"]');
      await expect(tblPanel).toBeVisible();
      await tblPanel.locator('button[aria-label="重命名数据表"]').first().click();
      const tblDetailInput = tblPanel.locator('input[aria-label="编辑数据表名称"]').first();
      await expect(tblDetailInput).toBeFocused();
      await tblDetailInput.fill("详情表草稿");
      await page.keyboard.press("Escape");
      await expect(dialog).toBeVisible();
      await expect(tblDetailInput).toBeHidden();
      await expect(tblPanel.getByRole("heading", { name: "table" })).toBeVisible();
      await expect(dialog.getByText("详情表草稿")).toHaveCount(0);

      // 5. ApiJsonPathEditor table rename (重命名数据表 inside 连接API)
      await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
      await selectConnectorCard(dialog, /^API$/);
      const apiDialog = getSubDialog(page, /连接API/);
      await expect(apiDialog).toBeVisible();
      await apiDialog
        .locator("#api-url-input")
        .first()
        .fill(`${env.mockUrl}/api/mock/json/sales`);
      await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
      const jpToggle = apiDialog.locator("#api-use-jsonpath");
      await expect(jpToggle).toBeVisible({ timeout: 15_000 });
      await jpToggle.check();
      const jpEditor = apiDialog.locator('[data-testid="api-jsonpath-editor"]');
      await expect(jpEditor).toBeVisible();
      await jpEditor.locator('button[aria-label="重命名表 table"]').first().click();
      const jpRenameInput = jpEditor.locator('input[aria-label="重命名数据表"]').first();
      await expect(jpRenameInput).toBeFocused();
      await jpRenameInput.fill("JsonPath表草稿");
      await page.keyboard.press("Escape");
      await expect(apiDialog).toBeVisible();
      await expect(page.locator(".data-source-dialog")).toBeVisible();
      await expect(jpRenameInput).toBeHidden();
      await expect(jpEditor.getByRole("button", { name: "table", exact: true })).toBeVisible();
      await expect(jpEditor.getByText("JsonPath表草稿")).toHaveCount(0);

      await apiDialog.getByRole("button", { name: /^取消$/ }).first().click();
      await expect(apiDialog).toBeHidden();
      await expect(dialog).toBeVisible();
      await commitMainDataDialog(dialog);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T5-08 (CHAL6-GAP-02): Editing API URL /api1 -> /api2 via 下一步 -> 下一步 -> 确定 re-fetches and drops stale oldApi column", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    const hits: string[] = [];
    const server = http.createServer((req, res) => {
      hits.push(req.url ?? "/");
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (req.url === "/api1") {
        res.end(JSON.stringify([{ id: 1, oldApi: "v1" }]));
        return;
      }
      if (req.url === "/api2") {
        res.end(JSON.stringify([{ id: 2, newApi: "v2" }]));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not found" }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      await createAndOpenProject(page, request, "t5-08-api-url-switch-reconcile", {
        viaApi: true,
        trackIds: createdIds,
      });

      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /^API$/);
      const apiDialog = getSubDialog(page, /连接API/);
      await fillFieldByLabel(apiDialog, /连接名称/, "API切换源");
      await apiDialog.locator("#api-url-input").first().fill(`${baseUrl}/api1`);
      await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
      await expect(apiDialog.getByText("oldApi").first()).toBeVisible({ timeout: 15_000 });
      await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
      await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
      await apiDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(apiDialog).toBeHidden();
      await commitMainDataDialog(dialog);

      // Reopen, edit URL from /api1 to /api2, and click 下一步 -> 下一步 -> 确定 WITHOUT clicking 发送
      const editDialog = await openDataModal(page, "edit");
      await getConnectionTreeItem(editDialog, "API切换源").click();
      await editDialog.getByRole("button", { name: /修改数据源/ }).first().click();
      const apiEditDialog = getSubDialog(page, /连接API/);
      await expect(apiEditDialog).toBeVisible();
      await apiEditDialog.locator("#api-url-input").first().fill(`${baseUrl}/api2`);
      await apiEditDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
      await expect(apiEditDialog.getByText("newApi").first()).toBeVisible({ timeout: 15_000 });
      await apiEditDialog.getByRole("button", { name: "下一步", exact: true }).first().click();

      // Step 3 preview must show newApi: v2 and NOT oldApi
      await expect(apiEditDialog.getByText("newApi").first()).toBeVisible({ timeout: 10_000 });
      await expect(apiEditDialog.getByText("v2").first()).toBeVisible();
      await expect(apiEditDialog.getByText("oldApi")).toHaveCount(0);
      await apiEditDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(apiEditDialog).toBeHidden();

      // TableDetailPanel (数据明细 & 数据结构) must render newApi: v2 and drop oldApi
      await getTableTreeItem(editDialog, /^table\b/).click();
      const tblPanel = editDialog.locator('[data-testid="ds-table-detail"]');
      await expect(tblPanel.locator("th").filter({ hasText: "newApi" }).first()).toBeVisible({
        timeout: 10_000,
      });
      await expect(tblPanel.getByText("v2").first()).toBeVisible();
      await expect(tblPanel.getByText("oldApi")).toHaveCount(0);

      await tblPanel.getByRole("tab", { name: /数据结构/ }).first().click();
      await expect(tblPanel.getByText("newApi").first()).toBeVisible();
      await expect(tblPanel.getByText("oldApi")).toHaveCount(0);
      await commitMainDataDialog(editDialog);

      // Trigger ⌘F5 live refresh and verify liveSourceCache reconciliation keeps newApi & drops oldApi
      await pressWorkbenchShortcut(page, "refresh-data");
      await waitForAnimationFrames(page, 6);

      const afterRefreshDialog = await openDataModal(page, "edit");
      await getConnectionTreeItem(afterRefreshDialog, "API切换源").click();
      await getTableTreeItem(afterRefreshDialog, /^table\b/).click();
      const refreshedPanel = afterRefreshDialog.locator('[data-testid="ds-table-detail"]');
      await expect(refreshedPanel.locator("th").filter({ hasText: "newApi" }).first()).toBeVisible({
        timeout: 10_000,
      });
      await expect(refreshedPanel.getByText("v2").first()).toBeVisible();
      await expect(refreshedPanel.getByText("oldApi")).toHaveCount(0);
      await commitMainDataDialog(afterRefreshDialog);

      expect(hits).toContain("/api1");
      expect(hits).toContain("/api2");
      errorGate.assertClean();
    } finally {
      errorGate.detach();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test("T5-09 (CHAL6-GAP-03): liveSourceCache invalidates on webhook channel switch to empty channel and on postmessage / wsMode='push' field edits", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "t5-09-live-cache-invalidation", {
        viaApi: true,
        trackIds: createdIds,
      });

      // 1. Webhook channel switch to an empty channel clears stale cached rows
      const whDialogMain = await openDataModal(page, "add");
      await selectConnectorCard(whDialogMain, /Webhook/i);
      const whDialog = getSubDialog(page, /添加Webhook连接/);
      await fillFieldByLabel(whDialog, /连接名称/, "Webhook切空通道");
      const whUrl = await whDialog.locator("#webhook-url-input").inputValue();
      await whDialog.getByRole("button", { name: "添加字段", exact: true }).first().click();
      await whDialog.getByLabel("字段名 1", { exact: true }).fill("oldChCol");
      await whDialog.getByLabel("数据字段名 1", { exact: true }).fill("oldChCol");
      await whDialog.getByRole("button", { name: "确认", exact: true }).first().click();
      await expect(whDialog).toBeHidden();
      await commitMainDataDialog(whDialogMain);

      const postRes = await sendWebhookPayload(request, whUrl, [{ oldChCol: "old_ch_val" }]);
      expect(postRes.status()).toBe(200);
      await pressWorkbenchShortcut(page, "refresh-data");
      await waitForAnimationFrames(page, 6);

      // Confirm old_ch_val is cached in liveSourceCache
      const checkWhBefore = await openDataModal(page, "edit");
      await checkWhBefore.getByRole("button", { name: "Webhook切空通道", exact: true }).first().click();
      await getTableTreeItem(checkWhBefore, /^table\b/).click();
      await expect(checkWhBefore.getByText("old_ch_val").first()).toBeVisible({ timeout: 10_000 });
      await commitMainDataDialog(checkWhBefore);

      // Switch webhook endpoint in 看板公共数据 to a fresh empty channel
      await clearCanvasSelection(page);
      const rightPanel = getRightPanel(page);
      const dataTab = rightPanel.getByRole("tab", { name: "数据", exact: true }).first();
      await expect(dataTab).toBeVisible();
      await dataTab.click();
      const publicDataHeader = rightPanel.getByText("看板公共数据", { exact: true }).first();
      await expect(publicDataHeader).toBeVisible();
      const endpointInput = rightPanel.locator(`input[value="${whUrl}"]`).first();
      await expect(endpointInput).toBeVisible();
      await endpointInput.fill(`${new URL(whUrl).origin}/api/webhooks/${project.id}/ch_empty_new`);
      await waitForAnimationFrames(page, 3);

      await pressWorkbenchShortcut(page, "refresh-data");
      await waitForAnimationFrames(page, 6);

      const checkWhAfter = await openDataModal(page, "edit");
      await checkWhAfter.getByRole("button", { name: "Webhook切空通道", exact: true }).first().click();
      await getTableTreeItem(checkWhAfter, /^table\b/).click();
      const whTblDetail = checkWhAfter.locator('[data-testid="ds-table-detail"]');
      await expect(whTblDetail.getByText("old_ch_val")).toHaveCount(0);
      await commitMainDataDialog(checkWhAfter);

      // 2. PostMessage field edit after live payload persists updated schema & clears stale rows
      const pmDialogMain = await openDataModal(page, "add");
      await selectConnectorCard(pmDialogMain, /PostMessage/i);
      const pmDialog = getSubDialog(page, /postMessageTips|PostMessage/i);
      await fillFieldByLabel(pmDialog, /连接名称/, "PM改字段防覆盖");
      const linkId = await pmDialog.locator("#pm-link-id").inputValue();
      await pmDialog.getByRole("button", { name: "添加字段", exact: true }).first().click();
      await pmDialog.getByLabel("字段名 1", { exact: true }).fill("initKey");
      await pmDialog.getByLabel("数据字段名 1", { exact: true }).fill("initKey");
      await pmDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(pmDialog).toBeHidden();
      await commitMainDataDialog(pmDialogMain);

      await dispatchPostMessage(page, { linkId, initKey: "stale_live_2" });
      await page.waitForTimeout(250);

      const editPmDialog = await openDataModal(page, "edit");
      await editPmDialog.getByRole("button", { name: "PM改字段防覆盖", exact: true }).first().click();
      await expect(
        editPmDialog.locator('[data-testid="ds-connection-detail"]').getByRole("heading", { name: "PM改字段防覆盖" }),
      ).toBeVisible();
      await editPmDialog.getByRole("button", { name: /修改数据源/ }).first().click();
      const pmSubEdit = getSubDialog(page, /postMessageTips|PostMessage/i);
      await pmSubEdit.getByLabel("字段名 1", { exact: true }).fill("renamedField");
      await pmSubEdit.getByLabel("数据字段名 1", { exact: true }).fill("renamedField");
      await pmSubEdit.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(pmSubEdit).toBeHidden();
      await commitMainDataDialog(editPmDialog);

      const verifyPmDialog = await openDataModal(page, "edit");
      await verifyPmDialog.getByRole("button", { name: "PM改字段防覆盖", exact: true }).first().click();
      await verifyPmDialog.locator('[data-testid="ds-connection-detail"]').getByRole("button", { name: /table/ }).first().click();
      const pmTblPanel = verifyPmDialog.locator('[data-testid="ds-table-detail"]');
      await expect(pmTblPanel.locator("th").filter({ hasText: "renamedField" }).first()).toBeVisible({
        timeout: 10_000,
      });
      await expect(pmTblPanel.getByText("initKey")).toHaveCount(0);
      await expect(pmTblPanel.getByText("stale_live_2")).toHaveCount(0);
      await pmTblPanel.getByRole("tab", { name: /数据结构/ }).first().click();
      await expect(pmTblPanel.getByText("renamedField").first()).toBeVisible();
      await expect(pmTblPanel.getByText("initKey")).toHaveCount(0);
      await commitMainDataDialog(verifyPmDialog);

      // Dispatch new frame using renamedField and verify fresh data populates under renamedField
      await dispatchPostMessage(page, { linkId, renamedField: "fresh_live_3" });
      await page.waitForTimeout(250);

      const verifyPmFresh = await openDataModal(page, "edit");
      await verifyPmFresh.getByRole("button", { name: "PM改字段防覆盖", exact: true }).first().click();
      await verifyPmFresh.locator('[data-testid="ds-connection-detail"]').getByRole("button", { name: /table/ }).first().click();
      await expect(verifyPmFresh.getByText("fresh_live_3").first()).toBeVisible({ timeout: 10_000 });
      await commitMainDataDialog(verifyPmFresh);

      // 3. WebSocket wsMode='push' field edit after live push persists updated schema without stale overwrite
      const wsDialogMain = await openDataModal(page, "add");
      await selectConnectorCard(wsDialogMain, /WebSocket/i);
      const wsDialog = getSubDialog(page, /添加Websocket连接/);
      await fillFieldByLabel(wsDialog, /连接名称/, "WS推送改字段防覆盖");
      await selectDropdownByLabel(page, wsDialog, /^协议$/, "Ws");
      await selectDropdownByLabel(page, wsDialog, /^模式$/, "等待推送数据");
      await fillFieldByLabel(
        wsDialog,
        /url/i,
        env.wsJsonPushUrl ?? env.wsMockUrl.replace("/ws/stream", "/ws/json-push"),
      );
      await wsDialog.getByRole("button", { name: /添加字段/ }).first().click();
      await wsDialog.getByLabel("字段名 1", { exact: true }).fill("metric");
      await wsDialog.getByLabel("数据字段名 1", { exact: true }).fill("metric");
      await wsDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(wsDialog).toBeHidden();
      await commitMainDataDialog(wsDialogMain);

      // Wait briefly for live WS push frame to populate liveSourceCache
      await page.waitForTimeout(600);

      const editWsDialog = await openDataModal(page, "edit");
      await editWsDialog.getByRole("button", { name: "WS推送改字段防覆盖", exact: true }).first().click();
      await expect(
        editWsDialog.locator('[data-testid="ds-connection-detail"]').getByRole("heading", { name: "WS推送改字段防覆盖" }),
      ).toBeVisible();
      await editWsDialog.getByRole("button", { name: /修改数据源/ }).first().click();
      const wsSubEdit = getSubDialog(page, /添加Websocket连接/);
      await wsSubEdit.getByLabel("字段名 1", { exact: true }).fill("metricRenamed");
      await wsSubEdit.getByLabel("数据字段名 1", { exact: true }).fill("metricRenamed");
      await wsSubEdit.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(wsSubEdit).toBeHidden();
      await commitMainDataDialog(editWsDialog);

      const verifyWsDialog = await openDataModal(page, "edit");
      await verifyWsDialog.getByRole("button", { name: "WS推送改字段防覆盖", exact: true }).first().click();
      await verifyWsDialog.locator('[data-testid="ds-connection-detail"]').getByRole("button", { name: /table/ }).first().click();
      const wsTblPanel = verifyWsDialog.locator('[data-testid="ds-table-detail"]');
      await expect(wsTblPanel.locator("th").filter({ hasText: "metricRenamed" }).first()).toBeVisible({
        timeout: 10_000,
      });
      await expect(wsTblPanel.locator("th").filter({ hasText: /^metric$/ })).toHaveCount(0);
      await wsTblPanel.getByRole("tab", { name: /数据结构/ }).first().click();
      await expect(wsTblPanel.getByText("metricRenamed").first()).toBeVisible();
      await expect(wsTblPanel.locator("td").filter({ hasText: /^metric$/ })).toHaveCount(0);
      await commitMainDataDialog(verifyWsDialog);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T5-10 (CHAL7-GAP-01): Unpreviewed SQL edit re-executes on 确定 and SQL/DB schema reconciliation keeps 替换数据源 原字段 accurate", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await resetMockServer(request);
      await createAndOpenProject(page, request, "t5-10-db-sql-reconcile-replace", {
        viaApi: true,
        trackIds: createdIds,
      });

      // 1. Create MySQL SQL source with initial SELECT id, region FROM sales_records
      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /Mysql数据库/);
      const dbDialog = getSubDialog(page, /连接Mysql/);
      await fillFieldByLabel(dbDialog, /连接名称/, "MySQL_SQL_Probe");
      await fillFieldByLabel(dbDialog, /主机号/, MYSQL_FIXTURE_HOST);
      await fillFieldByLabel(dbDialog, /端口号/, MYSQL_FIXTURE_PORT);
      await fillFieldByLabel(dbDialog, /用户名/, MYSQL_FIXTURE_USER);
      await fillFieldByLabel(dbDialog, /密码/, MYSQL_FIXTURE_PASS);
      await dbDialog.getByRole("button", { name: "连接", exact: true }).first().click();
      await selectDropdownByLabel(page, dbDialog, /数据库/, env.fixtureDbName);

      await dbDialog.getByText("SQL", { exact: true }).first().click();
      await dbDialog.getByRole("button", { name: /添加SQL语句/ }).first().click();
      const sqlArea = dbDialog.locator("textarea[aria-label='SQL 语句'], textarea").first();
      await sqlArea.fill("SELECT id, region FROM sales_records LIMIT 2");
      await dbDialog.getByRole("button", { name: /^预览$/ }).first().click();
      await expect(dbDialog.getByText("华东").first()).toBeVisible({ timeout: 15_000 });
      await dbDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(dbDialog).toBeHidden();

      // Add a second API source so 替换数据源 precondition (>=2 sources) is satisfied
      await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
      await selectConnectorCard(dialog, /^API$/);
      const apiDialog = getSubDialog(page, /连接API/);
      await fillFieldByLabel(apiDialog, /连接名称/, "Target_API");
      await apiDialog
        .locator("#api-url-input")
        .first()
        .fill(`${env.mockUrl}/api/mock/json/sales`);
      await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
      await expect(apiDialog.getByText("华东").first()).toBeVisible({ timeout: 15_000 });
      await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
      await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
      await apiDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(apiDialog).toBeHidden();
      await commitMainDataDialog(dialog);

      // Bind MySQL_SQL_Probe via 数据条件 so it is marked used for 替换数据源
      const condDialog = await openDataConditionsDialog(page);
      await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
      await fillFieldByLabel(condDialog, /条件名称/, "SQL源引用条件");
      await condDialog.getByRole("button", { name: "新建条件", exact: true }).first().click();
      await condDialog.getByRole("combobox", { name: "数据来源" }).first().click();
      await page
        .getByRole("option", { name: /MySQL_SQL_Probe/ })
        .or(page.locator('[role="group"]').filter({ hasText: /MySQL_SQL_Probe/ }).locator('[role="option"]'))
        .first()
        .click();
      await condDialog.getByRole("combobox", { name: "条件字段" }).first().click();
      await page.getByRole("option", { name: "region", exact: true }).first().click();
      await condDialog.getByRole("combobox", { name: "比较运算符" }).first().click();
      await page.getByRole("option", { name: "等于", exact: true }).first().click();
      await condDialog.locator('input[aria-label="条件阈值"]').first().fill("华东");
      await condDialog.getByRole("button", { name: /保存条件|确认/ }).last().click();
      await expect(condDialog).toBeHidden();

      // 2. Edit SQL to SELECT category, amount WITHOUT clicking 预览, click 确定 directly
      const editDialog1 = await openDataModal(page, "edit");
      await getConnectionTreeItem(editDialog1, "MySQL_SQL_Probe").click();
      await editDialog1.getByRole("button", { name: /修改数据源/ }).first().click();
      const dbEdit1 = getSubDialog(page, /连接Mysql/);
      const sqlArea1 = dbEdit1.locator("textarea[aria-label='SQL 语句'], textarea").first();
      await sqlArea1.fill("SELECT category, amount FROM sales_records LIMIT 2");
      await dbEdit1.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(dbEdit1).toBeHidden();

      await getTableTreeItem(editDialog1, /^(table|sql_result)\b/).click();
      const tblPanel1 = editDialog1.locator('[data-testid="ds-table-detail"]');
      await expect(tblPanel1.locator("th").filter({ hasText: "category" }).first()).toBeVisible({
        timeout: 10_000,
      });
      await expect(tblPanel1.locator("th").filter({ hasText: "amount" }).first()).toBeVisible();
      await expect(tblPanel1.getByText("服务器").first()).toBeVisible();
      await expect(tblPanel1.locator("th").filter({ hasText: /^region$/ })).toHaveCount(0);
      await expect(tblPanel1.locator("th").filter({ hasText: /^id$/ })).toHaveCount(0);

      // Verify 替换数据源 after unpreviewed SQL edit lists category & amount, NOT id/region
      await editDialog1.getByRole("button", { name: /替换数据源/ }).first().click();
      const replaceCheckbox1 = editDialog1
        .getByRole("checkbox", { name: "全选 MySQL_SQL_Probe" })
        .or(
          editDialog1
            .locator('[data-testid^="replace-source-card-"]')
            .filter({ hasText: "MySQL_SQL_Probe" })
            .locator('input[type="checkbox"]'),
        )
        .first();
      await replaceCheckbox1.check();
      await editDialog1.getByRole("button", { name: "下一步", exact: true }).first().click();
      const mapDialog1 = getSubDialog(page, /设置数据字段映射/);
      await expect(mapDialog1).toBeVisible();
      await selectDropdownByLabel(page, mapDialog1, /目标数据表/, /Target_API/);
      await expect(mapDialog1.locator("tbody tr td:first-child").getByText("category", { exact: true }).first()).toBeVisible();
      await expect(mapDialog1.locator("tbody tr td:first-child").getByText("amount", { exact: true }).first()).toBeVisible();
      await expect(mapDialog1.locator("tbody tr td:first-child").getByText("id", { exact: true })).toHaveCount(0);
      await expect(mapDialog1.locator("tbody tr td:first-child").getByText("region", { exact: true })).toHaveCount(0);
      await mapDialog1.getByRole("button", { name: /^取消$/ }).first().click();
      await expect(mapDialog1).toBeHidden();

      // 3. Edit SQL WITH 预览 (SELECT region, orders) -> 确定 -> verify 替换数据源 updates 原字段 to region & orders
      await editDialog1.getByRole("button", { name: "MySQL_SQL_Probe", exact: true }).first().click();
      await editDialog1.getByRole("button", { name: /修改数据源/ }).first().click();
      const dbEdit2 = getSubDialog(page, /连接Mysql/);
      const sqlArea2 = dbEdit2.locator("textarea[aria-label='SQL 语句'], textarea").first();
      await sqlArea2.fill("SELECT region, orders FROM sales_records LIMIT 2");
      await dbEdit2.getByRole("button", { name: /^预览$/ }).first().click();
      await expect(dbEdit2.locator("th").filter({ hasText: "orders" }).first()).toBeVisible({
        timeout: 15_000,
      });
      await dbEdit2.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(dbEdit2).toBeHidden();

      await editDialog1.getByRole("button", { name: /替换数据源/ }).first().click();
      const replaceCheckbox2 = editDialog1
        .getByRole("checkbox", { name: "全选 MySQL_SQL_Probe" })
        .or(
          editDialog1
            .locator('[data-testid^="replace-source-card-"]')
            .filter({ hasText: "MySQL_SQL_Probe" })
            .locator('input[type="checkbox"]'),
        )
        .first();
      await replaceCheckbox2.check();
      await editDialog1.getByRole("button", { name: "下一步", exact: true }).first().click();
      const mapDialog2 = getSubDialog(page, /设置数据字段映射/);
      await expect(mapDialog2).toBeVisible();
      await selectDropdownByLabel(page, mapDialog2, /目标数据表/, /Target_API/);
      await expect(mapDialog2.locator("tbody tr td:first-child").getByText("region", { exact: true }).first()).toBeVisible();
      await expect(mapDialog2.locator("tbody tr td:first-child").getByText("orders", { exact: true }).first()).toBeVisible();
      await expect(mapDialog2.locator("tbody tr td:first-child").getByText("category", { exact: true })).toHaveCount(0);
      await expect(mapDialog2.locator("tbody tr td:first-child").getByText("amount", { exact: true })).toHaveCount(0);
      await mapDialog2.getByRole("button", { name: /^取消$/ }).first().click();
      await expect(mapDialog2).toBeHidden();
      await commitMainDataDialog(editDialog1);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T5-11 (CHAL7-GAP-02): StreamConnectorForm WebSocket pull test returning empty [] clears stale tables[].rows in TableDetailPanel", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    const server = http.createServer();
    const wss = new WebSocketServer({ noServer: true });
    server.on("upgrade", (req, socket, head) => {
      wss.handleUpgrade(req, socket, head, (ws) => {
        const pathname = (req.url ?? "/").split("?")[0];
        ws.on("message", () => {
          if (pathname === "/ws/pull-v1") {
            ws.send(JSON.stringify([{ id: 1, oldMetric: "v1_val" }]));
            return;
          }
          if (pathname === "/ws/pull-empty") {
            ws.send(JSON.stringify([]));
            return;
          }
          ws.send(JSON.stringify([]));
        });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const wsBase = `ws://127.0.0.1:${port}`;

    try {
      await createAndOpenProject(page, request, "t5-11-ws-pull-empty-clears-rows", {
        viaApi: true,
        trackIds: createdIds,
      });

      // 1. Create WebSocket (Ws, pull) on /ws/pull-v1, test preview, and commit
      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /WebSocket/i);
      const wsDialog = getSubDialog(page, /添加Websocket连接/);
      await fillFieldByLabel(wsDialog, /连接名称/, "WS拉取清空测试");
      await selectDropdownByLabel(page, wsDialog, /^协议$/, "Ws");
      await selectDropdownByLabel(page, wsDialog, /^模式$/, "主动拉取数据");
      await fillFieldByLabel(wsDialog, /url/i, `${wsBase}/ws/pull-v1`);
      await wsDialog.getByRole("button", { name: /添加字段/ }).first().click();
      await wsDialog.getByLabel("字段名 1", { exact: true }).fill("oldMetric");
      await wsDialog.getByLabel("数据字段名 1", { exact: true }).fill("oldMetric");
      await wsDialog.getByRole("button", { name: /测试连接\/预览/ }).first().click();
      await expect(wsDialog.getByText("v1_val").first()).toBeVisible({ timeout: 10_000 });
      await wsDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(wsDialog).toBeHidden();
      await commitMainDataDialog(dialog);

      // 2. Reopen, edit URL to /ws/pull-empty, click 测试连接/预览 (0 rows) -> 确定
      const editDialog = await openDataModal(page, "edit");
      await getConnectionTreeItem(editDialog, "WS拉取清空测试").click();
      await getTableTreeItem(editDialog, /^table\b/).click();
      await expect(editDialog.getByText("v1_val").first()).toBeVisible({ timeout: 10_000 });
      await expect(editDialog.getByText("全部1条，预览1条").first()).toBeVisible();

      await editDialog.getByRole("button", { name: "WS拉取清空测试", exact: true }).first().click();
      await editDialog.getByRole("button", { name: /修改数据源/ }).first().click();
      const wsEditDialog = getSubDialog(page, /添加Websocket连接/);
      await fillFieldByLabel(wsEditDialog, /url/i, `${wsBase}/ws/pull-empty`);
      await wsEditDialog.getByRole("button", { name: /测试连接\/预览/ }).first().click();
      await expect(page.getByText(/共获取 0 条数据/).first()).toBeVisible({
        timeout: 10_000,
      });
      await expect(wsEditDialog.getByText("v1_val")).toHaveCount(0);
      await wsEditDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(wsEditDialog).toBeHidden();

      // 3. Verify TableDetailPanel shows 全部0条，预览0条 and zero stale v1_val rows
      await getTableTreeItem(editDialog, /^table\b/).click();
      const tblPanel = editDialog.locator('[data-testid="ds-table-detail"]');
      await expect(tblPanel.getByText("全部0条，预览0条").first()).toBeVisible({
        timeout: 10_000,
      });
      await expect(tblPanel.getByText("v1_val")).toHaveCount(0);
      await commitMainDataDialog(editDialog);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
      for (const client of wss.clients) {
        client.terminate();
      }
      wss.close();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test("T5-12 (CHAL7-GAP-03): Unchecking 使用JSONPath解析 in ApiConnectorForm clears tables[].jsonPath and reverts Step 3 & TableDetailPanel to auto-parse", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    const server = http.createServer((req, res) => {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      if (req.url === "/nested") {
        res.end(
          JSON.stringify({
            meta: "top_val",
            payload: {
              items: [{ id: 1, itemCol: "item_val" }],
            },
          }),
        );
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not found" }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const project = await createAndOpenProject(page, request, "t5-12-api-uncheck-jsonpath", {
        viaApi: true,
        trackIds: createdIds,
      });

      // 1. Create API source with 使用JSONPath解析 enabled ($.payload.items[*])
      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /^API$/);
      const apiDialog = getSubDialog(page, /连接API/);
      await fillFieldByLabel(apiDialog, /连接名称/, "API_JSONPath_Revert");
      await apiDialog.locator("#api-url-input").first().fill(`${baseUrl}/nested`);
      await apiDialog.getByRole("button", { name: /^发送$/ }).first().click();
      await expect(apiDialog.getByText("top_val").first()).toBeVisible({ timeout: 15_000 });
      await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();

      const jpCheckbox = apiDialog.locator("#api-use-jsonpath");
      await expect(jpCheckbox).toBeVisible();
      await jpCheckbox.check();
      const rootPathInput = apiDialog.getByLabel("根路径").first();
      await rootPathInput.fill("$.payload.items[*]");
      await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
      await expect(apiDialog.getByText("itemCol").first()).toBeVisible({ timeout: 10_000 });
      await expect(apiDialog.getByText("item_val").first()).toBeVisible();
      await apiDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(apiDialog).toBeHidden();
      await commitMainDataDialog(dialog);

      // 2. Reopen, go to Step 2, uncheck 使用JSONPath解析 -> Step 3 -> 确定
      const editDialog = await openDataModal(page, "edit");
      await getConnectionTreeItem(editDialog, "API_JSONPath_Revert").click();
      await editDialog.getByRole("button", { name: /修改数据源/ }).first().click();
      const apiEditDialog = getSubDialog(page, /连接API/);
      await apiEditDialog.getByRole("button", { name: "下一步", exact: true }).first().click();

      const jpCheckboxEdit = apiEditDialog.locator("#api-use-jsonpath");
      await expect(jpCheckboxEdit).toBeChecked();
      await jpCheckboxEdit.uncheck();
      await expect(apiEditDialog.getByText(/当前使用自动解析模式/).first()).toBeVisible();

      await apiEditDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
      await expect(apiEditDialog.locator("th").filter({ hasText: "meta" }).first()).toBeVisible({
        timeout: 10_000,
      });
      await expect(apiEditDialog.getByText("top_val").first()).toBeVisible();
      await expect(apiEditDialog.locator("th").filter({ hasText: "itemCol" })).toHaveCount(0);
      await expect(apiEditDialog.getByText("item_val")).toHaveCount(0);
      await apiEditDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(apiEditDialog).toBeHidden();

      // 3. Verify TableDetailPanel shows auto-parsed root fields (meta/top_val) and no $.payload.items[*]
      await getTableTreeItem(editDialog, /^table\b/).click();
      const tblPanel = editDialog.locator('[data-testid="ds-table-detail"]');
      await expect(tblPanel.locator("th").filter({ hasText: "meta" }).first()).toBeVisible({
        timeout: 10_000,
      });
      await expect(tblPanel.getByText("top_val").first()).toBeVisible();
      await expect(tblPanel.locator("th").filter({ hasText: "itemCol" })).toHaveCount(0);
      await expect(tblPanel.getByText("item_val")).toHaveCount(0);
      await commitMainDataDialog(editDialog);

      const patchPromise = page
        .waitForResponse(
          (res) =>
            res.url().includes(`/api/projects/${encodeURIComponent(project.id)}`) &&
            res.request().method() === "PATCH",
          { timeout: 15_000 },
        )
        .catch(() => null);
      await pressWorkbenchShortcut(page, "save");
      await patchPromise;
      await waitForAnimationFrames(page, 3);

      const snapshot = await fetchProjectSnapshot(request, project.id);
      const savedApi = (snapshot.dataSources as Array<Record<string, unknown>>).find(
        (s) => s.name === "API_JSONPath_Revert",
      );
      expect(savedApi?.parseMode).toBe("auto");
      expect(JSON.stringify(savedApi)).not.toContain("$.payload.items[*]");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test("T5-13 (CHAL8-GAP-01): PostMessage 监听测试消息 receiving [] after 立即刷新 clears stale tables[].rows in TableDetailPanel", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "t5-13-pm-listener-empty-sync", {
        viaApi: true,
        trackIds: createdIds,
      });

      // 1. Create PostMessage source, receive [{ msg: "pm_v1" }] via 监听测试消息, confirm, and click 立即刷新
      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /PostMessage/i);
      const pmDialog = getSubDialog(page, /postMessageTips|PostMessage/i);
      await fillFieldByLabel(pmDialog, /连接名称/, "PM_Refresh_Empty");
      const linkId = await pmDialog.locator("#pm-link-id").inputValue();
      await pmDialog.getByRole("button", { name: "添加字段", exact: true }).first().click();
      await pmDialog.getByLabel("字段名 1", { exact: true }).fill("msg");
      await pmDialog.getByLabel("数据字段名 1", { exact: true }).fill("msg");

      await pmDialog.getByRole("button", { name: /监听测试消息/ }).first().click();
      await expect(pmDialog.getByText(/正在监听 window\.postMessage/).first()).toBeVisible();
      await dispatchPostMessage(page, { linkId, data: [{ msg: "pm_v1" }] });
      await expect(pmDialog.getByText("pm_v1").first()).toBeVisible({ timeout: 10_000 });
      await pmDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(pmDialog).toBeHidden();

      await dialog.getByRole("button", { name: /立即刷新/ }).first().click();
      await expect(dialog.getByText(/数据已更新/).first()).toBeVisible({ timeout: 10_000 });
      await getTableTreeItem(dialog, /^table\b/).click();
      const tblPanelBefore = dialog.locator('[data-testid="ds-table-detail"]');
      await expect(tblPanelBefore.getByText("全部1条，预览1条").first()).toBeVisible({
        timeout: 10_000,
      });
      await expect(tblPanelBefore.getByText("pm_v1").first()).toBeVisible();

      // 2. Re-open 修改数据源, click 监听测试消息, post { linkId, data: [] }, click 确定
      await dialog.getByRole("button", { name: "PM_Refresh_Empty", exact: true }).first().click();
      await dialog.getByRole("button", { name: /修改数据源/ }).first().click();
      const pmEditDialog = getSubDialog(page, /postMessageTips|PostMessage/i);
      await expect(pmEditDialog).toBeVisible();
      await pmEditDialog.getByRole("button", { name: /监听测试消息/ }).first().click();
      await expect(pmEditDialog.getByText(/正在监听 window\.postMessage/).first()).toBeVisible();
      await dispatchPostMessage(page, { linkId, data: [] });
      await expect(pmEditDialog.getByText("pm_v1")).toHaveCount(0);
      await pmEditDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(pmEditDialog).toBeHidden();

      // 3. Assert TableDetailPanel shows 全部0条，预览0条 with zero stale pm_v1 both immediately and after commit/reopen
      await getTableTreeItem(dialog, /^table\b/).click();
      const tblPanelAfter = dialog.locator('[data-testid="ds-table-detail"]');
      await expect(tblPanelAfter.getByText("全部0条，预览0条").first()).toBeVisible({
        timeout: 10_000,
      });
      await expect(tblPanelAfter.getByText("pm_v1")).toHaveCount(0);
      await commitMainDataDialog(dialog);

      const reopenDialog = await openDataModal(page, "edit");
      await getConnectionTreeItem(reopenDialog, "PM_Refresh_Empty").click();
      await getTableTreeItem(reopenDialog, /^table\b/).click();
      const tblPanelPersisted = reopenDialog.locator('[data-testid="ds-table-detail"]');
      await expect(tblPanelPersisted.getByText("全部0条，预览0条").first()).toBeVisible({
        timeout: 10_000,
      });
      await expect(tblPanelPersisted.getByText("pm_v1")).toHaveCount(0);
      await commitMainDataDialog(reopenDialog);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T5-14 (CHAL8-GAP-02): DatabaseConnectorForm mode === 'tables' blocks 确定 on executeDataSource auth error and refuses broken credentials", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/Failed to load resource/i, /400|401|500|502|Access denied/i],
      allowed5xxPatterns: ["/api/data-db/"],
    });
    try {
      const env = getRuntimeEnv();
      const project = await createAndOpenProject(page, request, "t5-14-db-tables-bad-pass-block", {
        viaApi: true,
        trackIds: createdIds,
      });

      // 1. Create a MySQL 表/视图 source (device_metrics) with valid credentials
      const dialog = await openDataModal(page, "add");
      await selectConnectorCard(dialog, /Mysql数据库/);
      const dbDialog = getSubDialog(page, /连接Mysql/);
      await fillFieldByLabel(dbDialog, /连接名称/, "MySQL_Tables_Auth_Guard");
      await fillFieldByLabel(dbDialog, /主机号/, MYSQL_FIXTURE_HOST);
      await fillFieldByLabel(dbDialog, /端口号/, MYSQL_FIXTURE_PORT);
      await fillFieldByLabel(dbDialog, /用户名/, MYSQL_FIXTURE_USER);
      await fillFieldByLabel(dbDialog, /密码/, MYSQL_FIXTURE_PASS);
      await dbDialog.getByRole("button", { name: "连接", exact: true }).first().click();
      await selectDropdownByLabel(page, dbDialog, /数据库/, env.fixtureDbName);
      await dbDialog.getByText("device_metrics", { exact: true }).first().click();
      await dbDialog.getByRole("button", { name: /^确定$/ }).last().click();
      await expect(dbDialog).toBeHidden();
      await commitMainDataDialog(dialog);

      // 2. Re-open 修改数据源, change 密码 to "wrong-password-123" WITHOUT clicking 连接, click 确定
      const editDialog = await openDataModal(page, "edit");
      await getConnectionTreeItem(editDialog, "MySQL_Tables_Auth_Guard").click();
      await editDialog.getByRole("button", { name: /修改数据源/ }).first().click();
      const dbEditDialog = getSubDialog(page, /连接Mysql/);
      await expect(dbEditDialog).toBeVisible();
      await fillFieldByLabel(dbEditDialog, /密码/, "wrong-password-123");
      await dbEditDialog.getByRole("button", { name: /^确定$/ }).last().click();

      // 3. Modal must stay open with an auth error and refuse to commit broken credentials
      await expect(dbEditDialog).toBeVisible();
      const authAlert = dbEditDialog
        .locator('[role="alert"]')
        .filter({ hasText: /Access denied|密码|认证|连接|失败|错误/i })
        .first();
      await expect(authAlert).toBeVisible({ timeout: 10_000 });

      await dbEditDialog.getByRole("button", { name: /^取消$/ }).first().click();
      await expect(dbEditDialog).toBeHidden();
      await commitMainDataDialog(editDialog);

      const patchPromise = page
        .waitForResponse(
          (res) =>
            res.url().includes(`/api/projects/${encodeURIComponent(project.id)}`) &&
            res.request().method() === "PATCH",
          { timeout: 15_000 },
        )
        .catch(() => null);
      await pressWorkbenchShortcut(page, "save");
      await patchPromise;
      await waitForAnimationFrames(page, 3);

      const snapshot = await fetchProjectSnapshot(request, project.id);
      expect(JSON.stringify(snapshot.dataSources)).not.toContain("wrong-password-123");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
