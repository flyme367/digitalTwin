import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { ApiConnectorForm } from "@/components/modals/dataSource/ApiConnectorForm"
import { DatabaseConnectorForm } from "@/components/modals/dataSource/DatabaseConnectorForm"
import { FileConnectorForm } from "@/components/modals/dataSource/FileConnectorForm"
import { StreamConnectorForm } from "@/components/modals/dataSource/StreamConnectorForm"
import { TableDetailPanel } from "@/components/modals/dataSource/TableDetailPanel"
import { STREAM_FIELD_TYPE_OPTIONS } from "@/components/modals/dataSource/types"
import type { DataConditionDef, DataSourceDef, ProjectParamItem } from "@/lib/api"
import {
  AsyncSemaphore,
  CONNECTOR_CATALOG,
  CryptoJSShim,
  DATA_COLUMN_TYPES,
  DataRefreshManager,
  MAX_UPLOAD_DATA_FILE_BYTES,
  applyColumnSchemasToTable,
  applyDataSourceReplacement,
  applyTableTransforms,
  assertReadOnlyHttpSql,
  coerceCellByType,
  collectUsedBindingsAcrossLayers,
  createPmContext,
  createPostmanHeadersProxy,
  decodeCsvBytesWithEncoding,
  executeDataSource,
  findNonAsciiHeaderWarnings,
  getConnectorMeta,
  hydrateParamsFromSearch,
  matchPostMessageEvent,
  runPmScript,
} from "@/lib/dataEngine"
import type { EditableLayer } from "@/lib/editorTypes"
import { interpolateParamTemplate } from "@/lib/layerInteractions"
import { applyColumnarPatch, decodeDtdfEnvelope } from "@/lib/realtimeWire"
import {
  ColumnEncodingKind,
  ColumnarColumn,
  ColumnarTableFrame,
  DataFeedEnvelope,
  DataFeedKind,
  TablePatchMode,
} from "@/lib/generated/data-feed/data_feed"
import * as flatbuffers from "flatbuffers"

const noop = () => {}

const baseFormProps = {
  projectId: "proj-1",
  projectParams: [],
  connectionHistory: [],
  onUpdateConnectionHistory: noop,
  onConfirm: noop,
  onCancel: noop,
  onToast: noop,
}

function makeColumnarAppendFrame(rowsCount: number, startIdx: number): Uint8Array {
  const b = new flatbuffers.Builder(1024)
  const srcOff = b.createString("ds-stream")
  const tblIdOff = b.createString("tbl-1")
  const tblNameOff = b.createString("events")
  const colNameOff = b.createString("seq")
  const vals = Float64Array.from({ length: rowsCount }, (_, i) => startIdx + i)
  const valVec = ColumnarColumn.createF64ValuesVector(b, vals)
  ColumnarColumn.startColumnarColumn(b)
  ColumnarColumn.addName(b, colNameOff)
  ColumnarColumn.addEncoding(b, ColumnEncodingKind.Float64)
  ColumnarColumn.addF64Values(b, valVec)
  const colOff = ColumnarColumn.endColumnarColumn(b)
  const colsVec = ColumnarTableFrame.createColumnsVector(b, [colOff])
  ColumnarTableFrame.startColumnarTableFrame(b)
  ColumnarTableFrame.addSourceId(b, srcOff)
  ColumnarTableFrame.addTableId(b, tblIdOff)
  ColumnarTableFrame.addTableName(b, tblNameOff)
  ColumnarTableFrame.addMode(b, TablePatchMode.Append)
  ColumnarTableFrame.addRowCount(b, rowsCount)
  ColumnarTableFrame.addColumns(b, colsVec)
  const frameOff = ColumnarTableFrame.endColumnarTableFrame(b)
  DataFeedEnvelope.startDataFeedEnvelope(b)
  DataFeedEnvelope.addKind(b, DataFeedKind.ColumnarTableFrame)
  DataFeedEnvelope.addColumnarTable(b, frameOff)
  b.finish(DataFeedEnvelope.endDataFeedEnvelope(b), "DTDF")
  return b.asUint8Array()
}

