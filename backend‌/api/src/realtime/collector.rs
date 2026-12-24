//! On-demand reference-counted upstream collector actors and `ParsedTable -> ColumnarTableFrame`
//! encoding with content-hash deduplication.

use std::{
    collections::HashMap,
    future::Future,
    pin::Pin,
    sync::{Arc, OnceLock},
    time::{Duration, Instant},
};

use axum::body::Bytes;
use digitaltwin_protocol::{
    data_feed_generated as df_wire,
    realtime_wire::{
        ColumnarColumnInput, ColumnarColumnValues, ColumnarTableInput, encode_columnar_table_frame,
        fnv1a_init, fnv1a_update, set_null_bit,
    },
};
use parking_lot::Mutex;
use serde_json::Value;
use tokio::sync::{Notify, broadcast, watch};

use crate::{data_proxy::ParsedTable, publications};

const DICT_MAX_CARDINALITY: usize = 64;
const DICT_MIN_ROWS: usize = 4;
const DEFAULT_IDLE_GRACE: Duration = Duration::from_secs(15);
const UPDATES_CHANNEL_CAPACITY: usize = 64;
const DEFAULT_COLLECTOR_MAX_CONCURRENCY: usize = 32;
const MAX_COLLECTOR_CONCURRENCY_CAP: usize = 512;

fn collector_fetch_semaphore() -> &'static Arc<tokio::sync::Semaphore> {
    static SEM: OnceLock<Arc<tokio::sync::Semaphore>> = OnceLock::new();
    SEM.get_or_init(|| {
        let permits = std::env::var("REALTIME_COLLECTOR_MAX_CONCURRENCY")
            .ok()
            .and_then(|v| v.trim().parse::<usize>().ok())
            .unwrap_or(DEFAULT_COLLECTOR_MAX_CONCURRENCY)
            .clamp(1, MAX_COLLECTOR_CONCURRENCY_CAP);
        Arc::new(tokio::sync::Semaphore::new(permits))
    })
}

/// Unique deduplication key for an upstream data collector actor.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct CollectorKey {
    pub(crate) project_id: String,
    pub(crate) revision: String,
    pub(crate) source_id: String,
    pub(crate) param_hash: u64,
}

/// Latest encoded columnar snapshot published by a collector actor.
#[derive(Debug, Clone)]
pub(crate) struct CollectorSnapshot {
    pub(crate) sequence: u64,
    pub(crate) dtdf_bytes: Bytes,
}

/// Boxed future returned by [`CollectorFetcher::fetch`].
pub(crate) type CollectorFetchFuture<'a> =
    Pin<Box<dyn Future<Output = Result<Vec<ParsedTable>, String>> + Send + 'a>>;

/// Upstream polling strategy executed by a deduplicated collector actor.
pub(crate) trait CollectorFetcher: Send + Sync + 'static {
    fn fetch(&self) -> CollectorFetchFuture<'_>;
}

/// Sink passed to long-lived push-based collectors (such as [`crate::realtime::collector_sources::UpstreamWsCollector`])
/// to encode and fan out upstream payloads to all subscribed published viewers.
pub(crate) struct CollectorEmitContext {
    source_id: String,
    table_id_by_name: HashMap<String, String>,
    sequence: u64,
    last_hashes: HashMap<String, u64>,
    latest_full_by_table: Arc<Mutex<HashMap<String, Arc<CollectorSnapshot>>>>,
    updates_tx: broadcast::Sender<Arc<CollectorSnapshot>>,
}

pub(crate) fn resolve_emitted_table_id<'a>(
    source_id: &'a str,
    table_name: &'a str,
    table_count: usize,
    idx: usize,
    table_id_by_name: &'a HashMap<String, String>,
) -> &'a str {
    if let Some(mapped) = table_id_by_name.get(table_name)
        && !mapped.trim().is_empty()
    {
        return mapped.as_str();
    }
    // Single-table SQL/API/WS sources whose vault `tables` has 1 UUID entry (e.g. "sql_result" -> uuid)
    if table_count == 1
        && idx == 0
        && table_id_by_name.len() == 1
        && matches!(table_name, "sql_result" | "table" | "data")
        && let Some(sole_id) = table_id_by_name.values().next()
        && !sole_id.trim().is_empty()
    {
        return sole_id.as_str();
    }
    // Never collapse an unmapped frame from a multi-table source onto `source_id`
    if table_count == 1 && idx == 0 && table_id_by_name.len() <= 1 {
        source_id
    } else {
        table_name
    }
}

