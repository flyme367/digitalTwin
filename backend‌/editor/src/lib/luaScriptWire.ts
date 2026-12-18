/**
 * Flat binary wire codec (`DTLB` v1) matching `engine-rs/crates/scripting/src/wire.rs` bit-for-bit.
 *
 * Designed for zero-copy `ArrayBuffer` Transferable exchange between the main thread / Bevy WASM
 * and the dedicated Wasmoon Lua 5.4 Web Worker without `JSON.stringify` on hot paths.
 *
 * ZERO React imports (100% publish-bundle, Web Worker, and Node test safe).
 */

export const DTLB_MAGIC = [0x44, 0x54, 0x4c, 0x42] as const // "DTLB"
export const DTLB_VERSION = 1
export const DTLB_HEADER_BYTES = 16
export const DTLB_STR_NONE = 0xffff_ffff

export const LUA_PATCH_POSITION = 1 << 0
export const LUA_PATCH_ROTATION_DEG = 1 << 1
export const LUA_PATCH_SCALE = 1 << 2
export const LUA_PATCH_VISIBLE = 1 << 3
export const LUA_PATCH_OPACITY = 1 << 4
export const LUA_PATCH_VISIBLE_VALUE = 1 << 5
export const LUA_PATCH_FIELD_MASK =
  LUA_PATCH_POSITION |
  LUA_PATCH_ROTATION_DEG |
  LUA_PATCH_SCALE |
  LUA_PATCH_VISIBLE |
  LUA_PATCH_OPACITY

export const LUA_SNAPSHOT_NODE_VISIBLE = 1 << 0

const KIND_INPUT_CONFIGURE_SANDBOX = 1
const KIND_INPUT_LOAD_SCRIPTS = 2
const KIND_INPUT_UNLOAD_SCRIPT = 3
const KIND_INPUT_CLEAR_SCRIPTS = 4
const KIND_INPUT_TICK_BATCH = 5
const KIND_INPUT_DISPATCH_EVENT = 6
const KIND_INPUT_SHUTDOWN = 7
const KIND_OUTPUT_COMMAND_BATCH = 100

const TELEMETRY_HAS_NUMBER = 1 << 0
const TELEMETRY_HAS_TEXT = 1 << 1

const CMD_PATCH_NODES = 1
const CMD_SWITCH_NODE_STATE = 2
const CMD_SELECT_NODES = 3
const CMD_SET_CAMERA_POSE = 4
const CMD_FLY_TO_PRESET = 5
const CMD_RAISE_ALARM = 6
const CMD_EMIT_EVENT = 7
const CMD_LOG = 8
const CMD_SCRIPT_ERROR = 9
const CMD_BATCH_COMPLETE = 10
const CMD_SET_NODE_HIGHLIGHT = 11
const CMD_CONTROL_ANIMATION = 12
const CMD_SET_NODE_BADGE_TEXT = 13

const ANIM_OPT_HAS_SPEED = 1 << 0
const ANIM_OPT_HAS_LOOP = 1 << 1
const ANIM_OPT_LOOP_VALUE = 1 << 2
const ANIM_OPT_HAS_FRAME = 1 << 3

const MAX_STR_TABLE_ENTRIES = 512_000
const MAX_ARRAY_ENTRIES = 250_000
const MAX_STRING_BYTES = 16 * 1024 * 1024

export type LuaVec3 = [number, number, number]

export interface LuaSandboxPolicy {
  maxInstructionsPerTick: number
  maxTickDurationMs: number
  maxMemoryBytes: number
  maxCommandsPerTick: number
  maxLogBytesPerTick: number
}

export const DEFAULT_LUA_SANDBOX_POLICY: LuaSandboxPolicy = {
  maxInstructionsPerTick: 200_000,
  maxTickDurationMs: 50,
  maxMemoryBytes: 16 * 1024 * 1024,
  maxCommandsPerTick: 10_000,
  maxLogBytesPerTick: 64 * 1024,
}

export interface LuaScriptSource {
  id: string
  name: string
  targetNodeId?: string
  enabled: boolean
  code: string
}

export interface LuaNodeSnapshotEntry {
  nodeId: string
  position: LuaVec3
  rotationDeg: LuaVec3
  scale: LuaVec3
  visible: boolean
  opacity: number
}

export interface LuaTelemetrySample {
  nodeId: string
  metric: string
  value?: number
  text?: string
  timestampMs: number
}

export interface LuaScriptEventInput {
  targetNodeId?: string
  eventName: string
  payloadJson: string
}

export interface LuaTickBatchSnapshot {
  tickSeq: number
  dtSec: number
  elapsedSec: number
  nodes: LuaNodeSnapshotEntry[]
  telemetry: LuaTelemetrySample[]
  events: LuaScriptEventInput[]
}

