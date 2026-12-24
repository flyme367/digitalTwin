import { expect, type APIRequestContext, type ConsoleMessage, type Locator, type Page, type Response } from "@playwright/test";
import { PNG } from "pngjs";
import { readRuntimeEnv, type RuntimeEnv } from "./harness";
import {
  FLATBUFFERS_CONTENT_TYPE,
  decodeProjectEnvelopeFb,
  encodeProjectCreateFb,
  encodeProjectPatchFb,
  type DecodedDraftDtpjProject,
  type ProjectRecordMetaData,
  type ProjectUpsertEncodeInput,
} from "./flatbuffersWire";

export type { RuntimeEnv } from "./harness";

export function getRuntimeEnv(): RuntimeEnv {
  return readRuntimeEnv();
}

export interface ErrorGateOptions {
  allowedConsolePatterns?: RegExp[];
  allowedPageErrorPatterns?: RegExp[];
  allowed5xxPatterns?: (string | RegExp)[];
}

export interface ErrorRecord {
  kind: "pageerror" | "console.error" | "http5xx";
  message: string;
  url?: string;
  status?: number;
}

export interface ErrorGate {
  assertClean: () => void;
  clear: () => void;
  getErrors: () => ErrorRecord[];
  detach: () => void;
}

function matchesAnyPattern(value: string, patterns: readonly (string | RegExp)[] | undefined): boolean {
  if (!patterns || patterns.length === 0) return false;
  return patterns.some((pattern) =>
    typeof pattern === "string" ? value.includes(pattern) : pattern.test(value),
  );
}

export function attachErrorGate(page: Page, options: ErrorGateOptions = {}): ErrorGate {
  const errors: ErrorRecord[] = [];

  const onPageError = (error: Error) => {
    const message = error.stack || error.message || String(error);
    if (matchesAnyPattern(message, options.allowedPageErrorPatterns)) return;
    errors.push({ kind: "pageerror", message });
  };

  const onConsole = (msg: ConsoleMessage) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (matchesAnyPattern(text, options.allowedConsolePatterns)) return;
    errors.push({ kind: "console.error", message: text });
  };

  const onResponse = (res: Response) => {
    const status = res.status();
    if (status < 500) return;
    const url = res.url();
    if (matchesAnyPattern(url, options.allowed5xxPatterns)) return;
    errors.push({
      kind: "http5xx",
      status,
      url,
      message: `HTTP ${status} from ${url}`,
    });
  };

  page.on("pageerror", onPageError);
  page.on("console", onConsole);
  page.on("response", onResponse);

  return {
    assertClean: () => {
      if (errors.length === 0) return;
      const summary = errors
        .map((err, idx) => `${idx + 1}. [${err.kind}] ${err.message}`)
        .join("\n");
      throw new Error(`Runtime error gate failed with ${errors.length} error(s):\n${summary}`);
    },
    clear: () => {
      errors.length = 0;
    },
    getErrors: () => [...errors],
    detach: () => {
      page.off("pageerror", onPageError);
      page.off("console", onConsole);
      page.off("response", onResponse);
    },
  };
}

export async function waitForAnimationFrames(page: Page, count = 2): Promise<void> {
  await page.evaluate(async (frames) => {
    for (let i = 0; i < frames; i += 1) {
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
    }
  }, count);
}

export async function waitForCanvasReady(
  page: Page,
  selector = "canvas[data-engine]",
  timeoutMs = 25_000,
): Promise<Locator> {
  const canvas = page.locator(selector).first();
  await expect(canvas).toBeVisible({ timeout: timeoutMs });
  await expect(canvas).toHaveAttribute("data-engine", /^(webgpu|webgl2)$/, {
    timeout: timeoutMs,
  });

  const loadingOverlay = page.getByTestId("canvas-loading-overlay");
  if ((await loadingOverlay.count()) > 0) {
    await expect(loadingOverlay.first()).toBeHidden({ timeout: timeoutMs });
  }

  await expect
    .poll(
      async () => {
        const box = await canvas.boundingBox();
        return Boolean(box && box.width > 200 && box.height > 200);
      },
      { timeout: timeoutMs, message: `Canvas ${selector} did not reach > 200x200` },
    )
    .toBe(true);

  const box = await canvas.boundingBox();
  if (!box || box.width <= 200 || box.height <= 200) {
    const desc = box ? `${box.width}x${box.height}@(${box.x},${box.y})` : "null";
    throw new Error(`Canvas ${selector} has insufficient bounding box: ${desc}`);
  }

  await waitForAnimationFrames(page, 3);
  return canvas;
}

