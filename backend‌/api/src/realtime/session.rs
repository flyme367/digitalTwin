//! Protocol-agnostic realtime subscriber session state machine shared by `tokio-tungstenite`
//! Binary WebSocket and `web-transport-quinn` HTTP/3 WebTransport connections.

use std::{
    collections::{HashMap, VecDeque},
    sync::{
        Arc,
        atomic::{AtomicU16, Ordering},
    },
    time::Duration,
};

use ahash::AHashMap;
use axum::body::Bytes;
use digitaltwin_protocol::{
    data_feed_generated as df_wire,
    realtime_wire::{
        ColumnarColumnInput, ColumnarColumnValues, ColumnarTableInput, DTRT_FLAG_DROP_ELIGIBLE,
        DtrtLane, FrameSeq16, StreamSeq, TwinMetricInput, TwinPoseInput, decode_dtrt_frame,
        decode_dtrt_stream_prefix, encode_columnar_table_frame, encode_control_action_ack,
        encode_dtrt_frame, encode_realtime_error, encode_realtime_heartbeat,
        encode_realtime_welcome, encode_twin_telemetry_frame, split_twin_telemetry_for_mtu,
        verify_dtdf_envelope,
    },
};
use futures_util::{SinkExt, StreamExt};
use parking_lot::Mutex;
use tokio::sync::{Notify, Semaphore, broadcast, mpsc};
use tokio_tungstenite::{WebSocketStream, tungstenite::Message};
use uuid::Uuid;

use web_transport_quinn::SessionError;

use crate::{
    AppState, data_webhook, publications,
    realtime::{
        bus::BusEvent,
        collector::{CollectorKey, CollectorSubscription, hash_params},
        collector_sources::VaultWebhookResolution,
    },
};

const CONTROL_QUEUE_CAPACITY: usize = 64;
const TABLE_QUEUE_CAPACITY: usize = 128;
const HELLO_TIMEOUT: Duration = Duration::from_secs(10);
const WT_ERROR_FLUSH_TIMEOUT: Duration = Duration::from_millis(250);
const MAX_COALESCED_SOURCES: usize = MAX_SUBSCRIBED_SOURCES;
const MAX_COALESCED_NODES: usize = 4096;
const MAX_COALESCED_METRICS: usize = 8192;
const MAX_STREAM_BUFFER_BYTES: usize = 32 * 1024 * 1024;
const MAX_SUBSCRIBED_SOURCES: usize = 128;
const MAX_STREAM_REPLAY_ENTRIES: usize = 100;
const HELLO_AUTH_FAIL_LIMIT_PER_MIN: u32 = 20;
const HELLO_AUTH_SLUG_FAIL_LIMIT_PER_MIN: u32 = 60;
const MAX_CONCURRENT_WRITEBACKS_PER_SESSION: usize = 4;

fn new_seq_counters() -> Arc<[AtomicU16; 5]> {
    Arc::new([
        AtomicU16::new(2),
        AtomicU16::new(0),
        AtomicU16::new(0),
        AtomicU16::new(0),
        AtomicU16::new(0),
    ])
}

fn next_lane_seq(counters: &[AtomicU16; 5], lane: DtrtLane) -> u16 {
    counters[usize::from(lane.as_u8())].fetch_add(1, Ordering::Relaxed)
}

#[derive(Clone)]
struct ReliableTx {
    control: mpsc::Sender<Bytes>,
    table: mpsc::Sender<Bytes>,
}

impl ReliableTx {
    fn channel_pair() -> (Self, ReliableRx) {
        let (control_tx, control_rx) = mpsc::channel(CONTROL_QUEUE_CAPACITY);
        let (table_tx, table_rx) = mpsc::channel(TABLE_QUEUE_CAPACITY);
        (
            Self {
                control: control_tx,
                table: table_tx,
            },
            ReliableRx {
                control: control_rx,
                table: table_rx,
                control_closed: false,
                table_closed: false,
            },
        )
    }
}

enum OutboundItem {
    Frame(Bytes),
    Telemetry,
}

struct ReliableRx {
    control: mpsc::Receiver<Bytes>,
    table: mpsc::Receiver<Bytes>,
    control_closed: bool,
    table_closed: bool,
}

impl ReliableRx {
    async fn next_outbound(&mut self, telemetry: &CoalescingTelemetrySlot) -> Option<OutboundItem> {
        loop {
            if self.control_closed && self.table_closed {
                return None;
            }
            tokio::select! {
                biased;
                maybe_control = self.control.recv(), if !self.control_closed => {
                    match maybe_control {
                        Some(frame) => return Some(OutboundItem::Frame(frame)),
                        None => self.control_closed = true,
                    }
                }
                maybe_table = self.table.recv(), if !self.table_closed => {
                    match maybe_table {
                        Some(frame) => return Some(OutboundItem::Frame(frame)),
                        None => self.table_closed = true,
                    }
                }
                () = telemetry.notified() => {
                    return Some(OutboundItem::Telemetry);
                }
            }
        }
    }
}

struct CoalescedEntry<T> {
    seq: u64,
    dict_gen: u64,
    value: T,
}

#[derive(Default)]
struct SourceTelemetryBucket {
    latest_seq: u64,
    timestamp_ms: u64,
    dict_generation: u64,
    poses: AHashMap<u64, CoalescedEntry<TwinPoseInput>>,
    metrics: AHashMap<(u64, u64), CoalescedEntry<TwinMetricInput>>,
    dirty: bool,
}

#[derive(Default)]
struct CoalescingTelemetryInner {
    sources: HashMap<String, SourceTelemetryBucket>,
    /// FIFO queue of dirty `source_id`s (each present at most once) for fair draining.
    dirty_order: VecDeque<String>,
    total_poses: usize,
    total_metrics: usize,
}

/// Bounded per-`source_id` latest-value coalescing slot for high-frequency 3D telemetry.
///
/// Under slow-client backpressure, intermediate updates for the same `(source_id, node_hash)` or
/// `(source_id, node_hash, metric_hash)` are overwritten in place so channels never overwrite one
/// another's `source_id`, memory stays strictly bounded, and drained frames stay fresh and fair.
pub(crate) struct CoalescingTelemetrySlot {
    inner: Mutex<CoalescingTelemetryInner>,
    notify: Notify,
}

impl Default for CoalescingTelemetrySlot {
    fn default() -> Self {
        Self::new()
    }
}

impl CoalescingTelemetrySlot {
    pub(crate) fn new() -> Self {
        Self {
            inner: Mutex::new(CoalescingTelemetryInner::default()),
            notify: Notify::new(),
        }
    }

    /// Merges a verified `TwinTelemetryFrame` DTDF payload into the bucket for its `source_id`.
    pub(crate) fn push_dtdf(&self, fallback_seq: u64, dtdf_bytes: &[u8]) {
        let Ok(env) = verify_dtdf_envelope(dtdf_bytes) else {
            return;
        };
        if env.kind() != df_wire::DataFeedKind::TwinTelemetryFrame {
            return;
        }
        let Some(frame) = env.twin_telemetry() else {
            return;
        };
        let has_poses = frame.poses().is_some_and(|p| !p.is_empty());
        let has_metrics = frame.metrics().is_some_and(|m| !m.is_empty());
        if !has_poses && !has_metrics {
            return;
        }

        let source_id = frame.source_id();
        let seq = frame.sequence().max(fallback_seq);
        let dict_gen = frame.dict_generation();
        let mutated = {
            let mut guard = self.inner.lock();
            let inner = &mut *guard;
            let (is_new, bucket) = if let Some(bucket) = inner.sources.get_mut(source_id) {
                (false, bucket)
            } else {
                if inner.sources.len() >= MAX_COALESCED_SOURCES {
                    return;
                }
                (true, inner.sources.entry(source_id.to_owned()).or_default())
            };
            // Reject stale dictionary generations while a newer bucket is waiting to drain.
            if bucket.dirty && dict_gen < bucket.dict_generation {
                return;
            }
            let mut bucket_mutated = false;

            if let Some(poses) = frame.poses() {
                for pose in poses.iter() {
                    let node_hash = pose.node_hash();
                    let next_pose = TwinPoseInput {
                        node_hash,
                        patch_mask: pose.patch_mask(),
                        state_hash_low32: pose.state_hash_low32(),
                        position: [pose.pos_x(), pose.pos_y(), pose.pos_z()],
                        rotation_deg: [pose.rot_x(), pose.rot_y(), pose.rot_z()],
                        scale: [pose.scale_x(), pose.scale_y(), pose.scale_z()],
                        opacity: pose.opacity(),
                    };
                    if let Some(existing) = bucket.poses.get_mut(&node_hash) {
                        if dict_gen > existing.dict_gen
                            || (dict_gen == existing.dict_gen && seq >= existing.seq)
                        {
                            existing.seq = seq;
                            existing.dict_gen = dict_gen;
                            existing.value = next_pose;
                            bucket_mutated = true;
                        }
                    } else if inner.total_poses < MAX_COALESCED_NODES {
                        bucket.poses.insert(
                            node_hash,
                            CoalescedEntry {
                                seq,
                                dict_gen,
                                value: next_pose,
                            },
                        );
                        inner.total_poses += 1;
                        bucket_mutated = true;
                    }
                }
            }
            if let Some(metrics) = frame.metrics() {
                for metric in metrics.iter() {
                    let key = (metric.node_hash(), metric.metric_hash());
                    let next_metric = TwinMetricInput {
                        node_hash: metric.node_hash(),
                        metric_hash: metric.metric_hash(),
                        timestamp_ms: metric.timestamp_ms(),
                        value: metric.value(),
                    };
                    if let Some(existing) = bucket.metrics.get_mut(&key) {
                        if dict_gen > existing.dict_gen
                            || (dict_gen == existing.dict_gen
                                && (seq > existing.seq
                                    || (seq == existing.seq
                                        && next_metric.timestamp_ms
                                            >= existing.value.timestamp_ms)))
                        {
                            existing.seq = seq;
                            existing.dict_gen = dict_gen;
                            existing.value = next_metric;
                            bucket_mutated = true;
                        }
                    } else if inner.total_metrics < MAX_COALESCED_METRICS {
                        bucket.metrics.insert(
                            key,
                            CoalescedEntry {
                                seq,
                                dict_gen,
                                value: next_metric,
                            },
                        );
                        inner.total_metrics += 1;
                        bucket_mutated = true;
                    }
                }
            }

            if bucket_mutated {
                if !bucket.dirty
                    || dict_gen > bucket.dict_generation
                    || (dict_gen == bucket.dict_generation && seq >= bucket.latest_seq)
                {
                    bucket.latest_seq = seq;
                    bucket.timestamp_ms = frame.timestamp_ms();
                    bucket.dict_generation = dict_gen;
                }
                if !bucket.dirty {
                    bucket.dirty = true;
                    inner.dirty_order.push_back(source_id.to_owned());
                }
            } else if is_new && !bucket.dirty {
                inner.sources.remove(source_id);
            }
            bucket_mutated
        };
        if mutated {
            self.notify.notify_one();
        }
    }

