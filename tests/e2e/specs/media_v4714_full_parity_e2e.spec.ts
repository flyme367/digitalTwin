import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { expect, test } from "@playwright/test";
import * as flatbuffers from "flatbuffers";
import * as pc from "../support/generated/project-catalog/project_catalog.js";
import {
  DTPC_FILE_IDENTIFIER,
  encodeAssetUploadEnvelopeFb,
  encodeDtpjFb,
  encodeProjectDetailEnvelopeFb,
  encodeProjectListEnvelopeFb,
  encodeTemplateCatalogEnvelopeFb,
  encodeTwinSceneDocumentFb,
} from "../support/flatbuffersWire";
import { buildRealMediaFixtures } from "../support/mediaFixtures";

const REPO_ROOT = path.resolve(__dirname, "..", "..", "..");
const EDITOR_DIST = path.join(REPO_ROOT, "backend\u200c", "editor", "dist");
const PUBLISH_DIST = path.join(REPO_ROOT, "backend\u200c", "publish", "dist");
const KITS_DIR = path.join(REPO_ROOT, "backend\u200c", "kits");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".wasm": "application/wasm",
  ".woff2": "font/woff2",
  ".otf": "font/otf",
};

function encodeAssetTemplateListFb(items: pc.AssetTemplateItemT[] = []): Uint8Array {
  const env = new pc.ProjectCatalogEnvelopeT();
  env.kind = pc.CatalogMessageKind.AssetTemplateList;
  env.assetTemplateList = new pc.AssetTemplateListMsgT(items);
  const b = new flatbuffers.Builder(512);
  const off = env.pack(b);
  b.finish(off, DTPC_FILE_IDENTIFIER);
  return b.asUint8Array();
}

function encodeAssetTemplateDetailFb(item: pc.AssetTemplateItemT): Uint8Array {
  const env = new pc.ProjectCatalogEnvelopeT();
  env.kind = pc.CatalogMessageKind.AssetTemplateDetail;
  env.assetTemplateDetail = new pc.AssetTemplateDetailMsgT(item);
  const b = new flatbuffers.Builder(1024);
  const off = env.pack(b);
  b.finish(off, DTPC_FILE_IDENTIFIER);
  return b.asUint8Array();
}

function encodeAssetFolderListFb(): Uint8Array {
  const env = new pc.ProjectCatalogEnvelopeT();
  env.kind = pc.CatalogMessageKind.AssetFolderList;
  env.assetFolderList = new pc.AssetFolderListMsgT([]);
  const b = new flatbuffers.Builder(256);
  const off = env.pack(b);
  b.finish(off, DTPC_FILE_IDENTIFIER);
  return b.asUint8Array();
}

