import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { Builder } from "flatbuffers"

import { validateBridgeUrlFormat } from "@/components/modals/dataSource/DatabaseConnectorForm"
import type { DataSourceDef } from "@/lib/api"
import { assertReadOnlyHttpSql, executeDataSource } from "@/lib/data/execution"
import { decodeDataProxyRequest, encodeDataProxyResponse } from "@/lib/dataFeedWire"
import {
  DataFeedEnvelope,
  DataFeedEnvelopeT,
  DataFeedKind,
  DataParsedTableT,
  DataRowT,
  DataValueKind,
  DataValueT,
  DbQueryResponseT,
} from "@/lib/generated/data-feed/data_feed"
import {
  DEFAULT_WORKSPACE_SETTINGS,
  DELETE_CONFIRM_KEY,
  DELETE_REMIND_KEY,
  SKIP_DELETE_CONFIRM_KEY,
  loadWorkspaceSettings,
  resetWorkspaceSettings,
  saveWorkspaceSettings,
} from "@/lib/workspaceSettings"

function encodeTestDbQueryResponse(rows: Array<{ id: number; metric: string }>): Uint8Array {
  const tbl = new DataParsedTableT(
    ["metrics"],
    "metrics",
    ["id", "metric"],
    rows.map(
      (row) =>
        new DataRowT([
          new DataValueT(DataValueKind.Int, false, BigInt(row.id)),
          new DataValueT(DataValueKind.Text, false, 0n, 0, row.metric),
        ]),
    ),
    "metrics",
  )
  const resp = new DbQueryResponseT([tbl], 4n, [])
  const env = new DataFeedEnvelopeT(
    DataFeedKind.DbQueryResponse,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    resp,
  )
  const builder = new Builder(512)
  const root = env.pack(builder)
  DataFeedEnvelope.finishDataFeedEnvelopeBuffer(builder, root)
  return builder.asUint8Array()
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, String(value))
    },
  }
}

