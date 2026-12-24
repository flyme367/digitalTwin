import assert from "node:assert/strict"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { ConnectorFormBody } from "@/components/modals/dataSource/ConnectorFormModal"
import { DatabaseConnectorForm } from "@/components/modals/dataSource/DatabaseConnectorForm"
import { PlatformConnectorForm } from "@/components/modals/dataSource/PlatformConnectorForm"
import { createDefaultSourceForConnector } from "@/components/modals/dataSource/types"
import type { DataSourceDef } from "@/lib/api"
import { getConnectorMeta, isPlatformConnectorType } from "@/lib/data/connectors"
import {
  appendClickHouseFormat,
  assertReadOnlyHttpSql,
  executeDataSource,
  parseClickHouseResponse,
  parseTdengineResponse,
  testDbConnection,
} from "@/lib/data/execution"
import {
  decodeDataProxyRequest,
  encodeDataProxyResponse,
  mapConnectorToDbKind,
} from "@/lib/dataFeedWire"

const noop = () => {}

describe("M3 Extended DBs, HTTP-SQL & Platform Connectors", () => {
  it("routes MySQL-wire and PostgreSQL-wire engines with original labels and default ports", () => {
    const mysqlWireCases = [
      { type: "mariadb", port: 3306, label: "MariaDB数据库" },
      { type: "tidb", port: 4000, label: "TiDB数据库" },
      { type: "oceanbase", port: 2881, label: "OceanBase数据库" },
      { type: "starrocks", port: 9030, label: "StarRocks数据库" },
      { type: "doris", port: 9030, label: "Doris数据库" },
      { type: "polardb", port: 3306, label: "PolarDB数据库" },
    ] as const

    for (const tc of mysqlWireCases) {
      assert.equal(mapConnectorToDbKind(tc.type), "mysql")
      const meta = getConnectorMeta(tc.type)
      assert.equal(meta.defaultPort, tc.port)
      assert.equal(meta.label, tc.label)

      const html = renderToStaticMarkup(
        React.createElement(DatabaseConnectorForm, {
          connectorType: tc.type,
          projectId: "p-m3",
          projectParams: [],
          connectionHistory: [],
          onUpdateConnectionHistory: noop,
          onConfirm: noop,
          onCancel: noop,
          onToast: noop,
        }),
      )
      assert.ok(html.includes(tc.label), `Missing label ${tc.label}`)
      assert.ok(html.includes("MySQL 协议兼容"), `Missing MySQL wire badge for ${tc.type}`)
      assert.ok(html.includes(`value="${tc.port}"`), `Missing default port ${tc.port} for ${tc.type}`)
      assert.ok(html.includes("字符集"), `Missing charset select for ${tc.type}`)
      assert.ok(html.includes('step="1"'), `Missing integer port step for ${tc.type}`)
      assert.ok(html.includes("noValidate"), `Missing noValidate form for ${tc.type}`)
    }

    const pgWireCases = [
      { type: "kingbase", port: 54321, label: "Kingbase数据库" },
      { type: "gaussdb", port: 8000, label: "GaussDB数据库" },
      { type: "highgo", port: 5866, label: "HighGo数据库" },
    ] as const

    for (const tc of pgWireCases) {
      assert.equal(mapConnectorToDbKind(tc.type), "postgres")
      const meta = getConnectorMeta(tc.type)
      assert.equal(meta.defaultPort, tc.port)
      assert.equal(meta.label, tc.label)

      const html = renderToStaticMarkup(
        React.createElement(DatabaseConnectorForm, {
          connectorType: tc.type,
          projectId: "p-m3",
          projectParams: [],
          connectionHistory: [],
          onUpdateConnectionHistory: noop,
          onConfirm: noop,
          onCancel: noop,
          onToast: noop,
        }),
      )
      assert.ok(html.includes(tc.label), `Missing label ${tc.label}`)
      assert.ok(html.includes("PostgreSQL 协议兼容"), `Missing PG wire badge for ${tc.type}`)
      assert.ok(html.includes(`value="${tc.port}"`), `Missing default port ${tc.port} for ${tc.type}`)
      assert.ok(html.includes("数据库模式"), `Missing schema field for ${tc.type}`)
      assert.ok(html.includes("默认数据库"), `Missing defaultDatabase field for ${tc.type}`)
    }
  })

  it("enforces strict read-only HTTP-SQL guards and handles ClickHouse FORMAT comments & response parsing", () => {
    for (const safeSql of [
      "SELECT id, region FROM metrics LIMIT 10",
      "WITH cte AS (SELECT 1 AS n) SELECT * FROM cte",
      "SHOW DATABASES",
      "SHOW TABLES",
      "DESCRIBE metrics",
      "DESC metrics",
      "SELECT replace(name, 'a', 'b') AS clean, `drop` FROM items",
    ]) {
      assert.doesNotThrow(() => assertReadOnlyHttpSql(safeSql), `Expected allow: ${safeSql}`)
    }

    for (const dangerousSql of [
      "DROP TABLE metrics",
      "DELETE FROM metrics WHERE id = 1",
      "INSERT INTO metrics VALUES (1)",
      "UPDATE metrics SET v = 0",
      "ALTER TABLE metrics ADD COLUMN x Int32",
      "CREATE TABLE evil (id Int32)",
      "TRUNCATE TABLE metrics",
      "ATTACH TABLE metrics",
      "DETACH TABLE metrics",
      "SYSTEM RELOAD CONFIG",
      "KILL QUERY WHERE query_id = '1'",
      "RENAME TABLE a TO b",
      "EXPLAIN SELECT 1",
      "SELECT 1 INTO OUTFILE '/tmp/x'",
      "SELECT 1; DROP TABLE metrics",
      "WITH del AS (DELETE FROM t RETURNING *) SELECT * FROM del",
      "SELECT 1 /*! ; DROP TABLE t */",
    ]) {
      assert.throws(() => assertReadOnlyHttpSql(dangerousSql), `Expected reject: ${dangerousSql}`)
    }

    assert.equal(
      appendClickHouseFormat("SELECT 1 -- trailing comment"),
      "SELECT 1 -- trailing comment\nFORMAT JSONCompact",
    )
    assert.equal(
      appendClickHouseFormat("SELECT 1; -- trailing comment"),
      "SELECT 1 -- trailing comment\nFORMAT JSONCompact",
    )
    assert.equal(
      appendClickHouseFormat("SELECT 1 FORMAT JSON; -- keep format"),
      "SELECT 1 FORMAT JSON -- keep format",
    )

    // Single-line JSONCompact rawText (even if rawData was not pre-decoded object)
    const compactRawText = JSON.stringify({
      meta: [
        { name: "city", type: "String" },
        { name: "count", type: "UInt32" },
      ],
      data: [["Shanghai", 42]],
      rows: 1,
    })
    const compactTbl = parseClickHouseResponse(compactRawText, compactRawText, "ch_tbl")
    assert.deepEqual(compactTbl.columns, ["city", "count"])
    assert.deepEqual(compactTbl.rows, [{ city: "Shanghai", count: 42 }])

    // JSONEachRow NDJSON fallback
    const ndjson = '{"city":"Beijing","count":10}\n{"city":"Shenzhen","count":20}'
    const ndTbl = parseClickHouseResponse(undefined, ndjson, "nd_tbl")
    assert.deepEqual(ndTbl.rows, [
      { city: "Beijing", count: 10 },
      { city: "Shenzhen", count: 20 },
    ])

    // JSON exception & plain-text ClickHouse errors throw
    assert.throws(
      () => parseClickHouseResponse({ exception: "Code: 60. DB::Exception: Table default.missing doesn't exist" }, ""),
      /DB::Exception/,
    )
    assert.throws(
      () => parseClickHouseResponse(undefined, "Code: 62. DB::Exception: Syntax error: failed at position 1"),
      /DB::Exception/,
    )

    // TDengine v2/v3 parsing & error
    const tdOk = parseTdengineResponse(
      {
        code: 0,
        column_meta: [
          ["ts", "TIMESTAMP", 8],
          ["voltage", "FLOAT", 4],
        ],
        data: [["2026-12-18 10:00:00", 220.5]],
      },
      "",
      "meters",
    )
    assert.deepEqual(tdOk.columns, ["ts", "voltage"])
    assert.deepEqual(tdOk.rows, [{ ts: "2026-12-18 10:00:00", voltage: 220.5 }])
    assert.throws(
      () => parseTdengineResponse({ code: 896, desc: "Syntax error near DROP" }, ""),
      /Syntax error near DROP/,
    )
  })

  it("routes ClickHouse/TDengine with endpoint through native HTTP-SQL and validates tables & read-only SQL", async () => {
    const prevFetch = globalThis.fetch
    const capturedRequests: Array<{ url: string; method?: string; headers: Record<string, string>; body?: unknown; auth?: unknown }> = []

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const req = decodeDataProxyRequest(new Uint8Array(init?.body as ArrayBuffer))
      capturedRequests.push({
        url: req.url,
        method: req.method,
        headers: req.headers ?? {},
        body: req.body,
        auth: req.auth,
      })

      if (req.url.includes(":8123")) {
        const sql = String(req.body ?? "")
        const payload = sql.includes("system.tables") || sql.includes("SHOW TABLES")
          ? { meta: [{ name: "name", type: "String" }], data: [["events"]], rows: 1 }
          : { meta: [{ name: "id", type: "UInt32" }], data: [[7]], rows: 1 }
        const resp = encodeDataProxyResponse({
          status: 200,
          headers: { "content-type": "application/json" },
          bodyJson: payload,
          elapsedMs: 1,
        })
        return new Response(resp.slice().buffer, {
          status: 200,
          headers: { "Content-Type": "application/x-flatbuffers" },
        })
      }

      if (req.url.includes(":6041/rest/sql")) {
        const resp = encodeDataProxyResponse({
          status: 200,
          headers: { "content-type": "application/json" },
          bodyJson: {
            code: 0,
            column_meta: [["ts", "TIMESTAMP", 8], ["val", "FLOAT", 4]],
            data: [["2026-12-18 12:00:00", 19.2]],
          },
          elapsedMs: 1,
        })
        return new Response(resp.slice().buffer, {
          status: 200,
          headers: { "Content-Type": "application/x-flatbuffers" },
        })
      }

      throw new Error(`Unexpected proxy target: ${req.url}`)
    }) as typeof fetch

    try {
      // ClickHouse with endpoint set (must NOT be hijacked by JSON bridgeUrl branch!)
      const chEndpointSource: DataSourceDef = {
        ...createDefaultSourceForConnector("clickhouse", "p-ch"),
        endpoint: "http://127.0.0.1:8123/",
        config: {
          host: "127.0.0.1",
          port: "8123",
          endpoint: "http://127.0.0.1:8123/",
          database: "analytics",
          mode: "sql",
          sql: "SELECT id FROM events -- check comment",
        },
      }
      const chRes = await executeDataSource(chEndpointSource)
      assert.equal(chRes.error, undefined)
      assert.deepEqual(chRes.tables[0]?.rows, [{ id: 7 }])
      assert.equal(capturedRequests[0]?.url, "http://127.0.0.1:8123/")
      assert.ok(String(capturedRequests[0]?.body).includes("\nFORMAT JSONCompact"))

      // ClickHouse rejects non-readonly SQL before hitting proxy
      const countBeforeReject = capturedRequests.length
      const chMutateRes = await executeDataSource({
        ...chEndpointSource,
        config: { ...chEndpointSource.config, sql: "DROP TABLE events" },
      })
      assert.match(chMutateRes.error ?? "", /只读/)
      assert.equal(capturedRequests.length, countBeforeReject)

      // ClickHouse tables mode rejects missing selectedTables when system.tables lists ["events"]
      const chMissingTblRes = await executeDataSource({
        ...chEndpointSource,
        config: {
          ...chEndpointSource.config,
          mode: "tables",
          selectedTables: ["non_existent_table"],
          sql: "",
        },
      })
      assert.ok(chMissingTblRes.error?.includes("数据表或视图不存在"))

      // TDengine with endpoint & Taosd token + read-only guard
      const tdSource: DataSourceDef = {
        ...createDefaultSourceForConnector("tdengine", "p-td"),
        endpoint: "http://127.0.0.1:6041/rest/sql",
        config: {
          host: "127.0.0.1",
          port: "6041",
          endpoint: "http://127.0.0.1:6041/rest/sql",
          database: "power",
          token: "taos-secret",
          mode: "sql",
          sql: "SELECT ts, val FROM meters LIMIT 5;",
        },
      }
      const tdRes = await executeDataSource(tdSource)
      assert.equal(tdRes.error, undefined)
      assert.deepEqual(tdRes.tables[0]?.rows, [{ ts: "2026-12-18 12:00:00", val: 19.2 }])
      const tdCall = capturedRequests.find((r) => r.url.includes(":6041/rest/sql/power"))
      assert.ok(tdCall, "Expected TDengine REST URL with /power database")
      assert.equal(tdCall?.headers.Authorization, "Taosd taos-secret")

      const tdMutateRes = await executeDataSource({
        ...tdSource,
        config: { ...tdSource.config, sql: "DELETE FROM meters" },
      })
      assert.match(tdMutateRes.error ?? "", /只读/)
    } finally {
      globalThis.fetch = prevFetch
    }
  })

  it("handles proprietary bridgeUrl ok:false/error responses and renders BOUNDARY_LOCAL_EQUIV guidance", async () => {
    for (const propType of ["oracle", "dm", "hana", "hive", "shentong", "gbase8s", "presto"]) {
      assert.equal(mapConnectorToDbKind(propType), null)
      const html = renderToStaticMarkup(
        React.createElement(DatabaseConnectorForm, {
          connectorType: propType,
          projectId: "p-prop",
          projectParams: [],
          connectionHistory: [],
          onUpdateConnectionHistory: noop,
          onConfirm: noop,
          onCancel: noop,
          onToast: noop,
        }),
      )
      assert.ok(html.includes("BOUNDARY_LOCAL_EQUIV"), `${propType} missing BOUNDARY_LOCAL_EQUIV`)
      assert.ok(html.includes("bridgeUrl"), `${propType} missing bridgeUrl field`)
      assert.ok(html.includes("noValidate"), `${propType} missing noValidate`)
    }

    const prevFetch = globalThis.fetch
    let mode: "ok_false" | "error_field" = "ok_false"
    globalThis.fetch = (async () => {
      const bodyJson =
        mode === "ok_false"
          ? { ok: false, message: "OCI bridge auth rejected" }
          : { error: "ORA-00942: table or view does not exist" }
      const resp = encodeDataProxyResponse({
        status: 200,
        headers: { "content-type": "application/json" },
        bodyJson,
        elapsedMs: 1,
      })
      return new Response(resp.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    try {
      const oracleSrc: DataSourceDef = {
        ...createDefaultSourceForConnector("oracle", "p-ora"),
        config: {
          host: "ora.internal",
          port: "1521",
          bridgeUrl: "https://bridge.example.com/sql",
          mode: "sql",
          sql: "SELECT 1 FROM DUAL",
        },
      }
      const connFail = await testDbConnection(oracleSrc)
      assert.equal(connFail.ok, false)
      assert.equal(connFail.message, "OCI bridge auth rejected")

      const execFail1 = await executeDataSource(oracleSrc)
      assert.equal(execFail1.error, "OCI bridge auth rejected")

      mode = "error_field"
      const execFail2 = await executeDataSource(oracleSrc)
      assert.equal(execFail2.error, "ORA-00942: table or view does not exist")
    } finally {
      globalThis.fetch = prevFetch
    }
  })

  it("renders PlatformConnectorForm via ConnectorFormBody and executes platform auth without header collisions", async () => {
    const cases = [
      { type: "shb-data-manager", label: "山海鲸数据管家", specificText: "数据集 ID" },
    ] as const

    assert.equal(isPlatformConnectorType("washi-iot"), false)
    assert.equal(isPlatformConnectorType("banban-lowcode"), false)

    for (const tc of cases) {
      const html = renderToStaticMarkup(
        React.createElement(ConnectorFormBody, {
          connectorType: tc.type,
          projectId: "p-plat",
          projectParams: [],
          connectionHistory: [],
          onUpdateConnectionHistory: noop,
          onConfirm: noop,
          onCancel: noop,
        }),
      )
      assert.ok(html.includes(`data-testid="platform-connector-form-`), `${tc.type} must route to PlatformConnectorForm`)
      assert.equal(html.includes(`data-testid="db-connector-form-`), false, `${tc.type} must not render DatabaseConnectorForm`)
      assert.ok(html.includes(tc.label))
      assert.ok(html.includes(tc.specificText))
      assert.ok(html.includes("BOUNDARY_LOCAL_EQUIV"))
      assert.ok(html.includes("自定义路径"))
      assert.ok(html.includes("noValidate"))
      assert.ok(html.includes('step="1"'))
    }

    const directHtml = renderToStaticMarkup(
      React.createElement(PlatformConnectorForm, {
        connectorType: "shb-data-manager",
        projectId: "p-plat",
        projectParams: [],
        connectionHistory: [],
        onUpdateConnectionHistory: noop,
        onConfirm: noop,
        onCancel: noop,
        onToast: noop,
      }),
    )
    assert.ok(directHtml.includes("测试连接并预览"))

    // Empty endpoint fails clearly
    const emptyErr = await executeDataSource({
      ...createDefaultSourceForConnector("shb-data-manager", "p-plat"),
      endpoint: "",
      config: { endpoint: "" },
    })
    assert.equal(emptyErr.error, "请输入平台接口地址")

    // apiKey authMethod with both appKey and token + custom authHeaderName='X-App-Key' avoids collision
    const prevFetch = globalThis.fetch
    let capturedProxyReq: ReturnType<typeof decodeDataProxyRequest> | undefined
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedProxyReq = decodeDataProxyRequest(new Uint8Array(init?.body as ArrayBuffer))
      const resp = encodeDataProxyResponse({
        status: 200,
        headers: { "content-type": "application/json" },
        bodyJson: [{ device: "sensor-1", temp: 25.1 }],
        elapsedMs: 1,
      })
      return new Response(resp.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    try {
      const platRes = await executeDataSource({
        ...createDefaultSourceForConnector("shb-data-manager", "p-plat"),
        endpoint: "https://mgr.example.com",
        method: "POST",
        config: {
          endpoint: "https://mgr.example.com",
          apiPath: "/api/data",
          method: "POST",
          authMethod: "apiKey",
          authHeaderName: "X-App-Key",
          appKey: "ak-123",
          token: "tok-999",
          datasetId: "ds-1",
        },
      })
      assert.equal(platRes.error, undefined)
      assert.deepEqual(platRes.tables[0]?.rows, [{ device: "sensor-1", temp: 25.1 }])
      if (!capturedProxyReq) {
        assert.fail("Expected capturedProxyReq to be defined")
      }
      assert.equal(capturedProxyReq.url, "https://mgr.example.com/api/data")
      assert.equal(capturedProxyReq.headers?.["X-App-Id"], "ak-123")
      assert.deepEqual(capturedProxyReq.auth, {
        type: "apiKey",
        header: "X-App-Key",
        value: "tok-999",
      })
    } finally {
      globalThis.fetch = prevFetch
    }
  })
})
