import { expect, test, type Page } from "@playwright/test";
import { PNG } from "pngjs";
import { readFile } from "node:fs/promises";
import { encodeDtpjFb, encodeTwinSceneDocumentFb, decodeDraftDtpj, type TwinSceneDocumentInput } from "../support/flatbuffersWire";
import { attachErrorGate, cleanupProjects, getRuntimeEnv, waitForCanvasReady } from "../support/oracles";

const boardId = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb";
const stageId = "station-stage";
const name = "空白场站";
test.beforeEach(async ({page}) => {
  if (process.env.E2E_STATION_WEBGL2 === "1") {
    await page.addInitScript(() => Object.defineProperty(navigator, "gpu", { value: undefined }));
  }
});

const twin: TwinSceneDocumentInput = {
  schemaVersion: 2, view: "scene", cuboids: [],
  sceneSettings: { mainCameraId: "main", grid: { enabled: true, size: 80, step: .5 } },
  cameras: [{ id: "main", name: "主相机", kind: "arcRotate", fov: 45,
    pose: { position: [10, 14, 17], target: [2, 0, 0] },
    presets: [
      { id: "plant", name: "场站全景", position: [10, 14, 17], target: [2, 0, 0] },
      { id: "valve", name: "设备近景", position: [5, 4, 7], target: [1, .5, 0] },
    ],
  }],
};
const stationFile = (twin: TwinSceneDocumentInput, name: string) => Buffer.from(encodeDtpjFb({
  name, boards: [{ id: boardId, name: "场站看板",
    canvasSnapshot: encodeTwinSceneDocumentFb(twin, { wrapInBoardLayer: true, boardId, layerId: stageId, layerName: name }),
    runtime: { view: "board", cuboids: [
      { id: stageId, name, category: "3d", presetId: "3d-whaletwin",
        center: [0, 0, 0], size: [16, 1, 9], color: [1, 1, 1], twinScene: twin },
    ] },
  }],
}));

async function importEmpty(page: Page, base: string, projectTitle: string, buffer = stationFile(twin, name)) {
  await page.goto(base);
  await page.getByRole("button", { name: "导入", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("input[type=file]").setInputFiles({ name: "station.dtpj", buffer, mimeType: "application/x-flatbuffers" });
  await dialog.getByLabel(/项目名称/).fill(projectTitle);
  await dialog.getByRole("button", { name: "导入", exact: true }).click();
  await page.waitForURL("**/editor/*");
  return new URL(page.url()).pathname.split("/").at(-1)!;
}

function imageDifference(a: Buffer, b: Buffer) {
  const first = PNG.sync.read(a), last = PNG.sync.read(b);
  let changed = 0;
  expect([last.width, last.height]).toEqual([first.width, first.height]);
  for (let i = 0; i < first.data.length; i += 4) {
    const d = Math.abs(first.data[i]! - last.data[i]!) + Math.abs(first.data[i + 1]! - last.data[i + 1]!) +
      Math.abs(first.data[i + 2]! - last.data[i + 2]!);
    if (d > 42) changed++;
  }
  return changed / (first.width * first.height);
}

function brassPixels(png: Buffer) {
  const { data } = PNG.sync.read(png);
  let brass = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i]! > 125 && data[i]! - data[i + 2]! > 65) brass++;
  }
  return brass;
}

