import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { Builder, ByteBuffer } from "flatbuffers"

import {
  clampDbPort,
  dataDbApi,
  dataWebhookApi,
  mapConnectorToDbKind,
  validateWebhookIdentifiers,
  type ConnectionHistoryEntry,
  type DataConditionDef,
  type DataSourceDef,
  type ProjectSettings,
} from "@/lib/api"
import {
  AUTO_REFRESH_NOTICE,
  CONNECTOR_CATALOG,
  CONNECTOR_CATEGORIES,
  RED_BOXED_CONNECTOR_TYPES,
  DataRefreshManager,
  applyAuthHeaders,
  applyColumnSchemasToTable,
  applyDataSourceReplacement,
  applyStreamRowsMode,
  buildConditionContext,
  checkConnectorPlanAccess,
  checkReplaceStructureCompatibility,
  coerceCellByType,
  createStreamSubscription,
  defaultAccumulativeMaxRows,
  detectExcelFormat,
  enforceFileCopyPolicy,
  evaluateDataCondition,
  evaluateJsonPath,
  evaluateStateConditions,
  executeDataSource,
  executeHttpTransport,
  extractJsonTreeNodes,
  filterDataConditions,
  formatConnectionHistoryLabel,
  getConnectorByOfficialId,
  getConnectorMeta,
  getConnectorPlanRequirement,
  getRedBoxedConnectors,
  getSourceDataCategory,
  groupDataConditionsByFolder,
  inferColumnType,
  inspectReplacePrecondition,
  interpolateVariables,
  isEmptyWebhookPollPayload,
  isPassiveStreamSource,
  isSourceDataReadOnly,
  isUnmentionedSiblingTable,
  md5,
  mergeStreamLiveTables,
  normalizeConditionToBoard,
  normalizeRequestConcurrency,
  parsePayloadToTables,
  removeConnectionHistory,
  renameConnectionHistory,
  resolveFileCopyPolicy,
  resolveLayerChartState,
  resolveRefreshIntervalSec,
  resolveTableRefreshIntervalSec,
  sanitizeConditionContextForVendor,
  sanitizeOutOfBoundsIndexForVendor,
  selectNextLayerNodes,
  shouldAutoRefreshRun,
  signJwtBearerToken,
  signOAuth1Request,
  suggestReplaceFieldMappings,
  testDbConnection,
  upsertConnectionHistory,
  validateCsvUtf8Bytes,
  validateDataConditionDef,
  validateInfluxFluxQuery,
  validateWebSocketConfig,
  type DataSourceExecutionResult,
  type ResolvedTable,
} from "@/lib/dataEngine"
import {
  DTDF_CORRUPT_PARSE_ERROR,
  decodeDataProxyRequest,
  encodeDataParseRequest,
  encodeDataProxyResponse,
  encodeDataValueT,
} from "@/lib/dataFeedWire"
import {
  CatalogMessageKind,
  ProjectCatalogEnvelope,
} from "@/lib/generated/project-catalog/project_catalog"
import { DTPC_CONTENT_TYPE } from "@/lib/projectCatalogWire"
import type { EditableLayer } from "@/lib/editorTypes"
import {
  DataFeedEnvelope,
  DataFeedEnvelopeT,
  DataFeedKind,
  DataParseFormat,
  DataParsedTableT,
  DataParseResponseMsgT,
  DataProxyResponseMsg,
  DataRowT,
  DataValue,
  DataValueKind,
  DataValueT,
  DbConnectRequest,
  DbConnectResponseT,
  DbKind,
  DbQueryMode,
  DbQueryRequest,
  DbQueryResponseT,
  DbTableInfoT,
  WebhookPollResponseT,
} from "@/lib/generated/data-feed/data_feed"
import { PublishedProject, RuntimeKind } from "@/lib/generated/published-project/published_project"
import { compilePublishedProjectBytes, decodePublishedProject } from "@/lib/publishedProject"

function finishDtdf(env: DataFeedEnvelopeT): Uint8Array {
  const builder = new Builder(512)
  DataFeedEnvelope.finishDataFeedEnvelopeBuffer(builder, env.pack(builder))
  return builder.asUint8Array()
}

function makeChartLayer(
  id: string,
  sourceId: string,
  tableId: string,
  nameCol = "month",
  valueCol = "revenue",
): EditableLayer {
  return {
    id,
    name: `Chart-${id}`,
    center: [0, 0, 0],
    size: [300, 1, 200],
    color: [0.1, 0.4, 0.8],
    category: "chart",
    chart: {
      kind: "bar",
      data: {
        sourceMode: "public",
        publicSourceId: sourceId,
        publicTableId: tableId,
        rows: [],
        chartInput: {
          columns: { name: nameCol, value: valueCol },
        },
        tBarFields: {
          category: nameCol,
          values: [valueCol],
        },
      },
    },
  }
}

