//! Native desktop player realtime client worker (`web-transport-quinn` QUIC/HTTP3 preferred,
//! automatic 300ms fallback to `tokio-tungstenite` Binary WebSocket `dtdf.v2`).
//!
//! Runs strictly on a dedicated OS thread with its own Tokio runtime so the Bevy GPU render thread
//! never blocks on socket I/O. Decoded frames enter ECS via [`PlayerRealtimeInbox`] and are
//! applied by [`drain_player_realtime_system`].

use std::{
    collections::VecDeque,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use bevy::{
    platform::collections::{HashMap, hash_map::Entry},
    prelude::*,
};
use bytes::Bytes;
use digitaltwin_protocol::{
    data_feed_generated as df_wire,
    realtime_wire::{
        DtrtLane, REALTIME_WS_SUBPROTOCOL, RealtimeHelloInput, TwinMetricInput, TwinPoseInput,
        decode_dtrt_frame, decode_dtrt_stream_prefix, encode_dtrt_frame, encode_realtime_heartbeat,
        encode_realtime_hello, encode_realtime_subscribe, encode_remote_room_frame,
        is_null_bit_set, is_seq_newer_u16, verify_dtdf_envelope,
    },
};
use digitaltwin_render::{
    NODE_PATCH_OPACITY, NODE_PATCH_POSITION, NODE_PATCH_ROTATION_DEG, NODE_PATCH_SCALE,
    NODE_PATCH_VISIBLE, NODE_PATCH_VISIBLE_VALUE, NodeLivePatch,
};
use digitaltwin_scripting::{ScriptInputStaging, TelemetrySample};
use futures_util::{SinkExt, StreamExt};
use parking_lot::Mutex;
use rustc_hash::FxBuildHasher;
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{Message, http::Request},
};

use crate::{
    cli::PlayerLaunchConfig,
    package::{LoadedProjectPackage, RemoteDiscoveryHeaders, fetch_remote_published_package_async},
    runtime::PlayerSessionState,
};

const DEFAULT_WT_RACE_TIMEOUT: Duration = Duration::from_millis(300);
const RECONNECT_BASE: Duration = Duration::from_millis(250);
const RECONNECT_MAX: Duration = Duration::from_secs(5);
const HEARTBEAT_INTERVAL: Duration = Duration::from_secs(15);
const MAX_COALESCED_NODES: usize = 4096;
const MAX_COALESCED_METRICS: usize = 8192;
const MAX_RELIABLE_EVENTS: usize = 128;
const MAX_OUTBOUND_COMMANDS: usize = 64;
const MAX_STREAM_BUFFER_BYTES: usize = 32 * 1024 * 1024;
/// Maximum retained rows for `TablePatchMode::Append` batches (parity with browser client).
pub const MAX_APPEND_ROWS: usize = 1000;
const MAX_COLUMNAR_ROWS: usize = 250_000;
const MAX_COLUMNAR_COLS: usize = 2_048;
const MAX_COLUMNAR_CELLS: usize = 2_000_000;
const WT_HANDSHAKE_IO_TIMEOUT: Duration = Duration::from_secs(5);

/// Single cell value decoded from a `DTDF v2` `ColumnarTableFrame`.
#[derive(Debug, Clone, PartialEq)]
pub enum RealtimeCellValue {
    Null,
    Bool(bool),
    Int(i64),
    Float(f64),
    Text(String),
}

impl RealtimeCellValue {
    /// Returns a finite floating-point representation when numeric.
    #[must_use]
    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Self::Int(v) => Some(*v as f64),
            Self::Float(v) if v.is_finite() => Some(*v),
            Self::Text(s) => s.trim().parse::<f64>().ok().filter(|v| v.is_finite()),
            _ => None,
        }
    }

    /// Formats the cell as a human-readable string for 2D widgets.
    #[must_use]
    pub fn to_display_string(&self) -> String {
        match self {
            Self::Null => String::new(),
            Self::Bool(b) => if *b { "true" } else { "false" }.to_owned(),
            Self::Int(v) => v.to_string(),
            Self::Float(v) => {
                if v.is_finite() {
                    if (v.fract()).abs() < 1e-9 && v.abs() < 1e15 {
                        format!("{}", *v as i64)
                    } else {
                        format!("{v:.2}")
                            .trim_end_matches('0')
                            .trim_end_matches('.')
                            .to_owned()
                    }
                } else {
                    String::new()
                }
            }
            Self::Text(s) => s.clone(),
        }
    }
}

/// Decoded live 2D columnar table retained on [`PlayerSessionState`].
#[derive(Debug, Clone, PartialEq)]
pub struct DecodedRealtimeTable {
    pub source_id: String,
    pub table_id: String,
    pub table_name: Option<String>,
    pub sequence: u64,
    pub timestamp_ms: u64,
    pub columns: Vec<String>,
    pub rows: Vec<Vec<RealtimeCellValue>>,
}

impl DecodedRealtimeTable {
    /// Returns the column index matching `name` (case-sensitive first, then ASCII case-insensitive).
    #[must_use]
    pub fn column_index(&self, name: &str) -> Option<usize> {
        self.columns.iter().position(|c| c == name).or_else(|| {
            self.columns
                .iter()
                .position(|c| c.eq_ignore_ascii_case(name))
        })
    }

    /// Returns the index of the first column containing non-empty text cells.
    #[must_use]
    pub fn first_text_column_index(&self) -> Option<usize> {
        (0..self.columns.len()).find(|&col_idx| {
            self.rows.iter().any(
                |r| matches!(r.get(col_idx), Some(RealtimeCellValue::Text(s)) if !s.is_empty()),
            )
        })
    }

    /// Returns indices of columns containing numeric cells, optionally excluding `exclude`.
    #[must_use]
    pub fn numeric_column_indices(&self, exclude: Option<usize>) -> Vec<usize> {
        let mut out = Vec::new();
        for col_idx in 0..self.columns.len() {
            if exclude == Some(col_idx) {
                continue;
            }
            if self.rows.iter().any(|r| {
                matches!(
                    r.get(col_idx),
                    Some(RealtimeCellValue::Int(_) | RealtimeCellValue::Float(_))
                )
            }) {
                out.push(col_idx);
            }
        }
        out
    }
}

/// Decoded columnar patch batch before merging into [`DecodedRealtimeTable`].
#[derive(Debug, Clone, PartialEq)]
pub struct ColumnarTableBatch {
    pub source_id: String,
    pub table_id: String,
    pub table_name: Option<String>,
    pub sequence: u64,
    pub timestamp_ms: u64,
    pub mode: df_wire::TablePatchMode,
    pub primary_key_col: Option<String>,
    pub unchanged: bool,
    pub columns: Vec<String>,
    pub rows: Vec<Vec<RealtimeCellValue>>,
}

/// Cross-device remote-control frame received over `DtrtLane::RemoteRoom`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RemoteRoomEvent {
    pub room_id: String,
    pub role: String,
    pub timestamp_ms: u64,
    pub payload_json: String,
}

/// Decodes a verified `DTDF v2` `ColumnarTableFrame` into a [`ColumnarTableBatch`].
///
/// # Errors
/// Returns an error if `dtdf_bytes` is not a valid `ColumnarTableFrame` or exceeds row bounds.
pub fn decode_columnar_table_frame(dtdf_bytes: &[u8]) -> Result<ColumnarTableBatch, String> {
    let env = verify_dtdf_envelope(dtdf_bytes).map_err(|err| err.to_string())?;
    if env.kind() != df_wire::DataFeedKind::ColumnarTableFrame {
        return Err("expected ColumnarTableFrame".to_owned());
    }
    let tbl = env
        .columnar_table()
        .ok_or_else(|| "missing columnar_table payload".to_owned())?;
    let source_id = tbl.source_id().to_owned();
    let table_id = tbl
        .table_id()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map_or_else(|| source_id.clone(), str::to_owned);
    let table_name = tbl
        .table_name()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let primary_key_col = tbl
        .primary_key_col()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    if tbl.unchanged() {
        return Ok(ColumnarTableBatch {
            source_id,
            table_id,
            table_name,
            sequence: tbl.sequence(),
            timestamp_ms: tbl.timestamp_ms(),
            mode: tbl.mode(),
            primary_key_col,
            unchanged: true,
            columns: Vec::new(),
            rows: Vec::new(),
        });
    }

    let row_count =
        usize::try_from(tbl.row_count()).map_err(|_| "row_count overflow".to_owned())?;
    if row_count > MAX_COLUMNAR_ROWS {
        return Err(format!(
            "columnar row_count {row_count} exceeds max {MAX_COLUMNAR_ROWS}"
        ));
    }

    let Some(wire_cols) = tbl.columns() else {
        return Ok(ColumnarTableBatch {
            source_id,
            table_id,
            table_name,
            sequence: tbl.sequence(),
            timestamp_ms: tbl.timestamp_ms(),
            mode: tbl.mode(),
            primary_key_col,
            unchanged: false,
            columns: Vec::new(),
            rows: Vec::new(),
        });
    };

    let col_count = wire_cols.len();
    if col_count > MAX_COLUMNAR_COLS {
        return Err(format!(
            "columnar col_count {col_count} exceeds max {MAX_COLUMNAR_COLS}"
        ));
    }
    let total_cells = row_count.saturating_mul(col_count);
    if total_cells > MAX_COLUMNAR_CELLS {
        return Err(format!(
            "columnar cell count {total_cells} ({row_count}x{col_count}) exceeds max {MAX_COLUMNAR_CELLS}"
        ));
    }
    let mut columns = Vec::with_capacity(col_count);
    let mut rows = vec![vec![RealtimeCellValue::Null; col_count]; row_count];

    for col_idx in 0..col_count {
        let col = wire_cols.get(col_idx);
        columns.push(col.name().to_owned());
        let null_bitmap = col.null_bitmap().map(|v| v.bytes());

        match col.encoding() {
            df_wire::ColumnEncodingKind::Null => {}
            df_wire::ColumnEncodingKind::Float64 => {
                if let Some(vals) = col.f64_values() {
                    let n = vals.len().min(row_count);
                    for (r, row) in rows.iter_mut().enumerate().take(n) {
                        if null_bitmap.is_some_and(|bm| is_null_bit_set(bm, r)) {
                            continue;
                        }
                        let v = vals.get(r);
                        row[col_idx] = if v.is_finite() {
                            RealtimeCellValue::Float(v)
                        } else {
                            RealtimeCellValue::Null
                        };
                    }
                }
            }
            df_wire::ColumnEncodingKind::Int64 => {
                if let Some(vals) = col.i64_values() {
                    let n = vals.len().min(row_count);
                    for (r, row) in rows.iter_mut().enumerate().take(n) {
                        if null_bitmap.is_some_and(|bm| is_null_bit_set(bm, r)) {
                            continue;
                        }
                        row[col_idx] = RealtimeCellValue::Int(vals.get(r));
                    }
                }
            }
            df_wire::ColumnEncodingKind::Bool => {
                if let Some(vals) = col.bool_values() {
                    let n = vals.len().min(row_count);
                    for (r, row) in rows.iter_mut().enumerate().take(n) {
                        if null_bitmap.is_some_and(|bm| is_null_bit_set(bm, r)) {
                            continue;
                        }
                        row[col_idx] = RealtimeCellValue::Bool(vals.get(r));
                    }
                }
            }
            df_wire::ColumnEncodingKind::Utf8Packed => {
                if let (Some(raw_bytes), Some(offsets)) = (col.utf8_bytes(), col.utf8_offsets()) {
                    let bytes = raw_bytes.bytes();
                    let n = offsets.len().saturating_sub(1).min(row_count);
                    for (r, row) in rows.iter_mut().enumerate().take(n) {
                        if null_bitmap.is_some_and(|bm| is_null_bit_set(bm, r)) {
                            continue;
                        }
                        let start = usize::try_from(offsets.get(r)).unwrap_or(0);
                        let end = usize::try_from(offsets.get(r + 1)).unwrap_or(start);
                        if start <= end && end <= bytes.len() {
                            let s = String::from_utf8_lossy(&bytes[start..end]).into_owned();
                            row[col_idx] = RealtimeCellValue::Text(s);
                        }
                    }
                }
            }
            df_wire::ColumnEncodingKind::DictUtf8 => {
                if let (Some(dict), Some(indices)) = (col.dict_strings(), col.dict_indices()) {
                    let dict_len = dict.len();
                    let n = indices.len().min(row_count);
                    for (r, row) in rows.iter_mut().enumerate().take(n) {
                        if null_bitmap.is_some_and(|bm| is_null_bit_set(bm, r)) {
                            continue;
                        }
                        let d_idx = usize::try_from(indices.get(r)).unwrap_or(usize::MAX);
                        if d_idx < dict_len {
                            row[col_idx] = RealtimeCellValue::Text(dict.get(d_idx).to_owned());
                        }
                    }
                }
            }
            _ => {}
        }
    }

    Ok(ColumnarTableBatch {
        source_id,
        table_id,
        table_name,
        sequence: tbl.sequence(),
        timestamp_ms: tbl.timestamp_ms(),
        mode: tbl.mode(),
        primary_key_col,
        unchanged: false,
        columns,
        rows,
    })
}

/// Applies a [`ColumnarTableBatch`] patch (`Snapshot`, `Append` with [`MAX_APPEND_ROWS`] cap,
/// `UpsertByKey`, or `Clear`) onto an optional previous [`DecodedRealtimeTable`].
#[must_use]
pub fn apply_columnar_batch(
    existing: Option<&DecodedRealtimeTable>,
    batch: ColumnarTableBatch,
) -> DecodedRealtimeTable {
    if batch.unchanged
        && let Some(prev) = existing
    {
        let mut kept = prev.clone();
        kept.sequence = kept.sequence.max(batch.sequence);
        kept.timestamp_ms = batch.timestamp_ms;
        return kept;
    }

    match batch.mode {
        df_wire::TablePatchMode::Clear => DecodedRealtimeTable {
            source_id: batch.source_id,
            table_id: batch.table_id,
            table_name: batch
                .table_name
                .or_else(|| existing.and_then(|p| p.table_name.clone())),
            sequence: batch.sequence,
            timestamp_ms: batch.timestamp_ms,
            columns: if batch.columns.is_empty() {
                existing.map_or_else(Vec::new, |p| p.columns.clone())
            } else {
                batch.columns
            },
            rows: Vec::new(),
        },
        df_wire::TablePatchMode::Append => {
            let mut rows = existing
                .filter(|p| p.columns == batch.columns)
                .map_or_else(Vec::new, |p| p.rows.clone());
            rows.extend(batch.rows);
            if rows.len() > MAX_APPEND_ROWS {
                let drop_count = rows.len() - MAX_APPEND_ROWS;
                rows.drain(0..drop_count);
            }
            DecodedRealtimeTable {
                source_id: batch.source_id,
                table_id: batch.table_id,
                table_name: batch
                    .table_name
                    .or_else(|| existing.and_then(|p| p.table_name.clone())),
                sequence: batch.sequence,
                timestamp_ms: batch.timestamp_ms,
                columns: batch.columns,
                rows,
            }
        }
        df_wire::TablePatchMode::UpsertByKey => {
            let pk_idx = batch
                .primary_key_col
                .as_deref()
                .and_then(|pk| batch.columns.iter().position(|c| c == pk));
            let mut rows = existing
                .filter(|p| p.columns == batch.columns)
                .map_or_else(Vec::new, |p| p.rows.clone());
            if let Some(key_col) = pk_idx {
                let mut key_to_idx: HashMap<String, usize> = HashMap::with_capacity(rows.len());
                for (i, row) in rows.iter().enumerate() {
                    if let Some(cell) = row.get(key_col) {
                        key_to_idx.insert(cell.to_display_string(), i);
                    }
                }
                for incoming in batch.rows {
                    let key_str = incoming
                        .get(key_col)
                        .map(RealtimeCellValue::to_display_string)
                        .unwrap_or_default();
                    match key_to_idx.entry(key_str) {
                        Entry::Occupied(occ) => {
                            rows[*occ.get()] = incoming;
                        }
                        Entry::Vacant(vac) => {
                            let pos = rows.len();
                            rows.push(incoming);
                            vac.insert(pos);
                        }
                    }
                }
            } else {
                rows = batch.rows;
            }
            if rows.len() > MAX_COLUMNAR_ROWS {
                let drop_count = rows.len() - MAX_COLUMNAR_ROWS;
                rows.drain(0..drop_count);
            }
            DecodedRealtimeTable {
                source_id: batch.source_id,
                table_id: batch.table_id,
                table_name: batch
                    .table_name
                    .or_else(|| existing.and_then(|p| p.table_name.clone())),
                sequence: batch.sequence,
                timestamp_ms: batch.timestamp_ms,
                columns: batch.columns,
                rows,
            }
        }
        _ => DecodedRealtimeTable {
            source_id: batch.source_id,
            table_id: batch.table_id,
            table_name: batch.table_name,
            sequence: batch.sequence,
            timestamp_ms: batch.timestamp_ms,
            columns: batch.columns,
            rows: batch.rows,
        },
    }
}

/// Active transport negotiated by [`PlayerRealtimeWorker`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlayerRealtimeTransport {
    WebTransport,
    WebSocket,
}

/// Connection lifecycle reported by [`PlayerRealtimeWorker`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlayerRealtimeStatus {
    Connecting,
    Connected(PlayerRealtimeTransport),
    Reconnecting,
    Stopped,
}

