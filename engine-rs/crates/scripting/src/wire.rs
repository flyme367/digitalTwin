//! Flat binary wire codec (`DTLB` v1) for zero-JSON cross-boundary exchange between Bevy WASM
//! and the Wasmoon Web Worker (`ArrayBuffer` Transferable zero-copy) as well as native tooling.

use std::fmt;

use bevy::platform::collections::{HashMap, hash_map::Entry};

use crate::protocol::{
    AlarmSeverity, AnimationControlAction, LuaScriptSource, NodePatchCommand, NodeSnapshotEntry,
    PATCH_FIELD_MASK, PATCH_VISIBLE_VALUE, SNAPSHOT_NODE_VISIBLE, SandboxPolicy, ScriptCommand,
    ScriptErrorKind, ScriptEventInput, ScriptInput, ScriptLogLevel, TelemetrySample,
    TickBatchSnapshot,
};

/// 4-byte ASCII magic header (`DTLB` = DigitalTwin Lua Batch).
pub const DTLB_MAGIC: [u8; 4] = *b"DTLB";
/// Current wire format version.
pub const DTLB_VERSION: u16 = 1;
/// Header size in bytes.
pub const DTLB_HEADER_BYTES: usize = 16;

/// Sentinel string-table index representing `None`.
pub const STR_NONE: u32 = u32::MAX;

const KIND_INPUT_CONFIGURE_SANDBOX: u16 = 1;
const KIND_INPUT_LOAD_SCRIPTS: u16 = 2;
const KIND_INPUT_UNLOAD_SCRIPT: u16 = 3;
const KIND_INPUT_CLEAR_SCRIPTS: u16 = 4;
const KIND_INPUT_TICK_BATCH: u16 = 5;
const KIND_INPUT_DISPATCH_EVENT: u16 = 6;
const KIND_INPUT_SHUTDOWN: u16 = 7;
const KIND_OUTPUT_COMMAND_BATCH: u16 = 100;

const TELEMETRY_HAS_NUMBER: u32 = 1 << 0;
const TELEMETRY_HAS_TEXT: u32 = 1 << 1;

const CMD_PATCH_NODES: u8 = 1;
const CMD_SWITCH_NODE_STATE: u8 = 2;
const CMD_SELECT_NODES: u8 = 3;
const CMD_SET_CAMERA_POSE: u8 = 4;
const CMD_FLY_TO_PRESET: u8 = 5;
const CMD_RAISE_ALARM: u8 = 6;
const CMD_EMIT_EVENT: u8 = 7;
const CMD_LOG: u8 = 8;
const CMD_SCRIPT_ERROR: u8 = 9;
const CMD_BATCH_COMPLETE: u8 = 10;
const CMD_SET_NODE_HIGHLIGHT: u8 = 11;
const CMD_CONTROL_ANIMATION: u8 = 12;
const CMD_SET_NODE_BADGE_TEXT: u8 = 13;

const ANIM_OPT_HAS_SPEED: u8 = 1 << 0;
const ANIM_OPT_HAS_LOOP: u8 = 1 << 1;
const ANIM_OPT_LOOP_VALUE: u8 = 1 << 2;
const ANIM_OPT_HAS_FRAME: u8 = 1 << 3;

const MAX_STR_TABLE_ENTRIES: usize = 512_000;
const MAX_ARRAY_ENTRIES: usize = 250_000;
const MAX_STRING_BYTES: usize = 16 * 1024 * 1024;

/// Failure returned when decoding malformed or truncated `DTLB` binary frames.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WireError {
    /// Input buffer is shorter than required for a header or field.
    UnexpectedEof,
    /// Magic bytes do not match `DTLB`.
    InvalidMagic,
    /// Wire version is unsupported.
    UnsupportedVersion(u16),
    /// Frame kind does not match the expected message direction or is unknown.
    InvalidFrameKind(u16),
    /// Header payload length disagrees with buffer length.
    PayloadLengthMismatch { declared: usize, actual: usize },
    /// String bytes are not valid UTF-8.
    InvalidUtf8,
    /// Referenced string table index is out of bounds.
    StringIndexOutOfBounds(u32),
    /// Enum tag or boolean byte is invalid.
    InvalidTag { field: &'static str, value: u8 },
    /// Collection or string count exceeds safety bounds.
    LimitExceeded(&'static str),
}

impl fmt::Display for WireError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnexpectedEof => f.write_str("unexpected end of DTLB binary frame"),
            Self::InvalidMagic => f.write_str("invalid DTLB magic header"),
            Self::UnsupportedVersion(v) => write!(f, "unsupported DTLB wire version: {v}"),
            Self::InvalidFrameKind(k) => write!(f, "invalid DTLB frame kind: {k}"),
            Self::PayloadLengthMismatch { declared, actual } => write!(
                f,
                "DTLB payload length mismatch: declared {declared} bytes, actual {actual} bytes"
            ),
            Self::InvalidUtf8 => f.write_str("invalid UTF-8 string in DTLB frame"),
            Self::StringIndexOutOfBounds(idx) => {
                write!(f, "DTLB string table index out of bounds: {idx}")
            }
            Self::InvalidTag { field, value } => {
                write!(f, "invalid DTLB tag for {field}: {value}")
            }
            Self::LimitExceeded(what) => write!(f, "DTLB safety limit exceeded: {what}"),
        }
    }
}

