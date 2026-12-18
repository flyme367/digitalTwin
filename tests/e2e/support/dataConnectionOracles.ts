import {
  expect,
  type APIRequestContext,
  type APIResponse,
  type Locator,
  type Page,
} from "@playwright/test";
import * as dataFixtures from "./dataFixtures";
import {
  attachErrorGate,
  cleanupProjects,
  createAndOpenProject,
  createProjectViaApi,
  getProjectViaApi,
  getRightPanel,
  getRuntimeEnv,
  patchProjectViaApi,
  waitForAnimationFrames,
  waitForCanvasReady,
  type CreatedProject,
  type ErrorGate,
  type ErrorGateOptions,
  type ProjectDetailResult,
} from "./oracles";
import { readRuntimeEnv, type RuntimeEnv } from "./harness";

export {
  attachErrorGate,
  cleanupProjects,
  createAndOpenProject,
  createProjectViaApi,
  dataFixtures,
  getProjectViaApi,
  getRightPanel,
  getRuntimeEnv,
  patchProjectViaApi,
  readRuntimeEnv,
  waitForAnimationFrames,
  waitForCanvasReady,
  type CreatedProject,
  type ErrorGate,
  type ErrorGateOptions,
  type ProjectDetailResult,
  type RuntimeEnv,
};

export type ProjectParamType = "文本" | "数字" | "布尔" | "JSON";

export interface ProjectParamInput {
  name: string;
  defaultValue: string;
  type?: ProjectParamType;
  description?: string;
}

export interface ProjectSettingsUpdateInput {
  params?: ProjectParamInput[];
  concurrency?: number;
}

export interface ProjectSnapshot {
  meta: ProjectDetailResult["meta"];
  dtpj: ProjectDetailResult["dtpj"];
  dataSources: unknown[];
  dataConditions: unknown[];
  settings: Record<string, unknown> | null;
}

export type WorkbenchShortcutAction =
  | "edit-data"
  | "refresh-data"
  | "settings"
  | "save";

/**
 * Resets all mockServer stateful counters and logs (request log, DTDF tick, JSON tick, webhook collector).
 */
export async function resetMockServer(request: APIRequestContext): Promise<void> {
  const env = getRuntimeEnv();
  await Promise.all([
    request.post(`${env.mockUrl}/api/mock/_requests/reset`),
    request.post(`${env.mockUrl}/api/mock/tick/reset`),
    request.post(`${env.mockUrl}/api/mock/json/tick/reset`),
    request.delete(`${env.mockUrl}/api/mock/webhook/events`),
  ]);
}

async function openTopMenubarItem(page: Page, menuLabel: string): Promise<void> {
  const menubarItem = page
    .getByRole("menubar")
    .getByRole("menuitem", { name: new RegExp(`^${menuLabel}`) })
    .or(page.locator("header, .project-editor-menu").getByText(menuLabel, { exact: true }))
    .first();
  await expect(menubarItem).toBeVisible();
  await menubarItem.click();
}

/**
 * Opens the top menubar `数据` menu.
 */
export async function openDataMenu(page: Page): Promise<void> {
  await openTopMenubarItem(page, "数据");
}

/**
 * Opens the `数据` menu and clicks a specific menu action (e.g. /添加数据|编辑数据|刷新数据|数据条件/).
 */
export async function clickDataMenuItem(
  page: Page,
  itemPattern: RegExp | string,
): Promise<void> {
  await openDataMenu(page);
  const item = page
    .getByRole("menuitem", { name: itemPattern })
    .or(page.locator('[role="menu"], .el-dropdown-menu, .el-popper').getByText(itemPattern))
    .first();
  await expect(item).toBeVisible();
  await item.click();
}

/**
 * Opens the `项目设置` modal via top menubar `项目 -> 项目设置(P)...` and optionally selects a tab.
 */
