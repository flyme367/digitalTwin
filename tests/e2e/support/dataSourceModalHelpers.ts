import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { decodeDataFeedFb } from "./flatbuffersWire";

export function getMainDataSourceDialog(page: Page): Locator {
  return page.getByRole("dialog", { name: "连接数据" }).first();
}

export function getConnectorSubDialog(page: Page, titlePattern: RegExp): Locator {
  return page.getByRole("dialog", { name: titlePattern }).last();
}

export async function openDataMenuAction(page: Page, itemPattern: RegExp | string): Promise<void> {
  const menubarItem = page
    .getByRole("menubar")
    .getByRole("menuitem", { name: /^数据/ })
    .or(page.locator("header").getByText("数据", { exact: true }))
    .first();
  await expect(menubarItem).toBeVisible();
  await menubarItem.click();

  const item = page.getByRole("menuitem", { name: itemPattern }).first();
  await expect(item).toBeVisible();
  await item.click();
}

export async function openAddDataSourceDialog(page: Page): Promise<Locator> {
  await openDataMenuAction(page, /添加数据/);
  const mainDialog = getMainDataSourceDialog(page);
  await expect(mainDialog).toBeVisible();
  return mainDialog;
}

export async function openEditDataSourceDialog(page: Page): Promise<Locator> {
  await openDataMenuAction(page, /编辑数据/);
  const mainDialog = getMainDataSourceDialog(page);
  await expect(mainDialog).toBeVisible();
  return mainDialog;
}

export async function selectCatalogConnector(mainDialog: Locator, label: string): Promise<void> {
  const catalog = mainDialog.locator('[data-testid="ds-catalog"]').first();
  const root = (await catalog.count()) > 0 ? catalog : mainDialog;
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const card = root
    .locator("button[data-connector-type]")
    .filter({ hasText: new RegExp(`^(?:基\\s*)?${escaped}(?:\\s*基)?$`) })
    .first();
  await card.scrollIntoViewIfNeeded();
  await expect(card).toBeVisible();
  await card.click();
}

export async function commitMainDataSourceDialog(page: Page): Promise<void> {
  const mainDialog = getMainDataSourceDialog(page);
  const confirmBtn = mainDialog
    .locator("footer")
    .getByRole("button", { name: "确定", exact: true })
    .or(mainDialog.getByRole("button", { name: "确定", exact: true }).last())
    .first();
  await expect(confirmBtn).toBeVisible();
  await confirmBtn.click();
  await expect(mainDialog).toBeHidden();
}

export async function setSourceRefreshInDetail(
  mainDialog: Locator,
  presetLabelOrValue: string,
): Promise<void> {
  const detail = mainDialog.locator('[data-testid="ds-connection-detail"]').first();
  await expect(detail).toBeVisible();
  const refreshSelect = detail.getByLabel("数据刷新频率").first();
  await expect(refreshSelect).toBeVisible();
  const presetValues = new Set(["none", "1d", "3h", "1h", "1m", "10s", "1s", "custom"]);
  if (presetValues.has(presetLabelOrValue)) {
    await refreshSelect.selectOption(presetLabelOrValue);
  } else {
    await refreshSelect.selectOption({ label: presetLabelOrValue });
  }
}

export interface FileConnectorUploadOptions {
  kind: "csv" | "json";
  name?: string;
  /** Optional mock URL to fetch live bytes from (hits mockServer and uploads to FileConnectorForm). */
  sourceUrl?: string;
  /** Optional inline text payload to upload instead of sourceUrl. */
  inlineContent?: string;
  filename?: string;
  expectPreviewText?: string | RegExp;
  openDialog?: boolean;
  commit?: boolean;
}

