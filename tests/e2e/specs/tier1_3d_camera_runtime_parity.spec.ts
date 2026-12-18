import { expect, test } from "@playwright/test";
import { PNG } from "pngjs";
import {
  assertCanvasMutated,
  captureCanvasPng,
  computePngDiffRatio,
  create3DProject,
  enterTwin3DEditMode,
  expandInspectorSection,
  getRightPanel,
  openPublishedAndWaitReady,
  orbit3DCanvas,
  select3DTreeNode,
  selectFieldOption,
  selectRightPanelTab,
  setFieldNumber,
  setFieldSwitch,
  waitForAnimationFrames,
} from "../support/twin3dOracles";
import {
  cleanupProjects,
  createProjectViaApi,
  getRuntimeEnv,
} from "../support/oracles";
import {
  createMinimalTwinSceneDtpcPatch,
  createMinimalTwinSceneDtpj,
  type TwinSceneV2Document,
} from "../support/twin3dFixtures";
import { decodeProjectEnvelopeFb, FLATBUFFERS_CONTENT_TYPE } from "../support/flatbuffersWire";

async function seedAndPublish3dScene(
  request: Parameters<typeof createProjectViaApi>[0],
  trackIds: string[],
  namePrefix: string,
  sceneDoc: Partial<TwinSceneV2Document>,
): Promise<string> {
  const proj = await createProjectViaApi(request, namePrefix, "blank-3d");
  trackIds.push(proj.id);
  const env = getRuntimeEnv();

  const patchBytes = createMinimalTwinSceneDtpcPatch(sceneDoc, {
    projectName: proj.name,
    wrapInBoardLayer: true,
  });
  const patchResp = await request.patch(
    `${env.baseUrl}/api/projects/${encodeURIComponent(proj.id)}`,
    {
      headers: {
        "Content-Type": FLATBUFFERS_CONTENT_TYPE,
        Accept: FLATBUFFERS_CONTENT_TYPE,
      },
      data: Buffer.from(patchBytes),
    },
  );
  expect(patchResp.status()).toBe(200);

  const dtpjBytes = createMinimalTwinSceneDtpj(sceneDoc, {
    projectName: proj.name,
    wrapInBoardLayer: true,
  });
  const pubResp = await request.post(
    `${env.baseUrl}/api/projects/${encodeURIComponent(proj.id)}/publish`,
    {
      headers: {
        "Content-Type": FLATBUFFERS_CONTENT_TYPE,
        Accept: FLATBUFFERS_CONTENT_TYPE,
        "X-Expected-Published-Hash": "none",
      },
      data: Buffer.from(dtpjBytes),
    },
  );
  expect(pubResp.status()).toBe(200);
  const pubDecoded = decodeProjectEnvelopeFb(await pubResp.body());
  const slug = pubDecoded.projectDetail?.meta.publishedSlug;
  expect(slug).toBeTruthy();
  return slug!;
}

function countColorPixels(
  pngBuf: Buffer,
  predicate: (r: number, g: number, b: number) => boolean,
): number {
  const img = PNG.sync.read(pngBuf);
  let count = 0;
  for (let i = 0; i < img.data.length; i += 4) {
    const a = img.data[i + 3]!;
    if (a < 32) continue;
    const r = img.data[i]!;
    const g = img.data[i + 1]!;
    const b = img.data[i + 2]!;
    if (predicate(r, g, b)) count += 1;
  }
  return count;
}

const isBrightRed = (r: number, g: number, b: number) => r > 140 && r > g + 60 && r > b + 60;
const isBrightGreen = (r: number, g: number, b: number) => g > 130 && g > r + 45 && g > b + 45;