    /// Drains the next dirty `source_id` bucket into a `DTRT [Telemetry3d, DROP_ELIGIBLE]` frame.
    pub(crate) fn take_framed(&self, seq_low16_override: Option<u16>) -> Option<(u64, Bytes)> {
        let (source_id, seq, ts_ms, dict_gen, poses, metrics, has_more) = {
            let mut guard = self.inner.lock();
            loop {
                let source_id = guard.dirty_order.pop_front()?;
                let Some(bucket) = guard.sources.remove(&source_id) else {
                    continue;
                };
                guard.total_poses = guard.total_poses.saturating_sub(bucket.poses.len());
                guard.total_metrics = guard.total_metrics.saturating_sub(bucket.metrics.len());
                if bucket.poses.is_empty() && bucket.metrics.is_empty() {
                    continue;
                }
                let poses: Vec<TwinPoseInput> =
                    bucket.poses.into_values().map(|e| e.value).collect();
                let metrics: Vec<TwinMetricInput> =
                    bucket.metrics.into_values().map(|e| e.value).collect();
                let has_more = !guard.dirty_order.is_empty();
                break (
                    source_id,
                    bucket.latest_seq,
                    bucket.timestamp_ms,
                    bucket.dict_generation,
                    poses,
                    metrics,
                    has_more,
                );
            }
        };
        if has_more {
            self.notify.notify_one();
        }
        let dtdf = encode_twin_telemetry_frame(&source_id, seq, ts_ms, dict_gen, &poses, &metrics);
        let seq_low16 =
            seq_low16_override.unwrap_or_else(|| u16::try_from(seq & 0xffff).unwrap_or(0));
        let framed = encode_dtrt_frame(
            DtrtLane::Telemetry3d,
            seq_low16,
            DTRT_FLAG_DROP_ELIGIBLE,
            &dtdf,
            false,
        )
        .ok()?;
        Some((seq, Bytes::from(framed)))
    }

    pub(crate) async fn notified(&self) {
        self.notify.notified().await;
    }

    #[cfg(test)]
    pub(crate) fn pending_counts(&self) -> (usize, usize) {
        let guard = self.inner.lock();
        (guard.total_poses, guard.total_metrics)
    }

    #[cfg(test)]
    pub(crate) fn pending_source_count(&self) -> usize {
        self.inner.lock().sources.len()
    }
}

struct SessionCore {
    state: AppState,
    slug: String,
    project_id: String,
    revision: String,
    reliable_tx: ReliableTx,
    telemetry_slot: Arc<CoalescingTelemetrySlot>,
    wt_session: Option<web_transport_quinn::Session>,
    pub_forwarder: Option<tokio::task::JoinHandle<()>>,
    webhook_forwarders: HashMap<String, tokio::task::JoinHandle<()>>,
    collector_subs: HashMap<String, CollectorSubscription>,
    collector_forwarders: HashMap<String, tokio::task::JoinHandle<()>>,
    collector_param_hashes: HashMap<String, u64>,
    last_table_seqs: HashMap<String, u64>,
    room_id: Option<String>,
    room_forwarder: Option<tokio::task::JoinHandle<()>>,
    seq_counters: Arc<[AtomicU16; 5]>,
    writeback_semaphore: Arc<Semaphore>,
}

impl SessionCore {
    fn send_control(&self, lane: DtrtLane, dtdf_bytes: &[u8], allow_lz4: bool) {
        let seq = next_lane_seq(&self.seq_counters, lane);
        if let Ok(framed) = encode_dtrt_frame(lane, seq, 0, dtdf_bytes, allow_lz4)
            && let Err(err) = self.reliable_tx.control.try_send(Bytes::from(framed))
        {
            tracing::warn!(lane = ?lane, error = %err, "control queue full or closed; dropping frame");
        }
    }