test("builds a station from a blank board using the catalog, pipe tools, devices, environment and timeline", async ({ page, request, baseURL }, testInfo) => {
  test.setTimeout(210_000);
  await page.setViewportSize({ width: 1680, height: 1000 });
  const base = baseURL ?? getRuntimeEnv().baseUrl;
  const tag = "台架 PT-" + Date.now().toString().slice(-5);
  const gate = attachErrorGate(page);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const text = (name: string) => page.getByText(name, { exact: true });
  const canvas = page.locator("canvas[data-engine]").first();
  const tool = async (label: string) => {
    await button("场站工具").click();
    await page.getByRole("menuitem", { name: label, exact: true }).click();
  };
  const enter3D = async () => {
    await button("展开 空白场站 3D图层").click();
    await button("场站工具").waitFor();
  };
  const projects: string[] = [];
  try {
    const projectId = await importEmpty(page, base, "e2e-场站工具-" + Date.now());
    projects.push(projectId);
    await waitForCanvasReady(page);
    if (await text("关闭提示").first().isVisible()) await text("关闭提示").first().click();
    await enter3D();
    const nav = page.getByRole("navigation", { name: "三维模型分类" });
    await nav.getByRole("button", { name: "模型", exact: true }).click();
    await button("燃气场站").click();
    const card = button("拖拽 / 双击 圆盘压力表");
    await expect(card).toBeVisible();
    const model = page.waitForResponse(r => r.url().endsWith("/kits/station-authoring/gauge.glb") && r.ok(), { timeout: 15000 });
    const box = await canvas.boundingBox();
    expect(box).toBeTruthy();
    await card.dragTo(canvas, { targetPosition: { x: Math.round(box!.width * .75), y: Math.round(box!.height * .62) }, steps: 15 });
    await model;
    await tool("尺寸与吸附");
    await dialog.getByLabel("网格步长（m）").fill(".25");
    await dialog.getByLabel("局部坐标 X（m）").fill("0");
    await dialog.getByLabel("局部坐标 Y（m）").fill("0");
    await dialog.getByLabel("局部坐标 Z（m）").fill("0");
    await button("应用尺寸与吸附").click();

    await tool("封装设备");
    await dialog.getByLabel("设备名称").fill(tag);
    await dialog.getByLabel("测点编号").fill("PT-15");
    await dialog.getByLabel("报警上限").fill(".4");
    await button("创建可复用设备").click();
    await expect(text(tag).first()).toBeVisible();
    await text(tag).first().click();
    const modelMenu = nav.getByRole("button", { name: "模型", exact: true });
    if (await modelMenu.getAttribute("aria-pressed") !== "true") await modelMenu.click();
    await text("资产库").first().click();
    await button("保存选中组件到资产库").click();
    await expect(text("已保存到资产库！").first()).toBeVisible({ timeout: 25000 });
    const asset = page.getByTitle("3d · " + tag, { exact: true }).first();
    const assetCanvas = (await canvas.boundingBox())!;
    await asset.dragTo(canvas, { targetPosition: {
      x: Math.round(assetCanvas.width * .82), y: Math.round(assetCanvas.height * .54),
    }, steps: 16 });
    await expect(dialog).toContainText("1 条数据绑定");
    await dialog.getByRole("button", { name: "添加到场景", exact: true }).click();
    await expect(text(tag + " 2").first()).toBeVisible();

    await tool("管网绘制");
    const drawing = page.getByRole("complementary", { name: "管网绘制" });
    await drawing.getByLabel("管网名称").fill("站内主管和支线");
    await drawing.getByText("输入坐标点", { exact: true }).click();
    const add = async (x: number, y: number, z: number) => {
      await drawing.getByLabel("场景 X（m）").fill(String(x));
      await drawing.getByLabel("场景 Y（m）").fill(String(y));
      await drawing.getByLabel("场景 Z（m）").fill(String(z));
      await drawing.getByRole("button", { name: "添加坐标点", exact: true }).click();
    };
    await add(-4, .45, 0);
    await add(4, .45, 0);
    const pipeCanvas = (await canvas.boundingBox())!;
    await page.mouse.click(pipeCanvas.x + pipeCanvas.width * .65, pipeCanvas.y + pipeCanvas.height * .61);
    await expect(drawing.getByLabel("第 3 点 Y")).toHaveValue("0.45");
    await drawing.getByRole("button", { name: "添加支线", exact: true }).click();
    await add(1, .45, .15);
    await add(1, .45, -4);
    await expect(drawing.getByLabel("第 1 点 Z")).toHaveValue("0");
    await expect(drawing.getByLabel("第 1 点 Z")).toBeDisabled();
    await drawing.getByRole("button", { name: "保存管网", exact: true }).click();
    await expect(drawing).toBeHidden();
    await expect(text("站内主管和支线").first()).toBeVisible();

    await tool("环境预设");
    await dialog.getByRole("button", { name: "晴天下午", exact: true }).click();
    await dialog.getByLabel("地形和植被").selectOption("replace");
    await dialog.getByLabel("东西宽（m）").fill("70");
    await dialog.getByLabel("南北深（m）").fill("56");
    await button("应用环境").click();
    await expect(text("场站环境").first()).toBeVisible();

    await tool("巡航时间轴");
    await dialog.getByLabel("按钮名称").fill("巡航验收");
    await dialog.getByRole("button", { name: "添加镜头", exact: true }).click();
    await dialog.getByRole("button", { name: "添加镜头", exact: true }).click();
    await dialog.getByLabel(/^第 2 步/).selectOption({ label: "主相机 / 设备近景" });
    await dialog.getByLabel("转场秒数").first().fill(".25");
    await dialog.getByLabel("停留秒数").first().fill(".6");
    await dialog.getByLabel("转场秒数").nth(1).fill(".4");
    await dialog.getByLabel("停留秒数").nth(1).fill(".5");
    await dialog.getByRole("button", { name: "保存巡航", exact: true }).click();
    await button("退出编辑").click();

    const saved = page.waitForResponse(r => r.request().method() === "PATCH" && r.url().endsWith(projectId));
    await page.keyboard.press("ControlOrMeta+s");
    expect((await saved).ok()).toBeTruthy();
    await page.reload();
    await waitForCanvasReady(page);
    if (await text("关闭提示").first().isVisible()) await text("关闭提示").first().click();
    await expect(text("巡航验收").first()).toBeVisible();

    await page.getByRole("menuitem", { name: "项目", exact: true }).click();
    await page.getByRole("menuitem", { name: /另存为/ }).click();
    const download = page.waitForEvent("download");
    await dialog.getByRole("button", { name: /导出 .dtpj/ }).click();
    const file = await download;
    const filePath = await file.path();
    const draft = decodeDraftDtpj(await readFile(filePath!));
    const runtime = draft.runtime[0] as { cuboids: Array<{ name: string; twinScene?: Record<string, unknown>; interactions?: Array<{ delayMs: number }> }> };
    expect(runtime.cuboids.find(x => x.name === "巡航验收")?.interactions?.map(r => r.delayMs)).toEqual([0, 850]);
    const built = runtime.cuboids.find(x => x.name === name)?.twinScene as { sceneSettings: { grid: { step: number } }; nodes: Array<{ name: string; kind: string }> };
    expect(built.sceneSettings.grid.step).toBe(.25);
    expect(built.nodes.filter(node => node.kind === "pipeline")).toHaveLength(2);
    expect(built.nodes.map(node => node.name)).toEqual(expect.arrayContaining([tag, tag + " 2", "场站环境", "支线 1 · 三通主管套筒"]));

    await button("发布").click();
    await dialog.getByRole("button", { name: /^(更新)?发布$/ }).click();
    await text("发布成功").waitFor({ timeout: 25000 });
    const link = await dialog.getByRole("link").first().getAttribute("href");
    expect(link).toBeTruthy();
    await page.goto(new URL(link!, base).href);
    await waitForCanvasReady(page);
    await page.locator('.status-wrap[data-state="loading"]').waitFor({ state: "hidden" });
    await page.mouse.move(810, 250);
    await page.waitForTimeout(1300);
    const initial = await canvas.screenshot({ path: testInfo.outputPath("station-overview.png") });
    const presentation = await canvas.boundingBox();
    expect(presentation).toBeTruthy();
    // The new button is inside the upper left of the 1920 x 1080 design area.
    await page.mouse.click(presentation!.x + presentation!.width * 107 / 1920,
      presentation!.y + presentation!.height * 50 / 1080);
    await page.mouse.move(810, 255);
    await expect.poll(async () => imageDifference(initial, await canvas.screenshot()), { timeout: 7_000 }).toBeGreaterThan(.12);
    await canvas.screenshot({ path: testInfo.outputPath("station-after-tour.png") });
    if (process.env.E2E_STATION_WEBGL2 === "1") await expect(canvas).toHaveAttribute("data-engine", "webgl2");

    await page.goto(new URL("/editor/" + projectId, base).href);
    await waitForCanvasReady(page);
    if (await text("关闭提示").first().isVisible()) await text("关闭提示").first().click();
    await page.getByRole("menuitem", { name: "项目", exact: true }).click();
    await page.getByRole("menuitem", { name: /另存为/ }).click();
    await dialog.getByRole("checkbox", { name: /打包本地素材/ }).click();
    await button("检查素材与引用").click();
    await expect(dialog).toContainText("缺失 0 项 · 引用问题 0 项");
    const zip = page.waitForEvent("download");
    await button("导出 .zip").click();
    const portable = testInfo.outputPath("station-portable.zip");
    await (await zip).saveAs(portable);
    const directRequests: string[] = [];
    await page.route(/\/kits\/(station-authoring|modellib|materials)\//, async route => {
      directRequests.push(route.request().url());
      await route.abort();
    });
    await page.goto(new URL("/publish/", base).href);
    await page.locator(".offline-file-input").setInputFiles(portable);
    await waitForCanvasReady(page);
    await expect(page.locator('.status-wrap[data-state="loading"]')).toBeHidden();
    expect(directRequests).toEqual([]);
    gate.assertClean();
  } finally {
    await cleanupProjects(request, projects, base);
    gate.detach();
  }
});

