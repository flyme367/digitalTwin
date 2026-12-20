import * as flatbuffers from "flatbuffers";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import {
  DUPLICATE_KEY_MARKERS_CSV,
  GEOJSON_SAMPLES,
  HEATMAP_EXTREME_CSV,
  KIT_GLB_ASSETS,
  KIT_VIDEO_ASSETS,
  MALFORMED_FENCE_COORDS_CSV,
  THROWING_LUA_EXTENSION_SCRIPT,
  createMinimalTwinSceneV2Document,
  createTruncatedCorruptDtpjBuffer,
  createZeroPivotMultiPartGlbBuffer,
} from "../support/twin3dFixtures";
import {
  DTCD_FILE_IDENTIFIER,
  DTPJ_FILE_IDENTIFIER,
  FLATBUFFERS_CONTENT_TYPE,
  assertFlatBuffersIdentifier,
  decodeDtpj,
  encodeDeploymentSettingsT,
  encodeRuntimeValueT,
  encodeTwinSceneProjectPatchDtpcFb,
  type DeploymentSettingsData,
  type TwinSceneDocumentInput,
} from "../support/flatbuffersWire";
import * as cd from "../support/generated/canvas-document/canvas_document.js";
import * as ch from "../support/generated/chart/chart.js";
import * as pj from "../support/generated/published-project/published_project.js";
import {
  addChartByName,
  assertCanvasMutated,
  assertCanvasNonBlank,
  assertCanvasRegionMutated,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  clickCanvasPoint,
  create3DProject,
  createNew3DMaterial,
  enterTwin3DEditMode,
  exitTwin3DEditMode,
  expandInspectorSection,
  frame3DCamera,
  getProjectViaApi,
  getRightPanel,
  getRuntimeEnv,
  insertTwin3DPreset,
  openChartCatalog,
  openPublishedAndWaitReady,
  orbit3DCanvas,
  patchProjectViaApi,
  publishCurrentProject,
  readTelemetryBar,
  select3DMaterial,
  select3DTreeNode,
  selectChartCategory,
  selectFieldOption,
  setFieldColor,
  setFieldNumber,
  setFieldRange,
  setFieldSwitch,
  setFieldText,
  setFieldVec3,
  toggleDebugTelemetryHud,
  uploadLocal3DAssetViaInput,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";

const createdIds: string[] = [];

test.afterEach(async ({ request }) => {
  await cleanupProjects(request, createdIds);
  createdIds.length = 0;
});

function packDtcd(snapshot: cd.CanvasDocumentSnapshotT): number[] {
  const builder = new flatbuffers.Builder(2048);
  const offset = snapshot.pack(builder);
  builder.finish(offset, DTCD_FILE_IDENTIFIER);
  return [...builder.asUint8Array()];
}

function packDtch(snapshot: ch.ChartSnapshotT): number[] {
  const builder = new flatbuffers.Builder(1024);
  const offset = snapshot.pack(builder);
  builder.finish(offset, "DTCH");
  return [...builder.asUint8Array()];
}

function packDtpj(project: pj.PublishedProjectT): Uint8Array {
  const builder = new flatbuffers.Builder(4096);
  const offset = project.pack(builder);
  builder.finish(offset, DTPJ_FILE_IDENTIFIER);
  return builder.asUint8Array();
}

async function patchTwinSceneViaApi(
  page: Page,
  projectId: string,
  doc: TwinSceneDocumentInput,
  options: { layerId?: string; layerName?: string; presetId?: string } = {},
): Promise<number> {
  const env = getRuntimeEnv();
  const dtpcBytes = encodeTwinSceneProjectPatchDtpcFb(doc, {
    wrapInBoardLayer: true,
    layerId: options.layerId,
    layerName: options.layerName,
    presetId: options.presetId,
  });
  const resp = await page.request.patch(
    `${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}`,
    {
      headers: {
        "Content-Type": FLATBUFFERS_CONTENT_TYPE,
        Accept: FLATBUFFERS_CONTENT_TYPE,
      },
      data: Buffer.from(dtpcBytes),
    },
  );
  return resp.status();
}

function chartKindToLayout(kind: string): ch.ChartLayout {
  switch (kind) {
    case "bar3dStacked":
      return ch.ChartLayout.StackedColumns3d;
    case "pie3d":
      return ch.ChartLayout.Pie3d;
    case "donut3d":
      return ch.ChartLayout.Donut3d;
    case "rose3d":
      return ch.ChartLayout.Rose3d;
    case "roseRing3d":
      return ch.ChartLayout.RoseDonut3d;
    default:
      return ch.ChartLayout.Columns3d;
  }
}

async function saveProjectViaToolbar(page: Page): Promise<void> {
  const projectMenu = page.locator('[role="menubar"]').getByRole("menuitem", { name: /^项目/ }).first();
  await expect(projectMenu).toBeVisible();
  await projectMenu.click();
  const saveItem = page.getByRole("menuitem", { name: /保存项目/ }).first();
  await expect(saveItem).toBeVisible();
  await expect(saveItem).toBeEnabled({ timeout: 15_000 });
  const patchPromise = page.waitForResponse(
    (res) => /\/api\/projects\/[^/]+$/.test(res.url()) && res.request().method() === "PATCH",
    { timeout: 15_000 },
  );
  await saveItem.click();
  const res = await patchPromise;
  expect(res.status()).toBe(200);
}

async function click3DTreeItem(page: Page, item: Locator): Promise<void> {
  await item.scrollIntoViewIfNeeded();
  await expect(item).toBeVisible();
  const selectBtn = item
    .locator(
      'button:not([aria-label^="展开"]):not([aria-label^="收起"]):not([aria-label^="隐藏"]):not([aria-label^="显示"]):not([aria-label^="锁定"]):not([aria-label^="解锁"]):not([aria-label^="删除"])',
    )
    .first();
  if ((await selectBtn.count()) > 0 && (await selectBtn.isVisible())) {
    await selectBtn.click();
  } else {
    await item.click();
  }
  await waitForAnimationFrames(page, 2);
}

async function patchFirstChartRowsViaApi(
  _page: Page,
  request: APIRequestContext,
  projectId: string,
  rowsPerCuboid: Array<Array<Record<string, unknown>>>,
): Promise<void> {
  const detail = await getProjectViaApi(request, projectId);
  expect(detail.dtpjSnapshot).toBeTruthy();

  const dtpjT = pj.PublishedProject.getRootAsPublishedProject(
    assertFlatBuffersIdentifier(detail.dtpjSnapshot!, DTPJ_FILE_IDENTIFIER),
  ).unpack();
  const board0 = dtpjT.boards[0];
  expect(board0).toBeTruthy();

  const dtcdBytes = Uint8Array.from(board0!.canvasSnapshot);
  const dtcdT = cd.CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
    assertFlatBuffersIdentifier(dtcdBytes, DTCD_FILE_IDENTIFIER),
  ).unpack();

  if (dtcdT.activeBoard) {
    dtcdT.activeBoard.layers = dtcdT.activeBoard.layers.map((layer, idx) => {
      const replacementRows = rowsPerCuboid[idx];
      if (!replacementRows || layer.chartSnapshot.length === 0) return layer;
      const chartBytes = Uint8Array.from(layer.chartSnapshot);
      const chartT = ch.ChartSnapshot.getRootAsChartSnapshot(
        assertFlatBuffersIdentifier(chartBytes, "DTCH"),
      ).unpack();
      chartT.rows = replacementRows.map((row) => {
        const label = typeof row.name === "string" ? row.name : "";
        const rawVals: number[] = [];
        for (const [k, v] of Object.entries(row)) {
          if (k === "name") continue;
          const n = typeof v === "number" ? v : v === null ? Number.NaN : Number(v);
          rawVals.push(Number.isFinite(n) ? n : Number.NaN);
        }
        return new ch.ChartRowT(label, null, rawVals);
      });
      layer.chartSnapshot = packDtch(chartT);
      return layer;
    });
    board0!.canvasSnapshot = packDtcd(dtcdT);
  }

  const runtime0 = detail.dtpj?.runtime[0];
  if (runtime0 && typeof runtime0 === "object") {
    const rtObj = runtime0 as Record<string, unknown>;
    const cuboids = Array.isArray(rtObj.cuboids) ? (rtObj.cuboids as Array<Record<string, unknown>>) : [];
    const nextCuboids = cuboids.map((cuboid, idx) => {
      const replacementRows = rowsPerCuboid[idx];
      if (!replacementRows) return cuboid;
      const chart = (cuboid.chart ?? {}) as Record<string, unknown>;
      const chartData = (chart.data ?? {}) as Record<string, unknown>;
      return {
        ...cuboid,
        chart: {
          ...chart,
          data: {
            ...chartData,
            rows: replacementRows,
          },
        },
      };
    });
    dtpjT.runtime[0] = encodeRuntimeValueT({ ...rtObj, cuboids: nextCuboids });
  }

  await patchProjectViaApi(request, projectId, { dtpjSnapshot: packDtpj(dtpjT) });
}

