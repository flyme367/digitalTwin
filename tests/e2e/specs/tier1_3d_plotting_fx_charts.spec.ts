import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  addChartByName,
  assertCanvasAnimating,
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  clickCanvasPoint,
  create3DProject,
  createAndOpenProject,
  enterTwin3DEditMode,
  expandInspectorSection,
  frame3DCamera,
  getRightPanel,
  getRuntimeEnv,
  insertTwin3DPreset,
  openChartCatalog,
  openPublishedAndWaitReady,
  openTopMenu,
  publishCurrentProject,
  saveProjectViaMenu,
  select3DTreeNode,
  selectBoardLayer,
  selectChartCategory,
  selectFieldOption,
  selectRightPanelTab,
  setFieldColor,
  setFieldNumber,
  setFieldSwitch,
  setFieldText,
  uploadLocal3DAssetViaInput,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";
import {
  createMultiPartAssemblyGlbBuffer,
  KIT_GLB_ASSETS,
  KIT_VIDEO_ASSETS,
  VALID_MARKER_TOP3_CSV,
} from "../support/twin3dFixtures";

async function applyColorControl(page: Page, trigger: Locator, hex: string): Promise<void> {
  await trigger.scrollIntoViewIfNeeded();
  await expect(trigger).toBeVisible();
  await trigger.click();
  const popover = page.locator('[data-slot="popover-content"]').last();
  await expect(popover).toBeVisible();
  const hexInput = popover.getByLabel("HEXA").or(popover.locator('input[type="text"], input:not([type])')).first();
  await expect(hexInput).toBeVisible();
  await hexInput.fill(hex);
  const confirmBtn = popover.getByRole("button", { name: "确定", exact: true }).first();
  if ((await confirmBtn.count()) > 0 && (await confirmBtn.isVisible())) {
    await confirmBtn.click();
  } else {
    await hexInput.press("Enter");
    await page.keyboard.press("Escape");
  }
  await waitForAnimationFrames(page, 2);
}

