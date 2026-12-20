import fs from "node:fs";
import * as flatbuffers from "flatbuffers";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import * as cd from "../support/generated/canvas-document/canvas_document.js";
import * as pj from "../support/generated/published-project/published_project.js";
import {
  HEATMAP_POINTS_20,
  KIT_GLB_ASSETS,
  KIT_VIDEO_ASSETS,
  VALID_LUA_EXTENSION_SCRIPT,
  VALID_MARKERS,
  createMinimalTwinSceneV2Document,
  loadKitTemplateDecodedDtkt,
  type TwinSceneV2Document,
} from "../support/twin3dFixtures";
import {
  addChartByName,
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
  getBoardSelector,
  getFirst3DKitTemplatePath,
  getProjectViaApi,
  getRuntimeEnv,
  openChartCatalog,
  openPublishedAndWaitReady,
  orbit3DCanvas,
  patchProjectViaApi,
  publishCurrentProject,
  readTelemetryBar,
  selectChartCategory,
  selectThemeTab,
  toggleDebugTelemetryHud,
  waitForAnimationFrames,
  waitForCanvasReady,
  type CreatedProject,
  type ErrorGate,
  type ProjectDetailResult,
} from "../support/twin3dOracles";
import {
  DTCD_FILE_IDENTIFIER,
  DTPJ_FILE_IDENTIFIER,
  FLATBUFFERS_CONTENT_TYPE,
  assertFlatBuffersIdentifier,
  decodeAssetUploadFb,
  decodeDtpj,
  decodeMockRequestsFb,
  encodeRuntimeValueT,
  encodeTwinSceneDocumentFb,
  encodeTwinSceneDocumentT,
  type DecodedTwinSceneDocument,
} from "../support/flatbuffersWire";

function fbStr(value: string | Uint8Array | null | undefined, fallback = ""): string {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") return value;
  return new TextDecoder().decode(value);
}

interface ExtraBoardSpec {
  id: string;
  name: string;
  background?: string;
  twinScene: TwinSceneV2Document;
  layerId?: string;
  layerName?: string;
  presetId?: string;
  runtimeCuboids?: Array<Record<string, unknown>>;
}

interface PatchTwinBoardOptions {
  extraBoardLayers?: cd.CanvasLayerT[];
  extraRuntimeCuboids?: Array<Record<string, unknown>>;
  projectSettings?: Record<string, unknown>;
  extraBoards?: ExtraBoardSpec[];
}

function buildTextKpiLayer(opts: {
  id: string;
  name: string;
  presetId: string;
  center: [number, number, number];
  size: [number, number, number];
  color: [number, number, number];
  title: string;
  value: string;
  unit: string;
}): cd.CanvasLayerT {
  const wc = new cd.WidgetConfigT();
  wc.title = opts.title;
  wc.value = opts.value;
  wc.unit = opts.unit;
  return new cd.CanvasLayerT(
    opts.id,
    opts.name,
    null,
    cd.WidgetCategory.Text,
    opts.presetId,
    new cd.Vec3T(opts.center[0], opts.center[1], opts.center[2]),
    new cd.Vec3T(opts.size[0], opts.size[1], opts.size[2]),
    new cd.RgbT(opts.color[0], opts.color[1], opts.color[2]),
    false,
    false,
    new cd.WidgetStyleT(),
    wc,
    false,
    [],
    [],
    [],
    null,
    [],
    null,
    null,
  );
}

function buildKit3dLayer(opts: {
  id: string;
  name: string;
  presetId: string;
  center: [number, number, number];
  size: [number, number, number];
  color: [number, number, number];
  dtktBytes: Uint8Array;
  category?: cd.WidgetCategory;
}): cd.CanvasLayerT {
  return new cd.CanvasLayerT(
    opts.id,
    opts.name,
    null,
    opts.category ?? cd.WidgetCategory.ThreeD,
    opts.presetId,
    new cd.Vec3T(opts.center[0], opts.center[1], opts.center[2]),
    new cd.Vec3T(opts.size[0], opts.size[1], opts.size[2]),
    new cd.RgbT(opts.color[0], opts.color[1], opts.color[2]),
    false,
    false,
    new cd.WidgetStyleT(),
    new cd.WidgetConfigT(),
    false,
    [],
    [],
    [],
    null,
    [...opts.dtktBytes],
    null,
    null,
  );
}

async function patchTwinSceneOnFirstBoardFb(
  request: APIRequestContext,
  projectId: string,
  twinScene: TwinSceneV2Document,
  options: PatchTwinBoardOptions = {},
): Promise<ProjectDetailResult> {
  const current = await getProjectViaApi(request, projectId);
  if (!current.dtpjSnapshot) {
    throw new Error(`Project ${projectId} returned DTPC without DTPJ snapshot`);
  }

  const dtpjBb = assertFlatBuffersIdentifier(current.dtpjSnapshot, DTPJ_FILE_IDENTIFIER);
  const dtpjT = pj.PublishedProject.getRootAsPublishedProject(dtpjBb).unpack();
  const firstBoard = dtpjT.boards[0];
  if (!firstBoard) {
    throw new Error(`Project ${projectId} DTPJ missing boards[0]`);
  }

  const firstBoardId = fbStr(firstBoard.id, "board-1");
  const firstBoardName = fbStr(firstBoard.name, "看板 1");
  const firstDtcdBytes = Uint8Array.from(firstBoard.canvasSnapshot);
  const dtcdBb = assertFlatBuffersIdentifier(firstDtcdBytes, DTCD_FILE_IDENTIFIER);
  const dtcdT = cd.CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(dtcdBb).unpack();
  if (!dtcdT.activeBoard) {
    throw new Error(`Project ${projectId} board[0] DTCD missing activeBoard`);
  }

  dtcdT.activeBoard.view = cd.SceneView.Board;
  const twinSceneT = encodeTwinSceneDocumentT(twinScene);
  const camPos = twinScene.camera?.position ?? [12, 9, 14];
  const camTarget = twinScene.camera?.target ?? [0, 0.5, 0];

  let foundTwin = false;
  for (const layer of dtcdT.activeBoard.layers) {
    const presetId = fbStr(layer.presetId);
    if (
      !foundTwin &&
      (layer.twinScene !== null ||
        presetId === "3d-whaletwin" ||
        presetId.startsWith("3d-whaletwin-"))
    ) {
      foundTwin = true;
      const layerId = fbStr(layer.id, "whaletwin-main");
      const layerName = fbStr(layer.name, "鲸孪生场景");
      layer.twinScene = new cd.CanvasBoardT(
        `${layerId}-twin`,
        layerName,
        cd.SceneView.Scene,
        new cd.CameraPoseT(
          new cd.Vec3T(camPos[0], camPos[1], camPos[2]),
          new cd.Vec3T(camTarget[0], camTarget[1], camTarget[2]),
        ),
        new cd.BoardSettingsT(),
        [],
        twinSceneT,
      );
    }
  }

  if (!foundTwin) {
    const embeddedBoard = new cd.CanvasBoardT(
      `${firstBoardId}-twin`,
      "鲸孪生场景",
      cd.SceneView.Scene,
      new cd.CameraPoseT(
        new cd.Vec3T(camPos[0], camPos[1], camPos[2]),
        new cd.Vec3T(camTarget[0], camTarget[1], camTarget[2]),
      ),
      new cd.BoardSettingsT(),
      [],
      twinSceneT,
    );
    dtcdT.activeBoard.layers.unshift(
      new cd.CanvasLayerT(
        "whaletwin-main",
        "鲸孪生场景",
        null,
        cd.WidgetCategory.ThreeD,
        "3d-whaletwin",
        new cd.Vec3T(0, 0, 0),
        new cd.Vec3T(16, 1, 9),
        new cd.RgbT(0, 0.54, 1),
        false,
        false,
        new cd.WidgetStyleT(),
        new cd.WidgetConfigT(),
        false,
        [],
        [],
        [],
        embeddedBoard,
        [],
        null,
        null,
      ),
    );
  }

  if (options.extraBoardLayers && options.extraBoardLayers.length > 0) {
    dtcdT.activeBoard.layers.push(...options.extraBoardLayers);
  }

  const dtcdBuilder = new flatbuffers.Builder(4096);
  const dtcdOff = dtcdT.pack(dtcdBuilder);
  dtcdBuilder.finish(dtcdOff, DTCD_FILE_IDENTIFIER);
  const updatedFirstDtcd = dtcdBuilder.asUint8Array();

  const nextBoards: pj.PublishedBoardT[] = [
    new pj.PublishedBoardT(
      firstBoardId,
      firstBoardName,
      [...updatedFirstDtcd],
      firstBoard.textures,
    ),
  ];

  const firstRuntimeCuboids: Array<Record<string, unknown>> = [
    {
      id: "whaletwin-main",
      name: "鲸孪生场景",
      category: "3d",
      presetId: "3d-whaletwin",
      center: [0, 0, 0],
      size: [16, 1, 9],
      color: [0, 0.54, 1],
      twinScene,
    },
    ...(options.extraRuntimeCuboids ?? []),
  ];

  const nextRuntime: pj.RuntimeValueT[] = [
    encodeRuntimeValueT({
      view: "board",
      background: "#1c222a",
      settings: {
        widthPx: 1920,
        heightPx: 1080,
        displayMode: "contain",
        layoutMode: "static",
        fillColor: "#000000",
      },
      cuboids: firstRuntimeCuboids,
      ...(options.projectSettings ? { projectSettings: options.projectSettings } : {}),
    }),
  ];

  for (const extra of options.extraBoards ?? []) {
    const extraDtcd = encodeTwinSceneDocumentFb(extra.twinScene, {
      wrapInBoardLayer: true,
      boardId: extra.id,
      boardName: extra.name,
      layerId: extra.layerId ?? `${extra.id}-whaletwin`,
      layerName: extra.layerName ?? "鲸孪生",
      presetId: extra.presetId ?? "3d-whaletwin",
    });
    nextBoards.push(new pj.PublishedBoardT(extra.id, extra.name, [...extraDtcd], []));
    nextRuntime.push(
      encodeRuntimeValueT({
        view: "board",
        background: extra.background ?? "#0e1522",
        settings: {
          widthPx: 1920,
          heightPx: 1080,
          displayMode: "contain",
          layoutMode: "static",
          fillColor: "#000000",
        },
        cuboids: [
          {
            id: extra.layerId ?? `${extra.id}-whaletwin`,
            name: extra.layerName ?? "鲸孪生",
            category: "3d",
            presetId: extra.presetId ?? "3d-whaletwin",
            center: [0, 0, 0],
            size: [16, 1, 9],
            color: [0.1, 0.5, 0.9],
            twinScene: extra.twinScene,
          },
          ...(extra.runtimeCuboids ?? []),
        ],
      }),
    );
  }

  dtpjT.boards = nextBoards;
  dtpjT.runtime = nextRuntime;

  const dtpjBuilder = new flatbuffers.Builder(8192);
  const dtpjOff = dtpjT.pack(dtpjBuilder);
  dtpjBuilder.finish(dtpjOff, DTPJ_FILE_IDENTIFIER);

  return patchProjectViaApi(request, projectId, {
    name: current.meta.name,
    expectedRevision: current.meta.draftRevision,
    dtpjSnapshot: dtpjBuilder.asUint8Array(),
  });
}

