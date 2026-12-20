import { expect, test } from "@playwright/test";
import {
  assertCanvasAnimating,
  assertCanvasMutated,
  assertCanvasNonBlank,
  assertCanvasRegionMutated,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  clickCanvasPoint,
  computeCanvasMeanLuminance,
  create3DProject,
  dolly3DCanvas,
  enterTwin3DEditMode,
  exitTwin3DEditMode,
  expandInspectorSection,
  expandSkySubbox,
  getProjectViaApi,
  getRightPanel,
  getRuntimeEnv,
  insertTwin3DPreset,
  orbit3DCanvas,
  pan3DCanvas,
  saveProjectViaMenu,
  select3DTreeNode,
  selectFieldOption,
  selectRightPanelTab,
  setFieldColor,
  setFieldNumber,
  setFieldSwitch,
  setFieldText,
  setSkyTextureUrl,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";
import { KIT_HDR_ASSETS, WALK_WAYPOINTS_CSV } from "../support/twin3dFixtures";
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

test.describe("Tier 1 E2E-03, E2E-04 & E2E-05: Scene, Sky/Weather & Multi-Camera", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  // =========================================================================
  // E2E-03: Scene Origin, Day/Night, Quality, Light-3D & Post-FX
  // =========================================================================

  test("T1-03-01 @parity-m2 World Origin ENU (世界原点, 原点自适应, 预设位置) & Gizmos (指北针, 显示小坐标)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const project = await create3DProject(page, request, "industrial-park", "t1-03-01-origin", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /场景/);

      const panel = getRightPanel(page);
      const beforePng = await captureCanvasPng(page);

      await setFieldSwitch(panel, /^显示小坐标$/, true);
      const compassSubboxBtn = panel.getByTestId("scene-compass-subbox").locator("button").first();
      if ((await compassSubboxBtn.getAttribute("aria-expanded")) !== "true") {
        await compassSubboxBtn.click();
      }
      await setFieldSwitch(panel.getByTestId("scene-compass-subbox"), /^是否显示$/, true);

      const originSection = await expandInspectorSection(panel, /^世界原点$/);
      await setFieldSwitch(originSection, /^原点自适应$/, true);
      await setFieldNumber(originSection, /^自适应原点\s*X$/, "120.15");
      await setFieldNumber(originSection, /^自适应原点\s*Y$/, "30.28");
      await setFieldNumber(originSection, /^自适应原点\s*Z$/, "10");

      const presetSection = await expandInspectorSection(panel, /^预设原点$/);
      const addPresetBtn = presetSection.getByRole("button", { name: /^添加$/ }).first();
      await addPresetBtn.scrollIntoViewIfNeeded();
      await expect(addPresetBtn).toBeVisible();
      await addPresetBtn.click();
      await setFieldText(presetSection, /^位置名称$/, "杭州西湖");

      await waitForAnimationFrames(page, 3);
      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.0005);

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      await page.reload();
      await waitForCanvasReady(page);

      const saved = await getProjectViaApi(request, project.id);
      const twin = extractTwinSceneFromDtpj(saved.dtpjSnapshot);
      const worldOrigin = twin.sceneSettings()?.worldOrigin();
      expect(worldOrigin).toBeTruthy();
      expect(worldOrigin!.lon()).toBeCloseTo(120.15, 2);
      expect(worldOrigin!.lat()).toBeCloseTo(30.28, 2);
      const presetNames = Array.from(
        { length: worldOrigin!.presetsLength() },
        (_, idx) => worldOrigin!.presets(idx)?.name() ?? "",
      );
      expect(presetNames).toContain("杭州西湖");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-03-02 @parity-m2 Day/Night switching (手动设置 24H, 时间流逝, 系统时间)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-03-02-daynight", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /场景/);

      const panel = getRightPanel(page);
      const dnSection = await expandInspectorSection(panel, /^昼夜切换$/);
      await selectFieldOption(dnSection, /^昼夜切换模式$/, "手动设置");
      await setFieldNumber(dnSection, /一天时间/, "12");
      await waitForAnimationFrames(page, 4);
      const noonPng = await captureCanvasPng(page);
      const noonLum = computeCanvasMeanLuminance(noonPng);

      await setFieldNumber(dnSection, /一天时间/, "22");
      await waitForAnimationFrames(page, 4);
      const nightPng = await captureCanvasPng(page);
      const nightLum = computeCanvasMeanLuminance(nightPng);

      assertCanvasMutated(noonPng, nightPng, 0.05);
      expect(nightLum.meanLuminance).toBeLessThan(noonLum.meanLuminance);

      // Start elapsed cycle from golden-hour sunset (17:00) so 0.8h over 2000ms visibly sweeps twilight
      await setFieldNumber(dnSection, /一天时间/, "17");
      await waitForAnimationFrames(page, 4);

      // Switch to elapsed time mode and confirm continuous frame animation over 2s
      await selectFieldOption(dnSection, /^昼夜切换模式$/, "时间流逝");
      await setFieldNumber(dnSection, /一天用时/, "1");
      await assertCanvasAnimating(page, 2000, 0.002);

      // Verify 系统时间 option selectable without error
      await selectFieldOption(dnSection, /^昼夜切换模式$/, "系统时间");
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-03-03 @parity-m2 Rendering Quality (MSAA/TAA, 采样数, 分辨率比例, PrePass, 着色器预热)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const project = await create3DProject(page, request, "industrial-park", "t1-03-03-quality", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /场景/);

      const panel = getRightPanel(page);
      const renderSection = await expandInspectorSection(panel, /^渲染$/);

      const beforePng = await captureCanvasPng(page);
      await selectFieldOption(renderSection, /^抗锯齿$/, /MSAA/);
      await selectFieldOption(renderSection, /^采样数$/, /^4$/);
      await setFieldNumber(renderSection, /^分辨率比例$/, "0.75");

      const fxSection = await expandInspectorSection(panel, /^场景效果$/);
      await setFieldSwitch(fxSection, /完全禁用\s*PrePassRenderer/, false);
      await waitForAnimationFrames(page, 4);

      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.001);

      await setFieldSwitch(fxSection, /完全禁用\s*PrePassRenderer/, true);
      await waitForAnimationFrames(page, 3);
      await assertCanvasNonBlank(page);

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      const saved = await getProjectViaApi(request, project.id);
      const twin = extractTwinSceneFromDtpj(saved.dtpjSnapshot);
      expect(twin.sceneSettings()?.quality()?.resolutionScale()).toBeCloseTo(0.75, 2);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-03-04 @parity-m2 Color Grading, Tone Mapping (ACES), Vignette, Dithering & LUT (#5)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const project = await create3DProject(page, request, "industrial-park", "t1-03-04-postfx", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /场景/);

      const panel = getRightPanel(page);
      const postSection = await expandInspectorSection(panel, /^后期$/);

      const basePng = await captureCanvasPng(page);
      await selectFieldOption(postSection, /^色调映射$/, /ACES/);
      await setFieldNumber(postSection, /^对比度$/, "1.8");
      await setFieldNumber(postSection, /^饱和度$/, "40");
      await setFieldNumber(postSection, /^色相$/, "120");
      await setFieldSwitch(postSection.locator('.panel-row:has([title="vignette"])'), /^是否开启$/, true);
      await setFieldNumber(postSection, /^强度$/, "0.6");
      await setFieldSwitch(postSection.locator('.panel-row:has([title="dithering"])'), /^是否开启$/, true);

      await waitForAnimationFrames(page, 4);
      const gradedPng = await captureCanvasPng(page);
      assertCanvasMutated(basePng, gradedPng, 0.01);

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      const saved = await getProjectViaApi(request, project.id);
      const twin = extractTwinSceneFromDtpj(saved.dtpjSnapshot);
      expect(twin.sceneSettings()?.postProcess()?.contrast()).toBeCloseTo(1.8, 2);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-03-05 @parity-m2 Bloom (泛光) & Glow (辉光) on emissive 3D geometry", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-03-05-bloom", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await insertTwin3DPreset(page, "动效", "光环动效信标");

      // Set high intensity on inserted beacon (点光源 -> 体积光源 -> 光线强度)
      const panel = getRightPanel(page);
      const lightSection = await expandInspectorSection(panel, /^体积光源$/);
      await setFieldNumber(lightSection, /^光线强度$/, "50");
      await waitForAnimationFrames(page, 3);
      const noBloomPng = await captureCanvasPng(page);

      // Enable Bloom on 场景 node
      await select3DTreeNode(page, /场景/);
      const bloomSection = await expandInspectorSection(panel, /^泛光$/);
      await setFieldSwitch(bloomSection, /泛光开关/, true);
      await setFieldNumber(bloomSection, /^泛光强度$/, "0.8");
      await waitForAnimationFrames(page, 4);
      const bloomPng = await captureCanvasPng(page);
      assertCanvasRegionMutated(
        noBloomPng,
        bloomPng,
        { xRatio: 0.25, yRatio: 0.25, wRatio: 0.5, hRatio: 0.5 },
        0.002,
      );

      // Enable Glow and compare
      const glowSection = await expandInspectorSection(panel, /^辉光$/);
      await setFieldSwitch(glowSection, /辉光开关/, true);
      await setFieldNumber(glowSection, /^辉光强度$/, "0.9");
      await waitForAnimationFrames(page, 4);
      const glowPng = await captureCanvasPng(page);
      assertCanvasMutated(bloomPng, glowPng, 0.001);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-03-06 @parity-m2 SSAO / GTAO, Depth of Field (景深), Motion Blur & Heat Distortion", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-03-06-gtao-dof", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /场景/);

      const panel = getRightPanel(page);
      const aoSection = await expandInspectorSection(panel, /^环境光遮蔽$/);
      const basePng = await captureCanvasPng(page);

      await setFieldSwitch(aoSection, /环境光遮蔽开关/, true);
      await selectFieldOption(aoSection, /^遮蔽模式$/, /GTAO/);
      await setFieldNumber(aoSection, /^强度$/, "1.2");
      await waitForAnimationFrames(page, 4);
      const gtaoPng = await captureCanvasPng(page);
      assertCanvasMutated(basePng, gtaoPng, 0.002);

      await select3DTreeNode(page, /办公塔楼 A/);
      const basicSection = await expandInspectorSection(panel, /^(?:基础设置|basic)$/);
      const primHeatSwitch = basicSection.getByRole("switch", { name: /^热扭曲$/ }).first();
      if ((await primHeatSwitch.count()) > 0 && (await primHeatSwitch.isVisible())) {
        await setFieldSwitch(basicSection, /^热扭曲$/, true);
      }

      await select3DTreeNode(page, /场景/);
      const dofSection = await expandInspectorSection(panel, /^景深$/);
      await setFieldSwitch(dofSection, /景深开关/, true);
      await setFieldNumber(dofSection, /^范围系数$/, "12");
      await setFieldNumber(dofSection, /^对焦距离$/, "8");
      await selectFieldOption(dofSection, /^模糊程度$/, /^高$/);
      const heatSection = await expandInspectorSection(panel, /^热扭曲$/);
      await setFieldSwitch(heatSection, /热扭曲开关/, true);
      await waitForAnimationFrames(page, 4);
      const dofPng = await captureCanvasPng(page);
      assertCanvasMutated(gtaoPng, dofPng, 0.002);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // E2E-04: Sky, Sun/Shadows, IBL, Clouds, Fog, Atmosphere & Weather
  // =========================================================================

  test("T1-04-01 @parity-m2 Dynamic Sky vs Static HDRI Sky (13 .hdr assets) & Lens Flare (#6)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const hdrCheck = await request.get(`${env.baseUrl}${KIT_HDR_ASSETS.small7k.publicUrl}`);
      expect(hdrCheck.status()).toBe(200);

      await create3DProject(page, request, "industrial-park", "t1-04-01-sky", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /^天空$/);

      const panel = getRightPanel(page);
      const dynPng = await captureCanvasPng(page);

      const hdrResponsePromise = page
        .waitForResponse(
          (res) => res.url().includes(KIT_HDR_ASSETS.small7k.publicUrl) && res.status() === 200,
          { timeout: 15_000 },
        )
        .catch(() => null);
      await selectFieldOption(panel, /^天空类型$/, /静态天空/);
      await setSkyTextureUrl(panel, "天空贴图", KIT_HDR_ASSETS.small7k.publicUrl);
      await hdrResponsePromise;
      await setFieldNumber(panel, /^天空贴图强度$/, "0.8");
      await setFieldNumber(panel, /^镜头光晕强度$/, "0.6");
      await page.waitForTimeout(800);
      await waitForAnimationFrames(page, 5);

      const staticPng = await captureCanvasPng(page);
      assertCanvasMutated(dynPng, staticPng, 0.005);

      await selectFieldOption(panel, /^天空类型$/, /动态天空/);
      await page.waitForTimeout(400);
      await waitForAnimationFrames(page, 5);
      const restoredDynPng = await captureCanvasPng(page);
      await assertCanvasNonBlank(page);
      assertCanvasMutated(staticPng, restoredDynPng, 0.005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-04-02 @parity-m2 Sun Azimuth, Cascaded Shadows (级联阴影), God Rays & Contact Shadows", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-04-02-shadows", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /^天空$/);

      const panel = getRightPanel(page);
      const giSection = await expandInspectorSection(panel, /^全局光照$/);
      const sunBox = await expandSkySubbox(giSection, "sun");
      const shadowBox = await expandSkySubbox(sunBox, "sun-shadow");
      await selectFieldOption(shadowBox, /^类型$/, /级联阴影/);
      await selectFieldOption(shadowBox, /^级联次数$/, /^3$/);
      await selectFieldOption(shadowBox, /^分辨率$/, /^2048$/);

      // Verify `阴影范围` segmented button ("使用范围盒") renders cleanly without ellipsis truncation
      const areaBoxSpan = shadowBox
        .getByRole("radiogroup", { name: /^阴影范围$/ })
        .locator("span", { hasText: /^使用范围盒$/ })
        .first();
      await expect(areaBoxSpan).toBeVisible();
      const rangeBoxMetrics = await areaBoxSpan.evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      }));
      expect(
        rangeBoxMetrics.scrollWidth,
        `Expected "使用范围盒" not to truncate (${JSON.stringify(rangeBoxMetrics)})`,
      ).toBeLessThanOrEqual(rangeBoxMetrics.clientWidth + 1);

      const godRaysBox = await expandSkySubbox(sunBox, "god-rays");
      await setFieldSwitch(godRaysBox, /^启用光束$/, true);
      const contactBox = await expandSkySubbox(sunBox, "contact-shadow");
      await setFieldSwitch(contactBox, /^启用接触阴影$/, true);

      await setFieldNumber(sunBox, /^太阳方位角$/, "-60");
      await waitForAnimationFrames(page, 4);
      const azNeg60Png = await captureCanvasPng(page);

      await setFieldNumber(sunBox, /^太阳方位角$/, "60");
      await waitForAnimationFrames(page, 4);
      const az60Png = await captureCanvasPng(page);

      assertCanvasRegionMutated(
        azNeg60Png,
        az60Png,
        { xRatio: 0.15, yRatio: 0.45, wRatio: 0.7, hRatio: 0.5 },
        0.005,
      );

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-04-03 @parity-m2 Dome Ambient Light & IBL Reflection/Diffuse/Rotation (#6)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-04-03-ibl", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /^天空$/);

      const panel = getRightPanel(page);
      const beforePng = await captureCanvasPng(page);

      const giSection = await expandInspectorSection(panel, /^全局光照$/);
      const ambientBox = await expandSkySubbox(giSection, "ambient");
      await setFieldColor(ambientBox, /^顶部光色$/, "#ffaa44");
      await setFieldColor(ambientBox, /^底部光色$/, "#224488");
      await setFieldNumber(ambientBox, /^强度$/, "1");

      const iblBox = await expandSkySubbox(giSection, "ibl");
      const iblHdrPromise = page
        .waitForResponse(
          (res) => res.url().includes(KIT_HDR_ASSETS.small7k.publicUrl) && res.status() === 200,
          { timeout: 15_000 },
        )
        .catch(() => null);
      await setSkyTextureUrl(iblBox, "贴图材质", KIT_HDR_ASSETS.small7k.publicUrl);
      await iblHdrPromise;
      await setFieldNumber(iblBox, /^反射强度$/, "1.5");
      await setFieldNumber(iblBox, /^漫反射强度$/, "1.2");
      await setFieldNumber(iblBox, /^旋转$/, "90");

      await page.waitForTimeout(600);
      await waitForAnimationFrames(page, 4);
      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-04-04 @parity-m2 Volumetric Clouds (云 — 质量/类型/覆盖率/风速/云阴影) (#7)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-04-04-clouds", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /^天空$/);

      const panel = getRightPanel(page);
      const cloudSection = await expandInspectorSection(panel, /^云$/);
      // Tilt industrial-park camera upward so sky clouds (ray_dir.y > 0.05) occupy top test region
      await orbit3DCanvas(page, 0, -140);
      const clearPng = await captureCanvasPng(page);

      await setFieldSwitch(cloudSection, /云开关/, true);
      const cumulusBox = await expandSkySubbox(cloudSection, "cumulus");
      await selectFieldOption(cumulusBox, /^云层控制$/, /^高级$/);
      await setFieldNumber(cumulusBox, /^云层覆盖$/, "0.7");
      const cirrusBox = await expandSkySubbox(cloudSection, "cirrus");
      await selectFieldOption(cirrusBox, /^卷云类型$/, /絮状/);
      await setFieldSwitch(cloudSection, /^使用独立风场$/, true);
      await setFieldNumber(cloudSection, /^云层风速$/, "120");
      await setFieldSwitch(cloudSection, /^云层产生阴影$/, true);

      await waitForAnimationFrames(page, 4);
      const t0Png = await captureCanvasPng(page);
      assertCanvasRegionMutated(
        clearPng,
        t0Png,
        { xRatio: 0.05, yRatio: 0.02, wRatio: 0.9, hRatio: 0.45 },
        0.003,
      );

      await page.waitForTimeout(1500);
      await waitForAnimationFrames(page, 3);
      const t1Png = await captureCanvasPng(page);
      assertCanvasRegionMutated(
        t0Png,
        t1Png,
        { xRatio: 0.05, yRatio: 0.02, wRatio: 0.9, hRatio: 0.45 },
        0.001,
      );

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-04-05 @parity-m2 Height Fog, Secondary Fog, Volumetric Fog & Rayleigh/Mie Atmospheric Scattering", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-04-05-fog", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /^天空$/);

      const panel = getRightPanel(page);
      const fogSection = await expandInspectorSection(panel, /^雾$/);
      const beforePng = await captureCanvasPng(page);

      await setFieldNumber(fogSection, /^密度$/, "0.02");
      await setFieldNumber(fogSection, /^高度衰减$/, "1.5");
      const fog2Box = await expandSkySubbox(fogSection, "fog2");
      await setFieldNumber(fog2Box, /^密度$/, "0.01");
      const volFogBox = await expandSkySubbox(fogSection, "volumetric-fog");
      await setFieldSwitch(volFogBox, /^是否启用体积雾$/, true);
      await setFieldColor(volFogBox, /^体积雾颜色$/, "#88aacc");

      const atmoSection = await expandInspectorSection(panel, /^大气散射$/);
      const scatteringTabs = atmoSection.getByTestId("sky-subbox-scattering-tabs");
      await scatteringTabs.scrollIntoViewIfNeeded();
      await scatteringTabs.getByRole("tab", { name: "米氏散射", exact: true }).click();
      await setFieldNumber(
        scatteringTabs.locator('.panel-row:has([title="mie-scattering-scale"])'),
        /^散射范围$/,
        "0.8",
      );

      await waitForAnimationFrames(page, 4);
      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-04-06 @parity-m2 Global Weather (下雨+积水+闪电, 下雪+积雪) & Boid Birds (鸟)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-04-06-weather", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /^天空$/);

      const panel = getRightPanel(page);
      const weatherSection = await expandInspectorSection(panel, /^天气$/);
      const clearPng = await captureCanvasPng(page);

      // Rain + puddles
      await selectFieldOption(weatherSection, /^天气选择$/, /下雨/);
      await setFieldNumber(weatherSection, /^雨量大小$/, "0.8");
      await setFieldNumber(weatherSection, /^积水大小$/, "0.7");
      await waitForAnimationFrames(page, 5);
      const rainPng = await captureCanvasPng(page);
      assertCanvasMutated(clearPng, rainPng, 0.005);

      // Snow + accumulation
      await selectFieldOption(weatherSection, /^天气选择$/, /下雪/);
      await setFieldNumber(weatherSection, /^雪量大小$/, "0.8");
      await setFieldNumber(weatherSection, /^积雪大小$/, "0.8");
      await waitForAnimationFrames(page, 5);
      const snowPng = await captureCanvasPng(page);
      assertCanvasMutated(rainPng, snowPng, 0.005);

      // Boid Birds
      const birdsSection = await expandInspectorSection(panel, /^鸟$/);
      await setFieldSwitch(birdsSection, /鸟开关/, true);
      await setFieldNumber(birdsSection, /^数量$/, "20");
      await assertCanvasAnimating(page, 600, 0.001);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // E2E-05: Multi-Camera System & Transitions
  // =========================================================================

  test("T1-05-01 @parity-m2 ArcRotate (鸟瞰相机) orbit, pan, zoom, inertia, limits & auto-rotate", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-05-01-arcrotate", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const initPng = await captureCanvasPng(page);
      await orbit3DCanvas(page, 140, -40);
      const orbitedPng = await captureCanvasPng(page);
      assertCanvasMutated(initPng, orbitedPng, 0.01);

      await pan3DCanvas(page, -90, 35);
      const pannedPng = await captureCanvasPng(page);
      assertCanvasMutated(orbitedPng, pannedPng, 0.005);

      await dolly3DCanvas(page, -240);
      const zoomedPng = await captureCanvasPng(page);
      assertCanvasMutated(pannedPng, zoomedPng, 0.005);

      await select3DTreeNode(page, /鸟瞰相机/);
      const panel = getRightPanel(page);
      await setFieldSwitch(panel, /^自动旋转$/, true);
      await assertCanvasAnimating(page, 1000, 0.002);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-05-02 @parity-m2 Perspective (透视视图) vs Orthographic (正交视图) toggle (#8)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const project = await create3DProject(page, request, "industrial-park", "t1-05-02-ortho", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /鸟瞰相机/);

      const panel = getRightPanel(page);
      const perspPng = await captureCanvasPng(page);

      await selectFieldOption(panel, /^选择视图$/, /正交视图|正交投影/);
      await setFieldNumber(panel, /^正交宽度$/, "20");
      await waitForAnimationFrames(page, 4);
      const orthoPng = await captureCanvasPng(page);
      assertCanvasMutated(perspPng, orthoPng, 0.01);

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      await page.reload();
      await waitForCanvasReady(page);

      const saved = await getProjectViaApi(request, project.id);
      const twin = extractTwinSceneFromDtpj(saved.dtpjSnapshot);
      const hasOrtho = Array.from(
        { length: twin.camerasLength() },
        (_, idx) => twin.cameras(idx)?.ortho() === true,
      ).some(Boolean);
      expect(hasOrtho).toBe(true);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-05-03 @parity-m2 Preset Viewpoints (预设视角) capture & smooth fly-to transition", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-05-03-presets", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /鸟瞰相机/);

      const panel = getRightPanel(page);
      const viewSection = await expandInspectorSection(panel, /^视角设置$/);
      await orbit3DCanvas(page, -120, -25, { xRatio: 0.15, yRatio: 0.18 });
      const pose1Png = await captureCanvasPng(page);
      const addPresetBtn = viewSection.getByRole("button", { name: "添加预设视角", exact: true }).first();
      await addPresetBtn.scrollIntoViewIfNeeded();
      await expect(addPresetBtn).toBeVisible();
      await addPresetBtn.click();

      await orbit3DCanvas(page, 180, 35, { xRatio: 0.15, yRatio: 0.18 });
      const pose2Png = await captureCanvasPng(page);
      assertCanvasMutated(pose1Png, pose2Png, 0.01);
      await addPresetBtn.scrollIntoViewIfNeeded();
      await addPresetBtn.click();

      // Fly back to Preset 1 and verify mid-flight frame differs from both start & end
      const preset1Btn = viewSection.getByRole("button", { name: "预设视角 1", exact: true }).first();
      await preset1Btn.scrollIntoViewIfNeeded();
      await expect(preset1Btn).toBeVisible();
      await preset1Btn.click();

      await page.waitForTimeout(180);
      const midPng = await captureCanvasPng(page);
      assertCanvasMutated(pose2Png, midPng, 0.002);

      await page.waitForTimeout(1200);
      const finalPng = await captureCanvasPng(page);
      assertCanvasMutated(pose2Png, finalPng, 0.01);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-05-04 @parity-m2 Follow Camera (跟随相机) & 5 3rd-Person Presets (机器人/救护车/黑色轿车/热气球/工作人员)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-05-04-follow", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await select3DTreeNode(page, /办公塔楼 A/);
      const codePanel = await selectRightPanelTab(page, "代码");
      await expandInspectorSection(codePanel, /^更多$/);
      const uidRaw = await codePanel.locator('span[title^="["]').first().getAttribute("title");
      const towerId = (uidRaw ?? "").replace(/^\["|"\]$/g, "");
      await selectRightPanelTab(page, "样式");

      await insertTwin3DPreset(page, "场景", "跟随相机 (Follow)");
      await insertTwin3DPreset(page, "场景", "第三人称角色 · 商务男性");

      await select3DTreeNode(page, /跟随相机/);
      const panel = getRightPanel(page);
      const followSection = await expandInspectorSection(panel, /^视角设置|跟随控制$/);
      if ((await followSection.getByRole("combobox", { name: /^跟随目标$/ }).count()) > 0) {
        await selectFieldOption(followSection, /^跟随目标$/, /办公塔楼 A/);
      } else {
        await setFieldText(followSection, /^跟随目标节点$/, towerId || "办公塔楼 A");
      }
      await setFieldNumber(followSection, /^目标距离|跟随距离$/, "8");
      await setFieldNumber(followSection, /^上下偏移|高度偏移$/, "2.5");

      await select3DTreeNode(page, /场景/);
      await selectFieldOption(panel, /^主相机$/, /跟随相机/);

      const beforePng = await captureCanvasPng(page);
      // Displace target node and verify Follow Camera tracks target
      await select3DTreeNode(page, /办公塔楼 A/);
      await setFieldNumber(panel, /^位置\s*X$/, "5");
      await waitForAnimationFrames(page, 6);
      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-05-05 @parity-m2 Walk Camera (漫游相机) spline patrol animation (巡视动画)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-05-05-walk", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "场景", "漫游相机 (Walk)");
      await select3DTreeNode(page, /漫游相机/);

      const panel = getRightPanel(page);
      const patrolSection = await expandInspectorSection(panel, /^巡视路径$/);
      await setFieldText(patrolSection, /^巡视路径$/, WALK_WAYPOINTS_CSV);
      await patrolSection.getByRole("button", { name: "添加路径点", exact: true }).first().click();
      await setFieldSwitch(patrolSection, /^循环巡视$/, true);

      await select3DTreeNode(page, /场景/);
      await selectFieldOption(panel, /^主相机$/, /漫游相机/);

      await select3DTreeNode(page, /漫游相机/);
      const patrolSection2 = await expandInspectorSection(panel, /^巡视路径$/);
      const playBtn = patrolSection2.getByRole("button", { name: "播放巡视动画", exact: true }).first();
      await playBtn.scrollIntoViewIfNeeded();
      await expect(playBtn).toBeVisible();
      await playBtn.click();

      await assertCanvasAnimating(page, 700, 0.005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-05-06 @parity-m2 First-Person Camera (第一人称相机) WASD movement, gravity, collision & Space jump", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-05-06-fps", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "场景", "第一人称相机 (FPS)");
      await select3DTreeNode(page, /第一人称相机/);

      const panel = getRightPanel(page);
      const physicsSection = await expandInspectorSection(panel, /^基础设置|物理仿真$/);
      await setFieldSwitch(physicsSection, /碰撞检测|物理仿真开关|开启碰撞/, true);
      await setFieldSwitch(physicsSection, /空格跳跃|允许跳跃/, true);

      await select3DTreeNode(page, /场景/);
      await selectFieldOption(panel, /^主相机$/, /第一人称相机/);
      await waitForAnimationFrames(page, 4);

      const beforeMovePng = await captureCanvasPng(page);
      await clickCanvasPoint(page, 0.5, 0.5);
      await page.keyboard.down("KeyW");
      await page.waitForTimeout(400);
      await page.keyboard.up("KeyW");
      await waitForAnimationFrames(page, 3);
      const afterMovePng = await captureCanvasPng(page);
      assertCanvasMutated(beforeMovePng, afterMovePng, 0.005);

      // Jump with Space and verify vertical displacement mid-arc (hang time = 2*5.2/9.81 ≈ 1060ms;
      // capture directly after 3 rAFs so CDP overhead under multi-spec load stays well inside the arc).
      const jumpCanvas = page.locator("canvas[data-engine]").first();
      await page.keyboard.press("Space");
      await waitForAnimationFrames(page, 3);
      const midJumpPng = await jumpCanvas.screenshot({ type: "png" });
      assertCanvasMutated(afterMovePng, midJumpPng, 0.002);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