test("edits parametric equipment from the catalog, previews changes and restores parameters after save", async ({ page, request, baseURL }, testInfo) => {
  test.setTimeout(180_000);
  const layerName = "计量与储气区";
  await page.setViewportSize({ width: 1600, height: 980 });
  const base = baseURL ?? getRuntimeEnv().baseUrl;
  const gate = attachErrorGate(page);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog", { name: "参数化设备" });
  const field = (name: string) => dialog.getByLabel(name);
  const enter = async () => {
    await waitForCanvasReady(page);
    const tip = page.getByText("关闭提示", { exact: true }).first();
    if (await tip.isVisible()) await tip.click();
    await button("展开 " + layerName + " 3D图层").click();
    await button("场站工具").waitFor();
  };
  const open = async () => {
    await button("场站工具").click();
    await page.getByRole("menuitem", { name: "参数化设备", exact: true }).click();
    await expect(dialog).toBeVisible();
  };
  const projects: string[] = [];
  const uploads: string[] = [];
  page.on("request", req => {
    if (req.method() === "POST" && req.url().endsWith("/api/project-assets") &&
      req.headers()["x-asset-filename"]?.startsWith("station-")) uploads.push(req.url());
  });
  try {
    const original = stationFile({...twin, cameras:[{
      id: "main", name: "全景", kind:"arcRotate", fov:45,
      pose: { position: [14, 23, 31], target: [2, 0, 0] },
    }]}, layerName);
    const projectId = await importEmpty(page, base, "八路计量撬与立式储罐", original);
    projects.push(projectId);
    await enter();
    const nav = page.getByRole("navigation", { name: "三维模型分类" });
    await nav.getByRole("button", { name: "模型", exact: true }).click();
    await button("燃气场站").click();
    await button("拖拽 / 双击 五路计量撬").dblclick();
    await open();
    await expect(field("操作对象").locator("option:checked")).toHaveText("五路计量撬");
    await expect(field("计量路数")).toHaveValue("5");
    await field("计量路数").fill("25");
    await expect(dialog.getByRole("alert")).toContainText("1 至 24");
    await expect(button("应用参数")).toBeDisabled();
    await field("计量路数").fill("8");
    await field("中心距（m）").fill("2.1");
    await field("旁通管").uncheck();
    await field("设备名称").fill("进站计量");
    await expect(dialog).toContainText("4 个设备接口");
    await expect(button("应用参数")).toBeEnabled();
    await expect(dialog.getByTestId("canvas-loading-overlay")).toBeHidden({ timeout: 25000 });
    await expect.poll(async () => brassPixels(await dialog.locator("canvas").screenshot()),
      { timeout: 20000 }).toBeGreaterThan(150);
    const meter = await dialog.locator("canvas").screenshot();
    await dialog.screenshot({ path: testInfo.outputPath("meter.png") });
    expect(uploads).toHaveLength(0);
    await button("应用参数").click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("进站计量", { exact: true }).first()).toBeVisible();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(page.getByText("进站计量", { exact: true })).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+Shift+z");
    await expect(page.getByText("进站计量", { exact: true }).first()).toBeVisible();
    await open();
    await field("操作对象").selectOption("");
    await field("设备类型").selectOption({ label: "立式储罐" });
    await field("设备名称").fill("缓冲罐");
    await field("直筒高度（m）").fill("5.5");
    await field("支腿数量").fill("6");
    const suggested = Number(await field("放置 X（m）").inputValue());
    expect(Math.abs(suggested - 2)).toBeGreaterThan(10);
    await field("放置 Z（m）").fill("");
    await expect(button("添加设备")).toBeDisabled();
    await button("恢复自动放置").click();
    await expect(field("放置 X（m）")).toHaveValue(String(suggested));
    await expect(dialog).toContainText("2 个设备接口");
    await expect(button("添加设备")).toBeEnabled();
    await expect(dialog.getByTestId("canvas-loading-overlay")).toBeHidden({ timeout: 25000 });
    await expect.poll(async () => imageDifference(meter, await dialog.locator("canvas").screenshot()),
      { timeout: 20000 }).toBeGreaterThan(.025);
    await dialog.screenshot({ path: testInfo.outputPath("vessel.png") });
    await button("添加设备").click();
    await expect(dialog).toBeHidden();
    expect(uploads).toHaveLength(2);
    await button("场站工具").click();
    await page.getByRole("menuitem", { name:"封装设备", exact:true }).click();
    const deviceDialog = page.getByRole("dialog", { name:"封装设备" });
    await deviceDialog.getByLabel("设备模型").selectOption({ label:"进站计量" });
    await deviceDialog.getByLabel("设备名称").fill("进站压力监测");
    await deviceDialog.getByLabel("测点编号").fill("PT-101");
    await deviceDialog.getByLabel("模拟读数").fill("0.42");
    await deviceDialog.getByLabel("报警上限").fill("0.60");
    await deviceDialog.getByLabel("标牌偏移 X（m）").fill("-1.05");
    await deviceDialog.getByLabel("标牌偏移 Y（m）").fill("3.2");
    await deviceDialog.getByLabel("标牌偏移 Z（m）").fill("-6.2");
    await button("创建可复用设备").click();
    await expect(deviceDialog).toBeHidden();
    const panel = page.getByRole("complementary", { name: "管网绘制" });
    const showPipe = async () => {
      await button("场站工具").click();
      await page.getByRole("menuitem", { name: "管网绘制", exact: true }).click();
      await expect(panel).toBeVisible();
    };
    await showPipe();
    await panel.getByLabel("管网名称").fill("罐前连接管");
    await panel.getByText("连接设备接口").click();
    const source = "进站计量 · 进口总管左端";
    const sink = "缓冲罐 · 出料口";
    await panel.getByLabel("起点接口").selectOption({label:source});
    await panel.getByLabel("终点接口").selectOption({label:sink});
    await panel.getByLabel("布管方式").selectOption("X");
    await expect(panel).toContainText("自动生成 3 个转角");
    const firstX = panel.getByLabel("第 1 点 X");
    const lastZ = panel.getByLabel("第 2 点 Z");
    await expect(firstX).toBeDisabled();
    await expect(lastZ).toBeDisabled();
    const before = Number(await firstX.inputValue());
    await panel.getByRole("button", { name: "保存管网" }).click();
    await expect(panel).toBeHidden();
    await button("退出编辑").click();
    const saved = page.waitForResponse(r => r.request().method() === "PATCH" && r.url().endsWith(projectId));
    await page.keyboard.press("ControlOrMeta+s");
    expect((await saved).ok()).toBeTruthy();
    await page.getByRole("menuitem", { name: "项目", exact: true }).click();
    await page.getByRole("menuitem", { name: /另存为/ }).click();
    const projectDialog = page.getByRole("dialog");
    await projectDialog.getByRole("checkbox", { name: /打包本地素材/ }).click();
    await button("检查素材与引用").click();
    await expect(projectDialog).toContainText("缺失 0 项 · 引用问题 0 项");
    const zip = page.waitForEvent("download");
    await button("导出 .zip").click();
    const portable = testInfo.outputPath("equipment.zip");
    await (await zip).saveAs(portable);
    await page.goto(base);
    await button("导入").click();
    await projectDialog.locator("input[type=file]").setInputFiles(portable);
    const title = projectDialog.getByLabel(/项目名称/);
    await expect(title).toHaveValue(/^八路计量撬与立式储罐/);
    await title.fill("e2e-参数化设备复查-" + Date.now());
    await projectDialog.getByRole("button", {name:"导入",exact:true}).click();
    await page.waitForURL("**/editor/*");
    projects.push(new URL(page.url()).pathname.split("/").at(-1)!);
    await enter();
    await open();
    await field("操作对象").selectOption({ label: "进站计量" });
    await expect(field("计量路数")).toHaveValue("8");
    await expect(field("中心距（m）")).toHaveValue("2.1");
    await expect(field("旁通管")).not.toBeChecked();
    await field("操作对象").selectOption({ label: "缓冲罐" });
    await expect(field("直筒高度（m）")).toHaveValue("5.5");
    await expect(field("支腿数量")).toHaveValue("6");
    await field("支腿数量").fill("7");
    await dialog.getByRole("button", { name: "取消" }).click();
    await expect(dialog).toBeHidden();
    expect(uploads).toHaveLength(2);
    await page.waitForTimeout(750);
    await page.screenshot({path: testInfo.outputPath("equipment-restored.png")});
    await open();
    await field("操作对象").selectOption({ label: "进站计量" });
    await field("计量路数").fill("6");
    await button("应用参数").click();
    await expect(dialog).toBeHidden();
    await expect(page.getByText("进站压力监测",{exact:true}).first()).toBeVisible();
    await page.getByText("缓冲罐", { exact: true }).first().click();
    await button("场站工具").click();
    await page.getByRole("menuitem", { name: "尺寸与吸附", exact: true }).click();
    await page.getByRole("dialog").getByLabel("局部坐标 Z（m）").fill("4");
    await button("应用尺寸与吸附").click();
    await page.getByText("罐前连接管", { exact: true }).first().click();
    await showPipe();
    await expect(panel.getByLabel("起点接口").locator("option:checked")).toHaveText(source);
    await expect(panel.getByLabel("终点接口").locator("option:checked")).toHaveText(sink);
    expect(Number(await firstX.inputValue())).toBeCloseTo(before + 2.1, 4);
    await expect(lastZ).toHaveValue("4");
    await expect(panel.getByLabel("布管方式")).toHaveValue("X");
    await panel.screenshot({ path:testInfo.outputPath("linked-ports.png") });
    await panel.getByLabel("终点接口").selectOption({label:"自由坐标"});
    await expect(lastZ).toBeEnabled();
    await expect(lastZ).toHaveValue("4");
    await panel.getByRole("button",{name:"保存管网"}).click();
    await expect(panel).toBeHidden();
    await page.goto(new URL("/publish/", base).href);
    const dependencies: string[] = [];
    await page.route(/\/(?:api\/project-assets|kits\/(?:station-authoring|gas-station-demo))\//, async route => {
      dependencies.push(route.request().url());
      await route.abort();
    });
    await page.locator(".offline-file-input").setInputFiles(portable);
    const offline = await waitForCanvasReady(page);
    await expect(page.locator('.status-wrap[data-state="loading"]')).toBeHidden();
    await expect.poll(async () => brassPixels(await offline.screenshot()), { timeout: 25000 }).toBeGreaterThan(800);
    if (process.env.E2E_STATION_WEBGL2 === "1") await expect(offline).toHaveAttribute("data-engine", "webgl2");
    await offline.screenshot({ path: testInfo.outputPath("equipment-offline.png") });
    expect(dependencies).toEqual([]);
    gate.assertClean();
  } finally {
    await cleanupProjects(request, projects, base);
    gate.detach();
  }
});

