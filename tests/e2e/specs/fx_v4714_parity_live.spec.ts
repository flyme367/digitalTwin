import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  assertCanvasAnimating,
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
  forceWebGl2Fallback,
  frame3DCamera,
  getRightPanel,
  insertTwin3DPreset,
  openPublishedAndWaitReady,
  publishCurrentProject,
  saveProjectViaMenu,
  select3DTreeNode,
  selectFieldOption,
  selectRightPanelTab,
  setFieldNumber,
  setFieldSwitch,
  setFieldText,
  uploadLocal3DAssetViaInput,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";
import {
  createMultiFloorBuildingGlbBuffer,
  createMultiPartAssemblyGlbBuffer,
} from "../support/twin3dFixtures";

const AUDIT_DIR = path.resolve(__dirname, "..", ".runtime", "fx-visual-audit");

function saveAuditPng(filename: string, png: Buffer): void {
  fs.mkdirSync(AUDIT_DIR, { recursive: true });
  fs.writeFileSync(path.join(AUDIT_DIR, filename), png);
}

async function enableBoxPhysics(page: Page, boxNamePattern: RegExp): Promise<void> {
  await select3DTreeNode(page, boxNamePattern);
  const panel = getRightPanel(page);
  const physSection = await expandInspectorSection(panel, /^物理仿真$/);
  await setFieldSwitch(physSection, /启用物理仿真/, true);
}