impl CollectorEmitContext {
    pub(crate) fn source_id(&self) -> &str {
        &self.source_id
    }

    pub(crate) fn emit_tables(&mut self, tables: &[ParsedTable], mode: df_wire::TablePatchMode) {
        let now_ms = publications::now_millis();
        for (idx, table) in tables.iter().enumerate() {
            self.sequence = self.sequence.saturating_add(1);
            let table_name = table
                .table_name
                .as_deref()
                .or(table.active_sheet.as_deref())
                .unwrap_or("table");
            let table_id = resolve_emitted_table_id(
                self.source_id.as_str(),
                table_name,
                tables.len(),
                idx,
                &self.table_id_by_name,
            );
            let prev = if mode == df_wire::TablePatchMode::Snapshot {
                self.last_hashes.get(table_id).copied()
            } else {
                None
            };
            let (bytes, hash, unchanged) = encode_parsed_table_columnar(
                &self.source_id,
                Some(table_id),
                Some(table_name),
                self.sequence,
                now_ms,
                mode,
                table,
                prev,
            );
            if mode == df_wire::TablePatchMode::Snapshot {
                self.last_hashes.insert(table_id.to_owned(), hash);
            }
            let snap = Arc::new(CollectorSnapshot {
                sequence: self.sequence,
                dtdf_bytes: Bytes::from(bytes),
            });
            if !unchanged {
                self.latest_full_by_table
                    .lock()
                    .insert(table_id.to_owned(), Arc::clone(&snap));
            }
            let _ = self.updates_tx.send(snap);
        }
    }

    pub(crate) fn emit_raw_dtdf_columnar(&mut self, dtdf_bytes: Bytes) {
        let Ok(env) = digitaltwin_protocol::realtime_wire::verify_dtdf_envelope(&dtdf_bytes) else {
            return;
        };
        if env.kind() != df_wire::DataFeedKind::ColumnarTableFrame {
            return;
        }
        let Some(tbl) = env.columnar_table() else {
            return;
        };
        // Reject cross-source spoofing: upstream raw DTDF frames must belong to this source_id.
        if tbl.source_id() != self.source_id {
            tracing::warn!(
                expected_source = %self.source_id,
                received_source = %tbl.source_id(),
                "ignoring upstream raw DTDF ColumnarTableFrame with mismatched source_id"
            );
            return;
        }
        let table_id = tbl
            .table_id()
            .filter(|s| !s.is_empty())
            .unwrap_or(self.source_id.as_str())
            .to_owned();
        let unchanged = tbl.unchanged();
        self.sequence = self.sequence.saturating_add(1);
        let snap = Arc::new(CollectorSnapshot {
            sequence: self.sequence,
            dtdf_bytes,
        });
        if !unchanged {
            self.latest_full_by_table
                .lock()
                .insert(table_id, Arc::clone(&snap));
        }
        let _ = self.updates_tx.send(snap);
    }
}

/// Boxed future returned by [`CollectorStreamRunner::run`].
pub(crate) type CollectorStreamFuture<'a> = Pin<Box<dyn Future<Output = ()> + Send + 'a>>;

/// Long-lived upstream push/streaming collector strategy (e.g. server-side upstream WebSocket).
pub(crate) trait CollectorStreamRunner: Send + Sync + 'static {
    fn run(
        &self,
        ctx: CollectorEmitContext,
        cancel_rx: watch::Receiver<bool>,
    ) -> CollectorStreamFuture<'_>;
}

/// Execution mode for a deduplicated collector actor managed by [`CollectorManager`].
pub(crate) enum CollectorSource {
    Poll {
        interval: Duration,
        fetcher: Arc<dyn CollectorFetcher>,
        table_id_by_name: HashMap<String, String>,
        /// Optional per-table refresh interval overrides (`Duration::ZERO` = never auto-refresh
        /// after initial load; keyed by table id and/or table name, `DEF-DATA-18`).
        table_refresh_overrides: HashMap<String, Duration>,
    },
    Push {
        runner: Arc<dyn CollectorStreamRunner>,
        table_id_by_name: HashMap<String, String>,
    },
}

struct CollectorEntry {
    refcount: usize,
    latest_full_by_table: Arc<Mutex<HashMap<String, Arc<CollectorSnapshot>>>>,
    updates_tx: broadcast::Sender<Arc<CollectorSnapshot>>,
    force_refresh: Arc<Notify>,
    cancel_tx: watch::Sender<bool>,
    idle_gen: u64,
}