test("reopens a packaged image layout and edits the same calibrated underlay", async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  test.setTimeout(145_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  const base = baseURL ?? getRuntimeEnv().baseUrl;
  const projects: string[] = [];
  const gate = attachErrorGate(page);
  const { button, dialog, field, enter, open, save } = stationUi(page);
  try {
    const projectId = await importEmpty(page, base, "e2e-图片底图-" + Date.now());
    projects.push(projectId);
    await enter();
    await open("底图与布局");
    const example = await request.get("/kits/station-authoring/station-cover.jpg");
    expect(example.ok()).toBeTruthy();
    await field("选择底图文件").setInputFiles({
      name: "正射底图.jpg",
      mimeType: "image/jpeg",
      buffer: await example.body(),
    });
    await expect(dialog).toContainText("像素，请标定");
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBeTruthy();
    await field("图纸宽度（m）").fill("120");
    await field("旋转（°）").fill("12");
    await field("中心 X").selectText();
    await field("中心 X").pressSequentially("-3.5");
    await expect(field("中心 X")).toHaveValue("-3.5");
    await button("应用布局").click();
    await expect(dialog).toBeHidden();
    await save(projectId);
    await page.getByRole("menuitem", { name: "项目", exact: true }).click();
    await page.getByRole("menuitem", { name: /另存为/ }).click();
    await dialog.getByRole("checkbox", { name: /打包本地素材/ }).click();
    await button("检查素材与引用").click();
    await expect(dialog).toContainText("缺失 0 项 · 引用问题 0 项");
    const download = page.waitForEvent("download");
    await button("导出 .zip").click();
    const portable = testInfo.outputPath("station-plan.zip");
    await (await download).saveAs(portable);
    await page.goto(base);
    await button("导入").click();
    await dialog.locator("input[type=file]").setInputFiles(portable);
    await expect(dialog.getByLabel(/项目名称/)).toHaveValue(/^e2e-图片底图/);
    await dialog.getByLabel(/项目名称/).fill("e2e-重新编辑图片-" + Date.now());
    await dialog.getByRole("button", { name: "导入", exact: true }).click();
    await page.waitForURL("**/editor/*");
    const imported = new URL(page.url()).pathname.split("/").at(-1)!;
    projects.push(imported);
    await enter();
    await open("底图与布局");
    await expect(dialog).toContainText("正射底图.jpg");
    await expect(field("图纸宽度（m）")).toHaveValue("120");
    await expect(field("旋转（°）")).toHaveValue("12");
    await expect(field("中心 X")).toHaveValue("-3.5");
    await field("图纸宽度（m）").fill("80");
    await button("应用布局").click();
    await expect(dialog).toBeHidden();
    await save(imported);
    await page.reload();
    await enter();
    await open("底图与布局");
    await expect(field("图纸宽度（m）")).toHaveValue("80");
    await button("移除底图").click();
    await button("取消").click();
    await open("底图与布局");
    await expect(field("图纸宽度（m）")).toHaveValue("80");
    await button("取消").click();
    gate.assertClean();
  } finally {
    await cleanupProjects(request, projects, base);
    gate.detach();
  }
});