export async function captureCanvasPng(
  page: Page,
  selector = "canvas[data-engine]",
): Promise<Buffer> {
  const canvas = page.locator(selector).first();
  await expect(canvas).toBeVisible();
  await waitForAnimationFrames(page, 2);
  return await canvas.screenshot({ type: "png" });
}

export async function assertCanvasNonBlank(
  page: Page,
  selector = "canvas[data-engine]",
): Promise<{ width: number; height: number; uniqueColors: number; nonBgRatio: number }> {
  const pngBuffer = await captureCanvasPng(page, selector);
  const png = PNG.sync.read(pngBuffer);
  const { width, height, data } = png;
  const totalPixels = width * height;
  if (totalPixels === 0) {
    throw new Error(`Canvas ${selector} produced empty 0x0 PNG`);
  }

  const bgR = data[0] ?? 0;
  const bgG = data[1] ?? 0;
  const bgB = data[2] ?? 0;

  const uniqueColors = new Set<number>();
  let nonBgPixels = 0;

  for (let idx = 0; idx < data.length; idx += 4) {
    const r = data[idx] ?? 0;
    const g = data[idx + 1] ?? 0;
    const b = data[idx + 2] ?? 0;
    const rgb = (r << 16) | (g << 8) | b;
    if (uniqueColors.size < 4096) {
      uniqueColors.add(rgb);
    }
    if (Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB) > 6) {
      nonBgPixels += 1;
    }
  }

  const nonBgRatio = nonBgPixels / totalPixels;
  expect(
    uniqueColors.size,
    `Expected canvas ${selector} to have multiple colors, got ${uniqueColors.size}`,
  ).toBeGreaterThan(1);
  expect(
    nonBgRatio,
    `Expected canvas ${selector} non-background pixel ratio > 0.005, got ${nonBgRatio.toFixed(5)}`,
  ).toBeGreaterThan(0.005);

  return {
    width,
    height,
    uniqueColors: uniqueColors.size,
    nonBgRatio,
  };
}

export function assertCanvasMutated(
  beforePng: Buffer,
  afterPng: Buffer,
  minDiffRatio = 0.001,
): { diffPixels: number; totalPixels: number; diffRatio: number } {
  const before = PNG.sync.read(beforePng);
  const after = PNG.sync.read(afterPng);

  if (before.width !== after.width || before.height !== after.height) {
    return {
      diffPixels: Math.max(before.width * before.height, after.width * after.height),
      totalPixels: Math.max(before.width * before.height, after.width * after.height),
      diffRatio: 1,
    };
  }

  const totalPixels = before.width * before.height;
  let diffPixels = 0;

  for (let idx = 0; idx < before.data.length; idx += 4) {
    const delta =
      Math.abs((before.data[idx] ?? 0) - (after.data[idx] ?? 0)) +
      Math.abs((before.data[idx + 1] ?? 0) - (after.data[idx + 1] ?? 0)) +
      Math.abs((before.data[idx + 2] ?? 0) - (after.data[idx + 2] ?? 0)) +
      Math.abs((before.data[idx + 3] ?? 0) - (after.data[idx + 3] ?? 0));
    if (delta > 8) {
      diffPixels += 1;
    }
  }

  const diffRatio = totalPixels > 0 ? diffPixels / totalPixels : 0;
  expect(
    diffRatio,
    `Expected canvas visual change >= ${minDiffRatio}, got ${diffRatio.toFixed(6)} (${diffPixels}/${totalPixels} pixels)`,
  ).toBeGreaterThanOrEqual(minDiffRatio);

  return { diffPixels, totalPixels, diffRatio };
}

