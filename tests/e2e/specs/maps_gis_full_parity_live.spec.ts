import fs from "node:fs";
import path from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import {
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  computeCanvasMeanLuminance,
  computePngDiff,
  createAndOpenProject,
  enterTwin3DEditMode,
  exitTwin3DEditMode,
  expandInspectorSection,
  forceWebGl2Fallback,
  getRightPanel,
  getRuntimeEnv,
  openPublishedAndWaitReady,
  publishCurrentProject,
  saveProjectViaMenu,
  select3DTreeNode,
  selectRightPanelTab,
  setFieldColor,
  setFieldNumber,
  setFieldSwitch,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";

const SHOT_DIR = process.env.LIVE_SHOT_DIR?.trim() || "";

function saveShot(name: string, buf: Buffer): void {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.writeFileSync(path.join(SHOT_DIR, name), buf);
}

async function purgeProjects(request: APIRequestContext, ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const env = getRuntimeEnv();
  for (const id of ids) {
    if (!id) continue;
    try {
      await request.delete(`${env.baseUrl}/api/projects/${encodeURIComponent(id)}`);
    } catch {
      // best-effort soft-delete
    }
    try {
      await request.delete(`${env.baseUrl}/api/projects/${encodeURIComponent(id)}/purge`);
    } catch {
      // best-effort permanent purge
    }
  }
}

async function openCatalogCategory(page: Page, primaryLabel: "3D" | "地图"): Promise<Locator> {
  const popup = page.locator('section[aria-label="组件库"]');
  if (!(await popup.isVisible())) {
    const railBtn = page
      .locator('nav[aria-label="组件分类"]')
      .getByRole("button", { name: primaryLabel, exact: true })
      .first();
    await expect(railBtn).toBeVisible();
    await railBtn.click();
    await expect(popup).toBeVisible();
  }
  const innerBtn = popup
    .locator('nav[aria-label="组件库分类"] button')
    .filter({ hasText: new RegExp(`^${primaryLabel}`) })
    .first();
  if ((await innerBtn.count()) > 0) {
    const pressed = await innerBtn.getAttribute("aria-pressed");
    if (pressed !== "true") {
      await innerBtn.click();
    }
  }
  return popup;
}

async function insertCatalogCard(
  page: Page,
  primaryLabel: "3D" | "地图",
  subCategory: string,
  cardName: string,
): Promise<void> {
  const popup = await openCatalogCategory(page, primaryLabel);
  const pill = popup
    .locator("button")
    .filter({ hasText: new RegExp(`^${subCategory}$`) })
    .first();
  if ((await pill.count()) > 0 && (await pill.isVisible())) {
    await pill.click();
  }
  const escaped = cardName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const cardBtn = popup
    .locator("button")
    .filter({ has: page.locator("span", { hasText: new RegExp(`^${escaped}$`) }) })
    .first();
  await expect(cardBtn).toBeAttached({ timeout: 10_000 });
  await cardBtn.scrollIntoViewIfNeeded();
  await expect(cardBtn).toBeVisible();
  await cardBtn.dblclick();
  await waitForAnimationFrames(page, 6);
  // Close catalog popup if still open so canvas is unobstructed
  if (await popup.isVisible()) {
    await page.keyboard.press("Escape");
    await waitForAnimationFrames(page, 2);
  }
}

async function waitForStableFrames(page: Page, ms = 650): Promise<void> {
  await page.waitForTimeout(ms);
  await waitForAnimationFrames(page, 6);
}

const SAMPLE_CUSTOM_GEOJSON = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: { name: "示范自定义区A" },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [111.0, 31.0],
            [117.5, 31.0],
            [117.5, 36.5],
            [111.0, 36.5],
            [111.0, 31.0],
          ],
        ],
      },
    },
  ],
};

const SAMPLE_WFS_GEOJSON = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: { name: "示范WFS区B" },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [102.0, 26.0],
            [109.0, 26.0],
            [109.0, 31.5],
            [102.0, 31.5],
            [102.0, 26.0],
          ],
        ],
      },
    },
  ],
};

