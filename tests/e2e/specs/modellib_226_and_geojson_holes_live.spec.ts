import fs from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { PNG } from "pngjs";
import {
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  clickCanvasPoint,
  create3DProject,
  enterTwin3DEditMode,
  forceWebGl2Fallback,
  frame3DCamera,
  openPublishedAndWaitReady,
  publishCurrentProject,
  saveProjectViaMenu,
  select3DTreeNode,
  selectTwin3DCategory,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const BACKEND_DIR = path.join(REPO_ROOT, "backend\u200c");

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function openModelSubCategory(page: Page, subCategory: string): Promise<Locator> {
  const popup = await selectTwin3DCategory(page, "模型");
  const subNav = popup.locator('nav[aria-label="3D二级分类"]');
  await expect(subNav).toBeVisible();
  const subBtn = subNav
    .locator("button")
    .filter({ has: page.locator("span", { hasText: new RegExp(`^${escapeRegExp(subCategory)}$`) }) })
    .first();
  await subBtn.scrollIntoViewIfNeeded();
  await expect(subBtn).toBeVisible();
  await subBtn.click();
  await waitForAnimationFrames(page, 2);
  return popup;
}

async function assertAllPopupThumbnailsLoaded(popup: Locator, maxSample = 160): Promise<number> {
  const imgs = popup.locator("button.mold img");
  const count = await imgs.count();
  expect(count).toBeGreaterThan(0);
  const checkCount = Math.min(count, maxSample);
  for (let i = 0; i < checkCount; i += 1) {
    const img = imgs.nth(i);
    await img.scrollIntoViewIfNeeded();
    await expect
      .poll(
        async () =>
          img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0),
        { timeout: 10_000 },
      )
      .toBe(true);
  }
  return count;
}

async function closeCatalogPopup(page: Page): Promise<void> {
  const popup = page.locator('[data-testid="twin3d-catalog-popup"]');
  if (await popup.isVisible().catch(() => false)) {
    await page.keyboard.press("Escape");
    await waitForAnimationFrames(page, 2);
  }
}

async function expandAll3DTree(page: Page): Promise<Locator> {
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
  for (let pass = 0; pass < 24; pass += 1) {
    const expandBtns = tree3d.locator('[role="treeitem"] button[aria-label^="展开"]');
    const count = await expandBtns.count();
    if (count === 0) break;
    await expandBtns.first().click({ timeout: 2_000 }).catch(() => {});
    await waitForAnimationFrames(page, 1);
  }
  return tree3d;
}

function measureDiffRatio(
  candidatePng: Buffer,
  baselinePng: Buffer,
  region?: { x0: number; y0: number; x1: number; y1: number },
): number {
  const before = PNG.sync.read(baselinePng);
  const after = PNG.sync.read(candidatePng);
  if (before.width !== after.width || before.height !== after.height) return 1;
  const xStart = region ? Math.max(0, Math.floor(before.width * region.x0)) : 0;
  const xEnd = region ? Math.min(before.width, Math.ceil(before.width * region.x1)) : before.width;
  const yStart = region ? Math.max(0, Math.floor(before.height * region.y0)) : 0;
  const yEnd = region
    ? Math.min(before.height, Math.ceil(before.height * region.y1))
    : before.height;
  const total = Math.max(0, xEnd - xStart) * Math.max(0, yEnd - yStart);
  if (total === 0) return 0;
  let diff = 0;
  for (let y = yStart; y < yEnd; y += 1) {
    for (let x = xStart; x < xEnd; x += 1) {
      const idx = (y * before.width + x) * 4;
      const delta =
        Math.abs((before.data[idx] ?? 0) - (after.data[idx] ?? 0)) +
        Math.abs((before.data[idx + 1] ?? 0) - (after.data[idx + 1] ?? 0)) +
        Math.abs((before.data[idx + 2] ?? 0) - (after.data[idx + 2] ?? 0)) +
        Math.abs((before.data[idx + 3] ?? 0) - (after.data[idx + 3] ?? 0));
      if (delta > 8) diff += 1;
    }
  }
  return diff / total;
}

function meanRgbInRegion(
  pngBuf: Buffer,
  region: { x0: number; y0: number; x1: number; y1: number },
): [number, number, number] {
  const img = PNG.sync.read(pngBuf);
  const xStart = Math.max(0, Math.floor(img.width * region.x0));
  const xEnd = Math.min(img.width, Math.ceil(img.width * region.x1));
  const yStart = Math.max(0, Math.floor(img.height * region.y0));
  const yEnd = Math.min(img.height, Math.ceil(img.height * region.y1));
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let y = yStart; y < yEnd; y += 1) {
    for (let x = xStart; x < xEnd; x += 1) {
      const idx = (y * img.width + x) * 4;
      r += img.data[idx] ?? 0;
      g += img.data[idx + 1] ?? 0;
      b += img.data[idx + 2] ?? 0;
      count += 1;
    }
  }
  if (count === 0) return [0, 0, 0];
  return [r / count, g / count, b / count];
}