describe("Gate 2 Regressions: URL validation, HTTP-SQL guard, connector routing & workspace deleteConfirm sync", () => {
  it("validateBridgeUrlFormat rejects non-HTTP schemes even with embedded placeholders and accepts safe URLs/placeholders", () => {
    const rejected = [
      "javascript:alert({:x})",
      "file:///etc/passwd?p={:x}",
      "ftp://files.example.com/{:x}",
      "data:text/html,{{x}}",
    ]
    for (const candidate of rejected) {
      const err = validateBridgeUrlFormat(candidate)
      assert.ok(
        typeof err === "string" && err.length > 0,
        `Expected validateBridgeUrlFormat(${JSON.stringify(candidate)}) to return an error`,
      )
    }

    const accepted = ["http://a", "https://bridge.local/q", "{:bridgeUrl}", "{{url}}"]
    for (const candidate of accepted) {
      assert.equal(
        validateBridgeUrlFormat(candidate),
        null,
        `Expected validateBridgeUrlFormat(${JSON.stringify(candidate)}) to return null`,
      )
    }
  })

  it("assertReadOnlyHttpSql blocks SLEEP, BENCHMARK, url() SSRF, and escaped-quote SQL injection", () => {
    const blockedQueries = [
      "SELECT SLEEP(5)",
      "SELECT BENCHMARK(1000,1)",
      "SELECT * FROM url('http://169.254.169.254/')",
      "SELECT '\\'; DROP TABLE users --'",
    ]
    for (const sql of blockedQueries) {
      assert.throws(
        () => assertReadOnlyHttpSql(sql),
        Error,
        `Expected assertReadOnlyHttpSql to reject: ${sql}`,
      )
    }

    assert.doesNotThrow(() => assertReadOnlyHttpSql("SELECT id, name FROM metrics LIMIT 10"))
  })

  it("executeDataSource handles connectors_apiV2 and prevents source.endpoint from hijacking native mysql when bridgeUrl is empty", async () => {
    const originalFetch = globalThis.fetch

    // 1) connectors_apiV2 should execute through the HTTP API pipeline (/api/data-proxy), not DB bridge POST
    const proxyRequests: Array<{ url: string; method: string }> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const reqUrl = String(input)
      assert.equal(reqUrl, "/api/data-proxy")
      if (init?.body instanceof ArrayBuffer || init?.body instanceof Uint8Array) {
        const bytes = init.body instanceof Uint8Array ? init.body : new Uint8Array(init.body)
        const parsed = decodeDataProxyRequest(bytes)
        proxyRequests.push({ url: parsed.url ?? "", method: parsed.method ?? "" })
      }
      const respBytes = encodeDataProxyResponse({
        status: 200,
        headers: { "content-type": "application/json" },
        bodyJson: { items: [{ label: "v2-node", value: 88 }] },
        elapsedMs: 3,
      })
      return new Response(respBytes.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    try {
      const apiV2Source: DataSourceDef = {
        id: "ds-apiv2",
        name: "API v2",
        type: "api",
        connectorType: "connectors_apiV2",
        endpoint: "https://api.example.local/v2/items",
        method: "GET",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
        parseMode: "jsonPath",
        jsonPath: "$.items",
      }
      const apiRes = await executeDataSource(apiV2Source)
      assert.equal(apiRes.error, undefined)
      assert.equal(proxyRequests.length, 1)
      assert.equal(proxyRequests[0]!.url, "https://api.example.local/v2/items")
      assert.equal(proxyRequests[0]!.method, "GET")
      assert.equal(apiRes.tables[0]?.rows[0]?.label, "v2-node")
      assert.equal(apiRes.tables[0]?.rows[0]?.value, 88)
    } finally {
      globalThis.fetch = originalFetch
    }

    // 2) native mysql with empty bridgeUrl + rogue source.endpoint must hit /api/data-db/query, NEVER /api/data-proxy
    const fetchedUrls: string[] = []
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const reqUrl = String(input)
      fetchedUrls.push(reqUrl)
      if (reqUrl === "/api/data-proxy") {
        throw new Error("source.endpoint must not hijack native mysql via /api/data-proxy")
      }
      assert.equal(reqUrl, "/api/data-db/query")
      const dbResp = encodeTestDbQueryResponse([{ id: 1, metric: "cpu_ok" }])
      return new Response(dbResp.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    try {
      const mysqlSource: DataSourceDef = {
        id: "ds-mysql-native",
        name: "Native MySQL",
        type: "mysql",
        connectorType: "mysql",
        endpoint: "https://hijack.invalid/bridge",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
        config: {
          host: "127.0.0.1",
          port: "3307",
          database: "digitaltwin",
          bridgeUrl: "",
          mode: "sql",
          sql: "SELECT 1 AS id, 'cpu_ok' AS metric",
        },
      }
      const dbRes = await executeDataSource(mysqlSource)
      assert.equal(dbRes.error, undefined)
      assert.deepEqual(fetchedUrls, ["/api/data-db/query"])
      assert.equal(dbRes.tables[0]?.rows[0]?.metric, "cpu_ok")
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it("workspaceSettings syncs DELETE_CONFIRM, DELETE_REMIND, and dt:skip-delete-confirm bidirectionally", () => {
    const hadWindow = "window" in globalThis
    const prevWindow = (globalThis as Record<string, unknown>).window
    const storage = createMemoryStorage()
    ;(globalThis as Record<string, unknown>).window = { localStorage: storage }

    try {
      const offState = saveWorkspaceSettings({
        ...DEFAULT_WORKSPACE_SETTINGS,
        deleteConfirm: false,
      })
      assert.equal(offState.deleteConfirm, false)
      assert.equal(storage.getItem(DELETE_CONFIRM_KEY), "false")
      assert.equal(storage.getItem(DELETE_REMIND_KEY), "false")
      assert.equal(storage.getItem(SKIP_DELETE_CONFIRM_KEY), "1")
      assert.equal(loadWorkspaceSettings().deleteConfirm, false)

      const onState = saveWorkspaceSettings({
        ...DEFAULT_WORKSPACE_SETTINGS,
        deleteConfirm: true,
      })
      assert.equal(onState.deleteConfirm, true)
      assert.equal(storage.getItem(DELETE_CONFIRM_KEY), "true")
      assert.equal(storage.getItem(DELETE_REMIND_KEY), "true")
      assert.equal(storage.getItem(SKIP_DELETE_CONFIRM_KEY), null)
      assert.equal(loadWorkspaceSettings().deleteConfirm, true)

      // Legacy fallback reads when DELETE_CONFIRM is absent
      storage.removeItem(DELETE_CONFIRM_KEY)
      storage.setItem(DELETE_REMIND_KEY, "false")
      storage.removeItem(SKIP_DELETE_CONFIRM_KEY)
      assert.equal(loadWorkspaceSettings().deleteConfirm, false)

      storage.setItem(DELETE_REMIND_KEY, "true")
      storage.setItem(SKIP_DELETE_CONFIRM_KEY, "1")
      assert.equal(loadWorkspaceSettings().deleteConfirm, false)

      storage.removeItem(SKIP_DELETE_CONFIRM_KEY)
      assert.equal(loadWorkspaceSettings().deleteConfirm, true)

      // Reset clears overrides and enables delete confirm + DELETE_REMIND
      storage.setItem(DELETE_CONFIRM_KEY, "false")
      storage.setItem(DELETE_REMIND_KEY, "false")
      storage.setItem(SKIP_DELETE_CONFIRM_KEY, "1")
      const reset = resetWorkspaceSettings()
      assert.equal(reset.deleteConfirm, true)
      assert.equal(storage.getItem(DELETE_CONFIRM_KEY), null)
      assert.equal(storage.getItem(DELETE_REMIND_KEY), "true")
      assert.equal(storage.getItem(SKIP_DELETE_CONFIRM_KEY), null)
    } finally {
      if (hadWindow) {
        ;(globalThis as Record<string, unknown>).window = prevWindow
      } else {
        delete (globalThis as Record<string, unknown>).window
      }
    }
  })
})