describe("M2 Pure-TS Data Engine, DTDF Wire & Usage Conditions", () => {
  it("enforces Pure-TS isolation across dataEngine.ts and all src/lib/data/*.ts modules", () => {
    const dataEnginePath = path.resolve(process.cwd(), "backend\u200c/editor/src/lib/dataEngine.ts")
    const dataDir = path.resolve(process.cwd(), "backend\u200c/editor/src/lib/data")
    const files = [
      dataEnginePath,
      ...fs.readdirSync(dataDir).filter((f) => f.endsWith(".ts")).map((f) => path.join(dataDir, f)),
    ]
    const engineSrc = fs.readFileSync(dataEnginePath, "utf8")
    assert.ok(engineSrc.includes('typeof window !== "undefined"'))

    for (const file of files) {
      const src = fs.readFileSync(file, "utf8")
      assert.equal(/from\s+["']react(-dom)?["']/.test(src), false, `${file} must not import React`)
      assert.equal(/\bdocument\./.test(src), false, `${file} must not reference document.`)
    }
  })

  it("clamps DB ports, maps connector types to DbKind, and validates Webhook identifiers", () => {
    assert.equal(clampDbPort(-10), 0)
    assert.equal(clampDbPort(70000), 65535)
    assert.equal(clampDbPort(3306.8), 3306)
    assert.equal(clampDbPort(Number.NaN), 0)

    assert.equal(mapConnectorToDbKind("mysql"), "mysql")
    assert.equal(mapConnectorToDbKind("sqlserver"), "mssql")
    assert.equal(mapConnectorToDbKind("postgresql"), "postgres")
    assert.equal(mapConnectorToDbKind("mongodb"), "mongodb")
    assert.equal(mapConnectorToDbKind("influxdb"), "influxdb")
    assert.equal(mapConnectorToDbKind("sqlite"), "sqlite")
    assert.equal(mapConnectorToDbKind("api"), null)

    const okWebhook = validateWebhookIdentifiers("11111111-1111-4111-8111-111111111111", "sensor_01-A")
    assert.equal(okWebhook.ok, true)
    const badUuid = validateWebhookIdentifiers("not-a-uuid", "sensor_01")
    assert.equal(badUuid.ok, false)
    const badChan = validateWebhookIdentifiers("11111111-1111-4111-8111-111111111111", "bad channel!")
    assert.equal(badChan.ok, false)

    assert.equal(
      dataWebhookApi.buildIngestUrl("11111111-1111-4111-8111-111111111111", "alerts", "https://twin.test/"),
      "https://twin.test/api/webhooks/11111111-1111-4111-8111-111111111111/alerts",
    )
  })

  it("executes dataDbApi.connect/query and dataWebhookApi.poll/getData via DTDF FlatBuffers", async () => {
    const prevFetch = globalThis.fetch
    const calls: { url: string; method: string; contentType: string | null }[] = []

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      calls.push({ url, method: init?.method ?? "GET", contentType: headers.get("Content-Type") })

      if (url === "/api/data-db/connect") {
        const bytes = new Uint8Array(init?.body as ArrayBuffer)
        const env = DataFeedEnvelope.getRootAsDataFeedEnvelope(new ByteBuffer(bytes))
        assert.equal(env.kind(), DataFeedKind.DbConnectRequest)
        const req: DbConnectRequest | null = env.dbConnectRequest()
        assert.equal(req?.kind(), DbKind.Mysql)
        assert.equal(req?.port(), 65535)
        const resp = finishDtdf(
          new DataFeedEnvelopeT(
            DataFeedKind.DbConnectResponse,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            new DbConnectResponseT(true, ["app_db"], ["public"], [new DbTableInfoT("orders", "table")], "ok"),
          ),
        )
        return new Response(resp.slice().buffer, {
          status: 200,
          headers: { "Content-Type": "application/x-flatbuffers" },
        })
      }

      if (url === "/api/data-db/query") {
        const bytes = new Uint8Array(init?.body as ArrayBuffer)
        const env = DataFeedEnvelope.getRootAsDataFeedEnvelope(new ByteBuffer(bytes))
        assert.equal(env.kind(), DataFeedKind.DbQueryRequest)
        const req: DbQueryRequest | null = env.dbQueryRequest()
        assert.equal(req?.kind(), DbKind.Postgres)
        assert.equal(req?.mode(), DbQueryMode.Sql)
        assert.equal(req?.sql(), "SELECT * FROM orders WHERE region = {:region} AND limit_n = {limit:10}")
        const tbl = new DataParsedTableT(
          ["orders"],
          "orders",
          ["id", "total"],
          [
            new DataRowT([
              new DataValueT(DataValueKind.Text, false, 0n, 0, "O-1"),
              new DataValueT(DataValueKind.Int, false, 320n),
            ]),
          ],
          "orders",
        )
        const resp = finishDtdf(
          new DataFeedEnvelopeT(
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
            new DbQueryResponseT([tbl], 9n, []),
          ),
        )
        return new Response(resp.slice().buffer, {
          status: 200,
          headers: { "Content-Type": "application/x-flatbuffers" },
        })
      }

      const tbl = new DataParsedTableT(
        ["events"],
        "events",
        ["device", "temp"],
        [
          new DataRowT([
            new DataValueT(DataValueKind.Text, false, 0n, 0, "dev-A"),
            new DataValueT(DataValueKind.Float, false, 0n, 36.5),
          ]),
        ],
        "events",
      )
      const resp = finishDtdf(
        new DataFeedEnvelopeT(
          DataFeedKind.WebhookPollResponse,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          new WebhookPollResponseT([encodeDataValueT({ device: "dev-A", temp: 36.5 })], [tbl], 1n),
        ),
      )
      return new Response(resp.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    try {
      const conn = await dataDbApi.connect({ kind: "mysql", host: "127.0.0.1", port: 99999, password: "pw" })
      assert.equal(conn.ok, true)
      assert.deepEqual(conn.databases, ["app_db"])

      const qr = await dataDbApi.query({
        kind: mapConnectorToDbKind("postgresql")!,
        host: "127.0.0.1",
        port: 5432,
        mode: "sql",
        sql: "SELECT * FROM orders WHERE region = {:region} AND limit_n = {limit:10}",
        params: { region: "east" },
      })
      assert.equal(qr.tables[0]?.rows[0]?.total, 320)

      const whPoll = await dataWebhookApi.poll({
        projectId: "11111111-1111-4111-8111-111111111111",
        channel: "telemetry",
        clear: true,
        maxRows: 100,
      })
      assert.equal(whPoll.totalReceived, 1)
      assert.equal(whPoll.tables[0]?.rows[0]?.temp, 36.5)

      const whGet = await dataWebhookApi.getData(
        "11111111-1111-4111-8111-111111111111",
        "telemetry",
        { clear: false, maxRows: 50 },
      )
      assert.equal(whGet.events.length, 1)
      assert.equal(
        calls.some((c) => c.url.includes("/api/webhooks/11111111-1111-4111-8111-111111111111/telemetry/data?clear=false&max_rows=50")),
        true,
      )
    } finally {
      globalThis.fetch = prevFetch
    }
  })

  it("roundtrips M2 extended schema in DTPJ without resurrecting deleted empty arrays or mis-encoding Uint8Array", () => {
    const historyEntry: ConnectionHistoryEntry = {
      id: "hist-1",
      connectorType: "postgresql",
      alias: "生产PG",
      host: "10.0.0.5",
      port: 5432,
      username: "postgres",
      database: "analytics",
      schema: "public",
      charset: "utf8",
      ssl: true,
      updatedAt: "2026-11-30T10:00:00Z",
    }
    const ds: DataSourceDef = {
      id: "ds-pg",
      name: "新的Pgsql",
      type: "postgresql",
      connectorType: "postgresql",
      dataCategory: "dynamic",
      planTier: "free",
      copyToProjectRoot: false,
      connectionHistoryId: "hist-1",
      lastImportedAt: "2026-11-30T10:01:00Z",
      filePath: "",
      unsaved: false,
      columnSchemas: [{ name: "销售额", originalName: "amount", type: "number", alias: "销售额" }],
      endpoint: "",
      refreshSec: 10,
      sampleJson: "[]",
      updatedAt: "2026-11-30T10:01:00Z",
      refreshPolicy: { enabled: true, mode: "preset", presetId: "10s", intervalSec: 10 },
      tables: [
        {
          id: "t-orders",
          name: "orders",
          columns: ["销售额"],
          columnSchemas: [{ name: "销售额", originalName: "amount", type: "number", alias: "销售额" }],
          refreshPolicy: { mode: "custom", customSec: 30, intervalSec: 30, enabled: true },
          used: true,
        },
      ],
      config: {
        rawBytesList: new Uint8Array([1, 2, 3, 4]),
      },
    }
    const cond: DataConditionDef = {
      id: "c-1",
      name: "高销售额",
      folder: "业务告警",
      field: "销售额",
      operator: "gt",
      value: "100",
      groups: [
        {
          id: "g-1",
          rules: [
            {
              id: "r-1",
              sourceId: "ds-pg:t-orders",
              selector: "any",
              index: 1,
              field: "销售额",
              operator: "gt",
              value: "100",
            },
          ],
        },
      ],
    }
    const settings: ProjectSettings = {
      params: [{ key: "region", value: "east" }],
      projectParams: { region: "east" },
      requestConcurrency: 4,
      planTier: "basic",
      connectionHistory: [historyEntry],
      otherSettings: { requestConcurrency: 4, theme: "dark" },
      dataSources: [ds],
      dataConditions: [cond],
    }

    const baseProject = {
      id: "22222222-2222-4222-8222-222222222222",
      name: "M2DtpjTest",
      kind: "project" as const,
      folderId: null,
      tags: [] as string[],
      templateId: null,
      scene: null,
      draftRevision: null,
      publishedHash: null,
      createdAt: "",
      updatedAt: "",
      publishedSlug: null,
    }

    const bytes = compilePublishedProjectBytes({
      ...baseProject,
      boards: [{ id: "33333333-3333-4333-8333-333333333333", name: "B1", scene: { view: "board", cuboids: [] } }],
      settings,
      projectSettings: settings,
      dataSources: [ds],
      dataConditions: [cond],
    })
    const decoded = decodePublishedProject(bytes.slice().buffer)
    assert.equal(decoded.dataSources?.length, 1)
    assert.equal(decoded.dataSources?.[0]?.connectionHistoryId, "hist-1")
    assert.equal(decoded.dataSources?.[0]?.tables?.[0]?.refreshPolicy?.mode, "custom")
    assert.equal(decoded.dataConditions?.[0]?.folder, "业务告警")
    assert.equal(decoded.projectSettings?.requestConcurrency, 4)
    assert.equal(decoded.projectSettings?.connectionHistory?.[0]?.alias, "生产PG")

    // Verify Uint8Array encoded as RuntimeKind.List (not RuntimeKind.Fields {"0": ...})
    const pubProj = PublishedProject.getRootAsPublishedProject(new ByteBuffer(bytes))
    assert.ok(pubProj.runtimeLength() >= 1)
    assert.deepEqual(decoded.dataSources?.[0]?.config?.rawBytesList, [1, 2, 3, 4])
    const rt = pubProj.runtime(0)
    assert.equal(rt?.kind(), RuntimeKind.Fields)

    // Verify deleting all dataSources & dataConditions ([] empty arrays) does NOT resurrect from firstScene
    const clearedBytes = compilePublishedProjectBytes({
      ...baseProject,
      boards: decoded.boards,
      settings: { ...settings, dataSources: [], dataConditions: [] },
      projectSettings: { ...settings, dataSources: [], dataConditions: [] },
      dataSources: [],
      dataConditions: [],
    })
    const decodedCleared = decodePublishedProject(clearedBytes.slice().buffer)
    assert.equal(decodedCleared.dataSources, undefined)
    assert.equal(decodedCleared.dataConditions, undefined)
  })

  it("exposes all 13 red-boxed connectors with exact official defaults, plan badges, and schemas", () => {
    assert.equal(CONNECTOR_CATEGORIES.length, 4)
    assert.equal(CONNECTOR_CATALOG.length, 29)
    const redBoxed = getRedBoxedConnectors()
    assert.equal(redBoxed.length, RED_BOXED_CONNECTOR_TYPES.length)
    assert.equal(redBoxed.length, 13)

    const expected: Record<string, { officialId: string; planTier: "free" | "basic"; dataCategory: "static" | "dynamic"; defaultName: string; dialogTitle: string }> = {
      api: { officialId: "connectors_apiV2", planTier: "free", dataCategory: "dynamic", defaultName: "apiv2", dialogTitle: "连接API" },
      websocket: { officialId: "connectors_websocket", planTier: "basic", dataCategory: "dynamic", defaultName: "新的Websocket数据", dialogTitle: "添加Websocket连接" },
      webhook: { officialId: "connectors_webhook", planTier: "basic", dataCategory: "dynamic", defaultName: "新的Webhook数据", dialogTitle: "添加Webhook连接" },
      postmessage: { officialId: "connectors_post-message", planTier: "basic", dataCategory: "dynamic", defaultName: "PostMessage消息", dialogTitle: "连接PostMessage" },
      excel: { officialId: "connectors_excel", planTier: "free", dataCategory: "static", defaultName: "新的Excel数据", dialogTitle: "连接Excel" },
      csv: { officialId: "connectors_csv", planTier: "free", dataCategory: "static", defaultName: "新的CSV数据", dialogTitle: "连接CSV" },
      json: { officialId: "connectors_json", planTier: "free", dataCategory: "static", defaultName: "新的JSON数据", dialogTitle: "连接JSON" },
      mysql: { officialId: "connectors_mysql", planTier: "free", dataCategory: "dynamic", defaultName: "新的Mysql", dialogTitle: "连接Mysql" },
      sqlserver: { officialId: "connectors_mssql", planTier: "free", dataCategory: "dynamic", defaultName: "新的SQL Server", dialogTitle: "连接SQL Server" },
      postgresql: { officialId: "connectors_pgsql", planTier: "free", dataCategory: "dynamic", defaultName: "新的Pgsql", dialogTitle: "连接Pgsql" },
      mongodb: { officialId: "connectors_mongodb", planTier: "free", dataCategory: "dynamic", defaultName: "新的MongoDB", dialogTitle: "连接MongoDB" },
      influxdb: { officialId: "connectors_influxdb", planTier: "basic", dataCategory: "dynamic", defaultName: "新的InfluxDB", dialogTitle: "连接InfluxDB" },
      sqlite: { officialId: "connectors_sqlite", planTier: "basic", dataCategory: "dynamic", defaultName: "新的sqlite数据", dialogTitle: "连接sqlite" },
    }

    for (const [type, exp] of Object.entries(expected)) {
      const meta = getConnectorMeta(type)
      assert.equal(meta.redBoxed, true)
      assert.equal(meta.readOnly, true)
      assert.equal(meta.officialId, exp.officialId)
      assert.equal(meta.planTier, exp.planTier)
      assert.equal(meta.dataCategory, exp.dataCategory)
      assert.equal(meta.defaultName, exp.defaultName)
      assert.equal(meta.dialogTitle, exp.dialogTitle)
      assert.equal(getConnectorByOfficialId(exp.officialId)?.type, type)
    }

    assert.equal(getSourceDataCategory("excel"), "static")
    assert.equal(getSourceDataCategory("csv"), "static")
    assert.equal(getSourceDataCategory("json"), "static")
    assert.equal(getSourceDataCategory("mysql"), "dynamic")
  })

  it("enforces all usage conditions (plan gating, B/S file copy, playbackOnly, concurrency semaphore, UTF-8 CSV, WS {:param}, FIFO, replace precondition)", async () => {
    // 1. Plan gating
    assert.equal(getConnectorPlanRequirement("websocket"), "basic")
    assert.equal(getConnectorPlanRequirement("mysql"), "free")
    assert.equal(checkConnectorPlanAccess("websocket", "basic").allowed, true)
    const freeWs = checkConnectorPlanAccess("websocket", "free")
    assert.equal(freeWs.allowed, false)
    assert.equal(freeWs.badgeText, "基")
    assert.ok(freeWs.promptMessage?.includes("基础套餐"))

    // 2. Web B/S forced copyToProjectRoot
    const bsExcel = resolveFileCopyPolicy("excel", "bs", false)
    assert.equal(bsExcel.checked, true)
    assert.equal(bsExcel.disabled, true)
    assert.equal(bsExcel.canOpenFolder, false)
    const csExcel = resolveFileCopyPolicy("excel", "cs", true)
    assert.equal(csExcel.checked, true)
    assert.equal(csExcel.disabled, false)
    assert.equal(csExcel.canOpenFolder, true)
    const enforced = enforceFileCopyPolicy(
      { id: "f1", name: "x", type: "csv", endpoint: "", refreshSec: 0, sampleJson: "[]", updatedAt: "", copyToProjectRoot: false },
      "bs",
    )
    assert.equal(enforced.copyToProjectRoot, true)

    // 3. Read-only & auto-refresh notice
    assert.equal(isSourceDataReadOnly("mysql"), true)
    assert.ok(AUTO_REFRESH_NOTICE.includes("全屏播放"))
    assert.equal(shouldAutoRefreshRun({ autoRefresh: true, playbackOnly: true, isPlayback: false }), false)
    assert.equal(shouldAutoRefreshRun({ autoRefresh: true, playbackOnly: true, isPlayback: true }), true)
    assert.equal(shouldAutoRefreshRun({ autoRefresh: true, playbackOnly: false, isPlayback: false }), true)

    // 4. CSV strict UTF-8 validation
    const gbkBytes = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4, 0x2c, 0x31])
    const badUtf8 = validateCsvUtf8Bytes(gbkBytes)
    assert.equal(badUtf8.ok, false)
    const csvErrRes = await executeDataSource({
      id: "csv-gbk",
      name: "GBK",
      type: "csv",
      connectorType: "csv",
      endpoint: "",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      config: { contentBytes: gbkBytes },
    })
    assert.ok(csvErrRes.error?.includes("UTF-8"))

    // 5. WebSocket {:param} pull-only guard
    const badWs = validateWebSocketConfig({
      endpoint: "ws://localhost:8080/ws",
      config: { wsMode: "push", eventParams: "room={:roomId}" },
    })
    assert.equal(badWs.ok, false)
    assert.equal(badWs.code, "ws-param-requires-pull")
    const goodWs = validateWebSocketConfig({
      endpoint: "ws://localhost:8080/ws",
      config: { wsMode: "pull", eventParams: "room={:roomId}" },
    })
    assert.equal(goodWs.ok, true)

    // 6. FIFO caps (100 WS/Webhook, 50 PostMessage)
    assert.equal(defaultAccumulativeMaxRows("websocket"), 100)
    assert.equal(defaultAccumulativeMaxRows("webhook"), 100)
    assert.equal(defaultAccumulativeMaxRows("postmessage"), 50)
    const existing = Array.from({ length: 48 }, (_, i) => ({ id: i }))
    const incoming = Array.from({ length: 5 }, (_, i) => ({ id: 48 + i }))
    const capped = applyStreamRowsMode(existing, incoming, "append", 50)
    assert.equal(capped.length, 50)
    assert.equal(capped[0]?.id, 3)
    assert.equal(capped[49]?.id, 52)

    // 7. Replace precondition
    assert.equal(inspectReplacePrecondition([]).canReplace, false)
    assert.equal(inspectReplacePrecondition([]).emptyMessage, "暂无需要替换的数据")
    const s1: DataSourceDef = { id: "s1", name: "S1", type: "json", endpoint: "", refreshSec: 0, sampleJson: "[]", updatedAt: "", tables: [{ id: "t1", name: "T1" }] }
    const s2: DataSourceDef = { id: "s2", name: "S2", type: "json", endpoint: "", refreshSec: 0, sampleJson: "[]", updatedAt: "", tables: [{ id: "t2", name: "T2" }] }
    assert.equal(inspectReplacePrecondition([s1, s2], new Set()).canReplace, false)
    assert.equal(inspectReplacePrecondition([s1, s2], new Set(["s1:t1"])).canReplace, true)

    // 8. Per-table refresh resolution & DataRefreshManager concurrency throttling + playbackOnly
    assert.equal(
      resolveTableRefreshIntervalSec(
        { refreshSec: 10 },
        { refreshPolicy: { mode: "follow_source" } },
      ),
      10,
    )
    assert.equal(
      resolveTableRefreshIntervalSec(
        { refreshSec: 10 },
        { refreshPolicy: { mode: "custom", customSec: 45 } },
      ),
      45,
    )
    assert.equal(normalizeRequestConcurrency(-3), 0)
    assert.equal(normalizeRequestConcurrency(2), 2)

    const prevFetch = globalThis.fetch
    let activeFetches = 0
    let maxObservedConcurrent = 0
    globalThis.fetch = (async () => {
      activeFetches += 1
      maxObservedConcurrent = Math.max(maxObservedConcurrent, activeFetches)
      await new Promise((r) => setTimeout(r, 15))
      activeFetches -= 1
      const respBytes = encodeDataProxyResponse({
        status: 200,
        headers: { "content-type": "application/json" },
        bodyJson: [{ ok: 1 }],
        elapsedMs: 2,
      })
      return new Response(respBytes.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    try {
      const manager = new DataRefreshManager(() => {}, { concurrencyLimit: 2 })
      const sources: DataSourceDef[] = Array.from({ length: 5 }, (_, idx) => ({
        id: `conc-${idx}`,
        name: `C${idx}`,
        type: "api",
        connectorType: "api",
        endpoint: `/api/mock-${idx}`,
        refreshSec: 1,
        sampleJson: "[]",
        updatedAt: "",
      }))
      // playbackOnly: true with isPlayback: false suppresses timers, but manual refreshAll still runs throttled
      manager.syncSources(sources, {
        autoRefresh: true,
        playbackOnly: true,
        isPlayback: false,
        requestConcurrency: 2,
      })
      const results = await manager.refreshAll()
      assert.equal(results.length, 5)
      assert.ok(maxObservedConcurrent <= 2 && maxObservedConcurrent >= 1, `Observed ${maxObservedConcurrent}`)
      manager.dispose()
    } finally {
      globalThis.fetch = prevFetch
    }
  })

  it("supports MD5 signing, JWT Bearer (verified via SubtleCrypto), OAuth 1.0, {:param} interpolation, Auto-parse vs JSONPath & column schemas", async () => {
    // 1. RFC 1321 MD5
    assert.equal(md5(""), "d41d8cd98f00b204e9800998ecf8427e")
    assert.equal(md5("abc"), "900150983cd24fb0d6963f7d28e17f72")

    // 2. Interpolation ({{var}}, {:param}, {param:default})
    assert.equal(
      interpolateVariables("https://api.test/{:tenant}/items?env={{env}}&limit={limit:20}", {
        tenant: "acme",
        env: "prod",
      }),
      "https://api.test/acme/items?env=prod&limit=20",
    )

    // 3. Genuine JWT HS256 signing & cryptographic verification
    const jwtSecret = "super-secret-jwt-key"
    const jwt = await signJwtBearerToken({
      type: "jwt",
      algorithm: "HS256",
      secret: jwtSecret,
      secretBase64Encoded: false,
      payloadJson: JSON.stringify({ sub: "user-1", role: "admin" }),
    })
    const [hB64, pB64, sigB64] = jwt.split(".")
    assert.ok(hB64 && pB64 && sigB64)
    const verifyKey = await globalThis.crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(jwtSecret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    )
    const sigPad = sigB64.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (sigB64.length % 4)) % 4)
    const sigRaw = Uint8Array.from(Buffer.from(sigPad, "base64"))
    const jwtValid = await globalThis.crypto.subtle.verify(
      "HMAC",
      verifyKey,
      sigRaw,
      new TextEncoder().encode(`${hB64}.${pB64}`),
    )
    assert.equal(jwtValid, true)

    // 4. Genuine OAuth 1.0 HMAC-SHA256 & PLAINTEXT
    const oauthPlain = await signOAuth1Request(
      {
        type: "oauth1",
        signatureMethod: "PLAINTEXT",
        consumerKey: "ck",
        consumerSecret: "cs",
        accessToken: "at",
        tokenSecret: "ts",
        nonce: "n1",
        timestamp: "1700000000",
      },
      { method: "GET", url: "https://api.test/v1/data", headers: {}, query: {} },
    )
    assert.equal(oauthPlain.signature, "cs&ts")
    assert.ok(oauthPlain.headers.Authorization?.startsWith("OAuth "))

    const oauthHmac = await signOAuth1Request(
      {
        type: "oauth1",
        signatureMethod: "HMAC-SHA256",
        consumerKey: "ck",
        consumerSecret: "cs",
        accessToken: "at",
        tokenSecret: "ts",
        nonce: "n2",
        timestamp: "1700000000",
        addTo: "query_or_body",
      },
      { method: "GET", url: "https://api.test/v1/data", headers: {}, query: { q: "1" } },
    )
    assert.ok(oauthHmac.query.oauth_signature && oauthHmac.query.oauth_signature.length > 10)

    // 5. API pipeline with signingKey + JWT + x-www-form-urlencoded + Auto-parse [object Object]
    const prevFetch = globalThis.fetch
    let capturedProxyUrl = ""
    let capturedQuery: Record<string, string> = {}
    let capturedHeaders: Record<string, string> = {}
    let capturedBody: unknown
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const req = decodeDataProxyRequest(new Uint8Array(init?.body as ArrayBuffer))
      capturedProxyUrl = req.url
      capturedQuery = req.query ?? {}
      capturedHeaders = req.headers ?? {}
      capturedBody = req.body
      const respBytes = encodeDataProxyResponse({
        status: 200,
        headers: { "content-type": "application/json" },
        bodyJson: [{ id: 1, meta: { city: "SH" } }],
        bodyText: JSON.stringify([{ id: 1, meta: { city: "SH" } }]),
        elapsedMs: 2,
      })
      return new Response(respBytes.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    try {
      const apiRes = await executeDataSource(
        {
          id: "api-sign",
          name: "API",
          type: "api",
          connectorType: "api",
          endpoint: "/mock/{:org}/metrics",
          method: "POST",
          bodyMode: "x-www-form-urlencoded",
          body: { filter: "active" },
          signingKey: "my-key",
          auth: {
            type: "jwt",
            algorithm: "HS256",
            secret: "jwt-sec",
            payloadJson: '{"iss":"dt"}',
          },
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
        },
        { projectParams: [{ key: "org", value: "whale" }] },
      )
      assert.equal(capturedProxyUrl, "/mock/whale/metrics")
      assert.ok(capturedQuery.ts && capturedQuery.sign)
      assert.equal(capturedQuery.sign, md5(`${capturedQuery.ts}my-key`))
      assert.ok(capturedHeaders.Authorization?.startsWith("Bearer "))
      assert.equal(capturedHeaders["Content-Type"], "application/x-www-form-urlencoded")
      assert.equal(capturedBody, "filter=active")
      assert.equal(apiRes.tables[0]?.rows[0]?.meta, "[object Object]")
    } finally {
      globalThis.fetch = prevFetch
    }

    // 6. JSONPath selectNextLayerNodes + column schema alias/type override
    const sample = { users: [{ id: "10", profile: { city: "Hangzhou" }, tags: ["a", "b"] }] }
    const tree = extractJsonTreeNodes(sample)
    const usersNode = tree.children?.find((c) => c.key === "users")
    assert.ok(usersNode)
    const nextLayer = selectNextLayerNodes(usersNode)
    assert.ok(nextLayer.some((f) => f.name === "id" && f.jsonPath === "$.users[*].id"))

    const tables = parsePayloadToTables(sample, {
      id: "ds-jp",
      name: "JP",
      parseMode: "jsonPath",
      tables: [{ id: "t1", name: "Users", jsonPath: "$.users" }],
    })
    const aliased = applyColumnSchemasToTable(tables[0]!, [
      { name: "用户ID", originalName: "id", type: "number", alias: "用户ID" },
      { name: "tags", originalName: "tags", type: "array" },
    ])
    assert.equal(aliased.rows[0]?.["用户ID"], 10)
    assert.deepEqual(aliased.rows[0]?.tags, ["a", "b"])
    assert.equal(inferColumnType([true, false]), "boolean")
    assert.equal(coerceCellByType("2026-11-30", "date"), "2026-11-30")
  })

  it("handles Excel .xls/.xlsx multi-sheet parsing, 6-DB DTDF execution, connectionHistory, and Socket.io/Webhook/PostMessage streams", async () => {
    // 1. Excel .xls OLE2 magic detection & multi-sheet unpacking
    const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00])
    assert.equal(detectExcelFormat("report.xlsx", ole2), "xls")

    const prevFetch = globalThis.fetch
    let capturedParseFormat = -1
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === "/api/data-parse") {
        const env = DataFeedEnvelope.getRootAsDataFeedEnvelope(new ByteBuffer(new Uint8Array(init?.body as ArrayBuffer)))
        capturedParseFormat = env.parseRequest()?.format() ?? -1
        const s1 = new DataParsedTableT(
          ["Sheet1", "Sheet2"],
          "Sheet1",
          ["city", "count"],
          [new DataRowT([new DataValueT(DataValueKind.Text, false, 0n, 0, "北京"), new DataValueT(DataValueKind.Int, false, 5n)])],
          "Sheet1",
        )
        const s2 = new DataParsedTableT(
          ["Sheet1", "Sheet2"],
          "Sheet2",
          ["item", "price"],
          [new DataRowT([new DataValueT(DataValueKind.Text, false, 0n, 0, "A"), new DataValueT(DataValueKind.Float, false, 0n, 19.5)])],
          "Sheet2",
        )
        const resp = finishDtdf(
          new DataFeedEnvelopeT(DataFeedKind.ParseResponse, null, null, null, new DataParseResponseMsgT(s1, [s1, s2])),
        )
        return new Response(resp.slice().buffer, { status: 200, headers: { "Content-Type": "application/x-flatbuffers" } })
      }
      if (url === "/api/data-db/query") {
        const env = DataFeedEnvelope.getRootAsDataFeedEnvelope(new ByteBuffer(new Uint8Array(init?.body as ArrayBuffer)))
        const qReq = env.dbQueryRequest()!
        const tbl = new DataParsedTableT(
          ["metrics"],
          "metrics",
          ["kind_num", "val"],
          [new DataRowT([new DataValueT(DataValueKind.Int, false, BigInt(qReq.kind())), new DataValueT(DataValueKind.Int, false, 77n)])],
          "metrics",
        )
        const resp = finishDtdf(
          new DataFeedEnvelopeT(DataFeedKind.DbQueryResponse, null, null, null, null, null, null, null, null, null, new DbQueryResponseT([tbl], 3n, [])),
        )
        return new Response(resp.slice().buffer, { status: 200, headers: { "Content-Type": "application/x-flatbuffers" } })
      }
      if (url === "/api/data-webhook/poll") {
        const tbl = new DataParsedTableT(
          ["table"],
          "table",
          ["msg"],
          [new DataRowT([new DataValueT(DataValueKind.Text, false, 0n, 0, "hook-ok")])],
          "table",
        )
        const resp = finishDtdf(
          new DataFeedEnvelopeT(
            DataFeedKind.WebhookPollResponse,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            new WebhookPollResponseT([encodeDataValueT({ msg: "hook-ok" })], [tbl], 1n),
          ),
        )
        return new Response(resp.slice().buffer, { status: 200, headers: { "Content-Type": "application/x-flatbuffers" } })
      }
      return new Response("Not Found", { status: 404 })
    }) as typeof fetch

    try {
      const xlsRes = await executeDataSource({
        id: "xls-1",
        name: "Excel",
        type: "excel",
        connectorType: "excel",
        endpoint: "",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
        config: { filename: "legacy.xls", contentBytes: ole2 },
      })
      assert.equal(capturedParseFormat, DataParseFormat.Xls)
      assert.equal(xlsRes.tables.length, 2)
      assert.equal(xlsRes.tables[1]?.name, "Sheet2")

      // 2. All 6 DBs route to DTDF /api/data-db/query
      for (const [type, expectedKind] of [
        ["mysql", DbKind.Mysql],
        ["sqlserver", DbKind.Mssql],
        ["postgresql", DbKind.Postgres],
        ["mongodb", DbKind.Mongodb],
        ["influxdb", DbKind.Influxdb],
        ["sqlite", DbKind.Sqlite],
      ] as const) {
        const res = await executeDataSource({
          id: `db-${type}`,
          name: type,
          type,
          connectorType: type,
          endpoint: "",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
          config:
            type === "sqlite"
              ? { sqliteBytes: new Uint8Array([83, 81, 76, 105, 116, 101]) }
              : {
                  host: "127.0.0.1",
                  database: "demo",
                  password: "pw",
                  token: "tok",
                  influxVersion: "InfluxDB 3",
                  mode: "sql",
                  sql: "SELECT 1",
                },
        })
        assert.equal(res.error, undefined)
        assert.equal(res.tables[0]?.rows[0]?.kind_num, expectedKind)
      }

      // 3. InfluxDB v2 Flux range() validation & testDbConnection MySQL empty password guard
      assert.equal(validateInfluxFluxQuery('from(bucket: "b") |> filter(fn: (r) => true)').ok, false)
      assert.equal(validateInfluxFluxQuery('from(bucket: "b") |> range(start: -1h)').ok, true)
      const mysqlMissingPw = await testDbConnection({
        id: "m1",
        name: "M",
        type: "mysql",
        endpoint: "",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
        config: { host: "127.0.0.1", port: 3306, username: "root", password: "" },
      })
      assert.equal(mysqlMissingPw.ok, false)
      assert.equal(mysqlMissingPw.message, "请输入密码")

      // 4. ConnectionHistory CRUD
      let hist = upsertConnectionHistory([], {
        connectorType: "mysql",
        host: "127.0.0.1",
        port: 3306,
        username: "root",
      })
      assert.equal(formatConnectionHistoryLabel(hist[0]!), "127.0.0.1----3306----root")
      hist = renameConnectionHistory(hist, hist[0]!.id, "本地MySQL")
      assert.ok(formatConnectionHistoryLabel(hist[0]!).includes("本地MySQL"))
      hist = removeConnectionHistory(hist, hist[0]!.id)
      assert.equal(hist.length, 0)

      // 5. Webhook executeDataSource poll
      const whRes = await executeDataSource({
        id: "wh-1",
        name: "WH",
        type: "webhook",
        connectorType: "webhook",
        endpoint: "/api/webhooks/11111111-1111-4111-8111-111111111111/alerts",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
      })
      assert.equal(whRes.tables[0]?.rows[0]?.msg, "hook-ok")
    } finally {
      globalThis.fetch = prevFetch
    }

    // 6. Socket.io Engine.IO v4 handshake + pull event with {:param}
    const prevWs = (globalThis as { WebSocket?: unknown }).WebSocket
    const sentFrames: string[] = []
    ;(globalThis as { WebSocket?: unknown }).WebSocket = class FakeSocketIo {
      onmessage?: (ev: { data: unknown }) => void
      constructor(url: string) {
        assert.ok(url.includes("EIO=4&transport=websocket"))
        queueMicrotask(() => {
          this.onmessage?.({ data: '0{"sid":"abc"}' })
          this.onmessage?.({ data: "2" })
          this.onmessage?.({ data: "40" })
          this.onmessage?.({ data: '42["metrics",[{"val":88}]]' })
        })
      }
      send(data: string) {
        sentFrames.push(data)
      }
      close() {}
    }
    try {
      const sioRes = await executeDataSource(
        {
          id: "ws-sio",
          name: "SIO",
          type: "websocket",
          connectorType: "websocket",
          endpoint: "https://socket.example.com",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
          tables: [{ id: "t1", name: "metrics", eventName: "metrics", eventParams: "room={:room}" }],
          config: { protocol: "Socket.io", wsMode: "pull" },
        },
        { projectParams: [{ key: "room", value: "A1" }] },
      )
      assert.deepEqual(sentFrames, ["40", "3", '42["metrics",{"room":"A1"}]'])
      assert.equal(sioRes.tables[0]?.rows[0]?.val, 88)
    } finally {
      if (prevWs === undefined) delete (globalThis as { WebSocket?: unknown }).WebSocket
      else (globalThis as { WebSocket?: unknown }).WebSocket = prevWs
    }

    // 7. PostMessage subscription with linkId + FIFO 50 cap
    const prevWin = (globalThis as { window?: unknown }).window
    const listeners = new Map<string, Array<(ev: unknown) => void>>()
    ;(globalThis as { window?: unknown }).window = {
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        const arr = listeners.get(type) ?? []
        arr.push(fn)
        listeners.set(type, arr)
      },
      removeEventListener: (type: string, fn: (ev: unknown) => void) => {
        listeners.set(type, (listeners.get(type) ?? []).filter((f) => f !== fn))
      },
    }
    try {
      let latestCount = 0
      const sub = createStreamSubscription(
        {
          id: "pm-1",
          name: "PM",
          type: "postmessage",
          connectorType: "postmessage",
          endpoint: "",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
          config: { origin: "https://parent.test", linkId: "link-xyz", streamMode: "append" },
        },
        (tables) => {
          latestCount = tables[0]?.rows.length ?? 0
        },
      )
      const msgFn = listeners.get("message")?.[0]
      assert.ok(msgFn)
      // Wrong linkId ignored
      msgFn({ origin: "https://parent.test", data: { linkId: "other", data: [{ x: 1 }] } })
      assert.equal(latestCount, 0)
      // Matching linkId capped at 50
      msgFn({
        origin: "https://parent.test",
        data: { linkId: "link-xyz", data: Array.from({ length: 65 }, (_, i) => ({ x: i })) },
      })
      assert.equal(latestCount, 50)
      sub.close()
    } finally {
      if (prevWin === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = prevWin
    }
  })

  it("handles 替换数据源 compatibility & mapping and 数据条件 5x10 operators, special tokens & folder filtering", () => {
    // 1. 替换数据源
    const oldTbl = { id: "t-old", name: "Old", columns: ["month", "revenue", "legacy"] }
    const newTbl = { id: "t-new", name: "New", columns: ["month", "amount"] }
    const compat = checkReplaceStructureCompatibility([oldTbl], [newTbl])
    assert.equal(compat.compatible, false)
    assert.ok(compat.unmatchedFields.includes("Old.revenue"))

    const suggested = suggestReplaceFieldMappings(oldTbl, newTbl)
    assert.deepEqual(suggested, [
      { oldField: "month", newField: "month" },
      { oldField: "revenue", newField: "__none__" },
      { oldField: "legacy", newField: "__none__" },
    ])

    const layers = [makeChartLayer("layer-1", "ds-old", "t-old", "month", "revenue")]
    const conds: DataConditionDef[] = [
      {
        id: "dc-1",
        name: "Cond",
        field: "revenue",
        operator: "gt",
        value: "10",
        groups: [{ id: "g1", rules: [{ sourceId: "ds-old:t-old", field: "revenue", operator: "gt", value: "10" }] }],
      },
    ]
    const replaced = applyDataSourceReplacement({
      layers,
      dataConditions: conds,
      plan: [
        {
          oldSourceId: "ds-old",
          oldTableId: "t-old",
          oldTableName: "Old",
          newSourceId: "ds-new",
          newTableId: "t-new",
          newTableName: "New",
          fieldMappings: [
            { oldField: "month", newField: "month" },
            { oldField: "revenue", newField: "amount" },
            { oldField: "legacy", newField: "__none__" },
          ],
        },
      ],
    })
    assert.equal(replaced.replacedLayerCount, 1)
    assert.equal(replaced.replacedConditionCount, 1)
    const chartData = replaced.layers[0]?.chart?.data as Record<string, unknown>
    assert.equal(chartData.publicSourceId, "ds-new")
    assert.equal(chartData.publicTableId, "t-new")
    assert.equal((chartData.chartInput as { columns: Record<string, string> }).columns.value, "amount")
    assert.equal(replaced.dataConditions[0]?.groups?.[0]?.rules[0]?.field, "amount")

    // 2. 数据条件: 5 selectors x 10 operators + <行号>/<倒数行号>/<数据条数> + folder/search + validation
    assert.equal(validateDataConditionDef({ name: "X", field: "", groups: [] }).ok, false)
    const rows = [
      { label: "alpha-1", val: 10, note: "" },
      { label: "beta-2", val: 50, note: "warn" },
      { label: "gamma-3", val: 90, note: "ok" },
    ]
    const ctx = buildConditionContext({ projectParams: [{ key: "env", value: "prod" }] })

    const evalRule = (field: string, selector: string, operator: string, value: string, index = 1) =>
      evaluateDataCondition(
        normalizeConditionToBoard({
          id: "test",
          name: "test",
          field,
          operator: "eq",
          value,
          groups: [{ id: "g1", rules: [{ sourceId: "$current", selector, index, field, operator, value }] }],
        }),
        rows,
        ctx,
      ).matched

    // Selectors: first, last, any, every/all, index
    assert.equal(evalRule("val", "first", "eq", "10"), true)
    assert.equal(evalRule("val", "last", "gte", "90"), true)
    assert.equal(evalRule("val", "any", "gt", "80"), true)
    assert.equal(evalRule("val", "every", "gte", "10"), true)
    assert.equal(evalRule("label", "index", "contains", "beta", 2), true)

    // Operators: not_contains, empty, not_empty, neq, lt, lte
    assert.equal(evalRule("label", "first", "not_contains", "zzz"), true)
    assert.equal(evalRule("note", "first", "empty", ""), true)
    assert.equal(evalRule("note", "last", "not_empty", ""), true)
    assert.equal(evalRule("val", "first", "neq", "99"), true)
    assert.equal(evalRule("val", "first", "lt", "20"), true)
    assert.equal(evalRule("val", "first", "lte", "10"), true)

    // Special tokens: <行号>, <倒数行号>, <数据条数>
    assert.equal(evalRule("<行号>", "index", "eq", "2", 2), true)
    assert.equal(evalRule("<倒数行号>", "first", "eq", "3"), true)
    assert.equal(evalRule("<数据条数>", "first", "eq", "3"), true)

    // Folder grouping & keyword filtering
    const list = [
      { id: "1", name: "高温预警", folder: "设备" },
      { id: "2", name: "离线检测", folder: "设备" },
      { id: "3", name: "营收达标", folder: "财务" },
    ]
    assert.equal(filterDataConditions(list, { folder: "设备", keyword: "高温" }).length, 1)
    assert.equal(groupDataConditionsByFolder(list).length, 2)
  })

  it("covers r2 regressions (#1-#11), builtin:project-params OR-of-AND, and asymmetric RS256/ES256/RSA-SHA256 signing", async () => {
    // Fix #1: 替换数据源 preserves unselected tables on the same multi-table source
    const multiLayers = [
      makeChartLayer("l-t1", "ds-multi", "t1", "month", "revenue"),
      makeChartLayer("l-t2", "ds-multi", "t2", "month", "cost"),
    ]
    const multiConds: DataConditionDef[] = [
      {
        id: "dc-t1",
        name: "T1Cond",
        field: "revenue",
        operator: "gt",
        value: "10",
        groups: [{ id: "g1", rules: [{ sourceId: "ds-multi:t1", field: "revenue", operator: "gt", value: "10" }] }],
      },
      {
        id: "dc-t2",
        name: "T2Cond",
        field: "cost",
        operator: "gt",
        value: "5",
        groups: [{ id: "g1", rules: [{ sourceId: "ds-multi:t2", field: "cost", operator: "gt", value: "5" }] }],
      },
    ]
    const selectiveReplace = applyDataSourceReplacement({
      layers: multiLayers,
      dataConditions: multiConds,
      plan: [
        {
          oldSourceId: "ds-multi",
          oldTableId: "t1",
          oldTableName: "Table1",
          newSourceId: "ds-next",
          newTableId: "nt1",
          newTableName: "Next1",
          fieldMappings: [{ oldField: "revenue", newField: "sales" }],
        },
      ],
    })
    assert.equal(selectiveReplace.replacedLayerCount, 1)
    assert.equal(selectiveReplace.replacedConditionCount, 1)
    const l0Data = selectiveReplace.layers[0]?.chart?.data as Record<string, unknown> | undefined
    const l1Data = selectiveReplace.layers[1]?.chart?.data as Record<string, unknown> | undefined
    assert.equal(l0Data?.publicSourceId, "ds-next")
    assert.equal(l0Data?.publicTableId, "nt1")
    assert.equal(l1Data?.publicSourceId, "ds-multi")
    assert.equal(l1Data?.publicTableId, "t2")
    assert.equal(selectiveReplace.dataConditions[0]?.groups?.[0]?.rules[0]?.sourceId, "ds-next:nt1")
    assert.equal(selectiveReplace.dataConditions[0]?.groups?.[0]?.rules[0]?.field, "sales")
    assert.equal(selectiveReplace.dataConditions[1]?.groups?.[0]?.rules[0]?.sourceId, "ds-multi:t2")
    assert.equal(selectiveReplace.dataConditions[1]?.groups?.[0]?.rules[0]?.field, "cost")

    // Fix #2: createStreamSubscription append mode with sampleJson:"{}", Socket.io eventName, fieldMappings & multi-table FIFO
    const prevWs = (globalThis as { WebSocket?: unknown }).WebSocket
    const socketInstances: Array<{ onmessage?: (ev: { data: unknown }) => void; close: () => void }> = []
    ;(globalThis as { WebSocket?: unknown }).WebSocket = class FakeStreamSocket {
      onmessage?: (ev: { data: unknown }) => void
      constructor() {
        socketInstances.push(this)
      }
      send() {}
      close() {}
    }
    try {
      let emittedTables: ReturnType<typeof parsePayloadToTables> = []
      const sub = createStreamSubscription(
        {
          id: "ws-append",
          name: "WSAppend",
          type: "websocket",
          connectorType: "websocket",
          endpoint: "wss://stream.example.com",
          refreshSec: 0,
          sampleJson: "{}",
          updatedAt: "",
          tables: [
            {
              id: "t-metrics",
              name: "metrics",
              eventName: "metrics",
              maxRows: 2,
              fieldMappings: [{ name: "metricValue", dataField: "val", type: "number" }],
            },
            {
              id: "t-alerts",
              name: "alerts",
              eventName: "alerts",
              maxRows: 3,
              fieldMappings: [{ name: "alertMsg", dataField: "msg", type: "string" }],
            },
          ],
          config: { protocol: "Socket.io", wsMode: "push", streamMode: "append" },
        },
        (tables) => {
          emittedTables = tables
        },
      )
      const sock = socketInstances[0]
      assert.ok(sock)
      sock.onmessage?.({ data: '42["metrics",[{"val":10}]]' })
      assert.equal(emittedTables[0]?.rows.length, 1)
      assert.equal(emittedTables[0]?.rows[0]?.metricValue, 10)
      assert.equal(emittedTables[1]?.rows.length, 0)

      sock.onmessage?.({ data: '42["alerts",[{"msg":"warn-1"}]]' })
      assert.equal(emittedTables[0]?.rows.length, 1)
      assert.equal(emittedTables[0]?.rows[0]?.metricValue, 10)
      assert.equal(emittedTables[1]?.rows.length, 1)
      assert.equal(emittedTables[1]?.rows[0]?.alertMsg, "warn-1")

      sock.onmessage?.({ data: '42["metrics",[{"val":20},{"val":30}]]' })
      assert.equal(emittedTables[0]?.rows.length, 2)
      assert.deepEqual(
        emittedTables[0]?.rows.map((r) => r.metricValue),
        [20, 30],
      )
      sub.close()
    } finally {
      if (prevWs === undefined) delete (globalThis as { WebSocket?: unknown }).WebSocket
      else (globalThis as { WebSocket?: unknown }).WebSocket = prevWs
    }

    // Fix #3: WebSocket validation & unavailable handling when globalThis.WebSocket === undefined
    const savedWs = (globalThis as { WebSocket?: unknown }).WebSocket
    delete (globalThis as { WebSocket?: unknown }).WebSocket
    const prevFetch = globalThis.fetch
    let proxyCalledForWs = false
    globalThis.fetch = (async () => {
      proxyCalledForWs = true
      return new Response("unexpected", { status: 500 })
    }) as typeof fetch
    try {
      const wsParamErr = await executeDataSource({
        id: "ws-no-global-param",
        name: "WSParam",
        type: "websocket",
        connectorType: "websocket",
        endpoint: "ws://localhost:8080/ws",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
        config: { wsMode: "push", eventParams: "room={:room}" },
      })
      assert.equal(proxyCalledForWs, false)
      assert.ok(wsParamErr.error?.includes("主动拉取数据"))

      const wsUnavailErr = await executeDataSource({
        id: "ws-no-global",
        name: "WSNoGlobal",
        type: "websocket",
        connectorType: "websocket",
        endpoint: "ws://localhost:8080/ws",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
        config: { wsMode: "pull" },
      })
      assert.equal(proxyCalledForWs, false)
      assert.ok(wsUnavailErr.error?.includes("不支持 WebSocket"))

      const wsSampleFallback = await executeDataSource({
        id: "ws-empty-ep",
        name: "WSEmpty",
        type: "websocket",
        connectorType: "websocket",
        endpoint: "",
        refreshSec: 0,
        sampleJson: JSON.stringify([{ ok: 1 }]),
        updatedAt: "",
      })
      assert.equal(wsSampleFallback.error, undefined)
      assert.equal(wsSampleFallback.tables[0]?.rows[0]?.ok, 1)
    } finally {
      globalThis.fetch = prevFetch
      if (savedWs !== undefined) (globalThis as { WebSocket?: unknown }).WebSocket = savedWs
    }

    // Fix #4: Webhook malformed %ZZ endpoint does not throw URIError
    const malformedWhSub = createStreamSubscription(
      {
        id: "wh-bad-pct",
        name: "WHBadPct",
        type: "webhook",
        connectorType: "webhook",
        endpoint: "/api/webhooks/%ZZ/channel",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
      },
      () => {},
    )
    malformedWhSub.close()

    // Fix #5: resolveRefreshIntervalSec & resolveTableRefreshIntervalSec prioritize preset/custom over stale intervalSec
    assert.equal(
      resolveRefreshIntervalSec({
        refreshSec: 0,
        refreshPolicy: { mode: "preset", presetId: "1m", intervalSec: 10 },
      }),
      60,
    )
    assert.equal(
      resolveTableRefreshIntervalSec(
        { refreshSec: 5 },
        { refreshPolicy: { mode: "preset", presetId: "1m", intervalSec: 10 } },
      ),
      60,
    )
    assert.equal(
      resolveRefreshIntervalSec({
        refreshSec: 0,
        refreshPolicy: { mode: "custom", customSec: 45, intervalSec: 10 },
      }),
      45,
    )

    // Fix #6: extraFields array preservation for non-plural JSONPath vs plural JSONPath
    const extraArrayTables = parsePayloadToTables(
      {
        user: { tags: ["a", "b"] },
        items: [{ id: 1, labels: ["x", "y"] }, { id: 2, labels: ["z"] }],
      },
      {
        id: "ds-extra-arr",
        name: "ExtraArr",
        parseMode: "jsonPath",
        tables: [{ id: "t1", name: "Items", jsonPath: "$.items" }],
        config: {
          extraFields: [
            { name: "userTags", type: "array", jsonPath: "$.user.tags" },
            { name: "rowLabels", type: "array", jsonPath: "$.items[*].labels" },
          ],
        },
      },
    )
    assert.deepEqual(extraArrayTables[0]?.rows[0]?.userTags, ["a", "b"])
    assert.deepEqual(extraArrayTables[0]?.rows[1]?.userTags, ["a", "b"])
    assert.deepEqual(extraArrayTables[0]?.rows[0]?.rowLabels, ["x", "y"])
    assert.deepEqual(extraArrayTables[0]?.rows[1]?.rowLabels, ["z"])

    // Fix #7: DB display endpoint mysql://... routes to dataDbApi.query, and DataTableDef.sql fallback works
    const prevDbFetch = globalThis.fetch
    let hitDbQueryEndpoint = false
    let capturedTableSql = ""
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === "/api/data-db/query") {
        hitDbQueryEndpoint = true
        const env = DataFeedEnvelope.getRootAsDataFeedEnvelope(new ByteBuffer(new Uint8Array(init?.body as ArrayBuffer)))
        capturedTableSql = env.dbQueryRequest()?.sql() ?? ""
        const tbl = new DataParsedTableT(
          ["users"],
          "users",
          ["id"],
          [new DataRowT([new DataValueT(DataValueKind.Int, false, 1n)])],
          "users",
        )
        const resp = finishDtdf(
          new DataFeedEnvelopeT(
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
            new DbQueryResponseT([tbl], 2n, []),
          ),
        )
        return new Response(resp.slice().buffer, {
          status: 200,
          headers: { "Content-Type": "application/x-flatbuffers" },
        })
      }
      return new Response("unexpected", { status: 500 })
    }) as typeof fetch
    try {
      const dbDisplayRes = await executeDataSource({
        id: "db-display-ep",
        name: "MySQLDisplay",
        type: "mysql",
        connectorType: "mysql",
        endpoint: "mysql://localhost:3306/demo",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
        tables: [{ id: "t-u", name: "users", sql: "SELECT id FROM users" }],
        config: { host: "localhost", port: 3306, database: "demo", password: "pw" },
      })
      assert.equal(hitDbQueryEndpoint, true)
      assert.equal(capturedTableSql, "SELECT id FROM users")
      assert.equal(dbDisplayRes.tables[0]?.rows[0]?.id, 1)
    } finally {
      globalThis.fetch = prevDbFetch
    }

    // Fix #8: PostMessage rejects linkId-less messages when expectedLinkId is configured
    const prevWin = (globalThis as { window?: unknown }).window
    const pmListeners = new Map<string, Array<(ev: unknown) => void>>()
    ;(globalThis as { window?: unknown }).window = {
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        const arr = pmListeners.get(type) ?? []
        arr.push(fn)
        pmListeners.set(type, arr)
      },
      removeEventListener: (type: string, fn: (ev: unknown) => void) => {
        pmListeners.set(type, (pmListeners.get(type) ?? []).filter((f) => f !== fn))
      },
    }
    try {
      let receivedCount = 0
      const subWithLink = createStreamSubscription(
        {
          id: "pm-strict",
          name: "PMStrict",
          type: "postmessage",
          connectorType: "postmessage",
          endpoint: "",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
          config: { linkId: "strict-link" },
        },
        (tables) => {
          receivedCount = tables[0]?.rows.length ?? 0
        },
      )
      const fn = pmListeners.get("message")?.[0]
      assert.ok(fn)
      fn({ origin: "https://other.test", data: { type: "vite:hmr", data: [{ x: 1 }] } })
      fn({ origin: "https://other.test", data: [{ x: 2 }] })
      assert.equal(receivedCount, 0)
      fn({ origin: "https://other.test", data: { linkId: "strict-link", data: [{ x: 3 }] } })
      assert.equal(receivedCount, 1)
      subWithLink.close()

      let openCount = 0
      const subNoLink = createStreamSubscription(
        {
          id: "pm-open",
          name: "PMOpen",
          type: "postmessage",
          connectorType: "postmessage",
          endpoint: "",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
          config: { linkId: "" },
        },
        (tables) => {
          openCount = tables[0]?.rows.length ?? 0
        },
      )
      const openFn = pmListeners.get("message")?.[0]
      assert.ok(openFn)
      openFn({ origin: "https://other.test", data: [{ x: 9 }] })
      assert.equal(openCount, 1)
      subNoLink.close()
    } finally {
      if (prevWin === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = prevWin
    }

    // Fix #9: applyAuthHeaders Basic Auth with Unicode credentials
    const basicHeaders: Record<string, string> = {}
    applyAuthHeaders(basicHeaders, { type: "basic", username: "管理员", password: "密码" })
    assert.ok(basicHeaders.Authorization?.startsWith("Basic "))
    const decodedBasic = Buffer.from(basicHeaders.Authorization!.slice("Basic ".length), "base64").toString("utf8")
    assert.equal(decodedBasic, "管理员:密码")

    // Fix #10: normalizeConditionToBoard preserves index <= 0 and evaluates to false without crashing
    const zeroIdxCond: DataConditionDef = {
      id: "c-idx0",
      name: "Idx0",
      field: "val",
      operator: "eq",
      value: "10",
      groups: [{ id: "g1", rules: [{ sourceId: "$current", selector: "index", index: 0, field: "val", operator: "eq", value: "10" }] }],
    }
    const negIdxCond: DataConditionDef = {
      id: "c-idx-neg",
      name: "IdxNeg",
      field: "val",
      operator: "eq",
      value: "10",
      groups: [{ id: "g1", rules: [{ sourceId: "$current", selector: "index", index: -1, field: "val", operator: "eq", value: "10" }] }],
    }
    assert.equal(normalizeConditionToBoard(zeroIdxCond).groups[0]?.[0]?.index, 0)
    assert.equal(normalizeConditionToBoard(negIdxCond).groups[0]?.[0]?.index, -1)
    const idxCtx = buildConditionContext({ dataConditions: [zeroIdxCond, negIdxCond] })
    assert.equal(evaluateDataCondition(zeroIdxCond, [{ val: 10 }], idxCtx).matched, false)
    assert.equal(evaluateDataCondition(negIdxCond, [{ val: 10 }], idxCtx).matched, false)
    assert.equal(
      evaluateStateConditions([{ stateId: "s1", autoSwitchMode: "condition", conditionId: "c-idx0" }], [{ val: 10 }], idxCtx),
      null,
    )

    // Fix #11: encodeDataParseRequest empty Uint8Array(0) falls back to contentText & 4-byte ZIP magic
    const parseWire = encodeDataParseRequest({
      format: "csv",
      contentBytes: new Uint8Array(0),
      contentText: "a,b\n1,2",
    })
    const parsedEnv = DataFeedEnvelope.getRootAsDataFeedEnvelope(new ByteBuffer(parseWire))
    assert.equal(parsedEnv.parseRequest()?.format(), DataParseFormat.Csv)
    assert.equal(
      new TextDecoder().decode(parsedEnv.parseRequest()?.contentBytesArray() ?? new Uint8Array(0)),
      "a,b\n1,2",
    )
    assert.equal(detectExcelFormat("fake.xls", new Uint8Array([0x50, 0x4b, 0x03, 0x04])), "xlsx")

    // Fix #12a: builtin:project-params + multi-group OR-of-AND evaluation
    const paramCond: DataConditionDef = {
      id: "c-or-and",
      name: "OrAndParams",
      field: "temp",
      operator: "gt",
      value: "50",
      groups: [
        {
          id: "g-fail",
          rules: [
            { sourceId: "$current", selector: "first", index: 1, field: "temp", operator: "gt", value: "999" },
            { sourceId: "builtin:project-params", selector: "first", index: 1, field: "env", operator: "eq", value: "prod" },
          ],
        },
        {
          id: "g-pass",
          rules: [
            { sourceId: "$current", selector: "any", index: 1, field: "temp", operator: "gt", value: "50" },
            { sourceId: "builtin:project-params", selector: "first", index: 1, field: "env", operator: "eq", value: "prod" },
          ],
        },
      ],
    }
    const orAndCtx = buildConditionContext({
      dataConditions: [paramCond],
      projectParams: [{ key: "env", value: "prod" }],
    })
    assert.equal(evaluateDataCondition(paramCond, [{ temp: 80 }], orAndCtx).matched, true)
    const failParamCtx = buildConditionContext({
      dataConditions: [paramCond],
      projectParams: [{ key: "env", value: "dev" }],
    })
    assert.equal(evaluateDataCondition(paramCond, [{ temp: 80 }], failParamCtx).matched, false)

    // Fix #12b: Asymmetric JWT (RS256 & ES256) and OAuth 1.0 (RSA-SHA256) verified via SubtleCrypto
    const toPemPkcs8 = (der: ArrayBuffer) => {
      const b64 = Buffer.from(der).toString("base64").replace(/(.{64})/g, "$1\n")
      return `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`
    }
    const fromB64Url = (s: string) =>
      Uint8Array.from(Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4), "base64"))

    const rsaKeyPair = await globalThis.crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign", "verify"],
    )
    const rsaPem = toPemPkcs8(await globalThis.crypto.subtle.exportKey("pkcs8", rsaKeyPair.privateKey))
    const rsJwt = await signJwtBearerToken({
      type: "jwt",
      algorithm: "RS256",
      secret: rsaPem,
      payloadJson: JSON.stringify({ sub: "rsa-user" }),
    })
    const [rsH, rsP, rsS] = rsJwt.split(".")
    assert.ok(rsH && rsP && rsS)
    assert.equal(
      await globalThis.crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        rsaKeyPair.publicKey,
        fromB64Url(rsS),
        new TextEncoder().encode(`${rsH}.${rsP}`),
      ),
      true,
    )

    const oauthRsa = await signOAuth1Request(
      {
        type: "oauth1",
        signatureMethod: "RSA-SHA256",
        consumerKey: "ck",
        consumerSecret: rsaPem,
        accessToken: "at",
        nonce: "n-rsa",
        timestamp: "1700000001",
      },
      { method: "POST", url: "https://api.test/v1/rsa", headers: {}, query: { a: "1" } },
    )
    assert.equal(
      await globalThis.crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        rsaKeyPair.publicKey,
        Uint8Array.from(Buffer.from(oauthRsa.signature, "base64")),
        new TextEncoder().encode(oauthRsa.baseString),
      ),
      true,
    )

    const ecKeyPair = await globalThis.crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    )
    const ecPem = toPemPkcs8(await globalThis.crypto.subtle.exportKey("pkcs8", ecKeyPair.privateKey))
    const esJwt = await signJwtBearerToken({
      type: "jwt",
      algorithm: "ES256",
      secret: ecPem,
      payloadJson: JSON.stringify({ sub: "ec-user" }),
    })
    const [esH, esP, esS] = esJwt.split(".")
    assert.ok(esH && esP && esS)
    assert.equal(
      await globalThis.crypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        ecKeyPair.publicKey,
        fromB64Url(esS),
        new TextEncoder().encode(`${esH}.${esP}`),
      ),
      true,
    )
  })

  it("covers r3 holistic regressions (condition index<=0 filter, stream alias schemas, extraFields sibling isolation, webhook poll/validation, sqlite Unix path)", async () => {
    // 1. resolveLayerChartState with dataFilter condition index <= 0 returns [] without throwing,
    //    while normalizeConditionToBoard preserves 0/-1 and helpers sanitize for vendor
    const condZero: DataConditionDef = {
      id: "c-r3-zero",
      name: "IndexZero",
      field: "val",
      operator: "eq",
      value: "10",
      groups: [{ id: "g1", rules: [{ sourceId: "$current", selector: "index", index: 0, field: "val", operator: "eq", value: "10" }] }],
    }
    const condNeg: DataConditionDef = {
      id: "c-r3-neg",
      name: "IndexNeg",
      field: "val",
      operator: "eq",
      value: "10",
      groups: [{ id: "g1", rules: [{ sourceId: "$current", selector: "index", index: -1, field: "val", operator: "eq", value: "10" }] }],
    }
    assert.equal(normalizeConditionToBoard(condZero).groups[0]?.[0]?.index, 0)
    assert.equal(normalizeConditionToBoard(condNeg).groups[0]?.[0]?.index, -1)

    const rawBoardZero = normalizeConditionToBoard(condZero)
    assert.equal(sanitizeOutOfBoundsIndexForVendor(rawBoardZero).groups[0]?.[0]?.field, "")
    const sanitizedCtx = sanitizeConditionContextForVendor({
      conditions: [rawBoardZero],
      sources: {},
    })
    assert.equal(sanitizedCtx.conditions[0]?.groups[0]?.[0]?.field, "")

    const r3Src: DataSourceDef = {
      id: "ds-r3-cond",
      name: "CondSrc",
      type: "json",
      connectorType: "json",
      endpoint: "",
      refreshSec: 0,
      sampleJson: JSON.stringify([{ month: "Jan", val: 10 }, { month: "Feb", val: 20 }]),
      updatedAt: "",
    }
    for (const condId of ["c-r3-zero", "c-r3-neg"]) {
      const layer: EditableLayer = {
        ...makeChartLayer(`layer-${condId}`, "ds-r3-cond", "default", "month", "val"),
        chart: {
          kind: "bar",
          data: {
            sourceMode: "public",
            publicSourceId: "ds-r3-cond",
            publicTableId: "default",
            rows: [],
            dataFilter: { mode: "condition", conditionId: condId },
            chartInput: { columns: { name: "month", value: "val" } },
          },
        },
      }
      const res = resolveLayerChartState(layer, {
        dataSources: [r3Src],
        dataConditions: [condZero, condNeg],
      })
      assert.deepEqual(res.resolvedRows, [])
      assert.equal(res.conditionContext.conditions.find((c) => c.id === condId)?.groups[0]?.[0]?.field, "")
    }

    // 2. createStreamSubscription (replace & append) preserves aliased column values when tableDef.columns is set
    const prevWs2 = (globalThis as { WebSocket?: unknown }).WebSocket
    const wsInstances: Array<{ onmessage?: (ev: { data: unknown }) => void }> = []
    ;(globalThis as { WebSocket?: unknown }).WebSocket = class FakeStreamWs {
      onmessage?: (ev: { data: unknown }) => void
      onopen?: () => void
      constructor() {
        wsInstances.push(this)
      }
      send() {}
      close() {}
    }
    try {
      for (const streamMode of ["replace", "append"] as const) {
        const emissions: ResolvedTable[][] = []
        const sub = createStreamSubscription(
          {
            id: `ws-alias-${streamMode}`,
            name: "AliasStream",
            type: "websocket",
            connectorType: "websocket",
            endpoint: "ws://stream.test/sio",
            refreshSec: 0,
            sampleJson: "[]",
            updatedAt: "",
            tables: [
              {
                id: "t-metrics",
                name: "metrics",
                eventName: "metrics",
                columns: ["val"],
                columnSchemas: [{ originalName: "val", name: "val", alias: "数值", type: "number" }],
              },
            ],
            config: { protocol: "Socket.io", wsMode: "push", streamMode },
          },
          (tbls) => emissions.push(tbls),
        )
        const sock = wsInstances[wsInstances.length - 1]!
        sock.onmessage?.({ data: '42["metrics",[{"val":10}]]' })
        sock.onmessage?.({ data: '42["metrics",[{"val":20}]]' })
        sub.close()

        assert.equal(emissions.length, 2)
        if (streamMode === "replace") {
          assert.deepEqual(emissions[0]?.[0]?.columns, ["数值"])
          assert.deepEqual(emissions[0]?.[0]?.rows, [{ "数值": 10 }])
          assert.deepEqual(emissions[1]?.[0]?.rows, [{ "数值": 20 }])
        } else {
          assert.deepEqual(emissions[1]?.[0]?.columns, ["数值"])
          assert.deepEqual(emissions[1]?.[0]?.rows, [{ "数值": 10 }, { "数值": 20 }])
        }
      }

      // Also verify applyColumnSchemasToTable when table.columns already holds alias while row holds originalName
      const preAliasedColsRes = applyColumnSchemasToTable(
        {
          id: "t-pre-alias",
          name: "PreAlias",
          columns: ["数值"],
          columnTypes: { "数值": "number" },
          rows: [{ val: 42 }],
        },
        [{ originalName: "val", name: "val", alias: "数值", type: "number" }],
      )
      assert.deepEqual(preAliasedColsRes.rows, [{ "数值": 42 }])

      // 3. Multi-table append stream (cpu, mem) with config.extraFields keeps unselected mem.rows === []
      const multiEmissions: ResolvedTable[][] = []
      const multiSub = createStreamSubscription(
        {
          id: "ws-multi-extra",
          name: "MultiExtra",
          type: "websocket",
          connectorType: "websocket",
          endpoint: "ws://stream.test/sio-multi",
          refreshSec: 0,
          sampleJson: "{}",
          updatedAt: "",
          tables: [
            { id: "t_cpu", name: "cpu", eventName: "cpu" },
            { id: "t_mem", name: "mem", eventName: "mem" },
          ],
          config: {
            protocol: "Socket.io",
            wsMode: "push",
            streamMode: "append",
            extraFields: [{ name: "host", type: "string", jsonPath: "$.host" }],
          },
        },
        (tbls) => multiEmissions.push(tbls),
      )
      const multiSock = wsInstances[wsInstances.length - 1]!
      multiSock.onmessage?.({ data: '42["cpu",[{"v":1}]]' })
      multiSock.onmessage?.({ data: '42["cpu",[{"v":2}]]' })
      multiSub.close()

      const lastTables = multiEmissions[multiEmissions.length - 1]!
      const cpuTbl = lastTables.find((t) => t.id === "t_cpu")
      const memTbl = lastTables.find((t) => t.id === "t_mem")
      assert.deepEqual(cpuTbl?.rows, [{ v: 1, host: "" }, { v: 2, host: "" }])
      assert.deepEqual(memTbl?.rows, [])

      // Empty array payload with extraFields must not synthesize phantom [{}] row
      const emptyExtraTables = parsePayloadToTables(
        [],
        {
          id: "ds-empty-extra",
          name: "EmptyExtra",
          config: { extraFields: [{ name: "host", type: "string", jsonPath: "$.host" }] },
        },
      )
      assert.deepEqual(emptyExtraTables[0]?.rows, [])
    } finally {
      if (prevWs2 === undefined) delete (globalThis as { WebSocket?: unknown }).WebSocket
      else (globalThis as { WebSocket?: unknown }).WebSocket = prevWs2
    }

    // 4 & 5 & 6. Webhook executeDataSource validation/fallback, pollOnce (append/replace/clear:false delta),
    //    and SQLite Unix endpoint routing to /api/data-db/query
    const prevFetchR3 = globalThis.fetch
    let r3FetchCalls = 0
    const r3HitUrls: string[] = []
    let pollStep = 0
    let pollMode: "append-events" | "replace-batch" | "clear-false-delta" | "tables-fifo" = "append-events"
    globalThis.fetch = (async (input: RequestInfo | URL, _init?: RequestInit) => {
      r3FetchCalls += 1
      const url = String(input)
      r3HitUrls.push(url)
      if (url === "/api/data-webhook/poll") {
        pollStep += 1
        let eventsValues: DataValueT[] = []
        let tables: DataParsedTableT[] = []
        let totalReceived = 0n
        if (pollMode === "append-events") {
          eventsValues = [encodeDataValueT({ cpu: [{ v: pollStep * 10 }] })]
        } else if (pollMode === "replace-batch") {
          eventsValues = [
            encodeDataValueT({ cpu: [{ v: 10 }] }),
            encodeDataValueT({ cpu: [{ v: 20 }] }),
          ]
        } else if (pollMode === "clear-false-delta") {
          if (pollStep === 1 || pollStep === 2) {
            eventsValues = [encodeDataValueT({ cpu: [{ v: 10 }] })]
            totalReceived = 1n
          } else {
            eventsValues = [
              encodeDataValueT({ cpu: [{ v: 10 }] }),
              encodeDataValueT({ cpu: [{ v: 20 }] }),
            ]
            totalReceived = 2n
          }
        } else if (pollMode === "tables-fifo") {
          tables = [
            new DataParsedTableT(
              ["cpu"],
              "cpu",
              ["v"],
              [new DataRowT([new DataValueT(DataValueKind.Int, false, BigInt(pollStep))])],
              "cpu",
            ),
          ]
        }
        const env = finishDtdf(
          new DataFeedEnvelopeT(
            DataFeedKind.WebhookPollResponse,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            new WebhookPollResponseT(eventsValues, tables, totalReceived),
          ),
        )
        return new Response(env.slice().buffer, {
          status: 200,
          headers: { "Content-Type": "application/x-flatbuffers" },
        })
      }
      if (url === "/api/data-db/query") {
        const tbl = new DataParsedTableT(
          ["items"],
          "items",
          ["id"],
          [new DataRowT([new DataValueT(DataValueKind.Int, false, 7n)])],
          "items",
        )
        const env = finishDtdf(
          new DataFeedEnvelopeT(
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
            new DbQueryResponseT([tbl], 1n, []),
          ),
        )
        return new Response(env.slice().buffer, {
          status: 200,
          headers: { "Content-Type": "application/x-flatbuffers" },
        })
      }
      return new Response("unexpected", { status: 500 })
    }) as typeof fetch

    try {
      // 4a. Malformed webhook endpoint returns explicit error with zero fetch calls
      const badWhRes = await executeDataSource({
        id: "wh-bad-r3",
        name: "WHBad",
        type: "webhook",
        connectorType: "webhook",
        endpoint: "/api/webhooks/%ZZ/channel",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
      })
      assert.equal(r3FetchCalls, 0)
      assert.ok(badWhRes.error && badWhRes.error.includes("Webhook"))
      assert.deepEqual(badWhRes.tables, [])

      // 4b. Unconfigured webhook falls back to sampleJson with zero fetch calls
      const sampleWhRes = await executeDataSource({
        id: "wh-sample-r3",
        name: "WHSample",
        type: "webhook",
        connectorType: "webhook",
        endpoint: "",
        refreshSec: 0,
        sampleJson: JSON.stringify([{ a: 1 }]),
        updatedAt: "",
      })
      assert.equal(r3FetchCalls, 0)
      assert.equal(sampleWhRes.error, undefined)
      assert.deepEqual(sampleWhRes.tables[0]?.rows, [{ a: 1 }])

      // 5a. webhook pollOnce append mode unwraps keyed resp.events = [{ cpu: [{ v }] }]
      const waitForEmissions = async (list: ResolvedTable[][], expectedCount: number) => {
        const deadline = Date.now() + 2000
        while (list.length < expectedCount && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 10))
        }
      }

      pollStep = 0
      pollMode = "append-events"
      const whAppendEmissions: ResolvedTable[][] = []
      const whAppendSub = createStreamSubscription(
        {
          id: "wh-poll-append",
          name: "WHPollAppend",
          type: "webhook",
          connectorType: "webhook",
          endpoint: "/api/webhooks/11111111-1111-4111-8111-111111111111/cpu_ch",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
          tables: [{ id: "t_cpu", name: "cpu", eventName: "cpu" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        },
        (tbls) => whAppendEmissions.push(tbls),
      )
      try {
        await waitForEmissions(whAppendEmissions, 2)
      } finally {
        whAppendSub.close()
      }
      assert.ok(whAppendEmissions.length >= 2)
      assert.deepEqual(whAppendEmissions[1]?.[0]?.rows, [{ v: 10 }, { v: 20 }])

      // 5b. webhook pollOnce replace mode with multi-event batch preserves all events in batch
      pollStep = 0
      pollMode = "replace-batch"
      const whReplaceEmissions: ResolvedTable[][] = []
      const whReplaceSub = createStreamSubscription(
        {
          id: "wh-poll-replace",
          name: "WHPollReplace",
          type: "webhook",
          connectorType: "webhook",
          endpoint: "/api/webhooks/11111111-1111-4111-8111-111111111111/cpu_rep",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
          tables: [{ id: "t_cpu", name: "cpu", eventName: "cpu" }],
          config: { streamMode: "replace", pollIntervalMs: 12 },
        },
        (tbls) => whReplaceEmissions.push(tbls),
      )
      try {
        await waitForEmissions(whReplaceEmissions, 1)
      } finally {
        whReplaceSub.close()
      }
      assert.ok(whReplaceEmissions.length >= 1)
      assert.deepEqual(whReplaceEmissions[0]?.[0]?.rows, [{ v: 10 }, { v: 20 }])

      // 5c. webhook pollOnce clear:false delta deduplication
      pollStep = 0
      pollMode = "clear-false-delta"
      const whDeltaEmissions: ResolvedTable[][] = []
      const whDeltaSub = createStreamSubscription(
        {
          id: "wh-poll-delta",
          name: "WHPollDelta",
          type: "webhook",
          connectorType: "webhook",
          endpoint: "/api/webhooks/11111111-1111-4111-8111-111111111111/cpu_delta",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
          tables: [{ id: "t_cpu", name: "cpu", eventName: "cpu" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        },
        (tbls) => whDeltaEmissions.push(tbls),
      )
      try {
        await waitForEmissions(whDeltaEmissions, 2)
      } finally {
        whDeltaSub.close()
      }
      assert.equal(whDeltaEmissions.length >= 2, true)
      assert.ok(pollStep >= 3)
      assert.deepEqual(whDeltaEmissions[1]?.[0]?.rows, [{ v: 10 }, { v: 20 }])

      // 4c. executeDataSource on webhook with keyed resp.events & empty resp.tables
      pollStep = 0
      pollMode = "replace-batch"
      const whKeyedExecRes = await executeDataSource({
        id: "wh-exec-keyed",
        name: "WHExecKeyed",
        type: "webhook",
        connectorType: "webhook",
        endpoint: "/api/webhooks/11111111-1111-4111-8111-111111111111/cpu_exec",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
        tables: [{ id: "t_cpu", name: "cpu", eventName: "cpu" }],
      })
      assert.deepEqual(whKeyedExecRes.tables[0]?.rows, [{ v: 10 }, { v: 20 }])

      // 5d. webhook pollOnce resp.tables in append mode routes through bufferedByTable & obeys maxRows
      pollStep = 0
      pollMode = "tables-fifo"
      const whFifoEmissions: ResolvedTable[][] = []
      const whFifoSub = createStreamSubscription(
        {
          id: "wh-poll-fifo",
          name: "WHPollFifo",
          type: "webhook",
          connectorType: "webhook",
          endpoint: "/api/webhooks/11111111-1111-4111-8111-111111111111/cpu_fifo",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
          tables: [{ id: "t_cpu", name: "cpu", maxRows: 2 }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        },
        (tbls) => whFifoEmissions.push(tbls),
      )
      try {
        await waitForEmissions(whFifoEmissions, 3)
      } finally {
        whFifoSub.close()
      }
      assert.ok(whFifoEmissions.length >= 3)
      assert.deepEqual(whFifoEmissions[2]?.[0]?.rows, [{ v: 2 }, { v: 3 }])

      // 6. SQLite with Unix path endpoint routes to /api/data-db/query (never /api/data-proxy)
      r3HitUrls.length = 0
      const sqliteUnixRes = await executeDataSource({
        id: "db-sqlite-unix",
        name: "SQLiteUnix",
        type: "sqlite",
        connectorType: "sqlite",
        endpoint: "/var/data/app.sqlite",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
        config: {
          sqliteBytes: new Uint8Array([0x53, 0x51, 0x4c, 0x69, 0x74, 0x65]),
          sql: "SELECT id FROM items",
        },
      })
      assert.deepEqual(r3HitUrls, ["/api/data-db/query"])
      assert.equal(sqliteUnixRes.tables[0]?.rows[0]?.id, 7)
    } finally {
      globalThis.fetch = prevFetchR3
    }
  })

  it("covers r4 remediation regressions (multi-table webhook row isolation, cumulative resp.tables append dedup, condition index 1.5/NaN)", async () => {
    // 1. ExtendedDataConditionDef with selector: "index", index: 1.5 and Number.NaN must not match row 0
    const condFloat: DataConditionDef = {
      id: "c-r4-float",
      name: "IndexFloat",
      field: "val",
      operator: "eq",
      value: "10",
      groups: [{ id: "g1", rules: [{ sourceId: "$current", selector: "index", index: 1.5, field: "val", operator: "eq", value: "10" }] }],
    }
    const condNaN: DataConditionDef = {
      id: "c-r4-nan",
      name: "IndexNaN",
      field: "val",
      operator: "eq",
      value: "10",
      groups: [{ id: "g1", rules: [{ sourceId: "$current", selector: "index", index: Number.NaN, field: "val", operator: "eq", value: "10" }] }],
    }

    assert.equal(normalizeConditionToBoard(condFloat).groups[0]?.[0]?.index, 1.5)
    assert.ok(Number.isNaN(normalizeConditionToBoard(condNaN).groups[0]?.[0]?.index))

    const r4CondSrc: DataSourceDef = {
      id: "ds-r4-cond",
      name: "CondSrcR4",
      type: "json",
      connectorType: "json",
      endpoint: "",
      refreshSec: 0,
      sampleJson: JSON.stringify([{ month: "Jan", val: 10 }, { month: "Feb", val: 20 }]),
      updatedAt: "",
    }
    const r4Ctx = buildConditionContext({
      dataSources: [r4CondSrc],
      dataConditions: [condFloat, condNaN],
    })
    assert.equal(r4Ctx.conditions.find((c) => c.id === "c-r4-float")?.groups[0]?.[0]?.field, "")
    assert.equal(r4Ctx.conditions.find((c) => c.id === "c-r4-nan")?.groups[0]?.[0]?.field, "")
    assert.equal(evaluateDataCondition(condFloat, [{ month: "Jan", val: 10 }], r4Ctx).matched, false)
    assert.equal(evaluateDataCondition(condNaN, [{ month: "Jan", val: 10 }], r4Ctx).matched, false)
    assert.equal(
      evaluateStateConditions(
        [{ stateId: "s-bad", autoSwitchMode: "condition", conditionId: "c-r4-float" }],
        [{ month: "Jan", val: 10 }],
        r4Ctx,
      ),
      null,
    )
    assert.equal(
      evaluateStateConditions(
        [{ stateId: "s-bad", autoSwitchMode: "condition", conditionId: "c-r4-nan" }],
        [{ month: "Jan", val: 10 }],
        r4Ctx,
      ),
      null,
    )

    for (const condId of ["c-r4-float", "c-r4-nan"]) {
      const layer: EditableLayer = {
        ...makeChartLayer(`layer-${condId}`, "ds-r4-cond", "default", "month", "val"),
        chart: {
          kind: "bar",
          data: {
            sourceMode: "public",
            publicSourceId: "ds-r4-cond",
            publicTableId: "default",
            rows: [],
            dataFilter: { mode: "condition", conditionId: condId },
            chartInput: { columns: { name: "month", value: "val" } },
          },
        },
      }
      const res = resolveLayerChartState(layer, {
        dataSources: [r4CondSrc],
        dataConditions: [condFloat, condNaN],
      })
      assert.deepEqual(res.resolvedRows, [])
    }

    // 2. Direct parsePayloadToTables isolation when isParsedTableEnvelope only has sibling table "mem"
    const multiWhSource: DataSourceDef = {
      id: "wh-multi-r4",
      name: "WHMultiR4",
      type: "webhook",
      connectorType: "webhook",
      endpoint: "/api/webhooks/11111111-1111-4111-8111-111111111111/multi_r4",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      tables: [
        { id: "t_cpu", name: "cpu", eventName: "cpu" },
        { id: "t_mem", name: "mem", eventName: "mem" },
      ],
    }
    const directEnvelopeTables = parsePayloadToTables(
      { tables: [{ tableName: "mem", columns: ["v"], rows: [{ v: 100 }] }] },
      multiWhSource,
    )
    assert.deepEqual(directEnvelopeTables.find((t) => t.id === "t_cpu")?.rows, [])
    assert.deepEqual(directEnvelopeTables.find((t) => t.id === "t_mem")?.rows, [{ v: 100 }])

    // 3. Multi-table webhook executeDataSource & pollOnce isolation + cumulative resp.tables append dedup + incremental FIFO
    const prevFetchR4 = globalThis.fetch
    let r4Step = 0
    let r4Mode: "multi-mem-only" | "cumulative-tables" | "incremental-fifo" = "multi-mem-only"
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url !== "/api/data-webhook/poll") {
        return new Response("unexpected", { status: 500 })
      }
      r4Step += 1
      let eventsValues: DataValueT[] = []
      let tables: DataParsedTableT[] = []
      let totalReceived = 0n

      if (r4Mode === "multi-mem-only") {
        eventsValues = [encodeDataValueT({ mem: [{ v: 100 }] })]
        tables = [
          new DataParsedTableT(
            ["mem"],
            "mem",
            ["v"],
            [new DataRowT([new DataValueT(DataValueKind.Int, false, 100n)])],
            "mem",
          ),
        ]
        totalReceived = 1n
      } else if (r4Mode === "cumulative-tables") {
        if (r4Step === 1) {
          tables = [
            new DataParsedTableT(
              ["cpu"],
              "cpu",
              ["v"],
              [new DataRowT([new DataValueT(DataValueKind.Int, false, 1n)])],
              "cpu",
            ),
          ]
          totalReceived = 1n
        } else {
          tables = [
            new DataParsedTableT(
              ["cpu"],
              "cpu",
              ["v"],
              [
                new DataRowT([new DataValueT(DataValueKind.Int, false, 1n)]),
                new DataRowT([new DataValueT(DataValueKind.Int, false, 2n)]),
              ],
              "cpu",
            ),
          ]
          totalReceived = 2n
        }
      } else {
        tables = [
          new DataParsedTableT(
            ["cpu"],
            "cpu",
            ["i"],
            [new DataRowT([new DataValueT(DataValueKind.Int, false, BigInt(r4Step))])],
            "cpu",
          ),
        ]
        totalReceived = BigInt(r4Step)
      }

      const env = finishDtdf(
        new DataFeedEnvelopeT(
          DataFeedKind.WebhookPollResponse,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          new WebhookPollResponseT(eventsValues, tables, totalReceived),
        ),
      )
      return new Response(env.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    const waitForR4Emissions = async (list: ResolvedTable[][], expectedCount: number) => {
      const deadline = Date.now() + 2000
      while (list.length < expectedCount && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10))
      }
    }

    try {
      // 3a. Multi-table webhook executeDataSource with real data_webhook.rs shape (mem-only)
      r4Step = 0
      r4Mode = "multi-mem-only"
      const execMultiRes = await executeDataSource(multiWhSource)
      assert.deepEqual(execMultiRes.tables.find((t) => t.id === "t_cpu")?.rows, [])
      assert.deepEqual(execMultiRes.tables.find((t) => t.id === "t_mem")?.rows, [{ v: 100 }])

      // 3b. Multi-table webhook pollOnce with real data_webhook.rs shape (mem-only)
      r4Step = 0
      r4Mode = "multi-mem-only"
      const multiPollEmissions: ResolvedTable[][] = []
      const multiPollSub = createStreamSubscription(
        {
          ...multiWhSource,
          config: { streamMode: "append", pollIntervalMs: 12 },
        },
        (tbls) => multiPollEmissions.push(tbls),
      )
      try {
        await waitForR4Emissions(multiPollEmissions, 1)
      } finally {
        multiPollSub.close()
      }
      assert.ok(multiPollEmissions.length >= 1)
      assert.deepEqual(multiPollEmissions[0]?.find((t) => t.id === "t_cpu")?.rows, [])
      assert.deepEqual(multiPollEmissions[0]?.find((t) => t.id === "t_mem")?.rows, [{ v: 100 }])

      // 3c. Cumulative resp.tables (events: [], clear: false, totalReceived 1 -> 2) does not duplicate { v: 1 }
      r4Step = 0
      r4Mode = "cumulative-tables"
      const cumEmissions: ResolvedTable[][] = []
      const cumSub = createStreamSubscription(
        {
          id: "wh-cum-r4",
          name: "WHCumR4",
          type: "webhook",
          connectorType: "webhook",
          endpoint: "/api/webhooks/11111111-1111-4111-8111-111111111111/cum_r4",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
          tables: [{ id: "t_cpu", name: "cpu" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        },
        (tbls) => cumEmissions.push(tbls),
      )
      try {
        await waitForR4Emissions(cumEmissions, 2)
      } finally {
        cumSub.close()
      }
      assert.ok(cumEmissions.length >= 2)
      assert.deepEqual(cumEmissions[0]?.[0]?.rows, [{ v: 1 }])
      assert.deepEqual(cumEmissions[1]?.[0]?.rows, [{ v: 1 }, { v: 2 }])

      // 3d. Incremental resp.tables FIFO ([{i:1}] -> [{i:2}] -> [{i:3}] with maxRows=2) still appends cleanly
      r4Step = 0
      r4Mode = "incremental-fifo"
      const incEmissions: ResolvedTable[][] = []
      const incSub = createStreamSubscription(
        {
          id: "wh-inc-r4",
          name: "WHIncR4",
          type: "webhook",
          connectorType: "webhook",
          endpoint: "/api/webhooks/11111111-1111-4111-8111-111111111111/inc_r4",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
          tables: [{ id: "t_cpu", name: "cpu", maxRows: 2 }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        },
        (tbls) => incEmissions.push(tbls),
      )
      try {
        await waitForR4Emissions(incEmissions, 3)
      } finally {
        incSub.close()
      }
      assert.ok(incEmissions.length >= 3)
      assert.deepEqual(incEmissions[2]?.[0]?.rows, [{ i: 2 }, { i: 3 }])
    } finally {
      globalThis.fetch = prevFetchR4
    }
  })

  it("covers r5 cumulative resp.tables delta extraction (2b_iii/2b_iv/2b_v/2d/rapid-jump/multi-wrap/replace) without row duplication", async () => {
    type R5Mode =
      | "2b_iii"
      | "2b_iv"
      | "2b_v"
      | "2d"
      | "jump_1_3_alias"
      | "jump_3_5_fifo"
      | "multi_const_wrap"
      | "replace_clear"
      | "reset_counter"

    const prevFetchR5 = globalThis.fetch
    let r5Step = 0
    let r5Mode: R5Mode = "2b_iii"
    const capturedRequests: Array<{ maxRows: number; clear: boolean }> = []

    const toBytes = (body: BodyInit | null | undefined): Uint8Array => {
      if (body instanceof Uint8Array) return body
      if (body instanceof ArrayBuffer) return new Uint8Array(body)
      if (ArrayBuffer.isView(body)) {
        return new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
      }
      return new Uint8Array(0)
    }

    const intTable = (name: string, col: string, values: number[]): DataParsedTableT =>
      new DataParsedTableT(
        [name],
        name,
        [col],
        values.map((val) => new DataRowT([new DataValueT(DataValueKind.Int, false, BigInt(val))])),
        name,
      )

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url !== "/api/data-webhook/poll") {
        return new Response("unexpected", { status: 500 })
      }
      const reqBytes = toBytes(init?.body)
      const reqEnv = DataFeedEnvelope.getRootAsDataFeedEnvelope(new ByteBuffer(reqBytes))
      const pollReq = reqEnv.webhookPollRequest()
      capturedRequests.push({
        maxRows: pollReq?.maxRows() ?? 0,
        clear: pollReq?.clear() ?? false,
      })

      r5Step += 1
      let tables: DataParsedTableT[] = []
      let totalReceived = 0n

      switch (r5Mode) {
        case "2b_iii": {
          if (r5Step === 1) {
            tables = [intTable("cpu", "v", [1, 2])]
            totalReceived = 2n
          } else {
            tables = [intTable("cpu", "v", [2, 3])]
            totalReceived = 3n
          }
          break
        }
        case "2b_iv": {
          if (r5Step === 1) {
            tables = [intTable("cpu", "v", [1])]
            totalReceived = 1n
          } else {
            tables = [intTable("cpu", "v", [1]), intTable("mem", "v", [10])]
            totalReceived = 2n
          }
          break
        }
        case "2b_v": {
          if (r5Step === 1) {
            tables = [intTable("cpu", "v", [1])]
            totalReceived = 1n
          } else {
            tables = [intTable("cpu", "v", [1, 2])]
            totalReceived = 2n
          }
          break
        }
        case "2d": {
          tables = [intTable("cpu", "i", [1])]
          totalReceived = BigInt(r5Step)
          break
        }
        case "jump_1_3_alias": {
          if (r5Step === 1) {
            tables = [intTable("cpu", "v", [1])]
            totalReceived = 1n
          } else {
            tables = [intTable("cpu", "v", [1, 2, 3])]
            totalReceived = 3n
          }
          break
        }
        case "jump_3_5_fifo": {
          if (r5Step === 1) {
            tables = [intTable("cpu", "v", [1, 2, 3])]
            totalReceived = 3n
          } else {
            tables = [intTable("cpu", "v", [3, 4, 5])]
            totalReceived = 5n
          }
          break
        }
        case "multi_const_wrap": {
          if (r5Step === 1) {
            tables = [intTable("cpu", "v", [1, 2]), intTable("mem", "m", [1, 2])]
            totalReceived = 4n
          } else {
            tables = [intTable("cpu", "v", [1, 2]), intTable("mem", "m", [2, 3])]
            totalReceived = 5n
          }
          break
        }
        case "replace_clear": {
          if (r5Step === 1) {
            tables = [intTable("cpu", "v", [1, 2])]
            totalReceived = 2n
          } else {
            tables = [intTable("cpu", "v", [3])]
            totalReceived = 3n
          }
          break
        }
        case "reset_counter": {
          if (r5Step === 1) {
            tables = [intTable("cpu", "v", [1, 2])]
            totalReceived = 2n
          } else if (r5Step === 2) {
            tables = [intTable("cpu", "v", [10])]
            totalReceived = 1n
          } else {
            tables = [intTable("cpu", "v", [10, 20])]
            totalReceived = 2n
          }
          break
        }
      }

      const env = finishDtdf(
        new DataFeedEnvelopeT(
          DataFeedKind.WebhookPollResponse,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          new WebhookPollResponseT([], tables, totalReceived),
        ),
      )
      return new Response(env.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    const runSub = async (
      mode: R5Mode,
      source: DataSourceDef,
      expectedCount: number,
    ): Promise<ResolvedTable[][]> => {
      r5Step = 0
      r5Mode = mode
      capturedRequests.length = 0
      const emissions: ResolvedTable[][] = []
      const sub = createStreamSubscription(source, (tbls) => emissions.push(tbls))
      try {
        const deadline = Date.now() + 2000
        while (emissions.length < expectedCount && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 10))
        }
      } finally {
        sub.close()
      }
      assert.ok(emissions.length >= expectedCount, `${mode}: expected >= ${expectedCount} emissions, got ${emissions.length}`)
      return emissions
    }

    const baseWh = (id: string, overrides: Partial<DataSourceDef> = {}): DataSourceDef => ({
      id,
      name: `WH-${id}`,
      type: "webhook",
      connectorType: "webhook",
      endpoint: `/api/webhooks/11111111-1111-4111-8111-111111111111/${id}`,
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      ...overrides,
    })

    try {
      // 1. 2b_iii: cfg.maxRows=2, tableDef.maxRows=5 -> WebhookPollRequest.maxRows=5 & backend-capped wrap deduplicated
      const em2biii = await runSub(
        "2b_iii",
        baseWh("r5_2b_iii", {
          tables: [{ id: "t_cpu", name: "cpu", maxRows: 5 }],
          config: { streamMode: "append", maxRows: 2, pollIntervalMs: 12 },
        }),
        2,
      )
      assert.equal(capturedRequests[0]?.maxRows, 5)
      assert.equal(capturedRequests[0]?.clear, false)
      assert.deepEqual(em2biii[0]?.[0]?.rows, [{ v: 1 }, { v: 2 }])
      assert.deepEqual(em2biii[1]?.[0]?.rows, [{ v: 1 }, { v: 2 }, { v: 3 }])

      // 2. 2b_iv: multi-table cumulative (cpu v=1 -> cpu v=1 + mem v=10) does not duplicate cpu
      const em2biv = await runSub(
        "2b_iv",
        baseWh("r5_2b_iv", {
          tables: [
            { id: "t_cpu", name: "cpu" },
            { id: "t_mem", name: "mem" },
          ],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        2,
      )
      assert.deepEqual(em2biv[1]?.find((t) => t.id === "t_cpu")?.rows, [{ v: 1 }])
      assert.deepEqual(em2biv[1]?.find((t) => t.id === "t_mem")?.rows, [{ v: 10 }])

      // 3. 2b_v: sampleJson pre-seeded (v=0) + cumulative (v=1 -> v=1,2) yields v=0,1,2
      const em2bv = await runSub(
        "2b_v",
        baseWh("r5_2b_v", {
          sampleJson: JSON.stringify([{ v: 0 }]),
          tables: [{ id: "t_cpu", name: "cpu" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        2,
      )
      assert.deepEqual(em2bv[0]?.[0]?.rows, [{ v: 0 }, { v: 1 }])
      assert.deepEqual(em2bv[1]?.[0]?.rows, [{ v: 0 }, { v: 1 }, { v: 2 }])

      // 4. 2d: incremental identical (i=1 -> i=1) with totalReceived 1 -> 2 appends second row
      const em2d = await runSub(
        "2d",
        baseWh("r5_2d", {
          tables: [{ id: "t_cpu", name: "cpu" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        2,
      )
      assert.deepEqual(em2d[1]?.[0]?.rows, [{ i: 1 }, { i: 1 }])

      // 5A. Rapid 1 -> 3 prefix jump with columnSchemas alias ("CPU值")
      const emJump13 = await runSub(
        "jump_1_3_alias",
        baseWh("r5_jump_1_3", {
          tables: [
            {
              id: "t_cpu",
              name: "cpu",
              columnSchemas: [{ originalName: "v", name: "v", alias: "CPU值", type: "number" }],
            },
          ],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        2,
      )
      assert.deepEqual(emJump13[1]?.[0]?.columns, ["CPU值"])
      assert.deepEqual(emJump13[1]?.[0]?.rows, [
        { "CPU值": 1 },
        { "CPU值": 2 },
        { "CPU值": 3 },
      ])

      // 5B. Rapid 3 -> 5 FIFO jump (cfg.maxRows=3, tableDef.maxRows=5)
      const emJump35 = await runSub(
        "jump_3_5_fifo",
        baseWh("r5_jump_3_5", {
          tables: [{ id: "t_cpu", name: "cpu", maxRows: 5 }],
          config: { streamMode: "append", maxRows: 3, pollIntervalMs: 12 },
        }),
        2,
      )
      assert.equal(capturedRequests[0]?.maxRows, 5)
      assert.deepEqual(emJump35[1]?.[0]?.rows, [
        { v: 1 },
        { v: 2 },
        { v: 3 },
        { v: 4 },
        { v: 5 },
      ])

      // 5C. Multi-table FIFO wrap with constant total rows (cpu 1,2 + mem 1,2 -> cpu 1,2 + mem 2,3)
      const emMultiConst = await runSub(
        "multi_const_wrap",
        baseWh("r5_multi_const", {
          tables: [
            { id: "t_cpu", name: "cpu", maxRows: 2 },
            { id: "t_mem", name: "mem", maxRows: 2 },
          ],
          config: { streamMode: "append", maxRows: 2, pollIntervalMs: 12 },
        }),
        2,
      )
      assert.deepEqual(emMultiConst[1]?.find((t) => t.id === "t_cpu")?.rows, [{ v: 1 }, { v: 2 }])
      assert.deepEqual(emMultiConst[1]?.find((t) => t.id === "t_mem")?.rows, [{ m: 2 }, { m: 3 }])

      // 6. replace mode (clear=true) with resp.tables (events=[])
      const emReplace = await runSub(
        "replace_clear",
        baseWh("r5_replace", {
          tables: [{ id: "t_cpu", name: "cpu" }],
          config: { streamMode: "replace", pollIntervalMs: 12 },
        }),
        2,
      )
      assert.equal(capturedRequests[0]?.clear, true)
      assert.deepEqual(emReplace[0]?.[0]?.rows, [{ v: 1 }, { v: 2 }])
      assert.deepEqual(emReplace[1]?.[0]?.rows, [{ v: 3 }])

      // 7. Counter reset (totalReceived 2 -> 1 -> 2) clears previous snapshot cleanly
      const emReset = await runSub(
        "reset_counter",
        baseWh("r5_reset", {
          tables: [{ id: "t_cpu", name: "cpu" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        3,
      )
      assert.deepEqual(emReset[2]?.[0]?.rows, [{ v: 1 }, { v: 2 }, { v: 10 }, { v: 20 }])
    } finally {
      globalThis.fetch = prevFetchR5
    }
  })

  it("covers r6 cumulative resp.tables disjoint sibling wrap and unselected sibling growth without duplicating unchanged tables", async () => {
    type R6Mode =
      | "edge_multi_disjoint_wrap"
      | "edge_multi_disjoint_wrap_uniform"
      | "edge_unselected_sibling_growth"
      | "2d_guard"

    const prevFetchR6 = globalThis.fetch
    let r6Step = 0
    let r6Mode: R6Mode = "edge_multi_disjoint_wrap"

    const intTable = (name: string, col: string, values: number[]): DataParsedTableT =>
      new DataParsedTableT(
        [name],
        name,
        [col],
        values.map((val) => new DataRowT([new DataValueT(DataValueKind.Int, false, BigInt(val))])),
        name,
      )

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input) !== "/api/data-webhook/poll") {
        return new Response("unexpected", { status: 500 })
      }
      r6Step += 1
      let tables: DataParsedTableT[] = []
      let totalReceived = 0n

      switch (r6Mode) {
        case "edge_multi_disjoint_wrap":
        case "edge_multi_disjoint_wrap_uniform": {
          if (r6Step === 1) {
            tables = [intTable("cpu", "v", [1]), intTable("mem", "m", [1, 2])]
            totalReceived = 3n
          } else {
            tables = [intTable("cpu", "v", [1]), intTable("mem", "m", [3, 4])]
            totalReceived = 5n
          }
          break
        }
        case "edge_unselected_sibling_growth": {
          if (r6Step === 1) {
            tables = [intTable("cpu", "v", [1])]
            totalReceived = 1n
          } else if (r6Step === 2) {
            tables = [intTable("cpu", "v", [1]), intTable("disk", "d", [9])]
            totalReceived = 2n
          } else {
            tables = [intTable("cpu", "v", [1]), intTable("disk", "d", [10])]
            totalReceived = 3n
          }
          break
        }
        case "2d_guard": {
          tables = [intTable("cpu", "i", [1])]
          totalReceived = BigInt(r6Step)
          break
        }
      }

      const env = finishDtdf(
        new DataFeedEnvelopeT(
          DataFeedKind.WebhookPollResponse,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          new WebhookPollResponseT([], tables, totalReceived),
        ),
      )
      return new Response(env.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    const runR6Sub = async (
      mode: R6Mode,
      source: DataSourceDef,
      expectedCount: number,
    ): Promise<ResolvedTable[][]> => {
      r6Step = 0
      r6Mode = mode
      const emissions: ResolvedTable[][] = []
      const sub = createStreamSubscription(source, (tbls) => emissions.push(tbls))
      try {
        const deadline = Date.now() + 2000
        while (emissions.length < expectedCount && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 10))
        }
      } finally {
        sub.close()
      }
      assert.ok(emissions.length >= expectedCount, `${mode}: expected >= ${expectedCount} emissions, got ${emissions.length}`)
      return emissions
    }

    const baseWh = (id: string, overrides: Partial<DataSourceDef> = {}): DataSourceDef => ({
      id,
      name: `WH-${id}`,
      type: "webhook",
      connectorType: "webhook",
      endpoint: `/api/webhooks/11111111-1111-4111-8111-111111111111/${id}`,
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      ...overrides,
    })

    try {
      // 1. edge_multi_disjoint_wrap: cpu.maxRows=5, mem.maxRows=2, cfg.maxRows=2
      const emDisjoint = await runR6Sub(
        "edge_multi_disjoint_wrap",
        baseWh("r6_disjoint", {
          tables: [
            { id: "t_cpu", name: "cpu", maxRows: 5 },
            { id: "t_mem", name: "mem", maxRows: 2 },
          ],
          config: { streamMode: "append", maxRows: 2, pollIntervalMs: 12 },
        }),
        2,
      )
      assert.deepEqual(emDisjoint[1]?.find((t) => t.id === "t_cpu")?.rows, [{ v: 1 }])
      assert.deepEqual(emDisjoint[1]?.find((t) => t.id === "t_mem")?.rows, [{ m: 3 }, { m: 4 }])

      // 2. edge_multi_disjoint_wrap_uniform: uniform maxRows=2 across cfg, cpu, and mem
      const emDisjointUniform = await runR6Sub(
        "edge_multi_disjoint_wrap_uniform",
        baseWh("r6_disjoint_uniform", {
          tables: [
            { id: "t_cpu", name: "cpu", maxRows: 2 },
            { id: "t_mem", name: "mem", maxRows: 2 },
          ],
          config: { streamMode: "append", maxRows: 2, pollIntervalMs: 12 },
        }),
        2,
      )
      assert.deepEqual(emDisjointUniform[1]?.find((t) => t.id === "t_cpu")?.rows, [{ v: 1 }])
      assert.deepEqual(emDisjointUniform[1]?.find((t) => t.id === "t_mem")?.rows, [{ m: 3 }, { m: 4 }])

      // 3. edge_unselected_sibling_growth: unselected disk grows then wraps across polls 2 and 3
      const emUnselected = await runR6Sub(
        "edge_unselected_sibling_growth",
        baseWh("r6_unselected", {
          tables: [{ id: "t_cpu", name: "cpu" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        3,
      )
      assert.deepEqual(emUnselected[1]?.find((t) => t.id === "t_cpu")?.rows, [{ v: 1 }])
      assert.deepEqual(emUnselected[2]?.find((t) => t.id === "t_cpu")?.rows, [{ v: 1 }])

      // 4. 2d regression guard: single-table identical incremental still appends
      const em2dGuard = await runR6Sub(
        "2d_guard",
        baseWh("r6_2d_guard", {
          tables: [{ id: "t_cpu", name: "cpu" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        2,
      )
      assert.deepEqual(em2dGuard[1]?.[0]?.rows, [{ i: 1 }, { i: 1 }])
    } finally {
      globalThis.fetch = prevFetchR6
    }
  })

  it("covers r7 real data_webhook.rs events+tables unselected sibling isolation and unkeyed scalar pass-through", async () => {
    type R7Mode =
      | "unselected_1table"
      | "unselected_multi"
      | "unselected_replace"
      | "exec_unselected_disk"
      | "scalar_with_tables"
      | "scalar_empty_tables"
      | "scalar_stream"

    const prevFetchR7 = globalThis.fetch
    let r7Step = 0
    let r7Mode: R7Mode = "unselected_1table"

    const intTable = (name: string, col: string, values: number[]): DataParsedTableT =>
      new DataParsedTableT(
        [name],
        name,
        [col],
        values.map((val) => new DataRowT([new DataValueT(DataValueKind.Int, false, BigInt(val))])),
        name,
      )

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input) !== "/api/data-webhook/poll") {
        return new Response("unexpected", { status: 500 })
      }
      r7Step += 1
      let eventsValues: DataValueT[] = []
      let tables: DataParsedTableT[] = []
      let totalReceived = 0n

      switch (r7Mode) {
        case "unselected_1table": {
          if (r7Step === 1) {
            eventsValues = [encodeDataValueT({ cpu: [{ v: 1 }] })]
            tables = [intTable("cpu", "v", [1])]
            totalReceived = 1n
          } else if (r7Step === 2) {
            eventsValues = [
              encodeDataValueT({ cpu: [{ v: 1 }] }),
              encodeDataValueT({ disk: [{ d: 9 }] }),
            ]
            tables = [intTable("cpu", "v", [1]), intTable("disk", "d", [9])]
            totalReceived = 2n
          } else {
            eventsValues = [
              encodeDataValueT({ cpu: [{ v: 1 }] }),
              encodeDataValueT({ disk: [{ d: 9 }] }),
              encodeDataValueT({ cpu: [{ v: 2 }] }),
            ]
            tables = [intTable("cpu", "v", [1, 2]), intTable("disk", "d", [9])]
            totalReceived = 3n
          }
          break
        }
        case "unselected_multi": {
          if (r7Step === 1) {
            eventsValues = [encodeDataValueT({ cpu: [{ v: 1 }] })]
            tables = [intTable("cpu", "v", [1])]
            totalReceived = 1n
          } else if (r7Step === 2) {
            eventsValues = [
              encodeDataValueT({ cpu: [{ v: 1 }] }),
              encodeDataValueT({ disk: [{ d: 9 }] }),
            ]
            tables = [intTable("cpu", "v", [1]), intTable("disk", "d", [9])]
            totalReceived = 2n
          } else {
            eventsValues = [
              encodeDataValueT({ cpu: [{ v: 1 }] }),
              encodeDataValueT({ disk: [{ d: 9 }] }),
              encodeDataValueT({ mem: [{ m: 5 }] }),
            ]
            tables = [
              intTable("cpu", "v", [1]),
              intTable("disk", "d", [9]),
              intTable("mem", "m", [5]),
            ]
            totalReceived = 3n
          }
          break
        }
        case "unselected_replace":
        case "exec_unselected_disk": {
          eventsValues = [encodeDataValueT({ disk: [{ d: 9 }] })]
          tables = [intTable("disk", "d", [9])]
          totalReceived = 1n
          break
        }
        case "scalar_with_tables": {
          eventsValues = [encodeDataValueT({ value: 42 })]
          tables = [intTable("table", "value", [42])]
          totalReceived = 1n
          break
        }
        case "scalar_empty_tables": {
          eventsValues = [encodeDataValueT({ value: 42 })]
          tables = []
          totalReceived = 1n
          break
        }
        case "scalar_stream": {
          if (r7Step === 1) {
            eventsValues = [encodeDataValueT({ value: 42 })]
            tables = [intTable("table", "value", [42])]
            totalReceived = 1n
          } else {
            eventsValues = [encodeDataValueT({ value: 42 }), encodeDataValueT({ value: 43 })]
            tables = [intTable("table", "value", [42, 43])]
            totalReceived = 2n
          }
          break
        }
      }

      const env = finishDtdf(
        new DataFeedEnvelopeT(
          DataFeedKind.WebhookPollResponse,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          new WebhookPollResponseT(eventsValues, tables, totalReceived),
        ),
      )
      return new Response(env.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    const baseWh = (id: string, overrides: Partial<DataSourceDef> = {}): DataSourceDef => ({
      id,
      name: `WH-${id}`,
      type: "webhook",
      connectorType: "webhook",
      endpoint: `/api/webhooks/11111111-1111-4111-8111-111111111111/${id}`,
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      ...overrides,
    })

    const waitUntil = async (cond: () => boolean, msg: string) => {
      const deadline = Date.now() + 2000
      while (!cond() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10))
      }
      assert.ok(cond(), msg)
    }

    try {
      // 1. edge_real_events_plus_tables_unselected_1event: Poll 2 unselected disk event is omitted, Poll 3 cpu appends
      r7Step = 0
      r7Mode = "unselected_1table"
      const em1: ResolvedTable[][] = []
      const sub1 = createStreamSubscription(
        baseWh("r7_1table", {
          tables: [{ id: "t_cpu", name: "cpu" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        (tbls) => em1.push(tbls),
      )
      try {
        await waitUntil(() => r7Step >= 3 && em1.length >= 2, "unselected_1table expected >= 2 emissions")
      } finally {
        sub1.close()
      }
      assert.equal(em1.length, 2)
      assert.deepEqual(em1[0]?.find((t) => t.id === "t_cpu")?.rows, [{ v: 1 }])
      assert.deepEqual(em1[1]?.find((t) => t.id === "t_cpu")?.rows, [{ v: 1 }, { v: 2 }])

      // 2. edge_real_events_plus_tables_unselected_multi: Poll 2 disk event does not pollute t_cpu or t_mem
      r7Step = 0
      r7Mode = "unselected_multi"
      const emMulti: ResolvedTable[][] = []
      const subMulti = createStreamSubscription(
        baseWh("r7_multi", {
          tables: [
            { id: "t_cpu", name: "cpu" },
            { id: "t_mem", name: "mem" },
          ],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        (tbls) => emMulti.push(tbls),
      )
      try {
        await waitUntil(() => r7Step >= 3 && emMulti.length >= 2, "unselected_multi expected >= 2 emissions")
      } finally {
        subMulti.close()
      }
      assert.equal(emMulti.length, 2)
      assert.deepEqual(emMulti[0]?.find((t) => t.id === "t_cpu")?.rows, [{ v: 1 }])
      assert.deepEqual(emMulti[0]?.find((t) => t.id === "t_mem")?.rows, [])
      assert.deepEqual(emMulti[1]?.find((t) => t.id === "t_cpu")?.rows, [{ v: 1 }])
      assert.deepEqual(emMulti[1]?.find((t) => t.id === "t_mem")?.rows, [{ m: 5 }])

      // 3. streamMode=replace with only unselected disk event emits empty t_cpu.rows
      r7Step = 0
      r7Mode = "unselected_replace"
      const emReplace: ResolvedTable[][] = []
      const subReplace = createStreamSubscription(
        baseWh("r7_replace", {
          tables: [{ id: "t_cpu", name: "cpu" }],
          config: { streamMode: "replace", pollIntervalMs: 12 },
        }),
        (tbls) => emReplace.push(tbls),
      )
      try {
        await waitUntil(() => emReplace.length >= 1, "unselected_replace expected >= 1 emission")
      } finally {
        subReplace.close()
      }
      assert.deepEqual(emReplace[0]?.find((t) => t.id === "t_cpu")?.rows, [])

      // 4. executeDataSource with unselected disk event returns empty rows for single and multi-table configs
      r7Step = 0
      r7Mode = "exec_unselected_disk"
      const execSingle = await executeDataSource(
        baseWh("r7_exec_single", { tables: [{ id: "t_cpu", name: "cpu" }] }),
      )
      assert.deepEqual(execSingle.tables.find((t) => t.id === "t_cpu")?.rows, [])

      const execMulti = await executeDataSource(
        baseWh("r7_exec_multi", {
          tables: [
            { id: "t_cpu", name: "cpu" },
            { id: "t_mem", name: "mem" },
          ],
        }),
      )
      assert.deepEqual(execMulti.tables.find((t) => t.id === "t_cpu")?.rows, [])
      assert.deepEqual(execMulti.tables.find((t) => t.id === "t_mem")?.rows, [])

      // 5. Unkeyed scalar/row event { value: 42 } continues working in both executeDataSource and stream append
      r7Step = 0
      r7Mode = "scalar_with_tables"
      const execScalarTables = await executeDataSource(
        baseWh("r7_scalar_tables", { tables: [{ id: "t_cpu", name: "cpu" }] }),
      )
      assert.deepEqual(execScalarTables.tables.find((t) => t.id === "t_cpu")?.rows, [{ value: 42 }])

      r7Step = 0
      r7Mode = "scalar_empty_tables"
      const execScalarEventsOnly = await executeDataSource(
        baseWh("r7_scalar_events", { tables: [{ id: "t_cpu", name: "cpu" }] }),
      )
      assert.deepEqual(execScalarEventsOnly.tables.find((t) => t.id === "t_cpu")?.rows, [{ value: 42 }])

      r7Step = 0
      r7Mode = "scalar_stream"
      const emScalar: ResolvedTable[][] = []
      const subScalar = createStreamSubscription(
        baseWh("r7_scalar_stream", {
          tables: [{ id: "t_cpu", name: "cpu" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        (tbls) => emScalar.push(tbls),
      )
      try {
        await waitUntil(() => emScalar.length >= 2, "scalar_stream expected >= 2 emissions")
      } finally {
        subScalar.close()
      }
      assert.deepEqual(emScalar[1]?.find((t) => t.id === "t_cpu")?.rows, [{ value: 42 }, { value: 43 }])
    } finally {
      globalThis.fetch = prevFetchR7
    }
  })

  it("covers r8 webhook scalar property collision, auto-discover multipoll, tableDef.id routing, and jsonPath/extraFields isolation", async () => {
    type R8Mode =
      | "scalar_prop_collision_exec"
      | "scalar_prop_collision_stream"
      | "table_prop_collision"
      | "empty_array_plus_scalar"
      | "empty_source_tables_multipoll"
      | "empty_source_tables_replace"
      | "match_via_table_id_exec"
      | "match_via_table_id_stream"
      | "jsonpath_parsemode_only_disk"
      | "jsonpath_extrafields_disk"
      | "jsonpath_extrafields_stream"

    const prevFetchR8 = globalThis.fetch
    let r8Step = 0
    let r8Mode: R8Mode = "scalar_prop_collision_exec"

    const makeTable = (
      name: string,
      cols: string[],
      rows: Array<Array<number | string>>,
    ): DataParsedTableT =>
      new DataParsedTableT(
        [name],
        name,
        cols,
        rows.map(
          (r) =>
            new DataRowT(
              r.map((val) =>
                typeof val === "number"
                  ? new DataValueT(DataValueKind.Int, false, BigInt(val))
                  : new DataValueT(DataValueKind.Text, false, 0n, 0, val),
              ),
            ),
        ),
        name,
      )

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input) !== "/api/data-webhook/poll") {
        return new Response("unexpected", { status: 500 })
      }
      r8Step += 1
      let eventsValues: DataValueT[] = []
      let tables: DataParsedTableT[] = []
      let totalReceived = 0n

      switch (r8Mode) {
        case "scalar_prop_collision_exec": {
          eventsValues = [
            encodeDataValueT({ status: [{ s: 1 }] }),
            encodeDataValueT({ value: 42, status: "ok" }),
          ]
          tables = [
            makeTable("status", ["s"], [[1]]),
            makeTable("table", ["value", "status"], [[42, "ok"]]),
          ]
          totalReceived = 2n
          break
        }
        case "scalar_prop_collision_stream": {
          if (r8Step === 1) {
            eventsValues = [encodeDataValueT({ status: [{ s: 1 }] })]
            tables = [makeTable("status", ["s"], [[1]])]
            totalReceived = 1n
          } else {
            eventsValues = [
              encodeDataValueT({ status: [{ s: 1 }] }),
              encodeDataValueT({ value: 42, status: "ok" }),
            ]
            tables = [
              makeTable("status", ["s"], [[1]]),
              makeTable("table", ["value", "status"], [[42, "ok"]]),
            ]
            totalReceived = 2n
          }
          break
        }
        case "table_prop_collision": {
          if (r8Step === 1) {
            eventsValues = [
              encodeDataValueT({ disk: [{ d: 9 }] }),
              encodeDataValueT({ value: 42, table: "meta" }),
            ]
            tables = [
              makeTable("disk", ["d"], [[9]]),
              makeTable("table", ["value", "table"], [[42, "meta"]]),
            ]
            totalReceived = 2n
          } else {
            eventsValues = [
              encodeDataValueT({ disk: [{ d: 9 }] }),
              encodeDataValueT({ value: 42, table: "meta" }),
              encodeDataValueT({ value: 43, table: "meta2" }),
            ]
            tables = [
              makeTable("disk", ["d"], [[9]]),
              makeTable("table", ["value", "table"], [[42, "meta"], [43, "meta2"]]),
            ]
            totalReceived = 3n
          }
          break
        }
        case "empty_array_plus_scalar": {
          eventsValues = [
            encodeDataValueT({ cpu: [] }),
            encodeDataValueT({ cpu: [], status: "ok" }),
          ]
          tables = [
            makeTable("cpu", [], []),
            makeTable("table", ["status"], [["ok"]]),
          ]
          totalReceived = 2n
          break
        }
        case "empty_source_tables_multipoll": {
          if (r8Step === 1) {
            eventsValues = [encodeDataValueT({ cpu: [{ v: 1 }] })]
            tables = [makeTable("cpu", ["v"], [[1]])]
            totalReceived = 1n
          } else if (r8Step === 2) {
            eventsValues = [
              encodeDataValueT({ cpu: [{ v: 1 }] }),
              encodeDataValueT({ disk: [{ d: 9 }] }),
            ]
            tables = [makeTable("cpu", ["v"], [[1]]), makeTable("disk", ["d"], [[9]])]
            totalReceived = 2n
          } else {
            eventsValues = [
              encodeDataValueT({ cpu: [{ v: 1 }] }),
              encodeDataValueT({ disk: [{ d: 9 }] }),
              encodeDataValueT({ cpu: [{ v: 2 }] }),
            ]
            tables = [makeTable("cpu", ["v"], [[1], [2]]), makeTable("disk", ["d"], [[9]])]
            totalReceived = 3n
          }
          break
        }
        case "empty_source_tables_replace": {
          if (r8Step === 1) {
            eventsValues = [encodeDataValueT({ cpu: [{ v: 1 }] })]
            tables = [makeTable("cpu", ["v"], [[1]])]
            totalReceived = 1n
          } else {
            eventsValues = [encodeDataValueT({ disk: [{ d: 9 }] })]
            tables = [makeTable("disk", ["d"], [[9]])]
            totalReceived = 2n
          }
          break
        }
        case "match_via_table_id_exec": {
          eventsValues = [encodeDataValueT({ cpu: [{ v: 1 }] })]
          tables = [makeTable("cpu", ["v"], [[1]])]
          totalReceived = 1n
          break
        }
        case "match_via_table_id_stream": {
          if (r8Step === 1) {
            eventsValues = [encodeDataValueT({ cpu: [{ v: 1 }] })]
            tables = [makeTable("cpu", ["v"], [[1]])]
            totalReceived = 1n
          } else {
            eventsValues = [
              encodeDataValueT({ cpu: [{ v: 1 }] }),
              encodeDataValueT({ cpu: [{ v: 2 }] }),
            ]
            tables = [makeTable("cpu", ["v"], [[1], [2]])]
            totalReceived = 2n
          }
          break
        }
        case "jsonpath_parsemode_only_disk":
        case "jsonpath_extrafields_disk": {
          eventsValues = [encodeDataValueT({ disk: [{ d: 9 }] })]
          tables = [makeTable("disk", ["d"], [[9]])]
          totalReceived = 1n
          break
        }
        case "jsonpath_extrafields_stream": {
          if (r8Step === 1) {
            eventsValues = [encodeDataValueT({ cpu: [{ v: 1 }] })]
            tables = [makeTable("cpu", ["v"], [[1]])]
            totalReceived = 1n
          } else if (r8Step === 2) {
            eventsValues = [
              encodeDataValueT({ cpu: [{ v: 1 }] }),
              encodeDataValueT({ disk: [{ d: 9 }] }),
            ]
            tables = [makeTable("cpu", ["v"], [[1]]), makeTable("disk", ["d"], [[9]])]
            totalReceived = 2n
          } else {
            eventsValues = [
              encodeDataValueT({ cpu: [{ v: 1 }] }),
              encodeDataValueT({ disk: [{ d: 9 }] }),
              encodeDataValueT({ cpu: [{ v: 2 }] }),
            ]
            tables = [makeTable("cpu", ["v"], [[1], [2]]), makeTable("disk", ["d"], [[9]])]
            totalReceived = 3n
          }
          break
        }
      }

      const env = finishDtdf(
        new DataFeedEnvelopeT(
          DataFeedKind.WebhookPollResponse,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          new WebhookPollResponseT(eventsValues, tables, totalReceived),
        ),
      )
      return new Response(env.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    const baseWh = (id: string, overrides: Partial<DataSourceDef> = {}): DataSourceDef => ({
      id,
      name: `WH-${id}`,
      type: "webhook",
      connectorType: "webhook",
      endpoint: `/api/webhooks/11111111-1111-4111-8111-111111111111/${id}`,
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      ...overrides,
    })

    const waitUntil = async (cond: () => boolean, msg: string) => {
      const deadline = Date.now() + 2000
      while (!cond() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10))
      }
      assert.ok(cond(), msg)
    }

    try {
      // Bug 1a: scalar property "status" colliding with resp.tables "status" keeps { value: 42, status: "ok" }
      r8Step = 0
      r8Mode = "scalar_prop_collision_exec"
      const execCollision = await executeDataSource(
        baseWh("r8_prop_exec", { tables: [{ id: "t_main", name: "main" }] }),
      )
      assert.deepEqual(execCollision.tables.find((t) => t.id === "t_main")?.rows, [
        { value: 42, status: "ok" },
      ])

      r8Step = 0
      r8Mode = "scalar_prop_collision_stream"
      const emCollision: ResolvedTable[][] = []
      const subCollision = createStreamSubscription(
        baseWh("r8_prop_stream", {
          tables: [{ id: "t_main", name: "main" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        (tbls) => emCollision.push(tbls),
      )
      try {
        await waitUntil(() => r8Step >= 2 && emCollision.length >= 1, "scalar_prop_collision_stream expected >= 1 emission")
      } finally {
        subCollision.close()
      }
      assert.equal(emCollision.length, 1)
      assert.deepEqual(emCollision[0]?.find((t) => t.id === "t_main")?.rows, [
        { value: 42, status: "ok" },
      ])

      // Bug 1b: scalar property "table" colliding with resp.tables "table" passes through while "disk" is filtered
      r8Step = 0
      r8Mode = "table_prop_collision"
      const execTableProp = await executeDataSource(
        baseWh("r8_table_prop_exec", { tables: [{ id: "t_main", name: "main" }] }),
      )
      assert.deepEqual(execTableProp.tables.find((t) => t.id === "t_main")?.rows, [
        { value: 42, table: "meta" },
      ])
      r8Step = 0
      const emTableProp: ResolvedTable[][] = []
      const subTableProp = createStreamSubscription(
        baseWh("r8_table_prop_stream", {
          tables: [{ id: "t_main", name: "main" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        (tbls) => emTableProp.push(tbls),
      )
      try {
        await waitUntil(() => r8Step >= 2 && emTableProp.length >= 2, "table_prop_collision expected >= 2 emissions")
      } finally {
        subTableProp.close()
      }
      assert.deepEqual(emTableProp[1]?.find((t) => t.id === "t_main")?.rows, [
        { value: 42, table: "meta" },
        { value: 43, table: "meta2" },
      ])

      // Bug 1c: { cpu: [], status: "ok" } is unkeyed per data_webhook.rs while { cpu: [] } is filtered out
      r8Step = 0
      r8Mode = "empty_array_plus_scalar"
      const execEmptyArrScalar = await executeDataSource(
        baseWh("r8_empty_arr_scalar", { tables: [{ id: "t_main", name: "main" }] }),
      )
      assert.deepEqual(execEmptyArrScalar.tables.find((t) => t.id === "t_main")?.rows, [
        { cpu: [], status: "ok" },
      ])

      // Bug 2: auto-discover (source.tables = []) never flips to id: "default" on Poll 2+
      r8Step = 0
      r8Mode = "empty_source_tables_multipoll"
      const emAuto: ResolvedTable[][] = []
      const subAuto = createStreamSubscription(
        baseWh("r8_auto_append", {
          tables: [],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        (tbls) => emAuto.push(tbls),
      )
      try {
        await waitUntil(() => r8Step >= 3 && emAuto.length >= 3, "empty_source_tables_multipoll expected >= 3 emissions")
      } finally {
        subAuto.close()
      }
      for (const emission of emAuto) {
        assert.equal(emission.some((t) => t.id === "default"), false)
      }
      assert.deepEqual(emAuto[0]?.find((t) => t.id === "cpu")?.rows, [{ v: 1 }])
      assert.deepEqual(emAuto[1]?.find((t) => t.id === "cpu")?.rows, [{ v: 1 }])
      assert.deepEqual(emAuto[1]?.find((t) => t.id === "disk")?.rows, [{ d: 9 }])
      assert.deepEqual(emAuto[2]?.find((t) => t.id === "cpu")?.rows, [{ v: 1 }, { v: 2 }])
      assert.deepEqual(emAuto[2]?.find((t) => t.id === "disk")?.rows, [{ d: 9 }])

      r8Step = 0
      r8Mode = "empty_source_tables_replace"
      const emAutoReplace: ResolvedTable[][] = []
      const subAutoReplace = createStreamSubscription(
        baseWh("r8_auto_replace", {
          tables: [],
          config: { streamMode: "replace", pollIntervalMs: 12 },
        }),
        (tbls) => emAutoReplace.push(tbls),
      )
      try {
        await waitUntil(() => r8Step >= 2 && emAutoReplace.length >= 2, "empty_source_tables_replace expected >= 2 emissions")
      } finally {
        subAutoReplace.close()
      }
      assert.deepEqual(emAutoReplace[0]?.map((t) => t.id), ["cpu"])
      assert.deepEqual(emAutoReplace[1]?.map((t) => t.id), ["disk"])

      // Bug 3: tableDef.id routing & sibling isolation in both multi-table and single-table modes
      r8Step = 0
      r8Mode = "match_via_table_id_exec"
      const execIdMatch = await executeDataSource(
        baseWh("r8_id_match_exec", {
          tables: [
            { id: "cpu", name: "CPU指标" },
            { id: "mem", name: "内存指标" },
          ],
        }),
      )
      assert.deepEqual(execIdMatch.tables.find((t) => t.id === "cpu")?.rows, [{ v: 1 }])
      assert.deepEqual(execIdMatch.tables.find((t) => t.id === "mem")?.rows, [])

      const execNameMatch = await executeDataSource(
        baseWh("r8_name_match_exec", {
          tables: [{ id: "t_cpu", name: "cpu" }],
        }),
      )
      assert.deepEqual(execNameMatch.tables.find((t) => t.id === "t_cpu")?.rows, [{ v: 1 }])

      r8Step = 0
      r8Mode = "match_via_table_id_stream"
      const emIdStream: ResolvedTable[][] = []
      const subIdStream = createStreamSubscription(
        baseWh("r8_id_match_stream", {
          tables: [{ id: "cpu", name: "CPU指标" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        (tbls) => emIdStream.push(tbls),
      )
      try {
        await waitUntil(() => r8Step >= 2 && emIdStream.length >= 2, "match_via_table_id_stream expected >= 2 emissions")
      } finally {
        subIdStream.close()
      }
      assert.deepEqual(emIdStream[1]?.find((t) => t.id === "cpu")?.rows, [{ v: 1 }, { v: 2 }])

      // Bug 4a: parseMode: "jsonPath" without any jsonPath expression does not bypass unselected filtering
      r8Step = 0
      r8Mode = "jsonpath_parsemode_only_disk"
      const execJpModeOnly = await executeDataSource(
        baseWh("r8_jp_mode_only", {
          parseMode: "jsonPath",
          tables: [{ id: "t_cpu", name: "cpu" }],
        }),
      )
      assert.deepEqual(execJpModeOnly.tables.find((t) => t.id === "t_cpu")?.rows, [])

      // Bug 4b: tableDef.jsonPath = "$.cpu[*]" with config.extraFields does not synthesize phantom rows on unselected disk
      r8Step = 0
      r8Mode = "jsonpath_extrafields_disk"
      const execJpExtra = await executeDataSource(
        baseWh("r8_jp_extra_exec", {
          parseMode: "jsonPath",
          tables: [{ id: "t_cpu", name: "cpu", jsonPath: "$.cpu[*]" }],
          config: {
            extraFields: [{ name: "disk_leak", type: "string", jsonPath: "$.disk[0].d" }],
          },
        }),
      )
      assert.deepEqual(execJpExtra.tables.find((t) => t.id === "t_cpu")?.rows, [])

      r8Step = 0
      r8Mode = "jsonpath_extrafields_stream"
      const emJpStream: ResolvedTable[][] = []
      const subJpStream = createStreamSubscription(
        baseWh("r8_jp_extra_stream", {
          parseMode: "jsonPath",
          tables: [{ id: "t_cpu", name: "cpu", jsonPath: "$.cpu[*]" }],
          config: {
            streamMode: "append",
            pollIntervalMs: 12,
            extraFields: [{ name: "disk_leak", type: "string", jsonPath: "$.disk[0].d" }],
          },
        }),
        (tbls) => emJpStream.push(tbls),
      )
      try {
        await waitUntil(() => r8Step >= 3 && emJpStream.length >= 2, "jsonpath_extrafields_stream expected >= 2 emissions")
      } finally {
        subJpStream.close()
      }
      assert.equal(emJpStream.length, 2)
      assert.deepEqual(emJpStream[0]?.find((t) => t.id === "t_cpu")?.rows, [
        { v: 1, disk_leak: "" },
      ])
      assert.deepEqual(emJpStream[1]?.find((t) => t.id === "t_cpu")?.rows, [
        { v: 1, disk_leak: "" },
        { v: 2, disk_leak: "" },
      ])
    } finally {
      globalThis.fetch = prevFetchR8
    }
  })

  it("covers r9 tableDef key ownership precedence, container-only unwrapping, and mixed jsonPath/plain-table isolation", async () => {
    // Finding 1: strict precedence eventName > name > id prevents tableDef.id stealing sibling rows
    const idVsNameSource: DataSourceDef = {
      id: "wh-r9-id-vs-name",
      name: "WH-R9-IdVsName",
      type: "webhook",
      connectorType: "webhook",
      endpoint: "/api/webhooks/11111111-1111-4111-8111-111111111111/r9_id_vs_name",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      tables: [
        { id: "mem", name: "cpu" },
        { id: "t_2", name: "mem" },
      ],
    }

    const directIdVsName = parsePayloadToTables({ mem: [{ m: 1 }] }, idVsNameSource)
    assert.deepEqual(directIdVsName.find((t) => t.id === "mem")?.rows, [])
    assert.deepEqual(directIdVsName.find((t) => t.id === "t_2")?.rows, [{ m: 1 }])

    const envelopeIdVsName = parsePayloadToTables(
      { tables: [{ tableName: "mem", columns: ["m"], rows: [{ m: 1 }] }] },
      idVsNameSource,
    )
    assert.deepEqual(envelopeIdVsName.find((t) => t.id === "mem")?.rows, [])
    assert.deepEqual(envelopeIdVsName.find((t) => t.id === "t_2")?.rows, [{ m: 1 }])

    const eventVsNameSource: DataSourceDef = {
      ...idVsNameSource,
      id: "wh-r9-ev-vs-name",
      tables: [
        { id: "t_1", name: "cpu", eventName: "mem" },
        { id: "t_2", name: "mem" },
      ],
    }
    const directEvVsName = parsePayloadToTables({ mem: [{ m: 2 }] }, eventVsNameSource)
    assert.deepEqual(directEvVsName.find((t) => t.id === "t_1")?.rows, [{ m: 2 }])
    assert.deepEqual(directEvVsName.find((t) => t.id === "t_2")?.rows, [])

    type R9Mode =
      | "id_vs_name_mem"
      | "scalar_status_1table_stream"
      | "scalar_status_exec"
      | "scalar_table_exec"
      | "mixed_jp_unselected_disk_exec"
      | "mixed_jp_unselected_disk_stream"
      | "mixed_jp_matched_disk_exec"
      | "mixed_jp_matched_disk_stream"

    const prevFetchR9 = globalThis.fetch
    let r9Step = 0
    let r9Mode: R9Mode = "id_vs_name_mem"

    const makeTable = (
      name: string,
      cols: string[],
      rows: Array<Array<number | string>>,
    ): DataParsedTableT =>
      new DataParsedTableT(
        [name],
        name,
        cols,
        rows.map(
          (r) =>
            new DataRowT(
              r.map((val) =>
                typeof val === "number"
                  ? new DataValueT(DataValueKind.Int, false, BigInt(val))
                  : new DataValueT(DataValueKind.Text, false, 0n, 0, val),
              ),
            ),
        ),
        name,
      )

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input) !== "/api/data-webhook/poll") {
        return new Response("unexpected", { status: 500 })
      }
      r9Step += 1
      let eventsValues: DataValueT[] = []
      let tables: DataParsedTableT[] = []
      let totalReceived = 0n

      switch (r9Mode) {
        case "id_vs_name_mem": {
          eventsValues = [encodeDataValueT({ mem: [{ m: 1 }] })]
          tables = [makeTable("mem", ["m"], [[1]])]
          totalReceived = 1n
          break
        }
        case "scalar_status_1table_stream": {
          if (r9Step === 1) {
            eventsValues = [encodeDataValueT({ value: 41, status: "ok" })]
            tables = [makeTable("table", ["value", "status"], [[41, "ok"]])]
            totalReceived = 1n
          } else {
            eventsValues = [
              encodeDataValueT({ value: 41, status: "ok" }),
              encodeDataValueT({ value: 42, status: "ok" }),
            ]
            tables = [makeTable("table", ["value", "status"], [[41, "ok"], [42, "ok"]])]
            totalReceived = 2n
          }
          break
        }
        case "scalar_status_exec": {
          eventsValues = [encodeDataValueT({ value: 42, status: "ok" })]
          tables = [makeTable("table", ["value", "status"], [[42, "ok"]])]
          totalReceived = 1n
          break
        }
        case "scalar_table_exec": {
          eventsValues = [encodeDataValueT({ value: 42, table: "meta" })]
          tables = [makeTable("table", ["value", "table"], [[42, "meta"]])]
          totalReceived = 1n
          break
        }
        case "mixed_jp_unselected_disk_exec":
        case "mixed_jp_matched_disk_exec": {
          eventsValues = [encodeDataValueT({ disk: [{ d: 9 }] })]
          tables = [makeTable("disk", ["d"], [[9]])]
          totalReceived = 1n
          break
        }
        case "mixed_jp_unselected_disk_stream": {
          if (r9Step === 1) {
            eventsValues = [encodeDataValueT({ cpu: [{ v: 1 }] })]
            tables = [makeTable("cpu", ["v"], [[1]])]
            totalReceived = 1n
          } else if (r9Step === 2) {
            eventsValues = [
              encodeDataValueT({ cpu: [{ v: 1 }] }),
              encodeDataValueT({ disk: [{ d: 9 }] }),
            ]
            tables = [makeTable("cpu", ["v"], [[1]]), makeTable("disk", ["d"], [[9]])]
            totalReceived = 2n
          } else {
            eventsValues = [
              encodeDataValueT({ cpu: [{ v: 1 }] }),
              encodeDataValueT({ disk: [{ d: 9 }] }),
              encodeDataValueT({ mem: [{ m: 2 }] }),
            ]
            tables = [
              makeTable("cpu", ["v"], [[1]]),
              makeTable("disk", ["d"], [[9]]),
              makeTable("mem", ["m"], [[2]]),
            ]
            totalReceived = 3n
          }
          break
        }
        case "mixed_jp_matched_disk_stream": {
          if (r9Step === 1) {
            eventsValues = [encodeDataValueT({ cpu: [{ v: 1 }] })]
            tables = [makeTable("cpu", ["v"], [[1]])]
            totalReceived = 1n
          } else {
            eventsValues = [
              encodeDataValueT({ cpu: [{ v: 1 }] }),
              encodeDataValueT({ disk: [{ d: 9 }] }),
            ]
            tables = [makeTable("cpu", ["v"], [[1]]), makeTable("disk", ["d"], [[9]])]
            totalReceived = 2n
          }
          break
        }
      }

      const env = finishDtdf(
        new DataFeedEnvelopeT(
          DataFeedKind.WebhookPollResponse,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          new WebhookPollResponseT(eventsValues, tables, totalReceived),
        ),
      )
      return new Response(env.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    const baseWh = (id: string, overrides: Partial<DataSourceDef> = {}): DataSourceDef => ({
      id,
      name: `WH-${id}`,
      type: "webhook",
      connectorType: "webhook",
      endpoint: `/api/webhooks/11111111-1111-4111-8111-111111111111/${id}`,
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      ...overrides,
    })

    const waitUntil = async (cond: () => boolean, msg: string) => {
      const deadline = Date.now() + 2000
      while (!cond() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10))
      }
      assert.ok(cond(), msg)
    }

    try {
      // Finding 1 in executeDataSource and createStreamSubscription
      r9Step = 0
      r9Mode = "id_vs_name_mem"
      const execIdVsName = await executeDataSource(idVsNameSource)
      assert.deepEqual(execIdVsName.tables.find((t) => t.id === "mem")?.rows, [])
      assert.deepEqual(execIdVsName.tables.find((t) => t.id === "t_2")?.rows, [{ m: 1 }])

      r9Step = 0
      const emIdVsName: ResolvedTable[][] = []
      const subIdVsName = createStreamSubscription(
        { ...idVsNameSource, config: { streamMode: "append", pollIntervalMs: 12 } },
        (tbls) => emIdVsName.push(tbls),
      )
      try {
        await waitUntil(() => emIdVsName.length >= 1, "id_vs_name expected >= 1 emission")
      } finally {
        subIdVsName.close()
      }
      assert.deepEqual(emIdVsName[0]?.find((t) => t.id === "mem")?.rows, [])
      assert.deepEqual(emIdVsName[0]?.find((t) => t.id === "t_2")?.rows, [{ m: 1 }])

      // Finding 2: scalar property matching tableDef.id never unwraps in useEvents or multi-table exec
      r9Step = 0
      r9Mode = "scalar_status_1table_stream"
      const emScalar1: ResolvedTable[][] = []
      const subScalar1 = createStreamSubscription(
        baseWh("r9_scalar_status_stream", {
          tables: [{ id: "status", name: "main" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        (tbls) => emScalar1.push(tbls),
      )
      try {
        await waitUntil(() => r9Step >= 2 && emScalar1.length >= 2, "scalar_status_1table_stream expected >= 2 emissions")
      } finally {
        subScalar1.close()
      }
      assert.deepEqual(emScalar1[1]?.find((t) => t.id === "status")?.rows, [
        { value: 41, status: "ok" },
        { value: 42, status: "ok" },
      ])

      r9Step = 0
      r9Mode = "scalar_status_exec"
      const execScalarStatusMulti = await executeDataSource(
        baseWh("r9_scalar_status_multi", {
          tables: [
            { id: "status", name: "main" },
            { id: "t_other", name: "other" },
          ],
        }),
      )
      assert.deepEqual(execScalarStatusMulti.tables.find((t) => t.id === "status")?.rows, [
        { value: 42, status: "ok" },
      ])

      const execScalarWithJpSibling = await executeDataSource(
        baseWh("r9_scalar_status_jp_sibling", {
          tables: [
            { id: "t_jp", name: "jp", jsonPath: "$.cpu[*]" },
            { id: "status", name: "main" },
          ],
        }),
      )
      assert.deepEqual(execScalarWithJpSibling.tables.find((t) => t.id === "t_jp")?.rows, [])
      assert.deepEqual(execScalarWithJpSibling.tables.find((t) => t.id === "status")?.rows, [
        { value: 42, status: "ok" },
      ])

      r9Step = 0
      r9Mode = "scalar_table_exec"
      const execScalarTableMulti = await executeDataSource(
        baseWh("r9_scalar_table_multi", {
          tables: [
            { id: "table", name: "main" },
            { id: "t_other", name: "other" },
          ],
        }),
      )
      assert.deepEqual(execScalarTableMulti.tables.find((t) => t.id === "table")?.rows, [
        { value: 42, table: "meta" },
      ])

      // Finding 3a: mixed plain + jsonPath tables drop unselected disk events
      r9Step = 0
      r9Mode = "mixed_jp_unselected_disk_exec"
      const mixedUnselectedSource = baseWh("r9_mixed_unselected", {
        tables: [
          { id: "t_cpu", name: "cpu" },
          { id: "t_mem", name: "mem", jsonPath: "$.mem[*]" },
        ],
      })
      const execMixedUnselected = await executeDataSource(mixedUnselectedSource)
      assert.deepEqual(execMixedUnselected.tables.find((t) => t.id === "t_cpu")?.rows, [])
      assert.deepEqual(execMixedUnselected.tables.find((t) => t.id === "t_mem")?.rows, [])

      r9Step = 0
      r9Mode = "mixed_jp_unselected_disk_stream"
      const emMixedUnselected: ResolvedTable[][] = []
      const subMixedUnselected = createStreamSubscription(
        { ...mixedUnselectedSource, config: { streamMode: "append", pollIntervalMs: 12 } },
        (tbls) => emMixedUnselected.push(tbls),
      )
      try {
        await waitUntil(() => r9Step >= 3 && emMixedUnselected.length >= 2, "mixed_jp_unselected_disk_stream expected >= 2 emissions")
      } finally {
        subMixedUnselected.close()
      }
      assert.equal(emMixedUnselected.length, 2)
      assert.deepEqual(emMixedUnselected[0]?.find((t) => t.id === "t_cpu")?.rows, [{ v: 1 }])
      assert.deepEqual(emMixedUnselected[0]?.find((t) => t.id === "t_mem")?.rows, [])
      assert.deepEqual(emMixedUnselected[1]?.find((t) => t.id === "t_cpu")?.rows, [{ v: 1 }])
      assert.deepEqual(emMixedUnselected[1]?.find((t) => t.id === "t_mem")?.rows, [{ m: 2 }])

      // Finding 3b: mixed plain + jsonPath where jsonPath matches disk while plain t_cpu stays empty
      r9Step = 0
      r9Mode = "mixed_jp_matched_disk_exec"
      const mixedMatchedSource = baseWh("r9_mixed_matched", {
        tables: [
          { id: "t_cpu", name: "cpu" },
          { id: "t_mem", name: "mem", jsonPath: "$.disk[*]" },
        ],
      })
      const execMixedMatched = await executeDataSource(mixedMatchedSource)
      assert.deepEqual(execMixedMatched.tables.find((t) => t.id === "t_cpu")?.rows, [])
      assert.deepEqual(execMixedMatched.tables.find((t) => t.id === "t_mem")?.rows, [{ d: 9 }])

      r9Step = 0
      r9Mode = "mixed_jp_matched_disk_stream"
      const emMixedMatched: ResolvedTable[][] = []
      const subMixedMatched = createStreamSubscription(
        { ...mixedMatchedSource, config: { streamMode: "append", pollIntervalMs: 12 } },
        (tbls) => emMixedMatched.push(tbls),
      )
      try {
        await waitUntil(() => r9Step >= 2 && emMixedMatched.length >= 2, "mixed_jp_matched_disk_stream expected >= 2 emissions")
      } finally {
        subMixedMatched.close()
      }
      assert.equal(emMixedMatched.length, 2)
      assert.deepEqual(emMixedMatched[0]?.find((t) => t.id === "t_cpu")?.rows, [{ v: 1 }])
      assert.deepEqual(emMixedMatched[0]?.find((t) => t.id === "t_mem")?.rows, [])
      assert.deepEqual(emMixedMatched[1]?.find((t) => t.id === "t_cpu")?.rows, [{ v: 1 }])
      assert.deepEqual(emMixedMatched[1]?.find((t) => t.id === "t_mem")?.rows, [{ d: 9 }])
    } finally {
      globalThis.fetch = prevFetchR9
    }
  })

  it("covers r10 unkeyed non-scalar property collisions and mixed named-table sibling object isolation in webhook useEvents", async () => {
    type R10Mode =
      | "nested_object_stream"
      | "nested_object_exec"
      | "empty_array_scalar_stream"
      | "empty_array_scalar_exec"
      | "primitive_array_stream"
      | "primitive_array_exec"
      | "named_cpu_plus_meta_object"

    const prevFetchR10 = globalThis.fetch
    let r10Step = 0
    let r10Mode: R10Mode = "nested_object_stream"

    const makeRowsTable = (
      name: string,
      cols: string[],
      rows: Array<Record<string, unknown>>,
    ): DataParsedTableT =>
      new DataParsedTableT(
        [name],
        name,
        cols,
        rows.map((row) => new DataRowT(cols.map((col) => encodeDataValueT(row[col])))),
        name,
      )

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input) !== "/api/data-webhook/poll") {
        return new Response("unexpected", { status: 500 })
      }
      r10Step += 1
      let eventsValues: DataValueT[] = []
      let tables: DataParsedTableT[] = []
      let totalReceived = 0n

      switch (r10Mode) {
        case "nested_object_stream": {
          if (r10Step === 1) {
            const row1 = { value: 41, nested: { a: 1 } }
            eventsValues = [encodeDataValueT(row1)]
            tables = [makeRowsTable("table", ["value", "nested"], [row1])]
            totalReceived = 1n
          } else {
            const row1 = { value: 41, nested: { a: 1 } }
            const row2 = { value: 42, nested: { a: 2 } }
            eventsValues = [encodeDataValueT(row1), encodeDataValueT(row2)]
            tables = [makeRowsTable("table", ["value", "nested"], [row1, row2])]
            totalReceived = 2n
          }
          break
        }
        case "nested_object_exec": {
          const row = { value: 42, nested: { a: 1 } }
          eventsValues = [encodeDataValueT(row)]
          tables = [makeRowsTable("table", ["value", "nested"], [row])]
          totalReceived = 1n
          break
        }
        case "empty_array_scalar_stream": {
          if (r10Step === 1) {
            const row1 = { value: 41, cpu: [] }
            eventsValues = [encodeDataValueT(row1)]
            tables = [makeRowsTable("table", ["value", "cpu"], [row1])]
            totalReceived = 1n
          } else {
            const row1 = { value: 41, cpu: [] }
            const row2 = { value: 42, cpu: [] }
            eventsValues = [encodeDataValueT(row1), encodeDataValueT(row2)]
            tables = [makeRowsTable("table", ["value", "cpu"], [row1, row2])]
            totalReceived = 2n
          }
          break
        }
        case "empty_array_scalar_exec": {
          const row = { value: 42, cpu: [] }
          eventsValues = [encodeDataValueT(row)]
          tables = [makeRowsTable("table", ["value", "cpu"], [row])]
          totalReceived = 1n
          break
        }
        case "primitive_array_stream": {
          if (r10Step === 1) {
            const row1 = { value: 41, tags: ["a", "b"] }
            eventsValues = [encodeDataValueT(row1)]
            tables = [makeRowsTable("table", ["value", "tags"], [row1])]
            totalReceived = 1n
          } else {
            const row1 = { value: 41, tags: ["a", "b"] }
            const row2 = { value: 42, tags: ["c"] }
            eventsValues = [encodeDataValueT(row1), encodeDataValueT(row2)]
            tables = [makeRowsTable("table", ["value", "tags"], [row1, row2])]
            totalReceived = 2n
          }
          break
        }
        case "primitive_array_exec": {
          const row = { value: 42, tags: ["c"] }
          eventsValues = [encodeDataValueT(row)]
          tables = [makeRowsTable("table", ["value", "tags"], [row])]
          totalReceived = 1n
          break
        }
        case "named_cpu_plus_meta_object": {
          const ev = { cpu: [{ v: r10Step }], meta: { host: "n1" } }
          eventsValues = [encodeDataValueT(ev)]
          tables = [makeRowsTable("cpu", ["v"], [{ v: r10Step }])]
          totalReceived = BigInt(r10Step)
          break
        }
      }

      const env = finishDtdf(
        new DataFeedEnvelopeT(
          DataFeedKind.WebhookPollResponse,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          new WebhookPollResponseT(eventsValues, tables, totalReceived),
        ),
      )
      return new Response(env.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    const baseWh = (id: string, overrides: Partial<DataSourceDef> = {}): DataSourceDef => ({
      id,
      name: `WH-${id}`,
      type: "webhook",
      connectorType: "webhook",
      endpoint: `/api/webhooks/11111111-1111-4111-8111-111111111111/${id}`,
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      ...overrides,
    })

    const waitUntil = async (cond: () => boolean, msg: string) => {
      const deadline = Date.now() + 2000
      while (!cond() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10))
      }
      assert.ok(cond(), msg)
    }

    try {
      // Finding A: unkeyed nested object colliding with tableDef.id
      r10Step = 0
      r10Mode = "nested_object_stream"
      const emNested: ResolvedTable[][] = []
      const subNested = createStreamSubscription(
        baseWh("r10_nested_stream", {
          tables: [{ id: "nested", name: "main" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        (tbls) => emNested.push(tbls),
      )
      try {
        await waitUntil(() => r10Step >= 2 && emNested.length >= 2, "nested_object_stream expected >= 2 emissions")
      } finally {
        subNested.close()
      }
      assert.deepEqual(emNested[0]?.find((t) => t.id === "nested")?.rows, [
        { value: 41, nested: { a: 1 } },
      ])
      assert.deepEqual(emNested[1]?.find((t) => t.id === "nested")?.rows, [
        { value: 41, nested: { a: 1 } },
        { value: 42, nested: { a: 2 } },
      ])

      r10Step = 0
      r10Mode = "nested_object_exec"
      const execNested = await executeDataSource(
        baseWh("r10_nested_exec", {
          tables: [
            { id: "nested", name: "main" },
            { id: "t_other", name: "other" },
          ],
        }),
      )
      assert.deepEqual(execNested.tables.find((t) => t.id === "nested")?.rows, [
        { value: 42, nested: { a: 1 } },
      ])
      assert.deepEqual(execNested.tables.find((t) => t.id === "t_other")?.rows, [
        { value: 42, nested: { a: 1 } },
      ])

      // Finding B: unkeyed empty array + scalar colliding with tableDef.name
      r10Step = 0
      r10Mode = "empty_array_scalar_stream"
      const emEmptyArr: ResolvedTable[][] = []
      const subEmptyArr = createStreamSubscription(
        baseWh("r10_empty_arr_stream", {
          tables: [{ id: "t_cpu", name: "cpu" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        (tbls) => emEmptyArr.push(tbls),
      )
      try {
        await waitUntil(() => r10Step >= 2 && emEmptyArr.length >= 2, "empty_array_scalar_stream expected >= 2 emissions")
      } finally {
        subEmptyArr.close()
      }
      assert.deepEqual(emEmptyArr[0]?.find((t) => t.id === "t_cpu")?.rows, [
        { value: 41, cpu: [] },
      ])
      assert.deepEqual(emEmptyArr[1]?.find((t) => t.id === "t_cpu")?.rows, [
        { value: 41, cpu: [] },
        { value: 42, cpu: [] },
      ])

      r10Step = 0
      r10Mode = "empty_array_scalar_exec"
      const execEmptyArr = await executeDataSource(
        baseWh("r10_empty_arr_exec", {
          tables: [
            { id: "t_cpu", name: "cpu" },
            { id: "t_other", name: "other" },
          ],
        }),
      )
      assert.deepEqual(execEmptyArr.tables.find((t) => t.id === "t_cpu")?.rows, [
        { value: 42, cpu: [] },
      ])
      assert.deepEqual(execEmptyArr.tables.find((t) => t.id === "t_other")?.rows, [
        { value: 42, cpu: [] },
      ])

      // Finding C: unkeyed primitive array colliding with tableDef.id
      r10Step = 0
      r10Mode = "primitive_array_stream"
      const emPrimArr: ResolvedTable[][] = []
      const subPrimArr = createStreamSubscription(
        baseWh("r10_prim_arr_stream", {
          tables: [{ id: "tags", name: "main" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        (tbls) => emPrimArr.push(tbls),
      )
      try {
        await waitUntil(() => r10Step >= 2 && emPrimArr.length >= 2, "primitive_array_stream expected >= 2 emissions")
      } finally {
        subPrimArr.close()
      }
      assert.deepEqual(emPrimArr[0]?.find((t) => t.id === "tags")?.rows, [
        { value: 41, tags: ["a", "b"] },
      ])
      assert.deepEqual(emPrimArr[1]?.find((t) => t.id === "tags")?.rows, [
        { value: 41, tags: ["a", "b"] },
        { value: 42, tags: ["c"] },
      ])

      r10Step = 0
      r10Mode = "primitive_array_exec"
      const execPrimArr = await executeDataSource(
        baseWh("r10_prim_arr_exec", {
          tables: [
            { id: "tags", name: "main" },
            { id: "t_other", name: "other" },
          ],
        }),
      )
      assert.deepEqual(execPrimArr.tables.find((t) => t.id === "tags")?.rows, [
        { value: 42, tags: ["c"] },
      ])
      assert.deepEqual(execPrimArr.tables.find((t) => t.id === "t_other")?.rows, [
        { value: 42, tags: ["c"] },
      ])

      // Mixed named table + sibling object property matching sibling tableDef.id
      r10Step = 0
      r10Mode = "named_cpu_plus_meta_object"
      const execMixedMeta = await executeDataSource(
        baseWh("r10_mixed_meta_exec", {
          tables: [
            { id: "t_cpu", name: "cpu" },
            { id: "meta", name: "other" },
          ],
          config: {
            extraFields: [{ name: "host", jsonPath: "$.meta.host", type: "string" }],
          },
        }),
      )
      assert.deepEqual(execMixedMeta.tables.find((t) => t.id === "t_cpu")?.rows, [
        { v: 1, host: "n1" },
      ])
      assert.deepEqual(execMixedMeta.tables.find((t) => t.id === "meta")?.rows, [])

      r10Step = 0
      const emMixedMeta: ResolvedTable[][] = []
      const subMixedMeta = createStreamSubscription(
        baseWh("r10_mixed_meta_stream", {
          tables: [
            { id: "t_cpu", name: "cpu" },
            { id: "meta", name: "other" },
          ],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        (tbls) => emMixedMeta.push(tbls),
      )
      try {
        await waitUntil(() => r10Step >= 2 && emMixedMeta.length >= 2, "named_cpu_plus_meta_object expected >= 2 emissions")
      } finally {
        subMixedMeta.close()
      }
      assert.deepEqual(emMixedMeta[1]?.find((t) => t.id === "t_cpu")?.rows, [
        { v: 1 },
        { v: 2 },
      ])
      assert.deepEqual(emMixedMeta[1]?.find((t) => t.id === "meta")?.rows, [])
    } finally {
      globalThis.fetch = prevFetchR10
    }
  })

  it("covers r11 unkeyed wrapper-key preservation, jsonPath bypass, and tables property non-envelope routing in webhook useEvents", async () => {
    type R11Mode =
      | "wrapper_data_stream"
      | "wrapper_all_keys_exec"
      | "wrapper_list_empty_stream"
      | "wrapper_list_empty_exec"
      | "wrapper_nested_items_stream"
      | "wrapper_columns_rows_prim_exec"
      | "tables_prop_named_exec"
      | "non_record_array_and_primitive"

    const prevFetchR11 = globalThis.fetch
    let r11Step = 0
    let r11Mode: R11Mode = "wrapper_data_stream"
    let r11WrapperKey = "data"

    const makeRowsTable = (
      name: string,
      cols: string[],
      rows: Array<Record<string, unknown>>,
    ): DataParsedTableT =>
      new DataParsedTableT(
        [name],
        name,
        cols,
        rows.map((row) => new DataRowT(cols.map((col) => encodeDataValueT(row[col])))),
        name,
      )

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input) !== "/api/data-webhook/poll") {
        return new Response("unexpected", { status: 500 })
      }
      r11Step += 1
      let eventsValues: DataValueT[] = []
      let tables: DataParsedTableT[] = []
      let totalReceived = 0n

      switch (r11Mode) {
        case "wrapper_data_stream": {
          if (r11Step === 1) {
            const row1 = { value: 41, data: ["a"] }
            eventsValues = [encodeDataValueT(row1)]
            tables = [makeRowsTable("table", ["value", "data"], [row1])]
            totalReceived = 1n
          } else {
            const row1 = { value: 41, data: ["a"] }
            const row2 = { value: 42, data: ["b"] }
            eventsValues = [encodeDataValueT(row1), encodeDataValueT(row2)]
            tables = [makeRowsTable("table", ["value", "data"], [row1, row2])]
            totalReceived = 2n
          }
          break
        }
        case "wrapper_all_keys_exec": {
          const row = { value: 42, [r11WrapperKey]: ["x"] }
          eventsValues = [encodeDataValueT(row)]
          tables = [makeRowsTable("table", ["value", r11WrapperKey], [row])]
          totalReceived = 1n
          break
        }
        case "wrapper_list_empty_stream": {
          if (r11Step === 1) {
            const row1 = { value: 41, list: [] }
            eventsValues = [encodeDataValueT(row1)]
            tables = [makeRowsTable("table", ["value", "list"], [row1])]
            totalReceived = 1n
          } else {
            const row1 = { value: 41, list: [] }
            const row2 = { value: 42, list: [] }
            eventsValues = [encodeDataValueT(row1), encodeDataValueT(row2)]
            tables = [makeRowsTable("table", ["value", "list"], [row1, row2])]
            totalReceived = 2n
          }
          break
        }
        case "wrapper_list_empty_exec": {
          const row = r11Step === 1 ? { value: 41, list: [] } : { value: 42, list: [] }
          eventsValues = [encodeDataValueT(row)]
          tables = [makeRowsTable("table", ["value", "list"], [row])]
          totalReceived = BigInt(r11Step)
          break
        }
        case "wrapper_nested_items_stream": {
          if (r11Step === 1) {
            const row1 = { value: 41, data: { items: [{ a: 1 }] } }
            eventsValues = [encodeDataValueT(row1)]
            tables = [makeRowsTable("table", ["value", "data"], [row1])]
            totalReceived = 1n
          } else {
            const row1 = { value: 41, data: { items: [{ a: 1 }] } }
            const row2 = { value: 42, data: { items: [{ a: 2 }] } }
            eventsValues = [encodeDataValueT(row1), encodeDataValueT(row2)]
            tables = [makeRowsTable("table", ["value", "data"], [row1, row2])]
            totalReceived = 2n
          }
          break
        }
        case "wrapper_columns_rows_prim_exec": {
          const row = { value: 42, columns: ["c"], rows: ["x"] }
          eventsValues = [encodeDataValueT(row)]
          tables = [makeRowsTable("table", ["value", "columns", "rows"], [row])]
          totalReceived = 1n
          break
        }
        case "tables_prop_named_exec": {
          const ev = { tables: [{ columns: ["c"], rows: [[1]] }], value: 42 }
          eventsValues = [encodeDataValueT(ev)]
          tables = [makeRowsTable("tables", ["columns", "rows"], [{ columns: ["c"], rows: [[1]] }])]
          totalReceived = 1n
          break
        }
        case "non_record_array_and_primitive": {
          if (r11Step === 1) {
            const arr = [{ a: 1 }, { a: 2 }]
            eventsValues = [encodeDataValueT(arr)]
            tables = [makeRowsTable("table", ["a"], arr)]
            totalReceived = 1n
          } else {
            const arr1 = [{ a: 1 }, { a: 2 }]
            const arr2 = [99]
            eventsValues = [encodeDataValueT(arr1), encodeDataValueT(arr2)]
            tables = [makeRowsTable("table", ["a", "value"], [{ a: 1 }, { a: 2 }, { value: 99 }])]
            totalReceived = 2n
          }
          break
        }
      }

      const env = finishDtdf(
        new DataFeedEnvelopeT(
          DataFeedKind.WebhookPollResponse,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          new WebhookPollResponseT(eventsValues, tables, totalReceived),
        ),
      )
      return new Response(env.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    const baseWh = (id: string, overrides: Partial<DataSourceDef> = {}): DataSourceDef => ({
      id,
      name: `WH-${id}`,
      type: "webhook",
      connectorType: "webhook",
      endpoint: `/api/webhooks/11111111-1111-4111-8111-111111111111/${id}`,
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      ...overrides,
    })

    const waitUntil = async (cond: () => boolean, msg: string) => {
      const deadline = Date.now() + 2000
      while (!cond() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10))
      }
      assert.ok(cond(), msg)
    }

    try {
      // 1. Wrapper key "data" with primitive array in 1-table append stream
      r11Step = 0
      r11Mode = "wrapper_data_stream"
      const emDataStream: ResolvedTable[][] = []
      const subDataStream = createStreamSubscription(
        baseWh("r11_data_stream", {
          tables: [{ id: "t_main", name: "main" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        (tbls) => emDataStream.push(tbls),
      )
      try {
        await waitUntil(() => r11Step >= 2 && emDataStream.length >= 2, "wrapper_data_stream expected >= 2 emissions")
      } finally {
        subDataStream.close()
      }
      assert.deepEqual(emDataStream[0]?.find((t) => t.id === "t_main")?.rows, [
        { value: 41, data: ["a"] },
      ])
      assert.deepEqual(emDataStream[1]?.find((t) => t.id === "t_main")?.rows, [
        { value: 41, data: ["a"] },
        { value: 42, data: ["b"] },
      ])

      // 1b. All six wrapper keys in multi-table executeDataSource
      for (const key of ["data", "rows", "list", "items", "records", "result"]) {
        r11Step = 0
        r11Mode = "wrapper_all_keys_exec"
        r11WrapperKey = key
        const execWrapper = await executeDataSource(
          baseWh(`r11_wrapper_${key}_exec`, {
            tables: [
              { id: "t_main", name: "main" },
              { id: "t_other", name: "other" },
            ],
          }),
        )
        assert.deepEqual(execWrapper.tables.find((t) => t.id === "t_main")?.rows, [
          { value: 42, [key]: ["x"] },
        ])
        assert.deepEqual(execWrapper.tables.find((t) => t.id === "t_other")?.rows, [
          { value: 42, [key]: ["x"] },
        ])
      }

      // 2. Empty array wrapper key "list" in 1-table append stream, multi-table exec, and multi-table replace
      r11Step = 0
      r11Mode = "wrapper_list_empty_stream"
      const emListEmptyAppend: ResolvedTable[][] = []
      const subListEmptyAppend = createStreamSubscription(
        baseWh("r11_list_empty_append", {
          tables: [{ id: "t_main", name: "main" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        (tbls) => emListEmptyAppend.push(tbls),
      )
      try {
        await waitUntil(() => r11Step >= 2 && emListEmptyAppend.length >= 2, "wrapper_list_empty_stream expected >= 2 emissions")
      } finally {
        subListEmptyAppend.close()
      }
      assert.deepEqual(emListEmptyAppend[0]?.find((t) => t.id === "t_main")?.rows, [
        { value: 41, list: [] },
      ])
      assert.deepEqual(emListEmptyAppend[1]?.find((t) => t.id === "t_main")?.rows, [
        { value: 41, list: [] },
        { value: 42, list: [] },
      ])

      r11Step = 0
      r11Mode = "wrapper_list_empty_exec"
      const execListEmpty = await executeDataSource(
        baseWh("r11_list_empty_exec", {
          tables: [
            { id: "t_main", name: "main" },
            { id: "t_other", name: "other" },
          ],
        }),
      )
      assert.deepEqual(execListEmpty.tables.find((t) => t.id === "t_main")?.rows, [
        { value: 41, list: [] },
      ])
      assert.deepEqual(execListEmpty.tables.find((t) => t.id === "t_other")?.rows, [
        { value: 41, list: [] },
      ])

      r11Step = 0
      r11Mode = "wrapper_list_empty_exec"
      const emListEmptyReplace: ResolvedTable[][] = []
      const subListEmptyReplace = createStreamSubscription(
        baseWh("r11_list_empty_replace", {
          tables: [
            { id: "t_main", name: "main" },
            { id: "t_other", name: "other" },
          ],
          config: { streamMode: "replace", pollIntervalMs: 12 },
        }),
        (tbls) => emListEmptyReplace.push(tbls),
      )
      try {
        await waitUntil(() => r11Step >= 2 && emListEmptyReplace.length >= 2, "wrapper_list_empty_replace expected >= 2 emissions")
      } finally {
        subListEmptyReplace.close()
      }
      assert.deepEqual(emListEmptyReplace[0]?.find((t) => t.id === "t_main")?.rows, [
        { value: 41, list: [] },
      ])
      assert.deepEqual(emListEmptyReplace[0]?.find((t) => t.id === "t_other")?.rows, [
        { value: 41, list: [] },
      ])
      assert.deepEqual(emListEmptyReplace[1]?.find((t) => t.id === "t_main")?.rows, [
        { value: 42, list: [] },
      ])
      assert.deepEqual(emListEmptyReplace[1]?.find((t) => t.id === "t_other")?.rows, [
        { value: 42, list: [] },
      ])

      // 3. Nested data.items object in 1-table append stream and jsonPath extraction verification
      r11Step = 0
      r11Mode = "wrapper_nested_items_stream"
      const emNestedItems: ResolvedTable[][] = []
      const subNestedItems = createStreamSubscription(
        baseWh("r11_nested_items_stream", {
          tables: [{ id: "t_main", name: "main" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        (tbls) => emNestedItems.push(tbls),
      )
      try {
        await waitUntil(() => r11Step >= 2 && emNestedItems.length >= 2, "wrapper_nested_items_stream expected >= 2 emissions")
      } finally {
        subNestedItems.close()
      }
      assert.deepEqual(emNestedItems[0]?.find((t) => t.id === "t_main")?.rows, [
        { value: 41, data: { items: [{ a: 1 }] } },
      ])
      assert.deepEqual(emNestedItems[1]?.find((t) => t.id === "t_main")?.rows, [
        { value: 41, data: { items: [{ a: 1 }] } },
        { value: 42, data: { items: [{ a: 2 }] } },
      ])

      r11Step = 1
      r11Mode = "wrapper_nested_items_stream"
      const execNestedItemsJp = await executeDataSource(
        baseWh("r11_nested_items_jp", {
          parseMode: "jsonPath",
          tables: [{ id: "t_items", name: "items", jsonPath: "$.data.items[*]" }],
        }),
      )
      assert.deepEqual(execNestedItemsJp.tables.find((t) => t.id === "t_items")?.rows, [
        { a: 1 },
        { a: 2 },
      ])

      // 4. columns + primitive rows object in multi-table executeDataSource
      r11Step = 0
      r11Mode = "wrapper_columns_rows_prim_exec"
      const execColsRowsPrim = await executeDataSource(
        baseWh("r11_cols_rows_prim_exec", {
          tables: [
            { id: "t_main", name: "main" },
            { id: "t_other", name: "other" },
          ],
        }),
      )
      assert.deepEqual(execColsRowsPrim.tables.find((t) => t.id === "t_main")?.rows, [
        { value: 42, columns: ["c"], rows: ["x"] },
      ])
      assert.deepEqual(execColsRowsPrim.tables.find((t) => t.id === "t_other")?.rows, [
        { value: 42, columns: ["c"], rows: ["x"] },
      ])

      // 5. Event with property named "tables" shaped like ParsedTable must route as named table rather than DataParseResponse envelope
      r11Step = 0
      r11Mode = "tables_prop_named_exec"
      const execTablesProp = await executeDataSource(
        baseWh("r11_tables_prop_exec", {
          tables: [
            { id: "t1", name: "tables" },
            { id: "t2", name: "other" },
          ],
        }),
      )
      assert.deepEqual(execTablesProp.tables.find((t) => t.id === "t1")?.rows, [
        { columns: ["c"], rows: [[1]] },
      ])
      assert.deepEqual(execTablesProp.tables.find((t) => t.id === "t2")?.rows, [])

      // 6. Non-record array and primitive events continue working unchanged
      r11Step = 0
      r11Mode = "non_record_array_and_primitive"
      const emNonRec: ResolvedTable[][] = []
      const subNonRec = createStreamSubscription(
        baseWh("r11_non_rec_stream", {
          tables: [{ id: "t_main", name: "main" }],
          config: { streamMode: "append", pollIntervalMs: 12 },
        }),
        (tbls) => emNonRec.push(tbls),
      )
      try {
        await waitUntil(() => r11Step >= 2 && emNonRec.length >= 2, "non_record_array_and_primitive expected >= 2 emissions")
      } finally {
        subNonRec.close()
      }
      assert.deepEqual(emNonRec[1]?.find((t) => t.id === "t_main")?.rows, [
        { a: 1 },
        { a: 2 },
        { index: 1, value: 99 },
      ])
    } finally {
      globalThis.fetch = prevFetchR11
    }
  })

  it("covers r12 single-table webhook extraFields and tableExtraFields extraction in parseMode auto while preserving sibling filtering", async () => {
    type R12Mode =
      | "unkeyed_nested_single"
      | "unkeyed_nested_stream_append"
      | "unkeyed_nested_stream_replace"
      | "named_cpu_meta"
      | "named_disk_only"
      | "named_cpu_disk_append"
      | "named_disk_then_cpu_append"
      | "named_cpu_then_disk_replace"
      | "auto_discover_with_extra"

    const prevFetchR12 = globalThis.fetch
    let r12Step = 0
    let r12Mode: R12Mode = "unkeyed_nested_single"

    const makeRowsTable = (
      name: string,
      cols: string[],
      rows: Array<Record<string, unknown>>,
    ): DataParsedTableT =>
      new DataParsedTableT(
        [name],
        name,
        cols,
        rows.map((row) => new DataRowT(cols.map((col) => encodeDataValueT(row[col])))),
        name,
      )

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input) !== "/api/data-webhook/poll") {
        return new Response("unexpected", { status: 500 })
      }
      r12Step += 1
      let eventsValues: DataValueT[] = []
      let tables: DataParsedTableT[] = []
      let totalReceived = 0n

      switch (r12Mode) {
        case "unkeyed_nested_single": {
          const row = { value: 42, data: { items: [{ a: 2 }] } }
          eventsValues = [encodeDataValueT(row)]
          tables = [makeRowsTable("table", ["value", "data"], [row])]
          totalReceived = 1n
          break
        }
        case "unkeyed_nested_stream_append": {
          if (r12Step === 1) {
            const row1 = { value: 41, data: { items: [{ a: 1 }] } }
            eventsValues = [encodeDataValueT(row1)]
            tables = [makeRowsTable("table", ["value", "data"], [row1])]
            totalReceived = 1n
          } else {
            const row1 = { value: 41, data: { items: [{ a: 1 }] } }
            const row2 = { value: 42, data: { items: [{ a: 2 }] } }
            eventsValues = [encodeDataValueT(row1), encodeDataValueT(row2)]
            tables = [makeRowsTable("table", ["value", "data"], [row1, row2])]
            totalReceived = 2n
          }
          break
        }
        case "unkeyed_nested_stream_replace": {
          const row =
            r12Step === 1
              ? { value: 41, data: { items: [{ a: 1 }] } }
              : { value: 42, data: { items: [{ a: 2 }] } }
          eventsValues = [encodeDataValueT(row)]
          tables = [makeRowsTable("table", ["value", "data"], [row])]
          totalReceived = BigInt(r12Step)
          break
        }
        case "named_cpu_meta": {
          const ev = { cpu: [{ v: 1 }], meta: { host: "node-1" } }
          eventsValues = [encodeDataValueT(ev)]
          tables = [makeRowsTable("cpu", ["v"], [{ v: 1 }])]
          totalReceived = 1n
          break
        }
        case "named_disk_only": {
          const ev = { disk: [{ d: 9 }] }
          eventsValues = [encodeDataValueT(ev)]
          tables = [makeRowsTable("disk", ["d"], [{ d: 9 }])]
          totalReceived = 1n
          break
        }
        case "named_cpu_disk_append": {
          const ev1 = { cpu: [{ v: 1 }], meta: { host: "node-1" } }
          const ev2 = { disk: [{ d: 9 }] }
          const ev3 = { cpu: [{ v: 2 }], meta: { host: "node-2" } }
          if (r12Step === 1) {
            eventsValues = [encodeDataValueT(ev1)]
            tables = [makeRowsTable("cpu", ["v"], [{ v: 1 }])]
            totalReceived = 1n
          } else if (r12Step === 2) {
            eventsValues = [encodeDataValueT(ev1), encodeDataValueT(ev2)]
            tables = [makeRowsTable("cpu", ["v"], [{ v: 1 }]), makeRowsTable("disk", ["d"], [{ d: 9 }])]
            totalReceived = 2n
          } else {
            eventsValues = [encodeDataValueT(ev1), encodeDataValueT(ev2), encodeDataValueT(ev3)]
            tables = [
              makeRowsTable("cpu", ["v"], [{ v: 1 }, { v: 2 }]),
              makeRowsTable("disk", ["d"], [{ d: 9 }]),
            ]
            totalReceived = 3n
          }
          break
        }
        case "named_disk_then_cpu_append": {
          const ev1 = { disk: [{ d: 9 }] }
          const ev2 = { cpu: [{ v: 1 }], meta: { host: "node-1" } }
          if (r12Step === 1) {
            eventsValues = [encodeDataValueT(ev1)]
            tables = [makeRowsTable("disk", ["d"], [{ d: 9 }])]
            totalReceived = 1n
          } else {
            eventsValues = [encodeDataValueT(ev1), encodeDataValueT(ev2)]
            tables = [makeRowsTable("disk", ["d"], [{ d: 9 }]), makeRowsTable("cpu", ["v"], [{ v: 1 }])]
            totalReceived = 2n
          }
          break
        }
        case "named_cpu_then_disk_replace": {
          if (r12Step === 1) {
            const ev = { cpu: [{ v: 1 }], meta: { host: "node-1" } }
            eventsValues = [encodeDataValueT(ev)]
            tables = [makeRowsTable("cpu", ["v"], [{ v: 1 }])]
            totalReceived = 1n
          } else {
            const ev = { disk: [{ d: 9 }] }
            eventsValues = [encodeDataValueT(ev)]
            tables = [makeRowsTable("disk", ["d"], [{ d: 9 }])]
            totalReceived = 2n
          }
          break
        }
        case "auto_discover_with_extra": {
          if (r12Step === 1) {
            eventsValues = [encodeDataValueT({ cpu: [{ v: 1 }] })]
            tables = [makeRowsTable("cpu", ["v"], [{ v: 1 }])]
            totalReceived = 1n
          } else {
            eventsValues = [encodeDataValueT({ cpu: [{ v: 1 }] }), encodeDataValueT({ disk: [{ d: 9 }] })]
            tables = [makeRowsTable("cpu", ["v"], [{ v: 1 }]), makeRowsTable("disk", ["d"], [{ d: 9 }])]
            totalReceived = 2n
          }
          break
        }
      }

      const env = finishDtdf(
        new DataFeedEnvelopeT(
          DataFeedKind.WebhookPollResponse,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          new WebhookPollResponseT(eventsValues, tables, totalReceived),
        ),
      )
      return new Response(env.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    const baseWh = (id: string, overrides: Partial<DataSourceDef> = {}): DataSourceDef => ({
      id,
      name: `WH-${id}`,
      type: "webhook",
      connectorType: "webhook",
      endpoint: `/api/webhooks/11111111-1111-4111-8111-111111111111/${id}`,
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      ...overrides,
    })

    const waitUntil = async (cond: () => boolean, msg: string) => {
      const deadline = Date.now() + 2000
      while (!cond() && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10))
      }
      assert.ok(cond(), msg)
    }

    const extraFirstA = [{ name: "firstA", jsonPath: "$.data.items[0].a", type: "number" }]

    try {
      // 1. Single-table executeDataSource with parseMode auto and config.extraFields matches jsonPath "$" and 2-table exec
      r12Step = 0
      r12Mode = "unkeyed_nested_single"
      const execAuto1Table = await executeDataSource(
        baseWh("r12_auto_1table", {
          parseMode: "auto",
          tables: [{ id: "t_main", name: "main" }],
          config: { extraFields: extraFirstA },
        }),
      )
      const execJpDollar = await executeDataSource(
        baseWh("r12_jp_dollar", {
          parseMode: "jsonPath",
          jsonPath: "$",
          tables: [{ id: "t_main", name: "main" }],
          config: { extraFields: extraFirstA },
        }),
      )
      const execAuto2Tables = await executeDataSource(
        baseWh("r12_auto_2tables", {
          parseMode: "auto",
          tables: [
            { id: "t_main", name: "main" },
            { id: "t_other", name: "other" },
          ],
          config: { extraFields: extraFirstA },
        }),
      )
      const expectedSingleRow = [{ value: 42, data: { items: [{ a: 2 }] }, firstA: 2 }]
      assert.deepEqual(execAuto1Table.tables.find((t) => t.id === "t_main")?.rows, expectedSingleRow)
      assert.deepEqual(execJpDollar.tables.find((t) => t.id === "t_main")?.rows, expectedSingleRow)
      assert.deepEqual(execAuto2Tables.tables.find((t) => t.id === "t_main")?.rows, expectedSingleRow)

      // 2a. Single-table append stream with parseMode auto and config.extraFields emits firstA: 1 then firstA: 2
      r12Step = 0
      r12Mode = "unkeyed_nested_stream_append"
      const emAppendExtra: ResolvedTable[][] = []
      const subAppendExtra = createStreamSubscription(
        baseWh("r12_append_extra", {
          parseMode: "auto",
          tables: [{ id: "t_main", name: "main" }],
          config: { streamMode: "append", pollIntervalMs: 12, extraFields: extraFirstA },
        }),
        (tbls) => emAppendExtra.push(tbls),
      )
      try {
        await waitUntil(() => r12Step >= 2 && emAppendExtra.length >= 2, "unkeyed_nested_stream_append expected >= 2 emissions")
      } finally {
        subAppendExtra.close()
      }
      assert.deepEqual(emAppendExtra[0]?.find((t) => t.id === "t_main")?.rows, [
        { value: 41, data: { items: [{ a: 1 }] }, firstA: 1 },
      ])
      assert.deepEqual(emAppendExtra[1]?.find((t) => t.id === "t_main")?.rows, [
        { value: 41, data: { items: [{ a: 1 }] }, firstA: 1 },
        { value: 42, data: { items: [{ a: 2 }] }, firstA: 2 },
      ])

      // 2b. Single-table replace stream with parseMode auto and config.extraFields emits firstA: 1 then firstA: 2
      r12Step = 0
      r12Mode = "unkeyed_nested_stream_replace"
      const emReplaceExtra: ResolvedTable[][] = []
      const subReplaceExtra = createStreamSubscription(
        baseWh("r12_replace_extra", {
          parseMode: "auto",
          tables: [{ id: "t_main", name: "main" }],
          config: { streamMode: "replace", pollIntervalMs: 12, extraFields: extraFirstA },
        }),
        (tbls) => emReplaceExtra.push(tbls),
      )
      try {
        await waitUntil(() => r12Step >= 2 && emReplaceExtra.length >= 2, "unkeyed_nested_stream_replace expected >= 2 emissions")
      } finally {
        subReplaceExtra.close()
      }
      assert.deepEqual(emReplaceExtra[0]?.find((t) => t.id === "t_main")?.rows, [
        { value: 41, data: { items: [{ a: 1 }] }, firstA: 1 },
      ])
      assert.deepEqual(emReplaceExtra[1]?.find((t) => t.id === "t_main")?.rows, [
        { value: 42, data: { items: [{ a: 2 }] }, firstA: 2 },
      ])

      // 3. Single-table executeDataSource and append stream with config.tableExtraFields.t_main
      r12Step = 0
      r12Mode = "unkeyed_nested_single"
      const execTableExtra = await executeDataSource(
        baseWh("r12_table_extra_exec", {
          parseMode: "auto",
          tables: [{ id: "t_main", name: "main" }],
          config: { tableExtraFields: { t_main: extraFirstA } },
        }),
      )
      assert.deepEqual(execTableExtra.tables.find((t) => t.id === "t_main")?.rows, expectedSingleRow)

      r12Step = 0
      r12Mode = "unkeyed_nested_stream_append"
      const emTableExtraAppend: ResolvedTable[][] = []
      const subTableExtraAppend = createStreamSubscription(
        baseWh("r12_table_extra_append", {
          parseMode: "auto",
          tables: [{ id: "t_main", name: "main" }],
          config: {
            streamMode: "append",
            pollIntervalMs: 12,
            tableExtraFields: { t_main: extraFirstA },
          },
        }),
        (tbls) => emTableExtraAppend.push(tbls),
      )
      try {
        await waitUntil(() => r12Step >= 2 && emTableExtraAppend.length >= 2, "tableExtraFields append expected >= 2 emissions")
      } finally {
        subTableExtraAppend.close()
      }
      assert.deepEqual(emTableExtraAppend[0]?.find((t) => t.id === "t_main")?.rows, [
        { value: 41, data: { items: [{ a: 1 }] }, firstA: 1 },
      ])
      assert.deepEqual(emTableExtraAppend[1]?.find((t) => t.id === "t_main")?.rows, [
        { value: 41, data: { items: [{ a: 1 }] }, firstA: 1 },
        { value: 42, data: { items: [{ a: 2 }] }, firstA: 2 },
      ])

      // 4. Single-table named event with meta.host extraFields and unselected disk filtering
      const hostExtra = [{ name: "host", jsonPath: "$.meta.host", type: "string" }]
      r12Step = 0
      r12Mode = "named_cpu_meta"
      const execNamedCpu = await executeDataSource(
        baseWh("r12_named_cpu", {
          parseMode: "auto",
          tables: [{ id: "t_cpu", name: "cpu" }],
          config: { extraFields: hostExtra },
        }),
      )
      assert.deepEqual(execNamedCpu.tables.find((t) => t.id === "t_cpu")?.rows, [
        { v: 1, host: "node-1" },
      ])

      r12Step = 0
      r12Mode = "named_disk_only"
      const execNamedDisk = await executeDataSource(
        baseWh("r12_named_disk", {
          parseMode: "auto",
          tables: [{ id: "t_cpu", name: "cpu" }],
          config: { extraFields: hostExtra },
        }),
      )
      assert.deepEqual(execNamedDisk.tables.find((t) => t.id === "t_cpu")?.rows, [])

      r12Step = 0
      r12Mode = "named_cpu_disk_append"
      const emNamedAppend: ResolvedTable[][] = []
      const subNamedAppend = createStreamSubscription(
        baseWh("r12_named_append", {
          parseMode: "auto",
          tables: [{ id: "t_cpu", name: "cpu" }],
          config: { streamMode: "append", pollIntervalMs: 12, extraFields: hostExtra },
        }),
        (tbls) => emNamedAppend.push(tbls),
      )
      try {
        await waitUntil(() => r12Step >= 3 && emNamedAppend.length >= 2, "named_cpu_disk_append expected >= 2 emissions")
      } finally {
        subNamedAppend.close()
      }
      assert.equal(emNamedAppend.length, 2)
      assert.deepEqual(emNamedAppend[0]?.find((t) => t.id === "t_cpu")?.rows, [
        { v: 1, host: "node-1" },
      ])
      assert.deepEqual(emNamedAppend[1]?.find((t) => t.id === "t_cpu")?.rows, [
        { v: 1, host: "node-1" },
        { v: 2, host: "node-2" },
      ])

      r12Step = 0
      r12Mode = "named_disk_then_cpu_append"
      const emDiskFirstAppend: ResolvedTable[][] = []
      const subDiskFirstAppend = createStreamSubscription(
        baseWh("r12_disk_first_append", {
          parseMode: "auto",
          tables: [{ id: "t_cpu", name: "cpu" }],
          config: { streamMode: "append", pollIntervalMs: 12, extraFields: hostExtra },
        }),
        (tbls) => emDiskFirstAppend.push(tbls),
      )
      try {
        await waitUntil(() => r12Step >= 2 && emDiskFirstAppend.length >= 1, "named_disk_then_cpu_append expected >= 1 emission")
      } finally {
        subDiskFirstAppend.close()
      }
      assert.equal(emDiskFirstAppend.length, 1)
      assert.deepEqual(emDiskFirstAppend[0]?.find((t) => t.id === "t_cpu")?.rows, [
        { v: 1, host: "node-1" },
      ])

      r12Step = 0
      r12Mode = "named_cpu_then_disk_replace"
      const emNamedReplace: ResolvedTable[][] = []
      const subNamedReplace = createStreamSubscription(
        baseWh("r12_named_replace", {
          parseMode: "auto",
          tables: [{ id: "t_cpu", name: "cpu" }],
          config: { streamMode: "replace", pollIntervalMs: 12, extraFields: hostExtra },
        }),
        (tbls) => emNamedReplace.push(tbls),
      )
      try {
        await waitUntil(() => r12Step >= 2 && emNamedReplace.length >= 2, "named_cpu_then_disk_replace expected >= 2 emissions")
      } finally {
        subNamedReplace.close()
      }
      assert.deepEqual(emNamedReplace[0]?.find((t) => t.id === "t_cpu")?.rows, [
        { v: 1, host: "node-1" },
      ])
      assert.deepEqual(emNamedReplace[1]?.find((t) => t.id === "t_cpu")?.rows, [])

      // 5. Auto-discover with tables: [] stays isolated even when config.extraFields is set
      r12Step = 0
      r12Mode = "auto_discover_with_extra"
      const emAutoExtra: ResolvedTable[][] = []
      const subAutoExtra = createStreamSubscription(
        baseWh("r12_auto_extra", {
          parseMode: "auto",
          tables: [],
          config: { streamMode: "append", pollIntervalMs: 12, extraFields: hostExtra },
        }),
        (tbls) => emAutoExtra.push(tbls),
      )
      try {
        await waitUntil(() => r12Step >= 2 && emAutoExtra.length >= 2, "auto_discover_with_extra expected >= 2 emissions")
      } finally {
        subAutoExtra.close()
      }
      assert.equal(emAutoExtra.some((em) => em.some((t) => t.id === "default")), false)
      assert.deepEqual(emAutoExtra[1]?.find((t) => t.id === "cpu")?.rows, [{ v: 1 }])
      assert.deepEqual(emAutoExtra[1]?.find((t) => t.id === "disk")?.rows, [{ d: 9 }])
    } finally {
      globalThis.fetch = prevFetchR12
    }
  })

  it("Tier2 regressions: 0-byte CSV executes to 0-row table, extraFields miss avoids phantom row, corrupt FlatBuffers errors", async () => {
    // 1. 0-byte CSV with contentBytes = Uint8Array(0) and persisted contentBase64 = ""
    const prevFetchT2 = globalThis.fetch
    let parseCallCount = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
      if (url === "/api/data-parse") {
        parseCallCount += 1
        const tbl = new DataParsedTableT(["zero_bytes"], "zero_bytes", [], [], "zero_bytes")
        const envBytes = finishDtdf(
          new DataFeedEnvelopeT(
            DataFeedKind.ParseResponse,
            null,
            null,
            null,
            new DataParseResponseMsgT(tbl, [tbl]),
          ),
        )
        return new Response(envBytes.slice().buffer, {
          status: 200,
          headers: { "Content-Type": "application/x-flatbuffers" },
        })
      }
      if (url === "/api/data-proxy") {
        const proxyBytes = encodeDataProxyResponse({
          status: 200,
          headers: { "content-type": "application/x-flatbuffers" },
          bodyBytes: new Uint8Array([16, 0, 0, 0, 68, 84]),
          elapsedMs: 3,
        })
        return new Response(proxyBytes.slice().buffer, {
          status: 200,
          headers: { "Content-Type": "application/x-flatbuffers" },
        })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    }) as typeof fetch

    try {
      const zeroBytesCsvRes = await executeDataSource({
        id: "csv-zero-bytes",
        name: "空字节CSV",
        type: "csv",
        connectorType: "csv",
        endpoint: "",
        refreshSec: 0,
        updatedAt: "",
        sampleJson: JSON.stringify([{ shouldNotBeUsed: 1 }]),
        tables: [],
        config: {
          filename: "zero_bytes.csv",
          format: "csv",
          contentBytes: new Uint8Array(0),
          contentBase64: "",
        },
      })
      assert.equal(zeroBytesCsvRes.error, undefined)
      assert.equal(parseCallCount, 1)
      assert.equal(zeroBytesCsvRes.tables.length, 1)
      assert.deepEqual(zeroBytesCsvRes.tables[0]?.rows, [])

      const zeroBase64CsvRes = await executeDataSource({
        id: "csv-zero-b64",
        name: "空字节CSV持久化",
        type: "csv",
        connectorType: "csv",
        endpoint: "",
        refreshSec: 0,
        updatedAt: "",
        sampleJson: JSON.stringify([{ shouldNotBeUsed: 1 }]),
        tables: [],
        config: {
          filename: "zero_bytes.csv",
          format: "csv",
          contentBase64: "",
        },
      })
      assert.equal(zeroBase64CsvRes.error, undefined)
      assert.equal(parseCallCount, 2)
      assert.deepEqual(zeroBase64CsvRes.tables[0]?.rows, [])

      // 2. extraFields with empty name or unmatched jsonPath must NOT synthesize phantom [{}] row
      const unnamedExtraTables = parsePayloadToTables(
        { items: [] },
        {
          id: "ds-extra-empty",
          name: "EmptyExtra",
          parseMode: "jsonPath",
          tables: [{ id: "t1", name: "T1", jsonPath: "$" }],
          config: {
            extraFields: [{ name: "", type: "string", jsonPath: "$.nonexistent[999]" }],
          },
        },
      )
      assert.deepEqual(unnamedExtraTables[0]?.rows, [])

      const missedExtraTables = parsePayloadToTables(
        { items: [] },
        {
          id: "ds-extra-miss",
          name: "MissedExtra",
          parseMode: "jsonPath",
          tables: [{ id: "t1", name: "T1", jsonPath: "$" }],
          config: {
            extraFields: [{ name: "missing", type: "string", jsonPath: "$.nonexistent[999]" }],
          },
        },
      )
      assert.deepEqual(missedExtraTables[0]?.rows, [])

      // 3. Corrupt FlatBuffers HTTP 200 payload throws parse error without silent success
      const badFbRes = await executeDataSource({
        id: "api-bad-fb",
        name: "BadFB",
        type: "api",
        connectorType: "api",
        endpoint: "http://127.0.0.1:9999/api/mock/bad-flatbuffer",
        method: "GET",
        refreshSec: 0,
        sampleJson: "",
        updatedAt: "",
      })
      assert.match(badFbRes.error ?? "", /FlatBuffers|解析失败|无效/)

      // 4. WebSocket Ws protocol rejects http:// scheme with ws-invalid-url
      const badWsScheme = validateWebSocketConfig({
        endpoint: "http://invalid-scheme",
        config: { protocol: "Ws" },
      })
      assert.equal(badWsScheme.ok, false)
      assert.equal(badWsScheme.code, "ws-invalid-url")
      assert.equal(
        validateWebSocketConfig({
          endpoint: "http://localhost:3000",
          config: { protocol: "Socket.io" },
        }).ok,
        true,
      )

      // 5. Reject empty/whitespace WS hosts while allowing valid host & template URLs
      for (const invalidWsUrl of ["ws://", "wss://", "ws://bad host/path", "ws:///path", "//bad"]) {
        const res = validateWebSocketConfig({
          endpoint: invalidWsUrl,
          config: { protocol: "Ws" },
        })
        assert.equal(res.ok, false, `Expected Ws reject for ${invalidWsUrl}`)
        assert.equal(res.code, "ws-invalid-url")
      }
      assert.equal(
        validateWebSocketConfig({
          endpoint: "ws://bad host/path",
          config: { protocol: "Socket.io" },
        }).ok,
        false,
      )
      assert.equal(
        validateWebSocketConfig({
          endpoint: "/ws/stream",
          config: { protocol: "Ws" },
        }).ok,
        true,
      )
      assert.equal(
        validateWebSocketConfig({
          endpoint: "ws://127.0.0.1:8123/stream?token={{tok}}",
          config: { protocol: "Ws" },
        }).ok,
        true,
      )

      // 6. extraFields whitespace-only name must NOT leak blank columns into non-empty rows
      const wsExtraNonEmpty = parsePayloadToTables(
        [{ x: 1 }],
        {
          id: "ds-extra-ws",
          name: "WsExtra",
          parseMode: "jsonPath",
          tables: [{ id: "t1", name: "T1", jsonPath: "$" }],
          config: {
            extraFields: [{ name: "   ", type: "string", jsonPath: "$.x" }],
          },
        },
      )
      assert.deepEqual(wsExtraNonEmpty[0]?.columns, ["x"])
      assert.deepEqual(wsExtraNonEmpty[0]?.rows, [{ x: 1 }])

      // 7. Corrupt DTDF-magic FlatBuffers payloads throw on BOTH proxy and direct paths
      const corruptDtdfVectors: Uint8Array[] = [
        new Uint8Array([0, 0, 0, 0, 0x44, 0x54, 0x44, 0x46]),
        new Uint8Array([0x7f, 0x7f, 0x7f, 0x7f, 0x44, 0x54, 0x44, 0x46, 0xff, 0xff, 0xff, 0xff]),
        new Uint8Array([8, 0, 0, 0, 0x44, 0x54, 0x44, 0x46, 0, 0, 0, 0, 0, 0, 0, 0]),
      ]
      for (const corruptBytes of corruptDtdfVectors) {
        // Proxy path (remote URL)
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
          if (url === "/api/data-proxy") {
            const proxyBytes = encodeDataProxyResponse({
              status: 200,
              headers: { "content-type": "application/x-flatbuffers" },
              bodyBytes: corruptBytes,
              elapsedMs: 2,
            })
            return new Response(proxyBytes.slice().buffer, {
              status: 200,
              headers: { "Content-Type": "application/x-flatbuffers" },
            })
          }
          throw new Error(`Unexpected fetch URL on proxy path: ${url}`)
        }) as typeof fetch
        await assert.rejects(
          () => executeHttpTransport({ url: "https://remote.example/fb", method: "GET" }),
          (err: unknown) => {
            assert.ok(err instanceof Error)
            assert.equal(err.message, DTDF_CORRUPT_PARSE_ERROR)
            return true
          },
        )

        // Direct fallback path (/api/data-proxy returns 503 -> direct fetch to 127.0.0.1)
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
          if (url === "/api/data-proxy") {
            return new Response("proxy unavailable", { status: 503 })
          }
          if (url === "http://127.0.0.1:9999/fb") {
            return new Response(corruptBytes.slice().buffer, {
              status: 200,
              headers: { "Content-Type": "application/x-flatbuffers" },
            })
          }
          throw new Error(`Unexpected fetch URL on direct path: ${url}`)
        }) as typeof fetch
        await assert.rejects(
          () => executeHttpTransport({ url: "http://127.0.0.1:9999/fb", method: "GET" }),
          (err: unknown) => {
            assert.ok(err instanceof Error)
            assert.equal(err.message, DTDF_CORRUPT_PARSE_ERROR)
            return true
          },
        )
      }

      // Proxy 502 DTPC rejection from /api/data-proxy is NOT masked by direct fallback
      let directCalledOnProxy502 = false
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        if (url === "/api/data-proxy") {
          const b = new Builder(128)
          const errOff = b.createString("上游 DTDF 响应无效: invalid root")
          ProjectCatalogEnvelope.startProjectCatalogEnvelope(b)
          ProjectCatalogEnvelope.addKind(b, CatalogMessageKind.Error)
          ProjectCatalogEnvelope.addErrorMessage(b, errOff)
          const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(b)
          ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(b, root)
          return new Response(b.asUint8Array().slice().buffer, {
            status: 502,
            headers: { "Content-Type": DTPC_CONTENT_TYPE },
          })
        }
        directCalledOnProxy502 = true
        return new Response("{}", { status: 200 })
      }) as typeof fetch
      await assert.rejects(
        () => executeHttpTransport({ url: "http://127.0.0.1:9999/fb", method: "GET" }),
        /上游 DTDF 响应无效/,
      )
      assert.equal(directCalledOnProxy502, false)

      // 8. Offline parseCsvTextLocal fallback preserves header-only CSV columns
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
        if (url === "/api/data-parse") {
          return new Response("parse offline", { status: 503 })
        }
        throw new Error(`Unexpected fetch URL: ${url}`)
      }) as typeof fetch

      const headerOnlyBytesCsv = await executeDataSource({
        id: "csv-header-only-bytes",
        name: "HeaderOnlyCSV",
        type: "csv",
        connectorType: "csv",
        endpoint: "",
        refreshSec: 0,
        sampleJson: "",
        updatedAt: "",
        tables: [],
        config: {
          filename: "headers.csv",
          format: "csv",
          contentBytes: new TextEncoder().encode("colA,colB\n"),
        },
      })
      assert.equal(headerOnlyBytesCsv.error, undefined)
      assert.deepEqual(headerOnlyBytesCsv.tables[0]?.columns, ["colA", "colB"])
      assert.deepEqual(headerOnlyBytesCsv.tables[0]?.rows, [])

      const headerOnlyTextCsv = await executeDataSource({
        id: "csv-header-only-text",
        name: "HeaderOnlyTextCSV",
        type: "csv",
        connectorType: "csv",
        endpoint: "",
        refreshSec: 0,
        sampleJson: "",
        updatedAt: "",
        tables: [],
        config: {
          filename: "headers.csv",
          format: "csv",
          contentText: "colA,colB\n",
        },
      })
      assert.equal(headerOnlyTextCsv.error, undefined)
      assert.deepEqual(headerOnlyTextCsv.tables[0]?.columns, ["colA", "colB"])
      assert.deepEqual(headerOnlyTextCsv.tables[0]?.rows, [])

      // 9. Tail-truncated & deep-corrupted DTDF ProxyResponse buffers reject with DTDF_CORRUPT_PARSE_ERROR in executeHttpTransport
      const truncTargets: Uint8Array[] = []
      const baseText = encodeDataProxyResponse({
        status: 200,
        headers: { "content-type": "text/plain" },
        bodyText: '{"ok":true}',
        elapsedMs: 1,
      })
      const baseBytes = encodeDataProxyResponse({
        status: 200,
        headers: { "content-type": "application/x-flatbuffers" },
        bodyBytes: new Uint8Array(64).fill(0x41),
        elapsedMs: 2,
      })
      const baseJson = encodeDataProxyResponse({
        status: 200,
        headers: { "content-type": "application/json" },
        bodyJson: [{ k: 1, nested: ["a", "b", "c"] }],
        elapsedMs: 3,
      })
      for (const sample of [baseText, baseBytes, baseJson]) {
        for (const ratio of [0.5, 0.7, 0.85]) {
          truncTargets.push(sample.slice(0, Math.floor(sample.byteLength * ratio)))
        }
      }
      // Out-of-bounds nested DataValue.listVal[0]
      {
        const oobNested = baseJson.slice()
        const bbNested = new ByteBuffer(oobNested)
        const bv = DataFeedEnvelope.getRootAsDataFeedEnvelope(bbNested).proxyResponse()!.bodyValue()!
        const listOff = bbNested.__offset(bv.bb_pos, 16)
        const vecStart = bbNested.__vector(bv.bb_pos + listOff)
        bbNested.writeInt32(vecStart, 0x100000)
        truncTargets.push(oobNested)
      }
      for (const badPayload of truncTargets) {
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
          if (url === "/api/data-proxy") {
            return new Response(badPayload.slice().buffer, {
              status: 200,
              headers: { "Content-Type": "application/x-flatbuffers" },
            })
          }
          throw new Error(`Unexpected fetch URL: ${url}`)
        }) as typeof fetch
        await assert.rejects(
          () => executeHttpTransport({ url: "https://remote.example/fb-trunc", method: "GET" }),
          (err: unknown) => {
            assert.ok(err instanceof Error)
            assert.equal(err.message, DTDF_CORRUPT_PARSE_ERROR)
            return true
          },
        )
      }

      // 10. Unmocked executeHttpTransport roundtrips valid 32-level nested Map while rejecting depth-30 shared DAG & overflowing envelope union span
      {
        let deepObj: Record<string, unknown> = { v: 1 }
        for (let i = 0; i < 31; i += 1) deepObj = { k: deepObj }
        const deepBuf = encodeDataProxyResponse({
          status: 200,
          headers: { "content-type": "application/json" },
          bodyJson: deepObj,
          elapsedMs: 1,
        })
        globalThis.fetch = (async () =>
          new Response(deepBuf.slice().buffer, {
            status: 200,
            headers: { "Content-Type": "application/x-flatbuffers" },
          })) as typeof fetch
        const deepRes = await executeHttpTransport({ url: "https://remote.example/deep-map", method: "GET" })
        let cur = deepRes.data as Record<string, unknown>
        for (let i = 0; i < 31; i += 1) cur = cur.k as Record<string, unknown>
        assert.equal(cur.v, 1)

        const dagBuilder = new Builder(2048)
        DataValue.startDataValue(dagBuilder)
        DataValue.addKind(dagBuilder, DataValueKind.Int)
        DataValue.addIntVal(dagBuilder, 1n)
        let dagNode = DataValue.endDataValue(dagBuilder)
        for (let i = 0; i < 30; i += 1) {
          const vec = DataValue.createListValVector(dagBuilder, [dagNode, dagNode])
          DataValue.startDataValue(dagBuilder)
          DataValue.addKind(dagBuilder, DataValueKind.List)
          DataValue.addListVal(dagBuilder, vec)
          dagNode = DataValue.endDataValue(dagBuilder)
        }
        DataProxyResponseMsg.startDataProxyResponseMsg(dagBuilder)
        DataProxyResponseMsg.addStatus(dagBuilder, 200)
        DataProxyResponseMsg.addBodyValue(dagBuilder, dagNode)
        const dagMsg = DataProxyResponseMsg.endDataProxyResponseMsg(dagBuilder)
        DataFeedEnvelope.startDataFeedEnvelope(dagBuilder)
        DataFeedEnvelope.addKind(dagBuilder, DataFeedKind.ProxyResponse)
        DataFeedEnvelope.addProxyResponse(dagBuilder, dagMsg)
        DataFeedEnvelope.finishDataFeedEnvelopeBuffer(dagBuilder, DataFeedEnvelope.endDataFeedEnvelope(dagBuilder))
        const dagBuf = dagBuilder.asUint8Array()

        const overflowBuf = new Uint8Array(64)
        const dv = new DataView(overflowBuf.buffer)
        dv.setUint32(0, 24, true)
        overflowBuf.set([0x44, 0x54, 0x44, 0x46], 4)
        dv.setUint16(14, 10, true)
        dv.setUint16(16, 6, true)
        dv.setUint16(18, 4, true)
        dv.setUint16(22, 5, true)
        dv.setInt32(24, 10, true)
        overflowBuf[28] = DataFeedKind.ProxyResponse
        dv.setInt32(29, 40 - 29, true)
        dv.setUint16(34, 4, true)
        dv.setUint16(36, 4, true)
        dv.setInt32(40, 6, true)

        for (const badBuf of [dagBuf, overflowBuf]) {
          globalThis.fetch = (async () =>
            new Response(badBuf.slice().buffer, {
              status: 200,
              headers: { "Content-Type": "application/x-flatbuffers" },
            })) as typeof fetch
          await assert.rejects(
            () => executeHttpTransport({ url: "https://remote.example/bad-dag-or-span", method: "GET" }),
            (err: unknown) => err instanceof Error && err.message === DTDF_CORRUPT_PARSE_ERROR,
          )
        }
      }
    } finally {
      globalThis.fetch = prevFetchT2
    }
  })

  it("m4t5 regressions: incomplete OR groups, passive WS/stream refresh suppression, SQL renamed table+schemas, and JSONPath empty-string numeric filters", async () => {
    // 1. GAP-03: validateDataConditionDef rejects valid Group 1 + empty/blank-field secondary OR groups
    const validGroup1 = {
      id: "g1",
      rules: [{ id: "r1", sourceId: "ds1", selector: "first" as const, field: "score", operator: "eq" as const, value: "100" }],
    }
    assert.deepEqual(
      validateDataConditionDef({
        name: "MultiGroup",
        field: "score",
        groups: [validGroup1, { id: "g2", rules: [] }],
      }),
      { ok: false, error: "请先添加条件" },
    )
    assert.deepEqual(
      validateDataConditionDef({
        name: "MultiGroupBlank",
        field: "score",
        groups: [
          validGroup1,
          {
            id: "g2",
            rules: [{ id: "r2", sourceId: "ds1", selector: "first", field: "   ", operator: "eq", value: "1" }],
          },
        ],
      }),
      { ok: false, error: "请先添加条件" },
    )
    assert.deepEqual(
      validateDataConditionDef({
        name: "MultiGroupValid",
        field: "score",
        groups: [
          validGroup1,
          {
            id: "g2",
            rules: [{ id: "r2", sourceId: "ds1", selector: "first", field: "level", operator: "eq", value: "critical" }],
          },
        ],
      }),
      { ok: true },
    )

    // 2. GAP-06: DataRefreshManager skips setInterval & executeDataSource for passive streams (wsMode: "push", postmessage, passive webhook)
    const prevWs = globalThis.WebSocket
    let wsCreatedCount = 0
    let wsClosedCount = 0
    class StubWebSocket {
      binaryType = "arraybuffer"
      onopen: (() => void) | null = null
      onmessage: ((ev: { data: unknown }) => void) | null = null
      onerror: (() => void) | null = null
      onclose: ((ev?: { code?: number }) => void) | null = null
      constructor(_url: string) {
        wsCreatedCount += 1
      }
      send() {}
      close() {
        wsClosedCount += 1
      }
    }
    globalThis.WebSocket = StubWebSocket as unknown as typeof WebSocket
    try {
      const emitted: Array<{ sourceId: string; error?: string }> = []
      const pushWsSource: DataSourceDef = {
        id: "ws-push-1",
        name: "PushWS",
        type: "websocket",
        connectorType: "websocket",
        endpoint: "ws://127.0.0.1:9999/ws/json-push",
        refreshSec: 1,
        refreshPolicy: { enabled: true, mode: "preset", presetId: "1s", intervalSec: 1 },
        sampleJson: "[]",
        updatedAt: "",
        config: { protocol: "Ws", wsMode: "push", streamMode: "replace" },
      }
      const pmSource: DataSourceDef = {
        id: "pm-1",
        name: "PM",
        type: "postmessage",
        connectorType: "postmessage",
        endpoint: "",
        refreshSec: 1,
        sampleJson: '[{"v":1}]',
        updatedAt: "",
        config: { linkId: "abc" },
      }
      const passiveWhSource: DataSourceDef = {
        id: "wh-passive",
        name: "WHPassive",
        type: "webhook",
        connectorType: "webhook",
        endpoint: "/api/webhooks/11111111-1111-4111-8111-111111111111/ch1",
        refreshSec: 1,
        sampleJson: "[]",
        updatedAt: "",
        config: { pollIntervalMs: 0 },
      }
      assert.equal(isPassiveStreamSource(pushWsSource), true)
      assert.equal(isPassiveStreamSource(pmSource), true)
      assert.equal(isPassiveStreamSource(passiveWhSource), true)
      assert.equal(
        isPassiveStreamSource({
          ...passiveWhSource,
          config: { pollIntervalMs: 1000 },
        }),
        false,
      )
      assert.equal(
        isPassiveStreamSource({
          ...pushWsSource,
          config: { protocol: "Ws", wsMode: "pull" },
        }),
        false,
      )

      const mgr = new DataRefreshManager(
        (res) => emitted.push({ sourceId: res.sourceId, error: res.error }),
        { playbackOnly: true, isPlayback: true },
      )
      mgr.syncSources([pushWsSource, pmSource, passiveWhSource], {
        autoRefresh: true,
        runInitial: true,
        playbackOnly: true,
        isPlayback: true,
      })
      assert.equal(wsCreatedCount, 1, "Only the persistent stream subscription WebSocket should open")
      assert.equal(await mgr.refreshSource("ws-push-1"), null)
      const manualAll = await mgr.refreshAll()
      assert.equal(manualAll.length, 0)
      assert.equal(wsCreatedCount, 1, "refreshSource/refreshAll must not open duplicate push WebSockets")
      assert.equal(emitted.length, 0, "No spurious timeout or stale sampleJson emissions")
      mgr.dispose()
      assert.equal(wsClosedCount, 1)
    } finally {
      globalThis.WebSocket = prevWs
    }

    // 3. GAP-10: executeDataSource DB sql mode preserves renamed table id, name, and columnSchemas
    const prevQueryFn = dataDbApi.query
    dataDbApi.query = (async () => ({
      tables: [
        {
          tableName: "sql_result",
          columns: ["id", "score"],
          rows: [{ id: 1, score: "99.5" }],
          sheets: [],
        },
      ],
      elapsedMs: 4,
      warnings: [],
    })) as typeof dataDbApi.query
    try {
      const sqlSource: DataSourceDef = {
        id: "db-sql-renamed",
        name: "MySQL_SQL",
        type: "mysql",
        connectorType: "mysql",
        endpoint: "",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
        tables: [
          {
            id: "tbl_custom_sql",
            name: "自定义SQL结果",
            columns: ["id", "score"],
            columnSchemas: [
              { name: "id", originalName: "id", type: "number" },
              { name: "得分", originalName: "score", alias: "得分", type: "number" },
            ],
          },
        ],
        config: {
          host: "127.0.0.1",
          port: 3307,
          username: "digitaltwin",
          password: "pw",
          database: "app",
          mode: "sql",
          sql: "SELECT 1 AS id, '99.5' AS score",
        },
      }
      const sqlRes = await executeDataSource(sqlSource)
      assert.equal(sqlRes.error, undefined)
      assert.equal(sqlRes.tables.length, 1)
      assert.equal(sqlRes.tables[0]?.id, "tbl_custom_sql")
      assert.equal(sqlRes.tables[0]?.name, "自定义SQL结果")
      assert.equal(sqlRes.tables[0]?.rows[0]?.["得分"], 99.5)
      assert.equal(sqlRes.tables[0]?.columnSchemas?.[1]?.alias, "得分")
    } finally {
      dataDbApi.query = prevQueryFn
    }

    // 4. GAP-09: coerceCellByType(null|undefined, type) consistency & JSONPath empty-string numeric filter guard
    assert.equal(coerceCellByType(null, "number"), null)
    assert.equal(coerceCellByType(undefined, "number"), null)
    assert.equal(coerceCellByType("", "number"), null)
    assert.equal(coerceCellByType(null, "boolean"), false)
    assert.deepEqual(coerceCellByType(null, "array"), [])
    assert.equal(coerceCellByType(null, "string"), "")
    assert.equal(coerceCellByType(null, "date"), "")

    const jpInput = { items: [{ val: "" }, { val: "   " }, { val: 5 }, { val: -2 }] }
    assert.deepEqual(evaluateJsonPath(jpInput, "$.items[?(@.val > -1)]"), [{ val: 5 }])
    assert.deepEqual(evaluateJsonPath(jpInput, "$.items[?(@.val < 10)]"), [{ val: 5 }, { val: -2 }])
    assert.deepEqual(evaluateJsonPath(jpInput, "$.items[?(@.val <= 0)]"), [{ val: -2 }])
    assert.deepEqual(evaluateJsonPath(jpInput, "$.items[?(@.val >= 0)]"), [{ val: 5 }])
  })

  it("Tier 5 r3 regressions: partial multi-table stream preserves sibling tables & UI-default webhook avoids double-poll and empty refreshAll wipe", async () => {
    // 1. NEW-GAP-01: createStreamSubscription multi-table replace preserves untouched sibling tables without modal commit
    const prevWindow = (globalThis as { window?: unknown }).window
    const listeners = new Map<string, Set<(ev: Event) => void>>()
    const fakeWin = {
      addEventListener: (type: string, fn: (ev: Event) => void) => {
        const set = listeners.get(type) ?? new Set<(ev: Event) => void>()
        set.add(fn)
        listeners.set(type, set)
      },
      removeEventListener: (type: string, fn: (ev: Event) => void) => {
        listeners.get(type)?.delete(fn)
      },
      dispatchEvent: (ev: Event) => {
        for (const fn of listeners.get(ev.type) ?? []) fn(ev)
        return true
      },
    }
    ;(globalThis as { window?: unknown }).window = fakeWin
    try {
      const emissions: ResolvedTable[][] = []
      const pmMulti: DataSourceDef = {
        id: "pm-multi-t5",
        name: "PMMulti",
        type: "postmessage",
        connectorType: "postmessage",
        endpoint: "",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
        tables: [
          { id: "t_orders", name: "orders", columns: ["order_id"] },
          { id: "t_alerts", name: "alerts", columns: ["alert_msg"] },
        ],
        config: { linkId: "lnk-t5", streamMode: "replace" },
      }
      const sub = createStreamSubscription(pmMulti, (tables) => emissions.push(tables))
      try {
        fakeWin.dispatchEvent(
          new MessageEvent("message", {
            data: {
              linkId: "lnk-t5",
              orders: [{ order_id: "ORD-100" }],
              alerts: [{ alert_msg: "DISK_OK" }],
            },
          }),
        )
        assert.equal(emissions.length, 1)
        assert.deepEqual(emissions[0]?.find((t) => t.id === "t_orders")?.rows, [{ order_id: "ORD-100" }])
        assert.deepEqual(emissions[0]?.find((t) => t.id === "t_alerts")?.rows, [{ alert_msg: "DISK_OK" }])

        // Frame 2 mentions ONLY orders -> alerts MUST retain DISK_OK
        fakeWin.dispatchEvent(
          new MessageEvent("message", {
            data: {
              linkId: "lnk-t5",
              orders: [{ order_id: "ORD-200" }],
            },
          }),
        )
        assert.equal(emissions.length, 2)
        assert.deepEqual(emissions[1]?.find((t) => t.id === "t_orders")?.rows, [{ order_id: "ORD-200" }])
        assert.deepEqual(emissions[1]?.find((t) => t.id === "t_alerts")?.rows, [{ alert_msg: "DISK_OK" }])
      } finally {
        sub.close()
      }

      // mergeStreamLiveTables preserves sibling schemas & filters removed tables
      const merged = mergeStreamLiveTables(
        [
          {
            id: "t_orders",
            name: "orders",
            columns: ["order_id"],
            columnTypes: { order_id: "string" },
            columnSchemas: [{ name: "订单号", originalName: "order_id", alias: "订单号", type: "string" }],
            rows: [{ order_id: "ORD-100" }],
          },
          {
            id: "t_alerts",
            name: "alerts",
            columns: ["alert_msg"],
            columnTypes: { alert_msg: "string" },
            columnSchemas: [{ name: "告警", originalName: "alert_msg", alias: "告警", type: "string" }],
            rows: [{ alert_msg: "DISK_OK" }],
          },
        ],
        [
          {
            id: "t_orders",
            name: "orders",
            columns: ["order_id"],
            columnTypes: { order_id: "string" },
            rows: [{ order_id: "ORD-200" }],
          },
        ],
        [
          { id: "t_orders", name: "orders" },
          { id: "t_alerts", name: "alerts" },
        ],
      )
      assert.equal(merged.length, 2)
      assert.deepEqual(merged[0]?.rows, [{ order_id: "ORD-200" }])
      assert.equal(merged[0]?.columnSchemas?.[0]?.alias, "订单号")
      assert.deepEqual(merged[1]?.rows, [{ alert_msg: "DISK_OK" }])
      assert.equal(merged[1]?.columnSchemas?.[0]?.alias, "告警")
    } finally {
      if (prevWindow === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = prevWindow
    }

    // 2. NEW-GAP-03: UI-default webhook (streamMode: "replace", pollIntervalMs: 1000) does not double-poll or wipe on empty refreshAll (⌘F5)
    const prevFetchWh = globalThis.fetch
    const prevSetInterval = globalThis.setInterval
    const prevClearInterval = globalThis.clearInterval
    let pollCalls = 0
    const registeredIntervals: Array<{ ms: number }> = []
    globalThis.setInterval = ((fn: Parameters<typeof prevSetInterval>[0], ms?: number, ...args: unknown[]) => {
      registeredIntervals.push({ ms: Number(ms ?? 0) })
      return prevSetInterval(fn, ms, ...args)
    }) as typeof setInterval
    globalThis.clearInterval = ((id: ReturnType<typeof setInterval>) => {
      return prevClearInterval(id)
    }) as typeof clearInterval

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input) === "/api/data-webhook/poll") {
        pollCalls += 1
        const events = pollCalls === 1 ? [encodeDataValueT({ orders: [{ id: 1 }] })] : []
        const env = finishDtdf(
          new DataFeedEnvelopeT(
            DataFeedKind.WebhookPollResponse,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            new WebhookPollResponseT(events, [], BigInt(pollCalls === 1 ? 1 : 0)),
          ),
        )
        return new Response(env.slice().buffer, {
          status: 200,
          headers: { "Content-Type": "application/x-flatbuffers" },
        })
      }
      return new Response("unexpected", { status: 500 })
    }) as typeof fetch

    try {
      const uiDefaultWebhook: DataSourceDef = {
        id: "wh-ui-default",
        name: "UIWebhook",
        type: "webhook",
        connectorType: "webhook",
        endpoint: "/api/webhooks/11111111-1111-4111-8111-111111111111/ui_wh",
        refreshSec: 1,
        refreshPolicy: { enabled: true, mode: "preset", presetId: "1s", intervalSec: 1 },
        sampleJson: "[]",
        updatedAt: "",
        tables: [{ id: "t_orders", name: "orders", columns: ["id"] }],
        config: { streamMode: "replace", pollIntervalMs: 1000 },
      }
      const liveCache = new Map<string, ResolvedTable[]>()
      const emissions: DataSourceExecutionResult[] = []
      const mgr = new DataRefreshManager(
        (res) => {
          emissions.push(res)
          liveCache.set(res.sourceId, res.tables)
        },
        { playbackOnly: true, isPlayback: true },
      )
      try {
        mgr.syncSources([uiDefaultWebhook], {
          autoRefresh: true,
          runInitial: true,
          playbackOnly: true,
          isPlayback: true,
        })
        assert.equal(
          registeredIntervals.length,
          1,
          "DataRefreshManager must not schedule a duplicate setInterval alongside createStreamSubscription",
        )
        assert.equal(registeredIntervals[0]?.ms, 1000)

        await new Promise((r) => setTimeout(r, 30))
        assert.equal(pollCalls, 1)
        assert.deepEqual(liveCache.get("wh-ui-default")?.[0]?.rows, [{ id: 1 }])

        // Trigger ⌘F5 / refreshAll when Redis is now empty
        const afterRefresh = await mgr.refreshAll()
        assert.equal(pollCalls, 2)
        assert.deepEqual(
          liveCache.get("wh-ui-default")?.[0]?.rows,
          [{ id: 1 }],
          "Empty refreshAll poll must not wipe previously received Webhook rows",
        )
        assert.deepEqual(afterRefresh[0]?.tables?.[0]?.rows, [{ id: 1 }])
        assert.equal(emissions.length, 1, "Empty Redis poll must not emit a wiping onResult event")
      } finally {
        mgr.dispose()
      }

      // Direct executeDataSource on webhook with existing rows also preserves rows when Redis is empty
      assert.equal(isEmptyWebhookPollPayload({ events: [], tables: [] }), true)
      const directEmpty = await executeDataSource({
        ...uiDefaultWebhook,
        tables: [{ id: "t_orders", name: "orders", columns: ["id"], rows: [{ id: 1 }] }],
      })
      assert.deepEqual(directEmpty.tables[0]?.rows, [{ id: 1 }])
    } finally {
      globalThis.fetch = prevFetchWh
      globalThis.setInterval = prevSetInterval
      globalThis.clearInterval = prevClearInterval
    }
  })

  it("Tier 5 r5 regressions (NEW-GAP-04): partial multi-table Webhook executeDataSource, refreshAll (⌘F5), runInitial, and mergeStreamLiveTables preserve untouched sibling tables", async () => {
    const prevFetch = globalThis.fetch
    let pollStep = 0
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input) === "/api/data-webhook/poll") {
        pollStep += 1
        let events: ReturnType<typeof encodeDataValueT>[] = []
        let tables: DataParsedTableT[] = []
        let total = pollStep
        if (pollStep === 1) {
          events = [
            encodeDataValueT({
              orders: [{ order_id: "ORD-100" }],
              alerts: [{ alert_msg: "DISK_OK" }],
            }),
          ]
          tables = [
            new DataParsedTableT(
              ["orders"],
              "orders",
              ["order_id"],
              [new DataRowT([new DataValueT(DataValueKind.Text, false, 0n, 0, "ORD-100")])],
              "orders",
            ),
            new DataParsedTableT(
              ["alerts"],
              "alerts",
              ["alert_msg"],
              [new DataRowT([new DataValueT(DataValueKind.Text, false, 0n, 0, "DISK_OK")])],
              "alerts",
            ),
          ]
        } else if (pollStep === 2) {
          events = [encodeDataValueT({ orders: [{ order_id: "ORD-200" }] })]
          tables = [
            new DataParsedTableT(
              ["orders"],
              "orders",
              ["order_id"],
              [new DataRowT([new DataValueT(DataValueKind.Text, false, 0n, 0, "ORD-200")])],
              "orders",
            ),
          ]
        } else if (pollStep === 3) {
          // Explicit clear of orders only; alerts remains unmentioned
          events = [encodeDataValueT({ orders: [] })]
          tables = []
        } else {
          // Explicit clear of both orders and alerts
          events = [encodeDataValueT({ orders: [], alerts: [] })]
          tables = []
        }
        const env = finishDtdf(
          new DataFeedEnvelopeT(
            DataFeedKind.WebhookPollResponse,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            null,
            new WebhookPollResponseT(events, tables, BigInt(total)),
          ),
        )
        return new Response(env.slice().buffer, {
          status: 200,
          headers: { "Content-Type": "application/x-flatbuffers" },
        })
      }
      return new Response("unexpected", { status: 500 })
    }) as typeof fetch

    try {
      const multiWhSource: DataSourceDef = {
        id: "wh-partial-r5",
        name: "MultiWH",
        type: "webhook",
        connectorType: "webhook",
        endpoint: "/api/webhooks/11111111-1111-4111-8111-111111111111/wh_partial",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
        tables: [
          {
            id: "t_orders",
            name: "orders",
            columns: ["order_id"],
            fieldMappings: [{ name: "order_id", type: "string", dataField: "order_id" }],
          },
          {
            id: "t_alerts",
            name: "alerts",
            columns: ["alert_msg"],
            fieldMappings: [{ name: "alert_msg", type: "string", dataField: "alert_msg" }],
          },
        ],
        config: { streamMode: "realtime", pollIntervalMs: 0 },
      }

      // 1. Direct executeDataSource sequence (simulating 立即轮询):
      // Poll 1: populates both orders and alerts
      const exec1 = await executeDataSource(multiWhSource)
      assert.deepEqual(exec1.tables.find((t) => t.id === "t_orders")?.rows, [{ order_id: "ORD-100" }])
      assert.deepEqual(exec1.tables.find((t) => t.id === "t_alerts")?.rows, [{ alert_msg: "DISK_OK" }])
      assert.equal(isUnmentionedSiblingTable(exec1.tables.find((t) => t.id === "t_orders")!), false)
      assert.equal(isUnmentionedSiblingTable(exec1.tables.find((t) => t.id === "t_alerts")!), false)

      // Poll 2: partial event updating ONLY orders while source.tables has Poll 1 rows
      const hydratedAfterPoll1: DataSourceDef = {
        ...multiWhSource,
        tables: multiWhSource.tables!.map((def) => {
          const matched = exec1.tables.find((t) => t.id === def.id)!
          return { ...def, rows: matched.rows, columns: matched.columns, columnTypes: matched.columnTypes }
        }),
      }
      const exec2 = await executeDataSource(hydratedAfterPoll1)
      const orders2 = exec2.tables.find((t) => t.id === "t_orders")!
      const alerts2 = exec2.tables.find((t) => t.id === "t_alerts")!
      assert.deepEqual(orders2.rows, [{ order_id: "ORD-200" }])
      assert.deepEqual(alerts2.rows, [{ alert_msg: "DISK_OK" }], "Partial webhook poll must preserve untouched alerts rows")
      assert.equal(isUnmentionedSiblingTable(orders2), false)
      assert.equal(isUnmentionedSiblingTable(alerts2), true)

      // Poll 3: explicit empty array for orders ({ orders: [] }) clears orders while preserving alerts
      const hydratedAfterPoll2: DataSourceDef = {
        ...multiWhSource,
        tables: multiWhSource.tables!.map((def) => {
          const matched = exec2.tables.find((t) => t.id === def.id)!
          return { ...def, rows: matched.rows, columns: matched.columns, columnTypes: matched.columnTypes }
        }),
      }
      const exec3 = await executeDataSource(hydratedAfterPoll2)
      assert.deepEqual(exec3.tables.find((t) => t.id === "t_orders")?.rows, [])
      assert.deepEqual(exec3.tables.find((t) => t.id === "t_alerts")?.rows, [{ alert_msg: "DISK_OK" }])

      // Poll 4: explicit empty arrays for both ({ orders: [], alerts: [] }) clears both
      const exec4 = await executeDataSource(hydratedAfterPoll2)
      assert.deepEqual(exec4.tables.find((t) => t.id === "t_orders")?.rows, [])
      assert.deepEqual(exec4.tables.find((t) => t.id === "t_alerts")?.rows, [])

      // 2. DataRefreshManager.refreshAll() (⌘F5) & runInitial() with unhydrated source.tables
      pollStep = 0
      const emitted: DataSourceExecutionResult[] = []
      const mgr = new DataRefreshManager(
        (res) => {
          emitted.push(res)
        },
        { playbackOnly: false, isPlayback: false },
      )
      try {
        mgr.syncSources([{ ...multiWhSource, config: { streamMode: "replace", pollIntervalMs: 1000 } }], {
          autoRefresh: false,
          runInitial: true,
        })
        await new Promise((r) => setTimeout(r, 30))
        assert.equal(emitted.length, 1)
        assert.deepEqual(emitted[0]?.tables.find((t) => t.id === "t_orders")?.rows, [{ order_id: "ORD-100" }])
        assert.deepEqual(emitted[0]?.tables.find((t) => t.id === "t_alerts")?.rows, [{ alert_msg: "DISK_OK" }])

        // Trigger ⌘F5 / refreshAll with Poll 2 (orders only)
        const refreshAllRes = await mgr.refreshAll()
        assert.equal(refreshAllRes.length, 1)
        assert.deepEqual(refreshAllRes[0]?.tables.find((t) => t.id === "t_orders")?.rows, [{ order_id: "ORD-200" }])
        assert.deepEqual(refreshAllRes[0]?.tables.find((t) => t.id === "t_alerts")?.rows, [{ alert_msg: "DISK_OK" }])
        assert.deepEqual(emitted[1]?.tables.find((t) => t.id === "t_alerts")?.rows, [{ alert_msg: "DISK_OK" }])
      } finally {
        mgr.dispose()
      }

      // 3. mergeStreamLiveTables ignores empty unmentioned sibling table tagged by parsePayloadToTables
      const parsedPartial = parsePayloadToTables(
        { orders: [{ order_id: "ORD-300" }] },
        multiWhSource,
      )
      assert.equal(isUnmentionedSiblingTable(parsedPartial[1]!), true)
      const mergedLive = mergeStreamLiveTables(
        [
          { id: "t_orders", name: "orders", columns: ["order_id"], columnTypes: { order_id: "string" }, rows: [{ order_id: "ORD-200" }] },
          { id: "t_alerts", name: "alerts", columns: ["alert_msg"], columnTypes: { alert_msg: "string" }, rows: [{ alert_msg: "DISK_OK" }] },
        ],
        parsedPartial,
        multiWhSource.tables,
      )
      assert.deepEqual(mergedLive.find((t) => t.id === "t_orders")?.rows, [{ order_id: "ORD-300" }])
      assert.deepEqual(mergedLive.find((t) => t.id === "t_alerts")?.rows, [{ alert_msg: "DISK_OK" }])
    } finally {
      globalThis.fetch = prevFetch
    }
  })

  it("T5-09: webhook poller skips overlapping ticks while inFlight, resumes after completion/error, and ignores post-close callbacks", async () => {
    const prevFetch = globalThis.fetch
    const prevSetInterval = globalThis.setInterval
    const prevClearInterval = globalThis.clearInterval

    type DeferredResponse = {
      resolve: (res: Response) => void
      reject: (err: unknown) => void
    }
    const pendingPolls: DeferredResponse[] = []
    let pollRequestCount = 0
    const capturedTicks: Array<() => void> = []
    let clearedCount = 0

    const makeWebhookResponse = (orders: Array<{ order_id: string }>, total: number): Response => {
      const env = finishDtdf(
        new DataFeedEnvelopeT(
          DataFeedKind.WebhookPollResponse,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          null,
          new WebhookPollResponseT([encodeDataValueT({ orders })], [], BigInt(total)),
        ),
      )
      return new Response(env.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }

    const flushMicrotasks = async () => {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }

    globalThis.setInterval = ((fn: Parameters<typeof prevSetInterval>[0], _ms?: number) => {
      if (typeof fn === "function") {
        capturedTicks.push(fn as () => void)
      }
      return 101 as unknown as ReturnType<typeof prevSetInterval>
    }) as unknown as typeof setInterval
    globalThis.clearInterval = ((_id: ReturnType<typeof prevClearInterval>) => {
      clearedCount += 1
    }) as typeof clearInterval

    globalThis.fetch = ((input: RequestInfo | URL) => {
      if (String(input) === "/api/data-webhook/poll") {
        pollRequestCount += 1
        return new Promise<Response>((resolve, reject) => {
          pendingPolls.push({ resolve, reject })
        })
      }
      return Promise.resolve(new Response("unexpected", { status: 500 }))
    }) as typeof fetch

    try {
      const whSource: DataSourceDef = {
        id: "wh-inflight-guard",
        name: "WHInFlight",
        type: "webhook",
        connectorType: "webhook",
        endpoint: "/api/webhooks/11111111-1111-4111-8111-111111111111/wh_inflight",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
        tables: [{ id: "t_orders", name: "orders", columns: ["order_id"] }],
        config: { streamMode: "replace", pollIntervalMs: 1000 },
      }

      const emissions: ResolvedTable[][] = []
      const errors: string[] = []
      const sub = createStreamSubscription(
        whSource,
        (tables) => emissions.push(tables),
        (err) => errors.push(err),
      )

      const tick = capturedTicks[0]
      assert.ok(tick, "createStreamSubscription must register a polling interval callback")

      // Tick 1 starts the first poll; ticks 2 and 3 overlap while poll 1 is still pending
      tick()
      tick()
      tick()
      assert.equal(pollRequestCount, 1, "Overlapping ticks must skip while previous poll is in flight")
      assert.equal(pendingPolls.length, 1)

      // Resolve poll 1 -> emits rows and clears inFlight
      pendingPolls[0]!.resolve(makeWebhookResponse([{ order_id: "ORD-1" }], 1))
      await flushMicrotasks()
      assert.equal(emissions.length, 1)
      assert.deepEqual(emissions[0]?.[0]?.rows, [{ order_id: "ORD-1" }])
      assert.equal(errors.length, 0)

      // Tick 4 after poll 1 resolved resumes polling
      tick()
      assert.equal(pollRequestCount, 2, "Polling must resume after previous poll resolves")

      // Overlapping tick 5 skips while poll 2 is pending
      tick()
      assert.equal(pollRequestCount, 2)

      // Reject poll 2 -> surfaces error and clears inFlight
      pendingPolls[1]!.reject(new Error("transient network stall"))
      await flushMicrotasks()
      assert.equal(errors.length, 1)

      // Tick 6 after poll 2 failed resumes polling
      tick()
      assert.equal(pollRequestCount, 3, "Polling must resume after previous poll rejects")

      // Close subscription while poll 3 is in flight
      sub.close()
      assert.equal(clearedCount, 1)

      // Tick 7 after close is ignored, and late resolution of poll 3 is ignored
      tick()
      assert.equal(pollRequestCount, 3)
      pendingPolls[2]!.resolve(makeWebhookResponse([{ order_id: "ORD-LATE" }], 2))
      await flushMicrotasks()
      assert.equal(emissions.length, 1, "Post-close poll resolution must not emit tables")

      // Separate subscription: post-close rejection must not invoke onError
      const emissions2: ResolvedTable[][] = []
      const errors2: string[] = []
      const sub2 = createStreamSubscription(
        whSource,
        (tables) => emissions2.push(tables),
        (err) => errors2.push(err),
      )
      const tick2 = capturedTicks[1]
      assert.ok(tick2)
      tick2()
      assert.equal(pollRequestCount, 4)
      sub2.close()
      pendingPolls[3]!.reject(new Error("late failure after close"))
      await flushMicrotasks()
      assert.equal(emissions2.length, 0)
      assert.equal(errors2.length, 0, "Post-close poll rejection must not invoke onError")
    } finally {
      globalThis.fetch = prevFetch
      globalThis.setInterval = prevSetInterval
      globalThis.clearInterval = prevClearInterval
    }
  })
})
