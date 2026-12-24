import * as flatbuffers from "flatbuffers"

import {
  ColumnEncodingKind,
  ColumnarColumn,
  ColumnarTableFrame,
  ControlActionRequest,
  DataFeedEnvelope,
  DataFeedKind,
  RealtimeHeartbeat,
  RealtimeHello,
  RealtimeParamPair,
  RealtimeSubscribe,
  RealtimeUnsubscribe,
  RemoteRoomFrame,
  SourceSeqCursor,
  TablePatchMode,
} from "@/lib/generated/data-feed/data_feed"
import type { ColumnDataType } from "@/lib/data/connectors"
import type { ResolvedTable, Row } from "@/lib/data/tableParser"

export const DTRT_VERSION = 2
export const DTRT_HEADER_LEN = 8
export const DTRT_FLAG_LZ4 = 0x10
export const DTRT_FLAG_DELTA = 0x20
export const DTRT_FLAG_DROP_ELIGIBLE = 0x40
export const DTRT_KNOWN_FLAGS = DTRT_FLAG_LZ4 | DTRT_FLAG_DELTA | DTRT_FLAG_DROP_ELIGIBLE
export const MAX_RAW_FRAME_BYTES = 16 * 1024 * 1024
export const MAX_COLUMNAR_ROWS = 250_000
export const MAX_APPEND_ROWS = 1000
export const MAX_COLUMNAR_COLS = 1024
export const LZ4_MIN_BYTES = 1024
export const REALTIME_WS_SUBPROTOCOL = "dtdf.v2"

export const DtrtLane = {
  Control: 0,
  TableData: 1,
  Telemetry3d: 2,
  RemoteRoom: 3,
  Writeback: 4,
} as const

export type DtrtLane = (typeof DtrtLane)[keyof typeof DtrtLane]

export interface DtrtHeader {
  flags: number
  lane: DtrtLane
  seqLow16: number
  payloadLen: number
}

export interface DecodedDtrtFrame {
  header: DtrtHeader
  payload: Uint8Array
}

export interface DecodedDtrtStreamFrame extends DecodedDtrtFrame {
  consumed: number
}

const FNV1A_OFFSET_BASIS = 0xcbf29ce484222325n
const FNV1A_PRIME = 0x0100000001b3n
const U64_MASK = 0xffffffffffffffffn
const UTF8_ENCODER = new TextEncoder()
const UTF8_DECODER = new TextDecoder()

function isValidLane(value: number): value is DtrtLane {
  return value >= 0 && value <= 4 && Number.isInteger(value)
}

export function encodeDtrtHeader(header: DtrtHeader): Uint8Array {
  if (!isValidLane(header.lane)) {
    throw new Error(`Invalid DTRT lane: ${header.lane}`)
  }
  if (!Number.isInteger(header.payloadLen) || header.payloadLen < 0 || header.payloadLen > MAX_RAW_FRAME_BYTES) {
    throw new Error(`Invalid DTRT payload length: ${header.payloadLen}`)
  }
  const out = new Uint8Array(DTRT_HEADER_LEN)
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength)
  out[0] = (DTRT_VERSION & 0x0f) | (header.flags & DTRT_KNOWN_FLAGS)
  out[1] = header.lane
  view.setUint16(2, header.seqLow16 & 0xffff, true)
  view.setUint32(4, header.payloadLen >>> 0, true)
  return out
}

