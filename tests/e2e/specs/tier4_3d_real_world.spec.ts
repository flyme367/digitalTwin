import fs from "node:fs";
import * as flatbuffers from "flatbuffers";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import * as cd from "../support/generated/canvas-document/canvas_document.js";
import * as ch from "../support/generated/chart/chart.js";
import * as pj from "../support/generated/published-project/published_project.js";
import {
  HEATMAP_POINTS_20,
  KIT_GLB_ASSETS,
  KIT_HDR_ASSETS,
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
  exportAndLoadOfflineDeployment,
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
  encodeDeploymentSettingsT,
  encodeRuntimeValueT,
  encodeTwinSceneDocumentT,
  type DecodedTwinSceneDocument,
  type DeploymentSettingsData,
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
  layerCenter?: [number, number, number];
  layerSize?: [number, number, number];
  layerColor?: [number, number, number];
  extraLayers?: cd.CanvasLayerT[];
  extraRuntimeCuboids?: Array<Record<string, unknown>>;
}

interface PatchProjectBoardsOptions {
  extraBoardLayers?: cd.CanvasLayerT[];
  extraRuntimeCuboids?: Array<Record<string, unknown>>;
  extraBoards?: ExtraBoardSpec[];
  projectSettings?: Record<string, unknown>;
  deployment?: DeploymentSettingsData;
  replaceFirstBoardCuboids?: boolean;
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

function buildChartSnapshotDtch(
  layout: ch.ChartLayout,
  rows: Array<{ label: string; value: number }>,
): number[] {
  const snap = new ch.ChartSnapshotT(
    layout,
    rows.map((r) => {
      const row = new ch.ChartRowT();
      row.label = r.label;
      row.values = [r.value];
      return row;
    }),
    [new ch.ChartSeriesT("数值", 0x38a2f4ff)],
    [0x38a2f4ff, 0x42d3c1ff, 0xffb653ff],
    new ch.ChartStyleT(),
  );
  const builder = new flatbuffers.Builder(512);
  const off = snap.pack(builder);
  builder.finish(off, "DTCH");
  return [...builder.asUint8Array()];
}

function buildChartLayer(opts: {
  id: string;
  name: string;
  presetId: string;
  center: [number, number, number];
  size: [number, number, number];
  color: [number, number, number];
  layout: ch.ChartLayout;
  rows: Array<{ label: string; value: number }>;
}): cd.CanvasLayerT {
  return new cd.CanvasLayerT(
    opts.id,
    opts.name,
    null,
    cd.WidgetCategory.ThreeD,
    opts.presetId,
    new cd.Vec3T(opts.center[0], opts.center[1], opts.center[2]),
    new cd.Vec3T(opts.size[0], opts.size[1], opts.size[2]),
    new cd.RgbT(opts.color[0], opts.color[1], opts.color[2]),
    false,
    false,
    new cd.WidgetStyleT(),
    new cd.WidgetConfigT(),
    true,
    buildChartSnapshotDtch(opts.layout, opts.rows),
    [],
    [],
    null,
    [],
    null,
    null,
  );
}

function buildBoardDtcdBytes(opts: {
  boardId: string;
  boardName: string;
  twinScene: TwinSceneV2Document;
  layerId: string;
  layerName: string;
  presetId: string;
  center: [number, number, number];
  size: [number, number, number];
  color: [number, number, number];
  extraLayers?: cd.CanvasLayerT[];
}): Uint8Array {
  const camPos = opts.twinScene.camera?.position ?? [12, 9, 14];
  const camTarget = opts.twinScene.camera?.target ?? [0, 0.5, 0];
  const twinSceneT = encodeTwinSceneDocumentT(opts.twinScene);
  const embeddedBoard = new cd.CanvasBoardT(
    `${opts.boardId}-twin`,
    opts.layerName,
    cd.SceneView.Scene,
    new cd.CameraPoseT(
      new cd.Vec3T(camPos[0], camPos[1], camPos[2]),
      new cd.Vec3T(camTarget[0], camTarget[1], camTarget[2]),
    ),
    new cd.BoardSettingsT(),
    [],
    twinSceneT,
  );
  const twinLayer = new cd.CanvasLayerT(
    opts.layerId,
    opts.layerName,
    null,
    cd.WidgetCategory.ThreeD,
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
    embeddedBoard,
    [],
    null,
    null,
  );
  const activeBoard = new cd.CanvasBoardT(
    opts.boardId,
    opts.boardName,
    cd.SceneView.Board,
    new cd.CameraPoseT(
      new cd.Vec3T(camPos[0], camPos[1], camPos[2]),
      new cd.Vec3T(camTarget[0], camTarget[1], camTarget[2]),
    ),
    new cd.BoardSettingsT(),
    [twinLayer, ...(opts.extraLayers ?? [])],
    null,
  );
  const docSnap = new cd.CanvasDocumentSnapshotT(
    cd.RenderMode.Editor,
    cd.ActiveRole.Board,
    activeBoard,
    null,
    null,
    [],
    true,
    true,
    true,
    100,
    new cd.Vec2T(0, 0),
  );
  const builder = new flatbuffers.Builder(4096);
  const off = docSnap.pack(builder);
  builder.finish(off, DTCD_FILE_IDENTIFIER);
  return builder.asUint8Array();
}

async function patchProjectBoardsAndSettingsFb(
  request: APIRequestContext,
  projectId: string,
  twinScene: TwinSceneV2Document,
  options: PatchProjectBoardsOptions = {},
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

  if (options.replaceFirstBoardCuboids) {
    dtcdT.activeBoard.layers = [];
  } else {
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

  const firstRuntimeCuboids: Array<Record<string, unknown>> = options.replaceFirstBoardCuboids
    ? [...(options.extraRuntimeCuboids ?? [])]
    : [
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
    const extraDtcd = buildBoardDtcdBytes({
      boardId: extra.id,
      boardName: extra.name,
      twinScene: extra.twinScene,
      layerId: extra.layerId ?? `${extra.id}-whaletwin`,
      layerName: extra.layerName ?? "鲸孪生",
      presetId: extra.presetId ?? "3d-whaletwin",
      center: extra.layerCenter ?? [0, 0, 0],
      size: extra.layerSize ?? [16, 1, 9],
      color: extra.layerColor ?? [0.1, 0.5, 0.9],
      extraLayers: extra.extraLayers,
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
            center: extra.layerCenter ?? [0, 0, 0],
            size: extra.layerSize ?? [16, 1, 9],
            color: extra.layerColor ?? [0.1, 0.5, 0.9],
            twinScene: extra.twinScene,
          },
          ...(extra.extraRuntimeCuboids ?? []),
        ],
      }),
    );
  }

  dtpjT.boards = nextBoards;
  dtpjT.runtime = nextRuntime;
  if (options.deployment) {
    dtpjT.deployment = encodeDeploymentSettingsT(options.deployment);
  }

  const dtpjBuilder = new flatbuffers.Builder(8192);
  const dtpjOff = dtpjT.pack(dtpjBuilder);
  dtpjBuilder.finish(dtpjOff, DTPJ_FILE_IDENTIFIER);

  return patchProjectViaApi(request, projectId, {
    name: current.meta.name,
    expectedRevision: current.meta.draftRevision,
    dtpjSnapshot: dtpjBuilder.asUint8Array(),
  });
}

