import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { PNG } from "pngjs";
import {
  assertCanvasNonBlank,
  attachErrorGate,
  cleanupProjects,
  createProjectViaApi,
  getRuntimeEnv,
  publishCurrentProject,
  waitForCanvasReady,
} from "../support/oracles";
import {
  create3DProject,
  enterTwin3DEditMode,
  forceWebGl2Fallback,
  selectTwin3DCategory,
  waitForAnimationFrames,
} from "../support/twin3dOracles";

const KIT_DIR = path.resolve(__dirname, "../../../backend\u200c/kits/smart-factory");
const MODEL_DIR = path.join(KIT_DIR, "v2");
const RENDER_OUT_DIR = path.join(MODEL_DIR, "renders");
const SAMPLE_ORANGE_TANK_GLB = path.join(MODEL_DIR, "accent_tank_orange_dark.glb");

function readGlb(filename: string) {
  const data = fs.readFileSync(path.join(MODEL_DIR, filename));
  expect(data.toString("ascii", 0, 4)).toBe("glTF");
  expect(data.readUInt32LE(8)).toBe(data.length);
  const end = 20 + data.readUInt32LE(12);
  const json = JSON.parse(data.toString("utf8", 20, end)) as {
    images: { name: string; bufferView: number }[];
    bufferViews: { byteOffset?: number; byteLength: number; byteStride?: number }[];
    accessors: { componentType: number; bufferView: number; byteOffset?: number; count: number; type: string }[];
    materials: {
      name: string;
      emissiveTexture?: { index: number; texCoord?: number };
      pbrMetallicRoughness: { roughnessFactor?: number; metallicRoughnessTexture?: { index: number } };
    }[];
    meshes: { primitives: { material: number }[] }[];
    textures: { source: number }[];
    nodes: { name: string; mesh?: number; translation?: number[]; rotation?: number[] }[];
    scene: number;
    scenes: { nodes: number[] }[];
    animations: {
      name: string;
      channels: { sampler: number; target: { node: number; path: string } }[];
      samplers: { output: number }[];
    }[];
  };
  const bin = data.subarray(end + 8);
  function textureBytes(index: number) {
    const image = json.images[json.textures[index]!.source]!;
    const view = json.bufferViews[image.bufferView]!;
    const start = view.byteOffset ?? 0;
    return bin.subarray(start, start + view.byteLength);
  }
  function translations(node: string) {
    const clip = json.animations[0]!;
    const channel = clip.channels.find(({ target }) =>
      json.nodes[target.node]!.name === node && target.path === "translation",
    )!;
    const accessor = json.accessors[clip.samplers[channel.sampler]!.output]!;
    expect([accessor.type, accessor.componentType]).toEqual(["VEC3", 5126]);
    const view = json.bufferViews[accessor.bufferView]!;
    const start = (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    return Array.from({ length: accessor.count }, (_, i) => {
      const offset = start + i * (view.byteStride ?? 12);
      return { x: bin.readFloatLE(offset), z: bin.readFloatLE(offset + 8) };
    });
  }
  return { json, textureBytes, translations };
}

test("factory GLBs embed the graded UV1 deck and a single synchronized gate clip", () => {
  for (const mode of ["dark", "day"]) {
    const { json, textureBytes } = readGlb(`factory_${mode}.glb`);
    const deck = json.materials.find((m) => m.name === `deck_top_${mode}`)?.emissiveTexture;
    expect(deck?.texCoord).toBe(1);
    const baked = fs.readFileSync(path.join(MODEL_DIR, "lightmaps", `factory_${mode}_deck_gi.png`));
    expect(textureBytes(deck!.index).equals(baked), `${mode} stale deck`).toBe(true);
    // The editable .blend has these objects, the static GLB must exclude them.
    expect(json.nodes.some(({ name }) => /^(gate_truck|gate_hinge|accent_tank_orange)/.test(name))).toBe(false);
    // Each lightmap is packed against just one mesh. A second user would
    // sample unrelated parts of the same atlas on e.g. the vessel hatches.
    for (const [index, mat] of json.materials.entries()) {
      if (mat.emissiveTexture?.texCoord !== 1) continue;
      const users = json.meshes.filter((mesh) => mesh.primitives.some((p) => p.material === index));
      expect(users, `UV1 lightmap shared by unrelated geometry on ${mat.name}`).toHaveLength(1);
    }

    const { json: gate, translations } = readGlb(`gate_${mode}.glb`);
    expect(gate.animations.map((a) => a.name)).toEqual(["GateCycle"]);
    const channels = gate.animations[0]!.channels.map(({ target }) =>
      [gate.nodes[target.node]!.name, target.path],
    );
    expect(channels).toEqual(expect.arrayContaining([
      ["gate_hinge", "rotation"], ["gate_truck", "translation"], ["gate_truck", "rotation"],
    ]));
    // The cab mesh faces +X. Its local quarter turn must point it into
    // the factory (-Z in glTF), then the truck turns left and parks.
    const cab = gate.nodes.find(({ name }) => name === "shuttle_truck_cab")!;
    const [, y, , w] = cab.rotation!;
    expect(2 * y! * w!).toBeCloseTo(1);
    const entry = translations("gate_truck");
    expect(entry[0]!.z).toBeGreaterThan(3);
    // Check the inbound lane only. Once the rear axle clears the gate,
    // the cab swings a little wider than the final parking position.
    const lane = entry.filter((p) => p.z >= -2);
    expect(lane.every((p, i) => !i || p.z <= lane[i - 1]!.z + 1e-5)).toBe(true);
    expect(entry.filter((p, i) => i > 0 && p.z < 0 && entry[i - 1]!.z >= 0)).toHaveLength(1);
    expect(entry.at(-1)!.z).toBeLessThan(-3);
    expect(entry.at(-1)!.x).toBeLessThan(-4);
  }
});

test("roads stay rough while polished factory pads and roofs use stable reflections", () => {
  const { json, textureBytes } = readGlb("factory_dark.glb");
  const ground = json.materials.find((m) => m.name === "ground_mat")!.pbrMetallicRoughness;
  // glTF uses linear G for roughness. Check the actual embedded road map,
  // not just the material factor, which defaults to 1 for textured surfaces.
  const map = PNG.sync.read(textureBytes(ground.metallicRoughnessTexture!.index));
  let roughnessMin = 255;
  for (let i = 1; i < map.data.length; i += 4) roughnessMin = Math.min(roughnessMin, map.data[i]!);
  expect((roughnessMin / 255) * (ground.roughnessFactor ?? 1)).toBeGreaterThan(0.4);
  for (const name of ["roof_mirror", "deck_top_dark", "pad_steel"]) {
    const material = json.materials.find((m) => m.name === name)!.pbrMetallicRoughness;
    // ssr_override.wesl uses a fixed mirror ray at or below this threshold.
    expect(material.roughnessFactor, name).toBeLessThanOrEqual(0.02);
  }
  const tank = readGlb("tank_farm.glb").json;
  const floor = tank.materials.find((m) => m.name === "tf_ground")!.pbrMetallicRoughness;
  expect(floor.roughnessFactor).toBeGreaterThan(0.45);
  // Liquid overrides cascade to children. The pressure wall must be an
  // independent opaque node at the same origin to write depth for the fog.
  const roots = tank.scenes[tank.scene]!.nodes.map((id) => tank.nodes[id]!);
  for (const [outer, inside] of [
    ["front_cyl_1", "lining_blue"],
    ["front_cyl_3", "lining_amber"],
    ["mid_sphere_2", "lining_sphere"],
  ]) {
    const shell = roots.find((n) => n.name === outer);
    const wall = roots.find((n) => n.name === inside);
    expect(shell?.mesh, outer).toBeDefined();
    expect(wall?.mesh, inside).toBeDefined();
    expect(wall!.translation).toEqual(shell!.translation);
    const material = tank.meshes[wall!.mesh!]!.primitives[0]!.material;
    expect(tank.materials[material]!.name).toBe("tf_pressure_wall");
  }
});

const BOARDS = [
  { label: "暗色全景", file: "live_dark_hud.png" },
  { label: "白模日景", file: "live_day_hud.png" },
  { label: "暗色纯净", file: "live_dark_clean.png" },
  { label: "储罐区详情", file: "live_tank_farm.png" },
] as const;

// Measure the full-resolution frame. Thumbnail averaging hides the tower
// lattice and a hazy mountain backdrop can still have a high mean luminance.
function assertFactoryDetail(png: Buffer): void {
  const { data, width, height } = PNG.sync.read(png);
  // Compare adjacent pixels at the test viewport's scale, including on HiDPI.
  const step = Math.max(1, Math.round(width / 1280));
  const lumaAt = (i: number) => 0.2126 * data[i]! + 0.7152 * data[i + 1]! + 0.0722 * data[i + 2]!;
  const sample = (x0: number, y0: number, x1: number, y1: number) => {
    let sum = 0, squared = 0, blue = 0, amber = 0, edges = 0, count = 0;
    for (let y = Math.max(step, Math.floor(height * y0)); y < Math.floor(height * y1); y++) {
      for (let x = Math.max(step, Math.floor(width * x0)); x < Math.floor(width * x1); x++) {
        const i = (y * width + x) * 4;
        const r = data[i]!, b = data[i + 2]!;
        const luma = lumaAt(i);
        sum += luma;
        squared += luma * luma;
        const dx = Math.abs(luma - lumaAt(i - 4 * step));
        const dy = Math.abs(luma - lumaAt(i - 4 * step * width));
        if (dx + dy > 50) edges++;
        if (b - r > 130) blue++;
        if (r - b > 130) amber++;
        count++;
      }
    }
    const contrast = Math.sqrt(Math.max(0, squared / count - (sum / count) ** 2));
    return { contrast, blue: blue / count, amber: amber / count, edges: edges / count };
  };
  const ridge = sample(0.24, 0.08, 0.32, 0.21);
  const towers = sample(0.45, 0.303, 0.64, 0.51);
  expect(ridge.contrast, "ridge and wind turbine must remain distinct").toBeGreaterThan(13);
  expect(towers.blue, "blue tower washed out").toBeGreaterThan(0.11);
  expect(towers.amber, "amber tower washed out").toBeGreaterThan(0.12);
  // Inside the blue tower, excluding its rim and the stack. Defocus can
  // erase these fine lines even when both tower colors still pass.
  const lattice = sample(0.465, 0.34, 0.489, 0.487);
  expect(lattice.edges, "cooling tower lattice has lost fine detail").toBeGreaterThan(0.08);
}

interface PngStats {
  meanLuma: number;
  meanR: number;
  meanG: number;
  meanB: number;
  hash: number;
}

async function measurePngStats(page: Page, png: Buffer): Promise<PngStats> {
  const dataUrl = `data:image/png;base64,${png.toString("base64")}`;
  return page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = (err) => reject(err);
    });
    const w = 160;
    const h = 90;
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("2d context unavailable");
    ctx.drawImage(img, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    let r = 0;
    let g = 0;
    let b = 0;
    let hash = 2166136261 >>> 0;
    const n = w * h;
    for (let i = 0; i < data.length; i += 4) {
      const rv = data[i] ?? 0;
      const gv = data[i + 1] ?? 0;
      const bv = data[i + 2] ?? 0;
      r += rv;
      g += gv;
      b += bv;
      hash ^= ((rv >> 4) << 8) | ((gv >> 4) << 4) | (bv >> 4);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    const meanR = r / n;
    const meanG = g / n;
    const meanB = b / n;
    return {
      meanLuma: 0.2126 * meanR + 0.7152 * meanG + 0.0722 * meanB,
      meanR,
      meanG,
      meanB,
      hash,
    };
  }, dataUrl);
}

