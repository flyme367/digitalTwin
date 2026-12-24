import fs from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { encodeDtpjFb, encodeTwinSceneDocumentFb, type TwinSceneDocumentInput } from "../support/flatbuffersWire";
import { attachErrorGate, cleanupProjects, getRuntimeEnv, waitForCanvasReady } from "../support/oracles";
import { createMultiPartAssemblyGlbBuffer } from "../support/twin3dFixtures";

const model = "/kits/e2e/assembly.glb";

function exampleProject() {
  const twinScene: TwinSceneDocumentInput = {
    view: "scene",
    schemaVersion: 2,
    cuboids: [],
    nodes: [
      { id: "pump", kind: "gltfModel", name: "测试泵", props: { modelUrl: model }, visible: true, selectable: true },
      { id: "sensor", kind: "marker", name: "入口读数", visible: true, selectable: true,
        props: { items: [{ key: "S-01", name: "入口", position: [0, 2, 0] }] } },
    ],
    dataBindings: [{ id: "data", targetNodeId: "sensor", mode: "space", fieldMap: { key: "key" } }],
  };
  const boardId = "aaaaaaaa-aaaa-4aaa-baaa-aaaaaaaaaaaa";
  const runtime = {
    view: "board",
    cuboids: [
      { id: "slot", name: "测试场景", category: "3d", presetId: "3d-whaletwin", center: [0, 0, 0],
        size: [16, 1, 9], color: [1, 1, 1], twinScene },
      { id: "control", name: "查看入口", category: "text", presetId: "text-single",
        center: [-5, 0, -3], size: [2, 0.1, 1], color: [1, 1, 1], widgetConfig: { content: "查看入口" },
        interactions: [{ id: "hide", enabled: true, trigger: "click", action: "hide-layer",
          target: "slot::pump", delayMs: 0, order: "parallel" }] },
    ],
  };
  const canvasSnapshot = encodeTwinSceneDocumentFb(twinScene, {
    wrapInBoardLayer: true, boardId, layerId: "slot", layerName: "测试场景",
  });
  return Buffer.from(encodeDtpjFb({
    name: "测点测试", boards: [{ id: boardId, name: "看板", canvasSnapshot, runtime }],
  }));
}

