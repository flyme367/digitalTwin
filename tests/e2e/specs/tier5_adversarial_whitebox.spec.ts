import { expect, test, type Page } from "@playwright/test";
import {
  DTCD_FILE_IDENTIFIER,
  DTPJ_FILE_IDENTIFIER,
  FLATBUFFERS_CONTENT_TYPE,
  assertFlatBuffersIdentifier,
  createTruncatedCorruptDtpjBuffer,
  decodeAssetUploadFb,
  decodeProjectEnvelopeFb,
  encodeDtpjFb,
  encodeProjectCreateFb,
  encodeTwinSceneDocumentFb,
  encodeTwinSceneProjectPatchDtpcFb,
} from "../support/flatbuffersWire";
import * as cd from "../support/generated/canvas-document/canvas_document.js";
import * as pj from "../support/generated/published-project/published_project.js";
import {
  createMinimalTwinSceneV2Document,
  createMultiPartAssemblyGlbBuffer,
} from "../support/twin3dFixtures";
import {
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  clickCanvasPoint,
  create3DProject,
  createProjectViaApi,
  enterTwin3DEditMode,
  getBoardSelector,
  getProjectViaApi,
  getRuntimeEnv,
  openPublishedAndWaitReady,
  orbit3DCanvas,
  readTelemetryBar,
  toggleDebugTelemetryHud,
  uploadLocal3DAssetViaInput,
  waitForAnimationFrames,
  waitForCanvasReady,
  type ErrorGate,
} from "../support/twin3dOracles";

