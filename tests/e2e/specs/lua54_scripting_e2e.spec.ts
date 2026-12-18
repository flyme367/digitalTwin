import { expect, test, type ConsoleMessage, type Page, type Response } from "@playwright/test";
import type {
  DecodedTwinExtensionScriptSummary,
  DecodedTwinSceneDocument,
} from "../support/flatbuffersWire";
import {
  addChartByName,
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  computePngDiffRatio,
  create3DProject,
  createProjectViaApi,
  enterTwin3DEditMode,
  exitTwin3DEditMode,
  getProjectViaApi,
  getRuntimeEnv,
  publishCurrentProject,
  saveProjectViaMenu,
  select3DTreeNode,
  selectBoardLayer,
  selectChartCategory,
  selectRightPanelTab,
  waitForAnimationFrames,
  waitForCanvasReady,
  type ProjectDetailResult,
} from "../support/twin3dOracles";

interface BehaviorFileDto {
  relativePath: string;
  content: string;
  updatedAtMs: number;
}

interface BehaviorFilesListResponse {
  ok: boolean;
  projectId: string;
  draftRevision: string | null;
  files: BehaviorFileDto[];
}

interface BehaviorFileResponse {
  ok: boolean;
  message?: string;
  projectId: string;
  draftRevision: string | null;
  file: BehaviorFileDto;
}

interface DeleteBehaviorFileResponse {
  ok: boolean;
  message: string;
  projectId: string;
  draftRevision: string;
  relativePath: string;
}

interface CapturedLuaAlarm {
  kind?: string;
  scriptId?: string;
  nodeId?: string;
  severity?: string | number;
  code?: string;
  message?: string;
}

interface CapturedDevEvent {
  eventName?: string;
  payload?: unknown;
  layerId?: string;
}

interface CapturedLuaEvents {
  alarms: CapturedLuaAlarm[];
  events: CapturedDevEvent[];
}

const CAPTURE_KEY = "__e2eLua54Events";

const SCRIPT_NAME = "e2e-lua54-monitor";

// Luau-only type annotation syntax: must be rejected by the Wasmoon Lua 5.4 validator Worker.
const INVALID_LUAU_ONLY_SCRIPT = `local threshold: number = 80
return threshold`;

// Standard Lua 5.4 script exercising:
// - Lua 5.4 syntax/semantics (<const>, integer division //, math.type, bitwise |, _VERSION)
// - Sandbox isolation (io/os/package/debug/dofile/loadfile/require/collectgarbage scrubbed,
//   binary bytecode load blocked, stdlib tables read-only)
// - on_init / on_tick lifecycle, twin.state persistence, snapshot.nodes & snapshot.telemetry
// - Bevy WASM Command Pattern mutation (twin.patch_node visible false/true) + alarm + event
const VALID_LUA54_SCRIPT = `local THRESHOLD <const> = 80.0
local RECOVERY <const> = 40.0

local function probe_sandbox()
  local scrubbed = (io == nil)
    and (os == nil)
    and (package == nil)
    and (debug == nil)
    and (dofile == nil)
    and (loadfile == nil)
    and (require == nil)
    and (collectgarbage == nil)
  local bc_fn = load("\\x1bLua")
  local bytecode_blocked = (bc_fn == nil)
  local ro_ok = pcall(function()
    math.sin = 123
  end)
  local stdlib_readonly = (ro_ok == false)
  local ratio = 17 // 5
  local is_int = (math.type(ratio) == "integer")
  return scrubbed and bytecode_blocked and stdlib_readonly and is_int,
    scrubbed,
    bytecode_blocked,
    stdlib_readonly,
    ratio,
    (1 | 2)
end

function on_init(ctx)
  twin.state.initialized = true
  twin.state.alarmed = false
  twin.state.ticks = 0
  local ok, scrubbed, bc_blocked, ro, ratio, mask = probe_sandbox()
  twin.emit_event("e2e_lua_ready", {
    version = _VERSION,
    target = ctx.target_node_id,
    sandboxOk = ok,
    scrubbed = scrubbed,
    bytecodeBlocked = bc_blocked,
    stdlibReadonly = ro,
    ratio = ratio,
    mask = mask,
  })
end

function on_tick(snapshot, ctx)
  local id = ctx.target_node_id
  if not id then return end
  twin.state.ticks = (twin.state.ticks or 0) + 1
  local temp = snapshot.telemetry[id]["temperature"]
  if type(temp) ~= "number" then return end

  local node = snapshot.nodes[id]
  local ok, scrubbed, bc_blocked, ro, ratio, mask = probe_sandbox()

  if temp >= THRESHOLD and not twin.state.alarmed then
    twin.state.alarmed = true
    twin.patch_node(id, { visible = false })
    twin.raise_alarm(
      "E2E_LUA_OVERHEAT",
      "Lua54 temp=" .. tostring(temp) .. " ver=" .. tostring(_VERSION) .. " sandboxOk=" .. tostring(ok),
      "critical",
      id
    )
    twin.emit_event("e2e_lua_evt", {
      phase = "alarm",
      version = _VERSION,
      target = id,
      temp = temp,
      hasNodeSnapshot = (node ~= nil),
      sandboxOk = ok,
      scrubbed = scrubbed,
      bytecodeBlocked = bc_blocked,
      stdlibReadonly = ro,
      ratio = ratio,
      mask = mask,
      ticks = twin.state.ticks,
    })
  elseif temp <= RECOVERY and twin.state.alarmed then
    twin.state.alarmed = false
    twin.patch_node(id, { visible = true })
    twin.emit_event("e2e_lua_evt", {
      phase = "recovered",
      version = _VERSION,
      target = id,
      temp = temp,
      sandboxOk = ok,
    })
  elseif temp < THRESHOLD and not twin.state.alarmed and not twin.state.saw_normal then
    twin.state.saw_normal = true
    twin.emit_event("e2e_lua_evt", {
      phase = "normal",
      temp = temp,
      ticks = twin.state.ticks,
    })
  end
end`;