async function uploadRawAssetFb(
  request: APIRequestContext,
  filePath: string,
  contentType = "application/octet-stream",
): Promise<string> {
  const env = getRuntimeEnv();
  const payload = fs.readFileSync(filePath);
  const res = await request.post(`${env.baseUrl}/api/project-assets`, {
    headers: {
      "Content-Type": contentType,
      Accept: FLATBUFFERS_CONTENT_TYPE,
    },
    data: payload,
  });
  expect(res.status(), `POST /api/project-assets failed for ${filePath}`).toBe(200);
  const asset = decodeAssetUploadFb(await res.body());
  expect(asset.url.length).toBeGreaterThan(0);
  const fetchRes = await request.get(`${env.baseUrl}${asset.url}`);
  expect(fetchRes.status(), `GET ${asset.url} failed`).toBe(200);
  expect(fetchRes.headers()["x-content-type-options"]).toBe("nosniff");
  return asset.url;
}

async function verifyPublishedFlatBuffersDtpj(
  request: APIRequestContext,
  slug: string,
): Promise<void> {
  const env = getRuntimeEnv();
  const dtpjRes = await request.get(`${env.baseUrl}/api/public/projects/${encodeURIComponent(slug)}`, {
    headers: { Accept: FLATBUFFERS_CONTENT_TYPE },
  });
  expect(dtpjRes.status()).toBe(200);
  expect(dtpjRes.headers()["content-type"]).toContain(FLATBUFFERS_CONTENT_TYPE);
  const dtpjBytes = await dtpjRes.body();
  const decoded = decodeDtpj(dtpjBytes);
  expect(decoded.name.length).toBeGreaterThan(0);
  expect(decoded.boardsLength).toBeGreaterThanOrEqual(1);
  expect(decoded.deployment === null || typeof decoded.deployment === "object").toBe(true);
  for (const board of decoded.boards) {
    expect(board.dtcd.activeBoard.id.length).toBeGreaterThan(0);
    const hasTwinOrKit =
      board.dtcd.activeBoard.twinScene !== null ||
      board.dtcd.activeBoard.layers.some((layer) => layer.twinScene !== null || layer.hasKitSnapshot);
    expect(hasTwinOrKit, `Board ${board.id} DTPJ DTCD must decode TwinScene or KitSnapshot`).toBe(true);
  }
}

async function assertStandaloneWithoutReact(pubPage: Page): Promise<void> {
  const hasReact = await pubPage.evaluate(() => {
    if (document.getElementById("root")) return true;
    return Object.keys(document.body).some(
      (k) => k.startsWith("__reactContainer") || k.startsWith("__reactFiber"),
    );
  });
  expect(hasReact, "Standalone publish runtime must not mount React").toBe(false);
}

