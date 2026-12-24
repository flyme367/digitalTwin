import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { Builder } from "flatbuffers"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { ProjectDialogBody } from "@/components/ProjectDialogs"
import { Workspace } from "@/components/Workspace"
import { ConnectorFormBody } from "@/components/modals/dataSource/ConnectorFormModal"
import { DatabaseConnectorForm } from "@/components/modals/dataSource/DatabaseConnectorForm"
import { PlatformConnectorForm } from "@/components/modals/dataSource/PlatformConnectorForm"
import {
  getConnectorMeta,
  getConnectorProtocolBadge,
  isHttpSqlConnectorType,
  isPlatformConnectorType,
  isProprietaryDbConnectorType,
} from "@/lib/data/connectors"
import {
  appendClickHouseFormat,
  assertReadOnlyHttpSql,
  executeDataSource,
  parseClickHouseResponse,
  parseTdengineResponse,
} from "@/lib/data/execution"
import {
  decodeDataProxyRequest,
  encodeDataProxyResponse,
  mapConnectorToDbKind,
} from "@/lib/dataFeedWire"
import {
  CatalogMessageKind,
  ProjectCatalogEnvelope,
  ProjectExportRespMsg,
  ProjectListMsg,
  ProjectRecordMeta,
  ProjectTemplateCatalogMsg,
  ProjectTemplateItem,
  TemplateCategoryKind,
} from "@/lib/generated/project-catalog/project_catalog"
import {
  decodeDtpcOk,
  decodeProjectDetail,
  decodeProjectExportResp,
  decodeProjectList,
  decodeTemplateCatalog,
  encodeProjectExportReq,
  encodeProjectImportReq,
  encodeProjectTrashActionReq,
} from "@/lib/projectCatalogWire"
import type { Project, ProjectTemplate } from "@/lib/projects"
import { compilePublishedProjectBytes } from "@/lib/publishedProject"

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer
}

function makeProjectFixture(overrides: Partial<Project> = {}): Project {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    name: "测试项目",
    kind: "project",
    folderId: null,
    tags: ["孪生"],
    templateId: null,
    scene: { view: "board", cuboids: [] },
    draftRevision: "rev-1",
    publishedHash: null,
    createdAt: "2026-12-18T00:00:00.000Z",
    updatedAt: "2026-12-18T00:00:00.000Z",
    deletedAt: null,
    publishedSlug: null,
    ...overrides,
  }
}

