import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { PNG } from "pngjs";
import {
  assertCanvasNonBlank,
  captureCanvasPng,
  cleanupProjects,
  clickCanvasPoint,
  computeCanvasMeanLuminance,
  computePngDiffRatio,
  create3DProject,
  enterTwin3DEditMode,
  exitTwin3DEditMode,
  getRightPanel,
  getRuntimeEnv,
  insertTwin3DPreset,
  openPublishedAndWaitReady,
  publishCurrentProject,
  saveProjectViaMenu,
  select3DTreeNode,
  selectRightPanelTab,
  setFieldNumber,
  setFieldSwitch,
  waitForCanvasReady,
} from "../support/twin3dOracles";

/**
 * 全景天空（摄影半球 | v4.7.14）端到端：资源库 7 个预置 → 3D 视口天空渲染 →
 * 全景层图层树 → 右侧检查器 → 强度 → 多层叠加 → 隐藏回退 → 代码 elementUID。
 * 通过真实画布像素断言渲染效果（而非仅 DOM）。
 */

const ARTIFACT_DIR = process.env.E2E_PANORAMA_ARTIFACT_DIR?.trim() || "";

function saveArtifact(name: string, png: Buffer): void {
  if (!ARTIFACT_DIR) return;
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
  fs.writeFileSync(path.join(ARTIFACT_DIR, name), png);
}

/**
 * 默认鸟瞰相机下地平线约在画布 21% 高度处，地面占据画面大部分；
 * 因此只统计地平线以上的天空带（避开左上角工具条）来判断天空颜色。
 */
function skyBandMean(pngBuf: Buffer): { r: number; g: number; b: number; lum: number } {
  const png = PNG.sync.read(pngBuf);
  const x0 = Math.floor(png.width * 0.1);
  const x1 = Math.floor(png.width * 0.95);
  const y0 = Math.floor(png.height * 0.06);
  const y1 = Math.floor(png.height * 0.18);
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * png.width + x) * 4;
      r += png.data[i] ?? 0;
      g += png.data[i + 1] ?? 0;
      b += png.data[i + 2] ?? 0;
      n += 1;
    }
  }
  const mr = r / n;
  const mg = g / n;
  const mb = b / n;
  return { r: mr, g: mg, b: mb, lum: 0.2126 * mr + 0.7152 * mg + 0.0722 * mb };
}

function fmtBand(band: ReturnType<typeof skyBandMean>): string {
  return `rgb=(${band.r.toFixed(0)},${band.g.toFixed(0)},${band.b.toFixed(0)}) lum=${band.lum.toFixed(1)}`;
}

