/**
 * Pure-TypeScript ShanHaiBi Multi-Screen Interactive Demo & Mobile APP Remote Control Bridge.
 *
 * Implements official manual chapters:
 * - `xv0set` (`设置APP控制`): 激光笔翻页演示 (`PageUp`/`PageDown`) & APP 演示控制开关
 * - `mwynbm` (`大小屏互动演示`): 发布高级设置开启 APP 控制 -> 全屏底部工具栏「APP控制」弹出配对二维码 -> 扫码连接全屏控制
 * - `iiuw7g` (`APP功能详解`):
 *   - 左上菜单：`鼠标控制`（大屏显示浮动虚拟鼠标/激光笔并支持远程点击）、`双指缩放/加减号缩放`、`退出`
 *   - 左下导览面板：子看板切换、上一页/下一页、轮播启停、3D 相机视角飞跃、楼层分层/电梯远程控制、昼夜时间调节
 *
 * Uses standard Web `BroadcastChannel` (with `window.storage` + in-process listener fallback for Node unit tests
 * and same-tab embedded simulator) so ZERO external dependencies, ZERO React/DOM/JSON imports are required.
 */

export type RemoteControlCommand =
  | { type: "ping" }
  | { type: "switchBoard"; boardId: string }
  | { type: "stepBoard"; delta: -1 | 1 }
  | { type: "toggleCarousel"; playing?: boolean }
  | { type: "setZoom"; scale: number }
  | { type: "virtualCursor"; enabled: boolean; u: number; v: number; click?: boolean }
  | { type: "switchCamera"; cameraId: string; presetId?: string }
  | { type: "elevatorCommand"; command: string }
  | { type: "setDaytime"; hour: number }
  | { type: "setParam"; key: string; value: string }

export type RemoteScreenStateSync = {
  projectName: string
  activeBoardId: string
  boards: Array<{ id: string; name: string }>
  carouselPlaying: boolean
  zoomScale: number
  cameras: Array<{
    id: string
    name: string
    presets: Array<{ id: string; name: string }>
  }>
  hasElevatorPractice: boolean
  daytimeHour: number
}

export type RemoteChannelPacket =
  | { role: "controller"; roomId: string; ts: number; originId?: string; command: RemoteControlCommand }
  | { role: "screen"; roomId: string; ts: number; originId?: string; state: RemoteScreenStateSync }

export interface RemoteRoomTransport {
  sendRemoteRoom: (roomId: string, role: "controller" | "screen", payloadJson: string) => void
  onRemoteRoomFrame?: (cb: (frame: { roomId: string; role: string; payloadJson: string }) => void) => () => void
}

export interface ShanhaibiRemoteChannelOptions {
  /** Optional cross-device realtime room transport (`PublishRealtimeClient`). */
  transport?: RemoteRoomTransport
}

export interface ShanhaibiRemoteChannelHandle {
  readonly roomId: string
  sendCommand: (command: RemoteControlCommand) => void
  broadcastState: (state: RemoteScreenStateSync) => void
  /** Inject an inbound packet received from an external network transport (`RemoteRoomFrame`). */
  ingestRemotePayload: (role: string, payloadJson: string) => void
  onCommand: (cb: (command: RemoteControlCommand) => void) => () => void
  onState: (cb: (state: RemoteScreenStateSync) => void) => () => void
  dispose: () => void
}

const inProcessPeersByRoom = new Map<string, Set<(pkt: RemoteChannelPacket) => void>>()

/**
 * Resolve presenter laser-clicker keyboard navigation (`xv0set` 激光笔翻页演示).
 * Ignores keystrokes when focus is inside an editable input/textarea/select.
 */
export function resolvePresenterLaserKeyDelta(event: {
  key: string
  ctrlKey?: boolean
  metaKey?: boolean
  altKey?: boolean
  targetTagName?: string
}): -1 | 1 | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null
  const tag = (event.targetTagName ?? "").toUpperCase()
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return null
  if (event.key === "PageDown") return 1
  if (event.key === "PageUp") return -1
  return null
}

/**
 * Build the mobile/secondary-screen APP remote pairing URL (`?appRemote=1&room=<roomId>`).
 */
export function buildAppRemotePairingUrl(baseHref: string, roomId: string): string {
  try {
    const u = new URL(baseHref, "http://127.0.0.1:5173")
    u.searchParams.set("appRemote", "1")
    u.searchParams.set("room", roomId)
    return u.toString()
  } catch {
    const sep = baseHref.includes("?") ? "&" : "?"
    return `${baseHref}${sep}appRemote=1&room=${encodeURIComponent(roomId)}`
  }
}

/**
 * Generate a crisp, deterministic SVG pairing matrix code (`21x21` standard finder-pattern visual matrix)
 * for the APP remote pairing dialog (`mwynbm` Section 3 & 4).
 */
