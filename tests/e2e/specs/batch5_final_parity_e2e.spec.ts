import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import {
  FLATBUFFERS_CONTENT_TYPE,
  decodeAssetUploadFb,
  decodeProjectEnvelopeFb,
  encodeDtpjFb,
  encodeProjectCreateFb,
  encodeProjectPatchFb,
  encodeTwinSceneDocumentFb,
} from "../support/flatbuffersWire";
import {
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  createProjectViaApi,
  getProjectViaApi,
  getRightPanel,
  getRuntimeEnv,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/oracles";
import { enterTwin3DEditMode, select3DTreeNode, selectRightPanelTab } from "../support/twin3dOracles";

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const BACKEND_DIR = path.join(REPO_ROOT, "backend\u200c");
const API_BIN = path.join(BACKEND_DIR, "api", "target", "debug", "digitaltwin-api");

const VALID_ASCII_FBX = `; FBX 7.4.0 project file
FBXHeaderExtension:  {
  FBXHeaderVersion: 1003
  FBXVersion: 7400
}
Objects:  {
  Geometry: 100, "Geometry::Tri", "Mesh" {
    Vertices: *12 {
      a: -2,0,0, 2,0,0, 0,3,0, 0,0,2
    }
    PolygonVertexIndex: *6 {
      a: 0,1,-3, 0,2,-4
    }
  }
}
`;

function encodeVarint(out: number[], value: number): void {
  let v = BigInt(value >>> 0);
  if (value < 0) {
    v = BigInt.asUintN(64, BigInt(value));
  }
  while (true) {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v !== 0n) b |= 0x80;
    out.push(b);
    if (v === 0n) break;
  }
}

function encodeVarintBig(out: number[], value: bigint): void {
  let v = BigInt.asUintN(64, value);
  while (true) {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v !== 0n) b |= 0x80;
    out.push(b);
    if (v === 0n) break;
  }
}

function zigzagEncode(n: number): bigint {
  const b = BigInt(n);
  return (b << 1n) ^ (b >> 63n);
}

function encodeFieldBytes(out: number[], fieldNum: number, data: readonly number[]): void {
  encodeVarint(out, (fieldNum << 3) | 2);
  encodeVarint(out, data.length);
  for (const byte of data) out.push(byte);
}

function buildSampleMvtTile(): Buffer {
  // Full-tile water polygon + diagonal road linestring matching `engine-rs/crates/map2d/src/mvt.rs`
  const polyGeom: number[] = [];
  encodeVarint(polyGeom, 1 | (1 << 3)); // MoveTo(1)
  encodeVarintBig(polyGeom, zigzagEncode(0));
  encodeVarintBig(polyGeom, zigzagEncode(0));
  encodeVarint(polyGeom, 2 | (3 << 3)); // LineTo(3)
  encodeVarintBig(polyGeom, zigzagEncode(4096));
  encodeVarintBig(polyGeom, zigzagEncode(0));
  encodeVarintBig(polyGeom, zigzagEncode(0));
  encodeVarintBig(polyGeom, zigzagEncode(4096));
  encodeVarintBig(polyGeom, zigzagEncode(-4096));
  encodeVarintBig(polyGeom, zigzagEncode(0));
  encodeVarint(polyGeom, 7 | (1 << 3)); // ClosePath(1)

  const polyFeat: number[] = [];
  encodeVarint(polyFeat, 3 << 3);
  encodeVarint(polyFeat, 3); // Polygon
  encodeFieldBytes(polyFeat, 4, polyGeom);

  const lineGeom: number[] = [];
  encodeVarint(lineGeom, 1 | (1 << 3)); // MoveTo(1)
  encodeVarintBig(lineGeom, zigzagEncode(0));
  encodeVarintBig(lineGeom, zigzagEncode(2048));
  encodeVarint(lineGeom, 2 | (1 << 3)); // LineTo(1)
  encodeVarintBig(lineGeom, zigzagEncode(4096));
  encodeVarintBig(lineGeom, zigzagEncode(-1024));

  const lineFeat: number[] = [];
  encodeVarint(lineFeat, 3 << 3);
  encodeVarint(lineFeat, 2); // LineString
  encodeFieldBytes(lineFeat, 4, lineGeom);

  const waterName = Array.from(Buffer.from("water", "utf8"));
  const waterLayer: number[] = [];
  encodeFieldBytes(waterLayer, 1, waterName);
  encodeFieldBytes(waterLayer, 2, polyFeat);
  encodeVarint(waterLayer, 5 << 3);
  encodeVarint(waterLayer, 4096);

  const roadName = Array.from(Buffer.from("roads", "utf8"));
  const roadLayer: number[] = [];
  encodeFieldBytes(roadLayer, 1, roadName);
  encodeFieldBytes(roadLayer, 2, lineFeat);
  encodeVarint(roadLayer, 5 << 3);
  encodeVarint(roadLayer, 4096);

  const tile: number[] = [];
  encodeFieldBytes(tile, 3, waterLayer);
  encodeFieldBytes(tile, 3, roadLayer);
  return Buffer.from(tile);
}