impl std::error::Error for WireError {}

#[derive(Default)]
struct StringInterner<'a> {
    map: HashMap<&'a str, u32>,
    entries: Vec<&'a str>,
}

impl<'a> StringInterner<'a> {
    fn intern(&mut self, value: &'a str) -> u32 {
        match self.map.entry(value) {
            Entry::Occupied(occ) => *occ.get(),
            Entry::Vacant(vac) => {
                let idx = u32::try_from(self.entries.len()).unwrap_or(u32::MAX - 1);
                self.entries.push(value);
                *vac.insert(idx)
            }
        }
    }

    fn intern_opt(&mut self, value: Option<&'a str>) -> u32 {
        match value {
            Some(s) => self.intern(s),
            None => STR_NONE,
        }
    }

    fn write_to(&self, out: &mut Vec<u8>) {
        write_u32(out, u32::try_from(self.entries.len()).unwrap_or(u32::MAX));
        for entry in &self.entries {
            write_str(out, entry);
        }
    }
}

fn write_u8(out: &mut Vec<u8>, v: u8) {
    out.push(v);
}

fn write_u16(out: &mut Vec<u8>, v: u16) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn write_u32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn write_u64(out: &mut Vec<u8>, v: u64) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn write_f32(out: &mut Vec<u8>, v: f32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn write_f64(out: &mut Vec<u8>, v: f64) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn write_vec3(out: &mut Vec<u8>, v: [f32; 3]) {
    write_f32(out, v[0]);
    write_f32(out, v[1]);
    write_f32(out, v[2]);
}

fn write_str(out: &mut Vec<u8>, s: &str) {
    let bytes = s.as_bytes();
    write_u32(out, u32::try_from(bytes.len()).unwrap_or(u32::MAX));
    out.extend_from_slice(bytes);
}

fn write_opt_str(out: &mut Vec<u8>, s: Option<&str>) {
    match s {
        Some(text) => {
            write_u8(out, 1);
            write_str(out, text);
        }
        None => write_u8(out, 0),
    }
}

fn begin_frame(kind: u16, capacity: usize) -> Vec<u8> {
    let mut buf = Vec::with_capacity(DTLB_HEADER_BYTES.saturating_add(capacity));
    buf.extend_from_slice(&DTLB_MAGIC);
    write_u16(&mut buf, DTLB_VERSION);
    write_u16(&mut buf, kind);
    write_u32(&mut buf, 0);
    write_u32(&mut buf, 0);
    buf
}

fn finish_frame(mut buf: Vec<u8>) -> Vec<u8> {
    let payload_len = buf.len().saturating_sub(DTLB_HEADER_BYTES);
    let len_bytes = u32::try_from(payload_len).unwrap_or(u32::MAX).to_le_bytes();
    buf[12..16].copy_from_slice(&len_bytes);
    buf
}

struct Cursor<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Cursor<'a> {
    fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, pos: 0 }
    }

    fn take(&mut self, len: usize) -> Result<&'a [u8], WireError> {
        let end = self.pos.checked_add(len).ok_or(WireError::UnexpectedEof)?;
        if end > self.bytes.len() {
            return Err(WireError::UnexpectedEof);
        }
        let slice = &self.bytes[self.pos..end];
        self.pos = end;
        Ok(slice)
    }

    fn read_u8(&mut self) -> Result<u8, WireError> {
        Ok(self.take(1)?[0])
    }

    fn read_u16(&mut self) -> Result<u16, WireError> {
        let b = self.take(2)?;
        Ok(u16::from_le_bytes([b[0], b[1]]))
    }

    fn read_u32(&mut self) -> Result<u32, WireError> {
        let b = self.take(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn read_u64(&mut self) -> Result<u64, WireError> {
        let b = self.take(8)?;
        Ok(u64::from_le_bytes([
            b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
        ]))
    }

    fn read_f32(&mut self) -> Result<f32, WireError> {
        let b = self.take(4)?;
        Ok(f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn read_f64(&mut self) -> Result<f64, WireError> {
        let b = self.take(8)?;
        Ok(f64::from_le_bytes([
            b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
        ]))
    }

    fn read_vec3(&mut self) -> Result<[f32; 3], WireError> {
        Ok([self.read_f32()?, self.read_f32()?, self.read_f32()?])
    }

    fn read_str(&mut self) -> Result<String, WireError> {
        let len = self.read_u32()? as usize;
        if len > MAX_STRING_BYTES {
            return Err(WireError::LimitExceeded("string byte length"));
        }
        let slice = self.take(len)?;
        let text = std::str::from_utf8(slice).map_err(|_| WireError::InvalidUtf8)?;
        Ok(text.to_owned())
    }

    fn read_opt_str(&mut self) -> Result<Option<String>, WireError> {
        match self.read_u8()? {
            0 => Ok(None),
            1 => Ok(Some(self.read_str()?)),
            other => Err(WireError::InvalidTag {
                field: "opt_str",
                value: other,
            }),
        }
    }

    fn read_str_table(&mut self) -> Result<Vec<String>, WireError> {
        let count = self.read_u32()? as usize;
        if count > MAX_STR_TABLE_ENTRIES {
            return Err(WireError::LimitExceeded("string table entries"));
        }
        let mut table = Vec::with_capacity(count.min(4096));
        for _ in 0..count {
            table.push(self.read_str()?);
        }
        Ok(table)
    }

    fn read_header(&mut self) -> Result<u16, WireError> {
        let magic = self.take(4)?;
        if magic != DTLB_MAGIC {
            return Err(WireError::InvalidMagic);
        }
        let version = self.read_u16()?;
        if version != DTLB_VERSION {
            return Err(WireError::UnsupportedVersion(version));
        }
        let kind = self.read_u16()?;
        let _flags = self.read_u32()?;
        let declared_payload = self.read_u32()? as usize;
        let actual_payload = self.bytes.len().saturating_sub(DTLB_HEADER_BYTES);
        if declared_payload != actual_payload {
            return Err(WireError::PayloadLengthMismatch {
                declared: declared_payload,
                actual: actual_payload,
            });
        }
        Ok(kind)
    }
}

fn resolve_str(table: &[String], idx: u32) -> Result<String, WireError> {
    table
        .get(idx as usize)
        .cloned()
        .ok_or(WireError::StringIndexOutOfBounds(idx))
}

fn resolve_opt_str(table: &[String], idx: u32) -> Result<Option<String>, WireError> {
    if idx == STR_NONE {
        return Ok(None);
    }
    resolve_str(table, idx).map(Some)
}

/// Encodes a [`ScriptInput`] into a compact little-endian `DTLB` v1 binary buffer.
#[must_use]
pub fn encode_script_input(input: &ScriptInput) -> Vec<u8> {
    match input {
        ScriptInput::ConfigureSandbox(policy) => {
            let mut buf = begin_frame(KIND_INPUT_CONFIGURE_SANDBOX, 32);
            write_u32(&mut buf, policy.max_instructions_per_tick);
            write_u64(&mut buf, policy.max_tick_duration_ms);
            write_u64(&mut buf, policy.max_memory_bytes as u64);
            write_u32(
                &mut buf,
                u32::try_from(policy.max_commands_per_tick).unwrap_or(u32::MAX),
            );
            write_u32(
                &mut buf,
                u32::try_from(policy.max_log_bytes_per_tick).unwrap_or(u32::MAX),
            );
            finish_frame(buf)
        }
        ScriptInput::LoadScripts { scripts } => {
            let mut buf = begin_frame(KIND_INPUT_LOAD_SCRIPTS, scripts.len() * 64 + 8);
            write_u32(&mut buf, u32::try_from(scripts.len()).unwrap_or(u32::MAX));
            for script in scripts {
                write_str(&mut buf, &script.id);
                write_str(&mut buf, &script.name);
                write_opt_str(&mut buf, script.target_node_id.as_deref());
                write_u8(&mut buf, u8::from(script.enabled));
                write_str(&mut buf, &script.code);
            }
            finish_frame(buf)
        }
        ScriptInput::UnloadScript { script_id } => {
            let mut buf = begin_frame(KIND_INPUT_UNLOAD_SCRIPT, script_id.len() + 4);
            write_str(&mut buf, script_id);
            finish_frame(buf)
        }
        ScriptInput::ClearScripts => finish_frame(begin_frame(KIND_INPUT_CLEAR_SCRIPTS, 0)),
        ScriptInput::TickBatch(batch) => encode_tick_batch(batch),
        ScriptInput::DispatchEvent(event) => {
            let cap = event.event_name.len() + event.payload_json.len() + 24;
            let mut buf = begin_frame(KIND_INPUT_DISPATCH_EVENT, cap);
            write_opt_str(&mut buf, event.target_node_id.as_deref());
            write_str(&mut buf, &event.event_name);
            write_str(&mut buf, &event.payload_json);
            finish_frame(buf)
        }
        ScriptInput::Shutdown => finish_frame(begin_frame(KIND_INPUT_SHUTDOWN, 0)),
    }
}

fn encode_tick_batch(batch: &TickBatchSnapshot) -> Vec<u8> {
    let mut interner = StringInterner::default();
    let node_indices: Vec<u32> = batch
        .nodes
        .iter()
        .map(|node| interner.intern(&node.node_id))
        .collect();
    let telemetry_indices: Vec<(u32, u32, u32)> = batch
        .telemetry
        .iter()
        .map(|sample| {
            let node_idx = interner.intern(&sample.node_id);
            let metric_idx = interner.intern(&sample.metric);
            let text_idx = interner.intern_opt(sample.text.as_deref());
            (node_idx, metric_idx, text_idx)
        })
        .collect();
    let event_indices: Vec<(u32, u32, u32)> = batch
        .events
        .iter()
        .map(|ev| {
            let target_idx = interner.intern_opt(ev.target_node_id.as_deref());
            let name_idx = interner.intern(&ev.event_name);
            let payload_idx = interner.intern(&ev.payload_json);
            (target_idx, name_idx, payload_idx)
        })
        .collect();

    let est = 32
        + batch.nodes.len() * 48
        + batch.telemetry.len() * 32
        + batch.events.len() * 12
        + interner.entries.len() * 16;
    let mut buf = begin_frame(KIND_INPUT_TICK_BATCH, est);
    write_u64(&mut buf, batch.tick_seq);
    write_f32(&mut buf, batch.dt_sec);
    write_f64(&mut buf, batch.elapsed_sec);
    interner.write_to(&mut buf);

    write_u32(
        &mut buf,
        u32::try_from(batch.nodes.len()).unwrap_or(u32::MAX),
    );
    for (node, node_idx) in batch.nodes.iter().zip(node_indices) {
        write_u32(&mut buf, node_idx);
        let flags = if node.visible {
            SNAPSHOT_NODE_VISIBLE
        } else {
            0
        };
        write_u32(&mut buf, flags);
        write_vec3(&mut buf, node.position);
        write_vec3(&mut buf, node.rotation_deg);
        write_vec3(&mut buf, node.scale);
        write_f32(&mut buf, node.opacity);
    }

    write_u32(
        &mut buf,
        u32::try_from(batch.telemetry.len()).unwrap_or(u32::MAX),
    );
    for (sample, (node_idx, metric_idx, text_idx)) in batch.telemetry.iter().zip(telemetry_indices)
    {
        write_u32(&mut buf, node_idx);
        write_u32(&mut buf, metric_idx);
        let mut vflags = 0_u32;
        if sample.value.is_some() {
            vflags |= TELEMETRY_HAS_NUMBER;
        }
        if sample.text.is_some() {
            vflags |= TELEMETRY_HAS_TEXT;
        }
        write_u32(&mut buf, vflags);
        write_u32(&mut buf, text_idx);
        write_f64(&mut buf, sample.value.unwrap_or(0.0));
        write_f64(&mut buf, sample.timestamp_ms);
    }

    write_u32(
        &mut buf,
        u32::try_from(batch.events.len()).unwrap_or(u32::MAX),
    );
    for (target_idx, name_idx, payload_idx) in event_indices {
        write_u32(&mut buf, target_idx);
        write_u32(&mut buf, name_idx);
        write_u32(&mut buf, payload_idx);
    }

    finish_frame(buf)
}

/// Decodes a `DTLB` v1 binary buffer into a [`ScriptInput`].
///
/// # Errors
/// Returns [`WireError`] when the buffer header, length, UTF-8 text, indices, or limits are
/// invalid.
pub fn decode_script_input(bytes: &[u8]) -> Result<ScriptInput, WireError> {
    let mut cursor = Cursor::new(bytes);
    let kind = cursor.read_header()?;
    match kind {
        KIND_INPUT_CONFIGURE_SANDBOX => {
            let max_instructions_per_tick = cursor.read_u32()?;
            let max_tick_duration_ms = cursor.read_u64()?;
            let max_memory_bytes = usize::try_from(cursor.read_u64()?)
                .map_err(|_| WireError::LimitExceeded("max_memory_bytes"))?;
            let max_commands_per_tick = cursor.read_u32()? as usize;
            let max_log_bytes_per_tick = cursor.read_u32()? as usize;
            Ok(ScriptInput::ConfigureSandbox(SandboxPolicy {
                max_instructions_per_tick,
                max_tick_duration_ms,
                max_memory_bytes,
                max_commands_per_tick,
                max_log_bytes_per_tick,
            }))
        }
        KIND_INPUT_LOAD_SCRIPTS => {
            let count = cursor.read_u32()? as usize;
            if count > MAX_ARRAY_ENTRIES {
                return Err(WireError::LimitExceeded("script count"));
            }
            let mut scripts = Vec::with_capacity(count.min(256));
            for _ in 0..count {
                let id = cursor.read_str()?;
                let name = cursor.read_str()?;
                let target_node_id = cursor.read_opt_str()?;
                let enabled = match cursor.read_u8()? {
                    0 => false,
                    1 => true,
                    other => {
                        return Err(WireError::InvalidTag {
                            field: "script.enabled",
                            value: other,
                        });
                    }
                };
                let code = cursor.read_str()?;
                scripts.push(LuaScriptSource {
                    id,
                    name,
                    target_node_id,
                    enabled,
                    code,
                });
            }
            Ok(ScriptInput::LoadScripts { scripts })
        }
        KIND_INPUT_UNLOAD_SCRIPT => Ok(ScriptInput::UnloadScript {
            script_id: cursor.read_str()?,
        }),
        KIND_INPUT_CLEAR_SCRIPTS => Ok(ScriptInput::ClearScripts),
        KIND_INPUT_TICK_BATCH => decode_tick_batch(&mut cursor).map(ScriptInput::TickBatch),
        KIND_INPUT_DISPATCH_EVENT => {
            let target_node_id = cursor.read_opt_str()?;
            let event_name = cursor.read_str()?;
            let payload_json = cursor.read_str()?;
            Ok(ScriptInput::DispatchEvent(ScriptEventInput {
                target_node_id,
                event_name,
                payload_json,
            }))
        }
        KIND_INPUT_SHUTDOWN => Ok(ScriptInput::Shutdown),
        other => Err(WireError::InvalidFrameKind(other)),
    }
}

fn decode_tick_batch(cursor: &mut Cursor<'_>) -> Result<TickBatchSnapshot, WireError> {
    let tick_seq = cursor.read_u64()?;
    let dt_sec = cursor.read_f32()?;
    let elapsed_sec = cursor.read_f64()?;
    let table = cursor.read_str_table()?;

    let node_count = cursor.read_u32()? as usize;
    if node_count > MAX_ARRAY_ENTRIES {
        return Err(WireError::LimitExceeded("node snapshot count"));
    }
    let mut nodes = Vec::with_capacity(node_count.min(4096));
    for _ in 0..node_count {
        let node_id = resolve_str(&table, cursor.read_u32()?)?;
        let flags = cursor.read_u32()?;
        let position = cursor.read_vec3()?;
        let rotation_deg = cursor.read_vec3()?;
        let scale = cursor.read_vec3()?;
        let opacity = cursor.read_f32()?;
        nodes.push(NodeSnapshotEntry {
            node_id,
            position,
            rotation_deg,
            scale,
            visible: (flags & SNAPSHOT_NODE_VISIBLE) != 0,
            opacity,
        });
    }

    let telemetry_count = cursor.read_u32()? as usize;
    if telemetry_count > MAX_ARRAY_ENTRIES {
        return Err(WireError::LimitExceeded("telemetry sample count"));
    }
    let mut telemetry = Vec::with_capacity(telemetry_count.min(4096));
    for _ in 0..telemetry_count {
        let node_id = resolve_str(&table, cursor.read_u32()?)?;
        let metric = resolve_str(&table, cursor.read_u32()?)?;
        let vflags = cursor.read_u32()?;
        let text_idx = cursor.read_u32()?;
        let raw_val = cursor.read_f64()?;
        let timestamp_ms = cursor.read_f64()?;
        let value = ((vflags & TELEMETRY_HAS_NUMBER) != 0).then_some(raw_val);
        let text = if (vflags & TELEMETRY_HAS_TEXT) != 0 {
            resolve_opt_str(&table, text_idx)?
        } else {
            None
        };
        telemetry.push(TelemetrySample {
            node_id,
            metric,
            value,
            text,
            timestamp_ms,
        });
    }

    let event_count = cursor.read_u32()? as usize;
    if event_count > MAX_ARRAY_ENTRIES {
        return Err(WireError::LimitExceeded("event count"));
    }
    let mut events = Vec::with_capacity(event_count.min(256));
    for _ in 0..event_count {
        let target_node_id = resolve_opt_str(&table, cursor.read_u32()?)?;
        let event_name = resolve_str(&table, cursor.read_u32()?)?;
        let payload_json = resolve_str(&table, cursor.read_u32()?)?;
        events.push(ScriptEventInput {
            target_node_id,
            event_name,
            payload_json,
        });
    }

    Ok(TickBatchSnapshot {
        tick_seq,
        dt_sec,
        elapsed_sec,
        nodes,
        telemetry,
        events,
    })
}

/// Encodes a batch of [`ScriptCommand`] items into a compact little-endian `DTLB` v1 binary buffer.
#[must_use]
pub fn encode_script_commands(commands: &[ScriptCommand]) -> Vec<u8> {
    let mut interner = StringInterner::default();
    let mut encoded_cmds: Vec<u8> = Vec::with_capacity(commands.len() * 32);

    for cmd in commands {
        match cmd {
            ScriptCommand::PatchNodes { slot_id, patches } => {
                write_u8(&mut encoded_cmds, CMD_PATCH_NODES);
                write_u32(&mut encoded_cmds, interner.intern(slot_id));
                write_u32(
                    &mut encoded_cmds,
                    u32::try_from(patches.len()).unwrap_or(u32::MAX),
                );
                for patch in patches {
                    write_u32(&mut encoded_cmds, interner.intern(&patch.node_id));
                    let packed_flags = (patch.flags & PATCH_FIELD_MASK)
                        | if patch.visible {
                            PATCH_VISIBLE_VALUE
                        } else {
                            0
                        };
                    write_u32(&mut encoded_cmds, packed_flags);
                    write_vec3(&mut encoded_cmds, patch.position);
                    write_vec3(&mut encoded_cmds, patch.rotation_deg);
                    write_vec3(&mut encoded_cmds, patch.scale);
                    write_f32(&mut encoded_cmds, patch.opacity);
                }
            }
            ScriptCommand::SwitchNodeState {
                slot_id,
                node_id,
                state_name,
            } => {
                write_u8(&mut encoded_cmds, CMD_SWITCH_NODE_STATE);
                write_u32(&mut encoded_cmds, interner.intern(slot_id));
                write_u32(&mut encoded_cmds, interner.intern(node_id));
                write_u32(&mut encoded_cmds, interner.intern(state_name));
            }
            ScriptCommand::SelectNodes { slot_id, node_ids } => {
                write_u8(&mut encoded_cmds, CMD_SELECT_NODES);
                write_u32(&mut encoded_cmds, interner.intern(slot_id));
                write_u32(
                    &mut encoded_cmds,
                    u32::try_from(node_ids.len()).unwrap_or(u32::MAX),
                );
                for node_id in node_ids {
                    write_u32(&mut encoded_cmds, interner.intern(node_id));
                }
            }
            ScriptCommand::SetCameraPose { position, target } => {
                write_u8(&mut encoded_cmds, CMD_SET_CAMERA_POSE);
                write_vec3(&mut encoded_cmds, *position);
                write_vec3(&mut encoded_cmds, *target);
            }
            ScriptCommand::FlyToPreset {
                camera_id,
                preset_id,
                duration_sec,
            } => {
                write_u8(&mut encoded_cmds, CMD_FLY_TO_PRESET);
                write_u32(&mut encoded_cmds, interner.intern(camera_id));
                write_u32(&mut encoded_cmds, interner.intern(preset_id));
                write_f32(&mut encoded_cmds, *duration_sec);
            }
            ScriptCommand::RaiseAlarm {
                script_id,
                node_id,
                severity,
                code,
                message,
            } => {
                write_u8(&mut encoded_cmds, CMD_RAISE_ALARM);
                write_u32(&mut encoded_cmds, interner.intern(script_id));
                write_u32(&mut encoded_cmds, interner.intern_opt(node_id.as_deref()));
                write_u8(&mut encoded_cmds, *severity as u8);
                write_u32(&mut encoded_cmds, interner.intern(code));
                write_u32(&mut encoded_cmds, interner.intern(message));
            }
            ScriptCommand::EmitEvent {
                script_id,
                target_node_id,
                event_name,
                payload_json,
            } => {
                write_u8(&mut encoded_cmds, CMD_EMIT_EVENT);
                write_u32(&mut encoded_cmds, interner.intern(script_id));
                write_u32(
                    &mut encoded_cmds,
                    interner.intern_opt(target_node_id.as_deref()),
                );
                write_u32(&mut encoded_cmds, interner.intern(event_name));
                write_u32(&mut encoded_cmds, interner.intern(payload_json));
            }
            ScriptCommand::Log {
                script_id,
                level,
                message,
            } => {
                write_u8(&mut encoded_cmds, CMD_LOG);
                write_u32(&mut encoded_cmds, interner.intern(script_id));
                write_u8(&mut encoded_cmds, *level as u8);
                write_u32(&mut encoded_cmds, interner.intern(message));
            }
            ScriptCommand::ScriptError {
                script_id,
                kind,
                message,
            } => {
                write_u8(&mut encoded_cmds, CMD_SCRIPT_ERROR);
                write_u32(&mut encoded_cmds, interner.intern(script_id));
                write_u8(&mut encoded_cmds, *kind as u8);
                write_u32(&mut encoded_cmds, interner.intern(message));
            }
            ScriptCommand::BatchComplete {
                tick_seq,
                elapsed_us,
                executed_scripts,
            } => {
                write_u8(&mut encoded_cmds, CMD_BATCH_COMPLETE);
                write_u64(&mut encoded_cmds, *tick_seq);
                write_u32(&mut encoded_cmds, *elapsed_us);
                write_u32(&mut encoded_cmds, *executed_scripts);
            }
            ScriptCommand::SetNodeHighlight {
                slot_id,
                node_id,
                color,
                intensity,
                pulse_hz,
            } => {
                write_u8(&mut encoded_cmds, CMD_SET_NODE_HIGHLIGHT);
                write_u32(&mut encoded_cmds, interner.intern(slot_id));
                write_u32(&mut encoded_cmds, interner.intern(node_id));
                write_u32(&mut encoded_cmds, interner.intern_opt(color.as_deref()));
                write_f32(&mut encoded_cmds, *intensity);
                write_f32(&mut encoded_cmds, *pulse_hz);
            }
            ScriptCommand::ControlAnimation {
                slot_id,
                node_id,
                action,
                clip_name,
                speed,
                loop_anim,
                frame,
            } => {
                write_u8(&mut encoded_cmds, CMD_CONTROL_ANIMATION);
                write_u32(&mut encoded_cmds, interner.intern(slot_id));
                write_u32(&mut encoded_cmds, interner.intern(node_id));
                write_u8(&mut encoded_cmds, *action as u8);
                let mut opt_flags = 0_u8;
                if speed.is_some() {
                    opt_flags |= ANIM_OPT_HAS_SPEED;
                }
                if let Some(lp) = loop_anim {
                    opt_flags |= ANIM_OPT_HAS_LOOP;
                    if *lp {
                        opt_flags |= ANIM_OPT_LOOP_VALUE;
                    }
                }
                if frame.is_some() {
                    opt_flags |= ANIM_OPT_HAS_FRAME;
                }
                write_u8(&mut encoded_cmds, opt_flags);
                write_u32(&mut encoded_cmds, interner.intern_opt(clip_name.as_deref()));
                write_f32(&mut encoded_cmds, speed.unwrap_or(1.0));
                write_f32(&mut encoded_cmds, frame.unwrap_or(0.0));
            }
            ScriptCommand::SetNodeBadgeText {
                slot_id,
                node_id,
                item_key,
                text,
                text_color,
                font_size,
            } => {
                write_u8(&mut encoded_cmds, CMD_SET_NODE_BADGE_TEXT);
                write_u32(&mut encoded_cmds, interner.intern(slot_id));
                write_u32(&mut encoded_cmds, interner.intern(node_id));
                write_u32(&mut encoded_cmds, interner.intern_opt(item_key.as_deref()));
                write_u32(&mut encoded_cmds, interner.intern(text));
                write_u32(
                    &mut encoded_cmds,
                    interner.intern_opt(text_color.as_deref()),
                );
                write_u8(&mut encoded_cmds, u8::from(font_size.is_some()));
                write_f32(&mut encoded_cmds, font_size.unwrap_or(0.0));
            }
        }
    }

    let mut buf = begin_frame(
        KIND_OUTPUT_COMMAND_BATCH,
        encoded_cmds.len() + interner.entries.len() * 16 + 8,
    );
    interner.write_to(&mut buf);
    write_u32(&mut buf, u32::try_from(commands.len()).unwrap_or(u32::MAX));
    buf.extend_from_slice(&encoded_cmds);
    finish_frame(buf)
}

/// Decodes a `DTLB` v1 binary command batch buffer into a [`Vec<ScriptCommand>`].
///
/// # Errors
/// Returns [`WireError`] when the buffer header, string table, enum tags, or bounds are invalid.
pub fn decode_script_commands(bytes: &[u8]) -> Result<Vec<ScriptCommand>, WireError> {
    let mut cursor = Cursor::new(bytes);
    let kind = cursor.read_header()?;
    if kind != KIND_OUTPUT_COMMAND_BATCH {
        return Err(WireError::InvalidFrameKind(kind));
    }
    let table = cursor.read_str_table()?;
    let cmd_count = cursor.read_u32()? as usize;
    if cmd_count > MAX_ARRAY_ENTRIES {
        return Err(WireError::LimitExceeded("command count"));
    }
    let mut out = Vec::with_capacity(cmd_count.min(1024));

    for _ in 0..cmd_count {
        let tag = cursor.read_u8()?;
        let cmd = match tag {
            CMD_PATCH_NODES => {
                let slot_id = resolve_str(&table, cursor.read_u32()?)?;
                let patch_count = cursor.read_u32()? as usize;
                if patch_count > MAX_ARRAY_ENTRIES {
                    return Err(WireError::LimitExceeded("patch count"));
                }
                let mut patches = Vec::with_capacity(patch_count.min(4096));
                for _ in 0..patch_count {
                    let node_id = resolve_str(&table, cursor.read_u32()?)?;
                    let raw_flags = cursor.read_u32()?;
                    let position = cursor.read_vec3()?;
                    let rotation_deg = cursor.read_vec3()?;
                    let scale = cursor.read_vec3()?;
                    let opacity = cursor.read_f32()?;
                    patches.push(NodePatchCommand {
                        node_id,
                        flags: raw_flags & PATCH_FIELD_MASK,
                        position,
                        rotation_deg,
                        scale,
                        visible: (raw_flags & PATCH_VISIBLE_VALUE) != 0,
                        opacity,
                    });
                }
                ScriptCommand::PatchNodes { slot_id, patches }
            }
            CMD_SWITCH_NODE_STATE => ScriptCommand::SwitchNodeState {
                slot_id: resolve_str(&table, cursor.read_u32()?)?,
                node_id: resolve_str(&table, cursor.read_u32()?)?,
                state_name: resolve_str(&table, cursor.read_u32()?)?,
            },
            CMD_SELECT_NODES => {
                let slot_id = resolve_str(&table, cursor.read_u32()?)?;
                let count = cursor.read_u32()? as usize;
                if count > MAX_ARRAY_ENTRIES {
                    return Err(WireError::LimitExceeded("select node count"));
                }
                let mut node_ids = Vec::with_capacity(count.min(1024));
                for _ in 0..count {
                    node_ids.push(resolve_str(&table, cursor.read_u32()?)?);
                }
                ScriptCommand::SelectNodes { slot_id, node_ids }
            }
            CMD_SET_CAMERA_POSE => ScriptCommand::SetCameraPose {
                position: cursor.read_vec3()?,
                target: cursor.read_vec3()?,
            },
            CMD_FLY_TO_PRESET => ScriptCommand::FlyToPreset {
                camera_id: resolve_str(&table, cursor.read_u32()?)?,
                preset_id: resolve_str(&table, cursor.read_u32()?)?,
                duration_sec: cursor.read_f32()?,
            },
            CMD_RAISE_ALARM => {
                let script_id = resolve_str(&table, cursor.read_u32()?)?;
                let node_id = resolve_opt_str(&table, cursor.read_u32()?)?;
                let sev_raw = cursor.read_u8()?;
                let severity = AlarmSeverity::from_u8(sev_raw).ok_or(WireError::InvalidTag {
                    field: "alarm.severity",
                    value: sev_raw,
                })?;
                let code = resolve_str(&table, cursor.read_u32()?)?;
                let message = resolve_str(&table, cursor.read_u32()?)?;
                ScriptCommand::RaiseAlarm {
                    script_id,
                    node_id,
                    severity,
                    code,
                    message,
                }
            }
            CMD_EMIT_EVENT => ScriptCommand::EmitEvent {
                script_id: resolve_str(&table, cursor.read_u32()?)?,
                target_node_id: resolve_opt_str(&table, cursor.read_u32()?)?,
                event_name: resolve_str(&table, cursor.read_u32()?)?,
                payload_json: resolve_str(&table, cursor.read_u32()?)?,
            },
            CMD_LOG => {
                let script_id = resolve_str(&table, cursor.read_u32()?)?;
                let level_raw = cursor.read_u8()?;
                let level = ScriptLogLevel::from_u8(level_raw).ok_or(WireError::InvalidTag {
                    field: "log.level",
                    value: level_raw,
                })?;
                let message = resolve_str(&table, cursor.read_u32()?)?;
                ScriptCommand::Log {
                    script_id,
                    level,
                    message,
                }
            }
            CMD_SCRIPT_ERROR => {
                let script_id = resolve_str(&table, cursor.read_u32()?)?;
                let kind_raw = cursor.read_u8()?;
                let kind = ScriptErrorKind::from_u8(kind_raw).ok_or(WireError::InvalidTag {
                    field: "error.kind",
                    value: kind_raw,
                })?;
                let message = resolve_str(&table, cursor.read_u32()?)?;
                ScriptCommand::ScriptError {
                    script_id,
                    kind,
                    message,
                }
            }
            CMD_BATCH_COMPLETE => ScriptCommand::BatchComplete {
                tick_seq: cursor.read_u64()?,
                elapsed_us: cursor.read_u32()?,
                executed_scripts: cursor.read_u32()?,
            },
            CMD_SET_NODE_HIGHLIGHT => ScriptCommand::SetNodeHighlight {
                slot_id: resolve_str(&table, cursor.read_u32()?)?,
                node_id: resolve_str(&table, cursor.read_u32()?)?,
                color: resolve_opt_str(&table, cursor.read_u32()?)?,
                intensity: cursor.read_f32()?,
                pulse_hz: cursor.read_f32()?,
            },
            CMD_CONTROL_ANIMATION => {
                let slot_id = resolve_str(&table, cursor.read_u32()?)?;
                let node_id = resolve_str(&table, cursor.read_u32()?)?;
                let action_raw = cursor.read_u8()?;
                let action =
                    AnimationControlAction::from_u8(action_raw).ok_or(WireError::InvalidTag {
                        field: "animation.action",
                        value: action_raw,
                    })?;
                let opt_flags = cursor.read_u8()?;
                let clip_name = resolve_opt_str(&table, cursor.read_u32()?)?;
                let raw_speed = cursor.read_f32()?;
                let raw_frame = cursor.read_f32()?;
                ScriptCommand::ControlAnimation {
                    slot_id,
                    node_id,
                    action,
                    clip_name,
                    speed: ((opt_flags & ANIM_OPT_HAS_SPEED) != 0).then_some(raw_speed),
                    loop_anim: ((opt_flags & ANIM_OPT_HAS_LOOP) != 0)
                        .then_some((opt_flags & ANIM_OPT_LOOP_VALUE) != 0),
                    frame: ((opt_flags & ANIM_OPT_HAS_FRAME) != 0).then_some(raw_frame),
                }
            }
            CMD_SET_NODE_BADGE_TEXT => {
                let slot_id = resolve_str(&table, cursor.read_u32()?)?;
                let node_id = resolve_str(&table, cursor.read_u32()?)?;
                let item_key = resolve_opt_str(&table, cursor.read_u32()?)?;
                let text = resolve_str(&table, cursor.read_u32()?)?;
                let text_color = resolve_opt_str(&table, cursor.read_u32()?)?;
                let has_font_size = match cursor.read_u8()? {
                    0 => false,
                    1 => true,
                    other => {
                        return Err(WireError::InvalidTag {
                            field: "badge.has_font_size",
                            value: other,
                        });
                    }
                };
                let raw_font_size = cursor.read_f32()?;
                ScriptCommand::SetNodeBadgeText {
                    slot_id,
                    node_id,
                    item_key,
                    text,
                    text_color,
                    font_size: has_font_size.then_some(raw_font_size),
                }
            }
            other => {
                return Err(WireError::InvalidTag {
                    field: "command.tag",
                    value: other,
                });
            }
        };
        out.push(cmd);
    }

    Ok(out)
}