async function uploadProjectAssetFb(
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
  const getRes = await request.get(`${env.baseUrl}${asset.url}`);
  expect(getRes.status()).toBe(200);
  return asset.url;
}

function getPersistedTwinSceneSummary(persisted: ProjectDetailResult): DecodedTwinSceneDocument {
  const board0 = persisted.dtpj?.boards[0];
  const twinLayer = board0?.dtcd?.activeBoard.layers.find((layer) => layer.twinScene !== null);
  const twinDoc = twinLayer?.twinScene ?? board0?.dtcd?.activeBoard.twinScene ?? null;
  expect(twinDoc, "Persisted project DTPJ DTCD must retain 鲸孪生 layer with TwinSceneDocument").not.toBeNull();
  return twinDoc!;
}

async function verifyPublishedDtpjAndNoReact(
  request: APIRequestContext,
  pubPage: Page,
  slug: string,
): Promise<void> {
  const env = getRuntimeEnv();
  const dtpjRes = await request.get(`${env.baseUrl}/api/public/projects/${encodeURIComponent(slug)}`, {
    headers: { Accept: FLATBUFFERS_CONTENT_TYPE },
  });
  expect(dtpjRes.status()).toBe(200);
  expect(dtpjRes.headers()["content-type"]).toContain(FLATBUFFERS_CONTENT_TYPE);
  const decoded = decodeDtpj(await dtpjRes.body());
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

  const hasReact = await pubPage.evaluate(() => {
    if (document.getElementById("root")) return true;
    return Object.keys(document.body).some(
      (k) => k.startsWith("__reactContainer") || k.startsWith("__reactFiber"),
    );
  });
  expect(hasReact, "Standalone publish runtime must run without React").toBe(false);
}