test("authors station rules and keeps separate preview and published alarm histories", async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  test.setTimeout(205_000);
  await page.setViewportSize({ width: 1600, height: 960 });
  const base = baseURL ?? getRuntimeEnv().baseUrl;
  const projects: string[] = [];
  const gate = attachErrorGate(page);
  const { button, dialog, enter, open, save } = stationUi(page);
  const field = (name: string) => dialog.getByLabel(name);
  const choice = (name: string) => dialog.getByRole("combobox", { name, exact: true });
  const history = async () => {
    await open("联动与报警");
    await button("历史报警").click();
  };
  const watch = async () => {
    await button("预览").click();
    await button("退出预览").waitFor();
    await button("退出预览").click();
    await expect(button("退出预览")).toBeHidden();
  };
  const area = "计量与储气区";
  try {
    const id = await createStationProject(page, base, "计量撬与储罐");
    projects.push(id);
    const editorUrl = page.url();
    await enter(area);
    await open("联动与报警");
    await field("上限（MPa）").fill("0.3");
    await field("下限（MPa）").fill("0.6");
    await button("应用联动").click();
    await expect(dialog.getByRole("alert")).toContainText("下限应小于上限");
    await field("下限（MPa）").fill("0.1");
    await field("在本机保留报警历史").check();
    await choice("确认按钮").selectOption({ label: "新建确认按钮" });
    await choice("记录表格").selectOption({ label: "新建报警记录表" });
    await button("添加规则").click();
    await choice("条件 1").selectOption({ label: "超上限" });
    await choice("执行动作 1").selectOption({ label: "隐藏物体" });
    await choice("目标物体 1").selectOption({ label: "缓冲罐" });
    await field("试算读数").fill("0.8");
    await expect(dialog.getByRole("status")).toContainText("隐藏物体「缓冲罐」");
    await choice("试算状态").selectOption({ label: "无数据" });
    await expect(dialog.getByRole("status")).not.toContainText("触发越限报警");
    await choice("试算状态").selectOption({ label: "有效数值" });
    await page.screenshot({ path: testInfo.outputPath("station-rules.png") });
    await button("历史报警").click();
    await expect(dialog).toContainText("暂无记录");
    await button("联动规则").click();
    await button("应用联动").click();
    await expect(dialog).toBeHidden();
    await save(id);
    await watch();
    await page.reload();
    await enter(area);
    await history();
    await expect(dialog.getByRole("row").filter({ hasText: "PT-101" })).toHaveCount(1);
    await expect(dialog.getByRole("row").filter({ hasText: "PT-101" })).toContainText("待确认");
    await choice("记录来源").selectOption({ label: "发布运行" });
    await expect(dialog).toContainText("暂无记录");
    await button("关闭").click();
    await button("退出编辑").click();
    await button("发布").click();
    await dialog.getByRole("button", { name: /^(更新)?发布$/ }).click();
    await page.getByText("发布成功", { exact: true }).waitFor({ timeout: 30000 });
    const url = await dialog.getByRole("link").first().getAttribute("href");
    await page.goto(new URL(url!, base).href);
    const canvas = await waitForCanvasReady(page);
    await page.locator('.status-wrap[data-state="loading"]').waitFor({ state: "hidden" });
    await page.mouse.move(760, 160);
    await page.waitForTimeout(850);
    await page.screenshot({ path: testInfo.outputPath("station-alarm-live.png") });
    const box = (await canvas.boundingBox())!;
    await page.mouse.click(box.x + box.width * (1 - 123 / 1920), box.y + (box.height * 59) / 1080);
    await page.waitForTimeout(550);
    await page.reload();
    await waitForCanvasReady(page);
    await page.locator('.status-wrap[data-state="loading"]').waitFor({ state: "hidden" });
    await page.waitForTimeout(600);
    await page.screenshot({ path: testInfo.outputPath("station-alarm-confirmed.png") });
    await page.goto(editorUrl);
    await enter(area);
    await history();
    await choice("记录来源").selectOption({ label: "发布运行" });
    const event = dialog.getByRole("row").filter({ hasText: "PT-101" });
    await expect(event).toHaveCount(1);
    await expect(event).toContainText("已确认");
    await choice("记录来源").selectOption({ label: "编辑预览" });
    await expect(event).toContainText("待确认");
    await button("关闭").click();
    await open("设备台账");
    await field("进站压力监测 模拟读数").fill("0.2");
    await button("应用台账").click();
    await save(id);
    await watch();
    await page.reload();
    await enter(area);
    await history();
    await expect(event).toHaveCount(1);
    await expect(event).toContainText("已恢复");
    await choice("处理状态").selectOption({ label: "待确认" });
    await expect(event).toHaveCount(0);
    await choice("处理状态").selectOption({ label: "已恢复" });
    const download = page.waitForEvent("download");
    await button("导出记录").click();
    const file = testInfo.outputPath("报警历史.csv");
    await (await download).saveAs(file);
    const csv = await readFile(file, "utf8");
    expect(csv).toContain("PT-101");
    expect(csv).toContain("已恢复");
    await page.screenshot({ path: testInfo.outputPath("station-history.png") });
    gate.assertClean();
  } finally {
    await cleanupProjects(request, projects, base);
    gate.detach();
  }
});