async function patchChartKindViaApi(
  request: APIRequestContext,
  projectId: string,
  kind: string,
): Promise<void> {
  const detail = await getProjectViaApi(request, projectId);
  expect(detail.dtpjSnapshot).toBeTruthy();

  const dtpjT = pj.PublishedProject.getRootAsPublishedProject(
    assertFlatBuffersIdentifier(detail.dtpjSnapshot!, DTPJ_FILE_IDENTIFIER),
  ).unpack();
  const board0 = dtpjT.boards[0];
  expect(board0).toBeTruthy();

  const dtcdBytes = Uint8Array.from(board0!.canvasSnapshot);
  const dtcdT = cd.CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
    assertFlatBuffersIdentifier(dtcdBytes, DTCD_FILE_IDENTIFIER),
  ).unpack();

  if (dtcdT.activeBoard?.layers[0] && dtcdT.activeBoard.layers[0].chartSnapshot.length > 0) {
    const chartBytes = Uint8Array.from(dtcdT.activeBoard.layers[0].chartSnapshot);
    const chartT = ch.ChartSnapshot.getRootAsChartSnapshot(
      assertFlatBuffersIdentifier(chartBytes, "DTCH"),
    ).unpack();
    chartT.layout = chartKindToLayout(kind);
    dtcdT.activeBoard.layers[0].chartSnapshot = packDtch(chartT);
    board0!.canvasSnapshot = packDtcd(dtcdT);
  }

  const runtime0 = detail.dtpj?.runtime[0];
  if (runtime0 && typeof runtime0 === "object") {
    const rtObj = runtime0 as Record<string, unknown>;
    const cuboids = Array.isArray(rtObj.cuboids) ? (rtObj.cuboids as Array<Record<string, unknown>>) : [];
    const existing = cuboids[0] ?? {};
    const existingChart = (existing.chart ?? {}) as Record<string, unknown>;
    const nextCuboids = [
      {
        ...existing,
        chart: {
          ...existingChart,
          kind,
        },
      },
      ...cuboids.slice(1),
    ];
    dtpjT.runtime[0] = encodeRuntimeValueT({ ...rtObj, cuboids: nextCuboids });
  }

  await patchProjectViaApi(request, projectId, { dtpjSnapshot: packDtpj(dtpjT) });
}

async function patchDeploymentSettingsViaApi(
  request: APIRequestContext,
  projectId: string,
  deploymentUpdate: DeploymentSettingsData,
  projectSettingsPatch: Record<string, unknown>,
): Promise<void> {
  const detail = await getProjectViaApi(request, projectId);
  expect(detail.dtpjSnapshot).toBeTruthy();

  const dtpjT = pj.PublishedProject.getRootAsPublishedProject(
    assertFlatBuffersIdentifier(detail.dtpjSnapshot!, DTPJ_FILE_IDENTIFIER),
  ).unpack();
  dtpjT.deployment = encodeDeploymentSettingsT({
    ...(detail.dtpj?.deployment ?? {}),
    ...deploymentUpdate,
  });

  const runtime0 = detail.dtpj?.runtime[0];
  if (runtime0 && typeof runtime0 === "object") {
    const rtObj = runtime0 as Record<string, unknown>;
    const existingSettings = (rtObj.projectSettings ?? {}) as Record<string, unknown>;
    dtpjT.runtime[0] = encodeRuntimeValueT({
      ...rtObj,
      projectSettings: {
        ...existingSettings,
        ...projectSettingsPatch,
      },
    });
  } else {
    dtpjT.runtime = [
      encodeRuntimeValueT({
        view: "board",
        cuboids: [],
        projectSettings: projectSettingsPatch,
      }),
    ];
  }

  await patchProjectViaApi(request, projectId, { dtpjSnapshot: packDtpj(dtpjT) });
}