describe("Phase 4 「连接数据」 Defect Fixes Regression Suite (DEF-DATA-03 ~ DEF-DATA-20)", () => {
  it("DEF-DATA-03: adds GBase 8s (29 connectors, all 21 official DBs) with WebP thumbnail while keeping excluded connectors removed", () => {
    assert.equal(CONNECTOR_CATALOG.length, 29)
    const gbase = CONNECTOR_CATALOG.find((c) => c.type === "gbase8s")
    assert.ok(gbase, "gbase8s must exist in CONNECTOR_CATALOG")
    assert.equal(gbase.defaultPort, 9088)
    assert.equal(gbase.category, "database")
    assert.equal(getConnectorMeta("gbase").type, "gbase8s")

    const thumbPath = path.resolve(
      process.cwd(),
      "backend\u200c/editor/public/data-source-thumbs/gbase8s.webp",
    )
    assert.ok(fs.existsSync(thumbPath), "gbase8s.webp thumbnail must exist")
    assert.ok(fs.statSync(thumbPath).size > 20, "gbase8s.webp must be non-empty")

    // Verify excluded third-party connectors remain removed and shanhaibi-manager remains intact
    assert.equal(
      CONNECTOR_CATALOG.some((c) => c.type === "washi-iot" || c.type === "banban-lowcode"),
      false,
    )
    assert.ok(CONNECTOR_CATALOG.some((c) => c.type === "shanhaibi-manager"))
  })

  it("DEF-DATA-04 & DEF-DATA-05: validates per-table SQL on bridge DBs and blocks ClickHouse external table functions", async () => {
    assert.throws(() => assertReadOnlyHttpSql("SELECT * FROM url('http://169.254.169.254/')"))
    assert.throws(() => assertReadOnlyHttpSql("SELECT * FROM s3Cluster('default', 'https://x')"))
    assert.throws(() => assertReadOnlyHttpSql("SELECT * FROM file('/etc/passwd')"))
    assert.throws(() => assertReadOnlyHttpSql("SELECT * FROM executable('id', 'TabSeparated')"))
    assert.doesNotThrow(() => assertReadOnlyHttpSql("SELECT region, SUM(amount) FROM sales GROUP BY region"))

    const bridgeDs: DataSourceDef = {
      id: "ds-oracle",
      name: "Oracle Bridge",
      type: "oracle",
      connectorType: "oracle",
      endpoint: "",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      config: { bridgeUrl: "https://bridge.example.com/query", sql: "" },
      tables: [{ id: "t1", name: "bad_tbl", sql: "DROP TABLE users" }],
    }
    const res = await executeDataSource(bridgeDs)
    assert.ok(res.error && /只读/.test(res.error), `Expected readonly SQL block, got: ${res.error}`)
  })

  it("DEF-DATA-07: remaps and scans ALL 10 layer binding surfaces + legacy flat DataCondition", () => {
    const layers: EditableLayer[] = [
      {
        id: "l-chart",
        name: "Chart",
        center: [0, 0, 0],
        size: [4, 2, 1],
        color: [0, 0, 0],
        category: "chart",
        chart: {
          kind: "bar",
          data: {
            rows: [],
            chart: {},
            sourceMode: "public",
            publicSourceId: "ds-old",
            publicTableId: "t-old",
            chartFields: { category: "cat", values: ["val"] },
            dataFilter: { sourceId: "ds-old", tableId: "t-old", field: "cat" },
            propertyConditionStyles: [{ sourceId: "ds-old", tableId: "t-old", field: "val" }],
          } as unknown as NonNullable<EditableLayer["chart"]>["data"],
        },
      },
      {
        id: "l-text-media",
        name: "Text+Media+Map+State",
        center: [0, 0, 0],
        size: [4, 2, 1],
        color: [0, 0, 0],
        category: "text",
        widgetConfig: {
          fieldMappings: [
            { targetProp: "title", sourceId: "ds-old", tableId: "t-old", field: "cat" },
            { targetProp: "media.srcs", sourceId: "ds-old", tableId: "t-old", field: "img_col" },
          ],
          dataBinding: { sourceId: "ds-old", tableId: "t-old", field: "val" },
          reportCellBindings: [{ sourceId: "ds-old", tableId: "t-old", field: "cat" }],
          whaleMap2d: {
            dataBindings: [{ sourceId: "ds-old", tableId: "t-old", lngField: "lng_old", latField: "lat_old" }],
          },
          content: JSON.stringify({
            __whaleMap2d: {
              dataBindings: [{ sourceId: "ds-old", tableId: "t-old", labelField: "cat" }],
            },
          }),
          optionRoleMeta: {
            relatedFields: [{ sourceId: "ds-old", tableId: "t-old", field: "val" }],
          },
          conditionStyles: [{ sourceId: "ds-old", tableId: "t-old", field: "val" }],
          stateConfigs: [{ groups: [{ rules: [{ sourceId: "ds-old:t-old", field: "val" }] }] }],
          dataFilterSourceId: "ds-old",
          dataFilterTableId: "t-old",
          dataFilterField: "cat",
        } as unknown as EditableLayer["widgetConfig"],
        twinScene: {
          dataBindings: [{ sourceId: "ds-old", tableId: "t-old", valueField: "val" }],
        },
      } as unknown as EditableLayer,
    ]

    const conds: DataConditionDef[] = [
      { id: "c-flat", name: "Legacy Flat", field: "val", operator: "gt", value: "10" },
    ]

    const scanned = collectUsedBindingsAcrossLayers(layers, [], conds)
    assert.ok(scanned.usedTableKeys.has("ds-old:t-old"))
    const usedFields = scanned.usedFieldsByTableKey.get("ds-old:t-old")!
    assert.ok(usedFields.has("cat"))
    assert.ok(usedFields.has("val"))
    assert.ok(usedFields.has("img_col"))
    assert.ok(usedFields.has("lng_old"))

    const replaced = applyDataSourceReplacement({
      layers,
      dataConditions: conds,
      plan: [
        {
          oldSourceId: "ds-old",
          oldTableId: "t-old",
          oldTableName: "old_t",
          newSourceId: "ds-new",
          newTableId: "t-new",
          newTableName: "new_t",
          fieldMappings: [
            { oldField: "cat", newField: "region" },
            { oldField: "val", newField: "amount" },
            { oldField: "img_col", newField: "poster_url" },
            { oldField: "lng_old", newField: "longitude" },
            { oldField: "lat_old", newField: "latitude" },
          ],
        },
      ],
    })

    assert.equal(replaced.replacedLayerCount, 2)
    assert.equal(replaced.replacedConditionCount, 1)
    assert.equal(replaced.dataConditions[0]?.field, "amount")

    const wc = replaced.layers[1]?.widgetConfig as unknown as Record<string, unknown>
    assert.equal((wc.fieldMappings as Array<Record<string, unknown>>)[0]?.sourceId, "ds-new")
    assert.equal((wc.fieldMappings as Array<Record<string, unknown>>)[0]?.field, "region")
    assert.equal((wc.fieldMappings as Array<Record<string, unknown>>)[1]?.field, "poster_url")
    assert.equal((wc.dataBinding as Record<string, unknown>).sourceId, "ds-new")
    assert.equal((wc.dataBinding as Record<string, unknown>).field, "amount")
    assert.equal((wc.reportCellBindings as Array<Record<string, unknown>>)[0]?.field, "region")
    assert.equal(
      ((wc.whaleMap2d as Record<string, unknown>).dataBindings as Array<Record<string, unknown>>)[0]?.lngField,
      "longitude",
    )
    const parsedMapContent = JSON.parse(String(wc.content)) as {
      __whaleMap2d: { dataBindings: Array<Record<string, unknown>> }
    }
    assert.equal(parsedMapContent.__whaleMap2d.dataBindings[0]?.sourceId, "ds-new")
    assert.equal(parsedMapContent.__whaleMap2d.dataBindings[0]?.labelField, "region")
    assert.equal(wc.dataFilterSourceId, "ds-new")
    assert.equal(wc.dataFilterField, "region")
    const twinBindings = (
      (replaced.layers[1] as unknown as Record<string, unknown>).twinScene as Record<string, unknown>
    ).dataBindings as Array<Record<string, unknown>>
    assert.equal(twinBindings[0]?.sourceId, "ds-new")
    assert.equal(twinBindings[0]?.valueField, "amount")
  })

  it("DEF-DATA-08: supports pm.request.headers.add/upsert/remove, CryptoJS HmacSHA256/MD5, pm.test/expect, DOM shadowing, and non-ASCII header warnings", async () => {
    const vars: Record<string, string> = { secret: "k123" }
    const reqState = {
      url: "https://api.example.com/data",
      method: "GET",
      headers: { "X-Init": "1" } as Record<string, string>,
      query: {} as Record<string, string>,
      body: undefined as unknown,
    }
    const logs: string[] = []
    const pm = createPmContext(vars, reqState)

    await runPmScript(
      `
      const sig = CryptoJS.HmacSHA256("hello", pm.variables.get("secret")).toString(CryptoJS.enc.Hex);
      const md5Hex = CryptoJS.MD5("abc").toString();
      pm.request.headers.add({ key: "X-Signature", value: sig });
      pm.request.headers.upsert("X-MD5", md5Hex);
      pm.globals.set("domBlocked", String(typeof window === "undefined" && typeof localStorage === "undefined"));
      pm.test("crypto ok", () => {
        pm.expect(md5Hex).to.equal("900150983cd24fb0d6963f7d28e17f72");
      });
      `,
      pm,
      logs,
    )

    assert.equal(reqState.headers["X-MD5"], "900150983cd24fb0d6963f7d28e17f72")
    assert.equal(reqState.headers["X-Signature"]?.length, 64)
    assert.equal(vars.domBlocked, "true")
    assert.ok(logs.some((l) => l.includes("[PASS] crypto ok")))
    assert.equal(CryptoJSShim.SHA256("abc").toString(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")

    const proxy = createPostmanHeadersProxy({ "X-Old": "1" })
    proxy.add("x-old", "2")
    assert.equal(proxy.get("X-OLD"), "2")
    assert.equal(Object.keys(proxy).length, 1)
    proxy.remove("X-Old")
    assert.equal(proxy.has("x-old"), false)

    const warnings = findNonAsciiHeaderWarnings({ Authorization: "Bearer ok", "X-City": "杭州" })
    assert.equal(warnings.length, 1)
    assert.ok(warnings[0]!.includes("X-City"))
  })

  it("DEF-DATA-10 & DEF-DATA-16: applyColumnarPatch honors per-source maxAppendRows instead of hardcoded 1000", () => {
    const f1 = decodeDtdfEnvelope(makeColumnarAppendFrame(30, 0)).columnarTable()!
    const f2 = decodeDtdfEnvelope(makeColumnarAppendFrame(30, 30)).columnarTable()!
    const t1 = applyColumnarPatch(undefined, f1, "tbl-1", 40)
    const t2 = applyColumnarPatch(t1, f2, "tbl-1", 40)
    assert.equal(t2.rows.length, 40)
    assert.equal(t2.rows[0]?.seq, 20)
    assert.equal(t2.rows[39]?.seq, 59)
  })

  it("DEF-DATA-11: hydrateParamsFromSearch overrides unlocked params, protects locked params, and interpolateParamTemplate handles all 3 syntaxes", () => {
    const base: ProjectParamItem[] = [
      { key: "region", value: "华东", type: "string" },
      { key: "token", value: "secret_locked", type: "string", locked: true },
    ]
    const hydrated = hydrateParamsFromSearch(base, "?preview=standalone&region=%E5%8D%8E%E5%8D%97&token=hacked&extra=42")
    assert.equal(hydrated.find((p) => p.key === "region")?.value, "华南")
    assert.equal(hydrated.find((p) => p.key === "token")?.value, "secret_locked")
    assert.equal(hydrated.find((p) => p.key === "extra")?.value, "42")
    assert.equal(hydrated.some((p) => p.key === "preview"), false)

    const ev = { layerId: "l1", seriesIndex: 0, dataIndex: 0, category: "A" }
    assert.equal(
      interpolateParamTemplate("{:region} / {city:杭州} / {{extra}}", ev, { region: "华南", extra: "42" }),
      "华南 / 杭州 / 42",
    )
    assert.equal(
      interpolateParamTemplate("{city:杭州}", ev, { city: "上海" }),
      "上海",
    )
  })

  it("DEF-DATA-12: AsyncSemaphore enforces concurrency, queue cap, and acquire timeout cleanly", async () => {
    const sem = new AsyncSemaphore(1, { maxQueueSize: 1, acquireTimeoutMs: 60 })
    let releaseFirst!: () => void
    const first = sem.run(
      () =>
        new Promise<string>((resolve) => {
          releaseFirst = () => resolve("first")
        }),
    )
    const second = sem.run(async () => "second")
    try {
      // Queue is now full (1 active + 1 queued), 3rd must reject immediately
      await assert.rejects(() => sem.run(async () => "third"), /排队已达上限/)
      // Wait >60ms so 2nd times out while 1st holds the slot
      await assert.rejects(() => second, /超时/)
    } finally {
      releaseFirst()
    }
    assert.equal(await first, "first")
    assert.deepEqual(sem.getStats(), { active: 0, queued: 0, limit: 1 })
  })

  it("DEF-DATA-13: decodeCsvBytesWithEncoding decodes GBK CSV bytes and rejects invalid UTF-8 by default", () => {
    // GBK bytes for "城市,销量\n杭州,100"
    const gbkBytes = new Uint8Array([
      0xb3, 0xc7, 0xca, 0xd0, 0x2c, 0xcf, 0xfa, 0xc1, 0xbf, 0x0a,
      0xba, 0xbc, 0xd6, 0xdd, 0x2c, 0x31, 0x30, 0x30,
    ])
    const utf8Res = decodeCsvBytesWithEncoding(gbkBytes, "utf-8")
    assert.equal(utf8Res.ok, false)

    const gbkRes = decodeCsvBytesWithEncoding(gbkBytes, "gbk")
    assert.equal(gbkRes.ok, true)
    if (gbkRes.ok) {
      assert.equal(gbkRes.text, "城市,销量\n杭州,100")
    }
    assert.equal(MAX_UPLOAD_DATA_FILE_BYTES, 10 * 1024 * 1024)
  })

  it("DEF-DATA-14 & DEF-DATA-20: applyTableTransforms pipelines filter/sort/deduplicate/fillNull/replaceText/computedColumn and coerceCellByType handles thousands separators & invalid dates", () => {
    assert.equal(coerceCellByType("1,234.50", "number"), 1234.5)
    assert.equal(coerceCellByType("not-a-date", "date"), null)
    assert.equal(coerceCellByType("2026-05-01", "date"), "2026-05-01")
    assert.equal(coerceCellByType("yes", "boolean"), true)
    assert.equal(coerceCellByType(null, "number", { preserveNull: true }), null)
    // Preserve GAP-09 default contract
    assert.equal(coerceCellByType(null, "boolean"), false)
    assert.deepEqual(coerceCellByType(null, "array"), [])

    const baseTable = {
      id: "t1",
      name: "sales",
      columns: ["city", "price", "qty"],
      columnTypes: { city: "string" as const, price: "string" as const, qty: "number" as const },
      rows: [
        { city: "杭州市", price: "1,000", qty: 2 },
        { city: "杭州市", price: "1,000", qty: 2 },
        { city: "上海市", price: null, qty: 3 },
        { city: "北京市", price: "2,500", qty: 1 },
      ],
    }

    const transformed = applyTableTransforms(
      applyColumnSchemasToTable(baseTable, [
        { name: "city", originalName: "city", type: "string" },
        { name: "price", originalName: "price", type: "number" },
        { name: "qty", originalName: "qty", type: "number" },
      ]),
      [
        { type: "deduplicate", fields: ["city"] },
        { type: "fillNull", field: "price", value: 500 },
        { type: "replaceText", field: "city", search: "市", replace: "" },
        { type: "computedColumn", targetField: "total", expression: "{price} * {qty}" },
        { type: "filter", field: "total", operator: "gte", value: "2000" },
        { type: "sort", field: "total", direction: "desc" },
      ],
    )

    assert.equal(transformed.rows.length, 2)
    assert.equal(transformed.rows[0]?.city, "北京")
    assert.equal(transformed.rows[0]?.total, 2500)
    assert.equal(transformed.rows[1]?.city, "杭州")
    assert.equal(transformed.rows[1]?.total, 2000)
  })

  it("DEF-DATA-15: matchPostMessageEvent strictly enforces origin, linkId, and messageType (including bare arrays)", () => {
    const cfg = { origin: "https://parent.example.com", linkId: "lnk-99", messageType: "sensor_update" }
    assert.equal(
      matchPostMessageEvent(
        { origin: "https://evil.example.com", data: { linkId: "lnk-99", type: "sensor_update", data: [{ a: 1 }] } },
        cfg,
      ).matched,
      false,
    )
    assert.equal(
      matchPostMessageEvent(
        { origin: "https://parent.example.com", data: [{ a: 1 }] },
        { origin: "https://parent.example.com", messageType: "sensor_update" },
      ).matched,
      false,
    )
    const ok = matchPostMessageEvent(
      {
        origin: "https://parent.example.com",
        data: JSON.stringify({ linkId: "lnk-99", type: "sensor_update", data: [{ a: 1 }] }),
      },
      cfg,
    )
    assert.equal(ok.matched, true)
    if (ok.matched) {
      assert.deepEqual(ok.payload, [{ a: 1 }])
    }
  })

  it("DEF-DATA-18: DataRefreshManager respects per-table target scope and mode='none' suppression on periodic ticks", async () => {
    let callCount = 0
    const emitted: Array<{ id: string; rows: Record<string, unknown>[] }[]> = []
    const ds: DataSourceDef = {
      id: "ds-multi",
      name: "MultiTable",
      type: "json",
      connectorType: "json",
      endpoint: "",
      refreshSec: 10,
      sampleJson: "[]",
      updatedAt: "",
      tables: [
        {
          id: "t-live",
          name: "live",
          columns: ["v"],
          rows: [{ v: 1 }],
          refreshPolicy: { mode: "follow_source" },
        },
        {
          id: "t-frozen",
          name: "frozen",
          columns: ["v"],
          rows: [{ v: 100 }],
          refreshPolicy: { mode: "none", enabled: false },
        },
      ],
    }

    const mgr = new DataRefreshManager((res) => {
      callCount += 1
      emitted.push(res.tables.map((t) => ({ id: t.id, rows: t.rows })))
    })
    mgr.syncSources([ds], { autoRefresh: false, runInitial: false })
    await mgr.refreshSource("ds-multi")
    // Mutate source rows and invoke periodic tick with respectTableNone=true
    ds.tables![0]!.rows = [{ v: 2 }]
    ds.tables![1]!.rows = [{ v: 999 }]
    await mgr.refreshSource("ds-multi", { respectTableNone: true })

    assert.equal(callCount, 2)
    assert.equal(emitted[1]?.find((t) => t.id === "t-live")?.rows[0]?.v, 2)
    assert.equal(emitted[1]?.find((t) => t.id === "t-frozen")?.rows[0]?.v, 100)
    mgr.dispose()
  })

  it("SSR UI checks: FileConnectorForm GBK/delimiter, StreamConnectorForm origin/messageType/curl, DatabaseConnectorForm Mongo/Influx v1/SQLite SQL, ApiConnectorForm apiKey, TableDetailPanel transforms, and unified 5 column types", () => {
    assert.deepEqual(
      DATA_COLUMN_TYPES.map((t) => t.value),
      ["string", "number", "date", "boolean", "array"],
    )
    assert.equal(STREAM_FIELD_TYPE_OPTIONS.length, 5)

    const csvHtml = renderToStaticMarkup(
      React.createElement(FileConnectorForm, {
        ...baseFormProps,
        connectorType: "csv",
      }),
    )
    assert.ok(csvHtml.includes("GBK / GB18030"))
    assert.ok(csvHtml.includes("分隔符"))
    assert.ok(csvHtml.includes("首行为表头"))

    const pmHtml = renderToStaticMarkup(
      React.createElement(StreamConnectorForm, {
        ...baseFormProps,
        connectorType: "postmessage",
      }),
    )
    assert.ok(pmHtml.includes("允许来源 Origin"))
    assert.ok(pmHtml.includes("消息 type 过滤"))
    assert.ok(pmHtml.includes("postMessage("))
    assert.equal(pmHtml.includes("postMessageTips"), false)

    const whHtml = renderToStaticMarkup(
      React.createElement(StreamConnectorForm, {
        ...baseFormProps,
        connectorType: "webhook",
      }),
    )
    assert.ok(whHtml.includes("X-Webhook-Secret"))
    assert.ok(whHtml.includes("curl -X POST"))

    const mongoHtml = renderToStaticMarkup(
      React.createElement(DatabaseConnectorForm, {
        ...baseFormProps,
        connectorType: "mongodb",
      }),
    )
    assert.ok(mongoHtml.includes("authSource"))
    assert.ok(mongoHtml.includes("JSON Filter"))

    const influxHtml = renderToStaticMarkup(
      React.createElement(DatabaseConnectorForm, {
        ...baseFormProps,
        connectorType: "influxdb",
      }),
    )
    assert.ok(influxHtml.includes("InfluxDB 1"))

    const sqliteHtml = renderToStaticMarkup(
      React.createElement(DatabaseConnectorForm, {
        ...baseFormProps,
        connectorType: "sqlite",
      }),
    )
    assert.ok(sqliteHtml.includes("自定义 SQL"))

    const apiHtml = renderToStaticMarkup(
      React.createElement(ApiConnectorForm, {
        ...baseFormProps,
        connectorType: "api",
        initialRequestTab: "auth",
        initialSource: {
          id: "ds-api",
          name: "API",
          type: "api",
          endpoint: "https://example.com",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
          auth: { type: "apiKey", header: "X-Custom-Key", value: "demo" },
        },
      }),
    )
    assert.ok(apiHtml.includes("API Key"))
    assert.ok(apiHtml.includes("X-Custom-Key"))

    const tableHtml = renderToStaticMarkup(
      React.createElement(TableDetailPanel, {
        source: {
          id: "ds-1",
          name: "Test",
          type: "json",
          endpoint: "",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
        },
        table: { id: "t1", name: "t1", columns: ["a"], rows: [{ a: 1 }] },
        initialSubTab: "transforms",
        onBack: noop,
        onRenameTable: noop,
        onUpdateTableRefreshPolicy: noop,
        onUpdateTableSchema: noop,
        onUpdateTableTransforms: noop,
      }),
    )
    assert.ok(tableHtml.includes("数据整理"))
    assert.ok(tableHtml.includes("筛选行"))
    assert.ok(tableHtml.includes("计算列"))
  })

  it("Review hardening: pmCryptoShim SHA512/HmacSHA512, case-insensitive header set, Worker error no-fallback vs CSP fallback, and pm.variables.unset", async () => {
    // SHA-512("abc") FIPS 180-4 test vector
    assert.equal(
      CryptoJSShim.SHA512("abc").toString(),
      "ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f",
    )
    // HMAC-SHA512 RFC 4231 test case 2: key="Jefe", data="what do ya want for nothing?"
    assert.equal(
      CryptoJSShim.HmacSHA512("what do ya want for nothing?", "Jefe").toString(),
      "164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea2505549758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737",
    )
    assert.equal(
      CryptoJSShim.enc.Latin1.stringify(CryptoJSShim.enc.Hex.parse("414243")),
      "ABC",
    )

    // Case-insensitive direct property assignment deduplication
    const backing: Record<string, string> = {}
    const headersProxy = createPostmanHeadersProxy(backing)
    headersProxy.add({ key: "X-Auth-Token", value: "old" })
    headersProxy["x-auth-token"] = "new"
    assert.deepEqual(Object.keys(backing), ["x-auth-token"])
    assert.equal(backing["x-auth-token"], "new")

    // pm.variables.has & pm.variables.unset
    const vars: Record<string, string> = { keep: "1", drop: "2" }
    const ctx = createPmContext(vars)
    const logs: string[] = []
    await runPmScript(
      `pm.expect(pm.variables.has("drop")).to.be.true; pm.variables.unset("drop"); pm.expect(pm.variables.has("drop")).to.be.false;`,
      ctx,
      logs,
    )
    assert.equal(vars.keep, "1")
    assert.equal("drop" in vars, false)

    // Mock Worker: script throwing Error("Worker") must NOT fall back to main thread!
    const origWorker = globalThis.Worker
    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    try {
      URL.createObjectURL = () => "blob:mock-worker"
      URL.revokeObjectURL = () => {}

      let workerExecuted = false
      class MockScriptErrorWorker {
        onmessage: ((ev: MessageEvent) => void) | null = null
        onerror: ((ev: ErrorEvent) => void) | null = null
        postMessage() {
          workerExecuted = true
          queueMicrotask(() => {
            this.onmessage?.({ data: { kind: "started" } } as MessageEvent)
            this.onmessage?.({
              data: { kind: "done", ok: false, error: "Worker" },
            } as MessageEvent)
          })
        }
        terminate() {}
      }
      ;(globalThis as unknown as { Worker: unknown }).Worker = MockScriptErrorWorker

      let mainThreadSideEffect = false
      ;(globalThis as unknown as { __reviewTrap?: () => void }).__reviewTrap = () => {
        mainThreadSideEffect = true
      }
      const errCtx = createPmContext({})
      await assert.rejects(
        () => runPmScript(`globalThis.__reviewTrap?.(); throw new Error("Worker");`, errCtx, []),
        /Worker/,
      )
      assert.equal(workerExecuted, true)
      assert.equal(mainThreadSideEffect, false)

      // Mock CSP failure: Worker constructor throws SecurityError -> PmWorkerInitError -> falls back cleanly
      class MockCspBlockedWorker {
        constructor() {
          throw new Error("Blocked by CSP worker-src 'none'")
        }
      }
      ;(globalThis as unknown as { Worker: unknown }).Worker = MockCspBlockedWorker
      const fallbackVars: Record<string, string> = {}
      const fbCtx = createPmContext(fallbackVars)
      await runPmScript(`pm.variables.set("ran", "fallback");`, fbCtx, [])
      assert.equal(fallbackVars.ran, "fallback")
    } finally {
      delete (globalThis as unknown as { __reviewTrap?: () => void }).__reviewTrap
      ;(globalThis as unknown as { Worker: unknown }).Worker = origWorker
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
    }
  })

  it("Review hardening: ClickHouse remoteSecure/cluster SSRF guard, tableParser date rollover/sort/expr, first-frame Append cap, PostMessage targetOrigin, and param template defaults", () => {
    // ClickHouse camelCase & cluster/datalake SSRF guards
    for (const q of [
      "SELECT * FROM remoteSecure('169.254.169.254', 'db.tbl')",
      "SELECT * FROM cluster('default', 'db.tbl')",
      "SELECT * FROM clusterAllReplicas('default', 'db.tbl')",
      "SELECT * FROM executablePool('cat /etc/passwd', 'TabSeparated', 'a String')",
      "SELECT * FROM gcs('https://storage.googleapis.com/b/f.parquet')",
      "SELECT * FROM icebergS3('http://127.0.0.1/bucket')",
    ]) {
      assert.throws(() => assertReadOnlyHttpSql(q), /禁止|危险|只读/)
    }

    // Invalid calendar rollover dates must coerce to null; valid leap day stays valid
    assert.equal(coerceCellByType("2026-02-31", "date"), null)
    assert.equal(coerceCellByType("2026-04-31T10:00:00Z", "date"), null)
    assert.equal(coerceCellByType("2024-02-29", "date"), "2024-02-29")

    // Empty strings / whitespace / null sort at end, NOT coerced to 0 between -5 and 10
    const sortRes = applyTableTransforms(
      {
        id: "t-sort",
        name: "sort",
        columns: ["v"],
        columnTypes: { v: "string" },
        rows: [{ v: 10 }, { v: "" }, { v: -5 }, { v: "   " }, { v: 2 }, { v: null }],
      },
      [{ type: "sort", field: "v", direction: "asc" }],
    )
    assert.deepEqual(
      sortRes.rows.map((r) => r.v),
      [-5, 2, 10, "", "   ", null],
    )

    // Computed column rejects trailing garbage and excessive nesting safely
    const compRes = applyTableTransforms(
      { id: "t-comp", name: "comp", columns: ["a"], columnTypes: { a: "number" }, rows: [{ a: 10 }] },
      [
        { type: "computedColumn", targetField: "bad", expression: "100 200" },
        {
          type: "computedColumn",
          targetField: "deep",
          expression: "(".repeat(100) + "1" + ")".repeat(100),
        },
        { type: "computedColumn", targetField: "ok", expression: "{a} * 2 + 5" },
      ],
    )
    assert.equal(compRes.rows[0]?.bad, null)
    assert.equal(compRes.rows[0]?.deep, null)
    assert.equal(compRes.rows[0]?.ok, 25)

    // First Append frame exceeding maxRows must also be truncated
    const envFirst = decodeDtdfEnvelope(makeColumnarAppendFrame(150, 0)).columnarTable()
    assert.ok(envFirst)
    const cappedFirst = applyColumnarPatch(undefined, envFirst, "tbl-1", 50)
    assert.equal(cappedFirst.rows.length, 50)
    assert.equal(cappedFirst.rows[0]?.seq, 100)
    assert.equal(cappedFirst.rows[49]?.seq, 149)

    // PostMessage snippet must target iframe origin, NOT parent cfg.origin
    const pmHtml = renderToStaticMarkup(
      React.createElement(StreamConnectorForm, {
        ...baseFormProps,
        connectorType: "postmessage",
        initialSource: {
          id: "ds-pm",
          name: "PM",
          type: "postmessage",
          endpoint: "",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
          config: { origin: "https://parent-app.example.com", messageType: "metric" },
        },
      }),
    )
    assert.ok(pmHtml.includes("new URL(iframe.src).origin"))

    // interpolateParamTemplate must handle {param:default} and {{var}} even without {:param}
    const ev = { layerId: "l1", seriesIndex: 0, dataIndex: 0, category: "A" }
    assert.equal(
      interpolateParamTemplate("Region={region:华东}&Env={{env}}", ev, { env: "prod" }),
      "Region=华东&Env=prod",
    )
    assert.equal(
      interpolateParamTemplate("Region={region:华东}", ev, { region: "华南" }),
      "Region=华南",
    )
  })
})
