import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { PNG } from "pngjs";

const execFileAsync = promisify(execFile);
const PLAYER_RELEASE_BIN = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "engine-rs",
  "target",
  "release",
  "digitaltwin-player",
);
import * as flatbuffers from "flatbuffers";
import {
  cleanupProjects,
  createProjectViaApi,
  getProjectViaApi,
  getRuntimeEnv,
} from "../support/oracles";
import {
  FLATBUFFERS_CONTENT_TYPE,
  encodeDtpjFb,
  type DtpjBoardEncodeInput,
} from "../support/flatbuffersWire";
import * as pj from "../support/generated/published-project/published_project.js";

/**
 * Verifies the publish-only realtime pipeline end-to-end in a real browser:
 * 1. Public DTPJ strips plaintext guest passwords and dataSource secrets while exposing discovery headers.
 * 2. `/publish/realtime.js` is served with `application/javascript` (not fallback HTML).
 * 3. Password gate rejects wrong passwords and validates correct ones server-side via
 *    `POST /api/public/projects/{slug}/guest-auth` (returning a `dtgt1.*` token).
 * 4. `/publish/{slug}` opens a binary `dtdf.v2` WebSocket (after WT fallback if UDP/self-signed cert
 *    is unavailable), receives `DTRT v2` control frames (Welcome / SymbolDictionary), and receives
 *    a live binary frame when a webhook event is pushed to `/api/webhooks/{projectId}/{channel}`.
 * 5. Unauthenticated `POST /api/realtime/ingest/{projectId}` is rejected with 401.
 * 6. `/editor/{id}` stays isolated and opens zero `/realtime/ws` WebSockets.
 */
const DATA_FEED_KIND_REALTIME_SUBSCRIBE = 14;
const DATA_FEED_KIND_TWIN_TELEMETRY = 19;

function fnv1a64(input: string): bigint {
  let hash = 0xcbf29ce484222325n;
  const bytes = Buffer.from(input, "utf8");
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= BigInt(bytes[i]!);
    hash = (hash * 0x0100000001b3n) & 0xffffffffffffffffn;
  }
  return hash;
}

function internNodeHash64(slotId: string, nodeId: string): bigint {
  return slotId ? fnv1a64(`${slotId}::${nodeId}`) : fnv1a64(nodeId);
}

/**
 * Encodes a valid `DTDF` v2 `TwinTelemetryFrame` FlatBuffer envelope matching
 * `engine-rs/crates/protocol/schema/data_feed.fbs` for live 3D QUIC datagram E2E tests.
 */
function encodeTwinTelemetryDtdf(opts: {
  sourceId: string;
  sequence: bigint;
  timestampMs: bigint;
  dictGeneration: bigint;
  poses: Array<{
    nodeHash: bigint;
    patchMask: number;
    stateHashLow32?: number;
    position: [number, number, number];
    rotationDeg?: [number, number, number];
    scale?: [number, number, number];
    opacity?: number;
  }>;
}): Uint8Array {
  const b = new flatbuffers.Builder(256);
  const srcOff = b.createString(opts.sourceId);

  b.startVector(56, opts.poses.length, 8);
  for (let i = opts.poses.length - 1; i >= 0; i -= 1) {
    const p = opts.poses[i]!;
    const rot = p.rotationDeg ?? [0, 0, 0];
    const scl = p.scale ?? [1, 1, 1];
    b.prep(8, 56);
    b.writeFloat32(p.opacity ?? 1.0);
    b.writeFloat32(scl[2]);
    b.writeFloat32(scl[1]);
    b.writeFloat32(scl[0]);
    b.writeFloat32(rot[2]);
    b.writeFloat32(rot[1]);
    b.writeFloat32(rot[0]);
    b.writeFloat32(p.position[2]);
    b.writeFloat32(p.position[1]);
    b.writeFloat32(p.position[0]);
    b.writeInt32((p.stateHashLow32 ?? 0) | 0);
    b.writeInt32(p.patchMask | 0);
    b.writeInt64(BigInt.asIntN(64, p.nodeHash));
  }
  const posesVec = b.endVector();

  b.startObject(6);
  b.addFieldOffset(0, srcOff, 0);
  b.addFieldInt64(1, opts.sequence, 0n);
  b.addFieldInt64(2, opts.timestampMs, 0n);
  b.addFieldInt64(3, opts.dictGeneration, 0n);
  b.addFieldOffset(4, posesVec, 0);
  const telOff = b.endObject();

  b.startObject(25);
  b.addFieldInt8(0, DATA_FEED_KIND_TWIN_TELEMETRY, 0);
  b.addFieldOffset(20, telOff, 0);
  const envOff = b.endObject();
  b.finish(envOff, "DTDF");
  return b.asUint8Array();
}

/**
 * Structurally decodes a DTRT v2 frame carrying a DTDF `RealtimeSubscribe` envelope without
 * depending on stale v1 generated bindings in `tests/e2e/support/generated/data-feed/`.
 */
function decodeRealtimeSubscribeFrame(
  raw: Buffer,
): { sourceIds: string[]; params: Array<{ key: string; value: string }> } | null {
  if (raw.byteLength < 16) return null;
  const version = raw[0]! & 0x0f;
  const flags = raw[0]! & 0xf0;
  const lane = raw[1]!;
  if (version !== 2 || (flags & 0x10) !== 0 || lane !== 0) return null;
  const payloadLen = raw.readUInt32LE(4);
  if (payloadLen !== raw.byteLength - 8 || payloadLen < 8) return null;
  const payload = raw.subarray(8);
  if (payload.subarray(4, 8).toString("ascii") !== "DTDF") return null;

  const bb = new flatbuffers.ByteBuffer(new Uint8Array(payload));
  if (!bb.__has_identifier("DTDF")) return null;
  const root = bb.readInt32(bb.position()) + bb.position();

  // DataFeedEnvelope: slot 0 (byte 4) = kind, slot 15 (byte 34) = realtime_subscribe table.
  const kindOff = bb.__offset(root, 4);
  const kind = kindOff ? bb.readUint8(root + kindOff) : 0;
  if (kind !== DATA_FEED_KIND_REALTIME_SUBSCRIBE) return null;
  const subOff = bb.__offset(root, 34);
  if (!subOff) return null;
  const subPos = bb.__indirect(root + subOff);

  // RealtimeSubscribe: slot 1 (byte 6) = source_ids:[string], slot 2 (byte 8) = params:[RealtimeParamPair].
  const sourceIds: string[] = [];
  const sourcesOff = bb.__offset(subPos, 6);
  if (sourcesOff) {
    const vecPos = bb.__vector(subPos + sourcesOff);
    const vecLen = bb.__vector_len(subPos + sourcesOff);
    for (let i = 0; i < vecLen; i += 1) {
      sourceIds.push(String(bb.__string(vecPos + i * 4)));
    }
  }

  const params: Array<{ key: string; value: string }> = [];
  const paramsOff = bb.__offset(subPos, 8);
  if (paramsOff) {
    const vecPos = bb.__vector(subPos + paramsOff);
    const vecLen = bb.__vector_len(subPos + paramsOff);
    for (let i = 0; i < vecLen; i += 1) {
      const pairPos = bb.__indirect(vecPos + i * 4);
      const keyOff = bb.__offset(pairPos, 4);
      const valOff = bb.__offset(pairPos, 6);
      if (keyOff && valOff) {
        params.push({
          key: String(bb.__string(pairPos + keyOff)),
          value: String(bb.__string(pairPos + valOff)),
        });
      }
    }
  }

  return { sourceIds, params };
}