// ============================================================================
// E2E-07 Boundaries: PBR Materials, Water, Shallow-Water & Vegetation (T2-07-01..T2-07-06)
// ============================================================================
test.describe("Tier 2 E2E-07 — PBR Materials, Water, Terrain & Vegetation Boundaries", () => {
  test("T2-07-01 @parity-m3 背面剔除 (backFaceCulling=ON vs OFF) on open/single-sided plane", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-07-01", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [6, 4, 8], [0, 0.1, 0]);

      await insertTwin3DPreset(page, "模型", "平面");
      const panel = getRightPanel(page);

      // Create & bind a PBR material so 背面剔除 can be toggled on the single-sided plane
      const matName = await createNew3DMaterial(page);
      await select3DMaterial(page, new RegExp(`^${matName}$`));
      await setFieldColor(panel, /^颜色$/, "#ff5500");

      await page.getByRole("tab", { name: "场景", exact: true }).or(page.getByRole("button", { name: "场景", exact: true })).first().click();
      await select3DTreeNode(page, /^平面$/);
      await selectFieldOption(panel, /^绑定材质$/, new RegExp(`^${matName}`));

      // Allow camera pitch below Y=0 and orbit vertically to view the -Y back face of the plane
      await select3DTreeNode(page, /主相机|鸟瞰相机/);
      await setFieldRange(panel, /^垂直角度限制$/, null, 175);
      await orbit3DCanvas(page, 0, -240);

      await select3DMaterial(page, new RegExp(`^${matName}$`));
      const baseSection = await expandInspectorSection(panel, /^(?:基础设置|渲染)$/);
      await setFieldSwitch(baseSection, /背面剔除/, true);
      await waitForAnimationFrames(page, 4);
      const culledPng = await captureCanvasPng(page);

      await setFieldSwitch(baseSection, /背面剔除/, false);
      await waitForAnimationFrames(page, 4);
      const doubleSidedPng = await captureCanvasPng(page);

      assertCanvasMutated(culledPng, doubleSidedPng, 0.002);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-07-02 @parity-m3 浅水模拟 不参与浅水模拟 opt-out mesh & 模拟精度 extreme boundary", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-07-02", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [0, 18, 22], [0, 0, 0]);

      await insertTwin3DPreset(page, "地表", "浅水模拟");
      await insertTwin3DPreset(page, "模型", "立方体 (Box)");
      await insertTwin3DPreset(page, "模型", "球体 (Sphere)");

      const panel = getRightPanel(page);
      // Mesh A (立方体): participates in shallow water
      await select3DTreeNode(page, /立方体/);
      await setFieldNumber(panel, /^位置\s*X$/, "-2");
      const boxBasicSection = await expandInspectorSection(panel, /^基础设置$/);
      await setFieldSwitch(boxBasicSection, /不参与浅水模拟/, false);

      // Mesh B (球体): opts out of shallow water
      await select3DTreeNode(page, /球体/);
      await setFieldNumber(panel, /^位置\s*X$/, "2");
      const sphereBasicTrigger = panel.locator('[data-slot="collapsible-trigger"]').filter({ hasText: /^基础设置$/ }).first();
      if ((await sphereBasicTrigger.count()) > 0) {
        await expandInspectorSection(panel, /^基础设置$/);
      }
      await setFieldSwitch(panel, /不参与浅水模拟/, true);

      await select3DTreeNode(page, /浅水模拟/);
      await setFieldNumber(panel, /^模拟精度$/, "20");
      await setFieldNumber(panel, /^模拟精度$/, "0.5");
      await panel.getByRole("button", { name: /添加出水点/ }).first().click();
      const pauseBtn = panel.getByRole("button", { name: /^暂停(?:模拟)?$/ }).first();
      if (await pauseBtn.isVisible()) {
        await pauseBtn.click();
      }
      await panel.getByRole("button", { name: /开始模拟/ }).first().click();

      const t0 = await captureCanvasPng(page);
      await page.waitForTimeout(1200);
      const t1 = await captureCanvasPng(page);
      assertCanvasMutated(t0, t1, 0.002);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-07-03 @parity-m3 Duplicate 植被 (tree-manager) component limit (max 1 per 鲸孪生) (#11)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-07-03", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "地表", "植被笔刷 (柳树/垂柳)");
      const tree = page.locator('div[role="tree"][aria-label="3D模型图层"]');
      const vegCountBefore = await tree.locator('[role="treeitem"]').filter({ hasText: /^植被$/ }).count();
      expect(vegCountBefore).toBe(1);

      // Attempt second 柳树 insertion -> blocked/reused with limit/select toast
      const popup = page.locator('section[aria-label="组件库"]');
      if (!(await popup.isVisible())) {
        await page.locator('nav[aria-label="三维模型分类"]').getByRole("button", { name: "模型" }).first().click();
      } else {
        await popup.locator('nav[aria-label="组件库分类"] button').filter({ hasText: /^模型$/ }).first().click();
      }
      await popup.locator('nav[aria-label="3D二级分类"] button').filter({ hasText: /^植被$/ }).first().click();
      await popup
        .locator("button.mold")
        .filter({ has: page.locator("span", { hasText: /^柳树$/ }) })
        .first()
        .dblclick();
      await waitForAnimationFrames(page, 3);

      await expect(page.getByText(/最多包含\s*1\s*个植被组件|植被组件已存在|已选中植被笔刷/).first()).toBeVisible();
      expect(await tree.locator('[role="treeitem"]').filter({ hasText: /^植被$/ }).count()).toBe(1);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-07-04 @parity-m3 水面材质 missing flowmap texture when 使用流向图=ON", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-07-04", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "地表", "湖泊");
      const editorCtrl = page.locator(".editor-control");
      if (await editorCtrl.isVisible().catch(() => false)) {
        await clickCanvasPoint(page, 0.38, 0.48);
        await clickCanvasPoint(page, 0.62, 0.48);
        await clickCanvasPoint(page, 0.5, 0.66);
        await editorCtrl.getByRole("button", { name: "完成" }).click();
        await waitForAnimationFrames(page, 6);
      }
      const panel = getRightPanel(page);

      // Select 湖泊's auto-created locked 湖泊材质 directly (water bodies hide legacy 绑定材质 per ShanHaiBi 1:1 parity)
      await select3DMaterial(page, /^湖泊材质$/);
      const waterTexSection = await expandInspectorSection(panel, /^(?:法线|bump|基础设置)$/i);
      const flowToggle = waterTexSection.getByLabel(/使用流向图/);
      if ((await flowToggle.count()) > 0 && (await flowToggle.isVisible())) {
        await setFieldSwitch(waterTexSection, /使用流向图/, true);
        await setFieldText(waterTexSection, /^流向图$/, "");
      } else {
        // use-flowmap is hidden in v4.7.14 schema; verify clearing bump/albedo texture renders cleanly without errors
        const texInput = waterTexSection.locator('input[type="text"], input:not([type])').first();
        if ((await texInput.count()) > 0 && (await texInput.isVisible())) {
          await texInput.fill("");
        }
      }
      await waitForAnimationFrames(page, 5);

      await assertCanvasNonBlank(page);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-07-05 @parity-m3 清理未使用材质 preserves shared materials & removes only unreferenced ones", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const proj = await create3DProject(page, request, "blank-3d", "t2-07-05", {
        trackIds: createdIds,
      });

      const doc = createMinimalTwinSceneV2Document({
        materials: [
          {
            id: "mat-used",
            name: "已绑定共享材质",
            kind: "pbr",
            pbr: { albedoColor: "#ff5500", metallic: 0.4, roughness: 0.3 },
          },
          {
            id: "mat-orphan",
            name: "未引用孤立材质",
            kind: "pbr",
            pbr: { albedoColor: "#00ff88", metallic: 0.1, roughness: 0.8 },
          },
        ],
        nodes: [
          {
            id: "mesh-1",
            name: "使用材质网格",
            kind: "primitive",
            materialId: "mat-used",
            position: [0, 1, 0],
            scale: [2, 2, 2],
            props: { shape: "box" },
          },
        ],
      });
      expect(
        await patchTwinSceneViaApi(page, proj.id, doc, {
          layerId: "wt-mat",
          layerName: "材质清理测试",
          presetId: "3d-whaletwin",
        }),
      ).toBe(200);

      await page.reload();
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "menu");

      await page.getByRole("tab", { name: "材质", exact: true }).or(page.getByRole("button", { name: "材质", exact: true })).first().click();
      const matTree = page.locator('div[role="tree"][aria-label="3D材质列表"]');
      await expect(matTree.getByText("已绑定共享材质")).toBeVisible();
      await expect(matTree.getByText("未引用孤立材质")).toBeVisible();

      await page.getByRole("button", { name: /清理未使用材质/ }).first().click();
      await waitForAnimationFrames(page, 3);

      await expect(matTree.getByText("已绑定共享材质")).toBeVisible();
      await expect(matTree.getByText("未引用孤立材质")).toHaveCount(0);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-07-06 @parity-m3 透明模式=裁切 (alphaCutOff 0 vs 1) & alphaIndex Z-sorting conflict", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-07-06", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [6, 4, 8], [0, 0.1, 0]);

      await insertTwin3DPreset(page, "模型", "平面");
      await page.waitForTimeout(400);
      await insertTwin3DPreset(page, "模型", "平面");

      const panel = getRightPanel(page);
      // Create two distinct PBR materials configured for alpha blending
      const mat1Name = await createNew3DMaterial(page);
      const mat2Name = await createNew3DMaterial(page);

      await select3DMaterial(page, new RegExp(`^${mat1Name}$`));
      await setFieldColor(panel, /^颜色$/, "#ff4400");
      const alpha1 = await expandInspectorSection(panel, /^透明度$/);
      await selectFieldOption(alpha1, /^透明模式$/, /^混合$/);
      await setFieldNumber(alpha1, /^不透明度$/, "0.6");

      await select3DMaterial(page, new RegExp(`^${mat2Name}$`));
      await setFieldColor(panel, /^颜色$/, "#0099ff");
      const alpha2 = await expandInspectorSection(panel, /^透明度$/);
      await selectFieldOption(alpha2, /^透明模式$/, /^混合$/);
      await setFieldNumber(alpha2, /^不透明度$/, "0.6");

      await page.getByRole("tab", { name: "场景", exact: true }).or(page.getByRole("button", { name: "场景", exact: true })).first().click();
      const tree = page.locator('div[role="tree"][aria-label="3D模型图层"]');
      const planes = tree.locator('[role="treeitem"][aria-level="3"]').filter({ has: page.locator("button", { hasText: /^平面(?:\s*\d+)?$/ }) });

      await click3DTreeItem(page, planes.nth(0));
      await selectFieldOption(panel, /^绑定材质$/, new RegExp(`^${mat1Name}`));
      const basic0 = await expandInspectorSection(panel, /^基础设置$/);
      await setFieldNumber(basic0, /^透明渲染层级$/, "1");

      await click3DTreeItem(page, planes.nth(1));
      await setFieldNumber(panel, /^位置\s*Z$/, "0.05");
      await selectFieldOption(panel, /^绑定材质$/, new RegExp(`^${mat2Name}`));
      const basic1 = await expandInspectorSection(panel, /^基础设置$/);
      await setFieldNumber(basic1, /^透明渲染层级$/, "10");
      await waitForAnimationFrames(page, 4);
      const orderAPng = await captureCanvasPng(page);

      // Swap alphaIndex so plane 1 draws behind plane 0
      await setFieldNumber(basic1, /^透明渲染层级$/, "0");
      await waitForAnimationFrames(page, 4);
      const orderBPng = await captureCanvasPng(page);
      assertCanvasRegionMutated(orderAPng, orderBPng, { xRatio: 0.25, yRatio: 0.25, wRatio: 0.5, hRatio: 0.5 }, 0.002);

      // Verify alphaCutOff 0 vs 1 in 裁切 mode on bound PBR material
      await select3DMaterial(page, new RegExp(`^${mat2Name}$`));
      const alphaCutSection = await expandInspectorSection(panel, /^透明度$/);
      await selectFieldOption(alphaCutSection, /^透明模式$/, /^裁切$/);
      await setFieldNumber(alphaCutSection, /裁切阈值|alphaCutOff/i, "0");
      await waitForAnimationFrames(page, 3);
      await setFieldNumber(alphaCutSection, /裁切阈值|alphaCutOff/i, "1");
      await waitForAnimationFrames(page, 3);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// E2E-08 Boundaries: GIS Imagery, Terrain, 3D Tiles & Vector GIS (T2-08-01..T2-08-06)