/// Publication hot-reload signal received over `DtrtLane::Control`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PublicationSyncEvent {
    pub slug: String,
    pub new_revision: String,
    pub etag: Option<String>,
    pub sync_mode: u8,
    pub published_at_ms: u64,
}

/// Configuration for connecting [`PlayerRealtimeWorker`] to a `digitaltwin-api` instance.
#[derive(Debug, Clone)]
pub struct PlayerRealtimeConfig {
    /// Optional HTTP(S) base URL of `digitaltwin-api` used for live `PublicationSyncNotice` DTPJ hot-reloads.
    pub server_url: Option<String>,
    pub ws_url: String,
    pub wt_url: Option<String>,
    pub wt_cert_sha256_hex: Option<String>,
    pub slug: String,
    pub revision: Option<String>,
    pub board_id: Option<String>,
    pub guest_password: Option<String>,
    pub remote_room_id: Option<String>,
    pub params: Vec<(String, String)>,
    pub source_ids: Vec<String>,
    pub wt_race_timeout: Duration,
}

impl PlayerRealtimeConfig {
    /// Derives a realtime configuration from parsed CLI launch options when `--slug` and either
    /// `--server` or `--wt-url` are specified.
    #[must_use]
    pub fn from_launch_config(cfg: &PlayerLaunchConfig) -> Option<Self> {
        let slug = cfg.slug.as_deref()?.trim();
        if slug.is_empty() {
            return None;
        }
        let ws_url = if let Some(server) = cfg.server_url.as_deref() {
            derive_ws_url(server, slug)?
        } else if cfg.wt_url.is_some() {
            String::new()
        } else {
            return None;
        };
        Some(Self {
            server_url: cfg.server_url.clone(),
            ws_url,
            wt_url: cfg.wt_url.clone(),
            wt_cert_sha256_hex: cfg.wt_cert_sha256.clone(),
            slug: slug.to_owned(),
            revision: None,
            board_id: cfg.board_id.clone(),
            guest_password: cfg.guest_password.clone(),
            remote_room_id: cfg.remote_room_id.clone().or_else(|| Some(slug.to_owned())),
            params: cfg.params.clone(),
            source_ids: Vec::new(),
            wt_race_timeout: DEFAULT_WT_RACE_TIMEOUT,
        })
    }

    /// Merges CLI flags with remote discovery headers, fetched `DTPJ` metadata, and an optional
    /// exchanged `dtgt1.*` guest token.
    #[must_use]
    pub fn from_launch_and_remote(
        cfg: &PlayerLaunchConfig,
        pkg: &LoadedProjectPackage,
        discovery: &RemoteDiscoveryHeaders,
        guest_token: Option<String>,
    ) -> Option<Self> {
        let slug = cfg
            .slug
            .as_deref()
            .or(pkg.published_slug.as_deref())?
            .trim();
        if slug.is_empty() {
            return None;
        }
        let ws_url = discovery
            .ws_url
            .clone()
            .or_else(|| {
                cfg.server_url
                    .as_deref()
                    .and_then(|s| derive_ws_url(s, slug))
            })
            .unwrap_or_default();
        let wt_url = cfg.wt_url.clone().or_else(|| discovery.wt_url.clone());
        let wt_cert_sha256_hex = cfg
            .wt_cert_sha256
            .clone()
            .or_else(|| discovery.wt_cert_sha256.clone());
        if ws_url.is_empty() && wt_url.is_none() {
            return None;
        }
        let active_board_id = cfg.board_id.clone().or_else(|| {
            pkg.boards
                .get(pkg.initial_board_index)
                .map(|b| b.id.clone())
        });
        Some(Self {
            server_url: cfg.server_url.clone(),
            ws_url,
            wt_url,
            wt_cert_sha256_hex,
            slug: slug.to_owned(),
            revision: pkg.published_revision.clone(),
            board_id: active_board_id,
            guest_password: guest_token.or_else(|| cfg.guest_password.clone()),
            remote_room_id: cfg.remote_room_id.clone().or_else(|| Some(slug.to_owned())),
            params: cfg.params.clone(),
            source_ids: pkg.realtime_source_ids.clone(),
            wt_race_timeout: DEFAULT_WT_RACE_TIMEOUT,
        })
    }
}

/// Converts an HTTP(S) server base URL into the published realtime WebSocket URL.
#[must_use]
pub fn derive_ws_url(server_url: &str, slug: &str) -> Option<String> {
    let parsed = url::Url::parse(server_url.trim()).ok()?;
    let ws_scheme = match parsed.scheme() {
        "https" => "wss",
        "http" => "ws",
        "wss" => "wss",
        "ws" => "ws",
        _ => return None,
    };
    let host = parsed.host_str()?;
    let encoded_slug: String = url::form_urlencoded::byte_serialize(slug.as_bytes()).collect();
    match parsed.port() {
        Some(port) => Some(format!(
            "{ws_scheme}://{host}:{port}/api/public/projects/{encoded_slug}/realtime/ws"
        )),
        None => Some(format!(
            "{ws_scheme}://{host}/api/public/projects/{encoded_slug}/realtime/ws"
        )),
    }
}

type FxHashMap<K, V> = HashMap<K, V, FxBuildHasher>;

fn upsert_bounded<K: Eq + std::hash::Hash, V>(
    map: &mut FxHashMap<K, V>,
    key: K,
    value: V,
    cap: usize,
) {
    let at_cap = map.len() >= cap;
    match map.entry(key) {
        Entry::Occupied(mut occ) => {
            occ.insert(value);
        }
        Entry::Vacant(vac) if !at_cap => {
            vac.insert(value);
        }
        Entry::Vacant(_) => {}
    }
}

/// Symbol dictionary mapping 64-bit hashes back to `(slot_id, node_id)`, metric names, and states.
#[derive(Debug, Default, Clone)]
pub struct PlayerSymbolTable {
    nodes: FxHashMap<u64, (String, String)>,
    metrics: FxHashMap<u64, String>,
    states: FxHashMap<u32, String>,
}

impl PlayerSymbolTable {
    /// Registers entries from a `DTDF v2` `SymbolDictionaryFrame`.
    ///
    /// # Errors
    ///
    /// Returns an error if `dtdf_bytes` is not a valid `DTDF v2` envelope, is not a
    /// `SymbolDictionaryFrame`, or is missing its `symbol_dictionary` payload.
    pub fn apply_dict_dtdf(&mut self, dtdf_bytes: &[u8]) -> Result<u32, String> {
        let env = verify_dtdf_envelope(dtdf_bytes).map_err(|err| err.to_string())?;
        if env.kind() != df_wire::DataFeedKind::SymbolDictionaryFrame {
            return Err("expected SymbolDictionaryFrame".to_owned());
        }
        let dict = env
            .symbol_dictionary()
            .ok_or_else(|| "missing symbol_dictionary payload".to_owned())?;
        let mut count = 0_u32;
        if let Some(entries) = dict.entries() {
            for entry in entries.iter() {
                match entry.kind() {
                    df_wire::SymbolKind::Node => {
                        let slot = entry.slot_id().unwrap_or("").to_owned();
                        self.nodes
                            .insert(entry.hash(), (slot, entry.symbol().to_owned()));
                        count = count.saturating_add(1);
                    }
                    df_wire::SymbolKind::Metric => {
                        self.metrics.insert(entry.hash(), entry.symbol().to_owned());
                        count = count.saturating_add(1);
                    }
                    df_wire::SymbolKind::State => {
                        let low32 = u32::try_from(entry.hash() & 0xffff_ffff).unwrap_or(0);
                        if low32 != 0 {
                            self.states.insert(low32, entry.symbol().to_owned());
                            count = count.saturating_add(1);
                        }
                    }
                    _ => {}
                }
            }
        }
        Ok(count)
    }
}

#[derive(Debug)]
enum ReliableRealtimeEvent {
    SymbolDictionary(Vec<u8>),
    ColumnarTable(ColumnarTableBatch),
    PublicationSync(PublicationSyncEvent),
    HotReloadPackage(Box<LoadedProjectPackage>),
    RemoteRoom(RemoteRoomEvent),
    Welcome {
        revision: Option<String>,
        sync_mode: u8,
    },
    Error(String),
}

enum WorkerCommand {
    UpdateSubscribe {
        board_id: Option<String>,
        params: Option<Vec<(String, String)>>,
        source_ids: Option<Vec<String>>,
    },
    SendRemoteRoom {
        room_id: String,
        role: String,
        payload_json: String,
    },
}

#[derive(Default)]
struct InboxInner {
    poses: FxHashMap<u64, TwinPoseInput>,
    metrics: FxHashMap<(u64, u64), TwinMetricInput>,
    reliable: VecDeque<ReliableRealtimeEvent>,
    status: Option<PlayerRealtimeStatus>,
}

/// Thread-safe, bounded inbox shared between [`PlayerRealtimeWorker`] and Bevy ECS.
#[derive(Resource, Clone)]
pub struct PlayerRealtimeInbox {
    inner: Arc<Mutex<InboxInner>>,
    status: Arc<Mutex<PlayerRealtimeStatus>>,
}

impl Default for PlayerRealtimeInbox {
    fn default() -> Self {
        Self {
            inner: Arc::new(Mutex::new(InboxInner::default())),
            status: Arc::new(Mutex::new(PlayerRealtimeStatus::Connecting)),
        }
    }
}

impl PlayerRealtimeInbox {
    /// Returns the most recent connection status.
    #[must_use]
    pub fn status(&self) -> PlayerRealtimeStatus {
        self.status.lock().clone()
    }

    fn set_status(&self, next: PlayerRealtimeStatus) {
        *self.status.lock() = next.clone();
        self.inner.lock().status = Some(next);
    }

    fn push_reliable(&self, ev: ReliableRealtimeEvent) {
        let mut guard = self.inner.lock();
        if guard.reliable.len() >= MAX_RELIABLE_EVENTS {
            guard.reliable.pop_front();
        }
        guard.reliable.push_back(ev);
    }

    fn ingest_telemetry(&self, dtdf_bytes: &[u8]) {
        let Ok(env) = verify_dtdf_envelope(dtdf_bytes) else {
            return;
        };
        if env.kind() != df_wire::DataFeedKind::TwinTelemetryFrame {
            return;
        }
        let Some(frame) = env.twin_telemetry() else {
            return;
        };
        let mut guard = self.inner.lock();
        if let Some(poses) = frame.poses() {
            for pose in poses.iter() {
                let hash = pose.node_hash();
                upsert_bounded(
                    &mut guard.poses,
                    hash,
                    TwinPoseInput {
                        node_hash: hash,
                        patch_mask: pose.patch_mask(),
                        state_hash_low32: pose.state_hash_low32(),
                        position: [pose.pos_x(), pose.pos_y(), pose.pos_z()],
                        rotation_deg: [pose.rot_x(), pose.rot_y(), pose.rot_z()],
                        scale: [pose.scale_x(), pose.scale_y(), pose.scale_z()],
                        opacity: pose.opacity(),
                    },
                    MAX_COALESCED_NODES,
                );
            }
        }
        if let Some(metrics) = frame.metrics() {
            for m in metrics.iter() {
                upsert_bounded(
                    &mut guard.metrics,
                    (m.node_hash(), m.metric_hash()),
                    TwinMetricInput {
                        node_hash: m.node_hash(),
                        metric_hash: m.metric_hash(),
                        timestamp_ms: m.timestamp_ms(),
                        value: m.value(),
                    },
                    MAX_COALESCED_METRICS,
                );
            }
        }
    }

    fn drain_into(
        &self,
        reliable: &mut Vec<ReliableRealtimeEvent>,
        poses: &mut Vec<TwinPoseInput>,
        metrics: &mut Vec<TwinMetricInput>,
    ) {
        reliable.clear();
        poses.clear();
        metrics.clear();
        let mut guard = self.inner.lock();
        reliable.extend(guard.reliable.drain(..));
        poses.extend(guard.poses.drain().map(|(_, v)| v));
        metrics.extend(guard.metrics.drain().map(|(_, v)| v));
    }

    #[cfg(test)]
    fn drain_all(
        &self,
    ) -> (
        Vec<ReliableRealtimeEvent>,
        Vec<TwinPoseInput>,
        Vec<TwinMetricInput>,
    ) {
        let mut reliable = Vec::new();
        let mut poses = Vec::new();
        let mut metrics = Vec::new();
        self.drain_into(&mut reliable, &mut poses, &mut metrics);
        (reliable, poses, metrics)
    }
}

/// Background Tokio worker owning the native player's QUIC/WebTransport and Binary WS loop.
#[derive(Resource)]
pub struct PlayerRealtimeWorker {
    inbox: PlayerRealtimeInbox,
    cmd_tx: mpsc::Sender<WorkerCommand>,
    cancel_tx: watch::Sender<bool>,
    thread: Option<JoinHandle<()>>,
}

impl PlayerRealtimeWorker {
    /// Spawns the background Tokio worker thread and returns its handle and paired inbox.
    #[must_use]
    pub fn spawn(config: PlayerRealtimeConfig) -> (Self, PlayerRealtimeInbox) {
        let inbox = PlayerRealtimeInbox::default();
        let worker_inbox = inbox.clone();
        let (cancel_tx, cancel_rx) = watch::channel(false);
        let (cmd_tx, cmd_rx) = mpsc::channel(MAX_OUTBOUND_COMMANDS);
        let thread = thread::Builder::new()
            .name("dt-player-realtime".to_owned())
            .spawn(move || {
                let _ = rustls::crypto::ring::default_provider().install_default();
                let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                else {
                    worker_inbox.set_status(PlayerRealtimeStatus::Stopped);
                    return;
                };
                rt.block_on(run_worker_loop(config, worker_inbox, cmd_rx, cancel_rx));
            })
            .ok();
        (
            Self {
                inbox: inbox.clone(),
                cmd_tx,
                cancel_tx,
                thread,
            },
            inbox,
        )
    }

    /// Returns a clone of the paired inbox resource.
    #[must_use]
    pub fn inbox(&self) -> PlayerRealtimeInbox {
        self.inbox.clone()
    }

    /// Sends a dynamic `RealtimeSubscribe` update (board switch or parameter change) to the server.
    pub fn update_subscribe(
        &self,
        board_id: Option<String>,
        params: Option<Vec<(String, String)>>,
    ) {
        self.update_subscribe_with_sources(board_id, params, None);
    }

    /// Sends a dynamic `RealtimeSubscribe` update including an optional updated `source_ids` set
    /// (used after a live `DTPJ` hot-reload introduces or removes realtime data sources).
    pub fn update_subscribe_with_sources(
        &self,
        board_id: Option<String>,
        params: Option<Vec<(String, String)>>,
        source_ids: Option<Vec<String>>,
    ) {
        let _ = self.cmd_tx.try_send(WorkerCommand::UpdateSubscribe {
            board_id,
            params,
            source_ids,
        });
    }

    /// Sends a `RemoteRoomFrame` payload over the active realtime transport.
    pub fn send_remote_room(&self, room_id: String, role: String, payload_json: String) {
        let _ = self.cmd_tx.try_send(WorkerCommand::SendRemoteRoom {
            room_id,
            role,
            payload_json,
        });
    }
}

impl Drop for PlayerRealtimeWorker {
    fn drop(&mut self) {
        let _ = self.cancel_tx.send(true);
        if let Some(handle) = self.thread.take() {
            let _ = handle.join();
        }
    }
}

struct CursorState {
    last_table_seqs: HashMap<String, u64>,
    last_telemetry_seq: u64,
    last_telemetry_low16: Option<u16>,
    out_seq: u16,
    heartbeat_nonce: u64,
    current_revision: Arc<Mutex<Option<String>>>,
    reload_in_flight: Arc<AtomicBool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SessionOutcome {
    Disconnected { established: bool },
    FatalStop,
}

fn is_fatal_server_error(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    lower.contains("invalid guest password")
        || lower.contains("too many authentication attempts")
        || lower.contains("publication link has expired")
        || lower.contains("published project not found")
        || lower.contains("slug mismatch")
}

impl CursorState {
    fn next_out_seq(&mut self) -> u16 {
        let seq = self.out_seq;
        self.out_seq = self.out_seq.wrapping_add(1);
        seq
    }
}

fn now_unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
}