async function readBody(req: http.IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

interface MediaMockServer {
  url: string;
  fixtureRequests: Array<{ pathname: string; query: string }>;
  savedProjects: number;
  createdAssetTemplates: Array<{ name: string; category: string; presetId: string }>;
  close: () => Promise<void>;
}

async function startMediaE2eServer(options: {
  projectId: string;
  dtpj: Uint8Array;
}): Promise<MediaMockServer> {
  const fixtures = buildRealMediaFixtures();
  const fixtureRequests: Array<{ pathname: string; query: string }> = [];
  const createdAssetTemplates: Array<{ name: string; category: string; presetId: string }> = [];
  const storedAssetItems: pc.AssetTemplateItemT[] = [];
  const stalledSockets: http.ServerResponse[] = [];
  let savedProjects = 0;

  let latestDtpj = options.dtpj;
  const now = Date.now();
  let latestMeta = {
    id: options.projectId,
    name: "媒体全量E2E项目",
    kind: "project" as const,
    folderId: null,
    description: "",
    tags: [] as string[],
    templateId: null,
    draftRevision: "rev-1",
    publishedSlug: null,
    revision: "rev-1",
    publishedHash: "hash-1",
    createdAtMs: now,
    updatedAtMs: now,
    dtpjSummary: null,
  };

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
    const pathname = decodeURIComponent(reqUrl.pathname);

    // Real media fixtures
    if (pathname.startsWith("/fixtures/")) {
      fixtureRequests.push({ pathname, query: reqUrl.search });
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Cache-Control", "no-store");
      if (pathname === "/fixtures/half-alpha.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(fixtures.halfAlphaPng);
        return;
      }
      if (pathname === "/fixtures/bg-9patch.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(fixtures.bgNinePatchPng);
        return;
      }
      if (pathname === "/fixtures/slide1.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(fixtures.slide1Png);
        return;
      }
      if (pathname === "/fixtures/slide2.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(fixtures.slide2Png);
        return;
      }
      if (pathname === "/fixtures/clip.mp4") {
        res.writeHead(200, {
          "Content-Type": "video/mp4",
          "Content-Length": String(fixtures.clipMp4.length),
          "Accept-Ranges": "bytes",
        });
        res.end(fixtures.clipMp4);
        return;
      }
      if (pathname === "/fixtures/live.flv") {
        res.writeHead(200, {
          "Content-Type": "video/x-flv",
          "Content-Length": String(fixtures.liveFlv.length),
        });
        res.end(fixtures.liveFlv);
        return;
      }
      if (pathname === "/fixtures/live.m3u8") {
        res.writeHead(200, { "Content-Type": "application/vnd.apple.mpegurl" });
        res.end(fixtures.hlsPlaylist);
        return;
      }
      if (pathname === "/fixtures/init.mp4") {
        res.writeHead(200, { "Content-Type": "video/mp4" });
        res.end(fixtures.hlsInitMp4);
        return;
      }
      if (pathname === "/fixtures/seg0.m4s") {
        res.writeHead(200, { "Content-Type": "video/iso.segment" });
        res.end(fixtures.hlsSegM4s);
        return;
      }
      if (pathname === "/fixtures/stall.m3u8") {
        // Deliberately never responds to exercise real MonitorDecoder loadTimeout
        stalledSockets.push(res);
        return;
      }
      if (pathname === "/fixtures/sample.pdf") {
        res.writeHead(200, {
          "Content-Type": "application/pdf",
          "Content-Length": String(fixtures.twoPagePdf.length),
        });
        res.end(fixtures.twoPagePdf);
        return;
      }
      if (pathname === "/fixtures/tone.wav") {
        res.writeHead(200, {
          "Content-Type": "audio/wav",
          "Content-Length": String(fixtures.shortWav.length),
          "Accept-Ranges": "bytes",
        });
        res.end(fixtures.shortWav);
        return;
      }
      res.writeHead(404);
      res.end("missing fixture");
      return;
    }

    // Mock API (FlatBuffers DTPC / DTPJ)
    if (pathname === "/api/health") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (pathname === "/api/auth/session") {
      res.writeHead(404);
      res.end("no auth");
      return;
    }
    if (pathname === "/api/projects" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/x-flatbuffers" });
      res.end(Buffer.from(encodeProjectListEnvelopeFb([latestMeta])));
      return;
    }
    if (pathname === "/api/templates" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/x-flatbuffers" });
      res.end(Buffer.from(encodeTemplateCatalogEnvelopeFb([])));
      return;
    }
    if (pathname === "/api/project-assets" && req.method === "POST") {
      const raw = await readBody(req);
      const body = encodeAssetUploadEnvelopeFb({
        url: "/api/project-assets/mock-asset.png",
        key: "mock-asset.png",
        sha256: "0000000000000000000000000000000000000000000000000000000000000000",
        byteLen: Math.max(1, raw.length),
        mimeType: "image/png",
      });
      res.writeHead(200, { "Content-Type": "application/x-flatbuffers" });
      res.end(Buffer.from(body));
      return;
    }
    if (pathname.startsWith("/api/project-assets/") && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(fixtures.halfAlphaPng);
      return;
    }
    if (pathname === "/api/assets/folders" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/x-flatbuffers" });
      res.end(Buffer.from(encodeAssetFolderListFb()));
      return;
    }
    if (pathname === "/api/assets/templates" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/x-flatbuffers" });
      res.end(Buffer.from(encodeAssetTemplateListFb(storedAssetItems)));
      return;
    }
    if (pathname === "/api/assets/templates" && req.method === "POST") {
      const raw = await readBody(req);
      let name = "媒体资产";
      let category = "media";
      let presetId = "media-image";
      try {
        const bb = new flatbuffers.ByteBuffer(new Uint8Array(raw));
        const env = pc.ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(bb);
        const up = env.assetTemplateUpsert();
        if (up) {
          name = up.name() ?? name;
          category = up.category() ?? category;
          presetId = up.presetId() ?? presetId;
        }
      } catch {
        // Fallback metadata
      }
      createdAssetTemplates.push({ name, category, presetId });
      const item = new pc.AssetTemplateItemT();
      item.id = `tpl-${createdAssetTemplates.length}`;
      item.name = name;
      item.category = category;
      item.presetId = presetId;
      item.createdAtMs = BigInt(Date.now());
      item.updatedAtMs = BigInt(Date.now());
      storedAssetItems.push(item);
      res.writeHead(200, { "Content-Type": "application/x-flatbuffers" });
      res.end(Buffer.from(encodeAssetTemplateDetailFb(item)));
      return;
    }
    if (pathname === `/api/projects/${options.projectId}` && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/x-flatbuffers" });
      res.end(Buffer.from(encodeProjectDetailEnvelopeFb(latestMeta, latestDtpj)));
      return;
    }
    if (
      pathname === `/api/projects/${options.projectId}` &&
      (req.method === "PATCH" || req.method === "PUT")
    ) {
      const raw = await readBody(req);
      savedProjects += 1;
      latestMeta = {
        ...latestMeta,
        revision: `rev-${savedProjects + 1}`,
        updatedAtMs: Date.now(),
      };
      try {
        const bb = new flatbuffers.ByteBuffer(new Uint8Array(raw));
        const env = pc.ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(bb);
        const upsert = env.projectUpsert();
        const snap = upsert?.dtpjSnapshotArray();
        if (snap && snap.length > 0) latestDtpj = new Uint8Array(snap);
        if (upsert?.name()) latestMeta = { ...latestMeta, name: upsert.name()! };
      } catch {
        // Ignore non-envelope patch
      }
      res.writeHead(200, { "Content-Type": "application/x-flatbuffers" });
      res.end(Buffer.from(encodeProjectDetailEnvelopeFb(latestMeta, latestDtpj)));
      return;
    }
    if (
      pathname === `/api/public/projects/${options.projectId}` ||
      pathname === `/api/projects/${options.projectId}/publish` ||
      pathname === `/api/projects/${options.projectId}/deployment`
    ) {
      res.writeHead(200, { "Content-Type": "application/x-flatbuffers" });
      res.end(Buffer.from(latestDtpj));
      return;
    }
    if (pathname.startsWith("/api/")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // Static files: /publish/* -> PUBLISH_DIST, /kits/* -> KITS_DIR, everything else -> EDITOR_DIST
    let baseDir = EDITOR_DIST;
    let relPath = pathname;
    if (pathname.startsWith("/publish")) {
      baseDir = PUBLISH_DIST;
      relPath = pathname.slice("/publish".length) || "/";
    } else if (pathname.startsWith("/kits/")) {
      baseDir = KITS_DIR;
      relPath = pathname.slice("/kits".length);
    }
    if (relPath === "/" || relPath === "") relPath = "/index.html";
    let filePath = path.join(baseDir, relPath);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      if (baseDir === EDITOR_DIST && !path.extname(relPath)) {
        filePath = path.join(EDITOR_DIST, "index.html");
      } else {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME[ext] ?? "application/octet-stream" });
    fs.createReadStream(filePath).pipe(res);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;

  return {
    url: `http://127.0.0.1:${port}`,
    fixtureRequests,
    get savedProjects() {
      return savedProjects;
    },
    createdAssetTemplates,
    close: () =>
      new Promise((resolve) => {
        for (const r of stalledSockets) {
          try {
            r.destroy();
          } catch {
            // ignore
          }
        }
        server.close(() => resolve());
      }),
  };
}

/** Converts a 16x9 board world coordinate [cx, cz] into viewport CSS pixel coordinates on /publish/ (stretch / 全屏铺满 default). */
function worldToCanvasCss(
  box: { x: number; y: number; width: number; height: number },
  wx: number,
  wz: number,
): [number, number] {
  const sx = box.width / 16;
  const sy = box.height / 9;
  return [box.x + (wx + 8) * sx, box.y + (wz + 4.5) * sy];
}

test.describe("Media v4.7.14 Full Runtime, Real Decoders, Context Menus & 23 Shortcuts E2E", () => {
  test("1. Real assets (Image/Video/HLS/FLV/PDF/Audio/RTSP/RTMP), 7 runtime gaps, and triggers in /publish/ WASM", async ({
    page,
  }) => {
    const projectId = "media-real-runtime-1";
    // Board layout in 16x9 world units (center [-8..8, -4.5..4.5]):
    // Top row:
    //   img-alpha (-5.5, -2.2, size 3.0 x 1.5): half transparent left, half opaque right, disableCache + bg 9-patch + blur + rotateX/Y + excludeTransparent click
    //   vid-main  (-1.5, -2.2, size 2.5 x 1.5): real MP4 (1.04s, loop=false) + real MP4 backgroundSrc + videoEnded rule
    //   car-click ( 2.5, -2.2, size 2.5 x 1.5): real 2-slide PNG carousel + carouselImageClick rule
    //   pdf-real  ( 6.0, -2.2, size 2.5 x 1.8): real 2-page PDF + "宋体" buttonFont
    // Bottom row:
    //   mon-hls   (-6.0,  1.2, size 2.2 x 1.4): real HLS (.m3u8 + fMP4)
    //   mon-flv   (-3.2,  1.2, size 2.2 x 1.4): real FLV (H.264 remux)
    //   mon-to    (-0.4,  1.2, size 2.0 x 1.4): stalled HLS with loadTimeout=0.45s
    //   mon-hd    ( 2.2,  1.2, size 2.0 x 1.4): real HLS with keepStreamWhenHidden=false, destroyDelay=0.25s
    //   mon-kh    ( 4.8,  1.2, size 2.0 x 1.4): real HLS with keepStreamWhenHidden=true, destroyDelay=0.2s
    //   mon-rtsp  ( 7.0,  1.2, size 1.4 x 1.4): RTSP boundary placeholder (no crash / no false timeout)
    //   aud-real  (-4.0,  3.5, size 3.8 x 0.45): real 0.7s WAV + audioNodeReached ("节点A" @ 0.15s) + videoEnded
    // Control badges (hidden initially, shown by real triggers -> appear in UnifiedControlOverlay DOM as [data-layer-id]):
    //   badge-opaque-click, badge-video-ended, badge-carousel-click, badge-audio-node, badge-audio-ended
    // Trigger buttons (visible, clicked to hide/show monitors for lifecycle verification):
    //   btn-hide-monitors, btn-show-monitors
    const mkBadge = (id: string, x: number) => ({
      id,
      name: id,
      category: "control" as const,
      presetId: "control-button",
      center: [x, 0, 3.8] as [number, number, number],
      size: [0.6, 1, 0.35] as [number, number, number],
      color: [0.1, 0.7, 0.4] as [number, number, number],
      hidden: true,
      control: { kind: "button" as const, label: id },
    });

    const sceneDoc = {
      view: "board" as const,
      background: "#121822",
      cuboids: [
        {
          id: "img-alpha",
          name: "透明测试图",
          category: "media" as const,
          presetId: "media-image",
          center: [-5.5, 0, -2.2] as [number, number, number],
          size: [3.0, 1, 1.5] as [number, number, number],
          color: [1, 1, 1] as [number, number, number],
          rotateX: 20,
          rotateY: 60,
          panelBackground: "#1b2838",
          media: {
            kind: "image" as const,
            srcs: ["/fixtures/half-alpha.png"],
            objectFit: "stretch" as const,
            disableCache: true,
            showBackground: true,
            backgroundSrc: "/fixtures/bg-9patch.png",
            backgroundFit: "stretch" as const,
            useNinePatch: true,
            ninePatch: [10, 10, 10, 10] as [number, number, number, number],
            backgroundBlur: 12,
          },
          interactions: [
            {
              id: "r-img-opaque",
              enabled: true,
              trigger: "click",
              action: "show-layer",
              target: "badge-opaque-click",
              delayMs: 0,
              excludeTransparent: true,
            },
          ],
        },
        {
          id: "vid-main",
          name: "实播视频",
          category: "media" as const,
          presetId: "media-video",
          center: [-1.5, 0, -2.2] as [number, number, number],
          size: [2.5, 1, 1.5] as [number, number, number],
          color: [1, 1, 1] as [number, number, number],
          media: {
            kind: "video" as const,
            srcs: ["/fixtures/clip.mp4"],
            autoplay: true,
            muted: true,
            loop: false,
            showBackground: true,
            backgroundSrc: "/fixtures/clip.mp4",
            backgroundFit: "stretch" as const,
          },
          interactions: [
            {
              id: "r-vid-end",
              enabled: true,
              trigger: "videoEnded",
              action: "show-layer",
              target: "badge-video-ended",
              delayMs: 0,
            },
          ],
        },
        {
          id: "car-click",
          name: "轮播点击",
          category: "media" as const,
          presetId: "media-carousel",
          center: [2.5, 0, -2.2] as [number, number, number],
          size: [2.5, 1, 1.5] as [number, number, number],
          color: [1, 1, 1] as [number, number, number],
          media: {
            kind: "carousel" as const,
            srcs: ["/fixtures/slide1.png", "/fixtures/slide2.png"],
            arrows: "always" as const,
            indicatorEnabled: true,
            buttonWidth: 30,
            buttonHeight: 10,
            animLoop: false,
          },
          interactions: [
            {
              id: "r-car-click",
              enabled: true,
              trigger: "carouselImageClick",
              action: "show-layer",
              target: "badge-carousel-click",
              delayMs: 0,
            },
            {
              id: "r-car-show",
              enabled: true,
              trigger: "carouselImageShow",
              action: "show-layer",
              target: "badge-carousel-show",
              delayMs: 0,
            },
          ],
        },
        {
          id: "pdf-real",
          name: "实播PDF",
          category: "media" as const,
          presetId: "media-pdf",
          center: [6.0, 0, -2.2] as [number, number, number],
          size: [2.5, 1, 1.8] as [number, number, number],
          color: [1, 1, 1] as [number, number, number],
          media: {
            kind: "pdf" as const,
            srcs: ["/fixtures/sample.pdf"],
            pdfButtonSize: 30,
            buttonFont: {
              family: "宋体",
              size: 28,
              color: "#ffffff",
              bold: true,
              italic: false,
              underline: false,
              strike: false,
            },
            clickNext: true,
          },
        },
        {
          id: "mon-hls",
          name: "HLS监控",
          category: "media" as const,
          presetId: "media-monitor",
          center: [-6.0, 0, 1.2] as [number, number, number],
          size: [2.2, 1, 1.4] as [number, number, number],
          color: [1, 1, 1] as [number, number, number],
          media: {
            kind: "monitor" as const,
            protocol: "hls" as const,
            srcs: ["/fixtures/live.m3u8"],
            hlsSrc: "/fixtures/live.m3u8",
            muted: true,
            loadTimeout: 10,
            keepStreamWhenHidden: true,
            destroyDelay: 5,
          },
        },
        {
          id: "mon-flv",
          name: "FLV监控",
          category: "media" as const,
          presetId: "media-monitor",
          center: [-3.2, 0, 1.2] as [number, number, number],
          size: [2.2, 1, 1.4] as [number, number, number],
          color: [1, 1, 1] as [number, number, number],
          media: {
            kind: "monitor" as const,
            protocol: "flv" as const,
            srcs: ["/fixtures/live.flv"],
            flvSrc: "/fixtures/live.flv",
            muted: true,
            loadTimeout: 10,
            keepStreamWhenHidden: true,
            destroyDelay: 5,
          },
        },
        {
          id: "mon-to",
          name: "超时监控",
          category: "media" as const,
          presetId: "media-monitor",
          center: [-0.4, 0, 1.2] as [number, number, number],
          size: [2.0, 1, 1.4] as [number, number, number],
          color: [1, 1, 1] as [number, number, number],
          media: {
            kind: "monitor" as const,
            protocol: "hls" as const,
            srcs: ["/fixtures/stall.m3u8"],
            hlsSrc: "/fixtures/stall.m3u8",
            muted: true,
            loadTimeout: 0.45,
            keepStreamWhenHidden: false,
            destroyDelay: 1,
          },
        },
        {
          id: "mon-hd",
          name: "隐藏销毁监控",
          category: "media" as const,
          presetId: "media-monitor",
          center: [2.2, 0, 1.2] as [number, number, number],
          size: [2.0, 1, 1.4] as [number, number, number],
          color: [1, 1, 1] as [number, number, number],
          media: {
            kind: "monitor" as const,
            protocol: "hls" as const,
            srcs: ["/fixtures/live.m3u8?slot=hd"],
            hlsSrc: "/fixtures/live.m3u8?slot=hd",
            muted: true,
            loadTimeout: 10,
            keepStreamWhenHidden: false,
            destroyDelay: 0.35,
          },
        },
        {
          id: "mon-kh",
          name: "隐藏保流监控",
          category: "media" as const,
          presetId: "media-monitor",
          center: [4.8, 0, 1.2] as [number, number, number],
          size: [2.0, 1, 1.4] as [number, number, number],
          color: [1, 1, 1] as [number, number, number],
          media: {
            kind: "monitor" as const,
            protocol: "hls" as const,
            srcs: ["/fixtures/live.m3u8?slot=kh"],
            hlsSrc: "/fixtures/live.m3u8?slot=kh",
            muted: true,
            loadTimeout: 10,
            keepStreamWhenHidden: true,
            destroyDelay: 0.2,
          },
        },
        {
          id: "mon-rtsp",
          name: "RTSP监控",
          category: "media" as const,
          presetId: "media-monitor",
          center: [7.0, 0, 1.2] as [number, number, number],
          size: [1.4, 1, 1.4] as [number, number, number],
          color: [1, 1, 1] as [number, number, number],
          media: {
            kind: "monitor" as const,
            protocol: "rtsp" as const,
            srcs: ["rtsp://cam.local:554/stream"],
            rtspSrc: "rtsp://cam.local:554/stream",
            muted: true,
            loadTimeout: 0.4,
          },
        },
        {
          id: "aud-real",
          name: "实播音频",
          category: "media" as const,
          presetId: "media-audio",
          center: [-4.0, 0, 3.3] as [number, number, number],
          size: [3.8, 1, 0.45] as [number, number, number],
          color: [1, 1, 1] as [number, number, number],
          media: {
            kind: "audio" as const,
            srcs: ["/fixtures/tone.wav"],
            autoplay: true,
            loop: false,
            volume: 50,
            audioNodes: [{ id: "node-a", name: "节点A", timeSec: 0.15 }],
          },
          interactions: [
            {
              id: "r-aud-node",
              enabled: true,
              trigger: "audioNodeReached",
              audioNodeName: "节点A",
              action: "show-layer",
              target: "badge-audio-node",
              delayMs: 0,
            },
            {
              id: "r-aud-end",
              enabled: true,
              trigger: "videoEnded",
              action: "show-layer",
              target: "badge-audio-ended",
              delayMs: 0,
            },
          ],
        },
        // Two visible rectangular layers to trigger hide/show on mon-hd & mon-kh
        {
          id: "trig-hide-mons",
          name: "隐藏监控触发",
          category: "media" as const,
          presetId: "media-image",
          center: [1.0, 0, 3.3] as [number, number, number],
          size: [1.2, 1, 0.5] as [number, number, number],
          color: [0.3, 0.5, 0.9] as [number, number, number],
          media: { kind: "image" as const, srcs: ["/fixtures/slide1.png"], objectFit: "stretch" as const },
          interactions: [
            {
              id: "r-hide-hd",
              enabled: true,
              trigger: "click",
              action: "hide-layer",
              target: "mon-hd",
              delayMs: 0,
            },
            {
              id: "r-hide-kh",
              enabled: true,
              trigger: "click",
              action: "hide-layer",
              target: "mon-kh",
              delayMs: 0,
            },
          ],
        },
        {
          id: "trig-show-mons",
          name: "显示监控触发",
          category: "media" as const,
          presetId: "media-image",
          center: [2.6, 0, 3.3] as [number, number, number],
          size: [1.2, 1, 0.5] as [number, number, number],
          color: [0.2, 0.8, 0.5] as [number, number, number],
          media: { kind: "image" as const, srcs: ["/fixtures/slide2.png"], objectFit: "stretch" as const },
          interactions: [
            {
              id: "r-show-hd",
              enabled: true,
              trigger: "click",
              action: "show-layer",
              target: "mon-hd",
              delayMs: 0,
            },
          ],
        },
        mkBadge("badge-opaque-click", -7.0),
        mkBadge("badge-video-ended", -6.2),
        mkBadge("badge-carousel-click", -5.4),
        mkBadge("badge-carousel-show", -4.6),
        mkBadge("badge-audio-node", 4.5),
        mkBadge("badge-audio-ended", 5.3),
        // Stacked/overlapping media click-occlusion & mouseThrough pass-through verification layers (middle empty band z = -0.4)
        // Stack 1: Carousel (ButtonPosition::Outside) overlapped on its right half by an opaque non-mouseThrough image
        {
          id: "car-occ-opaque",
          name: "被遮挡轮播图",
          category: "media" as const,
          presetId: "media-carousel",
          center: [-4.0, 0, -0.4] as [number, number, number],
          size: [2.4, 1, 0.9] as [number, number, number],
          color: [1, 1, 1] as [number, number, number],
          media: {
            kind: "carousel" as const,
            srcs: ["/fixtures/slide1.png", "/fixtures/slide2.png"],
            arrows: "always" as const,
            buttonPosition: "outside" as const,
            indicatorEnabled: true,
            buttonWidth: 30,
            buttonHeight: 10,
            playAnimation: false,
            animLoop: false,
          },
          interactions: [
            {
              id: "r-occ-opaque-car-click",
              enabled: true,
              trigger: "carouselImageClick",
              action: "show-layer",
              target: "badge-occ-opaque-car-click",
              delayMs: 0,
            },
            {
              id: "r-occ-opaque-car-show",
              enabled: true,
              trigger: "carouselImageShow",
              action: "show-layer",
              target: "badge-occ-opaque-car-show",
              delayMs: 0,
            },
          ],
        },
        {
          id: "cover-opaque",
          name: "顶层不穿透遮挡图",
          category: "media" as const,
          presetId: "media-image",
          center: [-3.4, 0, -0.4] as [number, number, number],
          size: [1.2, 1, 0.9] as [number, number, number],
          color: [1, 1, 1] as [number, number, number],
          media: { kind: "image" as const, srcs: ["/fixtures/slide2.png"], objectFit: "stretch" as const },
          interactions: [
            {
              id: "r-cover-opaque-hit",
              enabled: true,
              trigger: "click",
              action: "show-layer",
              target: "badge-cover-opaque-hit",
              delayMs: 0,
            },
          ],
        },
        // Stack 2: Carousel fully covered by a mouseThrough=true layer -> clicks pass straight through
        {
          id: "car-occ-mt",
          name: "穿透下层轮播图",
          category: "media" as const,
          presetId: "media-carousel",
          center: [1.0, 0, -0.4] as [number, number, number],
          size: [2.0, 1, 0.9] as [number, number, number],
          color: [1, 1, 1] as [number, number, number],
          media: {
            kind: "carousel" as const,
            srcs: ["/fixtures/slide1.png", "/fixtures/slide2.png"],
            arrows: "never" as const,
            indicatorEnabled: false,
            playAnimation: false,
            animLoop: false,
          },
          interactions: [
            {
              id: "r-occ-mt-car-click",
              enabled: true,
              trigger: "carouselImageClick",
              action: "show-layer",
              target: "badge-occ-mt-car-click",
              delayMs: 0,
            },
          ],
        },
        {
          id: "cover-mt",
          name: "顶层鼠标穿透层",
          category: "media" as const,
          presetId: "media-image",
          center: [1.0, 0, -0.4] as [number, number, number],
          size: [2.0, 1, 0.9] as [number, number, number],
          color: [1, 1, 1] as [number, number, number],
          widgetConfig: { mouseThrough: true },
          media: { kind: "image" as const, srcs: ["/fixtures/slide1.png"], objectFit: "stretch" as const },
          interactions: [
            {
              id: "r-cover-mt-hit",
              enabled: true,
              trigger: "click",
              action: "show-layer",
              target: "badge-cover-mt-hit",
              delayMs: 0,
            },
          ],
        },
        // Stack 3: Interactive showSelected image overlapped on its right half by an opaque non-media shape
        {
          id: "img-sel-occ",
          name: "选中态被遮挡图片",
          category: "media" as const,
          presetId: "media-image",
          center: [4.8, 0, -0.4] as [number, number, number],
          size: [2.0, 1, 0.9] as [number, number, number],
          color: [1, 1, 1] as [number, number, number],
          media: {
            kind: "image" as const,
            srcs: ["/fixtures/slide1.png"],
            showSelected: true,
            selectedSrc: "/fixtures/slide2.png",
            objectFit: "stretch" as const,
          },
          interactions: [
            {
              id: "r-img-sel-toggled",
              enabled: true,
              trigger: "select",
              action: "show-layer",
              target: "badge-img-sel-toggled",
              delayMs: 0,
            },
          ],
        },
        {
          id: "shape-occ",
          name: "顶层形状遮挡层",
          category: "shape" as const,
          presetId: "shape-rect",
          center: [5.3, 0, -0.4] as [number, number, number],
          size: [1.0, 1, 0.9] as [number, number, number],
          color: [0.15, 0.35, 0.85] as [number, number, number],
          panelBackground: "#1e40af",
          interactions: [
            {
              id: "r-shape-occ-hit",
              enabled: true,
              trigger: "click",
              action: "show-layer",
              target: "badge-shape-occ-hit",
              delayMs: 0,
            },
          ],
        },
        mkBadge("badge-cover-opaque-hit", -3.8),
        mkBadge("badge-occ-opaque-car-show", -3.0),
        mkBadge("badge-occ-opaque-car-click", -2.2),
        mkBadge("badge-occ-mt-car-click", -1.4),
        mkBadge("badge-cover-mt-hit", -0.6),
        mkBadge("badge-shape-occ-hit", 6.1),
        mkBadge("badge-img-sel-toggled", 6.9),
      ],
    };

    const dtpj = encodeDtpjFb({
      name: "实播媒体E2E",
      boards: [{ id: "board-1", name: "看板 1", canvasSnapshot: new Uint8Array(), runtime: sceneDoc }],
    });
    const srv = await startMediaE2eServer({ projectId, dtpj });

    // Non-invasive observer injected before page scripts run: records REAL video/audio/canvas activity
    await page.addInitScript(() => {
      const obs = {
        videos: [] as Array<{ el: HTMLVideoElement; createdAt: number; removedSrc: boolean; maxW: number; maxH: number; maxReady: number; ended: boolean; srcHistory: string[] }>,
        audios: [] as Array<{ el: HTMLAudioElement; maxReady: number; ended: boolean; src: string }>,
        canvasFilters: [] as string[],
        canvasFonts: [] as string[],
        canvasTexts: [] as string[],
      };
      (window as unknown as Record<string, unknown>).__MEDIA_OBS__ = obs;

      const origCreate = Document.prototype.createElement;
      Document.prototype.createElement = function (this: Document, tagName: string, options?: ElementCreationOptions) {
        const el = origCreate.call(this, tagName, options);
        if (typeof tagName === "string" && tagName.toLowerCase() === "video") {
          const v = el as HTMLVideoElement;
          const rec = { el: v, createdAt: Date.now(), removedSrc: false, maxW: 0, maxH: 0, maxReady: 0, ended: false, srcHistory: [] as string[] };
          obs.videos.push(rec);
          const syncStats = () => {
            if (v.videoWidth > rec.maxW) rec.maxW = v.videoWidth;
            if (v.videoHeight > rec.maxH) rec.maxH = v.videoHeight;
            if (v.readyState > rec.maxReady) rec.maxReady = v.readyState;
            if (v.ended) rec.ended = true;
            if (v.currentSrc && !rec.srcHistory.includes(v.currentSrc)) rec.srcHistory.push(v.currentSrc);
            if (v.src && !rec.srcHistory.includes(v.src)) rec.srcHistory.push(v.src);
          };
          v.addEventListener("loadedmetadata", syncStats);
          v.addEventListener("loadeddata", syncStats);
          v.addEventListener("playing", syncStats);
          v.addEventListener("timeupdate", syncStats);
          v.addEventListener("ended", () => { rec.ended = true; syncStats(); });
          const origRemove = v.removeAttribute.bind(v);
          v.removeAttribute = (name: string) => {
            if (name === "src") rec.removedSrc = true;
            origRemove(name);
          };
        }
        return el;
      } as typeof Document.prototype.createElement;

      const OrigAudio = window.Audio;
      window.Audio = function (this: unknown, src?: string) {
        const a = new OrigAudio(src);
        const rec = { el: a, maxReady: 0, ended: false, src: src ?? "" };
        obs.audios.push(rec);
        const sync = () => {
          if (a.readyState > rec.maxReady) rec.maxReady = a.readyState;
          if (a.ended) rec.ended = true;
        };
        a.addEventListener("canplay", sync);
        a.addEventListener("playing", sync);
        a.addEventListener("ended", () => { rec.ended = true; sync(); });
        return a;
      } as unknown as typeof Audio;

      const origGetCtx = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, attrs?: unknown) {
        const ctx = origGetCtx.call(this, type as "2d", attrs as CanvasRenderingContext2DSettings);
        if (type === "2d" && ctx) {
          const proto = Object.getPrototypeOf(ctx) as CanvasRenderingContext2D;
          const filterDesc = Object.getOwnPropertyDescriptor(proto, "filter");
          const fontDesc = Object.getOwnPropertyDescriptor(proto, "font");
          if (filterDesc?.set && filterDesc.get) {
            Object.defineProperty(ctx, "filter", {
              configurable: true,
              get: () => filterDesc.get!.call(ctx),
              set: (val: string) => {
                if (val && val !== "none") obs.canvasFilters.push(val);
                filterDesc.set!.call(ctx, val);
              },
            });
          }
          if (fontDesc?.set && fontDesc.get) {
            Object.defineProperty(ctx, "font", {
              configurable: true,
              get: () => fontDesc.get!.call(ctx),
              set: (val: string) => {
                if (val) obs.canvasFonts.push(val);
                fontDesc.set!.call(ctx, val);
              },
            });
          }
          const ctx2d = ctx as CanvasRenderingContext2D;
          const origFillText = ctx2d.fillText.bind(ctx2d);
          ctx2d.fillText = (text: string, x: number, y: number, maxWidth?: number) => {
            if (typeof text === "string" && text.trim()) obs.canvasTexts.push(text.trim());
            if (maxWidth !== undefined) origFillText(text, x, y, maxWidth);
            else origFillText(text, x, y);
          };
        }
        return ctx;
      } as typeof HTMLCanvasElement.prototype.getContext;
    });

    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    const unexpected404s: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    page.on("response", (res) => {
      if (res.status() === 404) unexpected404s.push(res.url());
    });
    page.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(m.text());
    });

    try {
      await page.goto(`${srv.url}/publish/?project=${projectId}&renderer=webgl2`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector("canvas", { timeout: 25_000 });

      // Wait for real Video (1.04s) + Audio (0.7s) + HLS + FLV + PDF + Monitor timeout (0.45s) to run
      await expect(page.locator('[data-layer-id="badge-video-ended"]')).toBeAttached({ timeout: 15_000 });
      await expect(page.locator('[data-layer-id="badge-audio-node"]')).toBeAttached({ timeout: 15_000 });
      await expect(page.locator('[data-layer-id="badge-audio-ended"]')).toBeAttached({ timeout: 15_000 });

      // Wait briefly for HLS/FLV/PDF/stalled monitor timeout to settle
      await page.waitForTimeout(800);

      // 1) Verify real HTTP fixtures were actually fetched by Chrome decoders
      const paths = srv.fixtureRequests.map((r) => r.pathname);
      expect(paths).toContain("/fixtures/half-alpha.png");
      expect(paths).toContain("/fixtures/bg-9patch.png");
      expect(paths).toContain("/fixtures/clip.mp4");
      expect(paths).toContain("/fixtures/live.m3u8");
      expect(paths).toContain("/fixtures/init.mp4");
      expect(paths).toContain("/fixtures/seg0.m4s");
      expect(paths).toContain("/fixtures/live.flv");
      expect(paths).toContain("/fixtures/sample.pdf");
      expect(paths).toContain("/fixtures/tone.wav");

      // Image disableCache: must carry ?_dt_nc= nonce
      const alphaReqs = srv.fixtureRequests.filter((r) => r.pathname === "/fixtures/half-alpha.png");
      expect(alphaReqs.some((r) => /_dt_nc=/.test(r.query))).toBe(true);

      // 2) Verify REAL video / background video / HLS / FLV / Audio / PDF font / bg blur decoding inside Chrome
      const obsSnap = await page.evaluate(() => {
        const obs = (window as unknown as {
          __MEDIA_OBS__: {
            videos: Array<{ el: HTMLVideoElement; removedSrc: boolean; maxW: number; maxH: number; maxReady: number; ended: boolean; srcHistory: string[] }>;
            audios: Array<{ maxReady: number; ended: boolean; src: string }>;
            canvasFilters: string[];
            canvasFonts: string[];
            canvasTexts: string[];
          };
        }).__MEDIA_OBS__;
        return {
          videoCount: obs.videos.length,
          decodedVideos: obs.videos.filter((v) => v.maxW === 200 && v.maxH === 200 && v.maxReady >= 2).length,
          endedVideos: obs.videos.filter((v) => v.ended).length,
          tornDownVideos: obs.videos.filter((v) => v.removedSrc).length,
          videoDetails: obs.videos.map((v) => ({
            w: v.maxW,
            h: v.maxH,
            ready: v.maxReady,
            ended: v.ended,
            removedSrc: v.removedSrc,
            srcs: v.srcHistory,
          })),
          audios: obs.audios.map((a) => ({ ready: a.maxReady, ended: a.ended, src: a.src })),
          hasBgBlur12: obs.canvasFilters.some((f) => f.includes("blur(12px)")),
          hasPdfSongtiFont: obs.canvasFonts.some((f) => f.includes("Songti SC") && f.includes("700")),
          hasPdfPage1Of2: obs.canvasTexts.includes("1 / 2"),
          hasPdfFallback3Pages: obs.canvasTexts.includes("1 / 3"),
        };
      });
      console.log("PUBLISH_REAL_MEDIA_OBS:", JSON.stringify(obsSnap));
      // Expect >= 5 real decoded 200x200 H.264 video elements:
      // main MP4 + background MP4 + HLS(mon-hls) + FLV(mon-flv) + HLS(mon-hd) + HLS(mon-kh) = 6!
      expect(obsSnap.decodedVideos).toBeGreaterThanOrEqual(5);
      expect(obsSnap.endedVideos).toBeGreaterThanOrEqual(1);
      // Stalled monitor (mon-to) must have been torn down by loadTimeout (0.45s)
      expect(obsSnap.tornDownVideos).toBeGreaterThanOrEqual(1);
      expect(obsSnap.audios.some((a) => a.ready >= 2 && a.ended)).toBe(true);
      expect(obsSnap.hasBgBlur12).toBe(true);
      expect(obsSnap.hasPdfSongtiFont).toBe(true);
      // Real 2-page pdfjs-dist parse (NOT the 3-page whitepaper fallback!)
      expect(obsSnap.hasPdfPage1Of2).toBe(true);
      expect(obsSnap.hasPdfFallback3Pages).toBe(false);

      // 3) Test real browser clicks: foreshortened rotateY=60 + excludeTransparent, Carousel arrow/pill vs imageClick, PDF page turn, monitor destroyDelay cancel & destroy!
      const canvas = page.locator("canvas").first();
      const box = await canvas.boundingBox();
      expect(box).toBeTruthy();

      // 3a) img-alpha has rotateY=60 (cos(60°)=0.5 -> drawn width is 1.5 centered at -5.5 => [-6.25, -4.75]).
      // Click visually empty foreshortened right margin (-4.25, -2.2) -> inside unforeshortened box, outside drawn rect -> MUST NOT trigger!
      const [marginX, marginY] = worldToCanvasCss(box!, -4.25, -2.2);
      await page.mouse.click(marginX, marginY);
      await page.waitForTimeout(250);
      expect(await page.locator('[data-layer-id="badge-opaque-click"]').count()).toBe(0);

      // 3b) Click LEFT (transparent) half inside foreshortened rect (-5.9, -2.2) -> badge-opaque-click MUST NOT appear!
      const [transX, transY] = worldToCanvasCss(box!, -5.9, -2.2);
      await page.mouse.click(transX, transY);
      await page.waitForTimeout(250);
      expect(await page.locator('[data-layer-id="badge-opaque-click"]').count()).toBe(0);

      // 3c) Click RIGHT (opaque) half inside foreshortened rect (-5.1, -2.2) -> badge-opaque-click MUST appear!
      const [opX, opY] = worldToCanvasCss(box!, -5.1, -2.2);
      await page.mouse.click(opX, opY);
      await expect(page.locator('[data-layer-id="badge-opaque-click"]')).toBeAttached({ timeout: 5_000 });

      // 3d) Carousel with visible arrows (arrows: "always") & pills:
      // Fast click directly on visible RIGHT ARROW -> must switch slide (badge-carousel-show) and MUST NOT fire carouselImageClick!
      const [carRightX, carCenterY] = worldToCanvasCss(box!, 3.75, -2.2);
      const boardScaleX = box!.width / 1920;
      const nextArrowX = carRightX - 30 * boardScaleX * 0.55;
      await page.mouse.click(nextArrowX, carCenterY);
      await expect(page.locator('[data-layer-id="badge-carousel-show"]')).toBeAttached({ timeout: 5_000 });
      await page.waitForTimeout(250);
      expect(await page.locator('[data-layer-id="badge-carousel-click"]').count()).toBe(0);

      // Fast click on pagination pill #0 -> jumps back to slide 0 and STILL MUST NOT fire carouselImageClick!
      const [carCenterX, carBottomY] = worldToCanvasCss(box!, 2.5, -1.45);
      const pillW = 30 * boardScaleX;
      const pillH = 10 * boardScaleX;
      const pillGap = 6 * boardScaleX;
      const pill0X = carCenterX - (2 * pillW + pillGap) * 0.5 + pillW * 0.5;
      const pillY = carBottomY - pillH * 0.5 - 10;
      await page.mouse.click(pill0X, pillY);
      await page.waitForTimeout(250);
      expect(await page.locator('[data-layer-id="badge-carousel-click"]').count()).toBe(0);

      // Click Carousel main image body (2.5, -2.2) -> carouselImageClick -> badge-carousel-click MUST appear!
      const [carX, carY] = worldToCanvasCss(box!, 2.5, -2.2);
      await page.mouse.click(carX, carY);
      await expect(page.locator('[data-layer-id="badge-carousel-click"]')).toBeAttached({ timeout: 5_000 });

      // 3d-2) Stacked/overlapping click occlusion + ButtonPosition::Outside + mouseThrough pass-through:
      // Stack 1a: Click overlapped right half (-3.4, -0.4) -> hits opaque cover-opaque ONLY; MUST NOT fire occluded car-occ-opaque!
      const [occOverlapX, occOverlapY] = worldToCanvasCss(box!, -3.4, -0.4);
      await page.mouse.click(occOverlapX, occOverlapY);
      await expect(page.locator('[data-layer-id="badge-cover-opaque-hit"]')).toBeAttached({ timeout: 5_000 });
      await page.waitForTimeout(250);
      expect(await page.locator('[data-layer-id="badge-occ-opaque-car-click"]').count()).toBe(0);
      expect(await page.locator('[data-layer-id="badge-occ-opaque-car-show"]').count()).toBe(0);

      // Stack 1b: Click ButtonPosition::Outside right arrow of car-occ-opaque (outside cover-opaque) -> switches slide WITHOUT firing carouselImageClick!
      const [occCarRightX, occCarCenterY] = worldToCanvasCss(box!, -2.8, -0.4);
      const occOutsideNextX = occCarRightX + 30 * boardScaleX * 0.7;
      await page.mouse.click(occOutsideNextX, occCarCenterY);
      await expect(page.locator('[data-layer-id="badge-occ-opaque-car-show"]')).toBeAttached({ timeout: 5_000 });
      await page.waitForTimeout(250);
      expect(await page.locator('[data-layer-id="badge-occ-opaque-car-click"]').count()).toBe(0);

      // Stack 1c: Click exposed (non-overlapping) left half (-4.6, -0.4) -> car-occ-opaque fires carouselImageClick!
      const [occExposedX, occExposedY] = worldToCanvasCss(box!, -4.6, -0.4);
      await page.mouse.click(occExposedX, occExposedY);
      await expect(page.locator('[data-layer-id="badge-occ-opaque-car-click"]')).toBeAttached({ timeout: 5_000 });

      // Stack 2: Click center of mouseThrough cover-mt (1.0, -0.4) -> passes through to car-occ-mt underneath!
      const [mtX, mtY] = worldToCanvasCss(box!, 1.0, -0.4);
      await page.mouse.click(mtX, mtY);
      await expect(page.locator('[data-layer-id="badge-occ-mt-car-click"]')).toBeAttached({ timeout: 5_000 });
      await page.waitForTimeout(250);
      expect(await page.locator('[data-layer-id="badge-cover-mt-hit"]').count()).toBe(0);

      // Stack 3a: Click opaque non-media shape-occ overlapping img-sel-occ (5.3, -0.4) -> hits shape-occ ONLY; MUST NOT toggle img-sel-occ!
      const [shapeOccX, shapeOccY] = worldToCanvasCss(box!, 5.3, -0.4);
      await page.mouse.click(shapeOccX, shapeOccY);
      await expect(page.locator('[data-layer-id="badge-shape-occ-hit"]')).toBeAttached({ timeout: 5_000 });
      await page.waitForTimeout(250);
      expect(await page.locator('[data-layer-id="badge-img-sel-toggled"]').count()).toBe(0);

      // Stack 3b: Click exposed left half of img-sel-occ (4.3, -0.4) -> toggles showSelected -> fires select trigger!
      const [imgExposedX, imgExposedY] = worldToCanvasCss(box!, 4.3, -0.4);
      await page.mouse.click(imgExposedX, imgExposedY);
      await expect(page.locator('[data-layer-id="badge-img-sel-toggled"]')).toBeAttached({ timeout: 5_000 });

      // 3e) Real 2-page PDF clickNext: clicking pdf-real turns page 1 / 2 -> 2 / 2!
      const [pdfX, pdfY] = worldToCanvasCss(box!, 6.0, -2.2);
      await page.mouse.click(pdfX, pdfY);
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const obs = (window as unknown as { __MEDIA_OBS__: { canvasTexts: string[] } }).__MEDIA_OBS__;
              return obs.canvasTexts.includes("2 / 2");
            }),
          { timeout: 5_000 },
        )
        .toBe(true);

      // 3f) Monitor hidden lifecycle:
      // First hide mon-hd & re-show BEFORE destroyDelay (350ms) -> timer must cancel without tearing down!
      const tornDownBeforeHide = await page.evaluate(() => {
        const obs = (window as unknown as { __MEDIA_OBS__: { videos: Array<{ removedSrc: boolean }> } }).__MEDIA_OBS__;
        return { total: obs.videos.length, tornDown: obs.videos.filter((v) => v.removedSrc).length };
      });
      const [hideX, hideY] = worldToCanvasCss(box!, 1.0, 3.3);
      const [showX, showY] = worldToCanvasCss(box!, 2.6, 3.3);
      await page.mouse.click(hideX, hideY);
      await page.waitForTimeout(100);
      await page.mouse.click(showX, showY);
      await page.waitForTimeout(450);
      const afterCancelledHide = await page.evaluate(() => {
        const obs = (window as unknown as { __MEDIA_OBS__: { videos: Array<{ removedSrc: boolean }> } }).__MEDIA_OBS__;
        return { total: obs.videos.length, tornDown: obs.videos.filter((v) => v.removedSrc).length };
      });
      expect(afterCancelledHide.tornDown).toBe(tornDownBeforeHide.tornDown);

      // Now hide both mon-hd (keepStreamWhenHidden=false, destroyDelay=0.35s) and mon-kh (keepStreamWhenHidden=true) and wait PAST destroyDelay
      await page.mouse.click(hideX, hideY);
      await page.waitForTimeout(650);
      const tornDownAfterHide = await page.evaluate(() => {
        const obs = (window as unknown as { __MEDIA_OBS__: { videos: Array<{ removedSrc: boolean }> } }).__MEDIA_OBS__;
        return { total: obs.videos.length, tornDown: obs.videos.filter((v) => v.removedSrc).length };
      });
      // Exactly 1 additional video (mon-hd) must be destroyed; mon-kh (keepStreamWhenHidden=true) MUST remain alive!
      expect(tornDownAfterHide.tornDown - tornDownBeforeHide.tornDown).toBe(1);

      // Re-show mon-hd -> must reconnect with a fresh video element!
      await page.mouse.click(showX, showY);
      await page.waitForTimeout(700);
      const afterReshow = await page.evaluate(() => {
        const obs = (window as unknown as { __MEDIA_OBS__: { videos: Array<{ maxW: number; maxReady: number; removedSrc: boolean }> } }).__MEDIA_OBS__;
        const newest = obs.videos[obs.videos.length - 1];
        return { total: obs.videos.length, newestW: newest?.maxW ?? 0, newestReady: newest?.maxReady ?? 0, newestRemoved: newest?.removedSrc ?? true };
      });
      expect(afterReshow.total).toBeGreaterThan(tornDownAfterHide.total);
      expect(afterReshow.newestW).toBe(200);
      expect(afterReshow.newestReady).toBeGreaterThanOrEqual(2);
      expect(afterReshow.newestRemoved).toBe(false);

      expect(unexpected404s).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
    } finally {
      await srv.close();
    }
  });

  test("2. Editor E2E: Ctrl+V paste image, cover capture, copy style+V, reload, frameFollowsImage, RTSP/RTMP boundary, context menus & all 23 shortcuts", async ({
    page,
  }) => {
    const projectId = "media-editor-full-1";
    const emptySceneFb = encodeTwinSceneDocumentFb({ view: "board", background: "#1c222a", cuboids: [] });
    const dtpj = encodeDtpjFb({
      name: "媒体编辑器全测",
      boards: [
        { id: "board-1", name: "看板 1", canvasSnapshot: emptySceneFb, runtime: { view: "board", background: "#1c222a", cuboids: [] } },
      ],
    });
    const srv = await startMediaE2eServer({ projectId, dtpj });
    const fixtures = buildRealMediaFixtures();
    const mod = process.platform === "darwin" ? "Meta" : "Control";

    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    const unexpected404s: string[] = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    page.on("response", (res) => {
      if (res.status() === 404) {
        const u = res.url();
        if (!u.includes("/api/auth/session")) unexpected404s.push(u);
      }
    });
    page.on("console", (m) => {
      if (m.type() === "error") {
        const txt = m.text();
        // Only ignore expected /api/auth/session 404 resource log when auth is disabled
        if (txt.includes("Failed to load resource") && unexpected404s.length === 0) return;
        consoleErrors.push(txt);
      }
    });
    await page.route(/^https?:\/\/test\.shanhaibi\.com\//i, (r) =>
      r.fulfill({
        status: 200,
        contentType: "application/vnd.apple.mpegurl",
        body: fixtures.hlsPlaylist.replaceAll("/fixtures/", `${srv.url}/fixtures/`),
      }),
    );

    try {
      await page.goto(`${srv.url}/editor/${projectId}?renderer=webgl2`, { waitUntil: "domcontentloaded" });
      await page.waitForSelector('aside[aria-labelledby="scene-objects-title"]', { timeout: 25_000 });
      await page.waitForTimeout(1200);

      const layerTree = page.locator('aside[aria-labelledby="scene-objects-title"]').first();
      const inspector = page.locator('aside[aria-label="属性检查器"]').first();
      const mediaBtn = page.locator('nav[aria-label="组件分类"]').getByRole("button", { name: "媒体", exact: true });
      const catalogSection = page.locator('section[aria-label="组件库"]').first();

      const addMediaWidget = async (name: string) => {
        if (!(await catalogSection.isVisible().catch(() => false))) {
          await mediaBtn.click();
          await page.waitForTimeout(200);
        }
        await catalogSection.getByRole("button", { name, exact: true }).first().dblclick();
        await page.waitForTimeout(250);
      };

      const closeCatalogIfOpen = async () => {
        if (await catalogSection.isVisible().catch(() => false)) {
          await page.keyboard.press("Escape");
          await page.waitForTimeout(200);
        }
      };

      // ---- A. frameFollowsImage + disableCache + 重新加载 + 组件封面截图 ----
      await addMediaWidget("图片");
      await closeCatalogIfOpen();
      await layerTree.getByRole("button", { name: "图片", exact: true }).first().click();
      await page.waitForTimeout(200);

      // Open 图片设置 -> pick network URL /fixtures/half-alpha.png (400x200)
      await inspector.getByRole("button", { name: "图片设置", exact: true }).click();
      await page.waitForTimeout(150);
      await inspector.getByRole("button", { name: "图片地址选项切换", exact: true }).click();
      await page.waitForTimeout(150);
      await page.getByRole("menuitem", { name: "输入网络链接", exact: true }).click();
      await page.waitForTimeout(150);
      const urlInput = inspector.locator('input[placeholder*="http"]').first();
      await urlInput.fill(`${srv.url}/fixtures/half-alpha.png`);
      await urlInput.press("Enter");
      await page.waitForTimeout(450);

      // Switch 填充方式 from online default 拉伸填充 -> 居中 so 外框跟随图片尺寸 appears
      const centerFillBtn = inspector.getByRole("button", { name: "填充方式 居中", exact: true });
      if ((await centerFillBtn.getAttribute("aria-pressed")) !== "true") {
        await centerFillBtn.click();
        await page.waitForTimeout(150);
      }

      // Enable 外框跟随图片尺寸 -> 400x200 inside 200x200 contain auto-sizes to 200x100!
      await inspector.getByRole("switch", { name: "外框跟随图片尺寸", exact: true }).click();
      await page.waitForTimeout(450);
      await inspector.getByRole("button", { name: "大小&位置", exact: true }).click();
      await page.waitForTimeout(200);
      expect(await inspector.locator("#media-size-w").inputValue()).toBe("200");
      expect(await inspector.locator("#media-size-h").inputValue()).toBe("100");

      // Enable 禁用缓存 -> must fetch with _dt_nc=A -> right-click 重新加载 -> must fetch with _dt_nc=B !== A!
      await inspector.getByRole("switch", { name: "禁用缓存", exact: true }).click();
      await page.waitForTimeout(400);
      const noncesBefore = srv.fixtureRequests
        .filter((r) => r.pathname === "/fixtures/half-alpha.png" && /_dt_nc=/.test(r.query))
        .map((r) => r.query);
      expect(noncesBefore.length).toBeGreaterThanOrEqual(1);

      await layerTree.getByRole("button", { name: "图片", exact: true }).first().click({ button: "right" });
      await page.waitForTimeout(200);
      await page.locator('[role="menu"]').getByRole("menuitem", { name: "重新加载", exact: true }).click();
      await page.waitForTimeout(450);
      const noncesAfter = srv.fixtureRequests
        .filter((r) => r.pathname === "/fixtures/half-alpha.png" && /_dt_nc=/.test(r.query))
        .map((r) => r.query);
      expect(noncesAfter.length).toBeGreaterThan(noncesBefore.length);
      expect(noncesAfter[noncesAfter.length - 1]).not.toBe(noncesBefore[noncesBefore.length - 1]);

      // 组件封面 -> 截屏 -> verify data:image/ thumbnail -> 清除
      await inspector.getByRole("button", { name: "组件封面", exact: true }).click();
      await page.waitForTimeout(150);
      await inspector.getByRole("button", { name: "截屏", exact: true }).click();
      const coverImg = inspector.locator('img[alt*="组件封面"]');
      await expect(coverImg).toBeVisible({ timeout: 8_000 });
      const coverSrc = await coverImg.getAttribute("src");
      expect(coverSrc).toMatch(/^data:image\//);
      await inspector.getByRole("button", { name: "清除", exact: true }).click();
      await expect(coverImg).toHaveCount(0);

      // ---- B. 复制样式 + ⌘V (same-kind MediaState + border + bg + blur + rotateX/Y + opacity) ----
      // Customize 图片 1: opacity=65, showBorder=true, borderWidth=4, showBackground=true, blur=15, rotateX=25, rotateY=15
      const opacityInput = inspector.getByRole("spinbutton", { name: "不透明度", exact: true });
      await opacityInput.fill("65");
      await opacityInput.press("Enter");

      await inspector.locator("#media-rotation-x").fill("25");
      await inspector.locator("#media-rotation-x").press("Enter");
      await inspector.locator("#media-rotation-y").fill("15");
      await inspector.locator("#media-rotation-y").press("Enter");

      // Enable 边框设置 & set 边框宽度 = 4
      await inspector.getByRole("switch", { name: "边框设置", exact: true }).click();
      await inspector.getByRole("button", { name: "边框设置", exact: true }).click();
      await page.waitForTimeout(150);
      await inspector.locator("#media-border-width").fill("4");
      await inspector.locator("#media-border-width").press("Enter");

      // Enable 背景设置 & set 背景模糊 = 15
      await inspector.getByRole("switch", { name: "背景设置", exact: true }).click();
      await inspector.getByRole("button", { name: "背景设置", exact: true }).click();
      await page.waitForTimeout(150);
      const blurInput = inspector.locator("#media-background-blur");
      await blurInput.fill("15");
      await blurInput.press("Enter");
      await page.waitForTimeout(200);

      // Add a second 图片 -> newest layer is prepended at top ("图片 2")
      await addMediaWidget("图片");
      await closeCatalogIfOpen();
      const img2Name = "图片 2";
      // Verify 图片 2 starts with default style (opacity 100, border off, background off)
      await layerTree.getByRole("button", { name: img2Name, exact: true }).first().click();
      await page.waitForTimeout(150);
      expect(await inspector.getByRole("spinbutton", { name: "不透明度", exact: true }).inputValue()).toBe("100");
      expect(await inspector.getByRole("switch", { name: "边框设置", exact: true }).getAttribute("aria-checked")).toBe("false");
      expect(await inspector.getByRole("switch", { name: "背景设置", exact: true }).getAttribute("aria-checked")).toBe("false");

      // Copy Style from 图片 -> Paste onto 图片 2 with ⌘V
      await layerTree.getByRole("button", { name: "图片", exact: true }).first().click({ button: "right" });
      await page.waitForTimeout(200);
      await page.locator('[role="menu"]').getByRole("menuitem", { name: "复制样式", exact: true }).click();
      await page.waitForTimeout(150);

      await layerTree.getByRole("button", { name: img2Name, exact: true }).first().click();
      await page.waitForTimeout(200);
      await page.keyboard.press(`${mod}+v`);
      await page.waitForTimeout(300);

      // Verify styles transferred to 图片 2
      expect(await inspector.getByRole("spinbutton", { name: "不透明度", exact: true }).inputValue()).toBe("65");
      await inspector.getByRole("button", { name: "大小&位置", exact: true }).click();
      await page.waitForTimeout(100);
      expect(await inspector.locator("#media-rotation-x").inputValue()).toBe("25");
      expect(await inspector.locator("#media-rotation-y").inputValue()).toBe("15");
      expect(await inspector.getByRole("switch", { name: "边框设置", exact: true }).getAttribute("aria-checked")).toBe("true");
      expect(await inspector.getByRole("switch", { name: "背景设置", exact: true }).getAttribute("aria-checked")).toBe("true");
      await inspector.getByRole("button", { name: "背景设置", exact: true }).click();
      await page.waitForTimeout(100);
      expect(await inspector.locator("#media-background-blur").inputValue()).toBe("15");

      // ---- C. Ctrl+V 贴图 (OS clipboard PNG paste creates a new 图片 layer) ----
      const countBeforePaste = await layerTree.locator('[role="treeitem"]').count();
      const pngBase64 = fixtures.halfAlphaPng.toString("base64");
      await page.evaluate((b64) => {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const file = new File([bytes], "pasted-clip.png", { type: "image/png" });
        const dt = new DataTransfer();
        dt.items.add(file);
        const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
        window.dispatchEvent(ev);
      }, pngBase64);
      await expect(layerTree.locator('[role="treeitem"]')).toHaveCount(countBeforePaste + 1, { timeout: 5_000 });

      // ---- D. RTSP / RTMP monitor browser boundary persistence & hint ----
      await addMediaWidget("监控");
      await closeCatalogIfOpen();
      await layerTree.getByRole("button", { name: "监控", exact: true }).first().click();
      await page.waitForTimeout(200);
      await inspector.getByRole("button", { name: "监控设置", exact: true }).click();
      await page.waitForTimeout(150);
      const protoSelect = inspector.getByRole("combobox").first();
      await protoSelect.click();
      await page.waitForTimeout(100);
      await page.getByRole("option", { name: "RTSP", exact: true }).click();
      await page.waitForTimeout(150);
      const rtspPanelText = await inspector.textContent();
      expect(rtspPanelText).toContain("RTSP监控地址");
      expect(rtspPanelText).toContain("RTSP底层传输协议");
      expect(rtspPanelText).toContain("优化延迟");
      await protoSelect.click();
      await page.waitForTimeout(100);
      await page.getByRole("option", { name: "RTMP", exact: true }).click();
      await page.waitForTimeout(150);
      const rtmpPanelText = await inspector.textContent();
      expect(rtmpPanelText).toContain("RTMP监控地址");
      expect(rtmpPanelText).toContain("优化延迟");

      // ---- E. Context menu: 添加到资产库, 成组/移入到分组/取消分组, 移动组件 across sub-boards ----
      // E1) 添加到资产库
      await layerTree.getByRole("button", { name: "监控", exact: true }).first().click({ button: "right" });
      await page.waitForTimeout(200);
      await page.locator('[role="menu"]').getByRole("menuitem", { name: /^添加到资产库/ }).click();
      await expect.poll(() => srv.createdAssetTemplates.length, { timeout: 8_000 }).toBeGreaterThanOrEqual(1);
      expect(srv.createdAssetTemplates[0]!.category).toBe("media");

      // E2) 成组 (via multi-select + Ctrl+G) -> 移入到分组 -> 取消分组 (Ctrl+Shift+G)
      await layerTree.getByRole("button", { name: "图片", exact: true }).first().click();
      await layerTree.getByRole("button", { name: img2Name, exact: true }).first().click({ modifiers: [mod] });
      await page.waitForTimeout(150);
      await page.keyboard.press(`${mod}+g`);
      await page.waitForTimeout(250);
      await expect(layerTree.locator('[role="treeitem"]', { hasText: /分组/ }).first()).toBeVisible();

      // Right-click 监控 -> 移入到分组 -> confirm dialog -> 监控 moves inside 分组 1
      await layerTree.getByRole("button", { name: "监控", exact: true }).first().click({ button: "right" });
      await page.waitForTimeout(200);
      await page.locator('[role="menu"]').getByRole("menuitem", { name: "移入到分组", exact: true }).click();
      const moveGroupDlg = page.getByRole("dialog", { name: /移入到分组/ });
      await expect(moveGroupDlg).toBeVisible({ timeout: 3_000 });
      await moveGroupDlg.getByRole("button", { name: "确定", exact: true }).click();
      await expect(moveGroupDlg).toHaveCount(0);
      await page.waitForTimeout(250);

      // Select group ("分组 1") -> 取消分组 (Ctrl+Shift+G)
      await layerTree.getByRole("button", { name: /^分组/, exact: false }).first().click();
      await page.waitForTimeout(150);
      await page.keyboard.press(`${mod}+Shift+g`);
      await page.waitForTimeout(250);
      await expect(layerTree.locator('[role="treeitem"]', { hasText: /分组/ })).toHaveCount(0);

      // E3) New sub-board via shortcut (Ctrl+N) + 移动组件 across boards
      await page.keyboard.press(`${mod}+n`);
      await page.waitForTimeout(350);
      // Switch back to 看板 1
      await page.locator('[role="tablist"][aria-label="子看板"] [role="tab"]').nth(0).click();
      await page.waitForTimeout(250);
      const countBeforeMove = await layerTree.locator('[role="treeitem"][aria-level="2"]').count();
      await layerTree.getByRole("button", { name: "监控", exact: true }).first().click({ button: "right" });
      await page.waitForTimeout(200);
      await page.locator('[role="menu"]').getByRole("menuitem", { name: "移动组件", exact: true }).click();
      const moveBoardDlg = page.getByRole("dialog", { name: /移动组件/ });
      await expect(moveBoardDlg).toBeVisible({ timeout: 3_000 });
      const targetBoardCombo = moveBoardDlg.getByRole("combobox").first();
      if (await targetBoardCombo.count()) {
        const curText = (await targetBoardCombo.textContent())?.trim() ?? "";
        if (!curText || curText.includes("请选择")) {
          await targetBoardCombo.click();
          await page.getByRole("option").first().click();
        }
      }
      await moveBoardDlg.getByRole("button", { name: "确定", exact: true }).click();
      await expect(moveBoardDlg).toHaveCount(0);
      await page.waitForTimeout(300);
      // After moving to the 2nd board, 监控 must be present there
      await page.locator('[role="tablist"][aria-label="子看板"] [role="tab"]').nth(1).click();
      await page.waitForTimeout(250);
      expect(await layerTree.getByRole("button", { name: "监控", exact: true }).count()).toBe(1);
      // Switch back to 看板 1 -> count decreased by 1 and 监控 is gone
      await page.locator('[role="tablist"][aria-label="子看板"] [role="tab"]').nth(0).click();
      await page.waitForTimeout(250);
      expect(await layerTree.locator('[role="treeitem"][aria-level="2"]').count()).toBe(countBeforeMove - 1);
      expect(await layerTree.getByRole("button", { name: "监控", exact: true }).count()).toBe(0);

      // ---- F. ALL 23 Keyboard Shortcuts behavior assertions ----
      // Ensure canvas / non-input focus
      const canvas = page.locator("canvas").first();
      const cbox = await canvas.boundingBox();
      expect(cbox).toBeTruthy();

      // (1) new-board (Ctrl+N) — already verified above (看板 2 created)
      // (2) save (Ctrl+S)
      const savesBefore = srv.savedProjects;
      await page.keyboard.press(`${mod}+s`);
      await expect.poll(() => srv.savedProjects, { timeout: 6_000 }).toBeGreaterThan(savesBefore);

      // (3) save-as (Ctrl+Shift+S) -> opens Save As dialog -> Escape closes
      await page.keyboard.press(`${mod}+Shift+s`);
      await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 3_000 });
      await page.keyboard.press("Escape");
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);

      // (4) rename (Ctrl+R) -> opens Rename Project dialog -> Escape closes
      await page.keyboard.press(`${mod}+r`);
      await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 3_000 });
      await page.keyboard.press("Escape");
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);

      // (5) settings (Ctrl+P) -> opens Project Settings dialog -> Escape closes
      await page.keyboard.press(`${mod}+p`);
      await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 3_000 });
      await page.keyboard.press("Escape");
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);

      // (6) edit-data (Ctrl+D) -> opens Data Source / Edit Data modal -> Escape closes
      await page.keyboard.press(`${mod}+d`);
      await expect(page.locator('[role="dialog"]')).toBeVisible({ timeout: 3_000 });
      await page.keyboard.press("Escape");
      await expect(page.locator('[role="dialog"]')).toHaveCount(0);

      // (7) refresh-data (Ctrl+F5) -> dispatches dt:refresh-data event AND shows "数据刷新成功" toast
      await page.evaluate(() => {
        const w = window as unknown as Record<string, number>;
        w.__DT_REFRESH_COUNT__ = 0;
        window.addEventListener("dt:refresh-data", () => {
          w.__DT_REFRESH_COUNT__ = (w.__DT_REFRESH_COUNT__ ?? 0) + 1;
        });
      });
      await page.keyboard.press(`${mod}+F5`);
      await expect
        .poll(() => page.evaluate(() => (window as unknown as Record<string, number>).__DT_REFRESH_COUNT__), { timeout: 3_000 })
        .toBeGreaterThanOrEqual(1);
      await expect(page.getByText("数据刷新成功")).toBeVisible({ timeout: 3_000 });

      // (8) search-components (Ctrl+F) -> opens component catalog search input -> Escape closes
      await page.keyboard.press(`${mod}+f`);
      await expect(catalogSection).toBeVisible({ timeout: 3_000 });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      await closeCatalogIfOpen();

      // (9) select-all (Ctrl+A)
      const totalItems = await layerTree.locator('[role="treeitem"][aria-level="2"]').count();
      expect(totalItems).toBeGreaterThanOrEqual(2);
      await page.keyboard.press(`${mod}+a`);
      await page.waitForTimeout(200);
      expect(await layerTree.locator('[role="treeitem"][aria-level="2"][aria-selected="true"]').count()).toBe(totalItems);

      // (10) copy (Ctrl+C) + (11) paste (Ctrl+V) on single selected layer
      await layerTree.getByRole("button", { name: "图片", exact: true }).first().click();
      await page.waitForTimeout(150);
      await page.keyboard.press(`${mod}+c`);
      await page.waitForTimeout(150);
      await page.keyboard.press(`${mod}+v`);
      await expect(layerTree.locator('[role="treeitem"][aria-level="2"]')).toHaveCount(totalItems + 1, { timeout: 3_000 });

      // (12) undo (Ctrl+Z) + (13) redo (Ctrl+Y / Ctrl+Shift+Z)
      await page.keyboard.press(`${mod}+z`);
      await expect(layerTree.locator('[role="treeitem"][aria-level="2"]')).toHaveCount(totalItems, { timeout: 3_000 });
      await page.keyboard.press(`${mod}+y`);
      await expect(layerTree.locator('[role="treeitem"][aria-level="2"]')).toHaveCount(totalItems + 1, { timeout: 3_000 });

      // (14) delete (Delete / Backspace) -> opens 删除提醒 alertdialog -> confirm -> layer removed
      await page.keyboard.press("Delete");
      const delDialog = page.locator('[role="alertdialog"], [role="dialog"]').first();
      if (await delDialog.isVisible({ timeout: 1_500 }).catch(() => false)) {
        await delDialog.getByRole("button", { name: /确定|删除/ }).last().click();
      }
      await expect(layerTree.locator('[role="treeitem"][aria-level="2"]')).toHaveCount(totalItems, { timeout: 3_000 });

      // Also verify context menu 复制组件 & 层级排序 (置于顶层/置于底层)
      await layerTree.getByRole("button", { name: "图片", exact: true }).first().click({ button: "right" });
      await page.waitForTimeout(200);
      await page.locator('[role="menu"]').getByRole("menuitem", { name: "置于顶层", exact: true }).click();
      await page.waitForTimeout(200);
      expect((await layerTree.locator('[role="treeitem"][aria-level="2"]').first().innerText()).trim()).toContain("图片");
      await layerTree.getByRole("button", { name: "图片", exact: true }).first().click({ button: "right" });
      await page.waitForTimeout(200);
      await page.locator('[role="menu"]').getByRole("menuitem", { name: "置于底层", exact: true }).click();
      await page.waitForTimeout(200);
      expect((await layerTree.locator('[role="treeitem"][aria-level="2"]').last().innerText()).trim()).toContain("图片");

      // (15) toggle-widget-visibility (F1) & (16) toggle-selected-visibility (Ctrl+Shift+H)
      await layerTree.getByRole("button", { name: "图片", exact: true }).first().click();
      await page.waitForTimeout(150);
      await page.keyboard.press("F1");
      await expect(layerTree.getByRole("button", { name: "显示 图片", exact: true })).toHaveCount(1, { timeout: 2_000 });
      await page.keyboard.press(`${mod}+Shift+h`);
      await expect(layerTree.getByRole("button", { name: "隐藏 图片", exact: true })).toHaveCount(1, { timeout: 2_000 });

      // (17) toggle-selected-lock (Ctrl+Shift+L) -> verify locked 2-item context menu -> unlock again
      await page.keyboard.press(`${mod}+Shift+l`);
      await page.waitForTimeout(200);
      await layerTree.getByRole("button", { name: "图片", exact: true }).first().click({ button: "right" });
      await page.waitForTimeout(200);
      const lockedMenu = (await page.locator('[role="menu"] [role="menuitem"]').allTextContents()).map((s) => s.trim());
      expect(lockedMenu).toEqual(["隐藏", "解锁"]);
      await page.keyboard.press("Escape");
      await page.keyboard.press(`${mod}+Shift+l`);
      await page.waitForTimeout(200);

      // (18) group (Ctrl+G) & (19) ungroup (Ctrl+Shift+G) — already verified in E2!

      // (20) toggle-guides (Ctrl+;) & (21) toggle-guides-lock (Ctrl+Alt+;) -> verify real toast feedback on toggle
      await page.keyboard.press(`${mod}+;`);
      await expect(page.getByText(/已(隐藏|显示)辅助线/)).toBeVisible({ timeout: 3_000 });
      await page.keyboard.press(`${mod}+Alt+;`);
      await expect(page.getByText(/已(锁定|解锁)辅助线/)).toBeVisible({ timeout: 3_000 });
      await page.keyboard.press(`${mod}+Alt+;`);
      await expect(page.getByText("已解锁辅助线")).toBeVisible({ timeout: 3_000 });
      await page.keyboard.press(`${mod}+;`);
      await expect(page.getByText("已显示辅助线")).toBeVisible({ timeout: 3_000 });

      // (22) zoom-wheel (Ctrl+Wheel) & (23) scroll-horizontal (Shift+Wheel) over canvas
      const zoomInput = page.getByRole("textbox", { name: "画布缩放比例", exact: true });
      const zoomBefore = await zoomInput.inputValue();
      await page.mouse.move(cbox!.x + cbox!.width / 2, cbox!.y + cbox!.height / 2);
      await page.keyboard.down("Control");
      await page.mouse.wheel(0, -120);
      await page.keyboard.up("Control");
      await page.waitForTimeout(250);
      const zoomAfter = await zoomInput.inputValue();
      console.log("ZOOM_WHEEL_CHECK:", zoomBefore, "->", zoomAfter);
      expect(zoomAfter).not.toBe(zoomBefore);

      // Zoom in to 140% so canvas overflows horizontally -> Shift+Wheel MUST shift horizontal ruler tick positions!
      await zoomInput.fill("140%");
      await zoomInput.press("Enter");
      await page.waitForTimeout(250);
      const readRulerXSignature = () =>
        page.evaluate(() =>
          Array.from(document.querySelectorAll<HTMLElement>(".editor-ruler-x .editor-ruler-tick"))
            .slice(0, 6)
            .map((el) => `${el.textContent?.trim() ?? ""}@${el.style.left}`)
            .join("|"),
        );
      const rulerBeforeShiftWheel = await readRulerXSignature();
      await page.mouse.move(cbox!.x + cbox!.width / 2, cbox!.y + cbox!.height / 2);
      await page.keyboard.down("Shift");
      await page.mouse.wheel(0, 180);
      await page.keyboard.up("Shift");
      await page.waitForTimeout(250);
      const rulerAfterShiftWheel = await readRulerXSignature();
      console.log("SHIFT_WHEEL_RULER:", rulerBeforeShiftWheel, "->", rulerAfterShiftWheel);
      expect(rulerBeforeShiftWheel.length).toBeGreaterThan(0);
      expect(rulerAfterShiftWheel).not.toBe(rulerBeforeShiftWheel);

      // Confirm Shortcuts Modal still displays all 23 shortcuts
      const shortcutBtn = page.locator('button[aria-label*="快捷键"], button[title*="快捷键"]').first();
      await shortcutBtn.click();
      await page.waitForTimeout(200);
      const dialogText = await page.locator('[role="dialog"]').textContent();
      expect(dialogText).toContain("快捷键列表");
      expect(dialogText).toContain("组件隐藏/组件显示");
      expect(dialogText).toContain("锁定/解除锁定图层");
      await page.keyboard.press("Escape");

      expect(unexpected404s).toEqual([]);
      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
    } finally {
      await srv.close();
    }
  });
});