async function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("failed to allocate free port")));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForHealth(baseUrl: string, proc: ChildProcess): Promise<void> {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`Isolated digitaltwin-api exited early with code ${proc.exitCode}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.status === 200) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for isolated API at ${baseUrl}/api/health`);
}

async function killProc(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null) return;
  try {
    proc.kill("SIGTERM");
  } catch {
    return;
  }
  const deadline = Date.now() + 4_000;
  while (Date.now() < deadline && proc.exitCode === null) {
    await new Promise((r) => setTimeout(r, 80));
  }
  if (proc.exitCode === null) {
    try {
      proc.kill("SIGKILL");
    } catch {
      // ignore
    }
  }
}

async function saveProjectViaTopBar(page: Page): Promise<void> {
  const saveBtn = page.getByRole("button", { name: /^保存$|^保存项目$/ }).first();
  if (await saveBtn.isVisible().catch(() => false)) {
    await saveBtn.click();
  } else {
    await page.keyboard.press("ControlOrMeta+s");
  }
  await page.waitForTimeout(800);
}

async function createSeededBoardProject(
  request: APIRequestContext,
  baseUrl: string,
  name: string,
  boardScene: Record<string, unknown>,
  view: "board" | "scene" = "board",
): Promise<string> {
  const project = await createProjectViaApi(request, name);
  const canvasSnapshot = encodeTwinSceneDocumentFb({
    view,
    cuboids: [],
    ...boardScene,
  });
  const dtpj = encodeDtpjFb({
    name,
    boards: [
      {
        id: "b1",
        name: view === "scene" ? "3D 场景" : "主看板",
        canvasSnapshot,
      },
    ],
  });
  const patchBytes = encodeProjectPatchFb({
    name,
    dtpjSnapshot: dtpj,
  });
  const patchRes = await request.patch(`${baseUrl}/api/projects/${encodeURIComponent(project.id)}`, {
    headers: {
      "Content-Type": FLATBUFFERS_CONTENT_TYPE,
      Accept: FLATBUFFERS_CONTENT_TYPE,
    },
    data: Buffer.from(patchBytes),
  });
  expect(patchRes.status(), `seed PATCH for ${name} failed`).toBeLessThan(300);
  return project.id;
}

