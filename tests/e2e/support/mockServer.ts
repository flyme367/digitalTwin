import crypto from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { PNG } from "pngjs";
import { WebSocketServer, type WebSocket } from "ws";
import {
  DTDF_FILE_IDENTIFIER,
  E2E_MOCK_FILE_IDENTIFIER,
  FLATBUFFERS_CONTENT_TYPE,
  createTruncatedCorruptMockFbBuffer,
  decodeDataFeedFb,
  decodeMockQueryRequestFb,
  decodeMockWebhookFb,
  encodeDataFeedFb,
  encodeMockAckFb,
  encodeMockErrorFb,
  encodeMockRequestsFb,
  encodeMockWebhookListFb,
  type DataValueTs,
  type MockHeaderInput,
  type MockKeyValueInput,
  type MockRequestLogEntryData,
  type MockWebhookEventData,
} from "./flatbuffersWire";

export interface RecordedMockRequest {
  method: string;
  path: string;
  url: string;
  query: Record<string, string>;
  headers: Record<string, string | string[] | undefined>;
  bodyBytes: number[];
  timestampMs: number;
}

export interface WebhookEvent {
  receivedAtMs: number;
  headers: Record<string, string | string[] | undefined>;
  fields: MockKeyValueInput[];
  rawBytes: number[];
}

export interface MockServerHandle {
  mockUrl: string;
  wsMockUrl: string;
  wsJsonPushUrl: string;
  wsJsonPullUrl: string;
  port: number;
  stop: () => Promise<void>;
}

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, Accept, X-Requested-With, X-Custom-Header, X-Webhook-Secret, X-Hub-Signature-256",
  "Access-Control-Max-Age": "86400",
};

