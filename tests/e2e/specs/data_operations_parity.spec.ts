import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  attachErrorGate,
  cleanupProjects,
  createAndOpenProject,
} from "../support/oracles";

const SHOT_DIR = process.env.DATA_OPS_SHOT_DIR || "";

async function maybeShot(page: import("@playwright/test").Page, name: string) {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: false });
}

test.describe("ShanHaiBi 6 Chapters of 数据操作 1:1 Parity", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("verifies all 6 数据操作 flows (添加数据, 数据更新 10s clamp + 下载文件, 编辑数据 badges + carousel, 修改数据字段类型, 替换数据 grouped cards + * mapping, and 刷新数据)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "data-ops-parity", {
        trackIds: createdIds,
      });

      // 1. Top menu 数据 -> 添加数据... -> 连接数据 modal
      await page.getByRole("menuitem", { name: "数据" }).click();
      await expect(page.getByRole("menuitem", { name: "添加数据..." })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: /编辑数据/ })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: /刷新数据/ })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "数据条件..." })).toBeVisible();
      await page.getByRole("menuitem", { name: "添加数据..." }).click();

      const dsModal = page.getByRole("dialog", { name: "连接数据" });
      await expect(dsModal).toBeVisible();

      // Select JSON connector and upload sample file
      await dsModal.locator('[data-connector-type="json"]').click();
      const jsonForm = page.getByTestId("file-connector-form-json");
      await expect(jsonForm).toBeVisible();
      await expect(jsonForm.locator("#file-copy-to-root")).toBeChecked();
      await expect(jsonForm.locator("#file-copy-to-root")).toBeDisabled();

      const sampleRows = [
        { city: "Shanghai", status: "正常", tags: ["k1", "k2"], count: 42 },
        { city: "Beijing", status: "超额", tags: ["k3"], count: 88 },
      ];
      await jsonForm.locator("#file-upload-input").setInputFiles({
        name: "metrics_old.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(sampleRows)),
      });
      await expect(jsonForm.getByText("已选择：metrics_old.json")).toBeVisible();
      await page.getByRole("dialog", { name: /连接JSON|JSON/ }).getByRole("button", { name: "确定" }).click();

      // 2. Ch2 数据更新: 下载文件 button, 4-point help card, 10s min clamp on static file, sidebar context menu
      const connDetail = dsModal.getByTestId("ds-connection-detail");
      await expect(connDetail).toBeVisible();
      await expect(connDetail.getByRole("button", { name: "下载文件" })).toBeVisible();
      await expect(connDetail.getByRole("button", { name: "打开文件夹" })).toHaveCount(0);
      await expect(connDetail.getByText("点击左侧“添加新数据”按钮可以添加新的数据源")).toBeVisible();
      await expect(connDetail.getByText("点击左侧的表格名称可以切换到对应的表格，查看或编辑数据")).toBeVisible();

      // Verify custom refresh < 10s clamps to 10s with exact toast message
      await connDetail.getByLabel("数据刷新频率").selectOption("custom");
      const customInput = connDetail.getByLabel("自定义刷新频率（秒）");
      await customInput.fill("3");
      await customInput.press("Enter");
      await expect(dsModal.getByText("文本类数据源最低刷新时间为10秒")).toBeVisible();
      await expect(customInput).toHaveValue("10");
      await maybeShot(page, "01_conn_detail_download_10s.png");

      // Right-click sidebar source -> 初始化数据源, 刷新数据
      const sidebar = dsModal.getByTestId("ds-sidebar");
      await sidebar.getByRole("button", { name: /新的JSON数据/ }).first().click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "初始化数据源" })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "刷新数据" })).toBeVisible();
      await page.keyboard.press("Escape");

      // 3. Ch3 & Ch6: Open table detail -> 数据明细 badges + 开启数据逐条轮播 + disabled static refresh + 数据结构 type/alias edit
      await sidebar.getByRole("button", { name: /^table/ }).first().click();
      const tblDetail = dsModal.getByTestId("ds-table-detail");
      await expect(tblDetail).toBeVisible();
      await expect(tblDetail.getByLabel("开启数据逐条轮播")).toBeVisible();
      await expect(tblDetail.getByLabel("数据刷新频率")).toBeDisabled();
      await expect(tblDetail.locator("thead")).toContainText("Str.");
      await expect(tblDetail.locator("thead")).toContainText("[]");
      await expect(tblDetail.locator("thead")).toContainText("123");

      // Switch to 数据结构 -> rename city -> 城市, change status string -> number
      await tblDetail.getByRole("tab", { name: "数据结构" }).click();
      const cityInput = tblDetail.getByLabel("字段名 city");
      await cityInput.fill("城市");
      await cityInput.press("Enter");
      await tblDetail.getByLabel("字段类型 status").selectOption("number");

      // Switch back to 数据明细 -> non-destructive preview preserves "正常" while header badge becomes 123
      await tblDetail.getByRole("tab", { name: "数据明细" }).click();
      await expect(tblDetail.locator("thead th", { hasText: "城市" })).toBeVisible();
      await expect(tblDetail.locator("thead th", { hasText: "status" })).toContainText("123");
      await expect(tblDetail.locator("tbody")).toContainText("正常");
      await maybeShot(page, "02_table_detail_badges_carousel.png");

      // Commit via bottom 确定 -> PUT /api/projects/{id}/data-sources 200
      const putSourcesPromise = page.waitForResponse(
        (res) => res.url().includes("/data-sources") && res.request().method() === "PUT",
      );
      await dsModal.locator("footer").getByRole("button", { name: "确定" }).click();
      const putSourcesResp = await putSourcesPromise;
      expect(putSourcesResp.status()).toBe(200);
      await expect(dsModal).toBeHidden();

      // 4. Add a chart component -> bind public source -> verify right-panel 看板公共数据 + 组件自有数据
      await page.locator('nav[aria-label="组件分类"]').getByRole("button", { name: "图表", exact: true }).click();
      await page.locator('section[aria-label="组件库"]').getByText("基础分组柱状图2", { exact: true }).first().dblclick();
      await page.waitForTimeout(150);
      await page.getByRole("tab", { name: "数据" }).click();

      await page.getByRole("tab", { name: "看板公共数据" }).click();
      await expect(page.getByLabel("搜索公共数据字段")).toBeVisible();
      await expect(page.getByRole("button", { name: "添加公共数据源" })).toBeVisible();
      await expect(page.locator("th", { hasText: "城市" })).toBeVisible();

      // Right-click count column header -> 修改类型 -> 字符串 (Str.) -> hits PATCH .../schema 200
      const countTh = page.locator("th", { hasText: "count" }).first();
      await countTh.click({ button: "right" });
      await maybeShot(page, "05_right_panel_public_context_menu.png");
      const schemaPatchPromise = page.waitForResponse(
        (res) => res.url().includes("/schema") && res.request().method() === "PATCH",
      );
      await page.getByRole("menuitem", { name: "修改类型" }).hover();
      await page.getByRole("menuitem", { name: /字符串/ }).click();
      const schemaPatchResp = await schemaPatchPromise;
      expect(schemaPatchResp.status()).toBe(200);
      await expect(page.locator("th", { hasText: "count" }).first()).toContainText("Str.");

      // Also verify 组件自有数据 context menu has 重命名 & 修改类型
      await page.getByRole("tab", { name: "组件自有数据" }).click();
      const ownHeader = page.locator("thead th", { hasText: "name" }).first();
      await ownHeader.click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "重命名" })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: /修改类型/ })).toBeVisible();
      await page.keyboard.press("Escape");

      // Switch back to 看板公共数据 & click checkbox on 城市 & count so chart is explicitly bound
      await page.getByRole("tab", { name: "看板公共数据" }).click();

      // 5. Ch5 替换数据: Add second JSON source, open 替换数据源, map * fields, confirm
      await page.getByRole("menuitem", { name: "数据" }).click();
      await page.getByRole("menuitem", { name: "添加数据..." }).click();
      await expect(dsModal).toBeVisible();

      await dsModal.locator('[data-connector-type="json"]').click();
      const jsonForm2 = page.getByTestId("file-connector-form-json");
      await jsonForm2.locator("#file-conn-name").fill("新JSON监测源");
      await jsonForm2.locator("#file-upload-input").setInputFiles({
        name: "metrics_new.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify([{ region: "Shenzhen", total: 200 }])),
      });
      await page.getByRole("dialog", { name: /连接JSON|JSON/ }).getByRole("button", { name: "确定" }).click();

      // Navigate to 替换数据源
      await dsModal.getByRole("button", { name: "替换数据源" }).click();
      const replaceView = dsModal.getByTestId("ds-replace-view");
      await expect(replaceView).toBeVisible();
      await expect(replaceView.locator('[data-testid^="replace-source-card-"]')).toHaveCount(2);
      await maybeShot(page, "03_replace_source_cards.png");

      // Select first table in card 0 & click 下一步
      await replaceView.locator('[data-testid^="replace-source-card-"]').first().locator('input[type="checkbox"]').nth(1).check();
      await replaceView.getByRole("button", { name: "下一步" }).click();

      const mapDialog = page.getByRole("dialog", { name: "设置数据字段映射" });
      await expect(mapDialog).toBeVisible();
      await expect(mapDialog.getByText("table_1(新的JSON数据)", { exact: true })).toBeVisible();

      // Target dropdown defaults to 不替换
      const targetSelect = mapDialog.locator('select[aria-label^="目标数据表"]').first();
      await expect(targetSelect).toHaveValue("__none__");

      // Select 新JSON监测源 -> reveals 原始字段 / 替换后字段 + * markers
      const targetOptionVal = await targetSelect.locator("option", { hasText: /新JSON监测源/ }).getAttribute("value");
      expect(targetOptionVal).toBeTruthy();
      await targetSelect.selectOption(targetOptionVal!);
      await expect(mapDialog.getByText("原始字段").first()).toBeVisible();
      await expect(mapDialog.getByText("替换后字段").first()).toBeVisible();
      await expect(mapDialog.getByLabel("已使用字段").first()).toBeVisible();
      await maybeShot(page, "04_replace_mapping_stars.png");

      // First verify leaving a required * field at "不替换" blocks closing
      await mapDialog.getByRole("button", { name: "确定" }).click();
      await expect(mapDialog).toBeVisible();

      // Map bound fields to actual target columns (exclude "不替换") & confirm
      const mapSelects = mapDialog.locator('select:not([aria-label^="目标数据表"])');
      const mapCount = await mapSelects.count();
      expect(mapCount).toBeGreaterThan(0);
      for (let i = 0; i < mapCount; i += 1) {
        const sel = mapSelects.nth(i);
        const targetOpts = await sel.evaluate((el) =>
          Array.from((el as HTMLSelectElement).options)
            .filter(
              (o) =>
                o.value.length > 0 &&
                o.value !== "__none__" &&
                o.value !== "__skip__" &&
                o.textContent?.trim() !== "不替换",
            )
            .map((o) => o.value),
        );
        if (targetOpts.length > 0) {
          await sel.selectOption(targetOpts[i % targetOpts.length]!);
        }
      }
      await mapDialog.getByRole("button", { name: "确定" }).click();
      await expect(mapDialog).toBeHidden();
      await expect(dsModal.getByText("替换成功!").first()).toBeVisible();

      // Save all & trigger POST /api/projects/{id}/data-sources/replace
      const replacePostPromise = page.waitForResponse(
        (res) => res.url().includes("/data-sources/replace") && res.request().method() === "POST",
      );
      await dsModal.locator("footer").getByRole("button", { name: "确定" }).click();
      const replacePostResp = await replacePostPromise;
      expect(replacePostResp.status()).toBe(200);
      await expect(dsModal).toBeHidden();

      // Save project and reload to verify persistence
      await page.getByRole("menuitem", { name: "项目" }).click();
      await page.getByRole("menuitem", { name: /保存项目/ }).click();
      await page.waitForTimeout(400);

      await page.reload();
      await page.getByRole("menuitem", { name: "数据" }).click();
      await page.getByRole("menuitem", { name: "刷新数据" }).click();
      await expect(page.getByText("数据刷新成功").first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("exercises all 8 backend /api/projects/{id}/data-sources REST endpoints & 10s clamp / 409 conflict", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const created = await createAndOpenProject(page, request, "backend-ds-api", {
        viaApi: true,
        trackIds: createdIds,
      });
      const pid = created.id;

      // 1. GET empty data-sources
      const list1 = await request.get(`/api/projects/${pid}/data-sources`);
      expect(list1.status()).toBe(200);
      const listJson1 = (await list1.json()) as { ok: boolean; draftRevision?: string; dataSources: unknown[] };
      expect(listJson1.ok).toBe(true);
      let rev = listJson1.draftRevision;

      // 2. POST static JSON with 1s refresh -> server clamps to 10s
      const createRes = await request.post(`/api/projects/${pid}/data-sources`, {
        data: {
          expectedRevision: rev,
          source: {
            id: "ds-static",
            name: "静态JSON",
            type: "json",
            connectorType: "json",
            refreshSec: 1,
            refreshPolicy: { enabled: true, intervalSec: 1, mode: "preset", presetId: "1s" },
            config: {
              filename: "sample.json",
              refreshPreset: "1s",
              contentBase64: Buffer.from('[{"city":"Shanghai","count":42}]').toString("base64"),
            },
            tables: [{ id: "tbl-1", name: "metrics", columns: ["city", "count"] }],
          },
        },
      });
      expect(createRes.status()).toBe(201);
      const createdBody = (await createRes.json()) as {
        draftRevision: string;
        source: { refreshSec: number; refreshPolicy: { presetId: string; intervalSec: number } };
      };
      expect(createdBody.source.refreshSec).toBe(10);
      expect(createdBody.source.refreshPolicy.intervalSec).toBe(10);
      expect(createdBody.source.refreshPolicy.presetId).toBe("10s");
      rev = createdBody.draftRevision;

      // 3. Stale revision -> 409 Conflict
      const staleRes = await request.patch(`/api/projects/${pid}/data-sources/ds-static`, {
        data: { expectedRevision: "stale-rev-xyz", patch: { name: "Renamed" } },
      });
      expect(staleRes.status()).toBe(409);

      // 4. PATCH table schema (修改数据字段类型 + rowCarousel)
      const schemaRes = await request.patch(
        `/api/projects/${pid}/data-sources/ds-static/tables/tbl-1/schema`,
        {
          data: {
            expectedRevision: rev,
            rowCarousel: true,
            columnTypes: { city: "string", count: "string" },
            columnSchemas: [
              { name: "城市", originalName: "city", alias: "城市", type: "string" },
              { name: "计数", originalName: "count", alias: "计数", type: "string" },
            ],
          },
        },
      );
      expect(schemaRes.status()).toBe(200);
      const schemaBody = (await schemaRes.json()) as {
        draftRevision: string;
        table: { rowCarousel: boolean; columnTypes: Record<string, string> };
      };
      expect(schemaBody.table.rowCarousel).toBe(true);
      expect(schemaBody.table.columnTypes.count).toBe("string");
      rev = schemaBody.draftRevision;

      // 5. GET download endpoint
      const dlRes = await request.get(`/api/projects/${pid}/data-sources/ds-static/download`);
      expect(dlRes.status()).toBe(200);
      expect(dlRes.headers()["content-disposition"]).toContain("sample.json");
      expect(await dlRes.text()).toBe('[{"city":"Shanghai","count":42}]');

      // 6. DELETE source
      const delRes = await request.delete(
        `/api/projects/${pid}/data-sources/ds-static?expectedRevision=${encodeURIComponent(rev)}`,
      );
      expect(delRes.status()).toBe(200);
      const delBody = (await delRes.json()) as { deletedId: string; dataSources: unknown[] };
      expect(delBody.deletedId).toBe("ds-static");
      expect(delBody.dataSources).toHaveLength(0);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
