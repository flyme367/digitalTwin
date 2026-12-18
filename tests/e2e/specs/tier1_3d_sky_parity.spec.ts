import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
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
  exitTwin3DEditMode,
  expandInspectorSection,
  expandSkySubbox,
  frame3DCamera,
  getProjectViaApi,
  getRightPanel,
  getRuntimeEnv,
  openPublishedAndWaitReady,
  orbit3DCanvas,
  publishCurrentProject,
  saveProjectViaMenu,
  select3DTreeNode,
  selectFieldOption,
  selectRightPanelTab,
  setFieldColor,
  setFieldNumber,
  setFieldSwitch,
  setSkyTextureUrl,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";
import { KIT_HDR_ASSETS } from "../support/twin3dFixtures";
import {
  DTCD_FILE_IDENTIFIER,
  DTPJ_FILE_IDENTIFIER,
  assertFlatBuffersIdentifier,
} from "../support/flatbuffersWire";
import {
  CanvasDocumentSnapshot,
  type TwinSceneDocument,
} from "../support/generated/canvas-document/canvas_document.js";
import { PublishedProject } from "../support/generated/published-project/published_project.js";

const ARTIFACT_DIR = process.env.E2E_SKY_ARTIFACT_DIR?.trim() || "";

function saveArtifact(name: string, png: Buffer): void {
  if (!ARTIFACT_DIR) return;
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
  fs.writeFileSync(path.join(ARTIFACT_DIR, name), png);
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

function bandDistance(
  a: ReturnType<typeof skyBandMean>,
  b: ReturnType<typeof skyBandMean>,
): number {
  return Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b);
}

function extractTwinSceneFromDtpj(dtpjSnapshot: Uint8Array | null): TwinSceneDocument {
  expect(dtpjSnapshot).toBeTruthy();
  const dtpjRoot = PublishedProject.getRootAsPublishedProject(
    assertFlatBuffersIdentifier(dtpjSnapshot!, DTPJ_FILE_IDENTIFIER),
  );
  const snapBytes = dtpjRoot.boards(0)?.canvasSnapshotArray();
  expect(snapBytes).toBeTruthy();
  const dtcdRoot = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
    assertFlatBuffersIdentifier(snapBytes!, DTCD_FILE_IDENTIFIER),
  );
  const board = dtcdRoot.activeBoard();
  expect(board).toBeTruthy();
  let twin = board?.twinScene() ?? null;
  if (!twin && board) {
    for (let i = 0; i < board.layersLength(); i += 1) {
      const candidate = board.layers(i)?.twinScene()?.twinScene();
      if (candidate) {
        twin = candidate;
        break;
      }
    }
  }
  expect(twin).toBeTruthy();
  return twin!;
}

async function assertNoClippedSkyRadios(panel: ReturnType<typeof getRightPanel>, tag: string): Promise<void> {
  const clipped = await panel.evaluate((root) => {
    const out: Array<{ group: string; label: string; scrollWidth: number; clientWidth: number }> = [];
    for (const group of Array.from(root.querySelectorAll('[role="radiogroup"]'))) {
      const gName = group.getAttribute("aria-label") || "";
      for (const span of Array.from(group.querySelectorAll("span"))) {
        const rect = span.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;
        if (span.scrollWidth > span.clientWidth + 1) {
          out.push({
            group: gName,
            label: (span.textContent || "").trim(),
            scrollWidth: span.scrollWidth,
            clientWidth: span.clientWidth,
          });
        }
      }
    }
    return out;
  });
  expect(clipped, `Clipped Sky segmented radios in ${tag}: ${JSON.stringify(clipped)}`).toEqual([]);
}

async function addSkyClickPopupInteraction(page: Page): Promise<void> {
  const panel = await selectRightPanelTab(page, "交互");
  await panel.getByRole("button", { name: /添加交互/ }).first().click();

  const popover = page
    .locator("[data-slot='popover-content'], .interact-dialog, [role='dialog']")
    .first();
  await expect(popover).toBeVisible();

  await popover.locator("#interact-trigger-select").first().click();
  await page.getByRole("option", { name: /^点击$/ }).first().click();

  await popover.locator("#interact-action-select").first().click();
  await page.getByRole("option", { name: /控制弹窗/ }).first().click();

  await popover.getByRole("button", { name: /确认|确定/ }).first().click();
  await expect(popover).toBeHidden();
}