// ============================================================================
test.describe("Tier 2 E2E-08 — GIS Imagery, Terrain, 3D Tiles & Vector GIS Boundaries", () => {
  test("T2-08-01 @parity-m3 Web Mercator ±85° latitude auto-clamp (U7)", async ({ page, request }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-08-01", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "GIS", "URL 模板影像");
      await select3DTreeNode(page, /URL 模板影像/);
      const panel = getRightPanel(page);
      await selectFieldOption(panel, /^地图投影$/, /^Web墨卡托投影$/);

      const rangeSection = await expandInspectorSection(panel, /^WMTS 与范围$/);
      const southInput = rangeSection.getByLabel(/^南纬边界$/).first();
      const northInput = rangeSection.getByLabel(/^北纬边界$/).first();
      await southInput.fill("-90");
      await southInput.press("Enter");
      await southInput.blur();
      await northInput.fill("90");
      await northInput.press("Enter");
      await northInput.blur();

      const southVal = Number.parseFloat(await southInput.inputValue());
      const northVal = Number.parseFloat(await northInput.inputValue());
      expect(southVal).toBeGreaterThanOrEqual(-85.06);
      expect(southVal).toBeLessThanOrEqual(-85);
      expect(northVal).toBeLessThanOrEqual(85.06);
      expect(northVal).toBeGreaterThanOrEqual(85);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-08-02 @parity-m3 Test GIS imagery production publish guard (U7: 测试影像禁止用于生产)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await create3DProject(page, request, "blank-3d", "t2-08-02", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "GIS", "URL 模板影像");
      await select3DTreeNode(page, /URL 模板影像/);
      const panel = getRightPanel(page);
      await selectFieldOption(panel, /^服务类型$/, /^URL模板$/);
      await setFieldSwitch(panel, /^内置测试影像$/, true);

      await exitTwin3DEditMode(page);
      await saveProjectViaToolbar(page);

      // Publish dialog must warn/block test imagery for production
      await page.getByRole("button", { name: /^发布$/ }).first().click();
      const dialog = page.getByRole("dialog", { name: /发布项目|发布/ }).first();
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText(/测试影像.*生产|禁止用于生产/).first()).toBeVisible();
      await dialog.getByRole("button", { name: /取消|关闭/ }).first().click();

      // Clear test imagery flag and set custom mock tile URL -> guard clears
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /URL 模板影像/);
      await setFieldSwitch(panel, /^内置测试影像$/, false);
      await setFieldText(panel, /^服务地址 \(URL\)$/, `${env.mockUrl}/api/mock/gis/tiles/{z}/{x}/{y}.png`);
      await exitTwin3DEditMode(page);
      await saveProjectViaToolbar(page);
      const pubRes = await publishCurrentProject(page);
      expect(pubRes.slug).toBeTruthy();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-08-03 @parity-m3 3D Tiles tileset.json 404 / CORS error & unmerged DrawCall spike (E7)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/404|missing-tileset\.json|Failed to load resource/i],
    });
    try {
      const env = getRuntimeEnv();
      await create3DProject(page, request, "blank-3d", "t2-08-03", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "GIS", "倾斜摄影 3D Tiles");
      await select3DTreeNode(page, /倾斜摄影 3D Tiles/);
      const panel = getRightPanel(page);
      const tilesSection = await expandInspectorSection(panel, /^3D Tiles$/);

      // 1. 404 tileset.json -> clean load-failed badge without crash
      await setFieldText(tilesSection, /^Tileset 清单路径$/, `${env.mockUrl}/api/mock/gis/missing-tileset.json`);
      await waitForAnimationFrames(page, 4);
      await expect(page.getByText(/加载失败|404|tileset/i).first()).toBeVisible();
      await assertCanvasNonBlank(page);

      // 2. Dense unmerged >1000 leaf tiles with 跳级 LOD 加载=OFF -> E7 DrawCall warning
      await setFieldSwitch(tilesSection, /^跳级 LOD 加载$/, false);
      await setFieldText(tilesSection, /^Tileset 清单路径$/, `${env.mockUrl}/api/mock/gis/tileset.json?dense=1`);
      await waitForAnimationFrames(page, 8);

      const hud = await toggleDebugTelemetryHud(page);
      await expect(hud).toBeVisible();
      await expect
        .poll(async () => (await readTelemetryBar(page)).drawCalls ?? 0, {
          timeout: 15_000,
          message: "Expected telemetry DrawCalls to exceed 1000 for dense unmerged 3D Tiles",
        })
        .toBeGreaterThan(1000);
      await expect(hud).toContainText(/GISBox|DrawCall|合并/i);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-08-04 @parity-m3 3D Tiles 单体化 with overlapping polygons & 单体化剔除精度 extremes", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await create3DProject(page, request, "blank-3d", "t2-08-04", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "GIS", "倾斜摄影 3D Tiles");
      await select3DTreeNode(page, /倾斜摄影 3D Tiles/);
      const panel = getRightPanel(page);
      await setFieldText(panel, /^Tileset 清单路径$/, `${env.mockUrl}/api/mock/gis/tileset.json`);

      // Add two overlapping monomerization polygons under 单体化
      const monoSection = await expandInspectorSection(panel, /^单体化$/);
      await setFieldSwitch(monoSection, /单体化开关|开启单体化区块/, true);
      await panel.getByRole("button", { name: "绘制单体化区块", exact: true }).click();
      await panel.getByRole("button", { name: "绘制单体化区块", exact: true }).click();
      await setFieldNumber(panel, /单体化剔除精度/, "0.01");
      await waitForAnimationFrames(page, 4);

      const canvas = page.locator("canvas[data-engine]").first();
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();
      const beforeHover = await captureCanvasPng(page);
      await page.mouse.move((box?.x ?? 0) + (box?.width ?? 600) * 0.5, (box?.y ?? 0) + (box?.height ?? 400) * 0.5);
      await page.mouse.click((box?.x ?? 0) + (box?.width ?? 600) * 0.5, (box?.y ?? 0) + (box?.height ?? 400) * 0.5);
      await waitForAnimationFrames(page, 4);
      const afterClick = await captureCanvasPng(page);
      assertCanvasMutated(beforeHover, afterClick, 0.001);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-08-05 @parity-m3 地形压平 with < 3 polygon vertices or invalid height offset", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await create3DProject(page, request, "blank-3d", "t2-08-05", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "GIS", "Cesium 地形");
      await select3DTreeNode(page, /Cesium 地形/);
      const panel = getRightPanel(page);
      await selectFieldOption(panel, /^地形源$/, /URL 模板/);
      await setFieldText(panel, /^服务地址模板$/, `${env.mockUrl}/api/mock/gis/terrain/layer.json`);

      await panel.getByRole("button", { name: "地形编辑", exact: true }).first().click();
      // Click only 2 points on canvas and press 完成压平 -> rejected
      await clickCanvasPoint(page, 0.45, 0.5);
      await clickCanvasPoint(page, 0.55, 0.5);
      await panel.getByRole("button", { name: "完成压平", exact: true }).first().click();
      await expect(page.getByText(/至少需要\s*3\s*个顶点/).first()).toBeVisible();

      // Add flatten zone and verify invalid height offset NaN is blocked and out-of-range -9999 clamps to -1000
      await panel.getByRole("button", { name: "添加压平区域", exact: true }).first().click();
      const offsetInput = panel.getByLabel(/压平区域 1 高度偏移|高度偏移/).first();
      await offsetInput.scrollIntoViewIfNeeded();
      await expect(offsetInput).toBeVisible();
      await offsetInput.click();
      await page.keyboard.type("NaN");
      await offsetInput.press("Enter");
      await offsetInput.blur();
      const afterNan = Number.parseFloat(await offsetInput.inputValue());
      expect(Number.isNaN(afterNan)).toBe(false);
      expect(Number.isFinite(afterNan)).toBe(true);

      await offsetInput.fill("-9999");
      await offsetInput.press("Enter");
      await offsetInput.blur();
      await expect(offsetInput).toHaveValue("-1000");
      expect(Number.parseFloat(await offsetInput.inputValue())).toBe(-1000);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-08-06 @parity-m3 Vector GIS (GeoJSON) empty FeatureCollection & missing 高度属性 field", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await create3DProject(page, request, "blank-3d", "t2-08-06", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "GIS", "矢量 GIS (GeoJSON/WFS/MVT)");
      await select3DTreeNode(page, /矢量 GIS/);
      const panel = getRightPanel(page);

      // 1. Empty FeatureCollection
      await selectFieldOption(panel, /^数据格式$/, /GeoJSON/);
      await setFieldText(panel, /^矢量数据源地址$/, `${env.mockUrl}/api/mock/gis/features.geojson?empty=1`);
      await waitForAnimationFrames(page, 4);
      await assertCanvasNonBlank(page);

      // 2. Missing height property -> flat default height without crash
      const styleSection = await expandInspectorSection(panel, /^矢量样式$/);
      await setFieldText(styleSection, /^拉伸高度字段$/, "height");
      await setFieldText(
        panel,
        /^矢量数据源地址$/,
        `${env.mockUrl}/api/mock/gis/features.geojson?missingHeight=1`,
      );
      await waitForAnimationFrames(page, 4);
      expect(GEOJSON_SAMPLES.missingHeight.features.length).toBe(1);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// E2E-09 Boundaries: 3D Plotting Suite (T2-09-01..T2-09-06)
// ============================================================================
test.describe("Tier 2 E2E-09 — 3D Plotting Suite Boundaries", () => {
  test("T2-09-01 @parity-m3 Marker E8 Chinese-comma coordinate rejection (120.15，30.28，10)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-09-01", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "标绘", "定位-A");
      await select3DTreeNode(page, /定位-A|多态标记/);
      const panel = getRightPanel(page);
      await setFieldText(panel, /^坐标数据$/, "120.15，30.28，10");
      const applyBtn = panel.getByRole("button", { name: "应用坐标数据", exact: true }).first();
      await expect(
        panel.locator('[role="alert"]').filter({ hasText: /英文逗号|全角逗号|坐标格式/ }).first(),
      ).toBeVisible();
      await expect(applyBtn).toBeDisabled();
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-09-02 @parity-m3 Marker E8 duplicate 标记ID (key) detection on data update", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-09-02", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "标绘", "定位-A");
      await select3DTreeNode(page, /定位-A|数据标记/);
      const panel = getRightPanel(page);

      await setFieldText(panel, /^坐标数据$/, DUPLICATE_KEY_MARKERS_CSV);
      await panel.getByRole("button", { name: "应用坐标数据", exact: true }).first().click();

      await expect(page.getByText(/标记ID不能重复|重复.*标记ID|M-001/).first()).toBeVisible();
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-09-03 @parity-m3 Malformed CSV / coordinate-tuple rejection in 电子围栏 / 管道 point data", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-09-03", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "标绘", "定位-A");
      await select3DTreeNode(page, /定位-A/);
      const panel = getRightPanel(page);
      const csvSec = await expandInspectorSection(panel, /^坐标数据$/);
      const ptsInput = csvSec.getByRole("textbox", { name: "坐标数据", exact: true }).first();
      await expect(ptsInput).toBeVisible();
      await ptsInput.fill(MALFORMED_FENCE_COORDS_CSV.replace(/,/g, "，"));
      const applyBtn = csvSec.getByRole("button", { name: /应用坐标数据/ }).first();
      await expect(
        csvSec.locator('[role="alert"]').filter({ hasText: /英文逗号|全角逗号|坐标格式/ }).first(),
      ).toBeVisible();
      await expect(applyBtn).toBeDisabled();
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-09-04 @parity-m3 视频融合 onto mesh with 接收视频融合=OFF vs ON + 404 video URL", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/404|missing-video\.mp4|missing-video-404\.mp4|Failed to load resource/i],
    });
    try {
      await create3DProject(page, request, "blank-3d", "t2-09-04", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [8, 5, 10], [0, 0.5, 0]);

      await insertTwin3DPreset(page, "模型", "平面");
      await insertTwin3DPreset(page, "标绘", "投影视频融合");

      // Mesh has 接收视频融合=OFF -> no projection + hint
      await select3DTreeNode(page, /^平面$/);
      const panel = getRightPanel(page);
      const renderSectionOff = await expandInspectorSection(panel, /^渲染$/);
      await setFieldSwitch(renderSectionOff, /^接收视频融合$/, false);
      await select3DTreeNode(page, /投影视频融合/);
      const videoUrl = KIT_VIDEO_ASSETS.smallestAny?.publicUrl ?? "/kits/assets/missing-video.mp4";
      const vfSection = await expandInspectorSection(panel, /^投影与视频流设置$/);
      await setFieldText(vfSection, /^视频地址$/, videoUrl);
      await waitForAnimationFrames(page, 4);
      const unprojectedPng = await captureCanvasPng(page);
      await expect(panel.getByText(/投影接收目标与相机/).first()).toBeVisible();

      // Enable 接收视频融合=ON -> projects video onto mesh
      await select3DTreeNode(page, /^平面$/);
      const renderSectionOn = await expandInspectorSection(panel, /^渲染$/);
      await setFieldSwitch(renderSectionOn, /^接收视频融合$/, true);
      await waitForAnimationFrames(page, 5);
      const projectedPng = await captureCanvasPng(page);
      if (KIT_VIDEO_ASSETS.smallestAny) {
        assertCanvasMutated(unprojectedPng, projectedPng, 0.001);
      }

      // 404 video URL logs clean asset warning with zero uncaught pageerror
      await select3DTreeNode(page, /投影视频融合/);
      const vfSection404 = await expandInspectorSection(panel, /^投影与视频流设置$/);
      await setFieldText(vfSection404, /^视频地址$/, "/kits/assets/missing-video-404.mp4");
      await waitForAnimationFrames(page, 4);
      await expect(page.getByText(/视频加载失败|404|missing-video-404/i).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-09-05 @parity-m3 热力图 extreme values (all zeros, negative weights, 最大高度=0)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-09-05", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "标绘", "热力图-网格");
      await select3DTreeNode(page, /热力图-网格|3D 热力图/);
      const panel = getRightPanel(page);
      const hmSection = await expandInspectorSection(panel, /^基础与渲染模式$/);
      await setFieldNumber(hmSection, /^最大高度$/, "0");
      await setFieldNumber(hmSection, /^最大热度阈值$/, "1");

      const hmCsvSection = await expandInspectorSection(panel, /^热力数据$/);
      await setFieldText(hmCsvSection, /^热力数据$/, HEATMAP_EXTREME_CSV);
      await hmCsvSection.getByRole("button", { name: "应用热力数据", exact: true }).first().click();
      await waitForAnimationFrames(page, 4);

      await expect(panel).not.toContainText("NaN");
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-09-06 @parity-m3 飞线 identical start & end coordinate (start == end)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-09-06", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "标绘", "曳光箭头");
      const flyMgrNode = await select3DTreeNode(page, /曳光箭头|飞线/);
      const flyExpandBtn = flyMgrNode.locator('button[aria-label^="展开"]').first();
      if ((await flyExpandBtn.count()) > 0 && (await flyExpandBtn.isVisible())) {
        await flyExpandBtn.click();
      }
      const flyChild = page
        .locator('div[role="tree"][aria-label="3D模型图层"] [role="treeitem"][aria-level="4"]')
        .filter({ hasText: /飞线|曳光箭头/ })
        .first();
      await click3DTreeItem(page, flyChild);
      const panel = getRightPanel(page);
      const childSection = await expandInspectorSection(panel, /^子项配置$/);
      await setFieldVec3(childSection, /^起始位置$/, [0, 0, 0]);
      await setFieldVec3(childSection, /^结束位置$/, [0, 0, 0]);
      await waitForAnimationFrames(page, 4);

      await expect(panel).not.toContainText("NaN");
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// E2E-10 Boundaries: Animations, Particles & Spot/Point Lights (T2-10-01..T2-10-06)
// ============================================================================
test.describe("Tier 2 E2E-10 — Animations, Particles & Lights Boundaries", () => {
  test("T2-10-01 @parity-m3 Explosion E6 failure when all sub-meshes share (0,0,0) origin pivot", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-10-01", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [5, 3.5, 6], [0, 0, 0]);

      const upload = await uploadLocal3DAssetViaInput(page, {
        name: "e2e-zero-pivot.glb",
        mimeType: "model/gltf-binary",
        buffer: createZeroPivotMultiPartGlbBuffer(),
      });
      expect(upload.status).toBe(200);
      await insertTwin3DPreset(page, "动效", "爆炸动画");
      await select3DTreeNode(page, /爆炸动画/);

      const panel = getRightPanel(page);
      const explodeSection = await expandInspectorSection(panel, /^基础设置$/);
      await selectFieldOption(explodeSection, /^目标模型组ID$/, /e2e-zero-pivot.*\(gltfModel\)/i);

      await exitTwin3DEditMode(page);
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 6);
      await clickCanvasPoint(page, 0.5, 0.5, "left");
      await waitForAnimationFrames(page, 4);

      await expect(
        previewDialog.getByText(/子部件共享同一原点|无法分离|中心点/).first(),
      ).toBeVisible();
      await assertCanvasNonBlank(page);
      await previewDialog.getByRole("button", { name: "退出预览" }).click();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-10-02 @parity-m3 Layered Animation (分层动画) missing 楼栋>楼层>物体 hierarchy & rapid left/right click", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const proj = await create3DProject(page, request, "blank-3d", "t2-10-02", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      // Flat model triggers hierarchy warning
      await insertTwin3DPreset(page, "模型", "立方体 (Box)");
      await insertTwin3DPreset(page, "动效", "分层动画");
      await select3DTreeNode(page, /分层动画/);
      const panel = getRightPanel(page);
      const layerSection = await expandInspectorSection(panel, /^分层设置$/);
      await selectFieldOption(layerSection, /^目标建筑节点ID$/, /正方体|立方体/);
      await expect(page.getByText(/楼栋.*楼层.*物体|层级结构/).first()).toBeVisible();

      // Valid hierarchy -> rapid Floor 1 -> Floor 2 -> right-click reset
      const doc = createMinimalTwinSceneV2Document({
        nodes: [
          {
            id: "bldg-root",
            name: "楼栋",
            kind: "transformGroup",
            children: ["floor-1", "floor-2", "floor-3"],
          },
          {
            id: "floor-1",
            name: "楼层1",
            parentId: "bldg-root",
            kind: "primitive",
            position: [0, 0.5, 0],
            scale: [4, 0.8, 4],
            props: { shape: "box" },
          },
          {
            id: "floor-2",
            name: "楼层2",
            parentId: "bldg-root",
            kind: "primitive",
            position: [0, 1.5, 0],
            scale: [4, 0.8, 4],
            props: { shape: "box" },
          },
          {
            id: "floor-3",
            name: "楼层3",
            parentId: "bldg-root",
            kind: "primitive",
            position: [0, 2.5, 0],
            scale: [4, 0.8, 4],
            props: { shape: "box" },
          },
          {
            id: "layer-anim",
            name: "分层建筑动画",
            kind: "layerAnimation",
            props: {
              targetId: "bldg-root",
              targetBuildingId: "bldg-root",
              "target-building": "bldg-root",
              mode: "垂直抬起",
              selectMode: "verticalLift",
              selectSpeed: 8,
              selectDistance: 5,
            },
          },
        ],
      });
      expect(
        await patchTwinSceneViaApi(page, proj.id, doc, {
          layerId: "wt-floor",
          layerName: "分层测试",
          presetId: "3d-whaletwin",
        }),
      ).toBe(200);

      await page.reload();
      await waitForCanvasReady(page);
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 4);

      const restPng = await captureCanvasPng(page);
      await clickCanvasPoint(page, 0.5, 0.52, "left");
      await page.waitForTimeout(100);
      await clickCanvasPoint(page, 0.5, 0.45, "left");
      await page.waitForTimeout(500);
      await waitForAnimationFrames(page, 4);
      const liftedPng = await captureCanvasPng(page);
      assertCanvasMutated(restPng, liftedPng, 0.002);

      // Right-click resets all floors cleanly
      await clickCanvasPoint(page, 0.5, 0.5, "right");
      await waitForAnimationFrames(page, 6);
      await assertCanvasNonBlank(page);
      await previewDialog.getByRole("button", { name: "退出预览" }).click();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-10-03 @parity-m3 GLTF Animation E6 mismatched clip frame ranges (起始帧 > 结束帧) & 速度=0", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-10-03", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      await uploadLocal3DAssetViaInput(page, KIT_GLB_ASSETS.small11k.filePath);
      await insertTwin3DPreset(page, "动效", "GLTF 剪辑动画");
      await select3DTreeNode(page, /GLTF 剪辑动画/);

      const panel = getRightPanel(page);
      const animSection = await expandInspectorSection(panel, /^动画$/);
      await setFieldNumber(animSection, /^起始帧数$/, "100");
      await setFieldNumber(animSection, /^结束帧数$/, "20");
      const startFrame = Number.parseFloat(await animSection.getByLabel(/^起始帧数$/).first().inputValue());
      const endFrame = Number.parseFloat(await animSection.getByLabel(/^结束帧数$/).first().inputValue());
      expect(endFrame).toBeGreaterThanOrEqual(startFrame);

      await setFieldNumber(animSection, /^播放速度$/, "0");
      await waitForAnimationFrames(page, 4);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-10-04 @parity-m3 Particle System capacity 0 vs 100,000 & missing texture fallback", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-10-04", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "动效", "白炽燃烧");
      await select3DTreeNode(page, /白炽燃烧/);
      const panel = getRightPanel(page);

      await setFieldText(panel, /^粒子贴图路径$/, "");
      await setFieldNumber(panel, /^容量$/, "0");
      await waitForAnimationFrames(page, 3);
      await assertCanvasNonBlank(page);

      await setFieldNumber(panel, /^容量$/, "100000");
      await waitForAnimationFrames(page, 5);
      const capVal = Number.parseFloat(await panel.getByLabel(/^容量$/).first().inputValue());
      expect(capVal).toBeGreaterThan(0);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-10-05 @parity-m3 聚光灯 & 点光源 仅在夜晚显示=ON during daytime 12:00 vs 22:00", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t2-10-05", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "动效", "体积聚光灯 (SpotLight)");
      await select3DTreeNode(page, /体积聚光灯/);
      const panel = getRightPanel(page);
      const basicSection = await expandInspectorSection(panel, /^基础设置$/);
      await setFieldSwitch(basicSection, /仅在夜晚显示/, true);
      const spotSection = await expandInspectorSection(panel, /^体积光源$/);
      await setFieldNumber(spotSection, /^光线强度$/, "8");

      await select3DTreeNode(page, /场景/);
      const dnSection = await expandInspectorSection(panel, /^昼夜切换$/);
      await selectFieldOption(dnSection, /^昼夜切换模式$/, /^手动设置$/);
      await setFieldNumber(dnSection, /一天时间/, "12");
      await waitForAnimationFrames(page, 4);
      const noonPng = await captureCanvasPng(page);

      await setFieldNumber(dnSection, /一天时间/, "22");
      await waitForAnimationFrames(page, 4);
      const nightPng = await captureCanvasPng(page);

      assertCanvasRegionMutated(noonPng, nightPng, { xRatio: 0.25, yRatio: 0.25, wRatio: 0.5, hRatio: 0.5 }, 0.01);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-10-06 @parity-m3 聚光灯 / 点光源 triggers Deferred PrePass conflict when 完全禁用 PrePassRenderer=ON", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t2-10-06", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      const panel = getRightPanel(page);
      await select3DTreeNode(page, /场景/);
      const fxSection = await expandInspectorSection(panel, /^场景效果$/);
      await setFieldSwitch(fxSection, /^完全禁用 PrePassRenderer$/, true);

      await insertTwin3DPreset(page, "动效", "体积聚光灯 (SpotLight)");
      await expect(page.getByText(/PrePass|延迟渲染|体积光/).first()).toBeVisible();
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// E2E-11 Boundaries: 3D Charts (6 Presets) (T2-11-01..T2-11-06)
// ============================================================================
test.describe("Tier 2 E2E-11 — 3D Charts Boundary & Error Cases", () => {
  test("T2-11-01 @baseline 3D Chart with empty rows []", async ({ page, request }) => {
    const errorGate = attachErrorGate(page);
    try {
      const proj = await create3DProject(page, request, "blank", "t2-11-01", { trackIds: createdIds });

      await openChartCatalog(page);
      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D分组柱状图");
      await saveProjectViaToolbar(page);

      await patchFirstChartRowsViaApi(page, request, proj.id, [[]]);
      await page.reload();
      await waitForCanvasReady(page);

      await assertCanvasNonBlank(page);
      const boardTree = page.locator('div[role="tree"][aria-label="看板图层"]');
      await expect(boardTree).toContainText("基础3D分组柱状图");
      await boardTree.getByText("基础3D分组柱状图").first().click();

      const panel = getRightPanel(page);
      await panel.getByRole("tab", { name: "数据", exact: true }).first().click();
      await expect(panel).not.toContainText("NaN");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-11-02 @baseline 3D Chart with wrong column types (string in numeric Y field, null/NaN)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    try {
      const proj = await create3DProject(page, request, "blank", "t2-11-02", { trackIds: createdIds });

      await openChartCatalog(page);
      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D饼状图");

      await openChartCatalog(page);
      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D分组柱状图");
      await saveProjectViaToolbar(page);

      const badRows = [
        { name: "类别A", value: "not-a-number" },
        { name: "类别B", value: null },
        { name: "类别C", value: "NaN" },
      ];
      await patchFirstChartRowsViaApi(page, request, proj.id, [badRows, badRows]);

      await page.reload();
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);
      await expect(getRightPanel(page)).not.toContainText("Uncaught");

      const { publishPath } = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(page.context(), publishPath);
      pubPage = opened.page;
      opened.errorGate?.assertClean();
      opened.errorGate?.detach();

      errorGate.assertClean();
    } finally {
      await pubPage?.close();
      errorGate.detach();
    }
  });

  test("T2-11-03 @baseline 3D Chart with negative values & all-zero pie/rose slices", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    try {
      const proj = await create3DProject(page, request, "blank", "t2-11-03", { trackIds: createdIds });

      await openChartCatalog(page);
      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D饼状图");

      await openChartCatalog(page);
      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D玫瑰图");

      await openChartCatalog(page);
      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D堆叠柱状图");
      await saveProjectViaToolbar(page);

      const zeroRows = [
        { name: "零分片X", value: 0 },
        { name: "零分片Y", value: 0 },
      ];
      const negRows = [
        { name: "负值一", value: -120, value2: -60 },
        { name: "正负二", value: 80, value2: -45 },
      ];
      await patchFirstChartRowsViaApi(page, request, proj.id, [zeroRows, zeroRows, negRows]);

      await page.reload();
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);

      const { publishPath } = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(page.context(), publishPath);
      pubPage = opened.page;
      opened.errorGate?.assertClean();
      opened.errorGate?.detach();

      errorGate.assertClean();
    } finally {
      await pubPage?.close();
      errorGate.detach();
    }
  });

  test("T2-11-04 @baseline 3D Chart with 50+ categories & long CJK/Unicode labels", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const proj = await create3DProject(page, request, "blank", "t2-11-04", { trackIds: createdIds });

      await openChartCatalog(page);
      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D分组柱状图");
      await saveProjectViaToolbar(page);

      const beforePng = await captureCanvasPng(page);
      const denseRows = Array.from({ length: 55 }, (_, idx) => ({
        name: `智慧园区能耗监测子系统超长中文分类标签序号🚀-${String(idx + 1).padStart(2, "0")}`,
        value: 50 + ((idx * 37) % 450),
        value2: 30 + ((idx * 23) % 300),
      }));
      await patchFirstChartRowsViaApi(page, request, proj.id, [denseRows]);

      await page.reload();
      await waitForCanvasReady(page);
      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.001);
      await assertCanvasNonBlank(page);

      const reading = await readTelemetryBar(page);
      expect(reading.totalCount ?? 0).toBeGreaterThanOrEqual(1);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-11-05 @baseline Extreme aspect ratio (100x600 tall narrow & 1200x120 ultrawide)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank", "t2-11-05", { trackIds: createdIds });

      await openChartCatalog(page);
      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D环形图");

      const panel = getRightPanel(page);
      const sizeSectionTrigger = panel.getByRole("button", { name: /大小&位置/ }).first();
      await expect(sizeSectionTrigger).toBeVisible();
      if ((await sizeSectionTrigger.getAttribute("aria-expanded")) !== "true") {
        await sizeSectionTrigger.click();
      }
      const widthInput = panel.locator("#chart-layer-size-0").or(panel.getByLabel("组件大小 W")).first();
      const heightInput = panel.locator("#chart-layer-size-2").or(panel.getByLabel("组件大小 H")).first();
      await expect(widthInput).toBeVisible();
      await expect(heightInput).toBeVisible();

      // 1. Tall narrow: 100 x 600
      await widthInput.fill("100");
      await widthInput.press("Enter");
      await heightInput.fill("600");
      await heightInput.press("Enter");
      await waitForAnimationFrames(page, 4);
      const narrowPng = await captureCanvasPng(page);
      await assertCanvasNonBlank(page);

      // 2. Ultrawide: 1200 x 120
      await widthInput.fill("1200");
      await widthInput.press("Enter");
      await heightInput.fill("120");
      await heightInput.press("Enter");
      await waitForAnimationFrames(page, 4);
      const widePng = await captureCanvasPng(page);
      await assertCanvasNonBlank(page);

      assertCanvasMutated(narrowPng, widePng, 0.005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-11-06 @baseline Rapid switching between all 6 3D chart types on existing widget", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const proj = await create3DProject(page, request, "blank", "t2-11-06", { trackIds: createdIds });

      await openChartCatalog(page);
      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D分组柱状图");
      await saveProjectViaToolbar(page);

      const kinds = ["bar3dGrouped", "bar3dStacked", "pie3d", "donut3d", "rose3d", "roseRing3d"] as const;
      const screenshots: Buffer[] = [];

      for (const kind of kinds) {
        await patchChartKindViaApi(request, proj.id, kind);
        await page.reload();
        await waitForCanvasReady(page);
        await assertCanvasNonBlank(page);
        screenshots.push(await captureCanvasPng(page));
      }

      // Compare grouped 3D bar (index 0) vs 3D pie (index 2) vs 3D rose ring (index 5)
      expect(screenshots.length).toBe(6);
      assertCanvasMutated(screenshots[0]!, screenshots[2]!, 0.005);
      assertCanvasMutated(screenshots[2]!, screenshots[5]!, 0.002);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// E2E-12 Boundaries: Interactions, Data Binding, JS Extension & Publish (T2-12-01..T2-12-06)
// ============================================================================
test.describe("Tier 2 E2E-12 — 3D Interactions, Extension & Publish Boundaries", () => {
  test("T2-12-01 @parity-m4 相机可视化检测 (进入/离开相机可视范围) restricted to 形状 primitives (#16)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-12-01", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      await uploadLocal3DAssetViaInput(page, KIT_GLB_ASSETS.small11k.filePath);
      await insertTwin3DPreset(page, "模型", "立方体 (Box)");

      const panel = getRightPanel(page);
      // 1. Non-primitive GLTF model -> frustum triggers & #interact-frustum-check omitted
      await select3DTreeNode(page, /238e|模型|gltf/i);
      await panel.getByRole("tab", { name: "交互", exact: true }).first().click();
      await panel.getByRole("button", { name: /添加交互/ }).first().click();
      const gltfPopover = page.locator("[data-slot='popover-content'], .interact-dialog, [role='dialog']").first();
      await expect(gltfPopover).toBeVisible();
      await gltfPopover.locator("#interact-trigger-select").first().click();
      await expect(page.getByRole("option", { name: /进入相机可视范围|离开相机可视范围/ })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(page.locator('[data-slot="select-content"]')).toHaveCount(0);
      await expect(gltfPopover.locator("#interact-frustum-check")).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(gltfPopover).toBeHidden();

      // 2. Primitive 立方体 (Box) -> frustum triggers & #interact-frustum-check available
      await select3DTreeNode(page, /立方体/);
      await panel.getByRole("tab", { name: "交互", exact: true }).first().click();
      await panel.getByRole("button", { name: /添加交互/ }).first().click();
      const boxPopover = page.locator("[data-slot='popover-content'], .interact-dialog, [role='dialog']").first();
      await expect(boxPopover).toBeVisible();
      await boxPopover.locator("#interact-trigger-select").first().click();
      const enterFrustumOpt = page.getByRole("option", { name: /进入相机可视范围/ }).first();
      await expect(enterFrustumOpt).toBeVisible();
      await enterFrustumOpt.click();
      const frustumSwitch = boxPopover.locator("#interact-frustum-check").first();
      await expect(frustumSwitch).toBeVisible();
      await expect(frustumSwitch).toBeEnabled();
      if ((await frustumSwitch.getAttribute("aria-checked")) !== "true") {
        await frustumSwitch.click();
      }
      await expect(frustumSwitch).toHaveAttribute("aria-checked", "true");
      await page.keyboard.press("Escape");
      await expect(boxPopover).toBeHidden();

      await orbit3DCanvas(page, 400, 0);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-12-02 @parity-m4 JS Extension syntax error & runtime throw isolation (代码)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/E2E controlled extension|SyntaxError|extension/i],
    });
    try {
      await create3DProject(page, request, "industrial-park", "t2-12-02", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      await select3DTreeNode(page, /办公塔楼 A/);
      const panel = getRightPanel(page);
      await panel.getByRole("tab", { name: "代码", exact: true }).first().click();

      const addScriptBtn = panel.getByRole("button", { name: "添加脚本", exact: true }).first();
      if ((await panel.locator("textarea").count()) === 0 && (await addScriptBtn.isVisible())) {
        await addScriptBtn.click();
      }
      const codeBox = panel.locator("textarea").first();
      await expect(codeBox).toBeVisible();

      // 1. Syntax error
      await codeBox.fill("local broken = {");
      await codeBox.blur();
      await expect(page.getByText(/语法|SyntaxError|解析/i).first()).toBeVisible();

      // 2. Runtime throw in mounted/ready
      await codeBox.fill(THROWING_LUA_EXTENSION_SCRIPT);
      await codeBox.blur();
      await expect(codeBox).toHaveValue(THROWING_LUA_EXTENSION_SCRIPT.replace(/^--\s*@lang:\s*lua54\r?\n/, ""));
      await exitTwin3DEditMode(page);
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 4);

      // Host 3D canvas & sibling 2D title stay alive without pageerror
      await assertCanvasNonBlank(page);
      await expect(page.getByText(/E2E controlled extension failure|扩展脚本异常|Lua 5\.4 脚本异常/).first()).toBeVisible();
      await previewDialog.getByRole("button", { name: "退出预览" }).click();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-12-03 @baseline Wrong guest password & offline cross-origin ?manifest= rejection (main.js)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/仅支持同源部署清单地址|Failed to load/i],
    });
    let pubPage: Page | null = null;
    try {
      await create3DProject(page, request, "industrial-park", "t2-12-03", { trackIds: createdIds });

      // Configure guest password via 项目 -> 项目设置... -> 访客管理
      const projectMenu = page.locator('[role="menubar"]').getByRole("menuitem", { name: /^项目/ }).first();
      await projectMenu.click();
      await page.getByRole("menuitem", { name: /项目设置/ }).first().click();
      const settingsDialog = page.getByRole("dialog").filter({ hasText: /项目设置/ }).first();
      await expect(settingsDialog).toBeVisible();

      await settingsDialog.getByText("访客管理", { exact: true }).first().click();
      const pwRow = settingsDialog.locator("div").filter({ hasText: /^访客密码验证/ }).first();
      const pwSwitch = pwRow.getByRole("switch").first();
      await pwSwitch.click();
      const pwInput = settingsDialog.getByPlaceholder("输入访客访问密码");
      await expect(pwInput).toBeVisible();
      await pwInput.fill("secret-t2");
      await settingsDialog.getByRole("button", { name: "保存设置" }).click();
      await expect(settingsDialog).toBeHidden();

      const { publishPath } = await publishCurrentProject(page);
      const env = getRuntimeEnv();

      // 1. Open published page & submit wrong password "bad"
      pubPage = await page.context().newPage();
      const pubGate = attachErrorGate(pubPage, {
        allowedConsolePatterns: [/仅支持同源部署清单地址/],
      });
      const publishUrl = publishPath.startsWith("http")
        ? publishPath
        : `${env.baseUrl}${publishPath.startsWith("/") ? "" : "/"}${publishPath}`;
      await pubPage.goto(publishUrl);
      await expect(pubPage.locator(".password-gate")).toBeVisible();
      await pubPage.locator(".password-input").fill("bad");
      await pubPage.locator('button[type="submit"].password-submit').click();

      await expect(pubPage.locator(".password-error")).toContainText("访问密码不正确，请重试。");
      await expect(pubPage.locator(".password-gate")).toBeVisible();

      // Valid password unlocks and renders 3D scene
      await pubPage.locator(".password-input").fill("secret-t2");
      await pubPage.locator('button[type="submit"].password-submit').click();
      await waitForCanvasReady(pubPage, "canvas.scene[data-engine]");
      await assertCanvasNonBlank(pubPage, "canvas.scene[data-engine]");

      // 2. Cross-origin ?manifest=https://evil.example/a.json must be blocked without fetching evil.example
      let evilRequested = false;
      await pubPage.route("https://evil.example/**", async (route) => {
        evilRequested = true;
        await route.abort();
      });
      await pubPage.goto(`${env.baseUrl}/publish/?manifest=${encodeURIComponent("https://evil.example/a.json")}`);
      await expect(pubPage.locator(".status")).toBeVisible();
      await expect(pubPage.locator(".status")).toContainText(/仅支持同源部署清单地址|场景加载失败/);
      expect(evilRequested).toBe(false);

      pubGate.assertClean();
      pubGate.detach();
      errorGate.assertClean();
    } finally {
      await pubPage?.close();
      errorGate.detach();
    }
  });

  test("T2-12-04 @parity-m1 Project validity expiration (项目有效期), 访问安全 (仅直接访问 / iframe域名白名单)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/链接已过期|frame-ancestors|403|Refused to frame/i],
    });
    let pubPage: Page | null = null;
    try {
      const proj = await create3DProject(page, request, "industrial-park", "t2-12-04", {
        trackIds: createdIds,
      });
      const { slug } = await publishCurrentProject(page);
      const env = getRuntimeEnv();

      // 1. Set expired validity timestamp and iframe allowlist via pure FlatBuffers DTPJ/DTPC
      const pastMs = Date.now() - 86_400_000;
      const pastIso = new Date(pastMs).toISOString();
      await patchDeploymentSettingsViaApi(
        request,
        proj.id,
        {
          expiresAtMs: pastMs,
          accessMode: "iframeWhitelist",
          iframeWhitelist: ["https://trusted.local"],
        },
        {
          visitorConfig: {
            validityExpiresAt: pastIso,
            accessSecurity: "iframeWhitelist",
            iframeWhitelist: ["https://trusted.local"],
          },
        },
      );
      await page.reload();
      await waitForCanvasReady(page);
      await publishCurrentProject(page);

      pubPage = await page.context().newPage();
      await pubPage.goto(`${env.baseUrl}/publish/?project=${encodeURIComponent(slug)}`);
      await expect(pubPage.getByText(/链接已过期|已失效/).first()).toBeVisible();
      await expect(pubPage.locator("canvas.scene[data-engine]")).toHaveCount(0);

      // Verify iframe allowlist / CSP header or FlatBuffers DTPJ runtime metadata
      const pubHttp = await request.get(`${env.baseUrl}/publish/?project=${encodeURIComponent(slug)}`);
      const csp = pubHttp.headers()["content-security-policy"] ?? "";
      const apiMeta = await request.get(`${env.baseUrl}/api/public/projects/${encodeURIComponent(slug)}`, {
        headers: { Accept: FLATBUFFERS_CONTENT_TYPE },
      });
      expect(apiMeta.status()).toBe(200);
      expect(apiMeta.headers()["content-type"]).toContain(FLATBUFFERS_CONTENT_TYPE);
      const dtpj = decodeDtpj(await apiMeta.body());
      const containsRuntimeText = (val: unknown, needle: string): boolean => {
        if (typeof val === "string") return val.includes(needle);
        if (Array.isArray(val)) return val.some((item) => containsRuntimeText(item, needle));
        if (val && typeof val === "object") {
          return Object.values(val).some((v) => containsRuntimeText(v, needle));
        }
        return false;
      };
      expect(csp.includes("trusted.local") || containsRuntimeText(dtpj.runtime, "trusted.local")).toBe(true);

      errorGate.assertClean();
    } finally {
      await pubPage?.close();
      errorGate.detach();
    }
  });

  test("T2-12-05 @parity-m1 Cloud Rendering 并发数 overflow redirect & Ctrl+Alt+H Chinese IME overlay (E9)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let viewer1: Page | null = null;
    let viewer2: Page | null = null;
    try {
      const proj = await create3DProject(page, request, "industrial-park", "t2-12-05", {
        trackIds: createdIds,
      });
      const env = getRuntimeEnv();

      await patchDeploymentSettingsViaApi(
        request,
        proj.id,
        {
          cloudRenderEnabled: true,
          cloudMaxConcurrency: 1,
          cloudOverflowUrl: `${env.baseUrl}/fallback`,
        },
        {
          cloudRenderSim: {
            enabled: true,
            maxConcurrency: 1,
            fallbackUrl: "/fallback",
          },
        },
      );
      await page.reload();
      await waitForCanvasReady(page);
      const { slug } = await publishCurrentProject(page);

      // Viewer 1 occupies the single slot
      viewer1 = await page.context().newPage();
      await viewer1.goto(`${env.baseUrl}/publish/?project=${encodeURIComponent(slug)}`);
      await waitForCanvasReady(viewer1, "canvas.scene[data-engine]");

      // Verify Ctrl+Alt+H toggles .viewer-bar visibility cleanly & 输入中文 IME button works
      const bar = viewer1.locator(".viewer-bar");
      await expect(bar).toHaveAttribute("data-visible", "true");
      await viewer1.keyboard.press("Control+Alt+KeyH");
      await expect(bar).toHaveAttribute("data-visible", "false");
      await viewer1.keyboard.press("Control+Alt+KeyH");
      await expect(bar).toHaveAttribute("data-visible", "true");

      const imeBtn = viewer1.getByRole("button", { name: /输入中文/ }).first();
      await expect(imeBtn).toBeVisible();
      await imeBtn.click();
      await expect(viewer1.locator('input[type="text"], textarea').last()).toBeVisible();

      // Viewer 2 exceeds concurrency=1 -> redirects to /fallback or shows concurrency banner
      viewer2 = await page.context().newPage();
      await viewer2.goto(`${env.baseUrl}/publish/?project=${encodeURIComponent(slug)}`);
      await expect
        .poll(async () => {
          const onFallback = viewer2!.url().includes("/fallback");
          const hasBanner = (await viewer2!.getByText(/并发|人数已满|fallback/i).count()) > 0;
          return onFallback || hasBanner;
        })
        .toBe(true);

      errorGate.assertClean();
    } finally {
      await viewer1?.close();
      await viewer2?.close();
      errorGate.detach();
    }
  });

  test("T2-12-06 @baseline Corrupt offline deployment FlatBuffers (.dtpj) drop & missing ?project= slug (main.js)", async ({
    page,
  }) => {
    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/404 \(Not Found\)|Failed to load resource|FlatBuffers|DTPJ|offset/i],
    });
    try {
      const env = getRuntimeEnv();

      // 1. Missing / nonexistent ?project= slug -> clean invalid link message
      await page.goto(`${env.baseUrl}/publish/?project=nonexistent-slug-999`);
      await expect(page.locator(".status")).toContainText("此项目未发布或发布链接已失效。");

      // 2. Bare /publish/ offline loader -> drop corrupt FlatBuffers .dtpj -> clean error message
      await page.goto(`${env.baseUrl}/publish/`);
      await expect(page.locator(".status")).toContainText("请使用项目发布链接打开，或导入离线部署文件。");
      const fileInput = page.locator(".offline-file-input");
      await expect(fileInput).toBeAttached();
      await fileInput.setInputFiles({
        name: "corrupt-deploy.dtpj",
        mimeType: FLATBUFFERS_CONTENT_TYPE,
        buffer: createTruncatedCorruptDtpjBuffer(),
      });

      await expect(page.locator(".status")).toContainText(/部署文件解析失败：/);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
