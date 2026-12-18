import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { Builder, ByteBuffer } from "flatbuffers"

import {
  DTDF_CORRUPT_PARSE_ERROR,
  decodeDataFeedPayload,
  decodeDataParseResponse,
  decodeDataProxyRequest,
  decodeDataProxyResponse,
  decodeDataStreamFrame,
  decodeDbConnectResponse,
  decodeDbQueryResponse,
  decodeWebhookPollResponse,
  encodeDataParseRequest,
  encodeDataProxyRequest,
  encodeDataProxyResponse,
  encodeDataStreamFrame,
  encodeDataValueT,
  encodeDbConnectRequest,
  encodeDbQueryRequest,
  encodeWebhookPollRequest,
} from "@/lib/dataFeedWire"
import {
  DataFeedEnvelope,
  DataFeedEnvelopeT,
  DataFeedKind,
  DataParsedTableT,
  DataParseFormat,
  DataParseRequestMsg,
  DataParseResponseMsgT,
  DataProxyResponseMsg,
  DataRowT,
  DataValue,
  DataValueKind,
  DataValueT,
  DbAuthMode,
  DbConnectRequest,
  DbConnectResponseT,
  DbKind,
  DbQueryMode,
  DbQueryRequest,
  DbQueryResponseT,
  DbTableInfoT,
  WebhookPollRequest,
  WebhookPollResponseT,
} from "@/lib/generated/data-feed/data_feed"