test.describe("Tier 1 3D 天空 (ShanHaiBi v4.7.14 Full Parity & Published Verification)", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("S1-01 Standalone published URL renders dynamic sky (clouds+fog+weather) and static HDRI sky with zero errors & unclipped shadow range controls", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(180_000);
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "sky-pub-parity", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /^天空$/);

      const panel = getRightPanel(page);
      const giSection = await expandInspectorSection(panel, /^全局光照$/);
      const sunBox = await expandSkySubbox(giSection, "sun");
      const shadowBox = await expandSkySubbox(sunBox, "sun-shadow");

      // Check cascaded shadow `阴影范围` ("默认" / "使用范围盒") and all visible radios have zero truncation at default 288px
      const csmRangeGroup = shadowBox.getByRole("radiogroup", { name: /^阴影范围$/ });
      await expect(csmRangeGroup).toBeVisible();
      await assertNoClippedSkyRadios(panel, "288px-CSM");
      saveArtifact("01_shadow_csm_panel.png", await shadowBox.screenshot({ type: "png" }));

      // Switch to standard shadow (`普通阴影`), verify all 3 long rangeMode labels render unclipped & switch cleanly
      await selectFieldOption(shadowBox, /^类型$/, /普通阴影/);
      const stdRangeGroup = shadowBox.getByRole("radiogroup", { name: /^阴影范围$/ });
      await expect(stdRangeGroup).toBeVisible();
      await assertNoClippedSkyRadios(panel, "288px-STD");
      await selectFieldOption(shadowBox, /^阴影范围$/, /^手动设置半径$/);
      await expect(shadowBox.getByRole("spinbutton", { name: /^空间半径$/ }).first()).toBeVisible();
      await selectFieldOption(shadowBox, /^阴影范围$/, /^使用范围盒$/);
      await expect(shadowBox.getByText(/^阴影区域大小$/).first()).toBeVisible();
      await selectFieldOption(shadowBox, /^阴影范围$/, /^空间自适应$/);
      saveArtifact("02_shadow_std_panel.png", await shadowBox.screenshot({ type: "png" }));

      // Resize right inspector panel to minimum legal width (240px) and verify responsive wrapping keeps ZERO labels clipped
      const resizer = page.getByRole("button", { name: "调整右侧属性面板宽度" }).first();
      const rBox = await resizer.boundingBox();
      expect(rBox).toBeTruthy();
      await page.mouse.move(rBox!.x + rBox!.width / 2, rBox!.y + rBox!.height / 2);
      await page.mouse.down();
      await page.mouse.move(rBox!.x + 120, rBox!.y + rBox!.height / 2, { steps: 8 });
      await page.mouse.up();
      await waitForAnimationFrames(page, 2);

      await selectFieldOption(shadowBox, /^类型$/, /级联阴影/);
      await assertNoClippedSkyRadios(panel, "240px-CSM");
      await selectFieldOption(shadowBox, /^类型$/, /普通阴影/);
      await assertNoClippedSkyRadios(panel, "240px-STD");

      // Restore inspector width to default (~288px) and switch back to Cascaded Shadows
      const narrowResizerBox = await resizer.boundingBox();
      expect(narrowResizerBox).toBeTruthy();
      await page.mouse.move(
        narrowResizerBox!.x + narrowResizerBox!.width / 2,
        narrowResizerBox!.y + narrowResizerBox!.height / 2,
      );
      await page.mouse.down();
      await page.mouse.move(narrowResizerBox!.x - 48, narrowResizerBox!.y + narrowResizerBox!.height / 2, {
        steps: 6,
      });
      await page.mouse.up();
      await waitForAnimationFrames(page, 2);
      await selectFieldOption(shadowBox, /^类型$/, /级联阴影/);

      // Position camera low looking across buildings toward the horizon so sky, clouds, fog & weather are all visible
      await frame3DCamera(page, [16, 2.5, 18], [0, 5.5, 0]);
      await select3DTreeNode(page, /^天空$/);

      // Configure dynamic sky + clouds + fog + volumetric fog + rain weather
      const cloudSection = await expandInspectorSection(panel, /^云$/);
      await setFieldSwitch(cloudSection, /云开关/, true);
      const cumulusBox = await expandSkySubbox(cloudSection, "cumulus");
      await selectFieldOption(cumulusBox, /^云层控制$/, /^高级$/);
      await setFieldNumber(cumulusBox, /^云层覆盖$/, "0.75");
      const cirrusBox = await expandSkySubbox(cloudSection, "cirrus");
      await selectFieldOption(cirrusBox, /^卷云类型$/, /絮状/);

      const fogSection = await expandInspectorSection(panel, /^雾$/);
      await setFieldNumber(fogSection, /^密度$/, "0.015");
      await setFieldNumber(fogSection, /^高度衰减$/, "1.2");
      const volFogBox = await expandSkySubbox(fogSection, "volumetric-fog");
      await setFieldSwitch(volFogBox, /^是否启用体积雾$/, true);
      await setFieldColor(volFogBox, /^体积雾颜色$/, "#88aacc");

      const weatherSection = await expandInspectorSection(panel, /^天气$/);
      await selectFieldOption(weatherSection, /^天气选择$/, /下雨/);
      await setFieldNumber(weatherSection, /^雨量大小$/, "0.8");
      await setFieldNumber(weatherSection, /^积水大小$/, "0.6");

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      const pubDyn = await publishCurrentProject(page);

      // Verify standalone published URL (`/publish/?project=<slug>`) renders dynamic sky + clouds/fog/weather
      const openedDyn = await openPublishedAndWaitReady(context, pubDyn.publishPath);
      let pubDynPng: Buffer;
      try {
        await openedDyn.page.waitForTimeout(1500);
        await waitForAnimationFrames(openedDyn.page, 4);
        pubDynPng = await captureCanvasPng(openedDyn.page, "canvas.scene[data-engine]");
        saveArtifact("03_published_dynamic_sky.png", pubDynPng);
        await assertCanvasNonBlank(openedDyn.page, "canvas.scene[data-engine]");
        openedDyn.errorGate?.assertClean();
      } finally {
        openedDyn.errorGate?.detach();
        await openedDyn.page.close();
      }

      // Also verify direct slug path (`/publish/<slug>`) returns HTTP 200
      const slugResp = await request.get(`${getRuntimeEnv().baseUrl}/publish/${pubDyn.slug}`);
      expect(slugResp.status()).toBe(200);

      // Re-enter 3D edit mode, clear rain/fog, switch to Static HDRI Sky, save & republish
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /^天空$/);
      const basicPanel = getRightPanel(page);
      const weatherSectionOff = await expandInspectorSection(basicPanel, /^天气$/);
      await selectFieldOption(weatherSectionOff, /^天气选择$/, /无天气/);
      const fogSectionOff = await expandInspectorSection(basicPanel, /^雾$/);
      await setFieldNumber(fogSectionOff, /^密度$/, "0");
      await selectFieldOption(basicPanel, /^天空类型$/, /静态天空/);
      await setSkyTextureUrl(basicPanel, "天空贴图", KIT_HDR_ASSETS.medium65k.publicUrl);
      await setFieldNumber(basicPanel, /^天空贴图强度$/, "1");
      await page.waitForTimeout(1200);
      await waitForAnimationFrames(page, 4);

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      const pubStatic = await publishCurrentProject(page);

      const openedStatic = await openPublishedAndWaitReady(context, pubStatic.publishPath);
      try {
        await openedStatic.page.waitForTimeout(2500);
        await waitForAnimationFrames(openedStatic.page, 5);
        const pubStaticPng = await captureCanvasPng(openedStatic.page, "canvas.scene[data-engine]");
        saveArtifact("04_published_static_hdri_sky.png", pubStaticPng);
        await assertCanvasNonBlank(openedStatic.page, "canvas.scene[data-engine]");
        assertCanvasMutated(pubDynPng, pubStaticPng, 0.01);
        openedStatic.errorGate?.assertClean();
      } finally {
        openedStatic.errorGate?.detach();
        await openedStatic.page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("S1-02 Live StaticSkyCubeCluster error rejection, sparse slot preservation, distinct 6-face upload, DTCD reload & published rendering", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(180_000);
    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/400|415|Bad Request|Unsupported Media Type|Failed to load resource/i],
    });
    try {
      const project = await create3DProject(page, request, "blank-3d", "sky-6face-cube", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /^天空$/);

      const panel = getRightPanel(page);
      await selectFieldOption(panel, /^天空类型$/, /静态天空/);
      await selectFieldOption(panel, /^天空贴图类型$/, /立方体贴图/);

      // Switch StaticSkyCubeCluster to list layout
      await panel.getByRole("button", { name: "天空贴图列表布局", exact: true }).click();

      // 1) Invalid non-image upload (.exe) must surface toast error, NOT poison face with blob: URL
      const invalidRespPromise = page.waitForResponse(
        (res) => res.url().includes("/api/project-assets") && res.request().method() === "POST",
        { timeout: 25_000 },
      );
      const [badChooser] = await Promise.all([
        page.waitForEvent("filechooser", { timeout: 10_000 }),
        panel.getByRole("button", { name: "上传天空 px 贴图", exact: true }).click(),
      ]);
      await badChooser.setFiles({
        name: "bad-sky.exe",
        mimeType: "application/x-msdownload",
        buffer: Buffer.from("MZnot-an-image"),
      });
      expect([400, 415]).toContain((await invalidRespPromise).status());
      await page.waitForTimeout(300);
      await expect(panel.getByRole("textbox", { name: "天空 px 贴图", exact: true })).toHaveValue("");

      // 2) Sparse upload (only py & nz), save/reload, and verify exact positional slots survive DTCD round-trip
      const faces = ["px", "py", "pz", "nx", "ny", "nz"] as const;
      const faceColors: ReadonlyArray<[number, number, number]> = [
        [235, 45, 45], // px: red
        [45, 95, 240], // py: blue
        [40, 220, 70], // pz: green
        [40, 215, 225], // nx: cyan
        [235, 215, 45], // ny: yellow
        [220, 45, 220], // nz: magenta
      ];
      const uploadFace = async (
        targetPanel: ReturnType<typeof getRightPanel>,
        idx: number,
      ): Promise<string> => {
        const face = faces[idx]!;
        const [r, g, b] = faceColors[idx]!;
        const respPromise = page.waitForResponse(
          (res) => res.url().includes("/api/project-assets") && res.request().method() === "POST",
          { timeout: 25_000 },
        );
        const [chooser] = await Promise.all([
          page.waitForEvent("filechooser", { timeout: 10_000 }),
          targetPanel.getByRole("button", { name: `上传天空 ${face} 贴图`, exact: true }).click(),
        ]);
        await chooser.setFiles({
          name: `sky-cube-${face}.png`,
          mimeType: "image/png",
          buffer: makeSolidPng(r, g, b),
        });
        expect((await respPromise).status()).toBe(200);
        const faceInput = targetPanel.getByRole("textbox", { name: `天空 ${face} 贴图`, exact: true });
        await expect(faceInput).toHaveValue(/\/api\/project-assets\//, { timeout: 10_000 });
        return faceInput.inputValue();
      };

      const pyUrl = await uploadFace(panel, 1);
      const nzUrl = await uploadFace(panel, 5);
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);

      const sparseSaved = await getProjectViaApi(request, project.id);
      const sparseSky = extractTwinSceneFromDtpj(sparseSaved.dtpjSnapshot).sky();
      expect(sparseSky).toBeTruthy();
      expect(
        Array.from({ length: sparseSky!.skyTexturesClusterLength() }, (_, i) => sparseSky!.skyTexturesCluster(i) ?? ""),
      ).toEqual(["", pyUrl, "", "", "", nzUrl]);

      // Reload & upload remaining 4 faces (px, pz, nx, ny) with distinct colors
      await page.reload();
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /^天空$/);
      const panelAfterSparse = getRightPanel(page);
      await panelAfterSparse.getByRole("button", { name: "天空贴图列表布局", exact: true }).click();
      await expect(panelAfterSparse.getByRole("textbox", { name: "天空 px 贴图", exact: true })).toHaveValue("");
      await expect(panelAfterSparse.getByRole("textbox", { name: "天空 py 贴图", exact: true })).toHaveValue(pyUrl);
      await expect(panelAfterSparse.getByRole("textbox", { name: "天空 nz 贴图", exact: true })).toHaveValue(nzUrl);

      const uploadedUrls: string[] = ["", pyUrl, "", "", "", nzUrl];
      for (const idx of [0, 2, 3, 4]) {
        uploadedUrls[idx] = await uploadFace(panelAfterSparse, idx);
      }
      expect(uploadedUrls.every((u) => u.includes("/api/project-assets/"))).toBe(true);

      // 3) Verify live viewport renders distinct colors across cubemap faces when orbiting camera
      await page.waitForTimeout(3_000);
      await waitForAnimationFrames(page, 4);
      const cubePngA = await captureCanvasPng(page);
      saveArtifact("05_sky_6face_editor.png", cubePngA);
      const cubeSkyA = skyBandMean(cubePngA);

      await orbit3DCanvas(page, 220, 0);
      await waitForAnimationFrames(page, 4);
      const cubePngB = await captureCanvasPng(page);
      const cubeSkyB = skyBandMean(cubePngB);
      expect(
        bandDistance(cubeSkyA, cubeSkyB),
        `Expected orbiting across distinct 6-face cubemap colors to change sky band (${JSON.stringify(cubeSkyA)} vs ${JSON.stringify(cubeSkyB)})`,
      ).toBeGreaterThan(35);
      // Orbit back for consistent reload comparison
      await orbit3DCanvas(page, -220, 0);
      await waitForAnimationFrames(page, 4);
      const cubePng = await captureCanvasPng(page);
      const cubeSky = skyBandMean(cubePng);

      // 4) Save, reload, and verify binary DTCD + UI + rendered pixels persist 1:1
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);

      const saved = await getProjectViaApi(request, project.id);
      const twin = extractTwinSceneFromDtpj(saved.dtpjSnapshot);
      const savedSky = twin.sky();
      expect(savedSky).toBeTruthy();
      expect(savedSky!.skyTexturesClusterLength()).toBe(6);
      const savedUrls = Array.from(
        { length: savedSky!.skyTexturesClusterLength() },
        (_, i) => savedSky!.skyTexturesCluster(i) ?? "",
      );
      expect(savedUrls).toEqual(uploadedUrls);

      await page.reload();
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /^天空$/);

      const reloadedPanel = getRightPanel(page);
      await reloadedPanel.getByRole("button", { name: "天空贴图列表布局", exact: true }).click();
      for (let idx = 0; idx < faces.length; idx += 1) {
        const face = faces[idx]!;
        const faceInput = reloadedPanel.getByRole("textbox", {
          name: `天空 ${face} 贴图`,
          exact: true,
        });
        await expect(faceInput).toHaveValue(uploadedUrls[idx]!);
      }

      await page.waitForTimeout(3_000);
      await waitForAnimationFrames(page, 4);
      const reloadedPng = await captureCanvasPng(page);
      saveArtifact("06_sky_6face_reloaded.png", reloadedPng);
      const reloadedSky = skyBandMean(reloadedPng);
      expect(bandDistance(cubeSky, reloadedSky)).toBeLessThan(20);

      // 5) Verify standalone published page renders the persisted 6-face cubemap sky
      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        await opened.page.waitForTimeout(3_500);
        await waitForAnimationFrames(opened.page, 4);
        const pubPng = await captureCanvasPng(opened.page, "canvas.scene[data-engine]");
        saveArtifact("07_sky_6face_published.png", pubPng);
        const pubSky = skyBandMean(pubPng);
        expect(bandDistance(cubeSky, pubSky)).toBeLessThan(35);
        opened.errorGate?.assertClean();
      } finally {
        opened.errorGate?.detach();
        await opened.page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("S1-03 Live 其他 > 允许点击 (__sky__) picking & interaction rule trigger across Editor, Preview, and Published runtime", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(180_000);
    const errorGate = attachErrorGate(page);
    try {
      const project = await create3DProject(page, request, "blank-3d", "sky-allow-pick", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const panel = getRightPanel(page);

      // 1) Default allow-pick=false: clicking sky band must NOT select 天空
      await select3DTreeNode(page, /^平面$/);
      await expect(panel.getByText(/天空 \| v4\.7\.14/)).toHaveCount(0);
      await clickCanvasPoint(page, 0.55, 0.12);
      await page.waitForTimeout(400);
      await expect(panel.getByText(/天空 \| v4\.7\.14/)).toHaveCount(0);

      // 2) Enable 其他 > 允许点击 + 点选距离: clicking sky band must select 天空
      await select3DTreeNode(page, /^天空$/);
      const otherSection = await expandInspectorSection(panel, /^其他$/);
      await setFieldSwitch(otherSection, /^允许点击$/, true);
      await setFieldNumber(otherSection, /^点选距离$/, "300");

      await select3DTreeNode(page, /^平面$/);
      await expect(panel.getByText(/天空 \| v4\.7\.14/)).toHaveCount(0);
      await clickCanvasPoint(page, 0.55, 0.12);
      await expect(panel.getByText(/天空 \| v4\.7\.14/).first()).toBeVisible({ timeout: 5_000 });

      // 3) Bind `点击` -> `控制弹窗` interaction rule on 天空 (`__sky__`), save & verify in Preview + Published
      await addSkyClickPopupInteraction(page);
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);

      const saved = await getProjectViaApi(request, project.id);
      const twin = extractTwinSceneFromDtpj(saved.dtpjSnapshot);
      expect(twin.sky()?.allowPick()).toBe(true);

      // Preview verification (click + hover enter/leave on `__sky__`)
      await page.evaluate(() => {
        const w = window as unknown as Record<string, unknown>;
        const clicked: unknown[] = [];
        const popups: unknown[] = [];
        const hoverEnter: unknown[] = [];
        const hoverLeave: unknown[] = [];
        w.__skyClickEvents = clicked;
        w.__skyPopupEvents = popups;
        w.__skyHoverEnter = hoverEnter;
        w.__skyHoverLeave = hoverLeave;
        window.addEventListener("dt:object-clicked", (ev) => {
          clicked.push((ev as CustomEvent).detail);
        });
        window.addEventListener("dt:control-popup", (ev) => {
          popups.push((ev as CustomEvent).detail);
        });
        window.addEventListener("dt:object-hover-enter", (ev) => {
          hoverEnter.push((ev as CustomEvent).detail);
        });
        window.addEventListener("dt:object-hover-leave", (ev) => {
          hoverLeave.push((ev as CustomEvent).detail);
        });
      });

      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 4);

      const previewCanvasBox = await page.locator("canvas[data-engine]").first().boundingBox();
      expect(previewCanvasBox).toBeTruthy();
      const exitPreviewBox = await previewDialog.getByRole("button", { name: "退出预览" }).boundingBox();
      expect(exitPreviewBox).toBeTruthy();
      // Hover sky band -> move off canvas onto bottom preview toolbar -> verify hover enter & leave for `__sky__`
      await page.mouse.move(
        previewCanvasBox!.x + previewCanvasBox!.width * 0.55,
        previewCanvasBox!.y + previewCanvasBox!.height * 0.12,
        { steps: 4 },
      );
      await waitForAnimationFrames(page, 2);
      await page.mouse.move(
        exitPreviewBox!.x + exitPreviewBox!.width * 0.5,
        exitPreviewBox!.y + exitPreviewBox!.height * 0.5,
        { steps: 4 },
      );
      await waitForAnimationFrames(page, 2);

      await clickCanvasPoint(page, 0.55, 0.12);
      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const w = window as unknown as {
                __skyClickEvents?: Array<{ nodeId?: string }>;
                __skyPopupEvents?: Array<{ nodeId?: string }>;
                __skyHoverEnter?: Array<{ nodeId?: string }>;
                __skyHoverLeave?: Array<{ nodeId?: string }>;
              };
              return {
                clickedSky: (w.__skyClickEvents ?? []).some((e) => e?.nodeId === "__sky__"),
                popupTriggered: (w.__skyPopupEvents ?? []).length > 0,
                hoveredSkyEnter: (w.__skyHoverEnter ?? []).some((e) => e?.nodeId === "__sky__"),
                hoveredSkyLeave: (w.__skyHoverLeave ?? []).some((e) => e?.nodeId === "__sky__"),
              };
            }),
          { timeout: 6_000 },
        )
        .toEqual({
          clickedSky: true,
          popupTriggered: true,
          hoveredSkyEnter: true,
          hoveredSkyLeave: true,
        });

      await previewDialog.getByRole("button", { name: "退出预览" }).click();
      await expect(previewDialog).toBeHidden();

      // Standalone Published URL verification for `__sky__` click & hover interaction triggers
      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        await opened.page.evaluate(() => {
          const w = window as unknown as Record<string, unknown>;
          const clicked: unknown[] = [];
          const hoverEnter: unknown[] = [];
          const hoverLeave: unknown[] = [];
          w.__skyClickEvents = clicked;
          w.__skyHoverEnter = hoverEnter;
          w.__skyHoverLeave = hoverLeave;
          window.addEventListener("dt:object-clicked", (ev) => {
            clicked.push((ev as CustomEvent).detail);
          });
          window.addEventListener("dt:object-hover-enter", (ev) => {
            hoverEnter.push((ev as CustomEvent).detail);
          });
          window.addEventListener("dt:object-hover-leave", (ev) => {
            hoverLeave.push((ev as CustomEvent).detail);
          });
        });

        await waitForAnimationFrames(opened.page, 4);
        const pubBox = await opened.page.locator("canvas.scene[data-engine]").first().boundingBox();
        expect(pubBox).toBeTruthy();
        const viewerBarBox = await opened.page.locator(".viewer-bar").first().boundingBox();
        expect(viewerBarBox).toBeTruthy();
        await opened.page.mouse.move(
          pubBox!.x + pubBox!.width * 0.55,
          pubBox!.y + pubBox!.height * 0.12,
          { steps: 4 },
        );
        await waitForAnimationFrames(opened.page, 2);
        await opened.page.mouse.move(
          viewerBarBox!.x + viewerBarBox!.width * 0.5,
          viewerBarBox!.y + viewerBarBox!.height * 0.5,
          { steps: 4 },
        );
        await waitForAnimationFrames(opened.page, 2);

        await clickCanvasPoint(opened.page, 0.55, 0.12, "left", "canvas.scene[data-engine]");
        await expect
          .poll(
            async () =>
              opened.page.evaluate(() => {
                const w = window as unknown as {
                  __skyClickEvents?: Array<{ nodeId?: string }>;
                  __skyHoverEnter?: Array<{ nodeId?: string }>;
                  __skyHoverLeave?: Array<{ nodeId?: string }>;
                };
                return {
                  clickedSky: (w.__skyClickEvents ?? []).some((e) => e?.nodeId === "__sky__"),
                  hoveredSkyEnter: (w.__skyHoverEnter ?? []).some((e) => e?.nodeId === "__sky__"),
                  hoveredSkyLeave: (w.__skyHoverLeave ?? []).some((e) => e?.nodeId === "__sky__"),
                };
              }),
            { timeout: 6_000 },
          )
          .toEqual({ clickedSky: true, hoveredSkyEnter: true, hoveredSkyLeave: true });
        // Published runtime renders the triggered 3D popup overlay card directly in the DOM
        await expect(
          opened.page.locator('[data-popup-open="true"].twin-popup, [role="dialog"].twin-popup').first(),
        ).toBeVisible({ timeout: 6_000 });
        saveArtifact("08_sky_allow_pick_published_popup.png", await opened.page.screenshot({ type: "png" }));
        opened.errorGate?.assertClean();
      } finally {
        opened.errorGate?.detach();
        await opened.page.close();
      }

      // 4) Negative check: disable 允许点击 -> clicking/hovering sky in Preview must NOT fire `__sky__` events
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /^天空$/);
      await selectRightPanelTab(page, "样式");
      const otherSectionOff = await expandInspectorSection(getRightPanel(page), /^其他$/);
      await setFieldSwitch(otherSectionOff, /^允许点击$/, false);
      await exitTwin3DEditMode(page);

      await page.evaluate(() => {
        const w = window as unknown as {
          __skyClickEvents?: unknown[];
          __skyPopupEvents?: unknown[];
          __skyHoverEnter?: unknown[];
          __skyHoverLeave?: unknown[];
        };
        if (w.__skyClickEvents) w.__skyClickEvents.length = 0;
        if (w.__skyPopupEvents) w.__skyPopupEvents.length = 0;
        if (w.__skyHoverEnter) w.__skyHoverEnter.length = 0;
        if (w.__skyHoverLeave) w.__skyHoverLeave.length = 0;
      });
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 4);

      await page.mouse.move(
        previewCanvasBox!.x + previewCanvasBox!.width * 0.55,
        previewCanvasBox!.y + previewCanvasBox!.height * 0.12,
        { steps: 4 },
      );
      await clickCanvasPoint(page, 0.55, 0.12);
      await page.waitForTimeout(600);
      const afterOff = await page.evaluate(() => {
        const w = window as unknown as {
          __skyClickEvents?: Array<{ nodeId?: string }>;
          __skyPopupEvents?: unknown[];
          __skyHoverEnter?: Array<{ nodeId?: string }>;
        };
        return {
          clickedSky: (w.__skyClickEvents ?? []).some((e) => e?.nodeId === "__sky__"),
          popupCount: (w.__skyPopupEvents ?? []).length,
          hoveredSky: (w.__skyHoverEnter ?? []).some((e) => e?.nodeId === "__sky__"),
        };
      });
      expect(afterOff).toEqual({ clickedSky: false, popupCount: 0, hoveredSky: false });
      await previewDialog.getByRole("button", { name: "退出预览" }).click();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("S1-04 Live WebGPU backend verification: Atmosphere, ContactShadows, VolumetricFog, and CSM shadows", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(180_000);
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "sky-webgpu-verify", {
        trackIds: createdIds,
      });

      const gpuProbe = await page.evaluate(async () => {
        const nav = navigator as Navigator & {
          gpu?: {
            requestAdapter(): Promise<{
              info?: {
                vendor?: string;
                architecture?: string;
                device?: string;
                description?: string;
              };
            } | null>;
          };
        };
        if (!nav.gpu?.requestAdapter) {
          return { hasGpu: false, adapter: false, info: null };
        }
        const adapter = await nav.gpu.requestAdapter();
        return {
          hasGpu: true,
          adapter: Boolean(adapter),
          info: adapter?.info
            ? {
                vendor: adapter.info.vendor ?? "",
                architecture: adapter.info.architecture ?? "",
                device: adapter.info.device ?? "",
                description: adapter.info.description ?? "",
              }
            : null,
        };
      });

      await enterTwin3DEditMode(page, "menu");
      const editorEngine = await page
        .locator("canvas[data-engine]")
        .first()
        .getAttribute("data-engine");
      console.log(
        `[sky-webgpu] probe=${JSON.stringify(gpuProbe)} editor data-engine=${editorEngine}`,
      );

      // When the host browser exposes a WebGPU adapter (e.g. Apple Metal-3), assert the 3D surface actually runs on WebGPU
      if (gpuProbe.adapter) {
        expect(editorEngine).toBe("webgpu");
      } else {
        expect(editorEngine).toMatch(/^(webgpu|webgl2)$/);
      }

      // Frame camera so horizon atmosphere + buildings + shadows + ground are all in view
      await frame3DCamera(page, [16, 3.2, 18], [0, 4.2, 0]);
      await select3DTreeNode(page, /^天空$/);
      const panel = getRightPanel(page);

      const basePng = await captureCanvasPng(page);
      saveArtifact("09_webgpu_base.png", basePng);

      // 1) CSM shadows + ContactShadows + God Rays
      const giSection = await expandInspectorSection(panel, /^全局光照$/);
      const sunBox = await expandSkySubbox(giSection, "sun");
      const shadowBox = await expandSkySubbox(sunBox, "sun-shadow");
      await selectFieldOption(shadowBox, /^类型$/, /级联阴影/);
      await selectFieldOption(shadowBox, /^级联次数$/, /^4$/);
      await selectFieldOption(shadowBox, /^分辨率$/, /^2048$/);
      await setFieldNumber(sunBox, /^太阳方位角$/, "-60");

      const contactBox = await expandSkySubbox(sunBox, "contact-shadow");
      await setFieldSwitch(contactBox, /^启用接触阴影$/, true);
      await setFieldNumber(contactBox, /^亮度$/, "0.75");
      await setFieldNumber(contactBox, /^步进次数$/, "16");

      const godRaysBox = await expandSkySubbox(sunBox, "god-rays");
      await setFieldSwitch(godRaysBox, /^启用光束$/, true);
      await waitForAnimationFrames(page, 5);
      const csmContactNegPng = await captureCanvasPng(page);
      saveArtifact("10_webgpu_csm_contact_az_neg60.png", csmContactNegPng);

      await setFieldNumber(sunBox, /^太阳方位角$/, "60");
      await waitForAnimationFrames(page, 5);
      const csmContactPosPng = await captureCanvasPng(page);
      saveArtifact("11_webgpu_csm_contact_az_pos60.png", csmContactPosPng);
      assertCanvasMutated(csmContactNegPng, csmContactPosPng, 0.005);

      // 2) VolumetricFog
      const fogSection = await expandInspectorSection(panel, /^雾$/);
      await setFieldNumber(fogSection, /^密度$/, "0.02");
      await setFieldNumber(fogSection, /^高度衰减$/, "0.8");
      const volFogBox = await expandSkySubbox(fogSection, "volumetric-fog");
      await setFieldSwitch(volFogBox, /^是否启用体积雾$/, true);
      await setFieldNumber(volFogBox, /^消光范围$/, "3");
      await setFieldColor(volFogBox, /^体积雾颜色$/, "#77aadd");
      await waitForAnimationFrames(page, 5);
      const volFogPng = await captureCanvasPng(page);
      saveArtifact("12_webgpu_volumetric_fog.png", volFogPng);
      assertCanvasMutated(csmContactPosPng, volFogPng, 0.005);

      // 3) Atmosphere (Rayleigh + Mie scattering)
      const atmoSection = await expandInspectorSection(panel, /^大气散射$/);
      const scatteringTabs = atmoSection.getByTestId("sky-subbox-scattering-tabs");
      await scatteringTabs.scrollIntoViewIfNeeded();
      await scatteringTabs.getByRole("tab", { name: "瑞利散射", exact: true }).click();
      await setFieldNumber(
        scatteringTabs.locator('.panel-row:has([title="rayleigh-scattering-scale"])'),
        /^散射范围$/,
        "0.25",
      );
      await scatteringTabs.getByRole("tab", { name: "米氏散射", exact: true }).click();
      await setFieldNumber(
        scatteringTabs.locator('.panel-row:has([title="mie-scattering-scale"])'),
        /^散射范围$/,
        "1.2",
      );
      await waitForAnimationFrames(page, 5);
      const atmoPng = await captureCanvasPng(page);
      saveArtifact("13_webgpu_atmosphere_scattering.png", atmoPng);
      assertCanvasMutated(volFogPng, atmoPng, 0.003);

      // 4) Publish and confirm standalone published canvas acquires WebGPU CONCURRENTLY while the heavy-FX editor tab stays open
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        const pubEngine = await opened.page
          .locator("canvas.scene[data-engine]")
          .first()
          .getAttribute("data-engine");
        console.log(`[sky-webgpu] published data-engine=${pubEngine}`);
        if (gpuProbe.adapter) {
          expect(pubEngine).toBe("webgpu");
        }
        await waitForAnimationFrames(opened.page, 5);
        const pubPng = await captureCanvasPng(opened.page, "canvas.scene[data-engine]");
        saveArtifact("14_webgpu_published_full.png", pubPng);
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        opened.errorGate?.assertClean();
      } finally {
        opened.errorGate?.detach();
        await opened.page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
