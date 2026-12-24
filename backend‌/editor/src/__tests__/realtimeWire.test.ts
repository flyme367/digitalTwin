import assert from "node:assert/strict"

import * as flatbuffers from "flatbuffers"

import {
  ColumnEncodingKind,
  ColumnarColumn,
  ColumnarTableFrame,
  DataFeedEnvelope,
  DataFeedKind,
  TablePatchMode,
} from "@/lib/generated/data-feed/data_feed"
import {
  DTRT_FLAG_DELTA,
  DTRT_FLAG_DROP_ELIGIBLE,
  DTRT_FLAG_LZ4,
  DTRT_HEADER_LEN,
  DtrtLane,
  MAX_RAW_FRAME_BYTES,
  applyColumnarPatch,
  columnarFrameToResolvedTable,
  decodeDtdfEnvelope,
  decodeDtrtFrame,
  decodeDtrtHeader,
  decodeDtrtStreamPrefix,
  decompressLz4Block,
  encodeControlActionRequest,
  encodeDtrtFrame,
  encodeDtrtHeader,
  encodeRealtimeHeartbeat,
  encodeRealtimeHello,
  encodeRealtimeSubscribe,
  encodeRemoteRoomFrame,
  internHash64,
  internNodeHash64,
  isSeqNewerU16,
} from "@/lib/realtimeWire"