test.describe("ShanHaiBi 1:1 3D GIS, 3D Maps, 2D GIS Vector & World Relief Live Parity", () => {
  test.setTimeout(180_000);
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await purgeProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("1. 3D GIS底座 live filter, split, wireframe, earth color, level0Tiles, water mask & /publish/", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "live-gis3d", {
        trackIds: createdIds,
        viaApi: true,
      });

      await insertCatalogCard(page, "3D", "鲸孪生", "3D GIS底座");
      await enterTwin3DEditMode(page, "menu");
      await waitForStableFrames(page, 1800);

      const panel = getRightPanel(page);
      const baseShot = await captureCanvasPng(page);
      saveShot("01_gis3d_base.png", baseShot);
      await assertCanvasNonBlank(page);

      // 1.0 Attack: Identity-graded `ArcGIS影像` (`brightness=1, contrast=1, saturation=1`)
      // booted fresh via zero-copy `ImageBitmap` (`gpu-straight`) -> live `GIS层 -> 地图滤镜`
      // must promote `gpu-straight -> cpu-readback` without reloading!
      await select3DTreeNode(page, /ArcGIS影像/);
      await setFieldNumber(panel, /^亮度$/, "1");
      await setFieldNumber(panel, /^对比度$/, "1");
      await setFieldNumber(panel, /^饱和度$/, "1");
      await waitForStableFrames(page, 500);
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "menu");
      await waitForStableFrames(page, 1800);
      const identityBaseShot = await captureCanvasPng(page);
      saveShot("01b_gis3d_identity_gpu_straight.png", identityBaseShot);
      await assertCanvasNonBlank(page);

      // Select GIS层 folder & verify full ShanHaiBi 1:1 sections
      await select3DTreeNode(page, /^GIS层$/);
      await expect(panel.getByText("GIS层 | v4.7.14")).toBeVisible();
      for (const label of ["基础设置", "地球颜色", "全局Token", "Cesium 设置", "显示线框", "启用分割线", "地图滤镜"]) {
        await expect(panel.getByText(label).first()).toBeVisible();
      }

      // 1a. Live 地图滤镜 (使用滤镜 + 反转 100%) on the freshly GPU-only identity-graded tile!
      await expandInspectorSection(panel, /^地图滤镜$/);
      const useFilterSwitch = panel.getByRole("switch", { name: "GIS层使用滤镜" });
      await expect(useFilterSwitch).toBeVisible();
      await useFilterSwitch.click();
      await expect(useFilterSwitch).toHaveAttribute("aria-checked", "true");

      const invertInput = panel.getByLabel("GIS层滤镜 反转");
      await expect(invertInput).toBeEnabled();
      await invertInput.fill("100");
      await invertInput.press("Enter");
      await waitForStableFrames(page, 1200);

      const invertShot = await captureCanvasPng(page);
      saveShot("02_gis3d_filter_invert.png", invertShot);
      assertCanvasMutated(identityBaseShot, invertShot, 0.05);

      // 1b. Live 启用分割线 (split comparison left unfiltered / right inverted + cyan divider)
      const splitSwitch = panel.getByRole("switch", { name: "GIS层 启用分割线" });
      await splitSwitch.click();
      await expect(splitSwitch).toHaveAttribute("aria-checked", "true");
      await waitForStableFrames(page, 1000);

      const splitShot = await captureCanvasPng(page);
      saveShot("03_gis3d_split.png", splitShot);
      assertCanvasMutated(invertShot, splitShot, 0.03);

      // Turn off split & filter, test live 显示线框
      await splitSwitch.click();
      await useFilterSwitch.click();
      await waitForStableFrames(page, 700);
      const cleanShot = await captureCanvasPng(page);

      const wfSwitch = panel.getByRole("switch", { name: "GIS层 显示线框" });
      await wfSwitch.click();
      await expect(wfSwitch).toHaveAttribute("aria-checked", "true");
      await waitForStableFrames(page, 1000);

      const wfShot = await captureCanvasPng(page);
      saveShot("04_gis3d_wireframe.png", wfShot);
      assertCanvasMutated(cleanShot, wfShot, 0.01);

      // Turn off wireframe, set 地球颜色 = #ff3300
      await wfSwitch.click();
      await setFieldColor(panel, /地球颜色/, "#ff3300");
      await waitForStableFrames(page, 600);

      // 1c. Select ArcGIS影像: verify 影像服务, 0级瓦片数量 X/Y, test 2x2 tiling & hide imagery to reveal globeColor
      await select3DTreeNode(page, /ArcGIS影像/);
      await expect(panel.getByText("影像服务").first()).toBeVisible();
      await expect(panel.getByText("0级瓦片数量 X").first()).toBeVisible();
      await expect(panel.getByText("0级瓦片数量 Y").first()).toBeVisible();

      const beforeTileShot = await captureCanvasPng(page);
      await setFieldNumber(panel, /0级瓦片数量 X/, "2");
      await setFieldNumber(panel, /0级瓦片数量 Y/, "1");
      await waitForStableFrames(page, 900);
      const tiled2x1Shot = await captureCanvasPng(page);
      assertCanvasMutated(beforeTileShot, tiled2x1Shot, 0.02);

      await setFieldNumber(panel, /0级瓦片数量 Y/, "2");
      await waitForStableFrames(page, 1000);
      const tiledShot = await captureCanvasPng(page);
      saveShot("05_gis3d_tiled_2x2.png", tiledShot);
      assertCanvasMutated(tiled2x1Shot, tiledShot, 0.02);

      // Test `内置测试影像` amber diagonal watermark persists on mipmapped aerial view
      await setFieldNumber(panel, /0级瓦片数量 X/, "1");
      await setFieldNumber(panel, /0级瓦片数量 Y/, "1");
      await waitForStableFrames(page, 800);
      const beforeTestWatermarkShot = await captureCanvasPng(page);
      await setFieldSwitch(panel, /内置测试影像/, true);
      await waitForStableFrames(page, 1000);
      const testWatermarkShot = await captureCanvasPng(page);
      saveShot("05b_gis3d_test_watermark.png", testWatermarkShot);
      assertCanvasMutated(beforeTestWatermarkShot, testWatermarkShot, 0.01);
      await setFieldSwitch(panel, /内置测试影像/, false);
      await waitForStableFrames(page, 800);

      // Hide imagery -> terrain must reveal red-orange 地球颜色 (#ff3300)
      await setFieldSwitch(panel, /显示组件/, false);
      await waitForStableFrames(page, 1000);
      const globeShot = await captureCanvasPng(page);
      saveShot("06_gis3d_globe_color.png", globeShot);
      assertCanvasMutated(beforeTestWatermarkShot, globeShot, 0.05);
      const globeStats = computeCanvasMeanLuminance(globeShot);
      expect(
        globeStats.meanR,
        `Expected red-orange globeColor (#ff3300) to raise red channel above blue: R=${globeStats.meanR.toFixed(1)}, B=${globeStats.meanB.toFixed(1)}`,
      ).toBeGreaterThan(globeStats.meanB + 12);

      // Restore imagery
      await setFieldSwitch(panel, /显示组件/, true);
      await waitForStableFrames(page, 800);

      // 1d. Select Cesium全球地形: verify 地形服务, 请求光照信息, 显示水面, 启用地形压平
      await select3DTreeNode(page, /Cesium全球地形/);
      await expect(panel.getByText("地形服务").first()).toBeVisible();
      await expect(panel.getByText("请求光照信息").first()).toBeVisible();
      await expect(panel.getByText("显示水面").first()).toBeVisible();

      const beforeWaterShot = await captureCanvasPng(page);
      await setFieldNumber(panel, /高程夸张系数/, "6");
      await setFieldSwitch(panel, /显示水面/, true);
      await waitForStableFrames(page, 1000);
      const waterShot = await captureCanvasPng(page);
      saveShot("07_gis3d_water_mask.png", waterShot);
      assertCanvasMutated(beforeWaterShot, waterShot, 0.01);

      // Toggle `启用地形压平` + `压平目标高程` -> verify visible terrain plateau mutation
      await setFieldSwitch(panel, /启用地形压平/, true);
      await setFieldNumber(panel, /压平目标高程/, "85");
      await waitForStableFrames(page, 1000);
      const flattenedShot = await captureCanvasPng(page);
      saveShot("07a_gis3d_flattened.png", flattenedShot);
      assertCanvasMutated(waterShot, flattenedShot, 0.005);
      await setFieldSwitch(panel, /启用地形压平/, false);
      await waitForStableFrames(page, 800);

      // Re-enable sepia filter + split + wireframe before preview & publish
      await select3DTreeNode(page, /^GIS层$/);
      await expandInspectorSection(panel, /^地图滤镜$/);
      await panel.getByRole("switch", { name: "GIS层使用滤镜" }).click();
      await panel.getByLabel("GIS层滤镜 反转").fill("0");
      await panel.getByLabel("GIS层滤镜 反转").press("Enter");
      await panel.getByLabel("GIS层滤镜 深褐色").fill("85");
      await panel.getByLabel("GIS层滤镜 深褐色").press("Enter");
      await panel.getByRole("switch", { name: "GIS层 启用分割线" }).click();
      await panel.getByRole("switch", { name: "GIS层 显示线框" }).click();
      await waitForStableFrames(page, 900);
      saveShot("07b_gis3d_editor_prepublish.png", await captureCanvasPng(page));

      await exitTwin3DEditMode(page);

      // 1e. Verify Editor in-app Preview modal (`ProjectPreview`) renders live 3D GIS state cleanly
      await page.getByRole("button", { name: "预览", exact: true }).click();
      const exitPreviewBtn = page.getByRole("button", { name: "退出预览" }).first();
      await expect(exitPreviewBtn).toBeVisible({ timeout: 15_000 });
      await waitForStableFrames(page, 1200);
      saveShot("07c_gis3d_preview_modal.png", await captureCanvasPng(page));
      await assertCanvasNonBlank(page);
      await exitPreviewBtn.click();
      await waitForStableFrames(page, 500);

      // 1f. Publish & verify standalone `/publish/` under WebGPU AND forced WebGL2 fallback!
      const pub = await publishCurrentProject(page);
      const pubRes = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        await waitForStableFrames(pubRes.page, 1400);
        const pubShot = await captureCanvasPng(pubRes.page, "canvas.scene");
        saveShot("08_gis3d_publish.png", pubShot);
        pubRes.errorGate?.assertClean();
      } finally {
        pubRes.errorGate?.detach();
        await pubRes.page.close();
      }

      const gl2Page = await context.newPage();
      const gl2Gate = attachErrorGate(gl2Page);
      try {
        await forceWebGl2Fallback(gl2Page);
        const env = getRuntimeEnv();
        const basePubUrl = pub.publishPath.startsWith("http")
          ? pub.publishPath
          : `${env.baseUrl}${pub.publishPath.startsWith("/") ? "" : "/"}${pub.publishPath}`;
        const sep = basePubUrl.includes("?") ? "&" : "?";
        const gl2Url = `${basePubUrl}${sep}renderer=webgl2`;
        await gl2Page.goto(gl2Url, { waitUntil: "domcontentloaded" });
        const gl2Canvas = await waitForCanvasReady(gl2Page, "canvas.scene[data-engine]", 30_000);
        await expect(gl2Canvas).toHaveAttribute("data-engine", "webgl2");
        await waitForStableFrames(gl2Page, 1400);
        await assertCanvasNonBlank(gl2Page, "canvas.scene[data-engine]");
        saveShot("08b_gis3d_publish_webgl2.png", await captureCanvasPng(gl2Page, "canvas.scene"));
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

  test("2. 写实风3D地图 & 科技风3D地图 dedicated menus, right-side inspectors & /publish/", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      // 2a. 写实风3D地图
      await createAndOpenProject(page, request, "live-map3d-realistic", {
        trackIds: createdIds,
        viaApi: true,
      });
      await insertCatalogCard(page, "3D", "鲸孪生", "写实风3D地图");
      await enterTwin3DEditMode(page, "menu");
      await waitForStableFrames(page, 1800);

      const panel = getRightPanel(page);
      await select3DTreeNode(page, /安徽省/);
      await waitForStableFrames(page, 500);
      // Verify 1:1 right-side Map3dNodeInspector tabs (样式 / 数据 / 代码)
      await expect(panel.getByText(/3D地图|安徽省/).first()).toBeVisible();
      await selectRightPanelTab(page, "数据");
      await expect(panel.getByText(/由名称控制|区域名称|数据/).first()).toBeVisible();
      await selectRightPanelTab(page, "代码");
      await expect(panel.getByText(/mesh|代码|组件/).first()).toBeVisible();
      await selectRightPanelTab(page, "样式");

      // Verify dedicated 3D地图 resource menu under 模型 -> 3D地图
      const modelNavBtn = page
        .locator('nav[aria-label="三维模型分类"]')
        .getByRole("button", { name: /^模型/ })
        .first();
      await modelNavBtn.click();
      const map3dSubBtn = page.getByRole("button", { name: "3D地图", exact: true }).first();
      await expect(map3dSubBtn).toBeVisible();
      await map3dSubBtn.click();
      await expect(page.getByText("导入geojson").first()).toBeVisible();
      await page.keyboard.press("Escape");

      const realShot = await captureCanvasPng(page);
      saveShot("09_realistic_3d_map.png", realShot);
      await assertCanvasNonBlank(page);

      await exitTwin3DEditMode(page);
      const realPub = await publishCurrentProject(page);
      const realPubRes = await openPublishedAndWaitReady(context, realPub.publishPath);
      try {
        await waitForStableFrames(realPubRes.page, 1400);
        saveShot("10_realistic_3d_map_publish.png", await captureCanvasPng(realPubRes.page, "canvas.scene"));
        realPubRes.errorGate?.assertClean();
      } finally {
        realPubRes.errorGate?.detach();
        await realPubRes.page.close();
      }

      // 2b. 科技风3D地图
      await createAndOpenProject(page, request, "live-map3d-tech", {
        trackIds: createdIds,
        viaApi: true,
      });
      await insertCatalogCard(page, "3D", "鲸孪生", "科技风3D地图");
      await enterTwin3DEditMode(page, "menu");
      await waitForStableFrames(page, 1800);

      await select3DTreeNode(page, /浙江省_科技风/);
      await waitForStableFrames(page, 500);
      await expect(panel.getByText(/浙江省_科技风|3D地图/).first()).toBeVisible();
      await select3DTreeNode(page, /免费标记1/);
      await expect(panel.getByText(/免费标记1|标记/).first()).toBeVisible();

      const techShot = await captureCanvasPng(page);
      saveShot("11_tech_3d_map.png", techShot);
      await assertCanvasNonBlank(page);

      await exitTwin3DEditMode(page);
      const techPub = await publishCurrentProject(page);
      const techPubRes = await openPublishedAndWaitReady(context, techPub.publishPath);
      try {
        await waitForStableFrames(techPubRes.page, 1400);
        saveShot("12_tech_3d_map_publish.png", await captureCanvasPng(techPubRes.page, "canvas.scene"));
        techPubRes.errorGate?.assertClean();
      } finally {
        techPubRes.errorGate?.detach();
        await techPubRes.page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("3. 2D GIS地图 custom GeoJSON & WFS dashed/dotted borders, labels, right-click edit & /publish/", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    const mockGeoJsonUrl = "/__mock__/custom-region.geojson";
    const mockWfsUrl = "https://mock-gis.local/wfs?service=WFS&request=GetFeature";
    await context.route("**/__mock__/**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/geo+json",
        body: JSON.stringify(SAMPLE_CUSTOM_GEOJSON),
      });
    });
    await context.route("**/api/map2d/geo-proxy**", async (route) => {
      const reqUrl = route.request().url();
      const body = reqUrl.includes("wfs") ? SAMPLE_WFS_GEOJSON : SAMPLE_CUSTOM_GEOJSON;
      await route.fulfill({
        status: 200,
        contentType: "application/geo+json",
        body: JSON.stringify(body),
      });
    });

    try {
      await createAndOpenProject(page, request, "live-map2d-vectors", {
        trackIds: createdIds,
        viaApi: true,
      });
      await insertCatalogCard(page, "地图", "瓦片地图", "GIS地图（蓝黑）");
      await waitForStableFrames(page, 1400);

      // Right-click GIS layer in LayerList -> 进入编辑
      const boardTree = page.locator('div[role="tree"][aria-label="看板图层"]');
      const gisRow = boardTree.locator('[role="treeitem"]').filter({ hasText: /GIS地图/ }).first();
      await expect(gisRow).toBeVisible();
      await gisRow.click({ button: "right" });
      const enterEditItem = page.getByRole("menuitem", { name: "进入编辑", exact: true }).first();
      await expect(enterEditItem).toBeVisible();
      await enterEditItem.click();
      await waitForStableFrames(page, 1000);

      // Verify 5-tab map2d resource rail (全部 / 元素 / GIS / 标绘 / 动效)
      for (const tab of ["全部", "元素", "GIS", "标绘", "动效"]) {
        await expect(page.getByRole("button", { name: new RegExp(tab) }).first()).toBeVisible();
      }

      const base2dShot = await captureCanvasPng(page);
      saveShot("13a_map2d_base.png", base2dShot);
      await assertCanvasNonBlank(page);

      const panel = getRightPanel(page);
      // Open 5-tab rail -> GIS -> 矢量 -> 导入矢量 (opens 自定义GeoJSON inspector)
      await page.getByRole("button", { name: /^GIS$/ }).first().click();
      await page.getByRole("button", { name: /^矢量/ }).first().click();
      await page.getByRole("button", { name: /导入矢量/ }).first().click();
      const geoUrlInput = panel.getByLabel("自定义 GeoJSON 地址");
      await expect(geoUrlInput).toBeVisible();
      await geoUrlInput.fill(mockGeoJsonUrl);
      await geoUrlInput.press("Enter");
      await panel.getByRole("button", { name: "虚线", exact: true }).click();
      await panel.getByLabel("GeoJSON描边颜色").fill("#ff5500");
      await panel.getByLabel("GeoJSON描边线宽").fill("3");
      await waitForStableFrames(page, 1200);

      const afterGeoShot = await captureCanvasPng(page);
      saveShot("13b_map2d_geojson_dashed.png", afterGeoShot);
      const geoDiff = computePngDiff(base2dShot, afterGeoShot);
      expect(geoDiff.diffRatio, "Custom GeoJSON dashed polygon + label must render visibly").toBeGreaterThan(0.002);

      // Open 5-tab rail -> GIS -> 矢量 -> WFS要素服务 (opens WFS要素 inspector)
      await page.getByRole("button", { name: /^GIS$/ }).first().click();
      await page.getByRole("button", { name: /^矢量/ }).first().click();
      await page.getByRole("button", { name: /WFS要素服务/ }).first().click();
      const wfsUrlInput = panel.getByLabel("WFS 服务地址");
      await expect(wfsUrlInput).toBeVisible();
      await wfsUrlInput.fill(mockWfsUrl);
      await wfsUrlInput.press("Enter");
      await panel.getByRole("button", { name: "点线", exact: true }).click();
      await panel.getByLabel("WFS描边颜色").fill("#22c55e");
      await panel.getByLabel("WFS描边线宽").fill("3");
      await waitForStableFrames(page, 1200);

      // Both 自定义GeoJSON and WFS要素 should now be listed in left GIS layer tree
      await expect(page.getByText("自定义GeoJSON", { exact: true }).first()).toBeVisible();
      await expect(page.getByText("WFS要素", { exact: true }).first()).toBeVisible();

      const afterWfsShot = await captureCanvasPng(page);
      saveShot("13c_map2d_geojson_and_wfs.png", afterWfsShot);
      const wfsDiff = computePngDiff(afterGeoShot, afterWfsShot);
      expect(wfsDiff.diffRatio, "WFS dotted polygon + label must render visibly").toBeGreaterThan(0.002);

      // Exit 2D GIS edit mode, verify in-app Preview modal, & publish
      const exitBtn = page.getByRole("button", { name: /退出编辑/ }).first();
      if ((await exitBtn.count()) > 0 && (await exitBtn.isVisible())) {
        await exitBtn.click();
        await waitForStableFrames(page, 500);
      }

      await page.getByRole("button", { name: "预览", exact: true }).click();
      const exitPreview2d = page.getByRole("button", { name: "退出预览" }).first();
      await expect(exitPreview2d).toBeVisible({ timeout: 15_000 });
      await waitForStableFrames(page, 1000);
      saveShot("13d_map2d_gis_vectors_preview.png", await captureCanvasPng(page));
      await assertCanvasNonBlank(page);
      await exitPreview2d.click();
      await waitForStableFrames(page, 500);

      const pub = await publishCurrentProject(page);
      const pubRes = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        await waitForStableFrames(pubRes.page, 1400);
        saveShot("14_map2d_gis_vectors_publish.png", await captureCanvasPng(pubRes.page, "canvas.scene"));
        pubRes.errorGate?.assertClean();
      } finally {
        pubRes.errorGate?.detach();
        await pubRes.page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("4. 世界地图一 & 世界地图二 right-side inspectors, live rendering & standalone /publish/", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      // 4a. 世界地图一 (dark shaded relief)
      await createAndOpenProject(page, request, "live-world-map-1", {
        trackIds: createdIds,
        viaApi: true,
      });
      await insertCatalogCard(page, "地图", "轮廓地图", "世界地图一");
      await waitForStableFrames(page, 1400);

      const panel = getRightPanel(page);
      const boardTree = page.locator('div[role="tree"][aria-label="看板图层"]');
      // Outer group panel is `世界地图一`; expand it to verify inner `世界地图一 | v0.1.0` child inspector
      const wm1Group = boardTree.locator('[role="treeitem"]').filter({ hasText: /^世界地图一$/ }).first();
      await expect(wm1Group).toBeVisible();
      await wm1Group.locator("button").first().click();
      const wm1Inner = boardTree.locator('[role="treeitem"]').filter({ hasText: /世界地图/ }).nth(1);
      await expect(wm1Inner).toBeVisible();
      await wm1Inner.click();
      await expect(panel.getByText("世界地图一 | v0.1.0")).toBeVisible();
      const wm1Shot = await captureCanvasPng(page);
      saveShot("15_world_map_1.png", wm1Shot);
      await assertCanvasNonBlank(page);

      const pub1 = await publishCurrentProject(page);
      const pub1Res = await openPublishedAndWaitReady(context, pub1.publishPath);
      try {
        await waitForStableFrames(pub1Res.page, 1400);
        saveShot("16_world_map_1_publish.png", await captureCanvasPng(pub1Res.page, "canvas.scene"));
        pub1Res.errorGate?.assertClean();
      } finally {
        pub1Res.errorGate?.detach();
        await pub1Res.page.close();
      }

      // 4b. 世界地图二 (light shaded relief)
      await createAndOpenProject(page, request, "live-world-map-2", {
        trackIds: createdIds,
        viaApi: true,
      });
      await insertCatalogCard(page, "地图", "轮廓地图", "世界地图二");
      await waitForStableFrames(page, 1400);

      const wm2Group = boardTree.locator('[role="treeitem"]').filter({ hasText: /^世界地图二$/ }).first();
      await expect(wm2Group).toBeVisible();
      await wm2Group.locator("button").first().click();
      const wm2Inner = boardTree.locator('[role="treeitem"]').filter({ hasText: /世界地图/ }).nth(1);
      await expect(wm2Inner).toBeVisible();
      await wm2Inner.click();
      await expect(panel.getByText("世界地图二 | v0.1.0")).toBeVisible();
      const wm2Shot = await captureCanvasPng(page);
      saveShot("17_world_map_2.png", wm2Shot);
      await assertCanvasNonBlank(page);

      const pub2 = await publishCurrentProject(page);
      const pub2Res = await openPublishedAndWaitReady(context, pub2.publishPath);
      try {
        await waitForStableFrames(pub2Res.page, 1400);
        saveShot("18_world_map_2_publish.png", await captureCanvasPng(pub2Res.page, "canvas.scene"));
        pub2Res.errorGate?.assertClean();
      } finally {
        pub2Res.errorGate?.detach();
        await pub2Res.page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