test.describe("ShanHaiBi v4.7.14 3D 动效 Live Chrome Interactive & Visual Parity", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("FX-LIVE-01 路径动画 edit-mode 编辑 -> 偏移 X/Y/Z -> 加点 -> 取消 restores waypoints & offset, plus 数据层 realtimePos vs historyPos", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "fx-live-path-cancel", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [10, 8, 12], [0, 1, 0]);

      // Create host primitive + PathAnimation
      await insertTwin3DPreset(page, "模型", "立方体 (Box)");
      await select3DTreeNode(page, /立方体/);
      await insertTwin3DPreset(page, "动效", "路径动画");
      await select3DTreeNode(page, /路径动画/);

      // If interactive creation entered path edit mode, finish first so we test normal -> 编辑 -> 取消
      const finishInitBtn = page.getByTestId("fx-path-edit-finish");
      if ((await finishInitBtn.count()) > 0 && (await finishInitBtn.isVisible())) {
        await finishInitBtn.click();
        await waitForAnimationFrames(page, 2);
      }

      const panel = getRightPanel(page);
      // Configure deterministic waypoints & visible pipe trail
      await panel.getByRole("button", { name: "添加路径点", exact: true }).click();
      await panel.getByRole("button", { name: "添加路径点", exact: true }).click();
      const wpBadge = panel.locator('[data-testid="path-anim-inspector"]').getByText(/^\d+ 点$/).first();
      const initialWpText = (await wpBadge.innerText()).trim();

      const trailShape = panel.locator('fieldset[aria-label="轨迹形状"]').first();
      await trailShape.scrollIntoViewIfNeeded();
      await trailShape.getByRole("button", { name: "管道", exact: true }).click();
      // Pause playback at progress=0 so before/after cancel pixel comparisons are deterministic
      const historySection = await expandInspectorSection(panel, /^历史轨迹动画$/);
      await setFieldSwitch(historySection, /^(?:自动播放|播放动画)$/, false);
      await waitForAnimationFrames(page, 5);

      const beforeEditPng = await captureCanvasPng(page);
      saveAuditPng("fx-path-before-edit.png", beforeEditPng);

      // Verify top-left normal toolbar: 编辑, 播放速度, 循环播放, 播放动画
      const editBtn = page.getByTestId("fx-path-edit-btn");
      await expect(editBtn).toBeVisible();
      await editBtn.click();

      const editBar = page.locator('[data-testid="twin-fx-viewport-toolbar"][data-fx-path-editing="true"]');
      await expect(editBar).toBeVisible();

      // Adjust 偏移 X/Y/Z in top-left edit toolbar
      const offX = editBar.getByLabel("偏移 X");
      const offY = editBar.getByLabel("偏移 Y");
      const offZ = editBar.getByLabel("偏移 Z");
      await offX.fill("4");
      await offY.fill("2");
      await offZ.fill("-3");
      await offZ.blur();
      await waitForAnimationFrames(page, 5);

      // Verify Bevy WASM viewport visibly shifted trail & box by offset
      const offsetEditedPng = await captureCanvasPng(page);
      saveAuditPng("fx-path-offset-edited.png", offsetEditedPng);
      assertCanvasMutated(beforeEditPng, offsetEditedPng, 0.001);

      // Click on canvas to append an extra waypoint during edit mode
      await clickCanvasPoint(page, 0.62, 0.58, "left");
      await waitForAnimationFrames(page, 3);
      const editedWpText = (await wpBadge.innerText()).trim();
      expect(editedWpText).not.toBe(initialWpText);

      // Click 取消 -> must exit edit mode and restore BOTH waypoints & offset=[0,0,0]
      await page.getByTestId("fx-path-edit-cancel").click();
      await expect(editBar).toBeHidden();
      await expect(page.getByTestId("fx-path-edit-btn")).toBeVisible();
      await waitForAnimationFrames(page, 5);

      expect((await wpBadge.innerText()).trim()).toBe(initialWpText);
      const pathSettings = await expandInspectorSection(panel, /^路径设置$/);
      await expect(pathSettings.getByLabel("偏移 X").first()).toHaveValue("0");
      await expect(pathSettings.getByLabel("偏移 Y").first()).toHaveValue("0");
      await expect(pathSettings.getByLabel("偏移 Z").first()).toHaveValue("0");

      const afterCancelPng = await captureCanvasPng(page);
      saveAuditPng("fx-path-after-cancel.png", afterCancelPng);
      assertCanvasMutated(offsetEditedPng, afterCancelPng, 0.001);
      await expect(page.getByText(/requires >= 2 distinct waypoints|至少需要 2 个路径点/)).toHaveCount(0);

      // Verify 数据层: historyPos vs realtimePos field toggling & persistence
      await selectRightPanelTab(page, "数据");
      const dataSection = await expandInspectorSection(panel, /^数据层$/);
      await expect(dataSection.getByText("历史轨迹数据", { exact: true })).toBeVisible();
      await expect(dataSection.getByText("是否闭合", { exact: true })).toBeVisible();

      await selectFieldOption(dataSection, /^坐标类型$/, /^空间坐标$/);
      await selectFieldOption(dataSection, /^数据类型$/, /^实时位置数据$/);
      await expect(dataSection.getByLabel("实时位置数据")).toBeVisible();
      await dataSection.getByLabel("实时位置数据").fill("pos");
      await expect(dataSection.getByText("是否闭合", { exact: true })).toHaveCount(0);

      // Switch to 组件自有数据 and feed live single-row realtimePos ticks -> Bevy 3D viewport must
      // accumulate the trail & advance the box across ticks with zero PathAnimInsufficientWaypoints alert.
      await panel.getByRole("button", { name: "组件自有数据", exact: true }).click();
      const ownDataTextarea = panel.getByLabel("组件自有数据").first();
      await expect(ownDataTextarea).toBeVisible();

      await ownDataTextarea.fill(JSON.stringify([{ pos: "0,0,0" }]));
      await waitForAnimationFrames(page, 5);
      const rtTick1Png = await captureCanvasPng(page);
      await expect(page.getByText(/requires >= 2 distinct waypoints|至少需要 2 个路径点/)).toHaveCount(0);

      await ownDataTextarea.fill(JSON.stringify([{ pos: "4,0,0" }]));
      await waitForAnimationFrames(page, 5);
      const rtTick2Png = await captureCanvasPng(page);
      assertCanvasMutated(rtTick1Png, rtTick2Png, 0.0005);

      await ownDataTextarea.fill(JSON.stringify([{ pos: "4,4,0" }]));
      await waitForAnimationFrames(page, 5);
      const rtTick3Png = await captureCanvasPng(page);
      saveAuditPng("fx-path-realtime-stream.png", rtTick3Png);
      assertCanvasMutated(rtTick2Png, rtTick3Png, 0.0005);
      await expect(page.getByText(/requires >= 2 distinct waypoints|至少需要 2 个路径点/)).toHaveCount(0);

      // Tab round-trip confirms realtimePos & coordinate type persistence
      await selectRightPanelTab(page, "样式");
      await selectRightPanelTab(page, "数据");
      const dataSectionAgain = await expandInspectorSection(panel, /^数据层$/);
      await expect(dataSectionAgain.getByLabel("实时位置数据")).toHaveValue("pos");
      await expect(dataSectionAgain.getByText("是否闭合", { exact: true })).toHaveCount(0);

      // Switch back to 历史位置数据 -> 是否闭合 reappears
      await selectFieldOption(dataSectionAgain, /^数据类型$/, /^历史位置数据$/);
      await expect(dataSectionAgain.getByLabel("历史轨迹数据")).toBeVisible();
      await expect(dataSectionAgain.getByLabel("是否闭合")).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  for (const backend of ["webgpu", "webgl2"] as const) {
    test(`FX-LIVE-02 All 5 constraint 3D helpers (hinge/ballAndSocket/distance/prismatic/slider) on ${backend}`, async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        if (backend === "webgl2") {
          await forceWebGl2Fallback(page);
        }
        await create3DProject(page, request, "blank-3d", `fx-live-constraints-${backend}`, {
          trackIds: createdIds,
        });
        const canvas = await waitForCanvasReady(page);
        await expect(canvas).toHaveAttribute("data-engine", backend);
        await enterTwin3DEditMode(page, "menu");
        await frame3DCamera(page, [6.5, 4.5, 8.5], [1.5, 1.0, 0]);

        const panel = getRightPanel(page);
        // Body A (target rigid body) at (3.5, 1, 0)
        await insertTwin3DPreset(page, "模型", "立方体 (Box)");
        await select3DTreeNode(page, /立方体/);
        await setFieldText(panel, /^组件名称$/, "刚体A");
        await setFieldNumber(panel, /^位置\s*X$/, "3.5");
        await setFieldNumber(panel, /^位置\s*Y$/, "1");
        await enableBoxPhysics(page, /^刚体A$/);

        // Body B (host rigid body) at (0, 1, 0)
        await insertTwin3DPreset(page, "模型", "立方体 (Box)");
        await select3DTreeNode(page, /立方体/);
        await setFieldText(panel, /^组件名称$/, "刚体B");
        await setFieldNumber(panel, /^位置\s*X$/, "0");
        await setFieldNumber(panel, /^位置\s*Y$/, "1");
        await enableBoxPhysics(page, /^刚体B$/);

        const baseUnselectedPng = await captureCanvasPng(page);

        const constraints = [
          { name: "铰链约束", slug: "hinge" },
          { name: "球和套接约束", slug: "ball-socket" },
          { name: "距离约束", slug: "distance" },
          { name: "棱柱约束", slug: "prismatic" },
          { name: "滑动约束", slug: "slider" },
        ] as const;

        for (const cst of constraints) {
          await select3DTreeNode(page, /^刚体B$/);
          await insertTwin3DPreset(page, "动效", cst.name);
          await select3DTreeNode(page, new RegExp(cst.name));

          if (cst.slug === "hinge") {
            await setFieldNumber(panel, /^最小值$/, "-45");
            await setFieldNumber(panel, /^最大值$/, "45");
          } else if (cst.slug === "distance") {
            await selectFieldOption(panel, /^目标物体$/, /刚体A/);
            await setFieldNumber(panel, /^距离$/, "3.5");
          }
          await waitForAnimationFrames(page, 5);
          const shot = await captureCanvasPng(page);
          saveAuditPng(`fx-constraint-${cst.slug}-${backend}.png`, shot);
          assertCanvasMutated(baseUnselectedPng, shot, 0.0005);
        }

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });

    test(`FX-LIVE-03 Multi-body particle presets (音爆粒子, 烟花（视觉优先）, 火山喷发) on ${backend}`, async ({
      page,
      request,
    }) => {
      const errorGate = attachErrorGate(page);
      try {
        if (backend === "webgl2") {
          await forceWebGl2Fallback(page);
        }
        await create3DProject(page, request, "blank-3d", `fx-live-particles-${backend}`, {
          trackIds: createdIds,
        });
        const canvas = await waitForCanvasReady(page);
        await expect(canvas).toHaveAttribute("data-engine", backend);
        await enterTwin3DEditMode(page, "menu");
        await frame3DCamera(page, [0, 6, 16], [0, 3, 0]);

        const presets = [
          { name: "音爆粒子", slug: "sonic-boom" },
          { name: "烟花（视觉优先）", slug: "fireworks-visual" },
          { name: "火山喷发", slug: "volcano" },
        ] as const;

        const panel = getRightPanel(page);
        for (const p of presets) {
          await insertTwin3DPreset(page, "动效", p.name);
          await select3DTreeNode(page, new RegExp(p.name.replace(/[（）()]/g, ".")));

          // Multi-body preset must expose >= 2 particle bodies
          await expect(panel.getByRole("button", { name: "主体 1", exact: true })).toBeVisible();
          await expect(panel.getByRole("button", { name: "主体 2", exact: true })).toBeVisible();

          // Top-left 40x32px particle placement button must be visible
          const placeBtn = page.getByTestId("fx-particle-place-btn");
          await expect(placeBtn).toBeVisible();
          if ((await placeBtn.getAttribute("aria-pressed")) !== "true") {
            await placeBtn.click();
          }
          await expect(placeBtn).toHaveAttribute("aria-pressed", "true");
          await clickCanvasPoint(page, 0.5, 0.52, "left");
          await waitForAnimationFrames(page, 8);

          // Verify particles animate continuously
          const anim = await assertCanvasAnimating(page, 600, 0.0008);
          saveAuditPng(`fx-particle-${p.slug}-${backend}.png`, anim.afterPng);

          // Hide this preset before next preset so each screenshot cleanly isolates the preset
          await select3DTreeNode(page, new RegExp(p.name.replace(/[（）()]/g, ".")));
          const basicSec = await expandInspectorSection(panel, /^基础设置$/);
          await setFieldSwitch(basicSec, /^是否显示$/, false);
          await waitForAnimationFrames(page, 3);
        }

        errorGate.assertClean();
      } finally {
        errorGate.detach();
      }
    });
  }

  test("FX-LIVE-04 Right-click context menu cascade delete of 动画层 & 粒子特效 + Ctrl+Z / Ctrl+Shift+Z Undo/Redo", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "fx-live-folder-undo", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "动效", "轮播动画");
      await insertTwin3DPreset(page, "动效", "火焰");

      const tree = page.locator('div[role="tree"][aria-label="3D模型图层"]');
      const animFolder = tree.locator('[role="treeitem"]').filter({ hasText: /^动画层/ }).first();
      const particleFolder = tree.locator('[role="treeitem"]').filter({ hasText: /^粒子特效/ }).first();
      await expect(animFolder).toBeVisible();
      await expect(particleFolder).toBeVisible();
      await expect(tree.locator('[role="treeitem"]').filter({ hasText: /轮播动画/ })).toHaveCount(1);
      await expect(tree.locator('[role="treeitem"]').filter({ hasText: /火焰/ })).toHaveCount(1);

      // Right-click 动画层 -> 删除 (cascades to 轮播动画)
      await animFolder.click({ button: "right" });
      const deleteAnimItem = page.getByRole("menuitem", { name: /^删除$/ }).first();
      await expect(deleteAnimItem).toBeVisible();
      await expect(deleteAnimItem).toBeEnabled();
      await deleteAnimItem.click();
      await waitForAnimationFrames(page, 3);
      await expect(tree.locator('[role="treeitem"]').filter({ hasText: /^动画层/ })).toHaveCount(0);
      await expect(tree.locator('[role="treeitem"]').filter({ hasText: /轮播动画/ })).toHaveCount(0);

      // Right-click 粒子特效 -> 删除 (cascades to 火焰 & children)
      await particleFolder.click({ button: "right" });
      const deleteParticleItem = page.getByRole("menuitem", { name: /^删除$/ }).first();
      await expect(deleteParticleItem).toBeVisible();
      await expect(deleteParticleItem).toBeEnabled();
      await deleteParticleItem.click();
      await waitForAnimationFrames(page, 3);
      await expect(tree.locator('[role="treeitem"]').filter({ hasText: /^粒子特效/ })).toHaveCount(0);
      await expect(tree.locator('[role="treeitem"]').filter({ hasText: /火焰/ })).toHaveCount(0);

      // Focus non-input area and Ctrl+Z twice to restore BOTH folders & descendants
      await page.keyboard.press("Control+z");
      await waitForAnimationFrames(page, 3);
      await expect(tree.locator('[role="treeitem"]').filter({ hasText: /^粒子特效/ })).toHaveCount(1);
      await expect(tree.locator('[role="treeitem"]').filter({ hasText: /火焰/ })).toHaveCount(1);

      await page.keyboard.press("Control+z");
      await waitForAnimationFrames(page, 3);
      await expect(tree.locator('[role="treeitem"]').filter({ hasText: /^动画层/ })).toHaveCount(1);
      await expect(tree.locator('[role="treeitem"]').filter({ hasText: /轮播动画/ })).toHaveCount(1);

      // Ctrl+Shift+Z twice to redo BOTH cascade deletions
      await page.keyboard.press("Control+Shift+z");
      await waitForAnimationFrames(page, 3);
      await expect(tree.locator('[role="treeitem"]').filter({ hasText: /^动画层/ })).toHaveCount(0);
      await expect(tree.locator('[role="treeitem"]').filter({ hasText: /轮播动画/ })).toHaveCount(0);

      await page.keyboard.press("Control+Shift+z");
      await waitForAnimationFrames(page, 3);
      await expect(tree.locator('[role="treeitem"]').filter({ hasText: /^粒子特效/ })).toHaveCount(0);
      await expect(tree.locator('[role="treeitem"]').filter({ hasText: /火焰/ })).toHaveCount(0);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("FX-LIVE-05 Preview & /publish/ playback for 分层动画 and 爆炸动画 (left-click expand/explode + right-click reset)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubLayerPage: Page | null = null;
    let pubExplodePage: Page | null = null;
    try {
      // Part A: 分层动画 Preview + /publish/
      await create3DProject(page, request, "blank-3d", "fx-live-publish-layer", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      const panel = getRightPanel(page);

      await insertTwin3DPreset(page, "模型", "变换组 (TransformGroup)");
      await select3DTreeNode(page, /变换组/);
      await setFieldText(panel, /^组件名称$/, "办公主楼");
      await setFieldNumber(panel, /^位置\s*X$/, "0");
      await setFieldNumber(panel, /^位置\s*Y$/, "0");
      await setFieldNumber(panel, /^位置\s*Z$/, "0");

      await insertTwin3DPreset(page, "模型", "立方体 (Box)");
      await select3DTreeNode(page, /立方体/);
      await setFieldText(panel, /^组件名称$/, "办公主楼>1F");
      await setFieldNumber(panel, /^位置\s*X$/, "0");
      await setFieldNumber(panel, /^位置\s*Y$/, "0");
      await setFieldNumber(panel, /^位置\s*Z$/, "0");

      await insertTwin3DPreset(page, "模型", "立方体 (Box)");
      await select3DTreeNode(page, /立方体/);
      await setFieldText(panel, /^组件名称$/, "办公主楼>2F");
      await setFieldNumber(panel, /^位置\s*X$/, "0");
      await setFieldNumber(panel, /^位置\s*Y$/, "2");
      await setFieldNumber(panel, /^位置\s*Z$/, "0");

      await select3DTreeNode(page, /^办公主楼$/);
      await insertTwin3DPreset(page, "动效", "分层动画");
      await select3DTreeNode(page, /分层动画/);
      const layerSec = await expandInspectorSection(panel, /^分层设置$/);
      await selectFieldOption(layerSec, /^目标建筑节点ID$/, /办公主楼/);
      await setFieldSwitch(layerSec, /^初始展开$/, false);
      await frame3DCamera(page, [11, 8.5, 13], [0, 1.0, 0]);

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);

      // Verify in /publish/
      const pubLayer = await publishCurrentProject(page);
      const openedLayer = await openPublishedAndWaitReady(page.context(), pubLayer.publishPath);
      pubLayerPage = openedLayer.page;
      const pubLayerRest = await captureCanvasPng(pubLayerPage, "canvas.scene[data-engine]");
      await clickCanvasPoint(pubLayerPage, 0.5, 0.5, "left", "canvas.scene[data-engine]");
      await pubLayerPage.waitForTimeout(700);
      await waitForAnimationFrames(pubLayerPage, 4);
      const pubLayerExpanded = await captureCanvasPng(pubLayerPage, "canvas.scene[data-engine]");
      saveAuditPng("fx-publish-layer-expanded.png", pubLayerExpanded);
      assertCanvasMutated(pubLayerRest, pubLayerExpanded, 0.001);

      await clickCanvasPoint(pubLayerPage, 0.5, 0.5, "right", "canvas.scene[data-engine]");
      await pubLayerPage.waitForTimeout(800);
      await waitForAnimationFrames(pubLayerPage, 4);
      const pubLayerReset = await captureCanvasPng(pubLayerPage, "canvas.scene[data-engine]");
      assertCanvasMutated(pubLayerExpanded, pubLayerReset, 0.001);
      openedLayer.errorGate?.assertClean();
      openedLayer.errorGate?.detach();

      // Part B: 爆炸动画 Preview + /publish/
      await create3DProject(page, request, "blank-3d", "fx-live-publish-explode", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      const uploaded = await uploadLocal3DAssetViaInput(page, {
        name: "fx-publish-assembly.glb",
        mimeType: "model/gltf-binary",
        buffer: createMultiPartAssemblyGlbBuffer(),
      });
      expect(uploaded.status).toBe(200);

      await insertTwin3DPreset(page, "动效", "爆炸动画");
      await select3DTreeNode(page, /爆炸动画/);
      const expBasic = await expandInspectorSection(panel, /^基础设置$/);
      await selectFieldOption(expBasic, /^目标模型组ID$/, /fx-publish-assembly.*\(gltfModel\)/i);
      const expAnim = await expandInspectorSection(panel, /^动画$/);
      await setFieldNumber(expAnim, /^拆解距离倍率$/, "2.2");
      await frame3DCamera(page, [5, 3.5, 6], [0, 0.2, 0]);
      await waitForAnimationFrames(page, 6);
      await expect(page.getByText(/子部件共享同一原点/)).toHaveCount(0);

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);

      const pubExplode = await publishCurrentProject(page);
      const openedExplode = await openPublishedAndWaitReady(page.context(), pubExplode.publishPath);
      pubExplodePage = openedExplode.page;
      const pubExpCompact = await captureCanvasPng(pubExplodePage, "canvas.scene[data-engine]");
      await clickCanvasPoint(pubExplodePage, 0.5, 0.5, "left", "canvas.scene[data-engine]");
      await pubExplodePage.waitForTimeout(700);
      await waitForAnimationFrames(pubExplodePage, 4);
      const pubExpBoom = await captureCanvasPng(pubExplodePage, "canvas.scene[data-engine]");
      saveAuditPng("fx-publish-explode-boom.png", pubExpBoom);
      assertCanvasMutated(pubExpCompact, pubExpBoom, 0.001);

      await clickCanvasPoint(pubExplodePage, 0.5, 0.5, "right", "canvas.scene[data-engine]");
      await pubExplodePage.waitForTimeout(800);
      await waitForAnimationFrames(pubExplodePage, 4);
      const pubExpGather = await captureCanvasPng(pubExplodePage, "canvas.scene[data-engine]");
      assertCanvasMutated(pubExpBoom, pubExpGather, 0.001);
      openedExplode.errorGate?.assertClean();
      openedExplode.errorGate?.detach();

      await assertCanvasNonBlank(page);
      errorGate.assertClean();
    } finally {
      await pubLayerPage?.close();
      await pubExplodePage?.close();
      errorGate.detach();
    }
  });

  test("FX-LIVE-06 Imported multi-floor building GLB with 分层动画 expands real glTF floors & resets on right-click in /publish/", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubGltfLayerPage: Page | null = null;
    try {
      await create3DProject(page, request, "blank-3d", "fx-live-gltf-layer", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const uploaded = await uploadLocal3DAssetViaInput(page, {
        name: "fx-tower-3f.glb",
        mimeType: "model/gltf-binary",
        buffer: createMultiFloorBuildingGlbBuffer(),
      });
      expect(uploaded.status).toBe(200);

      // Attach 分层动画 directly to the imported gltfModel root (unwraps BuildingRoot -> Floor1/2/3)
      await select3DTreeNode(page, /fx-tower-3f/i);
      await insertTwin3DPreset(page, "动效", "分层动画");
      await select3DTreeNode(page, /分层动画/);

      const panel = getRightPanel(page);
      const layerSec = await expandInspectorSection(panel, /^分层设置$/);
      await setFieldSwitch(layerSec, /^初始展开$/, false);
      await frame3DCamera(page, [8, 5.5, 10], [0, 2.0, 0]);
      await waitForAnimationFrames(page, 6);

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);

      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(page.context(), pub.publishPath);
      pubGltfLayerPage = opened.page;
      const restPng = await captureCanvasPng(pubGltfLayerPage, "canvas.scene[data-engine]");
      saveAuditPng("fx-publish-gltf-layer-rest.png", restPng);

      // Left-click building -> real Bevy glTF Floor2/Floor3 entities expand vertically
      await clickCanvasPoint(pubGltfLayerPage, 0.5, 0.52, "left", "canvas.scene[data-engine]");
      await pubGltfLayerPage.waitForTimeout(750);
      await waitForAnimationFrames(pubGltfLayerPage, 4);
      const expandedPng = await captureCanvasPng(pubGltfLayerPage, "canvas.scene[data-engine]");
      saveAuditPng("fx-publish-gltf-layer-expanded.png", expandedPng);
      assertCanvasMutated(restPng, expandedPng, 0.002);

      // Right-click -> real glTF floors collapse cleanly back to rest
      await clickCanvasPoint(pubGltfLayerPage, 0.5, 0.52, "right", "canvas.scene[data-engine]");
      await pubGltfLayerPage.waitForTimeout(850);
      await waitForAnimationFrames(pubGltfLayerPage, 4);
      const resetPng = await captureCanvasPng(pubGltfLayerPage, "canvas.scene[data-engine]");
      assertCanvasMutated(expandedPng, resetPng, 0.002);

      opened.errorGate?.assertClean();
      opened.errorGate?.detach();
      errorGate.assertClean();
    } finally {
      await pubGltfLayerPage?.close();
      errorGate.detach();
    }
  });
});
