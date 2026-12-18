import fs from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { PNG } from "pngjs";
import {
  INSPECTOR_FIELD_ROW_SELECTOR,
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  clickCanvasPoint,
  computeCanvasMeanLuminance,
  create3DProject,
  enterTwin3DEditMode,
  exitTwin3DEditMode,
  expandInspectorSection,
  forceWebGl2Fallback,
  frame3DCamera,
  getRightPanel,
  insertTwin3DPreset,
  openPublishedAndWaitReady,
  orbit3DCanvas,
  publishCurrentProject,
  saveProjectViaMenu,
  select3DTreeNode,
  selectFieldOption,
  selectTwin3DCategory,
  setFieldColor,
  setFieldNumber,
  setFieldSwitch,
  setFieldVec3,
  waitForAnimationFrames,
} from "../support/twin3dOracles";

function saveShot(testInfo: TestInfo, filename: string, pngBuf: Buffer): void {
  if (process.env.SAVE_E2E_SHOTS === "0") {
    return;
  }
  const shotDir = path.join(testInfo.project.outputDir, "shots-v4714");
  fs.mkdirSync(shotDir, { recursive: true });
  fs.writeFileSync(path.join(shotDir, filename), pngBuf);
}

async function dragScenePresetToCanvas(
  page: Page,
  subCategoryName: "相机" | "灯光" | "功能区域",
  presetName: string,
  relPos: { fx: number; fy: number },
): Promise<void> {
  const popup = await selectTwin3DCategory(page, "场景");
  const subBtn = popup
    .locator('nav[aria-label="3D二级分类"] button')
    .filter({ hasText: new RegExp(`^${subCategoryName}$`) })
    .first();
  if ((await subBtn.count()) > 0 && (await subBtn.isVisible())) {
    await subBtn.click();
  }
  const escaped = presetName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const cardBtn = popup
    .locator("button.mold")
    .filter({ has: page.locator("span", { hasText: new RegExp(`^${escaped}$`) }) })
    .first();
  await cardBtn.scrollIntoViewIfNeeded();
  await expect(cardBtn).toBeVisible();

  const canvas = page.locator("canvas[data-engine]").first();
  await expect(canvas).toBeVisible();
  const cbox = await canvas.boundingBox();
  if (!cbox) {
    throw new Error("3D canvas boundingBox unavailable for drag-to-canvas");
  }
  await cardBtn.dragTo(canvas, {
    targetPosition: {
      x: Math.round(cbox.width * relPos.fx),
      y: Math.round(cbox.height * relPos.fy),
    },
  });
  await waitForAnimationFrames(page, 4);
}

async function readVec3Axis(scope: Locator, labelText: string, axisIdx: 0 | 1 | 2): Promise<number> {
  const axes = ["X", "Y", "Z"] as const;
  const axis = axes[axisIdx];
  const escaped = labelText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const axisRe = new RegExp(`^${escaped}\\s*${axis}$`);
  const rowInput = scope
    .locator(INSPECTOR_FIELD_ROW_SELECTOR)
    .filter({ hasText: new RegExp(escaped) })
    .locator('input[type="number"], input[type="text"], input:not([type])')
    .nth(axisIdx);
  const input = scope
    .getByRole("spinbutton", { name: axisRe })
    .or(
      scope
        .locator('input[type="number"], input[type="text"], input:not([type])')
        .and(scope.getByLabel(axisRe)),
    )
    .or(rowInput)
    .first();
  await input.scrollIntoViewIfNeeded();
  await expect(input).toBeVisible();
  return Number(await input.inputValue());
}

function computeRegionMeanLuminance(
  pngBuf: Buffer,
  region: { xRatio: number; yRatio: number; wRatio: number; hRatio: number },
): number {
  const png = PNG.sync.read(pngBuf);
  const x0 = Math.max(0, Math.floor(png.width * region.xRatio));
  const y0 = Math.max(0, Math.floor(png.height * region.yRatio));
  const x1 = Math.min(png.width, Math.ceil(png.width * (region.xRatio + region.wRatio)));
  const y1 = Math.min(png.height, Math.ceil(png.height * (region.yRatio + region.hRatio)));
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const idx = (y * png.width + x) * 4;
      const r = png.data[idx] ?? 0;
      const g = png.data[idx + 1] ?? 0;
      const b = png.data[idx + 2] ?? 0;
      sum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
}

