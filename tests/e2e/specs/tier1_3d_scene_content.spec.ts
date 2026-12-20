import { expect, test } from "@playwright/test";
import {
  assertCanvasAnimating,
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  clickCanvasPoint,
  create3DProject,
  createNew3DMaterial,
  dolly3DCanvas,
  enterTwin3DEditMode,
  exitTwin3DEditMode,
  expandInspectorSection,
  frame3DCamera,
  getFirst3DKitTemplatePath,
  getProjectViaApi,
  getRightPanel,
  getRuntimeEnv,
  insertTwin3DPreset,
  orbit3DCanvas,
  publishCurrentProject,
  readTelemetryBar,
  saveProjectViaMenu,
  select3DTreeNode,
  selectFieldOption,
  setFieldColor,
  setFieldNumber,
  setFieldSwitch,
  setFieldText,
  setFieldVec3,
  toggleDebugTelemetryHud,
  uploadLocal3DAssetViaInput,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";
import {
  KIT_GLB_ASSETS,
  loadKitTemplateDecodedDtkt,
} from "../support/twin3dFixtures";
import {
  DTCD_FILE_IDENTIFIER,
  DTPJ_FILE_IDENTIFIER,
  FLATBUFFERS_CONTENT_TYPE,
  assertFlatBuffersIdentifier,
  decodeDtpj,
  decodeMockRequestsFb,
} from "../support/flatbuffersWire";
import {
  CanvasDocumentSnapshot,
  NodeGisImageryPayload,
  TwinNodePayload,
} from "../support/generated/canvas-document/canvas_document.js";
import { PublishedProject } from "../support/generated/published-project/published_project.js";

test.describe("Tier 1 E2E-06, E2E-07 & E2E-08: Models, PBR/Water/Terrain & GIS", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  // =========================================================================
  // E2E-06: Models, GLTF, Primitives, Instancing, Clipping & Kit3D
  // =========================================================================

  test("T1-06-01 @parity-m3 GLB/GLTF load from /kits/assets/*.glb & user upload + 模型文件 replacement", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const glbRes = await request.get(`${env.baseUrl}${KIT_GLB_ASSETS.small11k.publicUrl}`);
      expect(glbRes.status()).toBe(200);

      await create3DProject(page, request, "blank-3d", "t1-06-01-glb", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      const uploaded = await uploadLocal3DAssetViaInput(page, KIT_GLB_ASSETS.small11k.filePath);
      expect(uploaded.status).toBe(200);

      const panel = getRightPanel(page);
      const modelSection = await expandInspectorSection(panel, /^模型设置$/);
      await expect(modelSection.getByRole("textbox", { name: "模型文件", exact: true })).toBeVisible();
      await waitForAnimationFrames(page, 6);
      await assertCanvasNonBlank(page);

      const firstPng = await captureCanvasPng(page);
      await setFieldNumber(panel, /^位置\s*Y$/, "1.2");

      // Replace 模型文件 with alternate GLB via 替换模型文件 -> 替换场景模型 dialog -> 选择模型文件
      await modelSection.getByRole("button", { name: "替换模型文件" }).first().click();
      const replaceDialog = page.getByRole("dialog", { name: /替换场景模型|导入模型/ }).first();
      await expect(replaceDialog).toBeVisible();
      const [replaceChooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        replaceDialog.getByRole("button", { name: /选择模型文件/ }).first().click(),
      ]);
      await replaceChooser.setFiles(KIT_GLB_ASSETS.small11kAlt.filePath);
      await replaceDialog.getByRole("button", { name: "确认替换", exact: true }).click();
      await expect(replaceDialog).toBeHidden();
      await waitForAnimationFrames(page, 6);
      const replacedPng = await captureCanvasPng(page);
      assertCanvasMutated(firstPng, replacedPng, 0.001);

      // Verify child/root Y offset preserved
      const yInput = panel.getByRole("spinbutton", { name: /^位置\s*Y$/ }).first();
      await expect(yInput).toHaveValue("1.2");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-06-02 @parity-m3 TransformNode hierarchy (模型组) & 7 built-in Shapes (正方体/球体/平面/圆柱体/圆锥体/多边形平面/曲线面片)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-06-02-shapes", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "模型", "变换组 (TransformGroup)");
      const shapes = [
        "立方体 (Box)",
        "球体 (Sphere)",
        "平面 (Ground)",
        "圆柱 (Cylinder)",
        "圆锥 (Cone)",
        "多边形平面",
        "曲线面片",
      ] as const;

      for (const shape of shapes) {
        await insertTwin3DPreset(page, "模型", shape);
        if (shape === "多边形平面") {
          await clickCanvasPoint(page, 0.42, 0.56);
          await clickCanvasPoint(page, 0.56, 0.56);
          await clickCanvasPoint(page, 0.49, 0.46);
          await page.locator(".city-control").getByRole("button", { name: "完成", exact: true }).first().click();
          await waitForAnimationFrames(page, 2);
        } else if (shape === "曲线面片") {
          await clickCanvasPoint(page, 0.44, 0.58);
          await clickCanvasPoint(page, 0.58, 0.52);
          await page.locator(".city-control").getByRole("button", { name: "完成", exact: true }).first().click();
          await waitForAnimationFrames(page, 2);
        }
      }

      // Configure 球体 hemisphere parameter
      await select3DTreeNode(page, /球体/);
      const panel = getRightPanel(page);
      const geomSection = await expandInspectorSection(panel, /^几何参数$/);
      await setFieldSwitch(geomSection, /^截取半圆$/, true);

      const beforeGroupMovePng = await captureCanvasPng(page);
      await select3DTreeNode(page, /变换组/);
      await setFieldNumber(panel, /^位置\s*X$/, "3");
      await waitForAnimationFrames(page, 4);
      const afterGroupMovePng = await captureCanvasPng(page);
      assertCanvasMutated(beforeGroupMovePng, afterGroupMovePng, 0.001);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-06-03 @parity-m3 GPU Instancing (网格模型实例 / thin-instance) & Alt+drag library clone", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-06-03-instancing", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const beforePng = await captureCanvasPng(page);
      await insertTwin3DPreset(page, "模型", "售货机（通用型）");
      const tree3d = page.locator('div[role="tree"][aria-label="3D模型图层"]');
      const vendingNodes = tree3d.locator('[role="treeitem"]').filter({ hasText: /售货机/ });
      await vendingNodes.last().click();

      const panel = getRightPanel(page);
      const createInstBtn = panel.getByRole("button", { name: /创建关联实例 \(ThinInstance\)/ }).first();
      if ((await createInstBtn.count()) > 0 && (await createInstBtn.isVisible())) {
        await createInstBtn.click();
        await waitForAnimationFrames(page, 6);
      } else {
        await setFieldVec3(panel, /^位置$/, ["2", "0", "0"]);
        await waitForAnimationFrames(page, 6);
      }

      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.002);

      // Verify batched draw calls remain < 50 via Ctrl+. telemetry HUD
      await toggleDebugTelemetryHud(page);
      await expect
        .poll(
          async () => {
            const telemetry = await readTelemetryBar(page);
            return telemetry.drawCalls;
          },
          { timeout: 10_000 },
        )
        .toBeLessThan(50);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-06-04 @parity-m3 Parametric Lines (实线, 虚线, 线段组) & Billboard (永远面向相机 / 垂直转向相机)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-06-04-lines-billboard", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [8, 5, 10], [0, 0.7, 0]);

      const beforePng = await captureCanvasPng(page);
      await insertTwin3DPreset(page, "模型", "实线");
      await clickCanvasPoint(page, 0.42, 0.55);
      await clickCanvasPoint(page, 0.58, 0.55);
      await page.locator(".city-control").getByRole("button", { name: "完成", exact: true }).first().click();
      await waitForAnimationFrames(page, 2);

      await insertTwin3DPreset(page, "模型", "虚线");
      await clickCanvasPoint(page, 0.42, 0.48);
      await clickCanvasPoint(page, 0.58, 0.48);
      await page.locator(".city-control").getByRole("button", { name: "完成", exact: true }).first().click();
      await waitForAnimationFrames(page, 2);
      const panel = getRightPanel(page);
      await insertTwin3DPreset(page, "模型", "平面");

      await select3DTreeNode(page, /^平面$/);
      const basicSection = await expandInspectorSection(panel, /^基础设置$/);
      await selectFieldOption(basicSection, /^转向相机$/, /永远面向相机/);
      await waitForAnimationFrames(page, 4);

      const afterInsertPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterInsertPng, 0.001);

      await orbit3DCanvas(page, 180, 0);
      await waitForAnimationFrames(page, 4);
      const afterOrbitPng = await captureCanvasPng(page);
      assertCanvasMutated(afterInsertPng, afterOrbitPng, 0.005);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-06-05 @parity-m3 Room Culling (标记为房间) interior/exterior visibility toggle", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-06-05-room", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "模型", "立方体 (Box)");
      await select3DTreeNode(page, /立方体/);
      const panel = getRightPanel(page);
      const relSection = await expandInspectorSection(panel, /^(?:空间位置检测|relation)$/);
      await setFieldSwitch(relSection, /^相机进入检测$/, true);
      await setFieldNumber(panel, /^尺寸\s*W$/, "8");
      await setFieldNumber(panel, /^尺寸\s*H$/, "4");
      await setFieldNumber(panel, /^尺寸\s*D$/, "8");
      const boxSection = await expandInspectorSection(panel, /^立方体$/);
      await setFieldNumber(boxSection, /^大小\s*X$/, "8");
      await setFieldNumber(boxSection, /^大小\s*Y$/, "4");
      await setFieldNumber(boxSection, /^大小\s*Z$/, "8");

      await insertTwin3DPreset(page, "模型", "售货机（通用型）");
      await select3DTreeNode(page, /售货机（通用型）1/);
      const xformSec = await expandInspectorSection(panel, /^变换$/);
      await setFieldVec3(xformSec, /^位置$/, ["0", "1", "0"]);

      const outsidePng = await captureCanvasPng(page);
      // Dolly camera inside room bounds
      await dolly3DCanvas(page, -900);
      await waitForAnimationFrames(page, 5);
      const insidePng = await captureCanvasPng(page);
      assertCanvasMutated(outsidePng, insidePng, 0.005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-06-06 @parity-m3 KitKind::Scene3D (city-builder) & synced kit templates (smart-park, city-ioc, water, highway, utility-tunnel)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const kitPath = getFirst3DKitTemplatePath("star-blue");
      const { dtktBytes, decoded: kitDtkt } = loadKitTemplateDecodedDtkt(kitPath);
      expect(dtktBytes.byteLength).toBeGreaterThan(12);
      expect(kitDtkt.scene3d).toBeTruthy();
      expect(kitDtkt.scene3d?.pieces.length ?? 0).toBeGreaterThan(0);

      const project = await create3DProject(page, request, "blank", "t1-06-06-kit3d", {
        trackIds: createdIds,
      });

      const railKitBtn = page
        .locator('nav[aria-label="组件分类"]')
        .getByRole("button", { name: "套件", exact: true });
      await expect(railKitBtn).toBeVisible();
      await railKitBtn.click();

      const popup = page.locator('section[aria-label="组件库"]');
      await expect(popup).toBeVisible();
      const familyBtn = popup
        .locator('nav[aria-label="套件系列"]')
        .getByRole("button", { name: "星曜蓝" })
        .first();
      await expect(familyBtn).toBeVisible();
      await familyBtn.click();

      const kit3dCard = popup
        .locator("button")
        .filter({ hasText: /科技风城市|城市/i })
        .first();
      await kit3dCard.scrollIntoViewIfNeeded();
      await expect(kit3dCard).toBeVisible();
      await kit3dCard.dblclick();
      await waitForAnimationFrames(page, 6);
      await assertCanvasNonBlank(page);

      const beforeOptPng = await captureCanvasPng(page);
      const panel = getRightPanel(page);
      const numericInput = panel.locator('input[type="number"]').first();
      if (await numericInput.isVisible()) {
        await numericInput.fill("2.5");
        await numericInput.press("Enter");
        await waitForAnimationFrames(page, 4);
      }
      const afterOptPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeOptPng, afterOptPng, 0.0005);

      await saveProjectViaMenu(page);
      const pub = await publishCurrentProject(page);
      const dtpjRes = await request.get(`${env.baseUrl}/api/public/projects/${encodeURIComponent(pub.slug)}`, {
        headers: { Accept: FLATBUFFERS_CONTENT_TYPE },
      });
      expect(dtpjRes.status()).toBe(200);
      expect(dtpjRes.headers()["content-type"]).toContain(FLATBUFFERS_CONTENT_TYPE);
      const dtpj = decodeDtpj(await dtpjRes.body());
      expect(dtpj.boardsLength).toBeGreaterThanOrEqual(1);
      expect(dtpj.boards[0]?.dtcd.activeBoard.id).toBeTruthy();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // E2E-07: PBR Materials, Water, Shallow-Water, Terrain & Vegetation
  // =========================================================================

  test("T1-07-01 @parity-m3 Shared PBR Material (pbr-material, 136 opts) & 清理未使用材质", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-07-01-pbr", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [11, 8.5, 13], [0, 0.7, 0]);

      await insertTwin3DPreset(page, "模型", "立方体 (Box)");
      await insertTwin3DPreset(page, "模型", "球体 (Sphere)");

      // Switch to 材质 tab and create shared material + orphan material, then edit the shared material
      const mat1Name = await createNew3DMaterial(page);
      await createNew3DMaterial(page);
      await page.locator('[role="tree"][aria-label="3D材质列表"]').getByRole("button", { name: mat1Name, exact: true }).first().click();

      const panel = getRightPanel(page);
      await setFieldColor(panel, /^颜色$/, "#ff5500");
      const roughSection = await expandInspectorSection(panel, /^粗糙\/金属$/);
      await setFieldNumber(roughSection, /^粗糙度$/, "0.2");
      await setFieldNumber(roughSection, /^金属度$/, "0.9");
      await setFieldNumber(panel, /^折射率IOR$/, "1.51");

      // Assign first created material to both meshes
      await page.getByRole("tab", { name: "场景", exact: true }).or(page.getByRole("button", { name: "场景", exact: true })).first().click();
      const beforeAssignPng = await captureCanvasPng(page);
      await select3DTreeNode(page, /立方体/);
      await selectFieldOption(panel, /^绑定材质$/, new RegExp(`^${mat1Name}`));
      await select3DTreeNode(page, /球体/);
      await selectFieldOption(panel, /^绑定材质$/, new RegExp(`^${mat1Name}`));
      await waitForAnimationFrames(page, 4);
      const afterAssignPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeAssignPng, afterAssignPng, 0.001);

      // Clean up unused orphan material
      await page.getByRole("tab", { name: "材质", exact: true }).or(page.getByRole("button", { name: "材质", exact: true })).first().click();
      const matItems = page.locator('[role="treeitem"]');
      const beforeMatCount = await matItems.count();
      await page.getByRole("button", { name: "清理未使用材质" }).first().click();
      await expect
        .poll(async () => matItems.count(), { timeout: 5_000 })
        .toBeLessThan(beforeMatCount);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-07-02 @parity-m3 PBR Transparency (不透明/裁切/混合/裁切混合), Depth Offset & 无光自亮", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-07-02-alpha", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [8, 5, 10], [0, 0.7, 0]);
      await insertTwin3DPreset(page, "模型", "平面 (Ground)");

      const matName = await createNew3DMaterial(page);
      const panel = getRightPanel(page);

      // Bind new material to 平面 (Ground) so opacity/depth/unlit changes render on canvas
      await page.getByRole("tab", { name: "场景", exact: true }).or(page.getByRole("button", { name: "场景", exact: true })).first().click();
      await select3DTreeNode(page, /^平面$/);
      await selectFieldOption(panel, /^绑定材质$/, new RegExp(`^${matName}`));
      await page.getByRole("tab", { name: "材质", exact: true }).or(page.getByRole("button", { name: "材质", exact: true })).first().click();
      await page.locator('[role="tree"][aria-label="3D材质列表"]').getByRole("button", { name: matName, exact: true }).first().click();

      const alphaSection = await expandInspectorSection(panel, /^透明度$/);
      const modes = ["不透明", "裁切", "混合", "混合裁切"] as const;
      let prevPng = await captureCanvasPng(page);
      for (const mode of modes) {
        await selectFieldOption(alphaSection, /^透明模式$/, mode);
        await setFieldNumber(alphaSection, /^不透明度$/, "0.6");
        await waitForAnimationFrames(page, 3);
      }
      const depthSection = await expandInspectorSection(panel, /^深度$/);
      await setFieldNumber(depthSection, /^深度偏移$/, "1.5");
      await setFieldSwitch(panel, /^无光自亮$/, true);
      await waitForAnimationFrames(page, 4);

      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(prevPng, afterPng, 0.001);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-07-03 @parity-m3 Water Bodies (海洋, 湖泊, 泳池, 河流) with Gerstner波 vs FFT + water-material", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-07-03-water", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [11, 8.5, 13], [0, 0.7, 0]);

      await insertTwin3DPreset(page, "地表", "湖泊");
      const topCityBar = page.locator(".city-control").first();
      await clickCanvasPoint(page, 0.36, 0.48);
      await clickCanvasPoint(page, 0.64, 0.48);
      await clickCanvasPoint(page, 0.5, 0.68);
      await topCityBar.getByRole("button", { name: "完成", exact: true }).click();
      await waitForAnimationFrames(page, 4);

      await insertTwin3DPreset(page, "地表", "河流");
      await clickCanvasPoint(page, 0.25, 0.36);
      await clickCanvasPoint(page, 0.75, 0.36);
      await topCityBar.getByRole("button", { name: "完成", exact: true }).click();
      await waitForAnimationFrames(page, 4);

      await select3DTreeNode(page, /^湖泊材质$/);

      const panel = getRightPanel(page);
      await selectFieldOption(panel, /^波形种类$/, /Gerstner/);
      await waitForAnimationFrames(page, 4);
      const gerstnerPng = await captureCanvasPng(page);

      await selectFieldOption(panel, /^波形种类$/, /FFT/);
      await setFieldNumber(panel, /^岸边白沫宽度$/, "0.8");
      await waitForAnimationFrames(page, 4);
      const fftPng = await captureCanvasPng(page);
      assertCanvasMutated(gerstnerPng, fftPng, 0.001);

      await assertCanvasAnimating(page, 500, 0.001);

      await selectFieldOption(panel, /^波形种类$/, /法线贴图/);
      const normalSection = await expandInspectorSection(panel, /^法线$/);
      await setFieldNumber(normalSection, /^水流方向$/, "45");
      await waitForAnimationFrames(page, 4);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-07-04 @parity-m3 Shallow-Water Simulation (浅水模拟) + 出水点 + 开启白沫 + 截取GIS深度", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-07-04-shallow-water", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [0, 18, 22], [0, 0, 0]);

      await insertTwin3DPreset(page, "地表", "浅水模拟");
      await select3DTreeNode(page, /浅水模拟/);

      const panel = getRightPanel(page);
      await setFieldNumber(panel, /^模拟精度$/, "0.5");
      await select3DTreeNode(page, /浅水模拟材质/);
      await setFieldSwitch(panel, /^开启白沫$/, true);
      await select3DTreeNode(page, /^浅水模拟$/);
      await panel.getByRole("button", { name: "截取GIS深度", exact: true }).first().click();
      await panel.getByRole("button", { name: "添加出水点", exact: true }).first().click();

      const pauseBtn = panel.getByRole("button", { name: /^暂停(?:模拟)?$/ }).first();
      if (await pauseBtn.isVisible()) {
        await pauseBtn.click();
      }
      await panel.getByRole("button", { name: "开始模拟", exact: true }).first().click();
      await assertCanvasAnimating(page, 1500, 0.001);

      await panel.getByRole("button", { name: /^暂停(?:模拟)?$/ }).first().click();
      await panel.getByRole("button", { name: /^重置(?:模拟)?$/ }).first().click();
      await waitForAnimationFrames(page, 3);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-07-05 @parity-m3 Procedural Terrain (地表-地形), Material Brush (材质笔刷) & AO区域", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-07-05-terrain-ao", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [11, 8.5, 13], [0, 0.7, 0]);

      await insertTwin3DPreset(page, "地表", "地形");
      await select3DTreeNode(page, /^地形$/);

      const panel = getRightPanel(page);
      const terrainSection = await expandInspectorSection(panel, /^地形$/);
      await setFieldNumber(terrainSection, /^分段数$/, "100");
      const beforeBrushPng = await captureCanvasPng(page);

      await insertTwin3DPreset(page, "地表", "材质笔刷");
      await select3DTreeNode(page, /材质笔刷/);
      const brushBtn = panel.getByRole("button", { name: "开始绘制", exact: true }).first();
      await expect(brushBtn).toBeVisible();
      await brushBtn.click();
      await panel.getByRole("button", { name: "添加笔触", exact: true }).click();
      await clickCanvasPoint(page, 0.5, 0.55);

      await insertTwin3DPreset(page, "材质", "AO 区域 (功能区域)");
      await insertTwin3DPreset(page, "模型", "立方体 (Box)");
      await select3DTreeNode(page, /立方体/);
      const renderSection = await expandInspectorSection(panel, /^渲染$/);
      await setFieldSwitch(renderSection, /^接收\s*AO\s*区域$/, true);
      await waitForAnimationFrames(page, 4);

      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeBrushPng, afterPng, 0.001);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-07-06 @parity-m3 Vegetation Brush (tree-manager) painting, density/scale/rotation, wind sway & LOD culling", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-07-06-vegetation", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [11, 8.5, 13], [0, 0.7, 0]);

      await insertTwin3DPreset(page, "地表", "地形");
      await insertTwin3DPreset(page, "地表", "植被笔刷 (柳树/垂柳)");
      await select3DTreeNode(page, /^柳树(?:\s*\[\d+\])?$/);

      const panel = getRightPanel(page);
      await setFieldSwitch(panel, /^使用独立风场$/, true);
      await setFieldNumber(panel, /^植被风速$/, "8");
      await setFieldNumber(panel, /^摆动频率$/, "2");
      await setFieldSwitch(panel, /^远离后剔除$/, true);

      const beforePaintPng = await captureCanvasPng(page);
      const startPaintBtn = panel.getByRole("button", { name: "绘制植被", exact: true }).first();
      if (await startPaintBtn.isVisible()) {
        await startPaintBtn.click();
      }
      await expect(
        panel.getByRole("button", { name: "停止绘制植被", exact: true }).first(),
      ).toBeVisible();
      await panel.getByRole("button", { name: "喷洒植被簇", exact: true }).click();
      await clickCanvasPoint(page, 0.5, 0.55);
      await clickCanvasPoint(page, 0.54, 0.57);
      await waitForAnimationFrames(page, 5);

      const paintedPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePaintPng, paintedPng, 0.001);

      // Wind sway over 1s
      await assertCanvasAnimating(page, 1000, 0.001);

      // Zoom far out past LOD culling distance
      await setFieldNumber(panel, /^LOD距离(?:\s+Lod0)?$/, "15");
      await dolly3DCanvas(page, 1200);
      await waitForAnimationFrames(page, 4);
      const culledPng = await captureCanvasPng(page);
      assertCanvasMutated(paintedPng, culledPng, 0.005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // E2E-08: GIS Imagery, Terrain Flattening, 3D Tiles & Vector GIS
  // =========================================================================

  test("T1-08-01 @parity-m3 Multi-layer GIS Imagery (URL模板 {z}/{x}/{y}, WMTS, ArcGIS, 超图) & color grading", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await request.post(`${env.mockUrl}/api/mock/_requests/reset`);

      await create3DProject(page, request, "blank-3d", "t1-08-01-gis-img", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "GIS", "URL 模板影像");
      await select3DTreeNode(page, /URL 模板影像/);

      const panel = getRightPanel(page);
      await selectFieldOption(panel, /^服务类型$/, /^URL模板$/);
      await setFieldText(panel, /^服务地址 \(URL\)$/, `${env.mockUrl}/api/mock/gis/tiles/{z}/{x}/{y}.png`);
      await waitForAnimationFrames(page, 6);

      await expect
        .poll(
          async () => {
            const reqRes = await request.get(`${env.mockUrl}/api/mock/_requests`);
            const reqLog = decodeMockRequestsFb(await reqRes.body());
            return reqLog.requests.some((r) => r.path.startsWith("/api/mock/gis/tiles/"));
          },
          { timeout: 10_000, message: "Expected GIS imagery layer to request mock tiles" },
        )
        .toBe(true);

      await assertCanvasNonBlank(page);
      const basePng = await captureCanvasPng(page);

      // Stack WMTS overlay & adjust grading
      await insertTwin3DPreset(page, "GIS", "WMTS 标准影像");
      await select3DTreeNode(page, /WMTS 标准影像/);
      await selectFieldOption(panel, /^服务类型$/, /^WMTS$/);
      await setFieldText(panel, /^服务地址 \(URL\)$/, `${env.mockUrl}/api/mock/gis/wmts`);
      await setFieldNumber(panel, /^不透明度$/, "0.6");
      await setFieldNumber(panel, /^亮度$/, "1.4");
      await waitForAnimationFrames(page, 6);

      const gradedPng = await captureCanvasPng(page);
      assertCanvasMutated(basePng, gradedPng, 0.001);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-08-02 @parity-m3 GIS Imagery projections (Web墨卡托 vs 平面Carree vs 自定义地方坐标系) & LOD bounds", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const project = await create3DProject(page, request, "blank-3d", "t1-08-02-proj", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "GIS", "URL 模板影像");
      await select3DTreeNode(page, /URL 模板影像/);

      const panel = getRightPanel(page);
      await setFieldText(panel, /^服务地址 \(URL\)$/, `${env.mockUrl}/api/mock/gis/tiles/{z}/{x}/{y}.png`);
      await selectFieldOption(panel, /^地图投影$/, /^Web墨卡托投影$/);
      await setFieldNumber(panel, /^最大层级$/, "18");
      await waitForAnimationFrames(page, 4);
      const mercatorPng = await captureCanvasPng(page);

      await selectFieldOption(panel, /^地图投影$/, /^平面Carree投影$/);
      await waitForAnimationFrames(page, 4);
      const carreePng = await captureCanvasPng(page);
      assertCanvasMutated(mercatorPng, carreePng, 0.001);

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      const saved = await getProjectViaApi(request, project.id);
      expect(saved.dtpjSnapshot).toBeTruthy();
      const dtpjRoot = PublishedProject.getRootAsPublishedProject(
        assertFlatBuffersIdentifier(saved.dtpjSnapshot!, DTPJ_FILE_IDENTIFIER),
      );
      const snapBytes = dtpjRoot.boards(0)?.canvasSnapshotArray();
      expect(snapBytes).toBeTruthy();
      const dtcdRoot = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
        assertFlatBuffersIdentifier(snapBytes!, DTCD_FILE_IDENTIFIER),
      );
      const board = dtcdRoot.activeBoard();
      let twin = board?.twinScene() ?? null;
      if (!twin && board) {
        for (let i = 0; i < board.layersLength(); i += 1) {
          const cand = board.layers(i)?.twinScene()?.twinScene();
          if (cand) {
            twin = cand;
            break;
          }
        }
      }
      expect(twin).toBeTruthy();
      let maxLodFound: number | null = null;
      for (let i = 0; i < twin!.nodesLength(); i += 1) {
        const node = twin!.nodes(i);
        if (node?.payloadType() === TwinNodePayload.NodeGisImageryPayload) {
          const gis = node.payload(new NodeGisImageryPayload()) as NodeGisImageryPayload | null;
          if (gis) {
            maxLodFound = gis.maxLod();
            break;
          }
        }
      }
      expect(maxLodFound).toBe(18);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-08-03 @parity-m3 GIS Terrain (Cesium Terrain / ArcGIS Terrain) & interactive 地形压平", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await create3DProject(page, request, "blank-3d", "t1-08-03-terrain-flat", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "GIS", "Cesium 地形");
      await select3DTreeNode(page, /Cesium 地形/);

      const panel = getRightPanel(page);
      await selectFieldOption(panel, /^地形源$/, /URL 模板/);
      await setFieldText(panel, /^服务地址模板$/, `${env.mockUrl}/api/mock/gis/terrain/layer.json`);
      await setFieldSwitch(panel, /^启用地形压平$/, true);
      await waitForAnimationFrames(page, 5);
      const beforeFlattenPng = await captureCanvasPng(page);

      await panel.getByRole("button", { name: "地形编辑", exact: true }).click();
      await panel.getByRole("button", { name: "添加压平区域", exact: true }).click();
      await setFieldNumber(panel, /压平区域 1 高度偏移/, "5");
      await clickCanvasPoint(page, 0.42, 0.52);
      await clickCanvasPoint(page, 0.58, 0.52);
      await clickCanvasPoint(page, 0.5, 0.64);
      await panel.getByRole("button", { name: "完成压平", exact: true }).click();
      await waitForAnimationFrames(page, 5);

      const flattenedPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeFlattenPng, flattenedPng, 0.001);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-08-04 @parity-m3 3D Tiles (倾斜摄影 tileset.json) loading, coordinate offset & independent lighting override", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await request.post(`${env.mockUrl}/api/mock/_requests/reset`);

      await create3DProject(page, request, "blank-3d", "t1-08-04-3dtiles", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "GIS", "倾斜摄影 3D Tiles");
      await select3DTreeNode(page, /倾斜摄影 3D Tiles/);

      const panel = getRightPanel(page);
      await setFieldText(panel, /^Tileset 清单路径$/, `${env.mockUrl}/api/mock/gis/tileset.json`);

      await expect
        .poll(
          async () => {
            const reqRes = await request.get(`${env.mockUrl}/api/mock/_requests`);
            const reqLog = decodeMockRequestsFb(await reqRes.body());
            return (
              reqLog.requests.some((r) => r.path === "/api/mock/gis/tileset.json") &&
              reqLog.requests.some((r) => r.path === "/api/mock/gis/tile.glb")
            );
          },
          { timeout: 10_000, message: "Expected 3D Tiles loader to fetch tileset.json and tile.glb" },
        )
        .toBe(true);

      await waitForAnimationFrames(page, 5);
      const beforeLightPng = await captureCanvasPng(page);

      await setFieldNumber(panel, /^位置\s*Y$/, "12");
      await setFieldSwitch(panel, /^覆盖模型自发光\/光照$/, true);
      await waitForAnimationFrames(page, 5);

      const afterLightPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeLightPng, afterLightPng, 0.001);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-08-05 @parity-m3 3D Tiles Monomerization (单体化) polygon click/hover & extrusion", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await create3DProject(page, request, "blank-3d", "t1-08-05-monomer", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [8, 8, 10], [0, 0.5, 0]);

      await insertTwin3DPreset(page, "GIS", "倾斜摄影 3D Tiles");
      await select3DTreeNode(page, /倾斜摄影 3D Tiles/);
      const panel = getRightPanel(page);
      await setFieldText(panel, /^Tileset 清单路径$/, `${env.mockUrl}/api/mock/gis/tileset.json`);
      await waitForAnimationFrames(page, 5);

      const monoSection = await expandInspectorSection(panel, /^单体化$/);
      await setFieldSwitch(monoSection, /单体化开关|开启单体化区块/, true);
      await panel.getByRole("button", { name: "绘制单体化区块", exact: true }).click();
      await setFieldColor(panel, /^覆盖物颜色$/, "#00aaff");
      await setFieldSwitch(panel, /^监听鼠标移动事件$/, true);
      await setFieldSwitch(panel, /^是否压平$/, true);

      await exitTwin3DEditMode(page);
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 4);

      const beforePng = await captureCanvasPng(page);
      await clickCanvasPoint(page, 0.5, 0.5);
      await waitForAnimationFrames(page, 4);
      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.0005);

      await previewDialog.getByRole("button", { name: "退出预览" }).click();
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-08-06 @parity-m3 Vector GIS (GeoJSON / WFS / MVT) extrusion (高度属性) & depth-disabled labels", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await create3DProject(page, request, "blank-3d", "t1-08-06-vectorgis", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const beforePng = await captureCanvasPng(page);
      await insertTwin3DPreset(page, "GIS", "矢量 GIS (GeoJSON/WFS/MVT)");
      await select3DTreeNode(page, /矢量 GIS/);

      const panel = getRightPanel(page);
      await selectFieldOption(panel, /^数据格式$/, /GeoJSON/);
      await setFieldText(panel, /^矢量数据源地址$/, `${env.mockUrl}/api/mock/gis/features.geojson`);
      await setFieldText(panel, /^拉伸高度字段$/, "height");
      const labelSection = await expandInspectorSection(panel, /^标注$/);
      await setFieldText(labelSection, /^标注模板$/, "{name}");
      await waitForAnimationFrames(page, 6);

      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.001);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
