/**
 * Pure TypeScript adaptive realtime client (`WebTransport` QUIC/HTTP3 preferred, automatic
 * 300ms fallback to single-connection multiplexed Binary WebSocket `dtdf.v2`).
 *
 * Zero React/DOM imports so it bundles cleanly into `/publish/` standalone runtime and runs in
 * Node unit tests with injected transport factories.
 */

import {
  DataFeedKind,
  type ColumnarTableFrame,
  type ControlActionAck,
  type PublicationSyncNotice,
  type RealtimeWelcome,
  type RemoteRoomFrame,
  type SymbolDictionaryFrame,
  type TwinTelemetryFrame,
} from "@/lib/generated/data-feed/data_feed"
import {
  DTRT_FLAG_DROP_ELIGIBLE,
  DtrtLane,
  REALTIME_WS_SUBPROTOCOL,
  decodeDtdfEnvelope,
  decodeDtrtFrame,
  decodeDtrtStreamPrefix,
  encodeControlActionRequest,
  encodeDtrtFrame,
  encodeRealtimeHeartbeat,
  encodeRealtimeHello,
  encodeRealtimeSubscribe,
  encodeRealtimeUnsubscribe,
  encodeRemoteRoomFrame,
  isSeqNewerU16,
} from "@/lib/realtimeWire"

export type RealtimeTransportKind = "webtransport" | "websocket"
export type RealtimeConnectionState = "idle" | "connecting" | "connected" | "reconnecting" | "closed"

export interface RealtimeDiscoveryInfo {
  wsUrl: string
  wtUrl?: string | null
  certSha256Hex?: string | null
}

export interface PublishRealtimeClientOptions {
  slug: string
  revision?: string
  boardId?: string
  clientKind?: string
  guestPassword?: string
  params?: ReadonlyArray<[string, string]>
  sourceIds?: ReadonlyArray<string>
  remoteRoomId?: string
  discovery: RealtimeDiscoveryInfo
  /** Timeout before falling back from WebTransport to Binary WebSocket (default 300ms). */
  wtRaceTimeoutMs?: number
  /** Reconnect base backoff in ms (default 250ms, capped at 5000ms with jitter). */
  reconnectBaseMs?: number
  reconnectMaxMs?: number
  /** Heartbeat ping interval in ms (default 15000ms). */
  heartbeatIntervalMs?: number
  onStateChange?: (state: RealtimeConnectionState, transport: RealtimeTransportKind | null) => void
  onWelcome?: (welcome: RealtimeWelcome) => void
  onColumnarTable?: (frame: ColumnarTableFrame, rawDtdf: Uint8Array) => void
  onSymbolDictionary?: (frame: SymbolDictionaryFrame, rawDtdf: Uint8Array) => void
  onTelemetry?: (frame: TwinTelemetryFrame, rawDtdf: Uint8Array) => void
  onPublicationSync?: (notice: PublicationSyncNotice) => void
  onControlAck?: (ack: ControlActionAck) => void
  onRemoteRoom?: (frame: RemoteRoomFrame) => void
  onHeartbeat?: (nonce: bigint, rttMs: number, serverTimeMs: bigint) => void
  onError?: (message: string) => void
  /** Optional injection hooks for unit tests. */
  createWebSocket?: (url: string, protocols: string[]) => WebSocketLike
  webTransportCtor?: WebTransportCtorLike | null
}

export interface WebSocketLike {
  binaryType: string
  readyState: number
  onopen: ((ev: unknown) => void) | null
  onmessage: ((ev: { data: ArrayBuffer | Uint8Array | unknown }) => void) | null
  onerror: ((ev: unknown) => void) | null
  onclose: ((ev: unknown) => void) | null
  send: (data: Uint8Array) => void
  close: () => void
}

interface WebTransportReaderLike {
  read: () => Promise<{ value?: Uint8Array; done: boolean }>
  cancel?: () => Promise<void>
}