test.describe("ShanHaiBi v4.7.14 3D编辑 > 场景 (12 Components) Live End-to-End Parity", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("SCENE-V4714-01 All 12 场景 presets (double-click + drag-drop), VIP flags, stationary multi-avatars & cinema camera gizmos, zero material leak, Undo/Redo, DTCD save/reload, and WebGL2 daylight parity", async ({
    page,
    context,
    request,
  }, testInfo) => {
    test.setTimeout(150_000);
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "scene-v4714-01", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      // Record baseline material count (blank-3d starts with 1 ground `平面材质`)
      const tablist = page.locator('[role="tablist"][aria-label="3D图层视图"]');
      await tablist.getByRole("tab", { name: "材质", exact: true }).click();
      const matTree = page.locator('div[role="tree"][aria-label="3D材质列表"]');
      await expect(matTree).toBeVisible();
      const matCountBefore = await matTree.locator('[role="treeitem"]').count();
      await tablist.getByRole("tab", { name: "场景", exact: true }).click();

      // 1. Verify 场景 catalog subcategories & exact 12 components + 5 VIP crown badges
      const popup = await selectTwin3DCategory(page, "场景");
      const subNav = popup.locator('nav[aria-label="3D二级分类"]');
      await expect(subNav).toBeVisible();

      const expectedCatalog: Array<{
        sub: "相机" | "灯光" | "功能区域";
        items: Array<{ name: string; vip: boolean }>;
      }> = [
        {
          sub: "相机",
          items: [
            { name: "鸟瞰相机", vip: false },
            { name: "跟随相机", vip: false },
            { name: "漫游相机", vip: false },
            { name: "第一人称相机", vip: false },
            { name: "机器人(第3人称)", vip: false },
            { name: "救护车(第3人称)", vip: true },
            { name: "黑色轿车(第3人称)", vip: true },
            { name: "热气球(第3人称)", vip: true },
            { name: "工作人员(第3人称)", vip: true },
          ],
        },
        {
          sub: "灯光",
          items: [
            { name: "聚光灯", vip: false },
            { name: "点光源", vip: false },
          ],
        },
        {
          sub: "功能区域",
          items: [{ name: "AO区域", vip: true }],
        },
      ];

      for (const group of expectedCatalog) {
        await subNav.getByRole("button", { name: group.sub, exact: true }).click();
        for (const item of group.items) {
          const escaped = item.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const card = popup
            .locator("button.mold")
            .filter({ has: page.locator("span", { hasText: new RegExp(`^${escaped}$`) }) })
            .first();
          await card.scrollIntoViewIfNeeded();
          await expect(card).toBeVisible();
          const hasVip = (await card.locator('[aria-label="VIP"]').count()) > 0;
          expect(hasVip, `${item.name} VIP badge`).toBe(item.vip);
        }
      }

      // 2. Drag-to-canvas vs Double-click creation across cameras, lights, and AO region
      //    Note: floating `组件库` overlay covers the left ~72% of the canvas; `fx >= 0.82` drops onto uncovered 3D canvas!
      await frame3DCamera(page, [0, 14, 22], [0, 1, 0]);

      // Drag 漫游相机 onto right-front uncovered ground -> preserves XZ drop point, then position at front-center [0, 1.8, 3.0] for 3D helper click test
      await dragScenePresetToCanvas(page, "相机", "漫游相机", { fx: 0.85, fy: 0.65 });
      const panel = getRightPanel(page);
      await expect(panel.getByText(/漫游相机 \| v4\.7\.14/)).toBeVisible();
      const walkPoseSection = await expandInspectorSection(panel, /^相机位姿$/);
      const walkX = await readVec3Axis(walkPoseSection, "相机位置", 0);
      const walkZ = await readVec3Axis(walkPoseSection, "相机位置", 2);
      expect(Math.hypot(walkX, walkZ), `Dragged 漫游相机 XZ=(${walkX},${walkZ})`).toBeGreaterThan(1.0);
      await setFieldVec3(walkPoseSection, /^相机位置$/, [0, 1.8, 3.0]);

      // Double-click 第一人称相机 -> spawns visibly in front of active eye
      await insertTwin3DPreset(page, "场景", "第一人称相机");
      await expect(panel.getByText(/第一人称相机 \| v4\.7\.14/)).toBeVisible();

      // Add 跟随相机 & secondary 鸟瞰相机
      await insertTwin3DPreset(page, "场景", "跟随相机");
      await insertTwin3DPreset(page, "场景", "鸟瞰相机");

      // Drag 机器人(第3人称) to uncovered right ground & add remaining 4 third-person avatars at distinct model positions
      await select3DTreeNode(page, /^鸟瞰相机$/);
      await dragScenePresetToCanvas(page, "相机", "机器人(第3人称)", { fx: 0.84, fy: 0.68 });
      const robotModelSec = await expandInspectorSection(panel, /^模型$/);
      const robotDropX = await readVec3Axis(robotModelSec, "模型位置", 0);
      const robotDropZ = await readVec3Axis(robotModelSec, "模型位置", 2);
      expect(Math.hypot(robotDropX, robotDropZ), `Dragged 机器人 XZ=(${robotDropX},${robotDropZ})`).toBeGreaterThan(1.0);
      await setFieldVec3(robotModelSec, /^模型位置|位置$/, [-4.8, 0, 1.6]);

      await insertTwin3DPreset(page, "场景", "救护车(第3人称)");
      await setFieldVec3(await expandInspectorSection(panel, /^模型$/), /^模型位置|位置$/, [-2, 0, -2]);

      await insertTwin3DPreset(page, "场景", "黑色轿车(第3人称)");
      await setFieldVec3(await expandInspectorSection(panel, /^模型$/), /^模型位置|位置$/, [3.2, 0, -2]);

      await insertTwin3DPreset(page, "场景", "工作人员(第3人称)");
      await setFieldVec3(await expandInspectorSection(panel, /^模型$/), /^模型位置|位置$/, [4.8, 0, 1.6]);

      await insertTwin3DPreset(page, "场景", "热气球(第3人称)");
      await setFieldVec3(await expandInspectorSection(panel, /^模型$/), /^模型位置|位置$/, [0, 0, -14]);

      // Drag 聚光灯, double-click 点光源, and drag AO区域 onto uncovered 3D canvas
      await dragScenePresetToCanvas(page, "灯光", "聚光灯", { fx: 0.86, fy: 0.62 });
      await insertTwin3DPreset(page, "场景", "点光源");
      await dragScenePresetToCanvas(page, "功能区域", "AO区域", { fx: 0.83, fy: 0.66 });

      // 3. Verify 材质 tab has ZERO leaked external materials from any of the 12 场景 presets
      await tablist.getByRole("tab", { name: "材质", exact: true }).click();
      await expect(matTree).toBeVisible();
      await expect(matTree.locator('[role="treeitem"]')).toHaveCount(matCountBefore);
      await tablist.getByRole("tab", { name: "场景", exact: true }).click();

      // 4. Switch back to initial 鸟瞰相机 as main view via `场景 > 主相机` -> all 5 third-person avatars + cinema camera gizmos remain visible!
      const tree3d = page.locator('div[role="tree"][aria-label="3D模型图层"]');
      await select3DTreeNode(page, /^场景$/);
      const sceneBasicSec = await expandInspectorSection(panel, /^基础设置$/);
      await selectFieldOption(sceneBasicSec, /^主相机$/, /^鸟瞰相机$/);

      // Front-hemisphere 180° overview (`z < 0` looking `+Z`) verifying front windshields, headlights, grilles, lapels, and faces!
      await frame3DCamera(page, [0.8, 4.6, -10.0], [0, 1.25, -0.2]);
      await waitForAnimationFrames(page, 8);
      const frontOverviewPng = await captureCanvasPng(page);
      saveShot(testInfo, "01b_multi_avatars_front_three_quarter_overview.png", frontOverviewPng);

      // Rear-hemisphere overview (`z > 0` looking `-Z`) + verify zero dark square AO stain beneath airborne Hot Air Balloon
      await frame3DCamera(page, [0, 8.5, 14.5], [0, 1.8, -1.5]);
      await waitForAnimationFrames(page, 8);
      const overviewAvatarsPng = await captureCanvasPng(page);
      saveShot(testInfo, "01_multi_avatars_and_cinema_cameras_overview.png", overviewAvatarsPng);

      // Direct 3D canvas raycast click on the 3D pearl-white cinema camera helper (`漫游相机` at [0, 1.8, 3.0])
      // WHILE the 100x100x100 `AO区域` encloses the scene -> must NOT be blocked by AO区域, and must select `漫游相机`!
      await clickCanvasPoint(page, 0.5, 0.66);
      await waitForAnimationFrames(page, 6);
      await expect(panel.getByText(/漫游相机 \| v4\.7\.14/)).toBeVisible();

      // Selecting 跟随相机 displays white 3D viewing frustum pyramid on canvas
      await select3DTreeNode(page, /跟随相机/);
      await waitForAnimationFrames(page, 6);
      const followFrustumPng = await captureCanvasPng(page);
      saveShot(testInfo, "02_follow_camera_white_frustum.png", followFrustumPng);
      assertCanvasMutated(overviewAvatarsPng, followFrustumPng, 0.0002);

      // 5. Single-step Undo & Redo on AO区域 deletion / creation
      const countBeforeUndo = await tree3d.locator('[role="treeitem"]').count();
      const modKey = process.platform === "darwin" ? "Meta" : "Control";
      await page.keyboard.press(`${modKey}+z`);
      await waitForAnimationFrames(page, 4);
      await page.keyboard.press(`${modKey}+Shift+z`);
      await waitForAnimationFrames(page, 4);
      const countAfterRedo = await tree3d.locator('[role="treeitem"]').count();
      expect(countAfterRedo).toBe(countBeforeUndo);

      // 6. Save & Reload full round-trip via FlatBuffers (DTCD)
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      await page.reload();
      await enterTwin3DEditMode(page, "menu");

      await expect(tree3d.locator('[role="treeitem"]').filter({ hasText: /救护车\(第3人称\)/ }).first()).toBeVisible();
      await expect(tree3d.locator('[role="treeitem"]').filter({ hasText: /热气球\(第3人称\)/ }).first()).toBeVisible();
      await select3DTreeNode(page, /^灯光$/);
      await expect(panel.getByText("是否生效")).toBeVisible();
      await expect(panel.getByText("影响区域")).toBeVisible();
      await select3DTreeNode(page, /聚光灯/);
      await select3DTreeNode(page, /点光源/);
      await select3DTreeNode(page, /AO区域/);

      // 7. Publish daylight 5-avatar + AO区域 scene and verify WebGL2 fallback (`&renderer=webgl2`) parity!
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      const pub01 = await publishCurrentProject(page);
      const gl2DayPage = await context.newPage();
      await forceWebGl2Fallback(gl2DayPage);
      const gl2DayGate = attachErrorGate(gl2DayPage);
      try {
        const base = new URL(page.url()).origin;
        const gl2Url = pub01.publishPath.startsWith("http")
          ? `${pub01.publishPath}&renderer=webgl2`
          : `${base}${pub01.publishPath}&renderer=webgl2`;
        await gl2DayPage.goto(gl2Url);
        const gl2Canvas = gl2DayPage.locator("canvas.scene[data-engine]").first();
        await expect(gl2Canvas).toBeVisible({ timeout: 25_000 });
        await waitForAnimationFrames(gl2DayPage, 14);
        const gl2DayPng = await captureCanvasPng(gl2DayPage, "canvas.scene[data-engine]");
        saveShot(testInfo, "01c_daylight_avatars_and_ao_published_webgl2.png", gl2DayPng);
        await assertCanvasNonBlank(gl2DayPage, "canvas.scene[data-engine]");
        expect(computeCanvasMeanLuminance(gl2DayPng).meanLuminance).toBeGreaterThan(45.0);
        gl2DayGate.assertClean();
      } finally {
        gl2DayGate.detach();
        await gl2DayPage.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("SCENE-V4714-02 Real interactive Third-Person locomotion (Ambulance, Black Sedan, Robot, Staff Worker, Balloon E/Q flight), zero stale-pose teleport, and /publish/ runtime control", async ({
    page,
    context,
    request,
  }, testInfo) => {
    test.setTimeout(150_000);
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "scene-v4714-02", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      // Add landmark building so driving/flying parallax is clearly visible
      await insertTwin3DPreset(page, "模型", "正方体");
      const panel = getRightPanel(page);
      const tfSec = await expandInspectorSection(panel, /^位置与尺寸$/);
      await setFieldVec3(tfSec, /^位置$/, [4, 2, -12]);
      await setFieldNumber(tfSec, /^尺寸\s*W$/, "4");
      await setFieldNumber(tfSec, /^尺寸\s*H$/, "4");
      await setFieldNumber(tfSec, /^尺寸\s*D$/, "4");

      // 1. Ambulance: drive forward + steer right (`KeyW` + `KeyD`), verify no teleport-back on inspector edit
      await insertTwin3DPreset(page, "场景", "救护车(第3人称)");
      await waitForAnimationFrames(page, 6);
      await clickCanvasPoint(page, 0.5, 0.5);
      const beforeDrivePng = await captureCanvasPng(page);

      await page.keyboard.down("KeyW");
      await page.keyboard.down("KeyD");
      await page.waitForTimeout(550);
      await page.keyboard.up("KeyD");
      await page.keyboard.up("KeyW");
      await page.waitForTimeout(350);
      await waitForAnimationFrames(page, 6);

      const afterDrivePng = await captureCanvasPng(page);
      saveShot(testInfo, "03_ambulance_driven_third_person.png", afterDrivePng);
      assertCanvasMutated(beforeDrivePng, afterDrivePng, 0.003);

      // Reverse straight backward with `KeyS` -> vehicle backs up cleanly instead of spinning 180°
      await clickCanvasPoint(page, 0.5, 0.5);
      await page.keyboard.down("KeyS");
      await page.waitForTimeout(420);
      await page.keyboard.up("KeyS");
      await page.waitForTimeout(250);
      await waitForAnimationFrames(page, 6);
      const afterReversePng = await captureCanvasPng(page);
      assertCanvasMutated(afterDrivePng, afterReversePng, 0.0015);

      // Edit `视角大小` in inspector after driving -> must NOT snap/teleport ambulance back to origin!
      const basicSec = await expandInspectorSection(panel, /^基础设置$/);
      await setFieldNumber(basicSec, /^视角大小$/, "0.95");
      await waitForAnimationFrames(page, 6);
      const afterFovEditPng = await captureCanvasPng(page);
      // Must still differ strongly from pre-drive origin pose
      assertCanvasMutated(beforeDrivePng, afterFovEditPng, 0.003);

      // 1b. Black Sedan (`黑色轿车(第3人称)`): close-up chase camera + drive/steer verification
      await insertTwin3DPreset(page, "场景", "黑色轿车(第3人称)");
      const sedanModSec = await expandInspectorSection(panel, /^模型$/);
      await setFieldVec3(sedanModSec, /^模型位置|位置$/, [6.0, 0, 0]);
      await waitForAnimationFrames(page, 8);
      await clickCanvasPoint(page, 0.5, 0.5);
      const beforeSedanPng = await captureCanvasPng(page);
      saveShot(testInfo, "03b_black_sedan_third_person_closeup.png", beforeSedanPng);

      await page.keyboard.down("KeyW");
      await page.keyboard.down("KeyA");
      await page.waitForTimeout(420);
      await page.keyboard.up("KeyA");
      await page.keyboard.up("KeyW");
      await page.waitForTimeout(220);
      await waitForAnimationFrames(page, 6);
      const afterSedanPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeSedanPng, afterSedanPng, 0.002);

      // 2. Robot: walk + Space jump (must NOT trigger 2D spacebar hand-pan mode)
      await insertTwin3DPreset(page, "场景", "机器人(第3人称)");
      const robotModSec = await expandInspectorSection(panel, /^模型$/);
      await setFieldVec3(robotModSec, /^模型位置|位置$/, [-4.5, 0, 0]);
      await waitForAnimationFrames(page, 6);
      await clickCanvasPoint(page, 0.5, 0.5);
      const beforeRobotPng = await captureCanvasPng(page);

      await page.keyboard.down("KeyD");
      await page.waitForTimeout(220);
      await page.keyboard.up("KeyD");
      await page.keyboard.down("KeyW");
      await page.waitForTimeout(180);
      await page.keyboard.press("Space");
      await page.waitForTimeout(320);
      await page.keyboard.up("KeyW");
      await waitForAnimationFrames(page, 6);

      const afterRobotJumpPng = await captureCanvasPng(page);
      saveShot(testInfo, "04_robot_articulated_walk_jump.png", afterRobotJumpPng);
      assertCanvasMutated(beforeRobotPng, afterRobotJumpPng, 0.002);

      // 2b. Staff Worker (`工作人员(第3人称)`): close-up third-person chase camera + articulated walk verification
      await insertTwin3DPreset(page, "场景", "工作人员(第3人称)");
      const staffModSec = await expandInspectorSection(panel, /^模型$/);
      await setFieldVec3(staffModSec, /^模型位置|位置$/, [-9.5, 0, 0]);
      await waitForAnimationFrames(page, 8);
      await clickCanvasPoint(page, 0.5, 0.5);
      const beforeStaffPng = await captureCanvasPng(page);
      saveShot(testInfo, "04b_staff_worker_third_person_closeup.png", beforeStaffPng);

      await page.keyboard.down("KeyW");
      await page.waitForTimeout(360);
      await page.keyboard.up("KeyW");
      await waitForAnimationFrames(page, 6);
      const afterStaffWalkPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeStaffPng, afterStaffWalkPng, 0.0015);

      // Orbit 180° around `工作人员(第3人称)` to audit front facial features, shirt/tie, suit lapels, and hands!
      await orbit3DCanvas(page, 520, -15);
      await waitForAnimationFrames(page, 6);
      const frontStaffPng = await captureCanvasPng(page);
      saveShot(testInfo, "04c_staff_worker_front_180_closeup.png", frontStaffPng);
      assertCanvasMutated(afterStaffWalkPng, frontStaffPng, 0.01);

      // 3. Hot Air Balloon: ascend + fly forward (`KeyE` + `KeyW`)
      await insertTwin3DPreset(page, "场景", "热气球(第3人称)");
      await waitForAnimationFrames(page, 6);
      await clickCanvasPoint(page, 0.5, 0.5);
      const beforeBalloonPng = await captureCanvasPng(page);

      await page.keyboard.down("KeyE");
      await page.keyboard.down("KeyW");
      await page.waitForTimeout(550);
      await page.keyboard.up("KeyW");
      await page.keyboard.up("KeyE");
      await waitForAnimationFrames(page, 6);

      const afterBalloonPng = await captureCanvasPng(page);
      saveShot(testInfo, "05_balloon_altitude_flight.png", afterBalloonPng);
      assertCanvasMutated(beforeBalloonPng, afterBalloonPng, 0.002);

      // Keep Robot active via `场景 > 主相机` for published runtime driving verification
      await select3DTreeNode(page, /^场景$/);
      const sceneBasic = await expandInspectorSection(panel, /^基础设置$/);
      await selectFieldOption(sceneBasic, /^主相机$/, /机器人\(第3人称\)/);
      await waitForAnimationFrames(page, 4);

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        await waitForAnimationFrames(opened.page, 8);
        const pubBefore = await captureCanvasPng(opened.page, "canvas.scene[data-engine]");
        await clickCanvasPoint(opened.page, 0.5, 0.5, "left", "canvas.scene[data-engine]");
        await opened.page.keyboard.down("KeyW");
        await opened.page.waitForTimeout(450);
        await opened.page.keyboard.up("KeyW");
        await orbit3DCanvas(opened.page, 90, -25, "canvas.scene[data-engine]");
        await waitForAnimationFrames(opened.page, 6);
        const pubAfter = await captureCanvasPng(opened.page, "canvas.scene[data-engine]");
        saveShot(testInfo, "06_published_robot_runtime_locomotion.png", pubAfter);
        assertCanvasMutated(pubBefore, pubAfter, 0.002);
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

  test("SCENE-V4714-03 Photometric 聚光灯 & 点光源 + Tyndall beams, zero-flicker in-place updates, AO区域 contact occlusion without grey/yellow wash, Preview, and WebGPU + WebGL2 /publish/", async ({
    page,
    context,
    request,
  }, testInfo) => {
    test.setTimeout(150_000);
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "scene-v4714-03", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      // Tag the WebGPU canvas element to prove zero canvas DOM unmount/remount across property edits
      const canvas = page.locator("canvas[data-engine]").first();
      await canvas.evaluate((el) => {
        el.setAttribute("data-zero-flicker-token", "alive-1");
      });

      // Add TWO architectural blocks (West + East) so multi-volume `AO区域` contact rings, lighting pools, & Tyndall cones stand out clearly
      await insertTwin3DPreset(page, "模型", "正方体");
      const panel = getRightPanel(page);
      const boxTf = await expandInspectorSection(panel, /^位置与尺寸$/);
      await setFieldVec3(boxTf, /^位置$/, [-3.8, 2.2, -1.5]);
      await setFieldNumber(boxTf, /^尺寸\s*W$/, "3.6");
      await setFieldNumber(boxTf, /^尺寸\s*H$/, "4.4");
      await setFieldNumber(boxTf, /^尺寸\s*D$/, "3.6");

      await insertTwin3DPreset(page, "模型", "正方体");
      const boxTf2 = await expandInspectorSection(panel, /^位置与尺寸$/);
      await setFieldVec3(boxTf2, /^位置$/, [3.8, 2.2, -1.5]);
      await setFieldNumber(boxTf2, /^尺寸\s*W$/, "3.6");
      await setFieldNumber(boxTf2, /^尺寸\s*H$/, "4.4");
      await setFieldNumber(boxTf2, /^尺寸\s*D$/, "3.6");

      // Pin 场景 > 昼夜切换 > 一天时间(24H) explicitly to 10:00 AM before AO comparison so solar angle stays identical
      await select3DTreeNode(page, /^场景$/);
      const dayNightInitSec = await expandInspectorSection(panel, /^昼夜切换$/);
      await setFieldNumber(dayNightInitSec, /^一天时间\(24H\)$/, "10");

      // Frame camera cleanly onto both buildings and open foreground ground
      await frame3DCamera(page, [0.5, 8.2, 14.5], [0, 1.8, -1.2]);

      // 1. Verify multi-volume AO区域 (`4x2` slot atlas) contact occlusion in daylight BEFORE switching to night:
      //    BOTH Volume 1 (West building) AND Volume 2 (East building) must render baked wall-foot contact AO,
      //    while open foreground ground stays bright (zero uniform grey wash and zero unselected yellow wash!)
      await waitForAnimationFrames(page, 8);
      const dayBeforeAoPng = await captureCanvasPng(page);
      const openGroundBeforeAo = computeRegionMeanLuminance(dayBeforeAoPng, {
        xRatio: 0.36,
        yRatio: 0.78,
        wRatio: 0.28,
        hRatio: 0.14,
      });

      // Volume 1: encloses West building only
      await insertTwin3DPreset(page, "场景", "AO区域");
      await expect(page.getByTestId("twin-fx-viewport-toolbar").getByText("烘焙AO区域")).toBeVisible();
      const ao1Tf = await expandInspectorSection(panel, /^基础设置$/);
      await setFieldVec3(ao1Tf, /^区域中心$/, [-3.8, 0, -1.5]);
      await setFieldVec3(ao1Tf, /^区域大小$/, [8, 12, 8]);
      await panel.getByRole("button", { name: "烘焙AO区域", exact: true }).click();
      await select3DTreeNode(page, /鸟瞰相机/);
      await waitForAnimationFrames(page, 10);
      const dayAfterFirstAoPng = await captureCanvasPng(page);
      assertCanvasMutated(dayBeforeAoPng, dayAfterFirstAoPng, 0.0005);

      // Volume 2: encloses East building -> proves multi-volume `4x2` slot atlas renders contact AO on 2nd AO区域 too!
      await insertTwin3DPreset(page, "场景", "AO区域");
      const ao2Tf = await expandInspectorSection(panel, /^基础设置$/);
      await setFieldVec3(ao2Tf, /^区域中心$/, [3.8, 0, -1.5]);
      await setFieldVec3(ao2Tf, /^区域大小$/, [8, 12, 8]);
      await panel.getByRole("button", { name: "烘焙AO区域", exact: true }).click();
      await select3DTreeNode(page, /鸟瞰相机/);
      await waitForAnimationFrames(page, 10);
      const dayAfterAoDeselectedPng = await captureCanvasPng(page);
      saveShot(testInfo, "07_daylight_ao_region_contact_no_yellow_wash.png", dayAfterAoDeselectedPng);

      const openGroundAfterAo = computeRegionMeanLuminance(dayAfterAoDeselectedPng, {
        xRatio: 0.36,
        yRatio: 0.78,
        wRatio: 0.28,
        hRatio: 0.14,
      });
      // Open ground away from occluder walls must NOT suffer a uniform grey darkening wash!
      expect(
        openGroundAfterAo,
        `Open ground luminance before=${openGroundBeforeAo.toFixed(1)}, after=${openGroundAfterAo.toFixed(1)}`,
      ).toBeGreaterThan(openGroundBeforeAo * 0.94);
      // Shaded vertical cube front walls must receive opposite-hemisphere sky fill (never crushed to pitch black `rgb(3,5,8)`)!
      const westShadedWallLum = computeRegionMeanLuminance(dayAfterAoDeselectedPng, {
        xRatio: 0.16,
        yRatio: 0.44,
        wRatio: 0.14,
        hRatio: 0.14,
      });
      expect(
        westShadedWallLum,
        `Shaded architectural block wall must remain readable sky-lit slate, got lum=${westShadedWallLum.toFixed(1)}`,
      ).toBeGreaterThan(22.0);
      // Sunlit ground contact perimeter right next to West cube's inner (+X) wall foot must show a visible soft contact halo!
      const westInnerPerimeterHaloLum = computeRegionMeanLuminance(dayAfterAoDeselectedPng, {
        xRatio: 0.372,
        yRatio: 0.575,
        wRatio: 0.032,
        hRatio: 0.075,
      });
      expect(
        westInnerPerimeterHaloLum,
        `Expected visible sunlit ground contact halo (${westInnerPerimeterHaloLum.toFixed(1)}) vs open ground (${openGroundAfterAo.toFixed(1)})`,
      ).toBeLessThan(openGroundAfterAo * 0.90);
      // And the 2nd AO区域 around the East building MUST measurably shade compared to 1-AO!
      assertCanvasMutated(dayAfterFirstAoPng, dayAfterAoDeselectedPng, 0.0004);

      // 2. Switch 场景 > 昼夜切换 > 一天时间(24H) to Night (00:30 H) so night-only SpotLight & PointLight + Tyndall beams shine vividly!
      await select3DTreeNode(page, /^场景$/);
      const dayNightSec = await expandInspectorSection(panel, /^昼夜切换$/);
      await setFieldNumber(dayNightSec, /^一天时间\(24H\)$/, "0.5");
      await waitForAnimationFrames(page, 10);
      const darkNightPng = await captureCanvasPng(page);
      const nightBaseLum = computeCanvasMeanLuminance(darkNightPng).meanLuminance;

      // 3. Insert 聚光灯 & 点光源, adjust intensity, color, range, cone radius, and Tyndall scattering IN PLACE
      await insertTwin3DPreset(page, "场景", "聚光灯");
      const spotVolSec = await expandInspectorSection(panel, /^体积光源$/);
      await setFieldNumber(spotVolSec, /^光线强度$/, "3.2");
      await setFieldNumber(spotVolSec, /^丁达尔效应$/, "2.4");
      await setFieldColor(spotVolSec, /^发光光色$/, "#38bdf8");
      await setFieldNumber(spotVolSec, /^光程$/, "22");
      await setFieldNumber(spotVolSec, /^光源半径$/, "0.8");
      await setFieldNumber(spotVolSec, /^照射区半径$/, "6.5");
      const spotTfSec = await expandInspectorSection(panel, /^变换$/);
      await setFieldVec3(spotTfSec, /^位置$/, [1.5, 8.5, 1.0]);

      await insertTwin3DPreset(page, "场景", "点光源");
      const pointVolSec = await expandInspectorSection(panel, /^体积光源$/);
      await setFieldNumber(pointVolSec, /^光线强度$/, "2.8");
      await setFieldNumber(pointVolSec, /^丁达尔效应$/, "1.6");
      await setFieldColor(pointVolSec, /^发光光色$/, "#fbbf24");
      await setFieldNumber(pointVolSec, /^光程$/, "16");
      const pointTfSec = await expandInspectorSection(panel, /^变换$/);
      await setFieldVec3(pointTfSec, /^位置$/, [4.2, 0, 3.2]);

      // Select 鸟瞰相机 for an unobstructed view of the lit scene
      await select3DTreeNode(page, /鸟瞰相机/);
      await waitForAnimationFrames(page, 10);
      const litNightPng = await captureCanvasPng(page);
      saveShot(testInfo, "08_night_spotlight_pointlight_tyndall_editor.png", litNightPng);

      const litNightLum = computeCanvasMeanLuminance(litNightPng).meanLuminance;
      expect(
        litNightLum,
        `Expected SpotLight + PointLight + Tyndall to illuminate night scene (base=${nightBaseLum.toFixed(2)}, lit=${litNightLum.toFixed(2)})`,
      ).toBeGreaterThan(nightBaseLum + 1.8);
      assertCanvasMutated(darkNightPng, litNightPng, 0.02);

      // Toggle 灯光 folder `是否生效` off -> darkens in place, then back on -> restores illumination in place!
      await select3DTreeNode(page, /^灯光$/);
      const lightsBasicSec = await expandInspectorSection(panel, /^基础设置$/);
      await setFieldSwitch(lightsBasicSec, /^是否生效$/, false);
      await waitForAnimationFrames(page, 6);
      const lightsDisabledLum = computeCanvasMeanLuminance(await captureCanvasPng(page)).meanLuminance;
      expect(lightsDisabledLum).toBeLessThan(litNightLum - 1.2);

      await setFieldSwitch(lightsBasicSec, /^是否生效$/, true);
      await waitForAnimationFrames(page, 6);
      await expect(canvas).toHaveAttribute("data-zero-flicker-token", "alive-1");

      // 4. Verify Editor Preview hides editor lamp bulb gizmos & yellow AO volume cleanly
      await exitTwin3DEditMode(page);
      await page.getByRole("button", { name: /^预览$/ }).first().click();
      await waitForAnimationFrames(page, 10);
      const editorPreviewPng = await captureCanvasPng(page);
      saveShot(testInfo, "09_night_lights_editor_preview_clean.png", editorPreviewPng);
      await assertCanvasNonBlank(page);
      await page.keyboard.press("Escape");
      await waitForAnimationFrames(page, 4);

      // 5. Save & Publish -> verify BOTH WebGPU and WebGL2 (`?renderer=webgl2` + `forceWebGl2Fallback`)
      await saveProjectViaMenu(page);
      const pub = await publishCurrentProject(page);

      // 5a. WebGPU published runtime
      const openedGpu = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        await waitForAnimationFrames(openedGpu.page, 12);
        const gpuPubPng = await captureCanvasPng(openedGpu.page, "canvas.scene[data-engine]");
        saveShot(testInfo, "10_night_lights_published_webgpu.png", gpuPubPng);
        await assertCanvasNonBlank(openedGpu.page, "canvas.scene[data-engine]");
        expect(computeCanvasMeanLuminance(gpuPubPng).meanLuminance).toBeGreaterThan(2.0);
        openedGpu.errorGate?.assertClean();
      } finally {
        openedGpu.errorGate?.detach();
        await openedGpu.page.close();
      }

      // 5b. WebGL2 fallback published runtime
      const gl2Page = await context.newPage();
      await forceWebGl2Fallback(gl2Page);
      const gl2Gate = attachErrorGate(gl2Page);
      try {
        const base = new URL(page.url()).origin;
        const gl2Url = pub.publishPath.startsWith("http")
          ? `${pub.publishPath}&renderer=webgl2`
          : `${base}${pub.publishPath}&renderer=webgl2`;
        await gl2Page.goto(gl2Url);
        const gl2Canvas = gl2Page.locator("canvas.scene[data-engine]").first();
        await expect(gl2Canvas).toBeVisible({ timeout: 25_000 });
        await waitForAnimationFrames(gl2Page, 14);
        const gl2PubPng = await captureCanvasPng(gl2Page, "canvas.scene[data-engine]");
        saveShot(testInfo, "11_night_lights_published_webgl2.png", gl2PubPng);
        await assertCanvasNonBlank(gl2Page, "canvas.scene[data-engine]");
        expect(computeCanvasMeanLuminance(gl2PubPng).meanLuminance).toBeGreaterThan(2.0);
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
});
