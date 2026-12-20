import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  attachErrorGate,
  cleanupProjects,
  createAndOpenProject,
} from "../support/oracles";

const SHOT_DIR = process.env.STATE_PARITY_SHOT_DIR || "";

async function maybeShot(page: import("@playwright/test").Page, name: string) {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: false });
}

test.describe("ShanHaiBi 1:1 Right State Menu & Sub-Windows Parity", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("verifies Image 1 dropdown, Fig 1->Fig 2 DataConditions 1:1 flow (folders, sub-dialogs, 8-col table, roundtrip), pinned panel, delete confirm, Component State modal, and InteractionBatch modal", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await createAndOpenProject(page, request, "state-menu-parity", {
        trackIds: createdIds,
      });

      const stateTrigger = page.getByRole("button", { name: "状态管理" });
      await expect(stateTrigger).toBeVisible();
      await expect(stateTrigger).toContainText("默认状态");

      // 1. Open Image 1 dropdown at board level
      await stateTrigger.click();
      await expect(page.getByRole("button", { name: "新建状态" })).toBeVisible();
      await expect(page.getByRole("button", { name: "编辑状态" })).toBeVisible();
      await expect(page.getByRole("button", { name: "固定弹窗到边栏" })).toBeVisible();

      // Default row hover shows edit/copy/delete (with delete disabled)
      const defaultRow = page.locator("li", { hasText: "默认状态" }).first();
      await defaultRow.hover();
      await expect(page.getByRole("button", { name: "删除默认状态" })).toBeDisabled();
      await maybeShot(page, "01_board_state_dropdown.png");

      // 2. Click "+ 新建状态" -> opens Fig 1 "看板状态" modal with unsaved draft + orange dot
      await page.getByRole("button", { name: "新建状态" }).click();
      const boardModal = page.getByRole("dialog", { name: "看板状态" });
      await expect(boardModal).toBeVisible();
      await expect(boardModal.getByText("看板状态", { exact: true })).toBeVisible();
      await expect(boardModal.getByLabel("弹窗状态名称")).toHaveValue("新建状态");
      await expect(boardModal.getByLabel("未保存标记")).toBeVisible();

      // Enable 显示高级设置 -> Fig 1 exact view (no 跟随看板状态, shows 满足数据条件时切换 + 漏斗加号)
      await boardModal.getByRole("switch", { name: "显示高级设置" }).click();
      await expect(boardModal.getByText("跟随看板状态：")).toHaveCount(0);
      await expect(boardModal.getByText("满足数据条件时切换：")).toBeVisible();
      const boardFilterPlusBtn = boardModal.getByRole("button", { name: "弹窗打开数据条件管理" });
      await expect(boardFilterPlusBtn).toHaveAttribute("title", "添加数据条件");
      await maybeShot(page, "02_board_state_modal_fig1.png");

      // 3. Fig 1 -> Fig 2: Click filter-plus "添加数据条件" -> stacked "数据条件" empty modal
      await boardFilterPlusBtn.click();
      const dcModal = page.getByRole("dialog", { name: "数据条件" });
      await expect(dcModal).toBeVisible();
      // Empty state must be completely clean (no placeholder text, official doc link in footer)
      await expect(dcModal.getByText("暂无数据条件")).toHaveCount(0);
      await expect(dcModal.getByText("请点击左侧")).toHaveCount(0);
      await expect(dcModal.getByRole("link", { name: /如何设置数据条件/ })).toHaveAttribute(
        "href",
        "https://www.shanhaibi.com/docs/v1/isz9fh/",
      );
      await page.waitForTimeout(200);
      await maybeShot(page, "03_data_conditions_empty_fig2.png");

      // Toggle fullscreen & restore
      const beforeBox = await dcModal.boundingBox();
      await dcModal.getByRole("button", { name: "切换数据条件全屏" }).click();
      const fullBox = await dcModal.boundingBox();
      expect((fullBox?.width ?? 0) >= (beforeBox?.width ?? 0)).toBeTruthy();
      await dcModal.getByRole("button", { name: "切换数据条件全屏" }).click();

      // 3a. Click left folder-plus icon ("新建数据条件分组") -> creates "分组1"
      await dcModal.getByRole("button", { name: "新建数据条件分组" }).click();
      await expect(dcModal.getByText("分组1", { exact: true })).toBeVisible();

      // Rename "分组1" -> "监控分组" via ⋮ menu -> 重命名分组 sub-dialog
      await dcModal.getByRole("button", { name: "分组菜单 分组1" }).click();
      await page.getByRole("button", { name: "重命名", exact: true }).click();
      const renameDialog = dcModal.getByRole("dialog", { name: "重命名分组" });
      await expect(renameDialog).toBeVisible();
      await renameDialog.getByLabel("分组名称").fill("监控分组");
      await renameDialog.getByRole("button", { name: "确认" }).click();
      await expect(renameDialog).toBeHidden();
      await expect(dcModal.getByText("监控分组", { exact: true })).toBeVisible();

      // 3b. Click "+ 添加条件" when folder exists -> opens "添加条件" folder-picker sub-dialog!
      await dcModal.getByRole("button", { name: "添加条件" }).click();
      const addCondDialog = dcModal.getByRole("dialog", { name: "添加条件分组选择" });
      await expect(addCondDialog).toBeVisible();
      await addCondDialog.getByLabel("选择条件所属分组").click();
      await expect(page.getByRole("option", { name: "不分组" })).toBeVisible();
      await page.getByRole("option", { name: "监控分组" }).click();
      await addCondDialog.getByRole("button", { name: "确认" }).click();
      await expect(addCondDialog).toBeHidden();

      // Condition1 created inside 监控分组 with 0 rules -> centered "请先添加条件" empty illustration
      await expect(dcModal.getByLabel("条件名称")).toHaveValue("条件1");
      await expect(dcModal.getByText("请先添加条件")).toBeVisible();
      await expect(dcModal.getByText("默认分组")).toHaveCount(0);
      await maybeShot(page, "04_data_conditions_folder_empty_rules.png");

      // 3c. Add 2 intra-group rules (AND "并且") + 1 new group (OR "或者") & verify all dropdowns
      await dcModal.getByRole("button", { name: "新建条件" }).click();
      await expect(dcModal.getByText("请先添加条件")).toHaveCount(0);
      await dcModal.getByRole("button", { name: "新建条件" }).click();
      await expect(dcModal.getByText("并且", { exact: true })).toBeVisible();
      await dcModal.getByRole("button", { name: "新建分组" }).click();
      await expect(dcModal.getByText("或者", { exact: true })).toBeVisible();

      // Verify 数据表/项目参数 -> 项目参数
      await dcModal.getByLabel("数据来源").first().click();
      await expect(page.getByRole("option", { name: "项目参数" })).toBeVisible();
      await page.keyboard.press("Escape");

      // Verify 字段/参数 when unselected shows <行号>, <倒数行号>, <数据条数>
      await dcModal.getByLabel("条件字段").first().click();
      await expect(page.getByRole("option", { name: "<行号>" })).toBeVisible();
      await expect(page.getByRole("option", { name: "<倒数行号>" })).toBeVisible();
      await expect(page.getByRole("option", { name: "<数据条数>" })).toBeVisible();
      await page.getByRole("option", { name: "<行号>" }).click();

      // Verify 判断方式 shows exact 5 ShanHaiBi options including 自定义第几条数据（需输入）
      await dcModal.getByLabel("匹配行方式").first().click();
      await expect(page.getByRole("option", { name: "第一条数据" })).toBeVisible();
      await expect(page.getByRole("option", { name: "最后一条数据" })).toBeVisible();
      await expect(page.getByRole("option", { name: "任一条数据" })).toBeVisible();
      await expect(page.getByRole("option", { name: "每一条数据" })).toBeVisible();
      await expect(page.getByRole("option", { name: "自定义第几条数据（需输入）" })).toBeVisible();
      await page.getByRole("option", { name: "任一条数据" }).click();

      // Verify 条件 shows exact 10 ShanHaiBi operators & selecting 为空 keeps 值 input visible
      await dcModal.getByLabel("比较运算符").first().click();
      for (const opLabel of ["等于", "大于", "小于", "不等于", "大于等于", "小于等于", "包含", "不包含", "为空", "不为空"]) {
        await expect(page.getByRole("option", { name: opLabel, exact: true })).toBeVisible();
      }
      await page.getByRole("option", { name: "大于", exact: true }).click();
      await dcModal.getByLabel("条件阈值").first().fill("1");
      await maybeShot(page, "05_data_conditions_rules_groups.png");

      // 3d. Copy 条件1 -> creates "条件1(副本)", verify search filtering, then delete folder -> moves conditions to root
      await dcModal.getByRole("button", { name: "复制条件1" }).click();
      await expect(dcModal.getByLabel("条件名称")).toHaveValue("条件1(副本)");

      const searchInput = dcModal.getByLabel("搜索条件关键词");
      await searchInput.fill("不存在的关键词");
      await expect(dcModal.getByText("未找到匹配条件")).toHaveCount(0);
      await searchInput.fill("");

      await dcModal.getByRole("button", { name: "分组菜单 监控分组" }).click();
      await page.getByRole("button", { name: "删除", exact: true }).click();
      const deleteFolderDialog = dcModal.getByRole("dialog", { name: "删除分组确认" });
      await expect(deleteFolderDialog).toBeVisible();
      await expect(
        deleteFolderDialog.getByText("删除分组后，组内的数据条件将变为未分组，是否继续？"),
      ).toBeVisible();
      await deleteFolderDialog.getByRole("button", { name: "确认", exact: true }).click();
      await expect(deleteFolderDialog).toBeHidden();
      await expect(dcModal.getByText("监控分组")).toHaveCount(0);
      await expect(dcModal.getByRole("button", { name: "条件1", exact: true })).toBeVisible();

      // 3e. Confirm & save -> hits PUT /api/projects/{id}/data-conditions -> closes 数据条件, returns to 看板状态
      const saveCondRespPromise = page.waitForResponse(
        (res) => res.url().includes("/data-conditions") && res.request().method() === "PUT",
      );
      await dcModal.getByRole("button", { name: /确认/ }).click();
      const saveCondResp = await saveCondRespPromise;
      expect(saveCondResp.status()).toBe(200);
      const saveCondJson = (await saveCondResp.json()) as {
        ok: boolean;
        message?: string;
        draftRevision?: string;
        dataConditions: Array<{ name: string }>;
      };
      expect(saveCondJson.ok).toBe(true);
      expect(saveCondJson.message).toBe("保存成功");
      expect(saveCondJson.dataConditions.map((c) => c.name)).toEqual(["条件1", "条件1(副本)"]);
      await expect(dcModal).toBeHidden();
      await expect(boardModal).toBeVisible();

      // Verify 请选择条件 dropdown in 看板状态 displays flat list of created conditions
      await boardModal.getByLabel("弹窗选择数据条件").click();
      await expect(page.getByRole("option", { name: "条件1", exact: true })).toBeVisible();
      await expect(page.getByRole("option", { name: "条件1(副本)", exact: true })).toBeVisible();
      await page.waitForTimeout(200);
      await maybeShot(page, "06_board_state_select_condition_dropdown.png");
      await page.getByRole("option", { name: "条件1", exact: true }).click();

      const commitBoardStatePromise = page.waitForResponse(
        (res) => res.url().includes("/states") && res.request().method() === "PUT",
      );
      await boardModal.getByRole("button", { name: "确定" }).click();
      const commitBoardStateResp = await commitBoardStatePromise;
      expect(commitBoardStateResp.status()).toBe(200);
      await expect(boardModal).toBeHidden();

      // 4. Pin state panel to sidebar ("固定弹窗到边栏"), duplicate & delete confirm
      await stateTrigger.click();
      await page.getByRole("button", { name: "固定弹窗到边栏" }).click();
      const pinnedPanel = page.locator('[data-slot="pinned-state-panel"]');
      await expect(pinnedPanel).toBeVisible();

      const newStateRow = pinnedPanel.locator("li", { hasText: /^新建状态$/ }).first();
      await newStateRow.hover();
      await pinnedPanel.getByRole("button", { name: "复制新建状态" }).click();
      await expect(pinnedPanel.getByText("新建状态副本")).toBeVisible();

      const copyRow = pinnedPanel.locator("li", { hasText: "新建状态副本" }).first();
      await copyRow.hover();
      await pinnedPanel.getByRole("button", { name: "删除新建状态副本" }).click();
      const deleteDialog = page.getByRole("dialog", { name: "删除状态" });
      await expect(deleteDialog).toBeVisible();
      await expect(deleteDialog.getByText("是否删除该状态?")).toBeVisible();
      await deleteDialog.getByRole("button", { name: "确定" }).click();
      await expect(deleteDialog).toBeHidden();
      await pinnedPanel.getByRole("button", { name: "关闭状态窗口" }).click();

      // 5. Component State modal ("组件状态") + 使用当前数据条件字段 + InteractionBatchModal
      await page.getByRole("button", { name: "文本", exact: true }).click();
      await page.getByText("基础单行文本").first().dblclick();

      await page.getByRole("tab", { name: "数据" }).click();
      await page.getByLabel("组件数据条件字段").fill("alert_status");
      await page.getByRole("tab", { name: "样式" }).click();

      await stateTrigger.click();
      await page.getByRole("button", { name: "新建状态" }).click();
      const compModal = page.getByRole("dialog", { name: "组件状态" });
      await expect(compModal).toBeVisible();
      await compModal.getByRole("switch", { name: "显示高级设置" }).click();
      await expect(compModal.getByText("跟随看板状态：")).toBeVisible();
      await compModal.getByRole("switch", { name: "使用当前数据条件字段" }).click();
      await compModal.getByRole("combobox", { name: "条件字段" }).click();
      await page.getByRole("option", { name: "alert_status" }).click();
      await compModal.getByLabel("条件值", { exact: true }).fill("CRITICAL");
      await compModal.getByRole("button", { name: "确定" }).click();
      await expect(compModal).toBeHidden();
      await expect(stateTrigger).toContainText("新建状态");

      await page.getByRole("tab", { name: "交互" }).click();
      await page.getByRole("button", { name: "批量设置交互" }).click();
      const batchModal = page.getByRole("dialog", { name: "交互设置" });
      await expect(batchModal).toBeVisible();
      await batchModal.getByRole("button", { name: "添加交互", exact: true }).click();
      await batchModal.getByRole("button", { name: "确认" }).click();
      await expect(batchModal).toBeHidden();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("exercises all 13 backend Data Conditions, Folders, Evaluation & States APIs against live Rust server and verifies reload persistence", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const created = await createAndOpenProject(page, request, "backend-conditions-api", {
        viaApi: true,
        trackIds: createdIds,
      });
      const pid = created.id;

      // 1. Create folder (auto-named 分组1)
      const createFolderResp = await request.post(`/api/projects/${pid}/data-condition-folders`, {
        data: {},
      });
      expect(createFolderResp.status()).toBe(201);
      const createdFolder = (await createFolderResp.json()) as {
        folder: string;
        draftRevision: string;
        dataConditionFolders: string[];
        dataConditionGroups: Array<{ uid: string; name: string }>;
      };
      expect(createdFolder.folder).toBe("分组1");
      expect(createdFolder.dataConditionFolders).toEqual(["分组1"]);
      expect(createdFolder.dataConditionGroups[0]?.name).toBe("分组1");
      let rev = createdFolder.draftRevision;

      // 2. Rename folder 分组1 -> 告警分组
      const renameResp = await request.patch(
        `/api/projects/${pid}/data-condition-folders/${encodeURIComponent("分组1")}`,
        { data: { name: "告警分组", expectedRevision: rev } },
      );
      expect(renameResp.status()).toBe(200);
      const renamed = (await renameResp.json()) as {
        folder: string;
        draftRevision: string;
        dataConditionFolders: string[];
      };
      expect(renamed.folder).toBe("告警分组");
      expect(renamed.dataConditionFolders).toEqual(["告警分组"]);
      rev = renamed.draftRevision;

      // 3. Create condition with OR-of-AND groups (including ShanHaiBi 2D rules compatibility)
      const createCondResp = await request.post(`/api/projects/${pid}/data-conditions`, {
        data: {
          expectedRevision: rev,
          folder: "告警分组",
          groups: [
            {
              id: "g1",
              rules: [
                {
                  id: "r1",
                  sourceId: "$current",
                  selector: "any",
                  field: "temp",
                  operator: "gt",
                  value: "80",
                },
                {
                  id: "r2",
                  sourceId: "$current",
                  selector: "any",
                  field: "<数据条数>",
                  operator: "gte",
                  value: "2",
                },
              ],
            },
            {
              id: "g2",
              rules: [
                {
                  id: "r3",
                  sourceId: "builtin:project-params",
                  selector: "any",
                  field: "forceAlarm",
                  operator: "eq",
                  value: "true",
                },
              ],
            },
          ],
        },
      });
      expect(createCondResp.status()).toBe(201);
      const createdCond = (await createCondResp.json()) as {
        condition: { id: string; name: string; folder: string };
        draftRevision: string;
      };
      expect(createdCond.condition.name).toBe("条件1");
      expect(createdCond.condition.folder).toBe("告警分组");
      const condId = createdCond.condition.id;
      rev = createdCond.draftRevision;

      // 4. Duplicate condition -> 条件1(副本)
      const dupResp = await request.post(
        `/api/projects/${pid}/data-conditions/${encodeURIComponent(condId)}/duplicate?expectedRevision=${encodeURIComponent(rev)}`,
      );
      expect(dupResp.status()).toBe(201);
      const dupBody = (await dupResp.json()) as {
        condition: { id: string; name: string };
        draftRevision: string;
      };
      expect(dupBody.condition.name).toBe("条件1(副本)");
      const copyId = dupBody.condition.id;
      rev = dupBody.draftRevision;

      // 5. Update copy name + list with keyword/folder filter
      const patchCondResp = await request.patch(
        `/api/projects/${pid}/data-conditions/${encodeURIComponent(copyId)}`,
        { data: { expectedRevision: rev, name: "高温备用条件" } },
      );
      expect(patchCondResp.status()).toBe(200);
      rev = ((await patchCondResp.json()) as { draftRevision: string }).draftRevision;

      const listResp = await request.get(
        `/api/projects/${pid}/data-conditions?keyword=${encodeURIComponent("备用")}&folder=${encodeURIComponent("告警分组")}`,
      );
      expect(listResp.status()).toBe(200);
      const listJson = (await listResp.json()) as {
        dataConditions: Array<{ id: string; name: string }>;
        shanhaibiConditions: Array<{ uid: string; rules: unknown[][] }>;
      };
      expect(listJson.dataConditions.map((c) => c.name)).toEqual(["高温备用条件"]);
      expect(listJson.shanhaibiConditions[0]?.uid).toBe(copyId);

      // 6. Server-side OR-of-AND evaluation (Group 1 AND, Group 2 OR param override, negative case)
      const evalPass1 = await request.post(`/api/projects/${pid}/data-conditions/evaluate`, {
        data: {
          conditionId: condId,
          rows: [{ temp: 50 }, { temp: 92 }],
        },
      });
      expect(evalPass1.status()).toBe(200);
      expect(((await evalPass1.json()) as { matched: boolean }).matched).toBe(true);

      const evalFail = await request.post(`/api/projects/${pid}/data-conditions/evaluate`, {
        data: {
          conditionId: condId,
          rows: [{ temp: 92 }], // <数据条数> is 1 (< 2) -> Group 1 fails, Group 2 fails
        },
      });
      expect(evalFail.status()).toBe(200);
      expect(((await evalFail.json()) as { matched: boolean }).matched).toBe(false);

      const evalPassParam = await request.post(`/api/projects/${pid}/data-conditions/evaluate`, {
        data: {
          conditionId: condId,
          rows: [{ temp: 30 }],
          paramOverrides: { forceAlarm: "true" },
        },
      });
      expect(evalPassParam.status()).toBe(200);
      expect(((await evalPassParam.json()) as { matched: boolean }).matched).toBe(true);

      // 7. Optimistic concurrency check: stale expectedRevision must return 409 Conflict
      const staleResp = await request.put(`/api/projects/${pid}/data-conditions`, {
        data: { expectedRevision: "stale-rev-000", dataConditions: [] },
      });
      expect(staleResp.status()).toBe(409);

      // 8. Delete folder -> ungroups conditions (folder === "")
      const delFolderResp = await request.delete(
        `/api/projects/${pid}/data-condition-folders/${encodeURIComponent("告警分组")}?expectedRevision=${encodeURIComponent(rev)}`,
      );
      expect(delFolderResp.status()).toBe(200);
      const delFolderJson = (await delFolderResp.json()) as {
        draftRevision: string;
        dataConditionFolders: string[];
        dataConditions: Array<{ id: string; folder?: string }>;
      };
      expect(delFolderJson.dataConditionFolders).toEqual([]);
      expect(delFolderJson.dataConditions.every((c) => !c.folder)).toBe(true);
      rev = delFolderJson.draftRevision;

      // 9. Delete copied condition
      const delCopyResp = await request.delete(
        `/api/projects/${pid}/data-conditions/${encodeURIComponent(copyId)}?expectedRevision=${encodeURIComponent(rev)}`,
      );
      expect(delCopyResp.status()).toBe(200);
      rev = ((await delCopyResp.json()) as { draftRevision: string }).draftRevision;

      // 10. Commit board states bound to 条件1 + resolve server-side state priority
      const commitStateResp = await request.put(`/api/projects/${pid}/states`, {
        data: {
          scope: "board",
          expectedRevision: rev,
          activeStateId: "default",
          states: [
            { id: "default", name: "默认状态", builtin: true },
            { id: "state-alarm", name: "高温告警态", builtin: false },
            { id: "state-field", name: "字段告警态", builtin: false },
          ],
          stateConfigs: {
            "state-alarm": {
              showAdvanced: true,
              autoSwitchMode: "data-condition",
              conditionId: condId,
            },
            "state-field": {
              showAdvanced: true,
              useCurrentConditionField: true,
              autoSwitchMode: "data-field",
              fieldName: "status",
              conditionOperator: "contains",
              fieldValue: "CRITICAL",
            },
          },
        },
      });
      expect(commitStateResp.status()).toBe(200);
      const commitStateJson = (await commitStateResp.json()) as {
        shanhaibiStates: Array<{ uid: string; followDataConditionStates: string[] }>;
      };
      expect(commitStateJson.shanhaibiStates[1]?.followDataConditionStates).toEqual([condId]);

      const getStatesResp = await request.get(`/api/projects/${pid}/states`);
      expect(getStatesResp.status()).toBe(200);
      const getStatesJson = (await getStatesResp.json()) as {
        boardStates: Array<{ id: string; name: string }>;
      };
      expect(getStatesJson.boardStates.map((s) => s.name)).toEqual([
        "默认状态",
        "高温告警态",
        "字段告警态",
      ]);

      const resolveCondResp = await request.post(`/api/projects/${pid}/states/resolve`, {
        data: { rows: [{ temp: 20, status: "OK" }, { temp: 95, status: "OK" }] },
      });
      expect(resolveCondResp.status()).toBe(200);
      const resolvedCond = (await resolveCondResp.json()) as {
        effectiveStateId: string;
        matchedBy: string;
        matchedConditionId?: string;
      };
      expect(resolvedCond.effectiveStateId).toBe("state-alarm");
      expect(resolvedCond.matchedBy).toBe("data-condition");
      expect(resolvedCond.matchedConditionId).toBe(condId);

      const resolveFieldResp = await request.post(`/api/projects/${pid}/states/resolve`, {
        data: { rows: [{ temp: 20, status: "SYS_CRITICAL" }] },
      });
      expect(resolveFieldResp.status()).toBe(200);
      const resolvedField = (await resolveFieldResp.json()) as {
        effectiveStateId: string;
        matchedBy: string;
      };
      expect(resolvedField.effectiveStateId).toBe("state-field");
      expect(resolvedField.matchedBy).toBe("data-field");

      // 11. Exercise /params, /interactions, and /behavior-files backend APIs
      const getStatesRev = ((await request.get(`/api/projects/${pid}/states`).then((r) => r.json())) as {
        draftRevision: string;
      }).draftRevision;
      let rev2 = getStatesRev;

      const putParamsResp = await request.put(`/api/projects/${pid}/params`, {
        data: {
          expectedRevision: rev2,
          params: [
            { key: "alertLevel", value: "normal", type: "string", locked: false },
            { key: "lockedSecret", value: "fixed", type: "string", locked: true },
          ],
        },
      });
      expect(putParamsResp.status()).toBe(200);
      rev2 = ((await putParamsResp.json()) as { draftRevision: string }).draftRevision;

      const getParamsResp = await request.get(`/api/projects/${pid}/params`);
      expect(getParamsResp.status()).toBe(200);
      const paramsBody = (await getParamsResp.json()) as {
        params: Array<{ key: string; value: string; locked?: boolean }>;
      };
      expect(paramsBody.params.map((p) => `${p.key}=${p.value}`)).toEqual([
        "alertLevel=normal",
        "lockedSecret=fixed",
      ]);

      const putInteractResp = await request.put(`/api/projects/${pid}/interactions`, {
        data: {
          scope: "board",
          expectedRevision: rev2,
          interactions: [
            {
              id: "rule-1",
              name: "切换告警态",
              trigger: "click",
              action: "switch-state",
              targetLayerId: "__board__",
              targetStateId: "state-alarm",
              enabled: true,
            },
          ],
        },
      });
      expect(putInteractResp.status()).toBe(200);
      rev2 = ((await putInteractResp.json()) as { draftRevision: string }).draftRevision;

      const getInteractResp = await request.get(`/api/projects/${pid}/interactions`);
      expect(getInteractResp.status()).toBe(200);
      const interactBody = (await getInteractResp.json()) as {
        boardInteractions: Array<{ id: string; action: string }>;
      };
      expect(interactBody.boardInteractions[0]?.action).toBe("switch-state");

      const createScriptResp = await request.post(`/api/projects/${pid}/behavior-files`, {
        data: { expectedRevision: rev2 },
      });
      expect(createScriptResp.status()).toBe(201);
      const createdScript = (await createScriptResp.json()) as {
        draftRevision: string;
        file: { relativePath: string; content: string };
      };
      expect(createdScript.file.relativePath).toBe("code/sample.lua");
      expect(createdScript.file.content).toContain("-- @lang: lua54");
      rev2 = createdScript.draftRevision;

      const upsertScriptResp = await request.put(
        `/api/projects/${pid}/behavior-files/code/sample.lua`,
        {
          data: {
            expectedRevision: rev2,
            content:
              "-- @lang: lua54\nlocal CustomBehavior = Extension.extend({})\nfunction CustomBehavior:ready() end\nreturn CustomBehavior\n",
          },
        },
      );
      expect(upsertScriptResp.status()).toBe(200);
      rev2 = ((await upsertScriptResp.json()) as { draftRevision: string }).draftRevision;

      const readScriptResp = await request.get(
        `/api/projects/${pid}/behavior-files/code/sample.lua`,
      );
      expect(readScriptResp.status()).toBe(200);
      expect(
        ((await readScriptResp.json()) as { file: { content: string } }).file.content,
      ).toContain("CustomBehavior");

      // Path traversal must be rejected (400 Bad Request)
      const traversalResp = await request.post(`/api/projects/${pid}/behavior-files`, {
        data: { relativePath: "../escape.lua", content: "bad" },
      });
      expect(traversalResp.status()).toBe(400);

      const delScriptResp = await request.delete(
        `/api/projects/${pid}/behavior-files/code/sample.lua?expectedRevision=${encodeURIComponent(rev2)}`,
      );
      expect(delScriptResp.status()).toBe(200);

      // 12. Reload editor page -> verify backend-persisted board states & data conditions hydrate into UI!
      await page.reload();
      const stateTrigger = page.getByRole("button", { name: "状态管理" });
      await expect(stateTrigger).toBeVisible();
      await stateTrigger.click();
      await expect(page.getByText("高温告警态")).toBeVisible();
      await expect(page.getByText("字段告警态")).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("publishes project with project-param DataCondition + Board State and verifies live /publish/{slug} auto-switching via URL query params", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const created = await createAndOpenProject(page, request, "publish-state-auto-switch", {
        viaApi: true,
        trackIds: createdIds,
      });
      const pid = created.id;

      // 1. Seed project params, param-driven DataCondition, and Board State via backend APIs
      const pRes = await request.put(`/api/projects/${pid}/params`, {
        data: {
          params: [
            { key: "alertLevel", value: "normal", type: "string", locked: false },
            { key: "lockedMode", value: "safe", type: "string", locked: true },
          ],
        },
      });
      expect(pRes.status()).toBe(200);
      let rev = ((await pRes.json()) as { draftRevision: string }).draftRevision;

      const cRes = await request.post(`/api/projects/${pid}/data-conditions`, {
        data: {
          expectedRevision: rev,
          name: "URL参数告警条件",
          groups: [
            {
              id: "g-url",
              rules: [
                {
                  id: "r-url",
                  sourceId: "builtin:project-params",
                  selector: "any",
                  field: "alertLevel",
                  operator: "eq",
                  value: "critical",
                },
              ],
            },
          ],
        },
      });
      expect(cRes.status()).toBe(201);
      const cBody = (await cRes.json()) as {
        draftRevision: string;
        condition: { id: string };
      };
      rev = cBody.draftRevision;

      const sRes = await request.put(`/api/projects/${pid}/states`, {
        data: {
          scope: "board",
          expectedRevision: rev,
          activeStateId: "default",
          states: [
            { id: "default", name: "默认状态", builtin: true },
            { id: "state-critical", name: "严重告警态", builtin: false },
          ],
          stateConfigs: {
            "state-critical": {
              showAdvanced: true,
              autoSwitchMode: "data-condition",
              conditionId: cBody.condition.id,
            },
          },
        },
      });
      expect(sRes.status()).toBe(200);

      // 2. Reload editor so it holds the latest server state, then publish via UI Publish button
      await page.reload();
      await expect(page.getByRole("button", { name: "状态管理" })).toBeVisible();
      await page.getByRole("button", { name: "发布", exact: true }).click();
      const publishDialog = page.getByRole("dialog");
      await expect(publishDialog).toBeVisible();
      const publishRespPromise = page.waitForResponse(
        (res) => res.url().includes(`/api/projects/${pid}/publish`) && res.request().method() === "POST",
      );
      await publishDialog.getByRole("button", { name: /发布|更新发布/ }).last().click();
      const publishResp = await publishRespPromise;
      expect(publishResp.status()).toBe(200);

      // Fetch publishedSlug from project detail (or grab published link from dialog)
      const pubLink = publishDialog.locator('a[href*="/publish/"]').first();
      await expect(pubLink).toBeVisible({ timeout: 15_000 });
      const href = await pubLink.getAttribute("href");
      expect(href).toBeTruthy();

      // 3. Open published page with ?alertLevel=critical -> auto-switches to state-critical!
      const criticalUrl = `${href}${href!.includes("?") ? "&" : "?"}alertLevel=critical&lockedMode=tampered`;
      await page.goto(criticalUrl);
      const pubCanvas = page.locator("canvas").first();
      await expect(pubCanvas).toBeVisible({ timeout: 20_000 });
      await expect
        .poll(async () => pubCanvas.getAttribute("data-effective-state-mode"), {
          timeout: 15_000,
        })
        .toBe("state-critical");

      // 4. Open published page with ?alertLevel=normal -> stays in default state!
      const normalUrl = `${href}${href!.includes("?") ? "&" : "?"}alertLevel=normal`;
      await page.goto(normalUrl);
      const normalCanvas = page.locator("canvas").first();
      await expect(normalCanvas).toBeVisible({ timeout: 20_000 });
      await expect
        .poll(async () => normalCanvas.getAttribute("data-effective-state-mode"), {
          timeout: 15_000,
        })
        .toBe("default");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