export type LuaScriptInput =
  | { kind: "configureSandbox"; policy: LuaSandboxPolicy }
  | { kind: "loadScripts"; scripts: LuaScriptSource[] }
  | { kind: "unloadScript"; scriptId: string }
  | { kind: "clearScripts" }
  | { kind: "tickBatch"; batch: LuaTickBatchSnapshot }
  | { kind: "dispatchEvent"; event: LuaScriptEventInput }
  | { kind: "shutdown" }

export interface LuaNodePatchCommand {
  nodeId: string
  flags: number
  position: LuaVec3
  rotationDeg: LuaVec3
  scale: LuaVec3
  visible: boolean
  opacity: number
}

export type LuaAlarmSeverity = "info" | "warning" | "critical"
export type LuaAnimationControlAction = "play" | "pause" | "stop" | "seek"
export type LuaScriptLogLevel = "debug" | "info" | "warn" | "error"
export type LuaScriptErrorKind =
  | "syntax"
  | "runtime"
  | "instructionLimitExceeded"
  | "timeout"
  | "memoryLimitExceeded"
  | "sandboxViolation"
  | "workerCrashed"

export type LuaScriptCommand =
  | { kind: "patchNodes"; slotId: string; patches: LuaNodePatchCommand[] }
  | { kind: "switchNodeState"; slotId: string; nodeId: string; stateName: string }
  | { kind: "selectNodes"; slotId: string; nodeIds: string[] }
  | { kind: "setCameraPose"; position: LuaVec3; target: LuaVec3 }
  | { kind: "flyToPreset"; cameraId: string; presetId: string; durationSec: number }
  | {
      kind: "raiseAlarm"
      scriptId: string
      nodeId?: string
      severity: LuaAlarmSeverity
      code: string
      message: string
    }
  | {
      kind: "emitEvent"
      scriptId: string
      targetNodeId?: string
      eventName: string
      payloadJson: string
    }
  | { kind: "log"; scriptId: string; level: LuaScriptLogLevel; message: string }
  | { kind: "scriptError"; scriptId: string; errorKind: LuaScriptErrorKind; message: string }
  | { kind: "batchComplete"; tickSeq: number; elapsedUs: number; executedScripts: number }
  | {
      kind: "setNodeHighlight"
      slotId: string
      nodeId: string
      color?: string
      intensity: number
      pulseHz: number
    }
  | {
      kind: "controlAnimation"
      slotId: string
      nodeId: string
      action: LuaAnimationControlAction
      clipName?: string
      speed?: number
      loopAnim?: boolean
      frame?: number
    }
  | {
      kind: "setNodeBadgeText"
      slotId: string
      nodeId: string
      itemKey?: string
      text: string
      textColor?: string
      fontSize?: number
    }

const ANIM_ACTION_TO_BYTE: Record<LuaAnimationControlAction, number> = {
  play: 0,
  pause: 1,
  stop: 2,
  seek: 3,
}
const BYTE_TO_ANIM_ACTION: readonly LuaAnimationControlAction[] = [
  "play",
  "pause",
  "stop",
  "seek",
]

const SEVERITY_TO_BYTE: Record<LuaAlarmSeverity, number> = {
  info: 0,
  warning: 1,
  critical: 2,
}
const BYTE_TO_SEVERITY: readonly LuaAlarmSeverity[] = ["info", "warning", "critical"]

const LOG_LEVEL_TO_BYTE: Record<LuaScriptLogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
}
const BYTE_TO_LOG_LEVEL: readonly LuaScriptLogLevel[] = ["debug", "info", "warn", "error"]

const ERROR_KIND_TO_BYTE: Record<LuaScriptErrorKind, number> = {
  syntax: 0,
  runtime: 1,
  instructionLimitExceeded: 2,
  timeout: 3,
  memoryLimitExceeded: 4,
  sandboxViolation: 5,
  workerCrashed: 6,
}
const BYTE_TO_ERROR_KIND: readonly LuaScriptErrorKind[] = [
  "syntax",
  "runtime",
  "instructionLimitExceeded",
  "timeout",
  "memoryLimitExceeded",
  "sandboxViolation",
  "workerCrashed",
]

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder("utf-8", { fatal: true })

class BinaryWriter {
  private buf: Uint8Array
  private view: DataView
  private pos = 0

  constructor(initialCapacity = 256) {
    this.buf = new Uint8Array(Math.max(32, initialCapacity))
    this.view = new DataView(this.buf.buffer)
  }

  private ensure(extra: number): void {
    const needed = this.pos + extra
    if (needed <= this.buf.length) return
    let nextCap = this.buf.length * 2
    while (nextCap < needed) nextCap *= 2
    const next = new Uint8Array(nextCap)
    next.set(this.buf.subarray(0, this.pos))
    this.buf = next
    this.view = new DataView(this.buf.buffer)
  }

  writeU8(v: number): void {
    this.ensure(1)
    this.buf[this.pos] = v & 0xff
    this.pos += 1
  }

  writeU16(v: number): void {
    this.ensure(2)
    this.view.setUint16(this.pos, v >>> 0, true)
    this.pos += 2
  }

