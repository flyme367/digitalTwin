import { execFileSync } from "node:child_process";
import { expect, test, type ConsoleMessage } from "@playwright/test";
import { PNG } from "pngjs";
import {
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  getRuntimeEnv,
  publishCurrentProject,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/oracles";
import {
  FLATBUFFERS_CONTENT_TYPE,
  decodeDeploymentFb,
  decodeDtpj,
  decodeProjectEnvelopeFb,
  encodeDtpjFb,
  encodeProjectCreateFb,
  encodeProjectPatchFb,
  encodeTwinSceneDocumentFb,
} from "../support/flatbuffersWire";
import { createMinimalSplatBuffer } from "../support/twin3dFixtures";
import {
  create3DProject,
  enterTwin3DEditMode,
  exitTwin3DEditMode,
  forceWebGl2Fallback,
  frame3DCamera,
  getRightPanel,
  insertTwin3DPreset,
  openPublishedAndWaitReady,
  readTelemetryBar,
  saveProjectViaMenu,
  select3DTreeNode,
  setFieldSwitch,
  setFieldText,
  toggleDebugTelemetryHud,
  uploadLocal3DAssetViaInput,
} from "../support/twin3dOracles";

const RENDER_EXTRACTION_WARN_RE = /extract|render_world|AlreadyExtracted|aabb|mesh|image|gltf|tile/i;

function extractGpuMemMb(text: string): number | null {
  // Note: `aside.debug-hud` rows are adjacent `<div>`s, so `textContent()` yields `Mem: 1.5 MBGPU:`.
  const match = text.match(/\b(?:Memory|Mem)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*MB(?=[^a-z]|GPU|$)/i);
  if (!match?.[1]) return null;
  const val = Number(match[1]);
  return Number.isFinite(val) ? val : null;
}

function buildAnimatedTexturedGlbBuffer(texSize = 1280): Buffer {
  const png = new PNG({ width: texSize, height: texSize });
  for (let y = 0; y < texSize; y += 1) {
    for (let x = 0; x < texSize; x += 1) {
      const idx = (y * texSize + x) * 4;
      const hash = ((x * 374761393) ^ (y * 668265263)) >>> 0;
      const mixed = Math.imul(hash, 1274126177) >>> 0;
      png.data[idx] = mixed & 0xff;
      png.data[idx + 1] = (mixed >>> 8) & 0xff;
      png.data[idx + 2] = (mixed >>> 16) & 0xff;
      png.data[idx + 3] = 255;
    }
  }
  const pngBuf = PNG.sync.write(png);

  // Place large embedded PNG in bufferView 0 *before* float geometry and keyframe views
  // so `repack_animated_glb_images` compacts dead PNG bytes and remaps offsets safely.
  const imgOffset = 0;
  const imgPad = (4 - (pngBuf.length % 4)) % 4;
  const posOffset = pngBuf.length + imgPad;
  const posBytes = 36; // 3 vec3 positions
  const uvOffset = posOffset + posBytes;
  const uvBytes = 24; // 3 vec2 UVs
  const timeOffset = uvOffset + uvBytes;
  const timeBytes = 8; // 2 float times
  const valOffset = timeOffset + timeBytes;
  const valBytes = 24; // 2 vec3 translations
  const rawBinLen = valOffset + valBytes;
  const binPad = (4 - (rawBinLen % 4)) % 4;
  const binLen = rawBinLen + binPad;

  const binBuf = Buffer.alloc(binLen, 0);
  pngBuf.copy(binBuf, imgOffset);

  const positions = [-0.6, 0.0, 0.0, 0.6, 0.0, 0.0, 0.0, 1.2, 0.0];
  positions.forEach((v, i) => binBuf.writeFloatLE(v, posOffset + i * 4));

  const uvs = [0.0, 0.0, 1.0, 0.0, 0.5, 1.0];
  uvs.forEach((v, i) => binBuf.writeFloatLE(v, uvOffset + i * 4));

  [0.0, 1.0].forEach((v, i) => binBuf.writeFloatLE(v, timeOffset + i * 4));
  [0.0, 0.0, 0.0, 0.0, 0.6, 0.0].forEach((v, i) => binBuf.writeFloatLE(v, valOffset + i * 4));

  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "AnimatedQuad", mesh: 0 }],
    materials: [
      {
        name: "NoisyMat",
        pbrMetallicRoughness: {
          baseColorTexture: { index: 0 },
          metallicFactor: 0.1,
          roughnessFactor: 0.8,
        },
        doubleSided: true,
      },
    ],
    textures: [{ source: 0 }],
    images: [{ bufferView: 0, mimeType: "image/png" }],
    meshes: [
      {
        name: "AnimatedQuadMesh",
        primitives: [
          {
            attributes: { POSITION: 0, TEXCOORD_0: 1 },
            material: 0,
          },
        ],
      },
    ],
    animations: [
      {
        name: "Hover",
        channels: [{ sampler: 0, target: { node: 0, path: "translation" } }],
        samplers: [{ input: 2, output: 3, interpolation: "LINEAR" }],
      },
    ],
    accessors: [
      {
        bufferView: 1,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [-0.6, 0.0, 0.0],
        max: [0.6, 1.2, 0.0],
      },
      { bufferView: 2, componentType: 5126, count: 3, type: "VEC2" },
      { bufferView: 3, componentType: 5126, count: 2, type: "SCALAR", min: [0.0], max: [1.0] },
      { bufferView: 4, componentType: 5126, count: 2, type: "VEC3" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: imgOffset, byteLength: pngBuf.length },
      { buffer: 0, byteOffset: posOffset, byteLength: posBytes },
      { buffer: 0, byteOffset: uvOffset, byteLength: uvBytes },
      { buffer: 0, byteOffset: timeOffset, byteLength: timeBytes },
      { buffer: 0, byteOffset: valOffset, byteLength: valBytes },
    ],
    buffers: [{ byteLength: rawBinLen }],
  };

  const jsonRaw = Buffer.from(JSON.stringify(gltf), "utf8");
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunkLen = jsonRaw.length + jsonPad;
  const totalLen = 12 + 8 + jsonChunkLen + 8 + binLen;

  const glb = Buffer.alloc(totalLen, 0);
  glb.writeUInt32LE(0x46546c67, 0);
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(totalLen, 8);
  glb.writeUInt32LE(jsonChunkLen, 12);
  glb.writeUInt32LE(0x4e4f534a, 16);
  jsonRaw.copy(glb, 20);
  if (jsonPad > 0) {
    glb.fill(0x20, 20 + jsonRaw.length, 20 + jsonChunkLen);
  }
  const binHeaderOff = 20 + jsonChunkLen;
  glb.writeUInt32LE(binLen, binHeaderOff);
  glb.writeUInt32LE(0x004e4942, binHeaderOff + 4);
  binBuf.copy(glb, binHeaderOff + 8);
  return glb;
}

