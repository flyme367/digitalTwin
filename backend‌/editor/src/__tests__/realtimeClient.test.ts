import assert from "node:assert/strict"

import * as flatbuffers from "flatbuffers"

import {
  DataFeedEnvelope,
  DataFeedKind,
  PublicationSyncNotice,
  TwinTelemetryFrame,
} from "@/lib/generated/data-feed/data_feed"
import {
  PublishRealtimeClient,
  computeReconnectDelayMs,
  hexToBytes,
  type WebSocketLike,
} from "@/lib/realtimeClient"
import {
  DTRT_FLAG_DROP_ELIGIBLE,
  DtrtLane,
  REALTIME_WS_SUBPROTOCOL,
  decodeDtdfEnvelope,
  decodeDtrtFrame,
  encodeDtrtFrame,
} from "@/lib/realtimeWire"

function makeTelemetryDtdf(seq: bigint): Uint8Array {
  const b = new flatbuffers.Builder(64)
  const src = b.createString("sim")
  TwinTelemetryFrame.startTwinTelemetryFrame(b)
  TwinTelemetryFrame.addSourceId(b, src)
  TwinTelemetryFrame.addSequence(b, seq)
  TwinTelemetryFrame.addTimestampMs(b, 1700000000000n)
  const msg = TwinTelemetryFrame.endTwinTelemetryFrame(b)
  DataFeedEnvelope.startDataFeedEnvelope(b)
  DataFeedEnvelope.addKind(b, DataFeedKind.TwinTelemetryFrame)
  DataFeedEnvelope.addTwinTelemetry(b, msg)
  b.finish(DataFeedEnvelope.endDataFeedEnvelope(b), "DTDF")
  return b.asUint8Array()
}

function makePubSyncDtdf(slug: string, rev: string): Uint8Array {
  const b = new flatbuffers.Builder(96)
  const s = b.createString(slug)
  const r = b.createString(rev)
  PublicationSyncNotice.startPublicationSyncNotice(b)
  PublicationSyncNotice.addSlug(b, s)
  PublicationSyncNotice.addNewRevision(b, r)
  PublicationSyncNotice.addSyncMode(b, 1)
  const msg = PublicationSyncNotice.endPublicationSyncNotice(b)
  DataFeedEnvelope.startDataFeedEnvelope(b)
  DataFeedEnvelope.addKind(b, DataFeedKind.PublicationSyncNotice)
  DataFeedEnvelope.addPublicationSync(b, msg)
  b.finish(DataFeedEnvelope.endDataFeedEnvelope(b), "DTDF")
  return b.asUint8Array()
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms))
}

// 1. hexToBytes & reconnect backoff bounds
assert.equal(hexToBytes("not-hex"), null)
assert.equal(hexToBytes("ab".repeat(31)), null)
assert.equal(hexToBytes("ab".repeat(32))?.byteLength, 32)
assert.equal(computeReconnectDelayMs(0, 250, 5000, () => 0.5), 250)
assert.equal(computeReconnectDelayMs(20, 250, 5000, () => 1.0), 5000)

