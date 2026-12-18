import fs from "node:fs";
import path from "node:path";
import {
  expect,
  type APIRequestContext,
  type BrowserContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { PNG } from "pngjs";
import {
  assertCanvasNonBlank,
  assertCanvasMutated,
  attachErrorGate,
  captureCanvasPng,
  createAndOpenProject,
  getRightPanel,
  getRuntimeEnv,
  waitForAnimationFrames,
  waitForCanvasReady,
  type CreatedProject,
  type ErrorGate,
  type ErrorGateOptions,
} from "./oracles";
import { KITS_TEMPLATES_DIR, loadKitTemplateAsDtkt } from "./twin3dFixtures";
import {
  FLATBUFFERS_CONTENT_TYPE,
  decodeAssetUploadFb,
  decodeDeploymentFb,
  type DecodedDtpjProject,
} from "./flatbuffersWire";

export * from "./oracles";
export { loadKitTemplateAsDtkt };

export interface CanvasRegion {
  xRatio: number;
  yRatio: number;
  wRatio: number;
  hRatio: number;
}

export interface CanvasDiffResult {
  diffPixels: number;
  totalPixels: number;
  diffRatio: number;
}

export interface CanvasLuminanceStats {
  meanLuminance: number;
  meanR: number;
  meanG: number;
  meanB: number;
  totalPixels: number;
}

export interface CanvasGrayscaleStats {
  meanSpread: number;
  maxSpread: number;
  chromaticRatio: number;
}

export interface TelemetryBarReading {
  rawText: string;
  memoryLabel: string | null;
  visibleCount: number | null;
  totalCount: number | null;
  fps: number | null;
  drawCalls: number | null;
  vertices: number | null;
  textures: number | null;
  gpuMode: string | null;
}

export interface Uploaded3DAssetResult {
  status: number;
  url: string;
  clientRejected?: boolean;
  message?: string;
}

export interface UploadLocal3DAssetOptions {
  allowClientRejection?: boolean;
  timeoutMs?: number;
}

export interface FileUploadPayload {
  name: string;
  mimeType: string;
  buffer: Buffer;
}

export interface OpenPublishedOptions {
  attachGate?: boolean;
  errorGateOptions?: ErrorGateOptions;
  canvasSelector?: string;
  timeoutMs?: number;
  password?: string;
  checkNonBlank?: boolean;
}

export interface OpenedPublishedPage {
  page: Page;
  canvas: Locator;
  errorGate: ErrorGate | null;
}

export interface OfflineDeploymentResult {
  page: Page;
  canvas: Locator;
  project: DecodedDtpjProject;
  rawBytes: Buffer;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export async function create3DProject(
  page: Page,
  request: APIRequestContext,
  templateId = "blank-3d",
  namePrefix = "e2e-3d",
  options: { trackIds?: string[]; viaApi?: boolean } = {},
): Promise<CreatedProject> {
  return createAndOpenProject(page, request, namePrefix, {
    viaApi: options.viaApi ?? true,
    templateId,
    trackIds: options.trackIds,
  });
}

export async function selectWhaleTwinLayer(page: Page): Promise<void> {
  const boardTree = page.locator('div[role="tree"][aria-label="看板图层"]');
  await expect(boardTree).toBeVisible();
  const twinItem = boardTree
    .locator('[role="treeitem"]')
    .filter({ has: page.locator('button[aria-label$=" 3D图层"]') })
    .or(boardTree.locator('[role="treeitem"]').filter({ hasText: /鲸孪生/i }))
    .first();
  await expect(twinItem).toBeVisible();
  const labelBtn = twinItem
    .locator('button:not([aria-label^="展开"]):not([aria-label^="收起"])')
    .first();
  if ((await labelBtn.count()) > 0 && (await labelBtn.isVisible())) {
    await labelBtn.click();
  } else {
    await twinItem.click();
  }
  await waitForAnimationFrames(page, 2);
}

async function selectWhaleTwinLayerIfPresent(page: Page): Promise<void> {
  const boardTree = page.locator('div[role="tree"][aria-label="看板图层"]');
  if ((await boardTree.count()) === 0 || !(await boardTree.isVisible())) {
    return;
  }
  const twinItem = boardTree
    .locator('[role="treeitem"]')
    .filter({ has: page.locator('button[aria-label$=" 3D图层"]') })
    .or(boardTree.locator('[role="treeitem"]').filter({ hasText: /鲸孪生/i }))
    .first();
  if ((await twinItem.count()) > 0) {
    const labelBtn = twinItem
      .locator('button:not([aria-label^="展开"]):not([aria-label^="收起"])')
      .first();
    if ((await labelBtn.count()) > 0 && (await labelBtn.isVisible())) {
      await labelBtn.click();
    } else {
      await twinItem.click();
    }
    await waitForAnimationFrames(page, 2);
  }
}

export async function enterTwin3DEditMode(
  page: Page,
  via: "menu" | "dblclick" | "inspector" = "menu",
): Promise<void> {
  const tree3d = page.locator('div[role="tree"][aria-label="3D模型图层"]');
  const nav3d = page.locator('nav[aria-label="三维模型分类"]');

  if ((await tree3d.count()) > 0 && (await tree3d.isVisible())) {
    await expect(nav3d).toBeVisible();
    return;
  }

  if (via === "menu") {
    await selectWhaleTwinLayerIfPresent(page);
    const menuTrigger = page
      .locator('[role="menubar"]')
      .getByRole("menuitem", { name: /^3D$/ })
      .first();
    await expect(menuTrigger).toBeVisible();
    await menuTrigger.click();
    const enterItem = page.getByRole("menuitem", { name: "进入3D编辑", exact: true }).first();
    await expect(enterItem).toBeVisible();
    await enterItem.click();
  } else if (via === "dblclick") {
    await selectWhaleTwinLayerIfPresent(page);
    const canvas = page.locator("canvas[data-engine]").first();
    await expect(canvas).toBeVisible();
    const box = await canvas.boundingBox();
    if (!box) {
      throw new Error("Canvas bounding box unavailable for dblclick entering 3D edit mode");
    }
    await page.mouse.dblclick(box.x + box.width * 0.5, box.y + box.height * 0.5);
  } else {
    await selectWhaleTwinLayerIfPresent(page);
    const enterBtn = getRightPanel(page)
      .getByRole("button", { name: /进入\s*3D\s*模型图层/ })
      .first();
    await expect(enterBtn).toBeVisible();
    await enterBtn.click();
  }

  await expect(page.getByText(/3D 模型图层/).first()).toBeVisible({ timeout: 15_000 });
  await expect(tree3d).toBeVisible({ timeout: 15_000 });
  await expect(nav3d).toBeVisible({ timeout: 15_000 });
  await waitForAnimationFrames(page, 3);
}

export async function exitTwin3DEditMode(page: Page): Promise<void> {
  const exitBtn = page.getByRole("button", { name: "退出编辑", exact: true }).first();
  if ((await exitBtn.count()) > 0 && (await exitBtn.isVisible())) {
    await exitBtn.click();
  } else {
    const backBtn = page.getByRole("button", { name: "返回看板图层" }).first();
    await expect(backBtn).toBeVisible();
    await backBtn.click();
  }

  await expect(page.locator('div[role="tree"][aria-label="看板图层"]')).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.locator('div[role="tree"][aria-label="3D模型图层"]')).toBeHidden({
    timeout: 15_000,
  });
  await waitForAnimationFrames(page, 3);
}

export async function uploadLocal3DAssetViaInput(
  page: Page,
  filePathOrPayload: string | FileUploadPayload,
  options: UploadLocal3DAssetOptions = {},
): Promise<Uploaded3DAssetResult> {
  if (typeof filePathOrPayload === "string" && !fs.existsSync(filePathOrPayload)) {
    throw new Error(`Local 3D asset file does not exist: ${filePathOrPayload}`);
  }

  const menuTrigger = page
    .locator('[role="menubar"]')
    .getByRole("menuitem", { name: /^3D$/ })
    .first();
  await expect(menuTrigger).toBeVisible();
  await menuTrigger.click();

  const importItem = page.getByRole("menuitem", { name: "导入模型", exact: true }).first();
  await expect(importItem).toBeVisible();

  const timeoutMs = options.timeoutMs ?? 25_000;
  const errorAlert = page
    .locator(
      'div.fixed [role="alert"].text-destructive, div.fixed [role="alert"]:has(.text-destructive)',
    )
    .first();
  const prevAlertText =
    options.allowClientRejection && (await errorAlert.isVisible().catch(() => false))
      ? (await errorAlert.innerText().catch(() => "")).trim()
      : null;

  await importItem.click();

  const importDialog = page
    .getByRole("dialog")
    .filter({ has: page.locator('input[type="file"][aria-label="选择模型文件输入"]') })
    .last();
  await expect(importDialog).toBeVisible({ timeout: 10_000 });

  const fileInput = importDialog
    .locator('input[type="file"][aria-label="选择模型文件输入"]')
    .first();
  await expect(fileInput).toBeAttached();
  await fileInput.setInputFiles(filePathOrPayload);

  const dialogAlert = importDialog.locator('[role="alert"]').first();
  const submitBtn = importDialog.getByRole("button", { name: /^导入$/ }).first();

  // Wait for off-thread WASM optimization to enable the "导入" button or surface a client alert.
  const prepDeadline = Date.now() + timeoutMs;
  while (Date.now() < prepDeadline) {
    if (page.isClosed()) {
      throw new Error("Page closed while optimizing local 3D asset in ModelImportDialog");
    }
    if (await dialogAlert.isVisible().catch(() => false)) {
      const message = (await dialogAlert.innerText().catch(() => "")).trim();
      if (message.length > 0) {
        if (options.allowClientRejection) {
          await waitForAnimationFrames(page, 2);
          return {
            status: 400,
            url: "",
            clientRejected: true,
            message,
          };
        }
        throw new Error(`ModelImportDialog rejected file before upload: ${message}`);
      }
    }
    if (await submitBtn.isEnabled().catch(() => false)) {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  await expect(submitBtn).toBeEnabled({ timeout: 5_000 });

  const uploadRespPromise = page.waitForResponse(
    (res) =>
      res.url().includes("/api/project-assets") && res.request().method() === "POST",
    { timeout: timeoutMs },
  );

  await submitBtn.click();

  if (!options.allowClientRejection) {
    const uploadResp = await uploadRespPromise;
    const status = uploadResp.status();
    let url = "";
    if (status === 200) {
      const asset = decodeAssetUploadFb(await uploadResp.body());
      url = asset.url;
      await expect(importDialog).toBeHidden({ timeout: 15_000 });
    }
    await waitForAnimationFrames(page, 3);
    return { status, url };
  }

  type UploadRaceOutcome =
    | { kind: "http"; response: Awaited<typeof uploadRespPromise> }
    | { kind: "client"; message: string };

  let settled = false;
  const httpBranch: Promise<UploadRaceOutcome> = uploadRespPromise.then((response) => {
    settled = true;
    return { kind: "http", response };
  });
  const clientBranch: Promise<UploadRaceOutcome> = (async () => {
    const deadline = Date.now() + timeoutMs;
    while (!settled && Date.now() < deadline) {
      if (page.isClosed()) break;
      for (const alertLoc of [dialogAlert, errorAlert]) {
        const visible = await alertLoc.isVisible().catch(() => false);
        if (visible) {
          const message = (await alertLoc.innerText().catch(() => "")).trim();
          if (message.length > 0 && (prevAlertText === null || message !== prevAlertText)) {
            settled = true;
            return { kind: "client", message };
          }
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(
      `Timed out after ${timeoutMs}ms waiting for POST /api/project-assets or client validation alert`,
    );
  })();

  httpBranch.catch(() => {});
  clientBranch.catch(() => {});

  const winner = await Promise.race([httpBranch, clientBranch]);
  if (winner.kind === "client") {
    await waitForAnimationFrames(page, 2);
    return {
      status: 400,
      url: "",
      clientRejected: true,
      message: winner.message,
    };
  }

  const status = winner.response.status();
  let url = "";
  if (status === 200) {
    const asset = decodeAssetUploadFb(await winner.response.body());
    url = asset.url;
    await expect(importDialog).toBeHidden({ timeout: 15_000 }).catch(() => {});
  }
  await waitForAnimationFrames(page, 3);
  return { status, url, clientRejected: false };
}

export async function tryUploadLocal3DAssetViaInput(
  page: Page,
  filePathOrPayload: string | FileUploadPayload,
  timeoutMs = 25_000,
): Promise<Uploaded3DAssetResult> {
  return uploadLocal3DAssetViaInput(page, filePathOrPayload, {
    allowClientRejection: true,
    timeoutMs,
  });
}

export async function selectTwin3DCategory(
  page: Page,
  categoryLabel: string,
): Promise<Locator> {
  const popup = page.locator('section[aria-label="组件库"]');
  const labelRe = new RegExp(`^${escapeRegExp(categoryLabel)}$`);

  if (!(await popup.isVisible())) {
    const nav3d = page.locator('nav[aria-label="三维模型分类"]');
    await expect(nav3d).toBeVisible();

    const railBtn = nav3d
      .locator("button")
      .filter({ has: page.locator("span", { hasText: labelRe }) })
      .first();
    await expect(railBtn).toBeVisible();
    await railBtn.click();

    await expect(popup).toBeVisible();
    await expect(railBtn).toHaveAttribute("aria-pressed", "true");
    return popup;
  }

  const popupNavBtn = popup
    .locator('nav[aria-label="组件库分类"] button')
    .filter({ has: page.locator("span", { hasText: labelRe }) })
    .first();
  await expect(popupNavBtn).toBeVisible();
  if ((await popupNavBtn.getAttribute("aria-pressed")) !== "true") {
    await popupNavBtn.click();
  }
  await expect(popupNavBtn).toHaveAttribute("aria-pressed", "true");
  return popup;
}

const LEGACY_TWIN_3D_PRESET_ALIASES: Record<
  string,
  { category?: string; name: string }
> = {
  "路径动画 (PathAnimation)": { name: "路径动画" },
  "分层建筑动画 (LayerAnimation)": { name: "分层动画" },
  "爆炸动画 (ExplodeAnimation)": { name: "爆炸动画" },
  "轮播动画 (CarouselAnimation)": { name: "轮播动画" },
  锥形粒子: { name: "喷泉" },
  点状粒子: { name: "白炽燃烧" },
  "体积聚光灯 (SpotLight)": { category: "场景", name: "聚光灯" },
  "点光源 (PointLight)": { category: "场景", name: "点光源" },
  光环动效信标: { category: "场景", name: "点光源" },
  "跟随相机 (Follow)": { category: "场景", name: "跟随相机" },
  "漫游相机 (Walk)": { category: "场景", name: "漫游相机" },
  "第一人称相机 (FPS)": { category: "场景", name: "第一人称相机" },
  "第三人称角色 · 商务男性": { category: "场景", name: "工作人员(第3人称)" },
  "湖泊水体": { category: "地表", name: "湖泊" },
  "河流水体": { category: "地表", name: "河流" },
  "程序化地形": { category: "地表", name: "地形" },
  "立方体 (Box)": { category: "模型", name: "正方体" },
  "平面 (Ground)": { category: "模型", name: "平面" },
  "球体 (Sphere)": { category: "模型", name: "球体" },
  "圆柱 (Cylinder)": { category: "模型", name: "圆柱体" },
  "圆锥 (Cone)": { category: "模型", name: "圆锥体" },
  "曲面片": { category: "模型", name: "曲线面片" },
  "参数化线条 (实线/虚线/线段组)": { category: "模型", name: "实线" },
  "植被笔刷 (柳树/垂柳)": { category: "模型", name: "柳树" },
  "数字建筑体块": { category: "模型", name: "高层建筑" },
}

export async function insertTwin3DPreset(
  page: Page,
  categoryLabel: string,
  presetName: string,
): Promise<void> {
  const aliased = LEGACY_TWIN_3D_PRESET_ALIASES[presetName]
  const effectiveCategory = aliased?.category ?? categoryLabel
  const effectivePresetName = aliased?.name ?? presetName
  const isMaterial =
    effectiveCategory === "材质" && !/AO\s*区域|贴花/.test(effectivePresetName)
  const tablist = page.locator('[role="tablist"][aria-label="3D图层视图"]');
  if ((await tablist.count()) > 0 && (await tablist.isVisible())) {
    const targetTabName = isMaterial ? "材质" : "场景";
    const targetTab = tablist.getByRole("tab", { name: targetTabName, exact: true }).first();
    if ((await targetTab.count()) > 0 && (await targetTab.getAttribute("aria-selected")) !== "true") {
      await targetTab.click();
    }
  }

  const targetTree = isMaterial
    ? page.locator('div[role="tree"][aria-label="3D材质列表"]')
    : page.locator('div[role="tree"][aria-label="3D模型图层"]');
  const treeLabel = isMaterial ? "3D材质列表" : "3D模型图层";
  await expect(targetTree).toBeVisible();
  const beforeCount = await targetTree.locator('[role="treeitem"]').count();

  if (presetName === "变换组 (TransformGroup)" || presetName === "模型组") {
    const modelsFolder = targetTree
      .locator('[role="treeitem"]')
      .filter({ hasText: /^模型层/ })
      .first();
    await expect(modelsFolder).toBeVisible();
    await modelsFolder.click({ button: "right" });
    const createGroupItem = page.getByRole("menuitem", { name: /^新建模型组$/ }).first();
    await expect(createGroupItem).toBeVisible();
    await createGroupItem.click();
    await expect
      .poll(async () => targetTree.locator('[role="treeitem"]').count(), {
        timeout: 10_000,
        message: `Expected ${treeLabel} item count to increase after creating 模型组`,
      })
      .toBeGreaterThan(beforeCount);
    await waitForAnimationFrames(page, 3);
    return;
  }

  if (presetName === "GLTF 剪辑动画") {
    const clipLocator = targetTree.locator('[role="treeitem"]').filter({ hasText: /GLTF 剪辑动画/ });
    if ((await clipLocator.count()) === 0) {
      const expandBtns = targetTree.locator('[role="treeitem"] button[aria-label^="展开"]');
      const nExpand = await expandBtns.count();
      for (let i = 0; i < nExpand; i += 1) {
        await expandBtns.nth(i).click().catch(() => {});
      }
    }
    await expect(clipLocator.first()).toBeVisible();
    await waitForAnimationFrames(page, 2);
    return;
  }

  if (
    effectivePresetName === "路径动画" ||
    effectivePresetName === "分层动画" ||
    effectivePresetName === "爆炸动画"
  ) {
    const selectedItem = targetTree.locator('[role="treeitem"][aria-selected="true"]').first();
    const selectedText = ((await selectedItem.textContent().catch(() => "")) ?? "").trim();
    const isBlockedSelection =
      (await selectedItem.count()) === 0 ||
      /^(?:场景|天空|相机|模型层|形状|标绘层|全景层|地表|地面|动效|粒子特效|动画层|功能区域|灯光)/.test(selectedText);
    if (isBlockedSelection) {
      const candidates = targetTree.locator('[role="treeitem"]');
      const nCandidates = await candidates.count();
      for (let i = 0; i < nCandidates; i += 1) {
        const cand = candidates.nth(i);
        const text = ((await cand.textContent().catch(() => "")) ?? "").trim();
        if (
          text.length > 0 &&
          !/^(?:场景|天空|相机|模型层|形状|标绘层|全景层|地表|地面|动效|粒子特效|动画层|功能区域|灯光|默认视角|鸟瞰相机|跟随相机|漫游相机|第一人称相机|GLTF 剪辑动画)/.test(
            text,
          )
        ) {
          const selectBtn = cand
            .locator(
              'button:not([aria-label^="展开"]):not([aria-label^="收起"]):not([aria-label^="隐藏"]):not([aria-label^="显示"]):not([aria-label^="锁定"]):not([aria-label^="解锁"]):not([aria-label^="删除"])',
            )
            .first();
          if ((await selectBtn.count()) > 0 && (await selectBtn.isVisible())) {
            await selectBtn.click();
          } else {
            await cand.click();
          }
          await waitForAnimationFrames(page, 2);
          break;
        }
      }
    }
  }

  const popup = await selectTwin3DCategory(page, effectiveCategory);
  const presetRe = new RegExp(`^${escapeRegExp(effectivePresetName)}$`);
  const cardBtn = popup
    .locator("button.mold")
    .filter({ has: page.locator("span", { hasText: presetRe }) })
    .first();

  if ((await cardBtn.count()) === 0) {
    const subButtons = popup.locator('nav[aria-label="3D二级分类"] button');
    const subCount = await subButtons.count();
    for (let i = 0; i < subCount; i += 1) {
      await subButtons.nth(i).click();
      if ((await cardBtn.count()) > 0) {
        break;
      }
    }
  }

  await expect(cardBtn).toBeAttached();
  await cardBtn.scrollIntoViewIfNeeded();
  await expect(cardBtn).toBeVisible();
  await cardBtn.dblclick();

  if (effectivePresetName === "地形") {
    const terrainModal = page
      .getByRole("dialog")
      .filter({ has: page.getByRole("heading", { name: /^地形$/ }) })
      .last();
    await terrainModal.waitFor({ state: "visible", timeout: 3_000 }).catch(() => {});
    if (await terrainModal.isVisible().catch(() => false)) {
      await terrainModal.getByRole("button", { name: "确定", exact: true }).click();
      await expect(terrainModal).toBeHidden();
    }
  }

  await expect
    .poll(async () => targetTree.locator('[role="treeitem"]').count(), {
      timeout: 10_000,
      message: `Expected ${treeLabel} item count to increase after inserting preset "${presetName}"`,
    })
    .toBeGreaterThan(beforeCount);

  await waitForAnimationFrames(page, 3);
}

async function resolveCanvasCenter(
  page: Page,
  selector: string,
): Promise<{ x: number; y: number; width: number; height: number; left: number; top: number }> {
  const canvas = page.locator(selector).first();
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  if (!box || box.width <= 0 || box.height <= 0) {
    const boxDesc = box ? `${box.width}x${box.height}@(${box.x},${box.y})` : "null";
    throw new Error(`Canvas ${selector} has invalid bounding box: ${boxDesc}`);
  }
  return {
    x: box.x + box.width * 0.5,
    y: box.y + box.height * 0.5,
    width: box.width,
    height: box.height,
    left: box.x,
    top: box.y,
  };
}

export async function orbit3DCanvas(
  page: Page,
  dx: number,
  dy: number,
  selectorOrOptions:
    | string
    | { selector?: string; xRatio?: number; yRatio?: number; altKey?: boolean } = "canvas[data-engine]",
  maybeOptions?: { xRatio?: number; yRatio?: number; altKey?: boolean },
): Promise<void> {
  const opts =
    typeof selectorOrOptions === "string"
      ? { selector: selectorOrOptions, ...maybeOptions }
      : selectorOrOptions;
  const selector = opts.selector ?? "canvas[data-engine]";
  const rect = await resolveCanvasCenter(page, selector);
  const startX =
    opts.xRatio !== undefined ? rect.left + rect.width * clamp(opts.xRatio, 0.01, 0.99) : rect.x;
  const startY =
    opts.yRatio !== undefined ? rect.top + rect.height * clamp(opts.yRatio, 0.01, 0.99) : rect.y;

  if (opts.altKey) {
    await page.keyboard.down("Alt");
  }
  try {
    await page.mouse.move(startX, startY);
    await page.mouse.down({ button: "left" });
    await page.mouse.move(startX + dx, startY + dy, { steps: 10 });
    await page.mouse.up({ button: "left" });
  } finally {
    if (opts.altKey) {
      await page.keyboard.up("Alt");
    }
  }
  await waitForAnimationFrames(page, 3);
}

export async function pan3DCanvas(
  page: Page,
  dx: number,
  dy: number,
  selector = "canvas[data-engine]",
): Promise<void> {
  const center = await resolveCanvasCenter(page, selector);
  await page.mouse.move(center.x, center.y);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(center.x + dx, center.y + dy, { steps: 10 });
  await page.mouse.up({ button: "right" });
  await waitForAnimationFrames(page, 3);
}

export async function dolly3DCanvas(
  page: Page,
  deltaY: number,
  selector = "canvas[data-engine]",
): Promise<void> {
  const center = await resolveCanvasCenter(page, selector);
  await page.mouse.move(center.x, center.y);
  await page.mouse.wheel(0, deltaY);
  await waitForAnimationFrames(page, 3);
}

export async function clickCanvasPoint(
  page: Page,
  xRatio: number,
  yRatio: number,
  button: "left" | "right" | "middle" = "left",
  selector = "canvas[data-engine]",
): Promise<void> {
  const rect = await resolveCanvasCenter(page, selector);
  const clampedX = rect.left + rect.width * clamp(xRatio, 0.01, 0.99);
  const clampedY = rect.top + rect.height * clamp(yRatio, 0.01, 0.99);
  await page.mouse.click(clampedX, clampedY, { button });
  await waitForAnimationFrames(page, 2);
}

export function assertCanvasRegionMutated(
  beforePng: Buffer,
  afterPng: Buffer,
  region: CanvasRegion,
  minDiffRatio = 0.001,
): CanvasDiffResult {
  const before = PNG.sync.read(beforePng);
  const after = PNG.sync.read(afterPng);

  if (before.width !== after.width || before.height !== after.height) {
    const totalPixels = Math.max(before.width * before.height, after.width * after.height);
    return { diffPixels: totalPixels, totalPixels, diffRatio: 1 };
  }

  const x0 = clamp(Math.floor(before.width * region.xRatio), 0, before.width);
  const y0 = clamp(Math.floor(before.height * region.yRatio), 0, before.height);
  const x1 = clamp(Math.ceil(before.width * (region.xRatio + region.wRatio)), x0, before.width);
  const y1 = clamp(Math.ceil(before.height * (region.yRatio + region.hRatio)), y0, before.height);

  const regionWidth = x1 - x0;
  const regionHeight = y1 - y0;
  const totalPixels = regionWidth * regionHeight;
  const regionDesc = `(${region.xRatio},${region.yRatio},${region.wRatio}x${region.hRatio})`;
  if (totalPixels <= 0) {
    throw new Error(`Invalid canvas crop region ${regionDesc} on ${before.width}x${before.height}`);
  }

  let diffPixels = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const idx = (y * before.width + x) * 4;
      const delta =
        Math.abs((before.data[idx] ?? 0) - (after.data[idx] ?? 0)) +
        Math.abs((before.data[idx + 1] ?? 0) - (after.data[idx + 1] ?? 0)) +
        Math.abs((before.data[idx + 2] ?? 0) - (after.data[idx + 2] ?? 0)) +
        Math.abs((before.data[idx + 3] ?? 0) - (after.data[idx + 3] ?? 0));
      if (delta > 8) {
        diffPixels += 1;
      }
    }
  }

  const diffRatio = diffPixels / totalPixels;
  expect(
    diffRatio,
    `Expected canvas region ${regionDesc} visual change >= ${minDiffRatio}, got ${diffRatio.toFixed(6)} (${diffPixels}/${totalPixels} pixels)`,
  ).toBeGreaterThanOrEqual(minDiffRatio);

  return { diffPixels, totalPixels, diffRatio };
}

export function computePngDiff(beforePng: Buffer, afterPng: Buffer): CanvasDiffResult {
  const before = PNG.sync.read(beforePng);
  const after = PNG.sync.read(afterPng);

  if (before.width !== after.width || before.height !== after.height) {
    const totalPixels = Math.max(before.width * before.height, after.width * after.height);
    return { diffPixels: totalPixels, totalPixels, diffRatio: 1 };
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

  return {
    diffPixels,
    totalPixels,
    diffRatio: totalPixels > 0 ? diffPixels / totalPixels : 0,
  };
}

export function computePngDiffRatio(beforePng: Buffer, afterPng: Buffer): number {
  return computePngDiff(beforePng, afterPng).diffRatio;
}

export async function assertCanvasAnimating(
  page: Page,
  intervalMs = 500,
  minDiffRatio = 0.001,
  selector = "canvas[data-engine]",
): Promise<CanvasDiffResult & { beforePng: Buffer; afterPng: Buffer }> {
  const beforePng = await captureCanvasPng(page, selector);
  if (intervalMs < 300) {
    await page.waitForTimeout(intervalMs);
    const afterPng = await captureCanvasPng(page, selector);
    const diff = assertCanvasMutated(beforePng, afterPng, minDiffRatio);
    return { ...diff, beforePng, afterPng };
  }

  const midMs = Math.floor(intervalMs * 0.45);
  await page.waitForTimeout(midMs);
  const midPng = await captureCanvasPng(page, selector);
  await page.waitForTimeout(intervalMs - midMs);
  const afterPng = await captureCanvasPng(page, selector);

  const fullDiff = computePngDiff(beforePng, afterPng);
  if (fullDiff.diffRatio >= minDiffRatio) {
    return { ...fullDiff, beforePng, afterPng };
  }

  const firstHalfDiff = computePngDiff(beforePng, midPng);
  const secondHalfDiff = computePngDiff(midPng, afterPng);
  if (firstHalfDiff.diffRatio >= minDiffRatio && secondHalfDiff.diffRatio >= minDiffRatio) {
    return {
      diffPixels: Math.min(firstHalfDiff.diffPixels, secondHalfDiff.diffPixels),
      totalPixels: firstHalfDiff.totalPixels,
      diffRatio: Math.min(firstHalfDiff.diffRatio, secondHalfDiff.diffRatio),
      beforePng,
      afterPng,
    };
  }

  const diff = assertCanvasMutated(beforePng, afterPng, minDiffRatio);
  return { ...diff, beforePng, afterPng };
}

export function computeCanvasMeanLuminance(pngBuf: Buffer): CanvasLuminanceStats {
  const png = PNG.sync.read(pngBuf);
  const totalPixels = png.width * png.height;
  if (totalPixels === 0) {
    throw new Error("Cannot compute luminance of empty 0x0 PNG");
  }

  let sumLum = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;

  for (let idx = 0; idx < png.data.length; idx += 4) {
    const r = png.data[idx] ?? 0;
    const g = png.data[idx + 1] ?? 0;
    const b = png.data[idx + 2] ?? 0;
    sumR += r;
    sumG += g;
    sumB += b;
    sumLum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  return {
    meanLuminance: sumLum / totalPixels,
    meanR: sumR / totalPixels,
    meanG: sumG / totalPixels,
    meanB: sumB / totalPixels,
    totalPixels,
  };
}

export function assertCanvasGrayscale(
  pngBuf: Buffer,
  maxChannelSpread = 12,
): CanvasGrayscaleStats {
  const png = PNG.sync.read(pngBuf);
  const totalPixels = png.width * png.height;
  if (totalPixels === 0) {
    throw new Error("Cannot verify grayscale on empty 0x0 PNG");
  }

  let sumSpread = 0;
  let maxSpread = 0;
  let chromaticPixels = 0;

  for (let idx = 0; idx < png.data.length; idx += 4) {
    const r = png.data[idx] ?? 0;
    const g = png.data[idx + 1] ?? 0;
    const b = png.data[idx + 2] ?? 0;
    const spread = Math.max(Math.abs(r - g), Math.abs(g - b), Math.abs(r - b));
    sumSpread += spread;
    if (spread > maxSpread) {
      maxSpread = spread;
    }
    if (spread > maxChannelSpread) {
      chromaticPixels += 1;
    }
  }

  const meanSpread = sumSpread / totalPixels;
  const chromaticRatio = chromaticPixels / totalPixels;

  expect(
    meanSpread,
    `Expected grayscale canvas with mean channel spread <= ${maxChannelSpread}, got ${meanSpread.toFixed(2)}`,
  ).toBeLessThanOrEqual(maxChannelSpread);

  return { meanSpread, maxSpread, chromaticRatio };
}

export async function toggleDebugTelemetryHud(page: Page): Promise<Locator> {
  await page.keyboard.press("Control+.");
  await waitForAnimationFrames(page, 2);
  return page
    .locator(
      '[data-testid="debug-telemetry-hud"], [aria-label="3D 调试性能面板"], [aria-label="性能监控"], [aria-label="3D调试监控"], [aria-label="运行状态遥测"]',
    )
    .first();
}

export async function readTelemetryBar(page: Page): Promise<TelemetryBarReading> {
  const bar = page.locator('[aria-label="运行状态遥测"]').first();
  await expect(bar).toBeVisible();
  const rawText = (await bar.innerText()).replace(/\s+/g, " ").trim();

  const debugHud = page
    .locator(
      '[data-testid="debug-telemetry-hud"], [aria-label="3D 调试性能面板"], [aria-label="性能监控"], [aria-label="3D调试监控"]',
    )
    .first();
  const extraText =
    (await debugHud.count()) > 0 && (await debugHud.isVisible())
      ? (await debugHud.innerText()).replace(/\s+/g, " ").trim()
      : "";
  const combined = extraText ? `${extraText} ${rawText}` : rawText;

  const memMatch = combined.match(/内存[:：]\s*([^\n]+?(?:MB|GB|KB|--))/i);
  const compMatch = combined.match(/组件数[:：]\s*(\d+)\s*\/\s*(\d+)/);
  const fpsMatch = combined.match(/FPS\s*[:：]?\s*(\d+(?:\.\d+)?|--)/i);
  const dcMatch = combined.match(/(?:DrawCalls?|DC)\s*[:：]?\s*([\d,]+)/i);
  const vertMatch = combined.match(/(?:Vertices|Verts|顶点数)\s*[:：]?\s*([\d,]+)/i);
  const texMatch = combined.match(/(?:MaxTexture|Textures|Tex|纹理数)\s*[:：]?\s*([\d,]+)/i);
  const gpuMatch = combined.match(/(?:GPU(?:\s*\/\s*Backend)?|RenderMode|Light-?3D)\s*[:：]?\s*([A-Za-z0-9_-]+)/i);

  const fpsVal = fpsMatch?.[1] && fpsMatch[1] !== "--" ? Number(fpsMatch[1]) : null;
  const parseCount = (raw?: string): number | null => {
    if (raw === undefined) return null;
    const n = Number(raw.replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  };

  return {
    rawText: combined,
    memoryLabel: memMatch?.[1] ?? null,
    visibleCount: compMatch?.[1] !== undefined ? Number(compMatch[1]) : null,
    totalCount: compMatch?.[2] !== undefined ? Number(compMatch[2]) : null,
    fps: fpsVal !== null && Number.isFinite(fpsVal) ? fpsVal : null,
    drawCalls: parseCount(dcMatch?.[1]),
    vertices: parseCount(vertMatch?.[1]),
    textures: parseCount(texMatch?.[1]),
    gpuMode: gpuMatch?.[1] ?? null,
  };
}

export async function openPublishedAndWaitReady(
  context: BrowserContext,
  publishUrl: string,
  options: OpenPublishedOptions = {},
): Promise<OpenedPublishedPage> {
  const env = getRuntimeEnv();
  const targetUrl = publishUrl.startsWith("http")
    ? publishUrl
    : `${env.baseUrl}${publishUrl.startsWith("/") ? "" : "/"}${publishUrl}`;

  const pubPage = await context.newPage();
  const errorGate =
    options.attachGate === false ? null : attachErrorGate(pubPage, options.errorGateOptions);

  await pubPage.goto(targetUrl);

  if (options.password !== undefined) {
    const gate = pubPage.locator(".password-gate");
    if ((await gate.count()) > 0 && (await gate.isVisible())) {
      await gate.locator(".password-input").fill(options.password);
      await gate.locator('button[type="submit"].password-submit').click();
    }
  }

  const selector = options.canvasSelector ?? "canvas.scene[data-engine]";
  const canvas = await waitForCanvasReady(pubPage, selector, options.timeoutMs ?? 25_000);

  if (options.checkNonBlank !== false) {
    await assertCanvasNonBlank(pubPage, selector);
  }

  return { page: pubPage, canvas, errorGate };
}

export async function exportAndLoadOfflineDeployment(
  page: Page,
  context: BrowserContext,
  projectId: string,
  options: { password?: string } = {},
): Promise<OfflineDeploymentResult> {
  const env = getRuntimeEnv();
  const resp = await page.request.get(
    `${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}/deployment`,
    {
      headers: { Accept: FLATBUFFERS_CONTENT_TYPE },
    },
  );
  expect(resp.status(), "GET /api/projects/:id/deployment failed").toBe(200);
  const contentType = resp.headers()["content-type"] ?? "";
  expect(
    contentType.includes(FLATBUFFERS_CONTENT_TYPE) || contentType.includes("application/octet-stream"),
    `Expected FlatBuffers deployment binary content-type, got "${contentType}"`,
  ).toBe(true);

  const rawBytes = Buffer.from(await resp.body());
  const project = decodeDeploymentFb(rawBytes);

  const pubPage = await context.newPage();
  await pubPage.goto(`${env.baseUrl}/publish/`);
  const offlineLoader = pubPage.locator(".offline-loader");
  await expect(offlineLoader).toBeVisible({ timeout: 15_000 });

  const fileInput = pubPage.locator(".offline-file-input");
  await expect(fileInput).toBeAttached();
  await fileInput.setInputFiles({
    name: `${projectId}-deploy.dtpj`,
    mimeType: FLATBUFFERS_CONTENT_TYPE,
    buffer: rawBytes,
  });

  if (options.password !== undefined) {
    const gate = pubPage.locator(".password-gate");
    await gate.waitFor({ state: "visible", timeout: 5_000 }).catch(() => {});
    if ((await gate.count()) > 0 && (await gate.isVisible())) {
      await gate.locator(".password-input").fill(options.password);
      await gate.locator('button[type="submit"].password-submit').click();
    }
  }

  const canvas = await waitForCanvasReady(pubPage, "canvas.scene[data-engine]");
  await assertCanvasNonBlank(pubPage, "canvas.scene[data-engine]");

  return { page: pubPage, canvas, project, rawBytes };
}

export async function forceWebGl2Fallback(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      const navProto = Object.getPrototypeOf(navigator) as Record<string, unknown>;
      Object.defineProperty(navProto, "gpu", {
        get: () => undefined,
        configurable: true,
      });
    } catch {
      // ignore if prototype property is non-configurable
    }
    try {
      Object.defineProperty(navigator, "gpu", {
        value: undefined,
        configurable: true,
      });
    } catch {
      // ignore
    }
  });
}

const DEFAULT_MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1";

export async function mockMobileBrowserUA(
  context: BrowserContext,
  userAgent = DEFAULT_MOBILE_UA,
): Promise<void> {
  await context.setExtraHTTPHeaders({
    "User-Agent": userAgent,
  });
  await context.addInitScript((ua) => {
    try {
      Object.defineProperty(navigator, "userAgent", {
        get: () => ua,
        configurable: true,
      });
      Object.defineProperty(navigator, "platform", {
        get: () => "iPhone",
        configurable: true,
      });
      Object.defineProperty(navigator, "maxTouchPoints", {
        get: () => 5,
        configurable: true,
      });
    } catch {
      // ignore if property override fails
    }
  }, userAgent);
}

export function getFirstKitTemplatePath(family?: string): string {
  if (!fs.existsSync(KITS_TEMPLATES_DIR)) {
    throw new Error(`Kit templates directory not found: ${KITS_TEMPLATES_DIR}`);
  }

  const allJson = fs
    .readdirSync(KITS_TEMPLATES_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort();

  const matching = family
    ? allJson.filter((name) => name.startsWith(`${family}-`) || name === `${family}.json`)
    : allJson;

  if (matching.length === 0) {
    throw new Error(
      `No kit templates found in ${KITS_TEMPLATES_DIR}${family ? ` for family "${family}"` : ""}`,
    );
  }

  for (const filename of matching) {
    const fullPath = path.join(KITS_TEMPLATES_DIR, filename);
    const raw = fs.readFileSync(fullPath, "utf8");
    if (raw.includes("widget.3d.city-builder")) {
      return fullPath;
    }
  }

  const fallback = matching[0];
  if (!fallback) {
    throw new Error(`No fallback kit template found for family "${family ?? ""}"`);
  }
  return path.join(KITS_TEMPLATES_DIR, fallback);
}

export function getFirst3DKitTemplatePath(family?: string): string {
  if (!fs.existsSync(KITS_TEMPLATES_DIR)) {
    throw new Error(`Kit templates directory not found: ${KITS_TEMPLATES_DIR}`);
  }

  const allJson = fs
    .readdirSync(KITS_TEMPLATES_DIR)
    .filter((name) => name.endsWith(".json"))
    .sort();

  const matching = family
    ? allJson.filter((name) => name.startsWith(`${family}-`) || name === `${family}.json`)
    : allJson;

  for (const filename of matching) {
    const fullPath = path.join(KITS_TEMPLATES_DIR, filename);
    const raw = fs.readFileSync(fullPath, "utf8");
    if (raw.includes("widget.3d.city-builder")) {
      return fullPath;
    }
  }

  throw new Error(
    `No widget.3d.city-builder kit template found${family ? ` for family "${family}"` : ""}. Valid 3D families: china-red, glazed-gold, spring-blue, star-blue, violet`,
  );
}

export const INSPECTOR_FIELD_ROW_SELECTOR = '.panel-row, [data-slot="field"], fieldset';

const LEGACY_TREE_PATTERN_ALIASES: readonly [RegExp, string][] = [
  [/体积聚光灯/, "聚光灯"],
  [/点光源/, "点光源"],
  [/锥形粒子/, "喷泉"],
  [/点状粒子/, "白炽燃烧"],
  [/分层建筑动画/, "分层动画"],
  [/路径动画/, "路径动画"],
  [/爆炸动画/, "爆炸动画"],
  [/轮播动画/, "轮播动画"],
  [/商务男性/, "工作人员\\(第3人称\\)"],
  [/湖泊水体/, "湖泊"],
  [/河流水体/, "河流"],
  [/程序化地形/, "地形"],
  [/立方体/, "正方体"],
  [/变换组/, "模型组"],
]

export async function select3DTreeNode(page: Page, namePattern: RegExp): Promise<Locator> {
  const aliasExtras = LEGACY_TREE_PATTERN_ALIASES.filter(([re]) => re.test(namePattern.source)).map(
    ([, mapped]) => mapped,
  )
  const effectivePattern =
    aliasExtras.length > 0
      ? new RegExp(`(?:${namePattern.source})|(?:${aliasExtras.join("|")})`, namePattern.flags)
      : namePattern
  const tree3d = page.locator('div[role="tree"][aria-label="3D模型图层"]');
  if (!(await tree3d.isVisible())) {
    const sceneTab = page
      .locator('[role="tablist"][aria-label="3D图层视图"]')
      .getByRole("tab", { name: "场景", exact: true })
      .first();
    if ((await sceneTab.count()) > 0 && (await sceneTab.isVisible())) {
      await sceneTab.click();
    }
  }
  await expect(tree3d).toBeVisible();
  const byButton = tree3d
    .locator('[role="treeitem"]')
    .filter({ has: page.locator("button").filter({ hasText: effectivePattern }) });
  const byTreeItem = tree3d.locator('[role="treeitem"]').filter({ hasText: effectivePattern });
  const matchesSceneRoot = new RegExp(
    namePattern.source,
    namePattern.flags.replace("g", ""),
  ).test("场景");
  const sceneRoot = tree3d
    .locator('[role="treeitem"][aria-level="1"]')
    .filter({ hasText: /(^|·\s*)场景$/ });
  const node = (
    matchesSceneRoot ? byButton.or(sceneRoot).or(byTreeItem) : byButton.or(byTreeItem)
  ).first();
  if ((await node.count()) === 0) {
    const expandBtns = tree3d.locator('[role="treeitem"] button[aria-label^="展开"]');
    const nExpand = await expandBtns.count();
    for (let i = 0; i < nExpand; i += 1) {
      await expandBtns.nth(i).click().catch(() => {});
    }
  }
  await node.scrollIntoViewIfNeeded();
  await expect(node).toBeVisible();
  const selectBtn = node
    .locator(
      'button:not([aria-label^="展开"]):not([aria-label^="收起"]):not([aria-label^="隐藏"]):not([aria-label^="显示"]):not([aria-label^="锁定"]):not([aria-label^="解锁"]):not([aria-label^="删除"])',
    )
    .first();
  if ((await selectBtn.count()) > 0 && (await selectBtn.isVisible())) {
    await selectBtn.click();
    if ((await node.getAttribute("aria-selected")) !== "true") {
      await waitForAnimationFrames(page, 1);
      await selectBtn.click();
    }
  } else {
    await node.click();
  }
  await waitForAnimationFrames(page, 2);
  return node;
}

export async function frame3DCamera(
  page: Page,
  position: readonly [number, number, number] = [11, 8.5, 13],
  target: readonly [number, number, number] = [0, 0.7, 0],
): Promise<void> {
  await select3DTreeNode(page, /主相机|鸟瞰相机/);
  const panel = getRightPanel(page);
  const poseSection = await expandInspectorSection(panel, /^相机位姿$/);
  await setFieldVec3(poseSection, /^相机位置/, position);
  await setFieldVec3(poseSection, /^观察目标/, target);
  await waitForAnimationFrames(page, 3);
}

export async function createNew3DMaterial(page: Page): Promise<string> {
  const matTab = page
    .getByRole("tab", { name: "材质", exact: true })
    .or(page.getByRole("button", { name: "材质", exact: true }))
    .first();
  await matTab.click();
  const matTree = page.locator('div[role="tree"][aria-label="3D材质列表"]');
  await expect(matTree).toBeVisible();
  const beforeCount = await matTree.locator('[role="treeitem"]').count();
  await page.getByRole("button", { name: /新建材质|添加材质/ }).first().click();
  await expect
    .poll(async () => matTree.locator('[role="treeitem"]').count(), { timeout: 5_000 })
    .toBeGreaterThan(beforeCount);
  const selectedItem = matTree.locator('[role="treeitem"][aria-selected="true"]').first();
  const targetItem =
    (await selectedItem.count()) > 0 ? selectedItem : matTree.locator('[role="treeitem"]').last();
  const label = ((await targetItem.locator("button span.truncate").first().textContent()) ?? "").trim();
  expect(label).toBeTruthy();
  return label;
}

export async function select3DMaterial(page: Page, namePattern: RegExp): Promise<Locator> {
  const matTree = page.locator('div[role="tree"][aria-label="3D材质列表"]');
  if (!(await matTree.isVisible())) {
    const matTab = page
      .locator('[role="tablist"][aria-label="3D图层视图"]')
      .getByRole("tab", { name: "材质", exact: true })
      .or(page.getByRole("tab", { name: "材质", exact: true }))
      .or(page.getByRole("button", { name: "材质", exact: true }))
      .first();
    if ((await matTab.count()) > 0 && (await matTab.isVisible())) {
      await matTab.click();
    }
  }
  await expect(matTree).toBeVisible();
  const item = matTree
    .locator('[role="treeitem"]')
    .filter({
      has: page.locator('button:not([aria-label^="删除"])').filter({ hasText: namePattern }),
    })
    .first();
  await item.scrollIntoViewIfNeeded();
  await expect(item).toBeVisible();
  const selectBtn = item.locator('button:not([aria-label^="删除"])').first();
  if ((await selectBtn.count()) > 0 && (await selectBtn.isVisible())) {
    await selectBtn.click();
  } else {
    await item.click();
  }
  await waitForAnimationFrames(page, 2);
  return item;
}

export async function selectBoardLayer(page: Page, namePattern: RegExp): Promise<void> {
  const boardTree = page.locator('div[role="tree"][aria-label="看板图层"]');
  await expect(boardTree).toBeVisible();
  const item = boardTree.locator('[role="treeitem"]').filter({ hasText: namePattern }).first();
  await item.scrollIntoViewIfNeeded();
  await expect(item).toBeVisible();
  await item.click();
  await waitForAnimationFrames(page, 2);
}

export async function selectRightPanelTab(
  page: Page,
  tabName: "样式" | "交互" | "数据" | "代码",
): Promise<Locator> {
  const panel = getRightPanel(page);
  await expect(panel).toBeVisible();
  const tab = panel
    .getByRole("tab", { name: tabName, exact: true })
    .or(panel.locator(".tabs").getByText(tabName, { exact: true }))
    .first();
  await expect(tab).toBeVisible();
  await tab.click();
  return panel;
}

export async function expandInspectorSection(panel: Locator, titlePattern: RegExp): Promise<Locator> {
  const trigger = panel
    .locator('[data-slot="collapsible-trigger"]')
    .filter({ hasText: titlePattern })
    .first();
  await trigger.scrollIntoViewIfNeeded();
  await expect(trigger).toBeVisible();
  if ((await trigger.getAttribute("data-state")) !== "open") {
    await trigger.click();
    await expect(trigger).toHaveAttribute("data-state", "open");
  }
  return trigger.locator('xpath=ancestor::*[@data-slot="collapsible"][1]');
}

export async function setFieldNumber(
  scope: Locator,
  labelPattern: RegExp,
  value: string,
): Promise<void> {
  const input = scope
    .getByRole("spinbutton", { name: labelPattern })
    .or(scope.getByRole("textbox", { name: labelPattern }))
    .or(
      scope
        .locator('input[type="number"], input[type="text"], input:not([type])')
        .and(scope.getByLabel(labelPattern)),
    )
    .or(
      scope
        .locator(INSPECTOR_FIELD_ROW_SELECTOR)
        .filter({ hasText: labelPattern })
        .locator('input[type="number"], input[type="text"], input:not([type])'),
    )
    .first();
  await input.scrollIntoViewIfNeeded();
  await expect(input).toBeVisible();
  await input.fill(value);
  await input.press("Enter");
  await input.blur();
  await waitForAnimationFrames(scope.page(), 2);
}

export async function setFieldText(
  scope: Locator,
  labelPattern: RegExp,
  value: string,
): Promise<void> {
  const input = scope
    .getByRole("textbox", { name: labelPattern })
    .or(
      scope
        .locator('input[type="text"], input:not([type]), textarea')
        .and(scope.getByLabel(labelPattern)),
    )
    .or(
      scope
        .locator(INSPECTOR_FIELD_ROW_SELECTOR)
        .filter({ hasText: labelPattern })
        .locator('input[type="text"], input:not([type]), textarea'),
    )
    .first();
  await input.scrollIntoViewIfNeeded();
  await expect(input).toBeVisible();
  await input.fill(value);
  await input.press("Enter");
  await input.blur();
  await waitForAnimationFrames(scope.page(), 2);
}

function stripAnchors(pattern: RegExp): string {
  return pattern.source.replace(/^\^/, "").replace(/\$$/, "");
}

export async function setFieldRange(
  scope: Locator,
  labelPattern: RegExp,
  minValue: number | string | null | undefined,
  maxValue?: number | string | null,
): Promise<void> {
  const sides: Array<{
    suffix: "最小" | "最大";
    idx: number;
    raw: number | string | null | undefined;
  }> = [
    { suffix: "最小", idx: 0, raw: minValue },
    { suffix: "最大", idx: 1, raw: maxValue },
  ];
  const stripped = stripAnchors(labelPattern);
  const hasStart = labelPattern.source.startsWith("^");
  const prefix = hasStart ? "^" : "";

  for (const side of sides) {
    if (side.raw === null || side.raw === undefined) continue;
    const val = String(side.raw);
    const sidePattern = new RegExp(
      `${prefix}(?:${stripped})\\s*${side.suffix}$`,
      labelPattern.flags,
    );
    const rowInput = scope
      .locator(INSPECTOR_FIELD_ROW_SELECTOR)
      .filter({ hasText: labelPattern })
      .locator('input[type="number"], input[type="text"], input:not([type])')
      .nth(side.idx);
    const input = scope
      .getByRole("spinbutton", { name: sidePattern })
      .or(
        scope
          .locator('input[type="number"], input[type="text"], input:not([type])')
          .and(scope.getByLabel(sidePattern)),
      )
      .or(rowInput)
      .first();
    await input.scrollIntoViewIfNeeded();
    await expect(input).toBeVisible();
    await input.fill(val);
    await input.press("Enter");
    await input.blur();
  }
  await waitForAnimationFrames(scope.page(), 2);
}

export async function setFieldVec3(
  scope: Locator,
  labelPattern: RegExp,
  values: readonly [
    number | string | null | undefined,
    number | string | null | undefined,
    number | string | null | undefined,
  ],
): Promise<void> {
  const axes = ["X", "Y", "Z"] as const;
  const stripped = stripAnchors(labelPattern);
  const hasStart = labelPattern.source.startsWith("^");
  const prefix = hasStart ? "^" : "";

  for (let idx = 0; idx < 3; idx += 1) {
    const raw = values[idx];
    if (raw === null || raw === undefined) continue;
    const axis = axes[idx]!;
    const val = String(raw);
    const axisPattern = new RegExp(`${prefix}(?:${stripped})\\s*${axis}$`, labelPattern.flags);
    const rowInput = scope
      .locator(INSPECTOR_FIELD_ROW_SELECTOR)
      .filter({ hasText: labelPattern })
      .locator('input[type="number"], input[type="text"], input:not([type])')
      .nth(idx);
    const input = scope
      .getByRole("spinbutton", { name: axisPattern })
      .or(
        scope
          .locator('input[type="number"], input[type="text"], input:not([type])')
          .and(scope.getByLabel(axisPattern)),
      )
      .or(rowInput)
      .first();
    await input.scrollIntoViewIfNeeded();
    await expect(input).toBeVisible();
    await input.fill(val);
    await input.press("Enter");
    await input.blur();
  }
  await waitForAnimationFrames(scope.page(), 2);
}

export async function setFieldColor(
  scope: Locator,
  labelPattern: RegExp,
  hex: string,
): Promise<void> {
  const stripped = stripAnchors(labelPattern);
  const hasStart = labelPattern.source.startsWith("^");
  const hasEnd = labelPattern.source.endsWith("$");
  const btnPattern = new RegExp(
    `${hasStart ? "^选择\\s*" : "选择\\s*"}(?:${stripped})${hasEnd ? "$" : ""}`,
    labelPattern.flags,
  );
  const trigger = scope
    .getByRole("button", { name: btnPattern })
    .or(
      scope
        .locator(INSPECTOR_FIELD_ROW_SELECTOR)
        .filter({
          has: scope.locator('label, [data-slot="field-label"]', { hasText: labelPattern }),
        })
        .locator('button[aria-label^="选择"]'),
    )
    .or(
      scope
        .locator(INSPECTOR_FIELD_ROW_SELECTOR)
        .filter({ hasText: labelPattern })
        .locator('button[aria-label^="选择"]'),
    )
    .first();
  await trigger.scrollIntoViewIfNeeded();
  await expect(trigger).toBeVisible();
  await trigger.click();
  const page = scope.page();
  const popover = page.locator('[data-slot="popover-content"]').last();
  await expect(popover).toBeVisible();
  const hexInput = popover
    .getByLabel("HEXA")
    .or(popover.locator('input[type="text"], input:not([type])'))
    .first();
  await expect(hexInput).toBeVisible();
  await hexInput.fill(hex);
  const confirmBtn = popover.getByRole("button", { name: "确定", exact: true }).first();
  if ((await confirmBtn.count()) > 0 && (await confirmBtn.isVisible())) {
    await confirmBtn.click();
  } else {
    await hexInput.press("Enter");
    await page.keyboard.press("Escape");
  }
  await expect(popover).toBeHidden();
  await waitForAnimationFrames(page, 2);
}

export async function setFieldSwitch(
  scope: Locator,
  labelPattern: RegExp,
  enabled: boolean,
): Promise<void> {
  const sw = scope
    .getByRole("switch", { name: labelPattern })
    .or(
      scope
        .locator(INSPECTOR_FIELD_ROW_SELECTOR)
        .filter({ hasText: labelPattern })
        .getByRole("switch"),
    )
    .first();
  await sw.scrollIntoViewIfNeeded();
  await expect(sw).toBeVisible();
  const checked = (await sw.getAttribute("aria-checked")) === "true";
  if (checked !== enabled) {
    await sw.click();
    await expect(sw).toHaveAttribute("aria-checked", enabled ? "true" : "false");
  }
  await waitForAnimationFrames(scope.page(), 2);
}

export async function selectFieldOption(
  scope: Locator,
  labelPattern: RegExp,
  optionText: string | RegExp,
): Promise<void> {
  const combo = scope
    .getByRole("combobox", { name: labelPattern })
    .or(
      scope
        .locator(INSPECTOR_FIELD_ROW_SELECTOR)
        .filter({ hasText: labelPattern })
        .getByRole("combobox"),
    )
    .first();
  const radioGroup = scope
    .getByRole("radiogroup", { name: labelPattern })
    .or(
      scope
        .locator(INSPECTOR_FIELD_ROW_SELECTOR)
        .filter({ hasText: labelPattern })
        .getByRole("radiogroup"),
    )
    .first();
  if ((await combo.count()) === 0 && (await radioGroup.count()) > 0) {
    await radioGroup.scrollIntoViewIfNeeded();
    await expect(radioGroup).toBeVisible();
    const radioBtn = radioGroup.getByRole("radio", { name: optionText }).first();
    await expect(radioBtn).toBeVisible();
    await radioBtn.click();
    await waitForAnimationFrames(scope.page(), 2);
    return;
  }
  await combo.scrollIntoViewIfNeeded();
  await expect(combo).toBeVisible();
  await combo.click();
  const option = scope.page().getByRole("option", { name: optionText }).first();
  await expect(option).toBeVisible();
  await option.click();
  await waitForAnimationFrames(scope.page(), 2);
}

export async function expandSkySubbox(scope: Locator, subboxId: string): Promise<Locator> {
  const subbox = scope.getByTestId(`sky-subbox-${subboxId}`).first();
  await subbox.scrollIntoViewIfNeeded();
  await expect(subbox).toBeVisible();
  const toggleBtn = subbox.locator("> button[aria-expanded]").first();
  if ((await toggleBtn.getAttribute("aria-expanded")) !== "true") {
    await toggleBtn.click();
    await expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
  }
  return subbox;
}

export async function setSkyTextureUrl(
  scope: Locator,
  label: string,
  url: string,
): Promise<void> {
  const urlInput = scope.getByRole("textbox", { name: label, exact: true }).first();
  if (!(await urlInput.isVisible().catch(() => false))) {
    const modeTrigger = scope
      .getByRole("button", { name: `${label}输入方式`, exact: true })
      .first();
    await modeTrigger.scrollIntoViewIfNeeded();
    await expect(modeTrigger).toBeVisible();
    await modeTrigger.click();
    const urlMenuItem = scope
      .page()
      .getByRole("menuitem", { name: "输入网络链接", exact: true })
      .first();
    await expect(urlMenuItem).toBeVisible();
    await urlMenuItem.click();
  }
  await urlInput.scrollIntoViewIfNeeded();
  await expect(urlInput).toBeVisible();
  await urlInput.fill(url);
  await urlInput.press("Enter");
  await waitForAnimationFrames(scope.page(), 2);
}

export async function openTopMenu(page: Page, menuLabel: string): Promise<void> {
  const trigger = page
    .locator('[role="menubar"]')
    .getByRole("menuitem", { name: new RegExp(`^${escapeRegExp(menuLabel)}$`) })
    .first();
  await expect(trigger).toBeVisible();
  await trigger.click();
}

export async function saveProjectViaMenu(page: Page): Promise<void> {
  await openTopMenu(page, "项目");
  const saveItem = page.getByRole("menuitem", { name: /保存项目/ }).first();
  await expect(saveItem).toBeVisible();
  await expect(saveItem).toBeEnabled({ timeout: 15_000 });
  const patchPromise = page.waitForResponse(
    (res) => /\/api\/projects\/[^/]+$/.test(res.url()) && res.request().method() === "PATCH",
    { timeout: 15_000 },
  );
  await saveItem.click();
  const res = await patchPromise;
  expect(res.status(), "PATCH /api/projects/:id must return 200").toBe(200);
}