function buildColumnarFrame(opts: {
  mode: TablePatchMode
  primaryKeyCol?: string
  unchanged?: boolean
  rows: Array<{ id: string; temp: number | null; count: bigint; ok: boolean; status: string }>
}): Uint8Array {
  const builder = new flatbuffers.Builder(256)
  const srcOff = builder.createString("src_1")
  const tblOff = builder.createString("tbl_1")
  const nameOff = builder.createString("sensors")
  const pkOff = opts.primaryKeyCol ? builder.createString(opts.primaryKeyCol) : 0

  const utf8Encoder = new TextEncoder()
  const idParts = opts.rows.map((r) => utf8Encoder.encode(r.id))
  const idOffsets: number[] = [0]
  let totalBytes = 0
  for (const part of idParts) {
    totalBytes += part.byteLength
    idOffsets.push(totalBytes)
  }
  const idBytes = new Uint8Array(totalBytes)
  let pos = 0
  for (const part of idParts) {
    idBytes.set(part, pos)
    pos += part.byteLength
  }

  const colId = (() => {
    const n = builder.createString("id")
    const b = ColumnarColumn.createUtf8BytesVector(builder, idBytes)
    const o = ColumnarColumn.createUtf8OffsetsVector(builder, idOffsets)
    ColumnarColumn.startColumnarColumn(builder)
    ColumnarColumn.addName(builder, n)
    ColumnarColumn.addEncoding(builder, ColumnEncodingKind.Utf8Packed)
    ColumnarColumn.addUtf8Bytes(builder, b)
    ColumnarColumn.addUtf8Offsets(builder, o)
    return ColumnarColumn.endColumnarColumn(builder)
  })()

  const colTemp = (() => {
    const n = builder.createString("temp")
    const bitmap = new Uint8Array(Math.ceil(opts.rows.length / 8))
    const vals = opts.rows.map((r, i) => {
      if (r.temp === null) {
        bitmap[i >>> 3] |= 1 << (i & 7)
        return 0
      }
      return r.temp
    })
    const bmOff = ColumnarColumn.createNullBitmapVector(builder, bitmap)
    const vOff = ColumnarColumn.createF64ValuesVector(builder, vals)
    ColumnarColumn.startColumnarColumn(builder)
    ColumnarColumn.addName(builder, n)
    ColumnarColumn.addEncoding(builder, ColumnEncodingKind.Float64)
    ColumnarColumn.addNullBitmap(builder, bmOff)
    ColumnarColumn.addF64Values(builder, vOff)
    return ColumnarColumn.endColumnarColumn(builder)
  })()

  const colCount = (() => {
    const n = builder.createString("count")
    const vOff = ColumnarColumn.createI64ValuesVector(
      builder,
      opts.rows.map((r) => r.count),
    )
    ColumnarColumn.startColumnarColumn(builder)
    ColumnarColumn.addName(builder, n)
    ColumnarColumn.addEncoding(builder, ColumnEncodingKind.Int64)
    ColumnarColumn.addI64Values(builder, vOff)
    return ColumnarColumn.endColumnarColumn(builder)
  })()

  const colOk = (() => {
    const n = builder.createString("ok")
    const vOff = ColumnarColumn.createBoolValuesVector(
      builder,
      opts.rows.map((r) => r.ok),
    )
    ColumnarColumn.startColumnarColumn(builder)
    ColumnarColumn.addName(builder, n)
    ColumnarColumn.addEncoding(builder, ColumnEncodingKind.Bool)
    ColumnarColumn.addBoolValues(builder, vOff)
    return ColumnarColumn.endColumnarColumn(builder)
  })()

  const colStatus = (() => {
    const n = builder.createString("status")
    const dict: string[] = []
    const dictMap = new Map<string, number>()
    const indices = opts.rows.map((r) => {
      let idx = dictMap.get(r.status)
      if (idx === undefined) {
        idx = dict.length
        dictMap.set(r.status, idx)
        dict.push(r.status)
      }
      return idx
    })
    const dictOff = ColumnarColumn.createDictStringsVector(
      builder,
      dict.map((s) => builder.createString(s)),
    )
    const idxOff = ColumnarColumn.createDictIndicesVector(builder, indices)
    ColumnarColumn.startColumnarColumn(builder)
    ColumnarColumn.addName(builder, n)
    ColumnarColumn.addEncoding(builder, ColumnEncodingKind.DictUtf8)
    ColumnarColumn.addDictStrings(builder, dictOff)
    ColumnarColumn.addDictIndices(builder, idxOff)
    return ColumnarColumn.endColumnarColumn(builder)
  })()

  const colsOff = ColumnarTableFrame.createColumnsVector(builder, [
    colId,
    colTemp,
    colCount,
    colOk,
    colStatus,
  ])
  ColumnarTableFrame.startColumnarTableFrame(builder)
  ColumnarTableFrame.addSourceId(builder, srcOff)
  ColumnarTableFrame.addTableId(builder, tblOff)
  ColumnarTableFrame.addTableName(builder, nameOff)
  ColumnarTableFrame.addSequence(builder, 1n)
  ColumnarTableFrame.addTimestampMs(builder, 1700000000000n)
  ColumnarTableFrame.addMode(builder, opts.mode)
  if (pkOff) ColumnarTableFrame.addPrimaryKeyCol(builder, pkOff)
  ColumnarTableFrame.addRowCount(builder, opts.rows.length)
  ColumnarTableFrame.addUnchanged(builder, Boolean(opts.unchanged))
  ColumnarTableFrame.addColumns(builder, colsOff)
  const frameOff = ColumnarTableFrame.endColumnarTableFrame(builder)

  DataFeedEnvelope.startDataFeedEnvelope(builder)
  DataFeedEnvelope.addKind(builder, DataFeedKind.ColumnarTableFrame)
  DataFeedEnvelope.addColumnarTable(builder, frameOff)
  const envOff = DataFeedEnvelope.endDataFeedEnvelope(builder)
  builder.finish(envOff, "DTDF")
  return builder.asUint8Array()
}

// 1. Header encode/decode & validation
const hdr = encodeDtrtHeader({
  flags: DTRT_FLAG_DELTA | DTRT_FLAG_DROP_ELIGIBLE,
  lane: DtrtLane.Telemetry3d,
  seqLow16: 0xbeef,
  payloadLen: 128,
})
assert.deepEqual(decodeDtrtHeader(hdr), {
  flags: DTRT_FLAG_DELTA | DTRT_FLAG_DROP_ELIGIBLE,
  lane: DtrtLane.Telemetry3d,
  seqLow16: 0xbeef,
  payloadLen: 128,
})
assert.throws(() => decodeDtrtHeader(hdr.subarray(0, 4)))
assert.throws(() => decodeDtrtHeader(new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0])))
assert.throws(() => decodeDtrtHeader(new Uint8Array([2 | 0x80, 0, 0, 0, 0, 0, 0, 0])))
assert.throws(() => decodeDtrtHeader(new Uint8Array([2, 9, 0, 0, 0, 0, 0, 0])))

// 2. Wraparound sequence comparison
assert.equal(isSeqNewerU16(1, 0), true)
assert.equal(isSeqNewerU16(0, 65535), true)
assert.equal(isSeqNewerU16(65535, 0), false)
assert.equal(isSeqNewerU16(42, 42), false)

