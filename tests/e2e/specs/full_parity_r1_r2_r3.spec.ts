import fs from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  attachErrorGate,
  cleanupProjects,
  clickDataMenuItem,
  createAndOpenProject,
  dataFixtures,
  fetchProjectSnapshot,
  getConnectionTreeItem,
  getDataSourceDialog,
  getRightPanel,
  getRuntimeEnv,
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
import {
  FLATBUFFERS_CONTENT_TYPE,
  decodeProjectEnvelopeFb,
} from "../support/flatbuffersWire";
import {
  addChartByName,
  assertCanvasMutated,
  getProjectViaApi,
  openChartCatalog,
  selectChartCategory,
} from "../support/oracles";
import {
  assertCanvasNonBlank,
  captureCanvasPng,
  create3DProject,
  enterTwin3DEditMode,
  exitTwin3DEditMode,
  openPublishedAndWaitReady,
  publishCurrentProject,
  selectTwin3DCategory,
  setFieldColor,
} from "../support/twin3dOracles";

const MYSQL_HOST = "127.0.0.1";
const MYSQL_PORT = "3307";
const MYSQL_USER = "digitaltwin";
const MYSQL_PASS = "digitaltwin-local";
const SCREEN_DIR = "/tmp/pw-digitaltwin-screens";

function getSubDialog(page: Page, titlePattern: RegExp): Locator {
  return page
    .locator('[role="dialog"], [role="alertdialog"]')
    .filter({ has: page.getByRole("heading", { level: 2, name: titlePattern }) })
    .or(page.getByRole("dialog").filter({ hasText: titlePattern }))
    .last();
}

async function openDataModal(page: Page, mode: "add" | "edit"): Promise<Locator> {
  await clickDataMenuItem(page, mode === "add" ? /添加数据/ : /编辑数据/);
  const dialog = getDataSourceDialog(page);
  await expect(dialog).toBeVisible();
  return dialog;
}

async function commitMainDataDialog(dialog: Locator): Promise<void> {
  const confirmBtn = dialog.getByRole("button", { name: /^确定$/ }).last();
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

async function saveProjectAndWait(page: Page, projectId: string): Promise<void> {
  await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes(`/api/projects/${encodeURIComponent(projectId)}`) &&
        res.request().method() === "PATCH" &&
        res.ok(),
      { timeout: 15_000 },
    ),
    pressWorkbenchShortcut(page, "save"),
  ]);
  await waitForAnimationFrames(page, 2);
}