    fn start_publication_forwarder(&mut self) {
        let mut rx = self.state.realtime.bus().subscribe_publication(&self.slug);
        let control_tx = self.reliable_tx.control.clone();
        let seq_counters = Arc::clone(&self.seq_counters);
        self.pub_forwarder = Some(tokio::spawn(async move {
            loop {
                match rx.recv().await {
                    Ok(ev) => {
                        let seq = next_lane_seq(&seq_counters, ev.lane);
                        if let Ok(framed) =
                            encode_dtrt_frame(ev.lane, seq, 0, &ev.dtdf_bytes, false)
                            && control_tx.send(Bytes::from(framed)).await.is_err()
                        {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(skipped)) => {
                        tracing::debug!(skipped, "publication broadcast lagged");
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        }));
    }

    async fn handle_subscribe(&mut self, sub: df_wire::RealtimeSubscribe<'_>) {
        let params: Vec<(String, String)> = sub
            .params()
            .map(|list| {
                list.iter()
                    .map(|p| (p.key().to_owned(), p.value().to_owned()))
                    .collect()
            })
            .unwrap_or_default();
        let param_hash = hash_params(&params);

        let requested_sources: Vec<String> = sub
            .source_ids()
            .map(|list| {
                list.iter()
                    .map(|raw| raw.trim().to_owned())
                    .filter(|id| !id.is_empty())
                    .collect()
            })
            .unwrap_or_default();

        for source_id in requested_sources {
            let already_wh = self.webhook_forwarders.contains_key(&source_id);
            let already_col = self.collector_subs.contains_key(&source_id);
            if !already_wh && !already_col {
                let active_total = self.webhook_forwarders.len()
                    + self
                        .collector_subs
                        .keys()
                        .filter(|id| !self.webhook_forwarders.contains_key(*id))
                        .count();
                if active_total >= MAX_SUBSCRIBED_SOURCES {
                    break;
                }
            }

            if !already_wh {
                let webhook_resolved = match crate::realtime::resolve_vault_webhook_channel(
                    &self.state,
                    &self.slug,
                    &self.revision,
                    &source_id,
                )
                .await
                {
                    VaultWebhookResolution::Mapped {
                        channel,
                        patch_mode,
                        max_rows,
                    } => Some((channel, patch_mode, max_rows)),
                    VaultWebhookResolution::NotWebhook => None,
                    VaultWebhookResolution::Unknown => data_webhook::validate_channel(&source_id)
                        .ok()
                        .map(|ch| (ch, None, 1000)),
                };
                if let Some((channel, vault_patch_mode, max_rows)) = webhook_resolved {
                    // Subscribe BEFORE reading Redis Stream replay so no event is missed in the gap.
                    let rx = self
                        .state
                        .realtime
                        .bus()
                        .subscribe_webhook(&self.project_id, &channel);
                    let cursor = self
                        .last_table_seqs
                        .remove(&source_id)
                        .or_else(|| self.last_table_seqs.remove(&channel))
                        .unwrap_or(0);
                    // Always replay from Redis Stream (including cursor == 0 on initial page open)
                    // so events POSTed before viewers connect are delivered immediately.
                    let replay = Some(WebhookReplayArgs {
                        state: self.state.clone(),
                        project_id: self.project_id.clone(),
                        channel: channel.clone(),
                        target_source_id: source_id.clone(),
                        since_seq: cursor,
                        vault_patch_mode,
                        max_rows,
                    });
                    let handle = spawn_webhook_forwarder(
                        rx,
                        self.reliable_tx.table.clone(),
                        Arc::clone(&self.telemetry_slot),
                        self.wt_session.clone(),
                        Arc::clone(&self.seq_counters),
                        channel,
                        source_id.clone(),
                        replay,
                    );
                    self.webhook_forwarders.insert(source_id.clone(), handle);
                }
            }

            let needs_collector =
                !already_col || self.collector_param_hashes.get(&source_id) != Some(&param_hash);
            if needs_collector
                && let Some(source) = crate::realtime::collector_source_for_source(
                    &self.state,
                    &self.slug,
                    &self.revision,
                    &source_id,
                    &params,
                )
                .await
            {
                if let Some(prev_fwd) = self.collector_forwarders.remove(&source_id) {
                    prev_fwd.abort();
                }
                self.collector_subs.remove(&source_id);
                let key = CollectorKey {
                    project_id: self.project_id.clone(),
                    revision: self.revision.clone(),
                    source_id: source_id.clone(),
                    param_hash,
                };
                let mut csub = self
                    .state
                    .realtime
                    .collectors()
                    .subscribe_source(key, source);
                let initial = std::mem::take(&mut csub.initial_snapshots);
                let max_init_seq = initial.iter().map(|s| s.sequence).max().unwrap_or(0);
                let mut updates_rx = csub.updates_rx.resubscribe();
                let table_tx = self.reliable_tx.table.clone();
                let seq_counters = Arc::clone(&self.seq_counters);
                let fwd = tokio::spawn(async move {
                    for snap in initial {
                        let seq = next_lane_seq(&seq_counters, DtrtLane::TableData);
                        if let Ok(framed) =
                            encode_dtrt_frame(DtrtLane::TableData, seq, 0, &snap.dtdf_bytes, true)
                            && table_tx.send(Bytes::from(framed)).await.is_err()
                        {
                            return;
                        }
                    }
                    loop {
                        match updates_rx.recv().await {
                            Ok(snap) => {
                                if max_init_seq > 0 && snap.sequence <= max_init_seq {
                                    continue;
                                }
                                let seq = next_lane_seq(&seq_counters, DtrtLane::TableData);
                                if let Ok(framed) = encode_dtrt_frame(
                                    DtrtLane::TableData,
                                    seq,
                                    0,
                                    &snap.dtdf_bytes,
                                    true,
                                ) && table_tx.send(Bytes::from(framed)).await.is_err()
                                {
                                    break;
                                }
                            }
                            Err(broadcast::error::RecvError::Lagged(skipped)) => {
                                tracing::debug!(skipped, "collector broadcast lagged");
                            }
                            Err(broadcast::error::RecvError::Closed) => break,
                        }
                    }
                });
                self.collector_param_hashes
                    .insert(source_id.clone(), param_hash);
                self.collector_forwarders.insert(source_id.clone(), fwd);
                self.collector_subs.insert(source_id, csub);
            }
        }

        if let Some(raw_room) = sub.remote_room_id() {
            let room_id = raw_room.trim();
            if !room_id.is_empty() && self.room_id.as_deref() != Some(room_id) {
                if let Some(prev) = self.room_forwarder.take() {
                    prev.abort();
                }
                self.room_id = Some(room_id.to_owned());
                let mut rx = self
                    .state
                    .realtime
                    .bus()
                    .subscribe_room(&self.slug, room_id);
                let table_tx = self.reliable_tx.table.clone();
                let seq_counters = Arc::clone(&self.seq_counters);
                self.room_forwarder = Some(tokio::spawn(async move {
                    loop {
                        match rx.recv().await {
                            Ok(ev) => {
                                let seq = next_lane_seq(&seq_counters, DtrtLane::RemoteRoom);
                                if let Ok(framed) = encode_dtrt_frame(
                                    DtrtLane::RemoteRoom,
                                    seq,
                                    0,
                                    &ev.dtdf_bytes,
                                    false,
                                ) && table_tx.send(Bytes::from(framed)).await.is_err()
                                {
                                    break;
                                }
                            }
                            Err(broadcast::error::RecvError::Lagged(_)) => {}
                            Err(broadcast::error::RecvError::Closed) => break,
                        }
                    }
                }));
            }
        }
    }

    fn handle_unsubscribe(&mut self, unsub: df_wire::RealtimeUnsubscribe<'_>) {
        if let Some(source_ids) = unsub.source_ids() {
            for raw_id in source_ids.iter() {
                let id = raw_id.trim();
                if let Some(handle) = self.webhook_forwarders.remove(id) {
                    handle.abort();
                }
                if let Some(handle) = self.collector_forwarders.remove(id) {
                    handle.abort();
                }
                self.collector_param_hashes.remove(id);
                self.collector_subs.remove(id);
            }
        }
        if let Some(raw_room) = unsub.remote_room_id()
            && self.room_id.as_deref() == Some(raw_room.trim())
        {
            if let Some(handle) = self.room_forwarder.take() {
                handle.abort();
            }
            self.room_id = None;
        }
    }

    async fn handle_client_dtdf(&mut self, dtdf_bytes: &[u8]) {
        let Ok(env) = verify_dtdf_envelope(dtdf_bytes) else {
            return;
        };
        match env.kind() {
            df_wire::DataFeedKind::RealtimeSubscribe => {
                if let Some(sub) = env.realtime_subscribe() {
                    self.handle_subscribe(sub).await;
                }
            }
            df_wire::DataFeedKind::RealtimeUnsubscribe => {
                if let Some(unsub) = env.realtime_unsubscribe() {
                    self.handle_unsubscribe(unsub);
                }
            }
            df_wire::DataFeedKind::RealtimeHeartbeat => {
                if let Some(hb) = env.realtime_heartbeat()
                    && !hb.is_pong()
                {
                    let pong = encode_realtime_heartbeat(
                        hb.nonce(),
                        hb.client_time_ms(),
                        publications::now_millis(),
                        true,
                    );
                    self.send_control(DtrtLane::Control, &pong, false);
                }
            }
            df_wire::DataFeedKind::ControlActionRequest => {
                if let Some(req) = env.control_action_request() {
                    match req.action() {
                        "refresh" => {
                            let (ok, message) = if let Some(src_id) = req.source_id() {
                                if let Some(sub) = self.collector_subs.get(src_id) {
                                    sub.trigger_refresh();
                                    (true, "refresh scheduled")
                                } else {
                                    (false, "source is not subscribed")
                                }
                            } else {
                                for sub in self.collector_subs.values() {
                                    sub.trigger_refresh();
                                }
                                (true, "refresh scheduled for all subscribed sources")
                            };
                            let ack = encode_control_action_ack(
                                req.request_id(),
                                ok,
                                Some(message),
                                None,
                            );
                            self.send_control(DtrtLane::Writeback, &ack, false);
                        }
                        "writeback" => {
                            let request_id = req.request_id().to_owned();
                            let source_id = req.source_id().map(str::to_owned);
                            let target_id = req.target_id().map(str::to_owned);
                            let payload_json = req.payload_json().map(str::to_owned);
                            let Ok(permit) =
                                Arc::clone(&self.writeback_semaphore).try_acquire_owned()
                            else {
                                let ack = encode_control_action_ack(
                                    &request_id,
                                    false,
                                    Some("too many concurrent writeback requests"),
                                    None,
                                );
                                self.send_control(DtrtLane::Writeback, &ack, false);
                                return;
                            };
                            let state = self.state.clone();
                            let slug = self.slug.clone();
                            let revision = self.revision.clone();
                            let control_tx = self.reliable_tx.control.clone();
                            let seq_counters = Arc::clone(&self.seq_counters);
                            tokio::spawn(async move {
                                let _permit = permit;
                                let outcome = crate::realtime::writeback::execute_writeback_action(
                                    &state,
                                    &slug,
                                    &revision,
                                    &request_id,
                                    source_id.as_deref(),
                                    target_id.as_deref(),
                                    payload_json.as_deref(),
                                )
                                .await;
                                let ack = encode_control_action_ack(
                                    &request_id,
                                    outcome.ok,
                                    Some(outcome.message.as_str()),
                                    outcome.payload_json.as_deref(),
                                );
                                let seq = next_lane_seq(&seq_counters, DtrtLane::Writeback);
                                if let Ok(framed) =
                                    encode_dtrt_frame(DtrtLane::Writeback, seq, 0, &ack, false)
                                {
                                    let _ = control_tx.send(Bytes::from(framed)).await;
                                }
                            });
                        }
                        _ => {
                            let ack = encode_control_action_ack(
                                req.request_id(),
                                false,
                                Some("unsupported control action"),
                                None,
                            );
                            self.send_control(DtrtLane::Writeback, &ack, false);
                        }
                    }
                }
            }
            df_wire::DataFeedKind::RemoteRoomFrame => {
                if let Some(room) = env.remote_room() {
                    let room_id = room.room_id().trim();
                    if !room_id.is_empty() && room_id.len() <= 128 {
                        let ev = Arc::new(BusEvent {
                            lane: DtrtLane::RemoteRoom,
                            dtdf_bytes: Bytes::copy_from_slice(dtdf_bytes),
                            sequence: 0,
                            drop_eligible: false,
                        });
                        self.state
                            .realtime
                            .bus()
                            .publish_room(&self.slug, room_id, ev)
                            .await;
                    }
                }
            }
            _ => {}
        }
    }
}

impl Drop for SessionCore {
    fn drop(&mut self) {
        if let Some(handle) = self.pub_forwarder.take() {
            handle.abort();
        }
        for (_, handle) in self.webhook_forwarders.drain() {
            handle.abort();
        }
        for (_, handle) in self.collector_forwarders.drain() {
            handle.abort();
        }
        if let Some(handle) = self.room_forwarder.take() {
            handle.abort();
        }
        self.collector_subs.clear();
    }
}

#[allow(clippy::too_many_arguments)]
async fn replay_webhook_stream_since(
    state: &AppState,
    project_id: &str,
    channel: &str,
    target_source_id: &str,
    since_seq: u64,
    vault_patch_mode: Option<df_wire::TablePatchMode>,
    max_rows: usize,
    table_tx: &mpsc::Sender<Bytes>,
    seq_counters: &Arc<[AtomicU16; 5]>,
) -> u64 {
    let stream_key = format!("dt:stream:wh:{project_id}:{channel}");
    let mut conn = state.redis.clone();
    let replay_cap = max_rows.clamp(1, MAX_STREAM_REPLAY_ENTRIES);
    let res: redis::RedisResult<Vec<(String, HashMap<String, String>)>> = redis::cmd("XREVRANGE")
        .arg(&stream_key)
        .arg("+")
        .arg("-")
        .arg("COUNT")
        .arg(replay_cap)
        .query_async(&mut conn)
        .await;
    let Ok(entries) = res else {
        return 0;
    };
    let mut missed: Vec<(u64, u64, serde_json::Value)> = Vec::new();
    let mut max_stream_seq = 0_u64;
    for (_id, fields) in entries {
        let Some(seq) = fields.get("seq").and_then(|s| s.parse::<u64>().ok()) else {
            continue;
        };
        max_stream_seq = max_stream_seq.max(seq);
        if seq <= since_seq {
            continue;
        }
        let ts = fields
            .get("ts")
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(0);
        let Some(raw_payload) = fields.get("payload") else {
            continue;
        };
        let Ok(mut parsed) = serde_json::from_str::<serde_json::Value>(raw_payload) else {
            continue;
        };
        let payload = parsed
            .as_object_mut()
            .and_then(|o| o.remove("payload"))
            .unwrap_or(parsed);
        missed.push((seq, ts, payload));
    }
    if missed.is_empty() {
        // If Redis was reset so stream sequences restarted below `since_seq`, do not drop new live events.
        return if max_stream_seq >= since_seq {
            max_stream_seq
        } else {
            0
        };
    }
    missed.sort_unstable_by_key(|(seq, _, _)| *seq);
    // In Snapshot/Realtime/Replace mode, only replay the latest snapshot event (`DEF-DATA-10`).
    if vault_patch_mode == Some(df_wire::TablePatchMode::Snapshot)
        && missed.len() > 1
        && let Some(latest) = missed.pop()
    {
        missed.clear();
        missed.push(latest);
    }
    let mut max_replayed = since_seq;
    for (seq, ts, payload) in missed {
        let patch_mode = vault_patch_mode
            .unwrap_or_else(|| crate::realtime::resolve_webhook_patch_mode(&payload));
        let tables =
            data_webhook::build_tables_from_webhook_events(&[payload], max_rows.clamp(1, 10_000));
        let multi_table = tables.len() > 1;
        for table in &tables {
            let table_name = table
                .table_name
                .as_deref()
                .or(table.active_sheet.as_deref())
                .unwrap_or("table");
            let is_named_subtable =
                multi_table || !matches!(table_name, "table" | "data" | "sql_result");
            let emitted_table_id = if is_named_subtable {
                table_name
            } else {
                target_source_id
            };
            let (dtdf, _hash, _unchanged) =
                crate::realtime::collector::encode_parsed_table_columnar(
                    target_source_id,
                    Some(emitted_table_id),
                    Some(table_name),
                    seq,
                    ts,
                    patch_mode,
                    table,
                    None,
                );
            let frame_seq = next_lane_seq(seq_counters, DtrtLane::TableData);
            if let Ok(framed) = encode_dtrt_frame(DtrtLane::TableData, frame_seq, 0, &dtdf, true)
                && table_tx.send(Bytes::from(framed)).await.is_err()
            {
                return max_replayed;
            }
        }
        max_replayed = max_replayed.max(seq);
    }
    max_replayed
}

/// Rewrites `ColumnarTableFrame.source_id` (and `table_id` when it equals `channel`) so a viewer
/// subscribed under `ds.id` receives live frames tagged with `ds.id` instead of the raw webhook
/// `channel` slug.
pub(crate) fn retag_columnar_frame_source_id(
    dtdf_bytes: &[u8],
    channel: &str,
    target_source_id: &str,
) -> Option<Vec<u8>> {
    if channel == target_source_id {
        return None;
    }
    let env = verify_dtdf_envelope(dtdf_bytes).ok()?;
    if env.kind() != df_wire::DataFeedKind::ColumnarTableFrame {
        return None;
    }
    let tbl = env.columnar_table()?;
    if tbl.source_id() != channel {
        return None;
    }
    let mut columns = Vec::new();
    if let Some(cols) = tbl.columns() {
        columns.reserve(cols.len());
        for col in cols.iter() {
            let null_bitmap = col.null_bitmap().map(|b| b.bytes().to_vec());
            let values = match col.encoding() {
                df_wire::ColumnEncodingKind::Float64 => ColumnarColumnValues::Float64(
                    col.f64_values()
                        .map(|v| v.iter().collect())
                        .unwrap_or_default(),
                ),
                df_wire::ColumnEncodingKind::Int64 => ColumnarColumnValues::Int64(
                    col.i64_values()
                        .map(|v| v.iter().collect())
                        .unwrap_or_default(),
                ),
                df_wire::ColumnEncodingKind::Bool => ColumnarColumnValues::Bool(
                    col.bool_values()
                        .map(|v| v.iter().collect())
                        .unwrap_or_default(),
                ),
                df_wire::ColumnEncodingKind::Utf8Packed => ColumnarColumnValues::Utf8Packed {
                    bytes: col
                        .utf8_bytes()
                        .map(|v| v.bytes().to_vec())
                        .unwrap_or_default(),
                    offsets: col
                        .utf8_offsets()
                        .map(|v| v.iter().collect())
                        .unwrap_or_default(),
                },
                df_wire::ColumnEncodingKind::DictUtf8 => ColumnarColumnValues::DictUtf8 {
                    dictionary: col
                        .dict_strings()
                        .map(|v| v.iter().map(str::to_owned).collect())
                        .unwrap_or_default(),
                    indices: col
                        .dict_indices()
                        .map(|v| v.iter().collect())
                        .unwrap_or_default(),
                },
                _ => ColumnarColumnValues::Null,
            };
            columns.push(ColumnarColumnInput {
                name: col.name().to_owned(),
                null_bitmap,
                values,
            });
        }
    }
    let next_table_id = match tbl.table_id() {
        // Rewrite default channel-tagged `table_id == channel` to `target_source_id`, unless the
        // frame explicitly represents a named sub-table whose `table_name` equals `table_id`
        // (e.g. multi-table webhook on channel `"alerts"` containing a `"alerts"` sub-table).
        Some(tid) if tid == channel && tbl.table_name() != Some(tid) => Some(target_source_id),
        other => other,
    };
    Some(encode_columnar_table_frame(&ColumnarTableInput {
        source_id: target_source_id,
        table_id: next_table_id,
        table_name: tbl.table_name(),
        sequence: tbl.sequence(),
        timestamp_ms: tbl.timestamp_ms(),
        mode: tbl.mode(),
        primary_key_col: tbl.primary_key_col(),
        row_count: tbl.row_count(),
        content_hash: tbl.content_hash(),
        unchanged: tbl.unchanged(),
        columns: &columns,
    }))
}

struct WebhookReplayArgs {
    state: AppState,
    project_id: String,
    channel: String,
    target_source_id: String,
    since_seq: u64,
    vault_patch_mode: Option<df_wire::TablePatchMode>,
    max_rows: usize,
}

#[allow(clippy::too_many_arguments)]
fn spawn_webhook_forwarder(
    mut rx: broadcast::Receiver<Arc<BusEvent>>,
    table_tx: mpsc::Sender<Bytes>,
    telemetry_slot: Arc<CoalescingTelemetrySlot>,
    wt_session: Option<web_transport_quinn::Session>,
    seq_counters: Arc<[AtomicU16; 5]>,
    channel: String,
    target_source_id: String,
    replay: Option<WebhookReplayArgs>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        // Run Redis Stream replay inside this forwarder task so table-queue backpressure never
        // blocks `SessionCore::handle_client_dtdf` (heartbeats, acks, room frames, unsubscribe).
        let min_live_seq = if let Some(args) = replay {
            replay_webhook_stream_since(
                &args.state,
                &args.project_id,
                &args.channel,
                &args.target_source_id,
                args.since_seq,
                args.vault_patch_mode,
                args.max_rows,
                &table_tx,
                &seq_counters,
            )
            .await
        } else {
            0
        };
        if table_tx.is_closed() {
            return;
        }
        loop {
            match rx.recv().await {
                Ok(ev) => {
                    if min_live_seq > 0 && ev.sequence > 0 && ev.sequence <= min_live_seq {
                        continue;
                    }
                    if ev.lane == DtrtLane::Telemetry3d {
                        if let Some(wt) = &wt_session {
                            let max_dg = wt.max_datagram_size();
                            if try_send_wt_telemetry_datagrams(
                                wt,
                                &seq_counters,
                                ev.sequence,
                                &ev.dtdf_bytes,
                                max_dg,
                            ) {
                                continue;
                            }
                            if wt.close_reason().is_some() {
                                break;
                            }
                        }
                        telemetry_slot.push_dtdf(ev.sequence, &ev.dtdf_bytes);
                    } else {
                        let retagged = (ev.lane == DtrtLane::TableData
                            && target_source_id != channel)
                            .then(|| {
                                retag_columnar_frame_source_id(
                                    &ev.dtdf_bytes,
                                    &channel,
                                    &target_source_id,
                                )
                            })
                            .flatten();
                        let payload_bytes: &[u8] = retagged.as_deref().unwrap_or(&ev.dtdf_bytes);
                        let seq = next_lane_seq(&seq_counters, ev.lane);
                        if let Ok(framed) = encode_dtrt_frame(ev.lane, seq, 0, payload_bytes, true)
                            && table_tx.send(Bytes::from(framed)).await.is_err()
                        {
                            break;
                        }
                    }
                }
                Err(broadcast::error::RecvError::Lagged(skipped)) => {
                    tracing::debug!(skipped, "webhook broadcast lagged");
                }
                Err(broadcast::error::RecvError::Closed) => break,
            }
        }
    })
}

fn is_fatal_wt_datagram_error(err: &SessionError) -> bool {
    matches!(
        err,
        SessionError::ConnectionError(_)
            | SessionError::WebTransportError(_)
            | SessionError::SendDatagramError(quinn::SendDatagramError::ConnectionLost(_))
    )
}

/// Attempts to transmit a `TwinTelemetryFrame` as one or more MTU-safe QUIC Datagrams.
///
/// Returns `true` if every chunk was accepted by QUIC, or `false` if the caller should fall back
/// to the coalescing slot / reliable stream.
fn try_send_wt_telemetry_datagrams(
    wt: &web_transport_quinn::Session,
    seq_counters: &[AtomicU16; 5],
    fallback_seq: u64,
    dtdf_bytes: &[u8],
    max_dg: usize,
) -> bool {
    if let Ok(single) = encode_dtrt_frame(
        DtrtLane::Telemetry3d,
        0,
        DTRT_FLAG_DROP_ELIGIBLE,
        dtdf_bytes,
        false,
    ) && single.len() <= max_dg
    {
        let mut pkt = single;
        let seq_low = next_lane_seq(seq_counters, DtrtLane::Telemetry3d);
        pkt[2..4].copy_from_slice(&seq_low.to_le_bytes());
        return wt.send_datagram(Bytes::from(pkt)).is_ok();
    }

    let Ok(env) = verify_dtdf_envelope(dtdf_bytes) else {
        return false;
    };
    let Some(frame) = env.twin_telemetry() else {
        return false;
    };
    let poses: Vec<TwinPoseInput> = frame
        .poses()
        .map(|list| {
            list.iter()
                .map(|p| TwinPoseInput {
                    node_hash: p.node_hash(),
                    patch_mask: p.patch_mask(),
                    state_hash_low32: p.state_hash_low32(),
                    position: [p.pos_x(), p.pos_y(), p.pos_z()],
                    rotation_deg: [p.rot_x(), p.rot_y(), p.rot_z()],
                    scale: [p.scale_x(), p.scale_y(), p.scale_z()],
                    opacity: p.opacity(),
                })
                .collect()
        })
        .unwrap_or_default();
    let metrics: Vec<TwinMetricInput> = frame
        .metrics()
        .map(|list| {
            list.iter()
                .map(|m| TwinMetricInput {
                    node_hash: m.node_hash(),
                    metric_hash: m.metric_hash(),
                    timestamp_ms: m.timestamp_ms(),
                    value: m.value(),
                })
                .collect()
        })
        .unwrap_or_default();
    let Ok(chunks) = split_twin_telemetry_for_mtu(
        frame.source_id(),
        StreamSeq(frame.sequence().max(fallback_seq)),
        frame.timestamp_ms(),
        frame.dict_generation(),
        &poses,
        &metrics,
        max_dg,
        FrameSeq16(0),
    ) else {
        return false;
    };
    if chunks.is_empty() {
        return true;
    }
    // Atomically reserve the entire contiguous range of `seq_low16` values BEFORE sending so
    // concurrent forwarder tasks never emit overlapping datagram sequences.
    let count = u16::try_from(chunks.len()).unwrap_or(u16::MAX);
    let base_seq = seq_counters[usize::from(DtrtLane::Telemetry3d.as_u8())]
        .fetch_add(count, Ordering::Relaxed);
    let mut all_ok = true;
    for (idx, mut chunk) in chunks.into_iter().enumerate() {
        let seq_low = base_seq.wrapping_add(u16::try_from(idx).unwrap_or(0));
        chunk[2..4].copy_from_slice(&seq_low.to_le_bytes());
        match wt.send_datagram(Bytes::from(chunk)) {
            Ok(()) => {}
            Err(err) if is_fatal_wt_datagram_error(&err) => return false,
            Err(_) => {
                all_ok = false;
                break;
            }
        }
    }
    all_ok
}

struct ValidatedHello {
    effective_slug: String,
    project_id: String,
    revision: String,
    last_table_seqs: HashMap<String, u64>,
    welcome_framed: Bytes,
    symbol_dict_framed: Option<Bytes>,
}

async fn validate_hello_and_build_welcome(
    state: &AppState,
    url_slug: &str,
    hello_bytes: &[u8],
    transport: &str,
) -> Result<ValidatedHello, String> {
    let env = verify_dtdf_envelope(hello_bytes).map_err(|err| err.to_string())?;
    if env.kind() != df_wire::DataFeedKind::RealtimeHello {
        return Err("first realtime message must be RealtimeHello".to_owned());
    }
    let hello = env
        .realtime_hello()
        .ok_or_else(|| "missing realtime_hello payload".to_owned())?;
    let trimmed_url = url_slug.trim();
    let trimmed_hello = hello.slug().trim();
    if !trimmed_url.is_empty() && !trimmed_hello.is_empty() && trimmed_url != trimmed_hello {
        return Err("slug mismatch between URL and RealtimeHello".to_owned());
    }
    let effective_slug = if !trimmed_url.is_empty() {
        trimmed_url.to_owned()
    } else if !trimmed_hello.is_empty() {
        trimmed_hello.to_owned()
    } else {
        return Err("missing publication slug".to_owned());
    };
    let meta = publications::load_published_meta_by_slug(state, &effective_slug)
        .await
        .map_err(|_| "failed to resolve published project".to_owned())?
        .ok_or_else(|| "published project not found".to_owned())?;

    let now_ms = publications::now_millis();
    if meta.deployment.expires_at_ms > 0 && now_ms > meta.deployment.expires_at_ms {
        return Err("publication link has expired".to_owned());
    }
    if meta.deployment.guest_password_required {
        let fail_key = format!("dt:rl:auth_fail:{effective_slug}:{transport}");
        let slug_fail_key = format!("dt:rl:auth_fail:{effective_slug}");
        if state
            .realtime
            .is_rate_limited(&fail_key, HELLO_AUTH_FAIL_LIMIT_PER_MIN, 60)
            .await
            || state
                .realtime
                .is_rate_limited(&slug_fail_key, HELLO_AUTH_SLUG_FAIL_LIMIT_PER_MIN, 60)
                .await
        {
            return Err("too many authentication attempts".to_owned());
        }
        let expected_hash = meta.guest_password_sha256.as_deref().unwrap_or("");
        let provided = hello.guest_password().unwrap_or("");
        let now_secs = i64::try_from(now_ms / 1000).unwrap_or(0);
        let token_ok = provided.starts_with("dtgt1.")
            && !expected_hash.is_empty()
            && state
                .auth
                .verify_guest_token(provided, &effective_slug, expected_hash, now_secs);
        let password_ok = !provided.starts_with("dtgt1.")
            && !expected_hash.is_empty()
            && publications::ct_eq_str(expected_hash, &publications::sha256_hex(provided));
        if !token_ok && !password_ok {
            state.realtime.record_rate_limit_hit(&fail_key, 60).await;
            state
                .realtime
                .record_rate_limit_hit(&slug_fail_key, 60)
                .await;
            return Err("invalid guest password".to_owned());
        }
    }

    let mut last_table_seqs = HashMap::new();
    if let Some(cursors) = hello.last_table_seqs() {
        for cur in cursors.iter() {
            let id = cur.source_id().trim();
            if !id.is_empty() && cur.sequence() > 0 {
                last_table_seqs.insert(id.to_owned(), cur.sequence());
            }
        }
    }

    let symbol_dict =
        crate::realtime::load_symbol_dict_for_slug(state, &effective_slug, &meta.revision).await;
    let dict_generation = symbol_dict.as_ref().map_or(0, |(dict_gen, _)| *dict_gen);
    let symbol_dict_framed = symbol_dict.and_then(|(_, raw)| {
        encode_dtrt_frame(DtrtLane::Control, 1, 0, &raw, true)
            .ok()
            .map(Bytes::from)
    });

    let session_id = Uuid::new_v4().to_string();
    let welcome = encode_realtime_welcome(
        &session_id,
        Some(&meta.revision),
        meta.deployment.sync_mode,
        now_ms,
        Some(transport),
        dict_generation,
    );
    let framed = encode_dtrt_frame(DtrtLane::Control, 0, 0, &welcome, false)
        .map_err(|err| err.to_string())?;
    Ok(ValidatedHello {
        effective_slug,
        project_id: meta.project_id,
        revision: meta.revision,
        last_table_seqs,
        welcome_framed: Bytes::from(framed),
        symbol_dict_framed,
    })
}

/// Runs a `tokio-tungstenite` Binary WebSocket session upgraded via `hyper::upgrade::on`.
pub(crate) async fn run_ws_session<S>(ws: WebSocketStream<S>, state: AppState, slug: String)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let (mut sink, mut stream) = ws.split();

    let hello_msg = tokio::time::timeout(HELLO_TIMEOUT, async {
        while let Some(Ok(msg)) = stream.next().await {
            match msg {
                Message::Binary(bin) => return Some(bin),
                Message::Close(_) => return None,
                _ => continue,
            }
        }
        None
    })
    .await;

    let Some(hello_bin) = hello_msg.ok().flatten() else {
        return;
    };
    let Ok((_hdr, hello_payload)) = decode_dtrt_frame(&hello_bin) else {
        let _ = send_ws_error(&mut sink, "invalid DTRT frame").await;
        return;
    };
    let hello = match validate_hello_and_build_welcome(&state, &slug, &hello_payload, "ws").await {
        Ok(ok) => ok,
        Err(msg) => {
            let _ = send_ws_error(&mut sink, &msg).await;
            return;
        }
    };

    if sink
        .send(Message::Binary(hello.welcome_framed))
        .await
        .is_err()
    {
        return;
    }
    if let Some(dict_frame) = hello.symbol_dict_framed
        && sink.send(Message::Binary(dict_frame)).await.is_err()
    {
        return;
    }

    let seq_counters = new_seq_counters();
    let (reliable_tx, mut reliable_rx) = ReliableTx::channel_pair();
    let telemetry_slot = Arc::new(CoalescingTelemetrySlot::new());
    let writer_telemetry = Arc::clone(&telemetry_slot);
    let writer_seqs = Arc::clone(&seq_counters);
    let writer_task = tokio::spawn(async move {
        while let Some(item) = reliable_rx.next_outbound(&writer_telemetry).await {
            match item {
                OutboundItem::Frame(frame) => {
                    if sink.send(Message::Binary(frame)).await.is_err() {
                        break;
                    }
                }
                OutboundItem::Telemetry => {
                    let seq_low = next_lane_seq(&writer_seqs, DtrtLane::Telemetry3d);
                    if let Some((_seq, frame)) = writer_telemetry.take_framed(Some(seq_low))
                        && sink.send(Message::Binary(frame)).await.is_err()
                    {
                        break;
                    }
                }
            }
        }
    });

    let mut core = SessionCore {
        state,
        slug: hello.effective_slug,
        project_id: hello.project_id,
        revision: hello.revision,
        reliable_tx,
        telemetry_slot,
        wt_session: None,
        pub_forwarder: None,
        webhook_forwarders: HashMap::new(),
        collector_subs: HashMap::new(),
        collector_forwarders: HashMap::new(),
        collector_param_hashes: HashMap::new(),
        last_table_seqs: hello.last_table_seqs,
        room_id: None,
        room_forwarder: None,
        seq_counters,
        writeback_semaphore: Arc::new(Semaphore::new(MAX_CONCURRENT_WRITEBACKS_PER_SESSION)),
    };
    core.start_publication_forwarder();

    while let Some(Ok(msg)) = stream.next().await {
        match msg {
            Message::Binary(bin) => {
                if let Ok((_hdr, payload)) = decode_dtrt_frame(&bin) {
                    core.handle_client_dtdf(&payload).await;
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    drop(core);
    let _ = writer_task.await;
}

async fn send_ws_error<S>(
    sink: &mut futures_util::stream::SplitSink<WebSocketStream<S>, Message>,
    message: &str,
) -> Result<(), ()>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    let err_dtdf = encode_realtime_error(message);
    if let Ok(framed) = encode_dtrt_frame(DtrtLane::Control, 0, 0, &err_dtdf, false) {
        let _ = sink.send(Message::Binary(Bytes::from(framed))).await;
    }
    let _ = sink.send(Message::Close(None)).await;
    Ok(())
}

async fn send_wt_error(
    send_stream: &mut web_transport_quinn::SendStream,
    wt_session: &web_transport_quinn::Session,
    message: &str,
) {
    let err_dtdf = encode_realtime_error(message);
    if let Ok(framed) = encode_dtrt_frame(DtrtLane::Control, 0, 0, &err_dtdf, false)
        && send_stream.write_all(&framed).await.is_ok()
    {
        let _ = send_stream.finish();
        // Keep the WebTransport session alive briefly so Quinn flushes and gets ACK for
        // the error frame before dropping the session sends WEBTRANSPORT_SESSION_CLOSE.
        let _ = tokio::time::timeout(WT_ERROR_FLUSH_TIMEOUT, async {
            tokio::select! {
                _ = send_stream.stopped() => {}
                _ = wt_session.closed() => {}
            }
        })
        .await;
    }
}

/// Runs a `web-transport-quinn` HTTP/3 WebTransport session (bi-stream for reliable lanes +
/// unreliable QUIC datagrams for 3D telemetry).
pub(crate) async fn run_wt_session(
    wt_session: web_transport_quinn::Session,
    state: AppState,
    slug: String,
) {
    let Ok((mut send_stream, mut recv_stream)) = wt_session.accept_bi().await else {
        return;
    };

    let mut read_buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 4096];
    let hello_payload = match tokio::time::timeout(HELLO_TIMEOUT, async {
        loop {
            match decode_dtrt_stream_prefix(&read_buf) {
                Ok(Some(frame)) => {
                    let bytes = frame.payload.into_owned();
                    read_buf.drain(..frame.consumed);
                    return Ok(Some(bytes));
                }
                Ok(None) => {}
                Err(_) => return Err(()),
            }
            match recv_stream.read(&mut chunk).await {
                Ok(Some(n)) if n > 0 => {
                    if read_buf.len() + n > MAX_STREAM_BUFFER_BYTES {
                        return Ok(None);
                    }
                    read_buf.extend_from_slice(&chunk[..n]);
                }
                _ => return Ok(None),
            }
        }
    })
    .await
    {
        Ok(Ok(Some(p))) => p,
        Ok(Err(())) => {
            send_wt_error(&mut send_stream, &wt_session, "invalid DTRT frame").await;
            return;
        }
        _ => return,
    };

    let hello = match validate_hello_and_build_welcome(&state, &slug, &hello_payload, "wt").await {
        Ok(ok) => ok,
        Err(msg) => {
            send_wt_error(&mut send_stream, &wt_session, &msg).await;
            return;
        }
    };

    if send_stream.write_all(&hello.welcome_framed).await.is_err() {
        return;
    }
    if let Some(dict_frame) = hello.symbol_dict_framed
        && send_stream.write_all(&dict_frame).await.is_err()
    {
        return;
    }

    let seq_counters = new_seq_counters();
    let (reliable_tx, mut reliable_rx) = ReliableTx::channel_pair();
    let telemetry_slot = Arc::new(CoalescingTelemetrySlot::new());
    let writer_telemetry = Arc::clone(&telemetry_slot);
    let writer_wt = wt_session.clone();
    let writer_seqs = Arc::clone(&seq_counters);
    let writer_task = tokio::spawn(async move {
        while let Some(item) = reliable_rx.next_outbound(&writer_telemetry).await {
            match item {
                OutboundItem::Frame(frame) => {
                    if send_stream.write_all(&frame).await.is_err() {
                        break;
                    }
                }
                OutboundItem::Telemetry => {
                    let seq_low = next_lane_seq(&writer_seqs, DtrtLane::Telemetry3d);
                    if let Some((tel_seq, frame)) = writer_telemetry.take_framed(Some(seq_low)) {
                        let max_dg = writer_wt.max_datagram_size();
                        if frame.len() <= max_dg {
                            match writer_wt.send_datagram(frame.clone()) {
                                Ok(()) => continue,
                                Err(err) if is_fatal_wt_datagram_error(&err) => break,
                                Err(_) => {}
                            }
                        } else if let Ok((_, body)) = decode_dtrt_frame(&frame)
                            && try_send_wt_telemetry_datagrams(
                                &writer_wt,
                                &writer_seqs,
                                tel_seq,
                                &body,
                                max_dg,
                            )
                        {
                            continue;
                        }
                        if send_stream.write_all(&frame).await.is_err() {
                            break;
                        }
                    }
                }
            }
        }
    });

    let mut core = SessionCore {
        state,
        slug: hello.effective_slug,
        project_id: hello.project_id,
        revision: hello.revision,
        reliable_tx,
        telemetry_slot,
        wt_session: Some(wt_session),
        pub_forwarder: None,
        webhook_forwarders: HashMap::new(),
        collector_subs: HashMap::new(),
        collector_forwarders: HashMap::new(),
        collector_param_hashes: HashMap::new(),
        last_table_seqs: hello.last_table_seqs,
        room_id: None,
        room_forwarder: None,
        seq_counters,
        writeback_semaphore: Arc::new(Semaphore::new(MAX_CONCURRENT_WRITEBACKS_PER_SESSION)),
    };
    core.start_publication_forwarder();

    loop {
        let mut offset = 0usize;
        loop {
            match decode_dtrt_stream_prefix(&read_buf[offset..]) {
                Ok(Some(frame)) => {
                    let payload = frame.payload.into_owned();
                    offset += frame.consumed;
                    core.handle_client_dtdf(&payload).await;
                }
                Ok(None) => break,
                Err(_) => {
                    drop(core);
                    let _ = writer_task.await;
                    return;
                }
            }
        }
        if offset > 0 {
            read_buf.drain(..offset);
        }
        match recv_stream.read(&mut chunk).await {
            Ok(Some(n)) if n > 0 => {
                if read_buf.len() + n > MAX_STREAM_BUFFER_BYTES {
                    break;
                }
                read_buf.extend_from_slice(&chunk[..n]);
            }
            _ => break,
        }
    }

    drop(core);
    let _ = writer_task.await;
}

#[cfg(test)]
mod tests {
    use digitaltwin_protocol::realtime_wire::{
        encode_publication_sync_notice, encode_symbol_dictionary_frame, intern_node_hash64,
    };

    use super::*;

    fn sample_pose(node_hash: u64, x: f32) -> TwinPoseInput {
        TwinPoseInput {
            node_hash,
            patch_mask: 0x01,
            state_hash_low32: 0,
            position: [x, 0.0, 0.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            opacity: 1.0,
        }
    }

    #[test]
    fn coalescing_telemetry_slot_bounds_memory_and_keeps_latest_pose() {
        let slot = CoalescingTelemetrySlot::new();
        let node_a = intern_node_hash64("slot1", "robot_a");
        for i in 0..1000_u64 {
            let dtdf = encode_twin_telemetry_frame(
                "sim",
                i + 1,
                1_700_000_000_000 + i,
                1,
                &[sample_pose(node_a, i as f32)],
                &[],
            );
            slot.push_dtdf(i + 1, &dtdf);
        }

        // Only 1 merged node entry should remain in memory across 1,000 bursts.
        assert_eq!(slot.pending_counts(), (1, 0));
        assert_eq!(slot.pending_source_count(), 1);
        let (seq, framed) = slot.take_framed(None).expect("drained frame");
        assert_eq!(seq, 1000);
        let (hdr, body) = decode_dtrt_frame(&framed).expect("decode coalesced");
        assert_eq!(hdr.lane, DtrtLane::Telemetry3d);
        assert!(hdr.is_drop_eligible());
        let env = verify_dtdf_envelope(&body).expect("verify DTDF");
        let pose = env
            .twin_telemetry()
            .expect("tel")
            .poses()
            .expect("poses")
            .get(0);
        assert!((pose.pos_x() - 999.0).abs() < f32::EPSILON);
        assert!(slot.take_framed(None).is_none());
        assert_eq!(slot.pending_source_count(), 0);
    }

    #[test]
    fn coalescing_telemetry_slot_isolates_source_ids_and_metadata() {
        let slot = CoalescingTelemetrySlot::new();
        let shared_node = intern_node_hash64("slot1", "shared_valve");

        let a1 = encode_twin_telemetry_frame(
            "plc_a",
            10,
            1_700_000_001_000,
            3,
            &[sample_pose(shared_node, 1.0)],
            &[],
        );
        let b1 = encode_twin_telemetry_frame(
            "plc_b",
            2,
            1_700_000_002_000,
            7,
            &[sample_pose(shared_node, 20.0)],
            &[TwinMetricInput {
                node_hash: shared_node,
                metric_hash: 99,
                timestamp_ms: 1_700_000_002_000,
                value: 42.5,
            }],
        );
        let a2 = encode_twin_telemetry_frame(
            "plc_a",
            11,
            1_700_000_003_000,
            3,
            &[sample_pose(shared_node, 11.0)],
            &[],
        );
        // Out-of-order lower sequence (same or older dict_generation) must not regress plc_a's
        // metadata OR its already-coalesced pose/metric values.
        let a_stale = encode_twin_telemetry_frame(
            "plc_a",
            5,
            1_700_000_000_500,
            3,
            &[sample_pose(shared_node, 5.0)],
            &[],
        );
        let a_old_dict = encode_twin_telemetry_frame(
            "plc_a",
            99,
            1_700_000_009_000,
            1,
            &[sample_pose(shared_node, 99.0)],
            &[],
        );
        let b_stale_metric = encode_twin_telemetry_frame(
            "plc_b",
            1,
            1_700_000_000_000,
            7,
            &[],
            &[TwinMetricInput {
                node_hash: shared_node,
                metric_hash: 99,
                timestamp_ms: 1_700_000_000_000,
                value: 1.0,
            }],
        );

        slot.push_dtdf(10, &a1);
        slot.push_dtdf(2, &b1);
        slot.push_dtdf(11, &a2);
        slot.push_dtdf(5, &a_stale);
        slot.push_dtdf(99, &a_old_dict);
        slot.push_dtdf(1, &b_stale_metric);

        // Two distinct buckets, each with 1 coalesced pose; plc_b also holds 1 metric.
        assert_eq!(slot.pending_source_count(), 2);
        assert_eq!(slot.pending_counts(), (2, 1));

        let (seq_first, framed_first) = slot.take_framed(None).expect("first source frame");
        let (seq_second, framed_second) = slot.take_framed(None).expect("second source frame");
        assert!(slot.take_framed(None).is_none());
        assert_eq!(slot.pending_source_count(), 0);
        assert_eq!(slot.pending_counts(), (0, 0));

        // FIFO dirty order drains plc_a first, then plc_b.
        let (_, body_a) = decode_dtrt_frame(&framed_first).expect("decode a");
        let env_a = verify_dtdf_envelope(&body_a).expect("verify a");
        let tel_a = env_a.twin_telemetry().expect("tel a");
        assert_eq!(seq_first, 11);
        assert_eq!(tel_a.source_id(), "plc_a");
        assert_eq!(tel_a.sequence(), 11);
        assert_eq!(tel_a.timestamp_ms(), 1_700_000_003_000);
        assert_eq!(tel_a.dict_generation(), 3);
        let poses_a = tel_a.poses().expect("poses a");
        assert_eq!(poses_a.len(), 1);
        assert!((poses_a.get(0).pos_x() - 11.0).abs() < f32::EPSILON);
        assert!(tel_a.metrics().is_none_or(|m| m.is_empty()));

        let (_, body_b) = decode_dtrt_frame(&framed_second).expect("decode b");
        let env_b = verify_dtdf_envelope(&body_b).expect("verify b");
        let tel_b = env_b.twin_telemetry().expect("tel b");
        assert_eq!(seq_second, 2);
        assert_eq!(tel_b.source_id(), "plc_b");
        assert_eq!(tel_b.sequence(), 2);
        assert_eq!(tel_b.timestamp_ms(), 1_700_000_002_000);
        assert_eq!(tel_b.dict_generation(), 7);
        let pose_b = tel_b.poses().expect("poses b").get(0);
        assert!((pose_b.pos_x() - 20.0).abs() < f32::EPSILON);
        let metric_b = tel_b.metrics().expect("metrics b").get(0);
        assert!((metric_b.value() - 42.5).abs() < f64::EPSILON);
    }

    #[test]
    fn coalescing_telemetry_slot_respects_global_node_and_metric_caps() {
        let slot = CoalescingTelemetrySlot::new();
        let poses: Vec<TwinPoseInput> = (0..(MAX_COALESCED_NODES + 5))
            .map(|i| sample_pose(u64::try_from(i + 1).expect("u64"), i as f32))
            .collect();
        let metrics: Vec<TwinMetricInput> = (0..(MAX_COALESCED_METRICS + 5))
            .map(|i| TwinMetricInput {
                node_hash: 1,
                metric_hash: u64::try_from(i + 1).expect("u64"),
                timestamp_ms: 100,
                value: i as f64,
            })
            .collect();
        let full = encode_twin_telemetry_frame("src_big", 1, 100, 1, &poses, &metrics);
        slot.push_dtdf(1, &full);
        assert_eq!(
            slot.pending_counts(),
            (MAX_COALESCED_NODES, MAX_COALESCED_METRICS)
        );
        assert_eq!(slot.pending_source_count(), 1);

        // New source carrying only unseen nodes/metrics must not leak an empty bucket while capped.
        let overflow = encode_twin_telemetry_frame(
            "src_overflow",
            1,
            200,
            1,
            &[sample_pose(999_999, 1.0)],
            &[TwinMetricInput {
                node_hash: 999_999,
                metric_hash: 999_999,
                timestamp_ms: 200,
                value: 1.0,
            }],
        );
        slot.push_dtdf(1, &overflow);
        assert_eq!(slot.pending_source_count(), 1);
        assert_eq!(
            slot.pending_counts(),
            (MAX_COALESCED_NODES, MAX_COALESCED_METRICS)
        );

        // In-place update to an existing node still applies even when at the global cap.
        let update_existing =
            encode_twin_telemetry_frame("src_big", 2, 300, 1, &[sample_pose(1, 777.0)], &[]);
        slot.push_dtdf(2, &update_existing);
        assert_eq!(
            slot.pending_counts(),
            (MAX_COALESCED_NODES, MAX_COALESCED_METRICS)
        );

        let (seq, _) = slot.take_framed(None).expect("drain src_big");
        assert_eq!(seq, 2);
        assert_eq!(slot.pending_source_count(), 0);
        assert_eq!(slot.pending_counts(), (0, 0));

        // Once drained, the previously blocked source is accepted cleanly.
        slot.push_dtdf(3, &overflow);
        assert_eq!(slot.pending_source_count(), 1);
        assert_eq!(slot.pending_counts(), (1, 1));
    }

    #[tokio::test]
    async fn coalescing_telemetry_slot_re_notifies_for_remaining_sources() {
        let slot = Arc::new(CoalescingTelemetrySlot::new());
        let node = intern_node_hash64("slot1", "motor");
        slot.push_dtdf(
            1,
            &encode_twin_telemetry_frame("src_1", 1, 100, 1, &[sample_pose(node, 1.0)], &[]),
        );
        slot.push_dtdf(
            2,
            &encode_twin_telemetry_frame("src_2", 2, 200, 1, &[sample_pose(node, 2.0)], &[]),
        );

        let mut seen = Vec::new();
        for _ in 0..2 {
            tokio::time::timeout(Duration::from_secs(1), slot.notified())
                .await
                .expect("notified for each dirty source");
            let (_, framed) = slot.take_framed(None).expect("frame");
            let (_, body) = decode_dtrt_frame(&framed).expect("decode");
            let env = verify_dtdf_envelope(&body).expect("verify");
            seen.push(env.twin_telemetry().expect("tel").source_id().to_owned());
        }
        assert_eq!(seen, vec!["src_1".to_owned(), "src_2".to_owned()]);
    }

    #[test]
    fn coalescing_telemetry_slot_caps_source_cardinality_and_ignores_empty_frames() {
        let slot = CoalescingTelemetrySlot::new();
        let node = intern_node_hash64("slot1", "n");
        let empty = encode_twin_telemetry_frame("empty", 1, 10, 1, &[], &[]);
        slot.push_dtdf(1, &empty);
        assert_eq!(slot.pending_source_count(), 0);
        assert!(slot.take_framed(None).is_none());

        for idx in 0..(MAX_COALESCED_SOURCES + 10) {
            let src = format!("src_{idx}");
            let dtdf = encode_twin_telemetry_frame(&src, 1, 100, 1, &[sample_pose(node, 1.0)], &[]);
            slot.push_dtdf(1, &dtdf);
        }
        assert_eq!(slot.pending_source_count(), MAX_COALESCED_SOURCES);
    }

    #[tokio::test]
    async fn priority_reliable_queue_prevents_table_burst_from_dropping_or_starving_control() {
        let (tx, mut rx) = ReliableTx::channel_pair();
        let telemetry = CoalescingTelemetrySlot::new();
        let seq_counters = new_seq_counters();

        // Fill the entire 128-slot data-plane table queue to capacity.
        for i in 0..TABLE_QUEUE_CAPACITY {
            let seq = u16::try_from(i).expect("fits u16");
            let frame = encode_dtrt_frame(
                DtrtLane::TableData,
                seq,
                0,
                &encode_realtime_heartbeat(u64::try_from(i).expect("u64"), 0, 0, false),
                false,
            )
            .expect("table frame");
            tx.table
                .try_send(Bytes::from(frame))
                .expect("table queue accepts 128 frames");
        }
        assert!(tx.table.try_send(Bytes::from_static(b"overflow")).is_err());

        // Control/ack/sync frames must still enqueue without dropping while table queue is full.
        let control_frames = vec![
            (
                DtrtLane::Control,
                encode_realtime_heartbeat(777, 1, 2, true),
                df_wire::DataFeedKind::RealtimeHeartbeat,
            ),
            (
                DtrtLane::Writeback,
                encode_control_action_ack("req-1", true, Some("ok"), None),
                df_wire::DataFeedKind::ControlActionAck,
            ),
            (
                DtrtLane::Control,
                encode_publication_sync_notice("slug-a", "rev-2", Some("etag"), 1, 1000),
                df_wire::DataFeedKind::PublicationSyncNotice,
            ),
            (
                DtrtLane::Control,
                encode_symbol_dictionary_frame(2, &[]),
                df_wire::DataFeedKind::SymbolDictionaryFrame,
            ),
        ];
        for (lane, dtdf, _) in &control_frames {
            let seq = next_lane_seq(&seq_counters, *lane);
            let framed = encode_dtrt_frame(*lane, seq, 0, dtdf, false).expect("control frame");
            tx.control
                .try_send(Bytes::from(framed))
                .expect("control queue must remain unblocked by table burst");
        }

        // Also queue telemetry to verify control and table both take priority over datagram fallback.
        let node = intern_node_hash64("s1", "pump");
        telemetry.push_dtdf(
            1,
            &encode_twin_telemetry_frame("sim", 1, 100, 1, &[sample_pose(node, 9.0)], &[]),
        );

        drop(tx);

        // First 4 drained items must be ALL control/ack/sync messages in FIFO order.
        for (_, _, expected_kind) in control_frames {
            let OutboundItem::Frame(bytes) = rx.next_outbound(&telemetry).await.expect("ctrl item")
            else {
                panic!("expected control frame before table or telemetry");
            };
            let (_, body) = decode_dtrt_frame(&bytes).expect("decode ctrl");
            let env = verify_dtdf_envelope(&body).expect("verify ctrl");
            assert_eq!(env.kind(), expected_kind);
        }

        // Next 128 items must be the table frames.
        for i in 0..TABLE_QUEUE_CAPACITY {
            let OutboundItem::Frame(bytes) =
                rx.next_outbound(&telemetry).await.expect("table item")
            else {
                panic!("expected table frame #{i}");
            };
            let (hdr, _) = decode_dtrt_frame(&bytes).expect("decode table");
            assert_eq!(hdr.lane, DtrtLane::TableData);
            assert_eq!(hdr.seq_low16, u16::try_from(i).expect("u16"));
        }

        // Closing both senders terminates cleanly without busy-spinning.
        assert!(rx.next_outbound(&telemetry).await.is_none());
    }

    #[tokio::test]
    async fn priority_reliable_queue_handles_asymmetric_close_without_spinning() {
        let (tx, mut rx) = ReliableTx::channel_pair();
        let telemetry = CoalescingTelemetrySlot::new();
        let ReliableTx { control, table } = tx;
        drop(control);
        table
            .send(Bytes::from_static(b"table-after-ctrl-close"))
            .await
            .expect("send table");
        let OutboundItem::Frame(frame) = rx.next_outbound(&telemetry).await.expect("table item")
        else {
            panic!("expected table frame");
        };
        assert_eq!(frame.as_ref(), b"table-after-ctrl-close");
        drop(table);
        assert!(rx.next_outbound(&telemetry).await.is_none());
    }

    #[test]
    fn retag_columnar_frame_source_id_maps_webhook_channel_to_ds_id() {
        let orig = encode_columnar_table_frame(&ColumnarTableInput {
            source_id: "wh_chan_abc",
            table_id: Some("wh_chan_abc"),
            table_name: Some("events"),
            sequence: 7,
            timestamp_ms: 123_456,
            mode: df_wire::TablePatchMode::Append,
            primary_key_col: None,
            row_count: 2,
            content_hash: 42,
            unchanged: false,
            columns: &[
                ColumnarColumnInput {
                    name: "v".to_owned(),
                    null_bitmap: None,
                    values: ColumnarColumnValues::Float64(vec![10.0, 20.0]),
                },
                ColumnarColumnInput {
                    name: "tag".to_owned(),
                    null_bitmap: None,
                    values: ColumnarColumnValues::DictUtf8 {
                        dictionary: vec!["ok".to_owned()],
                        indices: vec![0, 0],
                    },
                },
            ],
        });
        assert!(retag_columnar_frame_source_id(&orig, "wh_chan_abc", "wh_chan_abc").is_none());
        let retagged = retag_columnar_frame_source_id(&orig, "wh_chan_abc", "ds_wh_auto_99")
            .expect("retagged frame");
        let env = verify_dtdf_envelope(&retagged).expect("valid DTDF");
        let tbl = env.columnar_table().expect("columnar");
        assert_eq!(tbl.source_id(), "ds_wh_auto_99");
        assert_eq!(tbl.table_id(), Some("ds_wh_auto_99"));
        assert_eq!(tbl.table_name(), Some("events"));
        assert_eq!(tbl.sequence(), 7);
        assert_eq!(tbl.row_count(), 2);
        let cols = tbl.columns().expect("cols");
        assert_eq!(cols.len(), 2);
        assert_eq!(cols.get(0).f64_values().expect("f64").get(1), 20.0);
        assert_eq!(cols.get(1).dict_strings().expect("dict").get(0), "ok");
    }
}
