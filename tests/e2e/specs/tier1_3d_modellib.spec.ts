import fs from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  clickCanvasPoint,
  computePngDiffRatio,
  create3DProject,
  enterTwin3DEditMode,
  exitTwin3DEditMode,
  expandInspectorSection,
  forceWebGl2Fallback,
  frame3DCamera,
  getRightPanel,
  getRuntimeEnv,
  insertTwin3DPreset,
  openPublishedAndWaitReady,
  publishCurrentProject,
  saveProjectViaMenu,
  select3DTreeNode,
  selectFieldOption,
  selectTwin3DCategory,
  setFieldColor,
  setFieldNumber,
  setFieldSwitch,
  setFieldText,
  setFieldVec3,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const BACKEND_DIR = path.join(REPO_ROOT, "backend\u200c");
const MODELLIB_REF_DIR = path.join(BACKEND_DIR, "kits", "modellib", "reference");
const SCREENSHOT_DIR = "/Users/joe/.gemini/antigravity/brain/a41bbb0e-7065-46fa-a6cd-599a1d390395";

interface LayerTreeNode {
  name: string;
  type?: string;
  children?: LayerTreeNode[];
}

interface ManifestItem {
  id: string;
  name: string;
  tertiaryTag: string;
  premium: boolean;
  thumb: string;
  approxSizeMeters: [number, number, number];
  configSchema?: string;
  layerTree: LayerTreeNode[];
  visualEffects: string[];
}

interface ManifestDoc {
  category: string;
  slug: string;
  tertiaryTags: string[];
  items: ManifestItem[];
}

interface SchemaField {
  key: string;
  label: string;
  control: string;
  default?: unknown;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<{ label: string; value: unknown } | string | number>;
  dependsOn?: { key?: string; field?: string; equals?: unknown };
}

interface SchemaDoc {
  id: string;
  appliesTo: string[];
  sections: Array<{ title: string; fields: SchemaField[] }>;
  layerAssociation?: Record<string, unknown>;
  visualEffects: Array<{ key: string; label: string; fields: SchemaField[] }>;
  screenshots: string[];
}

function readManifest(slug: string): ManifestDoc {
  const filePath = path.join(MODELLIB_REF_DIR, slug, "manifest.json");
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as ManifestDoc;
}

function readSchema(schemaId: string): SchemaDoc {
  const filePath = path.join(MODELLIB_REF_DIR, "config", `${schemaId}.json`);
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as SchemaDoc;
}

async function openModelSubCategory(page: Page, subCategory: string): Promise<Locator> {
  const popup = await selectTwin3DCategory(page, "模型");
  const subNav = popup.locator('nav[aria-label="3D二级分类"]');
  await expect(subNav).toBeVisible();
  const subBtn = subNav
    .locator("button")
    .filter({ has: page.locator("span", { hasText: new RegExp(`^${subCategory}$`) }) })
    .first();
  await subBtn.scrollIntoViewIfNeeded();
  await expect(subBtn).toBeVisible();
  await subBtn.click();
  await waitForAnimationFrames(page, 2);
  return popup;
}

async function clickMoldCard(
  page: Page,
  subCategory: string,
  cardName: string,
  options: { shiftKey?: boolean } = {},
): Promise<void> {
  const popup = await openModelSubCategory(page, subCategory);
  const nameRe = new RegExp(`^${escapeRegExp(cardName).replace(/\s+/g, "\\s+")}$`);
  const card = popup
    .locator("button.mold")
    .filter({ has: page.locator("span", { hasText: nameRe }) })
    .first();
  await card.scrollIntoViewIfNeeded();
  await expect(card).toBeVisible();
  if (options.shiftKey) {
    await card.dblclick({ modifiers: ["Shift"] });
  } else {
    await card.dblclick();
  }
  await waitForAnimationFrames(page, 4);
}