async function sampleBrowserMemory(page: import("@playwright/test").Page) {
  return page.evaluate(() => {
    const perf = performance as Performance & {
      memory?: {
        usedJSHeapSize?: number;
        totalJSHeapSize?: number;
        jsHeapSizeLimit?: number;
      };
    };
    const canvas = document.querySelector("canvas[data-engine]") as HTMLCanvasElement | null;
    return {
      engine: canvas?.getAttribute("data-engine") ?? null,
      canvasWidth: canvas?.width ?? 0,
      canvasHeight: canvas?.height ?? 0,
      usedJsHeapMb:
        typeof perf.memory?.usedJSHeapSize === "number"
          ? Number((perf.memory.usedJSHeapSize / (1024 * 1024)).toFixed(2))
          : null,
      totalJsHeapMb:
        typeof perf.memory?.totalJSHeapSize === "number"
          ? Number((perf.memory.totalJSHeapSize / (1024 * 1024)).toFixed(2))
          : null,
    };
  });
}

test.describe("Zero-Copy GPU Rendering & Compaction E2E (WebGPU & WebGL2)", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  for (const backend of ["webgpu", "webgl2"] as const) {
    test(`ZC-E2E-01 renders static textures, .splat RENDER_WORLD meshes, compacted animated GLB, and published scene cleanly on ${backend}`, async ({
      page,
      context,
      request,
    }) => {
      test.setTimeout(180_000);
      const errorGate = attachErrorGate(page);
      const editorWarnings: string[] = [];
      const onEditorConsole = (msg: ConsoleMessage) => {
        if (msg.type() === "warning") editorWarnings.push(msg.text());
      };
      page.on("console", onEditorConsole);
      const env = getRuntimeEnv();

      try {
        if (backend === "webgl2") {
          await forceWebGl2Fallback(page);
        }

        await create3DProject(page, request, "industrial-park", `zero-copy-${backend}`, {
          trackIds: createdIds,
        });

        const gpuProbe = await page.evaluate(async () => {
          const nav = navigator as Navigator & {
            gpu?: { requestAdapter(): Promise<unknown | null> };
          };
          if (!nav.gpu?.requestAdapter) {
            return { hasGpuApi: false, hasAdapter: false };
          }
          const adapter = await nav.gpu.requestAdapter().catch(() => null);
          return { hasGpuApi: true, hasAdapter: Boolean(adapter) };
        });

        const canvas = await waitForCanvasReady(page);
        const editorEngine = await canvas.getAttribute("data-engine");
        console.log(
          `[zero-copy-e2e] backend=${backend} gpuProbe=${JSON.stringify(gpuProbe)} editorEngine=${editorEngine}`,
        );

        if (backend === "webgl2") {
          expect(editorEngine).toBe("webgl2");
        } else if (gpuProbe.hasAdapter) {
          expect(editorEngine).toBe("webgpu");
        } else {
          expect(editorEngine).toMatch(/^(webgpu|webgl2)$/);
        }

        await enterTwin3DEditMode(page, "menu");
        await frame3DCamera(page, [2.2, 1.4, 3.0], [0, 0.5, 0]);
        await waitForAnimationFrames(page, 4);
        const beforeImportPng = await captureCanvasPng(page);

        // 1. Gaussian `.splat` import via Worker + `RenderAssetUsages::RENDER_WORLD` rendering
        const splatBuf = createMinimalSplatBuffer();
        const splatUpload = await uploadLocal3DAssetViaInput(page, {
          name: "scan_points.splat",
          mimeType: "application/octet-stream",
          buffer: splatBuf,
        });
        expect(splatUpload.status).toBe(200);
        expect(splatUpload.url).toMatch(/^\/api\/project-assets\/[a-f0-9]{64}\//);

        // 2. Animated + textured `.glb` Worker optimization & dead image `bufferView` compaction
        const rawGlb = buildAnimatedTexturedGlbBuffer(1280);
        const glbUpload = await uploadLocal3DAssetViaInput(page, {
          name: "anim_tex.glb",
          mimeType: "model/gltf-binary",
          buffer: rawGlb,
        });
        expect(glbUpload.status).toBe(200);
        expect(glbUpload.url).toMatch(/^\/api\/project-assets\/[a-f0-9]{64}\//);

        const optimizedGlbRes = await request.get(`${env.baseUrl}${glbUpload.url}`);
        expect(optimizedGlbRes.status()).toBe(200);
        const optimizedGlbBytes = await optimizedGlbRes.body();
        expect(optimizedGlbBytes.subarray(0, 4).toString("utf8")).toBe("glTF");
        expect(optimizedGlbBytes.length).toBeLessThan(rawGlb.length);
        console.log(
          `[zero-copy-e2e] ${backend} anim_tex.glb compacted: ${rawGlb.length} -> ${optimizedGlbBytes.length} bytes`,
        );

        await waitForAnimationFrames(page, 6);
        const afterImportPng = await captureCanvasPng(page);
        assertCanvasMutated(beforeImportPng, afterImportPng, 0.0005);
        await assertCanvasNonBlank(page);

        // 3. Verify Bevy telemetry (`GpuOnlyMeshTelemetry` + vertex/draw metrics) & memory readout
        const hud = await toggleDebugTelemetryHud(page);
        await expect(hud).toBeVisible({ timeout: 5_000 });
        await expect
          .poll(
            async () => {
              const reading = await readTelemetryBar(page);
              return (
                (reading.drawCalls ?? 0) >= 1 &&
                (reading.vertices ?? 0) > 0 &&
                reading.textures === 1024
              );
            },
            { timeout: 10_000, message: "Expected live telemetry HUD vertices > 0 and MaxTexture 1024px" },
          )
          .toBe(true);
        // Wait well past frame 1 so ExtractSchedule runs GpuImage::take_gpu_data on the RENDER_WORLD GLB texture.
        await page.waitForTimeout(1200);
        await waitForAnimationFrames(page, 12);
        const editorTelemetry = await readTelemetryBar(page);
        const editorGpuMemMb = extractGpuMemMb(editorTelemetry.rawText);
        const editorMem = await sampleBrowserMemory(page);
        console.log(
          `[zero-copy-e2e] ${backend} editorTelemetry=${JSON.stringify({
            fps: editorTelemetry.fps,
            drawCalls: editorTelemetry.drawCalls,
            vertices: editorTelemetry.vertices,
            textures: editorTelemetry.textures,
            gpuMemMb: editorGpuMemMb,
            memoryLabel: editorTelemetry.memoryLabel,
            gpuMode: editorTelemetry.gpuMode,
          })} browserMem=${JSON.stringify(editorMem)}`,
        );
        expect(editorTelemetry.textures).toBe(1024);
        expect(editorGpuMemMb).not.toBeNull();
        expect(editorGpuMemMb!).toBeGreaterThanOrEqual(3.5);
        expect(editorGpuMemMb!).toBeLessThanOrEqual(6.0);

        // 4. Exit edit mode, save, publish, and release editor GPU loop before opening published runtime
        await exitTwin3DEditMode(page);
        await saveProjectViaMenu(page);
        const pub = await publishCurrentProject(page);
        const pubPath =
          backend === "webgl2"
            ? `${pub.publishPath}${pub.publishPath.includes("?") ? "&" : "?"}renderer=webgl2`
            : pub.publishPath;
        errorGate.assertClean();
        await page.goto("about:blank");

        const pubOpened = await openPublishedAndWaitReady(context, pubPath);
        const pubWarnings: string[] = [];
        pubOpened.page.on("console", (msg) => {
          if (msg.type() === "warning") pubWarnings.push(msg.text());
        });
        try {
          const pubEngine = await pubOpened.canvas.getAttribute("data-engine");
          if (backend === "webgl2") {
            expect(pubEngine).toBe("webgl2");
          } else if (gpuProbe.hasAdapter) {
            expect(pubEngine).toBe("webgpu");
          } else {
            expect(pubEngine).toMatch(/^(webgpu|webgl2)$/);
          }

          await waitForAnimationFrames(pubOpened.page, 6);
          await assertCanvasNonBlank(pubOpened.page, "canvas.scene[data-engine]");

          let publishedHudText = "";
          let pubDrawCalls = 0;
          let pubVertices = 0;
          await expect
            .poll(
              async () => {
                const txt = (await pubOpened.page.locator("aside.debug-hud").textContent()) ?? "";
                const match = txt.match(/DrawCalls:\s*(\d+)\s*\/\s*\d+\s*\|\s*Vertices:\s*(\d+)\s*\//);
                if (!match) return false;
                pubDrawCalls = Number(match[1]);
                pubVertices = Number(match[2]);
                publishedHudText = txt.replace(/\s+/g, " ").trim();
                return (
                  pubDrawCalls >= 1 &&
                  pubVertices > 0 &&
                  publishedHudText.includes("MaxTexture: 1024px")
                );
              },
              {
                timeout: 10_000,
                message: "Expected published debug-hud DrawCalls >= 1, Vertices > 0, and MaxTexture: 1024px",
              },
            )
            .toBe(true);
          await pubOpened.page.waitForTimeout(1200);
          await waitForAnimationFrames(pubOpened.page, 12);
          publishedHudText = ((await pubOpened.page.locator("aside.debug-hud").textContent()) ?? "")
            .replace(/\s+/g, " ")
            .trim();
          const pubGpuMemMb = extractGpuMemMb(publishedHudText);

          const pubMem = await sampleBrowserMemory(pubOpened.page);
          console.log(
            `[zero-copy-e2e] ${backend} publishedHud=${JSON.stringify({
              drawCalls: pubDrawCalls,
              vertices: pubVertices,
              gpuMemMb: pubGpuMemMb,
              hudSummary: publishedHudText,
            })} publishedMem=${JSON.stringify(pubMem)}`,
          );
          expect(publishedHudText).toContain("MaxTexture: 1024px");
          expect(pubGpuMemMb).not.toBeNull();
          expect(pubGpuMemMb!).toBeGreaterThanOrEqual(3.5);
          expect(pubGpuMemMb!).toBeLessThanOrEqual(6.0);
          expect(
            pubWarnings.filter((w) => /extract|render_world|AlreadyExtracted/i.test(w)),
          ).toEqual([]);

          pubOpened.errorGate?.assertClean();
        } finally {
          pubOpened.errorGate?.detach();
          await pubOpened.page.close();
        }

        expect(
          editorWarnings.filter((w) => /extract|render_world|AlreadyExtracted/i.test(w)),
        ).toEqual([]);
        errorGate.assertClean();
      } finally {
        page.off("console", onEditorConsole);
        errorGate.detach();
      }
    });
  }

  for (const backend of ["webgpu", "webgl2"] as const) {
    test(`ZC-E2E-02 renders 3D Tiles b3dm + i3dm (2x) + cmpt + cached b3dm with RENDER_WORLD textures/meshes and exact telemetry on ${backend}`, async ({
      page,
      context,
      request,
    }) => {
      test.setTimeout(180_000);
      const env = getRuntimeEnv();
      const warnings: string[] = [];
      const onConsole = (msg: ConsoleMessage) => {
        if (msg.type() === "warning") warnings.push(msg.text());
      };
      page.on("console", onConsole);
      const errorGate = attachErrorGate(page);

      const b3dmGlb = buildSolidTexturedGlb(512, [240, 60, 60, 255], 10, -2.5, 1.5, 0); // 30 verts, 1.0 MB
      const i3dmGlb = buildSolidTexturedGlb(256, [60, 220, 80, 255], 8, 0, 0, 0); // 24 verts * 2 = 48, 0.25 MB
      const cmptGlb = buildSolidTexturedGlb(256, [60, 120, 245, 255], 6, 0, 1.5, -1.5); // 18 verts, 0.25 MB
      const b3dmBuf = wrapB3dm(b3dmGlb, { height: [12.5] });
      const i3dmBuf = wrapI3dm(i3dmGlb, [
        [2.5, 1.0, 0],
        [2.5, 3.2, 0],
      ]);
      const cmptBuf = wrapCmpt([wrapB3dm(cmptGlb)]);

      const tileset = {
        asset: { version: "1.0", gltfUpAxis: "Y" },
        geometricError: 500,
        root: {
          boundingVolume: { box: [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10] },
          geometricError: 100,
          refine: "ADD",
          children: [
            {
              boundingVolume: { box: [-2.5, 1.5, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2] },
              geometricError: 0,
              refine: "ADD",
              content: { uri: "tile_a.b3dm" },
            },
            {
              boundingVolume: { box: [2.5, 2.0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2] },
              geometricError: 0,
              refine: "ADD",
              content: { uri: "tile_b.i3dm" },
            },
            {
              boundingVolume: { box: [0, 1.5, -1.5, 2, 0, 0, 0, 2, 0, 0, 0, 2] },
              geometricError: 0,
              refine: "ADD",
              content: { uri: "tile_c.cmpt" },
            },
            {
              boundingVolume: { box: [0, 4.0, 0, 2, 0, 0, 0, 2, 0, 0, 0, 2] },
              geometricError: 0,
              refine: "ADD",
              content: { uri: "tile_a.b3dm" },
            },
          ],
        },
      };

      const fetched: string[] = [];
      const corsHeaders = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, OPTIONS",
      };
      await context.route("**/api/mock/gis/boost/**", async (route) => {
        const url = new URL(route.request().url());
        fetched.push(url.pathname);
        if (url.pathname.endsWith("/tileset.json")) {
          await route.fulfill({
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/json" },
            body: JSON.stringify(tileset),
          });
        } else if (url.pathname.endsWith("/tile_a.b3dm")) {
          await route.fulfill({
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/octet-stream" },
            body: b3dmBuf,
          });
        } else if (url.pathname.endsWith("/tile_b.i3dm")) {
          await route.fulfill({
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/octet-stream" },
            body: i3dmBuf,
          });
        } else if (url.pathname.endsWith("/tile_c.cmpt")) {
          await route.fulfill({
            status: 200,
            headers: { ...corsHeaders, "Content-Type": "application/octet-stream" },
            body: cmptBuf,
          });
        } else {
          await route.fulfill({ status: 404, headers: corsHeaders, body: "not found" });
        }
      });

      try {
        if (backend === "webgl2") {
          await forceWebGl2Fallback(page);
        }
        await create3DProject(page, request, "blank-3d", `zc-tiles3d-${backend}`, {
          trackIds: createdIds,
        });
        const canvas = await waitForCanvasReady(page);
        const engine = await canvas.getAttribute("data-engine");
        if (backend === "webgl2") expect(engine).toBe("webgl2");

        await enterTwin3DEditMode(page, "menu");
        await frame3DCamera(page, [0, 2.5, 10], [0, 1.8, 0]);
        await toggleDebugTelemetryHud(page);
        await waitForAnimationFrames(page, 6);
        const baseTel = await readTelemetryBar(page);
        const beforePng = await captureCanvasPng(page);

        await insertTwin3DPreset(page, "GIS", "倾斜摄影 3D Tiles");
        await select3DTreeNode(page, /倾斜摄影 3D Tiles/);
        const panel = getRightPanel(page);
        await setFieldText(
          panel,
          /^Tileset 清单路径$/,
          `${env.mockUrl}/api/mock/gis/boost/tileset.json`,
        );

        await expect
          .poll(
            () =>
              fetched.some((p) => p.endsWith("/tile_a.b3dm")) &&
              fetched.some((p) => p.endsWith("/tile_b.i3dm")) &&
              fetched.some((p) => p.endsWith("/tile_c.cmpt")),
            { timeout: 15_000 },
          )
          .toBe(true);

        // Wait well past frame 1 so ExtractSchedule runs take_gpu_data for all tiles.
        await page.waitForTimeout(1500);
        await waitForAnimationFrames(page, 20);
        const afterTel = await readTelemetryBar(page);
        const afterMemMb = extractGpuMemMb(afterTel.rawText);
        const afterPng = await captureCanvasPng(page);
        await assertCanvasNonBlank(page);
        assertCanvasMutated(beforePng, afterPng, 0.001);

        // Toggle lighting override (clones materials) & wireframe/rendered without extraction errors.
        await setFieldSwitch(panel, /^覆盖模型自发光\/光照$/, true);
        await waitForAnimationFrames(page, 10);
        const wireframeBtn = page.getByRole("button", { name: /线框/ }).first();
        if (await wireframeBtn.isVisible()) {
          await wireframeBtn.click();
          await waitForAnimationFrames(page, 8);
          const renderedBtn = page.getByRole("button", { name: /渲染/ }).first();
          if (await renderedBtn.isVisible()) {
            await renderedBtn.click();
            await waitForAnimationFrames(page, 8);
          }
        }

        await page.waitForTimeout(1000);
        await waitForAnimationFrames(page, 15);
        const laterTel = await readTelemetryBar(page);
        const laterMemMb = extractGpuMemMb(laterTel.rawText);

        // Move camera far away and back to exercise frustum culling / AABB survival after take_gpu_data.
        await frame3DCamera(page, [0, 2.5, 500], [0, 1.8, 0]);
        await waitForAnimationFrames(page, 8);
        await frame3DCamera(page, [0, 2.5, 10], [0, 1.8, 0]);
        await waitForAnimationFrames(page, 10);
        const backPng = await captureCanvasPng(page);
        assertCanvasMutated(beforePng, backPng, 0.001);

        const expectedVerts = (baseTel.vertices ?? 0) + 126;
        expect(afterTel.vertices).toBe(expectedVerts);
        expect(afterTel.textures).toBe(512);
        // PoT RGBA8 textures >= 64px receive full mip chains (4/3x factor) via ensure_image_mip_chain_and_anisotropy:
        // (1.0 MiB + 0.25 MiB + 0.25 MiB) * 4/3 = 2.0 MiB reported by estimate_2d_image_gpu_bytes.
        expect(afterMemMb).toBe(2);
        expect(laterTel.vertices).toBe(expectedVerts);
        expect(laterTel.textures).toBe(512);
        expect(laterMemMb).toBe(2);

        await exitTwin3DEditMode(page);
        await saveProjectViaMenu(page);
        const pub = await publishCurrentProject(page);
        const pubFetchStart = fetched.length;
        const pubPath =
          backend === "webgl2"
            ? `${pub.publishPath}${pub.publishPath.includes("?") ? "&" : "?"}renderer=webgl2`
            : pub.publishPath;
        await page.goto("about:blank");

        const pubOpened = await openPublishedAndWaitReady(context, pubPath);
        const pubWarnings: string[] = [];
        pubOpened.page.on("console", (msg) => {
          if (msg.type() === "warning") pubWarnings.push(msg.text());
        });
        try {
          await expect
            .poll(
              async () => {
                const txt = ((await pubOpened.page.locator("aside.debug-hud").textContent()) ?? "")
                  .replace(/\s+/g, " ")
                  .trim();
                return txt.includes(`Vertices: ${expectedVerts}`) && txt.includes("MaxTexture: 512px");
              },
              { timeout: 15_000 },
            )
            .toBe(true);
          await pubOpened.page.waitForTimeout(1500);
          await waitForAnimationFrames(pubOpened.page, 20);
          const hudText = ((await pubOpened.page.locator("aside.debug-hud").textContent()) ?? "")
            .replace(/\s+/g, " ")
            .trim();
          const pubMemMb = extractGpuMemMb(hudText);
          console.log(
            `[zero-copy-e2e] tiles3d ${backend} editorDc=${afterTel.drawCalls} pubFetched=${fetched.slice(pubFetchStart).length} publishedHud=${hudText}`,
          );
          expect(hudText).toContain(`Vertices: ${expectedVerts}`);
          expect(hudText).toContain("MaxTexture: 512px");
          // Full mip chain (4/3x) on PoT RGBA8 textures >= 64px yields 2.0 MiB in published HUD too.
          expect(pubMemMb).toBe(2);
          expect(pubWarnings.filter((w) => RENDER_EXTRACTION_WARN_RE.test(w))).toEqual([]);
          pubOpened.errorGate?.assertClean();
        } finally {
          pubOpened.errorGate?.detach();
          await pubOpened.page.close();
        }

        expect(warnings.filter((w) => RENDER_EXTRACTION_WARN_RE.test(w))).toEqual([]);
        errorGate.assertClean();
      } finally {
        page.off("console", onConsole);
        errorGate.detach();
      }
    });
  }

  test("ZC-E2E-03 exercises zero-copy backend Bytes DTPJ paths (create, deployment override, publish, Redis miss/hit/304, duplicate, save-as, clearScene)", async ({
    request,
  }) => {
    const env = getRuntimeEnv();
    const fbHeaders = {
      "Content-Type": FLATBUFFERS_CONTENT_TYPE,
      Accept: FLATBUFFERS_CONTENT_TYPE,
    };

    const emptyDtcd = encodeTwinSceneDocumentFb({ view: "board", cuboids: [] });
    const seedDtpj = (name: string, boardId: string, boardName: string, watermarkText: string) =>
      encodeDtpjFb({
        name,
        boards: [{ id: boardId, name: boardName, canvasSnapshot: emptyDtcd }],
        deployment: { watermarkEnabled: true, watermarkText },
      });

    // 1. POST /api/projects with embedded dtpjSnapshot (decode_upsert_bytes slice_ref)
    const initialDtpj = seedDtpj("零拷贝API项目", "board-zc-1", "初始零拷贝看板", "DRAFT-WM");
    const createRes = await request.post(`${env.baseUrl}/api/projects`, {
      headers: fbHeaders,
      data: Buffer.from(encodeProjectCreateFb({ name: "零拷贝API项目", dtpjSnapshot: initialDtpj })),
    });
    expect(createRes.status()).toBe(201);
    const createdEnv = decodeProjectEnvelopeFb(await createRes.body());
    const created = createdEnv.projectDetail!;
    const projectId = created.meta.id;
    createdIds.push(projectId);
    expect(created.dtpj?.boards[0]?.name).toBe("初始零拷贝看板");
    expect(created.dtpj?.deployment?.watermarkText).toBe("DRAFT-WM");

    // 2. POST /api/projects/{id}/deployment with empty body (uses stored draft Bytes)
    const emptyDepRes = await request.post(
      `${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}/deployment`,
      { headers: { Accept: FLATBUFFERS_CONTENT_TYPE }, data: Buffer.alloc(0) },
    );
    expect(emptyDepRes.status()).toBe(200);
    const emptyDep = decodeDeploymentFb(await emptyDepRes.body());
    expect(emptyDep.deployment?.watermarkText).toBe("DRAFT-WM");
    expect(emptyDep.exportedAtMs).toBeGreaterThan(0);

    // 3. POST /api/projects/{id}/deployment with non-empty override Bytes body
    const overrideDtpj = seedDtpj("零拷贝API项目", "board-zc-ov", "覆盖导出看板", "OVERRIDE-WM-ZC");
    const overrideDepRes = await request.post(
      `${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}/deployment`,
      { headers: fbHeaders, data: Buffer.from(overrideDtpj) },
    );
    expect(overrideDepRes.status()).toBe(200);
    const overrideDep = decodeDeploymentFb(await overrideDepRes.body());
    expect(overrideDep.deployment?.watermarkText).toBe("OVERRIDE-WM-ZC");
    expect(overrideDep.boards[0]?.name).toBe("覆盖导出看板");

    // 4. GET /api/projects/{id}/deployment confirms override did not mutate stored draft
    const getDepRes = await request.get(
      `${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}/deployment`,
      { headers: { Accept: FLATBUFFERS_CONTENT_TYPE } },
    );
    expect(getDepRes.status()).toBe(200);
    expect(decodeDeploymentFb(await getDepRes.body()).deployment?.watermarkText).toBe("DRAFT-WM");

    // 5. Publish, verify warm Redis hit, 304 ETag, then delete Redis key to exercise cold RustFS Bytes + re-warm
    const pubRes = await request.post(
      `${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}/publish`,
      {
        headers: { ...fbHeaders, "X-Expected-Published-Hash": "none" },
        data: Buffer.from(initialDtpj),
      },
    );
    expect(pubRes.status()).toBe(200);
    const pubDetail = decodeProjectEnvelopeFb(await pubRes.body()).projectDetail!;
    const slug = pubDetail.meta.publishedSlug!;
    const pubHash = pubDetail.meta.publishedHash!;
    expect(slug).toBeTruthy();
    expect(pubHash).toMatch(/^[a-f0-9]{64}$/);

    const warmRes = await request.get(`${env.baseUrl}/api/public/projects/${encodeURIComponent(slug)}`, {
      headers: { Accept: FLATBUFFERS_CONTENT_TYPE },
    });
    expect(warmRes.status()).toBe(200);
    const etag = warmRes.headers()["etag"]!;
    expect(etag).toBe(`"${pubHash}"`);
    const warmBytes = Buffer.from(await warmRes.body());
    expect(decodeDtpj(warmBytes).deployment?.watermarkText).toBe("DRAFT-WM");

    const notModRes = await request.get(
      `${env.baseUrl}/api/public/projects/${encodeURIComponent(slug)}`,
      { headers: { Accept: FLATBUFFERS_CONTENT_TYPE, "If-None-Match": etag } },
    );
    expect(notModRes.status()).toBe(304);

    const delOut = execFileSync(
      "docker",
      [
        "--context",
        "kiri",
        "exec",
        "digitaltwin-redis-1",
        "redis-cli",
        "-n",
        "15",
        "DEL",
        `public:project:dtpj:sha256:${pubHash}`,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    expect(delOut.trim()).toBe("1");
    const coldRes = await request.get(`${env.baseUrl}/api/public/projects/${encodeURIComponent(slug)}`, {
      headers: { Accept: FLATBUFFERS_CONTENT_TYPE },
    });
    expect(coldRes.status()).toBe(200);
    const coldBytes = Buffer.from(await coldRes.body());
    expect(coldBytes.equals(warmBytes)).toBe(true);

    const rewarmRes = await request.get(
      `${env.baseUrl}/api/public/projects/${encodeURIComponent(slug)}`,
      { headers: { Accept: FLATBUFFERS_CONTENT_TYPE } },
    );
    expect(rewarmRes.status()).toBe(200);
    expect(Buffer.from(await rewarmRes.body()).equals(warmBytes)).toBe(true);

    // 6. Duplicate project (Bytes load + rewrite + put_immutable)
    const dupRes = await request.post(
      `${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}/duplicate`,
      { headers: { Accept: FLATBUFFERS_CONTENT_TYPE } },
    );
    expect(dupRes.status()).toBe(201);
    const dupDetail = decodeProjectEnvelopeFb(await dupRes.body()).projectDetail!;
    createdIds.push(dupDetail.meta.id);
    expect(dupDetail.meta.id).not.toBe(projectId);
    expect(dupDetail.meta.publishedSlug).toBeNull();
    expect(dupDetail.dtpj?.boards[0]?.name).toBe("初始零拷贝看板");

    // 7. Save-as without override snapshot and with override snapshot
    const saveAsCopyRes = await request.post(
      `${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}/save-as`,
      { headers: fbHeaders, data: Buffer.from(encodeProjectPatchFb({ name: "另存继承副本" })) },
    );
    expect(saveAsCopyRes.status()).toBe(201);
    const saveAsCopy = decodeProjectEnvelopeFb(await saveAsCopyRes.body()).projectDetail!;
    createdIds.push(saveAsCopy.meta.id);
    expect(saveAsCopy.meta.publishedSlug).toBeNull();
    expect(saveAsCopy.dtpj?.boards[0]?.name).toBe("初始零拷贝看板");

    const saveAsOvRes = await request.post(
      `${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}/save-as`,
      {
        headers: fbHeaders,
        data: Buffer.from(
          encodeProjectPatchFb({
            name: "另存覆盖副本",
            dtpjSnapshot: seedDtpj("另存覆盖副本", "board-zc-sa", "另存覆盖看板", "SAVEAS-WM"),
          }),
        ),
      },
    );
    expect(saveAsOvRes.status()).toBe(201);
    const saveAsOv = decodeProjectEnvelopeFb(await saveAsOvRes.body()).projectDetail!;
    createdIds.push(saveAsOv.meta.id);
    expect(saveAsOv.meta.publishedSlug).toBeNull();
    expect(saveAsOv.dtpj?.boards[0]?.name).toBe("另存覆盖看板");
    expect(saveAsOv.dtpj?.deployment?.watermarkText).toBe("SAVEAS-WM");

    // 8. PATCH with clearScene: true
    const clearRes = await request.patch(
      `${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}`,
      { headers: fbHeaders, data: Buffer.from(encodeProjectPatchFb({ clearScene: true })) },
    );
    expect(clearRes.status()).toBe(200);
    const cleared = decodeProjectEnvelopeFb(await clearRes.body()).projectDetail!;
    expect(cleared.dtpj?.boards[0]?.name).not.toBe("初始零拷贝看板");
  });
});

function buildSolidTexturedGlb(
  texSize: number,
  rgba: [number, number, number, number],
  triCount: number,
  offsetX: number,
  offsetY: number,
  offsetZ: number,
): Buffer {
  const png = new PNG({ width: texSize, height: texSize });
  for (let y = 0; y < texSize; y += 1) {
    for (let x = 0; x < texSize; x += 1) {
      const idx = (y * texSize + x) * 4;
      const checker = ((x >> 4) ^ (y >> 4)) & 1;
      png.data[idx] = checker ? rgba[0] : Math.max(0, rgba[0] - 40);
      png.data[idx + 1] = checker ? rgba[1] : Math.max(0, rgba[1] - 40);
      png.data[idx + 2] = checker ? rgba[2] : Math.max(0, rgba[2] - 40);
      png.data[idx + 3] = rgba[3];
    }
  }
  const pngBuf = PNG.sync.write(png);

  const vertCount = triCount * 3;
  const posBytes = vertCount * 12;
  const normBytes = vertCount * 12;
  const uvBytes = vertCount * 8;
  const imgOffset = posBytes + normBytes + uvBytes;
  const rawBinLen = imgOffset + pngBuf.length;
  const binPad = (4 - (rawBinLen % 4)) % 4;
  const binLen = rawBinLen + binPad;
  const binBuf = Buffer.alloc(binLen, 0);

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  const writeVert = (vi: number, x: number, y: number, z: number, u: number, v: number) => {
    binBuf.writeFloatLE(x, vi * 12);
    binBuf.writeFloatLE(y, vi * 12 + 4);
    binBuf.writeFloatLE(z, vi * 12 + 8);
    binBuf.writeFloatLE(0, posBytes + vi * 12);
    binBuf.writeFloatLE(0, posBytes + vi * 12 + 4);
    binBuf.writeFloatLE(1, posBytes + vi * 12 + 8);
    binBuf.writeFloatLE(u, posBytes + normBytes + vi * 8);
    binBuf.writeFloatLE(v, posBytes + normBytes + vi * 8 + 4);
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  };

  for (let t = 0; t < triCount; t += 1) {
    const z = offsetZ + t * 0.01;
    writeVert(t * 3, offsetX - 1.2, offsetY - 1.2, z, 0, 0);
    writeVert(t * 3 + 1, offsetX + 1.2, offsetY - 1.2, z, 1, 0);
    writeVert(t * 3 + 2, offsetX, offsetY + 1.2, z, 0.5, 1);
  }
  pngBuf.copy(binBuf, imgOffset);

  const gltf = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "TileMesh", mesh: 0 }],
    meshes: [
      {
        primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, material: 0 }],
      },
    ],
    materials: [
      {
        pbrMetallicRoughness: {
          baseColorTexture: { index: 0 },
          metallicFactor: 0.0,
          roughnessFactor: 0.9,
        },
        emissiveFactor: [rgba[0] / 510, rgba[1] / 510, rgba[2] / 510],
        doubleSided: true,
      },
    ],
    textures: [{ source: 0 }],
    images: [{ bufferView: 3, mimeType: "image/png" }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: vertCount,
        type: "VEC3",
        min: [minX, minY, minZ],
        max: [maxX, maxY, maxZ],
      },
      { bufferView: 1, componentType: 5126, count: vertCount, type: "VEC3" },
      { bufferView: 2, componentType: 5126, count: vertCount, type: "VEC2" },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: posBytes, target: 34962 },
      { buffer: 0, byteOffset: posBytes, byteLength: normBytes, target: 34962 },
      { buffer: 0, byteOffset: posBytes + normBytes, byteLength: uvBytes, target: 34962 },
      { buffer: 0, byteOffset: imgOffset, byteLength: pngBuf.length },
    ],
    buffers: [{ byteLength: rawBinLen }],
  };

  const jsonRaw = Buffer.from(JSON.stringify(gltf), "utf8");
  const jsonPad = (4 - (jsonRaw.length % 4)) % 4;
  const jsonChunkLen = jsonRaw.length + jsonPad;
  const totalLen = 12 + 8 + jsonChunkLen + 8 + binLen;
  const glb = Buffer.alloc(totalLen, 0);
  glb.write("glTF", 0, "ascii");
  glb.writeUInt32LE(2, 4);
  glb.writeUInt32LE(totalLen, 8);
  glb.writeUInt32LE(jsonChunkLen, 12);
  glb.write("JSON", 16, "ascii");
  jsonRaw.copy(glb, 20);
  glb.fill(0x20, 20 + jsonRaw.length, 20 + jsonChunkLen);
  const binOff = 20 + jsonChunkLen;
  glb.writeUInt32LE(binLen, binOff);
  glb.write("BIN\0", binOff + 4, "ascii");
  binBuf.copy(glb, binOff + 8);
  return glb;
}