// 2. WebTransport timeout falls back cleanly to Binary WebSocket within wtRaceTimeoutMs
{
  const wsSent: Uint8Array[] = []
  let capturedProtocols: string[] = []
  let mockWs: WebSocketLike | null = null
  const receivedSeqs: bigint[] = []
  const syncedRevs: string[] = []

  class HangingWebTransport {
    ready = new Promise<void>(() => {})
    closed = new Promise<void>(() => {})
    datagrams = { readable: { getReader: () => ({ read: () => new Promise<{ done: boolean }>(() => {}) }) } }
    createBidirectionalStream = () => new Promise<never>(() => {})
    close() {}
  }

  const client = new PublishRealtimeClient({
    slug: "factory",
    revision: "rev-1",
    sourceIds: ["plc_01"],
    discovery: {
      wsUrl: "ws://127.0.0.1:8080/api/public/projects/factory/realtime/ws",
      wtUrl: "https://127.0.0.1:4433/dt/realtime",
      certSha256Hex: "aa".repeat(32),
    },
    wtRaceTimeoutMs: 40,
    heartbeatIntervalMs: 0,
    webTransportCtor: HangingWebTransport,
    createWebSocket: (_url, protocols) => {
      capturedProtocols = protocols
      mockWs = {
        binaryType: "arraybuffer",
        readyState: 1,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send: (data) => wsSent.push(data),
        close: () => {},
      }
      queueMicrotask(() => mockWs?.onopen?.({}))
      return mockWs
    },
    onTelemetry: (tel) => receivedSeqs.push(tel.sequence()),
    onPublicationSync: (notice) => syncedRevs.push(notice.newRevision() ?? ""),
  })

  client.start()
  await sleep(90)
  assert.equal(client.activeTransportKind, "websocket")
  assert.deepEqual(capturedProtocols, [REALTIME_WS_SUBPROTOCOL])
  assert.ok(wsSent.length >= 2, "expected Hello + Subscribe frames")
  assert.equal(decodeDtdfEnvelope(decodeDtrtFrame(wsSent[0]!).payload).kind(), DataFeedKind.RealtimeHello)
  assert.equal(decodeDtdfEnvelope(decodeDtrtFrame(wsSent[1]!).payload).kind(), DataFeedKind.RealtimeSubscribe)

  // Drop-eligible out-of-order telemetry frame must be ignored.
  mockWs!.onmessage!({
    data: encodeDtrtFrame(DtrtLane.Telemetry3d, 10, DTRT_FLAG_DROP_ELIGIBLE, makeTelemetryDtdf(10n)),
  })
  mockWs!.onmessage!({
    data: encodeDtrtFrame(DtrtLane.Telemetry3d, 9, DTRT_FLAG_DROP_ELIGIBLE, makeTelemetryDtdf(9n)),
  })
  mockWs!.onmessage!({
    data: encodeDtrtFrame(DtrtLane.Telemetry3d, 11, DTRT_FLAG_DROP_ELIGIBLE, makeTelemetryDtdf(11n)),
  })
  assert.deepEqual(receivedSeqs, [10n, 11n])

  // Publication sync notice delivered.
  mockWs!.onmessage!({
    data: encodeDtrtFrame(DtrtLane.Control, 1, 0, makePubSyncDtdf("factory", "rev-2")),
  })
  assert.deepEqual(syncedRevs, ["rev-2"])
  client.dispose()
}