test.describe("Full Parity R1+R2+R3 (Manual Order: 快速入门 -> 项目管理 -> 连接数据 -> 项目制作)", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  // ===========================================================================
  // M1: 快速入门 & 项目管理
  // ===========================================================================
  test.describe("M1: 快速入门 & 项目管理", () => {
    test("M1.1: 快速入门 10 video tutorials, 7-step onboarding drawer, and 下载客户端 dialog", async ({
      page,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await page.goto(`${env.baseUrl}/`);

        const quickStart = page.locator('section[aria-label="快速入门与视频教程"]');
        await expect(quickStart).toBeVisible();

        const videoCards = quickStart.locator('ul[aria-label="视频教程推荐列表"] li button');
        await expect(videoCards).toHaveCount(10);

        fs.mkdirSync(SCREEN_DIR, { recursive: true });
        await page.screenshot({ path: path.join(SCREEN_DIR, "quickstart-workspace.png") });

        // Open first video tutorial detail dialog and close it
        await videoCards.first().click();
        const videoDlg = page.getByRole("dialog").filter({ hasText: "前往官方视频页" }).last();
        await expect(videoDlg).toBeVisible();
        await videoDlg.getByRole("button", { name: "关闭", exact: true }).click();
        await expect(videoDlg).toBeHidden();

        // Open 7-step onboarding drawer ("更多教程") and verify step navigation
        await quickStart.getByRole("button", { name: /更多教程/ }).click();
        const drawer = page.getByRole("dialog").filter({ hasText: "7 步交互式新手引导" }).last();
        await expect(drawer).toBeVisible();
        for (const stepTitle of [
          "第一步 新建项目",
          "第二步 下载模板",
          "第三步 连接数据",
          "第四步 绑定数据到组件",
          "第五步 修改组件样式",
          "第六步 项目预览",
          "第七步 项目部署",
        ]) {
          await expect(drawer.getByRole("button", { name: new RegExp(stepTitle) }).first()).toBeVisible();
        }
        await expect(drawer.getByText("文档 ID: yof7k09laetrbcgf")).toBeVisible();
        await drawer.getByRole("button", { name: "下一步", exact: true }).click();
        await expect(drawer.getByText("文档 ID: bssqfz")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(drawer).toBeHidden();

        // Open 下载客户端 modal from left sidebar
        await page.getByRole("button", { name: /下载客户端/ }).click();
        const clientDlg = page.getByRole("dialog").filter({ hasText: /下载客户端 \/ 山海鲸查看器/ }).last();
        await expect(clientDlg).toBeVisible();
        await expect(clientDlg.getByText("桌面端编辑器 / 查看器")).toBeVisible();
        await expect(clientDlg.getByText("无桌面 Linux / Web 部署端")).toBeVisible();
        await clientDlg.getByRole("button", { name: "关闭", exact: true }).click();
        await expect(clientDlg).toBeHidden();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("M1.2: 设置中心 4 tabs + theme/AUTO_SAVE localStorage sync, and 素材广场 industry filter + preview modal", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await page.goto(`${env.baseUrl}/`);

        // Navigate to 设置中心
        await page.getByRole("button", { name: /设置中心/ }).click();
        const settingsView = page.locator('section[aria-label="设置中心"]');
        await expect(settingsView).toBeVisible();

        for (const tabLabel of ["基本设置", "发布设置", "拓展模块", "软件版本"]) {
          await expect(settingsView.getByRole("tab", { name: new RegExp(tabLabel) })).toBeVisible();
        }
        fs.mkdirSync(SCREEN_DIR, { recursive: true });
        await page.screenshot({ path: path.join(SCREEN_DIR, "workspace-settings.png") });

        // Theme toggle -> light -> localStorage WORKBENCH_THEME + persists inside /editor/:id
        await settingsView.getByRole("button", { name: /浅色/ }).click();
        await expect
          .poll(() =>
            page.evaluate(() => ({
              attr: document.documentElement.dataset.workbenchTheme,
              ls: window.localStorage.getItem("WORKBENCH_THEME"),
            })),
          )
          .toEqual({ attr: "light", ls: "light" });

        await createAndOpenProject(page, request, "e2e-m1-theme", {
          viaApi: true,
          trackIds: createdIds,
        });
        await expect
          .poll(() => page.evaluate(() => document.documentElement.dataset.workbenchTheme))
          .toBe("light");

        // Return to workspace 设置中心 and toggle back to dark
        await page.goto(`${env.baseUrl}/`);
        await page.getByRole("button", { name: /设置中心/ }).click();
        await expect(settingsView).toBeVisible();
        await settingsView.getByRole("button", { name: /深色/ }).click();
        await expect
          .poll(() =>
            page.evaluate(() => ({
              attr: document.documentElement.dataset.workbenchTheme,
              ls: window.localStorage.getItem("WORKBENCH_THEME"),
            })),
          )
          .toEqual({ attr: "dark", ls: "dark" });

        // Enable AUTO_SAVE and set interval = 12
        const autoSaveSwitch = settingsView.getByRole("switch", { name: "开启自动保存项目" });
        await autoSaveSwitch.click();
        const intervalInput = settingsView.getByLabel("自动保存间隔分钟数");
        await expect(intervalInput).toBeEnabled();
        await intervalInput.fill("12");
        await expect
          .poll(() =>
            page.evaluate(() => {
              const raw = window.localStorage.getItem("AUTO_SAVE");
              return raw ? JSON.parse(raw) : null;
            }),
          )
          .toEqual({ autoSaveProject: true, autoSaveInterval: 12 });

        // Verify remaining 3 tabs render expected sections
        await settingsView.getByRole("tab", { name: /发布设置/ }).click();
        await expect(settingsView.getByText("默认更新同步方式")).toBeVisible();
        await settingsView.getByRole("tab", { name: /拓展模块/ }).click();
        await expect(settingsView.getByText(/Lua/i).first()).toBeVisible();
        await settingsView.getByRole("tab", { name: /软件版本/ }).click();
        await expect(settingsView.getByText(/4\.7\.14/).first()).toBeVisible();

        // Reset defaults so workspace remains clean
        await settingsView.getByRole("button", { name: /恢复默认/ }).click();

        // Navigate to 素材广场 -> category + industry tag filter + preview modal
        await page.getByRole("button", { name: /素材广场/ }).click();
        await expect(page.getByRole("heading", { name: "素材广场" })).toBeVisible();

        const categoryBar = page.locator('fieldset[aria-label="模板主分类"]');
        await categoryBar.getByRole("button", { name: /数字孪生/ }).click();
        const industryBar = page.locator('fieldset[aria-label="行业与特性筛选"]');
        await industryBar.getByRole("button", { name: /工业制造/ }).click();

        const detailBtn = page.getByRole("button", { name: "详情", exact: true }).first();
        await expect(detailBtn).toBeVisible();
        await detailBtn.click();

        const detailDlg = page.getByRole("dialog").filter({ hasText: "一键套用模板" }).last();
        await expect(detailDlg).toBeVisible();
        await expect(detailDlg.getByText(/分辨率：/)).toBeVisible();
        await detailDlg.getByRole("button", { name: "关闭", exact: true }).click();
        await expect(detailDlg).toBeHidden();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("M1.3: 新建项目 custom board size (3840×2160) verified in editor and persisted across reload", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await page.goto(`${env.baseUrl}/`);

        await page.getByRole("button", { name: "新建项目" }).first().click();
        const createDlg = page.getByRole("dialog", { name: /创建新的项目|新建项目/ });
        await expect(createDlg).toBeVisible();

        // Expand collapsible board size section and select 3840×2160 preset
        const sizeToggle = createDlg.getByRole("button", { name: /看板尺寸：/ });
        await expect(sizeToggle).toBeVisible();
        if ((await sizeToggle.getAttribute("aria-expanded")) === "false") {
          await sizeToggle.click();
        }
        const sizeCombo = createDlg.locator("#new-project-board-size");
        await sizeCombo.click();
        await page.getByRole("option", { name: /3840×2160/ }).click();
        await expect(sizeToggle).toContainText(/3840\s*×\s*2160/);
        await expect(sizeCombo).toContainText(/3840\s*×\s*2160/);

        const projectName = `e2e-m1-4k-${Date.now().toString(36)}`;
        await createDlg.locator("#new-project-name").fill(projectName);

        const [createRes] = await Promise.all([
          page.waitForResponse(
            (res) => /\/api\/projects$/.test(res.url()) && res.request().method() === "POST",
            { timeout: 15_000 },
          ),
          createDlg.getByRole("button", { name: /创建项目/ }).click(),
        ]);
        expect(createRes.status()).toBe(201);

        // Track project id immediately from POST response before navigating to /editor/
        const decodedCreate = decodeProjectEnvelopeFb(await createRes.body());
        const createdId = decodedCreate.projectDetail?.meta.id ?? "";
        expect(createdId).toBeTruthy();
        createdIds.push(createdId);

        // Creates and navigates directly into editor without secondary prompt modal
        await page.waitForURL(/\/editor\/([^/?#]+)/, { timeout: 20_000 });
        const match = page.url().match(/\/editor\/([^/?#]+)/);
        const projectId = decodeURIComponent(match?.[1] ?? "");
        expect(projectId).toBe(createdId);

        await waitForCanvasReady(page);
        const panel = getRightPanel(page);
        await expect(panel.getByLabel("子看板宽度")).toHaveValue("3840");
        await expect(panel.getByLabel("子看板高度")).toHaveValue("2160");

        const detailBefore = await getProjectViaApi(request, projectId);
        expect(detailBefore.meta.name).toBe(projectName);
        expect(detailBefore.dtpj?.boards?.length).toBeGreaterThanOrEqual(1);
        expect(detailBefore.dtpjSnapshot?.byteLength ?? 0).toBeGreaterThan(0);

        await page.reload();
        await waitForCanvasReady(page);
        await expect(getRightPanel(page).getByLabel("子看板宽度")).toHaveValue("3840");
        await expect(getRightPanel(page).getByLabel("子看板高度")).toHaveValue("2160");

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // ===========================================================================
  // M2: 连接数据全链路实测 (R3)
  // ===========================================================================
  test.describe("M2: 连接数据全链路实测 (R3)", () => {
    test("M2.1: Real Docker MySQL (3307), real SQLite .db upload, and right-click 修改字段类型 persistence", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        const dbFile = dataFixtures.createSqliteDbFixture(undefined, "m2_sqlite_parity.db");
        const project = await createAndOpenProject(page, request, "e2e-m2-mysql-sqlite", {
          viaApi: true,
          trackIds: createdIds,
        });

        // 1) Real Docker MySQL (3307)
        const dialog = await openDataModal(page, "add");
        await selectConnectorCard(dialog, /Mysql数据库/);
        const mysqlDlg = getSubDialog(page, /连接Mysql/);
        await fillFieldByLabel(mysqlDlg, /连接名称/, "实测MySQL3307");
        await fillFieldByLabel(mysqlDlg, /主机号/, MYSQL_HOST);
        await fillFieldByLabel(mysqlDlg, /端口号/, MYSQL_PORT);
        await fillFieldByLabel(mysqlDlg, /用户名/, MYSQL_USER);
        await fillFieldByLabel(mysqlDlg, /密码/, MYSQL_PASS);
        await mysqlDlg.getByRole("button", { name: "连接", exact: true }).first().click();
        await selectDropdownByLabel(page, mysqlDlg, /数据库/, env.fixtureDbName);
        await expect(mysqlDlg.getByText("sales_records").first()).toBeVisible({ timeout: 15_000 });
        await mysqlDlg.getByText("sales_records").first().click();
        await mysqlDlg.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(mysqlDlg).toBeHidden();

        // 2) Real SQLite .db upload
        await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
        await selectConnectorCard(dialog, /SQLite数据库/);
        const sqliteDlg = getSubDialog(page, /连接sqlite/i);
        await fillFieldByLabel(sqliteDlg, /连接名称/, "实测SQLite文件");
        await sqliteDlg.locator('input[type="file"]').first().setInputFiles(dbFile.filePath);
        await sqliteDlg.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(sqliteDlg).toBeHidden();

        await getConnectionTreeItem(dialog, "实测SQLite文件").click();
        await getTableTreeItem(dialog, /sensors/).click();
        await expect(dialog.getByText("A区机房").first()).toBeVisible();

        // 3) Right-click column header 修改字段类型 on MySQL sales_records (amount -> 字符串)
        await getConnectionTreeItem(dialog, "实测MySQL3307").click();
        await getTableTreeItem(dialog, /sales_records/).click();
        await expect(dialog.getByText("华东").first()).toBeVisible();

        const amountHeader = dialog.getByRole("columnheader", { name: "amount", exact: true }).first();
        await expect(amountHeader).toBeVisible();
        await amountHeader.click({ button: "right" });

        const typeMenu = page.getByRole("menu", { name: /修改字段 amount 数据类型/ });
        await expect(typeMenu).toBeVisible();
        await typeMenu.getByRole("menuitemradio", { name: /字符串/ }).click();
        await expect(typeMenu).toBeHidden();

        await commitMainDataDialog(dialog);
        await saveProjectAndWait(page, project.id);

        // Reload and verify MySQL, SQLite, and column type override persist
        await page.reload();
        await waitForCanvasReady(page);
        const reopened = await openDataModal(page, "edit");
        await expect(getConnectionTreeItem(reopened, "实测SQLite文件")).toBeVisible();
        await getConnectionTreeItem(reopened, "实测MySQL3307").click();
        await getTableTreeItem(reopened, /sales_records/).click();
        await reopened.getByRole("tab", { name: /数据结构/ }).or(reopened.getByText("数据结构", { exact: true })).first().click();
        const amountRow = reopened.locator("tbody tr").filter({ hasText: "amount" }).first();
        await expect(amountRow.locator("select, [role='combobox']").first()).toHaveValue("string");
        await reopened.getByRole("button", { name: /取消|关闭/ }).first().click();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("M2.2: HTTP REST API + JSONPath, WebSocket pull ({:param}), and Webhook -> Redis (6380)", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await resetMockServer(request);
        await createAndOpenProject(page, request, "e2e-m2-api-ws-wh", {
          viaApi: true,
          trackIds: createdIds,
        });

        await setProjectParamsAndConcurrency(page, {
          params: [{ name: "wsA", defaultValue: "42", type: "数字" }],
        });

        // 1) HTTP REST API + JSONPath
        const dialog = await openDataModal(page, "add");
        await selectConnectorCard(dialog, /^API$/);
        const apiDlg = getSubDialog(page, /连接API/);
        await apiDlg
          .getByPlaceholder(/https:\/\/ or http:\/\/|http|URL/i)
          .first()
          .fill(`${env.mockUrl}/api/mock/json/sales`);
        await apiDlg.getByRole("button", { name: /^发送$/ }).first().click();
        await expect(apiDlg.getByText("华东").first()).toBeVisible({ timeout: 15_000 });
        await apiDlg.getByRole("button", { name: "下一步", exact: true }).first().click();
        const jpCheckbox = apiDlg
          .getByRole("checkbox", { name: /使用JSONPath解析/ })
          .or(apiDlg.locator("label").filter({ hasText: /使用JSONPath解析/ }).locator('input[type="checkbox"]'))
          .first();
        await jpCheckbox.check();
        await apiDlg.getByRole("button", { name: /选择JSON节点/ }).first().click();
        const nodeDlg = page.getByRole("dialog", { name: "选择JSON节点" });
        await nodeDlg.getByText("records", { exact: true }).first().click();
        await nodeDlg.getByRole("button", { name: /全选下一层/ }).first().click();
        await nodeDlg.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(nodeDlg).toBeHidden();
        await apiDlg.getByRole("button", { name: "下一步", exact: true }).first().click();
        await expect(apiDlg.getByText("华东").first()).toBeVisible();
        await apiDlg.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(apiDlg).toBeHidden();

        // 2) WebSocket Pull with {:wsA}
        await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
        await selectConnectorCard(dialog, /WebSocket/i);
        const wsDlg = getSubDialog(page, /添加Websocket连接/);
        await fillFieldByLabel(wsDlg, /连接名称/, "实测WS拉取");
        await selectDropdownByLabel(page, wsDlg, /^协议$/, "Ws");
        await selectDropdownByLabel(page, wsDlg, /^模式$/, "主动拉取数据");
        await fillFieldByLabel(
          wsDlg,
          /url/i,
          env.wsJsonPullUrl ?? env.wsMockUrl.replace("/ws/stream", "/ws/json-pull"),
        );
        await fillFieldByLabel(wsDlg, /事件名/, "metrics");
        await fillFieldByLabel(wsDlg, /事件参数/, "a={:wsA}");
        await wsDlg.getByRole("button", { name: /添加字段/ }).first().click();
        await wsDlg.getByPlaceholder("请输入...").first().fill("key");
        await wsDlg.getByPlaceholder("请输入...").nth(1).fill("key");
        await wsDlg.getByRole("button", { name: /测试连接\/预览/ }).first().click();
        await expect(wsDlg.getByText("pull").first()).toBeVisible({ timeout: 15_000 });
        await wsDlg.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(wsDlg).toBeHidden();

        // 3) Webhook -> Redis (6380)
        await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
        await selectConnectorCard(dialog, /Webhook/i);
        const whDlg = getSubDialog(page, /添加Webhook连接/);
        await fillFieldByLabel(whDlg, /连接名称/, "实测WebhookRedis");
        const webhookUrl = await whDlg.locator("#webhook-url-input").inputValue();
        expect(webhookUrl).toMatch(/\/api\/webhooks\//);
        await whDlg.getByRole("button", { name: /添加字段/ }).first().click();
        await whDlg.getByPlaceholder("请输入...").first().fill("station");
        await whDlg.getByPlaceholder("请输入...").nth(1).fill("station");
        await whDlg.getByRole("button", { name: /^确认$/ }).first().click();
        await expect(whDlg).toBeHidden();
        await commitMainDataDialog(dialog);

        const pushRes = await sendWebhookPayload(request, webhookUrl, {
          table: [{ station: "Redis泵站A", pressure: 0.92 }],
        });
        expect(pushRes.ok()).toBe(true);

        const reopened = await openDataModal(page, "edit");
        const whConnItem = getConnectionTreeItem(reopened, "实测WebhookRedis");
        await whConnItem.click();
        await whConnItem.locator('[role="treeitem"]').filter({ hasText: /table/ }).first().click();
        await expect(reopened.getByText("Redis泵站A").first()).toBeVisible({ timeout: 15_000 });
        await reopened.getByRole("button", { name: /取消|关闭/ }).first().click();

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("M2.3: InfluxDB v2/v3, ClickHouse HTTP, and TDengine HTTP full roundtrips", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();
        await createAndOpenProject(page, request, "e2e-m2-tsdb-olap", {
          viaApi: true,
          trackIds: createdIds,
        });

        // 1) InfluxDB 3 SQL
        const dialog = await openDataModal(page, "add");
        await selectConnectorCard(dialog, /InfluxDB数据库/);
        const inf3 = getSubDialog(page, /连接InfluxDB/);
        await fillFieldByLabel(inf3, /连接名称/, "实测Influx3");
        await fillFieldByLabel(inf3, /主机号/, `${env.mockUrl}/api/mock/influx/v3`);
        await selectDropdownByLabel(page, inf3, /部署/, "Cloud");
        await selectDropdownByLabel(page, inf3, /版本/, "InfluxDB 3");
        await fillFieldByLabel(inf3, /token/i, "e2e-influx-token");
        await inf3.getByRole("button", { name: "连接", exact: true }).first().click();
        await selectDropdownByLabel(page, inf3, /数据库/, "telemetry");
        await inf3.getByText("SQL", { exact: true }).first().click();
        await inf3.getByRole("button", { name: /添加SQL语句/ }).first().click();
        await inf3.locator("textarea").first().fill('SELECT time, sensor, temp FROM "census"');
        await inf3.getByRole("button", { name: /预览/ }).first().click();
        await expect(inf3.getByText("temp-01").first()).toBeVisible({ timeout: 15_000 });
        await inf3.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(inf3).toBeHidden();

        // 2) InfluxDB 2 Flux
        await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
        await selectConnectorCard(dialog, /InfluxDB数据库/);
        const inf2 = getSubDialog(page, /连接InfluxDB/);
        await fillFieldByLabel(inf2, /连接名称/, "实测Influx2");
        await fillFieldByLabel(inf2, /主机号/, `${env.mockUrl}/api/mock/influx/v2`);
        await selectDropdownByLabel(page, inf2, /部署/, "OSS");
        await selectDropdownByLabel(page, inf2, /版本/, "InfluxDB 2");
        await fillFieldByLabel(inf2, /组织名/, "digitaltwin-org");
        await fillFieldByLabel(inf2, /token/i, "e2e-influx-token");
        await inf2.getByRole("button", { name: "连接", exact: true }).first().click();
        await selectDropdownByLabel(page, inf2, /数据库/, "iot_metrics");
        await inf2.getByText("SQL", { exact: true }).first().click();
        await inf2.getByRole("button", { name: /添加SQL语句/ }).first().click();
        await inf2.locator("textarea").first().fill('from(bucket: "iot_metrics") |> range(start: -1h)');
        await inf2.getByRole("button", { name: /预览/ }).first().click();
        await expect(inf2.getByText("temp-01").first()).toBeVisible({ timeout: 15_000 });
        await inf2.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(inf2).toBeHidden();

        // 3) ClickHouse HTTP
        await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
        await selectConnectorCard(dialog, /ClickHouse数据库/);
        const chDlg = getSubDialog(page, /连接ClickHouse/);
        await fillFieldByLabel(chDlg, /连接名称/, "实测ClickHouse");
        await chDlg.locator("#db-endpoint").fill(`${env.mockUrl}/api/mock/clickhouse`);
        await chDlg.getByRole("button", { name: "连接", exact: true }).first().click();
        await selectDropdownByLabel(page, chDlg, /数据库/, "default");
        await expect(chDlg.getByText("events").first()).toBeVisible({ timeout: 15_000 });
        await chDlg.getByText("events").first().click();
        await chDlg.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(chDlg).toBeHidden();
        await getConnectionTreeItem(dialog, "实测ClickHouse").click();
        await getTableTreeItem(dialog, /events/).click();
        await expect(dialog.getByText("华东").first()).toBeVisible({ timeout: 15_000 });

        // 4) TDengine HTTP
        await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
        await selectConnectorCard(dialog, /TDengine数据库/);
        const tdDlg = getSubDialog(page, /连接TDengine/);
        await fillFieldByLabel(tdDlg, /连接名称/, "实测TDengine");
        await tdDlg.locator("#db-endpoint").fill(`${env.mockUrl}/api/mock/tdengine/rest/sql`);
        await tdDlg.locator("#db-token").fill("e2e-taosd-token");
        await tdDlg.getByRole("button", { name: "连接", exact: true }).first().click();
        await selectDropdownByLabel(page, tdDlg, /数据库/, "power");
        await expect(tdDlg.getByText("meters").first()).toBeVisible({ timeout: 15_000 });
        await tdDlg.getByText("meters").first().click();
        await tdDlg.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(tdDlg).toBeHidden();
        await getConnectionTreeItem(dialog, "实测TDengine").click();
        await getTableTreeItem(dialog, /meters/).click();
        await expect(dialog.getByText("meter-01").first()).toBeVisible({ timeout: 15_000 });

        await commitMainDataDialog(dialog);
        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("M2.4: PG/MSSQL/Mongo happy-path wire mocks + DataConditionsModal + {:param} + save/reload persistence", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      const pgMock = await startPostgresMockServer({ rejectAuth: false });
      const mssqlMock = await startMssqlMockServer({ rejectLogin: false });
      const mongoMock = await startMongoMockServer({ rejectAuth: false });
      try {
        const project = await createAndOpenProject(page, request, "e2e-m2-wire-cond", {
          viaApi: true,
          trackIds: createdIds,
        });

        await setProjectParamsAndConcurrency(page, {
          params: [{ name: "alarmLimit", defaultValue: "25", type: "数字" }],
        });

        const dialog = await openDataModal(page, "add");

        // 1) PostgreSQL happy-path wire mock
        await selectConnectorCard(dialog, /Pgsql数据库/);
        const pgDlg = getSubDialog(page, /连接Pgsql/);
        await fillFieldByLabel(pgDlg, /连接名称/, "实测PG线协议");
        await fillFieldByLabel(pgDlg, /主机号/, pgMock.host);
        await fillFieldByLabel(pgDlg, /端口号/, String(pgMock.port));
        await fillFieldByLabel(pgDlg, /密码/, "pgpass");
        await pgDlg.getByRole("button", { name: "连接", exact: true }).first().click();
        await selectDropdownByLabel(page, pgDlg, /数据库/, "e2e_mock_db");
        await expect(pgDlg.getByText("sensors").first()).toBeVisible({ timeout: 15_000 });
        await pgDlg.getByText("sensors").first().click();
        await pgDlg.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(pgDlg).toBeHidden();
        const pgConn = getConnectionTreeItem(dialog, "实测PG线协议");
        await pgConn.click();
        await pgConn.locator('[role="treeitem"]').filter({ hasText: /sensors/ }).first().click();
        await expect(dialog.getByText("pg-sensor-01").first()).toBeVisible({ timeout: 15_000 });

        // 2) MSSQL happy-path TDS wire mock
        await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
        await selectConnectorCard(dialog, /SQL Server数据库/);
        const mssqlDlg = getSubDialog(page, /连接SQL Server/);
        await fillFieldByLabel(mssqlDlg, /连接名称/, "实测MSSQL线协议");
        await fillFieldByLabel(mssqlDlg, /主机号/, mssqlMock.host);
        await fillFieldByLabel(mssqlDlg, /端口号/, String(mssqlMock.port));
        await fillFieldByLabel(mssqlDlg, /密码/, "Pass123!");
        await mssqlDlg.getByRole("button", { name: "连接", exact: true }).first().click();
        await selectDropdownByLabel(page, mssqlDlg, /数据库/, "e2e_mock_db");
        await expect(mssqlDlg.getByText("sensors").first()).toBeVisible({ timeout: 15_000 });
        await mssqlDlg.getByText("sensors").first().click();
        await mssqlDlg.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(mssqlDlg).toBeHidden();
        const mssqlConn = getConnectionTreeItem(dialog, "实测MSSQL线协议");
        await mssqlConn.click();
        await mssqlConn.locator('[role="treeitem"]').filter({ hasText: /sensors/ }).first().click();
        await expect(dialog.getByText("mssql-sensor-01").first()).toBeVisible({ timeout: 15_000 });

        // 3) MongoDB happy-path OP_MSG wire mock (no auth credentials)
        await dialog.getByRole("button", { name: /添加新数据/ }).first().click();
        await selectConnectorCard(dialog, /MongoDB数据库/);
        const mongoDlg = getSubDialog(page, /连接MongoDB/);
        await fillFieldByLabel(mongoDlg, /连接名称/, "实测Mongo线协议");
        await fillFieldByLabel(mongoDlg, /主机号/, mongoMock.host);
        await fillFieldByLabel(mongoDlg, /端口号/, String(mongoMock.port));
        await mongoDlg.getByRole("button", { name: "连接", exact: true }).first().click();
        await selectDropdownByLabel(page, mongoDlg, /数据库/, "e2e_mock_db");
        await expect(mongoDlg.getByText("events").first()).toBeVisible({ timeout: 15_000 });
        await mongoDlg.getByText("events").first().click();
        await mongoDlg.getByRole("button", { name: "确定", exact: true }).first().click();
        await expect(mongoDlg).toBeHidden();
        const mongoConn = getConnectionTreeItem(dialog, "实测Mongo线协议");
        await mongoConn.click();
        await mongoConn.locator('[role="treeitem"]').filter({ hasText: /events/ }).first().click();
        await expect(dialog.getByText("mongo-sensor-01").first()).toBeVisible({ timeout: 15_000 });

        await commitMainDataDialog(dialog);

        // 4) DataConditionsModal + {:param} + save/reload persistence
        const condDlg = await openDataConditionsDialog(page);
        await condDlg.getByRole("button", { name: /添加条件/ }).first().click();
        await condDlg.getByLabel("条件名称").first().fill("高温阈值告警");
        await condDlg.getByRole("button", { name: /保存|确定/ }).first().click();
        await expect(condDlg).toBeHidden();

        await saveProjectAndWait(page, project.id);
        await page.reload();
        await waitForCanvasReady(page);

        const reopenedCond = await openDataConditionsDialog(page);
        await expect(reopenedCond.getByText("高温阈值告警").first()).toBeVisible();
        await reopenedCond.getByRole("button", { name: /取消|关闭/ }).first().click();

        const reopenedSettings = await openProjectSettings(page, "项目参数");
        await expect(reopenedSettings.locator('input[value="alarmLimit"]')).toBeVisible();
        await reopenedSettings.getByRole("button", { name: /取消|关闭/ }).first().click();

        const snapshot = await fetchProjectSnapshot(request, project.id);
        expect(snapshot.dataSources.length).toBeGreaterThanOrEqual(3);
        expect(snapshot.dataConditions.length).toBeGreaterThanOrEqual(1);

        errorGate.assertClean();
      } finally {
        await Promise.all([pgMock.stop(), mssqlMock.stop(), mongoMock.stop()]);
        errorGate.detach();
      }
    });
  });

  // ===========================================================================
  // M3: 项目制作 · 3D 模型库与模板扩充 (R2)
  // ===========================================================================
  test.describe("M3: 项目制作 · 3D模型库 & 模板 (R2)", () => {
    test("M3.1: 47 templates in /api/project-templates & 素材广场, and 969+ 3D model presets with Blender GLB loading", async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        const env = getRuntimeEnv();

        // 1) Verify GET /api/project-templates returns 47 valid DTPJ templates
        const tplRes = await request.get(`${env.baseUrl}/api/project-templates`, {
          headers: { Accept: FLATBUFFERS_CONTENT_TYPE },
        });
        expect(tplRes.status()).toBe(200);
        const decoded = decodeProjectEnvelopeFb(await tplRes.body());
        expect(decoded.kind).toBe("templateCatalog");
        if (decoded.kind !== "templateCatalog" || !decoded.templates) {
          throw new Error("Expected templateCatalog from /api/project-templates");
        }
        const templates = decoded.templates;
        expect(templates.length).toBe(47);
        const byId = new Map(templates.map((t) => [t.id, t]));
        expect(byId.get("starter-onboarding-tutorial")?.dtpj).not.toBeNull();
        expect(
          templates.some((t) => t.name === "风力发电机数字孪生" && t.dtpj !== null),
        ).toBe(true);
        for (const tpl of templates) {
          expect(tpl.dtpjSnapshot.byteLength, `Template ${tpl.id} must have DTPJ bytes`).toBeGreaterThan(
            0,
          );
          expect(tpl.dtpj, `Template ${tpl.id} must decode as valid DTPJ`).not.toBeNull();
        }

        // 2) Verify 素材广场 renders all 47 templates across the 5 categories
        await page.goto(`${env.baseUrl}/`);
        await page.getByRole("button", { name: /素材广场/ }).click();
        await expect(page.getByRole("heading", { name: "素材广场" })).toBeVisible();
        await expect(page.getByText(/47\s*个精选模板与场景套件/)).toBeVisible();

        const categoryBar = page.locator('fieldset[aria-label="模板主分类"]');
        for (const catName of [
          "大屏看板",
          "数字孪生",
          "物理和仿真",
          "GIS和地图",
          "BI报表看板",
        ]) {
          await categoryBar.getByRole("button", { name: new RegExp(catName) }).click();
          await expect(page.locator("#plaza-section")).toBeVisible();
          expect(await page.getByRole("button", { name: "使用模板" }).count()).toBeGreaterThan(0);
        }
        await categoryBar.getByRole("button", { name: /数字孪生/ }).click();
        await expect(page.getByText("风力发电机数字孪生").first()).toBeVisible();

        // 3) Verify 3D editor 模型 library count >= 969, 25 subcategories, and live GLB placement
        await create3DProject(page, request, "blank-3d", "e2e-m3-modellib", {
          trackIds: createdIds,
        });
        await enterTwin3DEditMode(page);
        const popup = await selectTwin3DCategory(page, "模型");

        const modelCatBtn = popup
          .locator('nav[aria-label="组件库分类"] button')
          .filter({ hasText: /^模型/ })
          .first();
        await expect(modelCatBtn).toBeVisible();
        const modelCountText = (await modelCatBtn.innerText()).trim();
        const countMatch = modelCountText.match(/(\d+)\s*$/);
        const uiModelCount = Number(countMatch?.[1] ?? 0);
        expect(uiModelCount).toBeGreaterThanOrEqual(969);

        const subBtns = popup.locator('nav[aria-label="3D二级分类"] button');
        await expect(subBtns).toHaveCount(25);

        // Select 建筑物 and double-click a Blender-generated GLB model
        await subBtns.filter({ hasText: /^建筑物$/ }).first().click();
        const moldCards = popup.locator("button.mold");
        await expect(moldCards.first()).toBeVisible({ timeout: 15_000 });
        expect(await moldCards.count()).toBeGreaterThanOrEqual(100);

        const tree3d = page.locator('div[role="tree"][aria-label="3D模型图层"]');
        const beforeItems = await tree3d.locator('[role="treeitem"]').count();
        await moldCards.first().dblclick();
        await expect
          .poll(async () => tree3d.locator('[role="treeitem"]').count(), { timeout: 15_000 })
          .toBeGreaterThan(beforeItems);
        await waitForAnimationFrames(page, 4);
        await assertCanvasNonBlank(page);

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });

  // ===========================================================================
  // M4: 项目制作 · 编辑器全功能闭环 (R1)
  // ===========================================================================
  test.describe("M4: 项目制作 · 编辑器交互/拓扑171/渲染闭环 (R1)", () => {
    test("M4.1: 拓扑 171 items, double-click + drag creation, modal cancel/confirm, canvas interactions, Undo/Redo, cross-board paste, save/reload & publish", async ({
      page,
      request,
      context,
    }) => {
      test.setTimeout(120_000);
      const errorGate = attachErrorGate(page);
      try {
        const project = await createAndOpenProject(page, request, "e2e-m4-editor", {
          viaApi: true,
          trackIds: createdIds,
        });

        // 1) Modal cancel & confirm (ProjectSettingsModal & DataSourceModal)
        const settingsCancelDlg = await openProjectSettings(page, "项目参数");
        await settingsCancelDlg.getByRole("button", { name: /^取消$/ }).first().click();
        await expect(settingsCancelDlg).toBeHidden();

        const settingsSaveDlg = await openProjectSettings(page, "其他设置");
        await settingsSaveDlg.getByRole("button", { name: /保存设置|确定/ }).first().click();
        await expect(settingsSaveDlg).toBeHidden();

        const dsCancelDlg = await openDataModal(page, "add");
        await dsCancelDlg.getByRole("button", { name: /^取消$/ }).first().click();
        await expect(dsCancelDlg).toBeHidden();

        // 2) Verify 拓扑 = 171 across 7 families + role filter pills
        await page
          .locator('nav[aria-label="组件分类"]')
          .getByRole("button", { name: "拓扑", exact: true })
          .click();
        const catalogPopup = page.locator('section[aria-label="组件库"]').first();
        await expect(catalogPopup).toBeVisible();

        const topoNavBtn = catalogPopup
          .locator('nav[aria-label="组件库分类"] button')
          .filter({ hasText: /^拓扑/ })
          .first();
        await expect(topoNavBtn).toContainText("171");

        const expectedTopologyCounts: Array<[string, number]> = [
          ["产品研发", 30],
          ["入职培训", 31],
          ["网络安全", 20],
          ["污水厂", 41],
          ["钢铁制造", 18],
          ["散热器", 17],
          ["生产流程图", 14],
        ];
        for (const [family, expectedCount] of expectedTopologyCounts) {
          await catalogPopup.getByRole("button", { name: family, exact: true }).first().click();
          await expect(catalogPopup.locator("button.mold")).toHaveCount(expectedCount);
        }

        // Select 产品研发 and verify role filter pills
        await catalogPopup.getByRole("button", { name: "产品研发", exact: true }).first().click();
        fs.mkdirSync(SCREEN_DIR, { recursive: true });
        await page.screenshot({ path: path.join(SCREEN_DIR, "topology-rail.png") });
        for (const roleTag of ["示例", "节点图形", "大标题", "连接线", "背景", "全部"]) {
          const pill = catalogPopup.getByRole("button", { name: roleTag, exact: true }).first();
          await expect(pill).toBeVisible();
          await pill.click();
        }

        // 3) Double-click creation (topology node) + Drag creation (chart)
        const layerTree = page.locator('div[role="tree"][aria-label="看板图层"]').first();
        await expect(layerTree).toBeVisible();
        const beforeLayerCount = await layerTree.locator('[role="treeitem"]').count();
        const beforeCanvasPng = await captureCanvasPng(page);

        await catalogPopup.getByRole("button", { name: "节点图形", exact: true }).first().click();
        const topoCard = catalogPopup.locator("button.mold").first();
        await expect(topoCard).toBeVisible();
        await topoCard.dblclick();
        await waitForAnimationFrames(page, 3);
        await expect
          .poll(() => layerTree.locator('[role="treeitem"]').count(), { timeout: 10_000 })
          .toBeGreaterThan(beforeLayerCount);

        const afterDblClickPng = await captureCanvasPng(page);
        assertCanvasMutated(beforeCanvasPng, afterDblClickPng, 0.0005);

        // Drag creation of chart onto canvas
        const chartPopup = await openChartCatalog(page);
        await selectChartCategory(page, "折线图");
        const lineCard = chartPopup
          .locator("xpath=.//button[not(ancestor::nav)]")
          .filter({ has: page.locator("span", { hasText: /^基础折线图$/ }) })
          .first();
        await expect(lineCard).toBeVisible();
        const canvas = page.locator("canvas[data-engine]").first();
        const box = await canvas.boundingBox();
        expect(box).not.toBeNull();
        const afterTopoCount = await layerTree.locator('[role="treeitem"]').count();
        await lineCard.dragTo(canvas, {
          targetPosition: {
            x: Math.round(box!.width * 0.78),
            y: Math.round(box!.height * 0.45),
          },
        });
        await waitForAnimationFrames(page, 3);
        await expect
          .poll(() => layerTree.locator('[role="treeitem"]').count(), { timeout: 10_000 })
          .toBeGreaterThan(afterTopoCount);

        // Also confirm addChartByName helper compatibility
        await selectChartCategory(page, "柱状图");
        await addChartByName(page, "基础分组柱状图2");
        await page.keyboard.press("Escape");

        // 4) Drag dropped chart on canvas, then select topology layer, edit 拓扑节点 text, Undo/Redo W & X, and fill/stroke colors
        await page.mouse.move(box!.x + box!.width * 0.78, box!.y + box!.height * 0.45);
        await page.mouse.down();
        await page.mouse.move(box!.x + box!.width * 0.65, box!.y + box!.height * 0.5, {
          steps: 5,
        });
        await page.mouse.up();
        await waitForAnimationFrames(page, 2);

        const topoLayerRow = layerTree.locator('[role="treeitem"]').last();
        await expect(topoLayerRow).toBeVisible();
        await topoLayerRow.click();
        // Ensure topology layer is selected by picking the first non-chart layer row
        const rowCount = await layerTree.locator('[role="treeitem"]').count();
        for (let idx = 0; idx < rowCount; idx += 1) {
          const row = layerTree.locator('[role="treeitem"]').nth(idx);
          await row.click();
          if ((await getRightPanel(page).locator('input[id^="topo-text-"]').count()) > 0) {
            break;
          }
        }

        const panel = getRightPanel(page);
        const topoTextInput = panel.locator('input[id^="topo-text-"]').first();
        await expect(topoTextInput).toBeVisible();
        await topoTextInput.fill("核心网关节点");

        const sizePosBtn = panel.getByRole("button", { name: "大小&位置" }).first();
        await expect(sizePosBtn).toBeVisible();
        await sizePosBtn.scrollIntoViewIfNeeded();
        if ((await sizePosBtn.getAttribute("aria-expanded")) !== "true") {
          await sizePosBtn.click();
        }

        const sizeWInput = panel.getByRole("spinbutton", { name: "组件大小 W" }).first();
        await expect(sizeWInput).toBeVisible();
        const posXInput = panel.getByRole("spinbutton", { name: "组件位置 X" }).first();
        await expect(posXInput).toBeVisible();

        const oldW = await sizeWInput.inputValue();
        const oldX = await posXInput.inputValue();
        const newW = oldW === "260" ? "280" : "260";
        const newX = oldX === "-200" ? "-220" : "-200";
        const opMenu = page.getByRole("menubar").getByRole("menuitem", { name: /^操作/ }).first();

        // 5) Undo / Redo via 操作 menubar for W and X with explicit value assertions
        await sizeWInput.fill(newW);
        await sizeWInput.press("Enter");
        await expect(sizeWInput).toHaveValue(newW);
        await opMenu.click();
        await page.getByRole("menuitem", { name: /撤销\(Z\)/ }).first().click();
        await waitForAnimationFrames(page, 2);
        await expect(sizeWInput).toHaveValue(oldW);
        await opMenu.click();
        await page.getByRole("menuitem", { name: /恢复\(Y\)/ }).first().click();
        await waitForAnimationFrames(page, 2);
        await expect(sizeWInput).toHaveValue(newW);

        await posXInput.fill(newX);
        await posXInput.press("Enter");
        await expect(posXInput).toHaveValue(newX);
        await opMenu.click();
        await page.getByRole("menuitem", { name: /撤销\(Z\)/ }).first().click();
        await waitForAnimationFrames(page, 2);
        await expect(posXInput).toHaveValue(oldX);
        await opMenu.click();
        await page.getByRole("menuitem", { name: /恢复\(Y\)/ }).first().click();
        await waitForAnimationFrames(page, 2);
        await expect(posXInput).toHaveValue(newX);

        await setFieldColor(panel, /填充颜色/, "#ff5500");
        await setFieldColor(panel, /描边颜色/, "#00ff88");
        await waitForAnimationFrames(page, 2);

        // 6) Cross-board copy & paste
        await layerTree.locator('[role="treeitem"]').filter({ hasText: "核心网关节点" }).first().click();
        await opMenu.click();
        await page.getByRole("menuitem", { name: /复制\(C\)/ }).first().click();

        await page.getByRole("button", { name: "新建子看板" }).first().click();
        await waitForAnimationFrames(page, 2);
        await opMenu.click();
        await page.getByRole("menuitem", { name: /粘贴\(V\)/ }).first().click();
        await waitForAnimationFrames(page, 3);
        await expect(
          layerTree.locator('[role="treeitem"]').filter({ hasText: "核心网关节点" }).first(),
        ).toBeVisible({ timeout: 10_000 });

        // 7) Save + reload persistence (including 拓扑节点 stroke color)
        await saveProjectAndWait(page, project.id);
        await page.reload();
        await waitForCanvasReady(page);
        const reloadedTopoRow = layerTree
          .locator('[role="treeitem"]')
          .filter({ hasText: "核心网关节点" })
          .first();
        await expect(reloadedTopoRow).toBeVisible({ timeout: 15_000 });
        await reloadedTopoRow.click();
        await expect(getRightPanel(page).locator('input[id^="topo-text-"]').first()).toHaveValue(
          "核心网关节点",
        );
        const reloadedStrokeSwatch = getRightPanel(page)
          .locator('button[id^="topo-stroke-"] span')
          .first();
        await expect(reloadedStrokeSwatch).toBeVisible();
        await expect
          .poll(() => reloadedStrokeSwatch.evaluate((el) => getComputedStyle(el).backgroundColor))
          .toBe("rgb(0, 255, 136)");

        // 8) Preview + Publish live verification
        await page.getByRole("button", { name: /预览/ }).first().click();
        await waitForAnimationFrames(page, 2);
        const exitPreviewBtn = page.getByRole("button", { name: /退出预览|返回编辑/ }).first();
        await expect(exitPreviewBtn).toBeVisible();
        await exitPreviewBtn.click();
        await expect(exitPreviewBtn).toBeHidden();

        const pub = await publishCurrentProject(page);
        const opened = await openPublishedAndWaitReady(context, pub.publishPath);
        try {
          await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
          opened.errorGate?.assertClean();
        } finally {
          await opened.errorGate?.detach();
          await opened.page.close();
        }

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test("M4.2: WebGPU & SwiftShader WebGL2 zero console/page errors + screenshot capture (/tmp/pw-digitaltwin-screens)", async ({
      page,
      request,
      context,
    }) => {
      test.setTimeout(120_000);
      const errorGate = attachErrorGate(page);
      try {
        await create3DProject(page, request, "blank-3d", "e2e-m4-render", {
          trackIds: createdIds,
        });

        await enterTwin3DEditMode(page);
        const modelPopup = await selectTwin3DCategory(page, "模型");
        await modelPopup
          .locator('nav[aria-label="3D二级分类"] button')
          .filter({ hasText: /^建筑物$/ })
          .first()
          .click();
        await modelPopup.locator("button.mold").first().dblclick();
        await waitForAnimationFrames(page, 4);

        await exitTwin3DEditMode(page);
        await page
          .locator('nav[aria-label="组件分类"]')
          .getByRole("button", { name: "拓扑", exact: true })
          .click();
        const topoPopup = page.locator('section[aria-label="组件库"]').first();
        await topoPopup.getByRole("button", { name: "产品研发", exact: true }).first().click();
        await topoPopup.getByRole("button", { name: "示例", exact: true }).first().click();
        await topoPopup.locator("button.mold").first().dblclick();
        await waitForAnimationFrames(page, 4);
        await page.keyboard.press("Escape");

        const canvas = await waitForCanvasReady(page);
        const engine = (await canvas.getAttribute("data-engine")) ?? "unknown";
        expect(["webgpu", "webgl2"]).toContain(engine);
        await assertCanvasNonBlank(page);

        fs.mkdirSync(SCREEN_DIR, { recursive: true });
        await page.screenshot({
          path: path.join(SCREEN_DIR, `editor-${engine}.png`),
          fullPage: false,
        });

        const pub = await publishCurrentProject(page);
        const opened = await openPublishedAndWaitReady(context, pub.publishPath);
        try {
          await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
          await opened.page.screenshot({
            path: path.join(SCREEN_DIR, `published-${engine}.png`),
            fullPage: false,
          });
          opened.errorGate?.assertClean();
        } finally {
          await opened.errorGate?.detach();
          await opened.page.close();
        }

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  });
});