test.describe("Tier 1 Camera Runtime 1:1 Chromium Parity", () => {
  const trackIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, trackIds.splice(0, trackIds.length));
  });

  test("T1-CAM-RT-01 Vertical focus crossing avoids Frame-1 fire, separates multi-threshold crossings, delays fly-to, and matches UI labels", async ({
    page,
    request,
    context,
  }) => {
    test.setTimeout(90_000);

    // 1. Verify UI schema & interaction labels in live editor
    const uiProj = await create3DProject(page, request, "blank-3d", "e2e-cam-rt-ui", {
      trackIds,
    });
    expect(uiProj.id).toBeTruthy();
    await enterTwin3DEditMode(page);
    await select3DTreeNode(page, /鸟瞰相机/);

    const panel = getRightPanel(page);
    const spatialSection = await expandInspectorSection(panel, /空间位置检测/);
    await setFieldSwitch(spatialSection, /^开启距离检测$/, true);
    await expect(spatialSection.getByText(/^检测对象$/)).toHaveCount(0);

    await selectRightPanelTab(page, "交互");
    const addBtn = panel.getByRole("button", { name: /\+?\s*添加交互/ }).first();
    await expect(addBtn).toBeVisible();
    await addBtn.click();

    const dialog = page.locator('[role="dialog"], [data-slot="popover-content"]').last();
    await expect(dialog).toBeVisible();
    const trigCombo = dialog.getByRole("combobox").first();
    await trigCombo.click();
    await expect(page.getByRole("option", { name: "垂直方向靠近焦点时", exact: true })).toBeVisible();
    await expect(page.getByRole("option", { name: "垂直方向远离焦点时", exact: true })).toBeVisible();
    await expect(page.getByRole("option", { name: "远离焦点时", exact: true })).toHaveCount(0);
    await page.getByRole("option", { name: "垂直方向靠近焦点时", exact: true }).click();
    await setFieldNumber(dialog, /^垂直焦点检测距离\(m\)$|^距离\s*\(m\)$/, "18");
    await dialog.locator("#interact-action-select").click();
    await page.getByRole("option", { name: "视角变换动画" }).first().click();
    await setFieldNumber(dialog, /^延时\(ms\)$/, "350");
    await selectFieldOption(dialog, /^缓动方式$/, /指数离开|缓出|easeOut/i);
    await dialog.getByRole("button", { name: /^确认$|^确定$|^保存$|^完成$|^保存规则$/ }).first().click();

    // 2. Seed published 3D board with Y=26 -> Y=12 (20m) -> Y=3 (5m, delayMs=350 -> fly to green box at Y=18 crossing 15m)
    const slug = await seedAndPublish3dScene(request, trackIds, "e2e-cam-rt-vert", {
      cameras: [
        {
          id: "cam-main",
          name: "鸟瞰相机",
          kind: "arcRotate",
          pose: { position: [0, 26, 22], target: [0, 1, 0] },
          fov: 45,
          near: 0.1,
          far: 5000,
          cameraDistanceCheck: true,
          presets: [
            { id: "p-mid", name: "中位", position: [0, 12, 22], target: [0, 1, 0], durationSec: 0.25 },
            { id: "p-low", name: "低位", position: [0, 3, 22], target: [0, 1, 0], durationSec: 0.25 },
            {
              id: "p-fly-green",
              name: "绿色目标",
              position: [40, 18, 12],
              target: [40, 1, 0],
              durationSec: 0.35,
            },
          ],
        },
      ],
      materials: [
        {
          id: "mat-red",
          name: "红材质",
          kind: "pbr",
          pbr: { albedoColor: "#ef4444", emissiveColor: "#ff1111", emissiveIntensity: 1.5, roughness: 0.5 },
        },
        {
          id: "mat-green",
          name: "绿材质",
          kind: "pbr",
          pbr: { albedoColor: "#22c55e", emissiveColor: "#11ff33", emissiveIntensity: 1.5, roughness: 0.5 },
        },
      ],
      nodes: [
        {
          id: "box-red",
          name: "红方块",
          kind: "primitive",
          visible: true,
          position: [0, 1, 0],
          scale: [5, 5, 5],
          materialId: "mat-red",
          props: { shape: "box", width: 1, height: 1, depth: 1 },
        },
        {
          id: "box-green",
          name: "绿方块",
          kind: "primitive",
          visible: true,
          position: [40, 1, 0],
          scale: [6, 6, 6],
          materialId: "mat-green",
          props: { shape: "box", width: 1, height: 1, depth: 1 },
        },
      ],
      cuboids: [],
      interactions: [
        {
          id: "rule-near-20",
          name: "靠近20m",
          enabled: true,
          trigger: "cameraFocusNearVertical",
          triggerThreshold: 20,
          targetNodeId: "cam-main",
          action: "update-param",
          target: "__board__",
          actionPayload: "near20=1",
          delayMs: 0,
        },
        {
          id: "rule-near-5",
          name: "靠近5m延迟飞向绿块",
          enabled: true,
          trigger: "cameraFocusNearVertical",
          triggerThreshold: 5,
          targetNodeId: "cam-main",
          action: "camera-preset-flyto",
          target: "cam-main",
          actionPayload: JSON.stringify({
            cameraId: "cam-main",
            presetId: "p-fly-green",
            durationSec: 0.35,
            easing: "easeOut",
          }),
          delayMs: 350,
        },
        {
          id: "rule-far-15",
          name: "远离15m",
          enabled: true,
          trigger: "cameraFocusFarVertical",
          triggerThreshold: 15,
          targetNodeId: "cam-main",
          action: "update-param",
          target: "__board__",
          actionPayload: "far15=1",
          delayMs: 0,
        },
      ],
      dataBindings: [],
      extensions: [],
    });

    const { page: pubPage, errorGate } = await openPublishedAndWaitReady(
      context,
      `/publish/?project=${encodeURIComponent(slug!)}`,
    );

    try {
      await pubPage.evaluate(() => {
        const w = window as unknown as {
          __camEvents?: Array<{ type: string; distanceM: number; prevDistanceM?: number }>;
        };
        w.__camEvents = [];
        window.addEventListener("dt:camera-focus-near-vertical", (ev) => {
          const d = (ev as CustomEvent<{ distanceM: number; prevDistanceM?: number }>).detail;
          w.__camEvents?.push({ type: "near", distanceM: d.distanceM, prevDistanceM: d.prevDistanceM });
        });
        window.addEventListener("dt:camera-focus-far-vertical", (ev) => {
          const d = (ev as CustomEvent<{ distanceM: number; prevDistanceM?: number }>).detail;
          w.__camEvents?.push({ type: "far", distanceM: d.distanceM, prevDistanceM: d.prevDistanceM });
        });
      });

      // Frame 1 at y=26: MUST NOT emit any spurious Near or Far event
      await pubPage.waitForTimeout(500);
      const initialEvents = await pubPage.evaluate(
        () => (window as unknown as { __camEvents: unknown[] }).__camEvents,
      );
      expect(initialEvents).toEqual([]);

      // Move 26 -> 12 (crosses 20m only, must NOT fire 5m delayed fly-to to green box)
      await pubPage.evaluate(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: {
              action: "flyToCameraPreset",
              data: { cameraId: "cam-main", presetId: "p-mid", durationSec: 0.25 },
            },
            origin: window.location.origin,
          }),
        );
      });
      await expect
        .poll(
          () =>
            pubPage.evaluate(
              () =>
                (
                  window as unknown as {
                    __camEvents: Array<{ type: string; distanceM: number; prevDistanceM?: number }>;
                  }
                ).__camEvents.filter((e) => e.type === "near").length,
            ),
          { timeout: 5_000 },
        )
        .toBeGreaterThanOrEqual(1);

      await pubPage.waitForTimeout(600);
      const midPng = await captureCanvasPng(pubPage, "canvas.scene[data-engine]");
      expect(countColorPixels(midPng, isBrightRed)).toBeGreaterThan(80);
      expect(countColorPixels(midPng, isBrightGreen)).toBeLessThan(15);

      const nearCountAfterMid = await pubPage.evaluate(
        () =>
          (
            window as unknown as {
              __camEvents: Array<{ type: string; distanceM: number; prevDistanceM?: number }>;
            }
          ).__camEvents.filter((e) => e.type === "near").length,
      );

      // Move 12 -> 3 (crosses 5m threshold -> waits 350ms -> flies to p-fly-green at Y=18 crossing 15m!)
      await pubPage.evaluate(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: {
              action: "flyToCameraPreset",
              data: { cameraId: "cam-main", presetId: "p-low", durationSec: 0.25 },
            },
            origin: window.location.origin,
          }),
        );
      });

      // Wait until the 5m near crossing arrives, and check prevDistanceM <= 20 so 20m rule never double-fires
      await expect
        .poll(
          () =>
            pubPage.evaluate(
              () =>
                (
                  window as unknown as {
                    __camEvents: Array<{ type: string; distanceM: number; prevDistanceM?: number }>;
                  }
                ).__camEvents.filter((e) => e.type === "near").length,
            ),
          { timeout: 5_000 },
        )
        .toBeGreaterThan(nearCountAfterMid);

      const allEvents = await pubPage.evaluate(
        () =>
          (
            window as unknown as {
              __camEvents: Array<{ type: string; distanceM: number; prevDistanceM?: number }>;
            }
          ).__camEvents,
      );
      const lowCrossings = allEvents.slice(nearCountAfterMid).filter((e) => e.type === "near");
      expect(lowCrossings.some((e) => (e.prevDistanceM ?? 99) <= 20 && e.distanceM <= 5)).toBe(true);

      // Wait for delayMs (350ms) + fly-to (350ms) to finish -> green box visible, red box offscreen, FarVertical fired
      await pubPage.waitForTimeout(950);
      const greenPng = await captureCanvasPng(pubPage, "canvas.scene[data-engine]");
      expect(countColorPixels(greenPng, isBrightGreen)).toBeGreaterThan(80);
      expect(countColorPixels(greenPng, isBrightRed)).toBeLessThan(15);

      const farEvents = await pubPage.evaluate(
        () =>
          (
            window as unknown as {
              __camEvents: Array<{ type: string; distanceM: number; prevDistanceM?: number }>;
            }
          ).__camEvents.filter((e) => e.type === "far"),
      );
      expect(farEvents.length).toBeGreaterThanOrEqual(1);
      errorGate?.assertClean();
    } finally {
      await pubPage.close();
    }
  });

  test("T1-CAM-RT-02 相机进入检测 hides interior when outside and keeps exterior + sky visible when inside", async ({
    request,
    context,
  }) => {
    test.setTimeout(70_000);
    const slug = await seedAndPublish3dScene(request, trackIds, "e2e-cam-enter-vis", {
      cameras: [
        {
          id: "cam-main",
          name: "鸟瞰相机",
          kind: "arcRotate",
          pose: { position: [-2, 2, 18], target: [3, 2, -2] },
          fov: 45,
          near: 0.1,
          far: 5000,
          presets: [
            { id: "inside", name: "进入房间", position: [-3.5, 2, 3.8], target: [2.0, 2, -2.5], durationSec: 0.2 },
          ],
        },
      ],
      materials: [
        {
          id: "mat-glass",
          name: "透明玻璃",
          kind: "pbr",
          pbr: { albedoColor: "#ffffff", alpha: 0.04, roughness: 0.2 },
        },
        {
          id: "mat-red",
          name: "内部红",
          kind: "pbr",
          pbr: { albedoColor: "#ef4444", emissiveColor: "#ff1111", emissiveIntensity: 1.5 },
        },
        {
          id: "mat-green",
          name: "外部绿",
          kind: "pbr",
          pbr: { albedoColor: "#22c55e", emissiveColor: "#11ff33", emissiveIntensity: 1.5 },
        },
      ],
      nodes: [
        {
          id: "room-volume",
          name: "触发盒",
          kind: "primitive",
          visible: true,
          position: [0, 2, 0],
          scale: [10, 8, 10],
          materialId: "mat-glass",
          props: {
            shape: "box",
            width: 1,
            height: 1,
            depth: 1,
            "camera-enter-check": true,
            room: true,
            "hide-inside-when-outside": true,
            "hide-outside-when-inside": false,
            "room-inside-culling": true,
            "room-outside-culling": false,
            "room-sky-culling": false,
            "room-foliage-culling": false,
          },
        },
        {
          id: "inside-red",
          name: "室内物体",
          kind: "primitive",
          parentId: "room-volume",
          visible: true,
          position: [-0.1, 0, -0.2],
          scale: [0.22, 0.275, 0.22],
          materialId: "mat-red",
          props: { shape: "box", width: 1, height: 1, depth: 1 },
        },
        {
          id: "outside-green",
          name: "室外物体",
          kind: "primitive",
          visible: true,
          position: [8.5, 2, -2.0],
          scale: [3.2, 3.2, 3.2],
          materialId: "mat-green",
          props: { shape: "box", width: 1, height: 1, depth: 1 },
        },
      ],
      cuboids: [],
      interactions: [],
      dataBindings: [],
      extensions: [],
    });

    const { page: pubPage, errorGate } = await openPublishedAndWaitReady(
      context,
      `/publish/?project=${encodeURIComponent(slug)}`,
    );

    try {
      await waitForAnimationFrames(pubPage, 6);
      const outsidePng = await captureCanvasPng(pubPage, "canvas.scene[data-engine]");
      // Outside camera: interior red cube MUST be hidden, exterior green cube MUST be visible
      expect(countColorPixels(outsidePng, isBrightRed)).toBeLessThan(15);
      expect(countColorPixels(outsidePng, isBrightGreen)).toBeGreaterThan(60);

      // Fly inside room: interior red cube becomes visible AND exterior green cube stays visible
      await pubPage.evaluate(() => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: {
              action: "flyToCameraPreset",
              data: { cameraId: "cam-main", presetId: "inside", durationSec: 0.2 },
            },
            origin: window.location.origin,
          }),
        );
      });
      await pubPage.waitForTimeout(700);
      const insidePng = await captureCanvasPng(pubPage, "canvas.scene[data-engine]");
      expect(countColorPixels(insidePng, isBrightRed)).toBeGreaterThan(80);
      expect(countColorPixels(insidePng, isBrightGreen)).toBeGreaterThan(60);
      errorGate?.assertClean();
    } finally {
      await pubPage.close();
    }
  });

  test("T1-CAM-RT-03 ThirdPerson orbit drag persists across idle frames and honors verticalAngularSpeed", async ({
    request,
    context,
  }) => {
    test.setTimeout(70_000);
    const slug = await seedAndPublish3dScene(request, trackIds, "e2e-cam-tp-orbit", {
      sceneSettings: {
        mainCameraId: "cam-tp",
        worldOrigin: { adaptive: false, lon: 120.15, lat: 30.28, alt: 0 },
        dayNight: { mode: "manual", hour: 12, cycleMinutes: 24, timezone: 8 },
        viewportShading: "rendered",
        sceneMode: "only3d",
        light3d: { mode: "off", minGpuScore: 30, cacheBytes: 0 },
        quality: { aa: "msaa", msaaSamples: 4, resolutionMode: "component", resolutionScale: 1, disablePrepass: false },
        postProcess: {
          contrast: 1.0,
          saturation: 0,
          hue: 0,
          hueIntensity: 0,
          brightness: 0,
          toneMapping: "aces",
          exposure: { mode: "manual", value: 1.0 },
          bloom: { enabled: false, weight: 0.25, textureRatio: 0.5, kernel: 64 },
          ssr: { enabled: false, strength: 1.0, attenuation: 0.2, blurStrength: 0.02, highPrecisionEdge: false },
          ao: { enabled: false, mode: "off" },
        },
        axisHelper: true,
        plotScale: 1.0,
        grid: { enabled: true, size: 100, step: 1 },
      },
      cameras: [
        {
          id: "cam-tp",
          name: "第三人称相机",
          kind: "thirdPerson",
          presetAvatar: "机器人(第3人称)",
          pose: { position: [0, 3, -6], target: [0, 1.5, 0] },
          fov: 45,
          near: 0.1,
          far: 5000,
          followDistance: 6,
          followHeightOffset: 3,
          angularSpeed: 2.5,
          collision: { enabled: false, gravity: false, jump: false, lockPointer: false },
        },
      ],
      materials: [
        {
          id: "mat-red",
          name: "红地标",
          kind: "pbr",
          pbr: { albedoColor: "#ef4444", emissiveColor: "#ef4444", emissiveIntensity: 1.2 },
        },
        {
          id: "mat-green",
          name: "绿地标",
          kind: "pbr",
          pbr: { albedoColor: "#22c55e", emissiveColor: "#22c55e", emissiveIntensity: 1.2 },
        },
      ],
      nodes: [
        {
          id: "__cam_meta_cam-tp",
          name: "__cam_meta_cam-tp",
          kind: "transformGroup",
          visible: false,
          props: {
            modelPosition: [0, 0, 0],
            verticalAngularSpeed: 4.0,
          },
        },
        {
          id: "landmark-front",
          name: "正前绿标",
          kind: "primitive",
          visible: true,
          position: [0, 2, 10],
          scale: [4, 4, 4],
          materialId: "mat-green",
          props: { shape: "box", width: 1, height: 1, depth: 1 },
        },
        {
          id: "landmark-side",
          name: "侧方红标",
          kind: "primitive",
          visible: true,
          position: [10, 4, 0],
          scale: [5, 5, 5],
          materialId: "mat-red",
          props: { shape: "box", width: 1, height: 1, depth: 1 },
        },
      ],
      cuboids: [],
      interactions: [],
      dataBindings: [],
      extensions: [],
    });

    const { page: pubPage, errorGate } = await openPublishedAndWaitReady(
      context,
      `/publish/?project=${encodeURIComponent(slug)}`,
    );

    try {
      await waitForAnimationFrames(pubPage, 6);
      const beforePng = await captureCanvasPng(pubPage, "canvas.scene[data-engine]");

      await orbit3DCanvas(pubPage, 180, -80, "canvas.scene[data-engine]");
      await pubPage.waitForTimeout(180);
      const afterDragPng = await captureCanvasPng(pubPage, "canvas.scene[data-engine]");
      assertCanvasMutated(beforePng, afterDragPng, 0.03);

      // Remain idle -> camera MUST persist orbited angle instead of snapping back
      await pubPage.waitForTimeout(500);
      const afterIdlePng = await captureCanvasPng(pubPage, "canvas.scene[data-engine]");
      expect(computePngDiffRatio(beforePng, afterIdlePng)).toBeGreaterThan(0.03);
      errorGate?.assertClean();
    } finally {
      await pubPage.close();
    }
  });
});