function encodeBehaviorPath(relativePath: string): string {
  return relativePath
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

function resolvePublishUrl(baseUrl: string, publishPath: string): string {
  return publishPath.startsWith("http")
    ? publishPath
    : `${baseUrl}${publishPath.startsWith("/") ? "" : "/"}${publishPath}`;
}

function findEmbeddedTwinScene(detail: ProjectDetailResult): DecodedTwinSceneDocument {
  const boards = detail.dtpj?.boards ?? [];
  for (const board of boards) {
    if (board.dtcd?.activeBoard.twinScene) {
      return board.dtcd.activeBoard.twinScene;
    }
    for (const layer of board.dtcd?.activeBoard.layers ?? []) {
      if (layer.twinScene) {
        return layer.twinScene;
      }
    }
  }
  throw new Error("Expected at least one 3D twinScene in project DTPJ snapshot");
}

function findExtensionByName(
  twinScene: DecodedTwinSceneDocument,
  name: string,
): DecodedTwinExtensionScriptSummary | undefined {
  return twinScene.extensions.find((ext) => ext.name === name);
}

function installLuaEventCaptureSource(key: string): string {
  return `(() => {
    const store = { alarms: [], events: [] };
    window[${JSON.stringify(key)}] = store;
    window.addEventListener("dt:lua-alarm", (ev) => {
      store.alarms.push(ev && typeof ev === "object" && "detail" in ev ? ev.detail : null);
    });
    window.addEventListener("dt:dev-event", (ev) => {
      store.events.push(ev && typeof ev === "object" && "detail" in ev ? ev.detail : null);
    });
  })();`;
}

async function readCapturedLuaEvents(page: Page): Promise<CapturedLuaEvents> {
  return page.evaluate((key) => {
    const store = (window as unknown as Record<string, CapturedLuaEvents | undefined>)[key];
    return store
      ? { alarms: [...store.alarms], events: [...store.events] }
      : { alarms: [], events: [] };
  }, CAPTURE_KEY);
}

async function dispatchLuaTelemetry(
  page: Page,
  nodeId: string,
  temperature: number,
): Promise<void> {
  await page.evaluate(
    ({ id, temp }) => {
      window.dispatchEvent(
        new CustomEvent("dt:lua-telemetry", {
          detail: [{ nodeId: id, metric: "temperature", value: temp }],
        }),
      );
    },
    { id: nodeId, temp: temperature },
  );
}

function parseEventPayload(raw: unknown): Record<string, unknown> {
  if (typeof raw === "string") {
    return JSON.parse(raw) as Record<string, unknown>;
  }
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  throw new Error(`Unexpected dt:dev-event payload: ${JSON.stringify(raw)}`);
}

function attachLuaWarningCollector(page: Page): { warnings: string[]; detach: () => void } {
  const warnings: string[] = [];
  const onConsole = (msg: ConsoleMessage) => {
    if (msg.type() !== "warning") return;
    const text = msg.text();
    if (
      text.includes("[preview-lua54:") ||
      text.includes("[publish-lua54:") ||
      text.includes("apply_lua_command_batch")
    ) {
      warnings.push(text);
    }
  };
  page.on("console", onConsole);
  return {
    warnings,
    detach: () => page.off("console", onConsole),
  };
}

function attachLuaAssetTracker(page: Page): {
  responses: Array<{ url: string; status: number; contentType: string }>;
  workerUrls: string[];
  detach: () => void;
} {
  const responses: Array<{ url: string; status: number; contentType: string }> = [];
  const workerUrls: string[] = page.workers().map((w) => w.url());
  const onResponse = (res: Response) => {
    const url = res.url();
    if (/luaScript\.worker[^/]*\.js|glue-[^/]*\.wasm/i.test(url)) {
      responses.push({
        url,
        status: res.status(),
        contentType: res.headers()["content-type"] ?? "",
      });
    }
  };
  const onWorker = (worker: { url: () => string }) => {
    workerUrls.push(worker.url());
  };
  page.on("response", onResponse);
  page.on("worker", onWorker);
  return {
    responses,
    workerUrls,
    detach: () => {
      page.off("response", onResponse);
      page.off("worker", onWorker);
    },
  };
}

async function selectLua54Language(codePanel: ReturnType<Page["locator"]>, page: Page): Promise<void> {
  const langTrigger = codePanel.getByRole("combobox", { name: "脚本语言" }).first();
  await expect(langTrigger).toBeVisible();
  await langTrigger.click();
  const luaOption = page
    .getByRole("option", { name: /Lua 5\.4（跨端沙箱/ })
    .first();
  await expect(luaOption).toBeVisible();
  await luaOption.click();
  await expect(langTrigger).toContainText("Lua 5.4");
}

test.describe("Lua 5.4 scripting end-to-end", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds.splice(0, createdIds.length));
  });

  test("L54-01: .lua behavior-file API CRUD, revision checks, DB persistence, and path/dialect validation", async ({
    request,
  }) => {
    const env = getRuntimeEnv();
    const project = await createProjectViaApi(request, "lua54-crud", "industrial-park");
    createdIds.push(project.id);

    const base = `${env.baseUrl}/api/projects/${encodeURIComponent(project.id)}/behavior-files`;

    // 1. Empty initial list
    const listEmptyRes = await request.get(base);
    expect(listEmptyRes.status()).toBe(200);
    const listEmpty = (await listEmptyRes.json()) as BehaviorFilesListResponse;
    expect(listEmpty.ok).toBe(true);
    expect(listEmpty.projectId).toBe(project.id);
    expect(listEmpty.files).toEqual([]);

    // 2. Create .lua with leading slash and no content -> normalized path + default Lua 5.4 template
    const createRes = await request.post(base, {
      data: { relativePath: "/code/pump_monitor.lua" },
    });
    expect(createRes.status()).toBe(201);
    const created = (await createRes.json()) as BehaviorFileResponse;
    expect(created.ok).toBe(true);
    expect(created.file.relativePath).toBe("code/pump_monitor.lua");
    expect(created.file.content).toContain("-- @lang: lua54");
    expect(created.file.content).toContain("function on_tick");
    expect(created.file.content).not.toContain("export default class");
    expect(created.file.updatedAtMs).toBeGreaterThan(0);
    expect(created.draftRevision).toBeTruthy();
    const rev1 = created.draftRevision as string;

    // 3. Duplicate create -> 409 Conflict
    const dupRes = await request.post(base, {
      data: { relativePath: "code/pump_monitor.lua", content: "-- dup" },
    });
    expect(dupRes.status()).toBe(409);

    // 4. List & Read back created .lua
    const listOneRes = await request.get(base);
    expect(listOneRes.status()).toBe(200);
    const listOne = (await listOneRes.json()) as BehaviorFilesListResponse;
    expect(listOne.files.map((f) => f.relativePath)).toEqual(["code/pump_monitor.lua"]);

    const readOneRes = await request.get(`${base}/${encodeBehaviorPath("code/pump_monitor.lua")}`);
    expect(readOneRes.status()).toBe(200);
    const readOne = (await readOneRes.json()) as BehaviorFileResponse;
    expect(readOne.file.content).toBe(created.file.content);

    // 5. Update via PUT with matching expectedRevision
    const updatedContent = `-- @lang: lua54\nlocal LIMIT <const> = 88.5\nfunction on_tick(snapshot, ctx)\n  local _ = LIMIT\nend\n`;
    const putRes = await request.put(`${base}/${encodeBehaviorPath("code/pump_monitor.lua")}`, {
      data: { content: updatedContent, expectedRevision: rev1 },
    });
    expect(putRes.status()).toBe(200);
    const updated = (await putRes.json()) as BehaviorFileResponse;
    expect(updated.ok).toBe(true);
    expect(updated.file.content).toBe(updatedContent);
    expect(updated.draftRevision).toBeTruthy();
    expect(updated.draftRevision).not.toBe(rev1);
    const rev2 = updated.draftRevision as string;

    // 6. Stale expectedRevision on PUT -> 409 Conflict and content unchanged
    const stalePutRes = await request.put(`${base}/${encodeBehaviorPath("code/pump_monitor.lua")}`, {
      data: { content: "-- stale overwrite", expectedRevision: rev1 },
    });
    expect(stalePutRes.status()).toBe(409);

    const readAfterStale = (await (
      await request.get(`${base}/${encodeBehaviorPath("code/pump_monitor.lua")}`)
    ).json()) as BehaviorFileResponse;
    expect(readAfterStale.file.content).toBe(updatedContent);

    // 7. Verify DB project snapshot metadata, runtime JSON behaviorFiles, __dtcdRuntimeStub marker,
    //    and that industrial-park DTCD template nodes remain intact.
    const detail = await getProjectViaApi(request, project.id);
    expect(detail.meta.draftRevision).toBe(rev2);
    const runtimeJson = JSON.stringify(detail.dtpj?.runtime ?? []);
    expect(runtimeJson).toContain("code/pump_monitor.lua");
    expect(runtimeJson).toContain("LIMIT <const> = 88.5");
    expect(runtimeJson).toContain('"__dtcdRuntimeStub":true');
    expect(findEmbeddedTwinScene(detail).nodes.some((n) => n.name?.includes("办公塔楼 A"))).toBe(
      true,
    );

    // 8. PUT upsert creates a new nested uppercase .LUA file
    const nestedContent = "-- @lang: lua54\nfunction on_init(ctx) end\n";
    const upsertRes = await request.put(`${base}/${encodeBehaviorPath("code/nested/Sensor.LUA")}`, {
      data: { content: nestedContent, expectedRevision: rev2 },
    });
    expect(upsertRes.status()).toBe(200);
    const upserted = (await upsertRes.json()) as BehaviorFileResponse;
    expect(upserted.file.relativePath).toBe("code/nested/Sensor.LUA");
    expect(upserted.file.content).toBe(nestedContent);
    const rev3 = upserted.draftRevision as string;

    // 9. Backslash path normalization, explicit content, empty content, and 256 KiB size limit
    const winRes = await request.post(base, {
      data: {
        relativePath: "\\code\\win\\Pump.lua",
        content: "-- explicit lua\nreturn 1\n",
        expectedRevision: rev3,
      },
    });
    expect(winRes.status()).toBe(201);
    const winCreated = (await winRes.json()) as BehaviorFileResponse;
    expect(winCreated.file.relativePath).toBe("code/win/Pump.lua");
    expect(winCreated.file.content).toBe("-- explicit lua\nreturn 1\n");
    const rev4 = winCreated.draftRevision as string;

    // Stale expectedRevision on POST -> 409 Conflict
    const stalePostRes = await request.post(base, {
      data: { relativePath: "code/stale.lua", expectedRevision: rev3 },
    });
    expect(stalePostRes.status()).toBe(409);

    // Empty content allowed on PUT
    const emptyPutRes = await request.put(`${base}/${encodeBehaviorPath("code/win/Pump.lua")}`, {
      data: { content: "", expectedRevision: rev4 },
    });
    expect(emptyPutRes.status()).toBe(200);
    const emptyPut = (await emptyPutRes.json()) as BehaviorFileResponse;
    expect(emptyPut.file.content).toBe("");
    const rev5 = emptyPut.draftRevision as string;

    // Exact 256 KiB boundary succeeds; oversized (> 256 KiB, including multibyte UTF-8) rejected on POST & PUT
    const exactMax = "-- " + "a".repeat(256 * 1024 - 3);
    const exactPutRes = await request.put(`${base}/${encodeBehaviorPath("code/win/Pump.lua")}`, {
      data: { content: exactMax, expectedRevision: rev5 },
    });
    expect(exactPutRes.status()).toBe(200);
    const exactPut = (await exactPutRes.json()) as BehaviorFileResponse;
    expect(exactPut.file.content.length).toBe(256 * 1024);
    const rev5b = exactPut.draftRevision as string;

    const oversized = "a".repeat(256 * 1024 + 1);
    // 90_000 CJK chars = 90_000 JS UTF-16 code units (< 256 KiB), but 270_000 UTF-8 bytes (> 256 KiB).
    const oversizedUtf8 = "中".repeat(90_000);
    expect(
      (
        await request.post(base, {
          data: { relativePath: "code/too_big.lua", content: oversized },
        })
      ).status(),
    ).toBe(400);
    expect(
      (
        await request.post(base, {
          data: { relativePath: "code/too_big_utf8.lua", content: oversizedUtf8 },
        })
      ).status(),
    ).toBe(400);
    expect(
      (
        await request.put(`${base}/${encodeBehaviorPath("code/win/Pump.lua")}`, {
          data: { content: oversized, expectedRevision: rev5b },
        })
      ).status(),
    ).toBe(400);

    // 10. Missing file, unknown project UUID, & invalid project ID -> 404
    expect((await request.get(`${base}/${encodeBehaviorPath("code/missing.lua")}`)).status()).toBe(
      404,
    );
    expect(
      (
        await request.get(
          `${env.baseUrl}/api/projects/00000000-0000-0000-0000-000000000000/behavior-files`,
        )
      ).status(),
    ).toBe(404);
    expect(
      (await request.get(`${env.baseUrl}/api/projects/not-a-uuid/behavior-files`)).status(),
    ).toBe(404);

    // 11. Negative path & dialect validation (Luau must be rejected!)
    const invalidPaths = [
      "code/dialect.luau",
      "code/evil.sh",
      ".lua",
      "code/.lua",
      "code/ .lua",
      "../etc/passwd.lua",
      "code/__proto__/x.lua",
      "code/pump.lua/",
    ];
    for (const badPath of invalidPaths) {
      const badPost = await request.post(base, {
        data: { relativePath: badPath, content: "-- invalid" },
      });
      expect(badPost.status(), `POST should reject invalid path "${badPath}"`).toBe(400);
    }
    expect(
      (
        await request.put(`${base}/${encodeBehaviorPath("code/dialect.luau")}`, {
          data: { content: "local x: number = 1" },
        })
      ).status(),
    ).toBe(400);
    expect(
      (await request.get(`${base}/${encodeBehaviorPath("code/dialect.luau")}`)).status(),
    ).toBe(400);
    expect(
      (await request.delete(`${base}/${encodeBehaviorPath("code/dialect.luau")}`)).status(),
    ).toBe(400);

    // 12. Delete with stale revision -> 409; valid revision -> 200; duplicate delete -> 404
    const staleDel = await request.delete(
      `${base}/${encodeBehaviorPath("code/pump_monitor.lua")}?expectedRevision=${encodeURIComponent(rev5)}`,
    );
    expect(staleDel.status()).toBe(409);

    const del1Res = await request.delete(
      `${base}/${encodeBehaviorPath("code/pump_monitor.lua")}?expectedRevision=${encodeURIComponent(rev5b)}`,
    );
    expect(del1Res.status()).toBe(200);
    const del1 = (await del1Res.json()) as DeleteBehaviorFileResponse;
    expect(del1.ok).toBe(true);
    expect(del1.relativePath).toBe("code/pump_monitor.lua");
    expect(del1.draftRevision).not.toBe(rev5b);

    expect(
      (await request.get(`${base}/${encodeBehaviorPath("code/pump_monitor.lua")}`)).status(),
    ).toBe(404);
    expect(
      (await request.delete(`${base}/${encodeBehaviorPath("code/pump_monitor.lua")}`)).status(),
    ).toBe(404);

    const del2Res = await request.delete(
      `${base}/${encodeBehaviorPath("code/nested/Sensor.LUA")}?expectedRevision=${encodeURIComponent(del1.draftRevision)}`,
    );
    expect(del2Res.status()).toBe(200);
    const del2 = (await del2Res.json()) as DeleteBehaviorFileResponse;

    const del3Res = await request.delete(
      `${base}/${encodeBehaviorPath("code/win/Pump.lua")}?expectedRevision=${encodeURIComponent(del2.draftRevision)}`,
    );
    expect(del3Res.status()).toBe(200);

    const listFinal = (await (await request.get(base)).json()) as BehaviorFilesListResponse;
    expect(listFinal.files).toEqual([]);
  });

  test("L54-02: Editor Lua 5.4 authoring (validator Worker + DB reload) -> Preview & Publish Web Worker + Bevy WASM linkage", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(150_000);
    const env = getRuntimeEnv();
    const errorGate = attachErrorGate(page);
    const luaWarnings = attachLuaWarningCollector(page);
    const editorAssets = attachLuaAssetTracker(page);

    try {
      // 1. Create a 3D industrial-park project, seed a .lua behavior file, and open the editor
      const project = await createProjectViaApi(request, "lua54-e2e", "industrial-park");
      createdIds.push(project.id);
      const keepLuaContent = "-- @lang: lua54\nlocal KEEP <const> = 'preserved'\n";
      const seedBehaviorRes = await request.post(
        `${env.baseUrl}/api/projects/${encodeURIComponent(project.id)}/behavior-files`,
        { data: { relativePath: "code/keep_me.lua", content: keepLuaContent } },
      );
      expect(seedBehaviorRes.status()).toBe(201);

      await page.goto(`${env.baseUrl}/editor/${encodeURIComponent(project.id)}`);
      await waitForCanvasReady(page);

      const initialDetail = await getProjectViaApi(request, project.id);
      const initialTwin = findEmbeddedTwinScene(initialDetail);
      const towerNode = initialTwin.nodes.find((n) => n.name?.includes("办公塔楼 A"));
      expect(towerNode, "industrial-park should contain node 办公塔楼 A").toBeTruthy();
      const targetNodeId = towerNode!.id;

      // 2. Enter 3D edit mode, select 办公塔楼 A, open 代码 tab, add script & switch to Lua 5.4
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /办公塔楼 A/);
      const codePanel = await selectRightPanelTab(page, "代码");
      const addScriptBtn = codePanel.getByRole("button", { name: "添加脚本", exact: true }).first();
      await expect(addScriptBtn).toBeVisible();
      await addScriptBtn.click();

      const scriptNameInput = codePanel.getByRole("textbox", { name: "脚本名称" }).first();
      await expect(scriptNameInput).toBeVisible();
      await scriptNameInput.fill(SCRIPT_NAME);

      await selectLua54Language(codePanel, page);
      await expect(
        codePanel.getByText(/Lua 5\.4 沙箱：Web 端运行于 Wasmoon Web Worker/).first(),
      ).toBeVisible();

      const editorArea = codePanel.locator("textarea").first();
      await expect(editorArea).toBeVisible();
      await expect(editorArea).toHaveValue(/标准 Lua 5\.4 跨端沙箱脚本/);

      // 2b. Verify real CodeMirror 6 rendering: computed theme colors/border, line numbers,
      //     focus styling, direct .cm-content editing, and `twin.` autocompletion.
      const cmWrapper = codePanel.locator('[data-testid="lua-codemirror-editor"]').first();
      const cmEditor = cmWrapper.locator(".cm-editor").first();
      const cmContent = cmWrapper.locator(".cm-content").first();
      await expect(cmEditor).toBeVisible();
      await expect(cmContent).toBeVisible();
      await expect(cmContent).toContainText(/标准 Lua 5\.4 跨端沙箱脚本/);

      const cmStyles = await cmEditor.evaluate((el) => {
        const cs = getComputedStyle(el);
        return {
          backgroundColor: cs.backgroundColor,
          color: cs.color,
          borderTopWidth: cs.borderTopWidth,
          borderTopStyle: cs.borderTopStyle,
          borderTopColor: cs.borderTopColor,
        };
      });
      expect(cmStyles.backgroundColor, "CM6 backgroundColor must not be transparent").not.toBe(
        "rgba(0, 0, 0, 0)",
      );
      expect(cmStyles.backgroundColor).not.toBe("transparent");
      expect(cmStyles.borderTopStyle).toBe("solid");
      expect(Number.parseFloat(cmStyles.borderTopWidth)).toBeGreaterThanOrEqual(1);
      expect(cmStyles.borderTopColor, "CM6 borderColor must not be transparent").not.toBe(
        "rgba(0, 0, 0, 0)",
      );
      expect(cmStyles.borderTopColor).not.toBe("transparent");

      const cmLineNumbers = cmWrapper.locator(".cm-lineNumbers .cm-gutterElement");
      await expect(cmLineNumbers.filter({ hasText: /^1$/ }).first()).toBeVisible();
      const visibleLineNumbers = await cmLineNumbers.evaluateAll(
        (els) =>
          els.filter(
            (el) =>
              getComputedStyle(el).visibility !== "hidden" &&
              el.getBoundingClientRect().height > 0,
          ).length,
      );
      expect(visibleLineNumbers).toBeGreaterThanOrEqual(2);

      await cmContent.click();
      await expect(cmEditor).toHaveClass(/cm-focused/);
      const focusedBorderColor = await cmEditor.evaluate(
        (el) => getComputedStyle(el).borderTopColor,
      );
      expect(focusedBorderColor).not.toBe("rgba(0, 0, 0, 0)");
      expect(focusedBorderColor).not.toBe(cmStyles.borderTopColor);

      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
      await page.keyboard.type("twin.");

      const completionTooltip = page.locator(".cm-tooltip-autocomplete").first();
      await expect(completionTooltip).toBeVisible({ timeout: 10_000 });
      await expect(completionTooltip).toContainText("set_highlight");
      await expect(completionTooltip).toContainText("play_animation");
      await expect(completionTooltip).toContainText("set_badge_text");

      await page.keyboard.type("set_badge_");
      await expect(completionTooltip).toContainText("set_badge_text");
      await page.keyboard.press("Enter");
      await expect(cmContent).toContainText("twin.set_badge_text");
      await expect(editorArea).toHaveValue(/twin\.set_badge_text/);

      // 3. Luau-only syntax typed directly into CodeMirror 6 `.cm-content` must be rejected by
      //    the real Wasmoon Lua 5.4 validator Web Worker and highlighted inline by @codemirror/lint
      //    with its default SVG error marker icon (not a broken CSS content override).
      await cmContent.click();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
      await page.keyboard.insertText(INVALID_LUAU_ONLY_SCRIPT);
      await expect(cmContent).toContainText("local threshold: number = 80");
      await expect(editorArea).toHaveValue(INVALID_LUAU_ONLY_SCRIPT);
      const syntaxAlert = codePanel.getByRole("alert").filter({ hasText: "脚本语法错误" }).first();
      await expect(syntaxAlert).toBeVisible({ timeout: 20_000 });
      await expect(cmWrapper.locator(".cm-lintRange-error").first()).toBeVisible({
        timeout: 20_000,
      });
      const lintMarker = cmWrapper.locator(".cm-lint-marker-error").first();
      await expect(lintMarker).toBeVisible({
        timeout: 20_000,
      });
      const lintMarkerContent = await lintMarker.evaluate((el) => getComputedStyle(el).content);
      expect(
        lintMarkerContent,
        "CM6 .cm-lint-marker-error should use @codemirror/lint default SVG icon",
      ).toContain("data:image/svg+xml");
      await expect
        .poll(() => editorAssets.workerUrls.some((u) => /luaScript\.worker/i.test(u)), {
          timeout: 15_000,
          message: "Expected editor to spawn Wasmoon luaScript.worker for Lua 5.4 syntax validation",
        })
        .toBe(true);
      const edWorkerResp = editorAssets.responses.find((r) =>
        /\/assets\/luaScript\.worker.*\.js/i.test(r.url),
      );
      const edWasmResp = editorAssets.responses.find((r) =>
        /\/assets\/glue-.*\.wasm/i.test(r.url),
      );
      expect(edWorkerResp?.status, "Editor luaScript.worker JS should return 200").toBe(200);
      expect(edWasmResp?.status, "Editor Wasmoon glue.wasm should return 200").toBe(200);
      expect(edWasmResp?.contentType.toLowerCase()).toContain("wasm");

      // 4. Enter valid Lua 5.4 script directly into CodeMirror 6 `.cm-content` and confirm
      //    syntax error & CM6 lint diagnostics clear without touching the hidden mirror textarea.
      await cmContent.click();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
      await page.keyboard.insertText(VALID_LUA54_SCRIPT);
      await cmContent.evaluate((el) => (el as HTMLElement).blur());
      await expect(cmContent).toContainText("local THRESHOLD <const> = 80.0");
      await expect(editorArea).toHaveValue(/local THRESHOLD <const> = 80\.0/);
      await expect(syntaxAlert).toBeHidden({ timeout: 20_000 });
      await expect(cmWrapper.locator(".cm-lintRange-error")).toHaveCount(0, { timeout: 20_000 });

      // 4b. Verify key={script.id} isolation in tabs layout: switching between two Lua 5.4 script
      //     rows mounts distinct CM6 instances so undo history & diagnostics do not bleed across.
      await codePanel.getByRole("button", { name: "选项卡布局" }).first().click();
      await addScriptBtn.click();
      const secondNameInput = codePanel.getByRole("textbox", { name: "脚本名称" }).first();
      await secondNameInput.fill("e2e-lua54-temp");
      await selectLua54Language(codePanel, page);
      const tempCmContent = codePanel
        .locator('[data-testid="lua-codemirror-editor"] .cm-content')
        .first();
      await tempCmContent.click();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Backspace");
      await page.keyboard.insertText("local TEMP_ONLY <const> = 42");
      await expect(tempCmContent).toContainText("TEMP_ONLY");

      // Switch back to primary script tab: content must be VALID_LUA54_SCRIPT and Ctrl+Z must
      // NOT replay edits from e2e-lua54-temp.
      await codePanel.getByRole("button", { name: SCRIPT_NAME, exact: true }).first().click();
      const primaryCmContent = codePanel
        .locator('[data-testid="lua-codemirror-editor"] .cm-content')
        .first();
      await expect(primaryCmContent).toContainText("local THRESHOLD <const> = 80.0");
      await primaryCmContent.click();
      await page.keyboard.press("ControlOrMeta+z");
      await expect(primaryCmContent).not.toContainText("TEMP_ONLY");
      await expect(primaryCmContent).toContainText("local THRESHOLD <const> = 80.0");

      // Remove temporary second script so only SCRIPT_NAME is saved & tested in Preview/Publish.
      await codePanel.getByRole("button", { name: "e2e-lua54-temp", exact: true }).first().click();
      await codePanel.getByRole("button", { name: "删除" }).first().click();
      await expect(
        codePanel.getByRole("button", { name: "e2e-lua54-temp", exact: true }),
      ).toHaveCount(0);
      await waitForAnimationFrames(page, 2);

      // 5. Exit 3D edit mode, save to database, verify persisted DTPJ contains -- @lang: lua54
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);

      const savedDetail = await getProjectViaApi(request, project.id);
      const savedTwin = findEmbeddedTwinScene(savedDetail);
      const savedExt = findExtensionByName(savedTwin, SCRIPT_NAME);
      expect(savedExt, "Saved DB DTPJ snapshot must contain the Lua 5.4 extension").toBeTruthy();
      expect(savedExt!.enabled).toBe(true);
      expect(savedExt!.targetNodeId).toBe(targetNodeId);
      expect(savedExt!.code).toContain("-- @lang: lua54");
      expect(savedExt!.code).toContain("local THRESHOLD <const> = 80.0");
      expect(savedExt!.code).toContain("E2E_LUA_OVERHEAT");

      // Confirm editor save did not wipe pre-existing .lua behavior files stored in DTPJ runtime
      const keepAfterSaveRes = await request.get(
        `${env.baseUrl}/api/projects/${encodeURIComponent(project.id)}/behavior-files/${encodeBehaviorPath("code/keep_me.lua")}`,
      );
      expect(
        keepAfterSaveRes.status(),
        "Editor save (PATCH /api/projects/:id) must preserve existing .lua behavior files",
      ).toBe(200);
      const keepAfterSave = (await keepAfterSaveRes.json()) as BehaviorFileResponse;
      expect(keepAfterSave.file.content).toBe(keepLuaContent);

      // 6. Full browser reload from DB and verify lossless editor roundtrip
      await page.reload();
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /办公塔楼 A/);
      const reloadedCodePanel = await selectRightPanelTab(page, "代码");
      await expect(
        reloadedCodePanel.getByRole("textbox", { name: "脚本名称" }).first(),
      ).toHaveValue(SCRIPT_NAME);
      await expect(
        reloadedCodePanel.getByRole("combobox", { name: "脚本语言" }).first(),
      ).toContainText("Lua 5.4");
      await expect(reloadedCodePanel.locator("textarea").first()).toHaveValue(
        /local THRESHOLD <const> = 80\.0/,
      );
      await exitTwin3DEditMode(page);

      // 7. Preview mode: install event capture, open Preview, verify Web Worker + Bevy WASM linkage
      await page.evaluate(installLuaEventCaptureSource(CAPTURE_KEY));
      const previewAssets = attachLuaAssetTracker(page);
      try {
        await page.getByRole("button", { name: "预览", exact: true }).first().click();
        const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
        await expect(previewDialog).toBeVisible();
        await waitForAnimationFrames(page, 6);
        await assertCanvasNonBlank(page);

        await expect
          .poll(
            async () => {
              const captured = await readCapturedLuaEvents(page);
              return captured.events.find((e) => e.eventName === "e2e_lua_ready") ?? null;
            },
            {
              timeout: 20_000,
              message: "Expected Preview Wasmoon Lua 5.4 Worker to emit e2e_lua_ready from on_init",
            },
          )
          .not.toBeNull();

        const previewCapturedReady = await readCapturedLuaEvents(page);
        const previewReadyPayload = parseEventPayload(
          previewCapturedReady.events.find((e) => e.eventName === "e2e_lua_ready")!.payload,
        );
        expect(previewReadyPayload).toMatchObject({
          version: "Lua 5.4",
          target: targetNodeId,
          sandboxOk: true,
          scrubbed: true,
          bytecodeBlocked: true,
          stdlibReadonly: true,
          ratio: 3,
          mask: 3,
        });
        expect(previewAssets.workerUrls.some((u) => /luaScript\.worker/i.test(u))).toBe(true);

        const previewBaselinePng = await captureCanvasPng(page);

        // Normal telemetry below threshold: wait deterministically for on_tick to process it, no alarm emitted
        await dispatchLuaTelemetry(page, targetNodeId, 25.0);
        await expect
          .poll(
            async () => {
              const captured = await readCapturedLuaEvents(page);
              return captured.events.some(
                (e) =>
                  e.eventName === "e2e_lua_evt" && parseEventPayload(e.payload).phase === "normal",
              );
            },
            { timeout: 15_000, message: "Expected Preview Lua 5.4 script to process normal telemetry tick" },
          )
          .toBe(true);
        const afterNormal = await readCapturedLuaEvents(page);
        expect(afterNormal.alarms).toEqual([]);

        // High telemetry above threshold: alarm + event + Bevy WASM hides 办公塔楼 A
        await dispatchLuaTelemetry(page, targetNodeId, 92.5);
        await expect
          .poll(
            async () => {
              const captured = await readCapturedLuaEvents(page);
              return captured.alarms.find((a) => a.code === "E2E_LUA_OVERHEAT") ?? null;
            },
            {
              timeout: 15_000,
              message: "Expected Preview Lua 5.4 script to raise E2E_LUA_OVERHEAT alarm",
            },
          )
          .not.toBeNull();

        const afterAlarm = await readCapturedLuaEvents(page);
        const previewAlarm = afterAlarm.alarms.find((a) => a.code === "E2E_LUA_OVERHEAT")!;
        expect(previewAlarm.nodeId).toBe(targetNodeId);
        expect(previewAlarm.message).toContain("Lua 5.4");
        expect(previewAlarm.message).toContain("sandboxOk=true");

        const previewAlarmEvt = afterAlarm.events.find((e) => {
          if (e.eventName !== "e2e_lua_evt") return false;
          return parseEventPayload(e.payload).phase === "alarm";
        });
        expect(previewAlarmEvt).toBeTruthy();
        expect(parseEventPayload(previewAlarmEvt!.payload)).toMatchObject({
          phase: "alarm",
          version: "Lua 5.4",
          target: targetNodeId,
          temp: 92.5,
          hasNodeSnapshot: true,
          sandboxOk: true,
          ratio: 3,
          mask: 3,
        });

        await expect(
          previewDialog.getByText(/\[Lua 5\.4 告警:E2E_LUA_OVERHEAT\]/).first(),
        ).toBeVisible({ timeout: 10_000 });

        await waitForAnimationFrames(page, 8);
        const previewHiddenPng = await captureCanvasPng(page);
        const previewHideDiff = assertCanvasMutated(previewBaselinePng, previewHiddenPng, 0.0005);
        expect(previewHideDiff.diffRatio).toBeGreaterThanOrEqual(0.0005);

        // Recovery telemetry: Bevy WASM restores 办公塔楼 A visibility
        await dispatchLuaTelemetry(page, targetNodeId, 28.0);
        await expect
          .poll(
            async () => {
              const captured = await readCapturedLuaEvents(page);
              return captured.events.some(
                (e) =>
                  e.eventName === "e2e_lua_evt" &&
                  parseEventPayload(e.payload).phase === "recovered",
              );
            },
            {
              timeout: 15_000,
              message: "Expected Preview Lua 5.4 script to emit recovered event",
            },
          )
          .toBe(true);
        await waitForAnimationFrames(page, 8);
        const previewRecoveredPng = await captureCanvasPng(page);
        assertCanvasMutated(previewHiddenPng, previewRecoveredPng, 0.0005);
        expect(computePngDiffRatio(previewBaselinePng, previewRecoveredPng)).toBeLessThan(
          previewHideDiff.diffRatio,
        );

        await previewDialog.getByRole("button", { name: "退出预览" }).click();
        await expect(previewDialog).toBeHidden();
      } finally {
        previewAssets.detach();
      }

      // 8. Publish project and verify /publish/?project=<slug> runs real Web Worker + Bevy WASM
      const published = await publishCurrentProject(page);
      const publishUrl = resolvePublishUrl(env.baseUrl, published.publishPath);

      const pubPage = await context.newPage();
      const pubErrorGate = attachErrorGate(pubPage);
      const pubLuaWarnings = attachLuaWarningCollector(pubPage);
      const pubAssets = attachLuaAssetTracker(pubPage);

      try {
        await pubPage.addInitScript(installLuaEventCaptureSource(CAPTURE_KEY));
        await pubPage.goto(publishUrl);
        await waitForCanvasReady(pubPage, "canvas.scene[data-engine]", 30_000);
        await assertCanvasNonBlank(pubPage, "canvas.scene[data-engine]");

        await expect
          .poll(
            async () => {
              const captured = await readCapturedLuaEvents(pubPage);
              return captured.events.find((e) => e.eventName === "e2e_lua_ready") ?? null;
            },
            {
              timeout: 20_000,
              message: "Expected Publish Wasmoon Lua 5.4 Worker to emit e2e_lua_ready from on_init",
            },
          )
          .not.toBeNull();

        // Confirm /publish/assets/luaScript.worker*.js & glue-*.wasm loaded cleanly
        expect(
          pubAssets.workerUrls.some((u) => /\/publish\/assets\/luaScript\.worker/i.test(u)),
          `Expected published page worker under /publish/assets/, got: ${JSON.stringify(pubAssets.workerUrls)}`,
        ).toBe(true);
        const pubWorkerResp = pubAssets.responses.find((r) =>
          /\/publish\/assets\/luaScript\.worker.*\.js/i.test(r.url),
        );
        const pubWasmResp = pubAssets.responses.find((r) =>
          /\/publish\/assets\/glue-.*\.wasm/i.test(r.url),
        );
        expect(pubWorkerResp?.status, "Published luaScript.worker JS should return 200").toBe(200);
        expect(pubWasmResp?.status, "Published Wasmoon glue.wasm should return 200").toBe(200);
        expect(pubWasmResp?.contentType.toLowerCase()).toContain("wasm");

        const pubReadyCaptured = await readCapturedLuaEvents(pubPage);
        expect(
          parseEventPayload(
            pubReadyCaptured.events.find((e) => e.eventName === "e2e_lua_ready")!.payload,
          ),
        ).toMatchObject({
          version: "Lua 5.4",
          target: targetNodeId,
          sandboxOk: true,
          scrubbed: true,
          bytecodeBlocked: true,
          stdlibReadonly: true,
          ratio: 3,
          mask: 3,
        });

        const pubBaselinePng = await captureCanvasPng(pubPage, "canvas.scene[data-engine]");

        // High telemetry on published page -> alarm + event + Bevy WASM hides 办公塔楼 A
        await dispatchLuaTelemetry(pubPage, targetNodeId, 96.0);
        await expect
          .poll(
            async () => {
              const captured = await readCapturedLuaEvents(pubPage);
              return captured.alarms.find((a) => a.code === "E2E_LUA_OVERHEAT") ?? null;
            },
            {
              timeout: 15_000,
              message: "Expected Publish Lua 5.4 script to raise E2E_LUA_OVERHEAT alarm",
            },
          )
          .not.toBeNull();

        const pubAfterAlarm = await readCapturedLuaEvents(pubPage);
        const pubAlarmEvt = pubAfterAlarm.events.find((e) => {
          if (e.eventName !== "e2e_lua_evt") return false;
          return parseEventPayload(e.payload).phase === "alarm";
        });
        expect(pubAlarmEvt).toBeTruthy();
        expect(parseEventPayload(pubAlarmEvt!.payload)).toMatchObject({
          phase: "alarm",
          version: "Lua 5.4",
          target: targetNodeId,
          temp: 96.0,
          hasNodeSnapshot: true,
          sandboxOk: true,
          ratio: 3,
          mask: 3,
        });

        await waitForAnimationFrames(pubPage, 8);
        const pubHiddenPng = await captureCanvasPng(pubPage, "canvas.scene[data-engine]");
        const pubHideDiff = assertCanvasMutated(pubBaselinePng, pubHiddenPng, 0.0005);

        // Recovery telemetry on published page -> Bevy WASM restores 办公塔楼 A
        await dispatchLuaTelemetry(pubPage, targetNodeId, 22.0);
        await expect
          .poll(
            async () => {
              const captured = await readCapturedLuaEvents(pubPage);
              return captured.events.some(
                (e) =>
                  e.eventName === "e2e_lua_evt" &&
                  parseEventPayload(e.payload).phase === "recovered",
              );
            },
            {
              timeout: 15_000,
              message: "Expected Publish Lua 5.4 script to emit recovered event",
            },
          )
          .toBe(true);

        await waitForAnimationFrames(pubPage, 8);
        const pubRecoveredPng = await captureCanvasPng(pubPage, "canvas.scene[data-engine]");
        assertCanvasMutated(pubHiddenPng, pubRecoveredPng, 0.0005);
        expect(computePngDiffRatio(pubBaselinePng, pubRecoveredPng)).toBeLessThan(
          pubHideDiff.diffRatio,
        );

        expect(pubLuaWarnings.warnings, "Unexpected Lua 5.4 runtime warnings on publish page").toEqual(
          [],
        );
        pubErrorGate.assertClean();
      } finally {
        pubAssets.detach();
        pubLuaWarnings.detach();
        pubErrorGate.detach();
        await pubPage.close();
      }

      expect(luaWarnings.warnings, "Unexpected Lua 5.4 runtime warnings on editor/preview page").toEqual(
        [],
      );
      errorGate.assertClean();
    } finally {
      editorAssets.detach();
      luaWarnings.detach();
      errorGate.detach();
    }
  });

  test("L54-03: ChartScriptFilePicker attaches .lua file (no pragma), runtime error is isolated, and disabling script suppresses execution", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(150_000);
    const env = getRuntimeEnv();
    const errorGate = attachErrorGate(page);
    const luaWarnings = attachLuaWarningCollector(page);

    try {
      const project = await createProjectViaApi(request, "lua54-picker", "industrial-park");
      createdIds.push(project.id);

      // Intentionally omit `-- @lang: lua54` pragma so ChartScriptFilePicker must infer Lua 5.4 from `.lua`.
      const chartLuaContent = `function on_init(ctx)
  twin.emit_event("e2e_chart_lua_ready", { version = _VERSION, fromFile = true })
end`;
      const createFileRes = await request.post(
        `${env.baseUrl}/api/projects/${encodeURIComponent(project.id)}/behavior-files`,
        { data: { relativePath: "code/chart_lua.lua", content: chartLuaContent } },
      );
      expect(createFileRes.status()).toBe(201);

      await page.goto(`${env.baseUrl}/editor/${encodeURIComponent(project.id)}`);
      await waitForCanvasReady(page);

      // Add a 3D chart and attach code/chart_lua.lua via ChartScriptFilePicker
      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D分组柱状图");
      await waitForAnimationFrames(page, 4);

      const chartCodePanel = await selectRightPanelTab(page, "代码");
      await chartCodePanel.getByRole("button", { name: "添加脚本", exact: true }).first().click();
      const filePicker = chartCodePanel.getByRole("combobox", { name: "选择图表代码文件" }).first();
      await expect(filePicker).toBeVisible();
      await expect(filePicker).toBeEnabled({ timeout: 15_000 });
      await filePicker.click();
      const luaFileOpt = page.getByRole("option", { name: "code/chart_lua.lua", exact: true }).first();
      await expect(luaFileOpt).toBeVisible({ timeout: 10_000 });
      await luaFileOpt.click();

      await expect(chartCodePanel.locator("textarea").first()).toHaveValue(/e2e_chart_lua_ready/);
      // Wait past syntax-validator debounce and verify Lua file is not flagged as JS syntax error
      await page.waitForTimeout(1000);
      await expect(
        chartCodePanel.getByRole("alert").filter({ hasText: "脚本语法错误" }),
      ).toHaveCount(0);

      // Also attach a second Lua 5.4 script on 办公塔楼 A that throws a runtime error in on_init
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /办公塔楼 A/);
      const nodeCodePanel = await selectRightPanelTab(page, "代码");
      await nodeCodePanel.getByRole("button", { name: "添加脚本", exact: true }).first().click();
      const crashName = "e2e-lua54-crash";
      await nodeCodePanel.getByRole("textbox", { name: "脚本名称" }).first().fill(crashName);
      await selectLua54Language(nodeCodePanel, page);
      const nodeEditor = nodeCodePanel.locator("textarea").first();
      await nodeEditor.fill(`function on_init(ctx)
  error("e2e_runtime_boom")
end`);
      await nodeEditor.blur();
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);

      // Verify ChartScriptFilePicker reload roundtrip preserves code/chart_lua.lua & Lua 5.4 inference
      await page.reload();
      await waitForCanvasReady(page);
      await selectBoardLayer(page, /基础3D分组柱状图/);
      const reloadedChartCodePanel = await selectRightPanelTab(page, "代码");
      const reloadedPicker = reloadedChartCodePanel
        .getByRole("combobox", { name: "选择图表代码文件" })
        .first();
      await expect(reloadedPicker).toContainText("code/chart_lua.lua", { timeout: 15_000 });
      await expect(reloadedChartCodePanel.locator("textarea").first()).toHaveValue(
        /e2e_chart_lua_ready/,
      );
      await page.waitForTimeout(800);
      await expect(
        reloadedChartCodePanel.getByRole("alert").filter({ hasText: "脚本语法错误" }),
      ).toHaveCount(0);

      // Preview: crashing script surfaces UI error notice + warning without pageerror,
      // AND the sibling .lua chart script still executes cleanly.
      await page.evaluate(installLuaEventCaptureSource(CAPTURE_KEY));
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await assertCanvasNonBlank(page);

      await expect
        .poll(() => luaWarnings.warnings.some((w) => w.includes("e2e_runtime_boom")), {
          timeout: 20_000,
          message: "Expected runtime error warning for crashing Lua 5.4 script",
        })
        .toBe(true);
      await expect(previewDialog.getByText(/\[Lua 5\.4 脚本异常\]/).first()).toBeVisible({
        timeout: 10_000,
      });

      await expect
        .poll(
          async () => {
            const captured = await readCapturedLuaEvents(page);
            return captured.events.find((e) => e.eventName === "e2e_chart_lua_ready") ?? null;
          },
          {
            timeout: 20_000,
            message: "Expected sibling chart .lua script to run despite crashing Lua 5.4 script",
          },
        )
        .not.toBeNull();
      const previewCaptured = await readCapturedLuaEvents(page);
      expect(
        parseEventPayload(
          previewCaptured.events.find((e) => e.eventName === "e2e_chart_lua_ready")!.payload,
        ),
      ).toMatchObject({ version: "Lua 5.4", fromFile: true });

      await previewDialog.getByRole("button", { name: "退出预览" }).click();
      await expect(previewDialog).toBeHidden();

      // Disable the crashing script, save, publish, and verify publish runs ONLY the chart .lua script
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /办公塔楼 A/);
      const nodeCodePanel2 = await selectRightPanelTab(page, "代码");
      const enableSwitch = nodeCodePanel2.getByRole("switch", { name: `启用${crashName}` }).first();
      await expect(enableSwitch).toBeVisible();
      await enableSwitch.click();
      await expect(enableSwitch).toHaveAttribute("aria-checked", "false");
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);

      const published = await publishCurrentProject(page);
      const slugPathUrl = `${env.baseUrl}/publish/${encodeURIComponent(published.slug)}`;
      const pubPage = await context.newPage();
      const pubErrorGate = attachErrorGate(pubPage);
      const pubWarnings = attachLuaWarningCollector(pubPage);
      try {
        await pubPage.addInitScript(installLuaEventCaptureSource(CAPTURE_KEY));
        await pubPage.goto(slugPathUrl);
        await waitForCanvasReady(pubPage, "canvas.scene[data-engine]", 30_000);
        await assertCanvasNonBlank(pubPage, "canvas.scene[data-engine]");

        await expect
          .poll(
            async () => {
              const captured = await readCapturedLuaEvents(pubPage);
              return captured.events.find((e) => e.eventName === "e2e_chart_lua_ready") ?? null;
            },
            {
              timeout: 20_000,
              message: "Expected published /publish/<slug> to run attached .lua chart script",
            },
          )
          .not.toBeNull();
        await pubPage.waitForTimeout(800);
        expect(pubWarnings.warnings, "Disabled Lua 5.4 script must not execute on publish page").toEqual(
          [],
        );
        pubErrorGate.assertClean();
      } finally {
        pubWarnings.detach();
        pubErrorGate.detach();
        await pubPage.close();
      }

      errorGate.assertClean();
    } finally {
      luaWarnings.detach();
      errorGate.detach();
    }
  });

  test("L54-04: Republish (更新发布) applies on_init Bevy WASM mutation after reload", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(150_000);
    const env = getRuntimeEnv();
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "lua54-oninit", {
        trackIds: createdIds,
      });

      // Publish baseline without any Lua script
      const pub1 = await publishCurrentProject(page);
      const pub1Url = resolvePublishUrl(env.baseUrl, pub1.publishPath);
      const pubPage1 = await context.newPage();
      let pub1Png: Buffer;
      try {
        await pubPage1.goto(pub1Url);
        await waitForCanvasReady(pubPage1, "canvas.scene[data-engine]", 30_000);
        await assertCanvasNonBlank(pubPage1, "canvas.scene[data-engine]");
        await waitForAnimationFrames(pubPage1, 6);
        pub1Png = await captureCanvasPng(pubPage1, "canvas.scene[data-engine]");
      } finally {
        await pubPage1.close();
      }

      // Attach a one-shot on_init Lua 5.4 script that hides 办公塔楼 A immediately
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /办公塔楼 A/);
      const codePanel = await selectRightPanelTab(page, "代码");
      await codePanel.getByRole("button", { name: "添加脚本", exact: true }).first().click();
      await codePanel.getByRole("textbox", { name: "脚本名称" }).first().fill("e2e-oninit-hide");
      await selectLua54Language(codePanel, page);
      const editorArea = codePanel.locator("textarea").first();
      await editorArea.fill(`function on_init(ctx)
  twin.set_visible(ctx.target_node_id, false)
  twin.emit_event("e2e_oninit_done", { target = ctx.target_node_id })
end`);
      await editorArea.blur();
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);

      // Republish (更新发布)
      const pub2 = await publishCurrentProject(page);
      expect(pub2.slug).toBe(pub1.slug);
      expect(pub2.hash).not.toBe(pub1.hash);

      const pub2Url = resolvePublishUrl(env.baseUrl, pub2.publishPath);
      const pubPage2 = await context.newPage();
      const pub2Gate = attachErrorGate(pubPage2);
      const pub2Warnings = attachLuaWarningCollector(pubPage2);
      try {
        await pubPage2.addInitScript(installLuaEventCaptureSource(CAPTURE_KEY));
        await pubPage2.goto(pub2Url);
        await waitForCanvasReady(pubPage2, "canvas.scene[data-engine]", 30_000);
        await expect
          .poll(
            async () => {
              const captured = await readCapturedLuaEvents(pubPage2);
              return captured.events.some((e) => e.eventName === "e2e_oninit_done");
            },
            { timeout: 20_000 },
          )
          .toBe(true);
        await waitForAnimationFrames(pubPage2, 8);
        const pub2Png = await captureCanvasPng(pubPage2, "canvas.scene[data-engine]");
        const diffRatio = computePngDiffRatio(pub1Png, pub2Png);
        expect(
          diffRatio,
          `Expected on_init twin.set_visible(false) to mutate published canvas (got diffRatio=${diffRatio.toFixed(6)})`,
        ).toBeGreaterThanOrEqual(0.0005);

        // Trigger recomputeAndSync() -> host.update via dt:update-param; 办公塔楼 A must remain hidden
        await pubPage2.evaluate(() => {
          window.dispatchEvent(
            new CustomEvent("dt:update-param", { detail: { key: "e2e_refresh", value: "1" } }),
          );
        });
        await waitForAnimationFrames(pubPage2, 8);
        const pub2AfterParamPng = await captureCanvasPng(pubPage2, "canvas.scene[data-engine]");
        const diffAfterParam = computePngDiffRatio(pub1Png, pub2AfterParamPng);
        expect(
          diffAfterParam,
          `Expected on_init hidden mutation to survive recomputeAndSync (got diffAfterParam=${diffAfterParam.toFixed(6)})`,
        ).toBeGreaterThanOrEqual(0.0005);
        expect(computePngDiffRatio(pub2Png, pub2AfterParamPng)).toBeLessThan(diffRatio);

        expect(pub2Warnings.warnings, "Unexpected Lua 5.4 runtime warnings on republished page").toEqual(
          [],
        );
        pub2Gate.assertClean();
      } finally {
        pub2Warnings.detach();
        pub2Gate.detach();
        await pubPage2.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("L54-05: Preview cold-boot hostReady deferral + exit-preview restore, Publish pre-ready telemetry buffering + WebGL2 fallback", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(180_000);
    const env = getRuntimeEnv();
    const errorGate = attachErrorGate(page);
    const luaWarnings = attachLuaWarningCollector(page);

    try {
      const created = await create3DProject(page, request, "industrial-park", "lua54-races", {
        trackIds: createdIds,
      });
      const detail = await getProjectViaApi(request, created.id);
      const towerNode = findEmbeddedTwinScene(detail).nodes.find((n) =>
        n.name?.includes("办公塔楼 A"),
      );
      expect(towerNode, "industrial-park should contain node 办公塔楼 A").toBeTruthy();
      const targetNodeId = towerNode!.id;

      // Capture baseline editor & preview canvases before attaching any Lua script
      await waitForAnimationFrames(page, 6);
      const editorBaselinePng = await captureCanvasPng(page);
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const basePreviewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(basePreviewDialog).toBeVisible();
      await waitForAnimationFrames(page, 6);
      const previewBaselinePng = await captureCanvasPng(page);
      await basePreviewDialog.getByRole("button", { name: "退出预览" }).click();
      await expect(basePreviewDialog).toBeHidden();

      // Attach a Lua 5.4 script that hides 办公塔楼 A in on_init and alarms on temperature >= 90
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /办公塔楼 A/);
      const codePanel = await selectRightPanelTab(page, "代码");
      await codePanel.getByRole("button", { name: "添加脚本", exact: true }).first().click();
      await codePanel.getByRole("textbox", { name: "脚本名称" }).first().fill("e2e-race-guard");
      await selectLua54Language(codePanel, page);
      const editorArea = codePanel.locator("textarea").first();
      await editorArea.fill(`function on_init(ctx)
  twin.set_visible(ctx.target_node_id, false)
  twin.emit_event("e2e_race_init", { target = ctx.target_node_id })
end
function on_tick(snapshot, ctx)
  local id = ctx.target_node_id
  if not id then return end
  local temp = snapshot.telemetry[id]["temperature"]
  if type(temp) == "number" and temp >= 90 and not twin.state.overheat then
    twin.state.overheat = true
    twin.raise_alarm("E2E_PRE_READY", "temp=" .. tostring(temp), "critical", id)
  end
end`);
      await editorArea.blur();
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      const published = await publishCurrentProject(page);

      // 1) Preview cold-boot race: gate Bevy WASM fetch while Wasmoon Worker is unrestricted.
      const createDeferred = () => {
        let resolve!: () => void;
        const promise = new Promise<void>((r) => {
          resolve = r;
        });
        return { promise, resolve };
      };
      const racePage = await context.newPage();
      const raceGate = attachErrorGate(racePage);
      const raceWarnings = attachLuaWarningCollector(racePage);
      let editorWasmIntercepted = false;
      const editorWasmSeen = createDeferred();
      const editorWasmRelease = createDeferred();
      await racePage.route("**/publish/pkg/digitaltwin_web*.wasm*", async (route) => {
        if (!editorWasmIntercepted) {
          editorWasmIntercepted = true;
          editorWasmSeen.resolve();
          await editorWasmRelease.promise;
        }
        await route.continue();
      });

      try {
        await racePage.addInitScript(installLuaEventCaptureSource(CAPTURE_KEY));
        await racePage.goto(`${env.baseUrl}/editor/${encodeURIComponent(created.id)}`, {
          waitUntil: "domcontentloaded",
        });
        await editorWasmSeen.promise;

        const pendingCanvas = racePage.locator("canvas[data-engine]").first();
        await expect(pendingCanvas).toHaveAttribute("data-engine", "pending");

        // Open Preview while canvas engine is still "pending" (triggering setPreview before WASM ready)
        await racePage.getByRole("button", { name: "预览", exact: true }).first().dispatchEvent("click");
        const racePreviewDialog = racePage
          .getByRole("dialog")
          .filter({ hasText: "退出预览" })
          .first();
        await expect(racePreviewDialog).toBeVisible();

        // Dispatch pre-ready telemetry (40 -> 95) while Preview is waiting for WASM init
        await dispatchLuaTelemetry(racePage, targetNodeId, 40.0);
        await dispatchLuaTelemetry(racePage, targetNodeId, 95.0);

        // Give Wasmoon plenty of time to boot if it had erroneously started early; it MUST stay deferred
        await racePage.waitForTimeout(350);
        const beforeReadyCaptured = await readCapturedLuaEvents(racePage);
        expect(
          beforeReadyCaptured.events.some((e) => e.eventName === "e2e_race_init"),
          "Preview Lua 5.4 Worker must NOT execute on_init while canvas data-engine is still pending",
        ).toBe(false);

        editorWasmRelease.resolve();
        await expect(pendingCanvas).toHaveAttribute("data-engine", /^(webgpu|webgl2)$/, {
          timeout: 30_000,
        });

        await expect
          .poll(
            async () =>
              (await readCapturedLuaEvents(racePage)).events.some(
                (e) => e.eventName === "e2e_race_init",
              ),
            { timeout: 20_000, message: "Expected Preview on_init to fire once Bevy WASM is ready" },
          )
          .toBe(true);
        await expect
          .poll(
            async () =>
              (await readCapturedLuaEvents(racePage)).alarms.find(
                (a) => a.code === "E2E_PRE_READY",
              ) ?? null,
            {
              timeout: 20_000,
              message: "Expected pre-ready Preview dt:lua-telemetry to flush and raise alarm",
            },
          )
          .not.toBeNull();
        const raceAlarm = (await readCapturedLuaEvents(racePage)).alarms.find(
          (a) => a.code === "E2E_PRE_READY",
        )!;
        expect(raceAlarm.message).toContain("95");

        await waitForAnimationFrames(racePage, 8);
        const previewHiddenPng = await captureCanvasPng(racePage);
        const previewHideDiff = computePngDiffRatio(previewBaselinePng, previewHiddenPng);
        expect(
          previewHideDiff,
          `Expected deferred Preview on_init twin.set_visible(false) to mutate canvas (got diffRatio=${previewHideDiff.toFixed(6)})`,
        ).toBeGreaterThanOrEqual(0.0005);

        // Exit Preview while 办公塔楼 A is STILL hidden by Lua -> editor canvas must visually restore it
        await racePreviewDialog.getByRole("button", { name: "退出预览" }).click();
        await expect(racePreviewDialog).toBeHidden();
        await waitForAnimationFrames(racePage, 8);
        const editorRestoredPng = await captureCanvasPng(racePage);
        const editorRestoreDiff = computePngDiffRatio(editorBaselinePng, editorRestoredPng);
        expect(
          editorRestoreDiff,
          `Expected exiting Preview to restore hidden node in editor canvas (restoreDiff=${editorRestoreDiff.toFixed(6)} vs hideDiff=${previewHideDiff.toFixed(6)})`,
        ).toBeLessThan(previewHideDiff);

        expect(raceWarnings.warnings).toEqual([]);
        raceGate.assertClean();
      } finally {
        editorWasmRelease.resolve();
        raceWarnings.detach();
        raceGate.detach();
        await racePage.close();
      }

      // 2) Publish pre-ready telemetry buffering + forced WebGL2 fallback (?renderer=webgl2)
      const basePublishUrl = resolvePublishUrl(env.baseUrl, published.publishPath);
      const webgl2PublishUrl = `${basePublishUrl}${basePublishUrl.includes("?") ? "&" : "?"}renderer=webgl2`;
      const pubPage = await context.newPage();
      const pubGate = attachErrorGate(pubPage);
      const pubWarnings = attachLuaWarningCollector(pubPage);
      let pubWasmIntercepted = false;
      const pubWasmSeen = createDeferred();
      const pubWasmRelease = createDeferred();
      await pubPage.route("**/publish/pkg/digitaltwin_web_webgl2*.wasm*", async (route) => {
        if (!pubWasmIntercepted) {
          pubWasmIntercepted = true;
          pubWasmSeen.resolve();
          await pubWasmRelease.promise;
        }
        await route.continue();
      });

      try {
        await pubPage.addInitScript(installLuaEventCaptureSource(CAPTURE_KEY));
        await pubPage.goto(webgl2PublishUrl, { waitUntil: "domcontentloaded" });
        await pubWasmSeen.promise;

        const pubCanvas = pubPage.locator("canvas.scene").first();
        expect(await pubCanvas.getAttribute("data-engine")).not.toBe("webgl2");

        // By the time digitaltwin_web_webgl2.wasm is requested, mountPublishedProject has registered dt:lua-telemetry.
        await dispatchLuaTelemetry(pubPage, targetNodeId, 35.0);
        await dispatchLuaTelemetry(pubPage, targetNodeId, 98.0);
        await pubPage.waitForTimeout(300);
        expect(
          (await readCapturedLuaEvents(pubPage)).events.some((e) => e.eventName === "e2e_race_init"),
          "Publish Lua 5.4 Worker must NOT execute on_init before Bevy WebGL2 WASM reports ready",
        ).toBe(false);

        pubWasmRelease.resolve();
        await expect(pubCanvas).toHaveAttribute("data-engine", "webgl2", { timeout: 30_000 });
        await assertCanvasNonBlank(pubPage, "canvas.scene[data-engine]");

        await expect
          .poll(
            async () =>
              (await readCapturedLuaEvents(pubPage)).events.some(
                (e) => e.eventName === "e2e_race_init",
              ),
            { timeout: 20_000, message: "Expected Publish WebGL2 on_init to fire after ready" },
          )
          .toBe(true);
        await expect
          .poll(
            async () =>
              (await readCapturedLuaEvents(pubPage)).alarms.find(
                (a) => a.code === "E2E_PRE_READY",
              ) ?? null,
            {
              timeout: 20_000,
              message: "Expected buffered pre-ready Publish dt:lua-telemetry to flush and raise alarm",
            },
          )
          .not.toBeNull();
        const pubAlarm = (await readCapturedLuaEvents(pubPage)).alarms.find(
          (a) => a.code === "E2E_PRE_READY",
        )!;
        expect(pubAlarm.message).toContain("98");

        expect(pubWarnings.warnings).toEqual([]);
        pubGate.assertClean();
      } finally {
        pubWasmRelease.resolve();
        pubWarnings.detach();
        pubGate.detach();
        await pubPage.close();
      }

      expect(luaWarnings.warnings).toEqual([]);
      errorGate.assertClean();
    } finally {
      luaWarnings.detach();
      errorGate.detach();
    }
  });
});