async function saveProjectViaMenuAndReload(page: Page, projectId: string): Promise<void> {
  const menu = page
    .locator("header")
    .getByRole("menubar")
    .getByRole("menuitem", { name: /^项目$/ })
    .first();
  await expect(menu).toBeVisible();
  await menu.click();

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

async function addBoard3DChart(page: Page, name: string): Promise<void> {
  await openChartCatalog(page);
  await selectThemeTab(page, "深色");
  await selectChartCategory(page, "3D图表");
  await addChartByName(page, name);
  const tree = page.getByRole("tree", { name: "看板图层" }).first();
  await expect(tree.getByText(name).first()).toBeVisible();
}

test.describe("Tier 4 — Real-World 3D Digital Twin Application Scenarios", () => {
  test.describe.configure({ timeout: 150_000 });

  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("T4-01 @parity-m4 Smart Industrial Park Twin", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const env = getRuntimeEnv();
      const project = await create3DProject(page, request, "industrial-park", "e2e-t4-01-park", {
        trackIds: createdIds,
      });

      const gateGlbUrl = await uploadProjectAssetFb(request, KIT_GLB_ASSETS.small11kAlt.filePath);
      const kitPath = getFirst3DKitTemplatePath("star-blue");
      const { dtktBytes, decoded: kitDecoded } = loadKitTemplateDecodedDtkt(kitPath);
      expect(kitDecoded.scene3d?.widgetType).toBeTruthy();
      expect(kitDecoded.scene3d?.pieces.length ?? 0).toBeGreaterThan(0);

      const baseDoc = createMinimalTwinSceneV2Document();
      const parkTwin = createMinimalTwinSceneV2Document({
        sceneSettings: {
          ...baseDoc.sceneSettings,
          worldOrigin: { adaptive: true, lon: 120.15, lat: 30.28, alt: 0 },
          dayNight: { mode: "manual", hour: 18.5, cycleMinutes: 24 },
          mainCameraId: "cam-main",
          light3d: { mode: "autoByPerformance", minGpuScore: 30 },
          quality: { aa: "msaa", msaaSamples: 4, resolutionScale: 1, disablePrepass: false },
          postProcess: {
            ...baseDoc.sceneSettings.postProcess,
            toneMapping: "aces",
            exposure: { mode: "manual", value: 1.0 },
            bloom: { enabled: true },
            ssr: { enabled: false },
            ao: { enabled: true, mode: "ssao" },
          },
          grid: { enabled: true, size: 100, step: 1 },
        },
        sky: {
          type: "dynamic",
          skyColor: "#87ceeb",
          sun: { intensity: 1.2, color: "#ffffff", azimuthDeg: 150, shadowsEnabled: true, cascades: 3 },
          fog: { enabled: true, density: 0.0012 },
        },
        materials: [
          {
            id: "mat-park-ground",
            name: "园区地坪",
            kind: "pbr",
            pbr: { albedoColor: "#1f2e42", metallic: 0.1, roughness: 0.75 },
          },
          {
            id: "mat-park-window",
            name: "园区夜间幕墙",
            kind: "pbr",
            pbr: {
              albedoColor: "#38bdf8",
              metallic: 0.3,
              roughness: 0.2,
              emissiveColor: "#fbbf24",
              emissiveIntensity: 32,
              emissiveNightOnly: true,
            },
          },
        ],
        nodes: [
          {
            id: "park-ground",
            name: "园区地面",
            kind: "primitive",
            materialId: "mat-park-ground",
            castShadows: false,
            position: [0, 0, 0],
            scale: [16, 0.2, 12],
            props: { shape: "plane" },
          },
          {
            id: "park-gate-glb",
            name: "智慧园区大门",
            kind: "gltfModel",
            position: [0, 0.2, 3.8],
            scale: [1.5, 1.5, 1.5],
            props: { gltfUrl: gateGlbUrl },
          },
          {
            id: "park-tower-a",
            name: "研发主楼A",
            kind: "primitive",
            materialId: "mat-park-window",
            nightOnly: true,
            position: [-2.4, 2.0, -1.2],
            scale: [2.0, 4.0, 2.0],
            props: { shape: "box", emissiveColor: "#fbbf24", emissiveIntensity: 32 },
          },
          {
            id: "park-spot-gate",
            name: "园区入口聚光灯",
            kind: "spotLight",
            nightOnly: true,
            position: [0, 5.2, 4.5],
            props: { intensity: 8, tyndall: 0.75, range: 14, target: [0, 0, 3.0] },
          },
          {
            id: "park-vehicle",
            name: "巡逻车",
            kind: "gltfModel",
            position: [-4, 0.2, 2.8],
            scale: [0.8, 0.8, 0.8],
            props: { gltfUrl: KIT_GLB_ASSETS.small11k.publicUrl },
          },
          {
            id: "park-vehicle-path",
            name: "巡逻车路径",
            kind: "pathAnimation",
            props: {
              targetId: "park-vehicle",
              trail: "pipeline",
              rotateAlongPath: true,
              playing: true,
              loop: true,
              waypoints: [
                [-4, 0.2, 2.8],
                [4, 0.2, 2.8],
                [4, 0.2, -2.5],
                [-4, 0.2, -2.5],
              ],
            },
          },
          {
            id: "park-fence",
            name: "园区电子围栏",
            kind: "fence",
            props: {
              height: 2.2,
              color: "#22d3ee",
              points: [
                [-6, 0, -4.5],
                [6, 0, -4.5],
                [6, 0, 4.5],
                [-6, 0, 4.5],
              ],
            },
          },
          {
            id: "park-markers",
            name: "园区点位标绘",
            kind: "marker",
            popup: { enabled: true, mode: "follow3d" },
            props: { dataUrl: `${env.mockUrl}/api/mock/sales`, records: VALID_MARKERS },
          },
        ],
        interactions: [
          {
            id: "int-park-marker",
            enabled: true,
            trigger: "markerClicked",
            targetNodeId: "park-markers",
            action: "fly-to",
            target: "park-markers",
            actionPayload: "durationMs=450",
            delayMs: 0,
          },
          {
            id: "int-park-marker-popup",
            enabled: true,
            trigger: "markerClicked",
            targetNodeId: "park-markers",
            action: "control-popup",
            target: "park-markers",
            delayMs: 0,
          },
          {
            id: "int-park-marker-param",
            enabled: true,
            trigger: "markerClicked",
            targetNodeId: "park-markers",
            action: "update-param",
            target: "region",
            actionPayload: "华东",
            delayMs: 0,
          },
        ],
      });

      await patchProjectBoardsAndSettingsFb(request, project.id, parkTwin, {
        extraBoardLayers: [
          buildKit3dLayer({
            id: "smart-park-kit-panel",
            name: "园区总览套件",
            category: cd.WidgetCategory.Suite,
            presetId: "suite-park-overview",
            center: [-5.8, 0, -3.5],
            size: [4.2, 1, 1.4],
            color: [0.1, 0.65, 0.95],
            dtktBytes,
          }),
        ],
        extraRuntimeCuboids: [
          {
            id: "smart-park-kit-panel",
            name: "园区总览套件",
            category: "suite",
            presetId: "suite-park-overview",
            center: [-5.8, 0, -3.5],
            size: [4.2, 1, 1.4],
            color: [0.1, 0.65, 0.95],
            kit: {
              widgetType: kitDecoded.scene3d?.widgetType ?? "widget.3d.city-builder",
              baseAssetsUrl: kitDecoded.scene3d?.baseAssetsUrl ?? "/kits/assets",
              options: kitDecoded.scene3d?.options ?? {},
              pieces: kitDecoded.scene3d?.pieces ?? [],
            },
          },
        ],
        projectSettings: {
          params: [{ key: "region", value: "全部", type: "string", description: "区域筛选" }],
        },
      });
      await page.reload();
      await waitForCanvasReady(page);

      await addBoard3DChart(page, "基础3D分组柱状图");
      await saveProjectViaMenuAndReload(page, project.id);

      // Verify dusk (18:30) vs night (21:30) lighting transition in 3D edit mode
      await enterTwin3DEditMode(page, "menu");
      const duskPng = await captureCanvasPng(page);
      const duskLum = computeCanvasMeanLuminance(duskPng);

      const nightPark = createMinimalTwinSceneV2Document({
        ...parkTwin,
        sceneSettings: {
          ...parkTwin.sceneSettings,
          dayNight: { mode: "manual", hour: 21.5, cycleMinutes: 24 },
        },
      });
      await patchProjectBoardsAndSettingsFb(request, project.id, nightPark);
      await page.reload();
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "menu");
      const nightPng = await captureCanvasPng(page);
      assertCanvasMutated(duskPng, nightPng, 0.005);
      expect(computeCanvasMeanLuminance(nightPng).meanLuminance).not.toBe(duskLum.meanLuminance);

      const hud = await toggleDebugTelemetryHud(page);
      await expect(hud).toBeVisible();
      const telemetry = await readTelemetryBar(page);
      expect(telemetry.rawText.length).toBeGreaterThan(0);
      await toggleDebugTelemetryHud(page);

      const persisted = await getProjectViaApi(request, project.id);
      const savedTwin = getPersistedTwinSceneSummary(persisted);
      expect(savedTwin.schemaVersion).toBe(2);

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;
      await verifyPublishedDtpjAndNoReact(request, pubPage, pub.slug);

      const beforeClick = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      await clickCanvasPoint(pubPage, 0.5, 0.45, "left", 'canvas[aria-label="发布场景"]');
      await pubPage.waitForTimeout(700);
      await waitForAnimationFrames(pubPage, 4);
      const afterClick = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(beforeClick, afterClick, 0.001);

      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T4-02 @parity-m4 Smart Warehouse Floor-Expand & Indoor FPS/Walk", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const project = await create3DProject(page, request, "warehouse", "e2e-t4-02-warehouse", {
        trackIds: createdIds,
      });

      const agvUrl = await uploadProjectAssetFb(request, KIT_GLB_ASSETS.small11k.filePath);

      const baseDoc = createMinimalTwinSceneV2Document();
      const warehouseTwin = createMinimalTwinSceneV2Document({
        sceneSettings: {
          ...baseDoc.sceneSettings,
          worldOrigin: { adaptive: false, lon: 120.15, lat: 30.28, alt: 0 },
          dayNight: { mode: "manual", hour: 10, cycleMinutes: 24 },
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
        cameras: [
          {
            id: "cam-main",
            name: "鸟瞰相机",
            kind: "arcRotate",
            pose: { position: [12, 9, 13], target: [0, 1.0, 0] },
            fov: 45,
            near: 0.1,
            far: 5000,
          },
          {
            id: "cam-walk",
            name: "漫游相机",
            kind: "walk",
            pose: { position: [-4, 1.8, 3], target: [4, 1.8, 3] },
            fov: 55,
            near: 0.1,
            far: 2000,
            walkPath: [
              [-4, 1.8, 3],
              [0, 1.8, 1],
              [4, 1.8, -1],
            ],
          },
          {
            id: "cam-fps",
            name: "第一人称相机",
            kind: "fps",
            pose: { position: [0, 1.7, 5], target: [0, 1.7, -2] },
            fov: 60,
            near: 0.1,
            far: 2000,
            collision: { enabled: true, size: [0.8, 1.8, 0.8], gravity: true, jump: true, lockPointer: false },
          },
        ],
        nodes: [
          {
            id: "wh-building",
            name: "楼栋",
            kind: "transformGroup",
            children: ["wh-floor-1", "wh-floor-2"],
          },
          {
            id: "wh-floor-1",
            name: "楼层1",
            parentId: "wh-building",
            kind: "primitive",
            position: [0, 0.5, 0],
            scale: [8, 0.8, 6],
            children: ["wh-rack-1"],
            props: { shape: "box" },
          },
          {
            id: "wh-rack-1",
            name: "货架1",
            parentId: "wh-floor-1",
            kind: "primitive",
            collision: true,
            position: [-2, 0.5, -1],
            scale: [1.0, 1.4, 3.0],
            props: { shape: "box" },
          },
          {
            id: "wh-floor-2",
            name: "楼层2",
            parentId: "wh-building",
            kind: "primitive",
            position: [0, 1.8, 0],
            scale: [8, 0.8, 6],
            children: ["wh-rack-2"],
            props: { shape: "box" },
          },
          {
            id: "wh-rack-2",
            name: "货架2",
            parentId: "wh-floor-2",
            kind: "primitive",
            collision: true,
            position: [2, 0.5, -1],
            scale: [1.0, 1.4, 3.0],
            props: { shape: "box" },
          },
          {
            id: "wh-layer-anim",
            name: "仓库分层动画",
            kind: "layerAnimation",
            props: { targetGroupId: "wh-building", mode: "verticalLift", liftHeight: 2.6 },
          },
          {
            id: "wh-inv-marker",
            name: "二楼货架库存标记",
            kind: "marker",
            position: [2, 2.6, -1],
            props: {
              followTarget: true,
              targetNodeId: "wh-floor-2",
              records: [{ id: "rack-2", name: "2F货架B2", value: 94 }],
            },
          },
          {
            id: "wh-agv",
            name: "AGV搬运车",
            kind: "gltfModel",
            position: [-3, 0.25, 2],
            scale: [1, 1, 1],
            props: { gltfUrl: agvUrl },
          },
          {
            id: "wh-agv-path",
            name: "AGV通道路径",
            kind: "pathAnimation",
            props: {
              targetId: "wh-agv",
              rotateAlongPath: true,
              playing: true,
              loop: true,
              waypoints: [
                [-3, 0.25, 2],
                [3, 0.25, 2],
                [3, 0.25, -2],
                [-3, 0.25, -2],
              ],
            },
          },
          {
            id: "wh-dock-indicator",
            name: "月台接近指示",
            kind: "primitive",
            position: [3.2, 0.8, 2.0],
            scale: [0.6, 1.4, 0.6],
            distanceCheck: { enabled: true, nearM: 2.5, farM: 20.0 },
            props: { shape: "box" },
          },
        ],
        interactions: [
          {
            id: "int-wh-dock",
            enabled: true,
            trigger: "distanceNear",
            targetNodeId: "wh-dock-indicator",
            action: "switch-state",
            target: "wh-dock-indicator",
            targetStateId: "docked",
            delayMs: 0,
          },
        ],
      });

      await patchProjectBoardsAndSettingsFb(request, project.id, warehouseTwin);
      await page.reload();
      await waitForCanvasReady(page);
      await saveProjectViaMenuAndReload(page, project.id);

      await enterTwin3DEditMode(page, "menu");
      const beforeLift = await captureCanvasPng(page);
      await clickCanvasPoint(page, 0.5, 0.45, "left");
      await page.waitForTimeout(600);
      const afterLift = await captureCanvasPng(page);
      assertCanvasMutated(beforeLift, afterLift, 0.001);

      await clickCanvasPoint(page, 0.5, 0.45, "right");
      await page.waitForTimeout(600);
      const afterReset = await captureCanvasPng(page);
      assertCanvasMutated(afterLift, afterReset, 0.001);

      // Switch to FPS camera and verify WASD + Space jump indoor movement
      const fpsTwin = createMinimalTwinSceneV2Document({
        ...warehouseTwin,
        sceneSettings: {
          ...warehouseTwin.sceneSettings,
          mainCameraId: "cam-fps",
        },
      });
      await patchProjectBoardsAndSettingsFb(request, project.id, fpsTwin);
      await page.reload();
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "menu");
      const beforeFps = await captureCanvasPng(page);
      await clickCanvasPoint(page, 0.5, 0.5, "left");
      await page.keyboard.down("w");
      await page.waitForTimeout(450);
      await page.keyboard.press("Space");
      await page.waitForTimeout(300);
      await page.keyboard.up("w");
      const afterFps = await captureCanvasPng(page);
      assertCanvasMutated(beforeFps, afterFps, 0.002);

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;
      await verifyPublishedDtpjAndNoReact(request, pubPage, pub.slug);

      const pubBefore = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      await orbit3DCanvas(pubPage, 60, -15, 'canvas[aria-label="发布场景"]');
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

  test("T4-03 @parity-m3 GIS City Flood & Traffic Twin", async ({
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

      const project = await create3DProject(page, request, "blank-3d", "e2e-t4-03-gis-flood", {
        trackIds: createdIds,
      });

      const baseDoc = createMinimalTwinSceneV2Document();
      const gisFloodTwin = createMinimalTwinSceneV2Document({
        sceneSettings: {
          ...baseDoc.sceneSettings,
          worldOrigin: { adaptive: true, lon: 120.15, lat: 30.28, alt: 0 },
          dayNight: { mode: "manual", hour: 15, cycleMinutes: 24 },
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
          grid: { enabled: false, size: 100, step: 1 },
        },
        sky: {
          ...baseDoc.sky,
          weather: { weatherType: "rain", rainIntensity: 0.8, puddleIntensity: 0.7, windSpeed: 8 },
        },
        nodes: [
          {
            id: "gis-img-xyz",
            name: "城市XYZ底图",
            kind: "gisImagery",
            opacity: 1,
            props: {
              sourceType: "urlTemplate",
              urlTemplate: `${env.mockUrl}/api/mock/gis/tiles/{z}/{x}/{y}.png`,
              projection: "webMercator",
              bounds: { south: -85.0511, north: 85.0511, west: -180, east: 180 },
            },
          },
          {
            id: "gis-img-wmts",
            name: "WMTS叠加影像",
            kind: "gisImagery",
            opacity: 0.65,
            props: {
              sourceType: "wmts",
              url: `${env.mockUrl}/api/mock/gis/wmts`,
              projection: "webMercator",
            },
          },
          {
            id: "gis-terrain",
            name: "防汛数字高程",
            kind: "gisTerrain",
            props: {
              url: `${env.mockUrl}/api/mock/gis/terrain/layer.json`,
              flattenPolygons: [
                {
                  id: "flood-basin-pad",
                  heightOffset: 0,
                  points: [
                    [120.149, 30.279],
                    [120.1515, 30.279],
                    [120.1515, 30.281],
                    [120.149, 30.281],
                  ],
                },
              ],
            },
          },
          {
            id: "tiles3d-city",
            name: "城市倾斜摄影",
            kind: "tiles3d",
            props: {
              url: `${env.mockUrl}/api/mock/gis/tileset.json`,
              monomerizations: [
                {
                  id: "mono-pump-house",
                  name: "排涝泵站",
                  overlayColor: "#00aaff",
                  listenHover: true,
                  flatten: true,
                  polygon: [
                    [120.1496, 30.2796],
                    [120.1503, 30.2796],
                    [120.1503, 30.2802],
                    [120.1496, 30.2802],
                  ],
                },
              ],
            },
          },
          {
            id: "vector-zones",
            name: "防汛分区矢量",
            kind: "gisVector",
            props: {
              url: `${env.mockUrl}/api/mock/gis/features.geojson`,
              heightField: "height",
              showLabels: true,
            },
          },
          {
            id: "flood-shallow",
            name: "内涝浅水演进",
            kind: "shallowWater",
            position: [0, 0.1, 0],
            scale: [12, 1, 12],
            props: {
              resolution: 64,
              foam: true,
              running: true,
              emitter: { position: [0, 0.8, 0], flowRate: 1.8 },
            },
          },
          {
            id: "river-gerstner",
            name: "内河水系",
            kind: "water",
            position: [0, 0.05, 3],
            scale: [14, 0.1, 3],
            props: { waveType: "gerstner", foamWidth: 0.4 },
          },
          {
            id: "traffic-streamer",
            name: "主干道交通流光",
            kind: "streamer",
            props: {
              speed: 80,
              points: [
                [-6, 0.15, -2],
                [0, 0.15, -2],
                [6, 0.15, -2],
              ],
            },
          },
          {
            id: "dispatch-flyline",
            name: "应急调度飞线",
            kind: "flyline",
            props: {
              from: [120.15, 30.28, 12],
              to: [120.152, 30.281, 18],
              curvature: 0.4,
            },
          },
          {
            id: "rain-heatmap",
            name: "积水深度热力柱",
            kind: "heatmap",
            props: {
              renderMode: "bar3d",
              maxHeight: 10,
              dataUrl: `${env.mockUrl}/api/mock/twin-telemetry`,
              points: HEATMAP_POINTS_20,
            },
          },
        ],
      });

      await patchProjectBoardsAndSettingsFb(request, project.id, gisFloodTwin);
      await page.reload();
      await waitForCanvasReady(page);
      await saveProjectViaMenuAndReload(page, project.id);

      await enterTwin3DEditMode(page, "menu");
      await assertCanvasAnimating(page, 1400, 0.001);

      const beforeMono = await captureCanvasPng(page);
      await clickCanvasPoint(page, 0.5, 0.5, "left");
      const afterMono = await captureCanvasPng(page);
      assertCanvasMutated(beforeMono, afterMono, 0.0003);

      const reqRes = await request.get(`${env.mockUrl}/api/mock/_requests`);
      const reqLog = decodeMockRequestsFb(await reqRes.body());
      expect(reqLog.requests.some((r) => r.path.includes("/api/mock/gis/"))).toBe(true);

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;
      await verifyPublishedDtpjAndNoReact(request, pubPage, pub.slug);
      await assertCanvasAnimating(pubPage, 1200, 0.0005, 'canvas[aria-label="发布场景"]');

      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T4-04 @parity-m3 Mechanical Equipment Twin", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const videoAsset = KIT_VIDEO_ASSETS.smallestAny;
      expect(videoAsset, "Verified video asset required for diagnostic projection").not.toBeNull();

      const project = await create3DProject(page, request, "blank-3d", "e2e-t4-04-turbine", {
        trackIds: createdIds,
      });

      const turbineGlbUrl = await uploadProjectAssetFb(request, KIT_GLB_ASSETS.medium176k.filePath);
      const iblHdrUrl = await uploadProjectAssetFb(request, KIT_HDR_ASSETS.medium65k.filePath);

      const baseDoc = createMinimalTwinSceneV2Document();
      const mechTwin = createMinimalTwinSceneV2Document({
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
            bloom: { enabled: true },
            ssr: { enabled: true },
            ao: { enabled: true, mode: "gtao" },
          },
          grid: { enabled: true, size: 100, step: 1 },
        },
        sky: {
          type: "static",
          hdriUrl: iblHdrUrl,
          skyColor: "#1e293b",
          sun: { intensity: 1.4, color: "#ffffff", azimuthDeg: 120, shadowsEnabled: true, cascades: 3 },
          fog: { enabled: false, density: 0.001 },
          ibl: { source: "url", url: iblHdrUrl, reflectionIntensity: 1.5 },
        },
        materials: [
          {
            id: "mat-turbine-metal",
            name: "高精涡轮合金",
            kind: "pbr",
            pbr: { albedoColor: "#94a3b8", metallic: 0.92, roughness: 0.18, ior: 1.51, ssrEnabled: true },
          },
          {
            id: "mat-diag-screen",
            name: "诊断投影屏",
            kind: "pbr",
            pbr: { albedoColor: "#e2e8f0", metallic: 0.1, roughness: 0.65, receiveVideoFusion: true },
          },
        ],
        nodes: [
          {
            id: "turbine-assembly",
            name: "涡轮机组总成",
            kind: "transformGroup",
            children: ["turbine-shell", "turbine-core-glb"],
          },
          {
            id: "turbine-shell",
            name: "机壳叶网格",
            parentId: "turbine-assembly",
            kind: "primitive",
            materialId: "mat-turbine-metal",
            position: [0, 1.5, 0],
            scale: [2.2, 2.2, 2.2],
            props: { shape: "cylinder", pivot: [0, 1.5, 0], clippingEnabled: true },
          },
          {
            id: "turbine-core-glb",
            name: "核心转子GLB",
            parentId: "turbine-assembly",
            kind: "gltfModel",
            materialId: "mat-turbine-metal",
            position: [0, 1.5, 1.2],
            scale: [1.4, 1.4, 1.4],
            props: { gltfUrl: turbineGlbUrl, pivot: [0, 1.5, 1.2] },
          },
          {
            id: "diag-wall",
            name: "设备状态投影墙",
            kind: "primitive",
            materialId: "mat-diag-screen",
            position: [0, 2.0, -3.5],
            scale: [5, 3, 0.2],
            props: { shape: "box" },
          },
          {
            id: "diag-video-proj",
            name: "诊断视频融合",
            kind: "videoFusion",
            props: {
              targetId: "diag-wall",
              videoUrl: videoAsset!.publicUrl,
              fov: 45,
              depthBias: 0.002,
            },
          },
          {
            id: "clip-turbine",
            name: "叶网格剖切面",
            kind: "transformGroup",
            props: {
              clippingPlane: true,
              targetId: "turbine-shell",
              cutterOpacity: 0,
              normal: [1, 0, 0],
              offset: 0,
            },
          },
          {
            id: "explode-turbine",
            name: "多枢轴爆炸动画",
            kind: "explodeAnimation",
            props: { targetGroupId: "turbine-assembly", distanceFactor: 2.0 },
          },
          {
            id: "exhaust-gpu-particles",
            name: "排气Cone粒子",
            kind: "particleSystem",
            position: [0, 2.8, 0],
            props: { useGpu: true, capacity: 2000, emitter: "Cone", fluidRender: true },
          },
          {
            id: "tyndall-beam",
            name: "丁达尔聚光光束",
            kind: "spotLight",
            position: [-3, 5, 2],
            props: { intensity: 9, tyndall: 0.85, range: 12, target: [0, 1.5, 0] },
          },
        ],
      });

      await patchProjectBoardsAndSettingsFb(request, project.id, mechTwin);
      await page.reload();
      await waitForCanvasReady(page);
      await saveProjectViaMenuAndReload(page, project.id);

      await enterTwin3DEditMode(page, "menu");
      await assertCanvasAnimating(page, 700, 0.0005);

      const beforeExplode = await captureCanvasPng(page);
      await clickCanvasPoint(page, 0.5, 0.5, "left");
      await page.waitForTimeout(600);
      const afterExplode = await captureCanvasPng(page);
      assertCanvasMutated(beforeExplode, afterExplode, 0.001);

      await clickCanvasPoint(page, 0.5, 0.5, "right");
      await page.waitForTimeout(600);
      const afterReassemble = await captureCanvasPng(page);
      assertCanvasMutated(afterExplode, afterReassemble, 0.001);

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;
      await verifyPublishedDtpjAndNoReact(request, pubPage, pub.slug);
      await assertCanvasAnimating(pubPage, 700, 0.0005, 'canvas[aria-label="发布场景"]');

      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T4-05 @parity-m4 Published Standalone Offline Deployment & Interactive Embedded Cockpit", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;
    let offlinePage: Page | null = null;
    let offlineGate: ErrorGate | null = null;

    try {
      const project = await create3DProject(page, request, "industrial-park", "e2e-t4-05-deploy", {
        trackIds: createdIds,
      });

      const parkTwin = createMinimalTwinSceneV2Document({
        nodes: [
          {
            id: "park-core",
            name: "核心园区楼宇",
            kind: "primitive",
            position: [0, 1.5, 0],
            scale: [2.5, 3, 2.5],
            props: { shape: "box" },
          },
        ],
      });
      const cityTwin = createMinimalTwinSceneV2Document({
        background: "#0e1522",
        nodes: [
          {
            id: "city-tower",
            name: "城市中心塔楼",
            kind: "primitive",
            position: [0, 2.5, 0],
            scale: [2, 5, 2],
            props: { shape: "box" },
          },
        ],
      });

      await patchProjectBoardsAndSettingsFb(request, project.id, parkTwin, {
        extraBoards: [
          {
            id: "board-city-2",
            name: "看板 2 · 城市态势",
            background: "#0e1522",
            twinScene: cityTwin,
            layerId: "whaletwin-city",
            layerName: "鲸孪生 · 城市",
            presetId: "3d-whaletwin-city",
            layerCenter: [-2.5, 0, 0],
            layerSize: [10, 1, 8],
            layerColor: [0.1, 0.5, 0.9],
            extraLayers: [
              buildChartLayer({
                id: "chart-pie3d",
                name: "基础3D饼状图",
                presetId: "chart-pie-3d",
                center: [5.0, 0, -2.0],
                size: [4.2, 1, 3.6],
                color: [0.2, 0.7, 0.9],
                layout: ch.ChartLayout.Pie3d,
                rows: [
                  { label: "能耗A", value: 42 },
                  { label: "能耗B", value: 33 },
                  { label: "能耗C", value: 25 },
                ],
              }),
              buildChartLayer({
                id: "chart-donut3d",
                name: "基础3D环形图",
                presetId: "chart-donut-3d",
                center: [5.0, 0, 2.2],
                size: [4.2, 1, 3.6],
                color: [0.3, 0.8, 0.7],
                layout: ch.ChartLayout.Donut3d,
                rows: [
                  { label: "在线", value: 88 },
                  { label: "离线", value: 12 },
                ],
              }),
            ],
            extraRuntimeCuboids: [
              {
                id: "chart-pie3d",
                name: "基础3D饼状图",
                category: "3d",
                presetId: "chart-pie-3d",
                center: [5.0, 0, -2.0],
                size: [4.2, 1, 3.6],
                color: [0.2, 0.7, 0.9],
                chart: {
                  kind: "pie3d",
                  data: {
                    rows: [
                      { name: "能耗A", value: 42 },
                      { name: "能耗B", value: 33 },
                      { name: "能耗C", value: 25 },
                    ],
                  },
                },
              },
              {
                id: "chart-donut3d",
                name: "基础3D环形图",
                category: "3d",
                presetId: "chart-donut-3d",
                center: [5.0, 0, 2.2],
                size: [4.2, 1, 3.6],
                color: [0.3, 0.8, 0.7],
                chart: {
                  kind: "donut3d",
                  data: {
                    rows: [
                      { name: "在线", value: 88 },
                      { name: "离线", value: 12 },
                    ],
                  },
                },
              },
            ],
          },
        ],
        deployment: {
          watermarkEnabled: true,
          watermarkText: "CONFIDENTIAL",
          oemTitle: "OEM安全驾驶舱",
          oemNavIcon: "/favicon.ico",
          accessMode: "iframeWhitelist",
          iframeWhitelist: ["http://127.0.0.1"],
          guestMode: true,
          guestPasswordRequired: true,
          guestPassword: "sec-405",
          mobileScale: true,
        },
        projectSettings: {
          visitorConfig: {
            requirePassword: true,
            password: "sec-405",
            watermark: "CONFIDENTIAL",
            iframeAllowlist: ["http://127.0.0.1"],
          },
          otherSettings: {
            title: "OEM安全驾驶舱",
            favicon: "/favicon.ico",
            mobileScale: true,
          },
        },
      });
      await page.reload();
      await waitForCanvasReady(page);
      await saveProjectViaMenuAndReload(page, project.id);

      const pub = await publishCurrentProject(page);
      const env = getRuntimeEnv();
      const targetUrl = pub.publishPath.startsWith("http")
        ? pub.publishPath
        : `${env.baseUrl}${pub.publishPath.startsWith("/") ? "" : "/"}${pub.publishPath}`;

      pubPage = await context.newPage();
      pubGate = attachErrorGate(pubPage);
      await pubPage.goto(targetUrl);

      // 1. Wrong password blocks unlock; valid password "sec-405" unlocks standalone canvas
      const gate = pubPage.locator(".password-gate");
      await expect(gate).toBeVisible({ timeout: 15_000 });
      await pubPage.locator(".password-input").fill("wrong-pass");
      await pubPage.locator(".password-submit").click();
      await expect(pubPage.locator(".password-error")).toContainText("访问密码不正确");
      await expect(gate).toBeVisible();

      await pubPage.locator(".password-input").fill("sec-405");
      await pubPage.locator(".password-submit").click();
      await waitForCanvasReady(pubPage, 'canvas[aria-label="发布场景"]');
      await assertCanvasNonBlank(pubPage, 'canvas[aria-label="发布场景"]');
      await verifyPublishedDtpjAndNoReact(request, pubPage, pub.slug);

      // 2. Verify OEM title, 16 watermark nodes, and Ctrl+Alt+H viewer bar toggle
      await expect(pubPage).toHaveTitle("OEM安全驾驶舱");
      const watermarkItems = pubPage.locator(".watermark-layer .watermark-item");
      await expect(watermarkItems).toHaveCount(16);
      await expect(watermarkItems.first()).toHaveText("CONFIDENTIAL");

      const viewerBar = pubPage.locator('nav[aria-label="发布画面控制栏"]');
      await expect(viewerBar).toHaveAttribute("data-visible", "true");
      await pubPage.keyboard.press("Control+Alt+h");
      await expect(viewerBar).toHaveAttribute("data-visible", "false");
      await pubPage.keyboard.press("Control+Alt+h");
      await expect(viewerBar).toHaveAttribute("data-visible", "true");

      // 3. Switch to Board 2 & orbit/click embedded 3D viewport
      const boardSelect = getBoardSelector(pubPage);
      await expect(boardSelect).toBeVisible();
      const b1Png = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      await boardSelect.selectOption({ index: 1 });
      await waitForAnimationFrames(pubPage, 6);
      const b2Png = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(b1Png, b2Png, 0.002);

      await orbit3DCanvas(pubPage, 70, -25, 'canvas[aria-label="发布场景"]');
      const afterOrbitPng = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(b2Png, afterOrbitPng, 0.001);

      // 4. Verify offline deployment FlatBuffers (.dtpj) drop on bare /publish/
      const offline = await exportAndLoadOfflineDeployment(page, context, project.id, {
        password: "sec-405",
      });
      expect(offline.project.boardsLength).toBeGreaterThanOrEqual(2);
      expect(
        offline.project.boards.some(
          (b) => b.dtcd.activeBoard.twinScene !== null || b.dtcd.activeBoard.layers.some((l) => l.twinScene !== null),
        ),
      ).toBe(true);
      offlinePage = offline.page;
      offlineGate = attachErrorGate(offlinePage);
      const offlineBoardSelect = getBoardSelector(offlinePage);
      await expect(offlineBoardSelect).toBeVisible();
      const offlineOpts = await offlineBoardSelect.locator("option").allTextContents();
      expect(offlineOpts.length).toBeGreaterThanOrEqual(2);

      offlineGate.assertClean();
      pubGate.assertClean();
      errorGate.assertClean();
    } finally {
      if (offlineGate) offlineGate.detach();
      if (offlinePage) await offlinePage.close();
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T4-06 @parity-m4 Kit3D City-Builder + 6 3D Charts + JS Extension Executive Dashboard", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const env = getRuntimeEnv();
      const kitPath = getFirst3DKitTemplatePath("glazed-gold");
      const { dtktBytes, decoded: kitDecoded } = loadKitTemplateDecodedDtkt(kitPath);
      expect(kitDecoded.scene3d?.widgetType).toBeTruthy();
      expect(kitDecoded.scene3d?.pieces.length ?? 0).toBeGreaterThan(0);

      const project = await create3DProject(page, request, "blank", "e2e-t4-06-exec", {
        trackIds: createdIds,
      });

      const twinScene = createMinimalTwinSceneV2Document({
        cameras: [
          {
            id: "cam-main",
            name: "鸟瞰相机",
            kind: "arcRotate",
            pose: { position: [12, 9, 13], target: [0, 0.5, 0] },
            fov: 45,
            near: 0.1,
            far: 5000,
          },
        ],
        interactions: [
          {
            id: "int-ext-event",
            enabled: true,
            trigger: "extensionEvent",
            eventName: "exec:focusRegion",
            action: "switchCameraPreset",
            target: "preset-focus",
            delayMs: 0,
          },
          {
            id: "int-ext-refresh",
            enabled: true,
            trigger: "extensionEvent",
            eventName: "exec:focusRegion",
            action: "refresh-data",
            target: "all",
            delayMs: 0,
          },
        ],
        extensions: [
          {
            id: "ext-exec-cockpit",
            name: "驾驶舱二开控制",
            enabled: true,
            code: VALID_LUA_EXTENSION_SCRIPT,
          },
        ],
      });

      await patchProjectBoardsAndSettingsFb(request, project.id, twinScene, {
        extraBoardLayers: [
          buildKit3dLayer({
            id: "kit3d-city-center",
            name: "3D城市套件",
            category: cd.WidgetCategory.ThreeD,
            presetId: "3d-city-builder",
            center: [0, 0, 0],
            size: [8.5, 1, 6.2],
            color: [0.22, 0.62, 0.96],
            dtktBytes,
          }),
        ],
        extraRuntimeCuboids: [
          {
            id: "kit3d-city-center",
            name: "3D城市套件",
            category: "3d",
            presetId: "3d-city-builder",
            center: [0, 0, 0],
            size: [8.5, 1, 6.2],
            color: [0.22, 0.62, 0.96],
            kit: {
              widgetType: kitDecoded.scene3d?.widgetType ?? "widget.3d.city-builder",
              baseAssetsUrl: kitDecoded.scene3d?.baseAssetsUrl ?? "/kits/assets",
              options: kitDecoded.scene3d?.options ?? {},
              pieces: kitDecoded.scene3d?.pieces ?? [],
            },
          },
        ],
        projectSettings: {
          dataSources: [
            {
              id: "ds-exec-sales",
              name: "经营销售接口",
              type: "api",
              endpoint: `${env.mockUrl}/api/mock/sales`,
              refreshSec: 0,
            },
          ],
        },
      });
      await page.reload();
      await waitForCanvasReady(page);

      const allSix3DCharts = [
        "基础3D分组柱状图",
        "基础3D堆叠柱状图",
        "基础3D饼状图",
        "基础3D环形图",
        "基础3D玫瑰图",
        "基础3D玫瑰环图",
      ] as const;

      for (const chartName of allSix3DCharts) {
        await addBoard3DChart(page, chartName);
      }

      await saveProjectViaMenuAndReload(page, project.id);
      const boardTree = page.getByRole("tree", { name: "看板图层" }).first();
      for (const chartName of allSix3DCharts) {
        await expect(boardTree.getByText(chartName).first()).toBeVisible();
      }

      // Verify Preview ("从头开始") opens cleanly with non-blank canvas
      const morePreviewBtn = page.getByRole("button", { name: "更多预览选项" });
      await expect(morePreviewBtn).toBeVisible();
      await morePreviewBtn.click();
      const fromStartItem = page.getByRole("menuitem", { name: /(从头开始|预览首页)/ }).first();
      await expect(fromStartItem).toBeVisible();
      await fromStartItem.click();

      const previewDialog = page.getByRole("dialog", { name: /项目预览/ }).first();
      await expect(previewDialog).toBeVisible();
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);
      await page.keyboard.press("Escape");
      await expect(previewDialog).toBeHidden();

      // Publish & verify standalone runtime + displayMode switches (contain -> cover -> responsive)
      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        canvasSelector: 'canvas[aria-label="发布场景"]',
      });
      pubPage = opened.page;
      pubGate = opened.errorGate;
      await verifyPublishedDtpjAndNoReact(request, pubPage, pub.slug);

      const containPng = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      const displayModeSelect = pubPage.locator('select.display-mode-selection').first();
      await expect(displayModeSelect).toBeVisible();
      await displayModeSelect.selectOption("cover");
      await waitForAnimationFrames(pubPage, 4);
      const coverPng = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(containPng, coverPng, 0.001);

      await displayModeSelect.selectOption("responsive");
      await waitForAnimationFrames(pubPage, 4);
      const responsivePng = await captureCanvasPng(pubPage, 'canvas[aria-label="发布场景"]');
      assertCanvasMutated(coverPng, responsivePng, 0.001);

      await assertCanvasRegionMutated(containPng, coverPng, { xRatio: 0, yRatio: 0, wRatio: 1, hRatio: 1 }, 0.001);

      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });
});