  writeU32(v: number): void {
    this.ensure(4)
    this.view.setUint32(this.pos, v >>> 0, true)
    this.pos += 4
  }

  writeU64(v: number): void {
    this.ensure(8)
    const safe = Number.isFinite(v) && v >= 0 ? Math.trunc(v) : 0
    this.view.setBigUint64(this.pos, BigInt(safe), true)
    this.pos += 8
  }

  writeF32(v: number): void {
    this.ensure(4)
    this.view.setFloat32(this.pos, v, true)
    this.pos += 4
  }

  writeF64(v: number): void {
    this.ensure(8)
    this.view.setFloat64(this.pos, v, true)
    this.pos += 8
  }

  writeVec3(v: LuaVec3): void {
    this.writeF32(v[0])
    this.writeF32(v[1])
    this.writeF32(v[2])
  }

  writeBytes(bytes: Uint8Array): void {
    this.ensure(bytes.byteLength)
    this.buf.set(bytes, this.pos)
    this.pos += bytes.byteLength
  }

  writeStr(s: string): void {
    const encoded = textEncoder.encode(s)
    this.writeU32(encoded.byteLength)
    this.writeBytes(encoded)
  }

  writeOptStr(s: string | undefined): void {
    if (s === undefined) {
      this.writeU8(0)
      return
    }
    this.writeU8(1)
    this.writeStr(s)
  }

  beginFrame(kind: number): void {
    this.writeU8(DTLB_MAGIC[0])
    this.writeU8(DTLB_MAGIC[1])
    this.writeU8(DTLB_MAGIC[2])
    this.writeU8(DTLB_MAGIC[3])
    this.writeU16(DTLB_VERSION)
    this.writeU16(kind)
    this.writeU32(0)
    this.writeU32(0)
  }

  finishFrame(): ArrayBuffer {
    const payloadLen = Math.max(0, this.pos - DTLB_HEADER_BYTES)
    this.view.setUint32(12, payloadLen >>> 0, true)
    return this.buf.buffer.slice(0, this.pos) as ArrayBuffer
  }

  toUint8Array(): Uint8Array {
    return this.buf.subarray(0, this.pos)
  }
}

class BinaryReader {
  private readonly bytes: Uint8Array
  private readonly view: DataView
  private pos = 0

  constructor(input: ArrayBuffer | Uint8Array) {
    this.bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength)
  }

  private assertAvailable(len: number): void {
    if (len < 0 || this.pos + len > this.bytes.byteLength) {
      throw new Error("DTLB unexpected EOF")
    }
  }

  readU8(): number {
    this.assertAvailable(1)
    const v = this.bytes[this.pos]!
    this.pos += 1
    return v
  }

  readU16(): number {
    this.assertAvailable(2)
    const v = this.view.getUint16(this.pos, true)
    this.pos += 2
    return v
  }

  readU32(): number {
    this.assertAvailable(4)
    const v = this.view.getUint32(this.pos, true)
    this.pos += 4
    return v
  }

  readU64(): number {
    this.assertAvailable(8)
    const v = Number(this.view.getBigUint64(this.pos, true))
    this.pos += 8
    return v
  }

  readF32(): number {
    this.assertAvailable(4)
    const v = this.view.getFloat32(this.pos, true)
    this.pos += 4
    return v
  }

  readF64(): number {
    this.assertAvailable(8)
    const v = this.view.getFloat64(this.pos, true)
    this.pos += 8
    return v
  }

  readVec3(): LuaVec3 {
    return [this.readF32(), this.readF32(), this.readF32()]
  }

  readStr(): string {
    const len = this.readU32()
    if (len > MAX_STRING_BYTES) {
      throw new Error("DTLB string length exceeds limit")
    }
    this.assertAvailable(len)
    const slice = this.bytes.subarray(this.pos, this.pos + len)
    this.pos += len
    return textDecoder.decode(slice)
  }

  readOptStr(): string | undefined {
    const tag = this.readU8()
    if (tag === 0) return undefined
    if (tag === 1) return this.readStr()
    throw new Error(`DTLB invalid opt_str tag: ${tag}`)
  }

  readStrTable(): string[] {
    const count = this.readU32()
    if (count > MAX_STR_TABLE_ENTRIES) {
      throw new Error("DTLB string table exceeds limit")
    }
    const table: string[] = []
    for (let i = 0; i < count; i += 1) {
      table.push(this.readStr())
    }
    return table
  }

  readHeader(): number {
    this.assertAvailable(DTLB_HEADER_BYTES)
    if (
      this.bytes[0] !== DTLB_MAGIC[0] ||
      this.bytes[1] !== DTLB_MAGIC[1] ||
      this.bytes[2] !== DTLB_MAGIC[2] ||
      this.bytes[3] !== DTLB_MAGIC[3]
    ) {
      throw new Error("DTLB invalid magic header")
    }
    this.pos = 4
    const version = this.readU16()
    if (version !== DTLB_VERSION) {
      throw new Error(`DTLB unsupported version: ${version}`)
    }
    const kind = this.readU16()
    this.readU32() // flags
    const declared = this.readU32()
    const actual = this.bytes.byteLength - DTLB_HEADER_BYTES
    if (declared !== actual) {
      throw new Error(`DTLB payload length mismatch: declared ${declared}, actual ${actual}`)
    }
    return kind
  }
}