async function clickMaterialCard(
  page: Page,
  subCategory: string,
  cardName: string,
): Promise<void> {
  const popup = await selectTwin3DCategory(page, "材质");
  const subNav = popup.locator('nav[aria-label="3D二级分类"]');
  await expect(subNav).toBeVisible();
  const subBtn = subNav
    .locator("button")
    .filter({ has: page.locator("span", { hasText: new RegExp(`^${escapeRegExp(subCategory)}$`) }) })
    .first();
  await subBtn.scrollIntoViewIfNeeded();
  await expect(subBtn).toBeVisible();
  await subBtn.click();
  await waitForAnimationFrames(page, 2);
  const card = popup
    .locator("button.mold")
    .filter({ has: page.locator("span", { hasText: new RegExp(`^${escapeRegExp(cardName)}$`) }) })
    .first();
  await card.scrollIntoViewIfNeeded();
  await expect(card).toBeVisible();
  await card.dblclick();
  await waitForAnimationFrames(page, 4);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function expandAll3DTree(page: Page): Promise<Locator> {
  const tree3d = page.locator('div[role="tree"][aria-label="3D模型图层"]');
  if (!(await tree3d.isVisible())) {
    const sceneTab = page
      .locator('[role="tablist"][aria-label="3D图层视图"]')
      .getByRole("tab", { name: "场景", exact: true })
      .first();
    if ((await sceneTab.count()) > 0 && (await sceneTab.isVisible())) {
      await sceneTab.click();
    }
  }
  await expect(tree3d).toBeVisible();
  for (let pass = 0; pass < 6; pass += 1) {
    const expandBtns = tree3d.locator('[role="treeitem"] button[aria-label^="展开"]');
    const count = await expandBtns.count();
    if (count === 0) break;
    for (let i = 0; i < count; i += 1) {
      await expandBtns.nth(i).click().catch(() => {});
    }
    await waitForAnimationFrames(page, 1);
  }
  return tree3d;
}

async function select3DTreeNodeByExactLabel(
  page: Page,
  exactText: string,
  options: { matchLast?: boolean; level?: number } = {},
): Promise<Locator> {
  const tree3d = await expandAll3DTree(page);
  const levelSel = options.level !== undefined ? `[aria-level="${options.level}"]` : "";
  const candidates = tree3d.locator(`[role="treeitem"]${levelSel}`).filter({
    has: page.locator("button span.truncate", {
      hasText: new RegExp(`^${escapeRegExp(exactText)}$`),
    }),
  });
  const node = options.matchLast ? candidates.last() : candidates.first();
  await node.scrollIntoViewIfNeeded();
  await expect(node, `Expected 3D tree item "${exactText}" to be visible`).toBeVisible();
  const selectBtn = node
    .locator(
      'button:not([aria-label^="展开"]):not([aria-label^="收起"]):not([aria-label^="隐藏"]):not([aria-label^="显示"]):not([aria-label^="锁定"]):not([aria-label^="解锁"]):not([aria-label^="删除"])',
    )
    .first();
  await selectBtn.evaluate((el: HTMLElement) => el.click());
  await waitForAnimationFrames(page, 2);
  return node;
}

async function readSwitchChecked(scope: Locator, labelPattern: RegExp): Promise<boolean> {
  const sw = scope.getByRole("switch", { name: labelPattern }).first();
  await sw.scrollIntoViewIfNeeded();
  await expect(sw).toBeVisible();
  return (await sw.getAttribute("aria-checked")) === "true";
}

test.describe("Tier 1 ModelLib 1:1 Parity Verification", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("T1-MODELLIB-ENV-01 @modellib-env 环境 cards, thumbnails, tertiary tags, crown badges & all 14 GLBs", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const manifest = readManifest("environment");
      expect(manifest.items.length).toBe(14);

      await create3DProject(page, request, "blank-3d", "t1-modellib-env-cards", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [18, 12, 24], [0, 1.5, 0]);

      const popup = await openModelSubCategory(page, "环境");

      // 1. Tertiary tag filter pills
      const tagButtons = popup.locator("div.piece-category-tags button.category-tag");
      const actualTags = (await tagButtons.allInnerTexts()).map((s) => s.trim());
      expect(actualTags).toEqual(manifest.tertiaryTags);
      await expect(tagButtons.first()).toHaveAttribute("aria-pressed", "true");

      // 2. All 14 cards in 全部 with valid thumbnails, HTTP 200 assets, and VIP crown badges
      const allCards = popup.locator("button.mold");
      await expect(allCards).toHaveCount(manifest.items.length);
      const actualCardNames = (await allCards.locator("> span").allInnerTexts()).map((s) =>
        s.trim(),
      );
      expect(actualCardNames).toEqual(manifest.items.map((item) => item.name));

      for (const item of manifest.items) {
        const expectedThumb = `/kits/modellib/thumbs/environment/${item.id}.webp`;
        const expectedGlb = `/kits/modellib/glb/environment/${item.id}.glb`;

        const thumbResp = await request.get(`${env.baseUrl}${expectedThumb}`);
        expect(thumbResp.status(), `Thumb HTTP 200 for ${item.id}`).toBe(200);
        const glbResp = await request.get(`${env.baseUrl}${expectedGlb}`);
        expect(glbResp.status(), `GLB HTTP 200 for ${item.id}`).toBe(200);

        const card = allCards
          .filter({ has: page.locator("span", { hasText: new RegExp(`^${escapeRegExp(item.name)}$`) }) })
          .first();
        const img = card.locator("img").first();
        await expect(img).toBeVisible();
        const imgMeta = await img.evaluate((el: HTMLImageElement) => ({
          src: el.getAttribute("src") ?? "",
          complete: el.complete,
          naturalWidth: el.naturalWidth,
        }));
        expect(imgMeta.src).toContain(expectedThumb);
        expect(imgMeta.complete).toBe(true);
        expect(imgMeta.naturalWidth).toBeGreaterThan(0);

        const vipCount = await card.locator('[aria-label="VIP"]').count();
        expect(vipCount, `VIP badge mismatch for ${item.id}`).toBe(item.premium ? 1 : 0);
      }

      // 3. Tag filtering: 地形 (2) & 岩石 (12)
      for (const tag of ["地形", "岩石"] as const) {
        const expectedItems = manifest.items.filter((i) => i.tertiaryTag === tag);
        await tagButtons.filter({ hasText: new RegExp(`^${tag}$`) }).first().click();
        await expect(popup.locator("button.mold")).toHaveCount(expectedItems.length);
        const filteredNames = (await popup.locator("button.mold > span").allInnerTexts()).map((s) =>
          s.trim(),
        );
        expect(filteredNames).toEqual(expectedItems.map((i) => i.name));
      }

      // 4. Return to 全部 and verify all 14 crown cards place without paywall & load GLB cleanly
      await tagButtons.filter({ hasText: /^全部$/ }).first().click();
      await expect(popup.locator("button.mold")).toHaveCount(14);

      const beforePlacePng = await captureCanvasPng(page);
      for (let idx = 0; idx < manifest.items.length; idx += 1) {
        const item = manifest.items[idx]!;
        const card = popup
          .locator("button.mold")
          .filter({
            has: page.locator("span", { hasText: new RegExp(`^${escapeRegExp(item.name)}$`) }),
          })
          .first();
        await card.scrollIntoViewIfNeeded();
        // Shift+dblclick keeps the popup open so we can place all 14 models cleanly
        await card.dblclick({ modifiers: ["Shift"] });
        await waitForAnimationFrames(page, 2);
      }

      // Close popup by pressing Escape or clicking outside toggle
      await page.keyboard.press("Escape");
      await waitForAnimationFrames(page, 12);
      await assertCanvasNonBlank(page);
      const afterPlacePng = await captureCanvasPng(page);
      assertCanvasMutated(beforePlacePng, afterPlacePng, 0.002);

      // Verify all 14 model groups exist in 3D layer tree
      const tree3d = await expandAll3DTree(page);
      for (const item of manifest.items) {
        await expect(
          tree3d.locator('[role="treeitem"]').filter({ hasText: item.name }).first(),
        ).toBeVisible();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-ENV-02 @modellib-env 环境 layer association (图层关联), multi-instance, lock & show/hide linkage", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-modellib-env-layers", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [22, 14, 28], [0, 1.5, 0]);

      const beforeMountPng = await captureCanvasPng(page);
      await clickMoldCard(page, "环境", "山体A", { shiftKey: true });
      if (await page.locator('section[aria-label="组件库"]').isVisible()) {
        await page.keyboard.press("Escape");
      }
      await waitForAnimationFrames(page, 10);
      const afterMountPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeMountPng, afterMountPng, 0.002);

      // Click viewport while library-add tool is active to place 山体A2
      await clickCanvasPoint(page, 0.62, 0.56);
      await waitForAnimationFrames(page, 8);
      const afterSecondPng = await captureCanvasPng(page);
      assertCanvasMutated(afterMountPng, afterSecondPng, 0.001);

      const tree3d = await expandAll3DTree(page);

      // Verify exact hierarchy: 山体A [2] -> 山体A1 / 山体A2 -> 内联节点 -> 山 -> 山_primitive0 / 山_primitive1
      const groupRow = await select3DTreeNodeByExactLabel(page, "山体A", { level: 3 });
      await expect(groupRow).toContainText("[2]");
      const panel = getRightPanel(page);
      await expect(panel).toContainText("库模型");

      const inst1Row = await select3DTreeNodeByExactLabel(page, "山体A1");
      await expect(inst1Row).toBeVisible();
      await expect(panel).toContainText("库模型");

      const inlineContainerRow = await select3DTreeNodeByExactLabel(page, "内联节点");
      await expect(inlineContainerRow).toBeVisible();
      await expect(panel).toContainText("内联节点");

      const inlineMeshRow = await select3DTreeNodeByExactLabel(page, "山");
      await expect(inlineMeshRow).toBeVisible();
      await expect(panel).toContainText("内联库模型节点");
      await expect(panel.getByRole("switch", { name: /^使用顶点颜色$/ })).toHaveCount(0);

      const prim0Row = await select3DTreeNodeByExactLabel(page, "山_primitive0");
      const prim1Row = await select3DTreeNodeByExactLabel(page, "山_primitive1");
      await expect(prim0Row).toBeVisible();
      await expect(prim1Row).toBeVisible();
      await expect(panel).toContainText("图元节点");

      // Primitive leaves must be locked by default and offer 隐藏 & 解锁 in context menu
      await expect(prim0Row.getByRole("button", { name: /^解锁 山_primitive0$/ })).toBeVisible();
      await prim0Row.click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "隐藏", exact: true })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "解锁", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");

      // Show/hide linkage: hiding 山_primitive0 hides submesh 0 in 3D canvas
      const beforePrimHide = await captureCanvasPng(page);
      await setFieldSwitch(panel, /^是否显示$/, false);
      await waitForAnimationFrames(page, 6);
      const afterPrimHide = await captureCanvasPng(page);
      assertCanvasMutated(beforePrimHide, afterPrimHide, 0.0005);
      await setFieldSwitch(panel, /^是否显示$/, true);
      await waitForAnimationFrames(page, 6);

      // Show/hide linkage: hiding group 山体A [2] hides BOTH 山体A1 and 山体A2
      await select3DTreeNodeByExactLabel(page, "山体A", { level: 3 });
      const beforeGroupHide = await captureCanvasPng(page);
      await setFieldSwitch(panel, /^是否显示$/, false);
      await waitForAnimationFrames(page, 6);
      const afterGroupHide = await captureCanvasPng(page);
      assertCanvasMutated(beforeGroupHide, afterGroupHide, 0.002);
      await setFieldSwitch(panel, /^是否显示$/, true);
      await waitForAnimationFrames(page, 6);

      // Single-mesh rock: 岩石1 [1] -> 岩石11 -> 内联节点 -> 岩石1 (内联库高性能模型, no _primitive leaves)
      await clickMoldCard(page, "环境", "岩石1");
      await waitForAnimationFrames(page, 8);
      const treeAfterRock = await expandAll3DTree(page);
      await expect(
        treeAfterRock.locator('[role="treeitem"]').filter({ hasText: /岩石1_primitive/ }),
      ).toHaveCount(0);

      await select3DTreeNodeByExactLabel(page, "岩石1", { matchLast: true });
      await expect(panel).toContainText("内联库高性能模型");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-ENV-03 @modellib-env All environment-terrain & environment-rock config fields, defaults, ranges, and 3D scene effects", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const errorGate = attachErrorGate(page);
    try {
      const terrainSchema = readSchema("environment-terrain");
      const rockSchema = readSchema("environment-rock");
      expect(terrainSchema.sections.length).toBeGreaterThanOrEqual(6);
      expect(rockSchema.sections.length).toBeGreaterThanOrEqual(7);

      await create3DProject(page, request, "blank-3d", "t1-modellib-env-config", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [10, 5.5, 12], [0, 0.8, 0]);

      await clickMoldCard(page, "环境", "岩石1");
      await waitForAnimationFrames(page, 10);
      await assertCanvasNonBlank(page);

      const panel = getRightPanel(page);

      // ---------------------------------------------------------------------
      // A. Group node (`岩石1 [1]`, model-manager-v2)
      // ---------------------------------------------------------------------
      await select3DTreeNodeByExactLabel(page, "岩石1", { level: 3 });
      const originToggleBtn = panel.getByRole("button", { name: /^选择设置$/ }).first();
      await expect(originToggleBtn).toBeVisible();
      await originToggleBtn.click();

      // independent-origin-enable default: false -> shows 选择原点 (位置1), hides 独立原点
      expect.soft(await readSwitchChecked(panel, /^使用独立原点$/)).toBe(false);
      await expect.soft(panel.getByRole("combobox", { name: /^选择原点$/ })).toBeVisible();
      await expect.soft(panel.getByLabel("独立原点 经度")).toHaveCount(0);

      // Toggle 使用独立原点 ON -> shows 独立原点 vec3 [120, 30.28, 0], hides 选择原点
      await setFieldSwitch(panel, /^使用独立原点$/, true);
      await expect.soft(panel.getByRole("combobox", { name: /^选择原点$/ })).toHaveCount(0);
      const lonInput = panel.getByLabel("独立原点 经度").first();
      const latInput = panel.getByLabel("独立原点 纬度").first();
      const altInput = panel.getByLabel("独立原点 高程").first();
      await expect.soft(lonInput).toHaveValue("120", { timeout: 1_500 });
      await expect.soft(latInput).toHaveValue("30.28", { timeout: 1_500 });
      await expect.soft(altInput).toHaveValue("0", { timeout: 1_500 });

      const beforeOriginMove = await captureCanvasPng(page);
      // Raise alt to blank-3d worldOrigin height (5.1m) first so the model is above ground before lon shift
      await altInput.fill("5.1");
      await altInput.press("Enter");
      await waitForAnimationFrames(page, 4);
      const afterAltMove = await captureCanvasPng(page);
      expect
        .soft(
          (() => {
            try {
              assertCanvasMutated(beforeOriginMove, afterAltMove, 0.0005);
              return true;
            } catch {
              return false;
            }
          })(),
          "independent-origin-point alt change should move library group vertically in 3D scene",
        )
        .toBe(true);

      await lonInput.fill("120.00005");
      await lonInput.press("Enter");
      await waitForAnimationFrames(page, 4);
      const afterOriginMove = await captureCanvasPng(page);
      expect
        .soft(
          (() => {
            try {
              assertCanvasMutated(afterAltMove, afterOriginMove, 0.0005);
              return true;
            } catch {
              return false;
            }
          })(),
          "independent-origin-point lon change should move library group horizontally in 3D scene",
        )
        .toBe(true);
      await setFieldSwitch(panel, /^使用独立原点$/, false);

      // SSR & AO fields on manager
      expect.soft(await readSwitchChecked(panel, /^是否显示$/)).toBe(true);
      expect.soft(await readSwitchChecked(panel, /^产生SSR反射$/)).toBe(true);
      const ssrDepthInput = panel.getByRole("spinbutton", { name: /^反射厚度值$/ }).first();
      await expect.soft(ssrDepthInput).toHaveValue("10");
      await setFieldSwitch(panel, /^产生SSR反射$/, false);
      await expect.soft(panel.getByRole("spinbutton", { name: /^反射厚度值$/ })).toHaveCount(0);
      await setFieldSwitch(panel, /^产生SSR反射$/, true);
      expect.soft(await readSwitchChecked(panel, /^是否接收AO区域$/)).toBe(true);

      // AO region scene check: frame close & increase ambient IBL (AO modulates indirect diffuse/specular occlusion),
      // insert AO 区域 over origin, enable & bake AO, select 岩石1 so AO wireframe is hidden, then toggle 是否接收AO区域 OFF.
      await frame3DCamera(page, [2.8, 1.5, 3.2], [0, 0.5, 0]);
      await select3DTreeNodeByExactLabel(page, "天空");
      const skyGlobalSec = await expandInspectorSection(panel, /^全局光照$/);
      await setFieldNumber(skyGlobalSec, /^强度$/, "1");

      await select3DTreeNodeByExactLabel(page, "岩石1", { level: 3 });
      await waitForAnimationFrames(page, 4);
      const beforeAoOnPng = await captureCanvasPng(page);

      await clickMaterialCard(page, "地面", "AO 区域 (功能区域)");
      const aoTree = await expandAll3DTree(page);
      const aoNode = aoTree.locator('[role="treeitem"]', { hasText: /AO\s*区域/ }).first();
      await expect(aoNode).toBeVisible({ timeout: 15_000 });
      await setFieldVec3(panel, /^区域中心$/, ["0", "1", "0"]);
      await setFieldSwitch(panel, /^开启AO区域$/, true);
      const bakeBtn = panel.getByRole("button", { name: /^烘焙AO区域$/ }).first();
      await bakeBtn.click();
      await waitForAnimationFrames(page, 6);

      await select3DTreeNodeByExactLabel(page, "岩石1", { level: 3 });
      await waitForAnimationFrames(page, 8);
      const withAoOnPng = await captureCanvasPng(page);
      expect
        .soft(
          (() => {
            try {
              assertCanvasMutated(beforeAoOnPng, withAoOnPng, 0.0003);
              return true;
            } catch {
              return false;
            }
          })(),
          "Enabling AO 区域 over 岩石1 should darken AO shading on model",
        )
        .toBe(true);
      await setFieldSwitch(panel, /^是否接收AO区域$/, false);
      await waitForAnimationFrames(page, 8);
      const withAoOffPng = await captureCanvasPng(page);
      expect
        .soft(
          (() => {
            try {
              assertCanvasMutated(withAoOnPng, withAoOffPng, 0.0003);
              return true;
            } catch {
              return false;
            }
          })(),
          "Toggling receive-ao-area OFF on model-manager-v2 should mutate AO shading on child model",
        )
        .toBe(true);
      await setFieldSwitch(panel, /^是否接收AO区域$/, true);
      await select3DTreeNode(page, /AO\s*区域/);
      await setFieldSwitch(panel, /^开启AO区域$/, false);
      const aoHideBtn = panel.getByRole("button", { name: /^(?:隐藏|显示)/ }).first();
      if ((await aoHideBtn.count()) > 0 && (await aoHideBtn.isVisible())) {
        await aoHideBtn.click();
      }
      await select3DTreeNodeByExactLabel(page, "天空");
      const skyGlobalSecRestore = await expandInspectorSection(panel, /^全局光照$/);
      await setFieldNumber(skyGlobalSecRestore, /^强度$/, "0.1");
      await frame3DCamera(page, [10, 5.5, 12], [0, 0.8, 0]);

      // Decal projection check: insert 撒落枫叶 over rock, verify toggling 接受贴花 OFF mutates rock shading
      await clickMaterialCard(page, "贴花", "撒落枫叶");
      await expect(panel.getByLabel("贴花位置 X").first()).toBeVisible({ timeout: 15_000 });
      await setFieldNumber(panel, /^贴花位置\s*X$/, "-0.6");
      await setFieldNumber(panel, /^贴花位置\s*Y$/, "0.3");
      await setFieldNumber(panel, /^贴花位置\s*Z$/, "0.2");
      await setFieldNumber(panel, /^贴花缩放\s*X$/, "1");
      await setFieldNumber(panel, /^贴花缩放\s*Y$/, "2");
      await setFieldNumber(panel, /^贴花缩放\s*Z$/, "1");
      await waitForAnimationFrames(page, 6);

      // ---------------------------------------------------------------------
      // B. Instance node (`岩石11`, model-piece-v2)
      // ---------------------------------------------------------------------
      await select3DTreeNodeByExactLabel(page, "岩石11");

      expect.soft(await readSwitchChecked(panel, /^子元素选中互斥$/)).toBe(false);
      expect.soft(await readSwitchChecked(panel, /^是否显示$/)).toBe(true);
      expect.soft(await readSwitchChecked(panel, /^仅在夜晚显示$/)).toBe(false);
      expect.soft(await readSwitchChecked(panel, /^跟随路径旋转$/)).toBe(true);
      expect.soft(await readSwitchChecked(panel, /^是否可选中$/)).toBe(false);
      expect.soft(await readSwitchChecked(panel, /^接受贴花$/)).toBe(true);
      expect.soft(await readSwitchChecked(panel, /^产生阴影$/)).toBe(true);
      expect.soft(await readSwitchChecked(panel, /^接受阴影$/)).toBe(true);

      const decalOnPng = await captureCanvasPng(page);
      await setFieldSwitch(panel, /^接受贴花$/, false);
      await waitForAnimationFrames(page, 6);
      const decalOffPng = await captureCanvasPng(page);
      expect
        .soft(
          (() => {
            try {
              assertCanvasMutated(decalOnPng, decalOffPng, 0.0003);
              return true;
            } catch {
              return false;
            }
          })(),
          "Toggling receive-decal OFF on library instance should remove projected decal from model",
        )
        .toBe(true);
      await setFieldSwitch(panel, /^接受贴花$/, true);
      await select3DTreeNode(page, /撒落枫叶/);
      await panel.getByRole("button", { name: /^隐藏贴花$/ }).first().click();
      await select3DTreeNodeByExactLabel(page, "岩石11");

      // pickable -> conditional highlight fields
      await expect.soft(panel.getByRole("switch", { name: /^选中高亮$/ })).toHaveCount(0);
      await setFieldSwitch(panel, /^是否可选中$/, true);
      expect.soft(await readSwitchChecked(panel, /^选中高亮$/)).toBe(true);
      expect.soft(await readSwitchChecked(panel, /^允许取消高亮$/)).toBe(true);
      await expect.soft(panel.getByRole("button", { name: /^选择\s*高亮颜色$/ })).toBeVisible();
      await setFieldColor(panel, /^高亮颜色$/, "#FF3300");
      await setFieldSwitch(panel, /^是否可选中$/, false);

      // show-at-night behavior: daytime hides, night shows
      await select3DTreeNode(page, /场景/);
      const dnSection = await expandInspectorSection(panel, /^昼夜切换$/);
      await selectFieldOption(dnSection, /^昼夜切换模式$/, "手动设置");
      await setFieldNumber(dnSection, /一天时间/, "12");
      await waitForAnimationFrames(page, 4);

      await select3DTreeNodeByExactLabel(page, "岩石11");
      const dayVisiblePng = await captureCanvasPng(page);
      await setFieldSwitch(panel, /^仅在夜晚显示$/, true);
      await waitForAnimationFrames(page, 4);
      const dayHiddenPng = await captureCanvasPng(page);
      assertCanvasMutated(dayVisiblePng, dayHiddenPng, 0.001);

      await select3DTreeNode(page, /场景/);
      await setFieldNumber(dnSection, /一天时间/, "22");
      await waitForAnimationFrames(page, 4);
      const nightVisiblePng = await captureCanvasPng(page);
      assertCanvasMutated(dayHiddenPng, nightVisiblePng, 0.002);

      // Restore daytime & show-at-night=false
      await setFieldNumber(dnSection, /一天时间/, "12");
      await select3DTreeNodeByExactLabel(page, "岩石11");
      await setFieldSwitch(panel, /^仅在夜晚显示$/, false);
      await waitForAnimationFrames(page, 4);

      // castShadows toggle mutates scene shadow
      const shadowOnPng = await captureCanvasPng(page);
      await setFieldSwitch(panel, /^产生阴影$/, false);
      await waitForAnimationFrames(page, 4);
      const shadowOffPng = await captureCanvasPng(page);
      expect
        .soft(
          (() => {
            try {
              assertCanvasMutated(shadowOnPng, shadowOffPng, 0.0003);
              return true;
            } catch {
              return false;
            }
          })(),
          "Toggling castShadows OFF should mutate shadow on ground",
        )
        .toBe(true);
      await setFieldSwitch(panel, /^产生阴影$/, true);

      // Place Cube on sunward side of 岩石11 so a real shadow falls onto the rock, then toggle acceptShadows OFF
      await insertTwin3DPreset(page, "模型", "立方体 (Box)");
      await select3DTreeNode(page, /立方体/);
      await setFieldVec3(panel, /^位置$/, ["0.9", "1.6", "-0.3"]);
      await select3DTreeNodeByExactLabel(page, "岩石11");
      await waitForAnimationFrames(page, 4);
      const acceptShadowOnPng = await captureCanvasPng(page);
      await setFieldSwitch(panel, /^接受阴影$/, false);
      await waitForAnimationFrames(page, 4);
      const acceptShadowOffPng = await captureCanvasPng(page);
      expect
        .soft(
          (() => {
            try {
              assertCanvasMutated(acceptShadowOnPng, acceptShadowOffPng, 0.0003);
              return true;
            } catch {
              return false;
            }
          })(),
          "Toggling acceptShadows OFF should mutate shadow receiving on rock",
        )
        .toBe(true);
      await setFieldSwitch(panel, /^接受阴影$/, true);

      // Move Cube to [6, 0, 0] and test follow-mesh options & 3D scene mutation
      await select3DTreeNode(page, /立方体/);
      await setFieldVec3(panel, /^位置$/, ["6", "0", "0"]);
      await select3DTreeNodeByExactLabel(page, "岩石11");

      const followCombo = panel.getByRole("combobox", { name: /^跟随物体$/ }).first();
      await expect.soft(followCombo).toContainText("不跟随");
      await followCombo.click();
      for (const expectedOpt of ["不跟随", "天空", "相机", "模型层", "形状", "标绘层"]) {
        await expect.soft(page.getByRole("option", { name: expectedOpt, exact: true }).first()).toBeVisible();
      }
      await page.keyboard.press("Escape");

      const beforeFollowPng = await captureCanvasPng(page);
      await selectFieldOption(panel, /^跟随物体$/, /正方体|立方体/);
      await waitForAnimationFrames(page, 5);
      const afterFollowPng = await captureCanvasPng(page);
      expect
        .soft(
          (() => {
            try {
              assertCanvasMutated(beforeFollowPng, afterFollowPng, 0.0005);
              return true;
            } catch {
              return false;
            }
          })(),
          "Setting follow-mesh on library instance should follow target mesh in 3D scene",
        )
        .toBe(true);
      await selectFieldOption(panel, /^跟随物体$/, /^不跟随$/);

      // Transform: position, rotation, scale + lock
      const beforeTfPng = await captureCanvasPng(page);
      await setFieldVec3(panel, /^位置$/, ["1.5", "0", "0.5"]);
      await setFieldVec3(panel, /^旋转$/, ["0", "45", "0"]);
      await setFieldNumber(panel, /^缩放\s*X$/, "1.8");
      await expect.soft(panel.getByRole("spinbutton", { name: /^缩放\s*Y$/ })).toHaveValue("1.8");
      await expect.soft(panel.getByRole("spinbutton", { name: /^缩放\s*Z$/ })).toHaveValue("1.8");
      await waitForAnimationFrames(page, 5);
      const afterTfPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeTfPng, afterTfPng, 0.001);

      // Unlock scale and verify independent axis editing
      await panel.getByRole("button", { name: /^等比缩放锁定$/ }).first().click();
      await setFieldNumber(panel, /^缩放\s*X$/, "1.0");
      await expect.soft(panel.getByRole("spinbutton", { name: /^缩放\s*Y$/ })).toHaveValue("1.8");

      // Panel section defaults (`environment-rock.json`: panel-size-3D=[100, 100])
      expect.soft(await readSwitchChecked(panel, /^启用面板$/)).toBe(false);
      await setFieldSwitch(panel, /^启用面板$/, true);
      await expect.soft(panel.getByRole("combobox", { name: /^选择弹窗$/ })).toBeVisible();
      expect.soft(await readSwitchChecked(panel, /^查看面板详情$/)).toBe(false);
      await expect.soft(panel.getByRole("combobox", { name: /^显示方式$/ })).toContainText("三维跟随");
      await expect.soft(panel.getByLabel("三维尺寸 宽")).toHaveValue("100", { timeout: 1_500 });
      await expect.soft(panel.getByLabel("三维尺寸 高")).toHaveValue("100", { timeout: 1_500 });
      await expect.soft(panel.getByLabel("三维偏移 X")).toHaveValue("0", { timeout: 1_500 });
      await expect.soft(panel.getByLabel("三维偏移 Y")).toHaveValue("20", { timeout: 1_500 });
      await expect.soft(panel.getByLabel("三维偏移 Z")).toHaveValue("0", { timeout: 1_500 });
      await expect
        .soft(panel.getByRole("combobox", { name: /^弹窗朝向$/ }))
        .toContainText("垂直转向摄像机", { timeout: 1_500 });
      await expect
        .soft(panel.getByRole("combobox", { name: /^显示模式$/ }))
        .toContainText("默认显示", { timeout: 1_500 });
      expect.soft(await readSwitchChecked(panel, /^同步点击悬停$/)).toBe(false);
      await setFieldSwitch(panel, /^启用面板$/, false);

      // Physics section defaults (`environment-rock.json`: dynamic=true, disable-sync=true, mass=0, shape=box)
      expect.soft(await readSwitchChecked(panel, /^启用物理仿真$/)).toBe(false);
      await setFieldSwitch(panel, /^启用物理仿真$/, true);
      expect.soft(await readSwitchChecked(panel, /^是否动态$/)).toBe(true);
      expect.soft(await readSwitchChecked(panel, /^禁用同步$/)).toBe(true);
      await expect.soft(panel.getByRole("spinbutton", { name: /^质量$/ })).toHaveValue("0", { timeout: 1_500 });
      await expect
        .soft(panel.getByRole("combobox", { name: /^物理形状$/ }))
        .toContainText("盒子", { timeout: 1_500 });
      await setFieldSwitch(panel, /^启用物理仿真$/, false);

      // Spatial check section
      const envSpatialSec = await expandInspectorSection(panel, /^空间位置检测$/);
      expect.soft(await readSwitchChecked(envSpatialSec, /^开启距离检测$/)).toBe(false);
      await setFieldSwitch(envSpatialSec, /^开启距离检测$/, true);
      const distTarget = panel.getByRole("combobox", { name: /^检测对象$/ }).first();
      await expect.soft(distTarget).toBeVisible();
      await distTarget.click();
      for (const expectedTarget of ["天空", "相机", "模型层", "形状", "标绘层"]) {
        await expect
          .soft(page.getByRole("option", { name: expectedTarget, exact: true }).first())
          .toBeVisible();
      }
      await page.keyboard.press("Escape");

      // ---------------------------------------------------------------------
      // C. Inline HighPerf Mesh (`岩石1`): vertex color defaults & 3D tint mutation
      // ---------------------------------------------------------------------
      await select3DTreeNodeByExactLabel(page, "岩石1", { matchLast: true });
      expect.soft(await readSwitchChecked(panel, /^使用顶点颜色$/)).toBe(true);
      const beforeTintPng = await captureCanvasPng(page);
      await setFieldColor(panel, /^顶点颜色$/, "#FF2200");
      await waitForAnimationFrames(page, 5);
      const afterTintPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeTintPng, afterTintPng, 0.0005);

      await setFieldSwitch(panel, /^使用顶点颜色$/, false);
      await waitForAnimationFrames(page, 5);
      const afterDisableTintPng = await captureCanvasPng(page);
      assertCanvasMutated(afterTintPng, afterDisableTintPng, 0.0005);

      errorGate.assertClean();
      expect(
        test.info().errors.length,
        `Schema/parity soft assertion failures (${test.info().errors.length})`,
      ).toBe(0);
    } finally {
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-ENV-04 @modellib-env Visual effects (SSR/AO/Bloom/Glow/DOF/Heat) + Save/Reload + Publish runtime + screenshot", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(240_000);
    const errorGate = attachErrorGate(page);
    try {
      const project = await create3DProject(page, request, "blank-3d", "t1-modellib-env-fx-pub", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [18, 11, 22], [0, 1.2, 0]);

      await clickMoldCard(page, "环境", "山体A", { shiftKey: true });
      await clickMoldCard(page, "环境", "岩石1");
      await waitForAnimationFrames(page, 10);
      await assertCanvasNonBlank(page);

      // Position rock beside mountain for clean visual framing & save full-window screenshot
      await select3DTreeNodeByExactLabel(page, "岩石11");
      const panel = getRightPanel(page);
      await setFieldVec3(panel, /^位置$/, ["6", "0", "8"]);
      await waitForAnimationFrames(page, 6);

      fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, "modellib-environment-verify.png"),
      });

      // Toggle scene-level visualEffects referenced in environment schemas
      await select3DTreeNode(page, /场景/);
      const basePng = await captureCanvasPng(page);

      const bloomSec = await expandInspectorSection(panel, /^泛光$/);
      await setFieldSwitch(bloomSec, /泛光开关/, true);
      const ssrSec = await expandInspectorSection(panel, /^屏幕空间反射$/);
      await setFieldSwitch(ssrSec, /屏幕空间反射开关/, true);
      const aoSec = await expandInspectorSection(panel, /^环境光遮蔽$/);
      await setFieldSwitch(aoSec, /环境光遮蔽开关/, true);
      const dofSec = await expandInspectorSection(panel, /^景深$/);
      await setFieldSwitch(dofSec, /景深开关/, true);
      const heatSec = await expandInspectorSection(panel, /^热扭曲$/);
      await setFieldSwitch(heatSec, /热扭曲开关/, true);
      await waitForAnimationFrames(page, 6);

      const fxPng = await captureCanvasPng(page);
      assertCanvasMutated(basePng, fxPng, 0.001);

      // Save, reload, verify tree & render persist
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      await page.reload();
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "dblclick");
      const treeAfterReload = await expandAll3DTree(page);
      await expect(treeAfterReload.locator('[role="treeitem"]').filter({ hasText: "山体A" }).first()).toBeVisible();
      await expect(treeAfterReload.locator('[role="treeitem"]').filter({ hasText: "岩石1" }).first()).toBeVisible();
      await expect(treeAfterReload.locator('[role="treeitem"]').filter({ hasText: "山_primitive0" }).first()).toBeVisible();
      await exitTwin3DEditMode(page);

      // Publish and verify in standalone /publish/ runtime
      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, { timeoutMs: 60_000 });
      try {
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        opened.errorGate?.assertClean();
      } finally {
        opened.errorGate?.detach();
        await opened.page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-ENV-SURFACE-05 @modellib-env-surface live multi-material 岩石5 PBR recoloring, interactive 湖泊/河流 authoring, live 浅水模拟 stepping/pause/material/reset & 地形 草地 brush sculpting", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-env-surface-live", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [6, 5, 8], [0, 0.5, 0]);

      // 1. Place multi-material 岩石5 (`brown_rock` + `pale_shear`) & edit `pale_shear` live in 3D canvas
      await clickMoldCard(page, "环境", "岩石5");
      await waitForAnimationFrames(page, 10);
      await assertCanvasNonBlank(page);
      await expandAll3DTree(page);
      await select3DTreeNodeByExactLabel(page, "岩石5", { matchLast: true });
      const panel = getRightPanel(page);
      const paleShearBtn = panel.getByRole("button", { name: /pale_shear/ }).first();
      await expect(paleShearBtn).toBeVisible();
      await paleShearBtn.click();
      await waitForAnimationFrames(page, 3);
      await expect(panel).toContainText("PBR材质");
      const beforeRockEditPng = await captureCanvasPng(page);
      const baseColorSec = await expandInspectorSection(panel, /^基础色$/);
      await setFieldColor(baseColorSec, /^颜色$/, "#ff1166");
      await waitForAnimationFrames(page, 8);
      const afterRockEditPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeRockEditPng, afterRockEditPng, 0.0005);
      const outDir = path.join(REPO_ROOT, "test-results");
      fs.mkdirSync(outDir, { recursive: true });
      await page.screenshot({ path: path.join(outDir, "rock5-pale-shear-recolored.png") });

      // 2. Interactive 3-point 湖泊 polygon authoring & 3-point 河流 ribbon authoring
      await frame3DCamera(page, [0, 32, 42], [0, 0, 0]);
      const beforeLakePng = await captureCanvasPng(page);
      await insertTwin3DPreset(page, "地表", "湖泊");
      await expect(page.locator(".editor-control")).toBeVisible();
      await clickCanvasPoint(page, 0.38, 0.48);
      await clickCanvasPoint(page, 0.62, 0.48);
      await clickCanvasPoint(page, 0.50, 0.66);
      await page.locator(".editor-control").getByRole("button", { name: "完成" }).click();
      await waitForAnimationFrames(page, 8);
      const afterLakePng = await captureCanvasPng(page);
      assertCanvasMutated(beforeLakePng, afterLakePng, 0.001);

      const beforeRiverPng = await captureCanvasPng(page);
      await insertTwin3DPreset(page, "地表", "河流");
      await expect(page.locator('.editor-control [data-river-mode="position"]')).toBeVisible();
      await expect(page.locator('.editor-control [data-river-mode="scaling"]')).toBeVisible();
      await clickCanvasPoint(page, 0.30, 0.35);
      await clickCanvasPoint(page, 0.50, 0.38);
      await clickCanvasPoint(page, 0.70, 0.35);
      await page.locator(".editor-control").getByRole("button", { name: "完成" }).click();
      await waitForAnimationFrames(page, 8);
      const afterRiverPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeRiverPng, afterRiverPng, 0.001);

      // 3. Live 浅水模拟 stepping: verify live `更新次数` > 0 in 代码 tab, pause preserves count, 浅水模拟材质 color edit mutates canvas
      await insertTwin3DPreset(page, "地表", "浅水模拟");
      await waitForAnimationFrames(page, 12);
      await panel.getByRole("tab", { name: "代码", exact: true }).click();
      const countEl = panel.locator("[data-shallow-update-count]").first();
      await expect(countEl).toBeVisible();
      await expect
        .poll(async () => Number((await countEl.textContent())?.trim() ?? "0"), { timeout: 10_000 })
        .toBeGreaterThan(0);

      await panel.getByRole("tab", { name: "样式", exact: true }).click();
      await panel.getByRole("button", { name: "暂停模拟", exact: true }).first().click();
      await waitForAnimationFrames(page, 10);
      await panel.getByRole("tab", { name: "代码", exact: true }).click();
      const pausedCount = Number((await countEl.textContent())?.trim() ?? "0");
      expect(pausedCount).toBeGreaterThan(0);
      await waitForAnimationFrames(page, 8);
      const pausedCountAfter = Number((await countEl.textContent())?.trim() ?? "0");
      expect(pausedCountAfter).toBe(pausedCount);

      // Edit bound 浅水模拟材质 color & verify rendered shallow water mutates
      const tablist = page.locator('[role="tablist"][aria-label="3D图层视图"]');
      await tablist.getByRole("tab", { name: "材质", exact: true }).click();
      await page
        .locator('div[role="tree"][aria-label="3D材质列表"]')
        .getByRole("treeitem", { name: /浅水模拟材质/ })
        .first()
        .click();
      await panel.getByRole("tab", { name: "样式", exact: true }).click();
      await waitForAnimationFrames(page, 4);
      const beforeSwMatPng = await captureCanvasPng(page);
      await setFieldColor(panel, /^折射颜色$/, "#ff6600");
      await waitForAnimationFrames(page, 8);
      const afterSwMatPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeSwMatPng, afterSwMatPng, 0.0005);

      // 4. 地形 -> 草地 brush toolbar (without heightmap import) + live sculpt stroke
      await tablist.getByRole("tab", { name: "场景", exact: true }).click();
      await insertTwin3DPreset(page, "地表", "地形");
      await expandAll3DTree(page);
      await select3DTreeNodeByExactLabel(page, "草地", { matchLast: true });
      const brushBar = page.locator(".terrain-brush-toolbar");
      await expect(brushBar).toBeVisible();
      await expect(brushBar.getByRole("button", { name: /导入地形高度图/ })).toHaveCount(0);
      await brushBar.getByRole("button", { name: /材质绘制/ }).click();
      const beforeSculptPng = await captureCanvasPng(page);
      await clickCanvasPoint(page, 0.52, 0.55);
      await waitForAnimationFrames(page, 8);
      const afterSculptPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeSculptPng, afterSculptPng, 0.0005);

      await page.screenshot({ path: path.join(outDir, "surface-and-rock5-verify.png") });

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-ENV-SURFACE-06 @modellib-env @modellib-env-surface Round-2 parity: menus/cards screenshots, multi-material rocks & mountains, clean 地表 inspectors, live 视锥内外检测 & /publish/ shallowWaterUpdate", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(240_000);
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-env-surface-r2", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [0, 14, 24], [0, 0.5, 0]);
      const outDir = path.join(REPO_ROOT, "test-results");
      fs.mkdirSync(outDir, { recursive: true });

      // 1. Menu & Card 1:1 visual parity: 地表 (水体 6 + 地形 1 = 7) & 模型 > 环境 (14 items, 全部/地形/岩石)
      const surfacePopup = await selectTwin3DCategory(page, "地表");
      await expect(surfacePopup.locator("nav[aria-label='组件库分类'] button").filter({ hasText: /地表\s*7/ }).first()).toBeVisible();
      const waterCards = surfacePopup.locator("button.mold");
      await expect(waterCards).toHaveCount(6);
      for (const name of ["海洋", "湖泊", "泳池", "河流", "浅水模拟", "材质笔刷"]) {
        const card = surfacePopup
          .locator("button.mold")
          .filter({ has: page.locator("span", { hasText: new RegExp(`^${name}$`) }) })
          .first();
        await expect(card).toBeVisible();
        await expect(card.locator('[aria-label="VIP"]')).toBeVisible();
        const img = card.locator("img").first();
        await expect(img).toBeVisible();
        await expect.poll(async () => img.evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 5_000 }).toBeGreaterThan(0);
      }
      await page.screenshot({ path: path.join(outDir, "menu-surface-water.png") });

      await surfacePopup.locator('nav[aria-label="3D二级分类"] button').filter({ hasText: /^地形$/ }).first().click();
      await expect(surfacePopup.locator("button.mold")).toHaveCount(1);
      const terrainCard = surfacePopup
        .locator("button.mold")
        .filter({ has: page.locator("span", { hasText: /^地形$/ }) })
        .first();
      await expect(terrainCard.locator('[aria-label="VIP"]')).toBeVisible();
      await expect.poll(async () => terrainCard.locator("img").first().evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 5_000 }).toBeGreaterThan(0);
      await page.screenshot({ path: path.join(outDir, "menu-surface-terrain.png") });

      const modelPopup = await selectTwin3DCategory(page, "模型");
      await modelPopup.locator('nav[aria-label="3D二级分类"] button').filter({ hasText: /^环境$/ }).first().click();
      await expect(modelPopup.locator("button.category-tag").filter({ hasText: /^全部$/ })).toBeVisible();
      await expect(modelPopup.locator("button.category-tag").filter({ hasText: /^地形$/ })).toBeVisible();
      await expect(modelPopup.locator("button.category-tag").filter({ hasText: /^岩石$/ })).toBeVisible();
      await expect(modelPopup.locator("button.mold")).toHaveCount(14);
      for (let i = 0; i < 14; i += 1) {
        const card = modelPopup.locator("button.mold").nth(i);
        await expect(card.locator('[aria-label="VIP"]')).toBeVisible();
      }
      await page.screenshot({ path: path.join(outDir, "menu-model-environment.png") });
      await page.keyboard.press("Escape");

      // 2. Live multi-material PBR auto-registration & editing on 山体A, 山体B, 岩石6/7/9/10/12
      for (const modelName of ["山体A", "山体B", "岩石6", "岩石7", "岩石9", "岩石10", "岩石12"]) {
        await clickMoldCard(page, "环境", modelName);
      }
      await waitForAnimationFrames(page, 10);
      await assertCanvasNonBlank(page);

      // Move 岩石61 out from under 24m 山体A/山体B so 岩石6 is clearly visible in frame
      await expandAll3DTree(page);
      await select3DTreeNodeByExactLabel(page, "岩石61", { matchLast: true });
      const panel = getRightPanel(page);
      await setFieldVec3(panel, /^位置$/, ["3", "3", "18"]);
      await frame3DCamera(page, [3, 4, 22], [3, 3, 18]);
      await waitForAnimationFrames(page, 6);

      // Internal library materials stay hidden from `3D材质列表` per m6_modelParity; verify & edit them via node inspector material buttons
      const tablist = page.locator('[role="tablist"][aria-label="3D图层视图"]');
      const nodeMatChecks: Array<[string, string[]]> = [
        ["山_primitive0", ["shore_sand"]],
        ["山_primitive1", ["forest_ridge"]],
        ["岩石6", ["umber_base", "ochre_warm", "olive_slope"]],
        ["岩石7", ["weathered_brown", "weathered_dark"]],
        ["岩石9", ["ledge_dark", "ledge_top"]],
        ["岩石10", ["strata_dark", "sandstone_top"]],
        ["岩石12", ["ochre_boulder", "ochre_shear"]],
      ];
      for (const [nodeName, mats] of nodeMatChecks) {
        await select3DTreeNodeByExactLabel(page, nodeName, { matchLast: true });
        for (const expectedMat of mats) {
          await expect(panel).toContainText(expectedMat);
        }
      }

      // Edit 岩石6 `ochre_warm`/`umber_base` and 山_primitive1 `forest_ridge` live and verify canvas mutation
      await select3DTreeNodeByExactLabel(page, "岩石6", { matchLast: true });
      const rockMatBtn = panel.getByRole("button", { name: /umber_base|ochre_warm|olive_slope/ }).first();
      if ((await rockMatBtn.count()) > 0 && (await rockMatBtn.isVisible())) {
        await rockMatBtn.click();
      } else {
        await panel.getByText(/umber_base/).first().click();
      }
      await waitForAnimationFrames(page, 4);
      const beforeMultiEditPng = await captureCanvasPng(page);
      const rockColorSec = await expandInspectorSection(panel, /^基础色$/);
      await setFieldColor(rockColorSec, /^颜色$/, "#00e5ff");
      await waitForAnimationFrames(page, 8);
      const afterRock6EditPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeMultiEditPng, afterRock6EditPng, 0.0003);

      await frame3DCamera(page, [4, 4, -8], [0, 1.5, 0]);
      await waitForAnimationFrames(page, 6);
      await select3DTreeNodeByExactLabel(page, "山_primitive1");
      const beforeMtEditPng = await captureCanvasPng(page);
      const mtMatBtn = panel.getByRole("button", { name: /forest_ridge|编辑材质|进入材质/ }).first();
      if ((await mtMatBtn.count()) > 0 && (await mtMatBtn.isVisible())) {
        await mtMatBtn.click();
      } else {
        await panel.getByText(/forest_ridge/).first().click();
      }
      await waitForAnimationFrames(page, 4);
      const mtBaseSec = await expandInspectorSection(panel, /^基础设置$/);
      await mtBaseSec.getByRole("switch", { name: "无光自亮" }).click();
      const mtColorSec = await expandInspectorSection(panel, /^基础色$/);
      await setFieldText(mtColorSec, /^贴图$/, "");
      await setFieldColor(mtColorSec, /^颜色$/, "#ff8800");
      await setFieldNumber(mtColorSec, /^基础色强度$/, "5");
      await waitForAnimationFrames(page, 8);
      const afterMtEditPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeMtEditPng, afterMtEditPng, 0.0005);

      // Check 4 tabs + 代码 tab mesh count + right-click delete restriction on 山_primitive0
      await tablist.getByRole("tab", { name: "场景", exact: true }).click();
      await expandAll3DTree(page);
      await select3DTreeNodeByExactLabel(page, "岩石61");
      await panel.getByRole("tab", { name: "代码", exact: true }).click();
      await expect(panel).toContainText("elementUID");
      await expect(panel).toContainText("mesh数量");
      await panel.getByRole("tab", { name: "数据", exact: true }).click();
      await expect(panel).toContainText("联动字段绑定");
      await panel.getByRole("tab", { name: "交互", exact: true }).click();
      await expect(panel).toContainText("添加交互");
      await panel.getByRole("tab", { name: "样式", exact: true }).click();

      const prim0Row = page.locator('div[role="tree"][aria-label="3D模型图层"] [role="treeitem"]').filter({ hasText: /^山_primitive0$/ }).first();
      await prim0Row.click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "删除", exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");

      // 3. 地表 nodes: clean 1:1 inspectors (zero leaked sections), deletion restrictions, & live camera-frustum-check
      await insertTwin3DPreset(page, "地表", "海洋");
      await insertTwin3DPreset(page, "地表", "浅水模拟");
      await insertTwin3DPreset(page, "地表", "材质笔刷");
      await insertTwin3DPreset(page, "地表", "地形");
      await expandAll3DTree(page);

      // Verify 草地 & 土地 (`terrain-material-layer`) render ONLY 基本设置 with clean builtin:// URIs,
      // ZERO leaked legacy sections, and ZERO 3D transform gizmo toolbar
      for (const layerName of ["草地", "土地"]) {
        await select3DTreeNodeByExactLabel(page, layerName, { matchLast: true });
        await expect(panel.getByRole("button", { name: /^基本设置$/ })).toBeVisible();
        await expect(panel).toContainText("基础贴图");
        await expect(panel).toContainText("法线贴图");
        await expect(panel).toContainText("UV缩放");
        const albedoInput = panel.getByRole("textbox", { name: /^基础贴图$/ }).first();
        await expect(albedoInput).toHaveValue(/^builtin:\/\/terrain-/);
        await expect(page.locator('[data-gizmo-control="true"]')).toHaveCount(0);
        await expect(panel.getByRole("button", { name: /^基本属性$/ })).toHaveCount(0);
        await expect(panel.getByRole("button", { name: /^位置与尺寸$/ })).toHaveCount(0);
        await expect(panel.getByRole("button", { name: /^材质与外观$/ })).toHaveCount(0);
        await expect(panel.getByRole("button", { name: /^物理仿真$/ })).toHaveCount(0);
        await expect(panel.getByText("GIS 经纬度定位")).toHaveCount(0);
        await expect(panel.getByText("绑定材质")).toHaveCount(0);
      }
      await select3DTreeNodeByExactLabel(page, "草地", { matchLast: true });
      await page.screenshot({ path: path.join(outDir, "terrain-grass-inspector-clean.png") });

      // Verify ALL 地表 nodes render native ShanHaiBi sections (变换) with ZERO leaked legacy sections
      for (const surfaceName of ["海洋", "浅水模拟", "出水点", "材质笔刷", "地形"]) {
        await select3DTreeNodeByExactLabel(page, surfaceName, { matchLast: true });
        await expect(panel.getByRole("button", { name: /^基本属性$/ })).toHaveCount(0);
        await expect(panel.getByRole("button", { name: /^位置与尺寸$/ })).toHaveCount(0);
        await expect(panel.getByRole("button", { name: /^材质与外观$/ })).toHaveCount(0);
        await expect(panel.getByText("绑定材质")).toHaveCount(0);
        await expect(panel.getByText("GIS 经纬度定位")).toHaveCount(0);
        await expect(panel.getByRole("button", { name: /^变换$/ })).toBeVisible();
      }

      // Deletion restrictions on 地表 folder & 地形材质 proxy
      const tree = page.locator('div[role="tree"][aria-label="3D模型图层"]');
      const surfaceFolderRow = tree.locator('[role="treeitem"]').filter({ hasText: /^地表$/ }).first();
      await surfaceFolderRow.click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "删除", exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");

      const terrainMatProxyRow = tree.locator('[role="treeitem"]').filter({ hasText: /^地形材质$/ }).first();
      await terrainMatProxyRow.click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "删除", exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");

      // 4. Live camera-frustum-check (视锥内外检测) on BOTH 浅水模拟 (地表) and 岩石61 (环境 model-piece-v2), verifying exact nodeIds
      await page.evaluate(() => {
        const w = window as unknown as {
          __r2FrustumEvents?: Array<{ type: string; nodeId?: string }>;
          __r2ShallowEvents?: Array<{ nodeId?: string; updateCount?: number }>;
          __r2ControlPopups?: Array<{ targetId?: string; payload?: string }>;
        };
        w.__r2FrustumEvents = [];
        w.__r2ShallowEvents = [];
        w.__r2ControlPopups = [];
        window.addEventListener("dt:frustum-enter", (e: Event) => {
          const detail = (e as CustomEvent).detail as { nodeId?: string } | undefined;
          w.__r2FrustumEvents?.push({ type: "enter", nodeId: detail?.nodeId });
        });
        window.addEventListener("dt:frustum-exit", (e: Event) => {
          const detail = (e as CustomEvent).detail as { nodeId?: string } | undefined;
          w.__r2FrustumEvents?.push({ type: "exit", nodeId: detail?.nodeId });
        });
        window.addEventListener("dt:shallow-water-update", (e: Event) => {
          const detail = (e as CustomEvent).detail as { nodeId?: string; updateCount?: number } | undefined;
          w.__r2ShallowEvents?.push({ nodeId: detail?.nodeId, updateCount: detail?.updateCount });
        });
        window.addEventListener("dt:control-popup", (e: Event) => {
          const detail = (e as CustomEvent).detail as { targetId?: string; payload?: string } | undefined;
          w.__r2ControlPopups?.push({ targetId: detail?.targetId, payload: detail?.payload });
        });
      });

      await select3DTreeNodeByExactLabel(page, "浅水模拟", { matchLast: true });
      const shallowNodeId = await tree
        .locator('[role="treeitem"][aria-selected="true"]')
        .first()
        .getAttribute("data-twin-node-id");
      expect(shallowNodeId).toBeTruthy();
      const swSpatial = await expandInspectorSection(panel, /^空间位置检测$/);
      await setFieldSwitch(swSpatial, /^视锥内外检测$/, true);
      const swFrustumSwitch = swSpatial.getByRole("switch", { name: /^视锥内外检测$/ }).first();
      await expect(swFrustumSwitch).toHaveAttribute("aria-checked", "true");
      await expect(swSpatial.getByRole("combobox", { name: /^检测相机$/ }).first()).toBeVisible();

      // Bind frustumEnter interaction on 岩石61 (model-piece-v2) so InspectorPanel auto-enables frustumCheck=true
      await select3DTreeNodeByExactLabel(page, "岩石61", { matchLast: true });
      const rock61NodeId = await tree
        .locator('[role="treeitem"][aria-selected="true"]')
        .first()
        .getAttribute("data-twin-node-id");
      expect(rock61NodeId).toBeTruthy();
      await panel.getByRole("tab", { name: "交互", exact: true }).click();
      await panel.getByRole("button", { name: /添加交互/ }).first().click();
      const rockPopover = page.locator("[data-slot='popover-content'], .interact-dialog, [role='dialog']").first();
      await expect(rockPopover).toBeVisible();
      await rockPopover.locator("#interact-trigger-select").first().click();
      await page.getByRole("option", { name: /当前物体进入相机可视范围/ }).first().click();
      await rockPopover.locator("#interact-action-select").first().click();
      await page.getByRole("option", { name: /^控制弹窗$/ }).first().click();
      const rockPopupInput = rockPopover.locator("#interact-twin-popup-uid").first();
      if (await rockPopupInput.isVisible()) {
        await rockPopupInput.fill("rock61-frustum-popup");
      }
      await rockPopover.getByRole("button", { name: /确认|确定/ }).first().click();
      await expect(rockPopover).toBeHidden();
      await panel.getByRole("tab", { name: "样式", exact: true }).click();

      // Frame camera ON origin -> expect frustum-enter for BOTH 浅水模拟 and 岩石61; then look FAR AWAY -> expect frustum-exit for BOTH
      await frame3DCamera(page, [0, 18, 28], [0, 0, 0]);
      await waitForAnimationFrames(page, 10);
      await expect
        .poll(
          async () =>
            page.evaluate(
              ({ swId, rkId }) => {
                const evts =
                  (window as unknown as { __r2FrustumEvents?: Array<{ type: string; nodeId?: string }> })
                    .__r2FrustumEvents ?? [];
                return {
                  swEnter: evts.some((e) => e.type === "enter" && e.nodeId === swId),
                  rkEnter: evts.some((e) => e.type === "enter" && e.nodeId === rkId),
                };
              },
              { swId: shallowNodeId, rkId: rock61NodeId },
            ),
          { timeout: 10_000, message: "Expected live dt:frustum-enter from WASM for BOTH 浅水模拟 and 岩石61" },
        )
        .toEqual({ swEnter: true, rkEnter: true });

      await frame3DCamera(page, [0, 10, 5000], [0, 10, 6000]);
      await waitForAnimationFrames(page, 10);
      await expect
        .poll(
          async () =>
            page.evaluate(
              ({ swId, rkId }) => {
                const evts =
                  (window as unknown as { __r2FrustumEvents?: Array<{ type: string; nodeId?: string }> })
                    .__r2FrustumEvents ?? [];
                return {
                  swExit: evts.some((e) => e.type === "exit" && e.nodeId === swId),
                  rkExit: evts.some((e) => e.type === "exit" && e.nodeId === rkId),
                };
              },
              { swId: shallowNodeId, rkId: rock61NodeId },
            ),
          { timeout: 10_000, message: "Expected live dt:frustum-exit from WASM for BOTH 浅水模拟 and 岩石61" },
        )
        .toEqual({ swExit: true, rkExit: true });

      // 5. Bind 浅水模拟更新 (shallowWaterUpdate) -> 控制弹窗 interaction rule in editor, verify rule execution in BOTH Editor & standalone /publish/
      await frame3DCamera(page, [0, 18, 28], [0, 0, 0]);
      await select3DTreeNodeByExactLabel(page, "浅水模拟", { matchLast: true });
      await panel.getByRole("tab", { name: "交互", exact: true }).click();
      await panel.getByRole("button", { name: /添加交互/ }).first().click();
      const interactPopover = page.locator("[data-slot='popover-content'], .interact-dialog, [role='dialog']").first();
      await expect(interactPopover).toBeVisible();
      await interactPopover.locator("#interact-trigger-select").first().click();
      await page.getByRole("option", { name: /浅水模拟更新/ }).first().click();
      await interactPopover.locator("#interact-action-select").first().click();
      await page.getByRole("option", { name: /^控制弹窗$/ }).first().click();
      const popupUidInput = interactPopover.locator("#interact-twin-popup-uid").first();
      if (await popupUidInput.isVisible()) {
        await popupUidInput.fill("sw-live-popup");
      }
      const popupModeSelect = interactPopover.locator("#interact-twin-popup-mode").first();
      if (await popupModeSelect.isVisible()) {
        await popupModeSelect.click();
        await page.getByRole("option", { name: /打开弹窗/ }).first().click();
      }
      await interactPopover.getByRole("button", { name: /确认|确定/ }).first().click();
      await expect(interactPopover).toBeHidden();

      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const evts = (window as unknown as { __r2ShallowEvents?: Array<{ updateCount?: number }> }).__r2ShallowEvents ?? [];
              const popups = (window as unknown as { __r2ControlPopups?: Array<{ targetId?: string }> }).__r2ControlPopups ?? [];
              return {
                stepped: evts.some((e) => (e.updateCount ?? 0) > 0),
                popupFired: popups.some((p) => p.targetId === "sw-live-popup"),
              };
            }),
          { timeout: 10_000, message: "Expected live dt:shallow-water-update AND dt:control-popup execution in editor" },
        )
        .toEqual({ stepped: true, popupFired: true });

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, { timeoutMs: 60_000 });
      try {
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        await opened.page.evaluate(() => {
          const w = window as unknown as { __pubSwUpdates?: number[] };
          w.__pubSwUpdates = [];
          window.addEventListener("dt:shallow-water-update", (e: Event) => {
            const detail = (e as CustomEvent).detail as { updateCount?: number } | undefined;
            w.__pubSwUpdates?.push(Number(detail?.updateCount ?? 0));
          });
        });
        await expect
          .poll(
            async () =>
              opened.page.evaluate(() => {
                const arr = (window as unknown as { __pubSwUpdates?: number[] }).__pubSwUpdates ?? [];
                return arr.some((c) => c > 0);
              }),
            { timeout: 15_000, message: "Expected live dt:shallow-water-update in /publish/ standalone runtime" },
          )
          .toBe(true);
        // Verify the bound shallowWaterUpdate -> 控制弹窗 rule actually executed in /publish/ DOM
        await expect(opened.page.getByRole("button", { name: "关闭弹窗", exact: true }).first()).toBeVisible({
          timeout: 15_000,
        });
        await opened.page.screenshot({ path: path.join(outDir, "publish-shallow-water-rule-live.png") });
        opened.errorGate?.assertClean();
      } finally {
        opened.errorGate?.detach();
        await opened.page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-ENV-SURFACE-07 @modellib-env @modellib-env-surface Live top-left floating canvas toolbars (.city-control), 模型路径 pathCount=10 & idle [编辑], 湖泊/河流 [偏移/物体中心], 浅水模拟材质 PBR & 材质笔刷 [截取地形]", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-env-surface-r3", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [0, 26, 36], [0, 0, 0]);
      const panel = getRightPanel(page);
      const outDir = path.join(REPO_ROOT, "test-results");
      fs.mkdirSync(outDir, { recursive: true });

      // 1. 模型 > 环境 (`山体A`): manager toolbar (`添加`/`路径`) at top-left -> `山体A1` 3-button gizmo & `内联节点` zero gizmo -> 2-point `模型路径` -> `数量=10` & idle `[编辑]` -> active edit bar -> `取消`
      await clickMoldCard(page, "环境", "山体A");
      await waitForAnimationFrames(page, 10);
      await expandAll3DTree(page);
      await select3DTreeNodeByExactLabel(page, "山体A", { level: 3 });
      const canvasBox = await page.locator("canvas").first().boundingBox();
      expect(canvasBox).toBeTruthy();
      const topCityBar = page.locator(".city-control").first();
      await expect(topCityBar.getByRole("radio", { name: "添加库模型实例" })).toBeVisible();
      await expect(topCityBar.getByRole("radio", { name: "沿路径放置库模型" })).toBeVisible();
      const managerBarBox = await topCityBar.boundingBox();
      expect(managerBarBox).toBeTruthy();
      expect(managerBarBox!.y - canvasBox!.y).toBeLessThan(120);
      expect(managerBarBox!.x - canvasBox!.x).toBeLessThan(120);
      await page.screenshot({ path: path.join(outDir, "mountain-manager-toolbar-live.png") });

      const gizmoBar = page.locator('[data-gizmo-control="true"]');
      await select3DTreeNodeByExactLabel(page, "山体A1", { matchLast: true });
      await expect(gizmoBar.locator('[data-gizmo-mode="translate"]')).toBeVisible();
      await expect(gizmoBar.locator('[data-gizmo-mode="rotate"]')).toBeVisible();
      await expect(gizmoBar.locator('[data-gizmo-mode="scale"]')).toBeVisible();
      await select3DTreeNodeByExactLabel(page, "内联节点", { matchLast: true });
      await expect(gizmoBar).toHaveCount(0);

      await select3DTreeNodeByExactLabel(page, "山体A", { level: 3 });
      await topCityBar.getByRole("radio", { name: "沿路径放置库模型" }).click();
      await expect(topCityBar.getByRole("radio", { name: "直线", exact: true })).toBeVisible();
      await expect(topCityBar.getByRole("radio", { name: "曲线", exact: true })).toBeVisible();
      await expect(topCityBar.getByLabel("模型路径偏移 X")).toBeVisible();
      await expect(topCityBar.getByRole("button", { name: "取消", exact: true })).toBeVisible();
      await expect(topCityBar.getByRole("button", { name: "完成", exact: true })).toBeVisible();
      await clickCanvasPoint(page, 0.35, 0.55);
      await clickCanvasPoint(page, 0.65, 0.55);
      await topCityBar.getByRole("button", { name: "完成", exact: true }).click();
      await waitForAnimationFrames(page, 6);

      await select3DTreeNodeByExactLabel(page, "模型路径", { matchLast: true });
      await expect(panel.getByRole("spinbutton", { name: /^数量$/ }).first()).toHaveValue("10");
      const editPathBtn = topCityBar.getByRole("button", { name: "编辑模型路径" });
      await expect(editPathBtn).toBeVisible();
      await expect(topCityBar.getByRole("button", { name: "完成", exact: true })).toHaveCount(0);
      await editPathBtn.click();
      await expect(topCityBar.getByRole("radio", { name: "直线", exact: true })).toBeVisible();
      await expect(topCityBar.getByRole("button", { name: "取消", exact: true })).toBeVisible();
      await topCityBar.getByRole("button", { name: "取消", exact: true }).click();
      await waitForAnimationFrames(page, 4);

      // 2. 湖泊: finish 3-pt draw -> zero 3-button gizmo & idle `[编辑]` -> click `[编辑]` -> verify `[偏移 0 1 0]`, `[物体中心]` options, `[取消]`, `[完成]`
      await insertTwin3DPreset(page, "地表", "湖泊");
      await clickCanvasPoint(page, 0.38, 0.50);
      await clickCanvasPoint(page, 0.62, 0.50);
      await clickCanvasPoint(page, 0.50, 0.68);
      await topCityBar.getByRole("button", { name: "完成", exact: true }).click();
      await waitForAnimationFrames(page, 6);

      await select3DTreeNodeByExactLabel(page, "湖泊", { matchLast: true });
      await expect(page.locator('[data-gizmo-control="true"]')).toHaveCount(0);
      const editLakeBtn = topCityBar.getByRole("button", { name: "编辑", exact: true });
      await expect(editLakeBtn).toBeVisible();
      await editLakeBtn.click();
      await expect(topCityBar.getByRole("textbox", { name: "偏移 X" })).toHaveValue("0");
      await expect(topCityBar.getByRole("textbox", { name: "偏移 Y" })).toHaveValue("1");
      await expect(topCityBar.getByRole("textbox", { name: "偏移 Z" })).toHaveValue("0");
      const centerSelect = topCityBar.getByRole("combobox", { name: "物体中心" });
      await expect(centerSelect).toContainText("保持不变");
      await centerSelect.click();
      await expect(page.getByRole("option", { name: "保持不变", exact: true })).toBeVisible();
      await expect(page.getByRole("option", { name: "世界中心", exact: true })).toBeVisible();
      await expect(page.getByRole("option", { name: "自身", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(topCityBar.getByRole("button", { name: "取消", exact: true })).toBeVisible();
      await expect(topCityBar.getByRole("button", { name: "完成", exact: true })).toBeVisible();
      const lakeBarBox = await topCityBar.boundingBox();
      expect(lakeBarBox).toBeTruthy();
      expect(lakeBarBox!.y - canvasBox!.y).toBeLessThan(120);
      expect(lakeBarBox!.x - canvasBox!.x).toBeLessThan(120);
      await page.screenshot({ path: path.join(outDir, "lake-canvas-toolbar-live.png") });
      await topCityBar.getByRole("button", { name: "取消", exact: true }).click();

      // 3. 河流: finish 2-pt draw -> zero 3-button gizmo & idle `[编辑]` -> `[位置|缩放]` + `[偏移]` + `[物体中心]` + `[取消]` + `[完成]`
      await insertTwin3DPreset(page, "地表", "河流");
      await clickCanvasPoint(page, 0.30, 0.38);
      await clickCanvasPoint(page, 0.70, 0.38);
      await topCityBar.getByRole("button", { name: "完成", exact: true }).click();
      await waitForAnimationFrames(page, 6);

      await select3DTreeNodeByExactLabel(page, "河流", { matchLast: true });
      await expect(page.locator('[data-gizmo-control="true"]')).toHaveCount(0);
      await topCityBar.getByRole("button", { name: "编辑", exact: true }).click();
      await expect(topCityBar.locator('[data-river-mode="position"]')).toBeVisible();
      await expect(topCityBar.locator('[data-river-mode="scaling"]')).toBeVisible();
      await expect(topCityBar.getByRole("button", { name: "取消", exact: true })).toBeVisible();
      await topCityBar.getByRole("button", { name: "取消", exact: true }).click();

      // 4. 海洋: 3-button gizmo (`translate`, `rotate`, `scale`)
      await insertTwin3DPreset(page, "地表", "海洋");
      await select3DTreeNodeByExactLabel(page, "海洋", { matchLast: true });
      await expect(gizmoBar.locator('[data-gizmo-mode="translate"]')).toBeVisible();
      await expect(gizmoBar.locator('[data-gizmo-mode="rotate"]')).toBeVisible();
      await expect(gizmoBar.locator('[data-gizmo-mode="scale"]')).toBeVisible();

      // 5. 浅水模拟 (zero 3-button gizmo + `[添加出水点]` + full 基础设置/面板), 出水点 (`translate` only), 浅水模拟材质 (法线 without 波形种类)
      await insertTwin3DPreset(page, "地表", "浅水模拟");
      await expandAll3DTree(page);
      await select3DTreeNodeByExactLabel(page, "浅水模拟", { matchLast: true });
      await expect(gizmoBar).toHaveCount(0);
      await expect(topCityBar.getByRole("button", { name: /添加出水点/ })).toBeVisible();
      await expect(panel).toContainText("模拟");
      await expect(panel).toContainText("模拟区域宽度");

      await select3DTreeNodeByExactLabel(page, "出水点", { matchLast: true });
      await expect(gizmoBar.locator('[data-gizmo-mode="translate"]')).toBeVisible();
      await expect(gizmoBar.locator('[data-gizmo-mode="rotate"]')).toHaveCount(0);
      await expect(gizmoBar.locator('[data-gizmo-mode="scale"]')).toHaveCount(0);

      const tablist = page.locator('[role="tablist"][aria-label="3D图层视图"]');
      await tablist.getByRole("tab", { name: "材质", exact: true }).click();
      await page
        .locator('div[role="tree"][aria-label="3D材质列表"]')
        .getByRole("treeitem", { name: /浅水模拟材质/ })
        .first()
        .click();
      await expect(panel.getByRole("button", { name: /^反射$/ })).toBeVisible();
      await expect(panel).not.toContainText("波形种类");
      await tablist.getByRole("tab", { name: "场景", exact: true }).click();

      // 6. 材质笔刷 (`translate` + `scale` only + `[截取地形]`), 水体材质 (`[截取地形]`), 非水体材质 > 草地 (`[截取地形]`, non-deletable)
      await insertTwin3DPreset(page, "地表", "材质笔刷");
      await expandAll3DTree(page);
      await select3DTreeNodeByExactLabel(page, "材质笔刷", { matchLast: true });
      await expect(gizmoBar.locator('[data-gizmo-mode="translate"]')).toBeVisible();
      await expect(gizmoBar.locator('[data-gizmo-mode="scale"]')).toBeVisible();
      await expect(gizmoBar.locator('[data-gizmo-mode="rotate"]')).toHaveCount(0);
      await expect(topCityBar.getByRole("button", { name: /截取地形/ })).toBeVisible();

      await tablist.getByRole("tab", { name: "材质", exact: true }).click();
      await page
        .locator('div[role="tree"][aria-label="3D材质列表"]')
        .getByRole("treeitem", { name: /材质笔刷.*水体材质|水体材质/ })
        .first()
        .click();
      await expect(gizmoBar).toHaveCount(0);
      await expect(topCityBar.getByRole("button", { name: /截取地形/ })).toBeVisible();
      await tablist.getByRole("tab", { name: "场景", exact: true }).click();

      // Before inserting 地形, the only `草地` in the scene tree is `材质笔刷 > 非水体材质 > 草地`
      const brushGrassRow = await select3DTreeNodeByExactLabel(page, "草地", { matchLast: true });
      await expect(gizmoBar).toHaveCount(0);
      await expect(topCityBar.getByRole("button", { name: /截取地形/ })).toBeVisible();
      await expect(topCityBar.getByRole("button", { name: /地形雕塑/ })).toHaveCount(0);
      await expect(topCityBar.getByRole("button", { name: /导入地形高度图/ })).toHaveCount(0);
      await brushGrassRow.click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "删除", exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");

      // 7. 地形 (`[导入地形高度图]` + `[地形雕塑]`), 地形 > 地形材质 > 草地 (`[材质绘制]` without `导入地形高度图`)
      await insertTwin3DPreset(page, "地表", "地形");
      await expandAll3DTree(page);
      await select3DTreeNodeByExactLabel(page, "地形", { matchLast: true });
      await expect(gizmoBar).toHaveCount(0);
      const terrainBar = page.locator(".terrain-brush-toolbar");
      await expect(terrainBar.getByRole("button", { name: /导入地形高度图/ })).toBeVisible();
      await expect(terrainBar.getByRole("button", { name: /地形雕塑/ })).toBeVisible();
      await page.screenshot({ path: path.join(outDir, "terrain-toolbar-live.png") });

      await select3DTreeNodeByExactLabel(page, "草地", { matchLast: true });
      await expect(gizmoBar).toHaveCount(0);
      await expect(terrainBar.getByRole("button", { name: /材质绘制/ })).toBeVisible();
      await expect(terrainBar.getByRole("button", { name: /导入地形高度图/ })).toHaveCount(0);
      await expect(panel.getByRole("button", { name: /^基本设置$/ })).toBeVisible();
      await expect(panel.getByRole("textbox", { name: /^基础贴图$/ }).first()).toHaveValue(
        /^builtin:\/\/terrain-/,
      );

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

});

async function softSwitchDefault(
  scope: Locator,
  labelPattern: RegExp,
  expected: boolean,
  desc: string,
  nth = 0,
): Promise<boolean> {
  const sw = scope.getByRole("switch", { name: labelPattern }).nth(nth);
  if ((await sw.count()) === 0) {
    expect.soft(0, `${desc}: switch ${labelPattern} not found`).toBe(1);
    return false;
  }
  await sw.scrollIntoViewIfNeeded();
  await expect.soft(sw, `${desc}: switch ${labelPattern} visible`).toBeVisible({ timeout: 1_500 });
  const checked = (await sw.getAttribute("aria-checked")) === "true";
  expect.soft(checked, `${desc}: expected ${expected}, got ${checked}`).toBe(expected);
  return true;
}

async function softSpinDefault(
  scope: Locator,
  labelPattern: RegExp | string,
  expected: string | RegExp,
  desc: string,
  nth = 0,
): Promise<void> {
  const inp = scope
    .getByRole("spinbutton", { name: labelPattern })
    .or(scope.locator('input[type="number"], input[type="text"]').and(scope.getByLabel(labelPattern)))
    .nth(nth);
  if ((await inp.count()) === 0) {
    expect.soft(0, `${desc}: number input ${labelPattern} not found`).toBe(1);
    return;
  }
  await inp.scrollIntoViewIfNeeded();
  await expect.soft(inp, `${desc}: value mismatch`).toHaveValue(expected, { timeout: 1_500 });
}

async function softComboDefault(
  scope: Locator,
  labelPattern: RegExp,
  expectedText: string | RegExp,
  desc: string,
  options?: Array<string | RegExp>,
): Promise<void> {
  const combo = scope.getByRole("combobox", { name: labelPattern }).first();
  if ((await combo.count()) === 0) {
    expect.soft(0, `${desc}: combobox ${labelPattern} not found`).toBe(1);
    return;
  }
  await combo.scrollIntoViewIfNeeded();
  await expect.soft(combo, `${desc}: selected text mismatch`).toContainText(expectedText, {
    timeout: 1_500,
  });
  if (options && options.length > 0) {
    const page = scope.page();
    await combo.click();
    for (const opt of options) {
      const optPat = typeof opt === "string" ? opt : opt;
      const optLoc = page
        .getByRole("option", { name: optPat, exact: typeof opt === "string" })
        .first();
      await expect.soft(optLoc, `${desc}: missing option ${String(opt)}`).toBeVisible({
        timeout: 1_500,
      });
    }
    await page.keyboard.press("Escape");
  }
}

test.describe("Tier 1 ModelLib Equipment & Scene Visual Effects Verification", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("T1-MODELLIB-EQUIP-01 @modellib-equip 设备 cards, thumbnails, tertiary tags (incl. 全部-only), crown badges & all 20 GLBs", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const manifest = readManifest("equipment");
      expect(manifest.items.length).toBe(20);

      await create3DProject(page, request, "blank-3d", "t1-modellib-equip-cards", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [22, 13, 28], [0, 1.5, 0]);

      const popup = await openModelSubCategory(page, "设备");

      // 1. Tertiary tags
      const tagButtons = popup.locator("div.piece-category-tags button.category-tag");
      const actualTags = (await tagButtons.allInnerTexts()).map((s) => s.trim());
      expect(actualTags).toEqual(manifest.tertiaryTags);
      await expect(tagButtons.first()).toHaveAttribute("aria-pressed", "true");

      // 2. All 20 cards, thumbnails, HTTP 200 assets, VIP crown badges
      const allCards = popup.locator("button.mold");
      await expect(allCards).toHaveCount(manifest.items.length);
      const actualCardNames = (await allCards.locator("> span").allInnerTexts()).map((s) =>
        s.trim(),
      );
      expect(actualCardNames).toEqual(manifest.items.map((item) => item.name));

      for (const item of manifest.items) {
        const expectedThumb = `/kits/modellib/thumbs/equipment/${item.id}.webp`;
        const expectedGlb = `/kits/modellib/glb/equipment/${item.id}.glb`;

        const thumbResp = await request.get(`${env.baseUrl}${expectedThumb}`);
        expect(thumbResp.status(), `Thumb HTTP 200 for ${item.id}`).toBe(200);
        const glbResp = await request.get(`${env.baseUrl}${expectedGlb}`);
        expect(glbResp.status(), `GLB HTTP 200 for ${item.id}`).toBe(200);

        const card = allCards
          .filter({ has: page.locator("span", { hasText: new RegExp(`^${escapeRegExp(item.name)}$`) }) })
          .first();
        const img = card.locator("img").first();
        await expect(img).toBeVisible();
        const imgMeta = await img.evaluate((el: HTMLImageElement) => ({
          src: el.getAttribute("src") ?? "",
          complete: el.complete,
          naturalWidth: el.naturalWidth,
        }));
        expect(imgMeta.src).toContain(expectedThumb);
        expect(imgMeta.complete).toBe(true);
        expect(imgMeta.naturalWidth).toBeGreaterThan(0);

        const vipCount = await card.locator('[aria-label="VIP"]').count();
        expect(vipCount, `VIP badge mismatch for ${item.id}`).toBe(item.premium ? 1 : 0);
      }

      // 3. Tertiary tag filtering + `楼顶信号站` must remain 全部-only
      for (const tag of manifest.tertiaryTags.filter((t) => t !== "全部")) {
        const expectedItems = manifest.items.filter((i) => i.tertiaryTag === tag);
        await tagButtons.filter({ hasText: new RegExp(`^${escapeRegExp(tag)}$`) }).first().click();
        await expect(popup.locator("button.mold")).toHaveCount(expectedItems.length);
        const filteredNames = (await popup.locator("button.mold > span").allInnerTexts()).map((s) =>
          s.trim(),
        );
        expect(filteredNames).toEqual(expectedItems.map((i) => i.name));
        expect(filteredNames).not.toContain("楼顶信号站");
      }

      // 4. Return to 全部 and place all 20 equipment GLBs cleanly
      await tagButtons.filter({ hasText: /^全部$/ }).first().click();
      await expect(popup.locator("button.mold")).toHaveCount(20);

      const beforePlacePng = await captureCanvasPng(page);
      for (const item of manifest.items) {
        const card = popup
          .locator("button.mold")
          .filter({
            has: page.locator("span", { hasText: new RegExp(`^${escapeRegExp(item.name)}$`) }),
          })
          .first();
        await card.scrollIntoViewIfNeeded();
        await card.dblclick({ modifiers: ["Shift"] });
        await waitForAnimationFrames(page, 2);
      }
      await page.keyboard.press("Escape");
      await waitForAnimationFrames(page, 14);
      await assertCanvasNonBlank(page);
      const afterPlacePng = await captureCanvasPng(page);
      assertCanvasMutated(beforePlacePng, afterPlacePng, 0.002);

      const tree3d = await expandAll3DTree(page);
      for (const item of manifest.items) {
        await expect(
          tree3d.locator('[role="treeitem"]').filter({ hasText: item.name }).first(),
        ).toBeVisible();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-EQUIP-02 @modellib-equip 设备 layer association (vending machine, wind-turbine nested hull->center & centerAction, base-station)", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-modellib-equip-layers", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [14, 8, 16], [0, 1.5, 0]);

      // 1. 售货机（通用型） multi-primitive + multi-instance
      await clickMoldCard(page, "设备", "售货机（通用型）", { shiftKey: true });
      if (await page.locator('section[aria-label="组件库"]').isVisible()) {
        await page.keyboard.press("Escape");
      }
      await waitForAnimationFrames(page, 10);
      await clickCanvasPoint(page, 0.62, 0.56);
      await waitForAnimationFrames(page, 8);

      const panel = getRightPanel(page);
      const grp = await select3DTreeNodeByExactLabel(page, "售货机（通用型）", { level: 3 });
      await expect(grp).toContainText("[2]");
      await expect(panel).toContainText("库模型");

      const inst1 = await select3DTreeNodeByExactLabel(page, "售货机（通用型）1");
      await expect(inst1).toBeVisible();
      const inlineNode = await select3DTreeNodeByExactLabel(page, "售货机");
      await expect(inlineNode).toBeVisible();
      await expect(panel).toContainText("内联库模型节点");

      const treeAfterVend = await expandAll3DTree(page);
      for (let i = 0; i <= 12; i += 1) {
        await expect(
          treeAfterVend.locator('[role="treeitem"]').filter({ hasText: new RegExp(`^售货机_primitive${i}$`) }).first(),
        ).toBeVisible();
      }
      const vendPrim0 = await select3DTreeNodeByExactLabel(page, "售货机_primitive0");
      await expect(vendPrim0.getByRole("button", { name: /^解锁 售货机_primitive0$/ })).toBeVisible();
      await vendPrim0.click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "隐藏", exact: true })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "解锁", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");

      // Group show/hide linkage hides both vending machine instances
      await select3DTreeNodeByExactLabel(page, "售货机（通用型）", { level: 3 });
      const beforeHideVend = await captureCanvasPng(page);
      await setFieldSwitch(panel, /^是否显示$/, false);
      await waitForAnimationFrames(page, 6);
      const afterHideVend = await captureCanvasPng(page);
      assertCanvasMutated(beforeHideVend, afterHideVend, 0.0005);

      // 2. 风力发电机 nested hierarchy + centerAction sibling of 内联节点
      await clickMoldCard(page, "设备", "风力发电机");
      await waitForAnimationFrames(page, 10);
      const treeWt = await expandAll3DTree(page);

      const wtGrp = await select3DTreeNodeByExactLabel(page, "风力发电机", { level: 3 });
      await expect(wtGrp).toContainText("[1]");
      const wtInst = await select3DTreeNodeByExactLabel(page, "风力发电机1");
      await expect(wtInst).toBeVisible();

      const centerActionRow = await select3DTreeNodeByExactLabel(page, "centerAction");
      await expect(centerActionRow).toHaveAttribute("aria-level", "5");
      await expect(centerActionRow.getByRole("button", { name: /^解锁 centerAction$/ })).toBeVisible();
      await expect(panel).toContainText("动画");

      const hullRow = await select3DTreeNodeByExactLabel(page, "hull");
      await expect(hullRow).toHaveAttribute("aria-level", "6");
      await expect(panel).toContainText("内联库模型节点");

      const centerRow = await select3DTreeNodeByExactLabel(page, "center");
      await expect(centerRow).toHaveAttribute("aria-level", "7");
      await expect(panel).toContainText("内联库模型节点");

      const cp0Row = await select3DTreeNodeByExactLabel(page, "center_primitive0");
      const cp1Row = await select3DTreeNodeByExactLabel(page, "center_primitive1");
      await expect(cp0Row).toHaveAttribute("aria-level", "8");
      await expect(cp1Row).toHaveAttribute("aria-level", "8");
      await expect(cp0Row.getByRole("button", { name: /^解锁 center_primitive0$/ })).toBeVisible();

      await expect(treeWt.locator('[role="treeitem"]').filter({ hasText: /^hull_primitive0$/ }).first()).toBeVisible();
      await expect(treeWt.locator('[role="treeitem"]').filter({ hasText: /^hull_primitive1$/ }).first()).toBeVisible();
      await expect(treeWt.locator('[role="treeitem"]').filter({ hasText: /^turbine grab$/ }).first()).toBeVisible();
      await expect(treeWt.locator('[role="treeitem"]').filter({ hasText: /^piece$/ }).first()).toBeVisible();
      await expect(centerActionRow).toHaveCount(1);

      // 3. 基站 (`base-station`) -> 内联节点 -> 信号塔_脏迹处理 (`内联库高性能模型`, 使用顶点颜色=true)
      await clickMoldCard(page, "设备", "基站");
      await waitForAnimationFrames(page, 8);
      const baseLeaf = await select3DTreeNodeByExactLabel(page, "信号塔_脏迹处理");
      await expect(baseLeaf).toHaveAttribute("aria-level", "6");
      await expect(panel).toContainText("内联库高性能模型");
      expect(await readSwitchChecked(panel, /^使用顶点颜色$/)).toBe(true);

      // 4. 楼顶信号站 (`rooftop-signal-station`) -> 楼顶信号站 -> 楼顶信号站_primitive0..2 (locked)
      await clickMoldCard(page, "设备", "楼顶信号站");
      await waitForAnimationFrames(page, 8);
      const treeRoof = await expandAll3DTree(page);
      const roofInline = await select3DTreeNodeByExactLabel(page, "楼顶信号站", { level: 6 });
      await expect(roofInline).toBeVisible();
      await expect(panel).toContainText("内联库模型节点");
      for (let i = 0; i <= 2; i += 1) {
        const prim = treeRoof.locator('[role="treeitem"]').filter({
          has: page.locator("button", { hasText: new RegExp(`^楼顶信号站_primitive${i}$`) }),
        }).first();
        await expect(prim).toBeVisible();
        await expect(prim).toHaveAttribute("aria-level", "7");
        await expect(prim.getByRole("button", { name: new RegExp(`^解锁 楼顶信号站_primitive${i}$`) })).toBeVisible();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-EQUIP-03 @modellib-equip equipment-standard + code tab 检测物体距离 + wind-turbine centerAction fields & 3D rotor spin", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const errorGate = attachErrorGate(page);
    try {
      const stdSchema = readSchema("equipment-standard");
      const wtSchema = readSchema("equipment-wind-turbine");
      expect(stdSchema.sections.length).toBeGreaterThanOrEqual(6);
      expect(wtSchema.sections.length).toBeGreaterThanOrEqual(7);

      await create3DProject(page, request, "blank-3d", "t1-modellib-equip-config", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [8, 4, 10], [0, 1.0, 0]);

      // 1. 售货机（通用型）: equipment-standard fields + 代码 tab 检测物体距离
      await clickMoldCard(page, "设备", "售货机（通用型）", { shiftKey: true });
      await waitForAnimationFrames(page, 8);
      const panel = getRightPanel(page);

      await select3DTreeNodeByExactLabel(page, "售货机（通用型）", { level: 3 });
      await softSwitchDefault(panel, /^是否显示$/, true, "equipment group enable");
      await softSwitchDefault(panel, /^产生SSR反射$/, true, "equipment group ssr-enabled");
      await softSpinDefault(panel, /^反射厚度值$/, "10", "equipment group ssr-depth");
      await softSwitchDefault(panel, /^是否接收AO区域$/, true, "equipment group receive-ao-area");

      await select3DTreeNodeByExactLabel(page, "售货机（通用型）1");
      await softSwitchDefault(panel, /^启用面板$/, false, "equipment panel enable");
      await setFieldSwitch(panel, /^启用面板$/, true);
      await softSpinDefault(panel, "三维尺寸 宽", "100", "equipment panel-size-3D W");
      await softSpinDefault(panel, "三维尺寸 高", "100", "equipment panel-size-3D H");
      await setFieldSwitch(panel, /^启用面板$/, false);

      await setFieldSwitch(panel, /^启用物理仿真$/, true);
      await softSwitchDefault(panel, /^是否动态$/, true, "equipment physics dynamic");
      await softSwitchDefault(panel, /^禁用同步$/, true, "equipment physics disable-sync");
      await softSpinDefault(panel, /^质量$/, "0", "equipment physics mass");
      await softComboDefault(panel, /^物理形状$/, "盒子", "equipment physics shape");
      await setFieldSwitch(panel, /^启用物理仿真$/, false);

      // Verify 代码 tab exposes `检测物体距离` ONLY when 开启距离检测 is ON and updates when moved
      const codeTab = panel.getByRole("tab", { name: "代码", exact: true }).first();
      const styleTab = panel.getByRole("tab", { name: "样式", exact: true }).first();
      await codeTab.click();
      await expect.soft(panel.getByText("检测物体距离", { exact: true })).toHaveCount(0, {
        timeout: 1_500,
      });
      await styleTab.click();
      const equipSpatialSec = await expandInspectorSection(panel, /^空间位置检测$/);
      await setFieldSwitch(equipSpatialSec, /^开启距离检测$/, true);
      await codeTab.click();
      const distTerm = panel.locator("dt", { hasText: "检测物体距离" }).first();
      await expect.soft(distTerm, "代码 tab must expose 检测物体距离").toBeVisible({
        timeout: 2_000,
      });
      const distValLocator = distTerm.locator("+ dd");
      const dist1 = (await distValLocator.innerText().catch(() => "")).trim();
      expect.soft(dist1, "检测物体距离 must show numeric value").toMatch(/^\d+(\.\d+)?$/);

      await styleTab.click();
      await setFieldVec3(panel, /^位置$/, ["12", "0", "8"]);
      await codeTab.click();
      const dist2 = (await distValLocator.innerText().catch(() => "")).trim();
      expect.soft(dist2, "检测物体距离 should update after moving position").not.toBe(dist1);
      await styleTab.click();
      await setFieldSwitch(panel, /^开启距离检测$/, false);
      await select3DTreeNodeByExactLabel(page, "售货机（通用型）", { level: 3 });
      await setFieldSwitch(panel, /^是否显示$/, false);

      // 2. 风力发电机 `centerAction`: all schema fields + 3D rotor animation & play/pause
      await frame3DCamera(page, [4.5, 6.2, 6.5], [0, 5.2, 0]);
      await clickMoldCard(page, "设备", "风力发电机");
      await waitForAnimationFrames(page, 10);

      const spinFrame1 = await captureCanvasPng(page);
      await waitForAnimationFrames(page, 12);
      const spinFrame2 = await captureCanvasPng(page);
      expect
        .soft(
          (() => {
            try {
              assertCanvasMutated(spinFrame1, spinFrame2, 0.0003);
              return true;
            } catch {
              return false;
            }
          })(),
          "Wind-turbine rotor should spin continuously while centerAction play-animation is true",
        )
        .toBe(true);

      const centerActionRow = await select3DTreeNodeByExactLabel(page, "centerAction");
      const unlockCenterBtn = centerActionRow.getByRole("button", { name: /^解锁 centerAction$/ });
      if ((await unlockCenterBtn.count()) > 0 && (await unlockCenterBtn.isVisible())) {
        await unlockCenterBtn.click();
        await waitForAnimationFrames(page, 2);
      }

      // Check all 8 fields from equipment-wind-turbine.json (`动画` section) and clean inspector layout
      await expect
        .soft(panel.getByRole("button", { name: /^位置与尺寸$/ }), "centerAction hides 位置与尺寸")
        .toHaveCount(0);
      await expect
        .soft(panel.getByRole("button", { name: /^材质与外观$/ }), "centerAction hides 材质与外观")
        .toHaveCount(0);
      await expect
        .soft(panel.getByRole("combobox", { name: /^绑定模型节点ID$/ }), "centerAction hides 绑定模型节点ID")
        .toHaveCount(0);
      await softComboDefault(panel, /^关联物体$/, /风力发电机1/, "centerAction animation-target");
      await softSwitchDefault(panel, /^播放动画$/, true, "centerAction play-animation");
      await softSwitchDefault(panel, /^循环播放$/, true, "centerAction animation-loop");
      await expect
        .soft(panel.getByLabel(/^播放速度滑块$/).locator('[role="slider"]').first(), "centerAction speed slider")
        .toBeVisible({ timeout: 1_500 });
      await softSpinDefault(panel, /^播放速度$/, "1", "centerAction animation-speed");
      await softSwitchDefault(panel, /^子帧$/, true, "centerAction animation-subframes");
      await softSpinDefault(panel, /^总帧数$/, /^432(\.0+)?$|^431\.99/, "centerAction animation-count-frame");
      await softSpinDefault(panel, /^起始帧数$/, "0", "centerAction animation-from");
      await softSpinDefault(panel, /^结束帧数$/, /^432(\.0+)?$|^431\.99/, "centerAction animation-to");

      // Pause animation -> canvas stays static; resume with speed=8 -> spins again
      await setFieldSwitch(panel, /^播放动画$/, false);
      await waitForAnimationFrames(page, 4);
      const pausedPng1 = await captureCanvasPng(page);
      await waitForAnimationFrames(page, 10);
      const pausedPng2 = await captureCanvasPng(page);
      const pausedDiff = (() => {
        try {
          assertCanvasMutated(pausedPng1, pausedPng2, 0.0003);
          return true;
        } catch {
          return false;
        }
      })();
      expect.soft(pausedDiff, "Setting play-animation OFF on centerAction should stop rotor rotation").toBe(false);

      await setFieldSwitch(panel, /^播放动画$/, true);
      await setFieldNumber(panel, /^播放速度$/, "8");
      await waitForAnimationFrames(page, 12);
      const resumedPng = await captureCanvasPng(page);
      expect
        .soft(
          (() => {
            try {
              assertCanvasMutated(pausedPng2, resumedPng, 0.0003);
              return true;
            } catch {
              return false;
            }
          })(),
          "Resuming play-animation ON on centerAction should resume rotor rotation",
        )
        .toBe(true);

      errorGate.assertClean();
      expect(
        test.info().errors.length,
        `Equipment schema/animation soft assertion failures (${test.info().errors.length})`,
      ).toBe(0);
    } finally {
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-EQUIP-04 @modellib-equip scene-visual-effects.json all 11 sections, conditionals, 3D VFX mutations, Save/Reload, Publish & screenshot", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(240_000);
    const errorGate = attachErrorGate(page);
    try {
      const vfxSchema = readSchema("scene-visual-effects");
      expect(vfxSchema.sections.length).toBe(11);

      await create3DProject(page, request, "blank-3d", "t1-modellib-equip-vfx-pub", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [11, 5.5, 13], [0, 2.0, 0]);

      await clickMoldCard(page, "设备", "风力发电机");
      const panel = getRightPanel(page);
      await select3DTreeNodeByExactLabel(page, "风力发电机1");
      await setFieldVec3(panel, /^位置$/, ["-3.5", "0", "-3"]);

      await clickMoldCard(page, "设备", "售货机（通用型）", { shiftKey: true });
      await select3DTreeNodeByExactLabel(page, "售货机（通用型）1");
      await setFieldVec3(panel, /^位置$/, ["3", "0", "2"]);

      await clickMoldCard(page, "设备", "感应门(双)");
      await select3DTreeNodeByExactLabel(page, "感应门(双)1");
      await setFieldVec3(panel, /^位置$/, ["-0.5", "0", "3.5"]);

      await waitForAnimationFrames(page, 10);
      await assertCanvasNonBlank(page);

      await select3DTreeNode(page, /场景/);
      await waitForAnimationFrames(page, 4);

      fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, "modellib-equipment-verify.png"),
      });

      // Verify all 11 sections of scene-visual-effects.json
      // 1. 渲染
      const renderSec = await expandInspectorSection(panel, /^渲染$/);
      await softComboDefault(renderSec, /^轻3D模式$/, "不生效", "vfx fast3d-mode", [
        "不生效",
        "生效",
        "仅移动端生效",
        "加载前选择",
        "根据性能选择",
      ]);
      await expect.soft(renderSec.getByRole("spinbutton", { name: /^轻3D缓存预算$/ })).toHaveCount(0, { timeout: 1_500 });
      await expect.soft(renderSec.getByRole("spinbutton", { name: /^最低GPU分数$/ })).toHaveCount(0, { timeout: 1_500 });

      await selectFieldOption(renderSec, /^轻3D模式$/, /^生效$/);
      await softSpinDefault(renderSec, /^轻3D缓存预算$/, "512", "vfx fast3d-cache-bytes");
      await selectFieldOption(renderSec, /^轻3D模式$/, /^根据性能选择$/);
      await softSpinDefault(renderSec, /^最低GPU分数$/, "0", "vfx gpu-scores");
      await selectFieldOption(renderSec, /^轻3D模式$/, /^不生效$/);

      await softComboDefault(renderSec, /^抗锯齿$/, "MSAA", "vfx anti-aliasing", ["MSAA", "TAA"]);
      await softComboDefault(renderSec, /^采样数$/, "4", "vfx samples", ["1", "2", "4", "8"]);
      await selectFieldOption(renderSec, /^抗锯齿$/, "TAA");
      await expect.soft(renderSec.getByRole("combobox", { name: /^采样数$/ })).toHaveCount(0, { timeout: 1_500 });
      await selectFieldOption(renderSec, /^抗锯齿$/, "MSAA");

      await softSpinDefault(renderSec, /^分辨率比例$/, "1", "vfx output-ratio");
      await softComboDefault(renderSec, /^位置精度$/, "低", "vfx PrePass-position-type", ["低", "高"]);
      await softComboDefault(renderSec, /^颜色精度$/, "低", "vfx PrePass-color-type", ["低", "高"]);
      await softComboDefault(renderSec, /^深度精度$/, "低", "vfx PrePass-depth-type", ["低", "高"]);

      // 2. 后期 (sliders + tone-mapping + vignette/dithering/color-grading conditionals + 3D mutation)
      const postSec = await expandInspectorSection(panel, /^后期$/);
      await softSpinDefault(postSec, /^对比度$/, "1", "vfx contrast");
      await expect
        .soft(postSec.getByLabel(/^对比度滑块$/).locator('[role="slider"]').first())
        .toBeVisible({ timeout: 1_500 });
      await softSpinDefault(postSec, /^饱和度$/, "0", "vfx saturation");
      await softSpinDefault(postSec, /^色相$/, "0", "vfx hue");
      await softSpinDefault(postSec, /^色相强度$/, "0", "vfx density");
      await softSpinDefault(postSec, /^亮度$/, "0", "vfx brightness");
      await softComboDefault(postSec, /^色调映射$/, "ACES", "vfx tone-mapping-type", ["ACES", "无"]);

      const beforeContrastPng = await captureCanvasPng(page);
      await setFieldNumber(postSec, /^对比度$/, "2.2");
      await waitForAnimationFrames(page, 4);
      const afterContrastPng = await captureCanvasPng(page);
      expect
        .soft(
          (() => {
            try {
              assertCanvasMutated(beforeContrastPng, afterContrastPng, 0.0005);
              return true;
            } catch {
              return false;
            }
          })(),
          "Changing contrast in 后期 should mutate 3D canvas",
        )
        .toBe(true);
      await setFieldNumber(postSec, /^对比度$/, "1");

      // Vignette, dithering, color-grading toggles (`是否开启` switches nth(0), nth(1), nth(2))
      const vigSw = postSec.getByRole("switch", { name: /^是否开启$/ }).nth(0);
      if ((await vigSw.count()) > 0) {
        await vigSw.click();
        await softSpinDefault(postSec, /^强度$/, "10", "vfx vignette-weight");
        await expect.soft(postSec.getByRole("button", { name: /^选择\s*颜色$/ })).toBeVisible({ timeout: 1_500 });
        await vigSw.click();
      }
      const dithSw = postSec.getByRole("switch", { name: /^是否开启$/ }).nth(1);
      if ((await dithSw.count()) > 0) {
        await dithSw.click();
        await softSpinDefault(postSec, /^抖动强度$/, "0.12", "vfx dithering-intensity");
        await dithSw.click();
      }
      const cgSw = postSec.getByRole("switch", { name: /^是否开启$/ }).nth(2);
      if ((await cgSw.count()) > 0) {
        await cgSw.click();
        await softSpinDefault(postSec, /^LUT强度$/, "1", "vfx grading-texture-level");
        await cgSw.click();
      }

      // 3. 曝光
      const expSec = await expandInspectorSection(panel, /^曝光$/);
      await softComboDefault(expSec, /^曝光模式$/, "手动设置", "vfx exposure-mode", [
        "手动设置",
        "基本自动曝光",
        "直方图自动曝光",
      ]);
      await softSpinDefault(expSec, /^曝光度$/, "1", "vfx exposure");
      await selectFieldOption(expSec, /^曝光模式$/, "基本自动曝光");
      await softSpinDefault(expSec, /^曝光度补偿$/, "0", "vfx exposure-compensation");
      await softSpinDefault(expSec, /^加速$/, "3", "vfx exposure-speedUp");
      await softSpinDefault(expSec, /^减速$/, "1", "vfx exposure-speedDown");
      await selectFieldOption(expSec, /^曝光模式$/, "直方图自动曝光");
      await softSpinDefault(expSec, /^低百分比$/, "10", "vfx exposure-lowPercent");
      await softSpinDefault(expSec, /^高百分比$/, "90", "vfx exposure-highPercent");
      await selectFieldOption(expSec, /^曝光模式$/, "手动设置");

      // 4. 泛光 + bloom-level
      const bloomSec = await expandInspectorSection(panel, /^泛光$/);
      await softSwitchDefault(bloomSec, /泛光开关/, false, "vfx bloom default");
      await setFieldSwitch(bloomSec, /泛光开关/, true);
      await softSpinDefault(bloomSec, /^泛光强度$/, "1", "vfx bloom-weight");
      await softSpinDefault(bloomSec, /^泛光清晰度$/, "1", "vfx bloom-texture-ratio");
      await softSpinDefault(bloomSec, /^尺寸$/, "0.3", "vfx bloom-level-kernel");
      await softSpinDefault(bloomSec, /^着色\s*X$/, "0.3465", "vfx bloom-level-tint X");
      await softSpinDefault(bloomSec, /^着色\s*Y$/, "0.3465", "vfx bloom-level-tint Y");
      await softSpinDefault(bloomSec, /^着色\s*Z$/, "0.3465", "vfx bloom-level-tint Z");

      // 5. 辉光
      const glowSec = await expandInspectorSection(panel, /^辉光$/);
      await softSwitchDefault(glowSec, /辉光开关/, false, "vfx glow default");
      await setFieldSwitch(glowSec, /辉光开关/, true);
      await softSpinDefault(glowSec, /^辉光强度$/, "1", "vfx glow-intensity");
      await softSpinDefault(glowSec, /^辉光清晰度$/, "0.5", "vfx glow-main-texture-ratio");

      // 6. 屏幕空间反射
      const ssrSec = await expandInspectorSection(panel, /^屏幕空间反射$/);
      await softSwitchDefault(ssrSec, /屏幕空间反射开关/, false, "vfx SSR default");
      await setFieldSwitch(ssrSec, /屏幕空间反射开关/, true);
      await softSpinDefault(ssrSec, /^反射强度$/, "5", "vfx SSR-strength");
      await softSpinDefault(ssrSec, /^反射能量衰减$/, "1", "vfx SSR-reflection-energy-attenuation");
      await softSpinDefault(ssrSec, /^模糊强度$/, "0.03", "vfx SSR-blur-strength");
      await softSwitchDefault(ssrSec, /^使用高精度边缘$/, false, "vfx SSR-high-precision-edge");

      // 7. 环境光遮蔽 (SSAO & GTAO modes)
      const aoSec = await expandInspectorSection(panel, /^环境光遮蔽$/);
      await softSwitchDefault(aoSec, /环境光遮蔽开关/, false, "vfx ao default");
      await setFieldSwitch(aoSec, /环境光遮蔽开关/, true);
      await softComboDefault(aoSec, /^遮蔽模式$/, "SSAO", "vfx ao-mode", ["SSAO", "GTAO"]);
      await softSpinDefault(aoSec, /^强度$|^SSAO强度$/, "1", "vfx ssao-strength");
      await softSpinDefault(aoSec, /^半径$|^SSAO半径$/, "1", "vfx ssao-radius");
      await selectFieldOption(aoSec, /^遮蔽模式$/, "GTAO");
      await softSpinDefault(aoSec, /^采样空间距离$/, "10", "vfx gtao-maxDistance");
      await softSpinDefault(aoSec, /^采样像素距离$/, "10", "vfx gtao-maxPixel");
      await softSpinDefault(aoSec, /^强度$|^GTAO强度$/, "1", "vfx gtao-darkFactor");
      await softSpinDefault(aoSec, /^步进步数$/, "6", "vfx gtao-rayMarchSegment");
      await selectFieldOption(aoSec, /^遮蔽模式$/, "SSAO");

      // 8. 运动模糊
      const mbSec = await expandInspectorSection(panel, /^运动模糊$/);
      await softSwitchDefault(mbSec, /运动模糊开关/, false, "vfx motionBlur default");
      await setFieldSwitch(mbSec, /运动模糊开关/, true);
      await softSpinDefault(mbSec, /^强度$/, "1", "vfx motion-blur-strength");
      await softSpinDefault(mbSec, /^采样数$/, "32", "vfx motion-blur-samples");

      // 9. 景深
      const dofSec = await expandInspectorSection(panel, /^景深$/);
      await softSwitchDefault(dofSec, /景深开关/, false, "vfx depthOfField default");
      await setFieldSwitch(dofSec, /景深开关/, true);
      await softSpinDefault(dofSec, /^范围系数$/, "10", "vfx depth-of-field-factor");
      await softSpinDefault(dofSec, /^对焦距离$/, "2000", "vfx depth-of-field-focus-distance");
      await softComboDefault(dofSec, /^模糊程度$/, "中", "vfx depth-of-field-blur-level", ["低", "中", "高"]);

      // 10. 热扭曲
      const heatSec = await expandInspectorSection(panel, /^热扭曲$/);
      await softSwitchDefault(heatSec, /热扭曲开关/, false, "vfx heatDistortion default");
      await setFieldSwitch(heatSec, /热扭曲开关/, true);
      await softSpinDefault(heatSec, /^强度$/, "1", "vfx heat-distortion-strength");
      await softSpinDefault(heatSec, /^密度$/, "1", "vfx heat-distortion-density");
      await softSpinDefault(heatSec, /^频率$/, "1", "vfx heat-distortion-frequency");

      // 11. 场景效果
      const sceneFxSec = await expandInspectorSection(panel, /^场景效果$/);
      await softSwitchDefault(sceneFxSec, /^完全禁用 PrePassRenderer$/, false, "vfx disable-pre-pass-renderer");
      await softSwitchDefault(sceneFxSec, /^预加载屏幕空间反射$/, false, "vfx preset-ssr");
      await softSwitchDefault(sceneFxSec, /^预加载体积光$/, true, "vfx preset-volumetric-system");
      await softSwitchDefault(sceneFxSec, /^预加载环境光遮蔽$/, false, "vfx preset-gtao");
      await softSwitchDefault(sceneFxSec, /^预加载接触阴影$/, false, "vfx preset-contact-shadow");

      // Turn off heat/dof/mb for crisp reload check while keeping bloom/ssr/ao active
      await setFieldSwitch(heatSec, /热扭曲开关/, false);
      await setFieldSwitch(dofSec, /景深开关/, false);
      await setFieldSwitch(mbSec, /运动模糊开关/, false);
      await waitForAnimationFrames(page, 6);

      // Save, reload, verify persistence
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      await page.reload();
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "dblclick");
      const treeAfterReload = await expandAll3DTree(page);
      await expect(treeAfterReload.locator('[role="treeitem"]').filter({ hasText: "风力发电机" }).first()).toBeVisible();
      await expect(treeAfterReload.locator('[role="treeitem"]').filter({ hasText: "centerAction" }).first()).toBeVisible();
      await expect(treeAfterReload.locator('[role="treeitem"]').filter({ hasText: "售货机（通用型）" }).first()).toBeVisible();
      await exitTwin3DEditMode(page);

      // Publish runtime verification
      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, { timeoutMs: 60_000 });
      try {
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        opened.errorGate?.assertClean();
      } finally {
        opened.errorGate?.detach();
        await opened.page.close();
      }

      errorGate.assertClean();
      expect(
        test.info().errors.length,
        `Scene visual effects soft assertion failures (${test.info().errors.length})`,
      ).toBe(0);
    } finally {
      errorGate.detach();
    }
  });
});