describe("Gate 2 M2/M3 Empirical Challenger Probes", () => {
  describe("M2: DTPC Wire & .dtpj Export/Import Boundary Probes", () => {
    it("rejects empty, non-DTPC, error, and truncated buffers in DTPC decoders", () => {
      assert.throws(() => decodeProjectList(new ArrayBuffer(0)))
      assert.throws(() => decodeProjectDetail(new ArrayBuffer(8)))
      assert.throws(() => decodeTemplateCatalog(new TextEncoder().encode("not-dtpc-bytes!").buffer))
      assert.throws(() => decodeProjectExportResp(new ArrayBuffer(4)))

      // Truncating a valid ProjectExportResp at every intermediate length must throw cleanly
      const dtpj = compilePublishedProjectBytes({
        ...makeProjectFixture(),
        mode: "editor",
      })
      const builder = new Builder(512)
      const bytesOff = ProjectExportRespMsg.createDtpjBytesVector(builder, dtpj)
      const fileOff = builder.createString("demo.dtpj")
      ProjectExportRespMsg.startProjectExportRespMsg(builder)
      ProjectExportRespMsg.addDtpjBytes(builder, bytesOff)
      ProjectExportRespMsg.addFilename(builder, fileOff)
      const respOff = ProjectExportRespMsg.endProjectExportRespMsg(builder)

      ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
      ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.ProjectExportResp)
      ProjectCatalogEnvelope.addProjectExportResp(builder, respOff)
      const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder)
      ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(builder, root)
      const validResp = builder.asUint8Array()

      const decoded = decodeProjectExportResp(toArrayBuffer(validResp))
      assert.equal(decoded.filename, "demo.dtpj")
      assert.equal(decoded.dtpjBytes.byteLength, dtpj.byteLength)

      for (let cut = 0; cut < validResp.byteLength; cut += Math.max(1, Math.floor(validResp.byteLength / 15))) {
        const sliced = validResp.slice(0, cut)
        assert.throws(
          () => decodeProjectExportResp(toArrayBuffer(sliced)),
          `expected truncated ProjectExportResp (${cut}/${validResp.byteLength}) to throw`,
        )
      }

      // DTPC Error envelope surfaces errorMessage
      const errBuilder = new Builder(128)
      const errOff = errBuilder.createString("导入失败：损坏的 DTPJ")
      ProjectCatalogEnvelope.startProjectCatalogEnvelope(errBuilder)
      ProjectCatalogEnvelope.addKind(errBuilder, CatalogMessageKind.Error)
      ProjectCatalogEnvelope.addErrorMessage(errBuilder, errOff)
      const errRoot = ProjectCatalogEnvelope.endProjectCatalogEnvelope(errBuilder)
      ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(errBuilder, errRoot)
      assert.throws(() => decodeDtpcOk(toArrayBuffer(errBuilder.asUint8Array())), /导入失败：损坏的 DTPJ/)
    })

    it("decodes Trash deletedAtMs and all 5 TemplateCategoryKind variants", () => {
      const b1 = new Builder(256)
      const idOff = b1.createString("p-trash-1")
      const nameOff = b1.createString("已删除大屏")
      ProjectRecordMeta.startProjectRecordMeta(b1)
      ProjectRecordMeta.addId(b1, idOff)
      ProjectRecordMeta.addName(b1, nameOff)
      ProjectRecordMeta.addDeletedAtMs(b1, 1_766_000_000_123n)
      const metaOff = ProjectRecordMeta.endProjectRecordMeta(b1)
      const itemsVec = ProjectListMsg.createItemsVector(b1, [metaOff])
      ProjectListMsg.startProjectListMsg(b1)
      ProjectListMsg.addItems(b1, itemsVec)
      const listOff = ProjectListMsg.endProjectListMsg(b1)
      ProjectCatalogEnvelope.startProjectCatalogEnvelope(b1)
      ProjectCatalogEnvelope.addKind(b1, CatalogMessageKind.ProjectList)
      ProjectCatalogEnvelope.addProjectList(b1, listOff)
      ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
        b1,
        ProjectCatalogEnvelope.endProjectCatalogEnvelope(b1),
      )

      const items = decodeProjectList(toArrayBuffer(b1.asUint8Array()))
      assert.equal(items.length, 1)
      assert.equal(items[0]!.deletedAt, new Date(1_766_000_000_123).toISOString())

      // TemplateCategoryKind 5 categories
      const b2 = new Builder(1024)
      const dtpj = compilePublishedProjectBytes({ ...makeProjectFixture(), mode: "editor" })
      const cats: Array<[TemplateCategoryKind, string]> = [
        [TemplateCategoryKind.Visualization, "visualization"],
        [TemplateCategoryKind.Twin, "twin"],
        [TemplateCategoryKind.Physics, "physics"],
        [TemplateCategoryKind.GisMap, "gis_map"],
        [TemplateCategoryKind.BiReport, "bi_report"],
      ]
      const tplOffsets = cats.map(([kind], idx) => {
        const tid = b2.createString(`tpl-${idx}`)
        const tname = b2.createString(`模板-${idx}`)
        const snap = ProjectTemplateItem.createDtpjSnapshotVector(b2, dtpj)
        ProjectTemplateItem.startProjectTemplateItem(b2)
        ProjectTemplateItem.addId(b2, tid)
        ProjectTemplateItem.addCategory(b2, kind)
        ProjectTemplateItem.addName(b2, tname)
        ProjectTemplateItem.addDtpjSnapshot(b2, snap)
        return ProjectTemplateItem.endProjectTemplateItem(b2)
      })
      const vec = ProjectTemplateCatalogMsg.createTemplatesVector(b2, tplOffsets)
      ProjectTemplateCatalogMsg.startProjectTemplateCatalogMsg(b2)
      ProjectTemplateCatalogMsg.addTemplates(b2, vec)
      const catOff = ProjectTemplateCatalogMsg.endProjectTemplateCatalogMsg(b2)
      ProjectCatalogEnvelope.startProjectCatalogEnvelope(b2)
      ProjectCatalogEnvelope.addKind(b2, CatalogMessageKind.TemplateCatalog)
      ProjectCatalogEnvelope.addTemplateCatalog(b2, catOff)
      ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
        b2,
        ProjectCatalogEnvelope.endProjectCatalogEnvelope(b2),
      )
      const decodedTemplates = decodeTemplateCatalog(toArrayBuffer(b2.asUint8Array()))
      assert.deepEqual(
        decodedTemplates.map((t) => t.category),
        cats.map(([, expected]) => expected),
      )
    })

    it("encodes export/import/trash DTPC requests with expected flags", () => {
      const dtpj = compilePublishedProjectBytes({ ...makeProjectFixture(), mode: "editor" })
      const expTrue = encodeProjectExportReq({ projectId: "p-1", convertDynamicToStatic: true })
      const expFalse = encodeProjectExportReq({ projectId: "p-1", convertDynamicToStatic: false })
      assert.equal(new TextDecoder().decode(expTrue.slice(4, 8)), "DTPC")
      assert.equal(new TextDecoder().decode(expFalse.slice(4, 8)), "DTPC")

      const impKeep = encodeProjectImportReq({ dtpjBytes: dtpj, restoreDynamicSources: true, name: "导入A" })
      const impStatic = encodeProjectImportReq({ dtpjBytes: dtpj, restoreDynamicSources: false })
      assert.equal(new TextDecoder().decode(impKeep.slice(4, 8)), "DTPC")
      assert.equal(new TextDecoder().decode(impStatic.slice(4, 8)), "DTPC")

      const trashEmpty = encodeProjectTrashActionReq({ action: "empty_trash" })
      assert.equal(new TextDecoder().decode(trashEmpty.slice(4, 8)), "DTPC")
    })
  })

  describe("M2: ProjectDialogs / Trash / Workspace / 5+1 Template SSR Probes", () => {
    it("BUG CHECK: ProjectDialogBody must NOT render duplicate export-dtpj or import-dtpj controls in footer", () => {
      const proj = makeProjectFixture()
      const exportHtml = renderToStaticMarkup(
        React.createElement(ProjectDialogBody, {
          action: { kind: "export-dtpj", project: proj },
          destinations: [],
          onClose: () => {},
          onSubmit: async () => {},
        }),
      )
      const exportMatches = exportHtml.match(/是否将动态数据源转换为静态数据源/g) ?? []
      assert.equal(
        exportMatches.length,
        1,
        `expected 1 static-snapshot checkbox in export-dtpj dialog, found ${exportMatches.length}`,
      )

      const importHtml = renderToStaticMarkup(
        React.createElement(ProjectDialogBody, {
          action: { kind: "import-dtpj" },
          destinations: [],
          onClose: () => {},
          onSubmit: async () => {},
        }),
      )
      const importInputMatches = importHtml.match(/id="import-project-name"/g) ?? []
      assert.equal(
        importInputMatches.length,
        1,
        `expected 1 import-project-name input in import-dtpj dialog, found ${importInputMatches.length}`,
      )
    })

    it("renders Workspace Trash view, soft-delete confirmation, and 5+1 categories", () => {
      const deletedProj = makeProjectFixture({
        id: "22222222-2222-4222-8222-222222222222",
        name: "回收站测试项目",
        deletedAt: "2026-12-18T01:00:00.000Z",
      })
      const tpl: ProjectTemplate = {
        id: "blank-3d",
        category: "twin",
        name: "3D空场景",
        description: "空3D场景",
        suggestedName: "未命名3D",
        scene: { view: "board", cuboids: [] },
        dtpjByteLength: 24576,
      }
      const trashHtml = renderToStaticMarkup(
        React.createElement(Workspace, {
          view: "trash",
          onViewChange: () => {},
          items: [],
          trashItems: [deletedProj],
          templates: [tpl],
          folderId: null,
          error: "",
          pending: false,
          onReload: () => {},
          onAction: () => {},
        }),
      )
      assert.match(trashHtml, /回收站/)
      assert.match(trashHtml, /清空/)
      assert.match(trashHtml, /恢复/)
      assert.match(trashHtml, /回收站测试项目/)

      const deleteDialogHtml = renderToStaticMarkup(
        React.createElement(ProjectDialogBody, {
          action: { kind: "delete", project: makeProjectFixture() },
          destinations: [],
          onClose: () => {},
          onSubmit: async () => {},
        }),
      )
      assert.match(deleteDialogHtml, /是否将该项目放入回收站\?/)

      const plazaHtml = renderToStaticMarkup(
        React.createElement(Workspace, {
          view: "plaza",
          onViewChange: () => {},
          items: [],
          trashItems: [],
          templates: [tpl],
          folderId: null,
          error: "",
          pending: false,
          onReload: () => {},
          onAction: () => {},
        }),
      )
      for (const label of ["全部", "大屏看板", "数字孪生", "物理和仿真", "GIS和地图", "BI报表看板"]) {
        assert.ok(plazaHtml.includes(label), `expected plaza category ${label}`)
      }
      assert.ok(plazaHtml.includes("24KB"))
    })
  })

  describe("M3: Wire Mapping, HTTP-SQL Parsers, Routing & Platform Connectors", () => {
    it("maps MySQL-wire, PostgreSQL-wire, HTTP-SQL, proprietary, and platform connectors accurately", () => {
      for (const mysqlWire of ["mysql", "mariadb", "tidb", "oceanbase", "starrocks", "doris", "polardb"]) {
        assert.equal(mapConnectorToDbKind(mysqlWire), "mysql")
        assert.equal(mapConnectorToDbKind(`connectors_${mysqlWire.toUpperCase()}`), "mysql")
      }
      for (const pgWire of ["postgresql", "pgsql", "postgres", "kingbase", "gaussdb", "highgo"]) {
        assert.equal(mapConnectorToDbKind(pgWire), "postgres")
        assert.equal(mapConnectorToDbKind(`connectors_${pgWire}`), "postgres")
      }
      for (const nonDtdf of [
        "clickhouse",
        "tdengine",
        "oracle",
        "dm",
        "hana",
        "sap-hana",
        "hive",
        "shentong",
        "oscar",
        "gbase8s",
        "presto",
        "shanhaibi-manager",
      ]) {
        assert.equal(mapConnectorToDbKind(nonDtdf), null)
      }
      assert.equal(isHttpSqlConnectorType("clickhouse"), true)
      assert.equal(isHttpSqlConnectorType("tdengine"), true)
      assert.equal(isProprietaryDbConnectorType("oracle"), true)
      assert.equal(isProprietaryDbConnectorType("dm8"), true)
      assert.equal(isPlatformConnectorType("shb-data-manager"), true)
      assert.equal(isPlatformConnectorType("washi-iot"), false)
      assert.equal(isPlatformConnectorType("wakestone"), false)
      assert.equal(isPlatformConnectorType("banban-lowcode"), false)
      assert.equal(isPlatformConnectorType("nocode-data"), false)
      assert.equal(getConnectorProtocolBadge("starrocks").kind, "mysql-wire")
      assert.equal(getConnectorProtocolBadge("kingbase").kind, "postgres-wire")
      assert.equal(getConnectorProtocolBadge("clickhouse").kind, "http-sql")
      assert.equal(getConnectorProtocolBadge("oracle").kind, "proprietary-bridge")
      assert.equal(getConnectorProtocolBadge("shb-data-manager").kind, "platform")
      assert.equal(getConnectorMeta("doris").defaultPort, 9030)
    })

    it("parses ClickHouse JSONCompact, JSON, JSONEachRow, empty rows, and JSON exception", () => {
      // FORMAT JSONCompact
      const compact = parseClickHouseResponse(
        {
          meta: [{ name: "id", type: "UInt64" }, { name: "name", type: "String" }],
          data: [[1, "alpha"], [2, null]],
        },
        "",
        "metrics",
      )
      assert.deepEqual(compact.columns, ["id", "name"])
      assert.deepEqual(compact.rows, [
        { id: 1, name: "alpha" },
        { id: 2, name: null },
      ])

      // FORMAT JSON
      const jsonFmt = parseClickHouseResponse(
        {
          meta: [{ name: "ts" }, { name: "v" }],
          data: [{ ts: "2026-01-01", v: 12.5 }],
        },
        "",
      )
      assert.deepEqual(jsonFmt.columns, ["ts", "v"])
      assert.deepEqual(jsonFmt.rows, [{ ts: "2026-01-01", v: 12.5 }])

      // FORMAT JSONEachRow
      const eachRow = parseClickHouseResponse(
        undefined,
        '{"id":1,"ok":true}\n{"id":2,"ok":false}\n',
      )
      assert.deepEqual(eachRow.columns, ["id", "ok"])
      assert.equal(eachRow.rows.length, 2)

      // Empty rows preserving meta columns
      const emptyRows = parseClickHouseResponse(
        { meta: [{ name: "a" }, { name: "b" }], data: [] },
        "",
      )
      assert.deepEqual(emptyRows.columns, ["a", "b"])
      assert.deepEqual(emptyRows.rows, [])

      // Exception field throws
      assert.throws(
        () => parseClickHouseResponse({ exception: "Code: 62. DB::Exception: Syntax error" }, ""),
        /DB::Exception/,
      )
    })

    it("BUG CHECK: ClickHouse single-line JSONCompact rawText (rawData=undefined) and plain-text DB::Exception", () => {
      // 1. If ClickHouse returns text/plain or rawData=undefined with JSONCompact single-line JSON
      const rawSingleLine = JSON.stringify({
        meta: [{ name: "id" }, { name: "val" }],
        data: [[10, "ok"]],
      })
      const parsed = parseClickHouseResponse(undefined, rawSingleLine, "ch_tbl")
      assert.deepEqual(
        parsed.columns,
        ["id", "val"],
        `expected parsed columns ["id", "val"], got ${JSON.stringify(parsed.columns)}`,
      )

      // 2. Plain-text DB::Exception error returned in rawText should throw instead of returning empty table
      assert.throws(
        () =>
          parseClickHouseResponse(
            undefined,
            "Code: 62. DB::Exception: Syntax error: failed at position 1: DROP",
          ),
        /DB::Exception|Syntax error/,
      )
    })

    it("BUG CHECK: ClickHouse with source.endpoint set must NOT bypass runClickHouseHttpSql via bridgeUrl", async () => {
      const capturedProxyReqs: ReturnType<typeof decodeDataProxyRequest>[] = []
      const origFetch = globalThis.fetch
      try {
        globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
          const reqBytes = new Uint8Array(init?.body as ArrayBuffer)
          const proxyReq = decodeDataProxyRequest(reqBytes)
          capturedProxyReqs.push(proxyReq)
          const dtdfResp = encodeDataProxyResponse({
            status: 200,
            headers: { "content-type": "application/json" },
            bodyJson: { meta: [{ name: "v" }], data: [[42]] },
            bodyText: JSON.stringify({ meta: [{ name: "v" }], data: [[42]] }),
            elapsedMs: 1,
          })
          return new Response(toArrayBuffer(dtdfResp), {
            status: 200,
            headers: { "Content-Type": "application/x-flatbuffers" },
          })
        }) as typeof fetch

        const res = await executeDataSource({
          id: "ds-ch-ep",
          name: "ch",
          type: "clickhouse",
          connectorType: "clickhouse",
          endpoint: "http://127.0.0.1:8123/",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
          config: {
            mode: "sql",
            sql: "SELECT 42 AS v",
          },
        })
        assert.equal(res.error, undefined)
        const sentBody = String(capturedProxyReqs[0]?.body ?? "")
        assert.ok(
          sentBody.includes("SELECT 42 AS v") && sentBody.includes("FORMAT JSONCompact"),
          `expected raw SQL with FORMAT JSONCompact sent to ClickHouse, got body=${sentBody}`,
        )
      } finally {
        globalThis.fetch = origFetch
      }
    })

    it("BUG CHECK: ClickHouse / TDengine HTTP-SQL path must reject non-readonly SQL (DROP/INSERT/DELETE)", async () => {
      const origFetch = globalThis.fetch
      let fetchedCount = 0
      try {
        globalThis.fetch = (async () => {
          fetchedCount += 1
          const dtdfResp = encodeDataProxyResponse({
            status: 200,
            headers: { "content-type": "application/json" },
            bodyJson: { meta: [], data: [] },
            elapsedMs: 1,
          })
          return new Response(toArrayBuffer(dtdfResp), {
            status: 200,
            headers: { "Content-Type": "application/x-flatbuffers" },
          })
        }) as typeof fetch

        const chRes = await executeDataSource({
          id: "ds-ch-drop",
          name: "ch-drop",
          type: "clickhouse",
          connectorType: "clickhouse",
          endpoint: "",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
          config: {
            host: "127.0.0.1",
            port: 8123,
            mode: "sql",
            sql: "DROP TABLE critical_prod_table",
          },
        })
        assert.ok(chRes.error, "expected ClickHouse DROP TABLE to be blocked by readonly SQL guard")
        assert.equal(fetchedCount, 0, "blocked SQL must never reach upstream HTTP fetch")

        // TDengine mutating SQL and CTE write bypasses must also be blocked without network fetch
        const tdRes = await executeDataSource({
          id: "ds-td-del",
          name: "td-del",
          type: "tdengine",
          connectorType: "tdengine",
          endpoint: "",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
          config: {
            host: "127.0.0.1",
            port: 6041,
            mode: "sql",
            sql: "WITH x AS (DELETE FROM meters) SELECT * FROM x",
          },
        })
        assert.ok(tdRes.error, "expected TDengine CTE DELETE to be blocked by readonly SQL guard")
        assert.equal(fetchedCount, 0, "blocked TDengine SQL must never reach upstream HTTP fetch")
      } finally {
        globalThis.fetch = origFetch
      }
    })

    it("enforces appendClickHouseFormat comment/semicolon boundaries, HTTP-SQL guard bypasses, and mid-stream exceptions", () => {
      // 1. appendClickHouseFormat preserves trailing comments without commenting out FORMAT JSONCompact
      assert.equal(
        appendClickHouseFormat("SELECT 1 -- note"),
        "SELECT 1 -- note\nFORMAT JSONCompact",
      )
      assert.equal(
        appendClickHouseFormat("SELECT 1; -- trailing"),
        "SELECT 1 -- trailing\nFORMAT JSONCompact",
      )
      assert.equal(
        appendClickHouseFormat("SELECT 1 FORMAT JSONEachRow;"),
        "SELECT 1 FORMAT JSONEachRow",
      )
      assert.equal(
        appendClickHouseFormat("SELECT 'FORMAT' AS col"),
        "SELECT 'FORMAT' AS col\nFORMAT JSONCompact",
      )

      // 2. assertReadOnlyHttpSql blocks multi-statement, CTE write, EXPLAIN, PRAGMA, SYSTEM RELOAD, conditional comments
      for (const dangerous of [
        "INSERT INTO t VALUES (1)",
        "WITH c AS (UPDATE t SET a=1) SELECT * FROM c",
        "SELECT 1; DROP TABLE t",
        "SELECT 1;;",
        "SELECT /*!; DROP TABLE t */ 1",
        "EXPLAIN SELECT 1",
        "PRAGMA table_info('t')",
        "SYSTEM RELOAD DICTIONARY d",
        "ALTER TABLE t ADD COLUMN c Int32",
      ]) {
        assert.throws(
          () => assertReadOnlyHttpSql(dangerous),
          `expected assertReadOnlyHttpSql to reject: ${dangerous}`,
        )
      }
      for (const safe of [
        "SELECT * FROM system.tables LIMIT 10",
        "SELECT REPLACE('abc', 'a', 'b') AS r",
        "WITH cte AS (SELECT 1 AS n) SELECT * FROM cte;",
        "SHOW TABLES",
        "DESCRIBE TABLE system.tables",
      ]) {
        assert.doesNotThrow(
          () => assertReadOnlyHttpSql(safe),
          `expected assertReadOnlyHttpSql to allow: ${safe}`,
        )
      }

      // 3. Mid-stream ClickHouse JSONEachRow + DB::Exception throws instead of silently returning empty
      assert.throws(
        () =>
          parseClickHouseResponse(
            undefined,
            '{"a":1}\nCode: 241. DB::Exception: Memory limit (for query) exceeded',
          ),
        /DB::Exception/,
      )
    })

    it("parses TDengine v2/v3 /rest/sql responses, empty rows, and non-zero code errors", () => {
      // v2 response
      const v2 = parseTdengineResponse(
        {
          status: "succ",
          head: ["ts", "temp"],
          column_meta: [["ts", 9, 8], ["temp", 6, 4]],
          data: [["2026-12-18 00:00:00.000", 23.5]],
          rows: 1,
        },
        "",
        "sensors",
      )
      assert.deepEqual(v2.columns, ["ts", "temp"])
      assert.deepEqual(v2.rows, [{ ts: "2026-12-18 00:00:00.000", temp: 23.5 }])

      // v3 response
      const v3 = parseTdengineResponse(
        {
          code: 0,
          column_meta: [["ts", "TIMESTAMP", 8], ["val", "INT", 4]],
          data: [["2026-12-18T00:00:00Z", 99]],
          rows: 1,
        },
        "",
      )
      assert.deepEqual(v3.columns, ["ts", "val"])
      assert.deepEqual(v3.rows, [{ ts: "2026-12-18T00:00:00Z", val: 99 }])

      // Empty data with column_meta
      const empty = parseTdengineResponse(
        {
          code: 0,
          column_meta: [["ts", "TIMESTAMP", 8]],
          data: [],
        },
        "",
      )
      assert.deepEqual(empty.columns, ["ts"])
      assert.deepEqual(empty.rows, [])

      // Non-zero code throws desc
      assert.throws(
        () => parseTdengineResponse({ code: 9730, desc: "Table does not exist" }, ""),
        /Table does not exist/,
      )
      assert.throws(
        () => parseTdengineResponse({ status: "error", code: 512 }, ""),
        /512/,
      )
    })

    it("renders dedicated PlatformConnectorForm and extended DB forms cleanly", () => {
      for (const platform of ["shb-data-manager"] as const) {
        const html = renderToStaticMarkup(
          React.createElement(ConnectorFormBody, {
            connectorType: platform,
            projectId: "11111111-1111-4111-8111-111111111111",
            projectParams: [],
            connectionHistory: [],
            onUpdateConnectionHistory: () => {},
            onConfirm: () => {},
            onCancel: () => {},
          }),
        )
        assert.ok(html.includes("platform-connector-form-"), `expected PlatformConnectorForm for ${platform}`)
        assert.ok(html.includes("BOUNDARY_LOCAL_EQUIV"), `expected boundary note for ${platform}`)
        assert.ok(!html.includes("db-connector-form-"), `${platform} must not fall back to DatabaseConnectorForm`)
      }

      const directPlatform = renderToStaticMarkup(
        React.createElement(PlatformConnectorForm, {
          connectorType: "shanhaibi-manager",
          projectId: "11111111-1111-4111-8111-111111111111",
          projectParams: [],
          connectionHistory: [],
          onUpdateConnectionHistory: () => {},
          onConfirm: () => {},
          onCancel: () => {},
          onToast: () => {},
        }),
      )
      assert.ok(directPlatform.includes("数据集 ID"))

      for (const db of ["mariadb", "tidb", "starrocks", "kingbase", "clickhouse", "tdengine", "oracle"] as const) {
        const html = renderToStaticMarkup(
          React.createElement(DatabaseConnectorForm, {
            connectorType: db,
            projectId: "11111111-1111-4111-8111-111111111111",
            projectParams: [],
            connectionHistory: [],
            onUpdateConnectionHistory: () => {},
            onConfirm: () => {},
            onCancel: () => {},
            onToast: () => {},
          }),
        )
        assert.ok(html.includes(`db-connector-form-${db}`))
      }
    })
  })
})
