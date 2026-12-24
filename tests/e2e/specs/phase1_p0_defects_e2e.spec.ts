import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { PNG } from "pngjs";
import {
  FLATBUFFERS_CONTENT_TYPE,
  encodeDtpjFb,
  encodeProjectPatchFb,
  encodeTwinSceneDocumentFb,
} from "../support/flatbuffersWire";
import { buildRealMediaFixtures } from "../support/mediaFixtures";
import {
  cleanupProjects,
  createProjectViaApi,
  getProjectViaApi,
  getRuntimeEnv,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/oracles";

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const BACKEND_DIR = path.join(REPO_ROOT, "backend\u200c");
const API_BIN = path.join(BACKEND_DIR, "api", "target", "debug", "digitaltwin-api");
const EDITOR_DIST = path.join(BACKEND_DIR, "editor", "dist");
const PUBLISH_DIST = path.join(BACKEND_DIR, "publish", "dist");
const MYSQL_CONTAINER = "digitaltwin-mysql-1";
const REDIS_CONTAINER = "digitaltwin-redis-1";
const MYSQL_ROOT_PASS = "digitaltwin-root-local";

function execMysql(sql: string): string {
  return execFileSync(
    "docker",
    [
      "--context",
      "kiri",
      "exec",
      MYSQL_CONTAINER,
      "mysql",
      "--default-character-set=utf8mb4",
      "-uroot",
      `-p${MYSQL_ROOT_PASS}`,
      "-e",
      sql,
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
}

function execRedis(dbIndex: number, ...args: string[]): string {
  return execFileSync(
    "docker",
    ["--context", "kiri", "exec", REDIS_CONTAINER, "redis-cli", "-n", String(dbIndex), ...args],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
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

/**
 * Maps 16x9 board world coordinates (`wx in [-8..8], wz in [-4.5..4.5]`) into
 * PNG pixel or CSS viewport coordinates assuming centered 16:9 fit inside `box`.
 */
function boardFitRect(box: { x: number; y: number; width: number; height: number }): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const scale = Math.min(box.width / 16, box.height / 9);
  const w = 16 * scale;
  const h = 9 * scale;
  return {
    x: box.x + (box.width - w) * 0.5,
    y: box.y + (box.height - h) * 0.5,
    width: w,
    height: h,
  };
}

function worldToCss(
  box: { x: number; y: number; width: number; height: number },
  wx: number,
  wz: number,
): [number, number] {
  const fit = boardFitRect(box);
  return [fit.x + ((wx + 8) / 16) * fit.width, fit.y + ((wz + 4.5) / 9) * fit.height];
}

interface RegionStats {
  total: number;
  avgR: number;
  avgG: number;
  avgB: number;
  redPixels: number;
  greenPixels: number;
  orangePixels: number;
  purplePixels: number;
  cyanPixels: number;
  nonDarkPixels: number;
}

function analyzePngWorldRegion(
  pngBuf: Buffer,
  wx: number,
  wz: number,
  ww: number,
  wh: number,
  insetFrac = 0.14,
): RegionStats {
  const png = PNG.sync.read(pngBuf);
  const fit = boardFitRect({ x: 0, y: 0, width: png.width, height: png.height });
  const x0 = Math.max(
    0,
    Math.floor(fit.x + ((wx - ww * (0.5 - insetFrac) + 8) / 16) * fit.width),
  );
  const x1 = Math.min(
    png.width - 1,
    Math.ceil(fit.x + ((wx + ww * (0.5 - insetFrac) + 8) / 16) * fit.width),
  );
  const y0 = Math.max(
    0,
    Math.floor(fit.y + ((wz - wh * (0.5 - insetFrac) + 4.5) / 9) * fit.height),
  );
  const y1 = Math.min(
    png.height - 1,
    Math.ceil(fit.y + ((wz + wh * (0.5 - insetFrac) + 4.5) / 9) * fit.height),
  );

  let total = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let redPixels = 0;
  let greenPixels = 0;
  let orangePixels = 0;
  let purplePixels = 0;
  let cyanPixels = 0;
  let nonDarkPixels = 0;

  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const idx = (y * png.width + x) * 4;
      const r = png.data[idx] ?? 0;
      const g = png.data[idx + 1] ?? 0;
      const b = png.data[idx + 2] ?? 0;
      total += 1;
      sumR += r;
      sumG += g;
      sumB += b;
      if (r > 170 && g < 90 && b < 90) redPixels += 1;
      if (g > 130 && r < 95 && b < 110) greenPixels += 1;
      if (r > 190 && g > 75 && g < 170 && b < 80) orangePixels += 1;
      if (r > 110 && g < 120 && b > 170) purplePixels += 1;
      if (r < 80 && g > 170 && b > 190) cyanPixels += 1;
      if (r + g + b > 100) nonDarkPixels += 1;
    }
  }
  return {
    total,
    avgR: total ? sumR / total : 0,
    avgG: total ? sumG / total : 0,
    avgB: total ? sumB / total : 0,
    redPixels,
    greenPixels,
    orangePixels,
    purplePixels,
    cyanPixels,
    nonDarkPixels,
  };
}

function diffPngWorldRegion(
  beforeBuf: Buffer,
  afterBuf: Buffer,
  wx: number,
  wz: number,
  ww: number,
  wh: number,
  insetFrac = 0.08,
): number {
  const before = PNG.sync.read(beforeBuf);
  const after = PNG.sync.read(afterBuf);
  if (before.width !== after.width || before.height !== after.height) {
    return before.width * before.height;
  }
  const fit = boardFitRect({ x: 0, y: 0, width: before.width, height: before.height });
  const x0 = Math.max(
    0,
    Math.floor(fit.x + ((wx - ww * (0.5 - insetFrac) + 8) / 16) * fit.width),
  );
  const x1 = Math.min(
    before.width - 1,
    Math.ceil(fit.x + ((wx + ww * (0.5 - insetFrac) + 8) / 16) * fit.width),
  );
  const y0 = Math.max(
    0,
    Math.floor(fit.y + ((wz - wh * (0.5 - insetFrac) + 4.5) / 9) * fit.height),
  );
  const y1 = Math.min(
    before.height - 1,
    Math.ceil(fit.y + ((wz + wh * (0.5 - insetFrac) + 4.5) / 9) * fit.height),
  );

  let diff = 0;
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const idx = (y * before.width + x) * 4;
      const d =
        Math.abs((before.data[idx] ?? 0) - (after.data[idx] ?? 0)) +
        Math.abs((before.data[idx + 1] ?? 0) - (after.data[idx + 1] ?? 0)) +
        Math.abs((before.data[idx + 2] ?? 0) - (after.data[idx + 2] ?? 0));
      if (d > 8) diff += 1;
    }
  }
  return diff;
}

async function saveDraftAndPublishProject(opts: {
  request: APIRequestContext;
  baseUrl: string;
  namePrefix: string;
  slug: string;
  boards: Array<{ id: string; name: string; runtime: Record<string, unknown> }>;
  syncMode?: "realtime" | "manual";
}): Promise<{ projectId: string; slug: string }> {
  const created = await createProjectViaApi(opts.request, opts.namePrefix, "blank");
  const detail = await getProjectViaApi(opts.request, created.id);
  const encodedBoards = opts.boards.map((b) => ({
    id: b.id,
    name: b.name,
    canvasSnapshot: encodeTwinSceneDocumentFb(
      b.runtime as Parameters<typeof encodeTwinSceneDocumentFb>[0],
    ),
    textures: [],
  }));
  const runtimeList = opts.boards.map((b) => b.runtime);

  const draftDtpj = encodeDtpjFb({
    name: created.name,
    projectId: created.id,
    draftRevision: detail.meta.draftRevision,
    boards: encodedBoards,
    runtime: runtimeList,
    deployment: {
      customSlug: opts.slug,
      syncMode: opts.syncMode ?? "realtime",
    },
  });

  const patchBytes = encodeProjectPatchFb({
    name: created.name,
    dtpjSnapshot: draftDtpj,
    expectedRevision: detail.meta.draftRevision,
  });
  const patchRes = await opts.request.patch(
    `${opts.baseUrl}/api/projects/${encodeURIComponent(created.id)}`,
    {
      headers: {
        "Content-Type": FLATBUFFERS_CONTENT_TYPE,
        Accept: FLATBUFFERS_CONTENT_TYPE,
      },
      data: Buffer.from(patchBytes),
    },
  );
  expect(patchRes.status(), "PATCH draft project failed").toBe(200);

  const afterPatch = await getProjectViaApi(opts.request, created.id);
  const publishDtpj = encodeDtpjFb({
    name: created.name,
    projectId: created.id,
    draftRevision: afterPatch.meta.draftRevision,
    boards: encodedBoards,
    runtime: runtimeList,
    deployment: {
      customSlug: opts.slug,
      syncMode: opts.syncMode ?? "realtime",
    },
  });
  const pubRes = await opts.request.post(
    `${opts.baseUrl}/api/projects/${encodeURIComponent(created.id)}/publish`,
    {
      headers: {
        "Content-Type": FLATBUFFERS_CONTENT_TYPE,
        Accept: FLATBUFFERS_CONTENT_TYPE,
        "x-expected-published-hash": "none",
      },
      data: Buffer.from(publishDtpj),
    },
  );
  expect(pubRes.status(), "POST publish project failed").toBe(200);
  return { projectId: created.id, slug: opts.slug };
}