function bandDistance(a: ReturnType<typeof skyBandMean>, b: ReturnType<typeof skyBandMean>): number {
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

function makeSolidPng(r: number, g: number, b: number, size = 64): Buffer {
  const png = new PNG({ width: size, height: size });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = r;
    png.data[i + 1] = g;
    png.data[i + 2] = b;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

async function closeLibraryPopup(page: Page): Promise<void> {
  const popup = page.locator('section[aria-label="组件库"]');
  if (await popup.isVisible().catch(() => false)) {
    await page.keyboard.press("Escape");
    await expect(popup).toBeHidden({ timeout: 5_000 });
  }
}

async function settledCanvas(page: Page, name: string, waitMs = 5_000): Promise<Buffer> {
  await closeLibraryPopup(page);
  await page.waitForTimeout(waitMs);
  const png = await captureCanvasPng(page);
  saveArtifact(name, png);
  return png;
}

test.describe("Tier 1 3D 全景天空 (摄影半球 | v4.7.14)", () => {
  const createdIds: string[] = [];

  test.beforeAll(async ({ request }) => {
    // 顺手清理上次内置浏览器人工探查残留的空测试项目（若已删除则忽略）。
    await request
      .delete(`${getRuntimeEnv().baseUrl}/api/projects/1301acfc-db49-4afc-94b9-d55176e06fb8`)
      .catch(() => {});
  });

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
  });

  test("renders panorama presets, stacks layers, falls back on hide, and wires inspector", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text().slice(0, 400));
    });
    page.on("pageerror", (err) => consoleErrors.push(`[pageerror] ${String(err).slice(0, 400)}`));

    await create3DProject(page, request, "blank-3d", "t1-pano-sky", { trackIds: createdIds });
    await enterTwin3DEditMode(page, "menu");
    await waitForCanvasReady(page);
    await expect(page.getByText("3D 渲染环境不可用")).toHaveCount(0);

    const basePng = await settledCanvas(page, "00_base.png", 3_000);
    const baseLum = computeCanvasMeanLuminance(basePng);

    // 1) 资源库 > 模型 > 模型库 > 全景天空：官方 7 个预置按序排在最前，且带真实缩略图。
    const nav3d = page.locator('nav[aria-label="三维模型分类"]');
    await nav3d.locator("button").filter({ hasText: /^模型$/ }).first().click();
    const popup = page.locator('section[aria-label="组件库"]');
    await expect(popup).toBeVisible();
    await popup
      .locator('nav[aria-label="3D二级分类"] button')
      .filter({ hasText: /^全景天空$/ })
      .first()
      .click();
    const cardNames = await popup.locator("button.mold span").allInnerTexts();
    const panoNames = cardNames.map((s) => s.trim()).filter(Boolean);
    expect(panoNames).toEqual(["晴空", "天空2", "天空3", "天空4", "天空5", "天空6", "天空7"]);
    const clearThumb = popup.locator('img[src="/kits/panorama/clear-thumb.webp"]').first();
    await expect(clearThumb).toBeVisible();
    await expect
      .poll(async () => clearThumb.evaluate((img) => (img as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);
    await closeLibraryPopup(page);

    // 2) 添加「晴空」：视口背景应明显变为摄影天空（偏蓝、更亮）。
    await insertTwin3DPreset(page, "模型", "晴空");
    const clearPng = await settledCanvas(page, "01_clear.png", 6_000);
    const clearLum = computeCanvasMeanLuminance(clearPng);
    const clearDiff = computePngDiffRatio(basePng, clearPng);
    console.log(
      `[pano] base lum=${baseLum.meanLuminance.toFixed(1)} rgb=(${baseLum.meanR.toFixed(0)},${baseLum.meanG.toFixed(0)},${baseLum.meanB.toFixed(0)}) | ` +
        `clear lum=${clearLum.meanLuminance.toFixed(1)} rgb=(${clearLum.meanR.toFixed(0)},${clearLum.meanG.toFixed(0)},${clearLum.meanB.toFixed(0)}) diff=${clearDiff.toFixed(3)}`,
    );
    expect(clearDiff).toBeGreaterThan(0.2);
    const baseSky = skyBandMean(basePng);
    const clearSky = skyBandMean(clearPng);
    console.log(`[pano] sky band base ${fmtBand(baseSky)} | clear ${fmtBand(clearSky)}`);
    // 晴空：地平线以上应为明显偏蓝的摄影天空（默认大气天空在此视角下偏暖黄）。
    expect(clearSky.b).toBeGreaterThan(clearSky.r + 15);

    // 3) 图层树：场景 > 全景层 > 晴空。
    const tree3d = page.locator('div[role="tree"][aria-label="3D模型图层"]');
    await expect(tree3d.locator('[role="treeitem"]').filter({ hasText: /全景层/ }).first()).toBeVisible();
    await select3DTreeNode(page, /^晴空$/);

    // 4) 右侧检查器：摄影半球 | v4.7.14 + 面包屑 + 样式字段（其他默认收起，展开后显示允许点击，无内置预设）。
    const panel = getRightPanel(page);
    await expect(panel.getByText(/摄影半球 \| v4\.7\.14/).first()).toBeVisible();
    await expect(panel.getByText("内置预设")).toHaveCount(0);
    for (const label of ["基础设置", "环境贴图类型", "贴图类型", "环境贴图强度", "摄影半球", "跟随相机", "其他"]) {
      await expect(panel.getByText(label, { exact: true }).first()).toBeVisible();
    }
    await panel.getByRole("button", { name: "其他" }).first().click();
    await expect(panel.getByText("允许点击", { exact: true }).first()).toBeVisible();
    await expect(panel.getByText("全景层").first()).toBeVisible();

    // 5) 环境贴图强度 1 → 0.2：天空应明显变暗。
    await setFieldNumber(panel, /环境贴图强度/, "0.2");
    const dimPng = await settledCanvas(page, "02_clear_dim.png", 3_000);
    const dimSky = skyBandMean(dimPng);
    console.log(`[pano] sky band dim ${fmtBand(dimSky)} (clear ${fmtBand(clearSky)})`);
    // 强度只缩放环境贴图（天空与 IBL），地面主要由太阳直射光照亮，故以天空带亮度判定。
    expect(dimSky.lum).toBeLessThan(clearSky.lum * 0.6);
    await setFieldNumber(panel, /环境贴图强度/, "1");
    const restoredPng = await settledCanvas(page, "03_clear_restored.png", 3_000);

    // 6) 叠加「天空6」：不替换晴空，视口切换为天空6。
    await insertTwin3DPreset(page, "模型", "天空6");
    const panoFolder = tree3d.locator('[role="treeitem"]');
    await expect(panoFolder.filter({ hasText: /^.*晴空$/ }).first()).toBeVisible();
    await expect(panoFolder.filter({ hasText: /^.*天空6$/ }).first()).toBeVisible();
    const sky6Png = await settledCanvas(page, "04_sky6.png", 6_000);
    const restoredSky = skyBandMean(restoredPng);
    const sky6Sky = skyBandMean(sky6Png);
    const sky6Dist = bandDistance(restoredSky, sky6Sky);
    console.log(`[pano] sky band restored ${fmtBand(restoredSky)} | sky6 ${fmtBand(sky6Sky)} dist=${sky6Dist.toFixed(1)}`);
    expect(sky6Dist).toBeGreaterThan(20);

    // 7) 隐藏天空6：回退显示晴空。
    const sky6Item = tree3d.locator('[role="treeitem"]').filter({ hasText: /天空6/ }).first();
    await sky6Item.hover();
    await sky6Item.getByRole("button", { name: "隐藏 天空6" }).click();
    const fallbackPng = await settledCanvas(page, "05_fallback_clear.png", 5_000);
    const fallbackSky = skyBandMean(fallbackPng);
    const fallbackVsClear = bandDistance(restoredSky, fallbackSky);
    const fallbackVsSky6 = bandDistance(sky6Sky, fallbackSky);
    console.log(
      `[pano] sky band fallback ${fmtBand(fallbackSky)} | vs clear=${fallbackVsClear.toFixed(1)} vs sky6=${fallbackVsSky6.toFixed(1)}`,
    );
    expect(fallbackVsClear).toBeLessThan(10);
    expect(fallbackVsClear).toBeLessThan(fallbackVsSky6);

    // 8) 代码 > 更多：名称 / 版本 / 三段 elementUID。
    await select3DTreeNode(page, /^晴空$/);
    await selectRightPanelTab(page, "代码");
    await expect(panel.getByText("摄影半球", { exact: true }).first()).toBeVisible();
    await expect(panel.getByText("4.7.14", { exact: true }).first()).toBeVisible();
    await expect(panel.getByText(/group-panorama/).first()).toBeAttached();

    const relevant = consoleErrors.filter((t) => /panic|unreachable|panorama|sky|wgpu/i.test(t));
    expect(relevant, relevant.join("\n")).toEqual([]);
  });

  test("supports allow-pick sky clicking, 6-face cubemap & video sky uploads, save/reload persistence, and preview/published rendering", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(300_000);
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text().slice(0, 400));
    });
    page.on("pageerror", (err) => consoleErrors.push(`[pageerror] ${String(err).slice(0, 400)}`));

    await create3DProject(page, request, "blank-3d", "t1-pano-full", { trackIds: createdIds });
    await enterTwin3DEditMode(page, "menu");
    await waitForCanvasReady(page);
    await expect(page.getByText("3D 渲染环境不可用")).toHaveCount(0);

    const defaultSky = skyBandMean(await settledCanvas(page, "06_default.png", 3_000));
    await insertTwin3DPreset(page, "模型", "晴空");
    const clearPng = await settledCanvas(page, "07_clear.png", 5_000);
    const clearSky = skyBandMean(clearPng);
    console.log(`[pano-full] default ${fmtBand(defaultSky)} | clear ${fmtBand(clearSky)}`);
    expect(clearSky.b).toBeGreaterThan(clearSky.r + 15);

    const tree3d = page.locator('div[role="tree"][aria-label="3D模型图层"]');
    const panel = getRightPanel(page);

    // Scenario A: 允许点击（默认开启可点选晴空；关闭后点击天空不再选中晴空）
    await select3DTreeNode(page, /^平面$/);
    await expect(panel.getByText(/摄影半球 \| v4\.7\.14/)).toHaveCount(0);
    await clickCanvasPoint(page, 0.55, 0.12);
    await expect(panel.getByText(/摄影半球 \| v4\.7\.14/).first()).toBeVisible({ timeout: 5_000 });

    const ensureOtherExpanded = async () => {
      const otherBtn = panel.getByRole("button", { name: /^其他$/ }).first();
      if ((await otherBtn.getAttribute("aria-expanded")) === "false") {
        await otherBtn.click();
      }
    };
    await ensureOtherExpanded();
    await setFieldSwitch(panel, /允许点击/, false);
    await select3DTreeNode(page, /^平面$/);
    await clickCanvasPoint(page, 0.55, 0.12);
    await page.waitForTimeout(500);
    await expect(panel.getByText(/摄影半球 \| v4\.7\.14/)).toHaveCount(0);

    await select3DTreeNode(page, /^晴空$/);
    await ensureOtherExpanded();
    await setFieldSwitch(panel, /允许点击/, true);

    // Scenario B: 6 面立方体贴图上传 → 清理回退 → 视频天空上传与渲染
    await panel
      .getByRole("radio", { name: "立方体贴图" })
      .or(panel.locator('[data-slot="toggle-group-item"]', { hasText: "立方体贴图" }))
      .first()
      .click();
    await panel.getByRole("button", { name: "列表布局" }).click();

    const cubeFaces = ["px", "py", "pz", "nx", "ny", "nz"] as const;
    for (let idx = 0; idx < cubeFaces.length; idx += 1) {
      const face = cubeFaces[idx]!;
      const faceGroupBtn = panel.getByRole("button", { name: `${face} 分组` });
      if ((await faceGroupBtn.getAttribute("aria-expanded")) === "false") {
        await faceGroupBtn.click();
      }
      const upResp = page.waitForResponse(
        (r) => r.url().includes("/api/project-assets") && r.request().method() === "POST",
        { timeout: 25_000 },
      );
      const [fc] = await Promise.all([
        page.waitForEvent("filechooser", { timeout: 10_000 }),
        panel.getByRole("button", { name: `上传${face} 贴图` }).click(),
      ]);
      await fc.setFiles({
        name: `cube-${face}.png`,
        mimeType: "image/png",
        buffer: makeSolidPng(20 + idx, 220, 60),
      });
      expect((await upResp).status()).toBe(200);
    }

    const cubePng = await settledCanvas(page, "08_cubemap_green.png", 5_000);
    const cubeSky = skyBandMean(cubePng);
    console.log(`[pano-full] cubemap green ${fmtBand(cubeSky)}`);
    expect(cubeSky.g).toBeGreaterThan(cubeSky.r + 50);
    expect(cubeSky.g).toBeGreaterThan(cubeSky.b + 35);

    await panel.getByRole("button", { name: "清理" }).click();
    const clearedPng = await settledCanvas(page, "09_cubemap_cleared.png", 4_000);
    const clearedSky = skyBandMean(clearedPng);
    console.log(
      `[pano-full] cubemap cleared ${fmtBand(clearedSky)} dist=${bandDistance(cubeSky, clearedSky).toFixed(1)}`,
    );
    expect(bandDistance(cubeSky, clearedSky)).toBeGreaterThan(50);

    await panel
      .getByRole("radio", { name: "单张贴图" })
      .or(panel.locator('[data-slot="toggle-group-item"]', { hasText: "单张贴图" }))
      .first()
      .click();
    await panel
      .getByRole("radio", { name: "视频" })
      .or(panel.locator('[data-slot="toggle-group-item"]', { hasText: "视频" }))
      .first()
      .click();

    const videoFixture = path.resolve(
      __dirname,
      "../../../backend\u200c/kits/assets/ada3991bd3be8ba62eb7f75808e3a9f367a3422b69d5a00c37d274ffe41a18a6.mp4",
    );
    expect(fs.existsSync(videoFixture)).toBe(true);
    const vUpResp = page.waitForResponse(
      (r) => r.url().includes("/api/project-assets") && r.request().method() === "POST",
      { timeout: 25_000 },
    );
    const [vfc] = await Promise.all([
      page.waitForEvent("filechooser", { timeout: 10_000 }),
      panel.getByRole("button", { name: "上传视频贴图" }).click(),
    ]);
    await vfc.setFiles(videoFixture);
    expect((await vUpResp).status()).toBe(200);
    await expect(panel.getByRole("button", { name: "上传视频贴图", exact: true })).toContainText(
      "/api/project-assets/",
    );

    const videoPng = await settledCanvas(page, "10_video_sky.png", 5_000);
    const videoSky = skyBandMean(videoPng);
    console.log(
      `[pano-full] video sky ${fmtBand(videoSky)} distVsDefault=${bandDistance(defaultSky, videoSky).toFixed(1)}`,
    );
    expect(bandDistance(defaultSky, videoSky)).toBeGreaterThan(15);

    // 切回图片模式并确保回到晴空（/kits/panorama/clear.webp）
    await panel
      .getByRole("radio", { name: "图片" })
      .or(panel.locator('[data-slot="toggle-group-item"]', { hasText: "图片" }))
      .first()
      .click();
    await page.waitForTimeout(3_000);

    // Scenario C: 保存后刷新页面重开
    await saveProjectViaMenu(page);
    await page.reload();
    await waitForCanvasReady(page);
    await enterTwin3DEditMode(page, "menu");
    await waitForCanvasReady(page);

    await expect(tree3d.locator('[role="treeitem"]').filter({ hasText: /全景层/ }).first()).toBeVisible();
    await expect(tree3d.locator('[role="treeitem"]').filter({ hasText: /晴空/ }).first()).toBeVisible();
    const reloadedPng = await settledCanvas(page, "11_reloaded_clear.png", 5_000);
    const reloadedSky = skyBandMean(reloadedPng);
    console.log(
      `[pano-full] reloaded ${fmtBand(reloadedSky)} distVsClear=${bandDistance(clearSky, reloadedSky).toFixed(1)}`,
    );
    expect(reloadedSky.b).toBeGreaterThan(reloadedSky.r + 15);
    expect(bandDistance(clearSky, reloadedSky)).toBeLessThan(15);

    // Scenario D: 编辑器内「预览」及独立 `/publish/?project=...` 发布页
    await exitTwin3DEditMode(page);
    await page.getByRole("button", { name: "预览", exact: true }).first().click();
    const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
    await expect(previewDialog).toBeVisible();
    const previewPng = await settledCanvas(page, "12_preview.png", 5_000);
    await assertCanvasNonBlank(page);
    const previewSky = skyBandMean(previewPng);
    console.log(`[pano-full] preview ${fmtBand(previewSky)}`);
    expect(previewSky.b).toBeGreaterThan(previewSky.r + 10);
    await previewDialog.getByRole("button", { name: "退出预览" }).click();
    await expect(previewDialog).toBeHidden();

    const pub = await publishCurrentProject(page);
    const opened = await openPublishedAndWaitReady(context, pub.publishPath);
    try {
      await opened.page.waitForTimeout(6_000);
      const pubPng = await captureCanvasPng(opened.page, "canvas.scene[data-engine]");
      saveArtifact("13_published.png", pubPng);
      const pubSky = skyBandMean(pubPng);
      console.log(`[pano-full] published ${fmtBand(pubSky)}`);
      expect(pubSky.b).toBeGreaterThan(pubSky.r + 10);
      opened.errorGate?.assertClean();
    } finally {
      opened.errorGate?.detach();
      await opened.page.close();
    }

    const relevant = consoleErrors.filter((t) => /panic|unreachable|panorama|sky|wgpu/i.test(t));
    expect(relevant, relevant.join("\n")).toEqual([]);
  });
});