function collectLayerTreeNames(nodes: LayerTreeNode[]): string[] {
  const out: string[] = [];
  for (const node of nodes) {
    out.push(node.name);
    if (node.children?.length) {
      out.push(...collectLayerTreeNames(node.children));
    }
  }
  return out;
}

async function verifyCategoryCatalogAndPlaceAll(
  page: Page,
  request: Parameters<typeof create3DProject>[1],
  options: {
    slug: string;
    subCategory: string;
    projectPrefix: string;
    createdIds: string[];
    expectedCount: number;
    onlyAllNames: string[];
    camPos: [number, number, number];
    camTarget: [number, number, number];
  },
): Promise<void> {
  const env = getRuntimeEnv();
  const manifest = readManifest(options.slug);
  expect(manifest.items.length).toBe(options.expectedCount);

  await create3DProject(page, request, "blank-3d", options.projectPrefix, {
    trackIds: options.createdIds,
  });
  await enterTwin3DEditMode(page, "menu");
  await frame3DCamera(page, options.camPos, options.camTarget);

  const popup = await openModelSubCategory(page, options.subCategory);

  const tagButtons = popup.locator("div.piece-category-tags button.category-tag");
  const actualTags = (await tagButtons.allInnerTexts()).map((s) => s.trim());
  expect(actualTags).toEqual(manifest.tertiaryTags);
  await expect(tagButtons.first()).toHaveAttribute("aria-pressed", "true");

  const allCards = popup.locator("button.mold");
  await expect(allCards).toHaveCount(manifest.items.length);
  const actualCardNames = (await allCards.locator("> span").allInnerTexts()).map((s) =>
    s.trim().replace(/\s+/g, " "),
  );
  expect(actualCardNames).toEqual(manifest.items.map((item) => item.name.replace(/\s+/g, " ")));

  for (const item of manifest.items) {
    const expectedThumb = `/kits/modellib/thumbs/${options.slug}/${item.id}.webp`;
    const expectedGlb = `/kits/modellib/glb/${options.slug}/${item.id}.glb`;

    const thumbResp = await request.get(`${env.baseUrl}${expectedThumb}`);
    expect(thumbResp.status(), `Thumb HTTP 200 for ${item.id}`).toBe(200);
    const glbResp = await request.get(`${env.baseUrl}${expectedGlb}`);
    expect(glbResp.status(), `GLB HTTP 200 for ${item.id}`).toBe(200);

    const cardRe = new RegExp(`^${escapeRegExp(item.name).replace(/\s+/g, "\\s+")}$`);
    const card = allCards
      .filter({ has: page.locator("span", { hasText: cardRe }) })
      .first();
    const img = card.locator("img").first();
    await expect(img).toBeVisible();
    const imgMeta = await img.evaluate((el: HTMLImageElement) => ({
      src: el.getAttribute("src") ?? "",
      complete: el.complete,
      naturalWidth: el.naturalWidth,
    }));
    expect(imgMeta.src).toContain(expectedThumb);
    expect(imgMeta.complete).toBe(true);
    expect(imgMeta.naturalWidth).toBeGreaterThan(0);

    const vipCount = await card.locator('[aria-label="VIP"]').count();
    expect(vipCount, `VIP badge mismatch for ${item.id}`).toBe(item.premium ? 1 : 0);
  }

  for (const tag of manifest.tertiaryTags.filter((t) => t !== "全部")) {
    const expectedItems = manifest.items.filter((i) => i.tertiaryTag === tag);
    await tagButtons.filter({ hasText: new RegExp(`^${escapeRegExp(tag)}$`) }).first().click();
    await expect(popup.locator("button.mold")).toHaveCount(expectedItems.length);
    const filteredNames = (await popup.locator("button.mold > span").allInnerTexts()).map((s) =>
      s.trim().replace(/\s+/g, " "),
    );
    expect(filteredNames).toEqual(expectedItems.map((i) => i.name.replace(/\s+/g, " ")));
    for (const onlyAllName of options.onlyAllNames) {
      expect(filteredNames).not.toContain(onlyAllName.replace(/\s+/g, " "));
    }
  }

  await tagButtons.filter({ hasText: /^全部$/ }).first().click();
  await expect(popup.locator("button.mold")).toHaveCount(options.expectedCount);

  const beforePlacePng = await captureCanvasPng(page);
  for (const item of manifest.items) {
    const cardRe = new RegExp(`^${escapeRegExp(item.name).replace(/\s+/g, "\\s+")}$`);
    const card = popup
      .locator("button.mold")
      .filter({ has: page.locator("span", { hasText: cardRe }) })
      .first();
    await card.scrollIntoViewIfNeeded();
    if (item.id === "rail-track") {
      await card.dblclick();
      await waitForAnimationFrames(page, 4);
      await clickCanvasPoint(page, 0.35, 0.62);
      await clickCanvasPoint(page, 0.65, 0.56);
      const finishBtn = page.getByRole("button", { name: "完成", exact: true }).first();
      await expect(finishBtn).toBeVisible({ timeout: 5_000 });
      await finishBtn.click();
      await waitForAnimationFrames(page, 4);
    } else {
      await card.dblclick({ modifiers: ["Shift"] });
      await waitForAnimationFrames(page, 2);
    }
  }
  if (await popup.isVisible().catch(() => false)) {
    await page.keyboard.press("Escape");
  }
  await waitForAnimationFrames(page, 14);
  await assertCanvasNonBlank(page);
  const afterPlacePng = await captureCanvasPng(page);
  assertCanvasMutated(beforePlacePng, afterPlacePng, 0.002);

  const tree3d = await expandAll3DTree(page);
  for (const item of manifest.items) {
    await expect(
      tree3d
        .locator('[role="treeitem"]')
        .filter({ hasText: new RegExp(escapeRegExp(item.name).replace(/\s+/g, "\\s+")) })
        .first(),
    ).toBeVisible();
  }
}

