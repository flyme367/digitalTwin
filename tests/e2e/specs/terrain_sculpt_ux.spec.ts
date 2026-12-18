import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  INSPECTOR_FIELD_ROW_SELECTOR,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  computePngDiffRatio,
  create3DProject,
  enterTwin3DEditMode,
  expandInspectorSection,
  frame3DCamera,
  getRightPanel,
  insertTwin3DPreset,
  saveProjectViaMenu,
  selectTwin3DCategory,
  waitForAnimationFrames,
} from "../support/twin3dOracles";

const createdIds: string[] = [];

async function expandAll3DTree(page: Page) {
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

async function selectExactNode(page: Page, exactText: string) {
  const tree = await expandAll3DTree(page);
  const node = tree
    .locator('[role="treeitem"]')
    .filter({
      has: page.locator("button span.truncate", {
        hasText: new RegExp(`^${exactText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
      }),
    })
    .last();
  await node.scrollIntoViewIfNeeded();
  await expect(node).toBeVisible({ timeout: 6000 });
  const selectBtn = node
    .locator(
      'button:not([aria-label^="展开"]):not([aria-label^="收起"]):not([aria-label^="隐藏"]):not([aria-label^="显示"]):not([aria-label^="锁定"]):not([aria-label^="解锁"]):not([aria-label^="删除"])',
    )
    .first();
  await selectBtn.evaluate((el: HTMLElement) => el.click());
  await waitForAnimationFrames(page, 2);
  return node;
}

test.describe("Terrain Sculpt UX, Surface Raycasting, Shortcuts & Quick Tools", () => {
  test.afterAll(async ({ request }) => {
    await cleanupProjects(request, createdIds);
  });

  test("verifies true 3D surface raycast, quick mountain/reset presets, smooth/flatten/hole tools, and brush shortcuts", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    page.setDefaultNavigationTimeout(30_000);
    page.setDefaultTimeout(10_000);
    const errorGate = attachErrorGate(page);
    try {
      const { id: projectId } = await create3DProject(page, request, "blank-3d", "terrain-ux-boost", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await insertTwin3DPreset(page, "地表", "地形");
      await frame3DCamera(page, [0, 125, 260], [0, 18, 0]);
      await selectExactNode(page, "地形");
      await waitForAnimationFrames(page, 12);

      const terrainBar = page.locator(".terrain-brush-toolbar");
      await expect(terrainBar).toBeVisible();
      await expect(page.getByTestId("terrain-brush-shortcuts-hint")).toBeVisible();

      const canvas = page.locator("canvas").first();
      const cbox = (await canvas.boundingBox())!;

      // 1. One-click mountain preset mutates flat terrain into sculpted alpine relief, and clicking again cycles seed
      const flatPng = await captureCanvasPng(page);
      await terrainBar.locator('[data-terrain-action="generate-mountain"]').click();
      await waitForAnimationFrames(page, 24);
      const mountainPng = await captureCanvasPng(page);
      const mountainDiff = computePngDiffRatio(flatPng, mountainPng);
      expect(mountainDiff, "一键生成山脉 must visibly synthesize alpine relief").toBeGreaterThan(0.015);

      await terrainBar.locator('[data-terrain-action="generate-mountain"]').click();
      await waitForAnimationFrames(page, 24);
      const mountainSeed2Png = await captureCanvasPng(page);
      expect(
        computePngDiffRatio(mountainPng, mountainSeed2Png),
        "clicking 生成山脉 again must cycle deterministic mountain seed",
      ).toBeGreaterThan(0.01);

      // 2. True 3D terrain surface raycast hits raised mountain slope (Y > 2.0m, NOT y = 0)
      let maxSampledY = -Infinity;
      let peakHoverPt = { x: cbox.x + cbox.width * 0.5, y: cbox.y + cbox.height * 0.5 };
      for (const fx of [0.25, 0.35, 0.5, 0.65, 0.75]) {
        for (const fy of [0.35, 0.45, 0.55]) {
          const px = cbox.x + cbox.width * fx;
          const py = cbox.y + cbox.height * fy;
          await page.mouse.move(px, py);
          await waitForAnimationFrames(page, 2);
          const badge = page.getByTestId("terrain-brush-cursor-badge");
          if ((await badge.count()) > 0) {
            const txt = (await badge.textContent()) ?? "";
            const m = txt.match(/Y\s*(-?\d+(?:\.\d+)?)m/);
            if (m && Number(m[1]) > maxSampledY) {
              maxSampledY = Number(m[1]);
              peakHoverPt = { x: px, y: py };
            }
          }
        }
      }
      expect(
        maxSampledY,
        `true 3D terrain raycast must hit raised mountain slopes (got max Y=${maxSampledY})`,
      ).toBeGreaterThan(2.0);

      // 2b. Holding Shift while hovering switches live cursor badge to 平滑 (Shift) & Shift+drag smooths peak
      await page.mouse.move(peakHoverPt.x, peakHoverPt.y);
      await page.keyboard.down("Shift");
      await waitForAnimationFrames(page, 2);
      await expect(page.getByTestId("terrain-brush-cursor-badge")).toContainText("平滑 (Shift)");
      const beforeShiftSmoothPng = await captureCanvasPng(page);
      await page.mouse.down();
      await page.mouse.move(peakHoverPt.x + 40, peakHoverPt.y + 10, { steps: 5 });
      await page.mouse.up();
      await page.keyboard.up("Shift");
      // Verify zero-flicker in-place update: immediate post-stroke frame must already be
      // full-resolution (no full-scene despawn or 16x16 coarse preview pop vs settled frame).
      await waitForAnimationFrames(page, 2);
      const earlyPostStrokePng = await captureCanvasPng(page);
      await waitForAnimationFrames(page, 16);
      const afterShiftSmoothPng = await captureCanvasPng(page);
      expect(
        computePngDiffRatio(earlyPostStrokePng, afterShiftSmoothPng),
        "Sculpt commit must update in-place on the same frame with zero 16x16 preview flash",
      ).toBeLessThan(0.005);
      expect(
        computePngDiffRatio(beforeShiftSmoothPng, afterShiftSmoothPng),
        "Shift + drag must smooth raised mountain relief",
      ).toBeGreaterThan(0.001);

      // 3. Keyboard shortcuts: [ / ], Shift+[ / ], Shift+Wheel, 1-5, B toggle, Alt+drag orbit
      const sizeInput = page.locator("#terrain-brush-size");
      const strengthInput = page.locator("#terrain-brush-strength");
      const sizeBefore = Number(await sizeInput.inputValue());
      const strengthBefore = Number(await strengthInput.inputValue());
      await page.keyboard.press("BracketRight");
      await waitForAnimationFrames(page, 2);
      const sizeAfterGrow = Number(await sizeInput.inputValue());
      expect(sizeAfterGrow).toBeGreaterThan(sizeBefore);

      await page.keyboard.press("BracketLeft");
      await waitForAnimationFrames(page, 2);
      const sizeAfterShrink = Number(await sizeInput.inputValue());
      expect(sizeAfterShrink).toBe(sizeBefore);

      await page.keyboard.press("Shift+BracketRight");
      await waitForAnimationFrames(page, 2);
      expect(Number(await strengthInput.inputValue())).toBeGreaterThan(strengthBefore);

      // Shift + wheel adjusts brush size without zooming camera
      await page.mouse.move(cbox.x + cbox.width * 0.5, cbox.y + cbox.height * 0.5);
      await page.keyboard.down("Shift");
      await page.mouse.wheel(0, -120);
      await page.keyboard.up("Shift");
      await waitForAnimationFrames(page, 2);
      expect(Number(await sizeInput.inputValue())).toBeGreaterThan(sizeBefore);

      // Alt + Left-drag orbits 3D camera cleanly while brush remains active
      const beforeAltOrbitPng = await captureCanvasPng(page);
      await page.keyboard.down("Alt");
      await page.mouse.move(cbox.x + cbox.width * 0.45, cbox.y + cbox.height * 0.5);
      await page.mouse.down();
      await page.mouse.move(cbox.x + cbox.width * 0.62, cbox.y + cbox.height * 0.45, { steps: 6 });
      await page.mouse.up();
      await page.keyboard.up("Alt");
      await waitForAnimationFrames(page, 8);
      const afterAltOrbitPng = await captureCanvasPng(page);
      expect(
        computePngDiffRatio(beforeAltOrbitPng, afterAltOrbitPng),
        "Alt + Left-drag must orbit camera while terrain brush is active",
      ).toBeGreaterThan(0.02);
      await frame3DCamera(page, [0, 125, 260], [0, 18, 0]);
      await selectExactNode(page, "地形");
      await waitForAnimationFrames(page, 8);

      // 1-5 switches brush modes & B pauses/resumes brush
      await page.keyboard.press("Digit3");
      await waitForAnimationFrames(page, 2);
      await expect(terrainBar.locator('[data-sculpt-mode="smooth"]')).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.keyboard.press("Digit4");
      await waitForAnimationFrames(page, 2);
      await expect(terrainBar.locator('[data-sculpt-mode="flatten"]')).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.keyboard.press("Digit5");
      await waitForAnimationFrames(page, 2);
      await expect(terrainBar.locator('[data-sculpt-mode="hole"]')).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await page.keyboard.press("KeyB");
      await waitForAnimationFrames(page, 2);
      await expect(page.getByTestId("terrain-brush-shortcuts-hint")).toHaveCount(0);
      await page.keyboard.press("KeyB");
      await waitForAnimationFrames(page, 2);
      await expect(page.getByTestId("terrain-brush-shortcuts-hint")).toBeVisible();

      // 4. True mesh hole carving & Ctrl+Hole restore
      const beforeHolePng = await captureCanvasPng(page);
      await page.mouse.move(cbox.x + cbox.width * 0.42, cbox.y + cbox.height * 0.55);
      await page.mouse.down();
      await page.mouse.move(cbox.x + cbox.width * 0.58, cbox.y + cbox.height * 0.55, { steps: 6 });
      await page.mouse.up();
      await waitForAnimationFrames(page, 18);
      const afterHolePng = await captureCanvasPng(page);
      expect(
        computePngDiffRatio(beforeHolePng, afterHolePng),
        "Hole tool must carve visible opening in terrain mesh",
      ).toBeGreaterThan(0.002);

      // Ctrl + drag restores carved hole
      await page.keyboard.down("Control");
      await page.mouse.move(cbox.x + cbox.width * 0.42, cbox.y + cbox.height * 0.55);
      await page.mouse.down();
      await page.mouse.move(cbox.x + cbox.width * 0.58, cbox.y + cbox.height * 0.55, { steps: 6 });
      await page.mouse.up();
      await page.keyboard.up("Control");
      await waitForAnimationFrames(page, 18);
      const afterRestorePng = await captureCanvasPng(page);
      expect(
        computePngDiffRatio(afterHolePng, afterRestorePng),
        "Ctrl + Hole must restore carved terrain triangles",
      ).toBeGreaterThan(0.002);

      // 5. Smooth & Flatten strokes mutate terrain relief visibly
      await terrainBar.locator('[data-sculpt-mode="flatten"]').click();
      await waitForAnimationFrames(page, 2);
      const beforeFlattenPng = await captureCanvasPng(page);
      await page.mouse.move(cbox.x + cbox.width * 0.35, cbox.y + cbox.height * 0.48);
      await page.mouse.down();
      await page.mouse.move(cbox.x + cbox.width * 0.65, cbox.y + cbox.height * 0.48, { steps: 6 });
      await page.mouse.up();
      await waitForAnimationFrames(page, 18);
      const afterFlattenPng = await captureCanvasPng(page);
      expect(
        computePngDiffRatio(beforeFlattenPng, afterFlattenPng),
        "Flatten brush must visibly level terrain",
      ).toBeGreaterThan(0.001);

      // 6. One-click Reset Flat + brush tool tweaks + SINGLE Undo must restore terrain immediately
      //    (confirming ephemeral brush UI shortcuts do not pollute Undo history)
      await terrainBar.locator('[data-terrain-action="reset-flat"]').click();
      await waitForAnimationFrames(page, 20);
      const afterResetPng = await captureCanvasPng(page);
      expect(
        computePngDiffRatio(afterFlattenPng, afterResetPng),
        "重置平地 must visibly flatten alpine relief back to y=0",
      ).toBeGreaterThan(0.015);

      await page.keyboard.press("BracketRight");
      await page.keyboard.press("BracketRight");
      await page.keyboard.press("Digit3");
      await waitForAnimationFrames(page, 2);

      const undoMod = process.platform === "darwin" ? "Meta" : "Control";
      await page.keyboard.press(`${undoMod}+KeyZ`);
      await waitForAnimationFrames(page, 20);
      const afterUndoPng = await captureCanvasPng(page);
      expect(
        computePngDiffRatio(afterResetPng, afterUndoPng),
        "Single Undo after 重置平地 + brush size/mode shortcuts must immediately restore terrain relief",
      ).toBeGreaterThan(0.015);

      // 7. Carve a visible hole, save project, reload page, and confirm alpine relief + seed + hole persist
      await page.keyboard.press("Digit5");
      await waitForAnimationFrames(page, 2);
      await page.mouse.move(cbox.x + cbox.width * 0.45, cbox.y + cbox.height * 0.56);
      await page.mouse.down();
      await page.mouse.move(cbox.x + cbox.width * 0.56, cbox.y + cbox.height * 0.56, { steps: 6 });
      await page.mouse.up();
      await waitForAnimationFrames(page, 24);
      // Move pointer off-canvas so HTML brush preview ring doesn't differ between captures
      await page.mouse.move(10, 10);
      await waitForAnimationFrames(page, 4);
      const beforeSavePng = await captureCanvasPng(page);

      await saveProjectViaMenu(page);
      await waitForAnimationFrames(page, 8);

      // Verify persisted DTPC FlatBuffers binary contains terrainMode, terrainSeed, and sculptStamps
      const savedRes = await request.get(`/api/projects/${projectId}`);
      expect(savedRes.ok(), "GET saved project DTPC must succeed").toBe(true);
      const savedBuf = await savedRes.body();
      expect(savedBuf.includes(Buffer.from("terrainSeed")), "DTPC must persist terrainSeed").toBe(true);
      expect(savedBuf.includes(Buffer.from("sculptStamps")), "DTPC must persist sculptStamps").toBe(true);
      expect(savedBuf.includes(Buffer.from("alpine")), "DTPC must persist alpine terrainMode").toBe(true);

      await page.reload();
      await page.waitForSelector("canvas", { timeout: 25_000 });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [0, 125, 260], [0, 18, 0]);
      await selectExactNode(page, "地形");
      await waitForAnimationFrames(page, 24);
      await page.mouse.move(10, 10);
      await waitForAnimationFrames(page, 4);
      const reloadedPng = await captureCanvasPng(page);

      let reloadedMaxY = -Infinity;
      for (const fx of [0.25, 0.35, 0.5, 0.65, 0.75]) {
        for (const fy of [0.35, 0.45, 0.55]) {
          await page.mouse.move(cbox.x + cbox.width * fx, cbox.y + cbox.height * fy);
          await waitForAnimationFrames(page, 2);
          const badge = page.getByTestId("terrain-brush-cursor-badge");
          if ((await badge.count()) > 0) {
            const txt = (await badge.textContent()) ?? "";
            const m = txt.match(/Y\s*(-?\d+(?:\.\d+)?)m/);
            if (m && Number(m[1]) > reloadedMaxY) {
              reloadedMaxY = Number(m[1]);
            }
          }
        }
      }
      expect(
        reloadedMaxY,
        `reloaded scene must preserve alpine relief & collider height (got max Y=${reloadedMaxY})`,
      ).toBeGreaterThan(2.0);
      expect(
        computePngDiffRatio(flatPng, reloadedPng),
        "reloaded terrain must remain visibly sculpted (not reset to flat)",
      ).toBeGreaterThan(0.015);
      expect(
        computePngDiffRatio(beforeSavePng, reloadedPng),
        "reloaded terrain must visually match pre-save sculpted state",
      ).toBeLessThan(0.04);

      // Confirm carved hole survived DTPC reload by restoring it via Ctrl+Hole on the reloaded page
      await page.keyboard.press("Digit5");
      await waitForAnimationFrames(page, 2);
      await page.keyboard.down("Control");
      await page.mouse.move(cbox.x + cbox.width * 0.45, cbox.y + cbox.height * 0.56);
      await page.mouse.down();
      await page.mouse.move(cbox.x + cbox.width * 0.56, cbox.y + cbox.height * 0.56, { steps: 6 });
      await page.mouse.up();
      await page.keyboard.up("Control");
      await waitForAnimationFrames(page, 24);
      await page.mouse.move(10, 10);
      await waitForAnimationFrames(page, 4);
      const afterReloadRestorePng = await captureCanvasPng(page);
      expect(
        computePngDiffRatio(reloadedPng, afterReloadRestorePng),
        "Ctrl+Hole on reloaded scene must restore the hole persisted across DTPC save/reload",
      ).toBeGreaterThan(0.002);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("verifies WebGL2 fallback (?renderer=webgl2) terrain mountain synthesis, 3D raycast, and hole carve/restore", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    page.setDefaultNavigationTimeout(30_000);
    page.setDefaultTimeout(12_000);
    const errorGate = attachErrorGate(page);
    try {
      const { id } = await create3DProject(page, request, "blank-3d", "terrain-ux-webgl2", {
        trackIds: createdIds,
      });
      await page.goto(`/editor/${id}?renderer=webgl2`, { waitUntil: "domcontentloaded" });
      const canvas = page.locator("canvas").first();
      await expect(canvas).toHaveAttribute("data-engine", "webgl2", { timeout: 25_000 });
      await enterTwin3DEditMode(page, "menu");
      await insertTwin3DPreset(page, "地表", "地形");
      await frame3DCamera(page, [0, 125, 260], [0, 18, 0]);
      await selectExactNode(page, "地形");
      await waitForAnimationFrames(page, 14);

      const terrainBar = page.locator(".terrain-brush-toolbar");
      await expect(terrainBar).toBeVisible();
      const cbox = (await canvas.boundingBox())!;

      const flatPng = await captureCanvasPng(page);
      await terrainBar.locator('[data-terrain-action="generate-mountain"]').click();
      await waitForAnimationFrames(page, 24);
      const mountainPng = await captureCanvasPng(page);
      expect(
        computePngDiffRatio(flatPng, mountainPng),
        "WebGL2: 一键生成山脉 must render alpine relief",
      ).toBeGreaterThan(0.015);

      let maxY = -Infinity;
      for (const fx of [0.3, 0.5, 0.7]) {
        for (const fy of [0.38, 0.5]) {
          await page.mouse.move(cbox.x + cbox.width * fx, cbox.y + cbox.height * fy);
          await waitForAnimationFrames(page, 2);
          const badge = page.getByTestId("terrain-brush-cursor-badge");
          if ((await badge.count()) > 0) {
            const txt = (await badge.textContent()) ?? "";
            const m = txt.match(/Y\s*(-?\d+(?:\.\d+)?)m/);
            if (m && Number(m[1]) > maxY) maxY = Number(m[1]);
          }
        }
      }
      expect(maxY, `WebGL2: 3D terrain raycast must hit raised mountain (got ${maxY})`).toBeGreaterThan(2.0);

      // Carve hole & restore on WebGL2
      await page.keyboard.press("Digit5");
      await waitForAnimationFrames(page, 2);
      const beforeHolePng = await captureCanvasPng(page);
      await page.mouse.move(cbox.x + cbox.width * 0.42, cbox.y + cbox.height * 0.55);
      await page.mouse.down();
      await page.mouse.move(cbox.x + cbox.width * 0.58, cbox.y + cbox.height * 0.55, { steps: 6 });
      await page.mouse.up();
      await waitForAnimationFrames(page, 20);
      const afterHolePng = await captureCanvasPng(page);
      expect(
        computePngDiffRatio(beforeHolePng, afterHolePng),
        "WebGL2: Hole tool must carve visible opening",
      ).toBeGreaterThan(0.002);

      await page.keyboard.down("Control");
      await page.mouse.move(cbox.x + cbox.width * 0.42, cbox.y + cbox.height * 0.55);
      await page.mouse.down();
      await page.mouse.move(cbox.x + cbox.width * 0.58, cbox.y + cbox.height * 0.55, { steps: 6 });
      await page.mouse.up();
      await page.keyboard.up("Control");
      await waitForAnimationFrames(page, 20);
      const afterRestorePng = await captureCanvasPng(page);
      expect(
        computePngDiffRatio(afterHolePng, afterRestorePng),
        "WebGL2: Ctrl + Hole must restore triangles",
      ).toBeGreaterThan(0.002);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("drag-to-canvas opens config modal only for 地形 (preserving drop coords & custom params) and routes water presets directly", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    page.setDefaultNavigationTimeout(30_000);
    page.setDefaultTimeout(10_000);
    const errorGate = attachErrorGate(page);

    async function dragSurfacePresetToCanvas(
      presetName: string,
      relPos = { fx: 0.55, fy: 0.52 },
    ) {
      const popup = await selectTwin3DCategory(page, "地表");
      const escaped = presetName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const cardBtn = popup
        .locator("button.mold")
        .filter({ has: page.locator("span", { hasText: new RegExp(`^${escaped}$`) }) })
        .first();
      if ((await cardBtn.count()) === 0) {
        const subButtons = popup.locator('nav[aria-label="3D二级分类"] button');
        const subCount = await subButtons.count();
        for (let i = 0; i < subCount; i += 1) {
          await subButtons.nth(i).click();
          if ((await cardBtn.count()) > 0) break;
        }
      }
      await expect(cardBtn).toBeVisible();
      const canvas = page.locator("canvas").first();
      const cbox = (await canvas.boundingBox())!;
      await cardBtn.dragTo(canvas, {
        targetPosition: {
          x: Math.round(cbox.width * relPos.fx),
          y: Math.round(cbox.height * relPos.fy),
        },
      });
      await waitForAnimationFrames(page, 4);
    }

    async function readLabeledInputValue(scope: Locator, labelText: string): Promise<string> {
      const labelPattern = new RegExp(`^${labelText}`);
      const control = scope
        .getByRole("spinbutton", { name: new RegExp(`^${labelText}$`) })
        .or(scope.getByRole("textbox", { name: new RegExp(`^${labelText}$`) }))
        .or(
          scope
            .locator('input[type="number"], input[type="text"], input:not([type])')
            .and(scope.getByLabel(new RegExp(`^${labelText}$`))),
        )
        .or(
          scope
            .locator(INSPECTOR_FIELD_ROW_SELECTOR)
            .filter({ hasText: labelPattern })
            .locator('input[type="number"], input[type="text"], input:not([type])'),
        )
        .first();
      await control.scrollIntoViewIfNeeded();
      await expect(control).toBeVisible();
      return control.inputValue();
    }

    try {
      await create3DProject(page, request, "blank-3d", "surface-drag-modal-sync", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [0, 80, 140], [0, 0, 0]);
      const tree = page.locator('div[role="tree"][aria-label="3D模型图层"]');
      const panel = getRightPanel(page);

      // 1. Dragging `地形` onto the 3D canvas opens the creation config modal with 1000/1000/100 defaults.
      await dragSurfacePresetToCanvas("地形", { fx: 0.84, fy: 0.56 });
      const terrainDialog = page
        .getByRole("dialog")
        .filter({ has: page.getByRole("heading", { name: /^地形$/ }) })
        .last();
      await expect(terrainDialog).toBeVisible();
      await expect(terrainDialog.getByLabel("地形宽度")).toHaveValue("1000");
      await expect(terrainDialog.getByLabel("地形高度")).toHaveValue("1000");
      await expect(terrainDialog.getByLabel("地形分段数")).toHaveValue("100");

      // Closing via `×` cancels cleanly with zero `地形` nodes created.
      await page.keyboard.press("Escape");
      await expect(terrainDialog).toBeHidden();
      await expect(tree.getByRole("treeitem", { name: /^地形$/ })).toHaveCount(0);

      // 2. Drag `地形` again after the 320ms duplicate-add debounce, enter 500 / 600 / 64 and confirm.
      await page.waitForTimeout(400);
      await dragSurfacePresetToCanvas("地形", { fx: 0.86, fy: 0.62 });
      await expect(terrainDialog).toBeVisible();
      await terrainDialog.getByLabel("地形宽度").fill("500");
      await terrainDialog.getByLabel("地形高度").fill("600");
      await terrainDialog.getByLabel("地形分段数").fill("64");
      await terrainDialog.getByRole("button", { name: "确定", exact: true }).click();
      await expect(terrainDialog).toBeHidden();

      await selectExactNode(page, "地形");
      const terrainSection = await expandInspectorSection(panel, /^地形$/);
      expect(await readLabeledInputValue(terrainSection, "宽度")).toBe("500");
      expect(await readLabeledInputValue(terrainSection, "高度")).toBe("600");
      expect(await readLabeledInputValue(terrainSection, "分段数")).toBe("64");
      const transformSection = await expandInspectorSection(panel, /^变换$/);
      const posRow = transformSection
        .locator(INSPECTOR_FIELD_ROW_SELECTOR)
        .filter({ hasText: /^位置/ })
        .first();
      const posInputs = posRow.locator('input[type="number"], input[type="text"], input:not([type])');
      await expect(posInputs).toHaveCount(3);
      const droppedX = Number(await posInputs.nth(0).inputValue());
      const droppedY = Number(await posInputs.nth(1).inputValue());
      const droppedZ = Number(await posInputs.nth(2).inputValue());
      expect(droppedY, "Dropped terrain must rest flush on y = 0").toBe(0);
      expect(
        Math.hypot(droppedX, droppedZ),
        "Dropped off-center terrain must preserve drop XZ coordinates",
      ).toBeGreaterThan(0.5);

      // 3. Dragging `湖泊` onto canvas must NOT open any modal and must start point-authoring mode cleanly.
      await dragSurfacePresetToCanvas("湖泊", { fx: 0.85, fy: 0.52 });
      await expect(page.getByRole("dialog")).toHaveCount(0);
      const authoringBar = page
        .locator("div")
        .filter({ has: page.getByRole("button", { name: "完成", exact: true }) })
        .filter({ has: page.getByRole("button", { name: "取消", exact: true }) })
        .filter({ hasText: "物体中心" })
        .last();
      await expect(authoringBar).toBeVisible();
      await authoringBar.getByRole("button", { name: "取消", exact: true }).click();
      await expect(authoringBar).toBeHidden();
      await expect(tree.getByRole("treeitem", { name: /^湖泊$/ })).toHaveCount(0);

      // 4. Dragging `海洋` and `浅水模拟` creates them directly with NO modal, with area fields in inspector.
      await dragSurfacePresetToCanvas("海洋", { fx: 0.85, fy: 0.65 });
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await selectExactNode(page, "海洋");
      const waterSection = await expandInspectorSection(panel, /^水$/);
      await expect(waterSection.getByText("尺寸", { exact: true })).toBeVisible();
      expect(await readLabeledInputValue(waterSection, "分段数")).toBe("100");

      await dragSurfacePresetToCanvas("浅水模拟", { fx: 0.85, fy: 0.58 });
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await selectExactNode(page, "浅水模拟");
      const simSection = await expandInspectorSection(panel, /^模拟$/);
      expect(await readLabeledInputValue(simSection, "模拟区域宽度")).toBe("64");
      expect(await readLabeledInputValue(simSection, "模拟区域长度")).toBe("64");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