export async function addFileConnectorSource(
  page: Page,
  request: APIRequestContext,
  opts: FileConnectorUploadOptions,
): Promise<void> {
  let buffer: Buffer;
  let filename = opts.filename ?? (opts.kind === "csv" ? "data.csv" : "data.json");
  const mimeType = opts.kind === "csv" ? "text/csv" : "application/json";

  if (opts.inlineContent !== undefined) {
    buffer = Buffer.from(opts.inlineContent, "utf8");
  } else if (opts.sourceUrl) {
    const res = await request.get(opts.sourceUrl);
    expect(res.status(), `Failed to fetch fixture ${opts.sourceUrl}`).toBe(200);
    const rawBody = await res.body();
    if (opts.kind === "json" && opts.sourceUrl.endsWith(".dt")) {
      const decoded = decodeDataFeedFb(rawBody);
      const bodyValue = decoded.proxyResponse?.bodyValue as
        | { rows?: unknown[] }
        | unknown[]
        | undefined;
      const rows = Array.isArray(bodyValue)
        ? bodyValue
        : Array.isArray(bodyValue?.rows)
          ? bodyValue.rows
          : [];
      buffer = Buffer.from(JSON.stringify(rows, null, 2), "utf8");
      filename = opts.filename ?? "data.json";
    } else {
      buffer = rawBody;
    }
  } else {
    const defaultPayload =
      opts.kind === "csv"
        ? "分类,值1,值2\n甲,120,80\n乙,240,160\n丙,180,210\n"
        : JSON.stringify(
            [
              { name: "示例A", value: 120 },
              { name: "示例B", value: 240 },
            ],
            null,
            2,
          );
    buffer = Buffer.from(defaultPayload, "utf8");
  }

  const mainDialog =
    opts.openDialog === false ? getMainDataSourceDialog(page) : await openAddDataSourceDialog(page);
  await expect(mainDialog).toBeVisible();

  const cardLabel = opts.kind === "csv" ? "CSV" : "JSON";
  await selectCatalogConnector(mainDialog, cardLabel);

  const subDialog = getConnectorSubDialog(page, new RegExp(`连接${cardLabel}`));
  await expect(subDialog).toBeVisible();

  if (opts.name) {
    const nameInput = subDialog.locator("#file-conn-name").first();
    await expect(nameInput).toBeVisible();
    await nameInput.fill(opts.name);
  }

  const fileInput = subDialog.locator('#file-upload-input, input[type="file"]').first();
  await fileInput.setInputFiles({ name: filename, mimeType, buffer });

  if (opts.expectPreviewText) {
    await expect(subDialog.getByText(opts.expectPreviewText).first()).toBeVisible({
      timeout: 15_000,
    });
  } else {
    await expect(subDialog.getByText(`已选择：${filename}`).first()).toBeVisible({
      timeout: 15_000,
    });
  }

  await subDialog.getByRole("button", { name: "确定", exact: true }).first().click();
  await expect(subDialog).toBeHidden();

  if (opts.commit !== false) {
    await commitMainDataSourceDialog(page);
  }
}

export interface ApiConnectorOptions {
  name?: string;
  method?: string;
  url: string;
  headers?: Array<{ key: string; value: string }>;
  variables?: Array<{ name: string; initialValue: string; currentValue?: string }>;
  rawBody?: string;
  preScript?: string;
  postScript?: string;
  expectStep1Text?: string | RegExp;
  /** Skip clicking 发送 and jump straight to Step 3 to commit (e.g. intentionally failing URL tests). */
  skipSendAndCommit?: boolean;
  jsonPath?: {
    rootPath?: string;
    extraTables?: string[];
  };
  expectStep3Text?: string | RegExp;
  refreshPreset?: string;
  openDialog?: boolean;
  commit?: boolean;
}