test.describe("Phase 1 P0 Defects Live Chromium E2E Verification", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("DEF-CHART-11: multi-table MySQL /publish/ live updates change ONLY the updated chart (0 px cross-table contamination)", async ({
    page,
    request,
  }) => {
    const env = getRuntimeEnv();
    expect(env.fixtureDbName).toBeTruthy();
    const suffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const tblAlpha = `p0_alpha_${suffix}`;
    const tblBeta = `p0_beta_${suffix}`;
    const slug = `e2e-chart11-${suffix.replace(/_/g, "-")}`;

    execMysql(
      [
        `USE \`${env.fixtureDbName}\`;`,
        `CREATE TABLE \`${tblAlpha}\` (id INT AUTO_INCREMENT PRIMARY KEY, label VARCHAR(32) NOT NULL, value INT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`,
        `INSERT INTO \`${tblAlpha}\` (label, value) VALUES ('A1', 120), ('A2', 260), ('A3', 380);`,
        `CREATE TABLE \`${tblBeta}\` (id INT AUTO_INCREMENT PRIMARY KEY, label VARCHAR(32) NOT NULL, value INT NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;`,
        `INSERT INTO \`${tblBeta}\` (label, value) VALUES ('B1', 740), ('B2', 420), ('B3', 210);`,
      ].join("\n"),
    );

    try {
      const { projectId } = await saveDraftAndPublishProject({
        request,
        baseUrl: env.baseUrl,
        namePrefix: "e2e-chart11",
        slug,
        boards: [
          {
            id: "board-chart11",
            name: "多表实时看板",
            runtime: {
              view: "board",
              settings: { width: 1920, height: 1080, background: "#0b1220" },
              cuboids: [
                {
                  id: "chart-alpha",
                  name: "表1柱图",
                  category: "chart",
                  presetId: "chart-bar",
                  center: [-4.0, 0, 0],
                  size: [6.8, 0.05, 6.8],
                  color: [0.09, 0.13, 0.2],
                  opacity: 1,
                  chart: {
                    kind: "bar",
                    title: "Alpha",
                    data: {
                      chart: { animation: false, playAnimation: false },
                      sourceMode: "public",
                      publicSourceId: "ds_mysql_multi",
                      publicTableId: "tbl_uuid_alpha",
                      chartFields: { category: "label", values: ["value"] },
                      fieldBindings: {
                        name: [{ field: "label" }],
                        value: [{ field: "value" }],
                      },
                      rows: [
                        { label: "A1", value: 120 },
                        { label: "A2", value: 260 },
                        { label: "A3", value: 380 },
                      ],
                    },
                  },
                },
                {
                  id: "chart-beta",
                  name: "表2柱图",
                  category: "chart",
                  presetId: "chart-bar",
                  center: [4.0, 0, 0],
                  size: [6.8, 0.05, 6.8],
                  color: [0.09, 0.13, 0.2],
                  opacity: 1,
                  chart: {
                    kind: "bar",
                    title: "Beta",
                    data: {
                      chart: { animation: false, playAnimation: false },
                      sourceMode: "public",
                      publicSourceId: "ds_mysql_multi",
                      publicTableId: "tbl_uuid_beta",
                      chartFields: { category: "label", values: ["value"] },
                      fieldBindings: {
                        name: [{ field: "label" }],
                        value: [{ field: "value" }],
                      },
                      rows: [
                        { label: "B1", value: 740 },
                        { label: "B2", value: 420 },
                        { label: "B3", value: 210 },
                      ],
                    },
                  },
                },
              ],
              dataSources: [
                {
                  id: "ds_mysql_multi",
                  name: "MySQL Multi-Table",
                  type: "mysql",
                  connectorType: "mysql",
                  refreshSec: 1,
                  config: {
                    host: "127.0.0.1",
                    port: 3307,
                    username: "root",
                    password: MYSQL_ROOT_PASS,
                    database: env.fixtureDbName,
                    mode: "tables",
                    selectedTables: [tblAlpha, tblBeta],
                  },
                  tables: [
                    {
                      id: "tbl_uuid_alpha",
                      name: tblAlpha,
                      columns: ["id", "label", "value"],
                      rows: [
                        { id: 1, label: "A1", value: 120 },
                        { id: 2, label: "A2", value: 260 },
                        { id: 3, label: "A3", value: 380 },
                      ],
                    },
                    {
                      id: "tbl_uuid_beta",
                      name: tblBeta,
                      columns: ["id", "label", "value"],
                      rows: [
                        { id: 1, label: "B1", value: 740 },
                        { id: 2, label: "B2", value: 420 },
                        { id: 3, label: "B3", value: 210 },
                      ],
                    },
                  ],
                },
              ],
            },
          },
        ],
      });
      createdIds.push(projectId);

      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto(`${env.baseUrl}/publish/${encodeURIComponent(slug)}`, {
        waitUntil: "domcontentloaded",
      });
      const canvas = await waitForCanvasReady(page);

      // Wait for realtime connection & initial MySQL poll to stabilize both charts.
      await expect
        .poll(() => page.evaluate(() => document.documentElement.dataset.realtimeState ?? ""), {
          timeout: 15_000,
        })
        .toBe("connected");
      await page.waitForTimeout(1800);
      await waitForAnimationFrames(page, 4);

      const baselinePng = await canvas.screenshot({ type: "png" });
      const baseAlphaStats = analyzePngWorldRegion(baselinePng, -4.0, 0, 6.8, 6.8);
      const baseBetaStats = analyzePngWorldRegion(baselinePng, 4.0, 0, 6.8, 6.8);
      expect(baseAlphaStats.nonDarkPixels).toBeGreaterThan(200);
      expect(baseBetaStats.nonDarkPixels).toBeGreaterThan(200);

      // Step 1: Mutate ONLY Table 1 (`tblAlpha`) in MySQL.
      execMysql(
        `USE \`${env.fixtureDbName}\`; UPDATE \`${tblAlpha}\` SET value = 980 WHERE label = 'A1'; INSERT INTO \`${tblAlpha}\` (label, value) VALUES ('A4', 860), ('A5', 640);`,
      );

      let afterAlphaPng = baselinePng;
      await expect
        .poll(
          async () => {
            afterAlphaPng = await canvas.screenshot({ type: "png" });
            return diffPngWorldRegion(baselinePng, afterAlphaPng, -4.0, 0, 6.8, 6.8);
          },
          { timeout: 15_000, message: "Expected Chart 1 to visibly update after Table 1 MySQL UPDATE" },
        )
        .toBeGreaterThan(150);

      // Chart 2 MUST have literally 0 px diff when only Table 1 changed!
      const betaDiffOnAlphaUpdate = diffPngWorldRegion(baselinePng, afterAlphaPng, 4.0, 0, 6.8, 6.8);
      expect(
        betaDiffOnAlphaUpdate,
        `Chart 2 suffered cross-table contamination (${betaDiffOnAlphaUpdate} px diff) when only Table 1 changed`,
      ).toBe(0);

      // Step 2: Re-snapshot and mutate ONLY Table 2 (`tblBeta`) in MySQL.
      await page.waitForTimeout(600);
      const beforeBetaPng = await canvas.screenshot({ type: "png" });
      execMysql(
        `USE \`${env.fixtureDbName}\`; UPDATE \`${tblBeta}\` SET value = 990 WHERE label = 'B3'; INSERT INTO \`${tblBeta}\` (label, value) VALUES ('B4', 910), ('B5', 750);`,
      );

      let afterBetaPng = beforeBetaPng;
      await expect
        .poll(
          async () => {
            afterBetaPng = await canvas.screenshot({ type: "png" });
            return diffPngWorldRegion(beforeBetaPng, afterBetaPng, 4.0, 0, 6.8, 6.8);
          },
          { timeout: 15_000, message: "Expected Chart 2 to visibly update after Table 2 MySQL UPDATE" },
        )
        .toBeGreaterThan(150);

      // Chart 1 MUST have literally 0 px diff when only Table 2 changed!
      const alphaDiffOnBetaUpdate = diffPngWorldRegion(beforeBetaPng, afterBetaPng, -4.0, 0, 6.8, 6.8);
      expect(
        alphaDiffOnBetaUpdate,
        `Chart 1 suffered cross-table contamination (${alphaDiffOnBetaUpdate} px diff) when only Table 2 changed`,
      ).toBe(0);
    } finally {
      try {
        execMysql(
          `USE \`${env.fixtureDbName}\`; DROP TABLE IF EXISTS \`${tblAlpha}\`; DROP TABLE IF EXISTS \`${tblBeta}\`;`,
        );
      } catch {
        // ignore teardown cleanup errors
      }
    }
  });

  test("DEF-STATE-02/03: post-filter stateConfigs & optionRoleMeta.conditionStyles (explicit sourceId) and multi-sheet Excel non-first sheet auto-state", async ({
    page,
    request,
  }) => {
    const env = getRuntimeEnv();
    const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const slug = `e2e-state0203-${suffix}`;

    const boardRuntime = {
      view: "board",
      settings: { width: 1920, height: 1080, background: "#0b1220" },
      cuboids: [
        // 1. Filtered chart (keeps status == "normal"): explicit sourceId condition `status == "alarm"` MUST evaluate FALSE -> stays GREEN!
        {
          id: "chart-filtered-normal",
          name: "过滤后正常图",
          category: "chart",
          presetId: "chart-bar",
          center: [-5.0, 0, 0],
          size: [4.4, 0.05, 5.5],
          color: [0.06, 0.65, 0.28],
          opacity: 1,
          panelBackground: "#00aa44",
          widgetConfig: {
            optionRoleMeta: {
              conditionStyles: {
                panelBackground: {
                  fallbackValue: "#00aa44",
                  branches: [{ id: "br-red-1", conditionId: "cond-alarm-explicit", value: "#ee2222" }],
                },
              },
            },
          },
          chart: {
            kind: "bar",
            title: "FilteredNormal",
            data: {
              chart: { animation: false },
              sourceMode: "public",
              publicSourceId: "ds_alarm_src",
              publicTableId: "tbl_alarm",
              chartFields: { category: "name", values: ["val"] },
              fieldBindings: {
                name: [{ field: "name" }],
                value: [{ field: "val" }],
              },
              dataFilter: {
                enabled: true,
                mode: "direct",
                directField: "status",
                directOperator: "eq",
                directValue: "normal",
              },
              componentStates: [
                { id: "default", name: "默认", builtin: true },
                { id: "alarm-state", name: "告警态" },
              ],
              stateConfigs: {
                "alarm-state": {
                  autoSwitchMode: "data-condition",
                  conditionIds: ["cond-alarm-explicit"],
                },
              },
              stateOverrides: {
                "alarm-state": { panelBackground: "#ee2222" },
              },
              dataBinding: {
                sourceMode: "public",
                publicSourceId: "ds_alarm_src",
                publicTableId: "tbl_alarm",
                bindings: { xAxis: ["name"], yAxis: ["val"] },
                dataFilter: {
                  enabled: true,
                  mode: "direct",
                  directField: "status",
                  directOperator: "eq",
                  directValue: "normal",
                },
              },
            },
          },
        },
        // 2. Control chart (keeps status == "alarm"): SAME explicit sourceId condition MUST evaluate TRUE -> turns RED!
        {
          id: "chart-filtered-alarm",
          name: "过滤后告警图",
          category: "chart",
          presetId: "chart-bar",
          center: [0.0, 0, 0],
          size: [4.4, 0.05, 5.5],
          color: [0.06, 0.65, 0.28],
          opacity: 1,
          panelBackground: "#00aa44",
          widgetConfig: {
            optionRoleMeta: {
              conditionStyles: {
                panelBackground: {
                  fallbackValue: "#00aa44",
                  branches: [{ id: "br-red-2", conditionId: "cond-alarm-explicit", value: "#ee2222" }],
                },
              },
            },
          },
          chart: {
            kind: "bar",
            title: "FilteredAlarm",
            data: {
              chart: { animation: false },
              sourceMode: "public",
              publicSourceId: "ds_alarm_src",
              publicTableId: "tbl_alarm",
              chartFields: { category: "name", values: ["val"] },
              fieldBindings: {
                name: [{ field: "name" }],
                value: [{ field: "val" }],
              },
              dataFilter: {
                enabled: true,
                mode: "direct",
                directField: "status",
                directOperator: "eq",
                directValue: "alarm",
              },
              componentStates: [
                { id: "default", name: "默认", builtin: true },
                { id: "alarm-state", name: "告警态" },
              ],
              stateConfigs: {
                "alarm-state": {
                  autoSwitchMode: "data-condition",
                  conditionIds: ["cond-alarm-explicit"],
                },
              },
              stateOverrides: {
                "alarm-state": { panelBackground: "#ee2222" },
              },
              dataBinding: {
                sourceMode: "public",
                publicSourceId: "ds_alarm_src",
                publicTableId: "tbl_alarm",
                bindings: { xAxis: ["name"], yAxis: ["val"] },
                dataFilter: {
                  enabled: true,
                  mode: "direct",
                  directField: "status",
                  directOperator: "eq",
                  directValue: "alarm",
                },
              },
            },
          },
        },
        // 3. Multi-sheet Excel non-first sheet (Sheet3) auto-state card: evaluates `ds_excel_multi:sheet_3` (`code == "OVERHEAT"`) -> turns ORANGE!
        {
          id: "card-excel-sheet3",
          name: "多Sheet自动状态",
          category: "text",
          presetId: "text-title",
          center: [5.0, 0, 0],
          size: [4.4, 0.05, 5.5],
          color: [0.06, 0.65, 0.28],
          opacity: 1,
          panelBackground: "#00aa44",
          widgetConfig: {
            text: "Excel Sheet3 AutoState",
            componentStates: [
              { id: "default", name: "默认", builtin: true },
              { id: "hot-sheet3", name: "过热态" },
            ],
            stateConfigs: {
              "hot-sheet3": {
                autoSwitchMode: "data-field",
                useCurrentConditionField: true,
                dataSourceId: "ds_excel_multi:sheet_3",
                fieldName: "code",
                conditionOperator: "eq",
                fieldValue: "OVERHEAT",
              },
            },
            stateOverrides: {
              "hot-sheet3": { panelBackground: "#f97316" },
            },
          },
        },
      ],
      dataSources: [
        {
          id: "ds_alarm_src",
          name: "AlarmSource",
          type: "json",
          connectorType: "json",
          tables: [
            {
              id: "tbl_alarm",
              name: "tbl_alarm",
              columns: ["name", "status", "val"],
              rows: [
                { name: "RowA", status: "alarm", val: 99 },
                { name: "RowB", status: "normal", val: 15 },
              ],
            },
          ],
        },
        {
          id: "ds_excel_multi",
          name: "MultiSheetWorkbook",
          type: "excel",
          connectorType: "excel",
          sampleJson: JSON.stringify([{ col: "sheet1_only" }]),
          tables: [
            { id: "sheet_1", name: "Sheet1", columns: ["col"], rows: [{ col: "ok" }] },
            { id: "sheet_2", name: "Sheet2", columns: ["k"], rows: [{ k: "idle" }] },
            { id: "sheet_3", name: "AlertsSheet", columns: ["code"], rows: [{ code: "OVERHEAT" }] },
          ],
        },
      ],
      dataConditions: [
        {
          id: "cond-alarm-explicit",
          name: "ExplicitSourceAlarm",
          sourceId: "ds_alarm_src",
          field: "status",
          operator: "eq",
          value: "alarm",
        },
      ],
    };

    const { projectId } = await saveDraftAndPublishProject({
      request,
      baseUrl: env.baseUrl,
      namePrefix: "e2e-state0203",
      slug,
      boards: [{ id: "board-state", name: "状态看板", runtime: boardRuntime }],
    });
    createdIds.push(projectId);

    // Verify in BOTH /publish/ AND ?preview=standalone!
    for (const targetUrl of [
      `${env.baseUrl}/publish/${encodeURIComponent(slug)}`,
      `${env.baseUrl}/editor/${encodeURIComponent(projectId)}?preview=standalone`,
    ]) {
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto(targetUrl, { waitUntil: "domcontentloaded" });
      const canvas = await waitForCanvasReady(page);
      await page.waitForTimeout(800);
      await waitForAnimationFrames(page, 4);
      const png = await canvas.screenshot({ type: "png" });

      // 1. Filtered-normal chart: MUST be predominantly GREEN and have ZERO red alarm pixels!
      const normalStats = analyzePngWorldRegion(png, -5.0, 0, 4.4, 5.5, 0.22);
      expect(
        normalStats.greenPixels,
        `[${targetUrl}] Expected filtered-normal chart to keep green fallback background; got ${JSON.stringify(normalStats)}`,
      ).toBeGreaterThan(500);
      expect(
        normalStats.redPixels,
        `[${targetUrl}] Filtered-normal chart leaked pre-filter alarm red pixels; got ${JSON.stringify(normalStats)}`,
      ).toBe(0);

      // 2. Filtered-alarm control chart: MUST switch to RED!
      const alarmStats = analyzePngWorldRegion(png, 0.0, 0, 4.4, 5.5, 0.22);
      expect(
        alarmStats.redPixels,
        `[${targetUrl}] Expected filtered-alarm chart to turn red via post-filter conditionStyle/state; got ${JSON.stringify(alarmStats)}`,
      ).toBeGreaterThan(500);

      // 3. Multi-sheet Excel Sheet3 auto-state card: MUST switch from green to ORANGE!
      const sheet3Stats = analyzePngWorldRegion(png, 5.0, 0, 4.4, 5.5, 0.22);
      expect(
        sheet3Stats.orangePixels,
        `[${targetUrl}] Expected multi-sheet Excel Sheet3 auto-state card to switch to orange; got ${JSON.stringify(sheet3Stats)}`,
      ).toBeGreaterThan(500);
      expect(sheet3Stats.greenPixels).toBe(0);
    }
  });

  test("DEF-INTERACT-02/03: single-click executes ONCE (no double-toggle) in BOTH ?preview=standalone and /publish/", async ({
    page,
    request,
  }) => {
    const env = getRuntimeEnv();
    const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const slug = `e2e-interact0203-${suffix}`;

    const board1Runtime = {
      view: "board",
      settings: {
        width: 1920,
        height: 1080,
        background: "#0b1220",
        carouselEnabled: false,
        carouselIntervalSec: 60,
      },
      cuboids: [
        // 1. Non-Kit ctrl-button at top-left (-5.0, -2.5)
        {
          id: "btn-ctrl-master",
          name: "控制按钮",
          category: "control",
          presetId: "control-button",
          center: [-5.0, 0, -2.5],
          size: [3.2, 0.05, 1.4],
          color: [0.14, 0.45, 0.92],
          opacity: 1,
          widgetConfig: { buttonText: "CTRL MASTER" },
          interactions: [
            {
              id: "r-ctrl-pop-plain",
              enabled: true,
              trigger: "click",
              action: "control-popup",
              target: "popup-plain",
              actionPayload: "toggle",
              delayMs: 0,
            },
            {
              id: "r-ctrl-pop-kit",
              enabled: true,
              trigger: "click",
              action: "control-popup",
              target: "popup-kit",
              actionPayload: "toggle",
              delayMs: 0,
            },
            {
              id: "r-ctrl-carousel",
              enabled: true,
              trigger: "click",
              action: "control-carousel",
              target: "",
              actionPayload: "toggle",
              delayMs: 0,
            },
            {
              id: "r-ctrl-lua",
              enabled: true,
              trigger: "click",
              action: "run-script",
              target: "__self__",
              actionPayload: 'print("CTRL_SINGLE_CLICK_OK")',
              delayMs: 0,
            },
            {
              id: "r-ctrl-param",
              enabled: true,
              trigger: "click",
              action: "update-param",
              target: "region",
              actionPayload: "shanghai",
              delayMs: 0,
            },
            {
              id: "r-ctrl-payload",
              enabled: true,
              trigger: "click",
              action: "payload-write",
              target: "ds_payload_live",
              actionPayload: JSON.stringify([
                { label: "CTRL_A", value: 920 },
                { label: "CTRL_B", value: 610 },
                { label: "CTRL_C", value: 380 },
              ]),
              delayMs: 0,
            },
          ],
        },
        // 2. Kit button at top-right (+5.0, -2.5)
        {
          id: "btn-kit-master",
          name: "套件按钮",
          category: "control",
          presetId: "control-button",
          center: [5.0, 0, -2.5],
          size: [3.2, 0.05, 1.4],
          color: [0.16, 0.58, 0.45],
          opacity: 1,
          kit: {
            widgetType: "widget.basic.button-v2",
            source: {
              type: "widget.basic.button-v2",
              options: { text: "KIT MASTER" },
            },
          },
          interactions: [
            {
              id: "r-kit-pop-kit",
              enabled: true,
              trigger: "click",
              action: "control-popup",
              target: "popup-kit",
              actionPayload: "toggle",
              delayMs: 0,
            },
            {
              id: "r-kit-carousel",
              enabled: true,
              trigger: "click",
              action: "control-carousel",
              target: "__board__",
              actionPayload: "toggle",
              delayMs: 0,
            },
            {
              id: "r-kit-lua",
              enabled: true,
              trigger: "click",
              action: "run-script",
              target: "__self__",
              actionPayload: 'print("KIT_SINGLE_CLICK_OK")',
              delayMs: 0,
            },
            {
              id: "r-kit-param",
              enabled: true,
              trigger: "click",
              action: "update-param",
              target: "region",
              actionPayload: "beijing",
              delayMs: 0,
            },
            {
              id: "r-kit-payload",
              enabled: true,
              trigger: "click",
              action: "payload-write",
              target: "ds_payload_live",
              actionPayload: JSON.stringify([
                { label: "KIT_X", value: 150 },
                { label: "KIT_Y", value: 880 },
              ]),
              delayMs: 0,
            },
          ],
        },
        // 3. Non-Kit popup (initially hidden, vivid ORANGE) at bottom-left (-5.0, +1.8)
        {
          id: "popup-plain",
          name: "普通弹窗",
          category: "text",
          presetId: "text-title",
          center: [-5.0, 0, 1.8],
          size: [3.4, 0.05, 2.4],
          color: [0.98, 0.45, 0.09],
          opacity: 1,
          hidden: true,
          panelBackground: "#f97316",
          widgetConfig: { text: "PLAIN POPUP" },
        },
        // 4. Kit popup container (initially closed/hidden) + vivid PURPLE child body at bottom-center (-0.8, +1.8)
        {
          id: "popup-kit",
          name: "套件弹窗",
          category: "suite",
          presetId: "kit-popup",
          center: [-0.8, 0, 1.8],
          size: [3.4, 0.05, 2.4],
          color: [0.66, 0.33, 0.97],
          opacity: 1,
          hidden: true,
          kit: {
            widgetType: "widget.group.popup",
            popupOpen: false,
            closeOnOutside: true,
            source: {
              type: "widget.group.popup",
              options: { title: "KIT POPUP" },
            },
          },
        },
        {
          id: "popup-kit-body",
          name: "套件弹窗内容",
          parentId: "popup-kit",
          category: "text",
          presetId: "text-title",
          center: [-0.8, 0, 1.8],
          size: [3.2, 0.05, 2.2],
          color: [0.66, 0.33, 0.97],
          opacity: 1,
          hidden: false,
          panelBackground: "#a855f7",
          widgetConfig: { text: "KIT POPUP BODY" },
        },
        // 5. Param indicator card (turns bright CYAN when `region == "shanghai"`) at center-top (0.0, -2.5)
        {
          id: "param-indicator",
          name: "参数指示器",
          category: "text",
          presetId: "text-title",
          center: [0.0, 0, -2.5],
          size: [3.0, 0.05, 1.4],
          color: [0.07, 0.13, 0.2],
          opacity: 1,
          panelBackground: "#112233",
          widgetConfig: {
            text: "PARAM",
            optionRoleMeta: {
              conditionStyles: {
                panelBackground: {
                  fallbackValue: "#112233",
                  branches: [
                    { id: "br-param-sh", conditionId: "cond-param-shanghai", value: "#00e5ff" },
                    { id: "br-param-bj", conditionId: "cond-param-beijing", value: "#00aa44" },
                  ],
                },
              },
            },
          },
        },
        // 6. Unrelated static 2D layer (middle band) for testing closeOnOutside dismissal on unrelated 2D clicks
        {
          id: "unrelated-2d-card",
          name: "静态信息卡",
          category: "text",
          presetId: "text-title",
          center: [0.0, 0, -0.6],
          size: [2.6, 0.05, 0.9],
          color: [0.15, 0.22, 0.34],
          opacity: 1,
          panelBackground: "#1e293b",
          widgetConfig: { text: "STATIC CARD" },
        },
        // 7. Payload-write bound chart at bottom-right (+4.4, +1.8)
        {
          id: "chart-payload",
          name: "Payload图表",
          category: "chart",
          presetId: "chart-bar",
          center: [4.4, 0, 1.8],
          size: [4.6, 0.05, 3.0],
          color: [0.09, 0.13, 0.2],
          opacity: 1,
          chart: {
            kind: "bar",
            title: "Payload",
            data: {
              chart: { animation: false, playAnimation: false },
              sourceMode: "public",
              publicSourceId: "ds_payload_live",
              publicTableId: "tbl_payload",
              chartFields: { category: "label", values: ["value"] },
              fieldBindings: {
                name: [{ field: "label" }],
                value: [{ field: "value" }],
              },
              rows: [{ label: "INIT", value: 10 }],
            },
          },
        },
      ],
      dataSources: [
        {
          id: "ds_payload_live",
          name: "PayloadSource",
          type: "json",
          connectorType: "json",
          tables: [
            {
              id: "tbl_payload",
              name: "tbl_payload",
              columns: ["label", "value"],
              rows: [{ label: "INIT", value: 10 }],
            },
          ],
        },
      ],
      dataConditions: [
        {
          id: "cond-param-shanghai",
          name: "RegionIsShanghai",
          groups: [
            {
              id: "g-param-sh",
              rules: [
                {
                  id: "r-param-sh",
                  sourceId: "builtin:project-params",
                  field: "region",
                  operator: "eq",
                  value: "shanghai",
                },
              ],
            },
          ],
        },
        {
          id: "cond-param-beijing",
          name: "RegionIsBeijing",
          groups: [
            {
              id: "g-param-bj",
              rules: [
                {
                  id: "r-param-bj",
                  sourceId: "builtin:project-params",
                  field: "region",
                  operator: "eq",
                  value: "beijing",
                },
              ],
            },
          ],
        },
      ],
      projectSettings: {
        params: [{ key: "region", value: "init" }],
      },
    };

    const board2Runtime = {
      view: "board",
      settings: { width: 1920, height: 1080, background: "#0b1220" },
      cuboids: [],
    };

    const { projectId } = await saveDraftAndPublishProject({
      request,
      baseUrl: env.baseUrl,
      namePrefix: "e2e-interact0203",
      slug,
      boards: [
        { id: "board-int-1", name: "交互主看板", runtime: board1Runtime },
        { id: "board-int-2", name: "交互副看板", runtime: board2Runtime },
      ],
    });
    createdIds.push(projectId);

    const modes = [
      {
        label: "standalone-preview",
        url: `${env.baseUrl}/editor/${encodeURIComponent(projectId)}?preview=standalone`,
      },
      {
        label: "publish",
        url: `${env.baseUrl}/publish/${encodeURIComponent(slug)}`,
      },
    ] as const;

    for (const mode of modes) {
      const testPage = await page.context().newPage();
      try {
        await testPage.setViewportSize({ width: 1280, height: 720 });
        await testPage.addInitScript(() => {
          const luaLogs: Array<{ scriptId?: string; level?: string; message?: string }> = [];
          (window as unknown as { __p0LuaLogs: typeof luaLogs }).__p0LuaLogs = luaLogs;
          window.addEventListener("dt:lua-log", (ev) => {
            const detail = (ev as CustomEvent<{ scriptId?: string; level?: string; message?: string }>).detail;
            luaLogs.push(detail ?? {});
          });
        });

        await testPage.goto(mode.url, { waitUntil: "domcontentloaded" });
        const canvas = await waitForCanvasReady(testPage);
        await testPage.waitForTimeout(900);
        await waitForAnimationFrames(testPage, 4);

        const box = await canvas.boundingBox();
        expect(box, `[${mode.label}] canvas boundingBox missing`).toBeTruthy();

        // Initial state: both popups closed, carousel paused, param card dark (not cyan).
        const beforePng = await canvas.screenshot({ type: "png" });
        expect(analyzePngWorldRegion(beforePng, -5.0, 1.8, 3.4, 2.4).orangePixels).toBe(0);
        expect(analyzePngWorldRegion(beforePng, -0.8, 1.8, 3.4, 2.4, 0.2).purplePixels).toBe(0);
        expect(analyzePngWorldRegion(beforePng, 0.0, -2.5, 3.0, 1.4).cyanPixels).toBe(0);
        await expect(
          testPage.locator('button[aria-label="自动轮播"]').first(),
          `[${mode.label}] expected carousel initially paused`,
        ).toBeAttached({ timeout: 10_000 });

        // === CLICK 1: Single real mouse click on non-Kit ctrl-button (`btn-ctrl-master`) ===
        const [ctrlX, ctrlY] = worldToCss(box!, -5.0, -2.5);
        await testPage.mouse.click(ctrlX, ctrlY);

        // 1a. Carousel toggled ON ONCE (aria-label becomes "暂停轮播")
        await expect(
          testPage.locator('button[aria-label="暂停轮播"]').first(),
          `[${mode.label}] ctrl-button empty-target control-carousel must toggle ON once (no double-toggle)`,
        ).toBeAttached({ timeout: 8_000 });

        // 1b. Lua print("CTRL_SINGLE_CLICK_OK") fired EXACTLY ONCE via onLog -> dt:lua-log!
        await expect
          .poll(
            () =>
              testPage.evaluate(() =>
                ((window as unknown as { __p0LuaLogs?: Array<{ message?: string }> }).__p0LuaLogs ?? []).filter((l) =>
                  String(l.message ?? "").includes("CTRL_SINGLE_CLICK_OK"),
                ).length,
              ),
            { timeout: 10_000, message: `[${mode.label}] expected Lua print CTRL_SINGLE_CLICK_OK` },
          )
          .toBe(1);
        await testPage.waitForTimeout(450);
        const ctrlLuaCount = await testPage.evaluate(() =>
          ((window as unknown as { __p0LuaLogs?: Array<{ message?: string }> }).__p0LuaLogs ?? []).filter((l) =>
            String(l.message ?? "").includes("CTRL_SINGLE_CLICK_OK"),
          ).length,
        );
        expect(ctrlLuaCount, `[${mode.label}] ctrl-button Lua run-script executed ${ctrlLuaCount} times (expected 1)`).toBe(1);

        // 1c. Both non-Kit popup (ORANGE) AND Kit popup (PURPLE) opened ONCE and STAYED open!
        // 1d. update-param turned param indicator CYAN!
        // 1e. payload-write mutated chart-payload!
        await waitForAnimationFrames(testPage, 4);
        const afterCtrlPng = await canvas.screenshot({ type: "png" });
        const plainPopStats = analyzePngWorldRegion(afterCtrlPng, -5.0, 1.8, 3.4, 2.4, 0.2);
        const kitPopStats = analyzePngWorldRegion(afterCtrlPng, -0.8, 1.8, 3.4, 2.4, 0.2);
        const kitPopOpenDiff = diffPngWorldRegion(beforePng, afterCtrlPng, -0.8, 1.8, 3.4, 2.4, 0.2);
        const paramCyanStats = analyzePngWorldRegion(afterCtrlPng, 0.0, -2.5, 3.0, 1.4, 0.2);
        const payloadDiff = diffPngWorldRegion(beforePng, afterCtrlPng, 4.4, 1.8, 4.6, 3.0);

        expect(
          plainPopStats.orangePixels,
          `[${mode.label}] non-Kit popup must be visibly open after single ctrl-button click; got ${JSON.stringify(plainPopStats)}`,
        ).toBeGreaterThan(300);
        expect(
          kitPopOpenDiff,
          `[${mode.label}] Kit popup must visibly open after single ctrl-button click; stats=${JSON.stringify(kitPopStats)}`,
        ).toBeGreaterThan(500);
        expect(
          kitPopStats.purplePixels,
          `[${mode.label}] Kit popup body must stay visibly rendered purple (no double-toggle); got ${JSON.stringify(kitPopStats)}`,
        ).toBeGreaterThan(300);
        expect(
          paramCyanStats.cyanPixels,
          `[${mode.label}] update-param (region=shanghai) must turn param indicator cyan; got ${JSON.stringify(paramCyanStats)}`,
        ).toBeGreaterThan(250);
        expect(
          payloadDiff,
          `[${mode.label}] payload-write must visibly mutate bound chart; diff=${payloadDiff}`,
        ).toBeGreaterThan(100);

        // === CLICK 2: Single real mouse click on Kit button (`btn-kit-master`) ===
        const [kitX, kitY] = worldToCss(box!, 5.0, -2.5);
        await testPage.mouse.click(kitX, kitY);

        // 2a. Carousel (`__board__`) toggled OFF ONCE (aria-label returns to "自动轮播")
        await expect(
          testPage.locator('button[aria-label="自动轮播"]').first(),
          `[${mode.label}] kit-button __board__ control-carousel must toggle OFF once (no double-toggle)`,
        ).toBeAttached({ timeout: 8_000 });

        // 2b. Lua print("KIT_SINGLE_CLICK_OK") fired EXACTLY ONCE!
        await expect
          .poll(
            () =>
              testPage.evaluate(() =>
                ((window as unknown as { __p0LuaLogs?: Array<{ message?: string }> }).__p0LuaLogs ?? []).filter((l) =>
                  String(l.message ?? "").includes("KIT_SINGLE_CLICK_OK"),
                ).length,
              ),
            { timeout: 10_000, message: `[${mode.label}] expected Lua print KIT_SINGLE_CLICK_OK` },
          )
          .toBe(1);
        await testPage.waitForTimeout(450);
        const kitLuaCount = await testPage.evaluate(() =>
          ((window as unknown as { __p0LuaLogs?: Array<{ message?: string }> }).__p0LuaLogs ?? []).filter((l) =>
            String(l.message ?? "").includes("KIT_SINGLE_CLICK_OK"),
          ).length,
        );
        expect(kitLuaCount, `[${mode.label}] kit-button Lua run-script executed ${kitLuaCount} times (expected 1)`).toBe(1);

        // 2c. Kit popup toggled CLOSED ONCE (purple pixels back to 0)!
        // 2d. update-param (region=beijing) turned param indicator GREEN!
        // 2e. payload-write mutated chart-payload again!
        await waitForAnimationFrames(testPage, 4);
        const afterKitPng = await canvas.screenshot({ type: "png" });
        const kitPopClosedStats = analyzePngWorldRegion(afterKitPng, -0.8, 1.8, 3.4, 2.4, 0.2);
        const paramGreenStats = analyzePngWorldRegion(afterKitPng, 0.0, -2.5, 3.0, 1.4, 0.2);
        const payloadDiff2 = diffPngWorldRegion(afterCtrlPng, afterKitPng, 4.4, 1.8, 4.6, 3.0);

        expect(
          kitPopClosedStats.purplePixels,
          `[${mode.label}] Kit popup must close cleanly on single Kit-button toggle click; got ${JSON.stringify(kitPopClosedStats)}`,
        ).toBe(0);
        expect(
          paramGreenStats.greenPixels,
          `[${mode.label}] update-param (region=beijing) must turn param indicator green; got ${JSON.stringify(paramGreenStats)}`,
        ).toBeGreaterThan(250);
        expect(
          payloadDiff2,
          `[${mode.label}] second payload-write must visibly mutate bound chart; diff=${payloadDiff2}`,
        ).toBeGreaterThan(100);

        // === CLICK 3 + 4: Re-open Kit popup, then click EMPTY CANVAS background -> MUST dismiss closeOnOutside popup ===
        await testPage.mouse.click(kitX, kitY);
        await expect
          .poll(
            async () => {
              const p = await canvas.screenshot({ type: "png" });
              return analyzePngWorldRegion(p, -0.8, 1.8, 3.4, 2.4, 0.2).purplePixels;
            },
            { timeout: 8_000, message: `[${mode.label}] Kit popup must re-open on 3rd click` },
          )
          .toBeGreaterThan(300);

        const [emptyX, emptyY] = worldToCss(box!, -5.5, -0.6);
        await testPage.mouse.click(emptyX, emptyY);
        await expect
          .poll(
            async () => {
              const p = await canvas.screenshot({ type: "png" });
              return analyzePngWorldRegion(p, -0.8, 1.8, 3.4, 2.4, 0.2).purplePixels;
            },
            {
              timeout: 8_000,
              message: `[${mode.label}] clicking empty canvas background must dismiss closeOnOutside Kit popup`,
            },
          )
          .toBe(0);

        // === CLICK 5 + 6: Re-open Kit popup, then click UNRELATED 2D layer -> MUST dismiss closeOnOutside popup ===
        await testPage.mouse.click(kitX, kitY);
        await expect
          .poll(
            async () => {
              const p = await canvas.screenshot({ type: "png" });
              return analyzePngWorldRegion(p, -0.8, 1.8, 3.4, 2.4, 0.2).purplePixels;
            },
            { timeout: 8_000, message: `[${mode.label}] Kit popup must re-open before unrelated-2D outside click` },
          )
          .toBeGreaterThan(300);

        const [unrelatedX, unrelatedY] = worldToCss(box!, 0.0, -0.6);
        await testPage.mouse.click(unrelatedX, unrelatedY);
        await expect
          .poll(
            async () => {
              const p = await canvas.screenshot({ type: "png" });
              return analyzePngWorldRegion(p, -0.8, 1.8, 3.4, 2.4, 0.2).purplePixels;
            },
            {
              timeout: 8_000,
              message: `[${mode.label}] clicking unrelated 2D layer must dismiss closeOnOutside Kit popup`,
            },
          )
          .toBe(0);

        // === RAPID DOUBLE CLICK (~120ms apart, well under KIT_CROSS_KIND_DEDUPE_MS=350ms) ===
        // Both intentional clicks MUST execute cleanly (Lua count += 2, popup toggles closed->open->closed)!
        await testPage.waitForTimeout(420);
        const kitLuaBeforeRapid = await testPage.evaluate(() =>
          ((window as unknown as { __p0LuaLogs?: Array<{ message?: string }> }).__p0LuaLogs ?? []).filter((l) =>
            String(l.message ?? "").includes("KIT_SINGLE_CLICK_OK"),
          ).length,
        );
        await testPage.mouse.click(kitX, kitY);
        await testPage.waitForTimeout(120);
        await testPage.mouse.click(kitX, kitY);
        await expect
          .poll(
            () =>
              testPage.evaluate(() =>
                ((window as unknown as { __p0LuaLogs?: Array<{ message?: string }> }).__p0LuaLogs ?? []).filter((l) =>
                  String(l.message ?? "").includes("KIT_SINGLE_CLICK_OK"),
                ).length,
              ),
            {
              timeout: 8_000,
              message: `[${mode.label}] rapid double click (120ms apart) must execute BOTH clicks without dropping click 2`,
            },
          )
          .toBe(kitLuaBeforeRapid + 2);
        await testPage.waitForTimeout(450);
        const kitLuaAfterRapid = await testPage.evaluate(() =>
          ((window as unknown as { __p0LuaLogs?: Array<{ message?: string }> }).__p0LuaLogs ?? []).filter((l) =>
            String(l.message ?? "").includes("KIT_SINGLE_CLICK_OK"),
          ).length,
        );
        expect(
          kitLuaAfterRapid,
          `[${mode.label}] rapid double click must fire Lua exactly twice (not dropped or triple-fired)`,
        ).toBe(kitLuaBeforeRapid + 2);
        await waitForAnimationFrames(testPage, 4);
        const afterRapidPng = await canvas.screenshot({ type: "png" });
        expect(
          analyzePngWorldRegion(afterRapidPng, -0.8, 1.8, 3.4, 2.4, 0.2).purplePixels,
          `[${mode.label}] rapid double click must toggle Kit popup open then closed cleanly`,
        ).toBe(0);
      } finally {
        await testPage.close();
      }
    }
  });

  test("DEF-CARVID-05/06: 3-clip MP4 carousel recovers from clip0=404 and mid-list clip1=404 with rvfcCount > 0 and active frame uploads", async ({
    page,
    request,
  }) => {
    const env = getRuntimeEnv();
    const fixtures = buildRealMediaFixtures();
    const servedCounts = new Map<string, number>();

    const mediaSrv = http.createServer((req, res) => {
      const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
      servedCounts.set(pathname, (servedCounts.get(pathname) ?? 0) + 1);
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Cache-Control", "no-store");
      if (pathname.includes("missing")) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("not found");
        return;
      }
      if (pathname.endsWith(".mp4")) {
        const range = req.headers.range;
        const buf = fixtures.clipMp4;
        if (range) {
          const m = /^bytes=(\d+)-(\d*)$/.exec(range);
          const start = m ? Number(m[1]) : 0;
          const end = m && m[2] ? Math.min(Number(m[2]), buf.length - 1) : buf.length - 1;
          const chunk = buf.subarray(start, end + 1);
          res.writeHead(206, {
            "Content-Type": "video/mp4",
            "Accept-Ranges": "bytes",
            "Content-Range": `bytes ${start}-${end}/${buf.length}`,
            "Content-Length": String(chunk.length),
          });
          res.end(chunk);
          return;
        }
        res.writeHead(200, {
          "Content-Type": "video/mp4",
          "Accept-Ranges": "bytes",
          "Content-Length": String(buf.length),
        });
        res.end(buf);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => mediaSrv.listen(0, "127.0.0.1", () => resolve()));
    const mediaPort = (mediaSrv.address() as AddressInfo).port;
    const mediaBase = `http://127.0.0.1:${mediaPort}`;

    try {
      const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const slug = `e2e-carvid-${suffix}`;
      const { projectId } = await saveDraftAndPublishProject({
        request,
        baseUrl: env.baseUrl,
        namePrefix: "e2e-carvid",
        slug,
        boards: [
          {
            id: "board-carvid",
            name: "轮播视频恢复测试",
            runtime: {
              view: "board",
              settings: { width: 1920, height: 1080, background: "#0b1220" },
              cuboids: [
                // Carousel A: clip 0 = 404 -> must recover and play good1.mp4 with rvfcCount > 0
                {
                  id: "carvid-clip0-404",
                  name: "首项404轮播视频",
                  category: "media",
                  presetId: "media-carousel-video",
                  center: [-4.0, 0, 0],
                  size: [6.5, 0.05, 5.2],
                  color: [0.08, 0.1, 0.16],
                  opacity: 1,
                  media: {
                    kind: "carouselVideo",
                    srcs: [
                      `${mediaBase}/missing0.mp4`,
                      `${mediaBase}/good1.mp4`,
                      `${mediaBase}/good2.mp4`,
                    ],
                    autoplay: true,
                    loop: true,
                    muted: true,
                    controls: false,
                  },
                },
                // Carousel B: mid-list clip 1 = 404 -> good0.mp4 plays, ends, skips missing1.mp4, plays good3.mp4 with rvfcCount > 0
                {
                  id: "carvid-mid-404",
                  name: "中项404轮播视频",
                  category: "media",
                  presetId: "media-carousel-video",
                  center: [4.0, 0, 0],
                  size: [6.5, 0.05, 5.2],
                  color: [0.08, 0.1, 0.16],
                  opacity: 1,
                  media: {
                    kind: "carouselVideo",
                    srcs: [
                      `${mediaBase}/good0.mp4`,
                      `${mediaBase}/missing1.mp4`,
                      `${mediaBase}/good3.mp4`,
                    ],
                    autoplay: true,
                    loop: true,
                    muted: true,
                    controls: false,
                  },
                },
              ],
            },
          },
        ],
      });
      createdIds.push(projectId);

      await page.setViewportSize({ width: 1280, height: 720 });
      await page.addInitScript(() => {
        const stats: Record<
          string,
          { rvfcRegistered: number; rvfcFired: number; errors: number; ended: number; played: number }
        > = {};
        const keyOf = (v: HTMLVideoElement): string => {
          const raw = v.currentSrc || v.src || "";
          try {
            return new URL(raw).pathname;
          } catch {
            return raw;
          }
        };
        const ensure = (v: HTMLVideoElement) => {
          const k = keyOf(v) || "(empty)";
          if (!stats[k]) {
            stats[k] = { rvfcRegistered: 0, rvfcFired: 0, errors: 0, ended: 0, played: 0 };
          }
          return stats[k]!;
        };
        (window as unknown as { __carvidStats: typeof stats }).__carvidStats = stats;

        const origCreate = document.createElement.bind(document);
        document.createElement = ((tagName: string, opts?: ElementCreationOptions) => {
          const el = origCreate(tagName, opts);
          if (tagName.toLowerCase() === "video") {
            const v = el as HTMLVideoElement;
            v.addEventListener("error", () => {
              ensure(v).errors += 1;
            });
            v.addEventListener("ended", () => {
              ensure(v).ended += 1;
            });
            v.addEventListener("playing", () => {
              ensure(v).played += 1;
            });
          }
          return el;
        }) as typeof document.createElement;

        const proto = HTMLVideoElement.prototype as HTMLVideoElement & {
          requestVideoFrameCallback?: (cb: VideoFrameRequestCallback) => number;
        };
        if (typeof proto.requestVideoFrameCallback === "function") {
          const origRvfc = proto.requestVideoFrameCallback;
          proto.requestVideoFrameCallback = function (this: HTMLVideoElement, cb: VideoFrameRequestCallback) {
            ensure(this).rvfcRegistered += 1;
            return origRvfc.call(this, (now, meta) => {
              ensure(this).rvfcFired += 1;
              cb(now, meta);
            });
          };
        }
      });

      await page.goto(`${env.baseUrl}/publish/${encodeURIComponent(slug)}`, {
        waitUntil: "domcontentloaded",
      });
      const canvas = await waitForCanvasReady(page);

      // Wait for:
      // - Scenario A (`missing0.mp4` -> `good1.mp4`): `missing0.mp4` errors AND `good1.mp4` fires real rVFC frames (`rvfcFired > 0`)!
      // - Scenario B (`good0.mp4` -> `missing1.mp4` -> `good3.mp4`): `good0.mp4` fires frames & ends, `missing1.mp4` errors, AND `good3.mp4` fires real rVFC frames (`rvfcFired > 0`)!
      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const s = (
                window as unknown as {
                  __carvidStats?: Record<
                    string,
                    { rvfcRegistered: number; rvfcFired: number; errors: number; ended: number; played: number }
                  >;
                }
              ).__carvidStats ?? {};
              return {
                missing0Err: s["/missing0.mp4"]?.errors ?? 0,
                good1Rvfc: s["/good1.mp4"]?.rvfcFired ?? 0,
                good0Rvfc: s["/good0.mp4"]?.rvfcFired ?? 0,
                good0Ended: s["/good0.mp4"]?.ended ?? 0,
                missing1Err: s["/missing1.mp4"]?.errors ?? 0,
                good3Rvfc: s["/good3.mp4"]?.rvfcFired ?? 0,
              };
            }),
          { timeout: 20_000, message: "Expected both 3-clip MP4 carousels to skip 404 items and fire rVFC frames" },
        )
        .toEqual(
          expect.objectContaining({
            missing0Err: expect.any(Number),
            good1Rvfc: expect.any(Number),
            good0Rvfc: expect.any(Number),
            good0Ended: expect.any(Number),
            missing1Err: expect.any(Number),
            good3Rvfc: expect.any(Number),
          }),
        );

      await expect
        .poll(
          async () =>
            page.evaluate(() => {
              const s = (
                window as unknown as {
                  __carvidStats?: Record<
                    string,
                    { rvfcRegistered: number; rvfcFired: number; errors: number; ended: number; played: number }
                  >;
                }
              ).__carvidStats ?? {};
              return (
                (s["/missing0.mp4"]?.errors ?? 0) >= 1 &&
                (s["/good1.mp4"]?.rvfcFired ?? 0) >= 1 &&
                (s["/good0.mp4"]?.rvfcFired ?? 0) >= 1 &&
                (s["/good0.mp4"]?.ended ?? 0) >= 1 &&
                (s["/missing1.mp4"]?.errors ?? 0) >= 1 &&
                (s["/good3.mp4"]?.rvfcFired ?? 0) >= 1
              );
            }),
          { timeout: 20_000, message: "Expected clip0=404 -> good1 rvfc > 0 and clip1=404 -> good3 rvfc > 0" },
        )
        .toBe(true);

      const finalProbe = await page.evaluate(
        () =>
          (
            window as unknown as {
              __carvidStats?: Record<
                string,
                { rvfcRegistered: number; rvfcFired: number; errors: number; ended: number; played: number }
              >;
            }
          ).__carvidStats ?? {},
      );
      expect(finalProbe["/good1.mp4"]?.rvfcFired ?? 0).toBeGreaterThan(0);
      expect(finalProbe["/good3.mp4"]?.rvfcFired ?? 0).toBeGreaterThan(0);

      // Verify both carousel regions actually uploaded non-blank video frames onto the canvas!
      await waitForAnimationFrames(page, 3);
      const videoPng = await canvas.screenshot({ type: "png" });
      expect(analyzePngWorldRegion(videoPng, -4.0, 0, 6.5, 5.2).nonDarkPixels).toBeGreaterThan(500);
      expect(analyzePngWorldRegion(videoPng, 4.0, 0, 6.5, 5.2).nonDarkPixels).toBeGreaterThan(500);
    } finally {
      await new Promise<void>((resolve) => mediaSrv.close(() => resolve()));
    }
  });

  test("DEF-MAP2D-04: isolated live API enforces DATA_PROXY_ALLOWLIST / DATA_PROXY_ALLOW_PRIVATE and rejects localhost. on tile-proxy & geo-proxy", async () => {
    expect(fs.existsSync(API_BIN), `Missing freshly built API binary at ${API_BIN}`).toBe(true);

    const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const geoJsonBody = JSON.stringify({ type: "FeatureCollection", features: [] });
    const upstreamSrv = http.createServer((req, res) => {
      if ((req.url ?? "").startsWith("/geo.json")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(geoJsonBody);
        return;
      }
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(pngMagic);
    });
    await new Promise<void>((resolve) => upstreamSrv.listen(0, "127.0.0.1", () => resolve()));
    const upstreamPort = (upstreamSrv.address() as AddressInfo).port;

    const runId = `p0map2d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const isolatedDb = `digitaltwin_e2e_${runId}`;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dt-map2d-proxy-e2e-"));
    const procs: ChildProcess[] = [];

    execMysql(`CREATE DATABASE \`${isolatedDb}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);
    execRedis(14, "FLUSHDB");

    const startIsolatedApi = async (extraEnv: Record<string, string>): Promise<string> => {
      const port = await allocateFreePort();
      const baseUrl = `http://127.0.0.1:${port}`;
      const dataDir = path.join(tmpDir, `data-${port}`);
      fs.mkdirSync(dataDir, { recursive: true });
      const envMap: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) {
        if (v !== undefined && k !== "DATA_PROXY_ALLOWLIST" && k !== "DATA_PROXY_ALLOW_PRIVATE") {
          envMap[k] = v;
        }
      }
      const proc = spawn(API_BIN, [], {
        cwd: path.join(BACKEND_DIR, "api"),
        stdio: "ignore",
        env: {
          ...envMap,
          HTTP_ADDR: `127.0.0.1:${port}`,
          DATABASE_URL: `mysql://root:${MYSQL_ROOT_PASS}@127.0.0.1:3307/${isolatedDb}?ssl-mode=DISABLED`,
          REDIS_URL: "redis://127.0.0.1:6380/14",
          EDITOR_DIST,
          PUBLISH_DIST,
          PROJECT_DATA_DIR: dataDir,
          WT_DISABLED: "1",
          RUST_LOG: "warn",
          ...extraEnv,
        },
      });
      procs.push(proc);
      await waitForHealth(baseUrl, proc);
      return baseUrl;
    };

    try {
      const tileLoopback = encodeURIComponent(`http://127.0.0.1:${upstreamPort}/tile.png`);
      const geoLoopback = encodeURIComponent(`http://127.0.0.1:${upstreamPort}/geo.json`);
      const tileLocalhostDot = encodeURIComponent(`http://localhost.:${upstreamPort}/tile.png`);
      const geoLocalhostDot = encodeURIComponent(`http://localhost.:${upstreamPort}/geo.json`);
      const geoMeta = encodeURIComponent("http://169.254.169.254/latest/meta-data/");

      // 1. Strict default: rejects loopback AND trailing-dot localhost. on both tile-proxy and geo-proxy.
      const strictUrl = await startIsolatedApi({});
      expect((await fetch(`${strictUrl}/api/map2d/tile-proxy?url=${tileLoopback}`)).status).toBe(400);
      expect((await fetch(`${strictUrl}/api/map2d/geo-proxy?url=${geoLoopback}`)).status).toBe(400);
      expect((await fetch(`${strictUrl}/api/map2d/tile-proxy?url=${tileLocalhostDot}`)).status).toBe(400);
      expect((await fetch(`${strictUrl}/api/map2d/geo-proxy?url=${geoLocalhostDot}`)).status).toBe(400);

      // 2. DATA_PROXY_ALLOWLIST=127.0.0.1:<port>: permits 127.0.0.1:<port> and still rejects localhost.
      const allowlistUrl = await startIsolatedApi({
        DATA_PROXY_ALLOWLIST: `127.0.0.1:${upstreamPort}`,
      });
      const alTile = await fetch(`${allowlistUrl}/api/map2d/tile-proxy?url=${tileLoopback}`);
      expect(alTile.status).toBe(200);
      expect(Buffer.from(await alTile.arrayBuffer()).subarray(0, 4).equals(pngMagic.subarray(0, 4))).toBe(true);
      const alGeo = await fetch(`${allowlistUrl}/api/map2d/geo-proxy?url=${geoLoopback}`);
      expect(alGeo.status).toBe(200);
      expect(await alGeo.text()).toContain("FeatureCollection");
      expect((await fetch(`${allowlistUrl}/api/map2d/tile-proxy?url=${tileLocalhostDot}`)).status).toBe(400);
      expect((await fetch(`${allowlistUrl}/api/map2d/geo-proxy?url=${geoLocalhostDot}`)).status).toBe(400);

      // 3. DATA_PROXY_ALLOW_PRIVATE=true: permits loopback on both proxies while still blocking cloud metadata IP!
      const privUrl = await startIsolatedApi({
        DATA_PROXY_ALLOW_PRIVATE: "true",
      });
      expect((await fetch(`${privUrl}/api/map2d/tile-proxy?url=${tileLoopback}`)).status).toBe(200);
      expect((await fetch(`${privUrl}/api/map2d/geo-proxy?url=${geoLoopback}`)).status).toBe(200);
      expect((await fetch(`${privUrl}/api/map2d/geo-proxy?url=${geoMeta}`)).status).toBe(400);
    } finally {
      for (const proc of procs) {
        await killProc(proc);
      }
      await new Promise<void>((resolve) => upstreamSrv.close(() => resolve()));
      try {
        execMysql(`DROP DATABASE IF EXISTS \`${isolatedDb}\`;`);
      } catch {
        // ignore
      }
      try {
        execRedis(14, "FLUSHDB");
      } catch {
        // ignore
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("DEF-MAP2D-01: live Chromium WASM map2d renders marker tooltip/popup, flyline tooltip, outside-click popup preservation, weatherSamples heatmap/isoline, and point-sample wind field", async ({
    page,
    request,
  }) => {
    const env = getRuntimeEnv();
    const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const slug = `e2e-map2d-render-${suffix}`;

    // Hide the `admin-china` boundary group so Map A frames `GeoBounds::CHINA`
    // (`lon: 73.5..135.1, lat: 18.1..53.6`) with zero clickable province polygons interfering with
    // marker/flyline hit-testing. Web Mercator center of `GeoBounds::CHINA` is `(104.3, 37.935)`.
    const interactiveMapCfg = {
      __whaleMap2d: {
        version: 2,
        regionScope: "china",
        hiddenGroups: ["admin-china"],
        theme: "darkblue",
        center: [104.3, 37.935],
        zoom: 4.1,
        weatherHeatmap: { enabled: true, opacity: 0.7 },
        weatherIsoline: { enabled: true },
        windFieldEnabled: false,
        flylineLayerStyle: {
          lineStyle: "straight",
          animate: false,
          width: 4,
          color: "#38bdf8",
        },
        dataBindings: {
          markerLocationField: "ds_map2d_live::tbl_markers::loc",
          markerNameField: "ds_map2d_live::tbl_markers::title",
          markerTooltipField: "ds_map2d_live::tbl_markers::tip",
          markerPopupField: "ds_map2d_live::tbl_markers::pop",
          flylineFromField: "ds_map2d_live::tbl_flylines::src",
          flylineToField: "ds_map2d_live::tbl_flylines::dst",
          flylineNameField: "ds_map2d_live::tbl_flylines::label",
          flylineTooltipField: "ds_map2d_live::tbl_flylines::tip",
          weatherDataField: "ds_map2d_live::tbl_weather::weather",
        },
      },
    };

    const windMapCfg = {
      __whaleMap2d: {
        version: 2,
        theme: "darkblue",
        center: [116.4, 35.0],
        zoom: 4.0,
        windFieldEnabled: true,
        windFieldParticleCount: 450,
        windFieldSpeed: 1.8,
        dataBindings: {
          weatherDataField: "ds_map2d_live::tbl_weather::weather",
        },
      },
    };

    const { projectId } = await saveDraftAndPublishProject({
      request,
      baseUrl: env.baseUrl,
      namePrefix: "e2e-map2d-render",
      slug,
      boards: [
        {
          id: "board-map2d",
          name: "二维地图渲染验证",
          runtime: {
            view: "board",
            settings: { width: 1920, height: 1080, background: "#0b1220" },
            dataSources: [
              {
                id: "ds_map2d_live",
                name: "Map2D多表数据源",
                type: "json",
                connectorType: "json",
                tables: [
                  {
                    id: "tbl_markers",
                    name: "markers",
                    columns: ["loc", "title", "tip", "pop"],
                    rows: [
                      {
                        loc: "104.3,37.935",
                        title: "中心枢纽",
                        tip: "枢纽悬浮提示",
                        pop: "<b>枢纽详情</b><br/>负荷 92% &amp; 正常",
                      },
                    ],
                  },
                  {
                    id: "tbl_flylines",
                    name: "flylines",
                    columns: ["src", "dst", "label", "tip"],
                    rows: [
                      {
                        src: "82.0,37.935",
                        dst: "96.0,37.935",
                        label: "西向航线",
                        tip: "西向飞线提示",
                      },
                    ],
                  },
                  {
                    id: "tbl_weather",
                    name: "weather",
                    columns: ["weather"],
                    rows: [
                      { weather: JSON.stringify({ lon: 92.0, lat: 28.0, value: 25.0, u: 14.0, v: 6.0 }) },
                      { weather: JSON.stringify({ lon: 118.0, lat: 28.0, value: 85.0, u: 10.0, v: 12.0 }) },
                      { weather: JSON.stringify({ lon: 92.0, lat: 46.0, value: 45.0, u: 16.0, v: -4.0 }) },
                      { weather: JSON.stringify({ lon: 118.0, lat: 46.0, value: 95.0, u: 8.0, v: 10.0 }) },
                    ],
                  },
                ],
              },
            ],
            cuboids: [
              {
                id: "map-gis-interactive",
                name: "GIS交互地图",
                category: "map",
                presetId: "map-gis-darkblue",
                center: [-1.8, 0, 0],
                size: [10.4, 0.05, 7.6],
                color: [0.08, 0.14, 0.24],
                opacity: 1,
                widgetConfig: {
                  content: JSON.stringify(interactiveMapCfg),
                },
              },
              {
                id: "outside-status-card",
                name: "外部状态卡",
                category: "text",
                presetId: "text-title",
                center: [5.5, 0, -2.2],
                size: [3.6, 0.05, 2.2],
                color: [0.12, 0.2, 0.32],
                opacity: 1,
                panelBackground: "#1e293b",
                widgetConfig: { text: "OUTSIDE CARD" },
              },
              {
                id: "map-gis-wind",
                name: "GIS风场地图",
                category: "map",
                presetId: "map-gis-darkblue",
                center: [5.5, 0, 1.8],
                size: [3.6, 0.05, 3.8],
                color: [0.08, 0.14, 0.24],
                opacity: 1,
                widgetConfig: {
                  content: JSON.stringify(windMapCfg),
                },
              },
            ],
          },
        },
      ],
    });
    createdIds.push(projectId);

    await page.setViewportSize({ width: 1280, height: 720 });
    // Block external tile requests cleanly so map rendering is deterministic and never stalls on upstream CDN.
    await page.route("**/api/map2d/tile/**", (route) => route.abort());
    await page.goto(`${env.baseUrl}/publish/${encodeURIComponent(slug)}`, {
      waitUntil: "domcontentloaded",
    });
    const canvas = await waitForCanvasReady(page);
    await page.waitForTimeout(900);
    await waitForAnimationFrames(page, 6);

    const box = await canvas.boundingBox();
    expect(box, "map2d canvas boundingBox missing").toBeTruthy();

    // Move pointer to neutral outside corner first and take clean baseline screenshot.
    const [outsideX, outsideY] = worldToCss(box!, 5.5, -2.2);
    await page.mouse.move(outsideX, outsideY);
    await waitForAnimationFrames(page, 4);
    const baselinePng = await canvas.screenshot({ type: "png" });

    // 1. Verify weather heatmap + isoline + marker + wind map painted visible pixels.
    const mapAStats = analyzePngWorldRegion(baselinePng, -1.8, 0, 10.4, 7.6);
    const mapBStats = analyzePngWorldRegion(baselinePng, 5.5, 1.8, 3.6, 3.8);
    expect(mapAStats.nonDarkPixels, "Expected Map A weather/marker/flyline rendering").toBeGreaterThan(800);
    expect(mapBStats.nonDarkPixels, "Expected Map B point-UV wind field rendering").toBeGreaterThan(200);

    // 2. Verify Map B point-UV wind field particles actively animate between frames!
    await page.waitForTimeout(550);
    await waitForAnimationFrames(page, 4);
    const windLaterPng = await canvas.screenshot({ type: "png" });
    const windAnimDiff = diffPngWorldRegion(baselinePng, windLaterPng, 5.5, 1.8, 3.6, 3.8);
    expect(windAnimDiff, "Expected Map B wind field particles to animate over time").toBeGreaterThan(40);

    // 3. Hover marker at Map A exact center (`lon=104.3, lat=37.935`) -> tooltip card MUST paint near marker!
    // Compare against an immediately prior snapshot in the marker overlay sub-region so gentle
    // `weatherSamples` breathing (`±3%`) never confounds tooltip/popup diffs.
    const [mapCenterX, mapCenterY] = worldToCss(box!, -1.8, 0);
    const beforeMarkerPng = await canvas.screenshot({ type: "png" });
    await page.mouse.move(mapCenterX, mapCenterY);
    await waitForAnimationFrames(page, 5);
    const hoverMarkerPng = await canvas.screenshot({ type: "png" });
    const markerHoverDiff = diffPngWorldRegion(beforeMarkerPng, hoverMarkerPng, -1.8, -0.6, 4.2, 2.8);
    expect(
      markerHoverDiff,
      `Expected hovering marker to paint MapMarker::tooltip card; diff=${markerHoverDiff}`,
    ).toBeGreaterThan(200);

    // 4. Click marker, then move pointer away -> MapMarker::popup_content MUST stay painted above marker!
    // Focus assertions on the anchored popup card rect `(-1.8, -0.85, 2.2, 1.1)` strictly above the
    // pulsing marker pin so selected-marker pulse rings don't confound card stability checks.
    await page.mouse.click(mapCenterX, mapCenterY);
    await page.mouse.move(outsideX, outsideY);
    await waitForAnimationFrames(page, 5);
    const popupOpenPng = await canvas.screenshot({ type: "png" });
    const popupOpenDiff = diffPngWorldRegion(beforeMarkerPng, popupOpenPng, -1.8, -0.85, 2.2, 1.1);
    expect(
      popupOpenDiff,
      `Expected clicked marker popup_content card to persist after pointer leaves; diff=${popupOpenDiff}`,
    ).toBeGreaterThan(2000);

    // 5. Click unrelated widget OUTSIDE Map A rect -> popup card MUST remain painted & stable!
    await page.mouse.click(outsideX, outsideY);
    await waitForAnimationFrames(page, 5);
    const afterOutsideClickPng = await canvas.screenshot({ type: "png" });
    const popupStillOpenDiff = diffPngWorldRegion(beforeMarkerPng, afterOutsideClickPng, -1.8, -0.85, 2.2, 1.1);
    const popupMutationOnOutsideClick = diffPngWorldRegion(
      popupOpenPng,
      afterOutsideClickPng,
      -1.8,
      -0.85,
      2.2,
      1.1,
    );
    expect(
      popupStillOpenDiff,
      `Clicking outside Map A rect must NOT dismiss selected marker popup; diff=${popupStillOpenDiff}`,
    ).toBeGreaterThan(2000);
    expect(
      popupMutationOnOutsideClick,
      `Popup card box unexpectedly mutated on outside-rect click; diff=${popupMutationOnOutsideClick} vs popupOpenDiff=${popupOpenDiff}`,
    ).toBeLessThan(Math.floor(popupOpenDiff * 0.25));

    // 6. Click empty area INSIDE Map A rect (bottom-right quadrant of Map A) -> popup card MUST dismiss!
    const [emptyMapX, emptyMapY] = worldToCss(box!, 1.8, 2.4);
    await page.mouse.click(emptyMapX, emptyMapY);
    await page.mouse.move(outsideX, outsideY);
    await waitForAnimationFrames(page, 5);
    const afterInsideDismissPng = await canvas.screenshot({ type: "png" });
    const popupRemovedDiff = diffPngWorldRegion(
      afterOutsideClickPng,
      afterInsideDismissPng,
      -1.8,
      -0.85,
      2.2,
      1.1,
    );
    const residualAfterDismiss = diffPngWorldRegion(
      beforeMarkerPng,
      afterInsideDismissPng,
      -1.8,
      -0.85,
      2.2,
      1.1,
    );
    expect(
      popupRemovedDiff,
      `Clicking empty area inside Map A must visibly remove the open marker popup; diff=${popupRemovedDiff}`,
    ).toBeGreaterThan(2000);
    expect(
      residualAfterDismiss,
      `Popup card box should return near baseline after dismissal; residual=${residualAfterDismiss} vs popupOpenDiff=${popupOpenDiff}`,
    ).toBeLessThan(Math.floor(popupOpenDiff * 0.35));

    // 7. Hover flyline midpoint `(89.0, 37.935)` computed from `Camera2d::fit_bounds(GeoBounds::CHINA, mapRect, 18.0)`.
    const fit = boardFitRect(box!);
    const mapRectW = (10.4 / 16) * fit.width;
    const mapRectH = (7.6 / 9) * fit.height;
    const mercY = (lat: number) => {
      const r = (lat * Math.PI) / 180;
      return (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2;
    };
    const chinaDx = (135.1 - 73.5) / 360;
    const chinaDy = Math.abs(mercY(18.1) - mercY(53.6));
    const pad = Math.max(8, Math.min(18, Math.min(mapRectW, mapRectH) * 0.12));
    const fitZoom = Math.min(
      Math.log2((mapRectW - pad * 2) / (chinaDx * 256)),
      Math.log2((mapRectH - pad * 2) / (chinaDy * 256)),
    );
    const worldPx = 256 * Math.pow(2, fitZoom);
    const flylineMidX = mapCenterX + ((89.0 - 104.3) / 360) * worldPx;
    const beforeFlylinePng = await canvas.screenshot({ type: "png" });
    await page.mouse.move(flylineMidX, mapCenterY);
    await waitForAnimationFrames(page, 5);
    const hoverFlylinePng = await canvas.screenshot({ type: "png" });
    const flylineHoverDiff = diffPngWorldRegion(beforeFlylinePng, hoverFlylinePng, -4.2, -0.6, 4.4, 2.8);
    expect(
      flylineHoverDiff,
      `Expected hovering flyline midpoint to paint MapFlyline::tooltip card; diff=${flylineHoverDiff}`,
    ).toBeGreaterThan(200);
  });
});