function padTileJson(obj: unknown, headerLen: number): Buffer {
  const raw = Buffer.from(JSON.stringify(obj), "utf8");
  const rem = (headerLen + raw.length) % 8;
  const pad = rem === 0 ? 0 : 8 - rem;
  const out = Buffer.alloc(raw.length + pad, 0x20);
  raw.copy(out, 0);
  return out;
}

function wrapB3dm(glb: Buffer, batchTable?: Record<string, unknown>): Buffer {
  const btJson = batchTable ? padTileJson(batchTable, 28) : Buffer.alloc(0);
  const pad = (8 - ((28 + btJson.length + glb.length) % 8)) % 8;
  const total = 28 + btJson.length + glb.length + pad;
  const out = Buffer.alloc(total, 0);
  out.write("b3dm", 0, "ascii");
  out.writeUInt32LE(1, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(0, 12);
  out.writeUInt32LE(0, 16);
  out.writeUInt32LE(btJson.length, 20);
  out.writeUInt32LE(0, 24);
  btJson.copy(out, 28);
  glb.copy(out, 28 + btJson.length);
  return out;
}

function wrapI3dm(glb: Buffer, positions: Array<[number, number, number]>): Buffer {
  const ftJson = padTileJson({ INSTANCES_LENGTH: positions.length, POSITION: { byteOffset: 0 } }, 32);
  const rawBinLen = positions.length * 12;
  const binPad = (8 - (rawBinLen % 8)) % 8;
  const ftBin = Buffer.alloc(rawBinLen + binPad, 0);
  positions.forEach(([x, y, z], i) => {
    ftBin.writeFloatLE(x, i * 12);
    ftBin.writeFloatLE(y, i * 12 + 4);
    ftBin.writeFloatLE(z, i * 12 + 8);
  });
  const total = 32 + ftJson.length + ftBin.length + glb.length;
  const out = Buffer.alloc(total, 0);
  out.write("i3dm", 0, "ascii");
  out.writeUInt32LE(1, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(ftJson.length, 12);
  out.writeUInt32LE(ftBin.length, 16);
  out.writeUInt32LE(0, 20);
  out.writeUInt32LE(0, 24);
  out.writeUInt32LE(1, 28);
  ftJson.copy(out, 32);
  ftBin.copy(out, 32 + ftJson.length);
  glb.copy(out, 32 + ftJson.length + ftBin.length);
  return out;
}

function wrapCmpt(innerTiles: Buffer[]): Buffer {
  const bodyLen = innerTiles.reduce((acc, b) => acc + b.length, 0);
  const total = 16 + bodyLen;
  const out = Buffer.alloc(total, 0);
  out.write("cmpt", 0, "ascii");
  out.writeUInt32LE(1, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(innerTiles.length, 12);
  let off = 16;
  for (const tile of innerTiles) {
    tile.copy(out, off);
    off += tile.length;
  }
  return out;
}