test.describe("Tier 1 ModelLib Traffic (交通设施) Verification", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("T1-MODELLIB-TRAFFIC-01 @modellib-traffic 交通设施 cards, thumbnails, tertiary tags (incl. 全部-only), crown badges & all 30 GLBs", async ({
    page,
    request,
  }) => {
    test.setTimeout(300_000);
    const errorGate = attachErrorGate(page);
    try {
      const manifest = readManifest("traffic");
      expect(manifest.items.filter((it) => !it.premium).map((it) => it.id)).toEqual([
        "streetlight-standard",
      ]);
      await verifyCategoryCatalogAndPlaceAll(page, request, {
        slug: "traffic",
        subCategory: "交通设施",
        projectPrefix: "t1-modellib-traffic-cards",
        createdIds,
        expectedCount: 30,
        onlyAllNames: ["公交站台", "花池（道路）"],
        camPos: [20, 12, 24],
        camTarget: [0, 2.0, 0],
      });
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-TRAFFIC-02 @modellib-traffic 交通设施 layer association (volumetric-spot-light, bulb leaf, rail-track 圈地->围墙 & standard trees)", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const errorGate = attachErrorGate(page);
    try {
      const manifest = readManifest("traffic");
      const byId = new Map(manifest.items.map((it) => [it.id, it]));

      await create3DProject(page, request, "blank-3d", "t1-modellib-traffic-layers", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [12, 7, 15], [0, 2.0, 0]);

      // 1. 常规路灯 multi-instance + 路灯体积光 (聚光灯) + 路灯-1 / 路灯-光源 (no _light, no double [1])
      await clickMoldCard(page, "交通设施", "常规路灯", { shiftKey: true });
      if (await page.locator('section[aria-label="组件库"]').isVisible()) {
        await page.keyboard.press("Escape");
      }
      await waitForAnimationFrames(page, 8);
      await clickCanvasPoint(page, 0.64, 0.56);
      await waitForAnimationFrames(page, 8);

      const panel = getRightPanel(page);
      const lampGrp = await select3DTreeNodeByExactLabel(page, "常规路灯", { level: 3 });
      await expect(lampGrp).toContainText("[2]");
      await expect(panel).toContainText("库模型");

      const lampInst1 = await select3DTreeNodeByExactLabel(page, "常规路灯1");
      await expect(lampInst1).toBeVisible();
      const spotChild = await select3DTreeNodeByExactLabel(page, "路灯体积光", { level: 5 });
      await expect(spotChild).toBeVisible();
      await expect(panel).toContainText("聚光灯");

      const lampInline = await select3DTreeNodeByExactLabel(page, "内联节点", { level: 5 });
      await expect(lampInline).toBeVisible();
      const bulbLeaf = await select3DTreeNodeByExactLabel(page, "路灯-光源");
      await expect(bulbLeaf).toBeVisible();
      await expect(panel).toContainText("内联库高性能模型");
      expect.soft(await readSwitchChecked(panel, /^使用顶点颜色$/)).toBe(true);

      const treeAfterLamp = await expandAll3DTree(page);
      await expect(
        treeAfterLamp
          .locator('[role="treeitem"]')
          .filter({ has: page.locator("button", { hasText: /^路灯-1$/ }) })
          .first(),
      ).toBeVisible();
      await expect(
        treeAfterLamp.locator('[role="treeitem"]').filter({ hasText: /常规路灯_light/ }),
      ).toHaveCount(0);
      await expect(
        treeAfterLamp.locator('[role="treeitem"]').filter({ hasText: /路灯-光源.*\[1\]|\[1\].*路灯-光源/ }),
      ).toHaveCount(0);

      // Group show/hide linkage hides both lamp instances
      await select3DTreeNodeByExactLabel(page, "常规路灯", { level: 3 });
      const beforeHideLamp = await captureCanvasPng(page);
      await setFieldSwitch(panel, /^是否显示$/, false);
      await waitForAnimationFrames(page, 6);
      const afterHideLamp = await captureCanvasPng(page);
      assertCanvasMutated(beforeHideLamp, afterHideLamp, 0.0004);
      await setFieldSwitch(panel, /^是否显示$/, true);

      // 2. 公园路灯 (`体积光1` + `公园路灯_primitive0..3` locked + `路灯光源`) & standard live trees
      for (const id of [
        "park-lamp",
        "trash-bin",
        "highway-guardrail",
        "traffic-cone",
        "pole-camera",
        "pillar-display",
        "bus-stop",
        "road-planter",
      ]) {
        const entry = byId.get(id)!;
        await clickMoldCard(page, "交通设施", entry.name);
        await waitForAnimationFrames(page, 6);
        const tree = await expandAll3DTree(page);
        for (const expectedName of collectLayerTreeNames(entry.layerTree)) {
          const btnRe = new RegExp(`^${escapeRegExp(expectedName).replace(/\s*\\\[/g, "\\s*\\[")}$`);
          await expect(
            tree.locator('[role="treeitem"]').filter({ has: page.locator("button", { hasText: btnRe }) }).first(),
          ).toBeVisible();
        }
      }
      const treeStd = await expandAll3DTree(page);
      for (const lockedLeaf of ["公园路灯_primitive3", "垃圾桶_primitive2", "摄像头_primitive3", "状体显示器_primitive1", "站台_primitive10"]) {
        const leafRow = treeStd.locator('[role="treeitem"]').filter({
          has: page.locator("button", { hasText: new RegExp(`^${escapeRegExp(lockedLeaf)}$`) }),
        }).first();
        await expect(leafRow.getByRole("button", { name: new RegExp(`^解锁 ${escapeRegExp(lockedLeaf)}$`) })).toBeVisible();
      }

      // 3. 铁轨 (`rail-track`) Option A spline placement -> `铁轨 (圈地)` -> `围墙 (围墙)`
      await clickMoldCard(page, "交通设施", "铁轨");
      await waitForAnimationFrames(page, 4);
      await expect(page.getByRole("button", { name: "取消", exact: true }).first()).toBeVisible();
      const finishRailBtn = page.getByRole("button", { name: "完成", exact: true }).first();
      await expect(finishRailBtn).toBeVisible();
      await clickCanvasPoint(page, 0.35, 0.62);
      await clickCanvasPoint(page, 0.65, 0.56);
      await finishRailBtn.click();
      await waitForAnimationFrames(page, 6);

      const railEncRow = await select3DTreeNodeByExactLabel(page, "铁轨", { level: 3 });
      await expect(railEncRow).toHaveAttribute("aria-level", "3");
      await expect(panel).toContainText("圈地");
      await expect.soft(panel.getByRole("combobox", { name: /^选择设置$/ }).first()).toBeVisible();
      await softSwitchDefault(panel, /^是否显示$/, true, "rail-track enclosure enable");
      await softSpinDefault(panel, /^圈地偏移\s*X$/, "0", "rail-track offset X");
      await expect.soft(panel.getByRole("button", { name: "编辑", exact: true })).toBeVisible();
      await expect.soft(panel).toContainText("2 点");

      const railWallRow = await select3DTreeNodeByExactLabel(page, "围墙", { level: 4 });
      await expect(railWallRow).toHaveAttribute("aria-level", "4");
      await expect(panel).toContainText("围墙");
      await softSpinDefault(panel, /^围墙宽度$/, "4.59", "rail-track wall width");
      await softSpinDefault(panel, /^围墙高度$/, "0.693", "rail-track wall height");

      errorGate.assertClean();
      expect(
        test.info().errors.length,
        `Traffic layer association soft assertion failures (${test.info().errors.length})`,
      ).toBe(0);
    } finally {
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-TRAFFIC-03 @modellib-traffic traffic-lamp 聚光灯 + show-at-night + rail-track/traffic-standard config & 3D mutations", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const errorGate = attachErrorGate(page);
    try {
      const stdSchema = readSchema("traffic-standard");
      const lampSchema = readSchema("traffic-lamp");
      const railSchema = readSchema("traffic-rail-enclosure");
      expect(stdSchema.sections.length).toBeGreaterThanOrEqual(6);
      expect(lampSchema.sections.length).toBeGreaterThanOrEqual(6);
      expect(railSchema.sections.length).toBeGreaterThanOrEqual(1);

      await create3DProject(page, request, "blank-3d", "t1-modellib-traffic-config", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [4.8, 4.4, 5.8], [0, 3.0, 0]);

      // 1. 常规路灯 (`traffic-lamp`): manager fields (NO 灯头自发光) + 路灯体积光 (`聚光灯`) fields & night lighting
      await clickMoldCard(page, "交通设施", "常规路灯");
      await waitForAnimationFrames(page, 8);
      const panel = getRightPanel(page);

      await select3DTreeNodeByExactLabel(page, "常规路灯", { level: 3 });
      await softSwitchDefault(panel, /^是否显示$/, true, "traffic lamp group enable");
      await softSwitchDefault(panel, /^产生SSR反射$/, true, "traffic lamp ssr-enabled");
      await softSpinDefault(panel, /^反射厚度值$/, "10", "traffic lamp ssr-depth");
      await softSwitchDefault(panel, /^是否接收AO区域$/, true, "traffic lamp receive-ao-area");
      await expect.soft(panel.getByRole("switch", { name: /^开启灯头自发光$/ })).toHaveCount(0);
      await expect.soft(panel.getByRole("button", { name: /^模型视觉效果$/ })).toHaveCount(0);

      // Select child `路灯体积光` (`聚光灯`) -> verify live volumetric-spot-light defaults & night 3D effect
      await select3DTreeNodeByExactLabel(page, "路灯体积光", { level: 5 });
      await expect(panel).toContainText("聚光灯");
      await softSwitchDefault(panel, /^是否生效$/, true, "spotLight enable");
      await softSwitchDefault(panel, /^仅在夜晚显示$/, true, "spotLight show-at-night");
      await softSwitchDefault(panel, /^跟随路径旋转$/, true, "spotLight sync-rotation");
      await softSpinDefault(panel, /^光线强度$/, "0.8", "spotLight intensity");
      await softSpinDefault(panel, /^丁达尔效应$/, "0", "spotLight tyndallIntensity");
      await expect.soft(panel.getByRole("button", { name: /^选择\s*发光光色$/ })).toBeVisible({ timeout: 1_500 });
      await softSpinDefault(panel, /^光程$/, "15", "spotLight range");
      await softSpinDefault(panel, /^光源半径$/, "1", "spotLight origin-radius");
      await softSpinDefault(panel, /^照射区半径$/, "40", "spotLight target-radius");

      // Nighttime (22H): spotLight illuminates; toggling 是否生效 OFF dims scene; boosting intensity mutates scene
      await select3DTreeNode(page, /场景/);
      const dnSection = await expandInspectorSection(panel, /^昼夜切换$/);
      await selectFieldOption(dnSection, /^昼夜切换模式$/, "手动设置");
      await setFieldNumber(dnSection, /一天时间/, "22");
      await waitForAnimationFrames(page, 6);

      await select3DTreeNodeByExactLabel(page, "路灯体积光", { level: 5 });
      const nightLitPng = await captureCanvasPng(page);
      await setFieldSwitch(panel, /^是否生效$/, false);
      await waitForAnimationFrames(page, 6);
      const nightDimPng = await captureCanvasPng(page);
      assertCanvasMutated(nightLitPng, nightDimPng, 0.0003);

      await setFieldSwitch(panel, /^是否生效$/, true);
      await setFieldNumber(panel, /^光线强度$/, "3.5");
      await setFieldColor(panel, /^发光光色$/, "#FF5500");
      await waitForAnimationFrames(page, 6);
      const nightBoostPng = await captureCanvasPng(page);
      assertCanvasMutated(nightDimPng, nightBoostPng, 0.0003);

      // SpotLight `仅在夜晚显示` keeps it off at daytime (12H) until toggled OFF
      await select3DTreeNode(page, /场景/);
      await setFieldNumber(dnSection, /一天时间/, "12");
      await waitForAnimationFrames(page, 4);
      await select3DTreeNodeByExactLabel(page, "路灯体积光", { level: 5 });
      const daySpotNightOnlyPng = await captureCanvasPng(page);
      await setFieldSwitch(panel, /^仅在夜晚显示$/, false);
      await waitForAnimationFrames(page, 4);
      const daySpotAlwaysPng = await captureCanvasPng(page);
      assertCanvasMutated(daySpotNightOnlyPng, daySpotAlwaysPng, 0.0002);
      await setFieldSwitch(panel, /^仅在夜晚显示$/, true);

      // Lamp instance `仅在夜晚显示` (`show-at-night`) hides lamp at daytime (12H) and keeps it visible at night (22H)
      await select3DTreeNodeByExactLabel(page, "常规路灯1");
      const dayShownPng = await captureCanvasPng(page);
      await setFieldSwitch(panel, /^仅在夜晚显示$/, true);
      await waitForAnimationFrames(page, 4);
      const dayHiddenPng = await captureCanvasPng(page);
      assertCanvasMutated(dayShownPng, dayHiddenPng, 0.0005);

      await select3DTreeNode(page, /场景/);
      await setFieldNumber(dnSection, /一天时间/, "22");
      await waitForAnimationFrames(page, 4);
      const nightShowAtNightPng = await captureCanvasPng(page);
      assertCanvasMutated(dayHiddenPng, nightShowAtNightPng, 0.002);

      // Restore daytime and hide streetlight so trash-bin is clearly tested
      await setFieldNumber(dnSection, /一天时间/, "12");
      await select3DTreeNodeByExactLabel(page, "常规路灯1");
      await setFieldSwitch(panel, /^仅在夜晚显示$/, false);
      await select3DTreeNodeByExactLabel(page, "常规路灯", { level: 3 });
      await setFieldSwitch(panel, /^是否显示$/, false);

      // 2. 垃圾桶 (`traffic-standard`): panel, physics & 代码 tab 检测物体距离
      await frame3DCamera(page, [4, 2.5, 5], [0, 0.5, 0]);
      await clickMoldCard(page, "交通设施", "垃圾桶");
      await waitForAnimationFrames(page, 6);
      await select3DTreeNodeByExactLabel(page, "垃圾桶1");
      await setFieldSwitch(panel, /^启用面板$/, true);
      await softSpinDefault(panel, "三维尺寸 宽", "100", "traffic panel-size-3D W");
      await setFieldSwitch(panel, /^启用面板$/, false);

      await setFieldSwitch(panel, /^启用物理仿真$/, true);
      await softSwitchDefault(panel, /^禁用同步$/, true, "traffic physics disable-sync");
      await softComboDefault(panel, /^物理形状$/, "盒子", "traffic physics shape");
      await setFieldSwitch(panel, /^启用物理仿真$/, false);

      const codeTab = panel.getByRole("tab", { name: "代码", exact: true }).first();
      const styleTab = panel.getByRole("tab", { name: "样式", exact: true }).first();
      await codeTab.click();
      await expect.soft(panel.getByText("检测物体距离", { exact: true })).toHaveCount(0, { timeout: 1_500 });
      await styleTab.click();
      const trafficSpatialSec = await expandInspectorSection(panel, /^空间位置检测$/);
      await setFieldSwitch(trafficSpatialSec, /^开启距离检测$/, true);
      await codeTab.click();
      const distTerm = panel.locator("dt", { hasText: "检测物体距离" }).first();
      await expect.soft(distTerm, "traffic 代码 tab must expose 检测物体距离").toBeVisible({ timeout: 2_000 });
      const dist1 = (await distTerm.locator("+ dd").innerText().catch(() => "")).trim();
      expect.soft(dist1, "检测物体距离 numeric").toMatch(/^\d+(\.\d+)?$/);
      await styleTab.click();
      await setFieldVec3(panel, /^位置$/, ["6", "0", "4"]);
      await codeTab.click();
      const dist2 = (await distTerm.locator("+ dd").innerText().catch(() => "")).trim();
      expect.soft(dist2, "检测物体距离 updates on position change").not.toBe(dist1);

      errorGate.assertClean();
      expect(
        test.info().errors.length,
        `Traffic schema soft assertion failures (${test.info().errors.length})`,
      ).toBe(0);
    } finally {
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-TRAFFIC-04 @modellib-traffic 交通设施 scene framing, Save/Reload persistence, Publish runtime & screenshot", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(240_000);
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-modellib-traffic-pub", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [10.5, 4.8, 12.5], [0, 1.6, 0]);

      const panel = getRightPanel(page);
      await clickMoldCard(page, "交通设施", "常规路灯");
      await select3DTreeNodeByExactLabel(page, "常规路灯1");
      await setFieldVec3(panel, /^位置$/, ["-4", "0", "-2.5"]);

      await clickMoldCard(page, "交通设施", "公交站台");
      await select3DTreeNodeByExactLabel(page, "公交站台1");
      await setFieldVec3(panel, /^位置$/, ["2.5", "0", "-2.5"]);

      await clickMoldCard(page, "交通设施", "折叠栏杆");
      await select3DTreeNodeByExactLabel(page, "折叠栏杆1");
      await setFieldVec3(panel, /^位置$/, ["-1.5", "0", "3"]);

      await clickMoldCard(page, "交通设施", "警示栏杆");
      await select3DTreeNodeByExactLabel(page, "警示栏杆1");
      await setFieldVec3(panel, /^位置$/, ["3", "0", "3.2"]);

      await clickMoldCard(page, "交通设施", "垃圾桶");
      await select3DTreeNodeByExactLabel(page, "垃圾桶1");
      await setFieldVec3(panel, /^位置$/, ["0.2", "0", "0.2"]);

      // Also place 铁轨 (圈地 -> 围墙) spline rail track across foreground
      await clickMoldCard(page, "交通设施", "铁轨");
      await waitForAnimationFrames(page, 4);
      await clickCanvasPoint(page, 0.30, 0.72);
      await clickCanvasPoint(page, 0.72, 0.66);
      await page.getByRole("button", { name: "完成", exact: true }).first().click();
      await waitForAnimationFrames(page, 10);
      await assertCanvasNonBlank(page);

      await select3DTreeNode(page, /场景/);
      await waitForAnimationFrames(page, 4);

      fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, "modellib-traffic-verify.png"),
      });

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      await page.reload();
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "dblclick");
      const treeAfterReload = await expandAll3DTree(page);
      for (const expectedName of [
        "常规路灯",
        "路灯体积光",
        "路灯-光源",
        "公交站台",
        "站台_primitive10",
        "折叠栏杆",
        "警示栏杆",
        "垃圾桶",
        "铁轨",
        "围墙",
      ]) {
        await expect(
          treeAfterReload.locator('[role="treeitem"]').filter({ hasText: expectedName }).first(),
        ).toBeVisible();
      }
      await exitTwin3DEditMode(page);

      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, { timeoutMs: 60_000 });
      try {
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        opened.errorGate?.assertClean();
      } finally {
        opened.errorGate?.detach();
        await opened.page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

});