test.describe("Tier 1 E2E-09, E2E-10 & E2E-11: 3D Plotting, Animations/Particles/Lights & 3D Charts", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  // =========================================================================
  // E2E-09: 3D Plotting Suite
  // =========================================================================

  test("T1-09-01 @parity-m3 Markers (marker-manager-v2 / data-marker-v2): 2D/3D body, multi-state, text & linked popup", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-09-01-markers", {
        trackIds: createdIds,
      });
      // Add a 2D 分组面板 on the board so 快捷选择面板 has a real 2D popup panel to bind
      await openChartCatalog(page);
      const ctrlNav = page.locator('nav[aria-label="组件库分类"] button').filter({ hasText: /^控件/ }).first();
      await ctrlNav.click();
      const panelCard = page
        .locator('section[aria-label="组件库"] button:not(nav *)')
        .filter({ has: page.locator("span", { hasText: /^分组面板$/ }) })
        .first();
      await panelCard.scrollIntoViewIfNeeded();
      await panelCard.dblclick();
      await waitForAnimationFrames(page, 2);
      // Enable 鼠标穿透 on 2D 分组面板 so it never blocks clicking the 3D marker at (0.5, 0.45)
      const boardPanel = getRightPanel(page);
      const passThroughSwitch = boardPanel.getByRole("switch", { name: /^鼠标穿透$/ }).first();
      await expect(passThroughSwitch).toBeVisible();
      await passThroughSwitch.click();

      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "标绘", "定位-A");
      await select3DTreeNode(page, /定位-A|数据标记/);

      const panel = getRightPanel(page);
      const markerCsv = [
        "北门哨口, 0, 0, 0",
        "配电房, 2.2, 0.3, -1.2",
        "冷却塔, -2.0, 0.4, 1.0",
      ].join("\n");
      const csvSection = await expandInspectorSection(panel, /^坐标数据$/);
      await setFieldText(csvSection, /^坐标数据$/, markerCsv);
      await csvSection.getByRole("button", { name: "应用坐标数据", exact: true }).click();
      const markerPanelSection = await expandInspectorSection(panel, /^弹窗与交互状态联动$/);
      await setFieldSwitch(markerPanelSection, /^允许点击$/, true);
      const quickPanelCombo = markerPanelSection.getByRole("combobox", { name: /^快捷选择面板$/ }).first();
      if ((await quickPanelCombo.count()) > 0) {
        await quickPanelCombo.click();
        await page.getByRole("option", { name: /分组面板/ }).first().click();
      }
      await expect(panel.getByTestId("plotting-bound-panel-preview-card")).toBeVisible();
      await selectFieldOption(markerPanelSection, /^显示方式$/, /2D\s*屏幕弹窗/);
      const markerTextSection = await expandInspectorSection(panel, /^标记文本$/);
      await setFieldNumber(markerTextSection, /^文字大小$/, "16");
      await waitForAnimationFrames(page, 4);

      const exitBtn = page.getByRole("button", { name: "退出编辑", exact: true }).first();
      await exitBtn.click();

      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 4);

      const beforeClickPng = await captureCanvasPng(page);
      await clickCanvasPoint(page, 0.5, 0.45);
      await waitForAnimationFrames(page, 4);
      const afterClickPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeClickPng, afterClickPng, 0.0005);

      await previewDialog.getByRole("button", { name: "退出预览" }).click();
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-09-02 @parity-m3 Marker Auto-Select (轮播 & 距离检测) & 选中时隐藏未选中标记", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-09-02-marker-carousel", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      // Align ENU world origin to VALID_MARKER_TOP3_CSV (mk-101: 120.15, 30.28, 10)
      // so markers render inside the "industrial-park" camera frustum and within LOD (5000m)
      await select3DTreeNode(page, /场景/);
      const panel = getRightPanel(page);
      const originSection = await expandInspectorSection(panel, /^世界原点$/);
      await setFieldSwitch(originSection, /^原点自适应$/, true);
      await setFieldNumber(originSection, /^自适应原点\s*X$/, "120.15");
      await setFieldNumber(originSection, /^自适应原点\s*Y$/, "30.28");
      await setFieldNumber(originSection, /^自适应原点\s*Z$/, "10");

      await insertTwin3DPreset(page, "标绘", "定位-A");
      await select3DTreeNode(page, /定位-A|数据标记/);

      const csvSection = await expandInspectorSection(panel, /^坐标数据$/);
      await setFieldText(csvSection, /^坐标数据$/, VALID_MARKER_TOP3_CSV);
      await csvSection.getByRole("button", { name: "应用坐标数据", exact: true }).click();
      const autoSection = await expandInspectorSection(panel, /^自动选中与距离检测$/);
      await selectFieldOption(autoSection, /^选中方式$/, /轮播选中/);
      await selectFieldOption(autoSection, /^轮播显示模式$/, /^仅显示选中$/);
      await setFieldNumber(autoSection, /^轮播间隔$/, "2");
      await waitForAnimationFrames(page, 4);

      const t0Png = await captureCanvasPng(page);
      await page.waitForTimeout(2200);
      const t1Png = await captureCanvasPng(page);
      assertCanvasMutated(t0Png, t1Png, 0.0005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-09-03 @parity-m3 Flylines (飞线), Electronic Fences (电子围栏), Pipelines (管道) & Streamers (流光)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-09-03-plotting", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const beforePng = await captureCanvasPng(page);
      const panel = getRightPanel(page);

      await insertTwin3DPreset(page, "标绘", "曳光箭头");
      await select3DTreeNode(page, /曳光箭头|飞线/);
      const flySection = await expandInspectorSection(panel, /^飞线基础参数$/);
      await setFieldNumber(flySection, /^飞线粗细$/, "0.4");

      await insertTwin3DPreset(page, "标绘", "方块网格");
      await select3DTreeNode(page, /方块网格|电子围栏/);
      const fenceSection = await expandInspectorSection(panel, /^围栏基础参数$/);
      await setFieldNumber(fenceSection, /^围栏高度$/, "8");

      await insertTwin3DPreset(page, "标绘", "红色管道");
      await select3DTreeNode(page, /红色管道|管道/);
      const pipeSection = await expandInspectorSection(panel, /^管道基础参数$/);
      await setFieldNumber(pipeSection, /^管道半径$/, "1.5");

      await insertTwin3DPreset(page, "标绘", "蓝色流光");
      await select3DTreeNode(page, /蓝色流光|流光/);
      const streamSection = await expandInspectorSection(panel, /^流光基础参数$/);
      await setFieldNumber(streamSection, /^流光速度$/, "100");
      await selectFieldOption(streamSection, /^流光方向$/, /^反向$/);

      await waitForAnimationFrames(page, 4);
      const afterInsertPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterInsertPng, 0.002);

      // Verify animated UV streamers/flylines over 500ms
      await assertCanvasAnimating(page, 500, 0.0005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-09-04 @parity-m3 Polygons (多边形 thickness) & Military Plotting (军事标绘)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-09-04-polygon-mil", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const beforePng = await captureCanvasPng(page);
      const panel = getRightPanel(page);

      await insertTwin3DPreset(page, "标绘", "黄色多边形");
      await select3DTreeNode(page, /黄色多边形|多边形/);
      const polySection = await expandInspectorSection(panel, /^多边形参数$/);
      await setFieldNumber(polySection, /^多边形厚度$/, "2");

      await insertTwin3DPreset(page, "标绘", "攻击箭头");
      await select3DTreeNode(page, /攻击箭头|军事标绘/);
      await clickCanvasPoint(page, 0.42, 0.55);
      await clickCanvasPoint(page, 0.52, 0.45);
      await clickCanvasPoint(page, 0.58, 0.55);
      const finishPlotBtn = page.getByRole("button", { name: "完成绘制", exact: true }).first();
      if (await finishPlotBtn.isVisible().catch(() => false)) {
        await finishPlotBtn.click();
      }
      const milSection = await expandInspectorSection(panel, /^基础设置$/);
      await setFieldSwitch(milSection, /^是否贴地$/, false);
      await setFieldNumber(milSection, /^立体高度$/, "1.5");

      await waitForAnimationFrames(page, 4);
      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.002);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-09-05 @parity-m3 3D Heatmap (热力图 mode vs 柱状图 mode, gradient, max height, alpha blend)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-09-05-heatmap", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [8, 5, 10], [0, 0.5, 0]);
      await insertTwin3DPreset(page, "模型", "平面");
      await waitForAnimationFrames(page, 6);

      const panel = getRightPanel(page);
      await insertTwin3DPreset(page, "标绘", "热力图-网格");
      if (await page.getByRole("button", { name: /退出绘制/ }).first().isVisible().catch(() => false)) {
        await clickCanvasPoint(page, 0.5, 0.55);
        await waitForAnimationFrames(page, 2);
        const exitHmDraw = page.getByRole("button", { name: /退出绘制/ }).first();
        if (await exitHmDraw.isVisible().catch(() => false)) {
          await exitHmDraw.click();
        }
      }
      await select3DTreeNode(page, /热力图-网格|3D 热力图/);

      const localHeatmapCsv = [
        "0, 0, 0, 95",
        "6, 0, 4, 80",
        "-6, 0, -4, 70",
        "4, 0, -6, 60",
        "-4, 0, 6, 85",
      ].join("\n");
      const hmCsvSection = await expandInspectorSection(panel, /^热力数据$/);
      await setFieldText(hmCsvSection, /^热力数据$/, localHeatmapCsv);
      await hmCsvSection.getByRole("button", { name: "应用热力数据", exact: true }).click();
      const hmSection = await expandInspectorSection(panel, /^基础与渲染模式$/);
      await selectFieldOption(hmSection, /^渲染模式$/, /^热力图-网格$/);
      await waitForAnimationFrames(page, 4);
      const smoothPng = await captureCanvasPng(page);
      await assertCanvasNonBlank(page);

      await selectFieldOption(hmSection, /^渲染模式$/, /^热力图-立体柱$/);
      await setFieldNumber(hmSection, /^最大高度$/, "12");
      await setFieldNumber(hmSection, /^柱体粗细$/, "12");
      await waitForAnimationFrames(page, 6);
      const barsPng = await captureCanvasPng(page);
      assertCanvasMutated(smoothPng, barsPng, 0.002);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-09-06 @parity-m3 Video Projection Fusion (投影视频融合 / 平面视频融合) onto PBR receiver mesh", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const videoUrl = KIT_VIDEO_ASSETS.smallestAny?.publicUrl ?? "/kits/assets/sample.mp4";
      await create3DProject(page, request, "blank-3d", "t1-09-06-videofusion", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [8, 5, 10], [0, 0.5, 0]);

      await insertTwin3DPreset(page, "模型", "平面");
      await select3DTreeNode(page, /^平面$/);
      const panel = getRightPanel(page);
      const renderSection = await expandInspectorSection(panel, /^渲染$/);
      await setFieldSwitch(renderSection, /^接收视频融合$/, true);

      const beforePng = await captureCanvasPng(page);
      await insertTwin3DPreset(page, "标绘", "投影视频融合");
      await select3DTreeNode(page, /投影视频融合/);
      const vfSection = await expandInspectorSection(panel, /^投影与视频流设置$/);
      await setFieldText(vfSection, /^视频地址$/, videoUrl);
      await setFieldNumber(vfSection, /^视角 \(FOV\)$/, "45");
      await setFieldNumber(vfSection, /^深度偏差$/, "0.01");

      await waitForAnimationFrames(page, 5);
      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.001);
      await assertCanvasAnimating(page, 600, 0.0005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // E2E-10: Animations, Particles & Spot/Point Lights
  // =========================================================================

  test("T1-10-01 @parity-m3 GLTF Clip Playback (animation: play, loop, speed, subframes from/to)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-10-01-gltf-anim", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [0, 42, 48], [0, 38.6, 0]);

      const uploaded = await uploadLocal3DAssetViaInput(page, KIT_GLB_ASSETS.small11k.filePath);
      expect(uploaded.status).toBe(200);
      expect(uploaded.url).toBeTruthy();
      const panel = getRightPanel(page);
      const modelSection = await expandInspectorSection(panel, /^模型设置$/);
      await expect(modelSection.getByLabel(/^模型文件$/).first()).not.toHaveValue("未选择模型文件");

      await insertTwin3DPreset(page, "动效", "GLTF 剪辑动画");
      await select3DTreeNode(page, /GLTF 剪辑动画/);
      await setFieldSwitch(panel, /^播放动画$/, true);
      await setFieldSwitch(panel, /^循环播放$/, true);
      await setFieldNumber(panel, /^播放速度$/, "2.0");
      await setFieldNumber(panel, /^起始帧数$/, "10");
      await setFieldNumber(panel, /^结束帧数$/, "60");

      await assertCanvasAnimating(page, 500, 0.0005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-10-02 @parity-m3 Path Animation (路径动画) + trail (管道/平面) + mesh 跟随路径旋转", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-10-02-path-anim", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "动效", "路径动画");
      await select3DTreeNode(page, /路径动画/);

      const panel = getRightPanel(page);
      await panel.getByRole("button", { name: "添加路径点", exact: true }).click();
      await setFieldNumber(panel, /^路径点 1 X$/, "-4");
      await setFieldNumber(panel, /^路径点 1 Z$/, "-3");
      const trailShapeGroup = panel.locator('fieldset[aria-label="轨迹形状"]').first();
      await trailShapeGroup.scrollIntoViewIfNeeded();
      await expect(trailShapeGroup).toBeVisible();
      await trailShapeGroup.getByRole("button", { name: "管道", exact: true }).click();
      await selectFieldOption(panel, /^绑定节点ID$/, /塔楼信号站|研发中心|办公塔楼/);
      const historySection = await expandInspectorSection(panel, /^历史轨迹动画$/);
      await setFieldSwitch(historySection, /^(?:自动播放|播放动画)$/, true);

      await assertCanvasAnimating(page, 600, 0.0005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-10-03 @parity-m3 Layered / Floor Building Animation (分层动画: 初始展开, 垂直抬起, 抽屉拉出, right-click reset)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-10-03-layered", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const panel = getRightPanel(page);
      // Build a multi-floor building hierarchy (`主楼` + `主楼>1F` + `主楼>2F`)
      await insertTwin3DPreset(page, "模型", "变换组 (TransformGroup)");
      await select3DTreeNode(page, /变换组/);
      await setFieldText(panel, /^组件名称$/, "主楼");
      await setFieldNumber(panel, /^位置\s*X$/, "0");
      await setFieldNumber(panel, /^位置\s*Y$/, "0");
      await setFieldNumber(panel, /^位置\s*Z$/, "0");

      await insertTwin3DPreset(page, "模型", "立方体 (Box)");
      await select3DTreeNode(page, /立方体/);
      await setFieldText(panel, /^组件名称$/, "主楼>1F");
      await setFieldNumber(panel, /^位置\s*X$/, "0");
      await setFieldNumber(panel, /^位置\s*Y$/, "0");
      await setFieldNumber(panel, /^位置\s*Z$/, "0");

      await insertTwin3DPreset(page, "模型", "立方体 (Box)");
      await select3DTreeNode(page, /立方体/);
      await setFieldText(panel, /^组件名称$/, "主楼>2F");
      await setFieldNumber(panel, /^位置\s*X$/, "0");
      await setFieldNumber(panel, /^位置\s*Y$/, "2");
      await setFieldNumber(panel, /^位置\s*Z$/, "0");

      await insertTwin3DPreset(page, "动效", "分层动画");
      await select3DTreeNode(page, /分层动画/);

      const layerSection = await expandInspectorSection(panel, /^分层设置$/);
      await selectFieldOption(layerSection, /^目标建筑节点ID$/, /主楼/);
      await setFieldSwitch(layerSection, /^初始展开$/, false);
      const selSection = await expandInspectorSection(panel, /^选中动画$/);
      await selectFieldOption(selSection, /^单层选中方式$/, /垂直抬起/);

      await frame3DCamera(page, [11, 8.5, 13], [0, 1.0, 0]);

      const exitBtn = page.getByRole("button", { name: "退出编辑", exact: true }).first();
      await exitBtn.click();

      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 4);

      const restPng = await captureCanvasPng(page);
      await clickCanvasPoint(page, 0.5, 0.5, "left");
      await page.waitForTimeout(600);
      await waitForAnimationFrames(page, 3);
      const liftedPng = await captureCanvasPng(page);
      assertCanvasMutated(restPng, liftedPng, 0.001);

      await clickCanvasPoint(page, 0.5, 0.5, "right");
      await page.waitForTimeout(700);
      await waitForAnimationFrames(page, 4);
      const resetPng = await captureCanvasPng(page);
      assertCanvasMutated(liftedPng, resetPng, 0.001);

      await previewDialog.getByRole("button", { name: "退出预览" }).click();

      // Switch to 抽屉拉出 and verify
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /分层动画/);
      const beforeDrawerPng = await captureCanvasPng(page);
      const selSection2 = await expandInspectorSection(panel, /^选中动画$/);
      await selectFieldOption(selSection2, /^单层选中方式$/, /抽屉拉出/);
      const layerSection2 = await expandInspectorSection(panel, /^分层设置$/);
      await setFieldSwitch(layerSection2, /^初始展开$/, true);
      await waitForAnimationFrames(page, 6);
      const drawerPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeDrawerPng, drawerPng, 0.001);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-10-04 @parity-m3 Explosion Animation (爆炸动画) on multi-pivot assembly & right-click reassembly", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-10-04-explosion", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const uploaded = await uploadLocal3DAssetViaInput(page, {
        name: "e2e-multi-assembly.glb",
        mimeType: "model/gltf-binary",
        buffer: createMultiPartAssemblyGlbBuffer(),
      });
      expect(uploaded.status).toBe(200);
      expect(uploaded.url).toBeTruthy();
      const panel = getRightPanel(page);
      const modelSection = await expandInspectorSection(panel, /^模型设置$/);
      await expect(modelSection.getByLabel(/^模型文件$/).first()).toHaveValue(/e2e-multi-assembly/i);

      await insertTwin3DPreset(page, "动效", "爆炸动画");
      await select3DTreeNode(page, /爆炸动画/);
      const explodeBasicSection = await expandInspectorSection(panel, /^基础设置$/);
      await selectFieldOption(
        explodeBasicSection,
        /^目标模型组ID$/,
        /e2e-multi-assembly.*\(gltfModel\)/,
      );
      const explodeAnimSection = await expandInspectorSection(panel, /^动画$/);
      await setFieldNumber(explodeAnimSection, /^拆解距离倍率$/, "2.0");

      await frame3DCamera(page, [5, 3.5, 6], [0, 0.2, 0]);

      const exitBtn = page.getByRole("button", { name: "退出编辑", exact: true }).first();
      await exitBtn.click();

      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 6);

      const compactPng = await captureCanvasPng(page);
      await clickCanvasPoint(page, 0.5, 0.5, "left");
      await page.waitForTimeout(600);
      await waitForAnimationFrames(page, 3);
      const explodedPng = await captureCanvasPng(page);
      assertCanvasMutated(compactPng, explodedPng, 0.001);

      await clickCanvasPoint(page, 0.5, 0.5, "right");
      await page.waitForTimeout(700);
      await waitForAnimationFrames(page, 4);
      const reassembledPng = await captureCanvasPng(page);
      assertCanvasMutated(explodedPng, reassembledPng, 0.001);

      await previewDialog.getByRole("button", { name: "退出预览" }).click();
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-10-05 @parity-m3 Carousel Animation (轮播动画) & Custom Particle System (particle-system: GPU/CPU, 6 emitters, fluid)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-10-05-particles", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "动效", "轮播动画");
      await insertTwin3DPreset(page, "动效", "喷泉");
      await select3DTreeNode(page, /喷泉/);

      const panel = getRightPanel(page);
      await setFieldSwitch(panel, /^是否使用GPU$/, true);
      await setFieldNumber(panel, /^容量$/, "2000");
      await selectFieldOption(panel, /^发射器类型$/, /^锥形发射器$/);
      await setFieldSwitch(panel, /^开启流体渲染$/, true);

      await assertCanvasAnimating(page, 500, 0.001);

      await selectFieldOption(panel, /^发射器类型$/, /^球形发射器$/);
      await assertCanvasAnimating(page, 500, 0.001);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-10-06 @parity-m3 Volumetric SpotLight (聚光灯, Tyndall effect) & PointLight (点光源) illumination & shadows", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-10-06-lights", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      // Darken time-of-day to night to highlight volumetric spotlight & point light
      await select3DTreeNode(page, /场景/);
      const panel = getRightPanel(page);
      await selectFieldOption(panel, /^昼夜切换模式$/, "手动设置");
      await setFieldNumber(panel, /一天时间/, "23");
      await waitForAnimationFrames(page, 4);
      const darkPng = await captureCanvasPng(page);

      await insertTwin3DPreset(page, "场景", "聚光灯");
      await select3DTreeNode(page, /聚光灯/);
      const spotSection = await expandInspectorSection(panel, /^体积光源$/);
      await setFieldNumber(spotSection, /^光线强度$/, "5");
      await setFieldNumber(spotSection, /^丁达尔效应$/, "1.5");
      await setFieldNumber(spotSection, /^照射区半径$/, "5");

      await insertTwin3DPreset(page, "场景", "点光源");
      await select3DTreeNode(page, /点光源/);
      const pointSection = await expandInspectorSection(panel, /^体积光源$/);
      await setFieldNumber(pointSection, /^光程$/, "15");
      await setFieldColor(pointSection, /^发光光色$/, "#ff8800");
      await waitForAnimationFrames(page, 5);

      const litPng = await captureCanvasPng(page);
      assertCanvasMutated(darkPng, litPng, 0.002);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // E2E-11: 3D Charts (6 Presets)
  // =========================================================================

  test("T1-11-01 @baseline Add & render 基础3D分组柱状图 (bar3dGrouped) on dashboard", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "t1-11-01-bar3d-grp", {
        viaApi: true,
        trackIds: createdIds,
      });

      const beforePng = await captureCanvasPng(page);
      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D分组柱状图");

      await waitForAnimationFrames(page, 5);
      await assertCanvasNonBlank(page);
      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.002);

      const boardTree = page.locator('div[role="tree"][aria-label="看板图层"]');
      await expect(boardTree).toContainText("基础3D分组柱状图");

      await saveProjectViaMenu(page);
      await page.reload();
      await waitForCanvasReady(page);
      await expect(boardTree).toContainText("基础3D分组柱状图");
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-11-02 @baseline Add & render 基础3D堆叠柱状图 (bar3dStacked) with multi-series data", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "t1-11-02-bar3d-stk", {
        viaApi: true,
        trackIds: createdIds,
      });

      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D堆叠柱状图");
      await waitForAnimationFrames(page, 5);
      await assertCanvasNonBlank(page);

      const beforeColorPng = await captureCanvasPng(page);
      await selectBoardLayer(page, /基础3D堆叠柱状图/);
      const panel = await selectRightPanelTab(page, "样式");
      const colorSection = await expandInspectorSection(panel, /^颜色$/);

      const frontBtn = colorSection.getByRole("button", { name: "选择正面填充", exact: true }).first();
      const sideBtn = colorSection.getByRole("button", { name: "选择侧面填充", exact: true }).first();
      const topBtn = colorSection.getByRole("button", { name: "选择顶面填充", exact: true }).first();
      await applyColorControl(page, frontBtn, "#22c55e");
      await applyColorControl(page, sideBtn, "#15803d");
      await applyColorControl(page, topBtn, "#86efac");

      await waitForAnimationFrames(page, 5);
      const afterColorPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeColorPng, afterColorPng, 0.001);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-11-03 @baseline Add & render 基础3D饼状图 (pie3d) & 基础3D环形图 (donut3d)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "t1-11-03-pie-donut3d", {
        viaApi: true,
        trackIds: createdIds,
      });

      const emptyPng = await captureCanvasPng(page);
      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D饼状图");
      await waitForAnimationFrames(page, 5);
      const piePng = await captureCanvasPng(page);
      assertCanvasMutated(emptyPng, piePng, 0.001);

      await selectBoardLayer(page, /基础3D饼状图/);
      const panel = await selectRightPanelTab(page, "样式");
      const shapeSection = await expandInspectorSection(panel, /^图形形状$/);
      await setFieldNumber(shapeSection, /抬起角度/, "68");
      await waitForAnimationFrames(page, 4);
      const tiltedPiePng = await captureCanvasPng(page);
      assertCanvasMutated(piePng, tiltedPiePng, 0.0005);

      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D环形图");
      await waitForAnimationFrames(page, 5);
      const donutPng = await captureCanvasPng(page);
      assertCanvasMutated(tiltedPiePng, donutPng, 0.001);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-11-04 @baseline Add & render 基础3D玫瑰图 (rose3d) & 基础3D玫瑰环图 (roseRing3d)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "t1-11-04-rose3d", {
        viaApi: true,
        trackIds: createdIds,
      });

      const emptyPng = await captureCanvasPng(page);
      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D玫瑰图");
      await waitForAnimationFrames(page, 5);
      const rosePng = await captureCanvasPng(page);
      assertCanvasMutated(emptyPng, rosePng, 0.001);

      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D玫瑰环图");
      await waitForAnimationFrames(page, 5);
      const roseRingPng = await captureCanvasPng(page);
      assertCanvasMutated(rosePng, roseRingPng, 0.001);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-11-05 @baseline 3D Chart dynamic data binding (mockServer /api/mock/sales) & conditional style", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await createAndOpenProject(page, request, "t1-11-05-chart-data", {
        viaApi: true,
        trackIds: createdIds,
      });

      // Add API data source pointing to mockServer /api/mock/sales?region=华东
      await openTopMenu(page, "数据");
      await page.getByRole("menuitem", { name: /添加数据/ }).first().click();
      const modal = page.getByRole("dialog").filter({ hasText: /数据连接|连接数据|添加新数据/ }).first();
      await expect(modal).toBeVisible();
      await modal.getByText("API", { exact: true }).first().click();
      const apiDialog = page.getByRole("dialog", { name: "连接API" }).first();
      await expect(apiDialog).toBeVisible();
      await apiDialog.getByLabel("API地址").fill(`${env.mockUrl}/api/mock/sales?region=华东`);
      await apiDialog.getByRole("button", { name: "发送", exact: true }).first().click();
      await expect(apiDialog.getByText(/华东|records/).first()).toBeVisible({ timeout: 10_000 });
      await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
      await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
      await apiDialog.getByRole("button", { name: "确定", exact: true }).first().click();
      await expect(apiDialog).toBeHidden();
      await modal.getByRole("button", { name: "确定", exact: true }).first().click();
      await expect(modal).toBeHidden();

      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D分组柱状图");
      await waitForAnimationFrames(page, 4);
      const beforeBindPng = await captureCanvasPng(page);

      await selectBoardLayer(page, /基础3D分组柱状图/);
      const dataPanel = await selectRightPanelTab(page, "数据");
      await dataPanel.getByText("看板公共数据", { exact: true }).first().click();
      await waitForAnimationFrames(page, 5);

      const afterBindPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeBindPng, afterBindPng, 0.0005);

      // Configure inline conditional highlight rule for value > 350
      const stylePanel = await selectRightPanelTab(page, "样式");
      const colorSection = await expandInspectorSection(stylePanel, /^颜色$/);
      const condSwitch = colorSection.getByRole("switch", { name: "条件样式", exact: true }).first();
      await expect(condSwitch).toBeVisible();
      await condSwitch.click();

      const fieldCombo = colorSection.getByRole("combobox", { name: "条件字段", exact: true }).first();
      await expect(fieldCombo).toBeVisible();
      await fieldCombo.click();
      await page.getByRole("option", { name: /amount|金额|销售额|value|数量|数值/i }).first().click();

      const opCombo = colorSection.getByRole("combobox", { name: "条件运算符", exact: true }).first();
      await opCombo.click();
      await page.getByRole("option", { name: "大于", exact: true }).first().click();

      const thresholdInput = colorSection.getByRole("textbox", { name: "条件比较值", exact: true }).first();
      await expect(thresholdInput).toBeVisible();
      await thresholdInput.fill("350");
      await thresholdInput.press("Enter");
      await waitForAnimationFrames(page, 4);

      const afterCondPng = await captureCanvasPng(page);
      assertCanvasMutated(afterBindPng, afterCondPng, 0.0002);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-11-06 @baseline Publish & verify all 6 3D chart presets in standalone /publish/ runtime", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "t1-11-06-pub-all6", {
        viaApi: true,
        trackIds: createdIds,
      });

      const presets = [
        "基础3D分组柱状图",
        "基础3D堆叠柱状图",
        "基础3D饼状图",
        "基础3D环形图",
        "基础3D玫瑰图",
        "基础3D玫瑰环图",
      ] as const;

      for (const preset of presets) {
        await selectChartCategory(page, "3D图表");
        await addChartByName(page, preset);
      }

      await waitForAnimationFrames(page, 6);
      await assertCanvasNonBlank(page);
      await saveProjectViaMenu(page);

      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        const metrics = await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        expect(metrics.uniqueColors).toBeGreaterThan(5);

        const hasReactRoot = await opened.page.evaluate(() => Boolean(document.getElementById("root")));
        expect(hasReactRoot).toBe(false);
        expect(await opened.page.locator(".project-editor-menu").count()).toBe(0);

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
