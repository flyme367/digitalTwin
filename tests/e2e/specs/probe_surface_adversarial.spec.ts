import zlib from "node:zlib";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  clickCanvasPoint,
  computePngDiffRatio,
  create3DProject,
  enterTwin3DEditMode,
  frame3DCamera,
  getRightPanel,
  insertTwin3DPreset,
  saveProjectViaMenu,
  waitForAnimationFrames,
} from "../support/twin3dOracles";

const createdIds: string[] = [];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function expandAll3DTree(page: Page): Promise<Locator> {
  const tree = page.locator('div[role="tree"][aria-label="3D模型图层"]');
  for (let pass = 0; pass < 4; pass++) {
    const btns = tree.locator('button[aria-label^="展开 "]');
    const count = await btns.count();
    if (count === 0) break;
    for (let i = 0; i < count; i++) {
      await btns.nth(i).evaluate((el: HTMLElement) => el.click()).catch(() => {});
    }
    await waitForAnimationFrames(page, 2);
  }
  return tree;
}

async function selectExactNode(page: Page, exactText: string, matchLast = true): Promise<Locator> {
  const tree = await expandAll3DTree(page);
  const candidates = tree.locator('[role="treeitem"]').filter({
    has: page.locator("button span.truncate", {
      hasText: new RegExp(`^${escapeRegExp(exactText)}$`),
    }),
  });
  const node = matchLast ? candidates.last() : candidates.first();
  await node.scrollIntoViewIfNeeded();
  await expect(node, `treeitem "${exactText}"`).toBeVisible({ timeout: 6000 });
  const selectBtn = node
    .locator(
      'button:not([aria-label^="展开"]):not([aria-label^="收起"]):not([aria-label^="隐藏"]):not([aria-label^="显示"]):not([aria-label^="锁定"]):not([aria-label^="解锁"]):not([aria-label^="删除"])',
    )
    .first();
  await selectBtn.evaluate((el: HTMLElement) => el.click());
  await waitForAnimationFrames(page, 2);
  return node;
}