async function createStationProject(page: Page, base: string, template: string) {
  await page.goto(base);
  await page.getByRole("button", { name: "新建项目" }).first().click();
  const modal = page.getByRole("dialog");
  await modal.getByRole("button", { name: /数字孪生/ }).click();
  const card = modal.locator("label").filter({ hasText: template }).first();
  await expect(card).toBeInViewport();
  await card.click();
  await expect(modal.locator(".template-details-preview img")).toHaveAttribute("alt", template);
  await expect
    .poll(() =>
      modal.locator(".template-details-preview img").evaluate((n) => (n as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(300);
  await modal.screenshot({ path: test.info().outputPath("catalog-" + template + ".png") });
  await modal.locator("#new-project-name").fill("e2e-" + template + "-" + Date.now());
  await modal.getByRole("button", { name: "创建项目", exact: true }).click();
  await page.waitForURL("**/editor/*", { timeout: 30000 });
  return new URL(page.url()).pathname.split("/").at(-1)!;
}

test("opens both editable station templates and batch maps a grouped reading source", async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  test.setTimeout(175_000);
  await page.setViewportSize({ width: 1650, height: 1010 });
  const base = baseURL ?? getRuntimeEnv().baseUrl;
  const projects: string[] = [];
  const gate = attachErrorGate(page);
  const { button, dialog, field, enter, open, save } = stationUi(page);
  try {
    const projectId = await createStationProject(page, base, "青岚燃气站");
    projects.push(projectId);
    await enter("燃气站三维场景");
    await open("设备台账");
    await expect(field("压力监测 · PT-103 测点编号")).toHaveValue("PT-103");
    await field("全选可见设备").check();
    await field("全选可见设备").uncheck();
    await field("选择 压力监测 · PT-101").check();
    await expect(field("选择 压力监测 · PT-103")).toBeChecked();
    const select = (name: string) => dialog.getByRole("combobox", { name, exact: true });
    await select("批量绑定方式").selectOption({ label: "使用项目数据源" });
    await select("项目数据源").selectOption({ label: "压力标记点 · 示例数据" });
    await expect(select("编号列")).toHaveValue("key");
    await expect(select("读数列")).toHaveValue("reading");
    await expect(dialog.getByText("已匹配", { exact: true })).toHaveCount(4);
    await page.screenshot({ path: testInfo.outputPath("station-source.png") });
    await button("应用台账").click();
    await expect(dialog).toBeHidden();
    await save(projectId);
    await page.reload();
    await enter("燃气站三维场景");
    await open("设备台账");
    await expect(dialog.getByRole("row").filter({ hasText: "压力监测 · PT-103" })).toContainText("数据源");
    await button("取消").click();
    await open("巡航时间轴");
    await select("播放组件").selectOption({ label: "视频巡航（初始隐藏）" });
    await expect(dialog.getByLabel("拖动第 2 步")).toBeVisible();
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    projects.push(await createStationProject(page, base, "计量撬与储罐"));
    await enter("计量与储气区");
    await open("参数化设备");
    await select("操作对象").selectOption({ label: "进站计量" });
    await expect(field("计量路数")).toHaveValue("8");
    await button("取消").click();
    gate.assertClean();
  } finally {
    await cleanupProjects(request, projects, base);
    gate.detach();
  }
});

test("imports a device ledger, blocks duplicate codes and keeps bindings after reopening", async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1550, height: 960 });
  const base = baseURL ?? getRuntimeEnv().baseUrl;
  const projects: string[] = [];
  const gate = attachErrorGate(page);
  const { button, field, open, enter, save, dialog } = stationUi(page);
  try {
    const buffer = stationFile(
      {
        ...twin,
        nodes: ["压力表A", "压力表B"].map((label, index) => ({
          id: "gauge-" + index,
          name: label,
          kind: "gltfModel",
          position: [index * 3, 0, 0],
          selectable: true,
          props: {
            modelUrl: "/kits/station-authoring/gauge.glb",
            kitPieceType: "gltf",
            presetId: "3d-station-gauge",
          },
        })),
      },
      name,
    );
    const projectId = await importEmpty(page, base, "e2e-设备台账-" + Date.now(), buffer);
    projects.push(projectId);
    await enter();
    await open("设备台账");
    await field("全选可见设备").check();
    await button("补齐编号").click();
    await expect(field("压力表A 测点编号")).toHaveValue("PT-001");
    await field("压力表B 测点编号").fill("PT-001");
    await expect(button("应用台账")).toBeDisabled();
    await expect(dialog.getByRole("alert")).toContainText("编号重复");
    const bad = "设备名称,测点编号,模拟读数,单位,下限,上限\n压力表A,001,4.5,MPa,0,4\n无此设备,002,3.3,MPa,0,4";
    const upload = (csv: string) =>
      field("台账 CSV 文件").setInputFiles({ name: "台账.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
    await upload(bad);
    await expect(dialog.getByRole("alert")).toContainText("找不到设备");
    await expect(field("压力表A 测点编号")).toHaveValue("PT-001");
    await upload(bad.replace("无此设备", "压力表B"));
    await expect(field("压力表A 测点编号")).toHaveValue("001");
    await expect(field("压力表B 模拟读数")).toHaveValue("3.3");
    await expect(button("应用台账")).toBeEnabled();
    const csv = page.waitForEvent("download");
    await button("导出台账").click();
    const path = testInfo.outputPath("台账.csv");
    await (await csv).saveAs(path);
    expect(await readFile(path, "utf8")).toContain('"001","4.5","MPa"');
    await page.screenshot({ path: testInfo.outputPath("station-ledger.png") });
    await button("应用台账").click();
    await expect(dialog).toBeHidden();
    await save(projectId);
    await page.reload();
    await enter();
    await open("设备台账");
    await expect(field("压力表A 测点编号")).toHaveValue("001");
    await expect(field("压力表B 单位")).toHaveValue("MPa");
    await expect(field("压力表A 上限")).toHaveValue("4");
    await expect(field("压力表B 模拟读数")).toHaveValue("3.3");
    await button("取消").click();
    gate.assertClean();
  } finally {
    await cleanupProjects(request, projects, base);
    gate.detach();
  }
});

function stationUi(page: Page) {
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const field = (name: string) => dialog.getByLabel(name, { exact: true });
  const enter = async (label = name) => {
    await waitForCanvasReady(page);
    const tip = page.getByText("关闭提示", { exact: true }).first();
    if (await tip.isVisible()) await tip.click();
    await button("展开 " + label + " 3D图层").click();
    await button("场站工具").waitFor();
  };
  const open = async (label: string) => {
    await button("场站工具").click();
    await page.getByRole("menuitem", { name: label, exact: true }).click();
    await expect(dialog).toBeVisible();
  };
  const save = async (projectId: string) => {
    await button("退出编辑").click();
    const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url().endsWith(projectId));
    await page.keyboard.press("ControlOrMeta+s");
    expect((await saved).ok()).toBeTruthy();
  };
  return { button, dialog, field, enter, open, save };
}