describe("M1 DTDF extended wire bindings", () => {
  it("encodes DataParseFormat.Xls and decodes multi-sheet DataParseResponseMsg.tables", () => {
    const xlsReq = encodeDataParseRequest({
      format: "xls",
      filename: "legacy.xls",
      contentBytes: new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
      headerRow: true,
    })
    const reqEnv = DataFeedEnvelope.getRootAsDataFeedEnvelope(new ByteBuffer(xlsReq))
    assert.equal(reqEnv.kind(), DataFeedKind.ParseRequest)
    const parseReq: DataParseRequestMsg | null = reqEnv.parseRequest()
    assert.ok(parseReq)
    assert.equal(parseReq.format(), DataParseFormat.Xls)
    assert.equal(parseReq.filename(), "legacy.xls")

    const sheet1 = new DataParsedTableT(
      ["Sheet1", "Sheet2"],
      "Sheet1",
      ["region", "amount"],
      [
        new DataRowT([
          new DataValueT(DataValueKind.Text, false, 0n, 0, "华东"),
          new DataValueT(DataValueKind.Int, false, 120n),
        ]),
      ],
      "Sheet1",
    )
    const sheet2 = new DataParsedTableT(
      ["Sheet1", "Sheet2"],
      "Sheet2",
      ["metric", "score"],
      [
        new DataRowT([
          new DataValueT(DataValueKind.Text, false, 0n, 0, "cpu"),
          new DataValueT(DataValueKind.Float, false, 0n, 98.5),
        ]),
      ],
      "Sheet2",
    )
    const env = new DataFeedEnvelopeT(
      DataFeedKind.ParseResponse,
      null,
      null,
      null,
      new DataParseResponseMsgT(sheet1, [sheet1, sheet2]),
    )
    const builder = new Builder(512)
    DataFeedEnvelope.finishDataFeedEnvelopeBuffer(builder, env.pack(builder))

    const decoded = decodeDataParseResponse(builder.asUint8Array())
    assert.equal(decoded.tableName, "Sheet1")
    assert.deepEqual(decoded.sheets, ["Sheet1", "Sheet2"])
    assert.equal(decoded.tables?.length, 2)
    assert.equal(decoded.tables?.[0]?.tableName, "Sheet1")
    assert.equal(decoded.tables?.[0]?.rows[0]?.amount, 120)
    assert.equal(decoded.tables?.[1]?.tableName, "Sheet2")
    assert.equal(decoded.tables?.[1]?.rows[0]?.score, 98.5)
  })

  it("roundtrips DbConnectRequestT and DbConnectResponseT", () => {
    const reqBytes = encodeDbConnectRequest({
      kind: "postgres",
      host: "127.0.0.1",
      port: 5432,
      username: "postgres",
      password: "secret",
      database: "analytics",
      schema: "public",
      charset: "utf8",
      ssl: true,
      authMode: "password",
    })
    const reqEnv = DataFeedEnvelope.getRootAsDataFeedEnvelope(new ByteBuffer(reqBytes))
    assert.equal(reqEnv.kind(), DataFeedKind.DbConnectRequest)
    const req: DbConnectRequest | null = reqEnv.dbConnectRequest()
    assert.ok(req)
    assert.equal(req.kind(), DbKind.Postgres)
    assert.equal(req.host(), "127.0.0.1")
    assert.equal(req.port(), 5432)
    assert.equal(req.schema(), "public")
    assert.equal(req.ssl(), true)
    assert.equal(req.authMode(), DbAuthMode.Password)

    const respMsg = new DbConnectResponseT(
      true,
      ["analytics", "postgres"],
      ["public", "reporting"],
      [new DbTableInfoT("sensors", "table"), new DbTableInfoT("v_summary", "view")],
      "连接成功",
    )
    const respEnv = new DataFeedEnvelopeT(
      DataFeedKind.DbConnectResponse,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      respMsg,
    )
    const builder = new Builder(512)
    DataFeedEnvelope.finishDataFeedEnvelopeBuffer(builder, respEnv.pack(builder))

    const decoded = decodeDbConnectResponse(builder.asUint8Array())
    assert.equal(decoded.ok, true)
    assert.deepEqual(decoded.databases, ["analytics", "postgres"])
    assert.deepEqual(decoded.schemas, ["public", "reporting"])
    assert.deepEqual(decoded.tables, [
      { name: "sensors", kind: "table" },
      { name: "v_summary", kind: "view" },
    ])
    assert.equal(decoded.message, "连接成功")
  })

  it("roundtrips DbQueryRequestT and DbQueryResponseT", () => {
    const reqBytes = encodeDbQueryRequest({
      kind: "influxdb",
      host: "http://127.0.0.1:8086",
      port: 8086,
      deployment: "OSS",
      influxVersion: "InfluxDB 2",
      org: "whale",
      token: "tok-xyz",
      authMode: "token",
      mode: "flux",
      sql: 'from(bucket: "metrics") |> range(start: {range:-1h})',
      params: { range: "-6h" },
      maxRows: 500,
    })
    const reqEnv = DataFeedEnvelope.getRootAsDataFeedEnvelope(new ByteBuffer(reqBytes))
    assert.equal(reqEnv.kind(), DataFeedKind.DbQueryRequest)
    const req: DbQueryRequest | null = reqEnv.dbQueryRequest()
    assert.ok(req)
    assert.equal(req.kind(), DbKind.Influxdb)
    assert.equal(req.mode(), DbQueryMode.Flux)
    assert.equal(req.authMode(), DbAuthMode.Token)
    assert.equal(req.org(), "whale")
    assert.equal(req.paramsLength(), 1)
    assert.equal(req.params(0)?.name(), "range")
    assert.equal(req.params(0)?.value(), "-6h")
    assert.equal(req.maxRows(), 500)

    const resultTbl = new DataParsedTableT(
      ["flux_result"],
      "flux_result",
      ["_measurement", "_value"],
      [
        new DataRowT([
          new DataValueT(DataValueKind.Text, false, 0n, 0, "cpu"),
          new DataValueT(DataValueKind.Float, false, 0n, 42.25),
        ]),
      ],
      "flux_result",
    )
    const respEnv = new DataFeedEnvelopeT(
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
      new DbQueryResponseT([resultTbl], 15n, ["truncated"]),
    )
    const builder = new Builder(512)
    DataFeedEnvelope.finishDataFeedEnvelopeBuffer(builder, respEnv.pack(builder))

    const decoded = decodeDbQueryResponse(builder.asUint8Array())
    assert.equal(decoded.elapsedMs, 15)
    assert.deepEqual(decoded.warnings, ["truncated"])
    assert.equal(decoded.tables.length, 1)
    assert.equal(decoded.tables[0]?.tableName, "flux_result")
    assert.equal(decoded.tables[0]?.rows[0]?._value, 42.25)
  })

  it("roundtrips WebhookPollRequestT and WebhookPollResponseT", () => {
    const reqBytes = encodeWebhookPollRequest({
      projectId: "11111111-1111-4111-8111-111111111111",
      channel: "sensor_feed",
      clear: true,
      maxRows: 50,
    })
    const reqEnv = DataFeedEnvelope.getRootAsDataFeedEnvelope(new ByteBuffer(reqBytes))
    assert.equal(reqEnv.kind(), DataFeedKind.WebhookPollRequest)
    const req: WebhookPollRequest | null = reqEnv.webhookPollRequest()
    assert.ok(req)
    assert.equal(req.projectId(), "11111111-1111-4111-8111-111111111111")
    assert.equal(req.channel(), "sensor_feed")
    assert.equal(req.clear(), true)
    assert.equal(req.maxRows(), 50)

    const tbl = new DataParsedTableT(
      ["table"],
      "table",
      ["id", "temp"],
      [
        new DataRowT([
          new DataValueT(DataValueKind.Text, false, 0n, 0, "dev-1"),
          new DataValueT(DataValueKind.Float, false, 0n, 29.5),
        ]),
      ],
      "table",
    )
    const respEnv = new DataFeedEnvelopeT(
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
      new WebhookPollResponseT([encodeDataValueT({ id: "dev-1", temp: 29.5 })], [tbl], 3n),
    )
    const builder = new Builder(512)
    DataFeedEnvelope.finishDataFeedEnvelopeBuffer(builder, respEnv.pack(builder))

    const decoded = decodeWebhookPollResponse(builder.asUint8Array())
    assert.equal(decoded.totalReceived, 3)
    assert.deepEqual(decoded.events, [{ id: "dev-1", temp: 29.5 }])
    assert.equal(decoded.tables.length, 1)
    assert.equal(decoded.tables[0]?.tableName, "table")
    assert.equal(decoded.tables[0]?.rows[0]?.temp, 29.5)
  })

  it("rejects corrupt DTDF-magic FlatBuffers envelopes and decodes valid payloads", () => {
    const corruptVectors = [
      new Uint8Array([0, 0, 0, 0, 0x44, 0x54, 0x44, 0x46]),
      new Uint8Array([0x7f, 0x7f, 0x7f, 0x7f, 0x44, 0x54, 0x44, 0x46, 0xff, 0xff, 0xff, 0xff]),
      new Uint8Array([8, 0, 0, 0, 0x44, 0x54, 0x44, 0x46, 0, 0, 0, 0, 0, 0, 0, 0]),
      new Uint8Array([8, 0, 0, 0, 0x44, 0x54, 0x44, 0x46, 0xfc, 0xff, 0xff, 0xff, 4, 0, 4, 0]),
    ]
    for (const vec of corruptVectors) {
      assert.throws(() => decodeDataFeedPayload(vec), (err: unknown) => {
        assert.ok(err instanceof Error)
        assert.equal(err.message, DTDF_CORRUPT_PARSE_ERROR)
        return true
      })
      assert.throws(() => decodeDataProxyResponse(vec))
    }

    const wrappedCorruptProxy = encodeDataProxyResponse({
      status: 200,
      headers: { "content-type": "application/x-flatbuffers" },
      bodyBytes: corruptVectors[0],
      elapsedMs: 1,
    })
    assert.throws(() => decodeDataFeedPayload(wrappedCorruptProxy), (err: unknown) => {
      assert.ok(err instanceof Error)
      assert.equal(err.message, DTDF_CORRUPT_PARSE_ERROR)
      return true
    })

    const validProxy = encodeDataProxyResponse({
      status: 200,
      headers: { "content-type": "application/json" },
      bodyJson: { ok: true, count: 2 },
      elapsedMs: 4,
    })
    const decoded = decodeDataFeedPayload(validProxy)
    assert.deepEqual(decoded.data, { ok: true, count: 2 })
  })

  it("rejects tail-truncated encodeDataProxyResponse buffers across bodyText, bodyBytes, and bodyJson", () => {
    const samples: Array<{ label: string; buf: Uint8Array }> = [
      {
        label: "bodyText",
        buf: encodeDataProxyResponse({
          status: 200,
          headers: { "content-type": "text/plain" },
          bodyText: '{"ok":true,"message":"hello world"}',
          elapsedMs: 3,
        }),
      },
      {
        label: "bodyBytes(application/x-flatbuffers)",
        buf: encodeDataProxyResponse({
          status: 200,
          headers: { "content-type": "application/x-flatbuffers" },
          bodyBytes: new Uint8Array(64).fill(0x41),
          elapsedMs: 2,
        }),
      },
      {
        label: "bodyJson",
        buf: encodeDataProxyResponse({
          status: 200,
          headers: { "content-type": "application/json", "x-req": "abc-123" },
          bodyJson: {
            items: [
              { id: 1, name: "alpha", tags: ["a", "b"] },
              { id: 2, name: "beta", tags: ["c", "d"] },
            ],
          },
          elapsedMs: 5,
        }),
      },
    ]

    for (const { label, buf } of samples) {
      for (const ratio of [0.5, 0.7, 0.85]) {
        const truncated = buf.slice(0, Math.floor(buf.byteLength * ratio))
        assert.throws(
          () => decodeDataFeedPayload(truncated),
          (err: unknown) => {
            assert.ok(err instanceof Error, `${label}@${ratio}: expected Error, got ${String(err)}`)
            assert.equal(err.message, DTDF_CORRUPT_PARSE_ERROR, `${label}@${ratio}`)
            return true
          },
        )
        assert.throws(
          () => decodeDataProxyResponse(truncated),
          (err: unknown) => {
            assert.ok(err instanceof Error, `${label}@${ratio}: expected Error`)
            assert.equal(err.message, DTDF_CORRUPT_PARSE_ERROR, `${label}@${ratio}`)
            return true
          },
        )
      }
    }
  })

  it("rejects corrupt nested vector/string/subtable/cyclic pointers across all DTDF decoders", () => {
    const assertCorrupt = (fn: () => unknown, label: string) => {
      assert.throws(
        fn,
        (err: unknown) => {
          assert.ok(err instanceof Error, `${label}: expected Error`)
          assert.equal(err.message, DTDF_CORRUPT_PARSE_ERROR, label)
          return true
        },
        label,
      )
    }

    // 1. Corrupt ProxyResponse.bodyText pointer (relative offset & vtable slot)
    {
      const buf = encodeDataProxyResponse({
        status: 200,
        headers: { "content-type": "text/plain" },
        bodyText: '{"ok":true}',
        elapsedMs: 1,
      }).slice()
      const bb = new ByteBuffer(buf)
      const msg = DataFeedEnvelope.getRootAsDataFeedEnvelope(bb).proxyResponse()!
      const off = bb.__offset(msg.bb_pos, 10)
      bb.writeInt32(msg.bb_pos + off, 0x100000)
      assertCorrupt(() => decodeDataFeedPayload(buf), "ProxyResponse.bodyText rel offset")
      assertCorrupt(() => decodeDataProxyResponse(buf), "decodeDataProxyResponse bodyText rel offset")
    }

    // 2. Corrupt ProxyResponse.headers vector pointer & DataHeader.name string pointer
    {
      const buf = encodeDataProxyResponse({
        status: 200,
        headers: { "x-test": "abc" },
        bodyJson: { a: 1 },
        elapsedMs: 1,
      }).slice()
      const bb = new ByteBuffer(buf)
      const msg = DataFeedEnvelope.getRootAsDataFeedEnvelope(bb).proxyResponse()!
      const hVecOff = bb.__offset(msg.bb_pos, 6)
      const bufHeaderStr = buf.slice()
      const bbStr = new ByteBuffer(bufHeaderStr)
      const h0 = DataFeedEnvelope.getRootAsDataFeedEnvelope(bbStr).proxyResponse()!.headers(0)!
      const nameOff = bbStr.__offset(h0.bb_pos, 4)
      bbStr.writeInt32(h0.bb_pos + nameOff, 0x100000)
      assertCorrupt(() => decodeDataFeedPayload(bufHeaderStr), "ProxyResponse.headers[0].name")

      bb.writeInt32(msg.bb_pos + hVecOff, 0x100000)
      assertCorrupt(() => decodeDataFeedPayload(buf), "ProxyResponse.headers vector ptr")
    }

    // 3. Corrupt ProxyResponse.bodyBytes vector offset and vector length
    {
      const base = encodeDataProxyResponse({
        status: 200,
        headers: { "content-type": "application/x-flatbuffers" },
        bodyBytes: new Uint8Array([1, 2, 3, 4]),
        elapsedMs: 1,
      })

      const badVecOff = base.slice()
      const bb1 = new ByteBuffer(badVecOff)
      const msg1 = DataFeedEnvelope.getRootAsDataFeedEnvelope(bb1).proxyResponse()!
      const off1 = bb1.__offset(msg1.bb_pos, 8)
      bb1.writeInt32(msg1.bb_pos + off1, 0x100000)
      assertCorrupt(() => decodeDataFeedPayload(badVecOff), "ProxyResponse.bodyBytes vec offset")

      const badVecLen = base.slice()
      const bb2 = new ByteBuffer(badVecLen)
      const msg2 = DataFeedEnvelope.getRootAsDataFeedEnvelope(bb2).proxyResponse()!
      const off2 = bb2.__offset(msg2.bb_pos, 8)
      const vecPos2 = msg2.bb_pos + off2 + bb2.readInt32(msg2.bb_pos + off2)
      bb2.writeInt32(vecPos2, 0x100000)
      assertCorrupt(() => decodeDataFeedPayload(badVecLen), "ProxyResponse.bodyBytes vec length")

      const negVecLen = base.slice()
      const bb3 = new ByteBuffer(negVecLen)
      const msg3 = DataFeedEnvelope.getRootAsDataFeedEnvelope(bb3).proxyResponse()!
      const off3 = bb3.__offset(msg3.bb_pos, 8)
      const vecPos3 = msg3.bb_pos + off3 + bb3.readInt32(msg3.bb_pos + off3)
      bb3.writeInt32(vecPos3, -1)
      assertCorrupt(() => decodeDataFeedPayload(negVecLen), "ProxyResponse.bodyBytes negative len")
    }

    // 4. Corrupt nested DataValue.listVal[0] pointer & cyclic DataValue pointer (recursion guard)
    {
      const base = encodeDataProxyResponse({
        status: 200,
        headers: {},
        bodyJson: [{ k: 1 }],
        elapsedMs: 1,
      })

      const oobElem = base.slice()
      const bb1 = new ByteBuffer(oobElem)
      const bv1 = DataFeedEnvelope.getRootAsDataFeedEnvelope(bb1).proxyResponse()!.bodyValue()!
      const listOff1 = bb1.__offset(bv1.bb_pos, 16)
      const vecStart1 = bb1.__vector(bv1.bb_pos + listOff1)
      bb1.writeInt32(vecStart1, 0x100000)
      assertCorrupt(() => decodeDataFeedPayload(oobElem), "DataValue.listVal[0] OOB")

      const cyclic = base.slice()
      const bb2 = new ByteBuffer(cyclic)
      const bv2 = DataFeedEnvelope.getRootAsDataFeedEnvelope(bb2).proxyResponse()!.bodyValue()!
      const listOff2 = bb2.__offset(bv2.bb_pos, 16)
      const vecStart2 = bb2.__vector(bv2.bb_pos + listOff2)
      bb2.writeInt32(vecStart2, bv2.bb_pos - vecStart2)
      assertCorrupt(() => decodeDataFeedPayload(cyclic), "DataValue.listVal[0] cyclic recursion guard")
    }

    // 5. Corrupt DbQueryResponse.tables[0] and columns[0] pointers
    {
      const resultTbl = new DataParsedTableT(
        ["s1"],
        "s1",
        ["colA"],
        [new DataRowT([new DataValueT(DataValueKind.Int, false, 7n)])],
        "t1",
      )
      const respEnv = new DataFeedEnvelopeT(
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
        new DbQueryResponseT([resultTbl], 1n, ["warn1"]),
      )
      const builder = new Builder(256)
      DataFeedEnvelope.finishDataFeedEnvelopeBuffer(builder, respEnv.pack(builder))
      const base = builder.asUint8Array()

      const badTbl = base.slice()
      const bb1 = new ByteBuffer(badTbl)
      const q1 = DataFeedEnvelope.getRootAsDataFeedEnvelope(bb1).dbQueryResponse()!
      const tVecStart = bb1.__vector(q1.bb_pos + bb1.__offset(q1.bb_pos, 4))
      bb1.writeInt32(tVecStart, 0x100000)
      assertCorrupt(() => decodeDbQueryResponse(badTbl), "DbQueryResponse.tables[0] OOB")
      assertCorrupt(() => decodeDataFeedPayload(badTbl), "decodeDataFeedPayload DbQueryResponse.tables[0] OOB")

      const badColStr = base.slice()
      const bb2 = new ByteBuffer(badColStr)
      const tbl0 = DataFeedEnvelope.getRootAsDataFeedEnvelope(bb2).dbQueryResponse()!.tables(0)!
      const colVecStart = bb2.__vector(tbl0.bb_pos + bb2.__offset(tbl0.bb_pos, 8))
      bb2.writeInt32(colVecStart, 0x100000)
      assertCorrupt(() => decodeDbQueryResponse(badColStr), "DataParsedTable.columns[0] OOB")
    }

    // 6. Corrupt DbConnectResponse, WebhookPollResponse, DataStreamFrame, DataProxyRequest
    {
      const connEnv = new DataFeedEnvelopeT(
        DataFeedKind.DbConnectResponse,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        new DbConnectResponseT(true, ["db1"], ["public"], [new DbTableInfoT("users", "table")], "ok"),
      )
      const bConn = new Builder(256)
      DataFeedEnvelope.finishDataFeedEnvelopeBuffer(bConn, connEnv.pack(bConn))
      const connBuf = bConn.asUint8Array().slice()
      const bbConn = new ByteBuffer(connBuf)
      const cMsg = DataFeedEnvelope.getRootAsDataFeedEnvelope(bbConn).dbConnectResponse()!
      const dbVecStart = bbConn.__vector(cMsg.bb_pos + bbConn.__offset(cMsg.bb_pos, 6))
      bbConn.writeInt32(dbVecStart, 0x100000)
      assertCorrupt(() => decodeDbConnectResponse(connBuf), "DbConnectResponse.databases[0] OOB")

      const whEnv = new DataFeedEnvelopeT(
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
        new WebhookPollResponseT([encodeDataValueT({ a: 1 })], [], 1n),
      )
      const bWh = new Builder(256)
      DataFeedEnvelope.finishDataFeedEnvelopeBuffer(bWh, whEnv.pack(bWh))
      const whBuf = bWh.asUint8Array().slice()
      const bbWh = new ByteBuffer(whBuf)
      const wMsg = DataFeedEnvelope.getRootAsDataFeedEnvelope(bbWh).webhookPollResponse()!
      const evVecStart = bbWh.__vector(wMsg.bb_pos + bbWh.__offset(wMsg.bb_pos, 4))
      bbWh.writeInt32(evVecStart, 0x100000)
      assertCorrupt(() => decodeWebhookPollResponse(whBuf), "WebhookPollResponse.events[0] OOB")

      const frameBuf = encodeDataStreamFrame({
        sourceId: "ws-1",
        sequence: 1,
        timestampMs: 1000,
        mode: "replace",
        payload: { v: [10, 20] },
      }).slice()
      const bbFrame = new ByteBuffer(frameBuf)
      const fMsg = DataFeedEnvelope.getRootAsDataFeedEnvelope(bbFrame).streamFrame()!
      const pOff = bbFrame.__offset(fMsg.bb_pos, 14)
      bbFrame.writeInt32(fMsg.bb_pos + pOff, 0x100000)
      assertCorrupt(() => decodeDataStreamFrame(frameBuf), "DataStreamFrame.payload OOB")

      const reqBuf = encodeDataProxyRequest({
        url: "https://example.com/api",
        method: "POST",
        headers: { "x-a": "1" },
        body: "hello",
      }).slice()
      const bbReq = new ByteBuffer(reqBuf)
      const rMsg = DataFeedEnvelope.getRootAsDataFeedEnvelope(bbReq).proxyRequest()!
      const bOff = bbReq.__offset(rMsg.bb_pos, 12)
      bbReq.writeInt32(rMsg.bb_pos + bOff, 0x100000)
      assertCorrupt(() => decodeDataProxyRequest(reqBuf), "DataProxyRequest.bodyBytes OOB")
    }

    // 7. Valid nested DataValue & empty optional vectors decode cleanly with zero false rejections
    {
      const validDeep = encodeDataProxyResponse({
        status: 200,
        headers: {},
        bodyJson: { nested: [{ arr: [1, true, "ok", null, new Uint8Array([9, 8])] }] },
        parsedTable: { columns: ["id"], rows: [{ id: 42 }] },
        elapsedMs: 1,
      })
      const decoded = decodeDataFeedPayload(validDeep)
      assert.ok(decoded.data)
      assert.equal((decoded.data as { nested: Array<{ arr: unknown[] }> }).nested[0]?.arr[2], "ok")
    }
  })

  it("roundtrips valid 31/32-level nested Maps while rejecting depth > 64 linear DataValue chains", () => {
    const buildNestedMap = (levels: number): Record<string, unknown> => {
      let obj: Record<string, unknown> = { v: 1 }
      for (let i = 0; i < levels - 1; i += 1) {
        obj = { k: obj }
      }
      return obj
    }
    const readLeaf = (obj: unknown, levels: number): unknown => {
      let cur = obj as Record<string, unknown>
      for (let i = 0; i < levels - 1; i += 1) {
        cur = cur.k as Record<string, unknown>
      }
      return cur.v
    }

    for (const levels of [31, 32]) {
      const nested = buildNestedMap(levels)

      const proxyJsonBuf = encodeDataProxyResponse({
        status: 200,
        headers: { "content-type": "application/json" },
        bodyJson: nested,
        elapsedMs: 1,
      })
      const decodedProxyJson = decodeDataProxyResponse(proxyJsonBuf)
      assert.equal(readLeaf(decodedProxyJson.bodyJson, levels), 1, `ProxyResponse.bodyJson depth=${levels}`)
      assert.equal(
        readLeaf(decodeDataFeedPayload(proxyJsonBuf).data, levels),
        1,
        `decodeDataFeedPayload(bodyJson) depth=${levels}`,
      )

      const proxyTableBuf = encodeDataProxyResponse({
        status: 200,
        headers: {},
        parsedTable: { columns: ["payload"], rows: [{ payload: nested }] },
        elapsedMs: 1,
      })
      const decodedProxyTable = decodeDataProxyResponse(proxyTableBuf)
      assert.equal(
        readLeaf(decodedProxyTable.parsedTable?.rows[0]?.payload, levels),
        1,
        `ProxyResponse.parsedTable depth=${levels}`,
      )
      assert.equal(
        readLeaf(
          (decodeDataFeedPayload(proxyTableBuf).data as { rows: Array<{ payload: unknown }> }).rows[0]?.payload,
          levels,
        ),
        1,
        `decodeDataFeedPayload(parsedTable) depth=${levels}`,
      )

      const frameBuf = encodeDataStreamFrame({
        sourceId: "ws-deep",
        sequence: 1,
        timestampMs: 100,
        mode: "replace",
        payload: nested,
      })
      const decodedFrame = decodeDataStreamFrame(frameBuf)
      assert.equal(readLeaf(decodedFrame.payload, levels), 1, `StreamFrame.payload depth=${levels}`)
      assert.equal(
        readLeaf(decodeDataFeedPayload(frameBuf).data, levels),
        1,
        `decodeDataFeedPayload(StreamFrame) depth=${levels}`,
      )

      const whEnv = new DataFeedEnvelopeT(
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
        new WebhookPollResponseT([encodeDataValueT(nested)], [], 1n),
      )
      const bWh = new Builder(4096)
      DataFeedEnvelope.finishDataFeedEnvelopeBuffer(bWh, whEnv.pack(bWh))
      const decodedWh = decodeWebhookPollResponse(bWh.asUint8Array())
      assert.equal(readLeaf(decodedWh.events[0], levels), 1, `WebhookPollResponse.events[0] depth=${levels}`)
    }

    // Linear DataValue chain of depth 65 (> MAX_FLATBUFFERS_DEPTH = 64) still rejects
    const builder = new Builder(4096)
    DataValue.startDataValue(builder)
    DataValue.addKind(builder, DataValueKind.Int)
    DataValue.addIntVal(builder, 7n)
    let node = DataValue.endDataValue(builder)
    for (let i = 0; i < 65; i += 1) {
      const vec = DataValue.createListValVector(builder, [node])
      DataValue.startDataValue(builder)
      DataValue.addKind(builder, DataValueKind.List)
      DataValue.addListVal(builder, vec)
      node = DataValue.endDataValue(builder)
    }
    DataProxyResponseMsg.startDataProxyResponseMsg(builder)
    DataProxyResponseMsg.addStatus(builder, 200)
    DataProxyResponseMsg.addBodyValue(builder, node)
    const msg = DataProxyResponseMsg.endDataProxyResponseMsg(builder)
    DataFeedEnvelope.startDataFeedEnvelope(builder)
    DataFeedEnvelope.addKind(builder, DataFeedKind.ProxyResponse)
    DataFeedEnvelope.addProxyResponse(builder, msg)
    DataFeedEnvelope.finishDataFeedEnvelopeBuffer(builder, DataFeedEnvelope.endDataFeedEnvelope(builder))

    assert.throws(
      () => decodeDataFeedPayload(builder.asUint8Array()),
      (err: unknown) => err instanceof Error && err.message === DTDF_CORRUPT_PARSE_ERROR,
    )
  })

  it("rejects shared-subtable DAG amplification quickly while decoding realistic large tables cleanly", () => {
    const buildSharedDagBuffer = (depth: number): Uint8Array => {
      const builder = new Builder(2048)
      DataValue.startDataValue(builder)
      DataValue.addKind(builder, DataValueKind.Int)
      DataValue.addIntVal(builder, 1n)
      let node = DataValue.endDataValue(builder)
      for (let i = 0; i < depth; i += 1) {
        const vec = DataValue.createListValVector(builder, [node, node])
        DataValue.startDataValue(builder)
        DataValue.addKind(builder, DataValueKind.List)
        DataValue.addListVal(builder, vec)
        node = DataValue.endDataValue(builder)
      }
      DataProxyResponseMsg.startDataProxyResponseMsg(builder)
      DataProxyResponseMsg.addStatus(builder, 200)
      DataProxyResponseMsg.addBodyValue(builder, node)
      const msg = DataProxyResponseMsg.endDataProxyResponseMsg(builder)
      DataFeedEnvelope.startDataFeedEnvelope(builder)
      DataFeedEnvelope.addKind(builder, DataFeedKind.ProxyResponse)
      DataFeedEnvelope.addProxyResponse(builder, msg)
      DataFeedEnvelope.finishDataFeedEnvelopeBuffer(builder, DataFeedEnvelope.endDataFeedEnvelope(builder))
      return builder.asUint8Array()
    }

    for (const dagDepth of [22, 30, 64]) {
      const dagBuf = buildSharedDagBuffer(dagDepth)
      const started = performance.now()
      assert.throws(
        () => decodeDataFeedPayload(dagBuf),
        (err: unknown) => err instanceof Error && err.message === DTDF_CORRUPT_PARSE_ERROR,
      )
      const elapsed = performance.now() - started
      assert.ok(elapsed < 250, `DAG depth=${dagDepth} should fail fast, took ${elapsed.toFixed(1)}ms`)
    }

    // Shared subtree valid on shallow branch (depth=1+40<=64) but exceeding 64 on deep branch (depth=30+40=70>64)
    {
      const builder = new Builder(2048)
      DataValue.startDataValue(builder)
      DataValue.addKind(builder, DataValueKind.Int)
      DataValue.addIntVal(builder, 9n)
      let shared = DataValue.endDataValue(builder)
      for (let i = 0; i < 40; i += 1) {
        const vec = DataValue.createListValVector(builder, [shared])
        DataValue.startDataValue(builder)
        DataValue.addKind(builder, DataValueKind.List)
        DataValue.addListVal(builder, vec)
        shared = DataValue.endDataValue(builder)
      }
      let deepBranch = shared
      for (let i = 0; i < 29; i += 1) {
        const vec = DataValue.createListValVector(builder, [deepBranch])
        DataValue.startDataValue(builder)
        DataValue.addKind(builder, DataValueKind.List)
        DataValue.addListVal(builder, vec)
        deepBranch = DataValue.endDataValue(builder)
      }
      const rootVec = DataValue.createListValVector(builder, [shared, deepBranch])
      DataValue.startDataValue(builder)
      DataValue.addKind(builder, DataValueKind.List)
      DataValue.addListVal(builder, rootVec)
      const rootNode = DataValue.endDataValue(builder)

      DataProxyResponseMsg.startDataProxyResponseMsg(builder)
      DataProxyResponseMsg.addStatus(builder, 200)
      DataProxyResponseMsg.addBodyValue(builder, rootNode)
      const msg = DataProxyResponseMsg.endDataProxyResponseMsg(builder)
      DataFeedEnvelope.startDataFeedEnvelope(builder)
      DataFeedEnvelope.addKind(builder, DataFeedKind.ProxyResponse)
      DataFeedEnvelope.addProxyResponse(builder, msg)
      DataFeedEnvelope.finishDataFeedEnvelopeBuffer(builder, DataFeedEnvelope.endDataFeedEnvelope(builder))

      assert.throws(
        () => decodeDataFeedPayload(builder.asUint8Array()),
        (err: unknown) => err instanceof Error && err.message === DTDF_CORRUPT_PARSE_ERROR,
      )
    }

    // Realistic large table (2,000 rows x 8 columns = 16,000 cells) decodes cleanly
    {
      const cols = ["c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7"]
      const rows = Array.from({ length: 2000 }, (_, r) => ({
        c0: r,
        c1: `row-${r}`,
        c2: r * 1.5,
        c3: r % 2 === 0,
        c4: "ok",
        c5: r + 1,
        c6: "east",
        c7: 100,
      }))
      const largeBuf = encodeDataProxyResponse({
        status: 200,
        headers: {},
        parsedTable: { columns: cols, rows },
        elapsedMs: 12,
      })
      const decoded = decodeDataFeedPayload(largeBuf)
      const tbl = decoded.data as { columns: string[]; rows: Array<Record<string, unknown>> }
      assert.equal(tbl.columns.length, 8)
      assert.equal(tbl.rows.length, 2000)
      assert.equal(tbl.rows[1999]?.c1, "row-1999")
    }
  })

  it("rejects DataFeedEnvelope union slots overflowing tableSize", () => {
    const buildOverflowingEnvelope = (kind: DataFeedKind, slot: number): Uint8Array => {
      const buf = new Uint8Array(96)
      const dv = new DataView(buf.buffer)
      const envPos = 40
      const vtablePos = 8
      const vtableSize = slot + 2
      const subPos = 64
      const subVtablePos = 56

      dv.setUint32(0, envPos, true)
      buf[4] = 0x44 // D
      buf[5] = 0x54 // T
      buf[6] = 0x44 // D
      buf[7] = 0x46 // F

      // Envelope vtable: tableSize = 6, kind at offset 4, union slot at offset 5 (spills past tableSize=6)
      dv.setUint16(vtablePos, vtableSize, true)
      dv.setUint16(vtablePos + 2, 6, true)
      dv.setUint16(vtablePos + 4, 4, true)
      dv.setUint16(vtablePos + slot, 5, true)

      dv.setInt32(envPos, envPos - vtablePos, true)
      buf[envPos + 4] = kind
      dv.setInt32(envPos + 5, subPos - (envPos + 5), true)

      // Minimal valid subtable at subPos = 64
      dv.setUint16(subVtablePos, 4, true)
      dv.setUint16(subVtablePos + 2, 4, true)
      dv.setInt32(subPos, subPos - subVtablePos, true)

      return buf
    }

    const cases: Array<{ kind: DataFeedKind; slot: number; fn: (b: Uint8Array) => unknown }> = [
      { kind: DataFeedKind.ProxyRequest, slot: 6, fn: decodeDataProxyRequest },
      { kind: DataFeedKind.ProxyResponse, slot: 8, fn: decodeDataProxyResponse },
      { kind: DataFeedKind.ParseResponse, slot: 12, fn: decodeDataParseResponse },
      { kind: DataFeedKind.StreamFrame, slot: 14, fn: decodeDataStreamFrame },
      { kind: DataFeedKind.DbConnectResponse, slot: 20, fn: decodeDbConnectResponse },
      { kind: DataFeedKind.DbQueryResponse, slot: 24, fn: decodeDbQueryResponse },
      { kind: DataFeedKind.WebhookPollResponse, slot: 28, fn: decodeWebhookPollResponse },
    ]

    for (const { kind, slot, fn } of cases) {
      const badEnv = buildOverflowingEnvelope(kind, slot)
      assert.throws(
        () => fn(badEnv),
        (err: unknown) => err instanceof Error && err.message === DTDF_CORRUPT_PARSE_ERROR,
        `direct decoder kind=${kind} slot=${slot}`,
      )
      if (kind !== DataFeedKind.ProxyRequest) {
        assert.throws(
          () => decodeDataFeedPayload(badEnv),
          (err: unknown) => err instanceof Error && err.message === DTDF_CORRUPT_PARSE_ERROR,
          `decodeDataFeedPayload kind=${kind} slot=${slot}`,
        )
      }
    }
  })
})