export async function openProjectSettings(
  page: Page,
  tab?: "访客管理" | "项目参数" | "演示顺序" | "发布与部署" | "其他设置",
): Promise<Locator> {
  await openTopMenubarItem(page, "项目");
  const settingsItem = page
    .getByRole("menuitem", { name: /项目设置/ })
    .or(page.locator('[role="menu"]').getByText(/项目设置/))
    .first();
  await expect(settingsItem).toBeVisible();
  await settingsItem.click();

  const dialog = page
    .getByRole("dialog")
    .filter({ hasText: /项目设置|项目参数/ })
    .first();
  await expect(dialog).toBeVisible();

  if (tab) {
    const navTab = dialog
      .locator('nav[aria-label="项目设置分类"]')
      .getByRole("button", { name: tab })
      .or(dialog.getByRole("tab", { name: tab }))
      .or(dialog.getByRole("button", { name: tab }))
      .first();
    await expect(navTab).toBeVisible();
    await navTab.click();
  }

  return dialog;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Selects an option from a labeled native `<select>` or Radix `[role="combobox"]` inside `container`.
 * Throws if neither control is found or visible.
 */
export async function selectDropdownByLabel(
  page: Page,
  container: Locator,
  labelRegex: RegExp,
  optionName: string | RegExp,
): Promise<void> {
  const byRoleCombo = container.getByRole("combobox", { name: labelRegex });
  const byFieldLabel = container
    .locator('label, [data-slot="field-label"]')
    .filter({ hasText: labelRegex })
    .locator('xpath=following::*[self::select or @role="combobox"][1]');
  const byGenericLabel = container
    .locator("span, p, dt, td")
    .filter({ hasText: labelRegex })
    .locator('xpath=following::*[self::select or @role="combobox"][1]');

  const primaryControl = byRoleCombo.or(byFieldLabel).first();
  if ((await primaryControl.count()) === 0) {
    await primaryControl
      .waitFor({ state: "visible", timeout: 1_500 })
      .catch(() => undefined);
  }
  const control =
    (await primaryControl.count()) > 0 ? primaryControl : byGenericLabel.first();

  await expect(
    control,
    `selectDropdownByLabel: expected visible <select> or [role="combobox"] for label ${String(labelRegex)}`,
  ).toBeVisible();

  const meta = await control.evaluate((el) => ({
    tagName: el.tagName.toLowerCase(),
    role: el.getAttribute("role"),
    hasPopup: el.getAttribute("aria-haspopup"),
  }));

  if (meta.tagName === "select") {
    if (typeof optionName === "string") {
      await control.selectOption({ label: optionName });
    } else {
      let matchedValue: string | null = null;
      await expect
        .poll(
          async () => {
            matchedValue = await control.evaluate(
              (el, pattern) => {
                const re = new RegExp(pattern.source, pattern.flags);
                const selectEl = el as HTMLSelectElement;
                const opt = Array.from(selectEl.options).find(
                  (o) => re.test(o.label.trim()) || re.test(o.text.trim()) || re.test(o.value),
                );
                return opt ? opt.value : null;
              },
              { source: optionName.source, flags: optionName.flags },
            );
            return matchedValue !== null;
          },
          {
            timeout: 15_000,
            message: `selectDropdownByLabel: no <option> matching ${String(optionName)} in <select> for ${String(labelRegex)}`,
          },
        )
        .toBe(true);
      await control.selectOption(matchedValue!);
    }
    return;
  }

  if (meta.role === "combobox" || meta.tagName === "button" || meta.hasPopup) {
    await control.click();
    const option =
      typeof optionName === "string"
        ? page
            .getByRole("option", { name: optionName, exact: true })
            .or(
              page
                .locator('[role="listbox"] [role="option"], .el-select-dropdown__item')
                .filter({ hasText: new RegExp(`^\\s*${escapeRegExp(optionName)}\\s*$`) }),
            )
            .first()
        : page
            .getByRole("option", { name: optionName })
            .or(
              page
                .locator('[role="listbox"] [role="option"], .el-select-dropdown__item')
                .filter({ hasText: optionName }),
            )
            .first();
    await expect(
      option,
      `selectDropdownByLabel: expected option matching ${String(optionName)} for ${String(labelRegex)}`,
    ).toBeVisible();
    await option.click();
    return;
  }

  throw new Error(
    `selectDropdownByLabel: matched element <${meta.tagName} role="${meta.role ?? ""}"> for ${String(labelRegex)} is neither <select> nor [role="combobox"]`,
  );
}

/**
 * Configures `项目参数` and/or `其他设置 -> 请求数据并发数量` in `项目设置` and saves.
 */
export async function setProjectParamsAndConcurrency(
  page: Page,
  options: ProjectSettingsUpdateInput,
): Promise<void> {
  const dialog = await openProjectSettings(page);

  if (options.params && options.params.length > 0) {
    const paramNav = dialog
      .locator('nav[aria-label="项目设置分类"]')
      .getByRole("button", { name: "项目参数" })
      .or(dialog.getByRole("button", { name: "项目参数" }))
      .first();
    await expect(paramNav).toBeVisible();
    await paramNav.click();

    for (const param of options.params) {
      const addBtn = dialog.getByRole("button", { name: /新增参数|添加参数/ }).first();
      await expect(addBtn).toBeVisible();
      await addBtn.click();

      const nameInputs = dialog.locator('input[placeholder="参数名"], input[placeholder*="参数名"]');
      const defaultInputs = dialog.locator(
        'input[placeholder="默认值"], input[placeholder*="默认值"]',
      );
      const count = await nameInputs.count();
      const idx = Math.max(0, count - 1);

      const targetNameInput = nameInputs.nth(idx);
      const targetDefaultInput = defaultInputs.nth(idx);
      await expect(targetNameInput).toBeVisible();
      await expect(targetDefaultInput).toBeVisible();
      await targetNameInput.fill(param.name);
      await targetDefaultInput.fill(param.defaultValue);

      if (param.description !== undefined) {
        const descInputs = dialog.locator('input[placeholder="说明"], input[placeholder*="说明"]');
        await expect(descInputs.nth(idx)).toBeVisible();
        await descInputs.nth(idx).fill(param.description);
      }

      if (param.type) {
        const paramRow = targetNameInput
          .locator('xpath=ancestor::*[.//input[contains(@placeholder,"默认值")]][1]')
          .first();
        await expect(paramRow).toBeVisible();

        const nativeSelect = paramRow.locator("select").first();
        if ((await nativeSelect.count()) > 0) {
          await expect(nativeSelect).toBeVisible();
          await nativeSelect.selectOption({ label: param.type });
        } else {
          const combo = paramRow.locator('[role="combobox"]').first();
          await expect(
            combo,
            `Expected parameter type selector ([role="combobox"] or <select>) for param "${param.name}"`,
          ).toBeVisible();
          await combo.click();
          const option = page.getByRole("option", { name: param.type, exact: true }).first();
          await expect(option).toBeVisible();
          await option.click();
        }
      }
    }
  }

  if (options.concurrency !== undefined) {
    const otherNav = dialog
      .locator('nav[aria-label="项目设置分类"]')
      .getByRole("button", { name: "其他设置" })
      .or(dialog.getByRole("button", { name: "其他设置" }))
      .first();
    await expect(otherNav).toBeVisible();
    await otherNav.click();

    const concurrencyInput = dialog
      .getByLabel(/请求数据并发数量/)
      .or(
        dialog
          .locator("label, span, div")
          .filter({ hasText: /请求数据并发数量/ })
          .locator("xpath=following::input[1]"),
      )
      .first();
    await expect(concurrencyInput).toBeVisible();
    await concurrencyInput.fill(String(options.concurrency));
  }

  const saveBtn = dialog.getByRole("button", { name: /保存设置|确定/ }).first();
  await expect(saveBtn).toBeVisible();
  await saveBtn.click();
  await expect(dialog).toBeHidden();
}

/**
 * Returns the main `连接数据` / `编辑数据源` dialog locator.
 */
export function getDataSourceDialog(page: Page): Locator {
  return page
    .getByRole("dialog")
    .filter({ hasText: /连接数据|编辑数据源|添加新数据/ })
    .first();
}

/**
 * Selects a connector card inside the `连接数据` catalog by its label regex.
 * Explicitly excludes the left sidebar (`aside`, `.connections`, `[data-testid="ds-sidebar"]`, `[data-testid="ds-connection-tree"]`).
 */
export async function selectConnectorCard(
  dialog: Locator,
  labelRegex: RegExp,
): Promise<void> {
  const catalogPane = dialog.locator('.data-layer, [data-testid="ds-catalog"]').first();
  const searchRoot = (await catalogPane.count()) > 0 ? catalogPane : dialog;
  const card = searchRoot
    .locator(
      "xpath=.//*[(self::button or @data-connector-id) and not(ancestor::aside) and not(ancestor::*[contains(concat(' ', normalize-space(@class), ' '), ' connections ')]) and not(ancestor::*[@data-testid='ds-sidebar' or @data-testid='ds-connection-tree'])]",
    )
    .filter({ hasText: labelRegex })
    .first();
  await expect(card).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  await card.click();
}

/**
 * Toggles the sidebar search box if hidden and returns the sidebar search input locator.
 */
export async function getSidebarSearchInput(dialog: Locator): Promise<Locator> {
  const input = dialog
    .locator('input[placeholder="搜索关键词"], input[placeholder*="搜索关键词"], input[placeholder="搜索连接器..."]')
    .first();
  if (!(await input.isVisible().catch(() => false))) {
    const toggleBtn = dialog
      .getByRole("button", { name: /搜索/ })
      .or(dialog.locator('[aria-label*="搜索"], [title*="搜索"], button:has-text("🔍")'))
      .first();
    await expect(toggleBtn).toBeVisible();
    await toggleBtn.click();
  }
  await expect(input).toBeVisible();
  return input;
}

/**
 * Returns a connection node locator in the left sidebar tree matching `name`.
 */
export function getConnectionTreeItem(dialog: Locator, name: string | RegExp): Locator {
  return dialog
    .locator('.connections, [data-testid="ds-connection-tree"], aside')
    .locator('[role="treeitem"], [role="button"], button, .el-collapse-item__header')
    .filter({ hasText: name })
    .first();
}

/**
 * Returns a child table node locator in the left sidebar tree matching `name`.
 */
export function getTableTreeItem(dialog: Locator, name: string | RegExp): Locator {
  return dialog
    .locator('.connections, [data-testid="ds-connection-tree"], aside')
    .locator('[role="treeitem"] [role="treeitem"]')
    .filter({ hasText: name })
    .first();
}

/**
 * Clears any selected canvas/chart layer so `InspectorPanel` returns to no-layer-selected (`看板公共数据`) state.
 */
export async function clearCanvasSelection(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  const panel = getRightPanel(page);
  if (await panel.isVisible().catch(() => false)) {
    const boardBreadcrumbBtn = panel
      .locator(":scope > div")
      .first()
      .locator("button")
      .first();
    if (
      (await boardBreadcrumbBtn.count()) > 0 &&
      (await boardBreadcrumbBtn.isVisible().catch(() => false))
    ) {
      await boardBreadcrumbBtn.click();
      await waitForAnimationFrames(page, 2);
      return;
    }
  }
  const canvas = page.locator("canvas[data-engine]").first();
  if (await canvas.isVisible().catch(() => false)) {
    const box = await canvas.boundingBox();
    if (box && box.width > 20 && box.height > 20) {
      await page.mouse.click(box.x + 8, box.y + 8);
      await waitForAnimationFrames(page, 2);
    }
  }
}

/**
 * Switches `InspectorPanel` to the `数据` tab (when needed) and returns the `看板公共数据` section locator.
 * Remember: `InspectorPanel.tsx:5583` renders `看板公共数据` when no layer is selected (call `clearCanvasSelection(page)` after binding a chart).
 */
export async function getPublicDataSection(page: Page): Promise<Locator> {
  const panel = getRightPanel(page);
  await expect(panel).toBeVisible();

  const dataTab = panel
    .getByRole("tab", { name: /^数据$/ })
    .or(panel.getByRole("button", { name: /^数据$/ }))
    .first();
  if ((await dataTab.count()) > 0 && (await dataTab.isVisible().catch(() => false))) {
    const selected = await dataTab.getAttribute("aria-selected");
    if (selected !== "true") {
      await dataTab.click();
    }
  }

  const collapsibleSection = panel
    .locator('[data-slot="collapsible"], section')
    .filter({ hasText: "看板公共数据" })
    .first();
  const tabPanelSection = panel
    .getByRole("tabpanel")
    .filter({ hasText: "看板公共数据" })
    .first();

  const section = collapsibleSection.or(tabPanelSection).first();
  await expect(section).toBeVisible();
  return section;
}

/**
 * Asserts that a public data source named `name` is visible inside `InspectorPanel` -> `看板公共数据`,
 * checking both `<input>` values (`InspectorPanel.tsx:5599`) and text nodes.
 */
export async function expectPublicDataSourceVisible(
  page: Page,
  name: string | RegExp,
): Promise<void> {
  const section = await getPublicDataSection(page);

  await expect
    .poll(
      async () => {
        const inputs = section.locator("input");
        const inputCount = await inputs.count();
        for (let i = 0; i < inputCount; i += 1) {
          const input = inputs.nth(i);
          if (!(await input.isVisible().catch(() => false))) continue;
          const val = await input.inputValue().catch(() => "");
          const matched =
            typeof name === "string" ? val.trim() === name : name.test(val);
          if (matched) return true;
        }

        const textNode = section.getByText(name).first();
        if (
          (await textNode.count()) > 0 &&
          (await textNode.isVisible().catch(() => false))
        ) {
          return true;
        }
        return false;
      },
      {
        message: `Expected public data source ${String(name)} to be visible as <input> value or text in 看板公共数据`,
      },
    )
    .toBe(true);
}

/**
 * Opens the `数据条件` modal via `数据 -> 数据条件...`.
 */
export async function openDataConditionsDialog(page: Page): Promise<Locator> {
  await clickDataMenuItem(page, /数据条件/);
  const dialog = page
    .getByRole("dialog")
    .filter({ hasText: /数据条件/ })
    .first();
  await expect(dialog).toBeVisible();
  return dialog;
}

/**
 * Sends a real HTTP POST payload to a Webhook endpoint (either full URL or `{ projectId, channel }`).
 */
export async function sendWebhookPayload(
  request: APIRequestContext,
  webhookUrlOrParts:
    | string
    | { baseUrl?: string; projectId: string; channel: string },
  payload: unknown,
  contentType: "application/json" | "application/x-www-form-urlencoded" = "application/json",
): Promise<APIResponse> {
  const env = getRuntimeEnv();
  const targetUrl =
    typeof webhookUrlOrParts === "string"
      ? webhookUrlOrParts
      : `${(webhookUrlOrParts.baseUrl ?? env.baseUrl).replace(/\/+$/, "")}/api/webhooks/${encodeURIComponent(webhookUrlOrParts.projectId)}/${encodeURIComponent(webhookUrlOrParts.channel)}`;

  if (contentType === "application/x-www-form-urlencoded") {
    const params = new URLSearchParams();
    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
        params.set(k, typeof v === "string" ? v : JSON.stringify(v));
      }
    } else {
      params.set("payload", String(payload ?? ""));
    }
    return request.post(targetUrl, {
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      data: params.toString(),
    });
  }

  return request.post(targetUrl, {
    headers: { "Content-Type": "application/json" },
    data: JSON.stringify(payload),
  });
}