async function saveViaToolbarAndReload(page: Page, projectId: string): Promise<void> {
  const projectMenu = page
    .locator("header")
    .getByRole("menubar")
    .getByRole("menuitem", { name: /^项目$/ })
    .first();
  await expect(projectMenu).toBeVisible();
  await projectMenu.click();

  const saveItem = page.getByRole("menuitem", { name: /保存项目\(S\)/ }).first();
  await expect(saveItem).toBeVisible();
  const disabled =
    (await saveItem.getAttribute("aria-disabled")) === "true" ||
    (await saveItem.getAttribute("data-disabled")) !== null;

  if (disabled) {
    await page.keyboard.press("Escape");
  } else {
    const patchPromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/projects/${encodeURIComponent(projectId)}`) &&
        res.request().method() === "PATCH",
      { timeout: 15_000 },
    );
    await saveItem.click();
    const res = await patchPromise;
    expect(res.status()).toBe(200);
  }

  await page.reload();
  await waitForCanvasReady(page);
  await assertCanvasNonBlank(page);
}

async function addBoard3DChart(
  page: Page,
  chartName: string,
): Promise<void> {
  await openChartCatalog(page);
  await selectThemeTab(page, "深色");
  await selectChartCategory(page, "3D图表");
  await addChartByName(page, chartName);
  const tree = page.getByRole("tree", { name: "看板图层" }).first();
  await expect(tree.getByText(chartName).first()).toBeVisible();
}

function getPersistedTwinSceneSummary(persisted: ProjectDetailResult): DecodedTwinSceneDocument {
  const board0 = persisted.dtpj?.boards[0];
  const twinLayer = board0?.dtcd?.activeBoard.layers.find((layer) => layer.twinScene !== null);
  const twinDoc = twinLayer?.twinScene ?? board0?.dtcd?.activeBoard.twinScene ?? null;
  expect(twinDoc, "Persisted project DTPJ DTCD must retain 鲸孪生 layer with TwinSceneDocument").not.toBeNull();
  return twinDoc!;
}

function getRawTwinSceneDoc(persisted: ProjectDetailResult): cd.TwinSceneDocument {
  if (!persisted.dtpjSnapshot) {
    throw new Error("Persisted project detail missing DTPJ snapshot");
  }
  const pubBb = assertFlatBuffersIdentifier(persisted.dtpjSnapshot, DTPJ_FILE_IDENTIFIER);
  const pub = pj.PublishedProject.getRootAsPublishedProject(pubBb);
  const snap = pub.boards(0)?.canvasSnapshotArray();
  if (!snap) {
    throw new Error("Persisted DTPJ board[0] missing DTCD snapshot");
  }
  const docBb = assertFlatBuffersIdentifier(snap, DTCD_FILE_IDENTIFIER);
  const doc = cd.CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(docBb);
  const active = doc.activeBoard();
  if (!active) {
    throw new Error("Persisted DTCD missing activeBoard");
  }
  const direct = active.twinScene();
  if (direct) return direct;
  for (let i = 0; i < active.layersLength(); i += 1) {
    const nested = active.layers(i)?.twinScene()?.twinScene();
    if (nested) return nested;
  }
  throw new Error("Persisted DTCD missing TwinSceneDocument");
}

async function openEditorWithSceneAndEnter3D(
  page: Page,
  request: APIRequestContext,
  project: CreatedProject,
  twinScene: TwinSceneV2Document,
  options?: PatchTwinBoardOptions,
): Promise<ProjectDetailResult> {
  const patched = await patchTwinSceneOnFirstBoardFb(request, project.id, twinScene, options);
  await page.reload();
  await waitForCanvasReady(page);
  await enterTwin3DEditMode(page, "menu");
  await waitForCanvasReady(page);
  await assertCanvasNonBlank(page);
  return patched;
}

test.describe("Tier 3 — Cross-Feature Pairwise 3D Combinations", () => {
  test.describe.configure({ timeout: 120_000 });

  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("T3-01 @parity-m3 Day/Night + Night-Only Lights/Emissive + Rain/Puddles & Snow", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const project = await create3DProject(page, request, "industrial-park", "e2e-t3-01", {
        trackIds: createdIds,
      });

      const baseDoc = createMinimalTwinSceneV2Document();
      const baseNoonRain = createMinimalTwinSceneV2Document({
        sceneSettings: {
          ...baseDoc.sceneSettings,
          worldOrigin: { adaptive: false, lon: 120.15, lat: 30.28, alt: 0 },
          dayNight: { mode: "manual", hour: 12, cycleMinutes: 24 },
          mainCameraId: "cam-main",
          light3d: { mode: "off", minGpuScore: 30 },
          quality: { aa: "msaa", msaaSamples: 4, resolutionScale: 1, disablePrepass: false },
          postProcess: {
            ...baseDoc.sceneSettings.postProcess,
            toneMapping: "aces",
            exposure: { mode: "manual", value: 1.0 },
            bloom: { enabled: true },
            ssr: { enabled: true },
            ao: { enabled: false, mode: "off" },
          },
          grid: { enabled: true, size: 100, step: 1 },
        },
        sky: {
          type: "dynamic",
          skyColor: "#87ceeb",
          sun: { intensity: 1.2, color: "#ffffff", azimuthDeg: 135, shadowsEnabled: true, cascades: 3 },
          fog: { enabled: false, density: 0.002 },
          weather: {
            weatherType: "rain",
            rainIntensity: 0.85,
            puddleIntensity: 0.8,
            windSpeed: 6,
          },
        },
        materials: [
          {
            id: "mat-road-wet",
            name: "积水沥青路面",
            kind: "pbr",
            pbr: {
              albedoColor: "#26303d",
              metallic: 0.2,
              roughness: 0.22,
              receiveWater: true,
              receiveSnow: true,
            },
          },
          {
            id: "mat-window-night",
            name: "夜间自发光幕墙",
            kind: "pbr",
            pbr: {
              albedoColor: "#60a5fa",
              metallic: 0.3,
              roughness: 0.2,
              emissiveColor: "#ffd166",
              emissiveIntensity: 35,
              emissiveNightOnly: true,
            },
          },
        ],
        nodes: [
          {
            id: "ground-road",
            name: "园区主干道",
            kind: "primitive",
            materialId: "mat-road-wet",
            position: [0, 0, 0],
            scale: [12, 0.2, 10],
            props: { shape: "plane", puddleReceiver: true, snowReceiver: true },
          },
          {
            id: "bldg-emissive",
            name: "办公塔楼A",
            kind: "primitive",
            materialId: "mat-window-night",
            nightOnly: true,
            position: [0, 1.8, -1.5],
            scale: [2.2, 3.6, 2.0],
            props: { shape: "box", emissiveColor: "#ffd166", emissiveIntensity: 35, snowReceiver: true },
          },
          {
            id: "spot-night-1",
            name: "夜间路灯聚光灯",
            kind: "spotLight",
            nightOnly: true,
            position: [-2.5, 4.5, 1.5],
            props: { intensity: 8, tyndall: 0.8, range: 14, color: "#ffcf70", target: [0, 0, 0] },
          },
        ],
      });

      await openEditorWithSceneAndEnter3D(page, request, project, baseNoonRain);
      const dayRainPng = await captureCanvasPng(page);
      const dayLum = computeCanvasMeanLuminance(dayRainPng);
      await assertCanvasAnimating(page, 600, 0.0005);

      // Transition Day/Night to 22:00 (night-only emissives & volumetric spotlight activate + reflect in wet puddles)
      const nightRain = createMinimalTwinSceneV2Document({
        ...baseNoonRain,
        sceneSettings: {
          ...baseNoonRain.sceneSettings,
          dayNight: { mode: "manual", hour: 22, cycleMinutes: 24 },
        },
      });
      await openEditorWithSceneAndEnter3D(page, request, project, nightRain);
      const nightRainPng = await captureCanvasPng(page);
      assertCanvasMutated(dayRainPng, nightRainPng, 0.01);
      const nightLum = computeCanvasMeanLuminance(nightRainPng);
      expect(nightLum.meanLuminance).not.toBe(dayLum.meanLuminance);

      // Switch weather to Snow (积雪=0.8) while maintaining night lighting
      const nightSnow = createMinimalTwinSceneV2Document({
        ...nightRain,
        sky: {
          ...nightRain.sky,
          weather: {
            weatherType: "snow",
            snowIntensity: 0.8,
            snowAccumulation: 0.8,
            windSpeed: 4,
          },
        },
      });
      await openEditorWithSceneAndEnter3D(page, request, project, nightSnow);
      const nightSnowPng = await captureCanvasPng(page);
      assertCanvasMutated(nightRainPng, nightSnowPng, 0.005);

      const persisted = await getProjectViaApi(request, project.id);
      const savedTwin = getPersistedTwinSceneSummary(persisted);
      expect(savedTwin.dayNightHour).toBe(22);

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      await verifyPublishedFlatBuffersDtpj(request, pub.slug);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;
      await assertStandaloneWithoutReact(pubPage);
      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T3-02 @parity-m3 GLTF Model + 10-Section PBR + Scene & Material SSR + Bloom/ACES", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const project = await create3DProject(page, request, "blank-3d", "e2e-t3-02", {
        trackIds: createdIds,
      });
      const glbUrl = await uploadRawAssetFb(request, KIT_GLB_ASSETS.medium176k.filePath);

      const baseDoc = createMinimalTwinSceneV2Document();
      const ssrOffDoc = createMinimalTwinSceneV2Document({
        sceneSettings: {
          ...baseDoc.sceneSettings,
          worldOrigin: { adaptive: false, lon: 120.15, lat: 30.28, alt: 0 },
          dayNight: { mode: "manual", hour: 14, cycleMinutes: 24 },
          mainCameraId: "cam-main",
          light3d: { mode: "off", minGpuScore: 30 },
          quality: { aa: "msaa", msaaSamples: 4, resolutionScale: 1, disablePrepass: false },
          postProcess: {
            ...baseDoc.sceneSettings.postProcess,
            toneMapping: "aces",
            exposure: { mode: "manual", value: 1.0 },
            bloom: { enabled: false },
            ssr: { enabled: false },
            ao: { enabled: false, mode: "off" },
          },
          grid: { enabled: true, size: 100, step: 1 },
        },
        materials: [
          {
            id: "mat-floor-ssr",
            name: "高光反射地面",
            kind: "pbr",
            pbr: { albedoColor: "#1f2937", metallic: 0.92, roughness: 0.14, ssrEnabled: true, ior: 1.51 },
          },
          {
            id: "mat-machine-metal",
            name: "金属设备材质",
            kind: "pbr",
            pbr: { albedoColor: "#94a3b8", metallic: 0.95, roughness: 0.15, ssrEnabled: true },
          },
        ],
        nodes: [
          {
            id: "floor-ssr",
            name: "反射地面",
            kind: "primitive",
            materialId: "mat-floor-ssr",
            position: [0, 0, 0],
            scale: [12, 0.1, 12],
            props: { shape: "plane" },
          },
          {
            id: "gltf-machine",
            name: "核心机台GLB",
            kind: "gltfModel",
            materialId: "mat-machine-metal",
            position: [0, 0.2, 0],
            scale: [1.5, 1.5, 1.5],
            props: { gltfUrl: glbUrl },
          },
          {
            id: "emissive-core",
            name: "高能核心",
            kind: "primitive",
            position: [0, 2.2, 0],
            scale: [0.8, 0.8, 0.8],
            props: { shape: "sphere", emissiveColor: "#38bdf8", emissiveIntensity: 50 },
          },
        ],
      });

      await openEditorWithSceneAndEnter3D(page, request, project, ssrOffDoc);
      const beforeFxPng = await captureCanvasPng(page);

      // Enable Scene SSR + Bloom + ACES (satisfying E3 + PrePass)
      const ssrOnDoc = createMinimalTwinSceneV2Document({
        ...ssrOffDoc,
        sceneSettings: {
          ...ssrOffDoc.sceneSettings,
          postProcess: {
            ...ssrOffDoc.sceneSettings.postProcess,
            toneMapping: "aces",
            exposure: { mode: "manual", value: 1.0 },
            bloom: { enabled: true, weight: 0.8 },
            ssr: { enabled: true },
            ao: { enabled: false, mode: "off" },
          },
        },
      });

      await openEditorWithSceneAndEnter3D(page, request, project, ssrOnDoc);
      const afterFxPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeFxPng, afterFxPng, 0.002);
      assertCanvasRegionMutated(beforeFxPng, afterFxPng, { xRatio: 0.2, yRatio: 0.2, wRatio: 0.6, hRatio: 0.6 }, 0.001);

      const hud = await toggleDebugTelemetryHud(page);
      await expect(hud).toBeVisible();
      const telemetry = await readTelemetryBar(page);
      expect(telemetry.rawText.length).toBeGreaterThan(0);
      await toggleDebugTelemetryHud(page);

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      await verifyPublishedFlatBuffersDtpj(request, pub.slug);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;

      const pubBefore = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      await orbit3DCanvas(pubPage, 80, -25, 'canvas[aria-label="发布场景"]');
      const pubAfter = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(pubBefore, pubAfter, 0.001);

      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T3-03 @parity-m4 Camera Fly-To + Marker Popup + 2D/3D Chart Linkage", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const env = getRuntimeEnv();
      const project = await create3DProject(page, request, "industrial-park", "e2e-t3-03", {
        trackIds: createdIds,
      });

      const twinScene = createMinimalTwinSceneV2Document({
        cameras: [
          {
            id: "cam-main",
            name: "鸟瞰相机",
            kind: "arcRotate",
            pose: { position: [12, 9, 14], target: [0, 0.7, 0] },
            fov: 45,
            near: 0.1,
            far: 5000,
            presets: [
              {
                id: "preset-b1",
                name: "B1视角",
                position: [5.5, 4.0, 5.5],
                target: [2.5, 1.5, 0.2],
                durationSec: 0.4,
              },
            ],
          },
        ],
        nodes: [
          {
            id: "marker-b1",
            name: "B1 研发中心标记",
            kind: "marker",
            position: [2.5, 2.2, 0.2],
            popup: { enabled: true, mode: "follow3d" },
            props: {
              markerId: "B1",
              popupTitle: "B1 研发中心",
              dataUrl: `${env.mockUrl}/api/mock/sales`,
            },
          },
          {
            id: "bldg-b1",
            name: "B1 研发大楼",
            kind: "primitive",
            position: [2.5, 1.0, 0.2],
            scale: [2.0, 2.0, 2.0],
            props: { shape: "box" },
          },
        ],
        interactions: [
          {
            id: "int-b1-fly",
            enabled: true,
            trigger: "markerClicked",
            targetNodeId: "marker-b1",
            action: "fly-to",
            target: "marker-b1",
            actionPayload: "durationMs=400",
            delayMs: 0,
          },
          {
            id: "int-b1-popup",
            enabled: true,
            trigger: "markerClicked",
            targetNodeId: "marker-b1",
            action: "control-popup",
            target: "marker-b1",
            delayMs: 0,
          },
          {
            id: "int-b1-param",
            enabled: true,
            trigger: "markerClicked",
            targetNodeId: "marker-b1",
            action: "update-param",
            target: "building",
            actionPayload: "B1",
            delayMs: 0,
          },
        ],
      });

      await patchTwinSceneOnFirstBoardFb(request, project.id, twinScene, {
        projectSettings: {
          params: [{ key: "building", value: "ALL", type: "string", description: "联动楼栋" }],
        },
      });
      await page.reload();
      await waitForCanvasReady(page);
      await addBoard3DChart(page, "基础3D分组柱状图");
      await saveViaToolbarAndReload(page, project.id);

      const persisted = await getProjectViaApi(request, project.id);
      const savedTwin = getPersistedTwinSceneSummary(persisted);
      expect(savedTwin.interactionsCount).toBeGreaterThanOrEqual(1);

      const pub = await publishCurrentProject(page);
      await verifyPublishedFlatBuffersDtpj(request, pub.slug);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;

      const beforeClickPng = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      await clickCanvasPoint(pubPage, 0.56, 0.45, "left", 'canvas[aria-label="发布场景"]');
      await pubPage.waitForTimeout(700);
      await waitForAnimationFrames(pubPage, 4);
      const afterClickPng = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(beforeClickPng, afterClickPng, 0.001);

      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T3-04 @parity-m4 Embedded 3D Orbit/Click in Published Mode + JS Extension Event + Project Parameter", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const project = await create3DProject(page, request, "industrial-park", "e2e-t3-04", {
        trackIds: createdIds,
      });

      const twinScene = createMinimalTwinSceneV2Document({
        nodes: [
          {
            id: "target-bldg-main",
            name: "核心主楼",
            kind: "primitive",
            selectable: true,
            position: [0, 1.5, 0],
            scale: [2.4, 3.0, 2.4],
            props: { shape: "box" },
          },
        ],
        interactions: [
          {
            id: "int-obj-click-param",
            enabled: true,
            trigger: "objectClicked",
            targetNodeId: "target-bldg-main",
            action: "update-param",
            target: "selectedBuilding",
            actionPayload: "核心主楼",
            delayMs: 0,
          },
        ],
        extensions: [
          {
            id: "ext-click-listener",
            name: "建筑点击二开联动",
            enabled: true,
            code: VALID_LUA_EXTENSION_SCRIPT,
          },
        ],
      });

      await patchTwinSceneOnFirstBoardFb(request, project.id, twinScene, {
        extraBoardLayers: [
          buildTextKpiLayer({
            id: "kpi-selected-bldg",
            name: "当前选中楼宇指标卡",
            presetId: "text-kpi",
            center: [-5.5, 0, -3.2],
            size: [4.2, 1, 1.2],
            color: [0.0, 0.65, 1.0],
            title: "选中楼宇",
            value: "{:selectedBuilding}",
            unit: "区",
          }),
        ],
        extraRuntimeCuboids: [
          {
            id: "kpi-selected-bldg",
            name: "当前选中楼宇指标卡",
            category: "text",
            presetId: "text-kpi",
            center: [-5.5, 0, -3.2],
            size: [4.2, 1, 1.2],
            color: [0.0, 0.65, 1.0],
            widgetConfig: { title: "选中楼宇", value: "{:selectedBuilding}", unit: "区" },
          },
        ],
        projectSettings: {
          params: [{ key: "selectedBuilding", value: "总览", type: "string", description: "当前选中" }],
        },
      });
      await page.reload();
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);
      await saveViaToolbarAndReload(page, project.id);

      const persisted = await getProjectViaApi(request, project.id);
      const savedTwin = getPersistedTwinSceneSummary(persisted);
      expect(savedTwin.extensionsCount).toBeGreaterThanOrEqual(1);

      const pub = await publishCurrentProject(page);
      await verifyPublishedFlatBuffersDtpj(request, pub.slug);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;

      await assertStandaloneWithoutReact(pubPage);

      const beforeOrbitPng = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      await orbit3DCanvas(pubPage, 95, -30, 'canvas[aria-label="发布场景"]');
      const afterOrbitPng = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(beforeOrbitPng, afterOrbitPng, 0.001);

      await clickCanvasPoint(pubPage, 0.5, 0.5, "left", 'canvas[aria-label="发布场景"]');
      await waitForAnimationFrames(pubPage, 5);
      const afterClickPng = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(afterOrbitPng, afterClickPng, 0.0005);

      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T3-05 @parity-m3 GIS Terrain + Flattening + 3D Tiles Monomerization + Plotting Markers/Flylines", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const env = getRuntimeEnv();
      await request.post(`${env.mockUrl}/api/mock/_requests/reset`);

      const project = await create3DProject(page, request, "blank-3d", "e2e-t3-05", {
        trackIds: createdIds,
      });

      const baseDoc = createMinimalTwinSceneV2Document();
      const gisDoc = createMinimalTwinSceneV2Document({
        cuboids: [],
        sceneSettings: {
          ...baseDoc.sceneSettings,
          worldOrigin: { adaptive: true, lon: 120.15, lat: 30.28, alt: 0 },
          dayNight: { mode: "manual", hour: 11, cycleMinutes: 24 },
          mainCameraId: "cam-main",
          light3d: { mode: "off", minGpuScore: 30 },
          quality: { aa: "msaa", msaaSamples: 4, resolutionScale: 1, disablePrepass: false },
          postProcess: {
            ...baseDoc.sceneSettings.postProcess,
            toneMapping: "aces",
            exposure: { mode: "manual", value: 1.0 },
            bloom: { enabled: false },
            ssr: { enabled: false },
            ao: { enabled: false, mode: "off" },
          },
          grid: { enabled: false, size: 100, step: 1 },
        },
        cameras: [
          {
            id: "cam-main",
            name: "GIS全景相机",
            kind: "arcRotate",
            pose: { position: [-50, 82, 118], target: [-4.0, 6.0, 4.0] },
            fov: 65,
            near: 0.1,
            far: 10000,
          },
        ],
        nodes: [
          {
            id: "gis-imagery-1",
            name: "底图影像",
            kind: "gisImagery",
            opacity: 1,
            props: {
              sourceType: "urlTemplate",
              urlTemplate: `${env.mockUrl}/api/mock/gis/tiles/{z}/{x}/{y}.png`,
              projection: "webMercator",
              maxZoom: 18,
            },
          },
          {
            id: "gis-terrain-1",
            name: "区域地形",
            kind: "gisTerrain",
            props: {
              url: `${env.mockUrl}/api/mock/gis/terrain/layer.json`,
              flattenPolygons: [
                {
                  id: "pad-1",
                  heightOffset: 5,
                  points: [
                    [120.149, 30.279, 0],
                    [120.151, 30.279, 0],
                    [120.151, 30.281, 0],
                    [120.149, 30.281, 0],
                  ],
                },
              ],
            },
          },
          {
            id: "tiles3d-1",
            name: "倾斜摄影建筑",
            kind: "tiles3d",
            props: {
              url: `${env.mockUrl}/api/mock/gis/tileset.json`,
              monomerizations: [
                {
                  id: "mono-bldg-1",
                  name: "单体化楼栋A",
                  overlayColor: "#00aaff",
                  listenHover: true,
                  flatten: true,
                  polygon: [
                    [120.1496, 30.2796, 0],
                    [120.1503, 30.2796, 0],
                    [120.1503, 30.2802, 0],
                    [120.1496, 30.2802, 0],
                  ],
                },
              ],
            },
          },
          {
            id: "markers-gis",
            name: "GIS标记点",
            kind: "marker",
            props: { records: VALID_MARKERS.slice(0, 2) },
          },
          {
            id: "flyline-gis",
            name: "楼栋飞线",
            kind: "flyline",
            props: {
              from: [120.15, 30.28, 10],
              to: [120.152, 30.281, 16.5],
              curvature: 0.4,
              thickness: 1.5,
              speed: 2,
            },
          },
        ],
      });

      await openEditorWithSceneAndEnter3D(page, request, project, gisDoc);
      await assertCanvasAnimating(page, 600, 0.0005);

      const beforeClickPng = await captureCanvasPng(page);
      await clickCanvasPoint(page, 0.5, 0.5, "left");
      const afterClickPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeClickPng, afterClickPng, 0.0003);

      const reqRes = await request.get(`${env.mockUrl}/api/mock/_requests`);
      const reqLog = decodeMockRequestsFb(await reqRes.body());
      expect(reqLog.requests.some((r) => r.path.includes("/api/mock/gis/"))).toBe(true);

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      await verifyPublishedFlatBuffersDtpj(request, pub.slug);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;
      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T3-06 @parity-m3 Kit3D city-builder + Dynamic Sky & Volumetric Clouds + Post-FX", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const kitPath = getFirst3DKitTemplatePath("star-blue");
      const { dtktBytes, decoded: kitDecoded } = loadKitTemplateDecodedDtkt(kitPath);
      expect(kitDecoded.scene3d?.widgetType).toBeTruthy();
      expect(kitDecoded.scene3d?.pieces.length ?? 0).toBeGreaterThan(0);

      const project = await create3DProject(page, request, "blank", "e2e-t3-06", {
        trackIds: createdIds,
      });

      const baseDoc = createMinimalTwinSceneV2Document();
      const twinScene = createMinimalTwinSceneV2Document({
        sceneSettings: {
          ...baseDoc.sceneSettings,
          worldOrigin: { adaptive: false, lon: 120.15, lat: 30.28, alt: 0 },
          dayNight: { mode: "manual", hour: 15, cycleMinutes: 24 },
          mainCameraId: "cam-main",
          light3d: { mode: "off", minGpuScore: 30 },
          quality: { aa: "msaa", msaaSamples: 4, resolutionScale: 1, disablePrepass: false },
          postProcess: {
            ...baseDoc.sceneSettings.postProcess,
            toneMapping: "aces",
            exposure: { mode: "manual", value: 1.0 },
            bloom: { enabled: false },
            ssr: { enabled: false },
            ao: { enabled: true, mode: "gtao" },
            dof: { enabled: true, factor: 2, focusDistance: 8, blurLevel: "medium" },
          },
          grid: { enabled: true, size: 100, step: 1 },
        },
        sky: {
          type: "dynamic",
          skyColor: "#6fb3e8",
          sun: { intensity: 1.3, color: "#ffffff", azimuthDeg: 120, shadowsEnabled: true, cascades: 3 },
          fog: { enabled: true, density: 0.0015 },
          clouds: {
            enabled: true,
            cloudType: "cumulus",
            coverage: 0.7,
            windSpeedKmh: 120,
            castShadows: true,
          },
        },
      });

      await patchTwinSceneOnFirstBoardFb(request, project.id, twinScene, {
        extraBoardLayers: [
          buildKit3dLayer({
            id: "kit-city-builder-1",
            name: "3D城市套件",
            presetId: "3d-city-builder",
            center: [0, 0, 0],
            size: [14, 1, 8],
            color: [0.16, 0.56, 0.96],
            dtktBytes,
          }),
        ],
        extraRuntimeCuboids: [
          {
            id: "kit-city-builder-1",
            name: "3D城市套件",
            category: "3d",
            presetId: "3d-city-builder",
            center: [0, 0, 0],
            size: [14, 1, 8],
            color: [0.16, 0.56, 0.96],
            kit: {
              widgetType: kitDecoded.scene3d?.widgetType ?? "widget.3d.city-builder",
              baseAssetsUrl: kitDecoded.scene3d?.baseAssetsUrl ?? "/kits/assets",
              options: kitDecoded.scene3d?.options ?? {},
              pieces: kitDecoded.scene3d?.pieces ?? [],
            },
          },
        ],
      });

      await page.reload();
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);

      // Verify volumetric clouds drift and camera orbit mutates pixels
      await assertCanvasAnimating(page, 1200, 0.0005);
      await enterTwin3DEditMode(page, "menu");
      const beforeOrbit = await captureCanvasPng(page);
      await orbit3DCanvas(page, 70, -25);
      const afterOrbit = await captureCanvasPng(page);
      assertCanvasMutated(beforeOrbit, afterOrbit, 0.001);

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      await verifyPublishedFlatBuffersDtpj(request, pub.slug);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;
      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T3-07 @parity-m3 Video Projection Fusion + PBR Receiver Material + Raycast Click", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const videoAsset = KIT_VIDEO_ASSETS.smallestAny;
      expect(videoAsset, "Verified .mp4/.webm asset must exist in backend\u200c/kits/assets").not.toBeNull();

      const project = await create3DProject(page, request, "blank-3d", "e2e-t3-07", {
        trackIds: createdIds,
      });

      const videoDoc = createMinimalTwinSceneV2Document({
        cuboids: [],
        materials: [
          {
            id: "mat-video-wall",
            name: "视频融合接收墙面",
            kind: "pbr",
            pbr: { albedoColor: "#cbd5e1", metallic: 0.1, roughness: 0.7, receiveVideoFusion: true },
          },
        ],
        nodes: [
          {
            id: "wall-receiver",
            name: "融合载体墙体",
            kind: "primitive",
            materialId: "mat-video-wall",
            selectable: true,
            position: [0, 1.5, 0],
            scale: [6, 3.2, 0.4],
            props: { shape: "box" },
          },
          {
            id: "video-proj-1",
            name: "监控视频投影",
            kind: "videoFusion",
            position: [0, 2.0, 6],
            props: {
              mode: "projection",
              targetId: "wall-receiver",
              videoUrl: videoAsset!.publicUrl,
              fov: 45,
              depthBias: 0.002,
              target: [0, 1.5, 0],
            },
          },
        ],
        interactions: [
          {
            id: "int-wall-click",
            enabled: true,
            trigger: "objectClicked",
            targetNodeId: "wall-receiver",
            action: "control-popup",
            target: "wall-receiver",
            actionPayload: "CCTV-01 实时画面",
            delayMs: 0,
          },
        ],
      });

      const videoFetchPromise = page.waitForResponse(
        (res) =>
          res.url().includes(videoAsset!.filename) &&
          (res.status() === 200 || res.status() === 206),
        { timeout: 20_000 },
      );
      await openEditorWithSceneAndEnter3D(page, request, project, videoDoc);
      await videoFetchPromise;

      // Video projection mutates wall pixels continuously across frames
      await assertCanvasAnimating(page, 700, 0.001);

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      await verifyPublishedFlatBuffersDtpj(request, pub.slug);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;

      const beforeClick = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      await clickCanvasPoint(pubPage, 0.5, 0.5, "left", 'canvas[aria-label="发布场景"]');
      const afterClick = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(beforeClick, afterClick, 0.0005);

      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T3-08 @parity-m3 Shallow-Water Simulation + Opt-Out Mesh + Procedural Terrain & Vegetation", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const project = await create3DProject(page, request, "blank-3d", "e2e-t3-08", {
        trackIds: createdIds,
      });

      const waterDoc = createMinimalTwinSceneV2Document({
        nodes: [
          {
            id: "terrain-valley",
            name: "山谷地表",
            kind: "terrain",
            position: [0, 0, 0],
            scale: [14, 2, 14],
            props: { subdivisions: 100 },
          },
          {
            id: "veg-trees-1",
            name: "谷地植被",
            kind: "vegetationBrush",
            props: {
              brushRadius: 3.5,
              density: 0.7,
              windSway: true,
              instances: [
                { position: [-4, 0.4, -3], scale: 1.0, rotationY: 0.4 },
                { position: [4, 0.4, -2.5], scale: 1.2, rotationY: 1.1 },
                { position: [-3.5, 0.4, 3.2], scale: 0.9, rotationY: 2.3 },
              ],
            },
          },
          {
            id: "obstacle-rock",
            name: "阻水礁石",
            kind: "primitive",
            position: [0.8, 0.3, 0],
            scale: [1.2, 0.9, 1.2],
            props: { shape: "sphere", shallowWaterOptOut: false },
          },
          {
            id: "sensor-probe",
            name: "水位传感器(不参与浅水)",
            kind: "primitive",
            position: [-1.2, 0.4, 0.5],
            scale: [0.35, 1.2, 0.35],
            props: { shape: "cylinder", shallowWaterOptOut: true },
          },
          {
            id: "shallow-sim-1",
            name: "浅水演进区",
            kind: "shallowWater",
            position: [0, 0.15, 0],
            scale: [10, 1, 10],
            props: {
              resolution: 64,
              foam: true,
              running: true,
              emitter: { position: [-2.5, 0.8, -2.0], flowRate: 1.5 },
            },
          },
        ],
      });

      await openEditorWithSceneAndEnter3D(page, request, project, waterDoc);
      await assertCanvasAnimating(page, 1200, 0.001);

      const persisted = await getProjectViaApi(request, project.id);
      const savedTwin = getPersistedTwinSceneSummary(persisted);
      expect(savedTwin.nodes.filter((n) => n.kind === "vegetationBrush")).toHaveLength(1);

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      await verifyPublishedFlatBuffersDtpj(request, pub.slug);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;
      await assertCanvasAnimating(pubPage, 1000, 0.0005, 'canvas[aria-label="发布场景"]');
      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T3-09 @parity-m3 Layered Floor Expand + Marker 跟随物体 + Left-Click Lift / Right-Click Reset", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const project = await create3DProject(page, request, "warehouse", "e2e-t3-09", {
        trackIds: createdIds,
      });

      const floorDoc = createMinimalTwinSceneV2Document({
        cuboids: [],
        nodes: [
          {
            id: "bldg-root",
            name: "楼栋",
            kind: "transformGroup",
            children: ["floor-1", "floor-2"],
          },
          {
            id: "floor-1",
            name: "楼层1",
            parentId: "bldg-root",
            kind: "primitive",
            position: [0, 0.5, 0],
            scale: [5, 0.8, 4],
            props: { shape: "box" },
          },
          {
            id: "floor-2",
            name: "楼层2",
            parentId: "bldg-root",
            kind: "primitive",
            position: [0, 1.6, 0],
            scale: [5, 0.8, 4],
            children: ["rack-2a"],
            props: { shape: "box" },
          },
          {
            id: "rack-2a",
            name: "货架2A",
            parentId: "floor-2",
            kind: "primitive",
            position: [-1, 0.3, 0],
            scale: [0.8, 0.6, 2.2],
            props: { shape: "box" },
          },
          {
            id: "layer-anim-1",
            name: "楼层分层动画",
            kind: "layerAnimation",
            props: {
              targetGroupId: "bldg-root",
              mode: "verticalLift",
              easing: "exponential",
              liftHeight: 2.5,
            },
          },
          {
            id: "marker-floor-2",
            name: "二楼库存标记",
            kind: "marker",
            position: [0, 2.2, 0],
            props: {
              followTarget: true,
              targetNodeId: "floor-2",
              records: [{ id: "inv-2", name: "2F-货区", value: 412 }],
            },
          },
        ],
      });

      await openEditorWithSceneAndEnter3D(page, request, project, floorDoc);
      const beforeLiftPng = await captureCanvasPng(page);

      // Left-click Floor 2 to lift floor + follow marker
      await clickCanvasPoint(page, 0.5, 0.45, "left");
      await page.waitForTimeout(600);
      const afterLiftPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeLiftPng, afterLiftPng, 0.001);

      // Right-click to reset floor + marker back to original elevation
      await clickCanvasPoint(page, 0.5, 0.45, "right");
      await page.waitForTimeout(600);
      const afterResetPng = await captureCanvasPng(page);
      assertCanvasMutated(afterLiftPng, afterResetPng, 0.001);

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      await verifyPublishedFlatBuffersDtpj(request, pub.slug);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;
      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T3-10 @parity-m3 Path Animation + Follow Camera + Distance Trigger", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const project = await create3DProject(page, request, "warehouse", "e2e-t3-10", {
        trackIds: createdIds,
      });

      const baseDoc = createMinimalTwinSceneV2Document();
      const agvDoc = createMinimalTwinSceneV2Document({
        sceneSettings: {
          ...baseDoc.sceneSettings,
          worldOrigin: { adaptive: false, lon: 120.15, lat: 30.28, alt: 0 },
          dayNight: { mode: "manual", hour: 10, cycleMinutes: 24 },
          mainCameraId: "cam-follow-agv",
          light3d: { mode: "off", minGpuScore: 30 },
          quality: { aa: "msaa", msaaSamples: 4, resolutionScale: 1, disablePrepass: false },
          postProcess: {
            ...baseDoc.sceneSettings.postProcess,
            toneMapping: "aces",
            exposure: { mode: "manual", value: 1.0 },
            bloom: { enabled: false },
            ssr: { enabled: false },
            ao: { enabled: false, mode: "off" },
          },
          grid: { enabled: true, size: 100, step: 1 },
        },
        cameras: [
          {
            id: "cam-follow-agv",
            name: "跟随相机(AGV)",
            kind: "follow",
            pose: { position: [6, 5, 8], target: [-4, 0.4, 0] },
            fov: 45,
            near: 0.1,
            far: 5000,
            followTargetId: "agv-unit",
          },
        ],
        nodes: [
          {
            id: "agv-unit",
            name: "AGV调度车",
            kind: "gltfModel",
            position: [-4, 0.3, 0],
            scale: [1, 1, 1],
            props: { gltfUrl: KIT_GLB_ASSETS.small11k.publicUrl },
          },
          {
            id: "agv-path",
            name: "AGV巡检路径",
            kind: "pathAnimation",
            props: {
              targetId: "agv-unit",
              trail: "pipeline",
              rotateAlongPath: true,
              playing: true,
              loop: true,
              speed: 3.5,
              waypoints: [
                [-4, 0.3, 0],
                [0, 0.3, 0],
                [4, 0.3, 2],
                [-4, 0.3, 2],
              ],
            },
          },
          {
            id: "dock-station",
            name: "装卸站点指示灯",
            kind: "primitive",
            position: [0.5, 0.8, 0.5],
            scale: [0.7, 1.4, 0.7],
            distanceCheck: { enabled: true, nearM: 3.0, farM: 20.0, cameraId: "cam-follow-agv" },
            props: { shape: "box", color: "#ef4444" },
          },
        ],
        interactions: [
          {
            id: "int-agv-near",
            enabled: true,
            trigger: "distanceNear",
            targetNodeId: "dock-station",
            action: "switch-state",
            target: "dock-station",
            targetStateId: "green",
            delayMs: 0,
          },
        ],
      });

      await openEditorWithSceneAndEnter3D(page, request, project, agvDoc);
      await assertCanvasAnimating(page, 900, 0.002);

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      await verifyPublishedFlatBuffersDtpj(request, pub.slug);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;
      await assertCanvasAnimating(pubPage, 900, 0.001, 'canvas[aria-label="发布场景"]');
      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T3-11 @parity-m3 Clipping Plane + Explosion Animation + Volumetric SpotLight", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const project = await create3DProject(page, request, "blank-3d", "e2e-t3-11", {
        trackIds: createdIds,
      });

      const clipExplodeDoc = createMinimalTwinSceneV2Document({
        cuboids: [],
        nodes: [
          {
            id: "assembly-root",
            name: "涡轮总成",
            kind: "transformGroup",
            children: ["leaf-housing", "leaf-rotor"],
          },
          {
            id: "leaf-housing",
            name: "外壳网格",
            parentId: "assembly-root",
            kind: "primitive",
            position: [0, 1.5, 0],
            scale: [2.2, 2.4, 2.2],
            props: { shape: "cylinder", pivot: [0, 1.5, 0], clippingEnabled: true },
          },
          {
            id: "leaf-rotor",
            name: "转子核心",
            parentId: "assembly-root",
            kind: "primitive",
            position: [0, 1.5, 1.2],
            scale: [1.0, 1.0, 1.0],
            props: { shape: "sphere", pivot: [0, 1.5, 1.2] },
          },
          {
            id: "clip-plane-1",
            name: "剖切平面",
            kind: "transformGroup",
            props: {
              clippingPlane: true,
              targetId: "leaf-housing",
              cutterOpacity: 0,
              normal: [1, 0, 0],
              offset: 0.0,
            },
          },
          {
            id: "spot-interior",
            name: "内部丁达尔聚光灯",
            kind: "spotLight",
            position: [0, 4.2, 0],
            props: { intensity: 8, tyndall: 0.8, range: 10, target: [0, 1.2, 0] },
          },
          {
            id: "explode-1",
            name: "总成爆炸动画",
            kind: "explodeAnimation",
            props: { targetGroupId: "assembly-root", distanceFactor: 2.0 },
          },
        ],
      });

      await openEditorWithSceneAndEnter3D(page, request, project, clipExplodeDoc);
      const beforeExplodePng = await captureCanvasPng(page);

      // Left-click to trigger explosion across clipping boundary, then right-click to reassemble
      await clickCanvasPoint(page, 0.5, 0.5, "left");
      await page.waitForTimeout(600);
      const afterExplodePng = await captureCanvasPng(page);
      assertCanvasMutated(beforeExplodePng, afterExplodePng, 0.001);

      await clickCanvasPoint(page, 0.5, 0.5, "right");
      await page.waitForTimeout(600);
      const afterReassemblePng = await captureCanvasPng(page);
      assertCanvasMutated(afterExplodePng, afterReassemblePng, 0.001);

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      await verifyPublishedFlatBuffersDtpj(request, pub.slug);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;
      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T3-12 @parity-m4 Cesium相机 + World Origin 原点自适应 + Lua 5.4 Extension getMountedInstance()", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const project = await create3DProject(page, request, "blank-3d", "e2e-t3-12", {
        trackIds: createdIds,
      });

      const cesiumExtScript = `
-- @lang: lua54
local CesiumExt = {}
function CesiumExt:mounted()
  local inst = self.element:get_mounted_instance()
  if inst ~= nil and type(inst.fly_to) == "function" then
    inst:fly_to({ lon = 120.155, lat = 30.285, alt = 350, headingDeg = 35, pitchDeg = -30 })
  elseif inst ~= nil and type(inst.flyTo) == "function" then
    inst.flyTo({ lon = 120.155, lat = 30.285, alt = 350, headingDeg = 35, pitchDeg = -30 })
  end
  return { cesiumReady = true }
end
return CesiumExt
      `.trim();

      const baseDoc = createMinimalTwinSceneV2Document();
      const cesiumDoc = createMinimalTwinSceneV2Document({
        sceneSettings: {
          ...baseDoc.sceneSettings,
          worldOrigin: { adaptive: true, lon: 120.15, lat: 30.28, alt: 0 },
          dayNight: { mode: "manual", hour: 13, cycleMinutes: 24 },
          mainCameraId: "cam-cesium",
          useCesiumCamera: true,
          light3d: { mode: "off", minGpuScore: 30 },
          quality: { aa: "msaa", msaaSamples: 4, resolutionScale: 1, disablePrepass: false },
          postProcess: {
            ...baseDoc.sceneSettings.postProcess,
            toneMapping: "aces",
            exposure: { mode: "manual", value: 1.0 },
            bloom: { enabled: false },
            ssr: { enabled: false },
            ao: { enabled: false, mode: "off" },
          },
          grid: { enabled: true, size: 100, step: 1 },
        },
        cameras: [
          {
            id: "cam-cesium",
            name: "Cesium相机",
            kind: "cesium",
            pose: { position: [12, 10, 14], target: [0, 0, 0] },
            fov: 45,
            near: 0.1,
            far: 50000,
          },
        ],
        extensions: [
          {
            id: "ext-cesium-fly",
            name: "Cesium飞行控制",
            enabled: true,
            code: cesiumExtScript,
          },
        ],
      });

      await openEditorWithSceneAndEnter3D(page, request, project, cesiumDoc);
      const beforeFlyPng = await captureCanvasPng(page);
      await dolly3DCanvas(page, -180);
      await orbit3DCanvas(page, 60, -20);
      const afterFlyPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeFlyPng, afterFlyPng, 0.001);

      const persisted = await getProjectViaApi(request, project.id);
      const savedTwin = getPersistedTwinSceneSummary(persisted);
      const rawTwin = getRawTwinSceneDoc(persisted);
      expect(savedTwin.mainCameraId).toBe("cam-cesium");
      expect(rawTwin.sceneSettings()?.worldOrigin()?.adaptive()).toBe(true);

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      await verifyPublishedFlatBuffersDtpj(request, pub.slug);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;
      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T3-13 @parity-m3 Auto-Exposure + Sun 10000 & Dynamic Sky + Room Culling", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const project = await create3DProject(page, request, "blank-3d", "e2e-t3-13", {
        trackIds: createdIds,
      });

      const baseDoc = createMinimalTwinSceneV2Document();
      const roomAutoExpDoc = createMinimalTwinSceneV2Document({
        sceneSettings: {
          ...baseDoc.sceneSettings,
          worldOrigin: { adaptive: false, lon: 120.15, lat: 30.28, alt: 0 },
          dayNight: { mode: "manual", hour: 12, cycleMinutes: 24 },
          mainCameraId: "cam-fps",
          light3d: { mode: "off", minGpuScore: 30 },
          quality: {
            aa: "msaa",
            msaaSamples: 4,
            resolutionScale: 1,
            disablePrepass: false,
            highColorPrecision: true,
          },
          postProcess: {
            ...baseDoc.sceneSettings.postProcess,
            toneMapping: "aces",
            exposure: { mode: "histogramAuto", value: 1.0 },
            bloom: { enabled: false },
            ssr: { enabled: false },
            ao: { enabled: false, mode: "off" },
          },
          grid: { enabled: true, size: 100, step: 1 },
        },
        sky: {
          type: "dynamic",
          skyColor: "#87ceeb",
          sun: { intensity: 10000, color: "#ffffff", azimuthDeg: 135, affectSky: true, shadowsEnabled: true, cascades: 3 },
          fog: { enabled: false, density: 0.002 },
          ibl: { source: "sky", reflectionIntensity: 1.0 },
        },
        cameras: [
          {
            id: "cam-fps",
            name: "第一人称相机",
            kind: "fps",
            pose: { position: [0, 1.7, 9], target: [0, 1.7, 0] },
            fov: 60,
            near: 0.1,
            far: 2000,
          },
        ],
        nodes: [
          {
            id: "room-enclosure",
            name: "控制室房间",
            kind: "transformGroup",
            position: [0, 2, 0],
            scale: [6, 4, 6],
            children: ["interior-console"],
            props: { isRoom: true },
          },
          {
            id: "interior-console",
            name: "室内控制台",
            parentId: "room-enclosure",
            kind: "primitive",
            position: [0, 0.8, 0],
            scale: [2.0, 1.0, 1.2],
            props: { shape: "box" },
          },
        ],
      });

      await openEditorWithSceneAndEnter3D(page, request, project, roomAutoExpDoc);
      const outsidePng = await captureCanvasPng(page);

      // Click canvas and walk forward into room with W key; wait for room un-culling & auto-exposure adaptation
      await clickCanvasPoint(page, 0.5, 0.5, "left");
      await page.keyboard.down("w");
      await page.waitForTimeout(900);
      await page.keyboard.up("w");
      await page.waitForTimeout(900);
      const insidePng = await captureCanvasPng(page);
      assertCanvasMutated(outsidePng, insidePng, 0.005);

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      await verifyPublishedFlatBuffersDtpj(request, pub.slug);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;
      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T3-14 @parity-m3 GPU Particle System + Global Wind + Heat Distortion", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const project = await create3DProject(page, request, "blank-3d", "e2e-t3-14", {
        trackIds: createdIds,
      });

      const baseDoc = createMinimalTwinSceneV2Document();
      const windZeroDoc = createMinimalTwinSceneV2Document({
        sceneSettings: {
          ...baseDoc.sceneSettings,
          worldOrigin: { adaptive: false, lon: 120.15, lat: 30.28, alt: 0 },
          dayNight: { mode: "manual", hour: 11, cycleMinutes: 24 },
          mainCameraId: "cam-main",
          light3d: { mode: "off", minGpuScore: 30 },
          quality: { aa: "msaa", msaaSamples: 4, resolutionScale: 1, disablePrepass: false },
          postProcess: {
            ...baseDoc.sceneSettings.postProcess,
            toneMapping: "aces",
            exposure: { mode: "manual", value: 1.0 },
            bloom: { enabled: false },
            ssr: { enabled: false },
            ao: { enabled: false, mode: "off" },
            heatDistortion: { enabled: true, strength: 0.25, density: 1.0, frequency: 2.0 },
          },
          grid: { enabled: true, size: 100, step: 1 },
        },
        sky: {
          ...baseDoc.sky,
          weather: { windSpeed: 0, windDirDeg: 0 },
        },
        nodes: [
          {
            id: "exhaust-particles",
            name: "GPU烟羽粒子",
            kind: "particleSystem",
            position: [0, 1.0, 0],
            props: { useGpu: true, capacity: 2000, emitter: "Cone", fluidRender: true },
          },
          {
            id: "heat-shimmer-mesh",
            name: "热浪扰动面",
            kind: "primitive",
            position: [0, 2.2, 0.5],
            scale: [3, 3, 0.1],
            props: { shape: "plane", heatDistortion: true },
          },
        ],
      });

      await openEditorWithSceneAndEnter3D(page, request, project, windZeroDoc);
      await assertCanvasAnimating(page, 600, 0.0005);
      const wind0Png = await captureCanvasPng(page);

      const wind25Doc = createMinimalTwinSceneV2Document({
        ...windZeroDoc,
        sky: {
          ...windZeroDoc.sky,
          weather: { windSpeed: 25, windDirDeg: 180 },
        },
      });

      await openEditorWithSceneAndEnter3D(page, request, project, wind25Doc);
      await page.waitForTimeout(600);
      const wind25Png = await captureCanvasPng(page);
      assertCanvasMutated(wind0Png, wind25Png, 0.001);

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      await verifyPublishedFlatBuffersDtpj(request, pub.slug);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;
      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T3-15 @parity-m4 Data-Driven Heatmap + WS Mock Stream + 3D Rose/Bar Chart", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const env = getRuntimeEnv();
      await request.post(`${env.mockUrl}/api/mock/tick/reset`);

      const project = await create3DProject(page, request, "blank-3d", "e2e-t3-15", {
        trackIds: createdIds,
      });

      const heatmapDoc = createMinimalTwinSceneV2Document({
        nodes: [
          {
            id: "heatmap-3d-bars",
            name: "实时3D柱状热力图",
            kind: "heatmap",
            position: [0, 0.1, 0],
            scale: [8, 1, 8],
            props: { renderMode: "bar3d", maxHeight: 12, points: HEATMAP_POINTS_20 },
          },
        ],
        dataBindings: [
          {
            id: "bind-ws-heatmap",
            targetNodeId: "heatmap-3d-bars",
            mode: "space",
            sourceId: "ds-ws-tick",
            fieldMap: { value: "value" },
            tweenMs: 300,
            microScript: "{:value} * 1.5",
          },
        ],
      });

      await patchTwinSceneOnFirstBoardFb(request, project.id, heatmapDoc, {
        projectSettings: {
          dataSources: [
            {
              id: "ds-ws-tick",
              name: "WS实时流",
              type: "ws",
              endpoint: env.wsMockUrl,
              refreshSec: 1,
            },
          ],
        },
      });
      await page.reload();
      await waitForCanvasReady(page);
      await addBoard3DChart(page, "基础3D玫瑰图");
      await saveViaToolbarAndReload(page, project.id);

      const pub = await publishCurrentProject(page);
      await verifyPublishedFlatBuffersDtpj(request, pub.slug);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;

      const t0Png = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      await pubPage.waitForTimeout(1700);
      await waitForAnimationFrames(pubPage, 4);
      const t1Png = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(t0Png, t1Png, 0.0003);

      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T3-16 @parity-m1 Light-3D Pre-Render + Interactive Plotting Markers + Multi-Board Carousel", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const project = await create3DProject(page, request, "industrial-park", "e2e-t3-16", {
        trackIds: createdIds,
      });

      const baseDoc = createMinimalTwinSceneV2Document();
      const board1Twin = createMinimalTwinSceneV2Document({
        sceneSettings: {
          ...baseDoc.sceneSettings,
          // Align ENU origin altitude so mk-101 (alt=10 -> ENU [0, 1.4, 0]) projects its base to
          // (720, 411.7) and [0..1.4m] quad across y=349.1..411.7, placing click (0.5, 0.45)=(720, 405)
          // squarely inside both the quad and 18px hit radius under camera [12, 9, 14] -> [0, 0.5, 0].
          worldOrigin: { adaptive: false, lon: 120.15, lat: 30.28, alt: 8.6 },
          dayNight: { mode: "manual", hour: 10, cycleMinutes: 24 },
          mainCameraId: "cam-main",
          light3d: { mode: "on", minGpuScore: 30 },
          quality: { aa: "msaa", msaaSamples: 4, resolutionScale: 1, disablePrepass: false },
          postProcess: {
            ...baseDoc.sceneSettings.postProcess,
            toneMapping: "aces",
            exposure: { mode: "manual", value: 1.0 },
            bloom: { enabled: false },
            ssr: { enabled: false },
            ao: { enabled: false, mode: "off" },
          },
          grid: { enabled: true, size: 100, step: 1 },
        },
        nodes: [
          {
            id: "mk-light3d-1",
            name: "轻3D交互标绘点",
            kind: "marker",
            props: { records: VALID_MARKERS.slice(0, 3) },
          },
        ],
      });

      const board2Twin = createMinimalTwinSceneV2Document({
        background: "#0e1522",
        sceneSettings: {
          ...board1Twin.sceneSettings,
          light3d: { mode: "on", minGpuScore: 30 },
        },
        nodes: [
          {
            id: "city-tower-2",
            name: "地标主塔",
            kind: "primitive",
            position: [0, 2.4, 0],
            scale: [1.8, 4.8, 1.8],
            props: { shape: "box" },
          },
        ],
      });

      const initialProject = await getProjectViaApi(request, project.id);
      const homeBoardId = initialProject.dtpj?.boards[0]?.id ?? "board-1";
      await patchTwinSceneOnFirstBoardFb(request, project.id, board1Twin, {
        extraBoards: [
          {
            id: "board-city-2",
            name: "看板 2 · 城市视图",
            background: "#0e1522",
            twinScene: board2Twin,
            layerId: "whaletwin-city-2",
            layerName: "鲸孪生 · 城市视图",
            presetId: "3d-whaletwin-city",
          },
        ],
        projectSettings: {
          demoOrder: {
            mode: "auto",
            boardIds: [homeBoardId, "board-city-2"],
            intervalSec: 3,
            loop: true,
          },
        },
      });
      await page.reload();
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);
      await saveViaToolbarAndReload(page, project.id);

      const pub = await publishCurrentProject(page);
      await verifyPublishedFlatBuffersDtpj(request, pub.slug);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;

      const boardSelect = getBoardSelector(pubPage);
      await expect(boardSelect).toBeVisible();
      const board1Png = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');

      // Click interactive plotting marker in Light-3D mode
      await clickCanvasPoint(pubPage, 0.5, 0.45, "left", 'canvas[aria-label="发布场景"]');
      await waitForAnimationFrames(pubPage, 3);
      const afterMarkerClickPng = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(board1Png, afterMarkerClickPng, 0.0003);

      // Switch to Board 2 via multi-board selector / carousel
      await boardSelect.selectOption({ index: 1 });
      await waitForAnimationFrames(pubPage, 6);
      const board2Png = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(afterMarkerClickPng, board2Png, 0.002);

      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T3-17 @parity-m3 Practice Building Floor DrawerPull Switching + 2D/3D Dual-Elevator Linkage & Collapse Toggle in /publish/", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const project = await create3DProject(page, request, "warehouse", "e2e-t3-15-elevator", {
        trackIds: createdIds,
      });

      const floorPitch = 2.8;
      const topShaftY = 12.6;
      const passengerX = -2.4;
      const freightX = 2.4;
      const shaftZ = 3.35;
      const floorNodes = [1, 2, 3, 4].map((floorNum, i) => {
        const baseY = Number((0.9 + i * floorPitch).toFixed(2));
        return {
          id: `practice-bldg-1-f${floorNum}`,
          name: `一幢 F${floorNum}`,
          parentId: "practice-bldg-1",
          kind: "primitive" as const,
          position: [0, baseY, 0] as [number, number, number],
          scale: [1, 1, 1] as [number, number, number],
          props: {
            shape: "box",
            width: 8.4,
            height: 2.3,
            depth: 6.4,
            floorIndex: floorNum,
            basePosition: [0, baseY, 0],
          },
        };
      });

      const practiceDoc = createMinimalTwinSceneV2Document({
        cuboids: [],
        cameras: [
          {
            id: "cam-main",
            name: "主视角",
            kind: "arcRotate",
            pose: { position: [14, 10, 18], target: [0, 4.8, 0] },
            fov: 45,
            near: 0.1,
            far: 5000,
          },
        ],
        nodes: [
          {
            id: "practice-bldg-1",
            name: "一幢",
            kind: "transformGroup",
            position: [0, 0, 0],
            children: [
              "practice-bldg-1-f1",
              "practice-bldg-1-f2",
              "practice-bldg-1-f3",
              "practice-bldg-1-f4",
              "practice-bldg-1-layer-anim",
            ],
            props: {
              practiceTemplate: "building-floor-elevator",
              floorCount: 4,
              animationStyle: "drawer",
              expanded: false,
            },
          },
          ...floorNodes,
          {
            id: "practice-bldg-1-layer-anim",
            name: "一幢分层动画",
            parentId: "practice-bldg-1",
            kind: "layerAnimation",
            props: {
              enable: true,
              allowClick: true,
              clickAnimEnabled: true,
              targetBuildingId: "practice-bldg-1",
              floorBindings: [
                "practice-bldg-1-f1",
                "practice-bldg-1-f2",
                "practice-bldg-1-f3",
                "practice-bldg-1-f4",
              ],
              selectMode: "drawerPull",
              expandSpeed: 3.0,
              collapseSpeed: 3.0,
              expandDistance: 2.2,
              selectSpeed: 5.0,
              resetSpeed: 5.0,
              selectDistance: 2.2,
              pullDistanceXz: [0, 4.2],
              initialExpand: false,
            },
          },
          {
            id: "practice-elev-passenger-cab",
            name: "1号客梯箱",
            kind: "primitive",
            position: [passengerX, 3.7, shaftZ],
            props: {
              shape: "box",
              width: 1.35,
              height: 1.7,
              depth: 1.25,
              elevatorKind: "passenger",
              currentFloor: 2,
              currentFloorLabel: "02F",
              elevatorStatus: "stopped",
            },
          },
          {
            id: "practice-elev-passenger-line",
            name: "1号客梯装饰实线",
            kind: "streamer",
            position: [0, 0, 0],
            props: {
              kitPieceType: "solid-line",
              color: "#a855f7",
              width: 0.08,
              points: [
                [passengerX, topShaftY, shaftZ],
                [passengerX, 4.55, shaftZ],
              ],
            },
          },
          {
            id: "practice-elev-freight-cab",
            name: "2号货梯箱",
            kind: "primitive",
            position: [freightX, 6.5, shaftZ],
            props: {
              shape: "box",
              width: 1.55,
              height: 1.8,
              depth: 1.35,
              elevatorKind: "freight",
              currentFloor: 3,
              currentFloorLabel: "03F",
              elevatorStatus: "stopped",
            },
          },
          {
            id: "practice-elev-freight-line",
            name: "2号货梯装饰实线",
            kind: "streamer",
            position: [0, 0, 0],
            props: {
              kitPieceType: "solid-line",
              color: "#22c55e",
              width: 0.08,
              points: [
                [freightX, topShaftY, shaftZ],
                [freightX, 7.4, shaftZ],
              ],
            },
          },
        ],
      });

      const patched = await openEditorWithSceneAndEnter3D(page, request, project, practiceDoc);
      const previewBoardId = patched.dtpjSnapshot
        ? (decodeDtpj(patched.dtpjSnapshot).boards[0]?.id ?? "board-1")
        : "board-1";
      const restEditPng = await captureCanvasPng(page);

      // Left-click lower floor then upper floor in DrawerPull mode, then right-click reset
      await clickCanvasPoint(page, 0.5, 0.54, "left");
      await page.waitForTimeout(650);
      const afterPull1Png = await captureCanvasPng(page);
      assertCanvasMutated(restEditPng, afterPull1Png, 0.001);

      await clickCanvasPoint(page, 0.5, 0.42, "left");
      await page.waitForTimeout(650);
      const afterPull2Png = await captureCanvasPng(page);
      assertCanvasMutated(afterPull1Png, afterPull2Png, 0.001);

      await clickCanvasPoint(page, 0.5, 0.5, "right");
      await page.waitForTimeout(700);
      const afterResetPng = await captureCanvasPng(page);
      assertCanvasMutated(afterPull2Png, afterResetPng, 0.001);

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      await verifyPublishedFlatBuffersDtpj(request, pub.slug);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;

      const sendElevatorCmd = async (command: string) => {
        await pubPage!.evaluate(
          ({ slug, cmd }) => {
            const ch = new BroadcastChannel(`shanhaibi:app-remote:${slug}`);
            ch.postMessage({
              role: "controller",
              roomId: slug,
              command: { type: "elevatorCommand", command: cmd },
            });
            ch.close();
          },
          { slug: pub.slug, cmd: command },
        );
        await pubPage!.waitForTimeout(550);
        await waitForAnimationFrames(pubPage!, 4);
      };

      const pubBasePng = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');

      // 1. Move passenger cab from 02F -> 04F
      await sendElevatorCmd("04F");
      const pubFloor4Png = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(pubBasePng, pubFloor4Png, 0.0005);

      // 2. Toggle 分层展开 -> expands / pulls 04F without double-offset
      await sendElevatorCmd("分层展开");
      const pubExpandedPng = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(pubFloor4Png, pubExpandedPng, 0.001);

      // 3. Toggle 分层展开 AGAIN -> must collapse back cleanly (verifies patched state persistence!)
      await sendElevatorCmd("分层展开");
      const pubCollapsedPng = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(pubExpandedPng, pubCollapsedPng, 0.001);

      // 4. Descend passenger cab from 04F -> 01F
      await sendElevatorCmd("01F");
      const pubFloor1Png = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(pubCollapsedPng, pubFloor1Png, 0.0005);

      // 5. Editor Preview (ProjectPreview.tsx): verify consecutive elevator commands +
      //    subsequent 3D node visibility patch (dt:layer-visibility) without reverting.
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible({ timeout: 15_000 });
      await waitForAnimationFrames(page, 8);
      await page.waitForTimeout(500);

      const sendPreviewElevatorCmd = async (command: string) => {
        await page.evaluate(
          ({ roomId, cmd }) => {
            const ch = new BroadcastChannel(`shanhaibi:app-remote:${roomId}`);
            ch.postMessage({
              role: "controller",
              roomId,
              command: { type: "elevatorCommand", command: cmd },
            });
            ch.close();
          },
          { roomId: previewBoardId, cmd: command },
        );
        await page.waitForTimeout(550);
        await waitForAnimationFrames(page, 4);
      };

      const prevBasePng = await captureCanvasPng(page);
      await sendPreviewElevatorCmd("04F");
      const prevFloor4Png = await captureCanvasPng(page);
      assertCanvasMutated(prevBasePng, prevFloor4Png, 0.0005);

      await sendPreviewElevatorCmd("分层展开");
      const prevExpandedPng = await captureCanvasPng(page);
      assertCanvasMutated(prevFloor4Png, prevExpandedPng, 0.001);

      await page.evaluate(() => {
        window.dispatchEvent(
          new CustomEvent("dt:layer-visibility", {
            detail: { targetId: "practice-bldg-1-f4", hidden: true },
          }),
        );
      });
      await page.waitForTimeout(350);
      await waitForAnimationFrames(page, 4);
      const prevF4HiddenPng = await captureCanvasPng(page);
      assertCanvasMutated(prevExpandedPng, prevF4HiddenPng, 0.001);

      await sendPreviewElevatorCmd("分层展开");
      const prevCollapsedPng = await captureCanvasPng(page);
      assertCanvasMutated(prevF4HiddenPng, prevCollapsedPng, 0.001);

      await previewDialog.getByRole("button", { name: "退出预览" }).click();

      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T3-18 @parity-m3 Standalone 3D Board Direct Preview (?preview=standalone) + /publish/ updatedStandaloneTwin & Script Dirty-Node Preservation Across Data Refresh", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const env = getRuntimeEnv();
      const project = await create3DProject(page, request, "blank-3d", "e2e-t3-18-standalone", {
        trackIds: createdIds,
      });

      const current = await getProjectViaApi(request, project.id);
      if (!current.dtpjSnapshot) {
        throw new Error(`Project ${project.id} missing DTPJ snapshot`);
      }
      const dtpjBb = assertFlatBuffersIdentifier(current.dtpjSnapshot, DTPJ_FILE_IDENTIFIER);
      const dtpjT = pj.PublishedProject.getRootAsPublishedProject(dtpjBb).unpack();
      const firstBoard = dtpjT.boards[0]!;
      const firstBoardId = fbStr(firstBoard.id, "board-1");
      const firstBoardName = fbStr(firstBoard.name, "独立3D看板");
      const dtcdBb = assertFlatBuffersIdentifier(
        Uint8Array.from(firstBoard.canvasSnapshot),
        DTCD_FILE_IDENTIFIER,
      );
      const dtcdT = cd.CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(dtcdBb).unpack();

      const floorPitch = 2.8;
      const topShaftY = 12.6;
      const passengerX = -2.4;
      const freightX = 2.4;
      const shaftZ = 3.35;
      const floorNodes = [1, 2, 3, 4].map((floorNum, i) => {
        const baseY = Number((0.9 + i * floorPitch).toFixed(2));
        return {
          id: `practice-bldg-1-f${floorNum}`,
          name: `一幢 F${floorNum}`,
          parentId: "practice-bldg-1",
          kind: "primitive" as const,
          position: [0, baseY, 0] as [number, number, number],
          scale: [1, 1, 1] as [number, number, number],
          props: {
            shape: "box",
            width: 8.4,
            height: 2.3,
            depth: 6.4,
            floorIndex: floorNum,
            basePosition: [0, baseY, 0],
          },
        };
      });

      const standaloneDoc = createMinimalTwinSceneV2Document({
        cuboids: [],
        cameras: [
          {
            id: "cam-main",
            name: "主视角",
            kind: "arcRotate",
            pose: { position: [0, 9, 24], target: [0, 4.2, 0] },
            fov: 45,
            near: 0.1,
            far: 5000,
          },
        ],
        materials: [
          {
            id: "mat-script-box",
            name: "脚本方块材质",
            kind: "pbr",
            pbr: { albedoColor: "#ef4444", roughness: 0.35, metallic: 0.15, alpha: 1.0 },
          },
        ],
        nodes: [
          {
            id: "practice-bldg-1",
            name: "一幢",
            kind: "transformGroup",
            position: [0, 0, 0],
            children: [
              "practice-bldg-1-f1",
              "practice-bldg-1-f2",
              "practice-bldg-1-f3",
              "practice-bldg-1-f4",
              "practice-bldg-1-layer-anim",
            ],
            props: {
              practiceTemplate: "building-floor-elevator",
              floorCount: 4,
              animationStyle: "drawer",
              expanded: false,
            },
          },
          ...floorNodes,
          {
            id: "practice-bldg-1-layer-anim",
            name: "一幢分层动画",
            parentId: "practice-bldg-1",
            kind: "layerAnimation",
            props: {
              enable: true,
              allowClick: true,
              clickAnimEnabled: true,
              targetBuildingId: "practice-bldg-1",
              floorBindings: [
                "practice-bldg-1-f1",
                "practice-bldg-1-f2",
                "practice-bldg-1-f3",
                "practice-bldg-1-f4",
              ],
              selectMode: "drawerPull",
              expandSpeed: 3.0,
              collapseSpeed: 3.0,
              expandDistance: 2.2,
              selectSpeed: 5.0,
              resetSpeed: 5.0,
              selectDistance: 2.2,
              pullDistanceXz: [0, 4.2],
              initialExpand: false,
            },
          },
          {
            id: "practice-elev-passenger-cab",
            name: "1号客梯箱",
            kind: "primitive",
            position: [passengerX, 3.7, shaftZ],
            props: {
              shape: "box",
              width: 1.35,
              height: 1.7,
              depth: 1.25,
              elevatorKind: "passenger",
              currentFloor: 2,
              currentFloorLabel: "02F",
              elevatorStatus: "stopped",
            },
          },
          {
            id: "practice-elev-passenger-line",
            name: "1号客梯装饰实线",
            kind: "streamer",
            position: [0, 0, 0],
            props: {
              kitPieceType: "solid-line",
              color: "#a855f7",
              width: 0.08,
              points: [
                [passengerX, topShaftY, shaftZ],
                [passengerX, 4.55, shaftZ],
              ],
            },
          },
          {
            id: "practice-elev-freight-cab",
            name: "2号货梯箱",
            kind: "primitive",
            position: [freightX, 6.5, shaftZ],
            props: {
              shape: "box",
              width: 1.55,
              height: 1.8,
              depth: 1.35,
              elevatorKind: "freight",
              currentFloor: 3,
              currentFloorLabel: "03F",
              elevatorStatus: "stopped",
            },
          },
          {
            id: "practice-elev-freight-line",
            name: "2号货梯装饰实线",
            kind: "streamer",
            position: [0, 0, 0],
            props: {
              kitPieceType: "solid-line",
              color: "#22c55e",
              width: 0.08,
              points: [
                [freightX, topShaftY, shaftZ],
                [freightX, 7.4, shaftZ],
              ],
            },
          },
          {
            id: "standalone-script-box",
            name: "脚本变更测试盒",
            kind: "primitive",
            materialId: "mat-script-box",
            position: [-8.5, 2.0, 0],
            scale: [2.6, 2.6, 2.6],
            props: { shape: "box", width: 1, height: 1, depth: 1 },
          },
        ],
        extensions: [
          {
            id: "ext-standalone-script-move",
            targetNodeId: "standalone-script-box",
            name: "mounted-move-standalone-box",
            enabled: true,
            code: `
-- @lang: lua54
local MoveStandaloneExt = {}
function MoveStandaloneExt:mounted()
  self.element:set_option("position", { 8.5, 2.0, 0 })
  Extension.emit("t3_18_script_moved", {})
end
return MoveStandaloneExt
            `.trim(),
          },
        ],
      });

      // Encode board[0] directly as un-wrapped SceneView.Scene (NO whaletwin-main layer!)
      dtcdT.activeBoard!.view = cd.SceneView.Scene;
      dtcdT.activeBoard!.camera = new cd.CameraPoseT(
        new cd.Vec3T(0, 9, 24),
        new cd.Vec3T(0, 4.2, 0),
      );
      dtcdT.activeBoard!.layers = [];
      dtcdT.activeBoard!.twinScene = encodeTwinSceneDocumentT(standaloneDoc);

      const dtcdBuilder = new flatbuffers.Builder(8192);
      dtcdBuilder.finish(dtcdT.pack(dtcdBuilder), DTCD_FILE_IDENTIFIER);
      const updatedFirstDtcd = dtcdBuilder.asUint8Array();

      dtpjT.boards = [
        new pj.PublishedBoardT(
          firstBoardId,
          firstBoardName,
          [...updatedFirstDtcd],
          firstBoard.textures,
        ),
      ];
      dtpjT.runtime = [
        encodeRuntimeValueT({
          ...standaloneDoc,
          view: "scene",
          camera: { position: [0, 9, 24], target: [0, 4.2, 0] },
          cuboids: [],
        }),
      ];

      const dtpjBuilder = new flatbuffers.Builder(8192);
      dtpjBuilder.finish(dtpjT.pack(dtpjBuilder), DTPJ_FILE_IDENTIFIER);
      const standaloneDtpjBytes = dtpjBuilder.asUint8Array();

      await patchProjectViaApi(request, project.id, {
        name: current.meta.name,
        expectedRevision: current.meta.draftRevision,
        dtpjSnapshot: standaloneDtpjBytes,
      });

      // 1. Direct browser preview of un-wrapped standalone 3D board (`ProjectPreview.tsx`)
      await page.addInitScript(() => {
        window.addEventListener("dt:dev-event", (ev) => {
          const detail = (ev as CustomEvent<{ eventName?: string } | undefined>).detail;
          if (detail?.eventName === "t3_18_script_moved") {
            (window as unknown as { __t3_18_script_moved?: boolean }).__t3_18_script_moved = true;
          }
        });
      });
      await page.goto(`${env.baseUrl}/editor/${project.id}?preview=standalone`);
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible({ timeout: 15_000 });
      await waitForCanvasReady(page);
      await waitForAnimationFrames(page, 10);
      await assertCanvasNonBlank(page);

      // Verify mounted extension mutated standalone-script-box via updateTwinScene("__scene__", ...)
      await expect
        .poll(() => page.evaluate(() => Boolean((window as { __t3_18_script_moved?: boolean }).__t3_18_script_moved)), {
          timeout: 10_000,
        })
        .toBe(true);

      const sendStandalonePreviewCmd = async (command: string) => {
        await page.evaluate(
          ({ roomId, cmd }) => {
            const ch = new BroadcastChannel(`shanhaibi:app-remote:${roomId}`);
            ch.postMessage({
              role: "controller",
              roomId,
              command: { type: "elevatorCommand", command: cmd },
            });
            ch.close();
          },
          { roomId: firstBoardId, cmd: command },
        );
        await page.waitForTimeout(550);
        await waitForAnimationFrames(page, 4);
      };

      const baseStandalonePng = await captureCanvasPng(page);
      await sendStandalonePreviewCmd("04F");
      const floor4StandalonePng = await captureCanvasPng(page);
      assertCanvasMutated(baseStandalonePng, floor4StandalonePng, 0.0004);

      await sendStandalonePreviewCmd("分层展开");
      const expandedStandalonePng = await captureCanvasPng(page);
      assertCanvasMutated(floor4StandalonePng, expandedStandalonePng, 0.001);

      await sendStandalonePreviewCmd("分层展开");
      const collapsedStandalonePng = await captureCanvasPng(page);
      assertCanvasMutated(expandedStandalonePng, collapsedStandalonePng, 0.001);

      await sendStandalonePreviewCmd("01F");
      const floor1StandalonePng = await captureCanvasPng(page);
      assertCanvasMutated(collapsedStandalonePng, floor1StandalonePng, 0.0004);

      // Trigger fresh data reload while standalone-script-box is script-mutated AND elevator nodes are dirty:
      // Neither script-mutated node nor elevator cab may revert!
      await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent("dt:refresh-data"));
      });
      await page.waitForTimeout(750);
      await waitForAnimationFrames(page, 6);
      const afterRefreshPng = await captureCanvasPng(page);
      // Compare region where script-box started (-8.5 on left) vs where it moved (+8.5 on right)
      const { PNG } = await import("pngjs");
      const beforeImg = PNG.sync.read(floor1StandalonePng);
      const afterImg = PNG.sync.read(afterRefreshPng);
      let diffPixels = 0;
      const total = beforeImg.width * beforeImg.height;
      for (let i = 0; i < beforeImg.data.length; i += 4) {
        const dr = Math.abs((beforeImg.data[i] ?? 0) - (afterImg.data[i] ?? 0));
        const dg = Math.abs((beforeImg.data[i + 1] ?? 0) - (afterImg.data[i + 1] ?? 0));
        const db = Math.abs((beforeImg.data[i + 2] ?? 0) - (afterImg.data[i + 2] ?? 0));
        if (dr + dg + db > 24) diffPixels += 1;
      }
      expect(diffPixels / total).toBeLessThan(0.002);

      // 2. Direct /publish/ of un-wrapped standalone 3D board (`publishedBoard.ts` updatedStandaloneTwin)
      const refreshed = await getProjectViaApi(request, project.id);
      const pubRes = await request.post(`${env.baseUrl}/api/projects/${project.id}/publish`, {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          "x-expected-published-hash": "none",
        },
        data: Buffer.from(refreshed.dtpjSnapshot!),
      });
      expect(pubRes.status()).toBe(200);
      const pubMeta = await getProjectViaApi(request, project.id);
      const pubSlug = pubMeta.meta.publishedSlug;
      expect(pubSlug).toBeTruthy();

      const opened = await openPublishedAndWaitReady(context, `/publish/${pubSlug}`, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;

      const pubBasePng = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      await pubPage.evaluate(
        ({ slug }) => {
          const ch = new BroadcastChannel(`shanhaibi:app-remote:${slug}`);
          ch.postMessage({
            role: "controller",
            roomId: slug,
            command: { type: "elevatorCommand", command: "04F" },
          });
          ch.close();
        },
        { slug: pubSlug! },
      );
      await pubPage.waitForTimeout(550);
      await waitForAnimationFrames(pubPage, 4);
      const pub4fPng = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(pubBasePng, pub4fPng, 0.0004);

      await pubPage.evaluate(
        ({ slug }) => {
          const ch = new BroadcastChannel(`shanhaibi:app-remote:${slug}`);
          ch.postMessage({
            role: "controller",
            roomId: slug,
            command: { type: "elevatorCommand", command: "分层展开" },
          });
          ch.close();
        },
        { slug: pubSlug! },
      );
      await pubPage.waitForTimeout(550);
      await waitForAnimationFrames(pubPage, 4);
      const pubExpPng = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(pub4fPng, pubExpPng, 0.001);

      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });
});