// 3. FNV-1a 64-bit hash matches Rust implementation identically
assert.equal(internHash64(""), 0xcbf29ce484222325n)
assert.equal(internHash64("hello"), 0xa430d84680aabd0bn)
assert.equal(internNodeHash64("", "pump_01"), internHash64("pump_01"))
assert.equal(internNodeHash64("slotA", "pump_01"), internHash64("slotA::pump_01"))

// 4. LZ4 block decompression (literals + overlapping RLE match + bomb guard)
// Token: 1 literal ('A'), matchLen = (11 + 4) = 15, offset = 1 -> "AAAAAAAAAAAAAAAA" (16 bytes)
const rleBlock = new Uint8Array([0x1b, 0x41, 0x01, 0x00])
assert.equal(new TextDecoder().decode(decompressLz4Block(rleBlock, 16)), "A".repeat(16))
assert.throws(() => decompressLz4Block(new Uint8Array([0x10, 0x41]), MAX_RAW_FRAME_BYTES + 1))
assert.throws(() => decompressLz4Block(new Uint8Array([0x00, 0x00, 0x00]), 10))
const badLz4Frame = new Uint8Array([
  2 | DTRT_FLAG_LZ4,
  DtrtLane.TableData,
  0,
  0,
  8,
  0,
  0,
  0,
  0x01,
  0x00,
  0x00,
  0x01, // > 16 MiB
  0,
  0,
  0,
  0,
])
assert.throws(() => decodeDtrtFrame(badLz4Frame))

// 5. Control envelopes roundtrip & stream prefix framing
const helloBytes = encodeRealtimeHello({
  slug: "smart-factory",
  revision: "rev-1",
  boardId: "b1",
  clientKind: "web",
  params: [["line", "A1"]],
  lastTableSeqs: [["src1", 10n]],
  lastTelemetrySeq: 99n,
})
const helloFramed = encodeDtrtFrame(DtrtLane.Control, 1, 0, helloBytes)
const subFramed = encodeDtrtFrame(
  DtrtLane.Control,
  2,
  0,
  encodeRealtimeSubscribe({ boardId: "b1", sourceIds: ["src1"], remoteRoomId: "r1" }),
)
const hbFramed = encodeDtrtFrame(DtrtLane.Control, 3, 0, encodeRealtimeHeartbeat(7n, 1000n))
const ctrlFramed = encodeDtrtFrame(
  DtrtLane.Writeback,
  4,
  0,
  encodeControlActionRequest({ requestId: "req1", action: "refresh", sourceId: "src1" }),
)
const roomFramed = encodeDtrtFrame(
  DtrtLane.RemoteRoom,
  5,
  0,
  encodeRemoteRoomFrame("r1", "controller", 2000n, '{"cmd":"next"}'),
)
const combined = new Uint8Array(helloFramed.byteLength + subFramed.byteLength)
combined.set(helloFramed, 0)
combined.set(subFramed, helloFramed.byteLength)
assert.equal(decodeDtrtStreamPrefix(combined.subarray(0, 5)), null)
const f1 = decodeDtrtStreamPrefix(combined)
assert.ok(f1)
const hEnv = decodeDtdfEnvelope(f1.payload)
assert.equal(hEnv.kind(), DataFeedKind.RealtimeHello)
assert.equal(hEnv.realtimeHello()?.slug(), "smart-factory")
assert.equal(hEnv.realtimeHello()?.lastTelemetrySeq(), 99n)
const f2 = decodeDtrtStreamPrefix(combined.subarray(f1.consumed))
assert.ok(f2)
assert.equal(decodeDtdfEnvelope(f2.payload).kind(), DataFeedKind.RealtimeSubscribe)
assert.equal(decodeDtdfEnvelope(decodeDtrtFrame(hbFramed).payload).kind(), DataFeedKind.RealtimeHeartbeat)
assert.equal(decodeDtdfEnvelope(decodeDtrtFrame(ctrlFramed).payload).kind(), DataFeedKind.ControlActionRequest)
assert.equal(decodeDtdfEnvelope(decodeDtrtFrame(roomFramed).payload).kind(), DataFeedKind.RemoteRoomFrame)