test("calibrates a DXF layout, arranges equipment and restores editable layers", async ({
  page,
  request,
  baseURL,
}, testInfo) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1600, height: 970 });
  const base = baseURL ?? getRuntimeEnv().baseUrl;
  const projects: string[] = [];
  const gate = attachErrorGate(page);
  const { button, dialog, field, enter, open, save } = stationUi(page);
  try {
    const projectId = await importEmpty(page, base, "e2e-底图-" + Date.now());
    projects.push(projectId);
    await enter();
    await open("底图与布局");
    await field("选择底图文件").setInputFiles({
      name: "site.dwg",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("AC10"),
    });
    await expect(dialog).toContainText("请将 DWG 另存为");
    const sample = await request.get((await dialog.getByText("下载示例图").getAttribute("href")) ?? "");
    expect(sample.ok()).toBeTruthy();
    await field("选择底图文件").setInputFiles({
      name: "站场平面图.dxf",
      mimeType: "application/dxf",
      buffer: await sample.body(),
    });
    await expect(dialog).toContainText("80 × 50 m");
    const map = field("场站布局俯视图");
    const click = async (x: number, y: number) => {
      const box = (await map.boundingBox())!;
      await page.mouse.click(box.x + (box.width * x) / 920, box.y + (box.height * y) / 620);
    };
    await button("两点标定").click();
    await click(54, 56);
    await click(866, 56);
    await field("实际距离（m）").fill("88");
    await button("应用标定").click();
    await expect(dialog).toContainText("88 × 55 m");
    await field("ROAD").uncheck();
    await page.screenshot({ path: testInfo.outputPath("station-plan.png") });
    await button("设备布局").click();
    for (const [x, y] of [
      [265, 216],
      [320, 283],
      [592, 219],
    ] as const) {
      await button("点选放置").click();
      await click(x, y);
    }
    const viewport = (await map.boundingBox())!;
    const xBefore = Number(await field("位置 X").inputValue());
    await page.mouse.move(viewport.x + (viewport.width * 592) / 920, viewport.y + (viewport.height * 219) / 620);
    await page.mouse.down();
    await page.mouse.move(viewport.x + (viewport.width * 654) / 920, viewport.y + (viewport.height * 238) / 620, {
      steps: 5,
    });
    await page.mouse.up();
    const xAfter = Number(await field("位置 X").inputValue());
    expect(xAfter - xBefore).toBeGreaterThan(5);
    expect(xAfter * 2).toEqual(Math.round(xAfter * 2));
    await button("全选").click();
    await button("对齐 Z").click();
    await button("等距 X").click();
    await field("朝向（°）").fill("90");
    await page.screenshot({ path: testInfo.outputPath("station-layout.png") });
    const loaded = page.waitForResponse((r) => r.url().includes("/api/project-assets/") && r.ok(), {
      timeout: 25000,
    });
    await button("应用布局").click();
    await expect(dialog).toBeHidden({ timeout: 12000 });
    await loaded;
    await save(projectId);
    await page.reload();
    await enter();
    await open("底图与布局");
    await expect(dialog).toContainText("88 × 55 m");
    await expect(field("ROAD")).not.toBeChecked();
    await button("设备布局").click();
    await expect(dialog).toContainText("设备 3");
    await button("全选").click();
    await expect(field("朝向（°）")).toHaveValue("90");
    await button("取消").click();
    await page.screenshot({ path: testInfo.outputPath("station-layout-3d.png") });
    gate.assertClean();
  } finally {
    await cleanupProjects(request, projects, base);
    gate.detach();
  }
});