async function samplePngRegionRgb(
  page: Page,
  png: Buffer,
  x: number,
  y: number,
  w: number,
  h: number,
): Promise<{ r: number; g: number; b: number }> {
  const dataUrl = `data:image/png;base64,${png.toString("base64")}`;
  return page.evaluate(
    async ({ src, rx, ry, rw, rh }) => {
      const img = new Image();
      img.src = src;
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = (err) => reject(err);
      });
      const c = document.createElement("canvas");
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext("2d");
      if (!ctx) throw new Error("2d context unavailable");
      ctx.drawImage(img, 0, 0);
      const { data } = ctx.getImageData(rx, ry, rw, rh);
      let r = 0;
      let g = 0;
      let b = 0;
      const n = rw * rh;
      for (let i = 0; i < data.length; i += 4) {
        r += data[i] ?? 0;
        g += data[i + 1] ?? 0;
        b += data[i + 2] ?? 0;
      }
      return { r: r / n, g: g / n, b: b / n };
    },
    { src: dataUrl, rx: x, ry: y, rw: w, rh: h },
  );
}

async function regionMeanAbsDiff(
  page: Page,
  pngA: Buffer,
  pngB: Buffer,
  x: number,
  y: number,
  w: number,
  h: number,
): Promise<number> {
  const srcA = `data:image/png;base64,${pngA.toString("base64")}`;
  const srcB = `data:image/png;base64,${pngB.toString("base64")}`;
  return page.evaluate(
    async ({ a, b, rx, ry, rw, rh }) => {
      const load = (src: string) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = (err) => reject(err);
          img.src = src;
        });
      const [imgA, imgB] = await Promise.all([load(a), load(b)]);
      const cA = document.createElement("canvas");
      const cB = document.createElement("canvas");
      cA.width = cB.width = imgA.naturalWidth;
      cA.height = cB.height = imgA.naturalHeight;
      const ctxA = cA.getContext("2d");
      const ctxB = cB.getContext("2d");
      if (!ctxA || !ctxB) throw new Error("2d context unavailable");
      ctxA.drawImage(imgA, 0, 0);
      ctxB.drawImage(imgB, 0, 0);
      const dA = ctxA.getImageData(rx, ry, rw, rh).data;
      const dB = ctxB.getImageData(rx, ry, rw, rh).data;
      let sum = 0;
      const count = rw * rh * 3;
      for (let i = 0; i < dA.length; i += 4) {
        sum +=
          Math.abs((dA[i] ?? 0) - (dB[i] ?? 0)) +
          Math.abs((dA[i + 1] ?? 0) - (dB[i + 1] ?? 0)) +
          Math.abs((dA[i + 2] ?? 0) - (dB[i + 2] ?? 0));
      }
      return sum / Math.max(1, count);
    },
    { a: srcA, b: srcB, rx: x, ry: y, rw: w, rh: h },
  );
}