class StringInterner {
  private readonly map = new Map<string, number>()
  readonly entries: string[] = []

  intern(value: string): number {
    const existing = this.map.get(value)
    if (existing !== undefined) return existing
    const idx = this.entries.length
    this.entries.push(value)
    this.map.set(value, idx)
    return idx
  }

  internOpt(value: string | undefined): number {
    return value === undefined ? DTLB_STR_NONE : this.intern(value)
  }

  writeTo(writer: BinaryWriter): void {
    writer.writeU32(this.entries.length)
    for (let i = 0; i < this.entries.length; i += 1) {
      writer.writeStr(this.entries[i]!)
    }
  }
}

function resolveStr(table: readonly string[], idx: number): string {
  if (idx >= table.length) {
    throw new Error(`DTLB string table index out of bounds: ${idx}`)
  }
  return table[idx]!
}

function resolveOptStr(table: readonly string[], idx: number): string | undefined {
  if (idx === DTLB_STR_NONE) return undefined
  return resolveStr(table, idx)
}

/**
 * Encodes a [`LuaScriptInput`] into a Transferable `ArrayBuffer` (`DTLB` v1).
 */
export function encodeLuaScriptInput(input: LuaScriptInput): ArrayBuffer {
  switch (input.kind) {
    case "configureSandbox": {
      const w = new BinaryWriter(48)
      w.beginFrame(KIND_INPUT_CONFIGURE_SANDBOX)
      w.writeU32(input.policy.maxInstructionsPerTick)
      w.writeU64(input.policy.maxTickDurationMs)
      w.writeU64(input.policy.maxMemoryBytes)
      w.writeU32(input.policy.maxCommandsPerTick)
      w.writeU32(input.policy.maxLogBytesPerTick)
      return w.finishFrame()
    }
    case "loadScripts": {
      const w = new BinaryWriter(input.scripts.length * 128 + 32)
      w.beginFrame(KIND_INPUT_LOAD_SCRIPTS)
      w.writeU32(input.scripts.length)
      for (const script of input.scripts) {
        w.writeStr(script.id)
        w.writeStr(script.name)
        w.writeOptStr(script.targetNodeId)
        w.writeU8(script.enabled ? 1 : 0)
        w.writeStr(script.code)
      }
      return w.finishFrame()
    }
    case "unloadScript": {
      const w = new BinaryWriter(input.scriptId.length + 32)
      w.beginFrame(KIND_INPUT_UNLOAD_SCRIPT)
      w.writeStr(input.scriptId)
      return w.finishFrame()
    }
    case "clearScripts": {
      const w = new BinaryWriter(DTLB_HEADER_BYTES)
      w.beginFrame(KIND_INPUT_CLEAR_SCRIPTS)
      return w.finishFrame()
    }
    case "tickBatch": {
      const { batch } = input
      const interner = new StringInterner()
      const nodeIndices = batch.nodes.map((n) => interner.intern(n.nodeId))
      const telIndices = batch.telemetry.map((t) => [
        interner.intern(t.nodeId),
        interner.intern(t.metric),
        interner.internOpt(t.text),
      ] as const)
      const evIndices = batch.events.map((e) => [
        interner.internOpt(e.targetNodeId),
        interner.intern(e.eventName),
        interner.intern(e.payloadJson),
      ] as const)

      const est =
        64 +
        batch.nodes.length * 48 +
        batch.telemetry.length * 32 +
        batch.events.length * 12 +
        interner.entries.length * 16
      const w = new BinaryWriter(est)
      w.beginFrame(KIND_INPUT_TICK_BATCH)
      w.writeU64(batch.tickSeq)
      w.writeF32(batch.dtSec)
      w.writeF64(batch.elapsedSec)
      interner.writeTo(w)

      w.writeU32(batch.nodes.length)
      for (let i = 0; i < batch.nodes.length; i += 1) {
        const node = batch.nodes[i]!
        w.writeU32(nodeIndices[i]!)
        w.writeU32(node.visible ? LUA_SNAPSHOT_NODE_VISIBLE : 0)
        w.writeVec3(node.position)
        w.writeVec3(node.rotationDeg)
        w.writeVec3(node.scale)
        w.writeF32(node.opacity)
      }

      w.writeU32(batch.telemetry.length)
      for (let i = 0; i < batch.telemetry.length; i += 1) {
        const sample = batch.telemetry[i]!
        const [nodeIdx, metricIdx, textIdx] = telIndices[i]!
        w.writeU32(nodeIdx)
        w.writeU32(metricIdx)
        let vflags = 0
        if (sample.value !== undefined) vflags |= TELEMETRY_HAS_NUMBER
        if (sample.text !== undefined) vflags |= TELEMETRY_HAS_TEXT
        w.writeU32(vflags)
        w.writeU32(textIdx)
        w.writeF64(sample.value ?? 0)
        w.writeF64(sample.timestampMs)
      }

      w.writeU32(batch.events.length)
      for (let i = 0; i < evIndices.length; i += 1) {
        const [targetIdx, nameIdx, payloadIdx] = evIndices[i]!
        w.writeU32(targetIdx)
        w.writeU32(nameIdx)
        w.writeU32(payloadIdx)
      }
      return w.finishFrame()
    }
    case "dispatchEvent": {
      const w = new BinaryWriter(
        input.event.eventName.length + input.event.payloadJson.length + 48,
      )
      w.beginFrame(KIND_INPUT_DISPATCH_EVENT)
      w.writeOptStr(input.event.targetNodeId)
      w.writeStr(input.event.eventName)
      w.writeStr(input.event.payloadJson)
      return w.finishFrame()
    }
    case "shutdown": {
      const w = new BinaryWriter(DTLB_HEADER_BYTES)
      w.beginFrame(KIND_INPUT_SHUTDOWN)
      return w.finishFrame()
    }
  }
}