export function decodeDtrtHeader(bytes: Uint8Array): DtrtHeader {
  if (bytes.byteLength < DTRT_HEADER_LEN) {
    throw new Error(`Truncated DTRT header: expected ${DTRT_HEADER_LEN} bytes, got ${bytes.byteLength}`)
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const verFlags = bytes[0]!
  const version = verFlags & 0x0f
  if (version !== DTRT_VERSION) {
    throw new Error(`Unsupported DTRT version: ${version}`)
  }
  const flags = verFlags & 0xf0
  if ((flags & ~DTRT_KNOWN_FLAGS) !== 0) {
    throw new Error(`Unknown DTRT flags: 0x${flags.toString(16)}`)
  }
  const rawLane = bytes[1]!
  if (!isValidLane(rawLane)) {
    throw new Error(`Unknown DTRT lane: ${rawLane}`)
  }
  const seqLow16 = view.getUint16(2, true)
  const payloadLen = view.getUint32(4, true)
  if (payloadLen > MAX_RAW_FRAME_BYTES) {
    throw new Error(`DTRT payload size ${payloadLen} exceeds limit ${MAX_RAW_FRAME_BYTES}`)
  }
  return { flags, lane: rawLane, seqLow16, payloadLen }
}

export function isSeqNewerU16(candidate: number, current: number): boolean {
  const diff = (candidate - current) & 0xffff
  return diff !== 0 && diff < 0x8000
}

export function encodeDtrtFrame(
  lane: DtrtLane,
  seqLow16: number,
  flags: number,
  dtdfPayload: Uint8Array,
): Uint8Array {
  if (dtdfPayload.byteLength > MAX_RAW_FRAME_BYTES) {
    throw new Error(`DTRT payload size ${dtdfPayload.byteLength} exceeds limit ${MAX_RAW_FRAME_BYTES}`)
  }
  const cleanFlags = flags & DTRT_KNOWN_FLAGS & ~DTRT_FLAG_LZ4
  const header = encodeDtrtHeader({
    flags: cleanFlags,
    lane,
    seqLow16,
    payloadLen: dtdfPayload.byteLength,
  })
  const out = new Uint8Array(DTRT_HEADER_LEN + dtdfPayload.byteLength)
  out.set(header, 0)
  out.set(dtdfPayload, DTRT_HEADER_LEN)
  return out
}

/**
 * Pure TypeScript bounds-checked LZ4 block decompressor matching `lz4_flex::block::decompress_size_prepended`.
 */
export function decompressLz4Block(src: Uint8Array, uncompressedLen: number): Uint8Array {
  if (!Number.isInteger(uncompressedLen) || uncompressedLen < 0 || uncompressedLen > MAX_RAW_FRAME_BYTES) {
    throw new Error(`LZ4 declared length ${uncompressedLen} exceeds limit ${MAX_RAW_FRAME_BYTES}`)
  }
  const srcLen = src.byteLength
  if (uncompressedLen > srcLen * 256 + 64) {
    throw new Error(`LZ4 declared length ${uncompressedLen} exceeds max expansion ratio for ${srcLen} bytes`)
  }
  const dst = new Uint8Array(uncompressedLen)
  let ip = 0
  let op = 0

  while (ip < srcLen) {
    const token = src[ip++]!
    let litLen = token >>> 4
    if (litLen === 15) {
      while (true) {
        if (ip >= srcLen) {
          throw new Error("LZ4 truncated literal length")
        }
        const extra = src[ip++]!
        litLen += extra
        if (litLen > uncompressedLen - op || litLen > srcLen - ip) {
          throw new Error("LZ4 literal length overflow")
        }
        if (extra !== 255) break
      }
    }
    if (litLen > srcLen - ip || litLen > uncompressedLen - op) {
      throw new Error("LZ4 literal bounds overflow")
    }
    if (litLen > 0) {
      dst.set(src.subarray(ip, ip + litLen), op)
      ip += litLen
      op += litLen
    }
    if (ip >= srcLen) {
      break
    }
    if (srcLen - ip < 2) {
      throw new Error("LZ4 truncated match offset")
    }
    const offset = src[ip]! | (src[ip + 1]! << 8)
    ip += 2
    if (offset === 0 || offset > op) {
      throw new Error(`LZ4 invalid match offset: ${offset}`)
    }
    let matchLen = (token & 0x0f) + 4
    if ((token & 0x0f) === 15) {
      while (true) {
        if (ip >= srcLen) {
          throw new Error("LZ4 truncated match length")
        }
        const extra = src[ip++]!
        matchLen += extra
        if (matchLen > uncompressedLen - op) {
          throw new Error("LZ4 match length overflow")
        }
        if (extra !== 255) break
      }
    }
    if (matchLen > uncompressedLen - op) {
      throw new Error("LZ4 match bounds overflow")
    }
    let matchPos = op - offset
    for (let i = 0; i < matchLen; i += 1) {
      dst[op++] = dst[matchPos++]!
    }
  }

  if (op !== uncompressedLen) {
    throw new Error(`LZ4 output length mismatch: expected ${uncompressedLen}, got ${op}`)
  }
  return dst
}

function decodeDtrtBody(header: DtrtHeader, body: Uint8Array): Uint8Array {
  if ((header.flags & DTRT_FLAG_LZ4) !== 0) {
    if (body.byteLength < 4) {
      throw new Error("Invalid LZ4 size-prepended header")
    }
    const view = new DataView(body.buffer, body.byteOffset, body.byteLength)
    const declaredLen = view.getUint32(0, true)
    if (declaredLen > MAX_RAW_FRAME_BYTES) {
      throw new Error(`LZ4 payload size ${declaredLen} exceeds limit ${MAX_RAW_FRAME_BYTES}`)
    }
    return decompressLz4Block(body.subarray(4), declaredLen)
  }
  if (body.byteLength > MAX_RAW_FRAME_BYTES) {
    throw new Error(`DTRT payload size ${body.byteLength} exceeds limit ${MAX_RAW_FRAME_BYTES}`)
  }
  // Ensure 8-byte alignment for zero-copy Float64Array / BigInt64Array views.
  if ((body.byteOffset & 7) === 0) {
    return body
  }
  const aligned = new Uint8Array(body.byteLength)
  aligned.set(body)
  return aligned
}

export function decodeDtrtFrame(frame: Uint8Array): DecodedDtrtFrame {
  const header = decodeDtrtHeader(frame)
  const actual = frame.byteLength - DTRT_HEADER_LEN
  if (actual !== header.payloadLen) {
    throw new Error(`DTRT payload length mismatch: expected ${header.payloadLen}, got ${actual}`)
  }
  const payload = decodeDtrtBody(header, frame.subarray(DTRT_HEADER_LEN))
  return { header, payload }
}

export function decodeDtrtStreamPrefix(buf: Uint8Array): DecodedDtrtStreamFrame | null {
  if (buf.byteLength < DTRT_HEADER_LEN) return null
  const header = decodeDtrtHeader(buf)
  const total = DTRT_HEADER_LEN + header.payloadLen
  if (buf.byteLength < total) return null
  const payload = decodeDtrtBody(header, buf.subarray(DTRT_HEADER_LEN, total))
  return { header, payload, consumed: total }
}

export function internHash64(input: string): bigint {
  const bytes = UTF8_ENCODER.encode(input)
  let hash = FNV1A_OFFSET_BASIS
  for (let i = 0; i < bytes.byteLength; i += 1) {
    hash ^= BigInt(bytes[i]!)
    hash = (hash * FNV1A_PRIME) & U64_MASK
  }
  return hash
}

export function internNodeHash64(slotId: string, nodeId: string): bigint {
  if (!slotId) return internHash64(nodeId)
  return internHash64(`${slotId}::${nodeId}`)
}

export function decodeDtdfEnvelope(bytes: Uint8Array): DataFeedEnvelope {
  if (bytes.byteLength < 8) {
    throw new Error("DTDF payload is truncated")
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const rootOff = view.getUint32(0, true)
  if (rootOff < 8 || rootOff + 4 > bytes.byteLength) {
    throw new Error("Invalid DTDF root table offset")
  }
  const vtableRel = view.getInt32(rootOff, true)
  const vtablePos = rootOff - vtableRel
  if (vtablePos < 0 || vtablePos + 4 > bytes.byteLength) {
    throw new Error("Invalid DTDF root vtable offset")
  }
  const vtableLen = view.getUint16(vtablePos, true)
  const tableLen = view.getUint16(vtablePos + 2, true)
  if (
    vtableLen < 4 ||
    vtablePos + vtableLen > bytes.byteLength ||
    tableLen < 4 ||
    rootOff + tableLen > bytes.byteLength
  ) {
    throw new Error("Corrupted DTDF root vtable bounds")
  }
  const bb = new flatbuffers.ByteBuffer(bytes)
  if (!DataFeedEnvelope.bufferHasIdentifier(bb)) {
    throw new Error("Expected a DTDF FlatBuffers payload")
  }
  return DataFeedEnvelope.getRootAsDataFeedEnvelope(bb)
}

function finishDtdfEnvelope(
  builder: flatbuffers.Builder,
  kind: DataFeedKind,
  attach: (builder: flatbuffers.Builder) => void,
): Uint8Array {
  DataFeedEnvelope.startDataFeedEnvelope(builder)
  DataFeedEnvelope.addKind(builder, kind)
  attach(builder)
  const root = DataFeedEnvelope.endDataFeedEnvelope(builder)
  builder.finish(root, "DTDF")
  return builder.asUint8Array()
}

function buildParamPairs(
  builder: flatbuffers.Builder,
  params: ReadonlyArray<[string, string]>,
): flatbuffers.Offset {
  if (params.length === 0) return 0
  const offs = params.map(([k, v]) => {
    const kOff = builder.createString(k)
    const vOff = builder.createString(v)
    return RealtimeParamPair.createRealtimeParamPair(builder, kOff, vOff)
  })
  return RealtimeHello.createParamsVector(builder, offs)
}

export function encodeRealtimeHello(input: {
  slug: string
  revision?: string
  boardId?: string
  clientKind?: string
  guestPassword?: string
  params?: ReadonlyArray<[string, string]>
  lastTableSeqs?: ReadonlyArray<[string, bigint]>
  lastTelemetrySeq?: bigint
}): Uint8Array {
  const builder = new flatbuffers.Builder(192)
  const slugOff = builder.createString(input.slug)
  const revOff = input.revision ? builder.createString(input.revision) : 0
  const boardOff = input.boardId ? builder.createString(input.boardId) : 0
  const kindOff = input.clientKind ? builder.createString(input.clientKind) : 0
  const pwdOff = input.guestPassword ? builder.createString(input.guestPassword) : 0
  const paramsOff = input.params ? buildParamPairs(builder, input.params) : 0
  const seqsOff =
    input.lastTableSeqs && input.lastTableSeqs.length > 0
      ? RealtimeHello.createLastTableSeqsVector(
          builder,
          input.lastTableSeqs.map(([sourceId, seq]) =>
            SourceSeqCursor.createSourceSeqCursor(builder, builder.createString(sourceId), seq),
          ),
        )
      : 0

  RealtimeHello.startRealtimeHello(builder)
  RealtimeHello.addSlug(builder, slugOff)
  if (revOff) RealtimeHello.addRevision(builder, revOff)
  if (boardOff) RealtimeHello.addBoardId(builder, boardOff)
  if (kindOff) RealtimeHello.addClientKind(builder, kindOff)
  if (pwdOff) RealtimeHello.addGuestPassword(builder, pwdOff)
  if (paramsOff) RealtimeHello.addParams(builder, paramsOff)
  if (seqsOff) RealtimeHello.addLastTableSeqs(builder, seqsOff)
  RealtimeHello.addLastTelemetrySeq(builder, input.lastTelemetrySeq ?? 0n)
  const msg = RealtimeHello.endRealtimeHello(builder)

  return finishDtdfEnvelope(builder, DataFeedKind.RealtimeHello, (b) => {
    DataFeedEnvelope.addRealtimeHello(b, msg)
  })
}

export function encodeRealtimeSubscribe(input: {
  boardId?: string
  sourceIds?: ReadonlyArray<string>
  params?: ReadonlyArray<[string, string]>
  remoteRoomId?: string
}): Uint8Array {
  const builder = new flatbuffers.Builder(128)
  const boardOff = input.boardId ? builder.createString(input.boardId) : 0
  const sourcesOff =
    input.sourceIds && input.sourceIds.length > 0
      ? RealtimeSubscribe.createSourceIdsVector(
          builder,
          input.sourceIds.map((id) => builder.createString(id)),
        )
      : 0
  const paramsOff = input.params ? buildParamPairs(builder, input.params) : 0
  const roomOff = input.remoteRoomId ? builder.createString(input.remoteRoomId) : 0

  RealtimeSubscribe.startRealtimeSubscribe(builder)
  if (boardOff) RealtimeSubscribe.addBoardId(builder, boardOff)
  if (sourcesOff) RealtimeSubscribe.addSourceIds(builder, sourcesOff)
  if (paramsOff) RealtimeSubscribe.addParams(builder, paramsOff)
  if (roomOff) RealtimeSubscribe.addRemoteRoomId(builder, roomOff)
  const msg = RealtimeSubscribe.endRealtimeSubscribe(builder)

  return finishDtdfEnvelope(builder, DataFeedKind.RealtimeSubscribe, (b) => {
    DataFeedEnvelope.addRealtimeSubscribe(b, msg)
  })
}

export function encodeRealtimeUnsubscribe(input: {
  sourceIds?: ReadonlyArray<string>
  remoteRoomId?: string
}): Uint8Array {
  const builder = new flatbuffers.Builder(96)
  const sourcesOff =
    input.sourceIds && input.sourceIds.length > 0
      ? RealtimeUnsubscribe.createSourceIdsVector(
          builder,
          input.sourceIds.map((id) => builder.createString(id)),
        )
      : 0
  const roomOff = input.remoteRoomId ? builder.createString(input.remoteRoomId) : 0

  RealtimeUnsubscribe.startRealtimeUnsubscribe(builder)
  if (sourcesOff) RealtimeUnsubscribe.addSourceIds(builder, sourcesOff)
  if (roomOff) RealtimeUnsubscribe.addRemoteRoomId(builder, roomOff)
  const msg = RealtimeUnsubscribe.endRealtimeUnsubscribe(builder)

  return finishDtdfEnvelope(builder, DataFeedKind.RealtimeUnsubscribe, (b) => {
    DataFeedEnvelope.addRealtimeUnsubscribe(b, msg)
  })
}

export function encodeRealtimeHeartbeat(
  nonce: bigint,
  clientTimeMs: bigint,
  serverTimeMs = 0n,
  isPong = false,
): Uint8Array {
  const builder = new flatbuffers.Builder(64)
  const msg = RealtimeHeartbeat.createRealtimeHeartbeat(builder, nonce, clientTimeMs, serverTimeMs, isPong)
  return finishDtdfEnvelope(builder, DataFeedKind.RealtimeHeartbeat, (b) => {
    DataFeedEnvelope.addRealtimeHeartbeat(b, msg)
  })
}

export function encodeControlActionRequest(input: {
  requestId: string
  action: string
  sourceId?: string
  targetId?: string
  payloadJson?: string
}): Uint8Array {
  const builder = new flatbuffers.Builder(128)
  const reqOff = builder.createString(input.requestId)
  const actOff = builder.createString(input.action)
  const srcOff = input.sourceId ? builder.createString(input.sourceId) : 0
  const tgtOff = input.targetId ? builder.createString(input.targetId) : 0
  const payloadOff = input.payloadJson ? builder.createString(input.payloadJson) : 0

  ControlActionRequest.startControlActionRequest(builder)
  ControlActionRequest.addRequestId(builder, reqOff)
  ControlActionRequest.addAction(builder, actOff)
  if (srcOff) ControlActionRequest.addSourceId(builder, srcOff)
  if (tgtOff) ControlActionRequest.addTargetId(builder, tgtOff)
  if (payloadOff) ControlActionRequest.addPayloadJson(builder, payloadOff)
  const msg = ControlActionRequest.endControlActionRequest(builder)

  return finishDtdfEnvelope(builder, DataFeedKind.ControlActionRequest, (b) => {
    DataFeedEnvelope.addControlActionRequest(b, msg)
  })
}

export function encodeRemoteRoomFrame(
  roomId: string,
  role: string,
  timestampMs: bigint,
  payloadJson: string,
): Uint8Array {
  const builder = new flatbuffers.Builder(96 + payloadJson.length * 2)
  const roomOff = builder.createString(roomId)
  const roleOff = builder.createString(role)
  const payloadOff = builder.createString(payloadJson)
  const msg = RemoteRoomFrame.createRemoteRoomFrame(builder, roomOff, roleOff, timestampMs, payloadOff)
  return finishDtdfEnvelope(builder, DataFeedKind.RemoteRoomFrame, (b) => {
    DataFeedEnvelope.addRemoteRoom(b, msg)
  })
}

function isNullBitSet(bitmap: Uint8Array | null, rowIdx: number): boolean {
  if (!bitmap) return false
  const byteIdx = rowIdx >>> 3
  if (byteIdx >= bitmap.byteLength) return false
  return (bitmap[byteIdx]! & (1 << (rowIdx & 7))) !== 0
}

function columnDataTypeForEncoding(encoding: ColumnEncodingKind): ColumnDataType {
  switch (encoding) {
    case ColumnEncodingKind.Float64:
    case ColumnEncodingKind.Int64:
      return "number"
    case ColumnEncodingKind.Bool:
      return "boolean"
    case ColumnEncodingKind.Utf8Packed:
    case ColumnEncodingKind.DictUtf8:
      return "string"
    default:
      return "string"
  }
}

function readColumnValues(col: ColumnarColumn, rowCount: number): Array<string | number | boolean | null> {
  const nullBitmap = col.nullBitmapArray()
  const encoding = col.encoding()
  const out: Array<string | number | boolean | null> = Array.from({ length: rowCount }, () => null)

  switch (encoding) {
    case ColumnEncodingKind.Null:
      out.fill(null)
      return out
    case ColumnEncodingKind.Float64: {
      const f64Len = col.f64ValuesLength()
      const rawOffset = col.bb!.__offset(col.bb_pos, 10)
      const canZeroCopy =
        rawOffset !== 0 && ((col.bb!.bytes().byteOffset + col.bb!.__vector(col.bb_pos + rawOffset)) & 7) === 0
      const arr = canZeroCopy ? col.f64ValuesArray() : null
      for (let i = 0; i < rowCount; i += 1) {
        if (isNullBitSet(nullBitmap, i) || i >= f64Len) {
          out[i] = null
        } else {
          out[i] = arr ? arr[i]! : (col.f64Values(i) ?? null)
        }
      }
      return out
    }
    case ColumnEncodingKind.Int64: {
      const i64Len = col.i64ValuesLength()
      for (let i = 0; i < rowCount; i += 1) {
        if (isNullBitSet(nullBitmap, i) || i >= i64Len) {
          out[i] = null
        } else {
          const val = col.i64Values(i)
          out[i] = val !== null ? Number(val) : null
        }
      }
      return out
    }
    case ColumnEncodingKind.Bool: {
      const boolLen = col.boolValuesLength()
      const arr = col.boolValuesArray()
      for (let i = 0; i < rowCount; i += 1) {
        if (isNullBitSet(nullBitmap, i) || i >= boolLen) {
          out[i] = null
        } else {
          out[i] = arr ? arr[i] !== 0 : Boolean(col.boolValues(i))
        }
      }
      return out
    }
    case ColumnEncodingKind.Utf8Packed: {
      const utf8Bytes = col.utf8BytesArray() ?? new Uint8Array(0)
      const offsetLen = col.utf8OffsetsLength()
      for (let i = 0; i < rowCount; i += 1) {
        if (isNullBitSet(nullBitmap, i) || i + 1 >= offsetLen) {
          out[i] = null
        } else {
          const start = col.utf8Offsets(i) ?? 0
          const end = col.utf8Offsets(i + 1) ?? start
          if (end < start || end > utf8Bytes.byteLength) {
            out[i] = null
          } else {
            out[i] = UTF8_DECODER.decode(utf8Bytes.subarray(start, end))
          }
        }
      }
      return out
    }
    case ColumnEncodingKind.DictUtf8: {
      const dictLen = col.dictStringsLength()
      if (dictLen < 0 || dictLen > MAX_COLUMNAR_ROWS) {
        throw new Error(`Columnar dictionary length ${dictLen} exceeds limit`)
      }
      const dict: string[] = Array.from({ length: dictLen }, () => "")
      for (let i = 0; i < dictLen; i += 1) {
        dict[i] = col.dictStrings(i) ?? ""
      }
      const idxLen = col.dictIndicesLength()
      for (let i = 0; i < rowCount; i += 1) {
        if (isNullBitSet(nullBitmap, i) || i >= idxLen) {
          out[i] = null
        } else {
          const dictIdx = col.dictIndices(i) ?? -1
          out[i] = dictIdx >= 0 && dictIdx < dictLen ? dict[dictIdx]! : null
        }
      }
      return out
    }
    default:
      out.fill(null)
      return out
  }
}

export function columnarFrameToResolvedTable(
  frame: ColumnarTableFrame,
  fallbackId?: string,
): ResolvedTable {
  const sourceId = frame.sourceId() ?? fallbackId ?? "realtime"
  const id = frame.tableId() || fallbackId || sourceId
  const name = frame.tableName() || id
  const rowCount = frame.rowCount()
  const colCount = frame.columnsLength()
  if (rowCount < 0 || rowCount > MAX_COLUMNAR_ROWS) {
    throw new Error(`Columnar row count ${rowCount} exceeds limit ${MAX_COLUMNAR_ROWS}`)
  }
  if (colCount < 0 || colCount > MAX_COLUMNAR_COLS) {
    throw new Error(`Columnar column count ${colCount} exceeds limit ${MAX_COLUMNAR_COLS}`)
  }
  const columns: string[] = Array.from({ length: colCount }, () => "")
  const columnTypes: Record<string, ColumnDataType> = {}
  const columnData: Array<Array<string | number | boolean | null>> = Array.from(
    { length: colCount },
    () => [],
  )

  for (let c = 0; c < colCount; c += 1) {
    const col = frame.columns(c)
    if (!col) {
      columns[c] = `col_${c}`
      columnTypes[columns[c]!] = "string"
      columnData[c] = Array.from({ length: rowCount }, () => null)
      continue
    }
    const colName = col.name() ?? `col_${c}`
    columns[c] = colName
    columnTypes[colName] = columnDataTypeForEncoding(col.encoding())
    columnData[c] = readColumnValues(col, rowCount)
  }

  const rows: Row[] = Array.from({ length: rowCount }, () => ({}))
  for (let r = 0; r < rowCount; r += 1) {
    const row: Row = {}
    for (let c = 0; c < colCount; c += 1) {
      row[columns[c]!] = columnData[c]![r] ?? null
    }
    rows[r] = row
  }

  return {
    id,
    name,
    columns,
    columnTypes,
    rows,
  }
}

export function applyColumnarPatch(
  existing: ResolvedTable | undefined,
  frame: ColumnarTableFrame,
  fallbackId?: string,
  maxAppendRows?: number,
): ResolvedTable {
  if (frame.unchanged() && existing) {
    return existing
  }
  const mode = frame.mode()
  if (mode === TablePatchMode.Clear) {
    if (existing) {
      return { ...existing, rows: [] }
    }
    return {
      id: frame.tableId() || fallbackId || frame.sourceId() || "realtime",
      name: frame.tableName() || frame.tableId() || fallbackId || "realtime",
      columns: [],
      columnTypes: {},
      rows: [],
    }
  }
  const incoming = columnarFrameToResolvedTable(frame, fallbackId)
  const cap =
    typeof maxAppendRows === "number" && Number.isFinite(maxAppendRows) && maxAppendRows > 0
      ? Math.min(50_000, Math.trunc(maxAppendRows))
      : MAX_APPEND_ROWS
  if (!existing || mode === TablePatchMode.Snapshot) {
    if (mode === TablePatchMode.Append && incoming.rows.length > cap) {
      return { ...incoming, rows: incoming.rows.slice(-cap) }
    }
    return incoming
  }
  const mergedColumns = Array.from(new Set([...existing.columns, ...incoming.columns]))
  const mergedTypes = { ...existing.columnTypes, ...incoming.columnTypes }
  if (mode === TablePatchMode.Append) {
    const combined = [...existing.rows, ...incoming.rows]
    const bounded = combined.length > cap ? combined.slice(-cap) : combined
    return {
      ...existing,
      columns: mergedColumns,
      columnTypes: mergedTypes,
      rows: bounded,
    }
  }
  if (mode === TablePatchMode.UpsertByKey) {
    const pkCol = frame.primaryKeyCol()
    if (!pkCol) {
      return incoming
    }
    const nextRows = [...existing.rows]
    const indexByKey = new Map<string, number>()
    for (let i = 0; i < nextRows.length; i += 1) {
      const val = nextRows[i]?.[pkCol]
      if (val !== undefined && val !== null) {
        indexByKey.set(String(val), i)
      }
    }
    for (const row of incoming.rows) {
      const val = row[pkCol]
      if (val === undefined || val === null) {
        nextRows.push(row)
        continue
      }
      const key = String(val)
      const hit = indexByKey.get(key)
      if (hit !== undefined) {
        nextRows[hit] = { ...nextRows[hit], ...row }
      } else {
        indexByKey.set(key, nextRows.length)
        nextRows.push(row)
      }
    }
    return {
      ...existing,
      columns: mergedColumns,
      columnTypes: mergedTypes,
      rows: nextRows,
    }
  }
  return incoming
}