async function getActiveBoardLabel(page: Page): Promise<string> {
  const boardSelect = page.locator("select").filter({ hasText: "暗色全景" }).first();
  return boardSelect.evaluate((el) => {
    const sel = el as HTMLSelectElement;
    return sel.selectedOptions[0]?.textContent?.trim() ?? "";
  });
}

async function waitForBoardLabel(page: Page, expected: string, timeout = 10_000): Promise<void> {
  await expect
    .poll(() => getActiveBoardLabel(page), {
      timeout,
      message: `expected active board to switch to ${expected}`,
    })
    .toBe(expected);
}

async function ensureViewerBarHidden(page: Page): Promise<void> {
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
  const bar = page.locator(".viewer-bar").first();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const hideBtn = page.getByRole("button", { name: "隐藏" });
    if (await hideBtn.isVisible().catch(() => false)) {
      const vis = await bar.getAttribute("data-visible").catch(() => null);
      if (vis === "false") break;
      await hideBtn.click();
    }
    await page.mouse.move(640, 12);
    await page.waitForTimeout(350);
    const vis = await bar.getAttribute("data-visible").catch(() => null);
    if (vis === "false") break;
  }
  await expect(bar).toHaveAttribute("data-visible", "false", { timeout: 5_000 });
  await page.waitForTimeout(260);
}

async function selectBoardByLabel(page: Page, label: string): Promise<void> {
  await page.mouse.move(640, 712);
  await page.waitForTimeout(320);
  const boardSelect = page.locator("select").filter({ hasText: "暗色全景" }).first();
  await expect(boardSelect).toBeVisible({ timeout: 5_000 });
  await boardSelect.selectOption({ label });
  await boardSelect.evaluate((el) => (el as HTMLElement).blur());
}

async function flyToPreset(page: Page, presetId: string, durationSec = 0.2): Promise<void> {
  await page.evaluate(
    ({ pid, dur }) => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            action: "flyToCameraPreset",
            data: { cameraId: "cam-main", presetId: pid, durationSec: dur },
          },
          origin: window.location.origin,
        }),
      );
    },
    { pid: presetId, dur: durationSec },
  );
  await page.waitForTimeout(1_400);
}