async fn run_worker_loop(
    mut config: PlayerRealtimeConfig,
    inbox: PlayerRealtimeInbox,
    mut cmd_rx: mpsc::Receiver<WorkerCommand>,
    mut cancel_rx: watch::Receiver<bool>,
) {
    let mut attempt = 0_u32;
    let mut cursors = CursorState {
        last_table_seqs: HashMap::new(),
        last_telemetry_seq: 0,
        last_telemetry_low16: None,
        out_seq: 2,
        heartbeat_nonce: 0,
        current_revision: Arc::new(Mutex::new(config.revision.clone())),
        reload_in_flight: Arc::new(AtomicBool::new(false)),
    };

    while !*cancel_rx.borrow() {
        inbox.set_status(if attempt == 0 {
            PlayerRealtimeStatus::Connecting
        } else {
            PlayerRealtimeStatus::Reconnecting
        });
        cursors.last_telemetry_low16 = None;

        let mut wt_established = false;
        let mut fatal_stop = false;
        if let Some(wt_url) = config
            .wt_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let target = append_slug_query(wt_url, &config.slug);
            if let Some(sess) = try_connect_wt(
                &target,
                config.wt_cert_sha256_hex.as_deref(),
                config.wt_race_timeout,
                &mut cancel_rx,
            )
            .await
            {
                inbox.set_status(PlayerRealtimeStatus::Connected(
                    PlayerRealtimeTransport::WebTransport,
                ));
                match run_wt_session(
                    sess,
                    &mut config,
                    &inbox,
                    &mut cursors,
                    &mut cmd_rx,
                    &mut cancel_rx,
                )
                .await
                {
                    SessionOutcome::FatalStop => {
                        fatal_stop = true;
                    }
                    SessionOutcome::Disconnected { established } => {
                        wt_established = established;
                        if established {
                            attempt = 0;
                        }
                    }
                }
            }
        }

        if fatal_stop {
            break;
        }

        if !wt_established && !*cancel_rx.borrow() && !config.ws_url.trim().is_empty() {
            match run_ws_session(
                &mut config,
                &inbox,
                &mut cursors,
                &mut cmd_rx,
                &mut cancel_rx,
            )
            .await
            {
                SessionOutcome::FatalStop => {
                    break;
                }
                SessionOutcome::Disconnected { established } => {
                    if established {
                        attempt = 0;
                    }
                }
            }
        }

        if *cancel_rx.borrow() {
            break;
        }
        attempt = attempt.saturating_add(1);
        let shift = attempt.saturating_sub(1).min(6);
        let delay = RECONNECT_BASE
            .saturating_mul(1_u32 << shift)
            .min(RECONNECT_MAX);
        tokio::select! {
            _ = tokio::time::sleep(delay) => {}
            _ = cancel_rx.changed() => {
                if *cancel_rx.borrow() {
                    break;
                }
            }
        }
    }
    inbox.set_status(PlayerRealtimeStatus::Stopped);
}

fn append_slug_query(wt_url: &str, slug: &str) -> String {
    if wt_url.contains("slug=") {
        return wt_url.to_owned();
    }
    let sep = if wt_url.contains('?') { '&' } else { '?' };
    let encoded: String = url::form_urlencoded::byte_serialize(slug.as_bytes()).collect();
    format!("{wt_url}{sep}slug={encoded}")
}

fn build_hello_and_sub(
    config: &PlayerRealtimeConfig,
    cursors: &CursorState,
) -> (Vec<u8>, Option<Vec<u8>>) {
    let seq_vec: Vec<(String, u64)> = cursors
        .last_table_seqs
        .iter()
        .map(|(k, v)| (k.clone(), *v))
        .collect();
    let current_rev = cursors.current_revision.lock().clone();
    let hello_dtdf = encode_realtime_hello(&RealtimeHelloInput {
        slug: &config.slug,
        revision: current_rev.as_deref().or(config.revision.as_deref()),
        board_id: config.board_id.as_deref(),
        client_kind: Some("native-player"),
        guest_password: config.guest_password.as_deref(),
        params: &config.params,
        last_table_seqs: &seq_vec,
        last_telemetry_seq: cursors.last_telemetry_seq,
    });
    let hello = encode_dtrt_frame(DtrtLane::Control, 0, 0, &hello_dtdf, false).unwrap_or_default();
    let sub = if !config.source_ids.is_empty()
        || config.board_id.is_some()
        || !config.params.is_empty()
        || config.remote_room_id.is_some()
    {
        let sub_dtdf = encode_realtime_subscribe(
            config.board_id.as_deref(),
            &config.source_ids,
            &config.params,
            config.remote_room_id.as_deref(),
        );
        encode_dtrt_frame(DtrtLane::Control, 1, 0, &sub_dtdf, false).ok()
    } else {
        None
    };
    (hello, sub)
}

fn encode_worker_command(
    cmd: WorkerCommand,
    config: &mut PlayerRealtimeConfig,
    cursors: &mut CursorState,
) -> Option<Vec<u8>> {
    match cmd {
        WorkerCommand::UpdateSubscribe {
            board_id,
            params,
            source_ids,
        } => {
            if let Some(bid) = board_id {
                config.board_id = (!bid.trim().is_empty()).then_some(bid);
            }
            if let Some(p) = params {
                config.params = p;
            }
            if let Some(srcs) = source_ids {
                config.source_ids = srcs;
            }
            let dtdf = encode_realtime_subscribe(
                config.board_id.as_deref(),
                &config.source_ids,
                &config.params,
                config.remote_room_id.as_deref(),
            );
            let seq = cursors.next_out_seq();
            encode_dtrt_frame(DtrtLane::Control, seq, 0, &dtdf, false).ok()
        }
        WorkerCommand::SendRemoteRoom {
            room_id,
            role,
            payload_json,
        } => {
            let dtdf = encode_remote_room_frame(&room_id, &role, now_unix_ms(), &payload_json);
            let seq = cursors.next_out_seq();
            encode_dtrt_frame(DtrtLane::RemoteRoom, seq, 0, &dtdf, false).ok()
        }
    }
}

fn build_heartbeat_frame(cursors: &mut CursorState) -> Option<Vec<u8>> {
    cursors.heartbeat_nonce = cursors.heartbeat_nonce.wrapping_add(1);
    let dtdf = encode_realtime_heartbeat(cursors.heartbeat_nonce, now_unix_ms(), 0, false);
    let seq = cursors.next_out_seq();
    encode_dtrt_frame(DtrtLane::Control, seq, 0, &dtdf, false).ok()
}

async fn try_connect_wt(
    wt_url: &str,
    cert_sha256_hex: Option<&str>,
    timeout: Duration,
    cancel_rx: &mut watch::Receiver<bool>,
) -> Option<web_transport_quinn::Session> {
    let parsed_url: url::Url = wt_url.parse().ok()?;
    let builder = web_transport_quinn::ClientBuilder::new();
    let client = if let Some(hex_fp) = cert_sha256_hex.map(str::trim).filter(|s| !s.is_empty()) {
        let fp = hex::decode(hex_fp).ok()?;
        builder.with_server_certificate_hashes(vec![fp]).ok()?
    } else {
        builder.with_system_roots().ok()?
    };

    tokio::select! {
        res = tokio::time::timeout(timeout, client.connect(parsed_url)) => {
            res.ok()?.ok()
        }
        _ = cancel_rx.changed() => None,
    }
}

async fn run_wt_session(
    sess: web_transport_quinn::Session,
    config: &mut PlayerRealtimeConfig,
    inbox: &PlayerRealtimeInbox,
    cursors: &mut CursorState,
    cmd_rx: &mut mpsc::Receiver<WorkerCommand>,
    cancel_rx: &mut watch::Receiver<bool>,
) -> SessionOutcome {
    let open_res = tokio::select! {
        res = tokio::time::timeout(WT_HANDSHAKE_IO_TIMEOUT, sess.open_bi()) => res,
        _ = cancel_rx.changed() => {
            sess.close(0, b"cancelled");
            return SessionOutcome::Disconnected { established: false };
        }
    };
    let Ok(Ok((mut send, mut recv))) = open_res else {
        sess.close(1, b"open_bi failed");
        return SessionOutcome::Disconnected { established: false };
    };
    let (hello, sub) = build_hello_and_sub(config, cursors);
    let hello_res = tokio::select! {
        res = tokio::time::timeout(WT_HANDSHAKE_IO_TIMEOUT, send.write_all(&hello)) => res,
        _ = cancel_rx.changed() => {
            sess.close(0, b"cancelled");
            return SessionOutcome::Disconnected { established: false };
        }
    };
    if !matches!(hello_res, Ok(Ok(()))) {
        sess.close(1, b"hello failed");
        return SessionOutcome::Disconnected { established: false };
    }
    if let Some(sub_frame) = sub {
        let sub_res = tokio::select! {
            res = tokio::time::timeout(WT_HANDSHAKE_IO_TIMEOUT, send.write_all(&sub_frame)) => res,
            _ = cancel_rx.changed() => {
                sess.close(0, b"cancelled");
                return SessionOutcome::Disconnected { established: false };
            }
        };
        if !matches!(sub_res, Ok(Ok(()))) {
            sess.close(1, b"sub failed");
            return SessionOutcome::Disconnected { established: false };
        }
    }

    let mut received_any = false;
    let mut read_buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let mut hb_interval = tokio::time::interval(HEARTBEAT_INTERVAL);
    hb_interval.tick().await;
    loop {
        tokio::select! {
            _ = cancel_rx.changed() => {
                if *cancel_rx.borrow() {
                    break;
                }
            }
            _ = hb_interval.tick() => {
                if let Some(frame) = build_heartbeat_frame(cursors)
                    && send.write_all(&frame).await.is_err()
                {
                    break;
                }
            }
            maybe_cmd = cmd_rx.recv() => {
                if let Some(cmd) = maybe_cmd
                    && let Some(frame) = encode_worker_command(cmd, config, cursors)
                    && send.write_all(&frame).await.is_err()
                {
                    break;
                }
            }
            dg_res = sess.read_datagram() => {
                let Ok(dg) = dg_res else {
                    break;
                };
                if let Ok((hdr, body)) = decode_dtrt_frame(&dg) {
                    received_any = true;
                    if dispatch_decoded_frame(
                        hdr.lane,
                        hdr.seq_low16,
                        hdr.flags,
                        &body,
                        config,
                        inbox,
                        cursors,
                    ) {
                        sess.close(3, b"fatal server error");
                        return SessionOutcome::FatalStop;
                    }
                }
            }
            read_res = recv.read(&mut chunk) => {
                match read_res {
                    Ok(Some(n)) if n > 0 => {
                        if read_buf.len().saturating_add(n) > MAX_STREAM_BUFFER_BYTES {
                            break;
                        }
                        read_buf.extend_from_slice(&chunk[..n]);
                        let mut offset = 0usize;
                        loop {
                            match decode_dtrt_stream_prefix(&read_buf[offset..]) {
                                Ok(Some(frame)) => {
                                    let hdr = frame.header;
                                    let payload = frame.payload.into_owned();
                                    offset += frame.consumed;
                                    received_any = true;
                                    if dispatch_decoded_frame(
                                        hdr.lane,
                                        hdr.seq_low16,
                                        hdr.flags,
                                        &payload,
                                        config,
                                        inbox,
                                        cursors,
                                    ) {
                                        sess.close(3, b"fatal server error");
                                        return SessionOutcome::FatalStop;
                                    }
                                }
                                Ok(None) => break,
                                Err(_) => {
                                    sess.close(2, b"bad frame");
                                    return SessionOutcome::Disconnected { established: received_any };
                                }
                            }
                        }
                        if offset > 0 {
                            read_buf.drain(..offset);
                        }
                    }
                    _ => break,
                }
            }
        }
    }
    sess.close(0, b"shutdown");
    SessionOutcome::Disconnected {
        established: received_any,
    }
}