/**
 * Decodes a `DTLB` v1 binary buffer into a [`LuaScriptInput`].
 */
export function decodeLuaScriptInput(input: ArrayBuffer | Uint8Array): LuaScriptInput {
  const r = new BinaryReader(input)
  const kind = r.readHeader()
  switch (kind) {
    case KIND_INPUT_CONFIGURE_SANDBOX:
      return {
        kind: "configureSandbox",
        policy: {
          maxInstructionsPerTick: r.readU32(),
          maxTickDurationMs: r.readU64(),
          maxMemoryBytes: r.readU64(),
          maxCommandsPerTick: r.readU32(),
          maxLogBytesPerTick: r.readU32(),
        },
      }
    case KIND_INPUT_LOAD_SCRIPTS: {
      const count = r.readU32()
      if (count > MAX_ARRAY_ENTRIES) throw new Error("DTLB script count exceeds limit")
      const scripts: LuaScriptSource[] = []
      for (let i = 0; i < count; i += 1) {
        const id = r.readStr()
        const name = r.readStr()
        const targetNodeId = r.readOptStr()
        const enabledRaw = r.readU8()
        if (enabledRaw !== 0 && enabledRaw !== 1) {
          throw new Error(`DTLB invalid script.enabled tag: ${enabledRaw}`)
        }
        const code = r.readStr()
        scripts.push({
          id,
          name,
          ...(targetNodeId !== undefined ? { targetNodeId } : {}),
          enabled: enabledRaw === 1,
          code,
        })
      }
      return { kind: "loadScripts", scripts }
    }
    case KIND_INPUT_UNLOAD_SCRIPT:
      return { kind: "unloadScript", scriptId: r.readStr() }
    case KIND_INPUT_CLEAR_SCRIPTS:
      return { kind: "clearScripts" }
    case KIND_INPUT_TICK_BATCH: {
      const tickSeq = r.readU64()
      const dtSec = r.readF32()
      const elapsedSec = r.readF64()
      const table = r.readStrTable()

      const nodeCount = r.readU32()
      if (nodeCount > MAX_ARRAY_ENTRIES) throw new Error("DTLB node count exceeds limit")
      const nodes: LuaNodeSnapshotEntry[] = []
      for (let i = 0; i < nodeCount; i += 1) {
        const nodeId = resolveStr(table, r.readU32())
        const flags = r.readU32()
        const position = r.readVec3()
        const rotationDeg = r.readVec3()
        const scale = r.readVec3()
        const opacity = r.readF32()
        nodes.push({
          nodeId,
          position,
          rotationDeg,
          scale,
          visible: (flags & LUA_SNAPSHOT_NODE_VISIBLE) !== 0,
          opacity,
        })
      }

      const telCount = r.readU32()
      if (telCount > MAX_ARRAY_ENTRIES) throw new Error("DTLB telemetry count exceeds limit")
      const telemetry: LuaTelemetrySample[] = []
      for (let i = 0; i < telCount; i += 1) {
        const nodeId = resolveStr(table, r.readU32())
        const metric = resolveStr(table, r.readU32())
        const vflags = r.readU32()
        const textIdx = r.readU32()
        const rawVal = r.readF64()
        const timestampMs = r.readF64()
        const value = (vflags & TELEMETRY_HAS_NUMBER) !== 0 ? rawVal : undefined
        const text = (vflags & TELEMETRY_HAS_TEXT) !== 0 ? resolveOptStr(table, textIdx) : undefined
        telemetry.push({
          nodeId,
          metric,
          ...(value !== undefined ? { value } : {}),
          ...(text !== undefined ? { text } : {}),
          timestampMs,
        })
      }

      const evCount = r.readU32()
      if (evCount > MAX_ARRAY_ENTRIES) throw new Error("DTLB event count exceeds limit")
      const events: LuaScriptEventInput[] = []
      for (let i = 0; i < evCount; i += 1) {
        const targetNodeId = resolveOptStr(table, r.readU32())
        const eventName = resolveStr(table, r.readU32())
        const payloadJson = resolveStr(table, r.readU32())
        events.push({
          ...(targetNodeId !== undefined ? { targetNodeId } : {}),
          eventName,
          payloadJson,
        })
      }

      return {
        kind: "tickBatch",
        batch: { tickSeq, dtSec, elapsedSec, nodes, telemetry, events },
      }
    }
    case KIND_INPUT_DISPATCH_EVENT: {
      const targetNodeId = r.readOptStr()
      const eventName = r.readStr()
      const payloadJson = r.readStr()
      return {
        kind: "dispatchEvent",
        event: {
          ...(targetNodeId !== undefined ? { targetNodeId } : {}),
          eventName,
          payloadJson,
        },
      }
    }
    case KIND_INPUT_SHUTDOWN:
      return { kind: "shutdown" }
    default:
      throw new Error(`DTLB unknown input frame kind: ${kind}`)
  }
}