// 6. Unaligned subarray safety for Float64Array zero-copy views
const snapRaw = buildColumnarFrame({
  mode: TablePatchMode.Snapshot,
  rows: [
    { id: "s1", temp: 24.5, count: 10n, ok: true, status: "ON" },
    { id: "s2", temp: null, count: -3n, ok: false, status: "OFF" },
  ],
})
const unalignedBuf = new Uint8Array(snapRaw.byteLength + DTRT_HEADER_LEN + 3)
unalignedBuf.set(encodeDtrtFrame(DtrtLane.TableData, 1, 0, snapRaw), 3)
const decodedSnap = decodeDtrtFrame(unalignedBuf.subarray(3))
assert.equal(decodedSnap.payload.byteOffset & 7, 0)
const snapEnv = decodeDtdfEnvelope(decodedSnap.payload)
const snapTbl = columnarFrameToResolvedTable(snapEnv.columnarTable()!)
assert.equal(snapTbl.rows.length, 2)
assert.equal(snapTbl.rows[0]?.temp, 24.5)
assert.equal(snapTbl.rows[1]?.temp, null)
assert.equal(snapTbl.rows[1]?.count, -3)
assert.equal(snapTbl.rows[0]?.ok, true)
assert.equal(snapTbl.rows[1]?.status, "OFF")

// 7. Patch modes: unchanged, Append, UpsertByKey, Clear
const unchangedEnv = decodeDtdfEnvelope(
  buildColumnarFrame({ mode: TablePatchMode.Snapshot, unchanged: true, rows: [] }),
)
assert.equal(applyColumnarPatch(snapTbl, unchangedEnv.columnarTable()!), snapTbl)

const appendEnv = decodeDtdfEnvelope(
  buildColumnarFrame({
    mode: TablePatchMode.Append,
    rows: [{ id: "s3", temp: 30.25, count: 5n, ok: true, status: "ON" }],
  }),
)
const appended = applyColumnarPatch(snapTbl, appendEnv.columnarTable()!)
assert.equal(appended.rows.length, 3)

const upsertEnv = decodeDtdfEnvelope(
  buildColumnarFrame({
    mode: TablePatchMode.UpsertByKey,
    primaryKeyCol: "id",
    rows: [
      { id: "s2", temp: 28.0, count: 7n, ok: true, status: "ON" },
      { id: "s4", temp: 19.5, count: 1n, ok: false, status: "IDLE" },
    ],
  }),
)
const upserted = applyColumnarPatch(appended, upsertEnv.columnarTable()!)
assert.equal(upserted.rows.length, 4)
assert.equal(upserted.rows[1]?.temp, 28.0)
assert.equal(upserted.rows[3]?.status, "IDLE")

const clearEnv = decodeDtdfEnvelope(
  buildColumnarFrame({ mode: TablePatchMode.Clear, rows: [] }),
)
const cleared = applyColumnarPatch(upserted, clearEnv.columnarTable()!)
assert.equal(cleared.rows.length, 0)