async fn run_ws_session(
    config: &mut PlayerRealtimeConfig,
    inbox: &PlayerRealtimeInbox,
    cursors: &mut CursorState,
    cmd_rx: &mut mpsc::Receiver<WorkerCommand>,
    cancel_rx: &mut watch::Receiver<bool>,
) -> SessionOutcome {
    let Ok(uri) = config.ws_url.parse::<url::Url>() else {
        return SessionOutcome::Disconnected { established: false };
    };
    let host = match uri.port() {
        Some(port) => format!("{}:{port}", uri.host_str().unwrap_or("")),
        None => uri.host_str().unwrap_or("").to_owned(),
    };
    let Ok(req) = Request::builder()
        .uri(config.ws_url.as_str())
        .header("Host", host)
        .header("Connection", "Upgrade")
        .header("Upgrade", "websocket")
        .header("Sec-WebSocket-Version", "13")
        .header(
            "Sec-WebSocket-Key",
            tokio_tungstenite::tungstenite::handshake::client::generate_key(),
        )
        .header("Sec-WebSocket-Protocol", REALTIME_WS_SUBPROTOCOL)
        .body(())
    else {
        return SessionOutcome::Disconnected { established: false };
    };

    let connect_res = tokio::select! {
        res = connect_async_with_config(req, None, false) => res,
        _ = cancel_rx.changed() => return SessionOutcome::Disconnected { established: false },
    };
    let Ok((ws, _resp)) = connect_res else {
        if let Err(err) = connect_res {
            bevy::log::debug!(url = %config.ws_url, error = %err, "player realtime WebSocket connect failed");
        }
        return SessionOutcome::Disconnected { established: false };
    };
    inbox.set_status(PlayerRealtimeStatus::Connected(
        PlayerRealtimeTransport::WebSocket,
    ));

    let (mut sink, mut stream) = ws.split();
    let (hello, sub) = build_hello_and_sub(config, cursors);
    if sink
        .send(Message::Binary(Bytes::from(hello)))
        .await
        .is_err()
    {
        return SessionOutcome::Disconnected { established: true };
    }
    if let Some(sub_frame) = sub
        && sink
            .send(Message::Binary(Bytes::from(sub_frame)))
            .await
            .is_err()
    {
        return SessionOutcome::Disconnected { established: true };
    }

    let mut hb_interval = tokio::time::interval(HEARTBEAT_INTERVAL);
    hb_interval.tick().await;
    loop {
        tokio::select! {
            _ = cancel_rx.changed() => {
                if *cancel_rx.borrow() {
                    let _ = sink.send(Message::Close(None)).await;
                    break;
                }
            }
            _ = hb_interval.tick() => {
                if let Some(frame) = build_heartbeat_frame(cursors)
                    && sink.send(Message::Binary(Bytes::from(frame))).await.is_err()
                {
                    break;
                }
            }
            maybe_cmd = cmd_rx.recv() => {
                if let Some(cmd) = maybe_cmd
                    && let Some(frame) = encode_worker_command(cmd, config, cursors)
                    && sink.send(Message::Binary(Bytes::from(frame))).await.is_err()
                {
                    break;
                }
            }
            maybe_msg = stream.next() => {
                match maybe_msg {
                    Some(Ok(Message::Binary(bin))) => {
                        if let Ok((hdr, body)) = decode_dtrt_frame(&bin)
                            && dispatch_decoded_frame(
                                hdr.lane,
                                hdr.seq_low16,
                                hdr.flags,
                                &body,
                                config,
                                inbox,
                                cursors,
                            )
                        {
                            let _ = sink.send(Message::Close(None)).await;
                            return SessionOutcome::FatalStop;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Ok(_)) => {}
                    Some(Err(_)) => break,
                }
            }
        }
    }
    SessionOutcome::Disconnected { established: true }
}

fn spawn_hot_reload_if_needed(
    target_rev: &str,
    config: &PlayerRealtimeConfig,
    inbox: &PlayerRealtimeInbox,
    cursors: &CursorState,
) {
    if target_rev.is_empty() {
        return;
    }
    let current_rev = cursors.current_revision.lock().clone();
    if current_rev.as_deref() == Some(target_rev) {
        return;
    }
    let Some(server_url) = config.server_url.clone() else {
        return;
    };
    if cursors
        .reload_in_flight
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    let slug = config.slug.clone();
    let next_rev = target_rev.to_owned();
    let reload_inbox = inbox.clone();
    let reload_flag = Arc::clone(&cursors.reload_in_flight);
    let current_rev_arc = Arc::clone(&cursors.current_revision);
    tokio::spawn(async move {
        match fetch_remote_published_package_async(&server_url, &slug, None, None).await {
            Ok(fetched) => {
                let applied_rev = fetched
                    .package
                    .published_revision
                    .clone()
                    .unwrap_or(next_rev);
                *current_rev_arc.lock() = Some(applied_rev);
                reload_inbox.push_reliable(ReliableRealtimeEvent::HotReloadPackage(Box::new(
                    fetched.package,
                )));
            }
            Err(err) => {
                // Intentionally leave `current_revision` untouched so subsequent sync notices or
                // reconnect welcomes retry fetching the updated DTPJ once the server recovers.
                bevy::log::warn!(
                    slug = %slug,
                    error = %err,
                    "player realtime hot-reload DTPJ fetch failed"
                );
            }
        }
        reload_flag.store(false, Ordering::Release);
    });
}

/// Decodes and dispatches one DTRT frame. Returns `true` when the server reported a terminal
/// fatal error (auth failure, lockout, expired/missing publication) and the worker must stop.
fn dispatch_decoded_frame(
    lane: DtrtLane,
    seq_low16: u16,
    flags: u8,
    dtdf_bytes: &[u8],
    config: &PlayerRealtimeConfig,
    inbox: &PlayerRealtimeInbox,
    cursors: &mut CursorState,
) -> bool {
    if lane == DtrtLane::Telemetry3d
        && (flags & digitaltwin_protocol::realtime_wire::DTRT_FLAG_DROP_ELIGIBLE) != 0
    {
        if let Some(prev) = cursors.last_telemetry_low16
            && !is_seq_newer_u16(seq_low16, prev)
        {
            return false;
        }
        cursors.last_telemetry_low16 = Some(seq_low16);
    }

    let Ok(env) = verify_dtdf_envelope(dtdf_bytes) else {
        return false;
    };
    match env.kind() {
        df_wire::DataFeedKind::RealtimeWelcome => {
            if let Some(w) = env.realtime_welcome() {
                if let Some(rev) = w.server_revision().filter(|s| !s.is_empty()) {
                    let local_rev = cursors.current_revision.lock().clone();
                    if w.sync_mode() == 0
                        && config.server_url.is_some()
                        && local_rev.as_deref() != Some(rev)
                    {
                        spawn_hot_reload_if_needed(rev, config, inbox, cursors);
                    } else if local_rev.is_none() {
                        *cursors.current_revision.lock() = Some(rev.to_owned());
                    }
                }
                inbox.push_reliable(ReliableRealtimeEvent::Welcome {
                    revision: w.server_revision().map(str::to_owned),
                    sync_mode: w.sync_mode(),
                });
            }
        }
        df_wire::DataFeedKind::SymbolDictionaryFrame => {
            inbox.push_reliable(ReliableRealtimeEvent::SymbolDictionary(dtdf_bytes.to_vec()));
        }
        df_wire::DataFeedKind::TwinTelemetryFrame => {
            if let Some(t) = env.twin_telemetry() {
                cursors.last_telemetry_seq = cursors.last_telemetry_seq.max(t.sequence());
            }
            inbox.ingest_telemetry(dtdf_bytes);
        }
        df_wire::DataFeedKind::ColumnarTableFrame => {
            if let Some(tbl) = env.columnar_table() {
                let src = tbl.source_id();
                if !src.is_empty() {
                    let entry = cursors.last_table_seqs.entry_ref(src).or_insert(0);
                    *entry = (*entry).max(tbl.sequence());
                }
            }
            if let Ok(batch) = decode_columnar_table_frame(dtdf_bytes) {
                inbox.push_reliable(ReliableRealtimeEvent::ColumnarTable(batch));
            }
        }
        df_wire::DataFeedKind::PublicationSyncNotice => {
            if let Some(n) = env.publication_sync() {
                let notice = PublicationSyncEvent {
                    slug: n.slug().to_owned(),
                    new_revision: n.new_revision().to_owned(),
                    etag: n.etag().map(str::to_owned),
                    sync_mode: n.sync_mode(),
                    published_at_ms: n.published_at_ms(),
                };
                if notice.sync_mode == 0 {
                    spawn_hot_reload_if_needed(&notice.new_revision, config, inbox, cursors);
                }
                inbox.push_reliable(ReliableRealtimeEvent::PublicationSync(notice));
            }
        }
        df_wire::DataFeedKind::RemoteRoomFrame => {
            if let Some(room) = env.remote_room() {
                inbox.push_reliable(ReliableRealtimeEvent::RemoteRoom(RemoteRoomEvent {
                    room_id: room.room_id().to_owned(),
                    role: room.role().to_owned(),
                    timestamp_ms: room.timestamp_ms(),
                    payload_json: room.payload_json().to_owned(),
                }));
            }
        }
        df_wire::DataFeedKind::Error => {
            if let Some(msg) = env.error_message() {
                inbox.push_reliable(ReliableRealtimeEvent::Error(msg.to_owned()));
                if is_fatal_server_error(msg) {
                    return true;
                }
            }
        }
        _ => {}
    }
    false
}

/// Reusable per-system scratch buffers for [`drain_player_realtime_system`] to avoid
/// per-frame heap allocations on 60 Hz telemetry ticks.
#[derive(Default)]
pub struct RealtimeDrainScratch {
    reliable: Vec<ReliableRealtimeEvent>,
    poses: Vec<TwinPoseInput>,
    metrics: Vec<TwinMetricInput>,
    by_slot: HashMap<String, Vec<NodeLivePatch>>,
    state_switches: Vec<(u64, u32)>,
}

/// Bevy `Update` system draining coalesced realtime poses, state switches, telemetry metrics,
/// symbol dictionaries, 2D columnar tables, live hot-reload packages, and remote-room commands
/// into [`PlayerSessionState`] and [`ScriptInputStaging`].
pub fn drain_player_realtime_system(
    mut session: ResMut<PlayerSessionState>,
    mut staging: ResMut<ScriptInputStaging>,
    inbox: Option<Res<PlayerRealtimeInbox>>,
    worker: Option<Res<PlayerRealtimeWorker>>,
    mut scratch: Local<RealtimeDrainScratch>,
) {
    let Some(inbox) = inbox else {
        return;
    };
    let scratch = &mut *scratch;
    inbox.drain_into(
        &mut scratch.reliable,
        &mut scratch.poses,
        &mut scratch.metrics,
    );

    for ev in scratch.reliable.drain(..) {
        match ev {
            ReliableRealtimeEvent::SymbolDictionary(bytes) => {
                if let Err(err) = session.realtime_symbols.apply_dict_dtdf(&bytes) {
                    bevy::log::warn!("player realtime symbol dict rejected: {err}");
                }
            }
            ReliableRealtimeEvent::ColumnarTable(batch) => {
                if !batch.unchanged && batch.mode != df_wire::TablePatchMode::Clear {
                    push_columnar_batch_telemetry(&batch, &mut staging);
                }
                let updated_table = {
                    let key_ref = crate::runtime::StrPairRef(&batch.source_id, &batch.table_id);
                    apply_columnar_batch(session.realtime_tables.get(&key_ref), batch)
                };
                let session = &mut *session;
                let stored: &DecodedRealtimeTable = if let Some(existing) =
                    session.realtime_tables.get_mut(&crate::runtime::StrPairRef(
                        &updated_table.source_id,
                        &updated_table.table_id,
                    )) {
                    *existing = updated_table;
                    &*existing
                } else {
                    let key = (
                        updated_table.source_id.clone(),
                        updated_table.table_id.clone(),
                    );
                    &*session.realtime_tables.entry(key).or_insert(updated_table)
                };
                let _ = crate::runtime::apply_table_to_surface(
                    &stored.source_id,
                    &stored.table_id,
                    stored,
                    &session.package,
                    session.active_board_index,
                    &mut session.surface,
                );
            }
            ReliableRealtimeEvent::PublicationSync(notice) => {
                session.latest_publication_sync = Some(notice);
            }
            ReliableRealtimeEvent::HotReloadPackage(new_pkg) => {
                session.hot_reload_package(*new_pkg);
                if let Some(w) = worker.as_ref() {
                    w.update_subscribe_with_sources(
                        Some(session.active_board_id().to_owned()),
                        None,
                        Some(session.package.realtime_source_ids.clone()),
                    );
                }
            }
            ReliableRealtimeEvent::RemoteRoom(room_ev) => {
                apply_remote_room_command(&mut session, worker.as_deref(), &room_ev);
                session.record_remote_room_event(room_ev);
            }
            ReliableRealtimeEvent::Welcome {
                revision,
                sync_mode,
            } => {
                bevy::log::info!(?revision, sync_mode, "player realtime session connected");
            }
            ReliableRealtimeEvent::Error(msg) => {
                bevy::log::warn!("player realtime server error: {msg}");
            }
        }
    }

    if !scratch.poses.is_empty() {
        let session = &mut *session;
        let mask = NODE_PATCH_POSITION
            | NODE_PATCH_ROTATION_DEG
            | NODE_PATCH_SCALE
            | NODE_PATCH_VISIBLE
            | NODE_PATCH_OPACITY;
        for patches in scratch.by_slot.values_mut() {
            patches.clear();
        }
        if scratch.by_slot.len() > 64 {
            scratch.by_slot.clear();
        }
        scratch.state_switches.clear();

        for pose in scratch.poses.drain(..) {
            let Some((slot_id, node_id)) = session.realtime_symbols.nodes.get(&pose.node_hash)
            else {
                continue;
            };
            let masked = pose.patch_mask & mask;
            if masked != 0 {
                scratch
                    .by_slot
                    .entry_ref(slot_id.as_str())
                    .or_default()
                    .push(NodeLivePatch {
                        node_id: node_id.clone(),
                        flags: masked,
                        position: pose.position,
                        rotation_deg: pose.rotation_deg,
                        scale: pose.scale,
                        visible: (pose.patch_mask & NODE_PATCH_VISIBLE_VALUE) != 0,
                        opacity: pose.opacity,
                    });
            }
            if pose.state_hash_low32 != 0
                && session
                    .realtime_symbols
                    .states
                    .contains_key(&pose.state_hash_low32)
                && session.last_realtime_states.get(&pose.node_hash).copied()
                    != Some(pose.state_hash_low32)
            {
                scratch
                    .state_switches
                    .push((pose.node_hash, pose.state_hash_low32));
            }
        }
        for (slot_id, patches) in &scratch.by_slot {
            if patches.is_empty() {
                continue;
            }
            if let Err(err) = session.surface.patch_3d_nodes(slot_id, patches) {
                bevy::log::debug!(%slot_id, %err, "player realtime node patch skipped");
            }
        }
        for (node_hash, state_hash) in scratch.state_switches.drain(..) {
            let Some((slot_id, node_id)) = session.realtime_symbols.nodes.get(&node_hash) else {
                continue;
            };
            let Some(state_name) = session.realtime_symbols.states.get(&state_hash) else {
                continue;
            };
            match session
                .surface
                .switch_node_state(slot_id, node_id, state_name)
            {
                Ok(_) => {
                    session.last_realtime_states.insert(node_hash, state_hash);
                }
                Err(err) => {
                    bevy::log::debug!(%slot_id, %node_id, %state_name, %err, "player realtime state switch deferred");
                }
            }
        }
    }

    for m in scratch.metrics.drain(..) {
        let Some((_, node_id)) = session.realtime_symbols.nodes.get(&m.node_hash) else {
            continue;
        };
        let Some(metric_name) = session.realtime_symbols.metrics.get(&m.metric_hash) else {
            continue;
        };
        staging.push_telemetry(TelemetrySample {
            node_id: node_id.clone(),
            metric: metric_name.clone(),
            value: Some(m.value),
            text: None,
            timestamp_ms: m.timestamp_ms as f64,
        });
    }
}

fn push_columnar_batch_telemetry(batch: &ColumnarTableBatch, staging: &mut ScriptInputStaging) {
    if batch.rows.is_empty() || batch.columns.is_empty() {
        return;
    }
    let id_col_idx = ["node_id", "nodeId", "device_id", "deviceId", "id", "sensor"]
        .iter()
        .find_map(|name| {
            batch.columns.iter().position(|c| c == name).or_else(|| {
                batch
                    .columns
                    .iter()
                    .position(|c| c.eq_ignore_ascii_case(name))
            })
        });
    let ts_ms = batch.timestamp_ms as f64;
    // Cap per-batch Lua telemetry injection to latest 128 incoming rows to protect bounded staging
    // queues without re-pushing unchanged historical rows on incremental Append/Upsert batches.
    let start = batch.rows.len().saturating_sub(128);
    for row in &batch.rows[start..] {
        let node_id = id_col_idx
            .and_then(|i| row.get(i))
            .map(RealtimeCellValue::to_display_string)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| batch.table_id.clone());
        for (col_idx, cell) in row.iter().enumerate() {
            if Some(col_idx) == id_col_idx {
                continue;
            }
            if let Some(num) = cell.as_f64()
                && let Some(metric) = batch.columns.get(col_idx)
            {
                staging.push_telemetry(TelemetrySample {
                    node_id: node_id.clone(),
                    metric: metric.clone(),
                    value: Some(num),
                    text: None,
                    timestamp_ms: ts_ms,
                });
            }
        }
    }
}