export interface CreatedProject {
  id: string;
  name: string;
}

function makeUniqueProjectName(namePrefix: string): string {
  const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  return `${namePrefix}-${suffix}`;
}

export async function createProjectViaApi(
  request: APIRequestContext,
  namePrefix = "e2e-proj",
  templateId = "blank",
): Promise<CreatedProject> {
  const env = getRuntimeEnv();
  const name = makeUniqueProjectName(namePrefix);
  const reqBytes = encodeProjectCreateFb({
    kind: "project",
    folderId: null,
    name,
    templateId,
  });
  const response = await request.post(`${env.baseUrl}/api/projects`, {
    headers: {
      "Content-Type": FLATBUFFERS_CONTENT_TYPE,
      Accept: FLATBUFFERS_CONTENT_TYPE,
    },
    data: Buffer.from(reqBytes),
  });
  expect(response.status(), `POST /api/projects failed`).toBe(201);
  const decoded = decodeProjectEnvelopeFb(await response.body());
  if (decoded.kind !== "projectDetail" || !decoded.projectDetail) {
    throw new Error(
      `Expected DTPC ProjectDetail from POST /api/projects, got "${decoded.kind}"`,
    );
  }
  const { id, name: createdName } = decoded.projectDetail.meta;
  expect(id).toBeTruthy();
  return { id, name: createdName };
}

export interface ProjectDetailResult {
  meta: ProjectRecordMetaData;
  dtpjSnapshot: Uint8Array | null;
  dtpj: DecodedDraftDtpjProject | null;
}

export async function getProjectViaApi(
  request: APIRequestContext,
  projectId: string,
): Promise<ProjectDetailResult> {
  const env = getRuntimeEnv();
  const response = await request.get(
    `${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}`,
    {
      headers: { Accept: FLATBUFFERS_CONTENT_TYPE },
    },
  );
  expect(response.status(), `GET /api/projects/${projectId} failed`).toBe(200);
  const decoded = decodeProjectEnvelopeFb(await response.body());
  if (decoded.kind !== "projectDetail" || !decoded.projectDetail) {
    throw new Error(
      `Expected DTPC ProjectDetail from GET /api/projects/${projectId}, got "${decoded.kind}"`,
    );
  }
  return decoded.projectDetail;
}

export async function patchProjectViaApi(
  request: APIRequestContext,
  projectId: string,
  input: ProjectUpsertEncodeInput,
): Promise<ProjectDetailResult> {
  const env = getRuntimeEnv();
  const reqBytes = encodeProjectPatchFb(input);
  const response = await request.patch(
    `${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}`,
    {
      headers: {
        "Content-Type": FLATBUFFERS_CONTENT_TYPE,
        Accept: FLATBUFFERS_CONTENT_TYPE,
      },
      data: Buffer.from(reqBytes),
    },
  );
  expect(response.status(), `PATCH /api/projects/${projectId} failed`).toBe(200);
  const decoded = decodeProjectEnvelopeFb(await response.body());
  if (decoded.kind !== "projectDetail" || !decoded.projectDetail) {
    throw new Error(
      `Expected DTPC ProjectDetail from PATCH /api/projects/${projectId}, got "${decoded.kind}"`,
    );
  }
  return decoded.projectDetail;
}

export async function cleanupProjects(
  request: APIRequestContext,
  ids: readonly string[],
  baseUrl?: string,
): Promise<void> {
  if (ids.length === 0) return;
  const base = baseUrl ?? getRuntimeEnv().baseUrl;
  for (const id of ids) {
    if (!id) continue;
    try {
      await request.delete(`${base}/api/projects/${encodeURIComponent(id)}`);
    } catch {
      // Best-effort cleanup in afterEach
    }
  }
}