// 8. Cross-language golden fixture produced by Rust `lz4_flex::block::compress_prepend_size`
const GOLDEN_LZ4_HEX =
  "12014d00aa080000681f0000913800000044544446000100512a000e00070a000f02000b3208002a21002111200800c21a003000040008000c0018001200f11310002800000014001a000000f41e0000e41e0000d41e0000c80000001c0000004d003900b200096be5cf8b01000034121000a20300000024180000980328005b18001400089400520c001000182f00b205500300002c03000004005c00000200100105000f0800ffffff0711029603023003003403405741524e2d03001800d14f4b000005000000737461746528000a7c03007803003c0093000000046814000030780311c91300ffffffff6b0000160000002c00000042000000580000006e000000840000009a000000b0000000c6000000dc000000f2000000080100001e010000340100004a01000060010000760100008c010000a2010000b8010000ce010000e4010000fa01000010020000260200003c02000052020000680200007e02000094020000aa020000c0020000d6020000ec02000002030000180300002e030000440300005a03000070030000860300009c030000b2030000c8030000de030000f40300000a04000020040000360400004c04000062040000780400008e040000a4040000ba040000d0040000e6040000fc04000012050000280500003e050000540500006a0500008005000096050000ac050000c2050000d8050000ee050000040600001a06000030060000460600005c06000072060000880600009e060000b4060000ca060000e0060000f60600000c07000022070000380700004e070000640700007a07000090070000a6070000bc070000d2070000e8070000fe070000140800002a08000040080000560800006c0800008208000098080000ae080000c4080000da080000f0080000060900001c09000032090000480900005e090000740900008a090000a0090000b6090000cc090000e2090000f80900000e0a0000240a00003a0a0000500a0000660a00007c0a0000920a0000a80a0000be0a0000d40a0000ea0a0000000b0000160b00002c0b0000420b0000580b00006e0b0000840b00009a0b0000b00b0000c60b0000dc0b0000f20b0000080c00001e0c0000340c00004a0c0000600c0000760c00008c0c0000a20c0000b80c0000ce0c0000e40c0000fa0c0000100d0000260d00003c0d0000520d0000680d00007e0d0000940d0000aa0d0000c00d0000d60d0000ec0d0000020e0000180e00002e0e0000440e00005a0e0000700e0000860e00009c0e0000b20e0000c80e0000de0e0000f40e00000a0f0000200f0000360f00004c0f0000620f0000780f00008e0f0000a40f0000ba0f0000d00f0000e60f0000fc0f000012100000281000003e100000541000006a1000008010000096100000ac100000c2100000d8100000ee100000041100001a110000301100003011000073656e736f725f6e6f64655f3030305fe6b8a9e5baa673656e736f725f6e6f64655f3030315fe6b8a9e5baa673656e736f725f6e6f64655f3030325fe6b8a9e5baa673656e736f725f6e6f64655f3030331600021f341600021f351600021f361600021f371600021f381600021f391600012f31301600021f311600021f321600021f331600020fdc00021f31dc00021f31dc00021f31dc00021f31dc00021f31dc00021f32dc00021f32dc00021f32dc00021f32dc00021f32dc00021f32dc00021f32dc00021f32dc00021f32dc00021f32dc00021f33dc00021f33dc00021f33dc00021f33dc00021f33dc00021f33dc00021f33dc00021f33dc00021f33dc00021f33dc00021f34dc00021f34dc00021f34dc00021f34dc00021f34dc00021f34dc00021f34dc00021f34dc00021f34dc00021f34dc00021f35dc00021f35dc00021f35dc00021f35dc00021f35dc00021f35dc00021f35dc00021f35dc00021f35dc00021f35dc00021f36dc00021f36dc00021f36dc00021f36dc00021f36dc00021f36dc00021f36dc00021f36dc00021f36dc00021f36dc00021f37dc00021f37dc00021f37dc00021f37dc00021f37dc00021f37dc00021f37dc00021f37dc00021f37dc00021f37dc00021f38dc00021f38dc00021f38dc00021f38dc00021f38dc00021f38dc00021f38dc00021f38dc00021f38dc00021f38dc00021f39dc00021f39dc00021f39dc00021f39dc00021f39dc00021f39dc00021f39dc00021f39dc00021f39dc00021f39dc00011f319808022f3130dc00012f3130dc00012f3130dc00012f3130dc00012f3130dc00012f3130dc00012f3130dc00012f3130dc00012f3130dc00020f9808022f3131dc00021f31dc00021f31dc00021f31dc00020f9808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808022f3132b801020f9808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f319808021f3198080215319808009014516c6162656c8014020c18008814100c711492000001740600005006cc14005c180102003f2045400800ffffffffffff2f1119e21e0142060f020002800400000074656d701d00002e1f906d65747269637300061800b05f676f6c6400000a0000000a0080656e5f6c7a340000"
const goldenBytes = new Uint8Array(GOLDEN_LZ4_HEX.length / 2)
for (let i = 0; i < goldenBytes.length; i += 1) {
  goldenBytes[i] = Number.parseInt(GOLDEN_LZ4_HEX.slice(i * 2, i * 2 + 2), 16)
}
const goldenDecoded = decodeDtrtFrame(goldenBytes)
assert.equal(goldenDecoded.header.lane, DtrtLane.TableData)
assert.equal(goldenDecoded.header.seqLow16, 77)
assert.notEqual(goldenDecoded.header.flags & DTRT_FLAG_LZ4, 0)
const goldenEnv = decodeDtdfEnvelope(goldenDecoded.payload)
assert.equal(goldenEnv.kind(), DataFeedKind.ColumnarTableFrame)
const goldenTbl = columnarFrameToResolvedTable(goldenEnv.columnarTable()!)
assert.equal(goldenTbl.id, "t_gold")
assert.equal(goldenTbl.name, "metrics")
assert.equal(goldenTbl.rows.length, 200)
assert.equal(goldenTbl.rows[0]?.temp, 42.25)
assert.equal(goldenTbl.rows[3]?.temp, null)
assert.equal(goldenTbl.rows[0]?.label, "sensor_node_000_温度")
assert.equal(goldenTbl.rows[199]?.label, "sensor_node_199_温度")
assert.equal(goldenTbl.rows[0]?.state, "OK")
assert.equal(goldenTbl.rows[1]?.state, "WARN")