test.describe("Tier 5 White-Box Adversarial Coverage (Pure FlatBuffers)", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("T5-E2E-01: GIS imagery map-center 2-elem array anchors near worldOrigin without Equator corruption", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const project = await create3DProject(page, request, "blank-3d", "t5-e2e-01-gis-center", {
        trackIds: createdIds,
      });

      const baseDoc = createMinimalTwinSceneV2Document();
      const doc = createMinimalTwinSceneV2Document({
        sceneSettings: {
          ...baseDoc.sceneSettings,
          worldOrigin: {
            adaptive: true,
            lon: 120.15,
            lat: 30.28,
            alt: 0,
          },
        },
        cameras: [
          {
            id: "cam-1",
            name: "MainCam",
            kind: "arcRotate",
            pose: { position: [0, 80, 120], target: [0, 0, 0] },
            fov: 45,
            near: 0.1,
            far: 10000,
          },
        ],
        nodes: [
          {
            id: "imagery-1",
            name: "TestGISImagery",
            kind: "gisImagery",
            props: {
              "map-center": [120.15, 30.28],
              provider: "urlTemplate",
              urlTemplate: `${env.mockUrl}/api/mock/gis/tiles/{z}/{x}/{y}.png`,
              projection: "webMercator",
              westDeg: 118.0,
              southDeg: 28.0,
              eastDeg: 122.0,
              northDeg: 32.0,
              isTestImagery: true,
            },
          },
        ],
      });

      const patchBytes = encodeTwinSceneProjectPatchDtpcFb(doc, {
        projectName: project.name,
        layerId: "whaletwin-t5-gis",
        layerName: "GIS 影像基准",
        presetId: "3d-whaletwin",
      });
      const patchRes = await request.patch(
        `${env.baseUrl}/api/projects/${encodeURIComponent(project.id)}`,
        {
          headers: {
            "Content-Type": FLATBUFFERS_CONTENT_TYPE,
            Accept: FLATBUFFERS_CONTENT_TYPE,
          },
          data: Buffer.from(patchBytes),
        },
      );
      expect(patchRes.status()).toBe(200);

      // Verify persisted DTCD encodes 2-element map-center as TwinPropFloatList
      const detail = await getProjectViaApi(request, project.id);
      expect(detail.dtpjSnapshot).toBeTruthy();
      const rawDtpj = pj.PublishedProject.getRootAsPublishedProject(
        assertFlatBuffersIdentifier(detail.dtpjSnapshot!, DTPJ_FILE_IDENTIFIER),
      );
      const rawSnap = rawDtpj.boards(0)?.canvasSnapshotArray();
      expect(rawSnap).toBeTruthy();
      const dtcdRoot = cd.CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
        assertFlatBuffersIdentifier(rawSnap!, DTCD_FILE_IDENTIFIER),
      );
      const board = dtcdRoot.activeBoard()!;
      let twin = board.twinScene();
      if (!twin) {
        for (let i = 0; i < board.layersLength(); i += 1) {
          const cand = board.layers(i)?.twinScene()?.twinScene();
          if (cand) {
            twin = cand;
            break;
          }
        }
      }
      expect(twin).toBeTruthy();
      const imageryWire = twin!.nodes(0)!;
      let mapCenterType: cd.TwinPropValue | null = null;
      let mapCenterLen = 0;
      for (let i = 0; i < imageryWire.extraPropsLength(); i += 1) {
        const entry = imageryWire.extraProps(i);
        if (entry?.key() === "map-center") {
          mapCenterType = entry.valType();
          if (mapCenterType === cd.TwinPropValue.TwinPropFloatList) {
            mapCenterLen = entry.val(new cd.TwinPropFloatList())?.itemsLength() ?? 0;
          }
        }
      }
      expect(mapCenterType).toBe(cd.TwinPropValue.TwinPropFloatList);
      expect(mapCenterLen).toBe(2);

      await page.reload();
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "menu");
      await assertCanvasNonBlank(page);

      const beforeOrbit = await captureCanvasPng(page);
      await orbit3DCanvas(page, 60, -20);
      const afterOrbit = await captureCanvasPng(page);
      assertCanvasMutated(beforeOrbit, afterOrbit, 0.0005);

      const hud = await toggleDebugTelemetryHud(page);
      await expect(hud).toBeVisible();
      const reading = await readTelemetryBar(page);
      expect(reading.rawText).not.toMatch(/OriginDistanceExceeded|331\d{4}|3\d{6}\.\d+m/);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T5-E2E-02: Published multi-board script onDestroy -> switch-back re-runs onMount without double destroy", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const env = getRuntimeEnv();
      const created = await createProjectViaApi(request, "t5-e2e-02-lifecycle", "blank");
      createdIds.push(created.id);

      const b1Dtcd = encodeTwinSceneDocumentFb(
        {
          view: "board",
          background: "#0f172a",
          cuboids: [
            {
              id: "box-b1",
              name: "Board1Panel",
              center: [0, 0, 0],
              size: [300, 1, 180],
              color: [0.22, 0.62, 0.96],
            },
          ],
        },
        { boardId: "b1", boardName: "Board 1", wrapInBoardLayer: false },
      );
      const b2Dtcd = encodeTwinSceneDocumentFb(
        {
          view: "board",
          background: "#1e293b",
          cuboids: [
            {
              id: "box-b2",
              name: "Board2Panel",
              center: [0, 0, 0],
              size: [300, 1, 180],
              color: [0.16, 0.72, 0.54],
            },
          ],
        },
        { boardId: "b2", boardName: "Board 2", wrapInBoardLayer: false },
      );

      const dtpj = encodeDtpjFb({
        name: created.name,
        projectId: created.id,
        boards: [
          {
            id: "b1",
            name: "Board 1",
            canvasSnapshot: b1Dtcd,
            runtime: {
              view: "board",
              background: "#0f172a",
              cuboids: [
                {
                  id: "box-b1",
                  name: "Board1Panel",
                  center: [0, 0, 0],
                  size: [300, 1, 180],
                  color: [0.22, 0.62, 0.96],
                },
              ],
              extensions: [
                {
                  id: "ext-1",
                  name: "Counter",
                  enabled: true,
                  code: `
-- @lang: lua54
local Counter = {}
function Counter:mounted()
  Extension.emit("t5-mount", {})
end
function Counter:destroy()
  Extension.emit("t5-destroy", {})
end
return Counter
                  `.trim(),
                },
              ],
            },
          },
          {
            id: "b2",
            name: "Board 2",
            canvasSnapshot: b2Dtcd,
            runtime: {
              view: "board",
              background: "#1e293b",
              cuboids: [
                {
                  id: "box-b2",
                  name: "Board2Panel",
                  center: [0, 0, 0],
                  size: [300, 1, 180],
                  color: [0.16, 0.72, 0.54],
                },
              ],
            },
          },
        ],
      });

      const pubRes = await request.post(
        `${env.baseUrl}/api/projects/${encodeURIComponent(created.id)}/publish`,
        {
          headers: {
            "Content-Type": FLATBUFFERS_CONTENT_TYPE,
            Accept: FLATBUFFERS_CONTENT_TYPE,
            "X-Expected-Published-Hash": "none",
          },
          data: Buffer.from(dtpj),
        },
      );
      expect(pubRes.status()).toBe(200);
      const slug = decodeProjectEnvelopeFb(await pubRes.body()).projectDetail?.meta.publishedSlug;
      expect(slug).toBeTruthy();

      await context.addInitScript(() => {
        const w = window as unknown as { __t5MountCount?: number; __t5DestroyCount?: number };
        w.__t5MountCount = 0;
        w.__t5DestroyCount = 0;
        window.addEventListener("dt:dev-event", (ev) => {
          const name = (ev as CustomEvent<{ eventName?: string } | undefined>).detail?.eventName;
          if (name === "t5-mount") {
            w.__t5MountCount = (w.__t5MountCount ?? 0) + 1;
          } else if (name === "t5-destroy") {
            w.__t5DestroyCount = (w.__t5DestroyCount ?? 0) + 1;
          }
        });
      });

      const opened = await openPublishedAndWaitReady(
        context,
        `/publish/?project=${encodeURIComponent(slug!)}`,
        { canvasSelector: 'canvas[aria-label="发布场景"]' },
      );
      pubPage = opened.page;
      pubGate = opened.errorGate;

      await pubPage.waitForFunction(
        () => (window as unknown as { __t5MountCount?: number }).__t5MountCount === 1,
      );
      const boardSelect = getBoardSelector(pubPage);
      await expect(boardSelect).toBeVisible();
      await boardSelect.selectOption({ index: 1 });
      await pubPage.waitForFunction(
        () => (window as unknown as { __t5DestroyCount?: number }).__t5DestroyCount === 1,
      );

      await boardSelect.selectOption({ index: 0 });
      await pubPage.waitForFunction(
        () => (window as unknown as { __t5MountCount?: number }).__t5MountCount === 2,
      );
      const counts = await pubPage.evaluate(() => ({
        mountCount: (window as unknown as { __t5MountCount?: number }).__t5MountCount ?? 0,
        destroyCount: (window as unknown as { __t5DestroyCount?: number }).__t5DestroyCount ?? 0,
      }));
      expect(counts).toEqual({ mountCount: 2, destroyCount: 1 });

      pubGate?.assertClean();
      errorGate.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
      errorGate.detach();
    }
  });

  test("T5-E2E-03: Protocol-relative asset URL //evil.example rejected by DTPC upsert & DTPJ publish", async ({
    request,
  }) => {
    const env = getRuntimeEnv();
    const createRes = await request.post(`${env.baseUrl}/api/projects`, {
      headers: {
        "Content-Type": FLATBUFFERS_CONTENT_TYPE,
        Accept: FLATBUFFERS_CONTENT_TYPE,
      },
      data: Buffer.from(
        encodeProjectCreateFb({
          name: `t5-url-guard-${Date.now()}`,
          kind: "project",
          templateId: "blank-3d",
        }),
      ),
    });
    expect(createRes.status()).toBe(201);
    const projectId = decodeProjectEnvelopeFb(await createRes.body()).projectDetail!.meta.id;
    createdIds.push(projectId);

    const evilDoc = createMinimalTwinSceneV2Document({
      nodes: [
        {
          id: "evil-gltf",
          name: "EvilGltf",
          kind: "gltfModel",
          props: { modelUrl: "//evil.example/payload.glb" },
        },
      ],
    });

    const evilPatch = encodeTwinSceneProjectPatchDtpcFb(evilDoc, {
      projectName: "T5 URL Guard",
      layerId: "whaletwin-evil",
      layerName: "Evil",
      presetId: "3d-whaletwin",
    });
    const patchRes = await request.patch(
      `${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}`,
      {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
        },
        data: Buffer.from(evilPatch),
      },
    );
    expect(patchRes.status()).toBe(400);
    expect(patchRes.headers()["content-type"]).toContain(FLATBUFFERS_CONTENT_TYPE);
    const patchErr = decodeProjectEnvelopeFb(await patchRes.body());
    expect(patchErr.kind).toBe("error");
    expect(patchErr.errorMessage).toBeTruthy();

    const evilDtcd = encodeTwinSceneDocumentFb(evilDoc, {
      boardId: "b1",
      boardName: "Board 1",
      wrapInBoardLayer: true,
      layerId: "whaletwin-evil",
      layerName: "Evil",
      presetId: "3d-whaletwin",
    });
    const evilDtpj = encodeDtpjFb({
      name: "T5 URL Guard",
      projectId,
      boards: [{ id: "b1", name: "Board 1", canvasSnapshot: evilDtcd }],
    });
    const pubRes = await request.post(
      `${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}/publish`,
      {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
          "X-Expected-Published-Hash": "none",
        },
        data: Buffer.from(evilDtpj),
      },
    );
    expect(pubRes.status()).toBe(400);
    expect(pubRes.headers()["content-type"]).toContain(FLATBUFFERS_CONTENT_TYPE);
    const pubErr = decodeProjectEnvelopeFb(await pubRes.body());
    expect(pubErr.kind).toBe("error");
    expect(pubErr.errorMessage).toBeTruthy();
  });

  test("T5-E2E-04: Corrupt/truncated DTPJ upload & invalid HTTP Range 416 return pure FlatBuffers/status errors", async ({
    request,
  }) => {
    const env = getRuntimeEnv();
    const created = await createProjectViaApi(request, "t5-e2e-04-trunc", "blank-3d");
    createdIds.push(created.id);

    const corruptDtpj = createTruncatedCorruptDtpjBuffer();
    const pubRes = await request.post(
      `${env.baseUrl}/api/projects/${encodeURIComponent(created.id)}/publish`,
      {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
          "X-Expected-Published-Hash": "none",
        },
        data: corruptDtpj,
      },
    );
    expect(pubRes.status()).toBe(400);
    expect(pubRes.headers()["content-type"]).toContain(FLATBUFFERS_CONTENT_TYPE);
    const errEnv = decodeProjectEnvelopeFb(await pubRes.body());
    expect(errEnv.kind).toBe("error");
    expect(errEnv.errorMessage).toBeTruthy();

    // Upload a real small GLB asset and probe invalid Range requests -> 416
    const glbBuf = createMultiPartAssemblyGlbBuffer();
    const uploadRes = await request.post(`${env.baseUrl}/api/project-assets`, {
      headers: {
        "Content-Type": "model/gltf-binary",
        "x-asset-filename": "t5-range-probe.glb",
        Accept: FLATBUFFERS_CONTENT_TYPE,
      },
      data: glbBuf,
    });
    expect(uploadRes.status()).toBe(200);
    const uploaded = decodeAssetUploadFb(await uploadRes.body());
    expect(uploaded.url).toMatch(/^\/api\/project-assets\//);

    const multiRangeRes = await request.get(`${env.baseUrl}${uploaded.url}`, {
      headers: { Range: "bytes=0-0, 2-3" },
    });
    expect(multiRangeRes.status()).toBe(416);

    const oobRangeRes = await request.get(`${env.baseUrl}${uploaded.url}`, {
      headers: { Range: `bytes=${glbBuf.byteLength + 100}-${glbBuf.byteLength + 200}` },
    });
    expect(oobRangeRes.status()).toBe(416);
  });

  test("T5-E2E-05: Publish shortcut Ctrl+Alt+H toggles .viewer-bar cleanly under macOS Alt-modified key events", async ({
    context,
    request,
  }) => {
    let pubPage: Page | null = null;
    let pubGate: ErrorGate | null = null;

    try {
      const env = getRuntimeEnv();
      const created = await createProjectViaApi(request, "t5-e2e-05-shortcut", "blank");
      createdIds.push(created.id);

      const b1Dtcd = encodeTwinSceneDocumentFb(
        {
          view: "board",
          background: "#0f172a",
          cuboids: [
            {
              id: "box-shortcut",
              name: "ShortcutPanel",
              center: [0, 0, 0],
              size: [300, 1, 180],
              color: [0.22, 0.62, 0.96],
            },
          ],
        },
        { boardId: "b1", boardName: "B1", wrapInBoardLayer: false },
      );
      const dtpj = encodeDtpjFb({
        name: created.name,
        projectId: created.id,
        boards: [{ id: "b1", name: "B1", canvasSnapshot: b1Dtcd }],
      });

      const pubRes = await request.post(
        `${env.baseUrl}/api/projects/${encodeURIComponent(created.id)}/publish`,
        {
          headers: {
            "Content-Type": FLATBUFFERS_CONTENT_TYPE,
            Accept: FLATBUFFERS_CONTENT_TYPE,
            "X-Expected-Published-Hash": "none",
          },
          data: Buffer.from(dtpj),
        },
      );
      expect(pubRes.status()).toBe(200);
      const slug = decodeProjectEnvelopeFb(await pubRes.body()).projectDetail?.meta.publishedSlug;
      expect(slug).toBeTruthy();

      const opened = await openPublishedAndWaitReady(
        context,
        `/publish/?project=${encodeURIComponent(slug!)}`,
        { canvasSelector: 'canvas[aria-label="发布场景"]' },
      );
      pubPage = opened.page;
      pubGate = opened.errorGate;

      const bar = pubPage.locator(".viewer-bar");
      await expect(bar).toHaveAttribute("data-visible", "true");

      // Simulate macOS Option+H where event.key === "˙" while event.code === "KeyH"
      await pubPage.evaluate(() => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "˙",
            code: "KeyH",
            ctrlKey: true,
            altKey: true,
            bubbles: true,
          }),
        );
      });
      await expect(bar).toHaveAttribute("data-visible", "false");

      await pubPage.evaluate(() => {
        window.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "˙",
            code: "KeyH",
            ctrlKey: true,
            altKey: true,
            bubbles: true,
          }),
        );
      });
      await expect(bar).toHaveAttribute("data-visible", "true");

      pubGate?.assertClean();
    } finally {
      if (pubGate) pubGate.detach();
      if (pubPage) await pubPage.close();
    }
  });

  test("T5-E2E-06: ExplodeAnimation targeting TransformGroup wrapping async GltfModel mutates canvas on explode/gather", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const project = await create3DProject(page, request, "blank-3d", "t5-e2e-06-explode-group", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const uploaded = await uploadLocal3DAssetViaInput(page, {
        name: "t5-async-group-assembly.glb",
        mimeType: "model/gltf-binary",
        buffer: createMultiPartAssemblyGlbBuffer(),
      });
      expect(uploaded.status).toBe(200);

      const doc = createMinimalTwinSceneV2Document({
        cameras: [
          {
            id: "cam-explode",
            name: "MainCam",
            kind: "arcRotate",
            pose: { position: [0, 3.5, 9], target: [0, 0.5, 0] },
            fov: 45,
            near: 0.1,
            far: 1000,
          },
        ],
        nodes: [
          {
            id: "grp-async",
            name: "异步模型容器组",
            kind: "transformGroup",
          },
          {
            id: "gltf-child",
            name: "多部件装配模型",
            parentId: "grp-async",
            kind: "gltfModel",
            props: { modelUrl: uploaded.url },
          },
          {
            id: "exp-async",
            name: "容器组爆炸动画",
            kind: "explodeAnimation",
            props: {
              targetGroupId: "grp-async",
              explodeSpeed: 6.0,
              gatherSpeed: 6.0,
              distanceFactor: 2.5,
            },
          },
        ],
      });

      const patchBytes = encodeTwinSceneProjectPatchDtpcFb(doc, {
        projectName: project.name,
        layerId: "whaletwin-t5-explode",
        layerName: "异步爆炸容器组",
        presetId: "3d-whaletwin",
      });
      const patchRes = await request.patch(
        `${env.baseUrl}/api/projects/${encodeURIComponent(project.id)}`,
        {
          headers: {
            "Content-Type": FLATBUFFERS_CONTENT_TYPE,
            Accept: FLATBUFFERS_CONTENT_TYPE,
          },
          data: Buffer.from(patchBytes),
        },
      );
      expect(patchRes.status()).toBe(200);

      await page.reload();
      await waitForCanvasReady(page);

      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 8);
      await assertCanvasNonBlank(page);

      const compactPng = await captureCanvasPng(page);
      await clickCanvasPoint(page, 0.5, 0.5, "left");
      await page.waitForTimeout(700);
      await waitForAnimationFrames(page, 4);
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
});