export async function addApiConnectorSource(page: Page, opts: ApiConnectorOptions): Promise<void> {
  const mainDialog =
    opts.openDialog === false ? getMainDataSourceDialog(page) : await openAddDataSourceDialog(page);
  await expect(mainDialog).toBeVisible();

  await selectCatalogConnector(mainDialog, "API");
  const apiDialog = getConnectorSubDialog(page, /连接API/);
  await expect(apiDialog).toBeVisible();

  if (opts.name) {
    const nameInput = apiDialog.locator("#api-conn-name").first();
    await expect(nameInput).toBeVisible();
    await nameInput.fill(opts.name);
  }

  if (opts.method) {
    const methodSelect = apiDialog.locator("#api-method-select").first();
    await expect(methodSelect).toBeVisible();
    await methodSelect.selectOption(opts.method);
  }

  const urlInput = apiDialog.locator("#api-url-input").first();
  await expect(urlInput).toBeVisible();
  await urlInput.fill(opts.url);

  if (opts.variables && opts.variables.length > 0) {
    await apiDialog.getByRole("tab", { name: "变量", exact: true }).first().click();
    for (let i = 0; i < opts.variables.length; i += 1) {
      const v = opts.variables[i]!;
      await apiDialog.getByLabel(`变量名 ${i + 1}`, { exact: true }).fill(v.name);
      await apiDialog.getByLabel(`初始值 ${i + 1}`, { exact: true }).fill(v.initialValue);
      await apiDialog
        .getByLabel(`当前值 ${i + 1}`, { exact: true })
        .fill(v.currentValue ?? v.initialValue);
    }
  }

  if (opts.headers && opts.headers.length > 0) {
    await apiDialog.getByRole("tab", { name: "请求头", exact: true }).first().click();
    for (let i = 0; i < opts.headers.length; i += 1) {
      const h = opts.headers[i]!;
      await apiDialog.getByLabel(`api-header Key ${i + 1}`, { exact: true }).fill(h.key);
      await apiDialog.getByLabel(`api-header Value ${i + 1}`, { exact: true }).fill(h.value);
    }
  }

  if (opts.rawBody !== undefined) {
    await apiDialog.getByRole("tab", { name: "请求体", exact: true }).first().click();
    await apiDialog.locator('input[type="radio"][name="api-body-mode"]').nth(3).check();
    const rawArea = apiDialog.getByLabel("Raw 请求体内容", { exact: true }).first();
    await expect(rawArea).toBeVisible();
    await rawArea.fill(opts.rawBody);
  }

  if (opts.preScript || opts.postScript) {
    await apiDialog.getByRole("tab", { name: "脚本", exact: true }).first().click();
    if (opts.preScript) {
      await apiDialog.getByRole("button", { name: "Pre-request", exact: true }).first().click();
      const preArea = apiDialog.getByLabel("Pre-request 脚本", { exact: true }).first();
      await expect(preArea).toBeVisible();
      await preArea.fill(opts.preScript);
    }
    if (opts.postScript) {
      await apiDialog.getByRole("button", { name: "Post-response", exact: true }).first().click();
      const postArea = apiDialog.getByLabel("Post-response 脚本", { exact: true }).first();
      await expect(postArea).toBeVisible();
      await postArea.fill(opts.postScript);
    }
  }

  if (opts.skipSendAndCommit) {
    await apiDialog.getByRole("button", { name: /3 步骤三：数据预览/ }).first().click();
    await apiDialog.getByRole("button", { name: "确定", exact: true }).first().click();
    await expect(apiDialog).toBeHidden();
  } else {
    await apiDialog.getByRole("button", { name: "发送", exact: true }).first().click();
    if (opts.expectStep1Text) {
      await expect(apiDialog.getByText(opts.expectStep1Text).first()).toBeVisible({
        timeout: 15_000,
      });
    } else {
      await expect(apiDialog.locator("pre").first()).not.toHaveText("点击「发送」获取接口响应数据", {
        timeout: 15_000,
      });
    }

    await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
    await expect(apiDialog.getByText("使用JSONPath解析").first()).toBeVisible();

    if (opts.jsonPath) {
      const jpCheck = apiDialog.locator("#api-use-jsonpath").first();
      if (!(await jpCheck.isChecked())) {
        await jpCheck.check();
      }
      const jpEditor = apiDialog.locator('[data-testid="api-jsonpath-editor"]').first();
      await expect(jpEditor).toBeVisible();
      if (opts.jsonPath.rootPath) {
        await jpEditor.locator('input[id^="jsonpath-root-"]').first().fill(opts.jsonPath.rootPath);
      }
      if (opts.jsonPath.extraTables && opts.jsonPath.extraTables.length > 0) {
        for (const tblPath of opts.jsonPath.extraTables) {
          await jpEditor.getByRole("button", { name: "添加数据表", exact: true }).first().click();
          await jpEditor.locator('input[id^="jsonpath-root-"]').first().fill(tblPath);
        }
      }
    }

    await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
    await expect(apiDialog.getByText(/打开看板时自动拉取最新数据|数据预览/).first()).toBeVisible();

    if (opts.expectStep3Text) {
      await expect(apiDialog.getByText(opts.expectStep3Text).first()).toBeVisible({
        timeout: 15_000,
      });
    }

    await apiDialog.getByRole("button", { name: "确定", exact: true }).first().click();
    await expect(apiDialog).toBeHidden();
  }

  if (opts.refreshPreset) {
    await setSourceRefreshInDetail(mainDialog, opts.refreshPreset);
  }

  if (opts.commit !== false) {
    await commitMainDataSourceDialog(page);
  }
}