// 9. Expansion-ratio bomb guard & bogus FlatBuffers rowCount/root offset guards
assert.throws(() => decompressLz4Block(new Uint8Array([0, 0, 0, 0]), 1024 * 1024))
const corruptedDtdf = new Uint8Array([0xff, 0xff, 0x00, 0x00, 0x44, 0x54, 0x44, 0x46, 0x00, 0x00, 0x00, 0x00])
assert.throws(() => decodeDtdfEnvelope(corruptedDtdf))

const hugeRowsBuilder = new flatbuffers.Builder(64)
const hSrc = hugeRowsBuilder.createString("s")
ColumnarTableFrame.startColumnarTableFrame(hugeRowsBuilder)
ColumnarTableFrame.addSourceId(hugeRowsBuilder, hSrc)
ColumnarTableFrame.addRowCount(hugeRowsBuilder, 0x7fffffff)
const hFrame = ColumnarTableFrame.endColumnarTableFrame(hugeRowsBuilder)
DataFeedEnvelope.startDataFeedEnvelope(hugeRowsBuilder)
DataFeedEnvelope.addKind(hugeRowsBuilder, DataFeedKind.ColumnarTableFrame)
DataFeedEnvelope.addColumnarTable(hugeRowsBuilder, hFrame)
hugeRowsBuilder.finish(DataFeedEnvelope.endDataFeedEnvelope(hugeRowsBuilder), "DTDF")
assert.throws(() => columnarFrameToResolvedTable(decodeDtdfEnvelope(hugeRowsBuilder.asUint8Array()).columnarTable()!))

// 10. TablePatchMode.Append caps retained rows to prevent unbounded memory growth
{
  const makeAppendFrame = (start: number, count: number): Uint8Array => {
    const b = new flatbuffers.Builder(1024)
    const src = b.createString("wh_stream")
    const colName = b.createString("v")
    const vals = Float64Array.from({ length: count }, (_, i) => start + i)
    const valVec = ColumnarColumn.createF64ValuesVector(b, vals)
    ColumnarColumn.startColumnarColumn(b)
    ColumnarColumn.addName(b, colName)
    ColumnarColumn.addEncoding(b, ColumnEncodingKind.Float64)
    ColumnarColumn.addF64Values(b, valVec)
    const colOff = ColumnarColumn.endColumnarColumn(b)
    const colsVec = ColumnarTableFrame.createColumnsVector(b, [colOff])
    ColumnarTableFrame.startColumnarTableFrame(b)
    ColumnarTableFrame.addSourceId(b, src)
    ColumnarTableFrame.addMode(b, TablePatchMode.Append)
    ColumnarTableFrame.addRowCount(b, count)
    ColumnarTableFrame.addColumns(b, colsVec)
    const tbl = ColumnarTableFrame.endColumnarTableFrame(b)
    DataFeedEnvelope.startDataFeedEnvelope(b)
    DataFeedEnvelope.addKind(b, DataFeedKind.ColumnarTableFrame)
    DataFeedEnvelope.addColumnarTable(b, tbl)
    b.finish(DataFeedEnvelope.endDataFeedEnvelope(b), "DTDF")
    return b.asUint8Array()
  }
  const t1 = applyColumnarPatch(undefined, decodeDtdfEnvelope(makeAppendFrame(0, 700)).columnarTable()!)
  const t2 = applyColumnarPatch(t1, decodeDtdfEnvelope(makeAppendFrame(700, 600)).columnarTable()!)
  assert.equal(t2.rows.length, 1000)
  assert.equal(t2.rows[0]?.v, 300)
  assert.equal(t2.rows[999]?.v, 1299)
}

console.log("realtimeWire.test.ts passed")