test.describe("Batch 5 final parity E2E verification", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    if (createdIds.length > 0) {
      await cleanupProjects(request, createdIds.splice(0, createdIds.length));
    }
  });

  test("1. /editor and /editor/ routes serve SPA cleanly and Batch 5 3D assets exist", async ({
    page,
    request,
  }) => {
    const env = getRuntimeEnv();
    const errorGate = attachErrorGate(page);
    try {
      const r1 = await request.get(`${env.baseUrl}/editor`);
      const r2 = await request.get(`${env.baseUrl}/editor/`);
      expect(r1.status()).toBe(200);
      expect(r2.status()).toBe(200);

      const tilesetRes = await request.get(`${env.baseUrl}/kits/assets/tileset-reservoir.json`);
      expect(tilesetRes.status()).toBe(200);
      const tilesetJson = (await tilesetRes.json()) as { asset?: { version?: string } };
      expect(tilesetJson.asset?.version).toBeTruthy();

      const plyRes = await request.get(`${env.baseUrl}/kits/whaletwin/assets/sample-lidar.ply`);
      expect(plyRes.status()).toBe(200);
      const plyText = await plyRes.text();
      expect(plyText.startsWith("ply")).toBe(true);

      await page.goto(`${env.baseUrl}/editor/`, { waitUntil: "domcontentloaded" });
      await expect(page.locator("#root")).not.toBeEmpty({ timeout: 15_000 });
      await errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("2. DEF-SCRIPT-01: dual-language Lua 5.4 | JS Extension toggle, badge, syntax validation, persistence, and live onMount execution", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const env = getRuntimeEnv();
    const errorGate = attachErrorGate(page);

    try {
      const project = await createProjectViaApi(request, "batch5-js-ext", "industrial-park");
      createdIds.push(project.id);

      await page.goto(`${env.baseUrl}/editor/${encodeURIComponent(project.id)}`);
      await waitForCanvasReady(page);

      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /办公塔楼 A/);
      const codePanel = await selectRightPanelTab(page, "代码");
      await codePanel.getByRole("button", { name: "添加脚本", exact: true }).first().click();

      // Open ScriptCodeEditorModal via ChartScriptFilePicker edit button
      const editBtn = codePanel.getByRole("button", { name: "编辑代码", exact: true }).first();
      await expect(editBtn).toBeVisible({ timeout: 10_000 });
      await editBtn.click();

      const dialog = page.getByRole("dialog").first();
      await expect(dialog).toBeVisible({ timeout: 10_000 });
      await expect(dialog.getByRole("button", { name: "Lua 5.4", exact: true })).toBeVisible();
      const jsToggle = dialog.getByRole("button", { name: "JS Extension", exact: true });
      await expect(jsToggle).toBeVisible();
      await jsToggle.click();

      // Badge must dynamically switch from Lua 5.4 to ES6 JS
      await expect(dialog.getByText("ES6 JS", { exact: true })).toBeVisible();

      const cmContent = dialog.locator(".cm-content").first();
      await expect(cmContent).toBeVisible();

      // Verify invalid JS syntax is caught live without executing
      await cmContent.click();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
      await page.keyboard.insertText("export default class Bad extends Extension { onMount( {} }");
      await expect(dialog.getByText(/JS 语法错误/)).toBeVisible({ timeout: 8_000 });

      // Replace with valid ES6 Extension that logs via sandboxed console (dt:lua-dev-log) and sets a project param
      const validJs = [
        "// @lang: js",
        "export default class Batch5Demo extends Extension {",
        "  onMount() {",
        '    console.log("BATCH5_JS_MOUNTED");',
        '    this.setParam("js_ext_ran", "ok");',
        "  }",
        "}",
      ].join("\n");
      await cmContent.click();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
      await page.keyboard.insertText(validJs);
      await dialog.getByRole("button", { name: "保存并运行", exact: true }).click();

      // JsExtensionHost sandboxes console.log into SceneEditor dev logs (dt:lua-dev-log) shown inside the dialog output bar
      await expect(dialog.locator('span[title*="BATCH5_JS_MOUNTED"]')).toBeVisible({
        timeout: 15_000,
      });

      await dialog.getByRole("button", { name: "保存", exact: true }).click();
      await expect(dialog).toBeHidden({ timeout: 10_000 });
      await saveProjectViaTopBar(page);

      // Verify persistence across full reload
      const detail = await getProjectViaApi(request, project.id);
      const serialized = JSON.stringify(detail);
      expect(serialized).toContain("BATCH5_JS_MOUNTED");
      await errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("3. DEF-TOPO-01: topology connector 流动动画 UI persists flowDirection and flowSpeed across reload", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const env = getRuntimeEnv();
    const errorGate = attachErrorGate(page);
    try {
      const project = await createProjectViaApi(request, "batch5-topo-flow", "blank");
      createdIds.push(project.id);

      await page.goto(`${env.baseUrl}/editor/${encodeURIComponent(project.id)}`);
      await waitForCanvasReady(page);

      const layerTree = page.getByRole("tree").first();
      const beforeLayerCount = await layerTree.locator('[role="treeitem"]').count();
      const topoCatBtn = page
        .locator('nav[aria-label="组件分类"]')
        .getByRole("button", { name: "拓扑", exact: true })
        .first();
      await expect(topoCatBtn).toBeVisible();
      await topoCatBtn.click();
      const catalogPopup = page.locator('section[aria-label="组件库"]');
      await expect(catalogPopup).toBeVisible({ timeout: 10_000 });
      await catalogPopup.getByRole("button", { name: "节点图形", exact: true }).first().click();
      await catalogPopup.locator("button.mold").first().dblclick();
      await page.keyboard.press("Escape");
      await expect
        .poll(() => layerTree.locator('[role="treeitem"]').count(), { timeout: 10_000 })
        .toBeGreaterThan(beforeLayerCount);

      const panel = getRightPanel(page);
      const rowCount = await layerTree.locator('[role="treeitem"]').count();
      let selectedLabel = "";
      for (let idx = 0; idx < rowCount; idx += 1) {
        const candidate = layerTree.locator('[role="treeitem"]').nth(idx);
        await candidate.click();
        if ((await panel.locator('select[id^="topo-flow-"]').count()) > 0) {
          selectedLabel = (await candidate.innerText()).trim();
          break;
        }
      }
      expect(selectedLabel).not.toBe("");

      const flowSelect = panel.locator('select[id^="topo-flow-"]').first();
      const speedInput = panel.getByLabel("流动速度").first();
      await expect(flowSelect).toBeVisible({ timeout: 10_000 });
      await flowSelect.selectOption("forward");
      await speedInput.fill("3.5");
      await speedInput.blur();

      await saveProjectViaTopBar(page);
      await waitForAnimationFrames(page, 3);
      await assertCanvasNonBlank(page);

      // Reload & verify persistence through UI
      await page.reload();
      await waitForCanvasReady(page);
      const reloadedTree = page.getByRole("tree").first();
      const reloadedCount = await reloadedTree.locator('[role="treeitem"]').count();
      let foundFlowSelect = false;
      for (let idx = 0; idx < reloadedCount; idx += 1) {
        await reloadedTree.locator('[role="treeitem"]').nth(idx).click();
        if ((await getRightPanel(page).locator('select[id^="topo-flow-"]').count()) > 0) {
          foundFlowSelect = true;
          break;
        }
      }
      expect(foundFlowSelect).toBe(true);
      await expect(getRightPanel(page).locator('select[id^="topo-flow-"]').first()).toHaveValue(
        "forward",
      );
      await expect(getRightPanel(page).getByLabel("流动速度").first()).toHaveValue("3.5");
      await errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("4. DEF-3D-02: backend accepts valid ASCII .fbx, rejects truncated binary FBX, and Bevy WASM loads it cleanly", async ({
    page,
    request,
  }) => {
    test.setTimeout(90_000);
    const env = getRuntimeEnv();
    const errorGate = attachErrorGate(page);
    const fbxResponses: Array<{ url: string; status: number }> = [];
    const onResponse = (resp: { url: () => string; status: () => number }) => {
      if (resp.url().includes("/model/fbx") || resp.url().endsWith(".fbx")) {
        fbxResponses.push({ url: resp.url(), status: resp.status() });
      }
    };
    page.on("response", onResponse);

    try {
      // Truncated binary FBX header must still be rejected with .glb guidance
      const badRes = await request.post(`${env.baseUrl}/api/project-assets`, {
        headers: {
          "x-asset-filename": "broken.fbx",
          "content-type": "application/octet-stream",
        },
        data: Buffer.from("Kaydara FBX Binary  \x00"),
      });
      expect(badRes.status()).toBe(400);
      expect(await badRes.text()).toContain(".glb");

      // Valid ASCII FBX 7.4 must be accepted as model/fbx
      const okRes = await request.post(`${env.baseUrl}/api/project-assets`, {
        headers: {
          "x-asset-filename": "triangle.fbx",
          "content-type": "model/fbx",
          accept: FLATBUFFERS_CONTENT_TYPE,
        },
        data: Buffer.from(VALID_ASCII_FBX, "utf8"),
      });
      expect(okRes.status()).toBeLessThan(300);
      const uploaded = decodeAssetUploadFb(new Uint8Array(await okRes.body()));
      expect(uploaded.mimeType).toBe("model/fbx");
      expect(uploaded.url).toContain("/api/project-assets/");

      // Seed a 3D scene referencing the uploaded FBX asset and load it in headless Chromium
      const projectId = await createSeededBoardProject(
        request,
        env.baseUrl,
        "batch5-fbx-3d",
        {
          nodes: [
            {
              id: "fbx-node-1",
              name: "FBX 三角模型",
              kind: "gltfModel",
              position: [0, 0, 0],
              scale: [1, 1, 1],
              props: {
                gltfUrl: uploaded.url,
                modelUrl: uploaded.url,
              },
            },
          ],
        },
        "scene",
      );
      createdIds.push(projectId);

      await page.goto(`${env.baseUrl}/editor/${encodeURIComponent(projectId)}`);
      await waitForCanvasReady(page);
      await expect
        .poll(() => fbxResponses.some((r) => r.status === 200), { timeout: 20_000 })
        .toBe(true);
      await waitForAnimationFrames(page, 4);
      await assertCanvasNonBlank(page);
      await errorGate.assertClean();
    } finally {
      page.off("response", onResponse);
      errorGate.detach();
    }
  });

  test("5. DEF-MAP2D-07: live MVT v2 .pbf vector tiles proxy as octet-stream and decode/render in Rust WASM", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const tileBytes = buildSampleMvtTile();
    const requestedPaths: string[] = [];

    const mvtServer = http.createServer((req, res) => {
      const reqUrl = req.url ?? "/";
      requestedPaths.push(reqUrl);
      if (/\.pbf(\?|$)/i.test(reqUrl)) {
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        res.end(tileBytes);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });

    await new Promise<void>((resolve) => mvtServer.listen(0, "127.0.0.1", () => resolve()));
    const tilePort = (mvtServer.address() as AddressInfo).port;
    const apiPort = await allocateFreePort();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dt_batch5_mvt_"));
    const isoBaseUrl = `http://127.0.0.1:${apiPort}`;
    const apiProc = spawn(API_BIN, [], {
      env: {
        ...process.env,
        HTTP_ADDR: `127.0.0.1:${apiPort}`,
        PROJECT_DATA_DIR: tmpDir,
        DATA_PROXY_ALLOW_PRIVATE: "true",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    const errorGate = attachErrorGate(page);
    try {
      await waitForHealth(isoBaseUrl, apiProc);

      // Verify tile-proxy serves octet-stream MVT bytes properly
      const proxyProbe = await request.get(
        `${isoBaseUrl}/api/map2d/tile-proxy?url=${encodeURIComponent(`http://127.0.0.1:${tilePort}/2/1/1.pbf`)}`,
      );
      expect(proxyProbe.status()).toBe(200);
      expect((await proxyProbe.body()).byteLength).toBe(tileBytes.byteLength);
      requestedPaths.length = 0;

      // Create a blank project on the isolated API, insert a real GIS地图（蓝黑） via catalog UI,
      // switch its imagery to custom URL template pointing at the local MVT .pbf mock server.
      const createRes = await request.post(`${isoBaseUrl}/api/projects`, {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
        },
        data: Buffer.from(
          encodeProjectCreateFb({ name: "batch5-mvt", kind: "project", templateId: "blank" }),
        ),
      });
      expect(createRes.status()).toBeLessThan(300);
      const createdEnv = decodeProjectEnvelopeFb(new Uint8Array(await createRes.body()));
      const isoProjectId = createdEnv.projectDetail?.meta.id ?? "";
      expect(isoProjectId).not.toBe("");

      await page.goto(`${isoBaseUrl}/editor/${encodeURIComponent(isoProjectId)}`);
      await waitForCanvasReady(page);

      const mapCatBtn = page
        .locator('nav[aria-label="组件分类"]')
        .getByRole("button", { name: "地图", exact: true })
        .first();
      await mapCatBtn.click();
      const catalogPopup = page.locator('section[aria-label="组件库"]');
      await expect(catalogPopup).toBeVisible({ timeout: 10_000 });
      await catalogPopup.locator("button").filter({ hasText: /^瓦片地图$/ }).first().click();
      await catalogPopup
        .locator("button")
        .filter({ hasText: /GIS地图（蓝黑）/ })
        .first()
        .dblclick();
      await page.keyboard.press("Escape");

      const boardTree = page.locator('div[role="tree"][aria-label="看板图层"]');
      const gisRow = boardTree.locator('[role="treeitem"]').filter({ hasText: /GIS地图/ }).first();
      await expect(gisRow).toBeVisible({ timeout: 15_000 });
      await gisRow.click({ button: "right" });
      await page.getByRole("menuitem", { name: "进入编辑", exact: true }).first().click();

      // Select the imagery layer inside the WhaleMap2d edit-mode tree and set custom MVT .pbf template
      const imageryInspector = page.locator('[data-testid="whalemap-2d-imagery-inspector"]');
      if (!(await imageryInspector.isVisible().catch(() => false))) {
        const imageryNode = page
          .locator('[role="treeitem"]')
          .filter({ hasText: /影像|底图/ })
          .first();
        await expect(imageryNode).toBeVisible({ timeout: 10_000 });
        await imageryNode.click();
      }
      await expect(imageryInspector).toBeVisible({ timeout: 10_000 });
      await imageryInspector.getByRole("button", { name: "自定义", exact: true }).click();
      const urlInput = imageryInspector.getByLabel("影像自定义服务地址");
      await expect(urlInput).toBeVisible({ timeout: 10_000 });
      const mvtTemplateUrl = `http://127.0.0.1:${tilePort}/{z}/{x}/{y}.pbf`;
      await urlInput.fill(mvtTemplateUrl);
      await urlInput.press("Enter");
      await urlInput.blur();

      await expect
        .poll(() => requestedPaths.some((p) => /\.pbf(\?|$)/i.test(p)), { timeout: 25_000 })
        .toBe(true);
      await waitForAnimationFrames(page, 6);
      const png = await captureCanvasPng(page);
      expect(png.byteLength).toBeGreaterThan(1000);
      await assertCanvasNonBlank(page);
      await errorGate.assertClean();
    } finally {
      errorGate.detach();
      await killProc(apiProc);
      await new Promise<void>((resolve) => mvtServer.close(() => resolve()));
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