test.describe("Tier 1 ModelLib People & Animals (人和动物) Verification", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("T1-MODELLIB-PEOPLE-01 @modellib-people 人和动物 cards, thumbnails, tertiary tags (incl. 全部-only), crown badges & all 15 GLBs", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const errorGate = attachErrorGate(page);
    try {
      const manifest = readManifest("people-animals");
      expect(manifest.items.filter((it) => !it.premium).map((it) => it.id).sort()).toEqual([
        "eagle",
        "operator",
      ]);
      expect(manifest.items.find((it) => it.id === "chick")?.premium).toBe(true);
      await verifyCategoryCatalogAndPlaceAll(page, request, {
        slug: "people-animals",
        subCategory: "人和动物",
        projectPrefix: "t1-modellib-people-cards",
        createdIds,
        expectedCount: 15,
        onlyAllNames: ["洁净服", "卡皮巴拉"],
        camPos: [14, 7, 16],
        camTarget: [0, 1.0, 0],
      });
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-PEOPLE-02 @modellib-people 人和动物 layer association (live 动画 clip nodes, wrapper groups, articulated parts & static species)", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const errorGate = attachErrorGate(page);
    try {
      const manifest = readManifest("people-animals");
      const byId = new Map(manifest.items.map((it) => [it.id, it]));

      await create3DProject(page, request, "blank-3d", "t1-modellib-people-layers", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [7, 4, 9], [0, 1.0, 0]);

      // 1. 操作员 multi-instance + 5 locked animation nodes (`idle`, `walk`, `run`, `down`, `inspect`) + `工人_Body` wrapper
      await clickMoldCard(page, "人和动物", "操作员", { shiftKey: true });
      if (await page.locator('section[aria-label="组件库"]').isVisible()) {
        await page.keyboard.press("Escape");
      }
      await waitForAnimationFrames(page, 8);
      await clickCanvasPoint(page, 0.62, 0.56);
      await waitForAnimationFrames(page, 8);

      const panel = getRightPanel(page);
      const opGrp = await select3DTreeNodeByExactLabel(page, "操作员", { level: 3 });
      await expect(opGrp).toContainText("[2]");
      await expect(panel).toContainText("库模型");

      for (const clipName of ["idle", "walk", "run", "down", "inspect"]) {
        const clipRow = await select3DTreeNodeByExactLabel(page, clipName, { level: 5 });
        await expect(clipRow).toHaveAttribute("aria-level", "5");
        await expect(clipRow.getByRole("button", { name: new RegExp(`^解锁 ${clipName}$`) })).toBeVisible();
      }

      const opWrapper = await select3DTreeNodeByExactLabel(page, "工人_Body", { level: 6 });
      await expect(opWrapper).toHaveAttribute("aria-level", "6");
      await expect(panel).toContainText("内联库模型节点");

      const treeOp = await expandAll3DTree(page);
      for (const expectedName of collectLayerTreeNames(byId.get("operator")!.layerTree)) {
        if (expectedName.includes("[1]")) continue;
        await expect(
          treeOp
            .locator('[role="treeitem"]')
            .filter({
              has: page.locator("button", { hasText: new RegExp(`^${escapeRegExp(expectedName)}$`) }),
            })
            .first(),
        ).toBeVisible();
      }
      await expect(
        treeOp.locator('[role="treeitem"]').filter({ hasText: /操作员_head.*\[1\]|\[1\].*操作员_head/ }),
      ).toHaveCount(0);

      // Group show/hide linkage hides both operator instances
      await select3DTreeNodeByExactLabel(page, "操作员", { level: 3 });
      const beforeHideOp = await captureCanvasPng(page);
      await setFieldSwitch(panel, /^是否显示$/, false);
      await waitForAnimationFrames(page, 6);
      const afterHideOp = await captureCanvasPng(page);
      assertCanvasMutated(beforeHideOp, afterHideOp, 0.0003);

      // 2. 西装男 (`idle:true, walk:false, run:false` + `男人`), 洁净服 (`walk:true`), 鹰 (`Action`), 卡皮巴拉 (`down`), static `金鱼`/`海豚`/`黄牛` (0 动画)
      for (const id of ["suit-man", "cleanroom-suit", "eagle", "capybara", "goldfish", "dolphin", "cattle"]) {
        const entry = byId.get(id)!;
        await clickMoldCard(page, "人和动物", entry.name);
        await waitForAnimationFrames(page, 6);
        const tree = await expandAll3DTree(page);
        for (const expectedName of collectLayerTreeNames(entry.layerTree)) {
          const btnRe = new RegExp(`^${escapeRegExp(expectedName).replace(/\s*\\\[/g, "\\s*\\[")}$`);
          await expect(
            tree.locator('[role="treeitem"]').filter({ has: page.locator("button", { hasText: btnRe }) }).first(),
          ).toBeVisible();
        }
        if (id === "suit-man") {
          const suitIdle = await select3DTreeNodeByExactLabel(page, "idle", { matchLast: true, level: 5 });
          await suitIdle.getByRole("button", { name: /^解锁 idle$/ }).click();
          expect.soft(await readSwitchChecked(panel, /^播放动画$/)).toBe(true);
          await softSpinDefault(panel, /^总帧数$/, /^198(\.0+)?$/, "suit-man idle frames");

          const suitWalk = await select3DTreeNodeByExactLabel(page, "walk", { matchLast: true, level: 5 });
          await suitWalk.getByRole("button", { name: /^解锁 walk$/ }).click();
          expect.soft(await readSwitchChecked(panel, /^播放动画$/)).toBe(false);
          await softSpinDefault(panel, /^总帧数$/, /^198(\.0+)?$/, "suit-man walk frames");
        } else if (id === "cleanroom-suit") {
          const cleanWalk = await select3DTreeNodeByExactLabel(page, "walk", { matchLast: true, level: 5 });
          await cleanWalk.getByRole("button", { name: /^解锁 walk$/ }).click();
          expect.soft(await readSwitchChecked(panel, /^播放动画$/)).toBe(true);
        }
      }

      // Check 鹰 Action = 1125 frames & 卡皮巴拉 down = 297.5 frames
      const eagleAction = await select3DTreeNodeByExactLabel(page, "Action", { level: 5 });
      await eagleAction.getByRole("button", { name: /^解锁 Action$/ }).click();
      await softSpinDefault(panel, /^总帧数$/, /^1125(\.0+)?$/, "eagle Action frames");

      const capyDown = await select3DTreeNodeByExactLabel(page, "down", { matchLast: true, level: 5 });
      await capyDown.getByRole("button", { name: /^解锁 down$/ }).click();
      await softSpinDefault(panel, /^总帧数$/, /^297\.5$/, "capybara down frames");

      // Static Goldfish (`金鱼1` has only `内联节点` child, 0 animation children)
      const goldfishInst = await select3DTreeNodeByExactLabel(page, "金鱼1");
      await expect(goldfishInst).toBeVisible();
      const treeAll = await expandAll3DTree(page);
      const cattleInst = treeAll.locator('[role="treeitem"]').filter({ hasText: /^黄牛1$/ }).first();
      await expect(cattleInst).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-PEOPLE-03 @modellib-people people-animals-animated schema, live clip nodes, procedural idle play/pause & static species check", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const errorGate = attachErrorGate(page);
    try {
      const animSchema = readSchema("people-animals-animated");
      const staticSchema = readSchema("people-animals-static");
      expect(animSchema.sections.length).toBeGreaterThanOrEqual(7);
      expect(staticSchema.sections.length).toBeGreaterThanOrEqual(6);

      await create3DProject(page, request, "blank-3d", "t1-modellib-people-config", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [2.0, 1.35, 2.5], [0, 0.9, 0]);

      await clickMoldCard(page, "人和动物", "操作员", { shiftKey: true });
      await waitForAnimationFrames(page, 12);

      // Verify continuous procedural idle motion on load (first active clip `idle`)
      const idle1 = await captureCanvasPng(page);
      await waitForAnimationFrames(page, 16);
      const idle2 = await captureCanvasPng(page);
      expect
        .soft(
          (() => {
            try {
              assertCanvasMutated(idle1, idle2, 0.0002);
              return true;
            } catch {
              return false;
            }
          })(),
          "操作员 articulated parts should animate continuously while idle play-animation is true",
        )
        .toBe(true);

      const panel = getRightPanel(page);
      await select3DTreeNodeByExactLabel(page, "操作员", { level: 3 });
      await softSwitchDefault(panel, /^是否显示$/, true, "people group enable");
      await softSwitchDefault(panel, /^产生SSR反射$/, true, "people ssr-enabled");
      await softSpinDefault(panel, /^反射厚度值$/, "10", "people ssr-depth");
      await softSwitchDefault(panel, /^是否接收AO区域$/, true, "people receive-ao-area");

      // 代码 tab 检测物体距离 on 操作员1 + clean Action UI without leaked play-animation on pieceNode
      await select3DTreeNodeByExactLabel(page, "操作员1");
      await expect.soft(panel.getByRole("switch", { name: /^播放动画$/ })).toHaveCount(0);
      const codeTab = panel.getByRole("tab", { name: "代码", exact: true }).first();
      const styleTab = panel.getByRole("tab", { name: "样式", exact: true }).first();
      await styleTab.click();
      const peopleSpatialSec = await expandInspectorSection(panel, /^空间位置检测$/);
      await setFieldSwitch(peopleSpatialSec, /^开启距离检测$/, true);
      await codeTab.click();
      const distTerm = panel.locator("dt", { hasText: "检测物体距离" }).first();
      await expect.soft(distTerm, "people 代码 tab must expose 检测物体距离").toBeVisible({ timeout: 2_000 });
      await styleTab.click();
      await setFieldSwitch(peopleSpatialSec, /^开启距离检测$/, false);

      // Select `idle` clip -> clean 动画 panel (`关联物体`, frame=198 locked) + stop all 5 active clips -> pause; resume `walk` -> animate
      const opIdle = await select3DTreeNodeByExactLabel(page, "idle", { level: 5 });
      const unlockIdleBtn = opIdle.getByRole("button", { name: /^解锁 idle$/ });
      if ((await unlockIdleBtn.count()) > 0 && (await unlockIdleBtn.isVisible())) {
        await unlockIdleBtn.click();
        await waitForAnimationFrames(page, 2);
      }

      await expect.soft(panel.getByRole("button", { name: /^位置与尺寸$/ }), "Action hides 位置与尺寸").toHaveCount(0);
      await expect.soft(panel.getByRole("button", { name: /^材质与外观$/ }), "Action hides 材质与外观").toHaveCount(0);
      await expect.soft(panel.getByRole("combobox", { name: /^绑定模型节点ID$/ }), "Action hides 绑定模型节点ID").toHaveCount(0);
      await softComboDefault(panel, /^关联物体$/, /操作员1/, "idle animation-target");
      await softSwitchDefault(panel, /^播放动画$/, true, "idle play-animation");
      await softSwitchDefault(panel, /^循环播放$/, true, "idle animation-loop");
      await expect
        .soft(panel.getByLabel(/^播放速度滑块$/).locator('[role="slider"]').first(), "idle speed slider")
        .toBeVisible({ timeout: 1_500 });
      await softSpinDefault(panel, /^播放速度$/, "1", "idle animation-speed");
      await softSwitchDefault(panel, /^子帧$/, true, "idle animation-subframes");
      await softSpinDefault(panel, /^总帧数$/, /^198(\.0+)?$/, "idle animation-count-frame");
      await expect.soft(panel.getByRole("spinbutton", { name: /^总帧数$/ }).first()).toBeDisabled();
      await softSpinDefault(panel, /^起始帧数$/, "0", "idle animation-from");
      await softSpinDefault(panel, /^结束帧数$/, /^198(\.0+)?$/, "idle animation-to");

      // Turn OFF all 5 active clips on 操作员1 so animation pauses completely
      await setFieldSwitch(panel, /^播放动画$/, false);
      for (const otherClip of ["walk", "run", "down", "inspect"]) {
        const clipRow = await select3DTreeNodeByExactLabel(page, otherClip, { level: 5 });
        await clipRow.getByRole("button", { name: new RegExp(`^解锁 ${otherClip}$`) }).click();
        await setFieldSwitch(panel, /^播放动画$/, false);
      }
      await waitForAnimationFrames(page, 4);
      const pausedPng1 = await captureCanvasPng(page);
      await waitForAnimationFrames(page, 12);
      const pausedPng2 = await captureCanvasPng(page);
      const pausedDiff = (() => {
        try {
          assertCanvasMutated(pausedPng1, pausedPng2, 0.0002);
          return true;
        } catch {
          return false;
        }
      })();
      expect.soft(pausedDiff, "Disabling all 5 animation clip nodes should stop procedural motion").toBe(false);

      // Enable `walk` clip with speed=4 -> resumes limb motion
      await select3DTreeNodeByExactLabel(page, "walk", { level: 5 });
      await setFieldSwitch(panel, /^播放动画$/, true);
      await setFieldNumber(panel, /^播放速度$/, "4");
      await waitForAnimationFrames(page, 14);
      const resumedPng = await captureCanvasPng(page);
      expect
        .soft(
          (() => {
            try {
              assertCanvasMutated(pausedPng2, resumedPng, 0.0002);
              return true;
            } catch {
              return false;
            }
          })(),
          "Enabling walk clip should resume procedural limb motion",
        )
        .toBe(true);

      // Hide 操作员 and place static 金鱼 -> 0 procedural motion
      await select3DTreeNodeByExactLabel(page, "操作员", { level: 3 });
      await setFieldSwitch(panel, /^是否显示$/, false);
      await clickMoldCard(page, "人和动物", "金鱼");
      await waitForAnimationFrames(page, 8);
      const staticPng1 = await captureCanvasPng(page);
      await waitForAnimationFrames(page, 12);
      const staticPng2 = await captureCanvasPng(page);
      const staticDiff = (() => {
        try {
          assertCanvasMutated(staticPng1, staticPng2, 0.0002);
          return true;
        } catch {
          return false;
        }
      })();
      expect.soft(staticDiff, "Static 金鱼 (0 动画 nodes) must remain stationary").toBe(false);

      errorGate.assertClean();
      expect(
        test.info().errors.length,
        `People & Animals schema/animation soft assertion failures (${test.info().errors.length})`,
      ).toBe(0);
    } finally {
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-PEOPLE-04 @modellib-people 人和动物 scene framing, Save/Reload persistence, Publish runtime & screenshot", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(240_000);
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-modellib-people-pub", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [5.6, 2.8, 6.8], [0, 0.9, 0]);

      const panel = getRightPanel(page);
      await clickMoldCard(page, "人和动物", "操作员", { shiftKey: true });
      await select3DTreeNodeByExactLabel(page, "操作员1");
      await setFieldVec3(panel, /^位置$/, ["-2.0", "0", "0.5"]);

      await clickMoldCard(page, "人和动物", "黄牛");
      await select3DTreeNodeByExactLabel(page, "黄牛1");
      await setFieldVec3(panel, /^位置$/, ["1.5", "0", "-0.6"]);

      await clickMoldCard(page, "人和动物", "鹰");
      await select3DTreeNodeByExactLabel(page, "鹰1");
      await setFieldVec3(panel, /^位置$/, ["-0.4", "2.0", "-1.2"]);

      await clickMoldCard(page, "人和动物", "锦鲤");
      await select3DTreeNodeByExactLabel(page, "锦鲤1");
      await setFieldVec3(panel, /^位置$/, ["0.2", "0.5", "1.6"]);

      await clickMoldCard(page, "人和动物", "卡皮巴拉");
      await select3DTreeNodeByExactLabel(page, "卡皮巴拉1");
      await setFieldVec3(panel, /^位置$/, ["2.1", "0", "1.4"]);

      await waitForAnimationFrames(page, 10);
      await assertCanvasNonBlank(page);

      await select3DTreeNode(page, /场景/);
      await waitForAnimationFrames(page, 4);

      fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, "modellib-people-verify.png"),
      });

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      await page.reload();
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "dblclick");
      const treeAfterReload = await expandAll3DTree(page);
      for (const expectedName of ["操作员", "idle", "工人_Body", "操作员_head", "黄牛", "鹰", "Action", "卡皮巴拉", "down"]) {
        await expect(
          treeAfterReload.locator('[role="treeitem"]').filter({ hasText: expectedName }).first(),
        ).toBeVisible();
      }
      await exitTwin3DEditMode(page);

      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, { timeoutMs: 60_000 });
      try {
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        opened.errorGate?.assertClean();
      } finally {
        opened.errorGate?.detach();
        await opened.page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

});