function makeSyntheticHeightmapPng(): Buffer {
  const w = 32;
  const h = 32;
  const rows: number[] = [];
  for (let y = 0; y < h; y++) {
    rows.push(0);
    for (let x = 0; x < w; x++) {
      const dx = (x - w / 2) / (w / 2);
      const dy = (y - h / 2) / (h / 2);
      const d = Math.sqrt(dx * dx + dy * dy);
      const v = Math.max(0, Math.min(255, Math.round((1 - d) * 255)));
      rows.push(v);
    }
  }
  const idat = zlib.deflateSync(Buffer.from(rows));
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, "ascii");
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test.describe("Adversarial Surface Live Probe", () => {
  test.afterAll(async ({ request }) => {
    await cleanupProjects(request, createdIds);
  });

  test("probe multi-ocean, heightmap modal, cancel/undo, river scaling, brush painting, delete locks", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    page.setDefaultNavigationTimeout(30_000);
    page.setDefaultTimeout(10_000);
    const errorGate = attachErrorGate(page);
    const findings: string[] = [];
    const log = (msg: string) => {
      findings.push(msg);
      console.log("[PROBE]", msg);
    };
    try {
      await create3DProject(page, request, "blank-3d", "probe-surface-adv", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [0, 30, 42], [0, 0, 0]);
      const panel = getRightPanel(page);
      const topCityBar = page.locator(".city-control").first();
      const tablist = page.locator('[role="tablist"][aria-label="3D图层视图"]');
      const matList = page.locator('div[role="tree"][aria-label="3D材质列表"]');

      // 1. Multi-ocean + orphan material cleanup
      await insertTwin3DPreset(page, "地表", "海洋");
      await page.waitForTimeout(380);
      await insertTwin3DPreset(page, "地表", "海洋");
      const ocean2Row = await selectExactNode(page, "海洋 2");
      await ocean2Row.click({ button: "right" });
      await page.getByRole("menuitem", { name: "删除", exact: true }).click();
      await waitForAnimationFrames(page, 6);

      await tablist.getByRole("tab", { name: "材质", exact: true }).click();
      const ocean2MatBefore = await matList.getByRole("treeitem", { name: /海洋材质 2/ }).count();
      const cleanupBtn = page.getByRole("button", { name: "清理未使用材质", exact: true });
      const cleanupEnabled = await cleanupBtn.isEnabled();
      let ocean2MatAfter = -1;
      if (cleanupEnabled) {
        await cleanupBtn.click();
        await waitForAnimationFrames(page, 4);
        ocean2MatAfter = await matList.getByRole("treeitem", { name: /海洋材质 2/ }).count();
      }
      log(`1.ocean2MatBefore=${ocean2MatBefore}, cleanupEnabled=${cleanupEnabled}, ocean2MatAfter=${ocean2MatAfter}`);
      await tablist.getByRole("tab", { name: "场景", exact: true }).click();

      // 2. Authoring cancel/undo + inspector trash button check during authoring
      await insertTwin3DPreset(page, "地表", "湖泊");
      await waitForAnimationFrames(page, 4);
      const trashCountWhileAuthoring = await panel.getByRole("button", { name: "删除节点" }).count();
      await clickCanvasPoint(page, 0.35, 0.52);
      await clickCanvasPoint(page, 0.65, 0.52);
      const ptsAfter2 = await page.locator('[data-testid="surface-authoring-overlay"] circle').count();
      await page.keyboard.press("Backspace");
      await waitForAnimationFrames(page, 2);
      const ptsAfterBackspace = await page.locator('[data-testid="surface-authoring-overlay"] circle').count();
      const canvas = page.locator("canvas").first();
      const cbox = (await canvas.boundingBox())!;
      await page.mouse.click(cbox.x + cbox.width * 0.5, cbox.y + cbox.height * 0.5, { button: "right" });
      await waitForAnimationFrames(page, 2);
      const ptsAfterRightClick = await page.locator('[data-testid="surface-authoring-overlay"] circle').count();
      log(`2.trashWhileAuth=${trashCountWhileAuthoring}, pts2=${ptsAfter2}, afterBS=${ptsAfterBackspace}, afterRC=${ptsAfterRightClick}`);

      await topCityBar.getByRole("combobox", { name: "物体中心" }).click();
      await page.keyboard.press("Escape");
      await waitForAnimationFrames(page, 2);
      const openAfter1stEsc = await topCityBar.getByRole("button", { name: "完成", exact: true }).isVisible();
      await page.keyboard.press("Escape");
      await waitForAnimationFrames(page, 4);
      const exitedEditModeOnEsc = (await page.locator('div[role="tree"][aria-label="3D模型图层"]').count()) === 0;
      const openAfter2ndEsc = await topCityBar.getByRole("button", { name: "完成", exact: true }).count();
      if (exitedEditModeOnEsc) {
        await enterTwin3DEditMode(page, "menu");
      }
      const emptyLakeInTree = await page
        .locator('div[role="tree"][aria-label="3D模型图层"]')
        .locator("button span.truncate", { hasText: /^湖泊$/ })
        .count();
      log(`2.openAfter1stEsc=${openAfter1stEsc}, openAfter2ndEsc=${openAfter2ndEsc}, exitedEditModeOnEsc=${exitedEditModeOnEsc}, emptyLakeInTree=${emptyLakeInTree}`);
      expect(trashCountWhileAuthoring, "inspector delete button must be hidden during point authoring").toBe(0);
      expect(ptsAfterBackspace, "Backspace must undo last authored point").toBeLessThan(ptsAfter2);
      expect(openAfter1stEsc, "1st Esc closes combobox without aborting authoring").toBe(true);
      expect(openAfter2ndEsc, "2nd Esc cancels authoring session").toBe(0);
      expect(exitedEditModeOnEsc, "Esc during authoring must not exit 3D edit mode").toBe(false);
      expect(emptyLakeInTree, "cancelling new 湖泊 must remove empty node from tree").toBe(0);

      // 2b. Lake re-edit offset drift test (use 泳池 to avoid empty 湖泊 left by Escape bug!)
      await insertTwin3DPreset(page, "地表", "泳池");
      await topCityBar.getByRole("spinbutton", { name: "偏移 X" }).fill("5");
      await topCityBar.getByRole("spinbutton", { name: "偏移 Z" }).fill("4");
      await clickCanvasPoint(page, 0.35, 0.5);
      await clickCanvasPoint(page, 0.65, 0.5);
      await clickCanvasPoint(page, 0.5, 0.68);
      await topCityBar.getByRole("button", { name: "完成", exact: true }).click();
      await waitForAnimationFrames(page, 6);
      await selectExactNode(page, "泳池");
      await topCityBar.getByRole("button", { name: "编辑", exact: true }).click();
      await waitForAnimationFrames(page, 3);
      const pt1Before = await page.locator('[data-testid="surface-authoring-overlay"] circle').first().getAttribute("cx");
      await topCityBar.getByRole("button", { name: "完成", exact: true }).click();
      await waitForAnimationFrames(page, 3);
      await topCityBar.getByRole("button", { name: "编辑", exact: true }).click();
      await waitForAnimationFrames(page, 3);
      const pt1After = await page.locator('[data-testid="surface-authoring-overlay"] circle').first().getAttribute("cx");
      await topCityBar.getByRole("button", { name: "取消", exact: true }).click();
      await waitForAnimationFrames(page, 3);
      const committedPoolAfterCancel = await page
        .locator('div[role="tree"][aria-label="3D模型图层"]')
        .locator("button span.truncate", { hasText: /^泳池$/ })
        .count();
      log(`2b.cxBefore=${pt1Before}, cxAfter=${pt1After}, drifted=${pt1Before !== pt1After}, committedAfterCancel=${committedPoolAfterCancel}`);
      expect(pt1After, "re-editing committed 泳池 must not drift point offsets").toBe(pt1Before);
      expect(committedPoolAfterCancel, "cancelling re-edit must keep committed 泳池").toBe(1);

      // 3. River scaling drag + narrow width clamping
      await insertTwin3DPreset(page, "地表", "河流");
      await clickCanvasPoint(page, 0.3, 0.4);
      await clickCanvasPoint(page, 0.7, 0.4);
      await topCityBar.locator('[data-river-mode="scaling"]').click();
      await waitForAnimationFrames(page, 2);
      const widthInput = topCityBar.getByRole("spinbutton", { name: "点位宽度" });
      const wBefore = await widthInput.inputValue();
      await page.mouse.move(cbox.x + cbox.width * 0.7, cbox.y + cbox.height * 0.4);
      await page.mouse.down();
      await page.mouse.move(cbox.x + cbox.width * 0.7 + 80, cbox.y + cbox.height * 0.4, { steps: 6 });
      await page.mouse.up();
      await waitForAnimationFrames(page, 3);
      const wAfterDrag = await widthInput.inputValue();
      await widthInput.fill("4");
      await topCityBar.getByRole("button", { name: "完成", exact: true }).click();
      await waitForAnimationFrames(page, 4);
      await selectExactNode(page, "河流");
      // Expand 曲线面片 section if collapsed
      const curveSec = panel.getByRole("button", { name: /^曲线面片$/ });
      if ((await curveSec.count()) > 0 && (await curveSec.getAttribute("aria-expanded")) === "false") {
        await curveSec.click();
      }
      const widthRatioInput = panel.getByRole("spinbutton", { name: "宽度比例" }).first();
      const widthRatioVal = (await widthRatioInput.count()) > 0 ? await widthRatioInput.inputValue() : "MISSING";
      const hasRotationInRiver = await panel.getByText("旋转", { exact: true }).count();
      log(`3.riverWBefore=${wBefore}, afterDrag=${wAfterDrag}, inspectorWidthRatio=${widthRatioVal}, hasRotation=${hasRotationInRiver}`);
      expect(Number(wAfterDrag), "river scaling drag must widen point width").toBeGreaterThan(Number(wBefore));
      expect(widthRatioVal, "river 曲线面片 inspector must expose 宽度比例").not.toBe("MISSING");

      // 4. Heightmap modal import (JSON heightfield + PNG heightmap) + WASM displacement + DTCD save/reload check
      await insertTwin3DPreset(page, "地表", "地形");
      await frame3DCamera(page, [0, 90, 180], [0, 10, 0]);
      await selectExactNode(page, "地形");
      await waitForAnimationFrames(page, 10);
      const beforeJsonPng = await captureCanvasPng(page);
      const terrainBar = page.locator(".terrain-brush-toolbar");

      // 4a. JSON heightfield import via 导入地形高度图 (2D array wrapped & uploaded to /api/project-assets)
      await terrainBar.getByRole("button", { name: /导入地形高度图/ }).click();
      const dialog = page.getByRole("dialog", { name: "导入地形高度图" });
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "导入", exact: true }).click();
      const emptyErrText = await dialog.getByRole("alert").textContent();
      await dialog.getByRole("spinbutton", { name: "最大高度" }).fill("140");
      const syntheticJsonGrid = Array.from({ length: 16 }, (_, r) =>
        Array.from({ length: 16 }, (_, c) => {
          const dx = (c - 7.5) / 7.5;
          const dy = (r - 7.5) / 7.5;
          return Math.max(0, Math.round((1 - Math.hypot(dx, dy)) * 100));
        }),
      );
      await page.locator('input[type="file"][aria-label="上传地形高度图"]').setInputFiles({
        name: "peak-test.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(syntheticJsonGrid), "utf8"),
      });
      await dialog.getByRole("button", { name: "导入", exact: true }).click();
      await waitForAnimationFrames(page, 25);
      const afterJsonPng = await captureCanvasPng(page);
      const jsonHeightfieldDiffRatio = computePngDiffRatio(beforeJsonPng, afterJsonPng);
      const terrainSec = panel.getByRole("button", { name: /^地形$/ });
      if ((await terrainSec.count()) > 0 && (await terrainSec.getAttribute("aria-expanded")) === "false") {
        await terrainSec.click();
      }
      const jsonPathAfterJsonImport = await panel.getByRole("textbox", { name: "高度Json路径" }).first().inputValue();
      expect(jsonPathAfterJsonImport, "JSON heightfield upload must persist to /api/project-assets").toContain("/api/project-assets/");
      expect(jsonHeightfieldDiffRatio, "JSON heightfield must visibly displace WASM terrain mesh").toBeGreaterThan(0.01);
      log(`4a.jsonPath=${jsonPathAfterJsonImport}, jsonDiff=${jsonHeightfieldDiffRatio.toFixed(4)}`);

      // 4b. PNG heightmap import clears stale JSON path & displaces WASM terrain
      const beforeHeightmapPng = await captureCanvasPng(page);
      await terrainBar.getByRole("button", { name: /导入地形高度图/ }).click();
      await expect(dialog).toBeVisible();
      await dialog.getByRole("spinbutton", { name: "最大高度" }).fill("160");
      await page.locator('input[type="file"][aria-label="上传地形高度图"]').setInputFiles({
        name: "peak-test.png",
        mimeType: "image/png",
        buffer: makeSyntheticHeightmapPng(),
      });
      await dialog.getByRole("button", { name: "导入", exact: true }).click();
      await waitForAnimationFrames(page, 20);
      const afterHeightmapPng = await captureCanvasPng(page);
      const heightmapDiffRatio = computePngDiffRatio(beforeHeightmapPng, afterHeightmapPng);
      const dialogClosed = (await dialog.count()) === 0;
      const maxHInInspector = await panel.getByRole("spinbutton", { name: "最大高度" }).first().inputValue();
      const jsonPathInInspector = await panel.getByRole("textbox", { name: "高度Json路径" }).first().inputValue();
      expect(jsonPathInInspector, "PNG heightmap import must clear stale terrain-json-path").toBe("");
      expect(dialogClosed, "heightmap import dialog must close after import").toBe(true);
      expect(maxHInInspector, "PNG import must update 最大高度 in inspector").toBe("160");
      expect(heightmapDiffRatio, "PNG heightmap must visibly displace WASM terrain mesh").toBeGreaterThan(0.01);
      log(`4.emptyErr=${emptyErrText}, closed=${dialogClosed}, maxH=${maxHInInspector}, jsonPath=${jsonPathInInspector}, diff=${heightmapDiffRatio.toFixed(4)}`);

      // 4c. Terrain sculpt raise & 下凹雕刻 (respect default brushActive=true matching live v4.7.14)
      const raiseBtn = terrainBar.getByRole("button", { name: /地形雕塑/ });
      if ((await raiseBtn.getAttribute("aria-pressed")) !== "true") {
        await raiseBtn.click();
      }
      const beforeSculptPng = await captureCanvasPng(page);
      await page.mouse.move(cbox.x + cbox.width * 0.48, cbox.y + cbox.height * 0.55);
      await page.mouse.down();
      await page.mouse.move(cbox.x + cbox.width * 0.54, cbox.y + cbox.height * 0.55, { steps: 5 });
      await page.mouse.up();
      await waitForAnimationFrames(page, 12);
      const afterRaisePng = await captureCanvasPng(page);
      await terrainBar.getByRole("button", { name: /下凹雕刻/ }).click();
      await page.mouse.move(cbox.x + cbox.width * 0.48, cbox.y + cbox.height * 0.55);
      await page.mouse.down();
      await page.mouse.move(cbox.x + cbox.width * 0.54, cbox.y + cbox.height * 0.55, { steps: 5 });
      await page.mouse.up();
      await waitForAnimationFrames(page, 12);
      const afterLowerPng = await captureCanvasPng(page);
      const raiseDiff = computePngDiffRatio(beforeSculptPng, afterRaisePng);
      const lowerDiff = computePngDiffRatio(afterRaisePng, afterLowerPng);
      expect(raiseDiff, "terrain raise sculpt must mutate canvas").toBeGreaterThan(0.001);
      expect(lowerDiff, "terrain lower sculpt must mutate canvas").toBeGreaterThan(0.001);
      log(`4c.raiseDiff=${raiseDiff.toFixed(4)}, lowerDiff=${lowerDiff.toFixed(4)}`);

      // 5. Material brush post-capture toolbars & painting + last-layer lock
      await insertTwin3DPreset(page, "地表", "材质笔刷");
      await selectExactNode(page, "材质笔刷");
      await topCityBar.getByRole("button", { name: /截取地形/ }).click();
      await waitForAnimationFrames(page, 4);
      const rootHasMove = await topCityBar.getByRole("button", { name: "移动", exact: true }).isVisible();
      const rootHasPaint = await topCityBar.getByRole("button", { name: "绘制", exact: true }).isVisible();
      await tablist.getByRole("tab", { name: "材质", exact: true }).click();
      await matList.getByRole("treeitem", { name: /水体材质/ }).first().click();
      await waitForAnimationFrames(page, 3);
      const waterMatHasSmear = await topCityBar.getByRole("button", { name: "涂抹", exact: true }).isVisible();
      await topCityBar.getByRole("button", { name: "涂抹", exact: true }).click();
      await page.mouse.move(cbox.x + cbox.width * 0.4, cbox.y + cbox.height * 0.55);
      await page.mouse.down();
      await page.mouse.move(cbox.x + cbox.width * 0.6, cbox.y + cbox.height * 0.55, { steps: 5 });
      await page.mouse.up();
      await waitForAnimationFrames(page, 6);
      const clearVisibleAfterWaterPaint = await topCityBar.getByRole("button", { name: "清空", exact: true }).isVisible();
      log(`5.rootMove=${rootHasMove}, rootPaint=${rootHasPaint}, waterSmear=${waterMatHasSmear}, clearAfterPaint=${clearVisibleAfterWaterPaint}`);

      await tablist.getByRole("tab", { name: "场景", exact: true }).click();
      const nonWaterProxyRow = await selectExactNode(page, "非水体材质");
      await nonWaterProxyRow.click({ button: "right" });
      await page.getByRole("menuitem", { name: "添加材质层", exact: true }).click();
      await waitForAnimationFrames(page, 4);
      const newLayerRow = await selectExactNode(page, "材质层");
      await newLayerRow.click({ button: "right" });
      const layer2DelCount = await page.getByRole("menuitem", { name: "删除", exact: true }).count();
      if (layer2DelCount > 0) {
        await page.getByRole("menuitem", { name: "删除", exact: true }).click();
        await waitForAnimationFrames(page, 4);
      } else {
        await page.keyboard.press("Escape");
      }
      const landRow = await selectExactNode(page, "土地");
      await landRow.click({ button: "right" });
      await page.getByRole("menuitem", { name: "删除", exact: true }).click();
      await waitForAnimationFrames(page, 4);
      const terrainGrassRow = await selectExactNode(page, "草地", false);
      await terrainGrassRow.click({ button: "right" });
      const lastTerrainGrassDel = await page.getByRole("menuitem", { name: "删除", exact: true }).count();
      await page.keyboard.press("Escape");
      log(`5.brushLayer2Del=${layer2DelCount}, lastTerrainGrassDel=${lastTerrainGrassDel}`);
      expect(rootHasMove && rootHasPaint && waterMatHasSmear && clearVisibleAfterWaterPaint, "material brush post-capture toolbars must appear").toBe(true);
      expect(layer2DelCount, "extra material brush layer must be deletable").toBe(1);
      expect(lastTerrainGrassDel, "last remaining terrain material layer must not be deletable").toBe(0);

      // 6. Save & reload to verify heightmap persistence!
      await saveProjectViaMenu(page);
      await waitForAnimationFrames(page, 6);
      await page.reload();
      await page.waitForSelector("canvas", { timeout: 20_000 });
      await enterTwin3DEditMode(page, "menu");
      await selectExactNode(page, "地形");
      const terrainSec2 = panel.getByRole("button", { name: /^地形$/ });
      if ((await terrainSec2.count()) > 0 && (await terrainSec2.getAttribute("aria-expanded")) === "false") {
        await terrainSec2.click();
      }
      const reloadedMaxH = await panel.getByRole("spinbutton", { name: "最大高度" }).first().inputValue();
      const reloadedJsonPath = await panel.getByRole("textbox", { name: "高度Json路径" }).first().inputValue();
      const reloadedHeightmapVal = await panel.getByRole("textbox", { name: "地形高度图" }).first().inputValue();
      log(`6.reloadedMaxH=${reloadedMaxH}, jsonPath=${reloadedJsonPath}, heightmapPrefix=${reloadedHeightmapVal.slice(0, 28)}`);
      expect(reloadedMaxH, "最大高度 must persist across save/reload").toBe("160");
      expect(reloadedJsonPath, "cleared terrain-json-path must stay cleared after save/reload").toBe("");
      expect(reloadedHeightmapVal, "PNG heightmap data URL must persist across save/reload").toMatch(/^data:image\/png;base64,/);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