function rgbDist(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

async function waitForCanvasSettle(page: Page): Promise<void> {
  let prevSettlePng = await captureCanvasPng(page);
  let settledTicks = 0;
  for (let s = 0; s < 16; s += 1) {
    await page.waitForTimeout(160);
    await waitForAnimationFrames(page, 4);
    const curSettlePng = await captureCanvasPng(page);
    const diff = measureDiffRatio(curSettlePng, prevSettlePng);
    prevSettlePng = curSettlePng;
    if (diff === 0 && s >= 3) {
      settledTicks += 1;
      if (settledTicks >= 2) break;
    } else {
      settledTicks = 0;
    }
  }
  await page.waitForTimeout(200);
  await waitForAnimationFrames(page, 5);
}

async function importGeoJsonMapViaModal(
  page: Page,
  fileName: string,
  geoJsonObj: Record<string, unknown>,
  heightStr = "1200",
): Promise<void> {
  const mapPopup = await openModelSubCategory(page, "3D地图");
  await mapPopup.locator("button.add-mold").first().click();

  const geoDialog = page.locator('[data-testid="map3d-geojson-import-dialog"]');
  await expect(geoDialog).toBeVisible();

  await geoDialog.locator("#map3d-geojson-height").fill(heightStr);
  await geoDialog
    .locator('input[type="file"][aria-label="上传GeoJson文件"]')
    .setInputFiles({
      name: fileName,
      mimeType: "application/geo+json",
      buffer: Buffer.from(JSON.stringify(geoJsonObj), "utf8"),
    });

  await geoDialog.getByRole("button", { name: /^导入$/ }).click();
  await expect(geoDialog).toHaveCount(0, { timeout: 20_000 });
  await closeCatalogPopup(page);

  // Dismiss optional 3D map origin prompt (`取消` keeps map at [0,0,0] cleanly).
  const cancelOriginBtn = page.getByRole("button", { name: /^取消$/ }).last();
  if (await cancelOriginBtn.isVisible({ timeout: 2_500 }).catch(() => false)) {
    await cancelOriginBtn.click();
  }
  await waitForAnimationFrames(page, 12);
}

test.describe("ModelLib 226/226 Live Patrol & 3D Map GeoJSON Inner Holes E2E", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("Item 1: Full 226/226 modellib .glb one-by-one real-browser patrol (equipment/traffic/people-animals/environment/industrial-kit) + WebGL2 & /publish/", async ({
    page,
    context,
    request,
  }, testInfo) => {
    test.setTimeout(720_000);
    const SHOT_DIR = path.join(testInfo.project.outputDir, "shots-modellib-226");
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const errorGate = attachErrorGate(page);
    try {
      const targetFolders = [
        { slug: "equipment", subCategory: "设备", expectedCount: 20 },
        { slug: "traffic", subCategory: "交通设施", expectedCount: 30 },
        { slug: "people-animals", subCategory: "人和动物", expectedCount: 15 },
        { slug: "environment", subCategory: "环境", expectedCount: 14 },
        { slug: "industrial-kit", subCategory: "工业套件", expectedCount: 147 },
      ] as const;

      const expectedModelLibGlbs = new Set<string>();
      for (const { slug, expectedCount } of targetFolders) {
        const dir = path.join(BACKEND_DIR, "kits", "modellib", "glb", slug);
        const files = fs.readdirSync(dir).filter((f) => f.endsWith(".glb"));
        expect(files.length, `disk .glb count in ${slug}`).toBe(expectedCount);
        for (const f of files) {
          expectedModelLibGlbs.add(`/kits/modellib/glb/${slug}/${f}`);
        }
      }
      expect(expectedModelLibGlbs.size).toBe(226);

      const fetchedGlbUrls = new Set<string>();
      let inFlightGlbCount = 0;
      page.on("request", (req) => {
        if (req.url().includes("/kits/modellib/glb/") && req.url().includes(".glb")) {
          inFlightGlbCount += 1;
        }
      });
      const onGlbDone = (urlStr: string, status?: number) => {
        if (urlStr.includes("/kits/modellib/glb/") && urlStr.includes(".glb")) {
          inFlightGlbCount = Math.max(0, inFlightGlbCount - 1);
          if (status !== undefined) {
            expect(status, `GLB HTTP status for ${urlStr}`).toBe(200);
            fetchedGlbUrls.add(new URL(urlStr).pathname);
          }
        }
      };
      page.on("response", (res) => onGlbDone(res.url(), res.status()));
      page.on("requestfailed", (req) => onGlbDone(req.url()));

      await create3DProject(page, request, "blank-3d", "modellib-226-live-patrol", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);

      // Collect all 226 cards across the 5 modellib secondary categories and verify every thumbnail loads
      const collectedCards: Array<{
        slug: string;
        subCategory: string;
        name: string;
        presetId: string;
      }> = [];
      const seenPresetIds = new Set<string>();

      for (const { slug, subCategory, expectedCount } of targetFolders) {
        const subPopup = await openModelSubCategory(page, subCategory);
        const thumbCount = await assertAllPopupThumbnailsLoaded(subPopup, expectedCount);
        expect(thumbCount, `thumbnails in ${subCategory}`).toBe(expectedCount);
        const cardsInSub = await subPopup.locator("button.mold").evaluateAll((els) =>
          els.map((el) => {
            const dt = new DataTransfer();
            const evt = new DragEvent("dragstart", {
              bubbles: true,
              cancelable: true,
              dataTransfer: dt,
            });
            el.dispatchEvent(evt);
            el.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: dt }));
            const presetId = dt.getData("application/x-dt-preset") || dt.getData("text/plain");
            const name = (el.textContent ?? "").replace(/VIP/g, "").trim();
            return { presetId, name };
          }),
        );
        expect(cardsInSub.length, `cards in ${subCategory}`).toBe(expectedCount);
        for (const item of cardsInSub) {
          expect(item.presetId, `presetId for ${subCategory} > ${item.name}`).toBeTruthy();
          if (!seenPresetIds.has(item.presetId)) {
            seenPresetIds.add(item.presetId);
            collectedCards.push({ slug, subCategory, name: item.name, presetId: item.presetId });
          }
        }
      }
      await closeCatalogPopup(page);
      expect(collectedCards.length).toBe(226);

      // Frame camera at a steady ~12m view so both small props and large industrial/environment models render visibly
      await frame3DCamera(page, [10, 7, 13], [0, 1.0, 0]);
      await waitForCanvasSettle(page);

      const canvas = page.locator("canvas").first();
      const cbox = await canvas.boundingBox();
      expect(cbox).toBeTruthy();
      const dropClientX = cbox!.x + cbox!.width * 0.5;
      const dropClientY = cbox!.y + cbox!.height * 0.54;

      const baselineTreeCount = await (await expandAll3DTree(page))
        .locator('[role="treeitem"]')
        .count();

      // Hide gizmo by selecting `场景` root before baseline capture
      await select3DTreeNode(page, /^场景$/);
      await waitForAnimationFrames(page, 6);
      const emptyBaselinePng = await captureCanvasPng(page);
      const modKey = process.platform === "darwin" ? "Meta" : "Control";

      const sampledShotsTaken = new Set<string>();
      for (const card of collectedCards) {
        const prevFetchedCount = fetchedGlbUrls.size;
        if (card.presetId === "3d-modellib-traffic-rail-track") {
          // Rail-track uses Option A spline placement (`圈地 -> 围墙`), which fetches `rail-track.glb` upon completion
          const popup = await openModelSubCategory(page, "交通设施");
          const railBtn = popup
            .locator("button.mold")
            .filter({ has: page.locator("span", { hasText: /^铁轨$/ }) })
            .first();
          await railBtn.scrollIntoViewIfNeeded();
          await railBtn.dblclick();
          await waitForAnimationFrames(page, 4);
          await clickCanvasPoint(page, 0.38, 0.60);
          await clickCanvasPoint(page, 0.62, 0.54);
          await page.getByRole("button", { name: "完成", exact: true }).first().click();
        } else {
          await canvas.evaluate(
            (el, { presetId, clientX, clientY }) => {
              const dt = new DataTransfer();
              dt.setData("application/x-dt-preset", presetId);
              dt.setData("text/plain", presetId);
              el.dispatchEvent(
                new DragEvent("dragenter", {
                  bubbles: true,
                  cancelable: true,
                  dataTransfer: dt,
                  clientX,
                  clientY,
                }),
              );
              el.dispatchEvent(
                new DragEvent("dragover", {
                  bubbles: true,
                  cancelable: true,
                  dataTransfer: dt,
                  clientX,
                  clientY,
                }),
              );
              el.dispatchEvent(
                new DragEvent("drop", {
                  bubbles: true,
                  cancelable: true,
                  dataTransfer: dt,
                  clientX,
                  clientY,
                }),
              );
            },
            { presetId: card.presetId, clientX: dropClientX, clientY: dropClientY },
          );
        }

        await waitForAnimationFrames(page, 3);
        const fetchDeadline = Date.now() + 1_200;
        while (
          fetchedGlbUrls.size === prevFetchedCount &&
          inFlightGlbCount === 0 &&
          Date.now() < fetchDeadline
        ) {
          await page.waitForTimeout(25);
        }
        await expect.poll(() => inFlightGlbCount, { timeout: 15_000 }).toBe(0);
        await waitForAnimationFrames(page, 6);

        // Select `场景` root so transform gizmo is hidden and only actual GLB mesh pixels are measured
        await select3DTreeNode(page, /^场景$/);
        await waitForAnimationFrames(page, 2);

        await expect
          .poll(
            async () => {
              await waitForAnimationFrames(page, 2);
              const renderedPng = await captureCanvasPng(page);
              return measureDiffRatio(renderedPng, emptyBaselinePng);
            },
            {
              timeout: 10_000,
              message: `ModelLib GLB failed to render visible pixels: ${card.subCategory} > ${card.name} (${card.presetId})`,
            },
          )
          .toBeGreaterThanOrEqual(0.00003);

        await expect(page.locator('[data-testid="fx-diagnostic-alert"]')).toHaveCount(0);

        if (!sampledShotsTaken.has(card.slug)) {
          sampledShotsTaken.add(card.slug);
          await page.screenshot({
            path: path.join(SHOT_DIR, `patrol_${card.slug}_${card.presetId}.png`),
          });
        }

        // Undo (or delete spline enclosure for `rail-track`, which records one history entry per spline point)
        if (card.presetId === "3d-modellib-traffic-rail-track") {
          await expandAll3DTree(page);
          await select3DTreeNode(page, /^铁轨$/);
          await waitForAnimationFrames(page, 2);
          await page.keyboard.press("Delete");
          await waitForAnimationFrames(page, 4);
          await select3DTreeNode(page, /^场景$/);
        } else {
          await page.keyboard.press(`${modKey}+z`);
        }
        await expect
          .poll(
            async () => {
              await waitForAnimationFrames(page, 2);
              const afterUndoPng = await captureCanvasPng(page);
              return measureDiffRatio(afterUndoPng, emptyBaselinePng);
            },
            {
              timeout: 8_000,
              message: `Undo after ModelLib card left residual pixels: ${card.subCategory} > ${card.name} (${card.presetId})`,
            },
          )
          .toBeLessThan(0.00003);
      }

      expect(
        await (await expandAll3DTree(page)).locator('[role="treeitem"]').count(),
        "226-model patrol Undo loop must leave zero residual 3D tree nodes",
      ).toBe(baselineTreeCount);

      const missingGlbs = [...expectedModelLibGlbs].filter((u) => !fetchedGlbUrls.has(u));
      expect(
        missingGlbs,
        `All 226 modellib .glb files must be fetched & rendered, missing: ${missingGlbs.join(", ")}`,
      ).toEqual([]);

      // Multi-category showcase (1 from each of the 5 categories) -> Save -> Publish -> WebGPU + WebGL2
      const showcasePresets = [
        { presetId: "3d-modellib-equipment-vending-machine-general", x: 0.34, y: 0.56 },
        { presetId: "3d-modellib-traffic-streetlight-standard", x: 0.44, y: 0.56 },
        { presetId: "3d-modellib-people-animals-operator", x: 0.52, y: 0.58 },
        { presetId: "3d-modellib-environment-rock-1", x: 0.60, y: 0.54 },
        { presetId: "3d-modellib-industrial-kit-six-axis-robot-arm", x: 0.68, y: 0.56 },
      ];
      for (const item of showcasePresets) {
        await canvas.evaluate(
          (el, { presetId, clientX, clientY }) => {
            const dt = new DataTransfer();
            dt.setData("application/x-dt-preset", presetId);
            dt.setData("text/plain", presetId);
            el.dispatchEvent(
              new DragEvent("drop", {
                bubbles: true,
                cancelable: true,
                dataTransfer: dt,
                clientX,
                clientY,
              }),
            );
          },
          {
            presetId: item.presetId,
            clientX: cbox!.x + cbox!.width * item.x,
            clientY: cbox!.y + cbox!.height * item.y,
          },
        );
        await waitForAnimationFrames(page, 6);
      }
      await select3DTreeNode(page, /^场景$/);
      await waitForAnimationFrames(page, 10);
      await page.screenshot({ path: path.join(SHOT_DIR, "showcase_5cat_editor_webgpu.png") });

      await saveProjectViaMenu(page);
      const published = await publishCurrentProject(page);

      const openedPub = await openPublishedAndWaitReady(context, published.publishPath);
      try {
        await assertCanvasNonBlank(openedPub.page, "canvas.scene[data-engine]");
        await openedPub.page.screenshot({
          path: path.join(SHOT_DIR, "showcase_5cat_publish_webgpu.png"),
        });
        openedPub.errorGate?.assertClean();
      } finally {
        openedPub.errorGate?.detach();
        await openedPub.page.close();
      }

      const gl2PubPath = `${published.publishPath}${published.publishPath.includes("?") ? "&" : "?"}renderer=webgl2`;
      const gl2Page = await context.newPage();
      await forceWebGl2Fallback(gl2Page);
      const gl2Gate = attachErrorGate(gl2Page);
      try {
        await gl2Page.goto(gl2PubPath, { waitUntil: "domcontentloaded" });
        await waitForCanvasReady(gl2Page, "canvas.scene[data-engine]");
        await waitForAnimationFrames(gl2Page, 16);
        await assertCanvasNonBlank(gl2Page, "canvas.scene[data-engine]");
        await gl2Page.screenshot({ path: path.join(SHOT_DIR, "showcase_5cat_publish_webgl2.png") });
        gl2Gate.assertClean();
      } finally {
        gl2Gate.detach();
        await gl2Page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("Item 2: 3D Map GeoJSON Polygon & MultiPolygon inner-hole cutout — visual hollow proof, hit-test exclusion, FlatBuffers save/reload, /publish/ & WebGL2 parity", async ({
    page,
    context,
    request,
  }, testInfo) => {
    test.setTimeout(240_000);
    const SHOT_DIR = path.join(testInfo.project.outputDir, "shots-geojson-holes");
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "map3d-geojson-holes-live", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);

      // Frame a crisp top-down-tilted inspection camera so the center of [0,0,0] maps directly to canvas center
      const topDownCam: [number, number, number] = [0, 18, 4.5];
      const topDownTarget: [number, number, number] = [0, 0, 0];

      // 1. Capture empty baseline at the exact top-down inspection camera
      await frame3DCamera(page, topDownCam, topDownTarget);
      await select3DTreeNode(page, /^场景$/);
      await waitForCanvasSettle(page);
      const emptyTopPng = await captureCanvasPng(page);

      // 2. Control: import SOLID square GeoJSON (no inner hole) -> center region MUST be solid/mutated!
      const solidSquareGeoJson = {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: { name: "实心对比岛" },
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [118.80, 29.40],
                  [119.20, 29.40],
                  [119.20, 29.80],
                  [118.80, 29.80],
                  [118.80, 29.40],
                ],
              ],
            },
          },
        ],
      };
      await importGeoJsonMapViaModal(page, "solid_control.geojson", solidSquareGeoJson, "1400");
      await frame3DCamera(page, topDownCam, topDownTarget);
      await select3DTreeNode(page, /^场景$/);
      await waitForCanvasSettle(page);
      const solidTopPng = await captureCanvasPng(page);
      await page.screenshot({ path: path.join(SHOT_DIR, "00_solid_control_webgpu.png") });

      const centerLakeRect = { x0: 0.45, y0: 0.45, x1: 0.55, y1: 0.55 };
      const solidCenterDiff = measureDiffRatio(solidTopPng, emptyTopPng, centerLakeRect);
      expect(
        solidCenterDiff,
        `Solid control GeoJSON must fill the center box (got ${solidCenterDiff})`,
      ).toBeGreaterThan(0.8);

      // Delete the solid control map cleanly before importing the hollow map
      const treeBeforeDelete = await expandAll3DTree(page);
      await select3DTreeNode(page, /^solid_control$/);
      await waitForAnimationFrames(page, 2);
      await page.keyboard.press("Delete");
      await waitForAnimationFrames(page, 6);
      await expect(
        treeBeforeDelete
          .locator('[role="treeitem"]')
          .filter({ has: page.locator("button", { hasText: /^solid_control$/ }) }),
      ).toHaveCount(0);

      // 3. Import HOLLOW Polygon GeoJSON (same 0.40x0.40 outer square with a large centered 0.20x0.20 lake hole!)
      const hollowDonutGeoJson = {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: { name: "环形湖泊主岛" },
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [118.80, 29.40],
                  [119.20, 29.40],
                  [119.20, 29.80],
                  [118.80, 29.80],
                  [118.80, 29.40],
                ],
                // Large central hollow lake (50% width x 50% height)
                [
                  [118.90, 29.50],
                  [119.10, 29.50],
                  [119.10, 29.70],
                  [118.90, 29.70],
                  [118.90, 29.50],
                ],
              ],
            },
          },
        ],
      };

      await importGeoJsonMapViaModal(page, "hollow_lake_donut.geojson", hollowDonutGeoJson, "1400");
      await frame3DCamera(page, topDownCam, topDownTarget);
      await select3DTreeNode(page, /^场景$/);
      await waitForCanvasSettle(page);
      const hollowTopPng = await captureCanvasPng(page);
      await page.screenshot({ path: path.join(SHOT_DIR, "01_hollow_donut_top_webgpu.png") });

      // PROOF 1: Center lake box in hollow map matches empty viewport (hollow!) and differs strongly from solid control!
      const hollowCenterVsEmpty = measureDiffRatio(hollowTopPng, emptyTopPng, centerLakeRect);
      const hollowCenterVsSolid = measureDiffRatio(hollowTopPng, solidTopPng, centerLakeRect);
      const hollowFullVsEmpty = measureDiffRatio(hollowTopPng, emptyTopPng);
      expect(
        hollowCenterVsEmpty,
        `Inner lake center must be hollow (match empty background), got diff=${hollowCenterVsEmpty}`,
      ).toBeLessThan(0.08);
      expect(
        hollowCenterVsSolid,
        `Inner lake center must differ from solid control, got diff=${hollowCenterVsSolid}`,
      ).toBeGreaterThan(0.8);
      expect(
        hollowFullVsEmpty,
        `Surrounding solid land annulus must render visibly, got diff=${hollowFullVsEmpty}`,
      ).toBeGreaterThan(0.08);

      // Angled hero screenshot to visually inspect extruded inner hole cliff walls & glowing shoreline borders!
      await frame3DCamera(page, [9, 9.5, 11], [0, 0, 0]);
      await waitForCanvasSettle(page);
      await page.screenshot({ path: path.join(SHOT_DIR, "02_hollow_donut_angled_webgpu.png") });

      // 4. Ray hit-test verification: clicking in the hollow lake center must NOT select `环形湖泊主岛`,
      // whereas clicking on the solid land ring MUST select it!
      await frame3DCamera(page, topDownCam, topDownTarget);
      await select3DTreeNode(page, /^场景$/);
      await waitForCanvasSettle(page);
      const tree3d = await expandAll3DTree(page);
      await clickCanvasPoint(page, 0.5, 0.5);
      await waitForAnimationFrames(page, 6);
      const selectedAfterHoleClick = await tree3d
        .locator('[role="treeitem"][aria-selected="true"]')
        .allInnerTexts();
      expect(
        selectedAfterHoleClick.some((t) => t.includes("环形湖泊主岛")),
        `Clicking inside hollow lake center must NOT pick 环形湖泊主岛, got ${JSON.stringify(selectedAfterHoleClick)}`,
      ).toBe(false);

      // Click on the solid right-hand annulus (~0.74, 0.50) -> selects the map!
      await clickCanvasPoint(page, 0.74, 0.50);
      await waitForAnimationFrames(page, 6);
      const selectedAfterRingClick = await tree3d
        .locator('[role="treeitem"][aria-selected="true"]')
        .allInnerTexts();
      expect(
        selectedAfterRingClick.some(
          (t) => t.includes("hollow_lake_donut") || t.includes("环形湖泊主岛"),
        ),
        `Clicking on the solid annulus ring must pick the hollow map, got ${JSON.stringify(selectedAfterRingClick)}`,
      ).toBe(true);

      // 5. Save & Reload -> verify lossless FlatBuffers persistence of `mapPolygonHoles`!
      await frame3DCamera(page, topDownCam, topDownTarget);
      await select3DTreeNode(page, /^场景$/);
      await waitForCanvasSettle(page);
      await saveProjectViaMenu(page);
      await page.reload({ waitUntil: "domcontentloaded" });
      await enterTwin3DEditMode(page, "menu");
      await waitForCanvasReady(page);
      await frame3DCamera(page, topDownCam, topDownTarget);
      await select3DTreeNode(page, /^场景$/);
      await waitForCanvasSettle(page);
      const afterReloadPng = await captureCanvasPng(page);
      await page.screenshot({ path: path.join(SHOT_DIR, "03_hollow_donut_after_reload_webgpu.png") });

      const reloadCenterVsEmpty = measureDiffRatio(afterReloadPng, emptyTopPng, centerLakeRect);
      const reloadFullVsEmpty = measureDiffRatio(afterReloadPng, emptyTopPng);
      expect(
        reloadCenterVsEmpty,
        `After FlatBuffers save/reload, center lake must remain hollow, got diff=${reloadCenterVsEmpty}`,
      ).toBeLessThan(0.08);
      expect(
        reloadFullVsEmpty,
        `After FlatBuffers save/reload, solid annulus must remain rendered, got diff=${reloadFullVsEmpty}`,
      ).toBeGreaterThan(0.08);

      // 6. Publish & verify WebGPU `/publish/` + WebGL2 `?renderer=webgl2` (editor & `/publish/`)
      await frame3DCamera(page, [8.5, 10.5, 9.5], [0, 0, 0]);
      await waitForCanvasSettle(page);
      await saveProjectViaMenu(page);
      const published = await publishCurrentProject(page);

      const openedPub = await openPublishedAndWaitReady(context, published.publishPath);
      try {
        await assertCanvasNonBlank(openedPub.page, "canvas.scene[data-engine]");
        await openedPub.page.screenshot({
          path: path.join(SHOT_DIR, "04_hollow_donut_publish_webgpu.png"),
        });
        openedPub.errorGate?.assertClean();
      } finally {
        openedPub.errorGate?.detach();
        await openedPub.page.close();
      }

      // WebGL2 fallback on `/publish/?renderer=webgl2`
      const gl2PubPath = `${published.publishPath}${published.publishPath.includes("?") ? "&" : "?"}renderer=webgl2`;
      const gl2PubPage = await context.newPage();
      await forceWebGl2Fallback(gl2PubPage);
      const gl2PubGate = attachErrorGate(gl2PubPage);
      try {
        await gl2PubPage.goto(gl2PubPath, { waitUntil: "domcontentloaded" });
        await waitForCanvasReady(gl2PubPage, "canvas.scene[data-engine]");
        await waitForAnimationFrames(gl2PubPage, 18);
        await assertCanvasNonBlank(gl2PubPage, "canvas.scene[data-engine]");
        await gl2PubPage.screenshot({
          path: path.join(SHOT_DIR, "05_hollow_donut_publish_webgl2.png"),
        });
        gl2PubGate.assertClean();
      } finally {
        gl2PubGate.detach();
        await gl2PubPage.close();
      }

      // WebGL2 fallback in Editor (`?renderer=webgl2`) — verify BOTH hollow pixel cutout AND hit-test exclusion!
      const editorUrl = page.url();
      const gl2EditorUrl = `${editorUrl}${editorUrl.includes("?") ? "&" : "?"}renderer=webgl2`;
      const gl2EdPage = await context.newPage();
      await forceWebGl2Fallback(gl2EdPage);
      const gl2EdGate = attachErrorGate(gl2EdPage);
      try {
        await gl2EdPage.goto(gl2EditorUrl, { waitUntil: "domcontentloaded" });
        await enterTwin3DEditMode(gl2EdPage, "menu");
        await waitForCanvasReady(gl2EdPage);
        await frame3DCamera(gl2EdPage, topDownCam, topDownTarget);
        await select3DTreeNode(gl2EdPage, /^场景$/);
        await waitForCanvasSettle(gl2EdPage);
        const gl2TopPng = await captureCanvasPng(gl2EdPage);
        await gl2EdPage.screenshot({
          path: path.join(SHOT_DIR, "06_hollow_donut_editor_webgl2.png"),
        });
        assertCanvasMutated(emptyTopPng, gl2TopPng, 0.05);

        // Prove WebGL2 center lake is hollow within the same WebGL2 frame (matches outer floor gray, differs sharply from solid blue annulus)
        const gl2FloorRgb = meanRgbInRegion(gl2TopPng, { x0: 0.06, y0: 0.20, x1: 0.14, y1: 0.28 });
        const gl2HoleRgb = meanRgbInRegion(gl2TopPng, centerLakeRect);
        const gl2RingRgb = meanRgbInRegion(gl2TopPng, { x0: 0.65, y0: 0.45, x1: 0.72, y1: 0.55 });
        const holeToFloorDist = rgbDist(gl2HoleRgb, gl2FloorRgb);
        const ringToFloorDist = rgbDist(gl2RingRgb, gl2FloorRgb);
        const holeToRingDist = rgbDist(gl2HoleRgb, gl2RingRgb);
        expect(
          holeToFloorDist,
          `WebGL2 center lake RGB ${JSON.stringify(gl2HoleRgb)} must match empty floor RGB ${JSON.stringify(gl2FloorRgb)} (dist=${holeToFloorDist})`,
        ).toBeLessThan(28);
        expect(
          ringToFloorDist,
          `WebGL2 solid annulus RGB ${JSON.stringify(gl2RingRgb)} must differ sharply from floor RGB ${JSON.stringify(gl2FloorRgb)} (dist=${ringToFloorDist})`,
        ).toBeGreaterThan(75);
        expect(
          holeToRingDist,
          `WebGL2 hollow lake must contrast sharply with solid annulus (dist=${holeToRingDist})`,
        ).toBeGreaterThan(75);

        // Prove WebGL2 ray hit-test excludes hollow lake center and hits solid annulus
        const gl2Tree = await expandAll3DTree(gl2EdPage);
        await clickCanvasPoint(gl2EdPage, 0.5, 0.5);
        await waitForAnimationFrames(gl2EdPage, 6);
        const gl2HolePick = await gl2Tree
          .locator('[role="treeitem"][aria-selected="true"]')
          .allInnerTexts();
        expect(
          gl2HolePick.some((t) => t.includes("环形湖泊主岛")),
          `WebGL2 clicking inside hollow lake must NOT pick 环形湖泊主岛, got ${JSON.stringify(gl2HolePick)}`,
        ).toBe(false);
        await clickCanvasPoint(gl2EdPage, 0.74, 0.5);
        await waitForAnimationFrames(gl2EdPage, 6);
        const gl2RingPick = await gl2Tree
          .locator('[role="treeitem"][aria-selected="true"]')
          .allInnerTexts();
        expect(
          gl2RingPick.some((t) => t.includes("hollow_lake_donut") || t.includes("环形湖泊主岛")),
          `WebGL2 clicking solid annulus must pick hollow map, got ${JSON.stringify(gl2RingPick)}`,
        ).toBe(true);

        gl2EdGate.assertClean();
      } finally {
        gl2EdGate.detach();
        await gl2EdPage.close();
      }

      // 7. MultiPolygon with nested island inside a lake hole + hit-test & pixel oracle
      const nestedIslandGeoJson = {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            properties: { name: "湖心岛群" },
            geometry: {
              type: "MultiPolygon",
              coordinates: [
                [
                  // Outer land ring (0.40 x 0.40) with huge central lake moat (0.28 x 0.28)
                  [
                    [118.80, 29.40],
                    [119.20, 29.40],
                    [119.20, 29.80],
                    [118.80, 29.80],
                    [118.80, 29.40],
                  ],
                  [
                    [118.86, 29.46],
                    [119.14, 29.46],
                    [119.14, 29.74],
                    [118.86, 29.74],
                    [118.86, 29.46],
                  ],
                ],
                [
                  // Nested solid island (0.10 x 0.10) floating strictly inside the central lake hole!
                  [
                    [118.95, 29.55],
                    [119.05, 29.55],
                    [119.05, 29.65],
                    [118.95, 29.65],
                    [118.95, 29.55],
                  ],
                ],
              ],
            },
          },
        ],
      };
      // Delete previous hollow map cleanly so nested MultiPolygon renders cleanly on its own
      const treeBeforeMulti = await expandAll3DTree(page);
      await select3DTreeNode(page, /^hollow_lake_donut$/);
      await waitForAnimationFrames(page, 2);
      await page.keyboard.press("Delete");
      await waitForAnimationFrames(page, 6);
      await expect(
        treeBeforeMulti
          .locator('[role="treeitem"]')
          .filter({ has: page.locator("button", { hasText: /^hollow_lake_donut$/ }) }),
      ).toHaveCount(0);

      await importGeoJsonMapViaModal(
        page,
        "nested_island_in_lake.geojson",
        nestedIslandGeoJson,
        "1400",
      );
      await frame3DCamera(page, topDownCam, topDownTarget);
      await select3DTreeNode(page, /^场景$/);
      await waitForCanvasSettle(page);
      const nestedTopPng = await captureCanvasPng(page);
      // Center island must be SOLID; moat between island & outer rim must be HOLLOW; outer rim must be SOLID!
      const nestedIslandDiff = measureDiffRatio(nestedTopPng, emptyTopPng, {
        x0: 0.48,
        y0: 0.48,
        x1: 0.52,
        y1: 0.52,
      });
      const nestedMoatDiff = measureDiffRatio(nestedTopPng, emptyTopPng, {
        x0: 0.60,
        y0: 0.47,
        x1: 0.65,
        y1: 0.53,
      });
      expect(
        nestedIslandDiff,
        `Nested island inside lake hole must render solid (got ${nestedIslandDiff})`,
      ).toBeGreaterThan(0.5);
      expect(
        nestedMoatDiff,
        `Lake moat between nested island and outer shore must be hollow (got ${nestedMoatDiff})`,
      ).toBeLessThan(0.08);

      // Ray hit-test: clicking moat misses; clicking center nested island picks `湖心岛群_2`
      const nestedTree = await expandAll3DTree(page);
      await clickCanvasPoint(page, 0.625, 0.5);
      await waitForAnimationFrames(page, 6);
      const moatPick = await nestedTree
        .locator('[role="treeitem"][aria-selected="true"]')
        .allInnerTexts();
      expect(
        moatPick.some((t) => t.includes("湖心岛群")),
        `Clicking hollow moat must NOT pick 湖心岛群, got ${JSON.stringify(moatPick)}`,
      ).toBe(false);
      await clickCanvasPoint(page, 0.5, 0.5);
      await waitForAnimationFrames(page, 6);
      const islandPick = await nestedTree
        .locator('[role="treeitem"][aria-selected="true"]')
        .allInnerTexts();
      expect(
        islandPick.some((t) => t.includes("湖心岛群") || t.includes("nested_island_in_lake")),
        `Clicking nested island inside hole must pick 湖心岛群, got ${JSON.stringify(islandPick)}`,
      ).toBe(true);

      await frame3DCamera(page, [8.5, 10.5, 10.5], [0, 0, 0]);
      await select3DTreeNode(page, /^场景$/);
      await waitForCanvasSettle(page);
      await page.screenshot({
        path: path.join(SHOT_DIR, "07_nested_island_in_lake_angled_webgpu.png"),
      });

      // 8. Realistic-style (`isTech = false`, DEM `use_province_grid` relief path) hollow GeoJSON via `替换`
      const treeBeforeReal = await expandAll3DTree(page);
      await select3DTreeNode(page, /^nested_island_in_lake$/);
      await waitForAnimationFrames(page, 2);
      await page.keyboard.press("Delete");
      await waitForAnimationFrames(page, 6);
      await expect(
        treeBeforeReal
          .locator('[role="treeitem"]')
          .filter({ has: page.locator("button", { hasText: /^nested_island_in_lake$/ }) }),
      ).toHaveCount(0);

      // Add a realistic 3D map preset (`写实风`), then click inspector `替换` to replace it with hollow GeoJSON
      const mapPopupReal = await openModelSubCategory(page, "3D地图");
      const realisticCard = mapPopupReal.locator("button.mold").first();
      await expect(realisticCard).toBeVisible();
      await realisticCard.dblclick();
      await closeCatalogPopup(page);
      const cancelOriginReal = page.getByRole("button", { name: /^取消$/ }).last();
      if (await cancelOriginReal.isVisible({ timeout: 2_500 }).catch(() => false)) {
        await cancelOriginReal.click();
      }
      await waitForAnimationFrames(page, 10);

      // Click `替换` button (`title="导入或替换 GeoJSON"`) in Map3dNodeInspector to keep `realistic` DEM style
      const replaceBtn = page.locator('button[title="导入或替换 GeoJSON"]').first();
      await expect(replaceBtn).toBeVisible({ timeout: 10_000 });
      await replaceBtn.click();
      const replaceDialog = page.locator('[data-testid="map3d-geojson-import-dialog"]');
      await expect(replaceDialog).toBeVisible();
      await replaceDialog.locator("#map3d-geojson-height").fill("800");
      await replaceDialog
        .locator('input[type="file"][aria-label="上传GeoJson文件"]')
        .setInputFiles({
          name: "realistic_hollow_dem.geojson",
          mimeType: "application/geo+json",
          buffer: Buffer.from(JSON.stringify(hollowDonutGeoJson), "utf8"),
        });
      await replaceDialog.getByRole("button", { name: /^导入$/ }).click();
      await expect(replaceDialog).toHaveCount(0, { timeout: 20_000 });
      const cancelOriginReal2 = page.getByRole("button", { name: /^取消$/ }).last();
      if (await cancelOriginReal2.isVisible({ timeout: 2_500 }).catch(() => false)) {
        await cancelOriginReal2.click();
      }
      await waitForAnimationFrames(page, 12);

      // Verify realistic hierarchy (`Scene Collection`) was preserved on replacement!
      const realTree = await expandAll3DTree(page);
      await expect(
        realTree.locator('[role="treeitem"]').filter({ hasText: "Scene Collection" }).first(),
      ).toBeVisible();

      // Verify DEM `use_province_grid` hollow cutout in top-down view (probe sunlit lower-center lake floor clear of tall 8x north cliff shadow)!
      await frame3DCamera(page, topDownCam, topDownTarget);
      await select3DTreeNode(page, /^场景$/);
      await waitForCanvasSettle(page);
      const realTopPng = await captureCanvasPng(page);
      const realSunlitLakeRect = { x0: 0.45, y0: 0.52, x1: 0.55, y1: 0.60 };
      const realCenterVsEmpty = measureDiffRatio(realTopPng, emptyTopPng, realSunlitLakeRect);
      const realFullVsEmpty = measureDiffRatio(realTopPng, emptyTopPng);
      expect(
        realCenterVsEmpty,
        `Realistic DEM hollow GeoJSON sunlit lake floor must be hollow (got ${realCenterVsEmpty})`,
      ).toBeLessThan(0.05);
      expect(
        realFullVsEmpty,
        `Realistic DEM hollow GeoJSON outer land ring must render visibly (got ${realFullVsEmpty})`,
      ).toBeGreaterThan(0.08);

      await frame3DCamera(page, [9, 9.5, 11], [0, 0, 0]);
      await select3DTreeNode(page, /^场景$/);
      await waitForCanvasSettle(page);
      await page.screenshot({
        path: path.join(SHOT_DIR, "08_hollow_donut_realistic_dem_webgpu.png"),
      });

      // Publish realistic DEM hollow map and verify `/publish/?renderer=webgl2`!
      await saveProjectViaMenu(page);
      const pubReal = await publishCurrentProject(page);
      const gl2RealPubPath = `${pubReal.publishPath}${pubReal.publishPath.includes("?") ? "&" : "?"}renderer=webgl2`;
      const gl2RealPage = await context.newPage();
      await forceWebGl2Fallback(gl2RealPage);
      const gl2RealGate = attachErrorGate(gl2RealPage);
      try {
        await gl2RealPage.goto(gl2RealPubPath, { waitUntil: "domcontentloaded" });
        await waitForCanvasReady(gl2RealPage, "canvas.scene[data-engine]");
        await waitForAnimationFrames(gl2RealPage, 18);
        await assertCanvasNonBlank(gl2RealPage, "canvas.scene[data-engine]");
        await gl2RealPage.screenshot({
          path: path.join(SHOT_DIR, "09_hollow_donut_realistic_dem_publish_webgl2.png"),
        });
        gl2RealGate.assertClean();
      } finally {
        gl2RealGate.detach();
        await gl2RealPage.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