interface WebTransportWriterLike {
  write: (chunk: Uint8Array) => Promise<void>
  close?: () => Promise<void>
}

interface WebTransportLike {
  ready: Promise<void>
  closed: Promise<unknown>
  datagrams: {
    readable: { getReader: () => WebTransportReaderLike }
  }
  createBidirectionalStream: () => Promise<{
    readable: { getReader: () => WebTransportReaderLike }
    writable: { getWriter: () => WebTransportWriterLike }
  }>
  close: () => void
}

export type WebTransportCtorLike = new (
  url: string,
  options?: Record<string, unknown>,
) => WebTransportLike

export function hexToBytes(hex: string): Uint8Array | null {
  const clean = hex.trim().toLowerCase()
  if (clean.length !== 64 || !/^[0-9a-f]{64}$/.test(clean)) return null
  const out = new Uint8Array(32)
  for (let i = 0; i < 32; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

export function resolveAbsoluteWsUrl(wsUrl: string): string {
  if (/^wss?:\/\//i.test(wsUrl)) return wsUrl
  const loc = typeof globalThis !== "undefined" ? (globalThis as { location?: Location }).location : undefined
  if (!loc) return wsUrl
  const scheme = loc.protocol === "https:" ? "wss:" : "ws:"
  if (wsUrl.startsWith("/")) return `${scheme}//${loc.host}${wsUrl}`
  return `${scheme}//${loc.host}/${wsUrl}`
}

export function computeReconnectDelayMs(attempt: number, baseMs = 250, maxMs = 5000, random = Math.random): number {
  const exp = Math.min(maxMs, baseMs * 2 ** Math.min(attempt, 8))
  const jitter = 0.75 + random() * 0.5
  return Math.round(Math.min(maxMs, exp * jitter))
}

const MAX_STREAM_BUFFER_BYTES = 32 * 1024 * 1024

interface ActiveTransport {
  kind: RealtimeTransportKind
  sendFrame: (lane: DtrtLane, flags: number, dtdf: Uint8Array) => void
  close: () => void
}

export class PublishRealtimeClient {
  private readonly opts: PublishRealtimeClientOptions
  private state: RealtimeConnectionState = "idle"
  private transport: ActiveTransport | null = null
  private disposed = false
  private connectEpoch = 0
  private reconnectAttempt = 0
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private heartbeatNonce = 1n
  private seqOut: [number, number, number, number, number] = [0, 0, 0, 0, 0]
  private lastTelemetrySeq = 0n
  private lastTelemetrySeqLow16: number | null = null
  private readonly tableSeqCursors = new Map<string, bigint>()
  private subscribedSources = new Set<string>()
  private activeBoardId: string | undefined
  private activeParams: Array<[string, string]>
  private activeRoomId: string | undefined
  private requestCounter = 0

  constructor(opts: PublishRealtimeClientOptions) {
    this.opts = opts
    this.activeBoardId = opts.boardId
    this.activeParams = opts.params ? [...opts.params] : []
    this.activeRoomId = opts.remoteRoomId
    if (opts.sourceIds) {
      for (const id of opts.sourceIds) {
        const trimmed = id.trim()
        if (trimmed) this.subscribedSources.add(trimmed)
      }
    }
  }

  get connectionState(): RealtimeConnectionState {
    return this.state
  }

  get activeTransportKind(): RealtimeTransportKind | null {
    return this.transport?.kind ?? null
  }

  start(): void {
    if (this.disposed || this.state === "connecting" || this.state === "connected") return
    this.setState(this.reconnectAttempt > 0 ? "reconnecting" : "connecting", null)
    void this.connectWithRace()
  }

  dispose(): void {
    this.disposed = true
    this.connectEpoch += 1
    this.clearTimers()
    if (this.transport) {
      try {
        this.transport.close()
      } catch {
        // ignore close errors
      }
      this.transport = null
    }
    this.setState("closed", null)
  }

  subscribe(update: {
    boardId?: string
    sourceIds?: ReadonlyArray<string>
    params?: ReadonlyArray<[string, string]>
    remoteRoomId?: string
  }): void {
    if (update.boardId !== undefined) this.activeBoardId = update.boardId
    if (update.params !== undefined) this.activeParams = [...update.params]
    if (update.remoteRoomId !== undefined) this.activeRoomId = update.remoteRoomId
    if (update.sourceIds) {
      for (const id of update.sourceIds) {
        const trimmed = id.trim()
        if (trimmed) this.subscribedSources.add(trimmed)
      }
    }
    this.flushSubscribe()
  }

  unsubscribe(sourceIds?: ReadonlyArray<string>, remoteRoomId?: string): void {
    if (sourceIds) {
      for (const id of sourceIds) this.subscribedSources.delete(id.trim())
    }
    if (remoteRoomId && this.activeRoomId === remoteRoomId) {
      this.activeRoomId = undefined
    }
    if (!this.transport) return
    const payload = encodeRealtimeUnsubscribe({ sourceIds, remoteRoomId })
    this.transport.sendFrame(DtrtLane.Control, 0, payload)
  }

  sendControlAction(action: string, sourceId?: string, targetId?: string, payloadJson?: string): string {
    this.requestCounter += 1
    const requestId = `req-${Date.now()}-${this.requestCounter}`
    if (this.transport) {
      const payload = encodeControlActionRequest({
        requestId,
        action,
        sourceId,
        targetId,
        payloadJson,
      })
      this.transport.sendFrame(DtrtLane.Writeback, 0, payload)
    }
    return requestId
  }

  sendRemoteRoom(roomId: string, role: "controller" | "screen", payloadJson: string): void {
    if (!this.transport) return
    const payload = encodeRemoteRoomFrame(roomId, role, BigInt(Date.now()), payloadJson)
    this.transport.sendFrame(DtrtLane.RemoteRoom, 0, payload)
  }

  private setState(next: RealtimeConnectionState, kind: RealtimeTransportKind | null): void {
    this.state = next
    this.opts.onStateChange?.(next, kind)
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private nextSeq(lane: DtrtLane): number {
    const cur = this.seqOut[lane]!
    this.seqOut[lane] = (cur + 1) & 0xffff
    return cur
  }

  private flushSubscribe(): void {
    if (!this.transport) return
    if (this.subscribedSources.size === 0 && !this.activeRoomId && !this.activeBoardId) return
    const payload = encodeRealtimeSubscribe({
      boardId: this.activeBoardId,
      sourceIds: Array.from(this.subscribedSources),
      params: this.activeParams,
      remoteRoomId: this.activeRoomId,
    })
    this.transport.sendFrame(DtrtLane.Control, 0, payload)
  }

  private sendHelloAndStartLoops(active: ActiveTransport, epoch: number): void {
    if (this.disposed || epoch !== this.connectEpoch) {
      active.close()
      return
    }
    this.transport = active
    this.reconnectAttempt = 0
    // Server restarts or fresh sessions reset per-session DTRT u16 datagram sequences.
    this.lastTelemetrySeqLow16 = null
    this.setState("connected", active.kind)
    const hello = encodeRealtimeHello({
      slug: this.opts.slug,
      revision: this.opts.revision,
      boardId: this.activeBoardId,
      clientKind: this.opts.clientKind ?? "web",
      guestPassword: this.opts.guestPassword,
      params: this.activeParams,
      lastTableSeqs: Array.from(this.tableSeqCursors.entries()),
      lastTelemetrySeq: this.lastTelemetrySeq,
    })
    active.sendFrame(DtrtLane.Control, 0, hello)
    this.flushSubscribe()

    const hbMs = this.opts.heartbeatIntervalMs ?? 15_000
    if (hbMs > 0) {
      this.heartbeatTimer = setInterval(() => {
        if (!this.transport) return
        const nonce = this.heartbeatNonce++
        this.transport.sendFrame(DtrtLane.Control, 0, encodeRealtimeHeartbeat(nonce, BigInt(Date.now())))
      }, hbMs)
    }
  }

  private handleDisconnected(): void {
    if (this.disposed) return
    this.connectEpoch += 1
    this.clearTimers()
    this.transport = null
    const delay = computeReconnectDelayMs(
      this.reconnectAttempt,
      this.opts.reconnectBaseMs ?? 250,
      this.opts.reconnectMaxMs ?? 5000,
    )
    this.reconnectAttempt += 1
    this.setState("reconnecting", null)
    this.reconnectTimer = setTimeout(() => {
      if (!this.disposed) void this.connectWithRace()
    }, delay)
  }

  private handleDecodedFrame(lane: DtrtLane, seqLow16: number, flags: number, dtdf: Uint8Array): void {
    if (lane === DtrtLane.Telemetry3d && (flags & DTRT_FLAG_DROP_ELIGIBLE) !== 0) {
      if (this.lastTelemetrySeqLow16 !== null && !isSeqNewerU16(seqLow16, this.lastTelemetrySeqLow16)) {
        return
      }
      this.lastTelemetrySeqLow16 = seqLow16
    }

    let env
    try {
      env = decodeDtdfEnvelope(dtdf)
    } catch (err) {
      this.opts.onError?.(err instanceof Error ? err.message : "Invalid DTDF frame")
      return
    }

    switch (env.kind()) {
      case DataFeedKind.RealtimeWelcome: {
        const msg = env.realtimeWelcome()
        if (msg) this.opts.onWelcome?.(msg)
        break
      }
      case DataFeedKind.ColumnarTableFrame: {
        const msg = env.columnarTable()
        if (msg) {
          const srcId = msg.sourceId()
          if (srcId) {
            const seq = msg.sequence()
            const prev = this.tableSeqCursors.get(srcId)
            if (prev === undefined || seq > prev) {
              this.tableSeqCursors.set(srcId, seq)
            }
          }
          this.opts.onColumnarTable?.(msg, dtdf)
        }
        break
      }
      case DataFeedKind.RealtimeHeartbeat: {
        const msg = env.realtimeHeartbeat()
        if (msg && msg.isPong()) {
          const rttMs = Math.max(0, Date.now() - Number(msg.clientTimeMs()))
          this.opts.onHeartbeat?.(msg.nonce(), rttMs, msg.serverTimeMs())
        }
        break
      }
      case DataFeedKind.SymbolDictionaryFrame: {
        const msg = env.symbolDictionary()
        if (msg) this.opts.onSymbolDictionary?.(msg, dtdf)
        break
      }
      case DataFeedKind.TwinTelemetryFrame: {
        const msg = env.twinTelemetry()
        if (msg) {
          const seq = msg.sequence()
          if (seq > this.lastTelemetrySeq) this.lastTelemetrySeq = seq
          this.opts.onTelemetry?.(msg, dtdf)
        }
        break
      }
      case DataFeedKind.PublicationSyncNotice: {
        const msg = env.publicationSync()
        if (msg) this.opts.onPublicationSync?.(msg)
        break
      }
      case DataFeedKind.ControlActionAck: {
        const msg = env.controlActionAck()
        if (msg) this.opts.onControlAck?.(msg)
        break
      }
      case DataFeedKind.RemoteRoomFrame: {
        const msg = env.remoteRoom()
        if (msg) this.opts.onRemoteRoom?.(msg)
        break
      }
      case DataFeedKind.Error: {
        this.opts.onError?.(env.errorMessage() ?? "Realtime server error")
        break
      }
      default:
        break
    }
  }

  private async connectWithRace(): Promise<void> {
    if (this.disposed) return
    const epoch = ++this.connectEpoch
    const wtUrl = this.opts.discovery.wtUrl?.trim()
    const wtCtor =
      this.opts.webTransportCtor !== undefined
        ? this.opts.webTransportCtor
        : (globalThis as { WebTransport?: WebTransportCtorLike }).WebTransport ?? null

    if (wtUrl && wtCtor) {
      const winner = await this.tryWebTransportWithTimeout(
        wtCtor,
        wtUrl,
        this.opts.wtRaceTimeoutMs ?? 300,
        epoch,
      )
      if (this.disposed || epoch !== this.connectEpoch) {
        winner?.close()
        return
      }
      if (winner) {
        this.sendHelloAndStartLoops(winner, epoch)
        return
      }
    }

    if (!this.disposed && epoch === this.connectEpoch) {
      this.connectWebSocket(epoch)
    }
  }

  private async tryWebTransportWithTimeout(
    WtCtor: WebTransportCtorLike,
    wtUrl: string,
    timeoutMs: number,
    epoch: number,
  ): Promise<ActiveTransport | null> {
    const targetUrl = wtUrl.includes("slug=")
      ? wtUrl
      : `${wtUrl}${wtUrl.includes("?") ? "&" : "?"}slug=${encodeURIComponent(this.opts.slug)}`
    const options: Record<string, unknown> = {
      protocols: [REALTIME_WS_SUBPROTOCOL],
    }
    const fpHex = this.opts.discovery.certSha256Hex
    if (fpHex) {
      const hashBytes = hexToBytes(fpHex)
      if (hashBytes) {
        options.serverCertificateHashes = [{ algorithm: "sha-256", value: hashBytes }]
      }
    }

    let wt: WebTransportLike | null = null
    let timedOut = false
    const timer = new Promise<null>((resolve) => {
      const id = setTimeout(() => {
        timedOut = true
        resolve(null)
      }, timeoutMs)
      // Avoid blocking Node process exit in tests.
      if (typeof (id as { unref?: () => void }).unref === "function") {
        (id as { unref: () => void }).unref()
      }
    })

    const attempt = (async (): Promise<ActiveTransport | null> => {
      try {
        wt = new WtCtor(targetUrl, options)
        await wt.ready
        if (timedOut || this.disposed || epoch !== this.connectEpoch) {
          wt.close()
          return null
        }
        const bi = await wt.createBidirectionalStream()
        const writer = bi.writable.getWriter()
        const reader = bi.readable.getReader()
        const datagramReader = wt.datagrams.readable.getReader()
        const wtRef = wt

        let writeChain: Promise<void> = Promise.resolve()
        const active: ActiveTransport = {
          kind: "webtransport",
          sendFrame: (lane, flags, dtdf) => {
            const framed = encodeDtrtFrame(lane, this.nextSeq(lane), flags, dtdf)
            writeChain = writeChain
              .then(() => writer.write(framed))
              .catch(() => {
                // close loop triggers reconnect
              })
          },
          close: () => {
            void writer.close?.()
            void reader.cancel?.()
            void datagramReader.cancel?.()
            wtRef.close()
          },
        }

        // Start concurrent datagram & reliable stream read loops.
        void this.pumpWebTransportDatagrams(datagramReader)
        void this.pumpWebTransportStream(reader, active)
        void wt.closed
          .catch(() => {})
          .finally(() => {
            if (this.transport === active) this.handleDisconnected()
          })
        return active
      } catch {
        try {
          wt?.close()
        } catch {
          // ignore
        }
        return null
      }
    })()

    return Promise.race([attempt, timer])
  }

  private async pumpWebTransportDatagrams(reader: WebTransportReaderLike): Promise<void> {
    try {
      while (!this.disposed) {
        const { value, done } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        try {
          const decoded = decodeDtrtFrame(value)
          this.handleDecodedFrame(
            decoded.header.lane,
            decoded.header.seqLow16,
            decoded.header.flags,
            decoded.payload,
          )
        } catch (err) {
          this.opts.onError?.(err instanceof Error ? err.message : "Bad DTRT datagram")
        }
      }
    } catch {
      // session closed
    }
  }

  private async pumpWebTransportStream(
    reader: WebTransportReaderLike,
    active: ActiveTransport,
  ): Promise<void> {
    let backing = new Uint8Array(4096)
    let readPos = 0
    let writePos = 0
    try {
      while (!this.disposed) {
        const { value, done } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue

        const buffered = writePos - readPos
        const needed = buffered + value.byteLength
        if (needed > MAX_STREAM_BUFFER_BYTES) {
          this.opts.onError?.("WebTransport stream buffer exceeded limit")
          break
        }
        if (writePos + value.byteLength > backing.byteLength) {
          if (needed <= backing.byteLength) {
            backing.copyWithin(0, readPos, writePos)
          } else {
            let nextCap = Math.max(4096, backing.byteLength * 2)
            while (nextCap < needed) nextCap *= 2
            nextCap = Math.min(nextCap, MAX_STREAM_BUFFER_BYTES)
            const next = new Uint8Array(nextCap)
            next.set(backing.subarray(readPos, writePos), 0)
            backing = next
          }
          readPos = 0
          writePos = buffered
        }
        backing.set(value, writePos)
        writePos += value.byteLength

        while (readPos < writePos) {
          const frame = decodeDtrtStreamPrefix(backing.subarray(readPos, writePos))
          if (!frame) break
          readPos += frame.consumed
          this.handleDecodedFrame(
            frame.header.lane,
            frame.header.seqLow16,
            frame.header.flags,
            frame.payload,
          )
        }
        if (readPos === writePos) {
          readPos = 0
          writePos = 0
          if (backing.byteLength > 256 * 1024) {
            backing = new Uint8Array(4096)
          }
        }
      }
    } catch {
      // session closed
    } finally {
      if (this.transport === active) this.handleDisconnected()
    }
  }

  private connectWebSocket(epoch: number): void {
    const absUrl = resolveAbsoluteWsUrl(this.opts.discovery.wsUrl)
    let ws: WebSocketLike
    try {
      ws = this.opts.createWebSocket
        ? this.opts.createWebSocket(absUrl, [REALTIME_WS_SUBPROTOCOL])
        : (new WebSocket(absUrl, [REALTIME_WS_SUBPROTOCOL]) as unknown as WebSocketLike)
    } catch (err) {
      this.opts.onError?.(err instanceof Error ? err.message : "Failed to open WebSocket")
      if (!this.disposed && epoch === this.connectEpoch) {
        this.handleDisconnected()
      }
      return
    }
    ws.binaryType = "arraybuffer"

    const active: ActiveTransport = {
      kind: "websocket",
      sendFrame: (lane, flags, dtdf) => {
        if (ws.readyState !== 1) return
        ws.send(encodeDtrtFrame(lane, this.nextSeq(lane), flags, dtdf))
      },
      close: () => ws.close(),
    }

    ws.onopen = () => {
      if (this.disposed || epoch !== this.connectEpoch) {
        ws.close()
        return
      }
      this.sendHelloAndStartLoops(active, epoch)
    }

    ws.onmessage = (ev: { data: unknown }) => {
      if (this.disposed || epoch !== this.connectEpoch) return
      const raw = ev.data
      const bytes =
        raw instanceof Uint8Array
          ? raw
          : raw instanceof ArrayBuffer
            ? new Uint8Array(raw)
            : null
      if (!bytes) return
      try {
        const decoded = decodeDtrtFrame(bytes)
        this.handleDecodedFrame(
          decoded.header.lane,
          decoded.header.seqLow16,
          decoded.header.flags,
          decoded.payload,
        )
      } catch (err) {
        this.opts.onError?.(err instanceof Error ? err.message : "Bad DTRT WebSocket frame")
      }
    }

    ws.onerror = () => {
      // close handler schedules reconnect
    }

    ws.onclose = () => {
      if (this.disposed || epoch !== this.connectEpoch) return
      if (
        this.transport === active ||
        this.state === "connecting" ||
        this.state === "reconnecting"
      ) {
        this.handleDisconnected()
      }
    }
  }
}