/**
 * Dispatches a browser `postMessage` payload to the active workbench page.
 * If a specific synthetic `origin` (not `*`) is supplied, dispatches a `MessageEvent` with that origin.
 */
export async function dispatchPostMessage(
  page: Page,
  payload: unknown,
  origin?: string,
): Promise<void> {
  await page.evaluate(
    ({ data, targetOrigin }) => {
      if (targetOrigin && targetOrigin !== "*") {
        window.dispatchEvent(
          new MessageEvent("message", {
            data,
            origin: targetOrigin,
          }),
        );
      } else {
        window.postMessage(data, "*");
      }
    },
    { data: payload, targetOrigin: origin },
  );
  await waitForAnimationFrames(page, 2);
}

/**
 * Reads `GET /api/projects/{id}` and extracts persisted `dataSources`, `dataConditions`, and `settings`.
 */
export async function fetchProjectSnapshot(
  request: APIRequestContext,
  projectId: string,
): Promise<ProjectSnapshot> {
  const detail = await getProjectViaApi(request, projectId);
  const rawHome = detail.dtpj?.runtime?.[0];
  const homeScene =
    rawHome && typeof rawHome === "object" && !Array.isArray(rawHome)
      ? (rawHome as Record<string, unknown>)
      : {};
  const settings =
    homeScene.projectSettings &&
    typeof homeScene.projectSettings === "object" &&
    !Array.isArray(homeScene.projectSettings)
      ? (homeScene.projectSettings as Record<string, unknown>)
      : null;

  const dataSources = Array.isArray(homeScene.dataSources)
    ? homeScene.dataSources
    : Array.isArray(settings?.dataSources)
      ? (settings.dataSources as unknown[])
      : [];

  const dataConditions = Array.isArray(homeScene.dataConditions)
    ? homeScene.dataConditions
    : Array.isArray(settings?.dataConditions)
      ? (settings.dataConditions as unknown[])
      : [];

  return {
    meta: detail.meta,
    dtpj: detail.dtpj,
    dataSources,
    dataConditions,
    settings,
  };
}

/**
 * Presses cross-platform (`Meta` on macOS, `Control` otherwise) workbench shortcuts.
 */
export async function pressWorkbenchShortcut(
  page: Page,
  action: WorkbenchShortcutAction,
): Promise<void> {
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  const keyMap: Record<WorkbenchShortcutAction, string> = {
    "edit-data": `${mod}+d`,
    "refresh-data": `${mod}+F5`,
    settings: `${mod}+p`,
    save: `${mod}+s`,
  };
  await page.keyboard.press(keyMap[action]);
}