/**
 * Encodes a batch of [`LuaScriptCommand`] entries into a Transferable `ArrayBuffer` (`DTLB` v1).
 */
export function encodeLuaScriptCommands(commands: readonly LuaScriptCommand[]): ArrayBuffer {
  const interner = new StringInterner()
  const body = new BinaryWriter(commands.length * 40 + 32)

  for (const cmd of commands) {
    switch (cmd.kind) {
      case "patchNodes":
        body.writeU8(CMD_PATCH_NODES)
        body.writeU32(interner.intern(cmd.slotId))
        body.writeU32(cmd.patches.length)
        for (const p of cmd.patches) {
          body.writeU32(interner.intern(p.nodeId))
          const packed =
            (p.flags & LUA_PATCH_FIELD_MASK) | (p.visible ? LUA_PATCH_VISIBLE_VALUE : 0)
          body.writeU32(packed)
          body.writeVec3(p.position)
          body.writeVec3(p.rotationDeg)
          body.writeVec3(p.scale)
          body.writeF32(p.opacity)
        }
        break
      case "switchNodeState":
        body.writeU8(CMD_SWITCH_NODE_STATE)
        body.writeU32(interner.intern(cmd.slotId))
        body.writeU32(interner.intern(cmd.nodeId))
        body.writeU32(interner.intern(cmd.stateName))
        break
      case "selectNodes":
        body.writeU8(CMD_SELECT_NODES)
        body.writeU32(interner.intern(cmd.slotId))
        body.writeU32(cmd.nodeIds.length)
        for (const nid of cmd.nodeIds) {
          body.writeU32(interner.intern(nid))
        }
        break
      case "setCameraPose":
        body.writeU8(CMD_SET_CAMERA_POSE)
        body.writeVec3(cmd.position)
        body.writeVec3(cmd.target)
        break
      case "flyToPreset":
        body.writeU8(CMD_FLY_TO_PRESET)
        body.writeU32(interner.intern(cmd.cameraId))
        body.writeU32(interner.intern(cmd.presetId))
        body.writeF32(cmd.durationSec)
        break
      case "raiseAlarm":
        body.writeU8(CMD_RAISE_ALARM)
        body.writeU32(interner.intern(cmd.scriptId))
        body.writeU32(interner.internOpt(cmd.nodeId))
        body.writeU8(SEVERITY_TO_BYTE[cmd.severity])
        body.writeU32(interner.intern(cmd.code))
        body.writeU32(interner.intern(cmd.message))
        break
      case "emitEvent":
        body.writeU8(CMD_EMIT_EVENT)
        body.writeU32(interner.intern(cmd.scriptId))
        body.writeU32(interner.internOpt(cmd.targetNodeId))
        body.writeU32(interner.intern(cmd.eventName))
        body.writeU32(interner.intern(cmd.payloadJson))
        break
      case "log":
        body.writeU8(CMD_LOG)
        body.writeU32(interner.intern(cmd.scriptId))
        body.writeU8(LOG_LEVEL_TO_BYTE[cmd.level])
        body.writeU32(interner.intern(cmd.message))
        break
      case "scriptError":
        body.writeU8(CMD_SCRIPT_ERROR)
        body.writeU32(interner.intern(cmd.scriptId))
        body.writeU8(ERROR_KIND_TO_BYTE[cmd.errorKind])
        body.writeU32(interner.intern(cmd.message))
        break
      case "batchComplete":
        body.writeU8(CMD_BATCH_COMPLETE)
        body.writeU64(cmd.tickSeq)
        body.writeU32(cmd.elapsedUs)
        body.writeU32(cmd.executedScripts)
        break
      case "setNodeHighlight":
        body.writeU8(CMD_SET_NODE_HIGHLIGHT)
        body.writeU32(interner.intern(cmd.slotId))
        body.writeU32(interner.intern(cmd.nodeId))
        body.writeU32(interner.internOpt(cmd.color))
        body.writeF32(cmd.intensity)
        body.writeF32(cmd.pulseHz)
        break
      case "controlAnimation": {
        body.writeU8(CMD_CONTROL_ANIMATION)
        body.writeU32(interner.intern(cmd.slotId))
        body.writeU32(interner.intern(cmd.nodeId))
        body.writeU8(ANIM_ACTION_TO_BYTE[cmd.action])
        let optFlags = 0
        if (cmd.speed !== undefined) optFlags |= ANIM_OPT_HAS_SPEED
        if (cmd.loopAnim !== undefined) {
          optFlags |= ANIM_OPT_HAS_LOOP
          if (cmd.loopAnim) optFlags |= ANIM_OPT_LOOP_VALUE
        }
        if (cmd.frame !== undefined) optFlags |= ANIM_OPT_HAS_FRAME
        body.writeU8(optFlags)
        body.writeU32(interner.internOpt(cmd.clipName))
        body.writeF32(cmd.speed ?? 1.0)
        body.writeF32(cmd.frame ?? 0.0)
        break
      }
      case "setNodeBadgeText":
        body.writeU8(CMD_SET_NODE_BADGE_TEXT)
        body.writeU32(interner.intern(cmd.slotId))
        body.writeU32(interner.intern(cmd.nodeId))
        body.writeU32(interner.internOpt(cmd.itemKey))
        body.writeU32(interner.intern(cmd.text))
        body.writeU32(interner.internOpt(cmd.textColor))
        body.writeU8(cmd.fontSize !== undefined ? 1 : 0)
        body.writeF32(cmd.fontSize ?? 0.0)
        break
    }
  }

  const bodyBytes = body.toUint8Array()
  const out = new BinaryWriter(bodyBytes.byteLength + interner.entries.length * 16 + 32)
  out.beginFrame(KIND_OUTPUT_COMMAND_BATCH)
  interner.writeTo(out)
  out.writeU32(commands.length)
  out.writeBytes(bodyBytes)
  return out.finishFrame()
}