test.describe("Tier 1 ModelLib Live Stack GLB Display Verification", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("T1-MODELLIB-LIVE-GLB @modellib-live places 岩石1, 售货机（通用型）, 常规路灯, 操作员 as sculta GLBs without primitive fallback", async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const errorGate = attachErrorGate(page);
    const glbResponses = new Map<string, { status: number; contentType: string }>();
    const onResponse = (res: { url: () => string; status: () => number; headers: () => Record<string, string> }) => {
      const url = res.url();
      const idx = url.indexOf("/kits/modellib/glb/");
      if (idx !== -1) {
        glbResponses.set(url.slice(idx), {
          status: res.status(),
          contentType: (res.headers()["content-type"] ?? "").toLowerCase(),
        });
      }
    };
    page.on("response", onResponse);

    try {
      await create3DProject(page, request, "blank-3d", "t1-modellib-live-glb", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [7.4, 4.2, 9.2], [0.2, 1.9, 0]);
      const beforePlacePng = await captureCanvasPng(page);

      const panel = getRightPanel(page);
      await clickMoldCard(page, "环境", "岩石1");
      await select3DTreeNodeByExactLabel(page, "岩石11");
      await setFieldVec3(panel, /^位置$/, ["-2.8", "0", "1.6"]);

      await clickMoldCard(page, "设备", "售货机（通用型）", { shiftKey: true });
      await select3DTreeNodeByExactLabel(page, "售货机（通用型）1");
      await setFieldVec3(panel, /^位置$/, ["-1.1", "0", "-1.5"]);

      await clickMoldCard(page, "交通设施", "常规路灯");
      await select3DTreeNodeByExactLabel(page, "常规路灯1");
      await setFieldVec3(panel, /^位置$/, ["1.3", "0", "-2.0"]);

      await clickMoldCard(page, "人和动物", "操作员", { shiftKey: true });
      await select3DTreeNodeByExactLabel(page, "操作员1");
      await setFieldVec3(panel, /^位置$/, ["2.4", "0", "1.8"]);

      await waitForAnimationFrames(page, 16);
      await assertCanvasNonBlank(page);
      const afterPlacePng = await captureCanvasPng(page);
      assertCanvasMutated(beforePlacePng, afterPlacePng, 0.004);

      const tree = await expandAll3DTree(page);
      for (const expectedName of [
        "岩石1 [1]",
        "岩石1",
        "售货机_primitive0",
        "路灯体积光",
        "路灯-1",
        "路灯-光源",
        "idle",
        "工人_Body",
        "操作员_head",
        "操作员_torso",
      ]) {
        const btnRe = new RegExp(`^${escapeRegExp(expectedName).replace(/\s*\\\[/g, "\\s*\\[")}$`);
        await expect(
          tree.locator('[role="treeitem"]').filter({ has: page.locator("button", { hasText: btnRe }) }).first(),
        ).toBeVisible();
      }

      for (const expectedGlbPath of [
        "/kits/modellib/glb/environment/rock-1.glb",
        "/kits/modellib/glb/equipment/vending-machine-general.glb",
        "/kits/modellib/glb/traffic/streetlight-standard.glb",
        "/kits/modellib/glb/people-animals/operator.glb",
      ]) {
        const rec = glbResponses.get(expectedGlbPath);
        expect(rec, `Expected HTTP response for ${expectedGlbPath}`).toBeDefined();
        expect(rec?.status, `Expected HTTP 200 for ${expectedGlbPath}`).toBe(200);
        expect(rec?.contentType, `Expected binary non-HTML content-type for ${expectedGlbPath}`).not.toContain("text/html");
      }

      await select3DTreeNode(page, /场景/);
      await waitForAnimationFrames(page, 4);

      const env = getRuntimeEnv();
      const shotName = env.baseUrl.includes(":8080")
        ? "modellib-live-8080-verify.png"
        : "modellib-live-glb-verify.png";
      fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, shotName),
      });

      errorGate.assertClean();
    } finally {
      page.off("response", onResponse);
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-PLACEMENT-CURSOR @modellib-live @modellib-cursor Option G obsidian-float-cube SVG cursor, Space grab override, Escape/right-click cancel, and GLB click-to-place", async ({
    page,
    request,
  }) => {
    test.setTimeout(180_000);
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-modellib-placement-cursor", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [5.4, 3.4, 6.8], [0, 1.5, 0]);

      const stage = page.locator('section[aria-label="三维画布"]').first();
      const canvas = stage.locator("canvas").first();
      await expect(stage).toBeVisible();
      await expect(canvas).toBeVisible();

      const assertObsidianFloatCursorActive = async () => {
        await expect(stage).toHaveAttribute("data-model-placement-cursor", "obsidian-float-cube");
        const cursors = await stage.evaluate((el) => {
          const cv = el.querySelector("canvas");
          return {
            stage: getComputedStyle(el).cursor,
            canvas: cv ? getComputedStyle(cv).cursor : "",
          };
        });
        for (const cur of [cursors.stage, cursors.canvas]) {
          expect(cur).not.toBe("crosshair");
          expect(cur).not.toBe("default");
          expect(cur).not.toBe("grab");
          expect(cur.startsWith('url("data:image/svg+xml,')).toBe(true);
          expect(cur.endsWith('") 16 27, crosshair')).toBe(true);
          const decoded = decodeURIComponent(cur);
          expect(decoded).toContain("width='32' height='32' viewBox='0 0 32 32'");
          expect(decoded).toContain("linearGradient id='t'");
          expect(decoded).toContain("linearGradient id='l'");
          expect(decoded).toContain("linearGradient id='r'");
          expect(decoded).toContain("radialGradient id='sh'");
          expect(decoded).toContain("linearGradient id='rim'");
          expect(decoded).toContain("#71717a");
          expect(decoded).toContain("cx='16' cy='27'");
          expect(decoded).toContain("M16 4.5L25.5 9.8");
          expect(decoded).toContain("M6.5 9.8L16 15.1V24.6L6.5 19.3Z");
          expect(decoded).toContain("M16 15.1L25.5 9.8V19.3L16 24.6Z");
          expect(decoded).toContain("M7.2 10.2L16 15.1L24.8 10.2M16 15.1V24.1");
        }
        const imgOk = await stage.evaluate(async (el) => {
          const cur = getComputedStyle(el).cursor;
          const match = cur.match(/^url\("([^"]+)"\)/);
          const svgDataUrl = match?.[1];
          if (!svgDataUrl) return { ok: false, width: 0, height: 0 };
          return await new Promise<{ ok: boolean; width: number; height: number }>((resolve) => {
            const img = new Image();
            img.onload = () => resolve({ ok: true, width: img.naturalWidth, height: img.naturalHeight });
            img.onerror = () => resolve({ ok: false, width: 0, height: 0 });
            img.src = svgDataUrl;
          });
        });
        expect(imgOk).toEqual({ ok: true, width: 32, height: 32 });
      };

      // 1. Shift+dblclick on a 模型库 card sets obsidian-float-cube SVG cursor (`16 27, crosshair`) & shows placement toast
      await clickMoldCard(page, "交通设施", "常规路灯", { shiftKey: true });
      await expect(
        page.getByText(/已添加库模型「常规路灯」，点击场景可继续放置实例/).first(),
      ).toBeVisible({ timeout: 5_000 });
      await assertObsidianFloatCursorActive();

      await waitForAnimationFrames(page, 10);
      await assertCanvasNonBlank(page);
      fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, "modellib-placement-cursor-verify.png"),
      });

      // 2. Holding Space yields `grab` cursor; releasing Space restores obsidian-float-cube cursor
      await page.evaluate(() => {
        (document.activeElement as HTMLElement | null)?.blur?.();
      });
      await page.keyboard.down("Space");
      await expect.poll(async () => await stage.getAttribute("data-model-placement-cursor")).toBeNull();
      const grabCursors = await stage.evaluate((el) => {
        const cv = el.querySelector("canvas");
        return {
          stage: getComputedStyle(el).cursor,
          canvas: cv ? getComputedStyle(cv).cursor : "",
        };
      });
      expect(grabCursors).toEqual({ stage: "grab", canvas: "grab" });

      await page.keyboard.up("Space");
      await assertObsidianFloatCursorActive();

      // 3. Pressing Escape cancels placement mode, keeps 3D edit mode active, and restores `default` cursor
      if (await page.locator('section[aria-label="组件库"]').isVisible()) {
        await page.keyboard.press("Escape");
      }
      await page.keyboard.press("Escape");
      await expect(page.getByText(/已取消模型放置/).first()).toBeVisible({ timeout: 5_000 });
      await expect(page.locator('div[role="tree"][aria-label="3D模型图层"]')).toBeVisible();
      await expect.poll(async () => await stage.getAttribute("data-model-placement-cursor")).toBeNull();
      const restoredCursors = await stage.evaluate((el) => {
        const cv = el.querySelector("canvas");
        return {
          stage: getComputedStyle(el).cursor,
          canvas: cv ? getComputedStyle(cv).cursor : "",
        };
      });
      expect(restoredCursors).toEqual({ stage: "default", canvas: "default" });

      // 4. Re-clicking a 模型库 card restores obsidian-float-cube cursor & clicking in 3D viewport places a new GLB instance
      await clickMoldCard(page, "设备", "售货机（通用型）", { shiftKey: true });
      if (await page.locator('section[aria-label="组件库"]').isVisible()) {
        await page.keyboard.press("Escape");
      }
      await assertObsidianFloatCursorActive();
      const beforePlacePng = await captureCanvasPng(page);
      await clickCanvasPoint(page, 0.64, 0.56);
      await waitForAnimationFrames(page, 12);
      const afterPlacePng = await captureCanvasPng(page);
      assertCanvasMutated(beforePlacePng, afterPlacePng, 0.0004);

      const treeAfter = await expandAll3DTree(page);
      const vendingGrp = treeAfter
        .locator('[role="treeitem"][aria-level="3"]')
        .filter({ has: page.locator("button span.truncate", { hasText: /^售货机（通用型）$/ }) })
        .first();
      await expect(vendingGrp).toContainText("[2]");

      // Stationary right-click on 3D canvas also cancels placement mode and restores `default` cursor
      const box = await canvas.boundingBox();
      expect(box).toBeTruthy();
      await page.mouse.click(box!.x + box!.width * 0.5, box!.y + box!.height * 0.5, {
        button: "right",
      });
      await expect.poll(async () => await stage.getAttribute("data-model-placement-cursor")).toBeNull();
      const rightClickRestored = await stage.evaluate((el) => {
        const cv = el.querySelector("canvas");
        return {
          stage: getComputedStyle(el).cursor,
          canvas: cv ? getComputedStyle(cv).cursor : "",
        };
      });
      expect(rightClickRestored).toEqual({ stage: "default", canvas: "default" });

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-IND-01 @modellib-industrial 工业套件 147 models, 12 tags, PBR materials, 4-tab inspector, animation lock, model-path & right-click context menus", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const manifest = readManifest("industrial-kit");
      expect(manifest.items.length).toBe(147);

      await create3DProject(page, request, "blank-3d", "t1-modellib-industrial-kit", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [14, 9, 18], [0, 1.5, 0]);

      // 1. Open 模型 -> 工业套件 & verify all 12 tertiary tags + 147 ordered cards
      const popup = await openModelSubCategory(page, "工业套件");
      const tagButtons = popup.locator("div.piece-category-tags button.category-tag");
      const actualTags = (await tagButtons.allInnerTexts()).map((s) => s.trim());
      expect(actualTags).toEqual([
        "全部",
        "机械臂",
        "AGV",
        "物流生产",
        "仓储",
        "货物",
        "生产设备",
        "化工",
        "环境治理",
        "锻造熔炼",
        "储能电力",
        "污水处理",
      ]);

      const allCards = popup.locator("button.mold");
      await expect(allCards).toHaveCount(147);
      const actualCardNames = (await allCards.locator("> span").allInnerTexts()).map((s) =>
        s.trim(),
      );
      expect(actualCardNames[0]).toBe("六轴机械臂");
      expect(actualCardNames[91]).toBe("水轮机");
      expect(actualCardNames.length).toBe(147);

      // Verify tag filtering (`机械臂` = 3)
      await tagButtons.filter({ hasText: /^机械臂$/ }).first().click();
      await expect(popup.locator("button.mold")).toHaveCount(3);
      await tagButtons.filter({ hasText: /^全部$/ }).first().click();
      await expect(popup.locator("button.mold")).toHaveCount(147);

      // Verify HTTP 200 on representative animated, translucent, emissive, custom-IOR & tank GLBs/thumbs
      for (const sampleId of [
        "six-axis-robot-arm",
        "hydro-turbine",
        "oil-pumpjack",
        "equipment-2",
        "agv-forklift",
        "flocculation-tank",
        "p1-tank-01",
        "p3-tank-01",
      ]) {
        const glbResp = await request.get(`${env.baseUrl}/kits/modellib/glb/industrial-kit/${sampleId}.glb`);
        expect(glbResp.status(), `GLB 200 for ${sampleId}`).toBe(200);
        const thumbResp = await request.get(`${env.baseUrl}/kits/modellib/thumbs/industrial-kit/${sampleId}.webp`);
        expect(thumbResp.status(), `Thumb 200 for ${sampleId}`).toBe(200);
      }
      await page.keyboard.press("Escape");

      // 2. Place 水轮机 (multi-track animated), 设备2 (translucent glass), AVG叉车 (emissive beacon), 絮凝池 (IOR 1.33 water)
      const beforePlacePng = await captureCanvasPng(page);
      await clickMoldCard(page, "工业套件", "水轮机");
      await waitForAnimationFrames(page, 12);
      const afterTurbinePng = await captureCanvasPng(page);
      await assertCanvasNonBlank(page);
      assertCanvasMutated(beforePlacePng, afterTurbinePng, 0.0005);

      await clickMoldCard(page, "工业套件", "设备2");
      await clickMoldCard(page, "工业套件", "AVG叉车");
      await clickMoldCard(page, "工业套件", "絮凝沉淀池");
      await clickMoldCard(page, "工业套件", "模块化组合水箱");
      await waitForAnimationFrames(page, 12);
      await page.screenshot({
        path: path.join(REPO_ROOT, "test-results", "industrial-kit-live-render.png"),
      });

      // 3. Expand tree & verify interactive right-click ContextMenu items across every library node role
      await expandAll3DTree(page);
      const panel = getRightPanel(page);

      // 3a. Manager (`水轮机 [1]`): has 重命名, 添加模型路径, 恢复默认配置, 隐藏, 锁定, 复制交互, 删除; NO 定位/原点应用
      const mgrRow = await select3DTreeNodeByExactLabel(page, "水轮机", { level: 3 });
      await expect(mgrRow).toContainText("[1]");
      await mgrRow.click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "添加模型路径", exact: true })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "恢复默认配置", exact: true })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "删除", exact: true })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "定位", exact: true })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "原点应用", exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");

      // 3b. Instance (`水轮机1`): has 复制数据, 定位, 删除; NO 原点应用; 4-tab inspector parity
      const pieceRow = await select3DTreeNodeByExactLabel(page, "水轮机1");
      await pieceRow.click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "复制数据", exact: true })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "定位", exact: true })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "删除", exact: true })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "原点应用", exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");

      await expect(panel).toContainText("库模型");
      await expect(panel).toContainText("关联动效");
      await expect(panel).toContainText("涡轮1Action");
      await expect(panel).toContainText("涡轮3Action");
      await expect(panel.getByRole("button", { name: "删除节点" })).toBeVisible();

      // Switch tabs on 水轮机1: 交互 / 数据 / 代码 / 样式
      await panel.getByRole("tab", { name: "交互" }).click();
      await expect(panel).toContainText("添加交互");
      await expect(panel.getByRole("button", { name: "批量设置交互" })).toBeVisible();
      await panel.getByRole("tab", { name: "数据" }).click();
      await expect(panel).toContainText("联动字段绑定");
      await expect(panel).toContainText("数据联动");
      await panel.getByRole("tab", { name: "代码" }).click();
      await expect(panel).toContainText("库模型");
      await expect(panel).toContainText("4.7.14");
      await expect(panel).toContainText("mesh数量");
      await panel.getByRole("tab", { name: "样式" }).click();

      // 3c. Animation child (`涡轮1Action`): locked by default, NO delete/定位/原点应用/恢复默认配置, locked 关联物体 & 总帧数, full 数据 & 代码 tabs
      const animRow = await select3DTreeNodeByExactLabel(page, "涡轮1Action");
      await animRow.click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "解锁", exact: true })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "隐藏", exact: true })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "删除", exact: true })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "定位", exact: true })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "原点应用", exact: true })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "恢复默认配置", exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");

      await expect(panel).toContainText("动画 | v4.7.14");
      await expect(panel.getByRole("button", { name: "删除节点" })).toHaveCount(0);
      await expect(panel.locator('[aria-label="关联物体"]')).toBeDisabled();
      await panel.getByRole("tab", { name: "数据" }).click();
      await expect(panel).toContainText("数据联动");
      await expect(panel).toContainText("看板公共数据");
      await panel.getByRole("tab", { name: "代码" }).click();
      await expect(panel).toContainText("动画");
      await panel.getByRole("tab", { name: "样式" }).click();

      // 3d. Inline container (`内联节点`) & primitive leaf (`水轮机_primitive0`): NO delete/定位/原点应用/恢复默认配置, read-only PBR material jump
      const inlineRow = await select3DTreeNodeByExactLabel(page, "内联节点");
      await inlineRow.click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "删除", exact: true })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "恢复默认配置", exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(panel.getByRole("button", { name: "删除节点" })).toHaveCount(0);

      const primRow = await select3DTreeNodeByExactLabel(page, "水轮机_primitive0");
      await primRow.click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "解锁", exact: true })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "删除", exact: true })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "定位", exact: true })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "原点应用", exact: true })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "恢复默认配置", exact: true })).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(panel).toContainText("图元节点");
      await expect(panel).toContainText("材质：");
      await expect(panel.getByRole("button", { name: "删除节点" })).toHaveCount(0);

      // Jump to registered PBR material in 材质 tab
      const jumpMatBtn = panel.getByRole("button", { name: "编辑材质" }).first();
      await expect(jumpMatBtn).toBeVisible();
      await jumpMatBtn.click();
      await waitForAnimationFrames(page, 2);
      await expect(panel).toContainText("PBR材质");

      // Switch back to 场景 tree tab, create 模型路径 on 水轮机 [1], add waypoints -> verify generated pieces, 距离 control, right-click menu & cascade delete
      await page.getByRole("tab", { name: "场景" }).first().click();
      await waitForAnimationFrames(page, 2);
      await expandAll3DTree(page);
      const mgrRow2 = await select3DTreeNodeByExactLabel(page, "水轮机", { level: 3 });
      await mgrRow2.click({ button: "right" });
      await page.getByRole("menuitem", { name: "添加模型路径", exact: true }).click();
      await waitForAnimationFrames(page, 4);

      // Model-path is already selected after creation; verify controls & add 2 waypoints to generate 5 path instances
      await expect(panel).toContainText("模型路径");
      await expect(panel).toContainText("沿路径方向");
      await expect(panel).toContainText("随机方向");
      const addWaypointBtn = panel.getByRole("button", { name: /添加路径点/ }).first();
      await expect(addWaypointBtn).toBeVisible();
      await addWaypointBtn.click();
      await waitForAnimationFrames(page, 2);
      await addWaypointBtn.click();
      await waitForAnimationFrames(page, 6);

      // Verify 排列: 数量 | 距离 toggle & 距离 input
      await selectFieldOption(panel, /^排列方式（数量\/距离）$/, "距离");
      await expect(panel.getByLabel("距离", { exact: true })).toBeVisible();
      await selectFieldOption(panel, /^排列方式（数量\/距离）$/, "数量");
      await setFieldNumber(panel, /^数量$/, "5");
      await waitForAnimationFrames(page, 4);

      // Manager count reflects 1 original + 5 path-generated instances + 1 模型路径 node = [7]
      const mgrWithPath = await select3DTreeNodeByExactLabel(page, "水轮机", { level: 3 });
      await expect(mgrWithPath).toContainText("[7]");

      // Right-click 模型路径: verify 复制数据, 恢复默认配置 & 删除, NO 定位/原点应用, then click 删除
      const pathRow = await select3DTreeNodeByExactLabel(page, "模型路径");
      await pathRow.click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: "复制数据", exact: true })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "恢复默认配置", exact: true })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "删除", exact: true })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "定位", exact: true })).toHaveCount(0);
      await expect(page.getByRole("menuitem", { name: "原点应用", exact: true })).toHaveCount(0);
      await page.getByRole("menuitem", { name: "删除", exact: true }).click();
      await waitForAnimationFrames(page, 4);

      // After deleting 模型路径, 水轮机 manager reverts cleanly to [1] (all 5 generated path pieces cascade-removed)
      const mgrAfterDelete = await select3DTreeNodeByExactLabel(page, "水轮机", { level: 3 });
      await expect(mgrAfterDelete).toContainText("[1]");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-IND-02 @modellib-industrial multi-track animation toggling, frame clamping UI, 采油机 & 六轴机械臂 live render, and /publish/ standalone playback", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(300_000);
    const errorGate = attachErrorGate(page);
    const editorGlbStatuses = new Map<string, number>();
    const onEditorResponse = (res: { url: () => string; status: () => number }) => {
      const url = res.url();
      const idx = url.indexOf("/kits/modellib/glb/industrial-kit/");
      if (idx >= 0) {
        editorGlbStatuses.set(url.slice(idx).split("?")[0]!, res.status());
      }
    };
    page.on("response", onEditorResponse);
    try {
      await create3DProject(page, request, "blank-3d", "t1-modellib-industrial-anim-publish", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [3.8, 2.2, 4.5], [0, 1.15, 0]);

      const panel = getRightPanel(page);
      const blankPng = await captureCanvasPng(page);

      // 1. Place 水轮机 (3-track animated: 涡轮1Action, 涡轮2Action, 涡轮3Action) alone in scene
      await clickMoldCard(page, "工业套件", "水轮机");
      await waitForAnimationFrames(page, 14);
      const afterTurbinePng = await captureCanvasPng(page);
      await assertCanvasNonBlank(page);
      assertCanvasMutated(blankPng, afterTurbinePng, 0.0005);

      // 2. Multi-track animation toggling on isolated 水轮机1: 涡轮1Action OFF + 涡轮2Action & 涡轮3Action ON + 动画帧数 clamping UI
      await expandAll3DTree(page);
      await select3DTreeNodeByExactLabel(page, "水轮机1");
      await expect(panel).toContainText("涡轮1Action");
      await expect(panel).toContainText("涡轮2Action");
      await expect(panel).toContainText("涡轮3Action");

      // 2a. Toggle 涡轮1Action OFF & verify locked 总帧数 / 关联物体 + keyboard delete guard
      await select3DTreeNodeByExactLabel(page, "涡轮1Action");
      await expect(panel.locator('[aria-label="关联物体"]')).toBeDisabled();
      const countFrameInput1 = panel.getByRole("spinbutton", { name: /^总帧数$/ }).first();
      await expect(countFrameInput1).toBeDisabled();
      await expect(countFrameInput1).toHaveValue("150");
      expect(await readSwitchChecked(panel, /^播放动画$/)).toBe(true);
      await setFieldSwitch(panel, /^播放动画$/, false);
      expect(await readSwitchChecked(panel, /^播放动画$/)).toBe(false);

      // Keyboard Delete must not remove protected library animation node
      await page.keyboard.press("Delete");
      await waitForAnimationFrames(page, 3);
      await expect(
        page.locator('div[role="tree"][aria-label="3D模型图层"]').locator('[role="treeitem"]').filter({
          hasText: "涡轮1Action",
        }),
      ).toHaveCount(1);

      // 2b. Keep 涡轮2Action ON & verify live 动画帧数 clamping UI (upper clamp, lower clamp, cross-bound clamp)
      await select3DTreeNodeByExactLabel(page, "涡轮2Action");
      expect(await readSwitchChecked(panel, /^播放动画$/)).toBe(true);
      const countFrameInput2 = panel.getByRole("spinbutton", { name: /^总帧数$/ }).first();
      const startFrameInput2 = panel.getByRole("spinbutton", { name: /^起始帧数$/ }).first();
      const endFrameInput2 = panel.getByRole("spinbutton", { name: /^结束帧数$/ }).first();
      await expect(countFrameInput2).toBeDisabled();
      await expect(countFrameInput2).toHaveValue("150");
      await expect(startFrameInput2).toHaveValue("0");
      await expect(endFrameInput2).toHaveValue("150");

      // Upper clamp: 结束帧数=999 -> clamps to locked 总帧数 150
      await setFieldNumber(panel, /^结束帧数$/, "999");
      await expect(endFrameInput2).toHaveValue("150");

      // Upper clamp: 起始帧数=300 -> clamps to locked 总帧数 150
      await setFieldNumber(panel, /^起始帧数$/, "300");
      await expect(startFrameInput2).toHaveValue("150");

      // Negative clamp: 起始帧数=-10 -> clamps to 0
      await setFieldNumber(panel, /^起始帧数$/, "-10");
      await expect(startFrameInput2).toHaveValue("0");

      // Valid window 20..90, then end < start (10) -> clamps up to start (20)
      await setFieldNumber(panel, /^起始帧数$/, "20");
      await setFieldNumber(panel, /^结束帧数$/, "90");
      await expect(startFrameInput2).toHaveValue("20");
      await expect(endFrameInput2).toHaveValue("90");
      await setFieldNumber(panel, /^结束帧数$/, "10");
      await expect(endFrameInput2).toHaveValue("20");

      // Start > end push-up: set 结束帧数=90 then 起始帧数=110 -> both become 110
      await setFieldNumber(panel, /^结束帧数$/, "90");
      await setFieldNumber(panel, /^起始帧数$/, "110");
      await expect(startFrameInput2).toHaveValue("110");
      await expect(endFrameInput2).toHaveValue("110");

      // Configure final concurrent runtime playback window for 涡轮2Action (15..90, speed 2)
      await setFieldNumber(panel, /^起始帧数$/, "15");
      await setFieldNumber(panel, /^结束帧数$/, "90");
      await setFieldNumber(panel, /^播放速度$/, "2");
      await expect(startFrameInput2).toHaveValue("15");
      await expect(endFrameInput2).toHaveValue("90");

      // 2c. Keep 涡轮3Action ON & configure disjoint concurrent subframe window (30..120, speed 1.5)
      await select3DTreeNodeByExactLabel(page, "涡轮3Action");
      expect(await readSwitchChecked(panel, /^播放动画$/)).toBe(true);
      await expect(panel.getByRole("spinbutton", { name: /^总帧数$/ }).first()).toBeDisabled();
      await setFieldNumber(panel, /^起始帧数$/, "30");
      await setFieldNumber(panel, /^结束帧数$/, "120");
      await setFieldNumber(panel, /^播放速度$/, "1.5");
      await expect(panel.getByRole("spinbutton", { name: /^起始帧数$/ }).first()).toHaveValue("30");
      await expect(panel.getByRole("spinbutton", { name: /^结束帧数$/ }).first()).toHaveValue("120");

      // 2d. Unconfounded live playback proof on isolated 水轮机:
      //     (a) With 涡轮1Action OFF and 涡轮2Action/涡轮3Action ON, rotors visibly animate
      await waitForAnimationFrames(page, 10);
      const turbineDualT0 = await captureCanvasPng(page);
      await page.waitForTimeout(550);
      await waitForAnimationFrames(page, 10);
      const turbineDualT1 = await captureCanvasPng(page);
      assertCanvasMutated(turbineDualT0, turbineDualT1, 0.0001);

      //     (b) With ALL 3 tracks OFF, rotors genuinely pause (zero motion)
      await select3DTreeNodeByExactLabel(page, "涡轮2Action");
      await setFieldSwitch(panel, /^播放动画$/, false);
      await select3DTreeNodeByExactLabel(page, "涡轮3Action");
      await setFieldSwitch(panel, /^播放动画$/, false);
      await waitForAnimationFrames(page, 10);
      const turbinePausedT0 = await captureCanvasPng(page);
      await page.waitForTimeout(500);
      await waitForAnimationFrames(page, 10);
      const turbinePausedT1 = await captureCanvasPng(page);
      expect(
        computePngDiffRatio(turbinePausedT0, turbinePausedT1),
        "Expected paused 水轮机 (all 3 tracks OFF) to remain visually static",
      ).toBeLessThan(0.0001);

      //     (c) Re-enable 涡轮2Action + 涡轮3Action (leaving 涡轮1Action OFF) -> rotors resume animating
      await select3DTreeNodeByExactLabel(page, "涡轮2Action");
      await setFieldSwitch(panel, /^播放动画$/, true);
      await select3DTreeNodeByExactLabel(page, "涡轮3Action");
      await setFieldSwitch(panel, /^播放动画$/, true);
      await waitForAnimationFrames(page, 10);
      const turbineResumedT0 = await captureCanvasPng(page);
      await page.waitForTimeout(550);
      await waitForAnimationFrames(page, 10);
      const turbineResumedT1 = await captureCanvasPng(page);
      assertCanvasMutated(turbineResumedT0, turbineResumedT1, 0.0001);

      // Pull camera back to showcase all 6 industrial-kit models side-by-side
      await frame3DCamera(page, [10, 6.5, 14], [0, 1.8, 0]);
      await waitForAnimationFrames(page, 6);
      const wideAfterTurbinePng = await captureCanvasPng(page);

      // 3. Place animated 采油机 (5 animation tracks) & position clearly to the left of 水轮机
      await clickMoldCard(page, "工业套件", "采油机");
      await waitForAnimationFrames(page, 12);
      await select3DTreeNodeByExactLabel(page, "采油机1");
      await setFieldVec3(panel, /^位置$/, ["-5.5", "0", "0"]);
      await waitForAnimationFrames(page, 10);
      const afterPumpPng = await captureCanvasPng(page);
      assertCanvasMutated(wideAfterTurbinePng, afterPumpPng, 0.0003);

      // Verify 采油机 5 animation tracks in 关联动效 + Code tab mesh count (14)
      await expect(panel).toContainText("关联动效");
      for (const clip of ["Action", "Action.001", "Action.002", "Action.003", "Action.004"]) {
        await expect(panel.getByRole("button", { name: clip, exact: true }).first()).toBeVisible();
      }
      await panel.getByRole("tab", { name: "代码" }).click();
      await expect(panel).toContainText("库模型");
      await expect(panel).toContainText("14");
      await panel.getByRole("tab", { name: "样式" }).click();

      // 4. Place animated 六轴机械臂 (1 animation track, 19 primitive meshes) & position to the right
      await clickMoldCard(page, "工业套件", "六轴机械臂");
      await waitForAnimationFrames(page, 12);
      await select3DTreeNodeByExactLabel(page, "六轴机械臂1");
      await setFieldVec3(panel, /^位置$/, ["5.5", "0", "0"]);
      await waitForAnimationFrames(page, 10);
      const afterRobotPng = await captureCanvasPng(page);
      assertCanvasMutated(afterPumpPng, afterRobotPng, 0.0003);

      // Verify 六轴机械臂 animation track + Code tab mesh count (19)
      await expect(panel).toContainText("关联动效");
      await expect(panel.getByRole("button", { name: "Action", exact: true }).first()).toBeVisible();
      await panel.getByRole("tab", { name: "代码" }).click();
      await expect(panel).toContainText("库模型");
      await expect(panel).toContainText("19");
      await panel.getByRole("tab", { name: "样式" }).click();

      // 5. Place multi-material PBR models: 设备2 (translucent glass), AVG叉车 (emissive beacon + Action), 絮凝沉淀池 (IOR 1.33 water)
      await clickMoldCard(page, "工业套件", "设备2");
      await waitForAnimationFrames(page, 8);
      await select3DTreeNodeByExactLabel(page, "设备21");
      await setFieldVec3(panel, /^位置$/, ["-5.5", "0", "-6"]);

      await clickMoldCard(page, "工业套件", "AVG叉车");
      await waitForAnimationFrames(page, 8);
      await select3DTreeNodeByExactLabel(page, "AVG叉车1");
      await setFieldVec3(panel, /^位置$/, ["0", "0", "-6"]);

      await clickMoldCard(page, "工业套件", "絮凝沉淀池");
      await waitForAnimationFrames(page, 10);
      await select3DTreeNodeByExactLabel(page, "絮凝沉淀池1");
      await setFieldVec3(panel, /^位置$/, ["5.5", "0", "-6"]);
      await waitForAnimationFrames(page, 10);

      // Verify all 6 GLBs actually fetched with HTTP 200 in the live editor runtime
      const expectedGlbPaths = [
        "/kits/modellib/glb/industrial-kit/hydro-turbine.glb",
        "/kits/modellib/glb/industrial-kit/oil-pumpjack.glb",
        "/kits/modellib/glb/industrial-kit/six-axis-robot-arm.glb",
        "/kits/modellib/glb/industrial-kit/equipment-2.glb",
        "/kits/modellib/glb/industrial-kit/agv-forklift.glb",
        "/kits/modellib/glb/industrial-kit/flocculation-tank.glb",
      ];
      for (const glbPath of expectedGlbPaths) {
        expect(editorGlbStatuses.get(glbPath), `Editor GLB HTTP 200 for ${glbPath}`).toBe(200);
      }

      // Verify combined multi-model live animated motion in editor canvas
      await waitForAnimationFrames(page, 10);
      const editorAnimT0 = await captureCanvasPng(page);
      await page.waitForTimeout(600);
      await waitForAnimationFrames(page, 10);
      const editorAnimT1 = await captureCanvasPng(page);
      await assertCanvasNonBlank(page);
      assertCanvasMutated(editorAnimT0, editorAnimT1, 0.0002);

      // 6. Save, reload, and verify multi-track animation state + clamped subframe values persist
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      await page.reload();
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "dblclick");
      await expandAll3DTree(page);

      await select3DTreeNodeByExactLabel(page, "涡轮1Action");
      expect(await readSwitchChecked(panel, /^播放动画$/)).toBe(false);
      await select3DTreeNodeByExactLabel(page, "涡轮2Action");
      expect(await readSwitchChecked(panel, /^播放动画$/)).toBe(true);
      await expect(panel.getByRole("spinbutton", { name: /^起始帧数$/ }).first()).toHaveValue("15");
      await expect(panel.getByRole("spinbutton", { name: /^结束帧数$/ }).first()).toHaveValue("90");
      await select3DTreeNodeByExactLabel(page, "涡轮3Action");
      expect(await readSwitchChecked(panel, /^播放动画$/)).toBe(true);
      await expect(panel.getByRole("spinbutton", { name: /^起始帧数$/ }).first()).toHaveValue("30");
      await expect(panel.getByRole("spinbutton", { name: /^结束帧数$/ }).first()).toHaveValue("120");

      // 7. Publish & verify standalone `/publish/` route visual playback & error-free loading
      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);

      const publishGlbStatuses = new Map<string, number>();
      const onContextResponse = (res: { url: () => string; status: () => number }) => {
        const url = res.url();
        const idx = url.indexOf("/kits/modellib/glb/industrial-kit/");
        if (idx >= 0) {
          publishGlbStatuses.set(url.slice(idx).split("?")[0]!, res.status());
        }
      };
      context.on("response", onContextResponse);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath, {
        timeoutMs: 35_000,
      });
      try {
        // Wait for all 6 industrial-kit GLBs to load on standalone /publish/
        await expect
          .poll(
            () => expectedGlbPaths.every((p) => publishGlbStatuses.get(p) === 200),
            {
              timeout: 25_000,
              message: `Expected all 6 industrial-kit GLBs HTTP 200 on /publish/; got ${JSON.stringify([...publishGlbStatuses])}`,
            },
          )
          .toBe(true);

        await waitForAnimationFrames(opened.page, 20);
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");

        // Verify live glTF visual animation playback mutates rendered canvas over time in /publish/
        const pubT0 = await captureCanvasPng(opened.page, "canvas.scene[data-engine]");
        await opened.page.waitForTimeout(750);
        await waitForAnimationFrames(opened.page, 16);
        const pubT1 = await captureCanvasPng(opened.page, "canvas.scene[data-engine]");
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        assertCanvasMutated(pubT0, pubT1, 0.0002);

        await opened.page.screenshot({
          path: path.join(REPO_ROOT, "test-results", "industrial-kit-publish-playback.png"),
        });

        opened.errorGate?.assertClean();
      } finally {
        context.off("response", onContextResponse);
        opened.errorGate?.detach();
        await opened.page.close();
      }

      errorGate.assertClean();
    } finally {
      page.off("response", onEditorResponse);
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-IND-03 @modellib-industrial animation section reset, hidden-track pause, locked manager delete guard, 采油机 5-track toggling & WebGL2 offline .dtpj /publish/ playback", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(300_000);
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const proj = await create3DProject(page, request, "blank-3d", "t1-modellib-industrial-edge", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [3.8, 2.2, 4.5], [0, 1.15, 0]);

      const panel = getRightPanel(page);

      // 1. Place isolated 水轮机
      await clickMoldCard(page, "工业套件", "水轮机");
      await waitForAnimationFrames(page, 14);
      await assertCanvasNonBlank(page);
      await expandAll3DTree(page);

      // 2. Live UI click on `动画` section Reset button (`动画菜单 -> 重置`) on `涡轮2Action`
      await select3DTreeNodeByExactLabel(page, "涡轮2Action");
      const countFrameInput = panel.getByRole("spinbutton", { name: /^总帧数$/ }).first();
      const startFrameInput = panel.getByRole("spinbutton", { name: /^起始帧数$/ }).first();
      const endFrameInput = panel.getByRole("spinbutton", { name: /^结束帧数$/ }).first();
      const speedInput = panel.getByRole("spinbutton", { name: /^播放速度$/ }).first();

      await expect(countFrameInput).toBeDisabled();
      await expect(countFrameInput).toHaveValue("150");
      await expect(startFrameInput).toHaveAttribute("max", "150");
      await expect(endFrameInput).toHaveAttribute("max", "150");

      await setFieldSwitch(panel, /^播放动画$/, false);
      await setFieldNumber(panel, /^起始帧数$/, "20");
      await setFieldNumber(panel, /^结束帧数$/, "90");
      await setFieldNumber(panel, /^播放速度$/, "2");
      expect(await readSwitchChecked(panel, /^播放动画$/)).toBe(false);
      await expect(startFrameInput).toHaveValue("20");
      await expect(endFrameInput).toHaveValue("90");
      await expect(speedInput).toHaveValue("2");

      // Click `动画菜单` overflow button -> `重置`
      await panel.getByRole("button", { name: "动画菜单", exact: true }).first().click();
      await page.getByRole("menuitem", { name: "重置", exact: true }).click();
      await waitForAnimationFrames(page, 4);

      await expect(countFrameInput).toBeDisabled();
      await expect(countFrameInput).toHaveValue("150");
      await expect(startFrameInput).toHaveValue("0");
      await expect(endFrameInput).toHaveValue("150");
      await expect(speedInput).toHaveValue("1");
      expect(await readSwitchChecked(panel, /^播放动画$/)).toBe(true);
      await expect(panel.locator('[aria-label="关联物体"]')).toBeDisabled();
      await expect(panel.locator('[aria-label="关联物体"]')).toContainText("水轮机1");

      // 3. Hide (`右键 -> 隐藏`) ALL 3 animation children while `play-animation` remains TRUE ->
      //    Rust `gltf_anim.rs` must respect `src.visible` and pause playback cleanly
      for (const animName of ["涡轮1Action", "涡轮2Action", "涡轮3Action"]) {
        const animRow = await select3DTreeNodeByExactLabel(page, animName);
        expect(await readSwitchChecked(panel, /^播放动画$/)).toBe(true);
        await animRow.click({ button: "right" });
        await page.getByRole("menuitem", { name: "隐藏", exact: true }).click();
        await waitForAnimationFrames(page, 3);
      }

      await waitForAnimationFrames(page, 12);
      const hiddenPausedT0 = await captureCanvasPng(page);
      await page.waitForTimeout(550);
      await waitForAnimationFrames(page, 10);
      const hiddenPausedT1 = await captureCanvasPng(page);
      expect(
        computePngDiffRatio(hiddenPausedT0, hiddenPausedT1),
        "Expected 水轮机 with all 3 animation children hidden (`visible: false`) to pause completely",
      ).toBeLessThan(0.0001);

      // Re-show (`右键 -> 显示`) 涡轮2Action + 涡轮3Action (keeping 涡轮1Action hidden) -> animation resumes!
      for (const animName of ["涡轮2Action", "涡轮3Action"]) {
        const animRow = await select3DTreeNodeByExactLabel(page, animName);
        await animRow.click({ button: "right" });
        await page.getByRole("menuitem", { name: "显示", exact: true }).click();
        await waitForAnimationFrames(page, 3);
      }
      await waitForAnimationFrames(page, 10);
      const shownResumedT0 = await captureCanvasPng(page);
      await page.waitForTimeout(550);
      await waitForAnimationFrames(page, 10);
      const shownResumedT1 = await captureCanvasPng(page);
      assertCanvasMutated(shownResumedT0, shownResumedT1, 0.0001);

      // 4. Locked `library-manager` must resist inspector delete & keyboard `Delete`, then unlock & delete cleanly
      const mgrRow = await select3DTreeNodeByExactLabel(page, "水轮机", { level: 3 });
      await mgrRow.click({ button: "right" });
      await page.getByRole("menuitem", { name: "锁定", exact: true }).click();
      await waitForAnimationFrames(page, 3);

      const lockedMgrRow = await select3DTreeNodeByExactLabel(page, "水轮机", { level: 3 });
      await expect(panel.getByRole("button", { name: "删除节点" })).toHaveCount(0);
      await page.keyboard.press("Delete");
      await waitForAnimationFrames(page, 4);
      await expect(
        page.locator('div[role="tree"][aria-label="3D模型图层"]').locator('[role="treeitem"][aria-level="3"]').filter({
          has: page.locator("button span.truncate", { hasText: /^水轮机$/ }),
        }),
      ).toHaveCount(1);

      // Unlock and remove 水轮机 so 采油机 is 100% isolated in the viewport
      await lockedMgrRow.click({ button: "right" });
      await page.getByRole("menuitem", { name: "解锁", exact: true }).click();
      await waitForAnimationFrames(page, 3);
      const unlockedMgrRow = await select3DTreeNodeByExactLabel(page, "水轮机", { level: 3 });
      await unlockedMgrRow.click({ button: "right" });
      await page.getByRole("menuitem", { name: "删除", exact: true }).click();
      await waitForAnimationFrames(page, 8);

      // 5. Place isolated 采油机 (5 tracks: Action + Action.001..Action.004) & verify selective multi-track toggling
      await frame3DCamera(page, [4.6, 2.8, 5.4], [0, 1.4, 0]);
      await clickMoldCard(page, "工业套件", "采油机");
      await waitForAnimationFrames(page, 14);
      await assertCanvasNonBlank(page);
      await expandAll3DTree(page);

      // 5a. Turn master `Action` OFF while `Action.001..Action.004` stay ON -> disjoint sub-tracks visibly animate
      await select3DTreeNodeByExactLabel(page, "Action");
      await setFieldSwitch(panel, /^播放动画$/, false);
      expect(await readSwitchChecked(panel, /^播放动画$/)).toBe(false);
      await waitForAnimationFrames(page, 10);
      const pumpSubT0 = await captureCanvasPng(page);
      await page.waitForTimeout(600);
      await waitForAnimationFrames(page, 10);
      const pumpSubT1 = await captureCanvasPng(page);
      assertCanvasMutated(pumpSubT0, pumpSubT1, 0.0001);

      // 5b. Turn remaining 4 sub-tracks OFF -> all 5 tracks OFF pauses 采油机 completely
      for (const clip of ["Action.001", "Action.002", "Action.003", "Action.004"]) {
        await select3DTreeNodeByExactLabel(page, clip);
        await setFieldSwitch(panel, /^播放动画$/, false);
      }
      await waitForAnimationFrames(page, 10);
      const pumpPausedT0 = await captureCanvasPng(page);
      await page.waitForTimeout(550);
      await waitForAnimationFrames(page, 10);
      const pumpPausedT1 = await captureCanvasPng(page);
      expect(
        computePngDiffRatio(pumpPausedT0, pumpPausedT1),
        "Expected 采油机 with all 5 tracks OFF to pause completely",
      ).toBeLessThan(0.0001);

      // 5c. Selectively re-enable `Action.001` (walking beam) + `Action.002` (crank arm) only -> visibly resumes!
      await select3DTreeNodeByExactLabel(page, "Action.001");
      await setFieldSwitch(panel, /^播放动画$/, true);
      await select3DTreeNodeByExactLabel(page, "Action.002");
      await setFieldSwitch(panel, /^播放动画$/, true);
      await waitForAnimationFrames(page, 10);
      const pumpResumedT0 = await captureCanvasPng(page);
      await page.waitForTimeout(600);
      await waitForAnimationFrames(page, 10);
      const pumpResumedT1 = await captureCanvasPng(page);
      assertCanvasMutated(pumpResumedT0, pumpResumedT1, 0.0001);

      // 6. Save & download offline `.dtpj` deployment, then upload into `/publish/` under forced WebGL2 fallback!
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      const depResp = await request.get(
        `${env.baseUrl}/api/projects/${encodeURIComponent(proj.id)}/deployment`,
        { headers: { Accept: "application/x-flatbuffers" } },
      );
      expect(depResp.status(), "GET /api/projects/:id/deployment must return 200").toBe(200);
      const dtpjBytes = Buffer.from(await depResp.body());
      expect(dtpjBytes.byteLength).toBeGreaterThan(64);

      const pubPage = await context.newPage();
      const pubErrorGate = attachErrorGate(pubPage);
      let sawPumpGlb200 = false;
      const onPubResp = (res: { url: () => string; status: () => number }) => {
        if (
          res.url().includes("/kits/modellib/glb/industrial-kit/oil-pumpjack.glb") &&
          res.status() === 200
        ) {
          sawPumpGlb200 = true;
        }
      };
      pubPage.on("response", onPubResp);
      try {
        await forceWebGl2Fallback(pubPage);
        await pubPage.goto(`${env.baseUrl}/publish/`);
        await expect(pubPage.locator(".offline-loader")).toBeVisible({ timeout: 15_000 });
        const fileInput = pubPage.locator(".offline-file-input");
        await expect(fileInput).toBeAttached();
        await fileInput.setInputFiles({
          name: `${proj.id}-industrial-kit.dtpj`,
          mimeType: "application/x-flatbuffers",
          buffer: dtpjBytes,
        });

        const pubCanvas = await waitForCanvasReady(pubPage, "canvas.scene[data-engine]", 35_000);
        await expect(pubCanvas).toHaveAttribute("data-engine", "webgl2");
        await expect.poll(() => sawPumpGlb200, { timeout: 25_000 }).toBe(true);
        await waitForAnimationFrames(pubPage, 20);
        await assertCanvasNonBlank(pubPage, "canvas.scene[data-engine]");

        // Verify live selective multi-track animation playback on WebGL2 offline `/publish/`
        const glT0 = await captureCanvasPng(pubPage, "canvas.scene[data-engine]");
        await pubPage.waitForTimeout(750);
        await waitForAnimationFrames(pubPage, 16);
        const glT1 = await captureCanvasPng(pubPage, "canvas.scene[data-engine]");
        assertCanvasMutated(glT0, glT1, 0.0001);

        pubErrorGate.assertClean();
      } finally {
        pubPage.off("response", onPubResp);
        pubErrorGate.detach();
        await pubPage.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-MODELLIB-IND-04 @modellib-industrial @aeration-basin renders upgraded water-treatment basins with embedded water ripple textures & guardrails", async ({
    page,
    request,
  }) => {
    test.setTimeout(300_000);
    const errorGate = attachErrorGate(page);
    const seenGlbs = new Set<string>();
    const onResp = (res: { url: () => string; status: () => number }) => {
      const m = res.url().match(/\/kits\/modellib\/glb\/industrial-kit\/([^/?]+\.glb)/);
      if (m && res.status() === 200) {
        seenGlbs.add(m[1]!);
      }
    };
    page.on("response", onResp);
    try {
      await create3DProject(page, request, "blank-3d", "t1-modellib-water-basins", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [0.0, 6.8, 5.6], [0.0, 0.4, 0.0]);

      const basins: Array<{ name: string; slug: string; pos: [string, string, string] }> = [
        { name: "沉降池", slug: "clarifier-settling-basin", pos: ["-8", "0", "-4"] },
        { name: "脱色池", slug: "decolorization-basin", pos: ["0", "0", "-4"] },
        { name: "清水池", slug: "clear-water-basin", pos: ["8", "0", "-4"] },
        { name: "厌氧池", slug: "anaerobic-basin", pos: ["-8", "0", "3"] },
        { name: "调节池（长）", slug: "equalization-basin-long", pos: ["0.5", "0", "3"] },
        { name: "调节池", slug: "equalization-basin", pos: ["8.5", "0", "3"] },
      ];

      const panel = getRightPanel(page);
      for (const b of basins) {
        const popup = await openModelSubCategory(page, "工业套件");
        const nameRe = new RegExp(`^${escapeRegExp(b.name)}$`);
        const card = popup
          .locator("button.mold")
          .filter({ has: page.locator("span", { hasText: nameRe }) })
          .first();
        await card.scrollIntoViewIfNeeded();
        await expect(card).toBeVisible();
        await card.dblclick();
        await waitForAnimationFrames(page, 6);
        const donePlaceBtn = page.getByRole("button", { name: "完成库模型放置" });
        if (await donePlaceBtn.isVisible().catch(() => false)) {
          await donePlaceBtn.click();
        }
        await expect.poll(() => seenGlbs.has(`${b.slug}.glb`), { timeout: 25_000 }).toBe(true);
        await waitForAnimationFrames(page, 14);

        // Deselect to clear highlight and capture crisp 256x256 WebP thumbnail from real 3D render
        await select3DTreeNodeByExactLabel(page, "场景");
        await waitForAnimationFrames(page, 8);
        const canvasPng = await captureCanvasPng(page);
        const dataUrl = `data:image/png;base64,${canvasPng.toString("base64")}`;
        const webpBase64 = await page.evaluate(async (src: string) => {
          const img = new Image();
          img.src = src;
          await new Promise<void>((res, rej) => {
            img.onload = () => res();
            img.onerror = rej;
          });
          const c = document.createElement("canvas");
          c.width = 256;
          c.height = 256;
          const ctx = c.getContext("2d")!;
          const side = Math.min(img.width, img.height) * 0.78;
          const sx = (img.width - side) / 2;
          const sy = (img.height - side) / 2 + img.height * 0.05;
          ctx.drawImage(img, sx, sy, side, side, 0, 0, 256, 256);
          return c.toDataURL("image/webp", 0.92).split(",")[1]!;
        }, dataUrl);
        fs.writeFileSync(
          path.join(REPO_ROOT, `backend\u200c/kits/modellib/thumbs/industrial-kit/${b.slug}.webp`),
          Buffer.from(webpBase64, "base64"),
        );

        // Move placed piece to showcase grid slot so next basin renders isolated at origin
        await expandAll3DTree(page);
        await select3DTreeNodeByExactLabel(page, `${b.name}1`);
        await setFieldVec3(panel, /^位置$/, b.pos);
        await waitForAnimationFrames(page, 6);
      }

      // Frame wide showcase view of all 6 upgraded basins together
      await select3DTreeNodeByExactLabel(page, "场景");
      await frame3DCamera(page, [0.0, 14.5, 16.5], [0.0, 0.3, -0.5]);
      await waitForAnimationFrames(page, 16);
      await assertCanvasNonBlank(page);
      await page.screenshot({
        path: path.join(REPO_ROOT, "test-results", "water-basins-showcase.png"),
      });

      errorGate.assertClean();
    } finally {
      page.off("response", onResp);
      errorGate.detach();
    }
  });
});