/// Reference-counted registry ensuring at most one active upstream collector per [`CollectorKey`].
pub(crate) struct CollectorManager {
    idle_grace: Duration,
    entries: Arc<Mutex<HashMap<CollectorKey, CollectorEntry>>>,
}

impl Default for CollectorManager {
    fn default() -> Self {
        Self::new(DEFAULT_IDLE_GRACE)
    }
}

impl CollectorManager {
    pub(crate) fn new(idle_grace: Duration) -> Self {
        Self {
            idle_grace,
            entries: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Acquires a subscription to `key`, spawning a new polling actor only when none is active.
    #[cfg(test)]
    pub(crate) fn subscribe(
        &self,
        key: CollectorKey,
        interval: Duration,
        fetcher: Arc<dyn CollectorFetcher>,
    ) -> CollectorSubscription {
        self.subscribe_source(
            key,
            CollectorSource::Poll {
                interval,
                fetcher,
                table_id_by_name: HashMap::new(),
                table_refresh_overrides: HashMap::new(),
            },
        )
    }

    /// Acquires a subscription to `key` for either a polling or streaming push [`CollectorSource`].
    pub(crate) fn subscribe_source(
        &self,
        key: CollectorKey,
        source: CollectorSource,
    ) -> CollectorSubscription {
        let mut guard = self.entries.lock();
        let (initial_snapshots, updates_rx, force_refresh) =
            if let Some(entry) = guard.get_mut(&key) {
                entry.refcount += 1;
                entry.idle_gen = entry.idle_gen.wrapping_add(1);
                // Subscribe BEFORE reading `latest_full_by_table` so no snapshot emitted between the
                // two operations can be missed (overlap is deduplicated by `max_init_seq`).
                let updates_rx = entry.updates_tx.subscribe();
                let initial = entry
                    .latest_full_by_table
                    .lock()
                    .values()
                    .cloned()
                    .collect();
                (initial, updates_rx, Arc::clone(&entry.force_refresh))
            } else {
                let latest_full_by_table = Arc::new(Mutex::new(HashMap::new()));
                let (updates_tx, updates_rx) = broadcast::channel(UPDATES_CHANNEL_CAPACITY);
                let (cancel_tx, cancel_rx) = watch::channel(false);
                let force_refresh = Arc::new(Notify::new());
                let entry = CollectorEntry {
                    refcount: 1,
                    latest_full_by_table: Arc::clone(&latest_full_by_table),
                    updates_tx: updates_tx.clone(),
                    force_refresh: Arc::clone(&force_refresh),
                    cancel_tx,
                    idle_gen: 1,
                };
                guard.insert(key.clone(), entry);
                match source {
                    CollectorSource::Poll {
                        interval,
                        fetcher,
                        table_id_by_name,
                        table_refresh_overrides,
                    } => {
                        let mut effective_interval = if interval.is_zero() {
                            Duration::ZERO
                        } else {
                            interval.max(Duration::from_millis(25))
                        };
                        for &ov in table_refresh_overrides.values() {
                            if !ov.is_zero() {
                                let clamped = ov.max(Duration::from_millis(25));
                                if effective_interval.is_zero() || clamped < effective_interval {
                                    effective_interval = clamped;
                                }
                            }
                        }
                        spawn_collector_actor(
                            key.source_id.clone(),
                            table_id_by_name,
                            table_refresh_overrides,
                            interval,
                            effective_interval,
                            fetcher,
                            latest_full_by_table,
                            updates_tx,
                            Arc::clone(&force_refresh),
                            cancel_rx,
                        );
                    }
                    CollectorSource::Push {
                        runner,
                        table_id_by_name,
                    } => {
                        let ctx = CollectorEmitContext {
                            source_id: key.source_id.clone(),
                            table_id_by_name,
                            sequence: 0,
                            last_hashes: HashMap::new(),
                            latest_full_by_table,
                            updates_tx,
                        };
                        tokio::spawn(async move {
                            runner.run(ctx, cancel_rx).await;
                        });
                    }
                }
                (Vec::new(), updates_rx, force_refresh)
            };
        drop(guard);

        CollectorSubscription {
            key,
            entries: Arc::clone(&self.entries),
            idle_grace: self.idle_grace,
            initial_snapshots,
            updates_rx,
            force_refresh,
        }
    }

    #[cfg(test)]
    pub(crate) fn active_count(&self) -> usize {
        self.entries.lock().len()
    }
}

/// RAII handle holding a single viewer's reference to a collector actor.
pub(crate) struct CollectorSubscription {
    key: CollectorKey,
    entries: Arc<Mutex<HashMap<CollectorKey, CollectorEntry>>>,
    idle_grace: Duration,
    /// Latest full (`unchanged: false`) snapshot per table captured atomically at subscribe time.
    pub(crate) initial_snapshots: Vec<Arc<CollectorSnapshot>>,
    /// Broadcast receiver delivering all subsequent table updates (including multi-table batches).
    pub(crate) updates_rx: broadcast::Receiver<Arc<CollectorSnapshot>>,
    force_refresh: Arc<Notify>,
}

impl CollectorSubscription {
    pub(crate) fn trigger_refresh(&self) {
        self.force_refresh.notify_one();
    }
}

impl Drop for CollectorSubscription {
    fn drop(&mut self) {
        let schedule_gen = {
            let mut guard = self.entries.lock();
            let Some(entry) = guard.get_mut(&self.key) else {
                return;
            };
            entry.refcount = entry.refcount.saturating_sub(1);
            if entry.refcount == 0 {
                entry.idle_gen = entry.idle_gen.wrapping_add(1);
                Some(entry.idle_gen)
            } else {
                None
            }
        };

        if let Some(expected_gen) = schedule_gen {
            let entries = Arc::clone(&self.entries);
            let key = self.key.clone();
            let grace = self.idle_grace;
            tokio::spawn(async move {
                tokio::time::sleep(grace).await;
                let mut guard = entries.lock();
                if let Some(entry) = guard.get(&key)
                    && entry.refcount == 0
                    && entry.idle_gen == expected_gen
                {
                    let _ = entry.cancel_tx.send(true);
                    guard.remove(&key);
                }
            });
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn spawn_collector_actor(
    source_id: String,
    table_id_by_name: HashMap<String, String>,
    table_refresh_overrides: HashMap<String, Duration>,
    source_interval: Duration,
    tick_interval: Duration,
    fetcher: Arc<dyn CollectorFetcher>,
    latest_full_by_table: Arc<Mutex<HashMap<String, Arc<CollectorSnapshot>>>>,
    updates_tx: broadcast::Sender<Arc<CollectorSnapshot>>,
    force_refresh: Arc<Notify>,
    mut cancel_rx: watch::Receiver<bool>,
) {
    tokio::spawn(async move {
        let mut sequence: u64 = 0;
        let mut last_hashes: HashMap<String, u64> = HashMap::new();
        let mut last_emitted_at: HashMap<String, Instant> = HashMap::new();
        let mut is_forced_or_initial = true;
        loop {
            let fetch_result = {
                let permit = tokio::select! {
                    p = Arc::clone(collector_fetch_semaphore()).acquire_owned() => p.ok(),
                    changed = cancel_rx.changed() => {
                        if changed.is_err() || *cancel_rx.borrow() {
                            break;
                        }
                        None
                    }
                };
                let Some(_permit) = permit else {
                    break;
                };
                fetcher.fetch().await
            };
            match fetch_result {
                Ok(tables) => {
                    let now_ms = publications::now_millis();
                    let now_inst = Instant::now();
                    for (idx, table) in tables.iter().enumerate() {
                        let table_name = table
                            .table_name
                            .as_deref()
                            .or(table.active_sheet.as_deref())
                            .unwrap_or("table");
                        let table_id = resolve_emitted_table_id(
                            source_id.as_str(),
                            table_name,
                            tables.len(),
                            idx,
                            &table_id_by_name,
                        );
                        if !is_forced_or_initial {
                            let tbl_interval = table_refresh_overrides
                                .get(table_id)
                                .or_else(|| table_refresh_overrides.get(table_name))
                                .copied()
                                .unwrap_or(source_interval);
                            if tbl_interval.is_zero() {
                                continue;
                            }
                            if let Some(prev_at) = last_emitted_at.get(table_id)
                                && now_inst.saturating_duration_since(*prev_at)
                                    + Duration::from_millis(5)
                                    < tbl_interval
                            {
                                continue;
                            }
                        }
                        sequence = sequence.saturating_add(1);
                        let prev = last_hashes.get(table_id).copied();
                        let (bytes, hash, unchanged) = encode_parsed_table_columnar(
                            &source_id,
                            Some(table_id),
                            Some(table_name),
                            sequence,
                            now_ms,
                            df_wire::TablePatchMode::Snapshot,
                            table,
                            prev,
                        );
                        last_hashes.insert(table_id.to_owned(), hash);
                        last_emitted_at.insert(table_id.to_owned(), now_inst);
                        let snap = Arc::new(CollectorSnapshot {
                            sequence,
                            dtdf_bytes: Bytes::from(bytes),
                        });
                        if !unchanged {
                            latest_full_by_table
                                .lock()
                                .insert(table_id.to_owned(), Arc::clone(&snap));
                        }
                        let _ = updates_tx.send(snap);
                    }
                }
                Err(err) => {
                    tracing::warn!(source_id = %source_id, error = %err, "collector fetch failed");
                }
            }
            is_forced_or_initial = false;

            if tick_interval.is_zero() {
                // Auto-refresh disabled (`refreshSec == 0` or `refreshPolicy.enabled == false`):
                // wait strictly for explicit manual/param refresh or actor cancellation.
                tokio::select! {
                    _ = force_refresh.notified() => {
                        is_forced_or_initial = true;
                    }
                    changed = cancel_rx.changed() => {
                        if changed.is_err() || *cancel_rx.borrow() {
                            break;
                        }
                    }
                }
            } else {
                tokio::select! {
                    _ = tokio::time::sleep(tick_interval) => {}
                    _ = force_refresh.notified() => {
                        is_forced_or_initial = true;
                    }
                    changed = cancel_rx.changed() => {
                        if changed.is_err() || *cancel_rx.borrow() {
                            break;
                        }
                    }
                }
            }
        }
    });
}

/// Computes a deterministic 64-bit hash for normalized subscription parameters.
pub(crate) fn hash_params(params: &[(String, String)]) -> u64 {
    let mut sorted: Vec<(&str, &str)> = params
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    sorted.sort_unstable();
    let mut h = fnv1a_init();
    for (k, v) in sorted {
        h = fnv1a_update(h, k.as_bytes());
        h = fnv1a_update(h, &[0xff]);
        h = fnv1a_update(h, v.as_bytes());
        h = fnv1a_update(h, &[0xfe]);
    }
    h
}

/// Encodes a [`ParsedTable`] into a compact `ColumnarTableFrame`, emitting an `unchanged: true`
/// header-only frame when `prev_content_hash` matches the computed hash.
#[allow(clippy::too_many_arguments)]
pub(crate) fn encode_parsed_table_columnar(
    source_id: &str,
    table_id: Option<&str>,
    table_name: Option<&str>,
    sequence: u64,
    timestamp_ms: u64,
    mode: df_wire::TablePatchMode,
    table: &ParsedTable,
    prev_content_hash: Option<u64>,
) -> (Vec<u8>, u64, bool) {
    let row_count = table.rows.len();
    let mut columns = Vec::with_capacity(table.columns.len());
    let mut content_hash = fnv1a_init();
    content_hash = fnv1a_update(content_hash, &(row_count as u64).to_le_bytes());

    for col_name in &table.columns {
        content_hash = fnv1a_update(content_hash, col_name.as_bytes());
        content_hash = fnv1a_update(content_hash, &[0]);
        let col_input = build_column_input(col_name, &table.rows, &mut content_hash);
        columns.push(col_input);
    }

    let unchanged = prev_content_hash == Some(content_hash);
    let encoded = if unchanged {
        encode_columnar_table_frame(&ColumnarTableInput {
            source_id,
            table_id,
            table_name,
            sequence,
            timestamp_ms,
            mode,
            primary_key_col: None,
            row_count: u32::try_from(row_count).unwrap_or(u32::MAX),
            content_hash,
            unchanged: true,
            columns: &[],
        })
    } else {
        encode_columnar_table_frame(&ColumnarTableInput {
            source_id,
            table_id,
            table_name,
            sequence,
            timestamp_ms,
            mode,
            primary_key_col: None,
            row_count: u32::try_from(row_count).unwrap_or(u32::MAX),
            content_hash,
            unchanged: false,
            columns: &columns,
        })
    };
    (encoded, content_hash, unchanged)
}

fn build_column_input(col_name: &str, rows: &[Value], hash: &mut u64) -> ColumnarColumnInput {
    let row_count = rows.len();
    let mut has_non_null = false;
    let mut has_null = false;
    let mut all_bool = true;
    let mut all_i64 = true;
    let mut all_num = true;
    let mut non_null_strings = 0usize;

    let mut null_bitmap = vec![0u8; row_count.div_ceil(8)];
    for (idx, row) in rows.iter().enumerate() {
        let cell = row
            .as_object()
            .and_then(|obj| obj.get(col_name))
            .unwrap_or(&Value::Null);
        match cell {
            Value::Null => {
                has_null = true;
                set_null_bit(&mut null_bitmap, idx);
                *hash = fnv1a_update(*hash, &[0]);
            }
            Value::Bool(b) => {
                has_non_null = true;
                all_i64 = false;
                all_num = false;
                *hash = fnv1a_update(*hash, &[1, u8::from(*b)]);
            }
            Value::Number(n) => {
                has_non_null = true;
                all_bool = false;
                if let Some(i) = n.as_i64() {
                    *hash = fnv1a_update(*hash, &[2]);
                    *hash = fnv1a_update(*hash, &i.to_le_bytes());
                } else {
                    all_i64 = false;
                    let f = n.as_f64().unwrap_or(0.0);
                    *hash = fnv1a_update(*hash, &[3]);
                    *hash = fnv1a_update(*hash, &f.to_bits().to_le_bytes());
                }
            }
            Value::String(s) => {
                has_non_null = true;
                all_bool = false;
                all_i64 = false;
                all_num = false;
                non_null_strings += 1;
                *hash = fnv1a_update(*hash, &[4]);
                *hash = fnv1a_update(*hash, s.as_bytes());
                *hash = fnv1a_update(*hash, &[0xff]);
            }
            other => {
                has_non_null = true;
                all_bool = false;
                all_i64 = false;
                all_num = false;
                non_null_strings += 1;
                let s = other.to_string();
                *hash = fnv1a_update(*hash, &[5]);
                *hash = fnv1a_update(*hash, s.as_bytes());
                *hash = fnv1a_update(*hash, &[0xff]);
            }
        }
    }

    let null_opt = has_null.then_some(null_bitmap);
    if !has_non_null {
        return ColumnarColumnInput {
            name: col_name.to_owned(),
            null_bitmap: None,
            values: ColumnarColumnValues::Null,
        };
    }
    if all_bool {
        let vals = rows
            .iter()
            .map(|r| {
                r.as_object()
                    .and_then(|o| o.get(col_name))
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
            })
            .collect();
        return ColumnarColumnInput {
            name: col_name.to_owned(),
            null_bitmap: null_opt,
            values: ColumnarColumnValues::Bool(vals),
        };
    }
    if all_i64 {
        let vals = rows
            .iter()
            .map(|r| {
                r.as_object()
                    .and_then(|o| o.get(col_name))
                    .and_then(Value::as_i64)
                    .unwrap_or(0)
            })
            .collect();
        return ColumnarColumnInput {
            name: col_name.to_owned(),
            null_bitmap: null_opt,
            values: ColumnarColumnValues::Int64(vals),
        };
    }
    if all_num {
        let vals = rows
            .iter()
            .map(|r| {
                r.as_object()
                    .and_then(|o| o.get(col_name))
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0)
            })
            .collect();
        return ColumnarColumnInput {
            name: col_name.to_owned(),
            null_bitmap: null_opt,
            values: ColumnarColumnValues::Float64(vals),
        };
    }

    // String fallback with automatic dictionary encoding for low-cardinality columns.
    let owned_strings: Vec<String> = rows
        .iter()
        .map(|r| match r.as_object().and_then(|o| o.get(col_name)) {
            None | Some(Value::Null) => String::new(),
            Some(Value::String(s)) => s.clone(),
            Some(other) => other.to_string(),
        })
        .collect();

    if non_null_strings >= DICT_MIN_ROWS {
        let mut dict: Vec<String> = Vec::new();
        let mut dict_idx_by_val: HashMap<&str, u32> = HashMap::new();
        let mut indices = Vec::with_capacity(row_count);
        let mut fits_dict = true;
        for (idx, row) in rows.iter().enumerate() {
            let is_null = matches!(
                row.as_object().and_then(|o| o.get(col_name)),
                None | Some(Value::Null)
            );
            if is_null {
                indices.push(0);
                continue;
            }
            let s = owned_strings[idx].as_str();
            if let Some(&existing) = dict_idx_by_val.get(s) {
                indices.push(existing);
            } else {
                if dict.len() >= DICT_MAX_CARDINALITY {
                    fits_dict = false;
                    break;
                }
                let next_idx = u32::try_from(dict.len()).unwrap_or(u32::MAX);
                dict_idx_by_val.insert(s, next_idx);
                dict.push(s.to_owned());
                indices.push(next_idx);
            }
        }
        if fits_dict && dict.len().saturating_mul(4) <= non_null_strings {
            return ColumnarColumnInput {
                name: col_name.to_owned(),
                null_bitmap: null_opt,
                values: ColumnarColumnValues::DictUtf8 {
                    dictionary: dict,
                    indices,
                },
            };
        }
    }

    let mut utf8_bytes = Vec::new();
    let mut utf8_offsets = Vec::with_capacity(row_count + 1);
    utf8_offsets.push(0u32);
    for s in &owned_strings {
        utf8_bytes.extend_from_slice(s.as_bytes());
        utf8_offsets.push(u32::try_from(utf8_bytes.len()).unwrap_or(u32::MAX));
    }
    ColumnarColumnInput {
        name: col_name.to_owned(),
        null_bitmap: null_opt,
        values: ColumnarColumnValues::Utf8Packed {
            bytes: utf8_bytes,
            offsets: utf8_offsets,
        },
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};

    use digitaltwin_protocol::realtime_wire::verify_dtdf_envelope;
    use serde_json::json;

    use super::*;

    struct CountingFetcher {
        calls: Arc<AtomicUsize>,
    }

    impl CollectorFetcher for CountingFetcher {
        fn fetch(&self) -> CollectorFetchFuture<'_> {
            let calls = Arc::clone(&self.calls);
            Box::pin(async move {
                let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
                Ok(vec![ParsedTable {
                    sheets: Some(vec!["metrics".to_owned()]),
                    active_sheet: Some("metrics".to_owned()),
                    table_name: Some("metrics".to_owned()),
                    columns: vec!["val".to_owned(), "state".to_owned()],
                    rows: vec![
                        json!({"val": n, "state": "OK"}),
                        json!({"val": n + 1, "state": "OK"}),
                        json!({"val": n + 2, "state": "OK"}),
                        json!({"val": n + 3, "state": "OK"}),
                    ],
                }])
            })
        }
    }

    #[tokio::test]
    async fn twenty_subscribers_share_one_collector_and_idle_shutdown_fires() {
        let mgr = CollectorManager::new(Duration::from_millis(60));
        let calls = Arc::new(AtomicUsize::new(0));
        let fetcher: Arc<dyn CollectorFetcher> = Arc::new(CountingFetcher {
            calls: Arc::clone(&calls),
        });
        let key = CollectorKey {
            project_id: "p1".to_owned(),
            revision: "r1".to_owned(),
            source_id: "s1".to_owned(),
            param_hash: 0,
        };

        let mut subs = Vec::with_capacity(20);
        for _ in 0..20 {
            subs.push(mgr.subscribe(key.clone(), Duration::from_secs(10), Arc::clone(&fetcher)));
        }
        assert_eq!(mgr.active_count(), 1);
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert_eq!(
            calls.load(Ordering::SeqCst),
            1,
            "20 viewers must trigger exactly 1 upstream fetch per cycle"
        );

        let snap = subs[0].updates_rx.recv().await.expect("snapshot ready");
        let env = verify_dtdf_envelope(&snap.dtdf_bytes).expect("valid columnar DTDF");
        let tbl = env.columnar_table().expect("columnar payload");
        assert_eq!(tbl.row_count(), 4);
        assert_eq!(
            tbl.columns().expect("cols").get(1).encoding(),
            df_wire::ColumnEncodingKind::DictUtf8
        );

        let late_sub = mgr.subscribe(key.clone(), Duration::from_secs(10), Arc::clone(&fetcher));
        assert_eq!(late_sub.initial_snapshots.len(), 1);
        let late_env = verify_dtdf_envelope(&late_sub.initial_snapshots[0].dtdf_bytes)
            .expect("late snapshot DTDF");
        let late_tbl = late_env.columnar_table().expect("late columnar");
        assert!(!late_tbl.unchanged());
        assert_eq!(late_tbl.row_count(), 4);
        drop(late_sub);

        drop(subs);
        tokio::time::sleep(Duration::from_millis(120)).await;
        assert_eq!(
            mgr.active_count(),
            0,
            "idle collector must terminate after grace period"
        );
    }

    #[test]
    fn unchanged_hash_emits_compact_heartbeat_table_frame() {
        let table = ParsedTable {
            sheets: None,
            active_sheet: None,
            table_name: Some("sensors".to_owned()),
            columns: vec!["temp".to_owned(), "ok".to_owned()],
            rows: vec![
                json!({"temp": 24.5, "ok": true}),
                json!({"temp": 25.0, "ok": false}),
            ],
        };
        let (raw1, hash1, unchanged1) = encode_parsed_table_columnar(
            "s1",
            Some("t1"),
            Some("sensors"),
            1,
            100,
            df_wire::TablePatchMode::Snapshot,
            &table,
            None,
        );
        assert!(!unchanged1);
        let (raw2, hash2, unchanged2) = encode_parsed_table_columnar(
            "s1",
            Some("t1"),
            Some("sensors"),
            2,
            200,
            df_wire::TablePatchMode::Snapshot,
            &table,
            Some(hash1),
        );
        assert_eq!(hash1, hash2);
        assert!(unchanged2);
        assert!(raw2.len() < raw1.len());
        let env = verify_dtdf_envelope(&raw2).expect("valid DTDF");
        assert!(env.columnar_table().expect("tbl").unchanged());
    }

    #[test]
    fn multi_table_id_resolution_maps_frontend_uuids_and_prevents_cross_table_collision() {
        let mut map = HashMap::new();
        map.insert("alpha_sales".to_owned(), "tbl_uuid_1".to_owned());
        map.insert("beta_metrics".to_owned(), "tbl_uuid_2".to_owned());
        assert_eq!(
            resolve_emitted_table_id("ds_mysql", "alpha_sales", 2, 0, &map),
            "tbl_uuid_1"
        );
        assert_eq!(
            resolve_emitted_table_id("ds_mysql", "beta_metrics", 2, 1, &map),
            "tbl_uuid_2"
        );
        // Single table with matching vault UUID preserves UUID; unknown table keeps existing fallback.
        assert_eq!(
            resolve_emitted_table_id("ds_mysql", "alpha_sales", 1, 0, &map),
            "tbl_uuid_1"
        );
        assert_eq!(
            resolve_emitted_table_id("ds_mysql", "unmapped_tbl", 2, 1, &map),
            "unmapped_tbl"
        );
        // Unmapped single-table frame on a multi-table source must keep table_name (never collapse to source_id).
        assert_eq!(
            resolve_emitted_table_id("ds_mysql", "gamma_extra", 1, 0, &map),
            "gamma_extra"
        );
        // Single-table SQL source maps "sql_result" to the sole frontend UUID.
        let mut sole = HashMap::new();
        sole.insert("传感器指标".to_owned(), "tbl_uuid_sole".to_owned());
        assert_eq!(
            resolve_emitted_table_id("ds_ch", "sql_result", 1, 0, &sole),
            "tbl_uuid_sole"
        );
        assert_eq!(
            resolve_emitted_table_id("ds_mysql", "unmapped_single", 1, 0, &HashMap::new()),
            "ds_mysql"
        );
    }

    #[tokio::test]
    async fn zero_interval_fetches_once_and_only_refreshes_on_explicit_trigger() {
        let calls = Arc::new(AtomicUsize::new(0));
        let fetcher = Arc::new(CountingFetcher {
            calls: Arc::clone(&calls),
        });
        let mgr = CollectorManager::new(Duration::from_millis(50));
        let key = CollectorKey {
            project_id: "proj_zero".to_owned(),
            revision: "rev_1".to_owned(),
            source_id: "src_manual".to_owned(),
            param_hash: 0,
        };
        let mut sub = mgr.subscribe(key, Duration::ZERO, fetcher);
        let first = tokio::time::timeout(Duration::from_secs(1), sub.updates_rx.recv())
            .await
            .expect("initial snapshot arrives")
            .expect("broadcast ok");
        assert_eq!(first.sequence, 1);

        tokio::time::sleep(Duration::from_millis(120)).await;
        assert_eq!(
            calls.load(Ordering::SeqCst),
            1,
            "Duration::ZERO must not auto-poll after initial fetch"
        );

        sub.trigger_refresh();
        let second = tokio::time::timeout(Duration::from_secs(1), sub.updates_rx.recv())
            .await
            .expect("manual refresh snapshot arrives")
            .expect("broadcast ok");
        assert_eq!(second.sequence, 2);
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }
}