function sendFlatBuffers(
  res: ServerResponse,
  statusCode: number,
  bytes: Uint8Array,
): void {
  const body = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  res.writeHead(statusCode, {
    ...CORS_HEADERS,
    "Content-Type": FLATBUFFERS_CONTENT_TYPE,
    "Content-Length": String(body.length),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function sendText(
  res: ServerResponse,
  statusCode: number,
  contentType: string,
  body: string,
): void {
  res.writeHead(statusCode, {
    ...CORS_HEADERS,
    "Content-Type": contentType,
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  sendText(res, statusCode, "application/json; charset=utf-8", JSON.stringify(data));
}

function parseEchoBody(
  bodyBuf: Buffer,
  contentTypeHeader: string | string[] | undefined,
): unknown {
  const rawStr = bodyBuf.toString("utf8");
  const ct = (Array.isArray(contentTypeHeader) ? contentTypeHeader[0] : contentTypeHeader) ?? "";
  const lowerCt = ct.toLowerCase();

  if (lowerCt.includes("application/x-www-form-urlencoded")) {
    return Object.fromEntries(new URLSearchParams(rawStr).entries());
  }

  if (lowerCt.includes("multipart/form-data")) {
    const boundaryMatch = ct.match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
    const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2];
    if (boundary) {
      const out: Record<string, string> = {};
      const parts = rawStr.split(`--${boundary}`);
      for (const part of parts) {
        if (!part || part === "--" || part === "--\r\n") continue;
        const headerEnd = part.indexOf("\r\n\r\n");
        if (headerEnd === -1) continue;
        const headerBlock = part.slice(0, headerEnd);
        const nameMatch = headerBlock.match(/name="([^"]+)"/);
        if (!nameMatch?.[1]) continue;
        let value = part.slice(headerEnd + 4);
        if (value.endsWith("\r\n")) {
          value = value.slice(0, -2);
        }
        out[nameMatch[1]] = value;
      }
      return out;
    }
  }

  if (!rawStr.trim()) {
    return null;
  }

  try {
    return JSON.parse(rawStr);
  } catch {
    return rawStr;
  }
}

function hasInfluxAuth(req: IncomingMessage): boolean {
  const auth = typeof req.headers.authorization === "string" ? req.headers.authorization.trim() : "";
  if (auth.startsWith("Bearer ") && auth.slice(7).trim().length > 0) return true;
  if (auth.startsWith("Token ") && auth.slice(6).trim().length > 0) return true;
  return false;
}

function sendBinary(
  res: ServerResponse,
  statusCode: number,
  contentType: string,
  body: Buffer,
): void {
  res.writeHead(statusCode, {
    ...CORS_HEADERS,
    "Content-Type": contentType,
    "Content-Length": String(body.length),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

const REAL_MOCK_GLB_PATH = path.resolve(
  __dirname,
  "..",
  "..",
  "..",
  "backend\u200c",
  "kits",
  "assets",
  "238e34b77b6781b897c95bc16d40c9e2d0049312a5766d44c72b576f53a8a268.glb",
);

let cachedMockGlb: Buffer | null = null;
function loadRealMockGlb(): Buffer {
  if (!cachedMockGlb) {
    cachedMockGlb = fs.readFileSync(REAL_MOCK_GLB_PATH);
  }
  return cachedMockGlb;
}

function generateGisTilePng(z: number, x: number, y: number): Buffer {
  const size = 64;
  const png = new PNG({ width: size, height: size });
  const baseR = (z * 47 + x * 73 + 31) & 0xff;
  const baseG = (x * 59 + y * 83 + 67) & 0xff;
  const baseB = (y * 61 + z * 37 + 113) & 0xff;

  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      const idx = (py * size + px) * 4;
      const isBorder = px === 0 || py === 0 || px === size - 1 || py === size - 1;
      const isChecker = ((px >> 3) ^ (py >> 3)) & 1;
      const delta = isBorder ? 48 : isChecker ? 18 : -14;
      png.data[idx] = Math.max(0, Math.min(255, baseR + delta));
      png.data[idx + 1] = Math.max(0, Math.min(255, baseG + delta));
      png.data[idx + 2] = Math.max(0, Math.min(255, baseB + delta));
      png.data[idx + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

function buildWmtsCapabilitiesXml(origin: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<Capabilities xmlns="http://www.opengis.net/wmts/1.0" xmlns:ows="http://www.opengis.net/ows/1.1" version="1.0.0">
  <ows:ServiceIdentification>
    <ows:Title>DigitalTwin E2E Mock WMTS</ows:Title>
    <ows:ServiceType>OGC WMTS</ows:ServiceType>
    <ows:ServiceTypeVersion>1.0.0</ows:ServiceTypeVersion>
  </ows:ServiceIdentification>
  <Contents>
    <Layer>
      <ows:Title>e2e-base-imagery</ows:Title>
      <ows:Identifier>e2e-base</ows:Identifier>
      <WGS84BoundingBox>
        <ows:LowerCorner>-180 -85.05112878</ows:LowerCorner>
        <ows:UpperCorner>180 85.05112878</ows:UpperCorner>
      </WGS84BoundingBox>
      <Format>image/png</Format>
      <TileMatrixSetLink>
        <TileMatrixSet>EPSG:3857</TileMatrixSet>
      </TileMatrixSetLink>
      <ResourceURL format="image/png" resourceType="tile" template="${origin}/api/mock/gis/tiles/{TileMatrix}/{TileCol}/{TileRow}.png"/>
    </Layer>
    <TileMatrixSet>
      <ows:Identifier>EPSG:3857</ows:Identifier>
      <ows:SupportedCRS>urn:ogc:def:crs:EPSG::3857</ows:SupportedCRS>
      <TileMatrix>
        <ows:Identifier>0</ows:Identifier>
        <ScaleDenominator>559082264.0287178</ScaleDenominator>
        <TopLeftCorner>-20037508.3427892 20037508.3427892</TopLeftCorner>
        <TileWidth>256</TileWidth>
        <TileHeight>256</TileHeight>
        <MatrixWidth>1</MatrixWidth>
        <MatrixHeight>1</MatrixHeight>
      </TileMatrix>
    </TileMatrixSet>
  </Contents>
</Capabilities>`;
}

// Category B: OGC 3D Tiles 1.0 asset specification
function buildTilesetJson(dense: boolean): Record<string, unknown> {
  const children: Array<Record<string, unknown>> = [];
  if (dense) {
    const cols = 36;
    const rows = 30; // 36 * 30 = 1080 > 1050 child leaf tiles
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const cx = (c - cols / 2) * 12;
        const cz = (r - rows / 2) * 12;
        children.push({
          boundingVolume: {
            box: [cx, 0, cz, 5, 0, 0, 0, 5, 0, 0, 0, 5],
          },
          geometricError: 10,
          refine: "ADD",
          content: {
            uri: "tile.glb",
          },
        });
      }
    }
  } else {
    children.push({
      boundingVolume: {
        box: [0, 0, 0, 6, 0, 0, 0, 6, 0, 0, 0, 6],
      },
      geometricError: 12,
      refine: "ADD",
      content: {
        uri: "tile.glb",
      },
    });
  }

  return {
    asset: {
      version: "1.0",
      tilesetVersion: "1.0.0-e2e",
    },
    geometricError: 500,
    root: {
      boundingVolume: {
        box: dense
          ? [0, 0, 0, 250, 0, 0, 0, 250, 0, 0, 0, 80]
          : [0, 0, 0, 8, 0, 0, 0, 8, 0, 0, 0, 8],
      },
      geometricError: 100,
      refine: "ADD",
      content: {
        uri: "tile.glb",
      },
      children,
    },
  };
}

// Category B: RFC 7946 GeoJSON asset specification
function buildBuildingGeoJson(options: { empty: boolean; missingHeight: boolean }): Record<string, unknown> {
  if (options.empty) {
    return {
      type: "FeatureCollection",
      features: [],
    };
  }

  const rawBuildings = [
    {
      id: "bldg-1",
      name: "一号研发楼",
      zone: "A区",
      height: 45,
      ring: [
        [120.1495, 30.2795],
        [120.1502, 30.2795],
        [120.1502, 30.2801],
        [120.1495, 30.2801],
        [120.1495, 30.2795],
      ],
    },
    {
      id: "bldg-2",
      name: "二号数据中心",
      zone: "B区",
      height: 80,
      ring: [
        [120.1505, 30.2796],
        [120.1513, 30.2796],
        [120.1513, 30.2803],
        [120.1505, 30.2803],
        [120.1505, 30.2796],
      ],
    },
    {
      id: "bldg-3",
      name: "三号综合楼",
      zone: "C区",
      height: 120,
      ring: [
        [120.1516, 30.2797],
        [120.1522, 30.2797],
        [120.1522, 30.2804],
        [120.1516, 30.2804],
        [120.1516, 30.2797],
      ],
    },
  ];

  return {
    type: "FeatureCollection",
    features: rawBuildings.map((bldg) => {
      const properties: Record<string, unknown> = {
        name: bldg.name,
        zone: bldg.zone,
      };
      if (!options.missingHeight) {
        properties.height = bldg.height;
      }
      return {
        type: "Feature",
        id: bldg.id,
        properties,
        geometry: {
          type: "Polygon",
          coordinates: [bldg.ring],
        },
      };
    }),
  };
}

function readBodyBuffer(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });
    req.on("end", () => {
      resolve(Buffer.concat(chunks));
    });
    req.on("error", reject);
  });
}

function headersToPairs(headers: Record<string, string | string[] | undefined>): MockHeaderInput[] {
  const out: MockHeaderInput[] = [];
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    out.push({
      name,
      value: Array.isArray(value) ? value.join(", ") : value,
    });
  }
  return out;
}

function hasIdentifier(buf: Buffer, id: string): boolean {
  return buf.byteLength >= 12 && buf.toString("ascii", 4, 8) === id;
}

function dataValueMapToPairs(val: DataValueTs): MockKeyValueInput[] {
  if (!val || typeof val !== "object" || Array.isArray(val) || val instanceof Uint8Array) {
    return [];
  }
  return Object.entries(val).map(([key, v]) => ({
    key,
    value: typeof v === "string" ? v : String(v ?? ""),
  }));
}

function toRequestLogEntryFb(r: RecordedMockRequest): MockRequestLogEntryData {
  return {
    method: r.method,
    path: r.path,
    url: r.url,
    query: Object.entries(r.query).map(([key, value]) => ({ key, value })),
    headers: headersToPairs(r.headers),
    bodyBytes: r.bodyBytes,
    timestampMs: r.timestampMs,
  };
}

function toWebhookEventFb(ev: WebhookEvent): MockWebhookEventData {
  return {
    receivedAtMs: ev.receivedAtMs,
    headers: headersToPairs(ev.headers),
    fields: ev.fields,
    rawBytes: ev.rawBytes,
  };
}

export async function startMockServer(): Promise<MockServerHandle> {
  let tick = 0;
  let jsonTick = 0;
  const recordedRequests: RecordedMockRequest[] = [];
  const webhookEvents: WebhookEvent[] = [];
  const activeClients = new Set<{ ws: WebSocket; timer: NodeJS.Timeout }>();
  const jsonPushClients = new Set<{ ws: WebSocket; timer: NodeJS.Timeout }>();
  const jsonPullClients = new Set<WebSocket>();

  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method ?? "GET").toUpperCase();
      if (method === "OPTIONS") {
        res.writeHead(204, CORS_HEADERS);
        res.end();
        return;
      }

      const rawUrl = req.url ?? "/";
      const parsed = new URL(rawUrl, "http://127.0.0.1");
      const pathname = parsed.pathname;
      const query: Record<string, string> = {};
      parsed.searchParams.forEach((value, key) => {
        query[key] = value;
      });
      const bodyBuf = await readBodyBuffer(req);

      if (pathname !== "/api/mock/_requests" && pathname !== "/api/mock/_requests/reset") {
        recordedRequests.push({
          method,
          path: pathname,
          url: rawUrl,
          query,
          headers: { ...req.headers },
          bodyBytes: [...bodyBuf],
          timestampMs: Date.now(),
        });
        if (recordedRequests.length > 500) {
          recordedRequests.shift();
        }
      }

      if (pathname === "/api/mock/_requests") {
        if (method === "DELETE") {
          recordedRequests.length = 0;
          sendFlatBuffers(
            res,
            200,
            encodeMockRequestsFb({ count: 0, requests: [], ok: true, cleared: true }),
          );
          return;
        }
        sendFlatBuffers(
          res,
          200,
          encodeMockRequestsFb({
            count: recordedRequests.length,
            requests: recordedRequests.map(toRequestLogEntryFb),
            ok: true,
            cleared: false,
          }),
        );
        return;
      }

      if (pathname === "/api/mock/_requests/reset" && method === "POST") {
        recordedRequests.length = 0;
        sendFlatBuffers(
          res,
          200,
          encodeMockRequestsFb({ count: 0, requests: [], ok: true, cleared: true }),
        );
        return;
      }

      if (pathname === "/api/mock/sales" && method === "GET") {
        const region = query.region ?? "全部";
        const auth = typeof req.headers.authorization === "string" ? req.headers.authorization : null;
        const allRecords = [
          { id: 1, region: "华东", category: "服务器", amount: 420, orders: 18 },
          { id: 2, region: "华东", category: "存储设备", amount: 310, orders: 12 },
          { id: 3, region: "华南", category: "服务器", amount: 290, orders: 14 },
          { id: 4, region: "华北", category: "网络设备", amount: 360, orders: 21 },
        ];
        const records =
          region && region !== "全部"
            ? allRecords.filter((item) => item.region === region)
            : allRecords;
        sendFlatBuffers(
          res,
          200,
          encodeDataFeedFb({
            kind: "proxyResponse",
            status: 200,
            headers: [{ name: "content-type", value: FLATBUFFERS_CONTENT_TYPE }],
            parsedTable: {
              columns: ["id", "region", "category", "amount", "orders"],
              rows: records.map((r) => [r.id, r.region, r.category, r.amount, r.orders]),
            },
            bodyValue: {
              code: 0,
              meta: {
                region,
                authorized: Boolean(auth),
                authorization: auth,
              },
              records,
              summary: [
                { quarter: "Q1", revenue: 640, target: 600 },
                { quarter: "Q2", revenue: 740, target: 700 },
              ],
            },
          }),
        );
        return;
      }

      if (pathname === "/api/mock/auth-token" && method === "POST") {
        sendFlatBuffers(
          res,
          200,
          encodeDataFeedFb({
            kind: "proxyResponse",
            status: 200,
            headers: [{ name: "content-type", value: FLATBUFFERS_CONTENT_TYPE }],
            bodyValue: {
              token: "e2e-token-12345",
              expires_in: 3600,
            },
          }),
        );
        return;
      }

      if (pathname === "/api/mock/query" && method === "POST") {
        const auth = req.headers.authorization;
        if (auth !== "Bearer e2e-token-12345") {
          sendFlatBuffers(
            res,
            401,
            encodeDataFeedFb({
              kind: "error",
              errorMessage: "Unauthorized: expected Bearer e2e-token-12345",
            }),
          );
          return;
        }
        let filters: MockKeyValueInput[] = [];
        if (hasIdentifier(bodyBuf, DTDF_FILE_IDENTIFIER)) {
          try {
            const decoded = decodeDataFeedFb(bodyBuf);
            if (decoded.proxyRequest) {
              filters = decoded.proxyRequest.query.map((q) => ({ key: q.name, value: q.value }));
            } else if (decoded.streamFrame?.payload) {
              filters = dataValueMapToPairs(decoded.streamFrame.payload);
            }
          } catch {
            filters = [];
          }
        } else if (hasIdentifier(bodyBuf, E2E_MOCK_FILE_IDENTIFIER)) {
          try {
            filters = decodeMockQueryRequestFb(bodyBuf);
          } catch {
            filters = [];
          }
        }
        const rows = [
          { category: "一线城市", val1: 320, val2: 210 },
          { category: "新一线", val1: 280, val2: 195 },
          { category: "二线城市", val1: 190, val2: 140 },
        ];
        const filterMap: { [k: string]: DataValueTs } = {};
        for (const f of filters) {
          filterMap[f.key] = f.value;
        }
        sendFlatBuffers(
          res,
          200,
          encodeDataFeedFb({
            kind: "proxyResponse",
            status: 200,
            headers: [{ name: "content-type", value: FLATBUFFERS_CONTENT_TYPE }],
            parsedTable: {
              columns: ["category", "val1", "val2"],
              rows: rows.map((r) => [r.category, r.val1, r.val2]),
            },
            bodyValue: {
              code: 0,
              filters: filterMap,
              rows,
            },
          }),
        );
        return;
      }

      if (pathname === "/api/mock/tick" && method === "GET") {
        tick += 1;
        const items = [{ category: "实时点位", value: tick * 100, tick }];
        sendFlatBuffers(
          res,
          200,
          encodeDataFeedFb({
            kind: "proxyResponse",
            status: 200,
            headers: [{ name: "content-type", value: FLATBUFFERS_CONTENT_TYPE }],
            parsedTable: {
              columns: ["category", "value", "tick"],
              rows: items.map((it) => [it.category, it.value, it.tick]),
            },
            bodyValue: {
              items,
              ok: true,
              tick,
            },
          }),
        );
        return;
      }

      if (pathname === "/api/mock/tick/reset" && method === "POST") {
        tick = 0;
        sendFlatBuffers(
          res,
          200,
          encodeDataFeedFb({
            kind: "proxyResponse",
            status: 200,
            headers: [{ name: "content-type", value: FLATBUFFERS_CONTENT_TYPE }],
            parsedTable: {
              columns: ["category", "value", "tick"],
              rows: [],
            },
            bodyValue: {
              items: [],
              ok: true,
              tick: 0,
            },
          }),
        );
        return;
      }

      if (pathname === "/api/mock/data.csv" && method === "GET") {
        const csv = "分类,值1,值2\n甲,120,80\n乙,240,160\n丙,180,210\n";
        sendText(res, 200, "text/csv; charset=utf-8", csv);
        return;
      }

      if (pathname === "/api/mock/data.dt" && method === "GET") {
        const rows = [
          { category: "X", val1: 150, val2: 90 },
          { category: "Y", val1: 280, val2: 190 },
        ];
        sendFlatBuffers(
          res,
          200,
          encodeDataFeedFb({
            kind: "proxyResponse",
            status: 200,
            headers: [{ name: "content-type", value: FLATBUFFERS_CONTENT_TYPE }],
            parsedTable: {
              columns: ["category", "val1", "val2"],
              rows: rows.map((r) => [r.category, r.val1, r.val2]),
            },
            bodyValue: { rows },
          }),
        );
        return;
      }

      if (pathname === "/api/mock/bad-flatbuffer" && method === "GET") {
        sendFlatBuffers(res, 200, createTruncatedCorruptMockFbBuffer());
        return;
      }

      if (pathname === "/api/mock/error-500" && method === "GET") {
        sendFlatBuffers(
          res,
          500,
          encodeMockErrorFb({
            code: 500,
            message: "Mock upstream internal error",
          }),
        );
        return;
      }

      if (pathname === "/api/mock/webhook" && method === "POST") {
        let fields: MockKeyValueInput[] = [];
        let rawBytes = [...bodyBuf];
        if (hasIdentifier(bodyBuf, DTDF_FILE_IDENTIFIER)) {
          try {
            const decoded = decodeDataFeedFb(bodyBuf);
            if (decoded.streamFrame?.payload) {
              fields = dataValueMapToPairs(decoded.streamFrame.payload);
            } else if (decoded.proxyResponse?.bodyValue) {
              fields = dataValueMapToPairs(decoded.proxyResponse.bodyValue);
            } else if (decoded.proxyRequest) {
              fields = decoded.proxyRequest.query.map((q) => ({ key: q.name, value: q.value }));
            }
          } catch {
            // keep raw bytes if non-standard DTDF payload
          }
        } else if (hasIdentifier(bodyBuf, E2E_MOCK_FILE_IDENTIFIER)) {
          try {
            const decoded = decodeMockWebhookFb(bodyBuf);
            fields = decoded.fields;
            rawBytes = decoded.rawBytes;
          } catch {
            // keep raw bytes if non-MockWebhookEvent FlatBuffers payload
          }
        }
        webhookEvents.push({
          receivedAtMs: Date.now(),
          headers: { ...req.headers },
          fields,
          rawBytes,
        });
        sendFlatBuffers(
          res,
          200,
          encodeDataFeedFb({
            kind: "proxyResponse",
            status: 200,
            headers: [{ name: "content-type", value: FLATBUFFERS_CONTENT_TYPE }],
            bodyValue: {
              ok: true,
              cleared: false,
              count: webhookEvents.length,
              tick,
            },
          }),
        );
        return;
      }

      if (pathname === "/api/mock/webhook/events") {
        if (method === "DELETE") {
          webhookEvents.length = 0;
          sendFlatBuffers(
            res,
            200,
            encodeMockAckFb({ ok: true, cleared: true, count: 0, tick }),
          );
          return;
        }
        sendFlatBuffers(
          res,
          200,
          encodeMockWebhookListFb({
            events: webhookEvents.map(toWebhookEventFb),
            ok: true,
            count: webhookEvents.length,
          }),
        );
        return;
      }

      const gisTileMatch = pathname.match(/^\/api\/mock\/gis\/tiles\/(\d+)\/(\d+)\/(\d+)\.png$/);
      if (gisTileMatch && method === "GET") {
        const z = Number.parseInt(gisTileMatch[1] ?? "0", 10);
        const x = Number.parseInt(gisTileMatch[2] ?? "0", 10);
        const y = Number.parseInt(gisTileMatch[3] ?? "0", 10);
        sendBinary(res, 200, "image/png", generateGisTilePng(z, x, y));
        return;
      }

      if (pathname === "/api/mock/gis/wmts" && method === "GET") {
        const requestParam = (query.REQUEST ?? query.request ?? "").toUpperCase();
        if (requestParam === "GETTILE") {
          const z = Number.parseInt(query.TILEMATRIX ?? query.tilematrix ?? "0", 10) || 0;
          const x = Number.parseInt(query.TILECOL ?? query.tilecol ?? "0", 10) || 0;
          const y = Number.parseInt(query.TILEROW ?? query.tilerow ?? "0", 10) || 0;
          sendBinary(res, 200, "image/png", generateGisTilePng(z, x, y));
          return;
        }
        const hostHeader = typeof req.headers.host === "string" ? req.headers.host : "127.0.0.1";
        sendText(
          res,
          200,
          "application/xml; charset=utf-8",
          buildWmtsCapabilitiesXml(`http://${hostHeader}`),
        );
        return;
      }

      if (pathname === "/api/mock/gis/tileset.json" && method === "GET") {
        const dense = query.dense === "1" || query.dense === "true";
        sendText(
          res,
          200,
          "application/json; charset=utf-8",
          JSON.stringify(buildTilesetJson(dense)),
        );
        return;
      }

      if (pathname === "/api/mock/gis/tile.glb" && method === "GET") {
        const glbBuf = loadRealMockGlb();
        sendBinary(res, 200, "model/gltf-binary", glbBuf);
        return;
      }

      if (pathname === "/api/mock/gis/terrain/layer.json" && method === "GET") {
        sendText(
          res,
          200,
          "application/json; charset=utf-8",
          JSON.stringify({
            tilejson: "2.1.0",
            name: "e2e-quantized-mesh",
            description: "Deterministic quantized-mesh terrain metadata for E2E",
            version: "1.1.0",
            format: "quantized-mesh-1.0",
            attribution: "DigitalTwin E2E Mock",
            scheme: "tms",
            projection: "EPSG:4326",
            bounds: [-180, -90, 180, 90],
            minzoom: 0,
            maxzoom: 18,
            extensions: ["octvertexnormals"],
            tiles: ["{z}/{x}/{y}.terrain?v={version}"],
            available: [[{ startX: 0, startY: 0, endX: 1, endY: 0 }]],
          }),
        );
        return;
      }

      if (pathname === "/api/mock/gis/features.geojson" && method === "GET") {
        const empty = query.empty === "1" || query.empty === "true";
        const missingHeight = query.missingHeight === "1" || query.missingHeight === "true";
        sendText(
          res,
          200,
          "application/geo+json; charset=utf-8",
          JSON.stringify(buildBuildingGeoJson({ empty, missingHeight })),
        );
        return;
      }

      if (pathname === "/api/mock/twin-telemetry" && method === "GET") {
        const markers = [
          { id: "mk-01", name: "北门门禁", lon: 120.15, lat: 30.28, alt: 12.5, value: 86, status: "normal" },
          { id: "mk-02", name: "变电站A", lon: 120.152, lat: 30.281, alt: 18.0, value: 94, status: "warning" },
          { id: "mk-03", name: "泵房B", lon: 120.148, lat: 30.279, alt: 6.2, value: 42, status: "normal" },
        ];
        const tsMs = Date.UTC(2026, 0, 1, 0, 0, 0);
        sendFlatBuffers(
          res,
          200,
          encodeDataFeedFb({
            kind: "streamFrame",
            sourceId: "twin-telemetry",
            sequence: 1,
            timestampMs: tsMs,
            mode: "replace",
            table: {
              columns: ["id", "name", "lon", "lat", "alt", "value", "status"],
              rows: markers.map((m) => [m.id, m.name, m.lon, m.lat, m.alt, m.value, m.status]),
            },
            payload: {
              seq: 1,
              timestampMs: tsMs,
              markers,
              heatmap: [
                { lon: 120.149, lat: 30.279, alt: 0, value: 25 },
                { lon: 120.15, lat: 30.28, alt: 0, value: 68 },
                { lon: 120.151, lat: 30.281, alt: 0, value: 92 },
                { lon: 120.152, lat: 30.28, alt: 0, value: 54 },
              ],
              agvPose: {
                id: "agv-01",
                lon: 120.1505,
                lat: 30.2802,
                alt: 0.4,
                position: [-1.5, 0.25, 2.0],
                headingDeg: 90,
                speedMps: 1.8,
                batteryPct: 87,
              },
            },
          }),
        );
        return;
      }

      if (pathname === "/api/mock/json/sales" && method === "GET") {
        const region = query.region ?? "全部";
        const allRecords = [
          {
            id: 1,
            region: "华东",
            category: "服务器",
            amount: 420,
            orders: 18,
            detail: { owner: "张三", priority: "高" },
          },
          {
            id: 2,
            region: "华东",
            category: "存储设备",
            amount: 310,
            orders: 12,
            detail: { owner: "李四", priority: "中" },
          },
          {
            id: 3,
            region: "华南",
            category: "服务器",
            amount: 290,
            orders: 14,
            detail: { owner: "王五", priority: "高" },
          },
          {
            id: 4,
            region: "华北",
            category: "网络设备",
            amount: 360,
            orders: 21,
            detail: { owner: "赵六", priority: "低" },
          },
        ];
        const records =
          region && region !== "全部"
            ? allRecords.filter((item) => item.region === region)
            : allRecords;
        const total = records.reduce((acc, r) => acc + r.amount, 0);
        sendJson(res, 200, {
          records,
          summary: { total, count: records.length },
          meta: {
            region,
            ts: query.ts ?? null,
            sign: query.sign ?? null,
          },
        });
        return;
      }

      if (pathname === "/api/mock/json/echo" && method === "POST") {
        sendJson(res, 200, {
          method,
          url: rawUrl,
          query,
          headers: req.headers,
          rawBody: bodyBuf.toString("utf8"),
          parsedBody: parseEchoBody(bodyBuf, req.headers["content-type"]),
        });
        return;
      }

      if (pathname === "/api/mock/json/auth-token" && method === "POST") {
        sendJson(res, 200, {
          token: "e2e-token-12345",
          expires_in: 3600,
        });
        return;
      }

      if (pathname === "/api/mock/json/protected" && (method === "GET" || method === "POST")) {
        const mode = (query.mode ?? "bearer").toLowerCase();
        const authHeader =
          typeof req.headers.authorization === "string" ? req.headers.authorization.trim() : "";
        let authorized = false;

        if (mode === "basic") {
          if (authHeader.startsWith("Basic ")) {
            const decoded = Buffer.from(authHeader.slice(6).trim(), "base64").toString("utf8");
            const sep = decoded.indexOf(":");
            if (sep > 0) {
              const user = decoded.slice(0, sep);
              const pass = decoded.slice(sep + 1);
              authorized = Boolean(user && pass && user !== "invalid" && pass !== "wrong");
            }
          }
        } else if (mode === "jwt") {
          const jwtToken = authHeader.startsWith("Bearer ")
            ? authHeader.slice(7).trim()
            : (query.token ?? "").trim();
          const segments = jwtToken.split(".");
          authorized = segments.length === 3 && segments.every((seg) => seg.length > 0);
        } else {
          authorized = authHeader === "Bearer e2e-token-12345";
        }

        if (!authorized) {
          sendJson(res, 401, {
            error: "Unauthorized",
            mode,
          });
          return;
        }

        sendJson(res, 200, {
          ok: true,
          mode,
          rows: [
            { id: 1, item: "受保护指标A", value: 880 },
            { id: 2, item: "受保护指标B", value: 640 },
          ],
        });
        return;
      }

      if (pathname === "/api/mock/json/non-json" && method === "GET") {
        sendText(res, 200, "text/plain; charset=utf-8", "NOT_JSON_RESPONSE");
        return;
      }

      if (pathname === "/api/mock/json/tick" && method === "GET") {
        jsonTick += 1;
        sendJson(res, 200, {
          tick: jsonTick,
          rows: [{ category: "JSON点位", value: jsonTick * 100, tick: jsonTick }],
        });
        return;
      }

      if (pathname === "/api/mock/json/tick/reset" && method === "POST") {
        jsonTick = 0;
        sendJson(res, 200, {
          ok: true,
          tick: 0,
          rows: [],
        });
        return;
      }

      if (
        pathname === "/api/mock/influx/v3/api/v3/configure/database" &&
        method === "GET"
      ) {
        if (!hasInfluxAuth(req)) {
          sendJson(res, 401, { error: "Unauthorized: missing InfluxDB v3 token" });
          return;
        }
        sendJson(res, 200, [{ db: "telemetry" }, { db: "metrics" }]);
        return;
      }

      if (
        pathname === "/api/mock/influx/v3/api/v3/query_sql" &&
        (method === "GET" || method === "POST")
      ) {
        if (!hasInfluxAuth(req)) {
          sendJson(res, 401, { error: "Unauthorized: missing InfluxDB v3 token" });
          return;
        }
        let sqlQuery = query.q ?? query.sql ?? query.query ?? "";
        if (method === "POST") {
          const rawText = bodyBuf.toString("utf8");
          if (rawText.trim()) {
            try {
              const parsedBody = JSON.parse(rawText) as {
                q?: unknown;
                sql?: unknown;
                query?: unknown;
              };
              if (typeof parsedBody?.q === "string") {
                sqlQuery = parsedBody.q;
              } else if (typeof parsedBody?.sql === "string") {
                sqlQuery = parsedBody.sql;
              } else if (typeof parsedBody?.query === "string") {
                sqlQuery = parsedBody.query;
              }
            } catch {
              if (!sqlQuery) {
                sqlQuery = rawText;
              }
            }
          }
        }
        if (/show\s+tables/i.test(sqlQuery)) {
          sendJson(res, 200, [{ table_name: "sensors" }, { table_name: "events" }]);
          return;
        }
        sendJson(res, 200, [
          { time: "2026-11-30T10:00:00Z", sensor: "temp-01", temp: 24.5 },
          { time: "2026-11-30T10:01:00Z", sensor: "temp-02", temp: 26.1 },
        ]);
        return;
      }

      if (pathname === "/api/mock/influx/v2/api/v2/buckets" && method === "GET") {
        if (!hasInfluxAuth(req)) {
          sendJson(res, 401, { code: "unauthorized", message: "Unauthorized: missing InfluxDB v2 token" });
          return;
        }
        sendJson(res, 200, {
          buckets: [
            { id: "bucket-iot", name: "iot_metrics" },
            { id: "bucket-audit", name: "audit_log" },
          ],
        });
        return;
      }

      if (pathname === "/api/mock/influx/v2/api/v2/query" && method === "POST") {
        if (!hasInfluxAuth(req)) {
          sendJson(res, 401, { code: "unauthorized", message: "Unauthorized: missing InfluxDB v2 token" });
          return;
        }
        const rawText = bodyBuf.toString("utf8");
        let fluxQuery = rawText;
        try {
          const parsedBody = JSON.parse(rawText) as { query?: unknown };
          if (typeof parsedBody?.query === "string") {
            fluxQuery = parsedBody.query;
          }
        } catch {
          // treat body as raw Flux script
        }
        if (!fluxQuery.includes("range(")) {
          sendJson(res, 400, {
            code: "invalid",
            message: "Flux query must include range()",
          });
          return;
        }
        const accept = (req.headers.accept ?? "").toLowerCase();
        if (accept.includes("application/json")) {
          sendJson(res, 200, [
            {
              _time: "2026-11-30T10:00:00Z",
              _value: 24.5,
              _measurement: "temp",
              sensor: "temp-01",
            },
            {
              _time: "2026-11-30T10:01:00Z",
              _value: 26.1,
              _measurement: "temp",
              sensor: "temp-02",
            },
          ]);
          return;
        }
        sendText(
          res,
          200,
          "text/csv; charset=utf-8",
          [
            "#datatype,string,long,dateTime:RFC3339,double,string,string",
            ",result,table,_time,_value,_measurement,sensor",
            ",_result,0,2026-11-30T10:00:00Z,24.5,temp,temp-01",
            ",_result,0,2026-11-30T10:01:00Z,26.1,temp,temp-02",
            "",
          ].join("\n"),
        );
        return;
      }

      if (pathname === "/api/mock/clickhouse" && (method === "GET" || method === "POST")) {
        const authHeader =
          typeof req.headers.authorization === "string" ? req.headers.authorization.trim() : "";
        if (authHeader.startsWith("Basic ")) {
          const decoded = Buffer.from(authHeader.slice(6).trim(), "base64").toString("utf8");
          const sep = decoded.indexOf(":");
          const user = sep >= 0 ? decoded.slice(0, sep) : decoded;
          const pass = sep >= 0 ? decoded.slice(sep + 1) : "";
          if (user === "invalid" || pass === "wrong") {
            sendJson(res, 401, {
              exception: "Code: 516. DB::Exception: default: Authentication failed (E2E mock ClickHouse)",
            });
            return;
          }
        }

        const rawSql = (method === "POST" ? bodyBuf.toString("utf8") : (query.query ?? "")).trim();
        const formatMatch = rawSql.match(/\bFORMAT\s+(JSONEachRow|JSONCompact|JSON)\s*;?\s*$/i);
        const requestedFormat = (formatMatch?.[1] ?? "JSONCompact").toUpperCase();
        const cleanSql = rawSql.replace(/\bFORMAT\s+[A-Za-z0-9_]+\s*;?\s*$/i, "").trim();

        let meta: Array<{ name: string; type: string }>;
        let compactRows: Array<Array<string | number>>;

        if (/^\s*SHOW\s+DATABASES\b/i.test(cleanSql)) {
          meta = [{ name: "name", type: "String" }];
          compactRows = [["default"], ["telemetry"]];
        } else if (/system\.tables/i.test(cleanSql) && /\bengine\b/i.test(cleanSql)) {
          meta = [
            { name: "name", type: "String" },
            { name: "engine", type: "String" },
          ];
          compactRows = [
            ["events", "MergeTree"],
            ["metrics", "MergeTree"],
            ["v_summary", "View"],
          ];
        } else if (/system\.tables/i.test(cleanSql) || /^\s*SHOW\s+TABLES\b/i.test(cleanSql)) {
          meta = [{ name: "name", type: "String" }];
          compactRows = [["events"], ["metrics"], ["v_summary"]];
        } else if (/^\s*SELECT\s+1\b/i.test(cleanSql)) {
          meta = [{ name: "1", type: "UInt8" }];
          compactRows = [[1]];
        } else if (/\bFROM\s+`?(?:[A-Za-z0-9_]+`?\.)?`?metrics`?/i.test(cleanSql)) {
          meta = [
            { name: "metric", type: "String" },
            { name: "val", type: "Float64" },
            { name: "unit", type: "String" },
          ];
          compactRows = [
            ["cpu_usage", 42.5, "%"],
            ["mem_usage", 68.2, "%"],
          ];
        } else {
          meta = [
            { name: "id", type: "UInt32" },
            { name: "region", type: "String" },
            { name: "value", type: "Float64" },
            { name: "status", type: "String" },
          ];
          compactRows = [
            [1, "华东", 420.5, "normal"],
            [2, "华南", 290.75, "warning"],
            [3, "华北", 360.0, "normal"],
          ];
        }

        const objectRows = compactRows.map((vals) => {
          const obj: Record<string, string | number> = {};
          meta.forEach((col, idx) => {
            obj[col.name] = vals[idx] ?? "";
          });
          return obj;
        });

        if (requestedFormat === "JSONEACHROW") {
          sendText(
            res,
            200,
            "application/x-ndjson; charset=utf-8",
            objectRows.map((row) => JSON.stringify(row)).join("\n") + "\n",
          );
          return;
        }

        if (requestedFormat === "JSON") {
          sendJson(res, 200, {
            meta,
            data: objectRows,
            rows: objectRows.length,
          });
          return;
        }

        sendJson(res, 200, {
          meta,
          data: compactRows,
          rows: compactRows.length,
        });
        return;
      }

      if (
        (pathname === "/api/mock/tdengine/rest/sql" ||
          pathname.startsWith("/api/mock/tdengine/rest/sql/")) &&
        method === "POST"
      ) {
        const authHeader =
          typeof req.headers.authorization === "string" ? req.headers.authorization.trim() : "";
        if (authHeader.startsWith("Taosd ")) {
          const token = authHeader.slice(6).trim();
          if (!token || token === "invalid") {
            sendJson(res, 401, { code: 401, desc: "Invalid TDengine Taosd token (E2E mock)" });
            return;
          }
        } else if (authHeader.startsWith("Basic ")) {
          const decoded = Buffer.from(authHeader.slice(6).trim(), "base64").toString("utf8");
          const sep = decoded.indexOf(":");
          const user = sep >= 0 ? decoded.slice(0, sep) : decoded;
          const pass = sep >= 0 ? decoded.slice(sep + 1) : "";
          if (user === "invalid" || pass === "wrong") {
            sendJson(res, 401, { code: 401, desc: "Invalid TDengine credentials (E2E mock)" });
            return;
          }
        }

        const sqlText = bodyBuf.toString("utf8").trim();
        let columnMeta: Array<[string, string, number]>;
        let rows: Array<Array<string | number>>;

        if (/^\s*SHOW\s+DATABASES\b/i.test(sqlText)) {
          columnMeta = [["name", "VARCHAR", 64]];
          rows = [["power"], ["telemetry"]];
        } else if (/^\s*SHOW\s+(?:S?TABLES)\b/i.test(sqlText)) {
          columnMeta = [["table_name", "VARCHAR", 64]];
          rows = [["meters"], ["sensors"]];
        } else if (/^\s*SELECT\s+1\b/i.test(sqlText)) {
          columnMeta = [["1", "INT", 4]];
          rows = [[1]];
        } else {
          columnMeta = [
            ["ts", "TIMESTAMP", 8],
            ["device", "VARCHAR", 32],
            ["current", "FLOAT", 4],
            ["voltage", "INT", 4],
          ];
          rows = [
            ["2026-12-18 10:00:00.000", "meter-01", 12.5, 220],
            ["2026-12-18 10:01:00.000", "meter-02", 14.2, 221],
          ];
        }

        sendJson(res, 200, {
          code: 0,
          column_meta: columnMeta,
          data: rows,
          rows: rows.length,
        });
        return;
      }

      if (pathname === "/api/mock/webhook/verified" && method === "POST") {
        const expectedSecret = query.secret ?? "e2e-webhook-secret";
        const providedSecret =
          typeof req.headers["x-webhook-secret"] === "string"
            ? req.headers["x-webhook-secret"].trim()
            : "";
        const providedSig =
          typeof req.headers["x-hub-signature-256"] === "string"
            ? req.headers["x-hub-signature-256"].trim()
            : "";
        const expectedHmac = `sha256=${crypto
          .createHmac("sha256", expectedSecret)
          .update(bodyBuf)
          .digest("hex")}`;

        const secretMatches = providedSecret === expectedSecret;
        const sigMatches =
          providedSig.length === expectedHmac.length &&
          crypto.timingSafeEqual(Buffer.from(providedSig), Buffer.from(expectedHmac));

        if (!secretMatches && !sigMatches) {
          sendJson(res, 401, {
            ok: false,
            error: "Unauthorized: invalid x-webhook-secret or x-hub-signature-256",
          });
          return;
        }

        let fields: MockKeyValueInput[] = [];
        try {
          const parsedJson = JSON.parse(bodyBuf.toString("utf8")) as unknown;
          if (parsedJson && typeof parsedJson === "object" && !Array.isArray(parsedJson)) {
            fields = Object.entries(parsedJson as Record<string, unknown>).map(([key, v]) => ({
              key,
              value: typeof v === "string" ? v : JSON.stringify(v ?? null),
            }));
          }
        } catch {
          // keep empty fields for non-JSON payloads
        }

        webhookEvents.push({
          receivedAtMs: Date.now(),
          headers: { ...req.headers },
          fields,
          rawBytes: [...bodyBuf],
        });
        sendJson(res, 200, {
          ok: true,
          verified: true,
          count: webhookEvents.length,
        });
        return;
      }

      sendFlatBuffers(
        res,
        404,
        encodeMockErrorFb({
          code: 404,
          message: `Unknown mock route: ${method} ${pathname}`,
        }),
      );
    } catch (err) {
      sendFlatBuffers(
        res,
        500,
        encodeMockErrorFb({
          code: 500,
          message: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  });

  const wss = new WebSocketServer({ noServer: true });
  wss.on("connection", (ws: WebSocket) => {
    let seq = 0;
    const sendFrame = () => {
      if (ws.readyState !== ws.OPEN) {
        return;
      }
      const now = Date.now();
      const items = [
        {
          category: "实时流A",
          value: 100 + seq * 25,
          seq,
          tsMs: now,
        },
        {
          category: "实时流B",
          value: 160 + seq * 15,
          seq,
          tsMs: now,
        },
      ];
      const frameBytes = encodeDataFeedFb({
        kind: "streamFrame",
        sourceId: "ws-stream",
        sequence: seq,
        timestampMs: now,
        mode: "replace",
        table: {
          columns: ["category", "value", "seq", "tsMs"],
          rows: items.map((it) => [it.category, it.value, it.seq, it.tsMs]),
        },
        payload: { seq, items },
      });
      ws.send(frameBytes);
      seq += 1;
    };

    sendFrame();
    const timer = setInterval(sendFrame, 1_500);
    const entry = { ws, timer };
    activeClients.add(entry);

    const cleanup = () => {
      clearInterval(timer);
      activeClients.delete(entry);
    };
    ws.on("close", cleanup);
    ws.on("error", cleanup);
  });

  const wssJsonPush = new WebSocketServer({ noServer: true });
  wssJsonPush.on("connection", (ws: WebSocket) => {
    let seq = 0;
    const sendPush = () => {
      if (ws.readyState !== ws.OPEN) {
        return;
      }
      ws.send(
        JSON.stringify({
          table: [
            { id: `m-${seq}-1`, metric: "CPU", val: 40 + (seq % 50), seq },
            { id: `m-${seq}-2`, metric: "MEM", val: 60 + (seq % 30), seq },
          ],
        }),
      );
      seq += 1;
    };

    sendPush();
    const timer = setInterval(sendPush, 800);
    const entry = { ws, timer };
    jsonPushClients.add(entry);

    const cleanup = () => {
      clearInterval(timer);
      jsonPushClients.delete(entry);
    };
    ws.on("close", cleanup);
    ws.on("error", cleanup);
  });

  const wssJsonPull = new WebSocketServer({ noServer: true });
  wssJsonPull.on("connection", (ws: WebSocket) => {
    jsonPullClients.add(ws);
    ws.on("message", (raw) => {
      if (ws.readyState !== ws.OPEN) {
        return;
      }
      const text = typeof raw === "string" ? raw : raw.toString("utf8");
      let eventName = "table";
      let paramsObj: Record<string, unknown> = {};
      try {
        const msg = JSON.parse(text) as { event?: unknown; params?: unknown };
        if (typeof msg?.event === "string" && msg.event.trim()) {
          eventName = msg.event.trim();
        }
        if (msg?.params && typeof msg.params === "object" && !Array.isArray(msg.params)) {
          paramsObj = msg.params as Record<string, unknown>;
        } else if (typeof msg?.params === "string" && msg.params.trim()) {
          paramsObj = Object.fromEntries(new URLSearchParams(msg.params).entries());
        }
      } catch {
        // fallback to default eventName and empty params
      }
      ws.send(
        JSON.stringify({
          [eventName]: [{ key: "pull", event: eventName, ...paramsObj }],
        }),
      );
    });
    const cleanup = () => {
      jsonPullClients.delete(ws);
    };
    ws.on("close", cleanup);
    ws.on("error", cleanup);
  });

  server.on("upgrade", (req, socket, head) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (pathname === "/ws/stream") {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req);
      });
      return;
    }
    if (pathname === "/ws/json-push") {
      wssJsonPush.handleUpgrade(req, socket, head, (ws) => {
        wssJsonPush.emit("connection", ws, req);
      });
      return;
    }
    if (pathname === "/ws/json-pull") {
      wssJsonPull.handleUpgrade(req, socket, head, (ws) => {
        wssJsonPull.emit("connection", ws, req);
      });
      return;
    }
    socket.destroy();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      server.unref();
      resolve();
    });
  });

  const address = server.address() as AddressInfo | null;
  if (!address) {
    throw new Error("Failed to resolve bound mock server address");
  }

  const mockUrl = `http://127.0.0.1:${address.port}`;
  const wsMockUrl = `ws://127.0.0.1:${address.port}/ws/stream`;
  const wsJsonPushUrl = `ws://127.0.0.1:${address.port}/ws/json-push`;
  const wsJsonPullUrl = `ws://127.0.0.1:${address.port}/ws/json-pull`;

  return {
    mockUrl,
    wsMockUrl,
    wsJsonPushUrl,
    wsJsonPullUrl,
    port: address.port,
    stop: async () => {
      for (const client of activeClients) {
        clearInterval(client.timer);
        try {
          client.ws.terminate();
        } catch {
          // ignore
        }
      }
      activeClients.clear();

      for (const client of jsonPushClients) {
        clearInterval(client.timer);
        try {
          client.ws.terminate();
        } catch {
          // ignore
        }
      }
      jsonPushClients.clear();

      for (const ws of jsonPullClients) {
        try {
          ws.terminate();
        } catch {
          // ignore
        }
      }
      jsonPullClients.clear();

      await Promise.race([
        Promise.all([
          new Promise<void>((resolve) => {
            wss.close(() => resolve());
          }),
          new Promise<void>((resolve) => {
            wssJsonPush.close(() => resolve());
          }),
          new Promise<void>((resolve) => {
            wssJsonPull.close(() => resolve());
          }),
          new Promise<void>((resolve) => {
            server.closeAllConnections?.();
            server.close(() => resolve());
          }),
        ]),
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 2_000);
          t.unref();
        }),
      ]);
    },
  };
}