/**
 * Decodes a `DTLB` v1 binary command batch buffer into [`LuaScriptCommand`][].
 */
export function decodeLuaScriptCommands(input: ArrayBuffer | Uint8Array): LuaScriptCommand[] {
  const r = new BinaryReader(input)
  const kind = r.readHeader()
  if (kind !== KIND_OUTPUT_COMMAND_BATCH) {
    throw new Error(`DTLB unexpected command frame kind: ${kind}`)
  }
  const table = r.readStrTable()
  const count = r.readU32()
  if (count > MAX_ARRAY_ENTRIES) throw new Error("DTLB command count exceeds limit")
  const out: LuaScriptCommand[] = []

  for (let i = 0; i < count; i += 1) {
    const tag = r.readU8()
    switch (tag) {
      case CMD_PATCH_NODES: {
        const slotId = resolveStr(table, r.readU32())
        const patchCount = r.readU32()
        if (patchCount > MAX_ARRAY_ENTRIES) throw new Error("DTLB patch count exceeds limit")
        const patches: LuaNodePatchCommand[] = []
        for (let p = 0; p < patchCount; p += 1) {
          const nodeId = resolveStr(table, r.readU32())
          const rawFlags = r.readU32()
          const position = r.readVec3()
          const rotationDeg = r.readVec3()
          const scale = r.readVec3()
          const opacity = r.readF32()
          patches.push({
            nodeId,
            flags: rawFlags & LUA_PATCH_FIELD_MASK,
            position,
            rotationDeg,
            scale,
            visible: (rawFlags & LUA_PATCH_VISIBLE_VALUE) !== 0,
            opacity,
          })
        }
        out.push({ kind: "patchNodes", slotId, patches })
        break
      }
      case CMD_SWITCH_NODE_STATE:
        out.push({
          kind: "switchNodeState",
          slotId: resolveStr(table, r.readU32()),
          nodeId: resolveStr(table, r.readU32()),
          stateName: resolveStr(table, r.readU32()),
        })
        break
      case CMD_SELECT_NODES: {
        const slotId = resolveStr(table, r.readU32())
        const n = r.readU32()
        if (n > MAX_ARRAY_ENTRIES) throw new Error("DTLB select node count exceeds limit")
        const nodeIds: string[] = []
        for (let j = 0; j < n; j += 1) {
          nodeIds.push(resolveStr(table, r.readU32()))
        }
        out.push({ kind: "selectNodes", slotId, nodeIds })
        break
      }
      case CMD_SET_CAMERA_POSE:
        out.push({
          kind: "setCameraPose",
          position: r.readVec3(),
          target: r.readVec3(),
        })
        break
      case CMD_FLY_TO_PRESET:
        out.push({
          kind: "flyToPreset",
          cameraId: resolveStr(table, r.readU32()),
          presetId: resolveStr(table, r.readU32()),
          durationSec: r.readF32(),
        })
        break
      case CMD_RAISE_ALARM: {
        const scriptId = resolveStr(table, r.readU32())
        const nodeId = resolveOptStr(table, r.readU32())
        const sevByte = r.readU8()
        const severity = BYTE_TO_SEVERITY[sevByte]
        if (!severity) throw new Error(`DTLB invalid alarm severity: ${sevByte}`)
        out.push({
          kind: "raiseAlarm",
          scriptId,
          ...(nodeId !== undefined ? { nodeId } : {}),
          severity,
          code: resolveStr(table, r.readU32()),
          message: resolveStr(table, r.readU32()),
        })
        break
      }
      case CMD_EMIT_EVENT: {
        const scriptId = resolveStr(table, r.readU32())
        const targetNodeId = resolveOptStr(table, r.readU32())
        out.push({
          kind: "emitEvent",
          scriptId,
          ...(targetNodeId !== undefined ? { targetNodeId } : {}),
          eventName: resolveStr(table, r.readU32()),
          payloadJson: resolveStr(table, r.readU32()),
        })
        break
      }
      case CMD_LOG: {
        const scriptId = resolveStr(table, r.readU32())
        const lvlByte = r.readU8()
        const level = BYTE_TO_LOG_LEVEL[lvlByte]
        if (!level) throw new Error(`DTLB invalid log level: ${lvlByte}`)
        out.push({
          kind: "log",
          scriptId,
          level,
          message: resolveStr(table, r.readU32()),
        })
        break
      }
      case CMD_SCRIPT_ERROR: {
        const scriptId = resolveStr(table, r.readU32())
        const kindByte = r.readU8()
        const errorKind = BYTE_TO_ERROR_KIND[kindByte]
        if (!errorKind) throw new Error(`DTLB invalid error kind: ${kindByte}`)
        out.push({
          kind: "scriptError",
          scriptId,
          errorKind,
          message: resolveStr(table, r.readU32()),
        })
        break
      }
      case CMD_BATCH_COMPLETE:
        out.push({
          kind: "batchComplete",
          tickSeq: r.readU64(),
          elapsedUs: r.readU32(),
          executedScripts: r.readU32(),
        })
        break
      case CMD_SET_NODE_HIGHLIGHT: {
        const slotId = resolveStr(table, r.readU32())
        const nodeId = resolveStr(table, r.readU32())
        const color = resolveOptStr(table, r.readU32())
        const intensity = r.readF32()
        const pulseHz = r.readF32()
        out.push({
          kind: "setNodeHighlight",
          slotId,
          nodeId,
          ...(color !== undefined ? { color } : {}),
          intensity,
          pulseHz,
        })
        break
      }
      case CMD_CONTROL_ANIMATION: {
        const slotId = resolveStr(table, r.readU32())
        const nodeId = resolveStr(table, r.readU32())
        const actionByte = r.readU8()
        const action = BYTE_TO_ANIM_ACTION[actionByte]
        if (!action) throw new Error(`DTLB invalid animation action: ${actionByte}`)
        const optFlags = r.readU8()
        const clipName = resolveOptStr(table, r.readU32())
        const rawSpeed = r.readF32()
        const rawFrame = r.readF32()
        out.push({
          kind: "controlAnimation",
          slotId,
          nodeId,
          action,
          ...(clipName !== undefined ? { clipName } : {}),
          ...((optFlags & ANIM_OPT_HAS_SPEED) !== 0 ? { speed: rawSpeed } : {}),
          ...((optFlags & ANIM_OPT_HAS_LOOP) !== 0
            ? { loopAnim: (optFlags & ANIM_OPT_LOOP_VALUE) !== 0 }
            : {}),
          ...((optFlags & ANIM_OPT_HAS_FRAME) !== 0 ? { frame: rawFrame } : {}),
        })
        break
      }
      case CMD_SET_NODE_BADGE_TEXT: {
        const slotId = resolveStr(table, r.readU32())
        const nodeId = resolveStr(table, r.readU32())
        const itemKey = resolveOptStr(table, r.readU32())
        const text = resolveStr(table, r.readU32())
        const textColor = resolveOptStr(table, r.readU32())
        const hasFontSize = r.readU8()
        if (hasFontSize !== 0 && hasFontSize !== 1) {
          throw new Error(`DTLB invalid badge.has_font_size tag: ${hasFontSize}`)
        }
        const rawFontSize = r.readF32()
        out.push({
          kind: "setNodeBadgeText",
          slotId,
          nodeId,
          ...(itemKey !== undefined ? { itemKey } : {}),
          text,
          ...(textColor !== undefined ? { textColor } : {}),
          ...(hasFontSize === 1 ? { fontSize: rawFontSize } : {}),
        })
        break
      }
      default:
        throw new Error(`DTLB unknown command tag: ${tag}`)
    }
  }
  return out
}