fn apply_remote_room_command(
    session: &mut PlayerSessionState,
    worker: Option<&PlayerRealtimeWorker>,
    ev: &RemoteRoomEvent,
) {
    let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&ev.payload_json) else {
        return;
    };
    let Some(obj) = parsed.as_object() else {
        return;
    };
    let action = obj
        .get("action")
        .or_else(|| obj.get("type"))
        .or_else(|| obj.get("cmd"))
        .and_then(serde_json::Value::as_str)
        .unwrap_or("")
        .trim();
    match action {
        "switchBoard" | "selectBoard" => {
            if let Some(bid) = obj
                .get("boardId")
                .or_else(|| obj.get("board_id"))
                .and_then(serde_json::Value::as_str)
                && session.switch_to_board_id(bid)
                && let Some(w) = worker
            {
                w.update_subscribe(Some(session.active_board_id().to_owned()), None);
            }
        }
        "stepBoard" => {
            let delta = obj
                .get("delta")
                .and_then(serde_json::Value::as_i64)
                .unwrap_or_else(|| {
                    match obj
                        .get("direction")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("next")
                    {
                        "prev" | "previous" | "back" => -1,
                        _ => 1,
                    }
                });
            let switched = if delta < 0 {
                session.prev_board()
            } else {
                session.next_board()
            };
            if switched && let Some(w) = worker {
                w.update_subscribe(Some(session.active_board_id().to_owned()), None);
            }
        }
        "switchCamera" | "setCamera" => {
            if let Some(cam_id) = obj
                .get("cameraId")
                .or_else(|| obj.get("camera_id"))
                .and_then(serde_json::Value::as_str)
            {
                let _ = session.surface.set_active_camera(cam_id);
            }
        }
        "flyToPreset" => {
            if let Some(preset_id) = obj
                .get("presetId")
                .or_else(|| obj.get("preset_id"))
                .and_then(serde_json::Value::as_str)
            {
                let cam_id = obj
                    .get("cameraId")
                    .or_else(|| obj.get("camera_id"))
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("");
                let dur = obj
                    .get("durationSec")
                    .and_then(serde_json::Value::as_f64)
                    .map(|v| v as f32)
                    .filter(|v| v.is_finite() && *v >= 0.0);
                let _ = session.surface.fly_to_camera_preset(cam_id, preset_id, dur);
            }
        }
        "setParam" => {
            if let Some(key) = obj
                .get("key")
                .and_then(serde_json::Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let value = match obj.get("value") {
                    Some(serde_json::Value::String(s)) => s.clone(),
                    Some(serde_json::Value::Null) | None => String::new(),
                    Some(other) => other.to_string(),
                };
                session.runtime_params.insert(key.to_owned(), value);
                if let Some(w) = worker {
                    let pairs: Vec<(String, String)> = session
                        .runtime_params
                        .iter()
                        .map(|(k, v)| (k.clone(), v.clone()))
                        .collect();
                    w.update_subscribe(None, Some(pairs));
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use digitaltwin_protocol::{
        PublishedBoardEntry, PublishedProjectPackage, encode_canvas_document,
        encode_published_project,
        realtime_wire::{
            DTRT_FLAG_DROP_ELIGIBLE, SymbolEntryInput, encode_publication_sync_notice,
            encode_realtime_welcome, encode_symbol_dictionary_frame, encode_twin_telemetry_frame,
            intern_hash64, intern_node_hash64,
        },
    };
    use digitaltwin_scene::{
        ActiveRole, BoardLayerStack, BoardSettings, CameraPose, CanvasDocument, RenderMode,
        SceneView, TwinAutoSelectMode, TwinExtensionScript, TwinMarkerItem, TwinMarkerState,
        TwinNodeKind, TwinNodePayload, TwinSceneDocument, TwinSceneNode, ZoomMode,
    };
    use digitaltwin_scripting::ScriptRuntimeStats;
    use rcgen::{CertificateParams, KeyPair, PKCS_ECDSA_P256_SHA256, SanType};
    use tokio::net::TcpListener;
    use tokio_tungstenite::{
        accept_hdr_async,
        tungstenite::handshake::server::{Request as ServerReq, Response as ServerResp},
    };
    use web_transport_quinn::proto::ConnectResponse;

    use super::*;
    use crate::{build_headless_player_app_with_realtime, load_dtpj_bytes};

    fn make_realtime_test_package() -> crate::LoadedProjectPackage {
        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b_rt".to_owned(),
                name: "RT".to_owned(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(TwinSceneDocument {
                    nodes: vec![TwinSceneNode {
                        id: "arm_1".to_owned(),
                        name: "Arm".to_owned(),
                        kind: TwinNodeKind::Marker,
                        position: [0.0, 0.0, 0.0],
                        payload: Some(TwinNodePayload::Marker {
                            marker_key: "arm_1".to_owned(),
                            simultaneous_select: false,
                            click_to_deselect: true,
                            hide_unselected_on_select: false,
                            position_tween: false,
                            auto_select: TwinAutoSelectMode::None,
                            carousel_interval_sec: 5.0,
                            disable_lighting: false,
                            self_lit: true,
                            lod_distance: 200.0,
                            states: vec![
                                TwinMarkerState {
                                    state_id: "normal".to_owned(),
                                    label: "正常".to_owned(),
                                    body_kind: 0,
                                    body_url: None,
                                    text_color: "#00ff00".to_owned(),
                                    text_size: 14.0,
                                },
                                TwinMarkerState {
                                    state_id: "hot".to_owned(),
                                    label: "过热".to_owned(),
                                    body_kind: 0,
                                    body_url: None,
                                    text_color: "#ff0000".to_owned(),
                                    text_size: 16.0,
                                },
                            ],
                            items: vec![TwinMarkerItem {
                                key: "m1".to_owned(),
                                name: "arm_1".to_owned(),
                                position: [0.0, 1.0, 0.0],
                                lon_lat_alt: [0.0, 0.0, 0.0],
                                use_geo: false,
                                state_id: "normal".to_owned(),
                                popup_panel_uid: None,
                            }],
                        }),
                        ..TwinSceneNode::default()
                    }],
                    extensions: vec![TwinExtensionScript {
                        id: "rt_lua".to_owned(),
                        target_node_id: Some("arm_1".to_owned()),
                        name: "RT Lua".to_owned(),
                        enabled: true,
                        code: r#"-- @lang: lua54
function on_tick(snapshot, ctx)
  local t = snapshot.telemetry["arm_1"] and snapshot.telemetry["arm_1"]["temp"]
  if type(t) == "number" and t > 80.0 and not twin.state.hot then
    twin.state.hot = true
    twin.raise_alarm("RT_HOT", "t=" .. tostring(t), "critical", "arm_1")
  end
end
"#
                        .to_owned(),
                    }],
                    ..TwinSceneDocument::default()
                }),
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };
        let dtcd = encode_canvas_document(&doc, &[], &[], &[], &[]);
        let dtpj = encode_published_project(&PublishedProjectPackage {
            name: "Player RT".to_owned(),
            project_id: Some("p-rt".to_owned()),
            published_slug: Some("rt-demo".to_owned()),
            published_revision: Some("r1".to_owned()),
            draft_revision: None,
            exported_at_ms: 1_700_000_000_000,
            boards: vec![PublishedBoardEntry {
                id: "b_rt".to_owned(),
                name: "RT".to_owned(),
                canvas_snapshot: dtcd,
                textures: Vec::new(),
            }],
            assets: Vec::new(),
        });
        load_dtpj_bytes(&dtpj, None, None).expect("load test dtpj")
    }

    fn make_dict_and_telemetry() -> (Vec<u8>, Vec<u8>) {
        let node_hash = intern_node_hash64("", "arm_1");
        let metric_hash = intern_hash64("temp");
        let state_hash = intern_hash64("hot");
        let state_low32 = u32::try_from(state_hash & 0xffff_ffff).expect("low32");
        let dict = encode_symbol_dictionary_frame(
            1,
            &[
                SymbolEntryInput {
                    hash: node_hash,
                    slot_id: None,
                    symbol: "arm_1".to_owned(),
                    kind: df_wire::SymbolKind::Node,
                },
                SymbolEntryInput {
                    hash: metric_hash,
                    slot_id: None,
                    symbol: "temp".to_owned(),
                    kind: df_wire::SymbolKind::Metric,
                },
                SymbolEntryInput {
                    hash: state_hash,
                    slot_id: None,
                    symbol: "hot".to_owned(),
                    kind: df_wire::SymbolKind::State,
                },
            ],
        );
        let tel = encode_twin_telemetry_frame(
            "sim",
            1,
            1_700_000_001_000,
            1,
            &[TwinPoseInput {
                node_hash,
                patch_mask: NODE_PATCH_POSITION,
                state_hash_low32: state_low32,
                position: [7.5, 2.0, -4.0],
                rotation_deg: [0.0, 0.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                opacity: 1.0,
            }],
            &[TwinMetricInput {
                node_hash,
                metric_hash,
                timestamp_ms: 1_700_000_001_000,
                value: 92.5,
            }],
        );
        (dict, tel)
    }

    #[test]
    fn worker_connects_via_webtransport_applies_pose_state_and_feeds_mlua() {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("rt");

        let (wt_url, fp_hex, srv_task) = rt.block_on(async {
            let mut params = CertificateParams::default();
            params
                .subject_alt_names
                .push(SanType::IpAddress("127.0.0.1".parse().expect("ip")));
            let kp = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).expect("kp");
            let cert = params.self_signed(&kp).expect("cert");
            let cert_der = cert.der().clone();
            // Compute SHA-256 without adding sha2 dep via ring.
            let digest = ring_sha256(cert_der.as_ref());
            let fp_hex = hex::encode(digest);
            let key_der = rustls::pki_types::PrivateKeyDer::Pkcs8(
                rustls::pki_types::PrivatePkcs8KeyDer::from(kp.serialize_der()),
            );
            let mut server = web_transport_quinn::ServerBuilder::new()
                .with_addr("127.0.0.1:0".parse().expect("addr"))
                .with_certificate(vec![cert_der], key_der)
                .expect("bind wt");
            let addr = server.local_addr().expect("local addr");
            let url = format!("https://127.0.0.1:{}/dt/realtime", addr.port());
            let (dict, tel) = make_dict_and_telemetry();

            let task = tokio::spawn(async move {
                let req = server.accept().await.expect("accept");
                let mut resp = ConnectResponse::default();
                if req.protocols.iter().any(|p| p == REALTIME_WS_SUBPROTOCOL) {
                    resp = resp.with_protocol(REALTIME_WS_SUBPROTOCOL.to_owned());
                }
                let sess = req.respond(resp).await.expect("respond");
                let (mut send, mut recv) = sess.accept_bi().await.expect("accept bi");
                let mut buf = [0u8; 1024];
                let _ = recv.read(&mut buf).await;
                let welcome = encode_dtrt_frame(
                    DtrtLane::Control,
                    0,
                    0,
                    &encode_realtime_welcome("s-wt", Some("r1"), 1, 1000, Some("wt"), 1),
                    false,
                )
                .expect("welcome");
                let dict_frame =
                    encode_dtrt_frame(DtrtLane::Control, 1, 0, &dict, false).expect("dict");
                send.write_all(&welcome).await.expect("send welcome");
                send.write_all(&dict_frame).await.expect("send dict");
                tokio::time::sleep(Duration::from_millis(40)).await;
                let dg = encode_dtrt_frame(
                    DtrtLane::Telemetry3d,
                    1,
                    DTRT_FLAG_DROP_ELIGIBLE,
                    &tel,
                    false,
                )
                .expect("dg");
                sess.send_datagram(Bytes::from(dg)).expect("send dg");
                tokio::time::sleep(Duration::from_millis(1200)).await;
            });
            (url, fp_hex, task)
        });

        let mut app = build_headless_player_app_with_realtime(
            make_realtime_test_package(),
            10.0,
            PlayerRealtimeConfig {
                server_url: None,
                ws_url: String::new(),
                wt_url: Some(wt_url),
                wt_cert_sha256_hex: Some(fp_hex),
                slug: "rt-demo".to_owned(),
                revision: Some("r1".to_owned()),
                board_id: Some("b_rt".to_owned()),
                guest_password: None,
                remote_room_id: None,
                params: Vec::new(),
                source_ids: Vec::new(),
                wt_race_timeout: Duration::from_millis(500),
            },
        );

        let deadline = Instant::now() + Duration::from_secs(4);
        let mut saw_alarm = false;
        let mut saw_pos = false;
        let mut saw_state = false;
        while Instant::now() < deadline {
            app.update();
            let session = app.world().resource::<PlayerSessionState>();
            let stats = app.world().resource::<ScriptRuntimeStats>();
            if let Some(twin) = session.surface.active_twin_settings()
                && let Some(node) = twin.nodes.iter().find(|n| n.id == "arm_1")
            {
                saw_pos = (node.position[0] - 7.5).abs() < 1e-4;
                if let Some(TwinNodePayload::Marker { items, .. }) = node.payload.as_ref() {
                    saw_state = items.first().is_some_and(|i| i.state_id == "hot");
                }
            }
            saw_alarm =
                stats.ticks_completed >= 1 && session.alarms.iter().any(|a| a.code == "RT_HOT");
            if saw_pos && saw_state && saw_alarm {
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        assert!(
            matches!(
                app.world().resource::<PlayerRealtimeInbox>().status(),
                PlayerRealtimeStatus::Connected(PlayerRealtimeTransport::WebTransport)
            ),
            "expected WebTransport transport"
        );
        assert!(
            saw_pos,
            "expected TwinPoseSample position applied to surface"
        );
        assert!(
            saw_state,
            "expected state_hash_low32 switched marker state to hot"
        );
        assert!(
            saw_alarm,
            "expected TwinMetricSample forwarded to mlua and raised RT_HOT"
        );

        srv_task.abort();
        drop(app);
        drop(rt);
    }

    #[test]
    fn worker_falls_back_to_ws_when_wt_unreachable_and_records_sync_notice() {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("rt");

        let (ws_url, srv_task) = rt.block_on(async {
            let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
            let port = listener.local_addr().expect("addr").port();
            let ws_url = format!("ws://127.0.0.1:{port}/api/public/projects/rt-demo/realtime/ws");
            let (dict, tel) = make_dict_and_telemetry();

            let task = tokio::spawn(async move {
                let (stream, _) = listener.accept().await.expect("accept tcp");
                #[allow(clippy::result_large_err)]
                let mut ws = accept_hdr_async(stream, |_req: &ServerReq, mut resp: ServerResp| {
                    resp.headers_mut().insert(
                        "Sec-WebSocket-Protocol",
                        REALTIME_WS_SUBPROTOCOL.parse().expect("hdr"),
                    );
                    Ok(resp)
                })
                .await
                .expect("accept ws");
                let _ = ws.next().await; // hello
                let _ = ws.next().await; // subscribe
                for (seq, payload) in [
                    (
                        0_u16,
                        encode_realtime_welcome("s-ws", Some("r1"), 1, 1000, Some("ws"), 1),
                    ),
                    (1_u16, dict),
                    (
                        2_u16,
                        encode_publication_sync_notice("rt-demo", "r2", Some("\"e2\""), 1, 2000),
                    ),
                ] {
                    let f = encode_dtrt_frame(DtrtLane::Control, seq, 0, &payload, false)
                        .expect("frame");
                    ws.send(Message::Binary(Bytes::from(f)))
                        .await
                        .expect("send");
                }
                let t = encode_dtrt_frame(
                    DtrtLane::Telemetry3d,
                    1,
                    DTRT_FLAG_DROP_ELIGIBLE,
                    &tel,
                    false,
                )
                .expect("tel");
                ws.send(Message::Binary(Bytes::from(t)))
                    .await
                    .expect("send tel");
                tokio::time::sleep(Duration::from_millis(800)).await;
            });
            (ws_url, task)
        });

        let mut app = build_headless_player_app_with_realtime(
            make_realtime_test_package(),
            10.0,
            PlayerRealtimeConfig {
                server_url: None,
                ws_url,
                // Unreachable UDP endpoint triggers automatic fallback after 150ms.
                wt_url: Some("https://127.0.0.1:1/dt/realtime".to_owned()),
                wt_cert_sha256_hex: None,
                slug: "rt-demo".to_owned(),
                revision: Some("r1".to_owned()),
                board_id: Some("b_rt".to_owned()),
                guest_password: None,
                remote_room_id: None,
                params: Vec::new(),
                source_ids: Vec::new(),
                wt_race_timeout: Duration::from_millis(150),
            },
        );

        let deadline = Instant::now() + Duration::from_secs(4);
        let mut saw_sync = false;
        let mut saw_pos = false;
        while Instant::now() < deadline {
            app.update();
            let session = app.world().resource::<PlayerSessionState>();
            saw_sync = session
                .latest_publication_sync
                .as_ref()
                .is_some_and(|n| n.new_revision == "r2");
            if let Some(twin) = session.surface.active_twin_settings()
                && let Some(node) = twin.nodes.iter().find(|n| n.id == "arm_1")
            {
                saw_pos = (node.position[0] - 7.5).abs() < 1e-4;
            }
            if saw_sync && saw_pos {
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        assert!(
            matches!(
                app.world().resource::<PlayerRealtimeInbox>().status(),
                PlayerRealtimeStatus::Connected(PlayerRealtimeTransport::WebSocket)
            ),
            "expected WS fallback"
        );
        assert!(saw_sync, "expected PublicationSyncNotice r2");
        assert!(saw_pos, "expected pose applied over WS fallback");

        srv_task.abort();
        drop(app);
        drop(rt);
    }

    fn ring_sha256(data: &[u8]) -> [u8; 32] {
        // Pure-Rust minimal SHA-256 via quinn's rustls crypto provider isn't directly exposed;
        // use `rustls::crypto::ring::default_provider()`? Actually `ring` is already linked as a
        // transitive dep of `rustls`, or compute SHA-256 cleanly in 40 lines here.
        const K: [u32; 64] = [
            0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
            0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
            0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
            0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
            0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
            0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
            0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
            0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
            0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
            0xc67178f2,
        ];
        let mut h: [u32; 8] = [
            0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
            0x5be0cd19,
        ];
        let mut msg = data.to_vec();
        let bit_len = (data.len() as u64) * 8;
        msg.push(0x80);
        while (msg.len() % 64) != 56 {
            msg.push(0);
        }
        msg.extend_from_slice(&bit_len.to_be_bytes());
        for chunk in msg.as_chunks::<64>().0 {
            let mut w = [0_u32; 64];
            for (i, slot) in w.iter_mut().take(16).enumerate() {
                *slot = u32::from_be_bytes([
                    chunk[i * 4],
                    chunk[i * 4 + 1],
                    chunk[i * 4 + 2],
                    chunk[i * 4 + 3],
                ]);
            }
            for i in 16..64 {
                let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
                let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
                w[i] = w[i - 16]
                    .wrapping_add(s0)
                    .wrapping_add(w[i - 7])
                    .wrapping_add(s1);
            }
            let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
            for i in 0..64 {
                let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
                let ch = (e & f) ^ ((!e) & g);
                let temp1 = hh
                    .wrapping_add(s1)
                    .wrapping_add(ch)
                    .wrapping_add(K[i])
                    .wrapping_add(w[i]);
                let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
                let maj = (a & b) ^ (a & c) ^ (b & c);
                let temp2 = s0.wrapping_add(maj);
                hh = g;
                g = f;
                f = e;
                e = d.wrapping_add(temp1);
                d = c;
                c = b;
                b = a;
                a = temp1.wrapping_add(temp2);
            }
            h[0] = h[0].wrapping_add(a);
            h[1] = h[1].wrapping_add(b);
            h[2] = h[2].wrapping_add(c);
            h[3] = h[3].wrapping_add(d);
            h[4] = h[4].wrapping_add(e);
            h[5] = h[5].wrapping_add(f);
            h[6] = h[6].wrapping_add(g);
            h[7] = h[7].wrapping_add(hh);
        }
        let mut out = [0_u8; 32];
        for (i, word) in h.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
        }
        out
    }

    #[test]
    fn fetch_remote_published_package_extracts_discovery_headers_and_exchanges_guest_token() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        use crate::package::fetch_remote_published_package_async;

        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("rt");

        rt.block_on(async {
            let doc = CanvasDocument {
                mode: RenderMode::Preview,
                active_role: ActiveRole::Board,
                active_board: BoardLayerStack {
                    id: "board-a".to_owned(),
                    name: "Board A".to_owned(),
                    view: SceneView::Board,
                    camera: CameraPose::default(),
                    settings: BoardSettings::default(),
                    layers: Vec::new(),
                    twin_scene_doc: None,
                },
                foreboard: None,
                backboard: None,
                transition: None,
                selected_ids: Vec::new(),
                show_grid: false,
                show_rulers: false,
                zoom: ZoomMode::Fit,
                pan_offset: [0.0, 0.0],
            };
            let dtcd = encode_canvas_document(&doc, &[], &[], &[], &[]);
            let dtpj_bytes = encode_published_project(&PublishedProjectPackage {
                name: "Remote Demo".to_owned(),
                project_id: Some("p-rem".to_owned()),
                published_slug: Some("rem-slug".to_owned()),
                published_revision: Some("rev-1".to_owned()),
                draft_revision: None,
                exported_at_ms: 1_700_000_000_000,
                boards: vec![PublishedBoardEntry {
                    id: "board-a".to_owned(),
                    name: "Board A".to_owned(),
                    canvas_snapshot: dtcd,
                    textures: Vec::new(),
                }],
                assets: Vec::new(),
            });

            let fp = "cd".repeat(32);
            let fp_clone = fp.clone();
            let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
            let port = listener.local_addr().expect("addr").port();

            let srv = tokio::spawn(async move {
                for _ in 0..3 {
                    let Ok((mut stream, _)) = listener.accept().await else {
                        break;
                    };
                    let mut req_buf = vec![0u8; 4096];
                    let n = stream.read(&mut req_buf).await.unwrap_or(0);
                    let req_str = String::from_utf8_lossy(&req_buf[..n]);
                    if req_str.starts_with("GET /api/public/projects/rem-slug ") {
                        let headers = format!(
                            "HTTP/1.1 200 OK\r\n\
                             Content-Type: application/x-digitaltwin-flatbuffers\r\n\
                             Content-Length: {}\r\n\
                             ETag: \"hash-r1\"\r\n\
                             X-DT-Realtime-Ws: /api/public/projects/rem-slug/realtime/ws\r\n\
                             X-DT-Realtime-Wt: https://127.0.0.1:4433/dt/realtime\r\n\
                             X-DT-WT-Cert-Sha256: {fp_clone}\r\n\
                             Connection: close\r\n\r\n",
                            dtpj_bytes.len()
                        );
                        let _ = stream.write_all(headers.as_bytes()).await;
                        let _ = stream.write_all(&dtpj_bytes).await;
                    } else if req_str.starts_with("POST /api/public/projects/rem-slug/guest-auth ") {
                        if req_str.contains("secret-ok") {
                            let body = r#"{"ok":true,"token":"dtgt1.signed.token"}"#;
                            let resp = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                                body.len()
                            );
                            let _ = stream.write_all(resp.as_bytes()).await;
                        } else {
                            let body = r#"{"ok":false}"#;
                            let resp = format!(
                                "HTTP/1.1 401 Unauthorized\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                                body.len()
                            );
                            let _ = stream.write_all(resp.as_bytes()).await;
                        }
                    }
                }
            });

            let base = format!("http://127.0.0.1:{port}");
            let remote = fetch_remote_published_package_async(
                &base,
                "rem-slug",
                None,
                Some("secret-ok"),
            )
            .await
            .expect("remote fetch");
            assert_eq!(remote.package.project_name, "Remote Demo");
            assert_eq!(remote.package.published_revision.as_deref(), Some("rev-1"));
            assert_eq!(
                remote.discovery.ws_url.as_deref(),
                Some(format!("ws://127.0.0.1:{port}/api/public/projects/rem-slug/realtime/ws").as_str())
            );
            assert_eq!(
                remote.discovery.wt_url.as_deref(),
                Some("https://127.0.0.1:4433/dt/realtime")
            );
            assert_eq!(remote.discovery.wt_cert_sha256.as_deref(), Some(fp.as_str()));
            assert_eq!(remote.guest_token.as_deref(), Some("dtgt1.signed.token"));

            // Wrong password must fail closed with RemoteHttp error.
            let bad = fetch_remote_published_package_async(&base, "rem-slug", None, Some("wrong"))
                .await;
            assert!(bad.is_err());
            srv.abort();
        });
    }

    #[test]
    fn columnar_table_patches_and_drives_2d_widgets_and_mlua_telemetry() {
        use digitaltwin_charts::{Chart, ChartLayout, Style as ChartStyle};
        use digitaltwin_controls::{Control, ControlKind};
        use digitaltwin_kits::{KitKind, KitVisual};
        use digitaltwin_protocol::realtime_wire::{
            ColumnarColumnInput, ColumnarColumnValues, ColumnarTableInput,
            encode_columnar_table_frame, set_null_bit,
        };

        let make_batch = |mode: df_wire::TablePatchMode,
                          seq: u64,
                          pk: Option<&str>,
                          labels: &[&str],
                          values: &[f64],
                          null_idx: Option<usize>|
         -> ColumnarTableBatch {
            let mut utf8_bytes = Vec::new();
            let mut utf8_offsets = Vec::with_capacity(labels.len() + 1);
            utf8_offsets.push(0);
            for s in labels {
                utf8_bytes.extend_from_slice(s.as_bytes());
                utf8_offsets.push(u32::try_from(utf8_bytes.len()).expect("offset"));
            }
            let null_bitmap = null_idx.map(|idx| {
                let mut bm = vec![0u8; values.len().div_ceil(8)];
                set_null_bit(&mut bm, idx);
                bm
            });
            let cols = vec![
                ColumnarColumnInput {
                    name: "sensor".to_owned(),
                    null_bitmap: None,
                    values: ColumnarColumnValues::Utf8Packed {
                        bytes: utf8_bytes,
                        offsets: utf8_offsets,
                    },
                },
                ColumnarColumnInput {
                    name: "temp".to_owned(),
                    null_bitmap,
                    values: ColumnarColumnValues::Float64(values.to_vec()),
                },
            ];
            let raw = encode_columnar_table_frame(&ColumnarTableInput {
                source_id: "src_kpi",
                table_id: Some("kpi_tbl"),
                table_name: Some("sensors"),
                sequence: seq,
                timestamp_ms: 1_700_000_010_000,
                mode,
                primary_key_col: pk,
                row_count: u32::try_from(labels.len()).expect("len"),
                content_hash: seq,
                unchanged: false,
                columns: &cols,
            });
            decode_columnar_table_frame(&raw).expect("decode columnar")
        };

        // 1. Snapshot + null bit handling
        let snap = make_batch(
            df_wire::TablePatchMode::Snapshot,
            1,
            None,
            &["arm_1", "arm_2"],
            &[45.5, 99.0],
            Some(1),
        );
        let tbl = apply_columnar_batch(None, snap);
        assert_eq!(tbl.rows.len(), 2);
        assert_eq!(tbl.rows[0][1], RealtimeCellValue::Float(45.5));
        assert_eq!(tbl.rows[1][1], RealtimeCellValue::Null);

        // 2. UpsertByKey updates arm_1 and inserts arm_3
        let upsert = make_batch(
            df_wire::TablePatchMode::UpsertByKey,
            2,
            Some("sensor"),
            &["arm_1", "arm_3"],
            &[88.25, 61.0],
            None,
        );
        let tbl = apply_columnar_batch(Some(&tbl), upsert);
        assert_eq!(tbl.rows.len(), 3);
        assert_eq!(tbl.rows[0][1], RealtimeCellValue::Float(88.25));
        assert_eq!(tbl.rows[2][0], RealtimeCellValue::Text("arm_3".to_owned()));

        // 3. Append respects MAX_APPEND_ROWS = 1000 cap
        let big_labels: Vec<String> = (0..1050).map(|i| format!("s{i}")).collect();
        let big_refs: Vec<&str> = big_labels.iter().map(String::as_str).collect();
        let big_vals = vec![12.0; 1050];
        let append = make_batch(
            df_wire::TablePatchMode::Append,
            3,
            None,
            &big_refs,
            &big_vals,
            None,
        );
        let capped = apply_columnar_batch(Some(&tbl), append);
        assert_eq!(capped.rows.len(), MAX_APPEND_ROWS);
        assert_eq!(
            capped.rows.last().and_then(|r| r.first()),
            Some(&RealtimeCellValue::Text("s1049".to_owned()))
        );

        // 4. Clear empties rows while preserving schema
        let clear = make_batch(df_wire::TablePatchMode::Clear, 4, None, &[], &[], None);
        let cleared = apply_columnar_batch(Some(&capped), clear);
        assert!(cleared.rows.is_empty());
        assert_eq!(cleared.columns, vec!["sensor", "temp"]);

        // 5. End-to-end binding to 2D Chart, Control, KitVisual, and mlua Lua 5.4 script
        let mut pkg = make_realtime_test_package();
        pkg.board_bindings = vec![vec![
            crate::package::LayerDataBinding {
                layer_id: "chart_1".to_owned(),
                source_id: "src_kpi".to_owned(),
                table_id: Some("kpi_tbl".to_owned()),
                label_column: Some("sensor".to_owned()),
                value_columns: vec!["temp".to_owned()],
            },
            crate::package::LayerDataBinding {
                layer_id: "ctrl_1".to_owned(),
                source_id: "src_kpi".to_owned(),
                table_id: Some("kpi_tbl".to_owned()),
                label_column: None,
                value_columns: vec!["temp".to_owned()],
            },
            crate::package::LayerDataBinding {
                layer_id: "kit_1".to_owned(),
                source_id: "src_kpi".to_owned(),
                table_id: Some("kpi_tbl".to_owned()),
                label_column: None,
                value_columns: vec!["temp".to_owned()],
            },
        ]];
        let mut app = crate::build_headless_player_app(pkg, 10.0);
        let inbox = PlayerRealtimeInbox::default();
        app.insert_resource(inbox.clone());
        {
            let mut session = app.world_mut().resource_mut::<PlayerSessionState>();
            session.surface.charts.insert(
                "chart_1".to_owned(),
                Chart {
                    layout: ChartLayout::Columns,
                    rows: Vec::new(),
                    series: Vec::new(),
                    palette: Vec::new(),
                    style: ChartStyle::default(),
                    ticks: Vec::new(),
                },
            );
            session.surface.controls.insert(
                "ctrl_1".to_owned(),
                Control {
                    kind: ControlKind::default(),
                    label: "Temp".to_owned(),
                    value: String::new(),
                    unit: "C".to_owned(),
                    items: Vec::new(),
                    active: 0,
                    checked: false,
                    min: 0.0,
                    max: 200.0,
                    number: 0.0,
                    foreground: 0xffffffff,
                    background: 0,
                    accent: 0xffffffff,
                    design_width: 120.0,
                    design_height: 40.0,
                    year: 2026,
                    month: 1,
                    first_weekday: 0,
                    days_in_month: 31,
                    today: 1,
                    visible: true,
                    style: None,
                },
            );
            session.surface.kits.insert(
                "kit_1".to_owned(),
                KitVisual {
                    kind: KitKind::Table,
                    ..KitVisual::default()
                },
            );
        }

        let live_batch = make_batch(
            df_wire::TablePatchMode::Snapshot,
            10,
            None,
            &["arm_1"],
            &[91.5],
            None,
        );
        inbox.push_reliable(ReliableRealtimeEvent::ColumnarTable(live_batch));

        let deadline = Instant::now() + Duration::from_secs(4);
        let mut lua_alarmed = false;
        while Instant::now() < deadline {
            app.update();
            let session = app.world().resource::<PlayerSessionState>();
            let stats = app.world().resource::<ScriptRuntimeStats>();
            if stats.ticks_completed >= 1 && session.alarms.iter().any(|a| a.code == "RT_HOT") {
                lua_alarmed = true;
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }

        let session = app.world().resource::<PlayerSessionState>();
        let chart = session.surface.charts.get("chart_1").expect("chart");
        assert_eq!(chart.rows.len(), 1);
        assert_eq!(chart.rows[0].label, "arm_1");
        assert_eq!(chart.rows[0].values, vec![Some(91.5)]);
        let ctrl = session.surface.controls.get("ctrl_1").expect("ctrl");
        assert_eq!(ctrl.value, "91.5");
        assert!((ctrl.number - 91.5).abs() < 1e-6);
        let kit = session.surface.kits.get("kit_1").expect("kit");
        assert_eq!(kit.table_columns, vec!["sensor", "temp"]);
        assert_eq!(kit.table_rows.len(), 1);
        assert_eq!(kit.table_rows[0].cells, vec!["arm_1", "91.5"]);
        assert!(
            lua_alarmed,
            "expected 2D columnar row to feed mlua telemetry and trigger RT_HOT"
        );
    }

    #[test]
    fn publication_sync_hot_reloads_dtpj_and_remote_room_controls_session() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("rt");

        let make_two_board_dtpj = |rev: &str, project_name: &str| -> Vec<u8> {
            let make_board = |id: &str, name: &str| -> PublishedBoardEntry {
                let doc = CanvasDocument {
                    mode: RenderMode::Preview,
                    active_role: ActiveRole::Board,
                    active_board: BoardLayerStack {
                        id: id.to_owned(),
                        name: name.to_owned(),
                        view: SceneView::Board,
                        camera: CameraPose::default(),
                        settings: BoardSettings::default(),
                        layers: Vec::new(),
                        twin_scene_doc: None,
                    },
                    foreboard: None,
                    backboard: None,
                    transition: None,
                    selected_ids: Vec::new(),
                    show_grid: false,
                    show_rulers: false,
                    zoom: ZoomMode::Fit,
                    pan_offset: [0.0, 0.0],
                };
                PublishedBoardEntry {
                    id: id.to_owned(),
                    name: name.to_owned(),
                    canvas_snapshot: encode_canvas_document(&doc, &[], &[], &[], &[]),
                    textures: Vec::new(),
                }
            };
            encode_published_project(&PublishedProjectPackage {
                name: project_name.to_owned(),
                project_id: Some("p-hot".to_owned()),
                published_slug: Some("hot-slug".to_owned()),
                published_revision: Some(rev.to_owned()),
                draft_revision: None,
                exported_at_ms: 1_700_000_000_000,
                boards: vec![make_board("b1", "Board One"), make_board("b2", "Board Two")],
                assets: Vec::new(),
            })
        };

        let v1_bytes = make_two_board_dtpj("r1", "Factory V1");
        let v2_bytes = make_two_board_dtpj("r2", "Factory V2 Reloaded");
        let initial_pkg = load_dtpj_bytes(&v1_bytes, Some("b1"), None).expect("v1 pkg");

        let (http_base, ws_url, http_task, ws_task, saw_param_sub) = rt.block_on(async {
            // Mock HTTP endpoint serving v2 DTPJ for live hot-reload.
            let http_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind http");
            let http_port = http_listener.local_addr().expect("addr").port();
            let http_base = format!("http://127.0.0.1:{http_port}");
            let http_task = tokio::spawn(async move {
                if let Ok((mut s, _)) = http_listener.accept().await {
                    let mut buf = [0u8; 2048];
                    let _ = s.read(&mut buf).await;
                    let hdr = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/x-digitaltwin-flatbuffers\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        v2_bytes.len()
                    );
                    let _ = s.write_all(hdr.as_bytes()).await;
                    let _ = s.write_all(&v2_bytes).await;
                }
            });

            // Mock WS server sending Welcome, RemoteRoom switchBoard/setParam, and PublicationSyncNotice (sync_mode=0).
            let ws_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind ws");
            let ws_port = ws_listener.local_addr().expect("addr").port();
            let ws_url = format!("ws://127.0.0.1:{ws_port}/api/public/projects/hot-slug/realtime/ws");
            let saw_param_sub = Arc::new(AtomicBool::new(false));
            let saw_param_sub_srv = Arc::clone(&saw_param_sub);
            let ws_task = tokio::spawn(async move {
                let (stream, _) = ws_listener.accept().await.expect("accept ws tcp");
                #[allow(clippy::result_large_err)]
                let mut ws = accept_hdr_async(stream, |_req: &ServerReq, mut resp: ServerResp| {
                    resp.headers_mut().insert(
                        "Sec-WebSocket-Protocol",
                        REALTIME_WS_SUBPROTOCOL.parse().expect("hdr"),
                    );
                    Ok(resp)
                })
                .await
                .expect("accept ws");
                let _ = ws.next().await; // hello
                let _ = ws.next().await; // initial subscribe

                let welcome = encode_dtrt_frame(
                    DtrtLane::Control,
                    0,
                    0,
                    &encode_realtime_welcome("s-hot", Some("r1"), 0, 1000, Some("ws"), 1),
                    false,
                )
                .expect("welcome");
                ws.send(Message::Binary(Bytes::from(welcome)))
                    .await
                    .expect("send welcome");

                // Switch active board to b2 via RemoteRoomFrame, then setParam zone=west.
                let rr1 = encode_dtrt_frame(
                    DtrtLane::RemoteRoom,
                    1,
                    0,
                    &encode_remote_room_frame(
                        "hot-slug",
                        "controller",
                        1100,
                        r#"{"action":"switchBoard","boardId":"b2"}"#,
                    ),
                    false,
                )
                .expect("rr1");
                let rr2 = encode_dtrt_frame(
                    DtrtLane::RemoteRoom,
                    2,
                    0,
                    &encode_remote_room_frame(
                        "hot-slug",
                        "controller",
                        1200,
                        r#"{"action":"setParam","key":"zone","value":"west"}"#,
                    ),
                    false,
                )
                .expect("rr2");
                ws.send(Message::Binary(Bytes::from(rr1)))
                    .await
                    .expect("send rr1");
                ws.send(Message::Binary(Bytes::from(rr2)))
                    .await
                    .expect("send rr2");

                tokio::time::sleep(Duration::from_millis(120)).await;
                let sync = encode_dtrt_frame(
                    DtrtLane::Control,
                    3,
                    0,
                    &encode_publication_sync_notice("hot-slug", "r2", Some("\"e2\""), 0, 2000),
                    false,
                )
                .expect("sync");
                ws.send(Message::Binary(Bytes::from(sync)))
                    .await
                    .expect("send sync");

                let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
                while tokio::time::Instant::now() < deadline {
                    if let Ok(Some(Ok(Message::Binary(bin)))) =
                        tokio::time::timeout(Duration::from_millis(200), ws.next()).await
                        && let Ok((_, body)) = decode_dtrt_frame(&bin)
                        && let Ok(env) = verify_dtdf_envelope(&body)
                        && let Some(sub) = env.realtime_subscribe()
                        && let Some(params) = sub.params()
                        && params.iter().any(|p| p.key() == "zone" && p.value() == "west")
                    {
                        saw_param_sub_srv.store(true, Ordering::Release);
                    }
                }
            });

            (http_base, ws_url, http_task, ws_task, saw_param_sub)
        });

        let mut app = build_headless_player_app_with_realtime(
            initial_pkg,
            10.0,
            PlayerRealtimeConfig {
                server_url: Some(http_base),
                ws_url,
                wt_url: None,
                wt_cert_sha256_hex: None,
                slug: "hot-slug".to_owned(),
                revision: Some("r1".to_owned()),
                board_id: Some("b1".to_owned()),
                guest_password: None,
                remote_room_id: Some("hot-slug".to_owned()),
                params: Vec::new(),
                source_ids: Vec::new(),
                wt_race_timeout: Duration::from_millis(150),
            },
        );

        let deadline = Instant::now() + Duration::from_secs(4);
        let mut reloaded = false;
        while Instant::now() < deadline {
            app.update();
            let session = app.world().resource::<PlayerSessionState>();
            if session.hot_reload_count >= 1
                && session.package.project_name == "Factory V2 Reloaded"
                && session.active_board_id() == "b2"
                && session.runtime_params.get("zone").map(String::as_str) == Some("west")
                && saw_param_sub.load(Ordering::Acquire)
            {
                reloaded = true;
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }
        assert!(
            reloaded,
            "expected RemoteRoom switchBoard+setParam and live DTPJ hot-reload preserving b2"
        );

        http_task.abort();
        ws_task.abort();
        drop(app);
        drop(rt);
    }

    #[test]
    fn fetch_remote_published_package_supports_https_tls_chunked_ipv6_and_rejects_truncation() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio_rustls::TlsAcceptor;

        use crate::package::fetch_remote_published_package_with_roots_async;

        let _ = rustls::crypto::ring::default_provider().install_default();
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("rt");

        rt.block_on(async {
            let doc = CanvasDocument {
                mode: RenderMode::Preview,
                active_role: ActiveRole::Board,
                active_board: BoardLayerStack {
                    id: "b-tls".to_owned(),
                    name: "TLS Board".to_owned(),
                    view: SceneView::Board,
                    camera: CameraPose::default(),
                    settings: BoardSettings::default(),
                    layers: Vec::new(),
                    twin_scene_doc: None,
                },
                foreboard: None,
                backboard: None,
                transition: None,
                selected_ids: Vec::new(),
                show_grid: false,
                show_rulers: false,
                zoom: ZoomMode::Fit,
                pan_offset: [0.0, 0.0],
            };
            let dtcd = encode_canvas_document(&doc, &[], &[], &[], &[]);
            let dtpj_bytes = encode_published_project(&PublishedProjectPackage {
                name: "HTTPS Chunked Demo".to_owned(),
                project_id: Some("p-tls".to_owned()),
                published_slug: Some("tls-slug".to_owned()),
                published_revision: Some("rev-tls".to_owned()),
                draft_revision: None,
                exported_at_ms: 1_700_000_000_000,
                boards: vec![PublishedBoardEntry {
                    id: "b-tls".to_owned(),
                    name: "TLS Board".to_owned(),
                    canvas_snapshot: dtcd,
                    textures: Vec::new(),
                }],
                assets: Vec::new(),
            });

            // 1. Self-signed TLS cert for 127.0.0.1 and ::1
            let mut cert_params = CertificateParams::default();
            cert_params
                .subject_alt_names
                .push(SanType::IpAddress("127.0.0.1".parse().expect("ipv4")));
            cert_params
                .subject_alt_names
                .push(SanType::IpAddress("::1".parse().expect("ipv6")));
            let kp = KeyPair::generate_for(&PKCS_ECDSA_P256_SHA256).expect("kp");
            let cert = cert_params.self_signed(&kp).expect("cert");
            let cert_der = cert.der().to_vec();
            let server_tls = rustls::ServerConfig::builder()
                .with_no_client_auth()
                .with_single_cert(
                    vec![rustls::pki_types::CertificateDer::from(cert_der.clone())],
                    rustls::pki_types::PrivateKeyDer::Pkcs8(
                        rustls::pki_types::PrivatePkcs8KeyDer::from(kp.serialize_der()),
                    ),
                )
                .expect("tls cfg");
            let acceptor = TlsAcceptor::from(Arc::new(server_tls));

            let tls_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind tls");
            let tls_port = tls_listener.local_addr().expect("addr").port();
            let dtpj_tls = dtpj_bytes.clone();
            let tls_srv = tokio::spawn(async move {
                // Serve 2 requests: (a) chunked + conflicting Content-Length (RFC 9112 §6.3),
                // (b) truncated Content-Length, (c) unterminated chunked body.
                for idx in 0..3 {
                    let Ok((tcp, _)) = tls_listener.accept().await else {
                        break;
                    };
                    let Ok(mut tls) = acceptor.accept(tcp).await else {
                        continue;
                    };
                    let mut req_buf = [0u8; 2048];
                    let _ = tls.read(&mut req_buf).await;
                    match idx {
                        0 => {
                            // Split DTPJ across 2 chunks AND include bogus Content-Length: 5 to prove
                            // Transfer-Encoding: chunked takes precedence per RFC 9112 §6.3.
                            let mid = dtpj_tls.len() / 2;
                            let hdr = "HTTP/1.1 200 OK\r\n\
                                       Content-Type: application/x-digitaltwin-flatbuffers\r\n\
                                       Content-Length: 5\r\n\
                                       Transfer-Encoding: chunked\r\n\
                                       X-DT-Realtime-Ws: /api/public/projects/tls-slug/realtime/ws\r\n\
                                       Connection: close\r\n\r\n";
                            let _ = tls.write_all(hdr.as_bytes()).await;
                            let _ = tls.write_all(format!("{:x}\r\n", mid).as_bytes()).await;
                            let _ = tls.write_all(&dtpj_tls[..mid]).await;
                            let _ = tls.write_all(b"\r\n").await;
                            let _ = tls
                                .write_all(format!("{:x}\r\n", dtpj_tls.len() - mid).as_bytes())
                                .await;
                            let _ = tls.write_all(&dtpj_tls[mid..]).await;
                            let _ = tls.write_all(b"\r\n0\r\n\r\n").await;
                            let _ = tls.shutdown().await;
                        }
                        1 => {
                            // Truncated Content-Length: promises 4096 bytes, closes after 16 bytes.
                            let hdr = "HTTP/1.1 200 OK\r\nContent-Length: 4096\r\nConnection: close\r\n\r\n";
                            let _ = tls.write_all(hdr.as_bytes()).await;
                            let _ = tls.write_all(&dtpj_tls[..16.min(dtpj_tls.len())]).await;
                            let _ = tls.shutdown().await;
                        }
                        _ => {
                            // Unterminated chunked body: omits terminal `0\r\n\r\n`.
                            let hdr = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
                            let _ = tls.write_all(hdr.as_bytes()).await;
                            let _ = tls.write_all(b"5\r\nhello\r\n").await;
                            let _ = tls.shutdown().await;
                        }
                    }
                }
            });

            let https_base = format!("https://127.0.0.1:{tls_port}");
            let extra_roots = [cert_der];

            // (a) Real HTTPS TLS + chunked body + RFC 9112 §6.3 precedence succeeds.
            let fetched = fetch_remote_published_package_with_roots_async(
                &https_base,
                "tls-slug",
                None,
                None,
                &extra_roots,
            )
            .await
            .expect("https chunked fetch");
            assert_eq!(fetched.package.project_name, "HTTPS Chunked Demo");
            assert_eq!(
                fetched.discovery.ws_url.as_deref(),
                Some(format!("wss://127.0.0.1:{tls_port}/api/public/projects/tls-slug/realtime/ws").as_str())
            );

            // (b) Truncated Content-Length must fail closed.
            let trunc_err = fetch_remote_published_package_with_roots_async(
                &https_base,
                "tls-slug",
                None,
                None,
                &extra_roots,
            )
            .await
            .expect_err("truncated body must error");
            assert!(
                trunc_err.to_string().contains("truncated"),
                "expected truncated error, got: {trunc_err}"
            );

            // (c) Unterminated chunked response must fail closed.
            let unterm_err = fetch_remote_published_package_with_roots_async(
                &https_base,
                "tls-slug",
                None,
                None,
                &extra_roots,
            )
            .await
            .expect_err("unterminated chunked body must error");
            assert!(
                unterm_err.to_string().contains("unterminated"),
                "expected unterminated chunked error, got: {unterm_err}"
            );

            // (d) IPv6 bracketed `[::1]` URL connects cleanly and preserves bracketed Host header.
            if let Ok(v6_listener) = TcpListener::bind("[::1]:0").await {
                let v6_port = v6_listener.local_addr().expect("v6 addr").port();
                let dtpj_v6 = dtpj_bytes.clone();
                let saw_v6_host = Arc::new(AtomicBool::new(false));
                let saw_v6_host_c = Arc::clone(&saw_v6_host);
                let v6_srv = tokio::spawn(async move {
                    if let Ok((mut s, _)) = v6_listener.accept().await {
                        let mut buf = [0u8; 2048];
                        let n = s.read(&mut buf).await.unwrap_or(0);
                        let req_str = String::from_utf8_lossy(&buf[..n]);
                        if req_str.contains(&format!("Host: [::1]:{v6_port}")) {
                            saw_v6_host_c.store(true, Ordering::Release);
                        }
                        let hdr = format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            dtpj_v6.len()
                        );
                        let _ = s.write_all(hdr.as_bytes()).await;
                        let _ = s.write_all(&dtpj_v6).await;
                    }
                });
                let v6_base = format!("http://[::1]:{v6_port}");
                let v6_fetched =
                    fetch_remote_published_package_async(&v6_base, "tls-slug", None, None)
                        .await
                        .expect("ipv6 fetch");
                assert_eq!(v6_fetched.package.project_name, "HTTPS Chunked Demo");
                assert!(saw_v6_host.load(Ordering::Acquire), "expected bracketed IPv6 Host header");
                v6_srv.abort();
            }

            tls_srv.abort();
        });
    }

    #[test]
    fn hot_reload_retries_after_transient_failure_catches_up_on_welcome_updates_sources_and_stops_on_fatal_error()
     {
        use digitaltwin_protocol::realtime_wire::encode_realtime_error;
        use std::sync::atomic::AtomicUsize;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("rt");

        let make_dtpj = |rev: &str, name: &str| -> Vec<u8> {
            let doc = CanvasDocument {
                mode: RenderMode::Preview,
                active_role: ActiveRole::Board,
                active_board: BoardLayerStack {
                    id: "b1".to_owned(),
                    name: "B1".to_owned(),
                    view: SceneView::Board,
                    camera: CameraPose::default(),
                    settings: BoardSettings::default(),
                    layers: Vec::new(),
                    twin_scene_doc: None,
                },
                foreboard: None,
                backboard: None,
                transition: None,
                selected_ids: Vec::new(),
                show_grid: false,
                show_rulers: false,
                zoom: ZoomMode::Fit,
                pan_offset: [0.0, 0.0],
            };
            encode_published_project(&PublishedProjectPackage {
                name: name.to_owned(),
                project_id: Some("p-retry".to_owned()),
                published_slug: Some("retry-slug".to_owned()),
                published_revision: Some(rev.to_owned()),
                draft_revision: None,
                exported_at_ms: 1_700_000_000_000,
                boards: vec![PublishedBoardEntry {
                    id: "b1".to_owned(),
                    name: "B1".to_owned(),
                    canvas_snapshot: encode_canvas_document(&doc, &[], &[], &[], &[]),
                    textures: Vec::new(),
                }],
                assets: Vec::new(),
            })
        };

        let v1_bytes = make_dtpj("r1", "Retry V1");
        let v2_bytes = make_dtpj("r2", "Retry V2 Recovered");
        let initial_pkg = load_dtpj_bytes(&v1_bytes, Some("b1"), None).expect("v1");

        let http_hits = Arc::new(AtomicUsize::new(0));
        let ws_conns = Arc::new(AtomicUsize::new(0));
        let saw_new_source_sub = Arc::new(AtomicBool::new(false));

        let http_hits_c = Arc::clone(&http_hits);
        let ws_conns_c = Arc::clone(&ws_conns);
        let saw_src_c = Arc::clone(&saw_new_source_sub);

        let (http_base, ws_url, http_task, ws_task) = rt.block_on(async {
            let http_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind http");
            let http_port = http_listener.local_addr().expect("addr").port();
            let http_base = format!("http://127.0.0.1:{http_port}");
            let http_task = tokio::spawn(async move {
                while let Ok((mut s, _)) = http_listener.accept().await {
                    let mut buf = [0u8; 2048];
                    let _ = s.read(&mut buf).await;
                    let n = http_hits_c.fetch_add(1, Ordering::SeqCst);
                    if n == 0 {
                        // First hot-reload fetch fails transiently with 503.
                        let _ = s
                            .write_all(b"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                            .await;
                    } else {
                        let hdr = format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            v2_bytes.len()
                        );
                        let _ = s.write_all(hdr.as_bytes()).await;
                        let _ = s.write_all(&v2_bytes).await;
                    }
                }
            });

            let ws_listener = TcpListener::bind("127.0.0.1:0").await.expect("bind ws");
            let ws_port = ws_listener.local_addr().expect("addr").port();
            let ws_url = format!("ws://127.0.0.1:{ws_port}/api/public/projects/retry-slug/realtime/ws");
            let ws_task = tokio::spawn(async move {
                while let Ok((stream, _)) = ws_listener.accept().await {
                    let conn_idx = ws_conns_c.fetch_add(1, Ordering::SeqCst);
                    #[allow(clippy::result_large_err)]
                    let Ok(mut ws) = accept_hdr_async(stream, |_req: &ServerReq, mut resp: ServerResp| {
                        resp.headers_mut().insert(
                            "Sec-WebSocket-Protocol",
                            REALTIME_WS_SUBPROTOCOL.parse().expect("hdr"),
                        );
                        Ok(resp)
                    })
                    .await
                    else {
                        continue;
                    };
                    let _ = ws.next().await; // hello
                    let _ = ws.next().await; // initial sub

                    if conn_idx == 0 {
                        // Session 1: send Welcome(r1) then PublicationSyncNotice(r2) -> triggers 503 HTTP error,
                        // then drop socket so worker reconnects.
                        let w = encode_dtrt_frame(
                            DtrtLane::Control,
                            0,
                            0,
                            &encode_realtime_welcome("s1", Some("r1"), 0, 1000, Some("ws"), 1),
                            false,
                        )
                        .expect("w");
                        let sync = encode_dtrt_frame(
                            DtrtLane::Control,
                            1,
                            0,
                            &encode_publication_sync_notice("retry-slug", "r2", None, 0, 1100),
                            false,
                        )
                        .expect("sync");
                        let _ = ws.send(Message::Binary(Bytes::from(w))).await;
                        let _ = ws.send(Message::Binary(Bytes::from(sync))).await;
                        tokio::time::sleep(Duration::from_millis(120)).await;
                        let _ = ws.close(None).await;
                    } else if conn_idx == 1 {
                        // Session 2: ONLY send Welcome(r2, sync_mode=0) — no PublicationSyncNotice!
                        // Worker must detect local r1 != server r2 and retry the failed HTTP fetch.
                        let w = encode_dtrt_frame(
                            DtrtLane::Control,
                            0,
                            0,
                            &encode_realtime_welcome("s2", Some("r2"), 0, 2000, Some("ws"), 1),
                            false,
                        )
                        .expect("w");
                        let _ = ws.send(Message::Binary(Bytes::from(w))).await;

                        // Wait for updated RealtimeSubscribe carrying "src_v2_new", then send fatal error.
                        let deadline = tokio::time::Instant::now() + Duration::from_secs(3);
                        while tokio::time::Instant::now() < deadline {
                            if let Ok(Some(Ok(Message::Binary(bin)))) =
                                tokio::time::timeout(Duration::from_millis(150), ws.next()).await
                                && let Ok((_, body)) = decode_dtrt_frame(&bin)
                                && let Ok(env) = verify_dtdf_envelope(&body)
                                && let Some(sub) = env.realtime_subscribe()
                                && let Some(srcs) = sub.source_ids()
                                && srcs.iter().any(|s| s == "src_v2_new")
                            {
                                saw_src_c.store(true, Ordering::Release);
                                break;
                            }
                        }

                        // Send fatal auth error -> worker must stop cleanly without a 3rd reconnect.
                        let err_frame = encode_dtrt_frame(
                            DtrtLane::Control,
                            1,
                            0,
                            &encode_realtime_error("invalid guest password"),
                            false,
                        )
                        .expect("err");
                        let _ = ws.send(Message::Binary(Bytes::from(err_frame))).await;
                        tokio::time::sleep(Duration::from_millis(50)).await;
                        let _ = ws.close(None).await;
                    }
                }
            });

            (http_base, ws_url, http_task, ws_task)
        });

        let mut app = build_headless_player_app_with_realtime(
            initial_pkg,
            10.0,
            PlayerRealtimeConfig {
                server_url: Some(http_base),
                ws_url,
                wt_url: None,
                wt_cert_sha256_hex: None,
                slug: "retry-slug".to_owned(),
                revision: Some("r1".to_owned()),
                board_id: Some("b1".to_owned()),
                guest_password: None,
                remote_room_id: None,
                params: Vec::new(),
                source_ids: vec!["src_v1_old".to_owned()],
                wt_race_timeout: Duration::from_millis(150),
            },
        );

        let deadline = Instant::now() + Duration::from_secs(5);
        let mut reloaded_and_pushed_sources = false;
        let mut stopped_on_fatal = false;
        while Instant::now() < deadline {
            app.update();
            if !reloaded_and_pushed_sources {
                let session = app.world().resource::<PlayerSessionState>();
                if session.hot_reload_count >= 1
                    && session.package.project_name == "Retry V2 Recovered"
                {
                    app.world()
                        .resource::<PlayerRealtimeWorker>()
                        .update_subscribe_with_sources(
                            Some("b1".to_owned()),
                            None,
                            Some(vec!["src_v2_new".to_owned()]),
                        );
                    reloaded_and_pushed_sources = true;
                }
            }
            if reloaded_and_pushed_sources
                && saw_new_source_sub.load(Ordering::Acquire)
                && app.world().resource::<PlayerRealtimeInbox>().status()
                    == PlayerRealtimeStatus::Stopped
            {
                stopped_on_fatal = true;
                break;
            }
            thread::sleep(Duration::from_millis(25));
        }

        assert!(
            reloaded_and_pushed_sources,
            "expected hot-reload retry via Welcome(r2) after transient 503; http_hits={}",
            http_hits.load(Ordering::SeqCst)
        );
        assert!(
            saw_new_source_sub.load(Ordering::Acquire),
            "expected updated RealtimeSubscribe with src_v2_new"
        );
        assert!(
            stopped_on_fatal,
            "expected worker to stop on fatal error instead of reconnecting"
        );
        // Confirm worker did NOT reconnect after fatal error.
        thread::sleep(Duration::from_millis(400));
        assert_eq!(
            ws_conns.load(Ordering::SeqCst),
            2,
            "worker must not open a 3rd WS connection after fatal auth error"
        );

        http_task.abort();
        ws_task.abort();
        drop(app);
        drop(rt);
    }

    #[test]
    fn columnar_decoder_rejects_cell_oom_and_clear_resets_control_and_scalar_kit() {
        use digitaltwin_controls::{Control, ControlKind};
        use digitaltwin_kits::{KitKind, KitVisual};
        use digitaltwin_protocol::realtime_wire::{
            ColumnarColumnInput, ColumnarColumnValues, ColumnarTableInput,
            encode_columnar_table_frame,
        };

        // 1. 100_000 rows x 25 columns = 2_500_000 cells > MAX_COLUMNAR_CELLS (2_000_000) must fail closed.
        let cols: Vec<ColumnarColumnInput> = (0..25)
            .map(|i| ColumnarColumnInput {
                name: format!("c{i}"),
                null_bitmap: None,
                values: ColumnarColumnValues::Null,
            })
            .collect();
        let oom_raw = encode_columnar_table_frame(&ColumnarTableInput {
            source_id: "src_oom",
            table_id: Some("t_oom"),
            table_name: None,
            sequence: 1,
            timestamp_ms: 1_700_000_000_000,
            mode: df_wire::TablePatchMode::Snapshot,
            primary_key_col: None,
            row_count: 100_000,
            content_hash: 1,
            unchanged: false,
            columns: &cols,
        });
        let err = decode_columnar_table_frame(&oom_raw).expect_err("expected cell cap rejection");
        assert!(
            err.contains("cell count"),
            "expected cell count cap error, got: {err}"
        );

        // 2. TablePatchMode::Clear clears Control (value & number) and scalar KitVisual (value).
        let mut pkg = make_realtime_test_package();
        pkg.board_bindings = vec![vec![
            crate::package::LayerDataBinding {
                layer_id: "ctrl_clear".to_owned(),
                source_id: "src_c".to_owned(),
                table_id: Some("t_c".to_owned()),
                label_column: None,
                value_columns: vec!["temp".to_owned()],
            },
            crate::package::LayerDataBinding {
                layer_id: "kit_scalar_clear".to_owned(),
                source_id: "src_c".to_owned(),
                table_id: Some("t_c".to_owned()),
                label_column: None,
                value_columns: vec!["temp".to_owned()],
            },
        ]];
        let mut session = PlayerSessionState::new(pkg);
        session.surface.controls.insert(
            "ctrl_clear".to_owned(),
            Control {
                kind: ControlKind::default(),
                label: "T".to_owned(),
                value: "88.5".to_owned(),
                unit: "C".to_owned(),
                items: Vec::new(),
                active: 0,
                checked: false,
                min: 0.0,
                max: 200.0,
                number: 88.5,
                foreground: 0xffffffff,
                background: 0,
                accent: 0xffffffff,
                design_width: 100.0,
                design_height: 40.0,
                year: 2026,
                month: 1,
                first_weekday: 0,
                days_in_month: 31,
                today: 1,
                visible: true,
                style: None,
            },
        );
        session.surface.kits.insert(
            "kit_scalar_clear".to_owned(),
            KitVisual {
                kind: KitKind::Text,
                value: "88.5".to_owned(),
                ..KitVisual::default()
            },
        );
        session.realtime_tables.insert(
            ("src_c".to_owned(), "t_c".to_owned()),
            DecodedRealtimeTable {
                source_id: "src_c".to_owned(),
                table_id: "t_c".to_owned(),
                table_name: None,
                sequence: 2,
                timestamp_ms: 1_700_000_000_000,
                columns: vec!["temp".to_owned()],
                rows: Vec::new(),
            },
        );
        let updated = session.apply_realtime_table_to_surface("src_c", "t_c");
        assert_eq!(updated, 2);
        let ctrl = session.surface.controls.get("ctrl_clear").expect("ctrl");
        assert_eq!(ctrl.value, "");
        assert_eq!(ctrl.number, 0.0);
        let kit = session.surface.kits.get("kit_scalar_clear").expect("kit");
        assert_eq!(kit.value, "");
    }

    #[test]
    fn fx_hash_inbox_coalescing_and_symbol_table_handle_caps_tuples_and_empty_frames() {
        // 1. Empty / invalid frames leave inbox and symbol table cleanly empty.
        let inbox = PlayerRealtimeInbox::default();
        inbox.ingest_telemetry(b"");
        inbox.ingest_telemetry(b"not-a-dtdf-frame");
        let empty_tel = encode_twin_telemetry_frame("sim", 1, 1_000, 1, &[], &[]);
        inbox.ingest_telemetry(&empty_tel);
        let (rel, poses, metrics) = inbox.drain_all();
        assert!(rel.is_empty());
        assert!(poses.is_empty());
        assert!(metrics.is_empty());

        // 2. Symbol dictionary handles `u64` node/metric hashes, `u32` state hashes,
        //    overwrites, and skips `low32 == 0` state entries.
        let mut sym = PlayerSymbolTable::default();
        let node_a = intern_node_hash64("slotA", "pump_1");
        let node_b = intern_node_hash64("slotB", "pump_1");
        let metric_temp = intern_hash64("temp");
        let metric_rpm = intern_hash64("rpm");
        let state_run = intern_hash64("running");
        let dict_bytes = encode_symbol_dictionary_frame(
            1,
            &[
                SymbolEntryInput {
                    hash: node_a,
                    slot_id: Some("slotA".to_owned()),
                    symbol: "pump_1".to_owned(),
                    kind: df_wire::SymbolKind::Node,
                },
                SymbolEntryInput {
                    hash: node_b,
                    slot_id: Some("slotB".to_owned()),
                    symbol: "pump_1".to_owned(),
                    kind: df_wire::SymbolKind::Node,
                },
                SymbolEntryInput {
                    hash: metric_temp,
                    slot_id: None,
                    symbol: "temp".to_owned(),
                    kind: df_wire::SymbolKind::Metric,
                },
                SymbolEntryInput {
                    hash: metric_rpm,
                    slot_id: None,
                    symbol: "rpm".to_owned(),
                    kind: df_wire::SymbolKind::Metric,
                },
                SymbolEntryInput {
                    hash: state_run,
                    slot_id: None,
                    symbol: "running".to_owned(),
                    kind: df_wire::SymbolKind::State,
                },
                SymbolEntryInput {
                    hash: 0x1_0000_0000, // low32 == 0 must be ignored
                    slot_id: None,
                    symbol: "zero_low32".to_owned(),
                    kind: df_wire::SymbolKind::State,
                },
            ],
        );
        let applied = sym.apply_dict_dtdf(&dict_bytes).expect("apply dict");
        assert_eq!(applied, 5);
        assert_eq!(
            sym.nodes
                .get(&node_a)
                .map(|(s, n)| (s.as_str(), n.as_str())),
            Some(("slotA", "pump_1"))
        );
        assert_eq!(
            sym.nodes
                .get(&node_b)
                .map(|(s, n)| (s.as_str(), n.as_str())),
            Some(("slotB", "pump_1"))
        );
        assert_eq!(
            sym.metrics.get(&metric_temp).map(String::as_str),
            Some("temp")
        );
        assert_eq!(
            sym.metrics.get(&metric_rpm).map(String::as_str),
            Some("rpm")
        );
        let state_low32 = u32::try_from(state_run & 0xffff_ffff).expect("low32");
        assert_eq!(
            sym.states.get(&state_low32).map(String::as_str),
            Some("running")
        );
        assert!(!sym.states.contains_key(&0));

        // 3. Coalescing overwrites same `node_hash`, distinguishes `(node_hash, metric_hash)`
        //    tuples with shared `node_hash` or shared `metric_hash`, and enforces `MAX_COALESCED_NODES`
        //    while still permitting updates to already-present keys.
        let mut batch_poses = Vec::with_capacity(MAX_COALESCED_NODES + 2);
        for idx in 0..MAX_COALESCED_NODES {
            let h = intern_node_hash64("slotA", &format!("n_{idx}"));
            batch_poses.push(TwinPoseInput {
                node_hash: h,
                patch_mask: NODE_PATCH_POSITION,
                state_hash_low32: 0,
                position: [idx as f32, 0.0, 0.0],
                rotation_deg: [0.0, 0.0, 0.0],
                scale: [1.0, 1.0, 1.0],
                opacity: 1.0,
            });
        }
        let first_hash = batch_poses[0].node_hash;
        // Overwrite existing key at cap: must succeed.
        batch_poses.push(TwinPoseInput {
            node_hash: first_hash,
            patch_mask: NODE_PATCH_POSITION,
            state_hash_low32: state_low32,
            position: [999.0, 1.0, 2.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            opacity: 1.0,
        });
        // Brand-new key past cap: must be dropped.
        let overflow_hash = intern_node_hash64("slotA", "overflow_node");
        batch_poses.push(TwinPoseInput {
            node_hash: overflow_hash,
            patch_mask: NODE_PATCH_POSITION,
            state_hash_low32: 0,
            position: [123.0, 0.0, 0.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            opacity: 1.0,
        });

        let batch_metrics = vec![
            TwinMetricInput {
                node_hash: node_a,
                metric_hash: metric_temp,
                timestamp_ms: 10,
                value: 40.0,
            },
            TwinMetricInput {
                node_hash: node_a,
                metric_hash: metric_rpm,
                timestamp_ms: 11,
                value: 1200.0,
            },
            TwinMetricInput {
                node_hash: node_b,
                metric_hash: metric_temp,
                timestamp_ms: 12,
                value: 55.0,
            },
            TwinMetricInput {
                node_hash: node_a,
                metric_hash: metric_temp,
                timestamp_ms: 13,
                value: 42.5,
            },
        ];

        let tel = encode_twin_telemetry_frame("sim", 2, 2_000, 2, &batch_poses, &batch_metrics);
        inbox.ingest_telemetry(&tel);
        let (_, drained_poses, drained_metrics) = inbox.drain_all();
        assert_eq!(drained_poses.len(), MAX_COALESCED_NODES);
        assert!(
            drained_poses.iter().all(|p| p.node_hash != overflow_hash),
            "new key beyond MAX_COALESCED_NODES must be dropped"
        );
        let updated_first = drained_poses
            .iter()
            .find(|p| p.node_hash == first_hash)
            .expect("first_hash present");
        assert_eq!(updated_first.position, [999.0, 1.0, 2.0]);
        assert_eq!(updated_first.state_hash_low32, state_low32);

        assert_eq!(drained_metrics.len(), 3);
        let a_temp = drained_metrics
            .iter()
            .find(|m| m.node_hash == node_a && m.metric_hash == metric_temp)
            .expect("(node_a, temp)");
        assert!((a_temp.value - 42.5).abs() < 1e-9);
        assert!(
            drained_metrics
                .iter()
                .any(|m| m.node_hash == node_a && m.metric_hash == metric_rpm)
        );
        assert!(
            drained_metrics
                .iter()
                .any(|m| m.node_hash == node_b && m.metric_hash == metric_temp)
        );

        // 4. `MAX_COALESCED_METRICS` cap: filling to cap keeps all entries, overwriting an
        //    existing `(node_hash, metric_hash)` tuple at cap succeeds via `Entry::Occupied`,
        //    and inserting a brand-new tuple past cap is dropped without growing the map.
        let mut cap_metrics = Vec::with_capacity(MAX_COALESCED_METRICS + 2);
        for idx in 0..MAX_COALESCED_METRICS {
            let mh = intern_hash64(&format!("m_{idx}"));
            cap_metrics.push(TwinMetricInput {
                node_hash: node_a,
                metric_hash: mh,
                timestamp_ms: idx as u64,
                value: idx as f64,
            });
        }
        let first_metric_hash = cap_metrics[0].metric_hash;
        cap_metrics.push(TwinMetricInput {
            node_hash: node_a,
            metric_hash: first_metric_hash,
            timestamp_ms: 99_999,
            value: 777.25,
        });
        let overflow_metric_hash = intern_hash64("overflow_metric");
        cap_metrics.push(TwinMetricInput {
            node_hash: node_a,
            metric_hash: overflow_metric_hash,
            timestamp_ms: 100_000,
            value: 1234.5,
        });
        let cap_tel = encode_twin_telemetry_frame("sim", 3, 3_000, 3, &[], &cap_metrics);
        inbox.ingest_telemetry(&cap_tel);
        let (_, _, drained_cap_metrics) = inbox.drain_all();
        assert_eq!(drained_cap_metrics.len(), MAX_COALESCED_METRICS);
        assert!(
            drained_cap_metrics
                .iter()
                .all(|m| m.metric_hash != overflow_metric_hash),
            "new metric tuple beyond MAX_COALESCED_METRICS must be dropped"
        );
        let updated_metric0 = drained_cap_metrics
            .iter()
            .find(|m| m.node_hash == node_a && m.metric_hash == first_metric_hash)
            .expect("first metric present at cap");
        assert!((updated_metric0.value - 777.25).abs() < 1e-9);
        assert_eq!(updated_metric0.timestamp_ms, 99_999);

        // 5. Symbol dictionary overwrite updates existing hash entries cleanly.
        let overwrite_dict = encode_symbol_dictionary_frame(
            2,
            &[
                SymbolEntryInput {
                    hash: node_a,
                    slot_id: Some("slotA".to_owned()),
                    symbol: "pump_1_renamed".to_owned(),
                    kind: df_wire::SymbolKind::Node,
                },
                SymbolEntryInput {
                    hash: metric_temp,
                    slot_id: None,
                    symbol: "temp_c".to_owned(),
                    kind: df_wire::SymbolKind::Metric,
                },
                SymbolEntryInput {
                    hash: state_run,
                    slot_id: None,
                    symbol: "running_fast".to_owned(),
                    kind: df_wire::SymbolKind::State,
                },
            ],
        );
        assert_eq!(
            sym.apply_dict_dtdf(&overwrite_dict)
                .expect("overwrite dict"),
            3
        );
        assert_eq!(
            sym.nodes
                .get(&node_a)
                .map(|(s, n)| (s.as_str(), n.as_str())),
            Some(("slotA", "pump_1_renamed"))
        );
        assert_eq!(
            sym.metrics.get(&metric_temp).map(String::as_str),
            Some("temp_c")
        );
        assert_eq!(
            sym.states.get(&state_low32).map(String::as_str),
            Some("running_fast")
        );
    }

    #[test]
    fn drain_player_realtime_system_reuses_scratch_and_deduplicates_state_by_node_hash() {
        let pkg = make_realtime_test_package();
        let session = PlayerSessionState::new(pkg);
        let inbox = PlayerRealtimeInbox::default();

        let slot_id = "";
        let node_hash = intern_node_hash64(slot_id, "arm_1");
        let state_hot_hash = intern_hash64("hot");
        let state_hot_low32 = state_hot_hash as u32;
        let state_normal_hash = intern_hash64("normal");
        let state_normal_low32 = state_normal_hash as u32;

        let dict = encode_symbol_dictionary_frame(
            1,
            &[
                SymbolEntryInput {
                    hash: node_hash,
                    slot_id: Some(slot_id.to_owned()),
                    symbol: "arm_1".to_owned(),
                    kind: df_wire::SymbolKind::Node,
                },
                SymbolEntryInput {
                    hash: state_hot_hash,
                    slot_id: None,
                    symbol: "hot".to_owned(),
                    kind: df_wire::SymbolKind::State,
                },
                SymbolEntryInput {
                    hash: state_normal_hash,
                    slot_id: None,
                    symbol: "normal".to_owned(),
                    kind: df_wire::SymbolKind::State,
                },
            ],
        );
        inbox.push_reliable(ReliableRealtimeEvent::SymbolDictionary(dict));

        let mut app = App::new();
        app.insert_resource(session);
        app.insert_resource(ScriptInputStaging::default());
        app.insert_resource(inbox.clone());
        app.add_systems(Update, drain_player_realtime_system);

        // Tick 1: move arm_1 and switch state to "hot".
        let tel1 = encode_twin_telemetry_frame(
            "sim",
            1,
            1_000,
            1,
            &[TwinPoseInput {
                node_hash,
                patch_mask: NODE_PATCH_POSITION,
                state_hash_low32: state_hot_low32,
                position: [5.0, 2.0, -3.0],
                rotation_deg: [0.0; 3],
                scale: [1.0; 3],
                opacity: 1.0,
            }],
            &[],
        );
        inbox.ingest_telemetry(&tel1);
        app.update();

        {
            let sess = app.world().resource::<PlayerSessionState>();
            let node = &sess
                .surface
                .doc
                .active_board
                .twin_scene_doc
                .as_ref()
                .expect("twin doc")
                .nodes[0];
            assert_eq!(node.position, [5.0, 2.0, -3.0]);
            assert_eq!(
                sess.last_realtime_states.get(&node_hash).copied(),
                Some(state_hot_low32)
            );
        }

        // Tick 2: repeat same "hot" state with new position (must reuse scratch and skip redundant switch).
        let rev_after_tick1 = app
            .world()
            .resource::<PlayerSessionState>()
            .surface
            .scene_revision;
        let tel2 = encode_twin_telemetry_frame(
            "sim",
            2,
            1_016,
            1,
            &[TwinPoseInput {
                node_hash,
                patch_mask: NODE_PATCH_POSITION,
                state_hash_low32: state_hot_low32,
                position: [8.0, 2.0, -3.0],
                rotation_deg: [0.0; 3],
                scale: [1.0; 3],
                opacity: 1.0,
            }],
            &[],
        );
        inbox.ingest_telemetry(&tel2);
        app.update();

        {
            let sess = app.world().resource::<PlayerSessionState>();
            let node = &sess
                .surface
                .doc
                .active_board
                .twin_scene_doc
                .as_ref()
                .expect("twin doc")
                .nodes[0];
            assert_eq!(node.position, [8.0, 2.0, -3.0]);
            assert_eq!(
                sess.surface.scene_revision, rev_after_tick1,
                "unchanged state_hash_low32 must not trigger redundant state switch"
            );
        }

        // Tick 3: switch state to "normal" (must update last_realtime_states[node_hash]).
        let tel3 = encode_twin_telemetry_frame(
            "sim",
            3,
            1_033,
            1,
            &[TwinPoseInput {
                node_hash,
                patch_mask: 0,
                state_hash_low32: state_normal_low32,
                position: [0.0; 3],
                rotation_deg: [0.0; 3],
                scale: [1.0; 3],
                opacity: 1.0,
            }],
            &[],
        );
        inbox.ingest_telemetry(&tel3);
        app.update();

        let sess = app.world().resource::<PlayerSessionState>();
        assert_eq!(
            sess.last_realtime_states.get(&node_hash).copied(),
            Some(state_normal_low32)
        );
        assert!(sess.surface.scene_revision > rev_after_tick1);
    }
}