test.describe("Smart Factory Baked 3D Template Live Render", () => {
  test.setTimeout(360_000);
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("creates smart-factory-baked project, publishes, verifies WebGPU 4 boards, toolbar, orange-tank drilldown, tour, live animation, and WebGL2 fallback", async ({
    page,
    context,
    request,
  }) => {
    fs.mkdirSync(RENDER_OUT_DIR, { recursive: true });
    await page.setViewportSize({ width: 1280, height: 720 });
    const env = getRuntimeEnv();

    // Verify all baked GLB, smoke, toolbar icon, and HUD chart PNG assets are served cleanly from /kits/smart-factory/
    for (const rel of [
      "factory_dark.glb",
      "factory_day.glb",
      "tank_farm.glb",
      "gate_dark.glb",
      "gate_day.glb",
      "accent_tank_orange_dark.glb",
      "accent_tank_orange_day.glb",
      "warning_pin.glb",
      "truck_amber.glb",
      "truck_blue.glb",
      "truck_day.glb",
      "textures/smoke_puff.png",
      "textures/hud_logo_dark.png",
      "textures/hud_dark_area.png",
      "textures/hud_dark_bar.png",
      "textures/hud_dark_line.png",
      "textures/hud_dark_gauge.png",
      "textures/hud_eq_dark.png",
      "textures/hud_logo_day.png",
      "textures/hud_day_area.png",
      "textures/hud_day_bar.png",
      "textures/hud_day_line.png",
      "textures/hud_day_gauge.png",
      "textures/hud_eq_day.png",
      "textures/hud_day_table_bg.png",
      "textures/hud_day_table_bg_4.png",
      "textures/hud_day_table_bg_6.png",
      "textures/hud_tf_area.png",
      "textures/hud_tf_bar.png",
      "textures/hud_tf_line.png",
      "textures/hud_tf_gauge.png",
      "textures/hud_tb_theme_dark.png",
      "textures/hud_tb_theme_day.png",
      "textures/hud_tb_tour_dark.png",
      "textures/hud_tb_tour_day.png",
      "textures/hud_tb_home_dark.png",
      "textures/hud_tb_home_day.png",
      "textures/hud_tb_hud_on_dark.png",
      "textures/hud_tb_hud_on_day.png",
      "textures/hud_tb_hud_off_dark.png",
      "textures/hud_tb_hud_off_day.png",
    ]) {
      const resource = rel.startsWith("textures/hud_") ? rel : `v2/${rel}`;
      const resp = await request.head(`${env.baseUrl}/kits/smart-factory/${resource}`);
      expect(resp.status(), `asset ${rel} must return 200`).toBe(200);
    }

    const consoleErrors: string[] = [];
    page.on("pageerror", (err) => consoleErrors.push(`pageerror: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        consoleErrors.push(`console.error: ${msg.text()}`);
      }
    });

    const project = await createProjectViaApi(
      request,
      "smart-factory-live",
      "smart-factory-baked",
    );
    createdIds.push(project.id);
    expect(project.id).toBeTruthy();

    await page.goto(`${env.baseUrl}/editor/${project.id}`);
    await waitForCanvasReady(page);
    await page.waitForTimeout(4_500);
    await page.screenshot({
      path: path.join(RENDER_OUT_DIR, "live_editor_dark.png"),
      fullPage: false,
    });

    // Verify toolbar interactions inside Editor Preview (`ProjectPreview` -> `TwinCanvasHost`),
    // where sequential `delayMs` camera tours and 3D edge-blur `toggle-layer` rules run without `publishedBoard.ts`.
    await page.getByRole("button", { name: "预览", exact: true }).first().click();
    const exitPreviewBtn = page.getByRole("button", { name: /退出预览|返回编辑/ }).first();
    await expect(exitPreviewBtn).toBeVisible({ timeout: 10_000 });
    await page.waitForTimeout(3_000);
    const previewCanvasBox = await page
      .locator("canvas[data-engine]")
      .first()
      .boundingBox({ timeout: 10_000 });
    expect(previewCanvasBox, "preview canvas must be visible").toBeTruthy();
    if (previewCanvasBox) {
      const toClient = (vx: number, vy: number) => ({
        x: previewCanvasBox.x + (vx / 1920) * previewCanvasBox.width,
        y: previewCanvasBox.y + (vy / 1080) * previewCanvasBox.height,
      });
      const pvBefore = await page.screenshot({ fullPage: false });
      const pvTour = toClient(1879, 827);
      const pvHome = toClient(1879, 879);
      const pvTheme = toClient(1879, 775);
      const pvHud = toClient(1879, 931);
      await page.mouse.click(pvTour.x, pvTour.y);
      await page.waitForTimeout(2_000);
      const pvDuring = await page.screenshot({ fullPage: false });
      const pvTourDiff = await regionMeanAbsDiff(page, pvBefore, pvDuring, 320, 140, 640, 440);
      expect(
        pvTourDiff,
        `Editor Preview tb-tour must execute sequential sweep instead of jumping to preset-hero (diff=${pvTourDiff.toFixed(2)})`,
      ).toBeGreaterThan(6.0);
      await page.mouse.click(pvHome.x, pvHome.y);
      await page.waitForTimeout(2_000);
      const pvAfterHome = await page.screenshot({ fullPage: false });
      await page.waitForTimeout(2_800);
      const pvAfterSettle = await page.screenshot({ fullPage: false });
      const pvDrift = await regionMeanAbsDiff(page, pvAfterHome, pvAfterSettle, 360, 180, 560, 340);
      expect(
        pvDrift,
        `Editor Preview tb-home must cancel queued tour timers (drift=${pvDrift.toFixed(2)})`,
      ).toBeLessThan(12.0);
      // Switch to 白模日景 in preview (via 2D layer `navigate-board` forwarded from TwinCanvasHost)
      // and toggle HUD + frosted edge blur off/on.
      const pvDarkStats = await measurePngStats(page, pvAfterSettle);
      await page.mouse.click(pvTheme.x, pvTheme.y);
      let pvDayOn = await page.screenshot({ fullPage: false });
      let pvDayStats = await measurePngStats(page, pvDayOn);
      for (let attempt = 0; attempt < 8 && pvDayStats.meanLuma < pvDarkStats.meanLuma + 45; attempt++) {
        await page.waitForTimeout(1_000);
        pvDayOn = await page.screenshot({ fullPage: false });
        pvDayStats = await measurePngStats(page, pvDayOn);
      }
      expect(
        pvDayStats.meanLuma,
        `Editor Preview tb-theme must switch from 暗色全景 (luma=${pvDarkStats.meanLuma.toFixed(1)}) to 白模日景 (luma=${pvDayStats.meanLuma.toFixed(1)})`,
      ).toBeGreaterThan(pvDarkStats.meanLuma + 45);
      await page.mouse.click(pvHud.x, pvHud.y);
      await page.waitForTimeout(900);
      const pvDayOff = await page.screenshot({ fullPage: false });
      const pvHudDiff = await regionMeanAbsDiff(page, pvDayOn, pvDayOff, 24, 100, 180, 180);
      expect(
        pvHudDiff,
        `Editor Preview day tb-hud must toggle HUD layers (diff=${pvHudDiff.toFixed(2)})`,
      ).toBeGreaterThan(2.0);
      await page.mouse.click(pvHud.x, pvHud.y);
      await page.waitForTimeout(900);
      const pvDayRestored = await page.screenshot({ fullPage: false });
      const pvHudRestoreDiff = await regionMeanAbsDiff(page, pvDayOff, pvDayRestored, 24, 100, 180, 180);
      expect(
        pvHudRestoreDiff,
        `Editor Preview day tb-hud-off second click must restore HUD layers (diff=${pvHudRestoreDiff.toFixed(2)})`,
      ).toBeGreaterThan(2.0);
      await page.mouse.click(pvTheme.x, pvTheme.y);
      await page.waitForTimeout(2_000);
    }
    await exitPreviewBtn.click();
    await expect(exitPreviewBtn).toHaveCount(0, { timeout: 10_000 });
    await page.waitForTimeout(800);

    const published = await publishCurrentProject(page);
    expect(published.slug).toBeTruthy();
    const publishUrl = `${env.baseUrl}/publish/?project=${encodeURIComponent(published.slug)}`;

    const errorGate = attachErrorGate(page);
    const statsByLabel = new Map<string, PngStats>();
    const pngByLabel = new Map<string, Buffer>();
    try {
      await page.goto(publishUrl, { waitUntil: "domcontentloaded" });
      await waitForCanvasReady(page);

      const boardSelect = page.locator("select").filter({ hasText: "暗色全景" }).first();
      await expect(boardSelect).toBeVisible({ timeout: 15_000 });
      const optionLabels = await boardSelect.locator("option").allTextContents();
      for (const b of BOARDS) {
        expect(optionLabels, `board dropdown must contain ${b.label}`).toContain(b.label);
      }

      for (const [i, board] of BOARDS.entries()) {
        if (i > 0) {
          await selectBoardByLabel(page, board.label);
        }
        await page.waitForTimeout(i === 0 ? 7_000 : 6_000);
        const metrics = await assertCanvasNonBlank(page);
        expect(metrics.width).toBeGreaterThan(800);
        expect(metrics.height).toBeGreaterThan(500);

        await ensureViewerBarHidden(page);
        const png = await page.screenshot({
          path: path.join(RENDER_OUT_DIR, board.file),
          fullPage: false,
        });
        pngByLabel.set(board.label, png);
        statsByLabel.set(board.label, await measurePngStats(page, png));

        if (board.label === "暗色纯净") {
          const cleanSky = await samplePngRegionRgb(page, png, 180, 50, 40, 16);
          expect(
            cleanSky.b,
            `dark clean sky must hold slate-blue tone matching far fog (got rgb=${JSON.stringify(cleanSky)})`,
          ).toBeGreaterThan(60);
          for (const [presetId, fileName] of [
            ["preset-roofs", "live_dark_closeup_roofs.png"],
            ["preset-gallery", "live_dark_closeup_gallery.png"],
            ["preset-gate", "live_dark_closeup_gate.png"],
            ["preset-tour-low", "live_dark_closeup_tour_low.png"],
          ] as const) {
            await flyToPreset(page, presetId, 0.25);
            await page.waitForTimeout(300);
            await ensureViewerBarHidden(page);
            const shot = await page.screenshot({
              path: path.join(RENDER_OUT_DIR, fileName),
              fullPage: false,
            });
            const shotStats = await measurePngStats(page, shot);
            expect(
              shotStats.hash,
              `${presetId} must move camera away from clean overview`,
            ).not.toBe(statsByLabel.get("暗色纯净")!.hash);
            if (presetId === "preset-gate") {
              // Wait for a lowered arm above an empty lane. Exclude traffic
              // on the foreground road and watch beyond the old idle phase.
              await expect.poll(async () => {
                const frame = await page.screenshot();
                const arm = await samplePngRegionRgb(page, frame, 738, 359, 35, 5);
                const lane = await samplePngRegionRgb(page, frame, 717, 387, 146, 111);
                // The blue trailer is much more saturated than the pavement,
                // even when the exposure changes after a board switch.
                return arm.g > 130 && lane.b < 2 * lane.g;
              }, { timeout: 30_000 }).toBe(true);
              const parked = await page.screenshot();
              await page.waitForTimeout(3_000);
              const mid = await page.screenshot({ fullPage: false });
              await page.waitForTimeout(3_000);
              const end = await page.screenshot({ fullPage: false });
              const delta = Math.max(
                await regionMeanAbsDiff(page, parked, mid, 560, 160, 410, 275),
                await regionMeanAbsDiff(page, parked, end, 560, 160, 410, 275),
              );
              expect(delta, "the truck must stay inside after entry").toBeLessThan(0.75);
            }
            if (presetId === "preset-roofs") {
              const roofMirror = await samplePngRegionRgb(page, shot, 470, 545, 250, 80);
              const roofDataUrl = `data:image/png;base64,${shot.toString("base64")}`;
              const roofContrast = await page.evaluate(async (src) => {
                const img = new Image();
                img.src = src;
                await new Promise<void>((res, rej) => {
                  img.onload = () => res();
                  img.onerror = (e) => rej(e);
                });
                const c = document.createElement("canvas");
                c.width = img.naturalWidth;
                c.height = img.naturalHeight;
                const ctx = c.getContext("2d")!;
                ctx.drawImage(img, 0, 0);
                const { data } = ctx.getImageData(450, 535, 290, 95);
                let minB = 255;
                let maxB = 0;
                for (let i = 0; i < data.length; i += 4) {
                  const b = data[i + 2] ?? 0;
                  if (b < minB) minB = b;
                  if (b > maxB) maxB = b;
                }
                return { minB, maxB, span: maxB - minB };
              }, roofDataUrl);
              expect(
                roofMirror.b > 28 && roofContrast.span > 25,
                `roof_mirror must show real SSR reflection contrast, not flat matte IBL (rgb=${JSON.stringify(roofMirror)} contrast=${JSON.stringify(roofContrast)})`,
              ).toBe(true);
            }
          }
        }
        if (board.label === "储罐区详情") {
          // Verify tank farm hero has live motion (bobbing pin, flowing pipelines, moving trucks).
          await page.waitForTimeout(1_600);
          const tankLater = await page.screenshot({ fullPage: false });
          const tankMotionDiff = await regionMeanAbsDiff(page, png, tankLater, 240, 260, 800, 390);
          expect(
            tankMotionDiff,
            `tank farm hero must animate across 1.6s (diff=${tankMotionDiff.toFixed(3)})`,
          ).toBeGreaterThan(0.15);

          // Verify hot-sphere close-up preset & holographic liquid meniscus animation across frames.
          await flyToPreset(page, "tf-hot-sphere", 0.25);
          await ensureViewerBarHidden(page);
          const spherePngA = await page.screenshot({
            path: path.join(RENDER_OUT_DIR, "live_tank_closeup_sphere.png"),
            fullPage: false,
          });
          const sphereStats = await measurePngStats(page, spherePngA);
          expect(sphereStats.hash).not.toBe(statsByLabel.get("储罐区详情")!.hash);
          // At this angle the horizon is behind the upper hemisphere. An
          // absent opaque backing makes the rear silos appear as grey holes.
          const crown = await samplePngRegionRgb(page, spherePngA, 578, 218, 124, 44);
          expect(crown.r - crown.b, "hot vessel crown must remain orange above the liquid").toBeGreaterThan(60);
          const sphereSky = await samplePngRegionRgb(page, spherePngA, 320, 145, 40, 16);
          const sphereFar = await samplePngRegionRgb(page, spherePngA, 320, 198, 40, 16);
          const sphereHorizonDelta = Math.max(
            Math.abs(sphereSky.r - sphereFar.r),
            Math.abs(sphereSky.g - sphereFar.g),
            Math.abs(sphereSky.b - sphereFar.b),
          );
          expect(
            sphereHorizonDelta,
            `tf-hot-sphere low-angle sky vs far ground must stay smooth without grazing IBL cliff (sky=${JSON.stringify(sphereSky)} far=${JSON.stringify(sphereFar)})`,
          ).toBeLessThan(38);
          await page.waitForTimeout(1_600);
          const spherePngB = await page.screenshot({ fullPage: false });
          const meniscusDiff = await regionMeanAbsDiff(
            page,
            spherePngA,
            spherePngB,
            460,
            200,
            360,
            340,
          );
          expect(
            meniscusDiff,
            `holographic liquid meniscus on hot sphere must animate across 1.6s (diff=${meniscusDiff.toFixed(3)})`,
          ).toBeGreaterThan(0.05);
        }
      }

      // ── Floating 4-icon bottom-right toolbar (1920x1080 -> 1280x720 centers) ──
      // tb-hud (1253, 621) on 储罐区详情 toggles HUD layers, blur, and eye icon state off -> on.
      await flyToPreset(page, "tf-hero", 0.2);
      await ensureViewerBarHidden(page);
      const tfBeforeHud = await page.screenshot({ fullPage: false });
      await page.mouse.click(1253, 621);
      await page.waitForTimeout(900);
      const tfAfterHud = await page.screenshot({ fullPage: false });
      const tfHudDiff = await regionMeanAbsDiff(page, tfBeforeHud, tfAfterHud, 20, 90, 180, 180);
      const tfIconDiff = await regionMeanAbsDiff(page, tfBeforeHud, tfAfterHud, 1240, 608, 26, 26);
      expect(
        tfHudDiff,
        `tank farm tb-hud must toggle HUD layers (diff=${tfHudDiff.toFixed(2)})`,
      ).toBeGreaterThan(2.0);
      expect(
        tfIconDiff,
        `tank farm tb-hud must flip eye icon to slashed state (diff=${tfIconDiff.toFixed(2)})`,
      ).toBeGreaterThan(4.0);
      await page.mouse.click(1253, 621);
      await page.waitForTimeout(900);
      const tfRestoredHud = await page.screenshot({ fullPage: false });
      const tfHudRestoreDiff = await regionMeanAbsDiff(page, tfAfterHud, tfRestoredHud, 20, 90, 180, 180);
      expect(
        tfHudRestoreDiff,
        `tank farm tb-hud-off click must restore HUD layers (diff=${tfHudRestoreDiff.toFixed(2)})`,
      ).toBeGreaterThan(2.0);

      // tb-home (1253, 586) from 储罐区详情 returns to 暗色全景.
      await page.mouse.click(1253, 586);
      await waitForBoardLabel(page, "暗色全景");
      await page.waitForTimeout(2_500);
      await ensureViewerBarHidden(page);

      // tb-hud (1253, 621) toggles 暗色全景 -> 暗色纯净 -> 暗色全景.
      await page.mouse.click(1253, 621);
      await waitForBoardLabel(page, "暗色纯净");
      await page.waitForTimeout(1_500);
      await page.mouse.click(1253, 621);
      await waitForBoardLabel(page, "暗色全景");
      await page.waitForTimeout(1_500);

      // tb-theme (1253, 517) switches 暗色全景 -> 白模日景.
      await page.mouse.click(1253, 517);
      await waitForBoardLabel(page, "白模日景");
      await page.waitForTimeout(2_500);
      await ensureViewerBarHidden(page);

      // tb-hud on 白模日景 toggles HUD visibility in place via toggle-layer rules.
      const dayBeforeHudToggle = await page.screenshot({ fullPage: false });
      await page.mouse.click(1253, 621);
      await page.waitForTimeout(900);
      const dayAfterHudToggle = await page.screenshot({ fullPage: false });
      const dayHudToggleDiff = await regionMeanAbsDiff(
        page,
        dayBeforeHudToggle,
        dayAfterHudToggle,
        20,
        90,
        180,
        180,
      );
      const dayIconToggleDiff = await regionMeanAbsDiff(
        page,
        dayBeforeHudToggle,
        dayAfterHudToggle,
        1240,
        608,
        26,
        26,
      );
      expect(
        dayHudToggleDiff,
        `day tb-hud click must toggle HUD layers (diff=${dayHudToggleDiff.toFixed(2)})`,
      ).toBeGreaterThan(2.0);
      expect(
        dayIconToggleDiff,
        `day tb-hud click must flip eye icon to slashed state (diff=${dayIconToggleDiff.toFixed(2)})`,
      ).toBeGreaterThan(4.0);
      await page.mouse.click(1253, 621);
      await page.waitForTimeout(900);
      const dayRestoredHud = await page.screenshot({ fullPage: false });
      const dayHudRestoreDiff = await regionMeanAbsDiff(
        page,
        dayAfterHudToggle,
        dayRestoredHud,
        20,
        90,
        180,
        180,
      );
      expect(
        dayHudRestoreDiff,
        `day tb-hud-off click must restore HUD layers (diff=${dayHudRestoreDiff.toFixed(2)})`,
      ).toBeGreaterThan(2.0);

      // tb-theme back to 暗色全景.
      await page.mouse.click(1253, 517);
      await waitForBoardLabel(page, "暗色全景");
      await page.waitForTimeout(2_500);
      await ensureViewerBarHidden(page);

      // tb-tour (1253, 551) triggers automated camera sweep; tb-home (1253, 586) cancels and returns.
      const beforeTour = await page.screenshot({ fullPage: false });
      await page.mouse.click(1253, 551);
      await page.waitForTimeout(2_600);
      const duringTour = await page.screenshot({ fullPage: false });
      const tourDiff = await regionMeanAbsDiff(page, beforeTour, duringTour, 320, 120, 640, 480);
      expect(
        tourDiff,
        `tb-tour click must start automated camera sweep (diff=${tourDiff.toFixed(2)})`,
      ).toBeGreaterThan(8.0);
      await page.mouse.click(1253, 586);
      await page.waitForTimeout(2_200);
      const afterHome = await page.screenshot({ fullPage: false });
      const homeReturnDiff = await regionMeanAbsDiff(page, beforeTour, afterHome, 360, 160, 560, 380);
      expect(
        homeReturnDiff,
        `tb-home must fly camera back near overview (diff=${homeReturnDiff.toFixed(2)})`,
      ).toBeLessThan(tourDiff);
      // Wait past next tour step delay to confirm tb-home cancelled queued camera timers.
      await page.waitForTimeout(3_000);
      const afterHomeSettle = await page.screenshot({ fullPage: false });
      const homeDrift = await regionMeanAbsDiff(page, afterHome, afterHomeSettle, 360, 160, 560, 380);
      expect(
        homeDrift,
        `tb-home must cancel queued tour timers (drift=${homeDrift.toFixed(2)})`,
      ).toBeLessThan(12.0);

      // Real mouse click on front-left orange tank drills down into 储罐区详情.
      await page.mouse.click(455, 516);
      await waitForBoardLabel(page, "储罐区详情", 12_000);
      await page.waitForTimeout(2_000);

      // Return to 暗色全景 and verify dragging through `mouse_through: true` left HUD region orbits camera.
      await selectBoardByLabel(page, "暗色全景");
      await page.waitForTimeout(3_000);
      await ensureViewerBarHidden(page);
      const beforeOrbit = await measurePngStats(page, await page.screenshot({ fullPage: false }));
      await page.mouse.move(140, 260);
      await page.mouse.down({ button: "left" });
      await page.mouse.move(380, 210, { steps: 10 });
      await page.mouse.up({ button: "left" });
      await page.waitForTimeout(800);
      const afterOrbit = await measurePngStats(page, await page.screenshot({ fullPage: false }));
      expect(
        afterOrbit.hash,
        "dragging through mouse_through left HUD overlay must orbit the 3D camera",
      ).not.toBe(beforeOrbit.hash);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }

    const darkLuma = statsByLabel.get("暗色全景")!.meanLuma;
    const dayLuma = statsByLabel.get("白模日景")!.meanLuma;
    const cleanLuma = statsByLabel.get("暗色纯净")!.meanLuma;
    const tankLuma = statsByLabel.get("储罐区详情")!.meanLuma;
    const uniqueHashes = new Set([...statsByLabel.values()].map((s) => s.hash));
    expect(
      uniqueHashes.size,
      `all 4 boards must produce distinct frames (luma dark=${darkLuma.toFixed(1)} day=${dayLuma.toFixed(1)} clean=${cleanLuma.toFixed(1)} tank=${tankLuma.toFixed(1)})`,
    ).toBe(4);
    expect(
      dayLuma,
      `day board (${dayLuma.toFixed(1)}) must be substantially brighter than dark board (${darkLuma.toFixed(1)})`,
    ).toBeGreaterThan(darkLuma + 50);
    expect(
      darkLuma,
      `dark board (${darkLuma.toFixed(1)}) must retain readable steel-blue slate lighting rather than crushing to black`,
    ).toBeGreaterThan(22);

    // Regression guard for premultiplied egui alpha compositing (`overlay2d.rs`):
    // translucent white day KPI card must stay luminous frosted white (>212), never muddy grey (~179).
    const dayPng = pngByLabel.get("白模日景")!;
    const dayKpiBg = await samplePngRegionRgb(page, dayPng, 1200, 108, 12, 10);
    const dayKpiLuma = 0.2126 * dayKpiBg.r + 0.7152 * dayKpiBg.g + 0.0722 * dayKpiBg.b;
    expect(
      dayKpiLuma,
      `day KPI translucent card must not double-premultiply to dark grey (got rgb=${JSON.stringify(dayKpiBg)})`,
    ).toBeGreaterThan(212);

    // Day sky/fog/top-edge-blur continuity guard (no dark grey stripe at y~65).
    const dayTop = await samplePngRegionRgb(page, dayPng, 620, 14, 40, 10);
    const dayBand = await samplePngRegionRgb(page, dayPng, 620, 62, 40, 10);
    const dayGround = await samplePngRegionRgb(page, dayPng, 784, 141, 40, 10);
    const lumaOf = (c: { r: number; g: number; b: number }) =>
      0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
    const dayHorizonSpread =
      Math.max(lumaOf(dayTop), lumaOf(dayBand), lumaOf(dayGround)) -
      Math.min(lumaOf(dayTop), lumaOf(dayBand), lumaOf(dayGround));
    expect(
      dayHorizonSpread,
      `day top edge blur, fog horizon, and ground must blend without a grey band (top=${JSON.stringify(dayTop)} band=${JSON.stringify(dayBand)} ground=${JSON.stringify(dayGround)})`,
    ).toBeLessThan(20);

    // Regression guard: `暗色全景` and `储罐区详情` must display distinct top-right KPI values.
    const darkPng = pngByLabel.get("暗色全景")!;
    assertFactoryDetail(darkPng);
    const tankPng = pngByLabel.get("储罐区详情")!;
    const kpiDiffDarkVsTank = await regionMeanAbsDiff(page, darkPng, tankPng, 1026, 68, 202, 58);
    expect(
      kpiDiffDarkVsTank,
      `tank farm KPI cards must differ from dark overview (diff=${kpiDiffDarkVsTank.toFixed(2)})`,
    ).toBeGreaterThan(3.0);

    // Regression guard for `gltf_loader.rs` inheriting `orig.emissive` alongside `emissive_texture`:
    // hot orange cylindrical tank (`front_cyl_3`) must render warm orange/gold (R > G > B), not pink-coral (B >= G).
    const cyl3Rgb = await samplePngRegionRgb(page, tankPng, 742, 524, 28, 28);
    expect(
      cyl3Rgb.r > cyl3Rgb.g && cyl3Rgb.g > cyl3Rgb.b + 20,
      `front_cyl_3 must retain warm glowing orange/gold (got rgb=${JSON.stringify(cyl3Rgb)})`,
    ).toBe(true);
    const tankSky = await samplePngRegionRgb(page, tankPng, 620, 48, 40, 12);
    const tankFarGround = await samplePngRegionRgb(page, tankPng, 294, 125, 40, 12);
    expect(
      tankFarGround.b,
      `tank farm far fogged ground must blend into slate sky rather than crushing to black (got rgb=${JSON.stringify(tankFarGround)})`,
    ).toBeGreaterThan(16);
    const tankHorizonDelta = Math.max(
      Math.abs(tankSky.r - tankFarGround.r),
      Math.abs(tankSky.g - tankFarGround.g),
      Math.abs(tankSky.b - tankFarGround.b),
    );
    expect(
      tankHorizonDelta,
      `tank farm horizon seam should stay smooth (sky=${JSON.stringify(tankSky)} far=${JSON.stringify(tankFarGround)})`,
    ).toBeLessThan(28);

    // Verify WebGL2 fallback compiles `pbr_ext.wgsl` + `postfx.wgsl` cleanly with zero errors.
    const gl2Page = await context.newPage();
    await gl2Page.setViewportSize({ width: 1280, height: 720 });
    await forceWebGl2Fallback(gl2Page);
    const gl2Errors: string[] = [];
    gl2Page.on("pageerror", (err) => gl2Errors.push(`pageerror: ${err.message}`));
    gl2Page.on("console", (msg) => {
      if (msg.type() === "error") gl2Errors.push(`console.error: ${msg.text()}`);
    });
    const gl2Gate = attachErrorGate(gl2Page);
    try {
      await gl2Page.goto(publishUrl, { waitUntil: "domcontentloaded" });
      await waitForCanvasReady(gl2Page);
      await gl2Page.waitForTimeout(7_000);
      const glCanvas = gl2Page.locator("canvas.scene[data-engine]").first();
      await expect(glCanvas).toHaveAttribute("data-engine", "webgl2", { timeout: 15_000 });
      await assertCanvasNonBlank(gl2Page);
      await ensureViewerBarHidden(gl2Page);
      const gl2DarkPng = await gl2Page.screenshot({
        path: path.join(RENDER_OUT_DIR, "live_dark_hud_webgl2.png"),
        fullPage: false,
      });
      const gl2DarkStats = await measurePngStats(gl2Page, gl2DarkPng);
      assertFactoryDetail(gl2DarkPng);
      // Regression guard for WebGL2 `external_textures.rs` `ImageBitmap::close()` race:
      // `hud_dark_bar.png` (bottom-left stepped amber histogram) must actually paint warm bars on WebGL2.
      const gl2BarRgb = await samplePngRegionRgb(gl2Page, gl2DarkPng, 24, 535, 110, 50);
      expect(
        gl2BarRgb.r,
        `WebGL2 zero-copy HUD chart PNG must not be blank (got rgb=${JSON.stringify(gl2BarRgb)})`,
      ).toBeGreaterThan(85);

      // WebGPU vs WebGL2 dark far-ground brightness convergence (SSR post-fog specular guard).
      // The plume at the center moves between captures. Sample the open
      // ground just above the spherical tanks, left of the smokestack.
      const gpuFar = await samplePngRegionRgb(page, darkPng, 530, 108, 40, 14);
      const gl2Far = await samplePngRegionRgb(gl2Page, gl2DarkPng, 530, 108, 40, 14);
      const gpuFarLuma = 0.2126 * gpuFar.r + 0.7152 * gpuFar.g + 0.0722 * gpuFar.b;
      const gl2FarLuma = 0.2126 * gl2Far.r + 0.7152 * gl2Far.g + 0.0722 * gl2Far.b;
      expect(
        Math.abs(gpuFarLuma - gl2FarLuma),
        `WebGPU vs WebGL2 dark far-ground luma should converge (gpu=${JSON.stringify(gpuFar)} gl2=${JSON.stringify(gl2Far)})`,
      ).toBeLessThan(26);

      await selectBoardByLabel(gl2Page, "白模日景");
      await gl2Page.waitForTimeout(6_000);
      await assertCanvasNonBlank(gl2Page);
      await ensureViewerBarHidden(gl2Page);
      const gl2DayPng = await gl2Page.screenshot({
        path: path.join(RENDER_OUT_DIR, "live_day_hud_webgl2.png"),
        fullPage: false,
      });
      const gl2DayStats = await measurePngStats(gl2Page, gl2DayPng);
      expect(gl2DayStats.meanLuma).toBeGreaterThan(gl2DarkStats.meanLuma + 50);

      await selectBoardByLabel(gl2Page, "储罐区详情");
      await gl2Page.waitForTimeout(6_000);
      await assertCanvasNonBlank(gl2Page);
      await ensureViewerBarHidden(gl2Page);
      const gl2TankPng = await gl2Page.screenshot({
        path: path.join(RENDER_OUT_DIR, "live_tank_farm_webgl2.png"),
        fullPage: false,
      });
      const gl2TankStats = await measurePngStats(gl2Page, gl2TankPng);
      expect(gl2TankStats.hash).not.toBe(gl2DarkStats.hash);
      gl2Gate.assertClean();
    } finally {
      gl2Gate.detach();
      await gl2Page.close();
    }

    expect(consoleErrors, `WebGPU console/page errors:\n${consoleErrors.join("\n")}`).toEqual([]);
    expect(gl2Errors, `WebGL2 console/page errors:\n${gl2Errors.join("\n")}`).toEqual([]);
  });

  test("verifies ModelImportDialog lossless GLB passthrough toggle and upload", async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "smart-factory-import-lossless", {
        trackIds: createdIds,
        viaApi: true,
      });
      await waitForCanvasReady(page);
      await waitForAnimationFrames(page, 6);
      await enterTwin3DEditMode(page);

      const popup = await selectTwin3DCategory(page, "模型");
      const subNav = popup.locator('nav[aria-label="3D二级分类"]');
      await subNav.locator("button").filter({ hasText: /^导入模型$/ }).first().click();
      await waitForAnimationFrames(page, 2);
      await popup.locator("button.add-mold").first().click();

      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible({ timeout: 10_000 });
      await dialog.locator('input[type="file"]').first().setInputFiles(SAMPLE_ORANGE_TANK_GLB);

      const losslessBtn = dialog.locator("button").filter({ hasText: "无损原貌" }).first();
      const fastBtn = dialog.locator("button").filter({ hasText: "极速轻量" }).first();
      await losslessBtn.click();
      await expect(losslessBtn).toHaveAttribute("aria-pressed", "true");
      await expect(dialog).toContainText("原样直通 · 贴图无损");

      await dialog.getByRole("button", { name: /前端 WASM 模型优化配置/ }).click();
      await expect(dialog.locator("#model-opt-weld")).toBeDisabled();
      await expect(dialog.locator("#model-opt-tex")).toHaveAttribute("aria-checked", "false");

      await fastBtn.click();
      await expect(dialog.locator("#model-opt-weld")).toBeEnabled();
      await expect(dialog.locator("#model-opt-tex")).toHaveAttribute("aria-checked", "true");

      await losslessBtn.click();
      await expect(dialog.locator("#model-opt-weld")).toBeDisabled();
      const env = getRuntimeEnv();
      const uploadRespPromise = page.waitForResponse(
        (res) =>
          res.request().method() === "POST" &&
          res.url().includes("/api/project-assets") &&
          res.status() >= 200 &&
          res.status() < 300,
        { timeout: 25_000 },
      );
      const submitBtn = dialog.getByRole("button", { name: /^导入$/ });
      await expect(submitBtn).toBeEnabled({ timeout: 20_000 });
      await submitBtn.click();
      const uploadResp = await uploadRespPromise;
      await expect(dialog).toHaveCount(0, { timeout: 25_000 });
      const uploadBody = await uploadResp.body();
      const urlMatch = uploadBody
        .toString("latin1")
        .match(/\/api\/project-assets\/[A-Za-z0-9_-]+\/[A-Za-z0-9.+-]+\/[A-Za-z0-9.+-]+/);
      expect(urlMatch, "upload response must contain stored /api/project-assets URL").toBeTruthy();
      const storedResp = await request.get(`${env.baseUrl}${urlMatch![0]}`);
      expect(storedResp.status(), `GET ${urlMatch![0]} must return 200`).toBe(200);
      const storedGlb = await storedResp.body();
      expect(storedGlb.subarray(0, 4).toString("ascii"), "stored asset must be a GLB").toBe("glTF");
      const jsonLen = storedGlb.readUInt32LE(12);
      const jsonSlice = storedGlb.subarray(20, 20 + jsonLen).toString("utf8");
      expect(jsonSlice, "lossless uploaded GLB must preserve TEXCOORD_1").toContain("TEXCOORD_1");
      expect(
        jsonSlice,
        "lossless uploaded GLB must preserve KHR_materials_emissive_strength",
      ).toContain("KHR_materials_emissive_strength");
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