export async function createAndOpenProject(
  page: Page,
  request: APIRequestContext,
  namePrefix = "e2e-proj",
  options: { viaApi?: boolean; trackIds?: string[]; templateId?: string } = {},
): Promise<CreatedProject> {
  const env = getRuntimeEnv();

  if (options.viaApi) {
    const created = await createProjectViaApi(request, namePrefix, options.templateId ?? "blank");
    options.trackIds?.push(created.id);
    await page.goto(`${env.baseUrl}/editor/${created.id}`);
    await waitForCanvasReady(page);
    return created;
  }

  const projectName = makeUniqueProjectName(namePrefix);
  await page.goto(`${env.baseUrl}/`);
  const createBtn = page.getByRole("button", { name: "新建项目" }).first();
  await expect(createBtn).toBeVisible();
  await createBtn.click();

  const dialog = page.getByRole("dialog", { name: /创建新的项目|新建项目/ });
  await expect(dialog).toBeVisible();

  const nameInput = dialog.locator("#new-project-name");
  await expect(nameInput).toBeVisible();
  await nameInput.fill(projectName);

  const submitBtn = dialog.getByRole("button", { name: "创建项目" });
  await expect(submitBtn).toBeEnabled();
  await submitBtn.click();

  const openPromptBtn = page
    .getByRole("dialog")
    .getByRole("button", { name: "打开项目", exact: true })
    .first();
  await Promise.race([
    page.waitForURL(/\/editor\/[^/?#]+/, { timeout: 12_000 }).catch(() => undefined),
    openPromptBtn
      .waitFor({ state: "visible", timeout: 12_000 })
      .then(() => openPromptBtn.click())
      .catch(() => undefined),
  ]);

  await page.waitForURL(/\/editor\/[^/?#]+/, { timeout: 20_000 });
  const match = page.url().match(/\/editor\/([^/?#]+)/);
  if (!match?.[1]) {
    throw new Error(`Failed to extract project ID from URL: ${page.url()}`);
  }
  const projectId = decodeURIComponent(match[1]);
  options.trackIds?.push(projectId);

  await waitForCanvasReady(page);
  return { id: projectId, name: projectName };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function xpathStringLiteral(value: string): string {
  if (!value.includes('"')) {
    return `"${value}"`;
  }
  if (!value.includes("'")) {
    return `'${value}'`;
  }
  const parts = value.split('"').map((part) => `"${part}"`);
  return `concat(${parts.join(', \'"\', ')})`;
}

export async function openChartCatalog(page: Page): Promise<Locator> {
  const popup = page.locator('section[aria-label="组件库"]');
  if (!(await popup.isVisible())) {
    await popup.waitFor({ state: "visible", timeout: 300 }).catch(() => undefined);
  }
  if (!(await popup.isVisible())) {
    const railChartBtn = page
      .locator('nav[aria-label="组件分类"]')
      .getByRole("button", { name: "图表", exact: true });
    await expect(railChartBtn).toBeVisible();
    await railChartBtn.click();
    await expect(popup).toBeVisible();
  }

  const chartNavBtn = popup
    .locator('nav[aria-label="组件库分类"] button')
    .filter({ hasText: /^图表/ })
    .first();
  if ((await chartNavBtn.count()) > 0) {
    const pressed = await chartNavBtn.getAttribute("aria-pressed");
    if (pressed !== "true") {
      await chartNavBtn.click();
    }
  }
  return popup;
}

export async function selectThemeTab(
  page: Page,
  tab: "深色" | "浅色" | "资产库",
): Promise<void> {
  const popup = await openChartCatalog(page);
  const tabBtn = popup
    .getByRole("tablist", { name: "组件主题" })
    .getByRole("tab", { name: tab, exact: true });
  await expect(tabBtn).toBeVisible();
  await tabBtn.click();
  await expect(tabBtn).toHaveAttribute("aria-selected", "true");
}

export async function selectChartCategory(page: Page, category: string): Promise<void> {
  const popup = await openChartCatalog(page);
  const pillBtn = popup.locator(
    `xpath=.//button[normalize-space()=${xpathStringLiteral(category)} and not(ancestor::nav)]`,
  ).first();
  await expect(pillBtn).toBeVisible();
  await pillBtn.click();
  await expect(pillBtn).toHaveAttribute("aria-pressed", "true");
}

export async function addChartByName(page: Page, name: string): Promise<void> {
  const popup = await openChartCatalog(page);
  const exactNameRe = new RegExp(`^${escapeRegExp(name)}$`);
  const cardBtn = popup
    .locator("xpath=.//button[not(ancestor::nav)]")
    .filter({ has: page.locator("span", { hasText: exactNameRe }) })
    .first();

  await expect(cardBtn).toBeAttached();
  await cardBtn.scrollIntoViewIfNeeded();
  await expect(cardBtn).toBeVisible();
  await cardBtn.dblclick();
  await waitForAnimationFrames(page, 3);
}

export function getRightPanel(page: Page): Locator {
  return page.locator('aside[aria-label="属性检查器"], aside.right-aside').first();
}

export function getBoardSelector(page: Page): Locator {
  return page.locator('select[aria-label="切换看板"], select.board-selection').first();
}

export interface PublishResult {
  slug: string;
  publishPath: string;
  hash: string;
}

export async function publishCurrentProject(page: Page): Promise<PublishResult> {
  const publishBtn = page.getByRole("button", { name: /^发布$/ }).first();
  await expect(publishBtn).toBeVisible();
  await publishBtn.click();

  const dialog = page.getByRole("dialog", { name: /发布项目|发布/ }).first();
  await expect(dialog).toBeVisible();

  const submitBtn = dialog.getByRole("button", { name: /^(发布|更新发布)$/ }).first();
  await expect(submitBtn).toBeVisible();
  await expect(submitBtn).toBeEnabled();

  const publishRespPromise = page.waitForResponse(
    (res) =>
      /\/api\/projects\/[^/]+\/publish$/.test(res.url()) &&
      res.request().method() === "POST",
    { timeout: 20_000 },
  );
  await submitBtn.click();

  const publishResp = await publishRespPromise;
  expect(
    publishResp.status(),
    `Expected POST /api/projects/*/publish to return 200, got ${publishResp.status()}`,
  ).toBe(200);

  const decoded = decodeProjectEnvelopeFb(await publishResp.body());
  if (decoded.kind !== "projectDetail" || !decoded.projectDetail) {
    throw new Error(
      `Expected DTPC ProjectDetail from POST /api/projects/*/publish, got "${decoded.kind}"`,
    );
  }
  const slug = decoded.projectDetail.meta.publishedSlug ?? "";
  const hash = decoded.projectDetail.meta.publishedHash ?? "";
  expect(slug.length).toBeGreaterThan(0);
  expect(hash.length).toBeGreaterThan(0);

  await expect(dialog.getByText(/发布成功/).first()).toBeVisible();
  const linkLocator = dialog.locator("#published-link").first();
  await expect(linkLocator).toBeVisible();

  const tagName = await linkLocator.evaluate((el) => el.tagName.toLowerCase());
  const rawLink =
    tagName === "input" || tagName === "textarea"
      ? await linkLocator.inputValue()
      : ((await linkLocator.getAttribute("href")) ?? (await linkLocator.innerText()));
  const publishPath = rawLink.trim();
  expect(publishPath).toMatch(/\/publish\/\?project=/);

  const closeBtn = dialog.getByRole("button", { name: /^(完成|关闭|取消)$/ }).first();
  if ((await closeBtn.count()) > 0 && (await closeBtn.isVisible())) {
    await closeBtn.click();
    await expect(dialog).toBeHidden();
  }

  return {
    slug,
    publishPath,
    hash,
  };
}