test.describe("Publish-only Realtime Channel", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("publish serves realtime.js, verifies guest password server-side, receives live DTRT frames, and keeps editor isolated", async ({
    page,
    request,
  }) => {
    const env = getRuntimeEnv();
    const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const slug = `e2e-rt-${suffix}`;
    const guestPassword = `e2e-guest-pw-${suffix}`;
    const webhookChannel = "wh_e2e";
    const webhookSecret = `E2E_WEBHOOK_SECRET_${suffix}`;
    const writebackTargetId = "pump-cmd";
    const writebackSecret = `E2E_WB_SECRET_${suffix}`;
    const receivedWritebacks: Array<{
      method: string;
      url: string;
      auth: string;
      body: string;
    }> = [];
    const writebackServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        receivedWritebacks.push({
          method: req.method ?? "",
          url: req.url ?? "",
          auth: typeof req.headers.authorization === "string" ? req.headers.authorization : "",
          body: Buffer.concat(chunks).toString("utf8"),
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ accepted: true, target: writebackTargetId }));
      });
    });
    await new Promise<void>((resolve) => writebackServer.listen(0, "127.0.0.1", () => resolve()));
    const writebackPort = (writebackServer.address() as AddressInfo).port;
    const writebackUrl = `http://127.0.0.1:${writebackPort}/cmd`;

    try {

    // 1. Create a blank project and fetch its initial draft DTPJ snapshot.
    const created = await createProjectViaApi(request, "e2e-rt", "blank");
    createdIds.push(created.id);

    const detail = await getProjectViaApi(request, created.id);
    if (!detail.dtpjSnapshot) {
      throw new Error("Created project missing draft dtpjSnapshot");
    }

    const bb = new flatbuffers.ByteBuffer(detail.dtpjSnapshot);
    const parsedDraft = pj.PublishedProject.getRootAsPublishedProject(bb);
    const boards: DtpjBoardEncodeInput[] = [];
    for (let i = 0; i < parsedDraft.boardsLength(); i += 1) {
      const board = parsedDraft.boards(i);
      if (!board) continue;
      const snap = board.canvasSnapshotArray();
      const textures: Array<{ key: string; url: string }> = [];
      for (let t = 0; t < board.texturesLength(); t += 1) {
        const tex = board.textures(t);
        if (tex) {
          textures.push({ key: tex.key() ?? "", url: tex.url() ?? "" });
        }
      }
      boards.push({
        id: board.id() ?? `board-${i}`,
        name: board.name() ?? `Board ${i + 1}`,
        canvasSnapshot: snap ? new Uint8Array(snap) : new Uint8Array(),
        textures,
      });
    }
    expect(boards.length).toBeGreaterThan(0);

    // 2. Publish with guest password + webhook secret + realtime sync mode.
    const publishDtpj = encodeDtpjFb({
      name: created.name,
      projectId: created.id,
      draftRevision: detail.meta.draftRevision,
      boards,
      runtime: boards.map((_, idx) =>
        idx === 0
          ? {
              view: "board",
              cuboids: [],
              dataSources: [
                {
                  id: webhookChannel,
                  name: "E2E Webhook",
                  type: "webhook",
                  config: {
                    channel: webhookChannel,
                    secret: webhookSecret,
                  },
                },
              ],
              writebackEndpoints: [
                {
                  id: writebackTargetId,
                  url: writebackUrl,
                  method: "POST",
                  auth: { type: "bearer", token: writebackSecret },
                  allowedKeys: ["setpoint"],
                },
              ],
            }
          : { view: "board", cuboids: [] },
      ),
      deployment: {
        customSlug: slug,
        syncMode: "realtime",
        guestPasswordRequired: true,
        guestPassword,
      },
    });

    const publishRes = await request.post(
      `${env.baseUrl}/api/projects/${encodeURIComponent(created.id)}/publish`,
      {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
          "x-expected-published-hash": "none",
        },
        data: Buffer.from(publishDtpj),
      },
    );
    expect(publishRes.status(), "POST /api/projects/{id}/publish failed").toBe(200);

    // 3. Public DTPJ exposes realtime discovery headers and strips both secrets.
    const publicRes = await request.get(
      `${env.baseUrl}/api/public/projects/${encodeURIComponent(slug)}`,
      { headers: { Accept: FLATBUFFERS_CONTENT_TYPE } },
    );
    expect(publicRes.status()).toBe(200);
    const wsDiscovery = publicRes.headers()["x-dt-realtime-ws"] ?? "";
    expect(wsDiscovery).toContain(`/api/public/projects/${slug}/realtime/ws`);
    const publicBuf = await publicRes.body();
    const publicLatin1 = publicBuf.toString("latin1");
    expect(publicLatin1).not.toContain(guestPassword);
    expect(publicLatin1).not.toContain(webhookSecret);
    expect(publicLatin1).not.toContain(writebackSecret);
    expect(publicLatin1).not.toContain(writebackUrl);

    // 4. `/publish/realtime.js` is served as JavaScript, never fallback HTML.
    const rtJsRes = await request.get(`${env.baseUrl}/publish/realtime.js`);
    expect(rtJsRes.status()).toBe(200);
    expect(rtJsRes.headers()["content-type"] ?? "").toContain("javascript");

    // 5. Unauthenticated binary ingest must fail closed with 401.
    const unauthIngestRes = await request.post(
      `${env.baseUrl}/api/realtime/ingest/${encodeURIComponent(created.id)}`,
      { data: Buffer.from([1, 2, 3, 4]) },
    );
    expect(unauthIngestRes.status()).toBe(401);

    // 6. Unknown slug returns 404 on guest-auth.
    const missingAuth = await request.post(
      `${env.baseUrl}/api/public/projects/nonexistent-${suffix}/guest-auth`,
      { data: { password: "x" } },
    );
    expect(missingAuth.status()).toBe(404);

    // 7a. First pass: spy (non-destructively) on native WebTransport to confirm real HTTP/3 QUIC
    // negotiation vs automatic WS fallback, test the server-side password gate, and receive frames.
    await page.addInitScript(() => {
      const events: Array<Record<string, unknown>> = [];
      (window as unknown as { __dtRtEvents: Array<Record<string, unknown>> }).__dtRtEvents = events;
      const OrigWT = (window as unknown as { WebTransport?: new (url: string, opts?: unknown) => unknown }).WebTransport;
      if (!OrigWT) {
        events.push({ kind: "wt-missing" });
        return;
      }
      class SpyWT {
        private inner: {
          ready: Promise<void>;
          closed: Promise<unknown>;
          protocol?: string;
          datagrams: unknown;
          incomingBidirectionalStreams: unknown;
          incomingUnidirectionalStreams: unknown;
          createUnidirectionalStream: (opts?: unknown) => Promise<unknown>;
          createBidirectionalStream: (opts?: unknown) => Promise<{
            readable: ReadableStream<Uint8Array>;
            writable: WritableStream<Uint8Array>;
          }>;
          close: (info?: unknown) => void;
        };
        constructor(url: string, opts?: unknown) {
          events.push({ kind: "wt-ctor", url });
          this.inner = new OrigWT!(url, opts) as typeof this.inner;
          this.inner.ready.then(
            () => events.push({ kind: "wt-ready", url }),
            (e) => events.push({ kind: "wt-ready-err", err: String(e) }),
          );
          this.inner.closed.then(
            () => events.push({ kind: "wt-closed" }),
            (e) => events.push({ kind: "wt-closed-err", err: String(e) }),
          );
        }
        get ready() { return this.inner.ready; }
        get closed() { return this.inner.closed; }
        get protocol() { return this.inner.protocol; }
        get datagrams() { return this.inner.datagrams; }
        get incomingBidirectionalStreams() { return this.inner.incomingBidirectionalStreams; }
        get incomingUnidirectionalStreams() { return this.inner.incomingUnidirectionalStreams; }
        createUnidirectionalStream(opts?: unknown) {
          return this.inner.createUnidirectionalStream(opts);
        }
        async createBidirectionalStream(opts?: unknown) {
          const bi = await this.inner.createBidirectionalStream(opts);
          events.push({ kind: "wt-bi-opened" });
          // Use a real TransformStream so `readable` remains a genuine `ReadableStream`
          // compatible with `web-transport-wasm`'s `new ReadableStreamDefaultReader(stream)`.
          let pending = new Uint8Array(0);
          const tap = new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
              if (chunk && chunk.byteLength > 0) {
                const merged = new Uint8Array(pending.byteLength + chunk.byteLength);
                merged.set(pending, 0);
                merged.set(chunk, pending.byteLength);
                let offset = 0;
                while (merged.byteLength - offset >= 8) {
                  const version = merged[offset]! & 0x0f;
                  const lane = merged[offset + 1]!;
                  const payloadLen =
                    (merged[offset + 4]! |
                      (merged[offset + 5]! << 8) |
                      (merged[offset + 6]! << 16) |
                      (merged[offset + 7]! << 24)) >>>
                    0;
                  const total = 8 + payloadLen;
                  if (merged.byteLength - offset < total) break;
                  events.push({
                    kind: "wt-stream-rx",
                    version,
                    lane,
                    byteLen: total,
                  });
                  offset += total;
                }
                pending = offset > 0 ? merged.slice(offset) : merged;
              }
              controller.enqueue(chunk);
            },
          });
          return {
            writable: bi.writable,
            readable: bi.readable.pipeThrough(tap),
          };
        }
        close(info?: unknown) { this.inner.close(info); }
      }
      (window as unknown as { WebTransport: unknown }).WebTransport = SpyWT;
    });

    const receivedFrames: Array<{ url: string; version: number; lane: number; byteLen: number }> =
      [];
    const openedWsUrls: string[] = [];
    page.on("websocket", (ws) => {
      const url = ws.url();
      openedWsUrls.push(url);
      if (url.includes("/realtime/ws")) {
        ws.on("framereceived", (frame) => {
          const payload = frame.payload;
          if (Buffer.isBuffer(payload) && payload.byteLength >= 8) {
            receivedFrames.push({
              url,
              version: payload[0]! & 0x0f,
              lane: payload[1]!,
              byteLen: payload.byteLength,
            });
          }
        });
      }
    });

    const consoleLogs: string[] = [];
    const reqUrls: string[] = [];
    page.on("request", (req) => {
      const u = req.url();
      if (u.includes("realtime") || u.includes("/api/public/")) {
        reqUrls.push(`${req.method()} ${u}`);
      }
    });
    page.on("console", (msg) => {
      if (msg.type() === "error" || msg.type() === "warning") {
        consoleLogs.push(`[console.${msg.type()}] ${msg.text()}`);
      }
    });
    page.on("pageerror", (err) => {
      consoleLogs.push(`[pageerror] ${err.message}`);
    });
    await page.goto(`${env.baseUrl}/publish/${encodeURIComponent(slug)}`, {
      waitUntil: "domcontentloaded",
    });

    const passwordGate = page.locator(".password-gate");
    const passwordInput = page.locator(".password-input");
    const passwordSubmit = page.locator(".password-gate .password-card button[type='submit']");
    const passwordError = page.locator(".password-error");
    await expect(
      passwordGate,
      `Password gate stayed hidden. Logs:\n${consoleLogs.join("\n")}`,
    ).toBeVisible({ timeout: 20_000 }).catch(async (err) => {
      throw new Error(`${String(err)}\nBrowser logs:\n${consoleLogs.join("\n")}`);
    });

    // Wrong password rejected by server-side guest-auth.
    await passwordInput.fill("wrong-password-123");
    const wrongAuthRespPromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/public/projects/${slug}/guest-auth`) &&
        res.request().method() === "POST",
    );
    if ((await passwordSubmit.count()) > 0) {
      await passwordSubmit.click();
    } else {
      await passwordInput.press("Enter");
    }
    const wrongAuthResp = await wrongAuthRespPromise;
    expect(wrongAuthResp.status()).toBe(401);
    await expect(passwordError).toBeVisible();
    await expect(passwordGate).toBeVisible();

    // Correct password returns dtgt1.* token and unlocks viewer.
    await passwordInput.fill(guestPassword);
    const okAuthRespPromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/public/projects/${slug}/guest-auth`) &&
        res.request().method() === "POST",
    );
    if ((await passwordSubmit.count()) > 0) {
      await passwordSubmit.click();
    } else {
      await passwordInput.press("Enter");
    }
    const okAuthResp = await okAuthRespPromise;
    expect(okAuthResp.status()).toBe(200);
    const authJson = (await okAuthResp.json()) as { ok?: boolean; token?: string };
    expect(authJson.ok).toBe(true);
    expect(typeof authJson.token).toBe("string");
    expect(authJson.token?.startsWith("dtgt1.")).toBe(true);
    const initialToken = authJson.token ?? "";
    await expect(passwordGate).toBeHidden();

    // Wait for either real WebTransport DTRT v2 stream OR automatic WS fallback DTRT v2 frame.
    const getWtEvents = async (): Promise<Array<Record<string, unknown>>> =>
      page.evaluate(
        () => (window as unknown as { __dtRtEvents?: Array<Record<string, unknown>> }).__dtRtEvents ?? [],
      );

    await expect
      .poll(
        async () => {
          const wtEvents = await getWtEvents();
          const hasWtCtrl = wtEvents.some(
            (e) => e.kind === "wt-stream-rx" && e.version === 2 && e.lane === 0,
          );
          const hasWsCtrl =
            openedWsUrls.some((u) => u.includes(`/api/public/projects/${slug}/realtime/ws`)) &&
            receivedFrames.some((f) => f.version === 2 && f.lane === 0);
          return hasWtCtrl || hasWsCtrl;
        },
        { timeout: 15_000, message: "Expected DTRT v2 control frame over WebTransport or WS" },
      )
      .toBe(true)
      .catch(async (err) => {
        const wtEvents = await getWtEvents();
        throw new Error(
          `${String(err)}\nwtEvents=${JSON.stringify(wtEvents)}\nopenedWsUrls=${JSON.stringify(openedWsUrls)}\nreceivedFrames=${JSON.stringify(receivedFrames)}\nconsoleLogs:\n${consoleLogs.join("\n")}`,
        );
      });

    // Give the client a moment to finish sending RealtimeSubscribe for `wh_e2e`.
    await page.waitForTimeout(500);
    const wtBeforeWebhook = (await getWtEvents()).filter((e) => e.kind === "wt-stream-rx").length;
    const wsBeforeWebhook = receivedFrames.length;

    // Push webhook events without secret and with a wrong secret (both must fail closed with 401
    // and emit zero DTRT v2 TableData frames), then push with the configured X-Webhook-Secret.
    const whUnauthRes = await request.post(
      `${env.baseUrl}/api/webhooks/${encodeURIComponent(created.id)}/${webhookChannel}`,
      {
        headers: { "Content-Type": "application/json" },
        data: [{ sensor: "unauth_probe", value: -999 }],
      },
    );
    expect(whUnauthRes.status()).toBe(401);

    const whWrongSecretRes = await request.post(
      `${env.baseUrl}/api/webhooks/${encodeURIComponent(created.id)}/${webhookChannel}`,
      {
        headers: {
          "Content-Type": "application/json",
          "X-Webhook-Secret": "wrong-webhook-secret",
        },
        data: [{ sensor: "wrong_secret_probe", value: -998 }],
      },
    );
    expect(whWrongSecretRes.status()).toBe(401);

    await page.waitForTimeout(250);
    const wtAfterRejected = (await getWtEvents()).filter((e) => e.kind === "wt-stream-rx");
    expect(
      wtAfterRejected.slice(wtBeforeWebhook).some((e) => e.version === 2 && e.lane === 1),
      "Rejected webhook POSTs must not fan out WebTransport TableData frames",
    ).toBe(false);
    expect(
      receivedFrames.slice(wsBeforeWebhook).some((f) => f.version === 2 && f.lane === 1),
      "Rejected webhook POSTs must not fan out WebSocket TableData frames",
    ).toBe(false);

    const whRes = await request.post(
      `${env.baseUrl}/api/webhooks/${encodeURIComponent(created.id)}/${webhookChannel}`,
      {
        headers: {
          "Content-Type": "application/json",
          "X-Webhook-Secret": webhookSecret,
        },
        data: [{ sensor: "temp", value: 88.5 }],
      },
    );
    expect(whRes.status()).toBe(200);

    await expect
      .poll(
        async () => {
          const wtRx = (await getWtEvents()).filter((e) => e.kind === "wt-stream-rx");
          const wtGotTable = wtRx.slice(wtBeforeWebhook).some((e) => e.version === 2 && e.lane === 1);
          const wsGotTable = receivedFrames
            .slice(wsBeforeWebhook)
            .some((f) => f.version === 2 && f.lane === 1);
          return wtGotTable || wsGotTable;
        },
        { timeout: 15_000, message: "Expected DTRT v2 TableData frame after webhook ingest" },
      )
      .toBe(true);

    const wtSnapshot = await getWtEvents();
    const rtStatus = await page.evaluate(() => ({
      engine: document.documentElement.dataset.realtimeEngine ?? "",
      state: document.documentElement.dataset.realtimeState ?? "",
      transport: document.documentElement.dataset.realtimeTransport ?? "",
    }));
    console.log(
      `[publish_realtime] engine=${rtStatus.engine} state=${rtStatus.state} transport=${rtStatus.transport} wtEvents=${wtSnapshot.length} wsFrames=${receivedFrames.length}`,
    );
    expect(rtStatus.engine, "Expected Rust WASM publish-realtime transport to be active").toBe(
      "wasm",
    );
    expect(rtStatus.state).toBe("connected");

    // 7a-2. Exercise allowlisted writeback and rejected writeback over the live WASM realtime transport.
    const wbAcks = await page.evaluate(async (targetId) => {
      const api = (
        window as unknown as {
          __dtPublishPlayer?: {
            sendControlAction: (
              action: string,
              sourceId?: string,
              targetId?: string,
              payloadJson?: string,
            ) => string;
          };
        }
      ).__dtPublishPlayer;
      if (!api) throw new Error("__dtPublishPlayer missing");

      const waitAck = (reqId: string) =>
        new Promise<{ requestId: string; ok: boolean; message: string; payloadJson: string }>(
          (resolve, reject) => {
            const timer = window.setTimeout(
              () => reject(new Error(`Timed out waiting for ControlActionAck ${reqId}`)),
              10_000,
            );
            const handler = (ev: Event) => {
              const detail = (ev as CustomEvent).detail as {
                requestId?: string;
                ok?: boolean;
                message?: string;
                payloadJson?: string;
              };
              if (detail?.requestId === reqId) {
                window.clearTimeout(timer);
                window.removeEventListener("dt:realtime-control-ack", handler);
                resolve({
                  requestId: detail.requestId ?? "",
                  ok: Boolean(detail.ok),
                  message: detail.message ?? "",
                  payloadJson: detail.payloadJson ?? "",
                });
              }
            };
            window.addEventListener("dt:realtime-control-ack", handler);
          },
        );

      const okReqId = api.sendControlAction(
        "writeback",
        undefined,
        targetId,
        JSON.stringify({ setpoint: 72 }),
      );
      const okAck = await waitAck(okReqId);

      const badReqId = api.sendControlAction(
        "writeback",
        undefined,
        "unlisted-evil",
        JSON.stringify({ url: "http://169.254.169.254/latest/meta-data" }),
      );
      const badAck = await waitAck(badReqId);
      return { okAck, badAck };
    }, writebackTargetId);

    expect(wbAcks.okAck.ok, `Allowlisted writeback failed: ${wbAcks.okAck.message}`).toBe(true);
    expect(receivedWritebacks.length).toBeGreaterThanOrEqual(1);
    const lastWb = receivedWritebacks[receivedWritebacks.length - 1]!;
    expect(lastWb.method).toBe("POST");
    expect(lastWb.url).toBe("/cmd");
    expect(lastWb.auth).toBe(`Bearer ${writebackSecret}`);
    expect(JSON.parse(lastWb.body)).toEqual({ setpoint: 72 });
    expect(wbAcks.badAck.ok).toBe(false);
    expect(wbAcks.badAck.message.toLowerCase()).toContain("not allowlisted");

    // 7b. Also force WS fallback explicitly by stripping `x-dt-realtime-wt` on a fresh load.
    // sessionStorage already holds the dtgt1.* guest token, so password gate should not re-prompt.
    const wsFallbackFrames: Array<{ version: number; lane: number; hasDtdfId: boolean; flags: number }> = [];
    const wsFallbackSentFrames: Buffer[] = [];
    const wsFallbackUrls: string[] = [];
    page.on("websocket", (ws) => {
      const url = ws.url();
      if (url.includes(`/api/public/projects/${slug}/realtime/ws`)) {
        wsFallbackUrls.push(url);
        ws.on("framereceived", (frame) => {
          const payload = frame.payload;
          if (Buffer.isBuffer(payload) && payload.byteLength >= 8) {
            const flags = payload[0]! & 0xf0;
            const isLz4 = (flags & 0x10) !== 0;
            const hasDtdfId =
              !isLz4 &&
              payload.byteLength >= 16 &&
              payload.subarray(12, 16).toString("ascii") === "DTDF";
            wsFallbackFrames.push({ version: payload[0]! & 0x0f, lane: payload[1]!, hasDtdfId, flags });
          }
        });
        ws.on("framesent", (frame) => {
          const payload = frame.payload;
          if (Buffer.isBuffer(payload) && payload.byteLength >= 8) {
            wsFallbackSentFrames.push(Buffer.from(payload));
          }
        });
      }
    });
    await page.route(`**/api/public/projects/${slug}`, async (route) => {
      const response = await route.fetch();
      const headers = { ...response.headers() };
      delete headers["x-dt-realtime-wt"];
      delete headers["x-dt-wt-cert-sha256"];
      await route.fulfill({ response, headers });
    });
    await page.goto(`${env.baseUrl}/publish/${encodeURIComponent(slug)}`, {
      waitUntil: "domcontentloaded",
    });
    await expect
      .poll(
        () =>
          wsFallbackUrls.length > 0 &&
          wsFallbackFrames.some((f) => f.version === 2 && f.lane === 0 && f.hasDtdfId),
        { timeout: 15_000, message: "Expected dtdf.v2 WS fallback frame when WT header stripped" },
      )
      .toBe(true);
    const wsRtStatus = await page.evaluate(() => ({
      engine: document.documentElement.dataset.realtimeEngine ?? "",
      state: document.documentElement.dataset.realtimeState ?? "",
      transport: document.documentElement.dataset.realtimeTransport ?? "",
    }));
    expect(wsRtStatus.engine).toBe("wasm");
    expect(wsRtStatus.transport).toBe("websocket");
    await page.waitForTimeout(500);
    const fbBeforeWh = wsFallbackFrames.length;
    const whRes2 = await request.post(
      `${env.baseUrl}/api/webhooks/${encodeURIComponent(created.id)}/${webhookChannel}`,
      {
        headers: {
          "Content-Type": "application/json",
          "X-Webhook-Secret": webhookSecret,
        },
        data: [{ sensor: "temp", value: 91.2 }],
      },
    );
    expect(whRes2.status()).toBe(200);
    await expect
      .poll(
        () => wsFallbackFrames.slice(fbBeforeWh).some((f) => f.version === 2 && f.lane === 1),
        { timeout: 15_000, message: "Expected DTRT v2 TableData frame over WS fallback" },
      )
      .toBe(true);

    // 7b-2. Trigger both `dt:update-param` and direct `__dtPublishPlayer.setParam` and structurally
    // decode the outgoing DTRT v2 Control RealtimeSubscribe FlatBuffer frames sent by Rust WASM.
    const sentBeforeParam = wsFallbackSentFrames.length;
    await page.evaluate(() => {
      window.dispatchEvent(
        new CustomEvent("dt:update-param", { detail: { key: "region", value: "east" } }),
      );
    });
    await expect
      .poll(
        () =>
          wsFallbackSentFrames
            .slice(sentBeforeParam)
            .map(decodeRealtimeSubscribeFrame)
            .some(
              (sub) =>
                sub !== null &&
                sub.sourceIds.includes(webhookChannel) &&
                sub.params.some((p) => p.key === "region" && p.value === "east"),
            ),
        { timeout: 15_000, message: "Expected RealtimeSubscribe frame with region=east after param update" },
      )
      .toBe(true);
    const sentBeforeDirectParam = wsFallbackSentFrames.length;
    await page.evaluate(() => {
      (
        window as unknown as {
          __dtPublishPlayer?: { setParam: (k: string, v: string) => void };
        }
      ).__dtPublishPlayer?.setParam("region", "west");
    });
    await expect
      .poll(
        () =>
          wsFallbackSentFrames
            .slice(sentBeforeDirectParam)
            .map(decodeRealtimeSubscribeFrame)
            .some(
              (sub) =>
                sub !== null &&
                sub.sourceIds.includes(webhookChannel) &&
                sub.params.some((p) => p.key === "region" && p.value === "west"),
            ),
        { timeout: 15_000, message: "Expected RealtimeSubscribe frame with region=west after setParam" },
      )
      .toBe(true);

    // 7c. Re-publish with a new OEM title and verify PublicationSyncNotice hot-reloads the live page.
    const updatedTitle = `HotReloaded-${suffix}`;
    const pubDetailRes = await request.get(
      `${env.baseUrl}/api/public/projects/${encodeURIComponent(slug)}`,
      { headers: { Accept: FLATBUFFERS_CONTENT_TYPE } },
    );
    const prevPubHash = (pubDetailRes.headers()["etag"] ?? "").replace(/"/g, "");
    const republishDtpj = encodeDtpjFb({
      name: created.name,
      projectId: created.id,
      draftRevision: detail.meta.draftRevision,
      boards,
      runtime: boards.map((_, idx) =>
        idx === 0
          ? {
              view: "board",
              cuboids: [],
              dataSources: [
                {
                  id: webhookChannel,
                  name: "E2E Webhook",
                  type: "webhook",
                  config: {
                    channel: webhookChannel,
                    secret: webhookSecret,
                  },
                },
              ],
              writebackEndpoints: [
                {
                  id: writebackTargetId,
                  url: writebackUrl,
                  method: "POST",
                  auth: { type: "bearer", token: writebackSecret },
                  allowedKeys: ["setpoint"],
                },
              ],
            }
          : { view: "board", cuboids: [] },
      ),
      deployment: {
        customSlug: slug,
        syncMode: "realtime",
        oemTitle: updatedTitle,
        guestPasswordRequired: true,
        guestPassword,
      },
    });
    const republishRes = await request.post(
      `${env.baseUrl}/api/projects/${encodeURIComponent(created.id)}/publish`,
      {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
          "x-expected-published-hash": prevPubHash,
        },
        data: Buffer.from(republishDtpj),
      },
    );
    expect(republishRes.status(), "re-publish failed").toBe(200);
    await expect(page).toHaveTitle(updatedTitle, { timeout: 15_000 });

    // 7d. Rotate guest password while the browser still holds the old `dtgt1.*` token in
    // sessionStorage: PublicationSyncNotice triggers reload -> WS rejects stale token with
    // "invalid guest password" -> main.js clears storage and re-prompts the password gate.
    const rotatedPassword = `e2e-guest-rot-${suffix}`;
    const pubDetailAfterHotRes = await request.get(
      `${env.baseUrl}/api/public/projects/${encodeURIComponent(slug)}`,
      { headers: { Accept: FLATBUFFERS_CONTENT_TYPE } },
    );
    const hotPubHash = (pubDetailAfterHotRes.headers()["etag"] ?? "").replace(/"/g, "");
    const rotatedDtpj = encodeDtpjFb({
      name: created.name,
      projectId: created.id,
      draftRevision: detail.meta.draftRevision,
      boards,
      runtime: boards.map((_, idx) =>
        idx === 0
          ? {
              view: "board",
              cuboids: [],
              dataSources: [
                {
                  id: webhookChannel,
                  name: "E2E Webhook",
                  type: "webhook",
                  config: {
                    channel: webhookChannel,
                    secret: webhookSecret,
                  },
                },
              ],
              writebackEndpoints: [
                {
                  id: writebackTargetId,
                  url: writebackUrl,
                  method: "POST",
                  auth: { type: "bearer", token: writebackSecret },
                  allowedKeys: ["setpoint"],
                },
              ],
            }
          : { view: "board", cuboids: [] },
      ),
      deployment: {
        customSlug: slug,
        syncMode: "realtime",
        oemTitle: updatedTitle,
        guestPasswordRequired: true,
        guestPassword: rotatedPassword,
      },
    });
    const rotateRes = await request.post(
      `${env.baseUrl}/api/projects/${encodeURIComponent(created.id)}/publish`,
      {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
          "x-expected-published-hash": hotPubHash,
        },
        data: Buffer.from(rotatedDtpj),
      },
    );
    expect(rotateRes.status(), "password rotation publish failed").toBe(200);

    await expect(passwordGate, "Expected main.js to re-prompt on stale guest token").toBeVisible({
      timeout: 15_000,
    });
    const clearedToken = await page.evaluate(
      (s) => sessionStorage.getItem(`dt:guest-token:project:${s}`),
      slug,
    );
    expect(clearedToken).toBeNull();

    // Old password must now be rejected.
    await passwordInput.fill(guestPassword);
    const stalePwRespPromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/public/projects/${slug}/guest-auth`) &&
        res.request().method() === "POST",
    );
    if ((await passwordSubmit.count()) > 0) {
      await passwordSubmit.click();
    } else {
      await passwordInput.press("Enter");
    }
    expect((await stalePwRespPromise).status()).toBe(401);
    await expect(passwordGate).toBeVisible();

    // Rotated password unlocks viewer with a fresh dtgt1.* token and reconnects DTRT v2 control.
    const framesBeforeRotateAuth = wsFallbackFrames.length;
    await passwordInput.fill(rotatedPassword);
    const rotatedAuthRespPromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/public/projects/${slug}/guest-auth`) &&
        res.request().method() === "POST",
    );
    if ((await passwordSubmit.count()) > 0) {
      await passwordSubmit.click();
    } else {
      await passwordInput.press("Enter");
    }
    const rotatedAuthResp = await rotatedAuthRespPromise;
    expect(rotatedAuthResp.status()).toBe(200);
    const rotatedAuthJson = (await rotatedAuthResp.json()) as { ok?: boolean; token?: string };
    expect(rotatedAuthJson.ok).toBe(true);
    expect(rotatedAuthJson.token?.startsWith("dtgt1.")).toBe(true);
    expect(rotatedAuthJson.token).not.toBe(initialToken);
    await expect(passwordGate).toBeHidden();
    await expect
      .poll(
        () =>
          wsFallbackFrames
            .slice(framesBeforeRotateAuth)
            .some((f) => f.version === 2 && f.lane === 0 && f.hasDtdfId),
        { timeout: 15_000, message: "Expected fresh DTRT v2 control frame after re-auth" },
      )
      .toBe(true);

    // 7e. Verify stale-token re-prompt over live HTTP/3 WebTransport (not just WS fallback),
    // exercising `run_wt_session`'s error-flush path end-to-end in Chromium. Reuses `page` so
    // `sessionStorage` already holds `rotatedAuthJson.token` and `SpyWT` is already installed.
    await page.unroute(`**/api/public/projects/${slug}`);
    await page.goto(`${env.baseUrl}/publish/${encodeURIComponent(slug)}`, {
      waitUntil: "domcontentloaded",
    });
    await expect(passwordGate).toBeHidden();
    await expect
      .poll(
        async () =>
          (await getWtEvents()).some(
            (e) => e.kind === "wt-stream-rx" && e.version === 2 && e.lane === 0,
          ),
        { timeout: 15_000, message: "Expected live WebTransport DTRT v2 control frame before rotation" },
      )
      .toBe(true);

    const rotatedPasswordWt = `e2e-guest-wt-${suffix}`;
    const pubDetailBeforeWtRes = await request.get(
      `${env.baseUrl}/api/public/projects/${encodeURIComponent(slug)}`,
      { headers: { Accept: FLATBUFFERS_CONTENT_TYPE } },
    );
    const wtPrevHash = (pubDetailBeforeWtRes.headers()["etag"] ?? "").replace(/"/g, "");
    const wtRotatedDtpj = encodeDtpjFb({
      name: created.name,
      projectId: created.id,
      draftRevision: detail.meta.draftRevision,
      boards,
      runtime: boards.map((_, idx) =>
        idx === 0
          ? {
              view: "board",
              cuboids: [],
              dataSources: [
                {
                  id: webhookChannel,
                  name: "E2E Webhook",
                  type: "webhook",
                  config: {
                    channel: webhookChannel,
                    secret: webhookSecret,
                  },
                },
              ],
              writebackEndpoints: [
                {
                  id: writebackTargetId,
                  url: writebackUrl,
                  method: "POST",
                  auth: { type: "bearer", token: writebackSecret },
                  allowedKeys: ["setpoint"],
                },
              ],
            }
          : { view: "board", cuboids: [] },
      ),
      deployment: {
        customSlug: slug,
        syncMode: "realtime",
        oemTitle: updatedTitle,
        guestPasswordRequired: true,
        guestPassword: rotatedPasswordWt,
      },
    });
    const wtRotateRes = await request.post(
      `${env.baseUrl}/api/projects/${encodeURIComponent(created.id)}/publish`,
      {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
          "x-expected-published-hash": wtPrevHash,
        },
        data: Buffer.from(wtRotatedDtpj),
      },
    );
    expect(wtRotateRes.status(), "WT password rotation publish failed").toBe(200);

    await expect(passwordGate, "Expected main.js to re-prompt over live WebTransport on stale token").toBeVisible({
      timeout: 15_000,
    });
    expect(
      await page.evaluate((s) => sessionStorage.getItem(`dt:guest-token:project:${s}`), slug),
    ).toBeNull();

    const wtRxBeforeAuth = (await getWtEvents()).filter((e) => e.kind === "wt-stream-rx").length;
    await passwordInput.fill(rotatedPasswordWt);
    const wtAuthRespPromise = page.waitForResponse(
      (res) =>
        res.url().includes(`/api/public/projects/${slug}/guest-auth`) &&
        res.request().method() === "POST",
    );
    if ((await passwordSubmit.count()) > 0) {
      await passwordSubmit.click();
    } else {
      await passwordInput.press("Enter");
    }
    const wtAuthResp = await wtAuthRespPromise;
    expect(wtAuthResp.status()).toBe(200);
    const wtAuthJson = (await wtAuthResp.json()) as { ok?: boolean; token?: string };
    expect(wtAuthJson.ok).toBe(true);
    expect(wtAuthJson.token?.startsWith("dtgt1.")).toBe(true);
    expect(wtAuthJson.token).not.toBe(rotatedAuthJson.token);
    await expect(passwordGate).toBeHidden();
    await expect
      .poll(
        async () =>
          (await getWtEvents())
            .filter((e) => e.kind === "wt-stream-rx")
            .slice(wtRxBeforeAuth)
            .some((e) => e.version === 2 && e.lane === 0),
        { timeout: 15_000, message: "Expected fresh WebTransport DTRT v2 control frame after re-auth" },
      )
      .toBe(true);

    // 8. Verify `/editor/{id}` opens ZERO `/realtime/ws` WebSockets and ZERO WebTransport sessions
    // using a clean page so unload/reconnect timers from the prior `/publish/` page cannot bleed in.
    const editorPage = await page.context().newPage();
    try {
      await editorPage.addInitScript(() => {
        const events: Array<Record<string, unknown>> = [];
        (window as unknown as { __dtRtEvents: Array<Record<string, unknown>> }).__dtRtEvents = events;
        const OrigWT = (window as unknown as { WebTransport?: new (url: string, opts?: unknown) => unknown }).WebTransport;
        if (!OrigWT) return;
        class EditorSpyWT {
          constructor(url: string, opts?: unknown) {
            events.push({ kind: "wt-ctor", url });
            return new OrigWT!(url, opts) as object;
          }
        }
        (window as unknown as { WebTransport: unknown }).WebTransport = EditorSpyWT;
      });
      const editorWsUrls: string[] = [];
      editorPage.on("websocket", (ws) => editorWsUrls.push(ws.url()));
      await editorPage.goto(`${env.baseUrl}/editor/${encodeURIComponent(created.id)}`, {
        waitUntil: "domcontentloaded",
      });
      await editorPage.waitForTimeout(2000);
      expect(editorWsUrls.filter((u) => u.includes("/realtime/ws"))).toEqual([]);
      const editorWtEvents = await editorPage.evaluate(
        () => (window as unknown as { __dtRtEvents?: Array<Record<string, unknown>> }).__dtRtEvents ?? [],
      );
      expect(editorWtEvents.filter((e) => e.kind === "wt-ctor")).toEqual([]);
    } finally {
      await editorPage.close();
    }
    } finally {
      await new Promise<void>((resolve) => writebackServer.close(() => resolve()));
    }
  });

  test("native digitaltwin-player fetches remote DTPJ by --server + --slug, verifies guest password, and ingests live webhook table", async ({
    request,
  }) => {
    test.skip(
      !fs.existsSync(PLAYER_RELEASE_BIN),
      `Release binary not found at ${PLAYER_RELEASE_BIN}; run make build-player-release`,
    );

    const env = getRuntimeEnv();
    const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const slug = `e2e-player-${suffix}`;
    const guestPassword = `player-pw-${suffix}`;
    const webhookChannel = "wh_player";

    const created = await createProjectViaApi(request, "e2e-player", "blank");
    createdIds.push(created.id);
    const detail = await getProjectViaApi(request, created.id);
    if (!detail.dtpjSnapshot) throw new Error("Created project missing draft dtpjSnapshot");

    const bb = new flatbuffers.ByteBuffer(detail.dtpjSnapshot);
    const parsedDraft = pj.PublishedProject.getRootAsPublishedProject(bb);
    const boards: DtpjBoardEncodeInput[] = [];
    for (let i = 0; i < parsedDraft.boardsLength(); i += 1) {
      const board = parsedDraft.boards(i);
      if (!board) continue;
      const snap = board.canvasSnapshotArray();
      boards.push({
        id: board.id() ?? `board-${i}`,
        name: board.name() ?? `Board ${i + 1}`,
        canvasSnapshot: snap ? new Uint8Array(snap) : new Uint8Array(),
        textures: [],
      });
    }
    expect(boards.length).toBeGreaterThan(0);

    const publishDtpj = encodeDtpjFb({
      name: created.name,
      projectId: created.id,
      draftRevision: detail.meta.draftRevision,
      boards,
      runtime: boards.map((_, idx) =>
        idx === 0
          ? {
              view: "board",
              cuboids: [],
              dataSources: [
                {
                  id: webhookChannel,
                  name: "Player E2E Webhook",
                  type: "webhook",
                  config: { channel: webhookChannel },
                },
              ],
            }
          : { view: "board", cuboids: [] },
      ),
      deployment: {
        customSlug: slug,
        syncMode: "realtime",
        guestPasswordRequired: true,
        guestPassword,
      },
    });

    const pubRes = await request.post(
      `${env.baseUrl}/api/projects/${encodeURIComponent(created.id)}/publish`,
      {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
          "x-expected-published-hash": "none",
        },
        data: Buffer.from(publishDtpj),
      },
    );
    expect(pubRes.status()).toBe(200);

    // 1. Wrong password must fail cleanly during guest-auth exchange (non-zero exit + 401).
    let wrongPwErr = "";
    try {
      await execFileAsync(
        PLAYER_RELEASE_BIN,
        [
          "--server",
          env.baseUrl,
          "--slug",
          slug,
          "--guest-password",
          "wrong-player-password",
          "--headless-ticks",
          "2",
        ],
        { timeout: 15_000 },
      );
    } catch (err) {
      const e = err as { code?: number; stderr?: string };
      expect(e.code).not.toBe(0);
      wrongPwErr = e.stderr ?? "";
    }
    expect(wrongPwErr).toContain("401");

    // 2. Correct password fetches DTPJ, exchanges dtgt1.*, connects realtime, receives live webhook
    //    table, AND hot-reloads live revision 2 via PublicationSyncNotice (hot_reloads=1).
    const initialPubRes = await request.get(
      `${env.baseUrl}/api/public/projects/${encodeURIComponent(slug)}`,
      { headers: { Accept: FLATBUFFERS_CONTENT_TYPE } },
    );
    const initialPubHash = (initialPubRes.headers()["etag"] ?? "").replace(/"/g, "");

    const child = spawn(
      PLAYER_RELEASE_BIN,
      [
        "--server",
        env.baseUrl,
        "--slug",
        slug,
        "--guest-password",
        guestPassword,
        "--room",
        `room-${suffix}`,
        "--headless-ticks",
        "70",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });

    // Push webhook events while the native player is connected and ticking, then re-publish rev 2.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await new Promise((r) => setTimeout(r, 450));
      const whRes = await request.post(
        `${env.baseUrl}/api/webhooks/${encodeURIComponent(created.id)}/${webhookChannel}`,
        {
          headers: { "Content-Type": "application/json" },
          data: [{ device: "pump-01", temp: 62.5 + attempt }],
        },
      );
      expect(whRes.status()).toBe(200);
    }

    const republishDtpj = encodeDtpjFb({
      name: `${created.name}-v2`,
      projectId: created.id,
      draftRevision: detail.meta.draftRevision,
      boards,
      runtime: boards.map((_, idx) =>
        idx === 0
          ? {
              view: "board",
              cuboids: [],
              dataSources: [
                {
                  id: webhookChannel,
                  name: "Player E2E Webhook",
                  type: "webhook",
                  config: { channel: webhookChannel },
                },
              ],
            }
          : { view: "board", cuboids: [] },
      ),
      deployment: {
        customSlug: slug,
        syncMode: "realtime",
        oemTitle: `PlayerHotReload-${suffix}`,
        guestPasswordRequired: true,
        guestPassword,
      },
    });
    const repubRes = await request.post(
      `${env.baseUrl}/api/projects/${encodeURIComponent(created.id)}/publish`,
      {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
          "x-expected-published-hash": initialPubHash,
        },
        data: Buffer.from(republishDtpj),
      },
    );
    expect(repubRes.status()).toBe(200);

    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`digitaltwin-player timed out. stdout=${stdout} stderr=${stderr}`));
      }, 20_000);
      child.once("exit", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });

    expect(exitCode, `digitaltwin-player failed. stdout=${stdout} stderr=${stderr}`).toBe(0);
    expect(stdout).toContain("digitaltwin-player headless complete:");
    expect(stdout).toMatch(/rev='[^']+'/);
    expect(stdout).toContain("tables=1");
    expect(stdout).toContain("hot_reloads=1");
  });

  test("publish WASM applies live 3D TwinTelemetryFrame poses over WebTransport QUIC datagrams", async ({
    page,
    request,
  }) => {
    const env = getRuntimeEnv();
    const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const slug = `e2e-rt3d-${suffix}`;
    const channel = "wh_3d";
    const ingestSecret = `E2E_3D_INGEST_${suffix}`;

    const created = await createProjectViaApi(request, "e2e-rt3d", "blank-3d");
    createdIds.push(created.id);
    const detail = await getProjectViaApi(request, created.id);
    if (!detail.dtpjSnapshot) throw new Error("blank-3d project missing draft dtpjSnapshot");

    const bb = new flatbuffers.ByteBuffer(detail.dtpjSnapshot);
    const parsedDraft = pj.PublishedProject.getRootAsPublishedProject(bb);
    const boards: DtpjBoardEncodeInput[] = [];
    for (let i = 0; i < parsedDraft.boardsLength(); i += 1) {
      const board = parsedDraft.boards(i);
      if (!board) continue;
      const snap = board.canvasSnapshotArray();
      boards.push({
        id: board.id() ?? `board-${i}`,
        name: board.name() ?? `Board ${i + 1}`,
        canvasSnapshot: snap ? new Uint8Array(snap) : new Uint8Array(),
        textures: [],
      });
    }
    expect(boards.length).toBeGreaterThan(0);

    const publishDtpj = encodeDtpjFb({
      name: created.name,
      projectId: created.id,
      draftRevision: detail.meta.draftRevision,
      boards,
      runtime: boards.map((_, idx) =>
        idx === 0
          ? {
              view: "board",
              cuboids: [],
              __dtcdRuntimeStub: true,
              dataSources: [
                {
                  id: channel,
                  name: "3D Telemetry Stream",
                  type: "webhook",
                  config: { channel, secret: ingestSecret },
                },
              ],
            }
          : { view: "board", cuboids: [], __dtcdRuntimeStub: true },
      ),
      deployment: {
        customSlug: slug,
        syncMode: "realtime",
        guestPasswordRequired: false,
      },
    });

    const pubRes = await request.post(
      `${env.baseUrl}/api/projects/${encodeURIComponent(created.id)}/publish`,
      {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
          "x-expected-published-hash": "none",
        },
        data: Buffer.from(publishDtpj),
      },
    );
    expect(pubRes.status()).toBe(200);

    await page.goto(`${env.baseUrl}/publish/${encodeURIComponent(slug)}`, {
      waitUntil: "domcontentloaded",
    });

    // Wait for Rust WASM realtime engine to connect and register the 3D SymbolDictionaryFrame.
    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const ds = document.documentElement.dataset;
            const stats = (
              window as unknown as {
                __dtPublishPlayer?: {
                  getRealtimeStats?: () => {
                    symbolNodes: number;
                    telemetryFramesApplied: number;
                    telemetryPosesApplied: number;
                    telemetryDatagramsRx: number;
                  } | null;
                };
              }
            ).__dtPublishPlayer?.getRealtimeStats?.();
            return {
              engine: ds.realtimeEngine ?? "",
              state: ds.realtimeState ?? "",
              transport: ds.realtimeTransport ?? "",
              symbolNodes: stats?.symbolNodes ?? 0,
            };
          }),
        { timeout: 20_000, message: "Expected WASM realtime connected with 3D SymbolDictionary" },
      )
      .toMatchObject({
        engine: "wasm",
        state: "connected",
        transport: "webtransport",
      });

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const stats = (
              window as unknown as {
                __dtPublishPlayer?: {
                  getRealtimeStats?: () => { symbolNodes: number } | null;
                };
              }
            ).__dtPublishPlayer?.getRealtimeStats?.();
            return stats?.symbolNodes ?? 0;
          }),
        { timeout: 10_000, message: "Expected 3D SymbolDictionary nodes registered in WASM" },
      )
      .toBeGreaterThanOrEqual(1);

    // Give RealtimeSubscribe(wh_3d) a moment to register on the API session, then push two
    // TwinTelemetryFrame poses targeting blank-3d's `whaletwin-main::node-ground-default`.
    await page.waitForTimeout(400);
    const nodeHash = internNodeHash64("whaletwin-main", "node-ground-default");
    for (const seq of [1n, 2n]) {
      const telBytes = encodeTwinTelemetryDtdf({
        sourceId: channel,
        sequence: seq,
        timestampMs: BigInt(Date.now()),
        dictGeneration: 1n,
        poses: [
          {
            nodeHash,
            patchMask: 1, // NODE_PATCH_POSITION
            position: [Number(seq) * 2.5, 0.5, -1.5],
          },
        ],
      });
      const ingestRes = await request.post(
        `${env.baseUrl}/api/realtime/ingest/${encodeURIComponent(created.id)}`,
        {
          headers: {
            "Content-Type": FLATBUFFERS_CONTENT_TYPE,
            "x-dt-ingest-token": ingestSecret,
          },
          data: Buffer.from(telBytes),
        },
      );
      expect(ingestRes.status()).toBe(200);
      await page.waitForTimeout(100);
    }

    await expect
      .poll(
        async () =>
          page.evaluate(() => {
            const stats = (
              window as unknown as {
                __dtPublishPlayer?: {
                  getRealtimeStats?: () => {
                    symbolNodes: number;
                    telemetryFramesApplied: number;
                    telemetryPosesApplied: number;
                    telemetryDatagramsRx: number;
                  } | null;
                };
              }
            ).__dtPublishPlayer?.getRealtimeStats?.();
            return Boolean(
              stats &&
                stats.symbolNodes >= 1 &&
                stats.telemetryDatagramsRx >= 1 &&
                stats.telemetryFramesApplied >= 1 &&
                stats.telemetryPosesApplied >= 1,
            );
          }),
        { timeout: 15_000, message: "Expected WASM to apply live 3D TwinTelemetryFrame QUIC datagrams" },
      )
      .toBe(true);

    const finalStats = await page.evaluate(() =>
      (
        window as unknown as {
          __dtPublishPlayer?: {
            getRealtimeStats?: () => {
              symbolNodes: number;
              telemetryFramesApplied: number;
              telemetryPosesApplied: number;
              telemetryDatagramsRx: number;
            } | null;
          };
        }
      ).__dtPublishPlayer?.getRealtimeStats?.(),
    );
    expect(finalStats).not.toBeNull();
    expect(finalStats!.symbolNodes).toBeGreaterThanOrEqual(1);
    expect(finalStats!.telemetryDatagramsRx).toBeGreaterThanOrEqual(1);
    expect(finalStats!.telemetryFramesApplied).toBeGreaterThanOrEqual(1);
    expect(finalStats!.telemetryPosesApplied).toBeGreaterThanOrEqual(1);
  });

  test("DEF-PUB-RT-03/05: default webhook (ds.id != channel) replays pre-connect POST (cursor==0) and overwrites static sample rows live", async ({
    page,
    request,
  }) => {
    const env = getRuntimeEnv();
    const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const slug = `e2e-wh-default-${suffix}`;
    const dsId = `ds_wh_uuid_${suffix}`;
    const webhookChannel = "default";

    const created = await createProjectViaApi(request, "e2e-wh-default", "blank");
    createdIds.push(created.id);
    const detail = await getProjectViaApi(request, created.id);
    if (!detail.dtpjSnapshot) throw new Error("Created project missing draft dtpjSnapshot");

    const bb = new flatbuffers.ByteBuffer(detail.dtpjSnapshot);
    const parsedDraft = pj.PublishedProject.getRootAsPublishedProject(bb);
    const boards: DtpjBoardEncodeInput[] = [];
    for (let i = 0; i < parsedDraft.boardsLength(); i += 1) {
      const board = parsedDraft.boards(i);
      if (!board) continue;
      const snap = board.canvasSnapshotArray();
      boards.push({
        id: board.id() ?? `board-${i + 1}`,
        name: board.name() ?? `Board ${i + 1}`,
        canvasSnapshot: snap ? new Uint8Array(snap) : new Uint8Array(),
        textures: [],
      });
    }
    expect(boards.length).toBeGreaterThan(0);

    const makeBoardRuntime = () => ({
      view: "board",
      settings: { width: 1920, height: 1080, background: "#0b1220" },
      cuboids: [
        {
          id: "wh-bar-chart",
          name: "Webhook实时柱图",
          category: "chart",
          presetId: "chart-bar",
          center: [0, 0, 0],
          size: [14, 0.05, 7.5],
          color: [0.1, 0.14, 0.22],
          opacity: 1,
          chart: {
            kind: "bar",
            title: "Webhook数据",
            data: {
              chart: { animation: false, playAnimation: false },
              sourceMode: "public",
              publicSourceId: dsId,
              publicTableId: "tbl_wh_static",
              chartFields: { category: "category", values: ["value"] },
              fieldBindings: {
                name: [{ field: "category" }],
                value: [{ field: "value" }],
              },
              rows: [
                { category: "STATIC_SAMPLE_A", value: 10 },
                { category: "STATIC_SAMPLE_B", value: 15 },
              ],
            },
          },
        },
      ],
      dataSources: [
        {
          id: dsId,
          name: "默认Webhook数据源",
          type: "webhook",
          connectorType: "webhook",
          config: {
            channel: webhookChannel,
          },
          tables: [
            {
              id: "tbl_wh_static",
              name: "default",
              columns: ["category", "value"],
              rows: [
                { category: "STATIC_SAMPLE_A", value: 10 },
                { category: "STATIC_SAMPLE_B", value: 15 },
              ],
            },
          ],
        },
      ],
    });

    const publishDtpj = encodeDtpjFb({
      name: created.name,
      projectId: created.id,
      draftRevision: detail.meta.draftRevision,
      boards,
      runtime: boards.map((_, idx) => (idx === 0 ? makeBoardRuntime() : { view: "board", cuboids: [] })),
      deployment: {
        customSlug: slug,
        syncMode: "realtime",
      },
    });
    const pubRes = await request.post(
      `${env.baseUrl}/api/projects/${encodeURIComponent(created.id)}/publish`,
      {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
          "x-expected-published-hash": "none",
        },
        data: Buffer.from(publishDtpj),
      },
    );
    expect(pubRes.status(), "publish default-webhook project failed").toBe(200);

    // 1. Pre-connect POST to `/api/webhooks/{projectId}/default` BEFORE opening `/publish/{slug}`!
    const preConnectRes = await request.post(
      `${env.baseUrl}/api/webhooks/${encodeURIComponent(created.id)}/${webhookChannel}`,
      {
        headers: { "Content-Type": "application/json" },
        data: [
          { category: "PRE_REPLAY_1", value: 920 },
          { category: "PRE_REPLAY_2", value: 840 },
        ],
      },
    );
    expect(preConnectRes.status()).toBe(200);

    // Strip WebTransport header so we can structurally inspect outgoing RealtimeSubscribe & incoming TableData over WS.
    await page.route(`**/api/public/projects/${slug}`, async (route) => {
      const response = await route.fetch();
      const headers = { ...response.headers() };
      delete headers["x-dt-realtime-wt"];
      delete headers["x-dt-wt-cert-sha256"];
      await route.fulfill({ response, headers });
    });

    const wsFrames: Array<{ version: number; lane: number; raw: Buffer }> = [];
    const wsSent: Buffer[] = [];
    page.on("websocket", (ws) => {
      if (!ws.url().includes(`/api/public/projects/${slug}/realtime/ws`)) return;
      ws.on("framereceived", (frame) => {
        const payload = frame.payload;
        if (Buffer.isBuffer(payload) && payload.byteLength >= 8) {
          wsFrames.push({ version: payload[0]! & 0x0f, lane: payload[1]!, raw: Buffer.from(payload) });
        }
      });
      ws.on("framesent", (frame) => {
        const payload = frame.payload;
        if (Buffer.isBuffer(payload) && payload.byteLength >= 8) {
          wsSent.push(Buffer.from(payload));
        }
      });
    });

    await page.goto(`${env.baseUrl}/publish/${encodeURIComponent(slug)}`, {
      waitUntil: "domcontentloaded",
    });

    // 2. Verify browser subscribed using `ds.id` (`ds_wh_uuid_*`, NOT only `channel === "default"`),
    // AND immediately received a lane-1 TableData replay frame (`cursor == 0` initial replay!) BEFORE any post-connect POST.
    await expect
      .poll(
        () =>
          wsSent
            .map(decodeRealtimeSubscribeFrame)
            .some((sub) => sub !== null && sub.sourceIds.includes(dsId)),
        { timeout: 15_000, message: `Expected RealtimeSubscribe containing ds.id=${dsId}` },
      )
      .toBe(true);

    await expect
      .poll(
        () =>
          wsFrames.some(
            (f) =>
              f.version === 2 &&
              f.lane === 1 &&
              f.raw.toString("utf8").includes("PRE_REPLAY_1"),
          ),
        {
          timeout: 15_000,
          message: "Expected cursor==0 initial replay DTRT v2 TableData frame with PRE_REPLAY_1 before any post-connect POST",
        },
      )
      .toBe(true);

    // Wait for canvas to paint the replayed chart, then snapshot before live update.
    const canvas = page.locator("canvas[data-engine]").first();
    await expect(canvas).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(700);
    const replayPng = await canvas.screenshot({ type: "png" });
    const framesBeforeLive = wsFrames.length;

    // 3. Push a live webhook POST with a single dramatically distinct dataset and confirm:
    //    (a) new DTRT v2 TableData frame arrives carrying LIVE_OVERWRITE_A (and NOT STATIC_SAMPLE_A),
    //    (b) rendered canvas visibly mutates to reflect the live overwrite!
    const liveRes = await request.post(
      `${env.baseUrl}/api/webhooks/${encodeURIComponent(created.id)}/${webhookChannel}`,
      {
        headers: { "Content-Type": "application/json" },
        data: [
          { category: "LIVE_OVERWRITE_A", value: 120 },
          { category: "LIVE_OVERWRITE_B", value: 980 },
          { category: "LIVE_OVERWRITE_C", value: 450 },
          { category: "LIVE_OVERWRITE_D", value: 760 },
        ],
      },
    );
    expect(liveRes.status()).toBe(200);

    await expect
      .poll(
        () =>
          wsFrames
            .slice(framesBeforeLive)
            .some(
              (f) =>
                f.version === 2 &&
                f.lane === 1 &&
                f.raw.toString("utf8").includes("LIVE_OVERWRITE_A") &&
                !f.raw.toString("utf8").includes("STATIC_SAMPLE_A"),
            ),
        {
          timeout: 15_000,
          message: "Expected live DTRT v2 TableData frame carrying LIVE_OVERWRITE_A without stale sample rows",
        },
      )
      .toBe(true);

    await expect
      .poll(
        async () => {
          const livePng = await canvas.screenshot({ type: "png" });
          return Buffer.compare(replayPng, livePng) !== 0;
        },
        {
          timeout: 10_000,
          message: "Expected live webhook overwrite frame to visibly mutate the rendered /publish/ chart canvas",
        },
      )
      .toBe(true);
  });

  test("DEF-PUB-RT-03/05 multi-table webhook (ds.id != channel, channel == subtable): single-subtable POST updates only target chart with 0 px diff on sibling chart", async ({
    page,
    request,
  }) => {
    const env = getRuntimeEnv();
    const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const slug = `e2e-wh-multi-${suffix}`;
    const dsId = `ds_wh_multi_${suffix}`;
    // Deliberately set channel == one of the named sub-tables ("alerts") to test retag preservation!
    const webhookChannel = "alerts";

    const created = await createProjectViaApi(request, "e2e-wh-multi", "blank");
    createdIds.push(created.id);
    const detail = await getProjectViaApi(request, created.id);
    if (!detail.dtpjSnapshot) throw new Error("Created project missing draft dtpjSnapshot");

    const bb = new flatbuffers.ByteBuffer(detail.dtpjSnapshot);
    const parsedDraft = pj.PublishedProject.getRootAsPublishedProject(bb);
    const boards: DtpjBoardEncodeInput[] = [];
    for (let i = 0; i < parsedDraft.boardsLength(); i += 1) {
      const board = parsedDraft.boards(i);
      if (!board) continue;
      const snap = board.canvasSnapshotArray();
      boards.push({
        id: board.id() ?? `board-${i + 1}`,
        name: board.name() ?? `Board ${i + 1}`,
        canvasSnapshot: snap ? new Uint8Array(snap) : new Uint8Array(),
        textures: [],
      });
    }
    expect(boards.length).toBeGreaterThan(0);

    const makeBoardRuntime = () => ({
      view: "board",
      settings: { width: 1920, height: 1080, background: "#0b1220" },
      cuboids: [
        {
          id: "wh-chart-alerts",
          name: "Alerts柱图",
          category: "chart",
          presetId: "chart-bar",
          center: [-4.0, 0, 0],
          size: [6.8, 0.05, 6.8],
          color: [0.09, 0.13, 0.2],
          opacity: 1,
          chart: {
            kind: "bar",
            title: "Alerts",
            data: {
              chart: { animation: false, playAnimation: false },
              sourceMode: "public",
              publicSourceId: dsId,
              publicTableId: "tbl_alerts_id",
              chartFields: { category: "label", values: ["value"] },
              fieldBindings: {
                name: [{ field: "label" }],
                value: [{ field: "value" }],
              },
              rows: [{ label: "INIT_A", value: 10 }],
            },
          },
        },
        {
          id: "wh-chart-metrics",
          name: "Metrics柱图",
          category: "chart",
          presetId: "chart-bar",
          center: [4.0, 0, 0],
          size: [6.8, 0.05, 6.8],
          color: [0.09, 0.13, 0.2],
          opacity: 1,
          chart: {
            kind: "bar",
            title: "Metrics",
            data: {
              chart: { animation: false, playAnimation: false },
              sourceMode: "public",
              publicSourceId: dsId,
              publicTableId: "tbl_metrics_id",
              chartFields: { category: "label", values: ["value"] },
              fieldBindings: {
                name: [{ field: "label" }],
                value: [{ field: "value" }],
              },
              rows: [{ label: "INIT_M", value: 20 }],
            },
          },
        },
      ],
      dataSources: [
        {
          id: dsId,
          name: "多表Webhook",
          type: "webhook",
          connectorType: "webhook",
          config: { channel: webhookChannel },
          tables: [
            {
              id: "tbl_alerts_id",
              name: "alerts",
              columns: ["label", "value"],
              rows: [{ label: "INIT_A", value: 10 }],
            },
            {
              id: "tbl_metrics_id",
              name: "metrics",
              columns: ["label", "value"],
              rows: [{ label: "INIT_M", value: 20 }],
            },
          ],
        },
      ],
    });

    const publishDtpj = encodeDtpjFb({
      name: created.name,
      projectId: created.id,
      draftRevision: detail.meta.draftRevision,
      boards,
      runtime: boards.map((_, idx) => (idx === 0 ? makeBoardRuntime() : { view: "board", cuboids: [] })),
      deployment: { customSlug: slug, syncMode: "realtime" },
    });
    const pubRes = await request.post(
      `${env.baseUrl}/api/projects/${encodeURIComponent(created.id)}/publish`,
      {
        headers: {
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          Accept: FLATBUFFERS_CONTENT_TYPE,
          "x-expected-published-hash": "none",
        },
        data: Buffer.from(publishDtpj),
      },
    );
    expect(pubRes.status()).toBe(200);

    // 1. Pre-connect POST containing BOTH named tables (`alerts` + `metrics`).
    const post1 = await request.post(
      `${env.baseUrl}/api/webhooks/${encodeURIComponent(created.id)}/${webhookChannel}`,
      {
        headers: { "Content-Type": "application/json" },
        data: {
          alerts: [{ label: "A1", value: 250 }],
          metrics: [
            { label: "M1", value: 640 },
            { label: "M2", value: 410 },
          ],
        },
      },
    );
    expect(post1.status()).toBe(200);

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto(`${env.baseUrl}/publish/${encodeURIComponent(slug)}`, {
      waitUntil: "domcontentloaded",
    });
    const canvas = page.locator("canvas[data-engine]").first();
    await expect(canvas).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.realtimeState ?? ""), {
        timeout: 15_000,
      })
      .toBe("connected");
    await page.waitForTimeout(1000);

    const diffHalf = (pngA: Buffer, pngB: Buffer, half: "left" | "right"): number => {
      const a = PNG.sync.read(pngA);
      const b = PNG.sync.read(pngB);
      const xStart = half === "left" ? Math.floor(a.width * 0.05) : Math.floor(a.width * 0.52);
      const xEnd = half === "left" ? Math.floor(a.width * 0.48) : Math.floor(a.width * 0.95);
      const yStart = Math.floor(a.height * 0.1);
      const yEnd = Math.floor(a.height * 0.9);
      let diff = 0;
      for (let y = yStart; y < yEnd; y += 1) {
        for (let x = xStart; x < xEnd; x += 1) {
          const idx = (y * a.width + x) * 4;
          const dr = Math.abs((a.data[idx] ?? 0) - (b.data[idx] ?? 0));
          const dg = Math.abs((a.data[idx + 1] ?? 0) - (b.data[idx + 1] ?? 0));
          const db = Math.abs((a.data[idx + 2] ?? 0) - (b.data[idx + 2] ?? 0));
          if (dr + dg + db > 12) diff += 1;
        }
      }
      return diff;
    };

    const beforeSingleSubtablePng = await canvas.screenshot({ type: "png" });

    // 2. Live single-subtable POST updating ONLY `alerts` (tables.len() == 1):
    //    MUST preserve table_id == "alerts" (not collapse to dsId) and update ONLY the left chart!
    const post2 = await request.post(
      `${env.baseUrl}/api/webhooks/${encodeURIComponent(created.id)}/${webhookChannel}`,
      {
        headers: { "Content-Type": "application/json" },
        data: {
          alerts: [
            { label: "A2", value: 960 },
            { label: "A3", value: 180 },
            { label: "A4", value: 790 },
          ],
        },
      },
    );
    expect(post2.status()).toBe(200);

    let afterSingleSubtablePng = beforeSingleSubtablePng;
    await expect
      .poll(
        async () => {
          afterSingleSubtablePng = await canvas.screenshot({ type: "png" });
          return diffHalf(beforeSingleSubtablePng, afterSingleSubtablePng, "left");
        },
        { timeout: 15_000, message: "Expected left Alerts chart to visibly update on single-subtable webhook POST" },
      )
      .toBeGreaterThan(150);

    const rightDiff = diffHalf(beforeSingleSubtablePng, afterSingleSubtablePng, "right");
    expect(
      rightDiff,
      `Right Metrics chart suffered cross-table contamination (${rightDiff} px diff) on single-subtable Alerts POST`,
    ).toBe(0);
  });
});