// 3. WebTransport success path reads datagrams & chunked stream frames
{
  const wtSent: Uint8Array[] = []
  let capturedOpts: Record<string, unknown> | undefined
  let streamDelivered = false
  let dgDelivered = false
  const pubSyncs: string[] = []
  const telemetrySeqs: bigint[] = []

  const streamChunk = encodeDtrtFrame(DtrtLane.Control, 0, 0, makePubSyncDtdf("factory", "rev-9"))
  const dgChunk = encodeDtrtFrame(DtrtLane.Telemetry3d, 1, DTRT_FLAG_DROP_ELIGIBLE, makeTelemetryDtdf(42n))

  class WorkingWebTransport {
    ready = Promise.resolve()
    closed = new Promise<void>(() => {})
    datagrams = {
      readable: {
        getReader: () => ({
          read: async () => {
            if (dgDelivered) return new Promise<{ done: boolean }>(() => {})
            dgDelivered = true
            return { value: dgChunk, done: false }
          },
        }),
      },
    }
    constructor(_url: string, opts?: Record<string, unknown>) {
      capturedOpts = opts
    }
    async createBidirectionalStream() {
      return {
        writable: {
          getWriter: () => ({
            write: async (chunk: Uint8Array) => {
              wtSent.push(chunk)
            },
          }),
        },
        readable: {
          getReader: () => ({
            read: async () => {
              if (!streamDelivered) {
                streamDelivered = true
                return { value: streamChunk.subarray(0, 6), done: false }
              }
              if (streamChunk.byteLength > 6) {
                const rest = streamChunk.subarray(6)
                streamDelivered = true
                return new Promise<{ value?: Uint8Array; done: boolean }>((resolve) => {
                  queueMicrotask(() => resolve({ value: rest, done: false }))
                }).then((res) => {
                  streamChunk.subarray(0, 0)
                  return res
                })
              }
              return { done: true }
            },
          }),
        },
      }
    }
    close() {}
  }

  let secondReadSent = false
  class CleanChunkWebTransport extends WorkingWebTransport {
    override async createBidirectionalStream() {
      return {
        writable: {
          getWriter: () => ({
            write: async (chunk: Uint8Array) => {
              wtSent.push(chunk)
            },
          }),
        },
        readable: {
          getReader: () => ({
            read: async () => {
              if (!streamDelivered) {
                streamDelivered = true
                return { value: streamChunk.subarray(0, 6), done: false }
              }
              if (!secondReadSent) {
                secondReadSent = true
                return { value: streamChunk.subarray(6), done: false }
              }
              return new Promise<{ done: boolean }>(() => {})
            },
          }),
        },
      }
    }
  }

  const client = new PublishRealtimeClient({
    slug: "factory",
    discovery: {
      wsUrl: "ws://127.0.0.1:8080/api/public/projects/factory/realtime/ws",
      wtUrl: "https://127.0.0.1:4433/dt/realtime",
      certSha256Hex: "0f".repeat(32),
    },
    wtRaceTimeoutMs: 200,
    heartbeatIntervalMs: 0,
    webTransportCtor: CleanChunkWebTransport,
    onPublicationSync: (n) => pubSyncs.push(n.newRevision() ?? ""),
    onTelemetry: (t) => telemetrySeqs.push(t.sequence()),
  })

  client.start()
  await sleep(40)
  assert.equal(client.activeTransportKind, "webtransport")
  const hashes = capturedOpts?.serverCertificateHashes as Array<{ algorithm: string; value: Uint8Array }>
  assert.equal(hashes?.[0]?.algorithm, "sha-256")
  assert.equal(hashes?.[0]?.value.byteLength, 32)
  assert.deepEqual(pubSyncs, ["rev-9"])
  assert.deepEqual(telemetrySeqs, [42n])
  assert.ok(wtSent.length >= 1)
  client.dispose()
}

// 4. Failed reconnect (state === "reconnecting") MUST keep retrying + reset stale telemetry seq
{
  const sockets: WebSocketLike[] = []
  const receivedSeqs: bigint[] = []

  const client = new PublishRealtimeClient({
    slug: "factory",
    discovery: {
      wsUrl: "ws://127.0.0.1:8080/api/public/projects/factory/realtime/ws",
    },
    reconnectBaseMs: 20,
    reconnectMaxMs: 30,
    heartbeatIntervalMs: 0,
    createWebSocket: () => {
      const ws: WebSocketLike = {
        binaryType: "arraybuffer",
        readyState: 1,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send: () => {},
        close: () => {},
      }
      sockets.push(ws)
      return ws
    },
    onTelemetry: (tel) => receivedSeqs.push(tel.sequence()),
  })

  client.start()
  await sleep(10)
  assert.equal(sockets.length, 1)
  sockets[0]!.onopen?.({})
  sockets[0]!.onmessage?.({
    data: encodeDtrtFrame(DtrtLane.Telemetry3d, 100, DTRT_FLAG_DROP_ELIGIBLE, makeTelemetryDtdf(100n)),
  })
  assert.deepEqual(receivedSeqs, [100n])

  // Drop connection -> enters "reconnecting"
  sockets[0]!.onclose?.({})
  assert.equal(client.connectionState, "reconnecting")
  await sleep(45)
  assert.equal(sockets.length, 2)
  // Simulate failed reconnect attempt while state === "reconnecting"
  sockets[1]!.onclose?.({})
  await sleep(50)
  assert.ok(sockets.length >= 3, "client must retry after failed reconnect attempt")

  // Third socket succeeds (simulating server restart with seq reset to 1)
  sockets[2]!.onopen?.({})
  sockets[2]!.onmessage?.({
    data: encodeDtrtFrame(DtrtLane.Telemetry3d, 1, DTRT_FLAG_DROP_ELIGIBLE, makeTelemetryDtdf(1n)),
  })
  assert.deepEqual(receivedSeqs, [100n, 1n])
  client.dispose()
}

console.log("realtimeClient.test.ts passed")