export interface WebSocketConnectorOptions {
  name?: string;
  url: string;
  protocol?: "Ws" | "Socket.io";
  wsMode?: "pull" | "push";
  fields?: Array<{ name: string; type?: "string" | "number" | "boolean"; dataField: string }>;
  expectPreviewText?: string | RegExp;
  openDialog?: boolean;
  commit?: boolean;
}

export async function addWebSocketConnectorSource(
  page: Page,
  opts: WebSocketConnectorOptions,
): Promise<void> {
  const mainDialog =
    opts.openDialog === false ? getMainDataSourceDialog(page) : await openAddDataSourceDialog(page);
  await expect(mainDialog).toBeVisible();

  await selectCatalogConnector(mainDialog, "WebSocket");
  const wsDialog = getConnectorSubDialog(page, /WebSocket/i);
  await expect(wsDialog).toBeVisible();

  if (opts.name) {
    await wsDialog.locator("#stream-conn-name").first().fill(opts.name);
  }

  await wsDialog.locator("#ws-protocol").first().selectOption(opts.protocol ?? "Ws");
  await wsDialog.locator("#ws-mode").first().selectOption(opts.wsMode ?? "push");
  await wsDialog.locator("#ws-url-input").first().fill(opts.url);

  const fields = opts.fields ?? [
    { name: "category", type: "string", dataField: "category" },
    { name: "value", type: "number", dataField: "value" },
  ];
  for (let i = 0; i < fields.length; i += 1) {
    const f = fields[i]!;
    await wsDialog.getByRole("button", { name: "添加字段", exact: true }).first().click();
    await wsDialog.getByLabel(`字段名 ${i + 1}`, { exact: true }).fill(f.name);
    if (f.type) {
      await wsDialog.getByLabel(`字段类型 ${i + 1}`, { exact: true }).selectOption(f.type);
    }
    await wsDialog.getByLabel(`数据字段名 ${i + 1}`, { exact: true }).fill(f.dataField);
  }

  await wsDialog.getByRole("button", { name: "测试连接/预览", exact: true }).first().click();
  if (opts.expectPreviewText) {
    await expect(wsDialog.getByText(opts.expectPreviewText).first()).toBeVisible({
      timeout: 15_000,
    });
  }

  await wsDialog.getByRole("button", { name: "确定", exact: true }).first().click();
  await expect(wsDialog).toBeHidden();

  if (opts.commit !== false) {
    await commitMainDataSourceDialog(page);
  }
}
