import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import {
  encodeDtpjFb,
  encodeTwinSceneDocumentFb,
} from "../support/flatbuffersWire";
import {
  attachErrorGate,
  cleanupProjects,
  createProjectViaApi,
  getProjectViaApi,
  getRuntimeEnv,
  patchProjectViaApi,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/oracles";
import {
  create3DProject,
  enterTwin3DEditMode,
  insertTwin3DPreset,
  saveProjectViaMenu,
  select3DTreeNode,
} from "../support/twin3dOracles";

const BOARD_WIDTH = 16;
const BOARD_HEIGHT = 9;
const MOD_KEY = process.platform === "darwin" ? "Meta" : "Control";

type SeedLayer = {
  id: string;
  name: string;
  center: [number, number, number];
  size: [number, number, number];
  color?: [number, number, number];
  category?: string;
  presetId?: string;
  rotation?: number;
  opacity?: number;
  locked?: boolean;
  hidden?: boolean;
  parentId?: string;
  groupId?: string;
  groupName?: string;
  groupStack?: Array<{ id: string; name: string }>;
  widgetConfig?: Record<string, unknown>;
  kit?: {
    templateId: string;
    widgetType: string;
    label?: string;
    sourceUid?: string;
    parentUid?: string;
    source: {
      uid: string;
      name: string;
      type: string;
      options: Record<string, unknown>;
    };
  };
};

type SeedBoard = {
  id?: string;
  name: string;
  cuboids: SeedLayer[];
  foreboard?: { view: "board"; cuboids: SeedLayer[] };
  backboard?: { view: "board"; cuboids: SeedLayer[] };
};

function makeSeedLayer(overrides: Partial<SeedLayer> & Pick<SeedLayer, "id" | "name">): SeedLayer {
  return {
    center: [0, 0, 0],
    size: [2.4, 0.2, 1.4],
    color: [0.18, 0.45, 0.78],
    category: "text",
    rotation: 0,
    opacity: 1,
    ...overrides,
  };
}

function makeSeedPanel(
  overrides: Partial<SeedLayer> & Pick<SeedLayer, "id" | "name">,
): SeedLayer {
  return makeSeedLayer({
    category: "suite",
    presetId: "board-group-panel",
    kit: {
      templateId: "local:board-group-panel",
      widgetType: "widget.group.panel",
      label: overrides.name,
      sourceUid: overrides.id,
      source: {
        uid: overrides.id,
        name: overrides.name,
        type: "widget.group.panel",
        options: {},
      },
    },
    ...overrides,
  });
}

async function seedAndOpenBoardProject(
  page: Page,
  request: APIRequestContext,
  prefix: string,
  boards: SeedBoard[],
  trackIds: string[],
): Promise<{ id: string; name: string }> {
  const created = await createProjectViaApi(request, prefix, "blank");
  trackIds.push(created.id);
  const emptyDtcd = encodeTwinSceneDocumentFb({ view: "board", cuboids: [] });
  const encodedBoards = boards.map((b) => ({
    id: b.id ?? randomUUID(),
    name: b.name,
    canvasSnapshot: emptyDtcd,
    runtime: {
      view: "board" as const,
      cuboids: b.cuboids,
      ...(b.foreboard ? { foreboard: b.foreboard } : {}),
      ...(b.backboard ? { backboard: b.backboard } : {}),
    },
  }));
  const dtpjSnapshot = encodeDtpjFb({
    name: created.name,
    projectId: created.id,
    boards: encodedBoards,
    runtime: encodedBoards.map((b) => b.runtime),
  });
  await patchProjectViaApi(request, created.id, {
    name: created.name,
    dtpjSnapshot,
  });
  const env = getRuntimeEnv();
  await page.goto(`${env.baseUrl}/editor/${encodeURIComponent(created.id)}`);
  await waitForCanvasReady(page);
  await waitForAnimationFrames(page, 6);
  return created;
}

function getBoardTree(page: Page): Locator {
  return page.locator('div[role="tree"][aria-label="看板图层"]').first();
}

function getTreeItemByExactName(tree: Locator, name: string, index = 0): Locator {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return tree
    .locator('[role="treeitem"]')
    .filter({ has: tree.page().locator("button span.truncate", { hasText: new RegExp(`^${escaped}$`) }) })
    .nth(index);
}

async function getBoardViewportRect(page: Page): Promise<{
  stage: { left: number; top: number; width: number; height: number };
  board: { left: number; top: number; width: number; height: number };
}> {
  let result: {
    stage: { left: number; top: number; width: number; height: number };
    board: { left: number; top: number; width: number; height: number };
  } | null = null;
  await expect
    .poll(
      async () => {
        result = await page.evaluate(() => {
          const stage = document.querySelector('section[aria-label="二维画布"]');
          const canvas = stage?.querySelector("canvas[data-engine]");
          const overlayRoot = canvas?.nextElementSibling as HTMLElement | null;
          const boardClip = overlayRoot?.firstElementChild as HTMLElement | null;
          if (!stage || !boardClip) return null;
          const s = stage.getBoundingClientRect();
          const b = boardClip.getBoundingClientRect();
          if (b.width < 100 || b.height < 60) return null;
          return {
            stage: { left: s.left, top: s.top, width: s.width, height: s.height },
            board: { left: b.left, top: b.top, width: b.width, height: b.height },
          };
        });
        return result !== null;
      },
      { timeout: 15_000, message: "Board overlay clip did not publish viewport metrics" },
    )
    .toBe(true);
  return result!;
}

function boardUnitToClient(
  boardRect: { left: number; top: number; width: number; height: number },
  cx: number,
  cz: number,
): { x: number; y: number } {
  return {
    x: boardRect.left + ((cx + BOARD_WIDTH / 2) / BOARD_WIDTH) * boardRect.width,
    y: boardRect.top + ((cz + BOARD_HEIGHT / 2) / BOARD_HEIGHT) * boardRect.height,
  };
}

function readRuntimeCuboids(
  runtimeEntry: unknown,
): Array<Record<string, unknown>> {
  if (!runtimeEntry || typeof runtimeEntry !== "object") return [];
  const rec = runtimeEntry as Record<string, unknown>;
  return Array.isArray(rec.cuboids) ? (rec.cuboids as Array<Record<string, unknown>>) : [];
}

test.describe("ShanHaiBi 4.7.14 Layer & Canvas Context Menu Parity", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("1. CSS tokens, empty-space suppression, editable-input preservation, locked-layer canvas right-click selection, ancestor-blocked unlock/show, and 副本 -> 副本1 Enter submit", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await seedAndOpenBoardProject(
        page,
        request,
        "ctx-parity-core",
        [
          {
            name: "看板 1",
            cuboids: [
              makeSeedLayer({ id: "locked-solo", name: "锁定组件", center: [0, 0, 0], size: [4, 0.2, 2], locked: true }),
              makeSeedPanel({ id: "locked-panel", name: "锁定分组", center: [-5, 0, -2], size: [3, 0.2, 2], locked: true }),
              makeSeedLayer({ id: "locked-child", name: "锁定子项", parentId: "locked-panel", center: [-5, 0, -2], size: [2, 0.2, 1], locked: false }),
              makeSeedPanel({ id: "hidden-panel", name: "隐藏分组", center: [5, 0, -2], size: [3, 0.2, 2], hidden: true }),
              makeSeedLayer({ id: "hidden-child", name: "隐藏子项", parentId: "hidden-panel", center: [5, 0, -2], size: [2, 0.2, 1], hidden: false }),
              makeSeedLayer({ id: "copy-src", name: "基础时间", center: [0, 0, 2.5], size: [3, 0.2, 1.4] }),
            ],
          },
        ],
        createdIds,
      );

      const tree = getBoardTree(page);
      const { stage, board } = await getBoardViewportRect(page);

      // Empty artboard corner opens NO context menu (ShanHaiBi only shows WidgetContextMenu on a widget).
      await page.mouse.click(board.left + 8, board.top + 8, { button: "right" });
      await waitForAnimationFrames(page, 2);
      await expect(page.locator('[role="menu"]')).toHaveCount(0);

      // Empty space below last row in LayerList opens NO context menu and leaves left-click deselection intact.
      const emptyTreeBtn = tree.locator('button[aria-label="选中当前看板"]');
      await expect(emptyTreeBtn).toBeVisible();
      await emptyTreeBtn.click({ button: "right" });
      await waitForAnimationFrames(page, 2);
      await expect(page.locator('[role="menu"]')).toHaveCount(0);

      // Native contextmenu on editable input/textarea & .twin-popup inside stage is NOT prevented and opens no Radix menu.
      const probe = await page.evaluate(() => {
        const section = document.querySelector('section[aria-label="二维画布"]');
        if (!section) return null;
        const input = document.createElement("input");
        input.type = "text";
        input.value = "hello";
        Object.assign(input.style, { position: "absolute", left: "10px", top: "10px", zIndex: "99", pointerEvents: "auto" });
        section.appendChild(input);

        const popup = document.createElement("div");
        popup.className = "twin-popup";
        popup.dataset.popupOpen = "true";
        const textarea = document.createElement("textarea");
        textarea.value = "popup text";
        popup.appendChild(textarea);
        section.appendChild(popup);

        const ce = document.createElement("div");
        ce.contentEditable = "true";
        const ceText = document.createTextNode("editable text");
        ce.appendChild(ceText);
        section.appendChild(ce);

        const evInput = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
        input.dispatchEvent(evInput);
        const evTextarea = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
        textarea.dispatchEvent(evTextarea);
        const evPopup = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
        popup.dispatchEvent(evPopup);
        const evCeText = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
        ceText.dispatchEvent(evCeText);

        const menuCount = document.querySelectorAll('[role="menu"]').length;
        input.remove();
        popup.remove();
        ce.remove();
        return {
          inputPrevented: evInput.defaultPrevented,
          textareaPrevented: evTextarea.defaultPrevented,
          popupPrevented: evPopup.defaultPrevented,
          ceTextPrevented: evCeText.defaultPrevented,
          menuCount,
        };
      });
      expect(probe).toEqual({
        inputPrevented: false,
        textareaPrevented: false,
        popupPrevented: false,
        ceTextPrevented: false,
        menuCount: 0,
      });
      expect(stage.width).toBeGreaterThan(200);

      // Real data-guide-editor coordinate <input type="number"> keeps native context menu (non-editable header stays suppressed).
      const vRuler = page.locator('[title="向右拖拽创建垂直辅助线"]').first();
      const vRulerBox = await vRuler.boundingBox();
      expect(vRulerBox).toBeTruthy();
      await page.mouse.move(vRulerBox!.x + vRulerBox!.width / 2, vRulerBox!.y + vRulerBox!.height / 2);
      await page.mouse.down();
      await page.mouse.move(board.left + 80, board.top + 80, { steps: 6 });
      await page.mouse.up();
      const guideLine = page.locator('[data-guide-line="vertical"]').first();
      await expect(guideLine).toBeVisible();
      await guideLine.click({ button: "right", position: { x: 4, y: 80 } });
      const guideEditor = page.locator('[data-guide-editor="true"]').first();
      await expect(guideEditor).toBeVisible();
      await expect(page.locator('[role="menu"]')).toHaveCount(0);
      const guideProbe = await page.evaluate(() => {
        const input = document.querySelector<HTMLInputElement>('input[aria-label="辅助线像素坐标"]');
        const header = document.querySelector<HTMLElement>('[data-guide-editor="true"] span');
        if (!input || !header) return null;
        const evInput = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
        input.dispatchEvent(evInput);
        const evHeader = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
        header.dispatchEvent(evHeader);
        return {
          inputPrevented: evInput.defaultPrevented,
          headerPrevented: evHeader.defaultPrevented,
          menuCount: document.querySelectorAll('[role="menu"]').length,
        };
      });
      expect(guideProbe).toEqual({ inputPrevented: false, headerPrevented: true, menuCount: 0 });
      await guideEditor.getByRole("button", { name: "删除此辅助线", exact: true }).click();
      await expect(guideEditor).toHaveCount(0);

      // Bottom-edge sub-board tab right-click must open cleanly without self-selecting 删除 on macOS mouseup.
      const boardTab = page.getByRole("tablist", { name: "子看板" }).getByRole("tab").first();
      await boardTab.click({ button: "right" });
      await waitForAnimationFrames(page, 2);
      const boardTabMenu = page.locator('[role="menu"]').first();
      await expect(boardTabMenu).toBeVisible();
      expect((await boardTabMenu.getByRole("menuitem").allInnerTexts()).map((t) => t.trim())).toEqual([
        "重命名",
        "复制",
        "删除",
      ]);
      await page.keyboard.press("Escape");
      await expect(page.locator('[role="menu"]')).toHaveCount(0);

      // Right-click locked layer on canvas -> 2-item menu, ShanHaiBi 4.7.14 CSS tokens, and selection persists across frames.
      const centerPt = boardUnitToClient(board, 0, 0);
      await page.mouse.click(centerPt.x, centerPt.y, { button: "right" });
      const lockedMenu = page.locator('[role="menu"]').first();
      await expect(lockedMenu).toBeVisible();
      await expect(page.locator('[data-slot="context-menu-backdrop"]')).toHaveCount(1);

      const lockedTexts = (await lockedMenu.getByRole("menuitem").allInnerTexts()).map((t) => t.trim());
      expect(lockedTexts).toEqual(["隐藏", "解锁"]);

      const styles = await lockedMenu.evaluate((el) => {
        const cs = getComputedStyle(el);
        const item = el.querySelector('[role="menuitem"]');
        const ics = item ? getComputedStyle(item) : null;
        return {
          width: cs.width,
          bg: cs.backgroundColor,
          radius: cs.borderRadius,
          borderColor: cs.borderTopColor,
          itemHeight: ics?.height,
          itemFontSize: ics?.fontSize,
        };
      });
      expect(styles).toEqual({
        width: "130px",
        bg: "rgb(30, 30, 30)",
        radius: "0px",
        borderColor: "rgb(35, 36, 39)",
        itemHeight: "25px",
        itemFontSize: "12px",
      });

      const lockedRow = getTreeItemByExactName(tree, "锁定组件");
      await waitForAnimationFrames(page, 6);
      await expect(lockedRow).toHaveAttribute("aria-selected", "true");
      await page.keyboard.press("Escape");
      await waitForAnimationFrames(page, 4);
      await expect(page.locator('[data-slot="context-menu-backdrop"]')).toHaveCount(0);
      await expect(lockedRow).toHaveAttribute("aria-selected", "true");

      // Unlock via canvas context menu and verify full menu opens with non-red 删除 text.
      await page.mouse.click(centerPt.x, centerPt.y, { button: "right" });
      await page.locator('[role="menu"]').first().getByRole("menuitem", { name: "解锁", exact: true }).click();
      await waitForAnimationFrames(page, 3);
      await page.mouse.click(centerPt.x, centerPt.y, { button: "right" });
      const unlockedMenu = page.locator('[role="menu"]').first();
      await expect(unlockedMenu.getByRole("menuitem", { name: "重新加载", exact: true })).toBeVisible();
      const deleteColor = await unlockedMenu
        .getByRole("menuitem", { name: "删除", exact: true })
        .evaluate((el) => getComputedStyle(el).color);
      expect(deleteColor).toBe("rgb(255, 255, 255)");
      await page.keyboard.press("Escape");

      // Ancestor-blocked 解锁 on child of locked 分组面板.
      await tree.getByRole("button", { name: "展开 锁定分组", exact: true }).click();
      const lockedChildRow = getTreeItemByExactName(tree, "锁定子项");
      await expect(lockedChildRow).toBeVisible();
      await lockedChildRow.click({ button: "right" });
      const childLockedMenu = page.locator('[role="menu"]').first();
      await expect(childLockedMenu.getByRole("menuitem", { name: "解锁", exact: true })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      await expect(childLockedMenu.getByRole("menuitem", { name: "隐藏", exact: true })).not.toHaveAttribute(
        "aria-disabled",
        "true",
      );
      await page.keyboard.press("Escape");

      // Multi-selecting ancestor-locked 锁定子项 + already-unlocked 基础时间 keeps 解锁 disabled (no-op guard).
      await lockedChildRow.locator("button span.truncate", { hasText: /^锁定子项$/ }).click();
      await getTreeItemByExactName(tree, "基础时间")
        .locator("button span.truncate", { hasText: /^基础时间$/ })
        .click({ modifiers: [MOD_KEY] });
      await lockedChildRow.click({ button: "right" });
      await expect(
        page.locator('[role="menu"]').first().getByRole("menuitem", { name: "解锁", exact: true }),
      ).toHaveAttribute("aria-disabled", "true");
      await page.keyboard.press("Escape");
      // Parent 锁定分组 itself CAN be unlocked.
      await getTreeItemByExactName(tree, "锁定分组").click({ button: "right" });
      await expect(
        page.locator('[role="menu"]').first().getByRole("menuitem", { name: "解锁", exact: true }),
      ).not.toHaveAttribute("aria-disabled", "true");
      await page.keyboard.press("Escape");

      // Ancestor-blocked 显示 on child of hidden 分组面板.
      await tree.getByRole("button", { name: "展开 隐藏分组", exact: true }).click();
      const hiddenChildRow = getTreeItemByExactName(tree, "隐藏子项");
      await expect(hiddenChildRow).toBeVisible();
      await hiddenChildRow.click({ button: "right" });
      await expect(
        page.locator('[role="menu"]').first().getByRole("menuitem", { name: "显示", exact: true }),
      ).toHaveAttribute("aria-disabled", "true");
      await page.keyboard.press("Escape");

      await getTreeItemByExactName(tree, "隐藏分组").click({ button: "right" });
      await expect(
        page.locator('[role="menu"]').first().getByRole("menuitem", { name: "显示", exact: true }),
      ).not.toHaveAttribute("aria-disabled", "true");
      await page.keyboard.press("Escape");

      // 复制组件 dialog default naming: 基础时间 -> 基础时间副本 -> 基础时间副本1 with Enter submit.
      await getTreeItemByExactName(tree, "基础时间").click({ button: "right" });
      await page.locator('[role="menu"]').first().getByRole("menuitem", { name: "复制组件", exact: true }).click();
      const copyDialog1 = page.getByRole("dialog").filter({ hasText: "复制组件" }).first();
      await expect(copyDialog1).toBeVisible();
      const nameInput1 = copyDialog1.locator("#widget-transfer-name");
      await expect(nameInput1).toHaveValue("基础时间副本");
      await nameInput1.focus();
      await page.keyboard.press("Enter");
      await expect(copyDialog1).toBeHidden();
      const copy1Row = getTreeItemByExactName(tree, "基础时间副本");
      await expect(copy1Row).toBeVisible();
      await expect(copy1Row).toHaveAttribute("aria-selected", "true");

      await copy1Row.click({ button: "right" });
      await page.locator('[role="menu"]').first().getByRole("menuitem", { name: "复制组件", exact: true }).click();
      const copyDialog2 = page.getByRole("dialog").filter({ hasText: "复制组件" }).first();
      await expect(copyDialog2).toBeVisible();
      const nameInput2 = copyDialog2.locator("#widget-transfer-name");
      await expect(nameInput2).toHaveValue("基础时间副本1");
      await nameInput2.focus();
      await page.keyboard.press("Enter");
      await expect(copyDialog2).toBeHidden();
      await expect(getTreeItemByExactName(tree, "基础时间副本1")).toBeVisible();

      // Preview-mode suppressContextMenu preserves native context menu on editable inputs & contentEditable text while suppressing non-editable elements.
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewBar = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewBar).toBeVisible();
      const previewProbe = await page.evaluate(() => {
        const section = document.querySelector('section[aria-label="二维画布"]');
        if (!section) return null;
        const input = document.createElement("input");
        const box = document.createElement("div");
        const ce = document.createElement("div");
        ce.contentEditable = "true";
        const ceText = document.createTextNode("preview");
        ce.appendChild(ceText);
        section.append(input, box, ce);
        const evInput = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
        input.dispatchEvent(evInput);
        const evCe = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
        ceText.dispatchEvent(evCe);
        const evBox = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
        box.dispatchEvent(evBox);
        input.remove();
        box.remove();
        ce.remove();
        return {
          inputPrevented: evInput.defaultPrevented,
          cePrevented: evCe.defaultPrevented,
          boxPrevented: evBox.defaultPrevented,
        };
      });
      expect(previewProbe).toEqual({ inputPrevented: false, cePrevented: false, boxPrevented: true });
      await previewBar.getByRole("button", { name: "退出预览" }).click();
      await waitForAnimationFrames(page, 2);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("2. Multi-select group+child copy dedup, off-board center preservation, cross-board copy/move + kit metadata rename + legacy group clear, and canvas 合并到分组", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const project = await seedAndOpenBoardProject(
        page,
        request,
        "ctx-parity-transfer",
        [
          {
            name: "看板 1",
            cuboids: [
              makeSeedPanel({ id: "grp-1", name: "容器组", center: [-3, 0, -2], size: [3, 0.2, 2] }),
              makeSeedLayer({ id: "grp-1-child", name: "组内图", parentId: "grp-1", center: [-3, 0, -2], size: [2, 0.2, 1] }),
              makeSeedLayer({
                id: "off-1",
                name: "越界图",
                center: [-10.5, 0, 6.25],
                size: [4, 0.2, 2],
                groupId: "legacy-g1",
                groupName: "旧分组",
                groupStack: [{ id: "legacy-outer", name: "外层旧分组" }],
              }),
              makeSeedLayer({
                id: "move-kit",
                name: "待移套件",
                center: [4, 0, -2],
                size: [2.4, 0.2, 1.4],
                groupId: "legacy-move-g",
                groupName: "旧移动组",
                groupStack: [{ id: "legacy-move-outer", name: "旧移动外层" }],
                kit: {
                  templateId: "local:test-text",
                  widgetType: "widget.basic.text",
                  label: "待移套件",
                  sourceUid: "mk-uid-1",
                  source: { uid: "mk-uid-1", name: "待移套件", type: "widget.basic.text", options: {} },
                },
              }),
              makeSeedLayer({ id: "solo-merge", name: "待合并图", center: [0, 0, 2], size: [3, 0.2, 2] }),
            ],
          },
          {
            name: "看板 2",
            cuboids: [],
          },
        ],
        createdIds,
      );

      const tree = getBoardTree(page);
      const boardTablist = page.getByRole("tablist", { name: "子看板" });

      // Multi-select 容器组 + 组内图 and copy on same board -> no duplicated child, only copied root panel selected.
      await tree.getByRole("button", { name: "展开 容器组", exact: true }).click();
      const grpRow = getTreeItemByExactName(tree, "容器组");
      const grpChildRow = getTreeItemByExactName(tree, "组内图");
      await grpRow.locator("button span.truncate", { hasText: /^容器组$/ }).click();
      await grpChildRow
        .locator("button span.truncate", { hasText: /^组内图$/ })
        .click({ modifiers: [MOD_KEY] });
      await expect(grpRow).toHaveAttribute("aria-selected", "true");
      await expect(grpChildRow).toHaveAttribute("aria-selected", "true");
      await grpRow.click({ button: "right" });
      await page.locator('[role="menu"]').first().getByRole("menuitem", { name: "复制组件", exact: true }).click();
      const multiCopyDialog = page.getByRole("dialog").filter({ hasText: "复制组件" }).first();
      await expect(multiCopyDialog).toBeVisible();
      await multiCopyDialog.getByRole("button", { name: "确定", exact: true }).click();
      await expect(multiCopyDialog).toBeHidden();
      await waitForAnimationFrames(page, 3);
      await expect(tree.locator('[role="treeitem"][aria-selected="true"]')).toHaveCount(1);

      // Expand 看板 1 越界图 and copy same-board (to verify center not clamped).
      const offRow = getTreeItemByExactName(tree, "越界图");
      await offRow.click({ button: "right" });
      await page.locator('[role="menu"]').first().getByRole("menuitem", { name: "复制组件", exact: true }).click();
      const offSameDlg = page.getByRole("dialog").filter({ hasText: "复制组件" }).first();
      await offSameDlg.locator("#widget-transfer-name").fill("越界图同板副本");
      await offSameDlg.getByRole("button", { name: "确定", exact: true }).click();
      await expect(offSameDlg).toBeHidden();

      // Copy 越界图 cross-board to 看板 2 (center preserved + legacy groupId/groupName/groupStack cleared).
      await getTreeItemByExactName(tree, "越界图").click({ button: "right" });
      await page.locator('[role="menu"]').first().getByRole("menuitem", { name: "复制组件", exact: true }).click();
      const offCrossDlg = page.getByRole("dialog").filter({ hasText: "复制组件" }).first();
      await offCrossDlg.locator("#widget-transfer-name").fill("越界图跨板副本");
      await offCrossDlg.getByRole("combobox", { name: "看板", exact: true }).click();
      await page.getByRole("option", { name: "看板 2", exact: true }).first().click();
      await offCrossDlg.getByRole("button", { name: "确定", exact: true }).click();
      await expect(offCrossDlg).toBeHidden();
      await expect(boardTablist.getByRole("tab", { name: "看板 2" })).toHaveAttribute("aria-selected", "true");
      await expect(getTreeItemByExactName(tree, "越界图跨板副本")).toBeVisible();
      await expect(tree.getByText("旧分组", { exact: true })).toHaveCount(0);

      // Switch back to 看板 1, move 待移套件 -> 看板 2 while renaming to 已移套件.
      await boardTablist.getByRole("tab", { name: "看板 1" }).click();
      await waitForAnimationFrames(page, 3);
      await getTreeItemByExactName(tree, "待移套件").click({ button: "right" });
      await page.locator('[role="menu"]').first().getByRole("menuitem", { name: "移动组件", exact: true }).click();
      const moveDlg = page.getByRole("dialog").filter({ hasText: "移动组件" }).first();
      await expect(moveDlg).toBeVisible();
      await moveDlg.locator("#widget-transfer-name").fill("已移套件");
      await moveDlg.getByRole("combobox", { name: "目标看板", exact: true }).click();
      await page.getByRole("option", { name: "看板 2", exact: true }).first().click();
      await moveDlg.getByRole("button", { name: "确定", exact: true }).click();
      await expect(moveDlg).toBeHidden();
      await expect(boardTablist.getByRole("tab", { name: "看板 2" })).toHaveAttribute("aria-selected", "true");
      await expect(getTreeItemByExactName(tree, "已移套件")).toBeVisible();
      await expect(tree.getByText("旧移动组", { exact: true })).toHaveCount(0);

      // Switch back to 看板 1, verify 待移套件 removed, then right-click 待合并图 on canvas -> 合并到分组 -> 容器组.
      await boardTablist.getByRole("tab", { name: "看板 1" }).click();
      await waitForAnimationFrames(page, 4);
      await expect(getTreeItemByExactName(tree, "待移套件")).toHaveCount(0);

      const { board } = await getBoardViewportRect(page);
      const mergePt = boardUnitToClient(board, 0, 2);
      await page.mouse.click(mergePt.x, mergePt.y, { button: "right" });
      await page.locator('[role="menu"]').first().getByRole("menuitem", { name: "合并到分组", exact: true }).click();
      const mergeDlg = page.getByRole("dialog").filter({ hasText: "合并到分组面板" }).first();
      await expect(mergeDlg).toBeVisible();
      await mergeDlg.getByRole("combobox", { name: "到", exact: true }).click();
      await page.getByRole("option", { name: "容器组", exact: true }).first().click();
      await mergeDlg.getByRole("button", { name: "确定", exact: true }).click();
      await expect(mergeDlg).toBeHidden();
      await waitForAnimationFrames(page, 3);

      // Save and verify persisted FlatBuffers runtime state for all invariants.
      await saveProjectViaMenu(page);
      const detail = await getProjectViaApi(request, project.id);
      const b1Cuboids = readRuntimeCuboids(detail.dtpj?.runtime[0]);
      const b2Cuboids = readRuntimeCuboids(detail.dtpj?.runtime[1]);

      // Board 1: started with 5 layers, +2 (multi-select 容器组+组内图 copy, no duplicate child), +1 (越界图同板副本), -1 (待移套件 moved) = 7.
      expect(b1Cuboids.length).toBe(7);
      const offSameSaved = b1Cuboids.find((c) => c.name === "越界图同板副本");
      expect(offSameSaved?.center).toEqual([-10.5, 0, 6.25]);
      const mergedSaved = b1Cuboids.find((c) => c.id === "solo-merge");
      expect(mergedSaved?.parentId).toBe("grp-1");
      const copiedPanelSaved = b1Cuboids.find((c) => c.id !== "grp-1" && c.presetId === "board-group-panel");
      const copiedPanelKit = copiedPanelSaved?.kit as { label?: string; source?: { name?: string } } | undefined;
      expect(copiedPanelKit?.label).toBe(copiedPanelSaved?.name);
      expect(copiedPanelKit?.source?.name).toBe(copiedPanelSaved?.name);

      // Board 2: 越界图跨板副本 keeps off-board center and clears legacy group fields; 已移套件 syncs kit.label & kit.source.name and clears legacy group fields.
      expect(b2Cuboids.length).toBe(2);
      const offCrossSaved = b2Cuboids.find((c) => c.name === "越界图跨板副本");
      expect(offCrossSaved?.center).toEqual([-10.5, 0, 6.25]);
      expect(offCrossSaved?.groupId).toBeUndefined();
      expect(offCrossSaved?.groupName).toBeUndefined();
      expect(offCrossSaved?.groupStack).toBeUndefined();

      const movedKitSaved = b2Cuboids.find((c) => c.id === "move-kit");
      expect(movedKitSaved?.name).toBe("已移套件");
      expect(movedKitSaved?.groupId).toBeUndefined();
      expect(movedKitSaved?.groupName).toBeUndefined();
      expect(movedKitSaved?.groupStack).toBeUndefined();
      const movedKitMeta = movedKitSaved?.kit as { label?: string; source?: { name?: string } } | undefined;
      expect(movedKitMeta?.label).toBe("已移套件");
      expect(movedKitMeta?.source?.name).toBe("已移套件");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("3. Rotated widget hit-testing, WhaleTwin protruding drag bar, and cross-board 选择图层 >17-item scrolling", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const overlapping = Array.from({ length: 18 }, (_, i) =>
        makeSeedLayer({
          id: `ov-${String(i + 1).padStart(2, "0")}`,
          name: `叠层${String(i + 1).padStart(2, "0")}`,
          center: [0, 0, 0],
          size: [4, 0.2, 3],
        }),
      );
      await seedAndOpenBoardProject(
        page,
        request,
        "ctx-parity-hittest",
        [
          {
            name: "看板 1",
            foreboard: {
              view: "board",
              cuboids: [makeSeedLayer({ id: "fore-1", name: "前景叠层", center: [0, 0, 0], size: [4, 0.2, 3] })],
            },
            backboard: {
              view: "board",
              cuboids: [makeSeedLayer({ id: "back-1", name: "背景叠层", center: [0, 0, 0], size: [4, 0.2, 3] })],
            },
            cuboids: [
              ...overlapping,
              // 90-degree rotated horizontal bar (4 wide x 0.6 tall -> becomes 0.6 wide x 4 tall visually)
              makeSeedLayer({ id: "rot-bar", name: "旋转条", center: [-5.5, 0, 0], size: [4, 0.2, 0.6], rotation: 90 }),
              // 45-degree CW rotated bar to distinguish CW vs CCW sign (diagonal from top-left to bottom-right)
              makeSeedLayer({ id: "rot-45", name: "斜旋条", center: [5.5, 0, 2.5], size: [3, 0.2, 0.6], rotation: 45 }),
              // WhaleTwin whose top edge sits on the artboard top edge (z = -2.5 - 2 = -4.5) so its drag bar protrudes above boardY = 0
              makeSeedLayer({
                id: "whale-top",
                name: "鲸孪生顶",
                category: "3d",
                presetId: "3d-whaletwin",
                center: [5.5, 0, -2.5],
                size: [3.5, 0.2, 4],
                widgetConfig: { shouldLoad: false },
              }),
            ],
          },
        ],
        createdIds,
      );

      const tree = getBoardTree(page);
      const { stage, board } = await getBoardViewportRect(page);
      expect(board.top - stage.top).toBeGreaterThanOrEqual(16);

      // Rotated widget: point on unrotated horizontal arm (-4.0, 0) misses; point on rotated vertical arm (-5.5, 1.5) hits!
      const rotMiss = boardUnitToClient(board, -4.0, 0);
      await page.mouse.click(rotMiss.x, rotMiss.y, { button: "right" });
      await waitForAnimationFrames(page, 2);
      await expect(page.locator('[role="menu"]')).toHaveCount(0);

      const rotHit = boardUnitToClient(board, -5.5, 1.5);
      await page.mouse.click(rotHit.x, rotHit.y, { button: "right" });
      await expect(page.locator('[role="menu"]').first()).toBeVisible();
      await expect(getTreeItemByExactName(tree, "旋转条")).toHaveAttribute("aria-selected", "true");
      await page.keyboard.press("Escape");

      const rot45Miss = boardUnitToClient(board, 6.4, 1.6);
      await page.mouse.click(rot45Miss.x, rot45Miss.y, { button: "right" });
      await waitForAnimationFrames(page, 2);
      await expect(page.locator('[role="menu"]')).toHaveCount(0);

      const rot45Hit = boardUnitToClient(board, 6.4, 3.4);
      await page.mouse.click(rot45Hit.x, rot45Hit.y, { button: "right" });
      await expect(page.locator('[role="menu"]').first()).toBeVisible();
      await expect(getTreeItemByExactName(tree, "斜旋条")).toHaveAttribute("aria-selected", "true");
      await page.keyboard.press("Escape");

      // WhaleTwin protruding drag bar (10px above artboard top edge):
      // unselected/unhovered -> miss; selected -> hit and shows 进入编辑.
      const dragBarX = boardUnitToClient(board, 5.5, -4.5).x;
      const dragBarY = board.top - 10;
      await page.mouse.click(dragBarX, dragBarY, { button: "right" });
      await waitForAnimationFrames(page, 2);
      await expect(page.locator('[role="menu"]')).toHaveCount(0);

      await getTreeItemByExactName(tree, "鲸孪生顶")
        .locator("button span.truncate", { hasText: /^鲸孪生顶$/ })
        .click();
      await waitForAnimationFrames(page, 2);
      await page.mouse.click(dragBarX, dragBarY, { button: "right" });
      const whaleMenu = page.locator('[role="menu"]').first();
      await expect(whaleMenu).toBeVisible();
      await expect(whaleMenu.getByRole("menuitem", { name: "进入编辑", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");

      // Cross-board 选择图层 with >17 overlapping items scrolls inside 444px max-height submenu.
      const stackPt = boardUnitToClient(board, 0, 0);
      await page.mouse.click(stackPt.x, stackPt.y, { button: "right" });
      const stackMenu = page.locator('[role="menu"]').first();
      await expect(stackMenu).toBeVisible();
      const selectLayerTrigger = stackMenu.getByRole("menuitem", { name: /选择图层/ });
      await expect(selectLayerTrigger).toBeVisible();
      await selectLayerTrigger.hover();

      const subMenu = page.locator(".shb-context-menu-sub").first();
      await expect(subMenu).toBeVisible();
      const scrollMetrics = await subMenu.evaluate((el) => {
        const before = el.scrollTop;
        el.scrollTop = 200;
        const after = el.scrollTop;
        el.scrollTop = 0;
        return {
          maxHeight: getComputedStyle(el).maxHeight,
          scrollHeight: el.scrollHeight,
          clientHeight: el.clientHeight,
          before,
          after,
        };
      });
      expect(scrollMetrics.maxHeight).toBe("444px");
      expect(scrollMetrics.scrollHeight).toBeGreaterThan(scrollMetrics.clientHeight);
      expect(scrollMetrics.after).toBeGreaterThan(scrollMetrics.before);

      await expect(subMenu.locator(".shb-select-layer-label", { hasText: "前景看板" })).toBeVisible();
      await expect(subMenu.locator(".shb-select-layer-label", { hasText: "看板 1" })).toBeVisible();
      await expect(subMenu.locator(".shb-select-layer-label", { hasText: "背景看板" })).toBeAttached();

      // Clicking 前景叠层 switches active role to 前景看板 and selects it.
      await subMenu.getByRole("menuitem", { name: "前景叠层" }).first().click();
      await waitForAnimationFrames(page, 4);
      await expect(tree.getByText("前景看板", { exact: true }).first()).toBeVisible();
      await expect(getTreeItemByExactName(tree, "前景叠层")).toHaveAttribute("aria-selected", "true");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("4. MAX_CUBOIDS = 512 capacity overflow guards and 3D 组件图层 piecesContextMenu parity", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const errorGate = attachErrorGate(page);
    try {
      const fullCuboids = Array.from({ length: 512 }, (_, i) =>
        makeSeedLayer({
          id: `cap-${i + 1}`,
          name: `容量${i + 1}`,
          center: [0, 0, 0],
          size: [0.5, 0.1, 0.5],
        }),
      );
      await seedAndOpenBoardProject(
        page,
        request,
        "ctx-parity-capacity",
        [
          { name: "看板 1", cuboids: fullCuboids },
          { name: "看板 2", cuboids: [makeSeedLayer({ id: "extra-1", name: "溢出图", center: [0, 0, 0] })] },
        ],
        createdIds,
      );

      const tree = getBoardTree(page);
      const boardTablist = page.getByRole("tablist", { name: "子看板" });
      await expect(page.getByText("已达到图层数量上限")).toBeVisible();

      // Same-board copy when already at 512 shows capacity toast and keeps count at 512.
      await getTreeItemByExactName(tree, "容量512").click({ button: "right" });
      await page.locator('[role="menu"]').first().getByRole("menuitem", { name: "复制组件", exact: true }).click();
      const copyDlg = page.getByRole("dialog").filter({ hasText: "复制组件" }).first();
      await copyDlg.getByRole("button", { name: "确定", exact: true }).click();
      await expect(page.getByText("组件数量已达到上限").first()).toBeVisible({ timeout: 5000 });
      await expect(tree.locator('[role="treeitem"]')).toHaveCount(513); // 1 board root + 512 layers

      // Switch to 看板 2, try moving and copying 溢出图 into full 看板 1 -> both rejected with toast.
      await boardTablist.getByRole("tab", { name: "看板 2" }).click();
      await waitForAnimationFrames(page, 3);
      await getTreeItemByExactName(tree, "溢出图").click({ button: "right" });
      await page.locator('[role="menu"]').first().getByRole("menuitem", { name: "移动组件", exact: true }).click();
      const moveDlg = page.getByRole("dialog").filter({ hasText: "移动组件" }).first();
      await moveDlg.getByRole("combobox", { name: "目标看板", exact: true }).click();
      await page.getByRole("option", { name: "看板 1", exact: true }).first().click();
      await moveDlg.getByRole("button", { name: "确定", exact: true }).click();
      await expect(page.getByText("组件数量已达到上限").first()).toBeVisible({ timeout: 5000 });
      await expect(boardTablist.getByRole("tab", { name: "看板 2" })).toHaveAttribute("aria-selected", "true");
      await expect(getTreeItemByExactName(tree, "溢出图")).toBeVisible();

      await getTreeItemByExactName(tree, "溢出图").click({ button: "right" });
      await page.locator('[role="menu"]').first().getByRole("menuitem", { name: "复制组件", exact: true }).click();
      const crossCopyDlg = page.getByRole("dialog").filter({ hasText: "复制组件" }).first();
      await crossCopyDlg.getByRole("combobox", { name: "看板", exact: true }).click();
      await page.getByRole("option", { name: "看板 1", exact: true }).first().click();
      await crossCopyDlg.getByRole("button", { name: "确定", exact: true }).click();
      await expect(page.getByText("组件数量已达到上限").first()).toBeVisible({ timeout: 5000 });
      await expect(boardTablist.getByRole("tab", { name: "看板 2" })).toHaveAttribute("aria-selected", "true");

      // 3D 组件图层 piecesContextMenu parity: 场景 root has NO backdrop, NO 删除, separator between 重命名 and 复制交互,
      // and locking 相机 folder collapses its context menu to ["隐藏", "解锁"].
      await create3DProject(page, request, "blank-3d", "ctx-parity-3d", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");
      const sceneRow = await select3DTreeNode(page, /^场景$/);
      await sceneRow.click({ button: "right" });
      const sceneMenu = page.locator('[role="menu"]').first();
      await expect(sceneMenu).toBeVisible();
      await expect(page.locator('[data-slot="context-menu-backdrop"]')).toHaveCount(0);
      await expect(sceneMenu.getByRole("menuitem", { name: "删除", exact: true })).toHaveCount(0);
      await expect(sceneMenu.getByRole("menuitem", { name: "重命名", exact: true })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      await expect(sceneMenu.locator('[role="separator"]')).toHaveCount(3);
      await page.keyboard.press("Escape");

      const camFolderRow = await select3DTreeNode(page, /^相机$/);
      // 3D mode suppressContextMenu preserves native context menu on editable inputs while suppressing non-editable elements.
      const stage3dProbe = await page.evaluate(() => {
        const section = document.querySelector('section[aria-label="三维画布"]');
        if (!section) return null;
        const input = document.createElement("input");
        const box = document.createElement("div");
        section.append(input, box);
        const evInput = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
        input.dispatchEvent(evInput);
        const evBox = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
        box.dispatchEvent(evBox);
        input.remove();
        box.remove();
        return { inputPrevented: evInput.defaultPrevented, boxPrevented: evBox.defaultPrevented };
      });
      expect(stage3dProbe).toEqual({ inputPrevented: false, boxPrevented: true });

      // Insert a non-main camera and confirm locking 相机 folder disables 解锁 on the child camera (no silent no-op).
      await insertTwin3DPreset(page, "场景", "跟随相机 (Follow)");
      await waitForAnimationFrames(page, 3);
      await camFolderRow.click({ button: "right" });
      await page.locator('[role="menu"]').first().getByRole("menuitem", { name: "锁定", exact: true }).click();
      await waitForAnimationFrames(page, 2);
      await camFolderRow.click({ button: "right" });
      const lockedCamItems = (
        await page.locator('[role="menu"]').first().getByRole("menuitem").allInnerTexts()
      ).map((t) => t.trim());
      expect(lockedCamItems).toEqual(["隐藏", "解锁"]);
      await page.keyboard.press("Escape");

      const followCamRow = await select3DTreeNode(page, /跟随相机/);
      await followCamRow.click({ button: "right" });
      const lockedFollowMenu = page.locator('[role="menu"]').first();
      expect((await lockedFollowMenu.getByRole("menuitem").allInnerTexts()).map((t) => t.trim())).toEqual([
        "隐藏",
        "解锁",
      ]);
      await expect(lockedFollowMenu.getByRole("menuitem", { name: "解锁", exact: true })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      await page.keyboard.press("Escape");

      await camFolderRow.click({ button: "right" });
      await page.locator('[role="menu"]').first().getByRole("menuitem", { name: "解锁", exact: true }).click();
      await waitForAnimationFrames(page, 2);
      await followCamRow.click({ button: "right" });
      const unlockedFollowMenu = page.locator('[role="menu"]').first();
      await expect(unlockedFollowMenu.getByRole("menuitem", { name: "重命名", exact: true })).toBeVisible();
      await expect(unlockedFollowMenu.getByRole("menuitem", { name: "复制交互", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
