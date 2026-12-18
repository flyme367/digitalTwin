import fs from "node:fs";
import path from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import {
  DTPJ_FILE_IDENTIFIER,
  FLATBUFFERS_CONTENT_TYPE,
  assertFlatBuffersIdentifier,
  decodeProjectEnvelopeFb,
} from "../support/flatbuffersWire";
import {
  getConnectorSubDialog,
  openAddDataSourceDialog,
  selectCatalogConnector,
} from "../support/dataSourceModalHelpers";
import {
  addChartByName,
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  create3DProject,
  createAndOpenProject,
  createProjectViaApi,
  enterTwin3DEditMode,
  exitTwin3DEditMode,
  expandInspectorSection,
  getRightPanel,
  getRuntimeEnv,
  openChartCatalog,
  openPublishedAndWaitReady,
  publishCurrentProject,
  saveProjectViaMenu,
  select3DTreeNode,
  selectRightPanelTab,
  selectTwin3DCategory,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";

const SHOT_DIR = "/tmp/pw-shb-parity";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function cleanupAndPurgeProjects(
  request: APIRequestContext,
  ids: readonly string[],
): Promise<void> {
  if (ids.length === 0) return;
  const env = getRuntimeEnv();
  await cleanupProjects(request, ids);
  for (const id of ids) {
    if (!id) continue;
    try {
      await request.delete(`${env.baseUrl}/api/projects/${encodeURIComponent(id)}/purge`);
    } catch {
      // Best-effort purge in case project was already hard-deleted or purge endpoint is unavailable
    }
  }
}

async function openCatalogCategory(page: Page, categoryLabel: string): Promise<Locator> {
  const popup = page.locator('section[aria-label="组件库"]');
  if (await popup.isVisible().catch(() => false)) {
    const popupCatNav = popup.locator('nav[aria-label="组件库分类"]');
    if ((await popupCatNav.count()) > 0 && (await popupCatNav.isVisible())) {
      const innerBtn = popupCatNav
        .getByRole("button", { name: new RegExp(`^${escapeRegExp(categoryLabel)}`) })
        .first();
      await expect(innerBtn).toBeVisible();
      await innerBtn.click();
      return popup;
    }
  }
  const nav = page.locator('nav[aria-label="组件分类"]');
  await expect(nav).toBeVisible();
  const btn = nav.getByRole("button", { name: categoryLabel, exact: true }).first();
  await expect(btn).toBeVisible();
  await btn.click();
  await expect(popup).toBeVisible();
  return popup;
}

async function openOperationMenuAction(page: Page, actionPattern: RegExp): Promise<Locator> {
  const opMenu = page
    .locator('[role="menubar"]')
    .getByRole("menuitem", { name: /^操作/ })
    .first();
  await expect(opMenu).toBeVisible();
  await opMenu.click();
  const item = page.getByRole("menuitem", { name: actionPattern }).first();
  await expect(item).toBeVisible();
  return item;
}

async function clickUndo(page: Page): Promise<void> {
  const item = await openOperationMenuAction(page, /^撤销/);
  await expect(item).toBeEnabled();
  await item.click();
  await waitForAnimationFrames(page, 3);
}

async function clickRedo(page: Page): Promise<void> {
  const item = await openOperationMenuAction(page, /^恢复/);
  await expect(item).toBeEnabled();
  await item.click();
  await waitForAnimationFrames(page, 3);
}

async function getUndoEnabled(page: Page): Promise<boolean> {
  const item = await openOperationMenuAction(page, /^撤销/);
  const disabledAttr = await item.getAttribute("aria-disabled");
  const dataDisabled = await item.getAttribute("data-disabled");
  const isDisabled = disabledAttr === "true" || dataDisabled === "" || dataDisabled === "true";
  await page.keyboard.press("Escape");
  return !isDisabled;
}

async function findWorkspaceProjectCard(page: Page, projectName: string): Promise<Locator> {
  return page
    .locator(".project-card")
    .filter({ hasText: projectName })
    .first();
}

test.describe("ShanHaiBi v4.7.14 Full-Parity Acceptance Suite", () => {
  const createdIds: string[] = [];

  test.beforeAll(() => {
    fs.mkdirSync(SHOT_DIR, { recursive: true });
  });

  test.afterEach(async ({ request }) => {
    await cleanupAndPurgeProjects(request, createdIds);
    createdIds.length = 0;
  });

  test.afterAll(async ({ request }) => {
    await cleanupAndPurgeProjects(request, createdIds);
    createdIds.length = 0;
  });

  // =========================================================================
  // Pillar 1: Workspace & Project Management (M2)
  // =========================================================================

  test("P1.1 Workspace views (我的项目/回收站/素材广场), 5+1 categories, project size & open prompt", async ({
    page,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await page.goto(`${env.baseUrl}/`);

      const sidebarNav = page.locator('nav[aria-label="工作台"]');
      await expect(sidebarNav).toBeVisible();
      await expect(sidebarNav.getByText("我的项目", { exact: true }).first()).toBeVisible();
      await expect(sidebarNav.getByText("回收站", { exact: true }).first()).toBeVisible();
      await expect(sidebarNav.getByText("素材广场", { exact: true }).first()).toBeVisible();

      // Switch to 素材广场 and back to 我的项目
      await sidebarNav.getByText("素材广场", { exact: true }).first().click();
      await expect(page.locator("main")).toContainText(/素材广场|模板/);
      await sidebarNav.getByText("我的项目", { exact: true }).first().click();
      await expect(page.locator("main h1")).toContainText("我的项目");

      // Open 新建项目 dialog and verify 5+1 categories + size info
      const newBtn = page.getByRole("button", { name: /新建项目|新建/ }).first();
      await expect(newBtn).toBeVisible();
      await newBtn.click();

      const dialog = page.getByRole("dialog", { name: /新建项目|创建新的项目/ }).first();
      await expect(dialog).toBeVisible();

      for (const cat of [
        "全部",
        "大屏看板",
        "数字孪生",
        "物理和仿真",
        "GIS和地图",
        "BI报表看板",
      ]) {
        await expect(dialog.getByText(cat, { exact: true }).first()).toBeVisible();
      }

      // Project info / size display (e.g. "· 项目信息 ： 大小XXKB")
      await expect(dialog).toContainText(/大小.*\d+\s*(KB|B|MB)/i);

      const uniqueName = `shb-p1-${Date.now().toString(36)}`;
      const nameInput = dialog.locator("#new-project-name");
      await expect(nameInput).toBeVisible();
      await nameInput.fill(uniqueName);

      const createSubmit = dialog.getByRole("button", { name: "创建项目" }).first();
      await expect(createSubmit).toBeEnabled();

      const createRespPromise = page.waitForResponse(
        (res) =>
          /\/api\/projects$/.test(res.url()) && res.request().method() === "POST",
        { timeout: 15_000 },
      );
      await createSubmit.click();
      const createResp = await createRespPromise;
      expect(createResp.status()).toBe(201);
      const createdDecoded = decodeProjectEnvelopeFb(await createResp.body());
      if (createdDecoded.kind === "projectDetail" && createdDecoded.projectDetail) {
        createdIds.push(createdDecoded.projectDetail.meta.id);
      }

      // Post-create confirmation modal: "项目已创建，是否打开项目？"
      const promptDialog = page
        .getByRole("dialog")
        .filter({ hasText: "项目已创建，是否打开项目？" })
        .last();
      await expect(promptDialog).toBeVisible({ timeout: 15_000 });
      await expect(promptDialog.getByRole("button", { name: "暂不" })).toBeVisible();
      const openNowBtn = promptDialog.getByRole("button", { name: "打开项目" });
      await expect(openNowBtn).toBeVisible();
      await openNowBtn.click();

      await page.waitForURL(/\/editor\/[^/?#]+/, { timeout: 20_000 });
      await waitForCanvasReady(page);
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("P1.2 Soft-delete -> 回收站 -> 恢复 -> permanent 删除 & 清空", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const projA = await createProjectViaApi(request, "shb-trash-a", "blank");
      const projB = await createProjectViaApi(request, "shb-trash-b", "blank");
      createdIds.push(projA.id, projB.id);

      await page.goto(`${env.baseUrl}/`);
      const cardA = await findWorkspaceProjectCard(page, projA.name);
      await expect(cardA).toBeVisible({ timeout: 15_000 });

      // Trigger soft-delete on projA (quick delete button or item menu)
      const quickDelA = cardA.getByRole("button", { name: /删除/ }).first();
      if ((await quickDelA.count()) > 0 && (await quickDelA.isVisible())) {
        await quickDelA.click();
      } else {
        await cardA.getByRole("button", { name: `${projA.name}的更多操作` }).click();
        await page.getByRole("menuitem", { name: /删除/ }).first().click();
      }

      const softDelDialog = page.getByRole("dialog").last();
      await expect(softDelDialog).toBeVisible();
      await expect(softDelDialog).toContainText("是否将该项目放入回收站?");
      await softDelDialog.getByRole("button", { name: /^删除$|^确定$/ }).first().click();
      await expect(softDelDialog).toBeHidden();
      await expect(await findWorkspaceProjectCard(page, projA.name)).toHaveCount(0);

      // Navigate to 回收站 and restore projA
      const sidebarNav = page.locator('nav[aria-label="工作台"]');
      await sidebarNav.getByText("回收站", { exact: true }).first().click();
      await expect(page.locator("main")).toContainText("回收站");

      const trashCardA = await findWorkspaceProjectCard(page, projA.name);
      await expect(trashCardA).toBeVisible({ timeout: 15_000 });
      await trashCardA.getByRole("button", { name: "恢复", exact: true }).first().click();
      await expect(trashCardA).toHaveCount(0);

      // Verify projA is back in 我的项目
      await sidebarNav.getByText("我的项目", { exact: true }).first().click();
      await expect(await findWorkspaceProjectCard(page, projA.name)).toBeVisible({
        timeout: 15_000,
      });

      // Soft-delete both projA & projB, then test permanent 删除 and 清空
      for (const name of [projA.name, projB.name]) {
        const card = await findWorkspaceProjectCard(page, name);
        await expect(card).toBeVisible();
        const delBtn = card.getByRole("button", { name: /删除/ }).first();
        if ((await delBtn.count()) > 0 && (await delBtn.isVisible())) {
          await delBtn.click();
        } else {
          await card.getByRole("button", { name: `${name}的更多操作` }).click();
          await page.getByRole("menuitem", { name: /删除/ }).first().click();
        }
        const dlg = page.getByRole("dialog").last();
        await expect(dlg).toContainText("是否将该项目放入回收站?");
        await dlg.getByRole("button", { name: /^删除$|^确定$/ }).first().click();
        await expect(dlg).toBeHidden();
      }

      await sidebarNav.getByText("回收站", { exact: true }).first().click();
      await expect(await findWorkspaceProjectCard(page, projA.name)).toBeVisible();
      await expect(await findWorkspaceProjectCard(page, projB.name)).toBeVisible();

      // Permanent delete projA
      const trashCardA2 = await findWorkspaceProjectCard(page, projA.name);
      await trashCardA2.getByRole("button", { name: /^删除$/ }).first().click();
      const purgeDialog = page.getByRole("dialog").last();
      if (await purgeDialog.isVisible().catch(() => false)) {
        await purgeDialog.getByRole("button", { name: /^删除$|^确定$|^永久删除$/ }).first().click();
        await expect(purgeDialog).toBeHidden();
      }
      await expect(await findWorkspaceProjectCard(page, projA.name)).toHaveCount(0);

      // Empty trash (清空) removes projB
      const emptyBtn = page.getByRole("button", { name: /清空/ }).first();
      await expect(emptyBtn).toBeVisible();
      await emptyBtn.click();
      const emptyConfirm = page.getByRole("dialog").last();
      if (await emptyConfirm.isVisible().catch(() => false)) {
        await emptyConfirm.getByRole("button", { name: /^清空$|^确定$/ }).first().click();
        await expect(emptyConfirm).toBeHidden();
      }
      await expect(await findWorkspaceProjectCard(page, projB.name)).toHaveCount(0);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("P1.3 Portable .dtpj export (另存为 with static-snapshot checkbox) -> .dtpj import (导入)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    const tmpExportDir = fs.mkdtempSync(path.join(SHOT_DIR, "dtpj-"));
    try {
      const env = getRuntimeEnv();
      const proj = await createAndOpenProject(page, request, "shb-export", {
        viaApi: true,
        trackIds: createdIds,
      });

      // Add a chart so the exported .dtpj contains recognizable user content
      await openChartCatalog(page);
      await addChartByName(page, "基础分组柱状图2");
      await saveProjectViaMenu(page);

      // Export via 项目 -> 另存为...
      await page.locator('[role="menubar"]').getByRole("menuitem", { name: /^项目/ }).first().click();
      await page.getByRole("menuitem", { name: /另存为/ }).first().click();

      const exportDialog = page.getByRole("dialog").last();
      await expect(exportDialog).toBeVisible();

      const exportModeTab = exportDialog.getByRole("button", { name: "导出项目文件 (.dtpj)" }).first();
      if ((await exportModeTab.count()) > 0 && (await exportModeTab.isVisible())) {
        await exportModeTab.click();
      }

      const snapshotCheckbox = exportDialog
        .getByRole("checkbox", { name: /是否将动态数据源转换为静态数据源/ })
        .first();
      await expect(snapshotCheckbox).toBeVisible();
      if ((await snapshotCheckbox.getAttribute("aria-checked")) !== "true") {
        await snapshotCheckbox.click();
      }
      await expect(snapshotCheckbox).toHaveAttribute("aria-checked", "true");

      const downloadPromise = page.waitForEvent("download", { timeout: 20_000 });
      await exportDialog
        .getByRole("button", { name: /导出 \.dtpj|导出|确认|确定/ })
        .last()
        .click();
      const download = await downloadPromise;
      const exportedFilename = download.suggestedFilename();
      expect(exportedFilename.toLowerCase()).toMatch(/\.dtpj$/);
      const savedPath = path.join(tmpExportDir, exportedFilename);
      await download.saveAs(savedPath);

      const dtpjBytes = fs.readFileSync(savedPath);
      expect(dtpjBytes.byteLength).toBeGreaterThan(32);
      assertFlatBuffersIdentifier(dtpjBytes, DTPJ_FILE_IDENTIFIER);

      // Navigate back to Workspace and import the .dtpj file
      await page.goto(`${env.baseUrl}/`);
      const importBtn = page.getByRole("button", { name: /导入项目|导入/ }).first();
      await expect(importBtn).toBeVisible();
      await importBtn.click();

      const importDialog = page.getByRole("dialog").last();
      await expect(importDialog).toBeVisible();

      const fileInput = importDialog.locator('input[type="file"]').first();
      await expect(fileInput).toBeAttached();
      await fileInput.setInputFiles(savedPath);

      // Verify import options: "打开项目文件" (default checked) & "还原动态数据源"
      const openAfterImport = importDialog
        .getByRole("checkbox", { name: /打开项目文件/ })
        .first();
      await expect(openAfterImport).toBeVisible();
      await expect(openAfterImport).toHaveAttribute("aria-checked", "true");

      const restoreDyn = importDialog
        .getByRole("checkbox", { name: /还原动态数据源/ })
        .first();
      await expect(restoreDyn).toBeVisible();

      const importRespPromise = page.waitForResponse(
        (res) =>
          /\/api\/projects\/import(-dtpj)?$/.test(res.url()) &&
          res.request().method() === "POST",
        { timeout: 20_000 },
      );
      await importDialog.getByRole("button", { name: /^导入$/ }).last().click();
      const importResp = await importRespPromise;
      expect(importResp.status()).toBeLessThan(300);

      await page.waitForURL(/\/editor\/[^/?#]+/, { timeout: 20_000 });
      const match = page.url().match(/\/editor\/([^/?#]+)/);
      expect(match?.[1]).toBeTruthy();
      const importedId = decodeURIComponent(match![1]!);
      expect(importedId).not.toBe(proj.id);
      createdIds.push(importedId);

      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);
      await expect(page.locator('div[role="tree"][aria-label="看板图层"]')).toContainText(
        "基础分组柱状图2",
      );

      errorGate.assertClean();
    } finally {
      fs.rmSync(tmpExportDir, { recursive: true, force: true });
      errorGate.detach();
    }
  });

  // =========================================================================
  // Pillar 2: Editor 2D/3D Creation, Modals, Layer/Material Tree, Inspector & Undo/Redo
  // =========================================================================

  test("P2.1 2D catalog parity (地图 16, 拓扑 7 subcategories without 污水厂 in 套件), dblclick + drag-to-canvas, atomic Undo/Redo", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "shb-2d-cat", {
        viaApi: true,
        trackIds: createdIds,
      });

      const boardTree = page.locator('div[role="tree"][aria-label="看板图层"]');
      await expect(boardTree).toBeVisible();
      const initialLayerCount = await boardTree.locator('[role="treeitem"]').count();

      // 地图 category: exact 16 items
      const mapPopup = await openCatalogCategory(page, "地图");
      const mapCards = mapPopup.locator("button.mold");
      await expect(mapCards).toHaveCount(16);
      await expect(mapPopup).toContainText("GIS地图（蓝黑）");
      await expect(mapPopup).toContainText("GIS地图（草绿）");
      await expect(mapPopup).toContainText("GIS地图（浅蓝）");

      // 拓扑 category: 7 subcategories including 污水厂
      const topoPopup = await openCatalogCategory(page, "拓扑");
      for (const sub of [
        "产品研发",
        "入职培训",
        "网络安全",
        "污水厂",
        "钢铁制造",
        "散热器",
        "生产流程图",
      ]) {
        await expect(topoPopup).toContainText(sub);
      }

      // 套件 category: 污水厂 moved out of 套件
      const kitPopup = await openCatalogCategory(page, "套件");
      await expect(
        kitPopup.locator('nav[aria-label="套件系列"]').getByText("污水厂", { exact: true }),
      ).toHaveCount(0);

      // Double-click creation from 文本
      const textPopup = await openCatalogCategory(page, "文本");
      const textCard = textPopup.locator("button.mold").first();
      await expect(textCard).toBeVisible();
      const beforeDblPng = await captureCanvasPng(page);
      await textCard.dblclick();
      await waitForAnimationFrames(page, 4);
      await expect(boardTree.locator('[role="treeitem"]')).toHaveCount(initialLayerCount + 1);
      assertCanvasMutated(beforeDblPng, await captureCanvasPng(page), 0.0005);

      // Atomic Undo -> back to initialLayerCount; Redo -> back to initialLayerCount + 1
      await clickUndo(page);
      await expect(boardTree.locator('[role="treeitem"]')).toHaveCount(initialLayerCount);
      await clickRedo(page);
      await expect(boardTree.locator('[role="treeitem"]')).toHaveCount(initialLayerCount + 1);

      // Drag-to-canvas creation from 图表
      await openChartCatalog(page);
      const chartCard = page
        .locator('section[aria-label="组件库"] button[draggable="true"]')
        .first();
      await expect(chartCard).toBeVisible();
      const canvas = page.locator("canvas[data-engine]").first();
      const box = await canvas.boundingBox();
      expect(box).toBeTruthy();
      await chartCard.dragTo(canvas, {
        targetPosition: { x: Math.round(box!.width * 0.82), y: Math.round(box!.height * 0.5) },
        force: true,
      });
      await waitForAnimationFrames(page, 4);
      await expect(boardTree.locator('[role="treeitem"]')).toHaveCount(initialLayerCount + 2);

      // Atomic Undo removes dragged chart in 1 step
      await clickUndo(page);
      await expect(boardTree.locator('[role="treeitem"]')).toHaveCount(initialLayerCount + 1);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("P2.2 3D -> GIS -> 矢量 without 3d-road-strip, modal Cancel/Esc zero Undo pollution, string draft float (0.5 / 500 without 0500 snap), confirm + Undo/Redo", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "shb-3d-gis-modal", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const tree3d = page.locator('div[role="tree"][aria-label="3D模型图层"]');
      await expect(tree3d).toBeVisible();
      const initial3dCount = await tree3d.locator('[role="treeitem"]').count();

      const undoBeforeGis = await getUndoEnabled(page);

      // 3D -> GIS -> 矢量 contains ONLY 导入矢量 (no 园区主干道 / 3d-road-strip)
      const popup3d = await selectTwin3DCategory(page, "GIS");
      const subNav = popup3d.locator('nav[aria-label="3D二级分类"]');
      await expect(subNav).toBeVisible();
      await subNav.getByRole("button", { name: /^矢量/ }).first().click();
      await expect(popup3d.getByText("园区主干道")).toHaveCount(0);

      const vectorImportBtn = popup3d
        .getByRole("button", { name: "导入矢量", exact: true })
        .first();
      await expect(vectorImportBtn).toBeVisible();

      // 1) Open GisImportDialog -> cancel via 取消 -> zero residue & zero Undo pollution
      await vectorImportBtn.click();
      const gisDialog1 = page.getByRole("dialog").last();
      await expect(gisDialog1).toBeVisible();
      await gisDialog1.getByRole("button", { name: "取消", exact: true }).first().click();
      await expect(gisDialog1).toBeHidden();
      await expect(tree3d.locator('[role="treeitem"]')).toHaveCount(initial3dCount);
      expect(await getUndoEnabled(page)).toBe(undoBeforeGis);

      // 2) Re-open GIS -> 矢量 -> press Escape -> zero residue & zero Undo pollution
      await selectTwin3DCategory(page, "GIS");
      await subNav.getByRole("button", { name: /^矢量/ }).first().click();
      await vectorImportBtn.click();
      const gisDialog2 = page.getByRole("dialog").last();
      await expect(gisDialog2).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(gisDialog2).toBeHidden();
      await expect(tree3d.locator('[role="treeitem"]')).toHaveCount(initial3dCount);
      expect(await getUndoEnabled(page)).toBe(undoBeforeGis);

      // 3) Re-open GIS -> 矢量 -> string draft float entry (0.5 and 500 without 0500 snap) + confirm
      await selectTwin3DCategory(page, "GIS");
      await subNav.getByRole("button", { name: /^矢量/ }).first().click();
      await vectorImportBtn.click();
      const gisDialog3 = page.getByRole("dialog").last();
      await expect(gisDialog3).toBeVisible();

      const scaleInput = gisDialog3.locator("#gis-import-vec-scale");
      await expect(scaleInput).toBeVisible();
      await expect(scaleInput).toHaveAttribute("step", "any");

      // Clear and type "0.5" without snapping back to 1
      await scaleInput.fill("");
      await expect(scaleInput).toHaveValue("");
      await scaleInput.type("0.5");
      await expect(scaleInput).toHaveValue("0.5");

      // Clear and type "500" without becoming "0500"
      const altInput = gisDialog3.locator("#gis-import-alt");
      if ((await altInput.count()) > 0 && (await altInput.isVisible())) {
        await altInput.fill("");
        await expect(altInput).toHaveValue("");
        await altInput.type("500");
        await expect(altInput).toHaveValue("500");
      } else {
        await scaleInput.fill("");
        await expect(scaleInput).toHaveValue("");
        await scaleInput.type("500");
        await expect(scaleInput).toHaveValue("500");
      }

      // Confirm import -> node added, Undo becomes enabled and atomic
      await gisDialog3.getByRole("button", { name: "确认导入", exact: true }).first().click();
      await expect(gisDialog3).toBeHidden({ timeout: 15_000 });
      await expect(tree3d).toContainText("GIS 矢量要素层");
      const countAfterImport = await tree3d.locator('[role="treeitem"]').count();
      expect(countAfterImport).toBeGreaterThan(initial3dCount);

      await clickUndo(page);
      await expect(tree3d).not.toContainText("GIS 矢量要素层");
      await clickRedo(page);
      await expect(tree3d).toContainText("GIS 矢量要素层");
      await expect(tree3d.locator('[role="treeitem"]')).toHaveCount(countAfterImport);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("P2.3 3D Inspector parity: 场景 5 live triggers (no sceneReady), 平面 联动字段绑定, 科技风3D地图 指北针偏移", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      // A) blank-3d: 场景 5 live triggers & 平面 联动字段绑定
      await create3DProject(page, request, "blank-3d", "shb-3d-inspector", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const panel = getRightPanel(page);
      await select3DTreeNode(page, /^场景$/);
      await selectRightPanelTab(page, "交互");

      const addInterBtn = panel.getByRole("button", { name: /添加交互/ }).first();
      await expect(addInterBtn).toBeVisible();
      await addInterBtn.click();

      const triggerSelect = page.locator("#interact-trigger-select").first();
      await expect(triggerSelect).toBeVisible();
      await triggerSelect.click();

      const triggerListbox = page.getByRole("listbox").last();
      await expect(triggerListbox).toBeVisible();
      for (const expectedTrigger of [
        "点击",
        "鼠标移入时",
        "鼠标移出时",
        "是否使用轻3D",
        "接收到二次开发中的事件",
      ]) {
        await expect(
          triggerListbox.getByRole("option", { name: expectedTrigger, exact: true }),
        ).toBeVisible();
      }
      await expect(
        triggerListbox.getByRole("option", { name: "场景加载完成" }),
      ).toHaveCount(0);
      await page.keyboard.press("Escape");

      // Select 平面 -> 数据 tab -> verify 联动字段绑定
      await select3DTreeNode(page, /^平面$/);
      await selectRightPanelTab(page, "数据");
      await expect(panel.getByText("联动字段绑定", { exact: true }).first()).toBeVisible();

      // B) 科技风3D地图 -> inner 场景 (P01) -> verify 指北针偏移
      const mapPopup = await selectTwin3DCategory(page, "场景");
      const techMapCard = mapPopup
        .locator("xpath=.//button[not(ancestor::nav)]")
        .filter({ hasText: "科技风3D地图" })
        .first();
      if ((await techMapCard.count()) > 0) {
        await techMapCard.scrollIntoViewIfNeeded();
        await techMapCard.dblclick();
        await waitForAnimationFrames(page, 4);
      } else {
        // Fallback: create blank-gis-3d or check 3D地图 catalog if preset lives under 3D -> GIS/场景
        const env = getRuntimeEnv();
        const techProj = await createProjectViaApi(request, "shb-tech-map", "blank-gis-3d");
        createdIds.push(techProj.id);
        await page.goto(`${env.baseUrl}/editor/${techProj.id}`);
        await waitForCanvasReady(page);
        await enterTwin3DEditMode(page, "menu");
      }

      await select3DTreeNode(page, /^场景$/);
      await selectRightPanelTab(page, "样式");
      const compassBox = panel.getByTestId("scene-compass-subbox");
      if ((await compassBox.count()) > 0) {
        const compassBtn = compassBox.locator("button").first();
        if ((await compassBtn.getAttribute("aria-expanded")) === "false") {
          await compassBtn.click();
        }
      }
      await expect(panel.getByText(/指北针偏移/).first()).toBeAttached();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("P2.4 Extended DB & Platform Connectors (MariaDB/TiDB/Kingbase/ClickHouse/TDengine + Platform forms)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "shb-connectors", {
        viaApi: true,
        trackIds: createdIds,
      });

      const mainDialog = await openAddDataSourceDialog(page);

      // Extended SQL & HTTP-SQL DB connectors
      for (const db of [
        { label: "MariaDB", type: "mariadb", expectedPort: "3306" },
        { label: "TiDB", type: "tidb", expectedPort: "4000" },
        { label: "Kingbase", type: "kingbase", expectedPort: "54321" },
        { label: "ClickHouse", type: "clickhouse", expectedPort: "8123" },
        { label: "TDengine", type: "tdengine", expectedPort: "6041" },
      ]) {
        const dbCard = mainDialog
          .locator(`[data-testid="ds-catalog"] button[data-connector-type="${db.type}"]`)
          .first();
        await dbCard.scrollIntoViewIfNeeded();
        await expect(dbCard).toBeVisible();
        await dbCard.click();
        const sub = getConnectorSubDialog(page, new RegExp(escapeRegExp(db.label), "i"));
        await expect(sub).toBeVisible();
        await expect(sub.getByText("不支持的数据库类型")).toHaveCount(0);

        const portInput = sub.locator("#db-port");
        if ((await portInput.count()) > 0 && (await portInput.isVisible())) {
          await expect(portInput).toHaveValue(db.expectedPort);
        }

        await sub.getByRole("button", { name: /^取消$|^关闭$/ }).first().click();
        await expect(sub).toBeHidden();
      }

      // Platform connectors must render dedicated Platform form (NOT DatabaseConnectorForm SQL editor)
      for (const platform of [
        { label: "山海鲸数据管家", type: "shanhaibi-manager" },
        { label: "瓦石物联", type: "washi-iot" },
        { label: "斑斑低代码", type: "banban-lowcode" },
      ]) {
        const platCard = mainDialog
          .locator(`[data-testid="ds-catalog"] button[data-connector-type="${platform.type}"]`)
          .first();
        await platCard.scrollIntoViewIfNeeded();
        await expect(platCard).toBeVisible();
        await platCard.click();
        const sub = getConnectorSubDialog(page, new RegExp(escapeRegExp(platform.label), "i"));
        await expect(sub).toBeVisible();
        await expect(sub.locator(`[data-testid^="db-connector-form-"]`)).toHaveCount(0);
        await expect(sub.locator(`[data-testid^="platform-connector-form-"]`)).toBeVisible();
        await expect(sub.locator(`[data-testid="platform-boundary-note"]`)).toBeVisible();
        await expect(sub).toContainText(/Token|AppKey|Endpoint|接口|平台|SaaS|本地/i);
        await sub.getByRole("button", { name: /^取消$|^关闭$/ }).first().click();
        await expect(sub).toBeHidden();
      }

      await mainDialog.getByRole("button", { name: /^取消$|^关闭$/ }).first().click();
      await expect(mainDialog).toBeHidden();
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  // =========================================================================
  // Pillar 3: Persistence, /publish/, WebGPU & ?renderer=webgl2
  // =========================================================================

  test("P3.1 Lossless FlatBuffers save -> reload -> /publish/ WebGPU clean render + screenshot", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    const wireContentTypes: string[] = [];
    const onResponse = (res: { url: () => string; headers: () => Record<string, string> }) => {
      if (res.url().includes("/api/projects/")) {
        const ct = res.headers()["content-type"] ?? "";
        if (ct) wireContentTypes.push(ct);
      }
    };
    page.on("response", onResponse);

    try {
      await create3DProject(page, request, "blank-3d", "shb-persist-webgpu", {
        trackIds: createdIds,
      });

      // Add a 2D chart layer and edit 3D scene daytime dial, then save
      await openChartCatalog(page);
      await addChartByName(page, "基础分组柱状图2");

      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /^场景$/);
      const panel = getRightPanel(page);
      const dnSection = await expandInspectorSection(panel, /^昼夜切换$/);
      const dialReadout = dnSection.getByTestId("daytime-orbit-readout");
      await expect(dialReadout).toBeVisible();
      await exitTwin3DEditMode(page);

      await saveProjectViaMenu(page);
      expect(
        wireContentTypes.some((ct) => ct.includes(FLATBUFFERS_CONTENT_TYPE)),
      ).toBe(true);

      // Reload editor and confirm persistence
      await page.reload();
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);
      await expect(page.locator('div[role="tree"][aria-label="看板图层"]')).toContainText(
        "基础分组柱状图2",
      );
      await page.screenshot({ path: path.join(SHOT_DIR, "p3_editor_webgpu_reload.png") });

      // Publish & open /publish/?project=...
      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        await opened.page.screenshot({ path: path.join(SHOT_DIR, "p3_publish_webgpu.png") });
        opened.errorGate?.assertClean();
      } finally {
        opened.errorGate?.detach();
        await opened.page.close();
      }

      errorGate.assertClean();
    } finally {
      page.off("response", onResponse);
      errorGate.detach();
    }
  });

  test("P3.2 ?renderer=webgl2 fallback renders Editor and /publish/ cleanly without shader/console errors", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const proj = await createProjectViaApi(request, "shb-webgl2", "blank-3d");
      createdIds.push(proj.id);

      await page.goto(`${env.baseUrl}/editor/${proj.id}?renderer=webgl2`);
      const canvas = await waitForCanvasReady(page);
      await expect(canvas).toHaveAttribute("data-engine", "webgl2");
      await assertCanvasNonBlank(page);

      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /^场景$/);
      await waitForAnimationFrames(page, 5);
      await assertCanvasNonBlank(page);
      await page.screenshot({ path: path.join(SHOT_DIR, "p3_editor_webgl2.png") });
      await exitTwin3DEditMode(page);

      const pub = await publishCurrentProject(page);
      const separator = pub.publishPath.includes("?") ? "&" : "?";
      const webgl2PubUrl = `${pub.publishPath}${separator}renderer=webgl2`;
      const opened = await openPublishedAndWaitReady(context, webgl2PubUrl);
      try {
        await expect(opened.canvas).toHaveAttribute("data-engine", "webgl2");
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        await opened.page.screenshot({ path: path.join(SHOT_DIR, "p3_publish_webgl2.png") });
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