async function importFile(page: Page, ids: string[], name: string, buffer: Buffer) {
  await page.goto(getRuntimeEnv().baseUrl);
  await page.getByRole("button", { name: "导入", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("input[type=file]").setInputFiles({
    name, buffer, mimeType: name.endsWith(".zip") ? "application/zip" : "application/x-flatbuffers",
  });
  const title = dialog.getByLabel(/项目名称/);
  await expect(title).toHaveValue(name.endsWith(".zip") ? /^e2e-twin-\d+$/ : /^initial$/);
  await title.fill("e2e-twin-" + Date.now());
  await dialog.getByRole("button", { name: "导入", exact: true }).click();
  await page.waitForURL("**/editor/*");
  ids.push(new URL(page.url()).pathname.split("/").at(-1)!);
  await waitForCanvasReady(page);
  const dismiss = page.getByText("关闭提示", { exact: true }).first();
  if (await dismiss.isVisible()) await dismiss.click();
}

test("shared 3D views, measurement fields and portable models survive an editor round trip", async ({
  page, request,
}, testInfo) => {
  test.setTimeout(160_000);
  const gate = attachErrorGate(page);
  const ids: string[] = [];
  const assembly = createMultiPartAssemblyGlbBuffer();
  let sourceRemoved = false;
  const oldRequests: string[] = [];
  await page.route("**" + model + "*", async route => {
    if (sourceRemoved) {
      oldRequests.push(route.request().url());
      await route.abort();
    } else {
      await route.fulfill({ status: 200, contentType: "model/gltf-binary", body: assembly });
    }
  });
  const dialog = page.getByRole("dialog");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const text = (name: string) => page.getByText(name, { exact: true });
  const enterSensor = async () => {
    await button("展开 测试场景 3D图层").click();
    await button("退出编辑").waitFor();
    await text("入口读数").first().click();
    await text("交互").last().click();
  };
  try {
    await importFile(page, ids, "initial.dtpj", exampleProject());
    await text("查看入口").first().click();
    await text("交互").last().click();
    await button("场景视图").click();
    await expect(dialog).toContainText("替换 1 条");
    await dialog.getByLabel("视图名称").fill("泵组检修");
    await button("保存并绑定").click();
    await expect(text("切换场景视图 · 泵组检修")).toBeVisible();
    await enterSensor();
    await button("场景视图").click();
    await dialog.getByRole("combobox", { name: "使用视图" }).click();
    await page.getByRole("option", { name: "泵组检修" }).click();
    await button("保存并绑定").click();
    await text("数据").last().click();
    await button("测点读数与报警").click();
    await dialog.getByLabel("上限", { exact: true }).fill("8");
    await dialog.getByLabel("模拟读数 1").fill("9.5");
    await expect(dialog).toContainText("超上限");
    await dialog.getByRole("tab", { name: "联动对象" }).click();
    await dialog.getByRole("combobox", { name: "测点表格" }).click();
    await page.getByRole("option", { name: "在看板新建测点表" }).click();
    await button("应用到场景").click();
    await button("退出编辑").click();
    const saved = page.waitForResponse(r => r.request().method() === "PATCH" && r.url().includes(ids[0]!));
    await page.keyboard.press("ControlOrMeta+s");
    expect((await saved).ok()).toBeTruthy();

    await page.getByRole("menuitem", { name: "项目", exact: true }).click();
    await page.getByRole("menuitem", { name: /另存为/ }).click();
    await dialog.getByRole("checkbox", { name: /打包本地素材/ }).click();
    await dialog.getByRole("button", { name: "检查素材与引用" }).click();
    await expect(dialog).toContainText("缺失 0 项 · 引用问题 0 项");
    const download = page.waitForEvent("download");
    await button("导出 .zip").click();
    const file = testInfo.outputPath("portable.zip");
    await (await download).saveAs(file);
    const archive = fs.readFileSync(file);
    expect(archive.includes(assembly)).toBeTruthy();
    sourceRemoved = true;
    await importFile(page, ids, "portable.zip", archive);
    await enterSensor();
    await expect(text("切换场景视图 · 泵组检修")).toBeVisible();
    await text("数据").last().click();
    await button("测点读数与报警").click();
    await expect(dialog.getByLabel("模拟读数 1")).toHaveValue("9.5");
    await expect(dialog).toContainText("超上限");
    // Embedded viewers may disallow fullscreen even when the displayed file is valid.
    await page.addInitScript(() => Object.defineProperty(document, "fullscreenEnabled", { value: false }));
    await page.goto(getRuntimeEnv().baseUrl + "/publish/");
    await page.locator(".offline-file-input").setInputFiles(file);
    await waitForCanvasReady(page);
    await expect(page.locator('.status-wrap[data-state="loading"]')).toBeHidden();
    const viewport = page.viewportSize()!;
    await page.mouse.move(viewport.width / 2, viewport.height - 3);
    await button("全屏切换").click();
    await expect(page.locator(".fullscreen-notice")).toContainText("已隐藏播放工具栏");
    await expect(page.locator(".viewer-bar")).toHaveAttribute("data-visible", "false");
    await expect(button("全屏切换")).toHaveText("退出沉浸");
    await expect(page.locator(".status-wrap")).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(button("全屏切换")).toHaveText("全屏");
    await expect(page.locator(".fullscreen-notice")).toBeHidden();
    expect(oldRequests).toEqual([]);
    gate.assertClean();
  } finally {
    gate.detach();
    await cleanupProjects(request, ids);
  }
});