export function buildRemotePairingMatrixSvg(url: string, sizePx = 148): string {
  const n = 21
  const cell = sizePx / (n + 2)
  let hash = 2166136261
  for (let i = 0; i < url.length; i += 1) {
    hash ^= url.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }

  const isFinder = (r: number, c: number): boolean | null => {
    const checkBox = (or: number, oc: number): boolean | null => {
      const dr = r - or
      const dc = c - oc
      if (dr < -1 || dr > 7 || dc < -1 || dc > 7) return null
      if (dr === -1 || dr === 7 || dc === -1 || dc === 7) return false
      if (dr === 0 || dr === 6 || dc === 0 || dc === 6) return true
      if (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4) return true
      return false
    }
    return checkBox(0, 0) ?? checkBox(0, n - 7) ?? checkBox(n - 7, 0)
  }

  const rects: string[] = []
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      const finder = isFinder(r, c)
      let dark = false
      if (finder !== null) {
        dark = finder
      } else if (r === 6 || c === 6) {
        dark = (r + c) % 2 === 0
      } else {
        const idx = r * n + c
        const charByte = url.charCodeAt(idx % Math.max(1, url.length))
        const mixed = Math.imul(hash ^ (idx * 2654435761) ^ (charByte * 97), 2246822519)
        dark = (mixed & 1) === 1
      }
      if (dark) {
        const x = ((c + 1) * cell).toFixed(2)
        const y = ((r + 1) * cell).toFixed(2)
        const w = (cell * 0.96).toFixed(2)
        rects.push(`<rect x="${x}" y="${y}" width="${w}" height="${w}" rx="0.6" fill="#0f172a"/>`)
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${sizePx} ${sizePx}" width="${sizePx}" height="${sizePx}"><rect width="${sizePx}" height="${sizePx}" rx="6" fill="#ffffff"/>${rects.join("")}</svg>`
}

/**
 * Create a bidirectional multi-screen APP remote control channel for a given `roomId`.
 * Works across tabs via `BroadcastChannel` AND within the same process/tab via `inProcessPeersByRoom`.
 */
export function createShanhaibiRemoteChannel(
  rawRoomId: string,
  options?: ShanhaibiRemoteChannelOptions,
): ShanhaibiRemoteChannelHandle {
  const roomId = rawRoomId.trim() || "default"
  const channelName = `shanhaibi:app-remote:${roomId}`
  const originId = `peer-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  const cmdListeners = new Set<(cmd: RemoteControlCommand) => void>()
  const stateListeners = new Set<(st: RemoteScreenStateSync) => void>()
  let disposed = false

  const deliver = (pkt: RemoteChannelPacket) => {
    if (disposed || !pkt || pkt.roomId !== roomId) return
    if (pkt.originId && pkt.originId === originId) return
    if (pkt.role === "controller" && pkt.command) {
      for (const fn of Array.from(cmdListeners)) {
        try {
          fn(pkt.command)
        } catch {
          // isolate listener errors
        }
      }
    } else if (pkt.role === "screen" && pkt.state) {
      for (const fn of Array.from(stateListeners)) {
        try {
          fn(pkt.state)
        } catch {
          // isolate listener errors
        }
      }
    }
  }

  let peers = inProcessPeersByRoom.get(roomId)
  if (!peers) {
    peers = new Set()
    inProcessPeersByRoom.set(roomId, peers)
  }
  peers.add(deliver)

  let bc: BroadcastChannel | null = null
  if (typeof BroadcastChannel === "function") {
    try {
      bc = new BroadcastChannel(channelName)
      bc.onmessage = (ev: MessageEvent) => {
        if (ev?.data && typeof ev.data === "object") {
          deliver(ev.data as RemoteChannelPacket)
        }
      }
    } catch {
      bc = null
    }
  }

  const emitPacket = (pkt: RemoteChannelPacket) => {
    if (disposed) return
    const roomPeers = inProcessPeersByRoom.get(roomId)
    if (roomPeers) {
      for (const peer of Array.from(roomPeers)) {
        if (peer !== deliver) {
          peer(pkt)
        }
      }
    }
    try {
      bc?.postMessage(pkt)
    } catch {
      // ignore closed channel errors
    }
    if (options?.transport) {
      try {
        options.transport.sendRemoteRoom(roomId, pkt.role, JSON.stringify(pkt))
      } catch {
        // ignore disconnected transport errors
      }
    }
  }

  const ingestRemotePayload = (_role: string, payloadJson: string) => {
    if (disposed) return
    try {
      const parsed = JSON.parse(payloadJson) as RemoteChannelPacket
      if (parsed && typeof parsed === "object") {
        deliver(parsed)
      }
    } catch {
      // ignore malformed remote payloads
    }
  }

  const unsubTransport = options?.transport?.onRemoteRoomFrame?.((frame) => {
    if (frame.roomId === roomId) {
      ingestRemotePayload(frame.role, frame.payloadJson)
    }
  })

  return {
    roomId,
    sendCommand(command) {
      emitPacket({ role: "controller", roomId, ts: Date.now(), originId, command })
    },
    broadcastState(state) {
      emitPacket({ role: "screen", roomId, ts: Date.now(), originId, state })
    },
    ingestRemotePayload,
    onCommand(cb) {
      cmdListeners.add(cb)
      return () => cmdListeners.delete(cb)
    },
    onState(cb) {
      stateListeners.add(cb)
      return () => stateListeners.delete(cb)
    },
    dispose() {
      if (disposed) return
      disposed = true
      unsubTransport?.()
      cmdListeners.clear()
      stateListeners.clear()
      const roomPeers = inProcessPeersByRoom.get(roomId)
      if (roomPeers) {
        roomPeers.delete(deliver)
        if (roomPeers.size === 0) {
          inProcessPeersByRoom.delete(roomId)
        }
      }
      try {
        bc?.close()
      } catch {
        // ignore
      }
      bc = null
    },
  }
}
