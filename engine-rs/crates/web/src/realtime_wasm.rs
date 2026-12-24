//! Publish-only WASM realtime transport (`web-transport-wasm` preferred, automatic 300ms fallback
//! to `tokio-tungstenite-wasm` Binary WebSocket `dtdf.v2`).
//!
//! Strictly gated behind `#[cfg(feature = "publish-realtime")]` so the editor's default WASM
//! bundle never pulls in network transport crates or opens realtime connections.

use std::{
    cell::{Cell, RefCell},
    collections::VecDeque,
    rc::Rc,
    task::{Poll, Waker},
};

use crate::telemetry_buffer::TelemetryBatchBuffer;
use bevy::platform::collections::HashMap;
use digitaltwin_protocol::{
    data_feed_generated as df_wire,
    realtime_wire::{
        DTRT_FLAG_DROP_ELIGIBLE, DtrtLane, FrameSeq16, REALTIME_WS_SUBPROTOCOL, RealtimeHelloInput,
        decode_dtrt_frame, decode_dtrt_stream_prefix, encode_control_action_request,
        encode_dtrt_frame, encode_realtime_heartbeat, encode_realtime_hello,
        encode_realtime_subscribe, encode_remote_room_frame, verify_dtdf_envelope,
    },
};
use digitaltwin_render::{
    NODE_PATCH_OPACITY, NODE_PATCH_POSITION, NODE_PATCH_ROTATION_DEG, NODE_PATCH_SCALE,
    NODE_PATCH_VISIBLE, NODE_PATCH_VISIBLE_VALUE, NodeLivePatch, TwinSurfaceState,
};
use digitaltwin_scripting::{ScriptInput, ScriptRuntimeHandle, TelemetrySample, TickBatchSnapshot};
use futures_util::{SinkExt, StreamExt, future::Either};
use js_sys::{Date, Function, Math};
use rustc_hash::FxBuildHasher;
use tokio_tungstenite_wasm::Message as WsMessage;
use wasm_bindgen::{JsCast, JsValue, closure::Closure};
use wasm_bindgen_futures::spawn_local;

const MAX_COALESCED_METRICS: usize = 4096;
const DEFAULT_LUA_FLUSH_INTERVAL_MS: f64 = 200.0; // 5 Hz (within 1..=10 Hz contract)
const MIN_LUA_FLUSH_INTERVAL_MS: f64 = 100.0; // 10 Hz cap
const MAX_LUA_FLUSH_INTERVAL_MS: f64 = 1000.0; // 1 Hz floor
const WT_RACE_TIMEOUT_MS: i32 = 300;
const WT_OPEN_BI_TIMEOUT_MS: i32 = 5_000;
const HEARTBEAT_INTERVAL_MS: i32 = 15_000;
const MAX_STREAM_BUFFER_BYTES: usize = 32 * 1024 * 1024;
const MAX_OUTBOUND_QUEUE: usize = 256;
const RECONNECT_BACKOFF_MS: &[i32] = &[250, 500, 1000, 2000, 5000];

/// Single-threaded cooperative cancellation signal for WASM tasks with drop-safe waker cleanup.
#[derive(Default)]
struct CancelSignalInner {
    cancelled: bool,
    next_id: u64,
    wakers: HashMap<u64, Waker>,
}

#[derive(Clone, Default)]
pub(crate) struct CancelSignal {
    inner: Rc<RefCell<CancelSignalInner>>,
}

struct CancelFuture {
    signal: CancelSignal,
    slot_id: Option<u64>,
}

impl std::future::Future for CancelFuture {
    type Output = ();

    fn poll(self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> Poll<Self::Output> {
        let me = self.get_mut();
        let mut guard = me.signal.inner.borrow_mut();
        if guard.cancelled {
            return Poll::Ready(());
        }
        let id = match me.slot_id {
            Some(existing) => existing,
            None => {
                let next = guard.next_id;
                guard.next_id = guard.next_id.wrapping_add(1);
                me.slot_id = Some(next);
                next
            }
        };
        guard.wakers.insert(id, cx.waker().clone());
        Poll::Pending
    }
}

impl Drop for CancelFuture {
    fn drop(&mut self) {
        if let Some(id) = self.slot_id.take() {
            self.signal.inner.borrow_mut().wakers.remove(&id);
        }
    }
}

impl CancelSignal {
    fn is_cancelled(&self) -> bool {
        self.inner.borrow().cancelled
    }

    pub(crate) fn cancel(&self) {
        let wakers: Vec<Waker> = {
            let mut guard = self.inner.borrow_mut();
            if guard.cancelled {
                return;
            }
            guard.cancelled = true;
            guard.wakers.drain().map(|(_, w)| w).collect()
        };
        for w in wakers {
            w.wake();
        }
    }

    fn cancelled(&self) -> CancelFuture {
        CancelFuture {
            signal: self.clone(),
            slot_id: None,
        }
    }
}

/// Drop-safe browser `setTimeout` future that clears its handle on drop (zero timer/closure leaks).
struct CancelableTimer {
    handle: Option<i32>,
    fired: Rc<Cell<bool>>,
    waker: Rc<RefCell<Option<Waker>>>,
    _cb: Option<Closure<dyn FnMut()>>,
}

impl CancelableTimer {
    fn new(ms: i32) -> Self {
        let fired = Rc::new(Cell::new(false));
        let waker: Rc<RefCell<Option<Waker>>> = Rc::new(RefCell::new(None));
        if let Some(window) = web_sys::window() {
            let f_clone = Rc::clone(&fired);
            let w_clone = Rc::clone(&waker);
            let cb = Closure::new(move || {
                f_clone.set(true);
                if let Some(w) = w_clone.borrow_mut().take() {
                    w.wake();
                }
            });
            let handle = window
                .set_timeout_with_callback_and_timeout_and_arguments_0(
                    cb.as_ref().unchecked_ref(),
                    ms.max(0),
                )
                .ok();
            Self {
                handle,
                fired,
                waker,
                _cb: Some(cb),
            }
        } else {
            fired.set(true);
            Self {
                handle: None,
                fired,
                waker,
                _cb: None,
            }
        }
    }
}

impl std::future::Future for CancelableTimer {
    type Output = ();

    fn poll(self: std::pin::Pin<&mut Self>, cx: &mut std::task::Context<'_>) -> Poll<Self::Output> {
        if self.fired.get() {
            return Poll::Ready(());
        }
        *self.waker.borrow_mut() = Some(cx.waker().clone());
        Poll::Pending
    }
}

impl Drop for CancelableTimer {
    fn drop(&mut self) {
        if let Some(handle) = self.handle.take()
            && !self.fired.get()
            && let Some(window) = web_sys::window()
        {
            window.clear_timeout_with_handle(handle);
        }
    }
}

struct OutboundFrame {
    is_subscribe: bool,
    bytes: Vec<u8>,
}

/// Single-threaded bounded outbound frame queue for WASM async tasks (zero extra crate deps).
#[derive(Default)]
struct OutboundInner {
    frames: VecDeque<OutboundFrame>,
    waker: Option<Waker>,
    closed: bool,
}

#[derive(Clone, Default)]
pub(crate) struct LocalOutboundQueue {
    inner: Rc<RefCell<OutboundInner>>,
}

impl LocalOutboundQueue {
    fn push(&self, frame: Vec<u8>, is_subscribe: bool) -> bool {
        let waker = {
            let mut guard = self.inner.borrow_mut();
            if guard.closed {
                return false;
            }
            if is_subscribe {
                // Keep only the latest subscribe intent so rapid param/board updates coalesce.
                guard.frames.retain(|f| !f.is_subscribe);
            }
            if guard.frames.len() >= MAX_OUTBOUND_QUEUE {
                guard.frames.pop_front();
            }
            guard.frames.push_back(OutboundFrame {
                is_subscribe,
                bytes: frame,
            });
            guard.waker.take()
        };
        if let Some(waker) = waker {
            waker.wake();
        }
        true
    }

    fn clear_pending_subscribes(&self) {
        self.inner.borrow_mut().frames.retain(|f| !f.is_subscribe);
    }

    fn wake(&self) {
        let waker = self.inner.borrow_mut().waker.take();
        if let Some(waker) = waker {
            waker.wake();
        }
    }

    fn close(&self) {
        let waker = {
            let mut guard = self.inner.borrow_mut();
            guard.closed = true;
            guard.frames.clear();
            guard.waker.take()
        };
        if let Some(waker) = waker {
            waker.wake();
        }
    }

    async fn next_until(&self, cancel: &CancelSignal, done: &Cell<bool>) -> Option<Vec<u8>> {
        futures_util::future::poll_fn(|cx| {
            if cancel.is_cancelled() || done.get() {
                return Poll::Ready(None);
            }
            let mut guard = self.inner.borrow_mut();
            if let Some(frame) = guard.frames.pop_front() {
                return Poll::Ready(Some(frame.bytes));
            }
            if guard.closed {
                return Poll::Ready(None);
            }
            guard.waker = Some(cx.waker().clone());
            Poll::Pending
        })
        .await
    }
}

#[derive(Clone, Default)]
struct DesiredSubscription {
    board_id: Option<String>,
    source_ids: Vec<String>,
    params: Vec<(String, String)>,
    remote_room_id: Option<String>,
}

impl DesiredSubscription {
    fn is_non_empty(&self) -> bool {
        self.board_id.is_some()
            || !self.source_ids.is_empty()
            || !self.params.is_empty()
            || self.remote_room_id.is_some()
    }
}

#[derive(Default)]
struct CursorTracker {
    last_table_seqs: HashMap<String, u64>,
    last_telemetry_seq: u64,
    last_telemetry_low16: Option<FrameSeq16>,
    out_seq: u16,
    heartbeat_nonce: u64,
}

impl CursorTracker {
    fn next_out_seq(&mut self) -> u16 {
        let s = self.out_seq;
        self.out_seq = self.out_seq.wrapping_add(1);
        s
    }

    fn record_telemetry_low16(&mut self, seq_low16: u16) -> bool {
        let incoming = FrameSeq16(seq_low16);
        if let Some(prev) = self.last_telemetry_low16
            && !incoming.is_newer_than(prev)
        {
            return false;
        }
        self.last_telemetry_low16 = Some(incoming);
        true
    }
}

type FxHashMap<K, V> = HashMap<K, V, FxBuildHasher>;

#[derive(Default)]
pub(crate) struct RealtimeSymbolTable {
    nodes: FxHashMap<u64, (String, String)>,
    metrics: FxHashMap<u64, String>,
    states: FxHashMap<u32, String>,
}

pub(crate) struct RealtimeTelemetryState {
    pub(crate) symbols: RealtimeSymbolTable,
    telemetry_buf: TelemetryBatchBuffer<(u64, u64), TelemetrySample>,
    last_state_by_node: FxHashMap<u64, u32>,
    by_slot_scratch: HashMap<String, Vec<NodeLivePatch>>,
    state_switches_scratch: Vec<(u64, u32)>,
    last_flush_ms: f64,
    flush_interval_ms: f64,
    tick_seq: u64,
    latest_elapsed_sec: f64,
    pub(crate) active_cancel: Option<CancelSignal>,
    outbound: Option<LocalOutboundQueue>,
    desired_sub: Rc<RefCell<DesiredSubscription>>,
    out_seq: u16,
    telemetry_frames_applied: u32,
    telemetry_poses_applied: u32,
    telemetry_datagrams_rx: u32,
}

impl Default for RealtimeTelemetryState {
    fn default() -> Self {
        Self {
            symbols: RealtimeSymbolTable::default(),
            telemetry_buf: TelemetryBatchBuffer::default(),
            last_state_by_node: FxHashMap::default(),
            by_slot_scratch: HashMap::new(),
            state_switches_scratch: Vec::new(),
            last_flush_ms: 0.0,
            flush_interval_ms: DEFAULT_LUA_FLUSH_INTERVAL_MS,
            tick_seq: 0,
            latest_elapsed_sec: 0.0,
            active_cancel: None,
            outbound: None,
            desired_sub: Rc::new(RefCell::new(DesiredSubscription::default())),
            out_seq: 1,
            telemetry_frames_applied: 0,
            telemetry_poses_applied: 0,
            telemetry_datagrams_rx: 0,
        }
    }
}

pub(crate) type SharedRealtimeState = Rc<RefCell<RealtimeTelemetryState>>;

impl RealtimeTelemetryState {
    pub(crate) fn set_lua_flush_hz(&mut self, hz: f64) {
        let clamped_hz = if hz.is_finite() {
            hz.clamp(1.0, 10.0)
        } else {
            5.0
        };
        self.flush_interval_ms =
            (1000.0 / clamped_hz).clamp(MIN_LUA_FLUSH_INTERVAL_MS, MAX_LUA_FLUSH_INTERVAL_MS);
    }

    pub(crate) fn cancel_connection(&mut self) {
        if let Some(signal) = self.active_cancel.take() {
            signal.cancel();
        }
        if let Some(queue) = self.outbound.take() {
            queue.close();
        }
    }

    fn next_seq(&mut self) -> u16 {
        let seq = self.out_seq;
        self.out_seq = self.out_seq.wrapping_add(1);
        seq
    }

    pub(crate) fn stats_snapshot(&self) -> Vec<u32> {
        vec![
            u32::try_from(self.symbols.nodes.len()).unwrap_or(u32::MAX),
            self.telemetry_frames_applied,
            self.telemetry_poses_applied,
            self.telemetry_datagrams_rx,
        ]
    }

    pub(crate) fn enqueue_subscribe(
        &mut self,
        board_id: Option<String>,
        source_ids: Option<Vec<String>>,
        params: Option<Vec<(String, String)>>,
        remote_room_id: Option<String>,
    ) -> Result<(), String> {
        {
            let mut desired = self.desired_sub.borrow_mut();
            if let Some(b) = board_id {
                desired.board_id = (!b.trim().is_empty()).then_some(b);
            }
            if let Some(s) = source_ids {
                desired.source_ids = s;
            }
            if let Some(p) = params {
                desired.params = p;
            }
            if let Some(r) = remote_room_id {
                desired.remote_room_id = (!r.trim().is_empty()).then_some(r);
            }
        }
        let dtdf = {
            let desired = self.desired_sub.borrow();
            encode_realtime_subscribe(
                desired.board_id.as_deref(),
                &desired.source_ids,
                &desired.params,
                desired.remote_room_id.as_deref(),
            )
        };
        let seq = self.next_seq();
        let frame = encode_dtrt_frame(DtrtLane::Control, seq, 0, &dtdf, false)
            .map_err(|err| err.to_string())?;
        if let Some(queue) = self.outbound.as_ref() {
            let _ = queue.push(frame, true);
        }
        Ok(())
    }

    pub(crate) fn enqueue_control_action(
        &mut self,
        request_id: &str,
        action: &str,
        source_id: Option<&str>,
        target_id: Option<&str>,
        payload_json: Option<&str>,
    ) -> Result<(), String> {
        let Some(queue) = self.outbound.clone() else {
            return Err("realtime transport is not connected".to_owned());
        };
        let dtdf =
            encode_control_action_request(request_id, action, source_id, target_id, payload_json);
        let seq = self.next_seq();
        let frame = encode_dtrt_frame(DtrtLane::Writeback, seq, 0, &dtdf, false)
            .map_err(|err| err.to_string())?;
        if !queue.push(frame, false) {
            return Err("realtime transport is closed".to_owned());
        }
        Ok(())
    }

    pub(crate) fn enqueue_remote_room(
        &mut self,
        room_id: &str,
        role: &str,
        payload_json: &str,
    ) -> Result<(), String> {
        let Some(queue) = self.outbound.clone() else {
            return Err("realtime transport is not connected".to_owned());
        };
        let now_ms = Date::now().max(0.0) as u64;
        let dtdf = encode_remote_room_frame(room_id, role, now_ms, payload_json);
        let seq = self.next_seq();
        let frame = encode_dtrt_frame(DtrtLane::RemoteRoom, seq, 0, &dtdf, false)
            .map_err(|err| err.to_string())?;
        if !queue.push(frame, false) {
            return Err("realtime transport is closed".to_owned());
        }
        Ok(())
    }

    pub(crate) fn register_symbols_from_dtdf(&mut self, dtdf_bytes: &[u8]) -> Result<u32, String> {
        let env = verify_dtdf_envelope(dtdf_bytes).map_err(|err| err.to_string())?;
        self.register_symbols_from_env(env)
    }

    fn register_symbols_from_env(
        &mut self,
        env: df_wire::DataFeedEnvelope<'_>,
    ) -> Result<u32, String> {
        if env.kind() != df_wire::DataFeedKind::SymbolDictionaryFrame {
            return Err("expected SymbolDictionaryFrame DTDF envelope".to_owned());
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
                        self.symbols
                            .nodes
                            .insert(entry.hash(), (slot, entry.symbol().to_owned()));
                        count = count.saturating_add(1);
                    }
                    df_wire::SymbolKind::Metric => {
                        self.symbols
                            .metrics
                            .insert(entry.hash(), entry.symbol().to_owned());
                        count = count.saturating_add(1);
                    }
                    df_wire::SymbolKind::State => {
                        let low32 = u32::try_from(entry.hash() & 0xffff_ffff).unwrap_or(0);
                        if low32 != 0 {
                            self.symbols.states.insert(low32, entry.symbol().to_owned());
                            count = count.saturating_add(1);
                        }
                    }
                    _ => {}
                }
            }
        }
        Ok(count)
    }

    /// Applies a verified `TwinTelemetryFrame` directly to `surface`, routing state hashes to
    /// `switch_node_state` and coalescing metric samples into `self.telemetry_map` for 1–10Hz
    /// Lua flushing (preventing 64-slot queue overflow at 60Hz).
    pub(crate) fn apply_telemetry_frame(
        &mut self,
        surface: &mut TwinSurfaceState,
        dtdf_bytes: &[u8],
    ) -> Result<u32, String> {
        let env = verify_dtdf_envelope(dtdf_bytes).map_err(|err| err.to_string())?;
        self.apply_telemetry_env(surface, env)
    }

    fn apply_telemetry_env(
        &mut self,
        surface: &mut TwinSurfaceState,
        env: df_wire::DataFeedEnvelope<'_>,
    ) -> Result<u32, String> {
        if env.kind() != df_wire::DataFeedKind::TwinTelemetryFrame {
            return Err("expected TwinTelemetryFrame DTDF envelope".to_owned());
        }
        let frame = env
            .twin_telemetry()
            .ok_or_else(|| "missing twin_telemetry payload".to_owned())?;

        let mask = NODE_PATCH_POSITION
            | NODE_PATCH_ROTATION_DEG
            | NODE_PATCH_SCALE
            | NODE_PATCH_VISIBLE
            | NODE_PATCH_OPACITY;
        for patches in self.by_slot_scratch.values_mut() {
            patches.clear();
        }
        if self.by_slot_scratch.len() > 64 {
            self.by_slot_scratch.clear();
        }
        self.state_switches_scratch.clear();
        let mut applied = 0_u32;

        if let Some(poses) = frame.poses() {
            for pose in poses.iter() {
                let node_hash = pose.node_hash();
                let Some((slot_id, node_id)) = self.symbols.nodes.get(&node_hash) else {
                    continue;
                };
                let raw_flags = pose.patch_mask();
                let patch_flags = raw_flags & mask;
                if patch_flags != 0 {
                    self.by_slot_scratch
                        .entry_ref(slot_id.as_str())
                        .or_default()
                        .push(NodeLivePatch {
                            node_id: node_id.clone(),
                            flags: patch_flags,
                            position: [pose.pos_x(), pose.pos_y(), pose.pos_z()],
                            rotation_deg: [pose.rot_x(), pose.rot_y(), pose.rot_z()],
                            scale: [pose.scale_x(), pose.scale_y(), pose.scale_z()],
                            visible: (raw_flags & NODE_PATCH_VISIBLE_VALUE) != 0,
                            opacity: pose.opacity(),
                        });
                }
                let state_low32 = pose.state_hash_low32();
                if state_low32 != 0
                    && self.symbols.states.contains_key(&state_low32)
                    && self.last_state_by_node.get(&node_hash).copied() != Some(state_low32)
                {
                    self.state_switches_scratch.push((node_hash, state_low32));
                }
            }
        }

        for (slot_id, patches) in &self.by_slot_scratch {
            if patches.is_empty() {
                continue;
            }
            if let Ok(n) = surface.patch_3d_nodes(slot_id, patches) {
                applied = applied.saturating_add(n);
            }
        }
        for (node_hash, state_low32) in self.state_switches_scratch.drain(..) {
            if self.last_state_by_node.get(&node_hash).copied() == Some(state_low32) {
                continue;
            }
            let Some((slot_id, node_id)) = self.symbols.nodes.get(&node_hash) else {
                continue;
            };
            let Some(state_name) = self.symbols.states.get(&state_low32) else {
                continue;
            };
            if surface
                .switch_node_state(slot_id, node_id, state_name)
                .is_ok()
            {
                self.last_state_by_node.insert(node_hash, state_low32);
                applied = applied.saturating_add(1);
            }
        }

        if let Some(metrics) = frame.metrics()
            && !metrics.is_empty()
        {
            self.latest_elapsed_sec = frame.timestamp_ms() as f64 / 1000.0;
            for metric in metrics.iter() {
                let Some((_, node_id)) = self.symbols.nodes.get(&metric.node_hash()) else {
                    continue;
                };
                let Some(metric_name) = self.symbols.metrics.get(&metric.metric_hash()) else {
                    continue;
                };
                let key = (metric.node_hash(), metric.metric_hash());
                let val = metric.value();
                let ts_ms = metric.timestamp_ms() as f64;
                self.telemetry_buf.upsert_capped(
                    key,
                    MAX_COALESCED_METRICS,
                    |sample| {
                        if sample.node_id != *node_id {
                            sample.node_id.clone_from(node_id);
                        }
                        if sample.metric != *metric_name {
                            sample.metric.clone_from(metric_name);
                        }
                        sample.value = Some(val);
                        sample.text = None;
                        sample.timestamp_ms = ts_ms;
                    },
                    || TelemetrySample {
                        node_id: node_id.clone(),
                        metric: metric_name.clone(),
                        value: Some(val),
                        text: None,
                        timestamp_ms: ts_ms,
                    },
                );
            }
        }
        self.telemetry_frames_applied = self.telemetry_frames_applied.saturating_add(1);
        self.telemetry_poses_applied = self.telemetry_poses_applied.saturating_add(applied);
        Ok(applied)
    }

    /// Flushes coalesced telemetry into the attached Lua worker if the 1–10Hz interval elapsed.
    pub(crate) fn flush_telemetry_if_due(&mut self, lua_handle: &ScriptRuntimeHandle, now_ms: f64) {
        if self.telemetry_buf.is_empty() {
            return;
        }
        if self.last_flush_ms > 0.0 && (now_ms - self.last_flush_ms) < self.flush_interval_ms {
            return;
        }
        let dt_sec = if self.last_flush_ms > 0.0 {
            ((now_ms - self.last_flush_ms) / 1000.0).clamp(0.0, 2.0) as f32
        } else {
            0.0
        };
        let next_seq = self.tick_seq.saturating_add(1);
        let elapsed_sec = self.latest_elapsed_sec;
        if self.telemetry_buf.flush_with(|samples| {
            let mut input = ScriptInput::TickBatch(TickBatchSnapshot {
                tick_seq: next_seq,
                dt_sec,
                elapsed_sec,
                nodes: Vec::new(),
                telemetry: std::mem::take(samples),
                events: Vec::new(),
            });
            let sent = lua_handle.try_send_ref(&input).is_ok();
            if let ScriptInput::TickBatch(batch) = &mut input {
                *samples = std::mem::take(&mut batch.telemetry);
            }
            sent
        }) {
            self.tick_seq = next_seq;
        }
        // Always advance the timer so a temporarily full queue waits one interval instead of spinning.
        self.last_flush_ms = now_ms;
    }
}

pub(crate) struct ConnectRealtimeArgs {
    pub(crate) ws_url: String,
    pub(crate) wt_url: Option<String>,
    pub(crate) cert_sha256_hex: Option<String>,
    pub(crate) slug: String,
    pub(crate) revision: Option<String>,
    pub(crate) guest_token: Option<String>,
    pub(crate) board_id: Option<String>,
    pub(crate) source_ids: Vec<String>,
    pub(crate) params: Vec<(String, String)>,
    pub(crate) remote_room_id: Option<String>,
    pub(crate) on_frame: Option<Function>,
    pub(crate) on_status: Option<Function>,
}

enum SessionEnd {
    Disconnected { established: bool },
    FatalAuthError(String),
    FatalTerminalError(String),
}

fn emit_status(on_status: Option<&Function>, state: &str, transport: &str, detail: &str) {
    if let Some(cb) = on_status {
        let _ = cb.call3(
            &JsValue::NULL,
            &JsValue::from_str(state),
            &JsValue::from_str(transport),
            &JsValue::from_str(detail),
        );
    }
}

pub(crate) fn spawn_wasm_realtime(
    surface: Rc<RefCell<TwinSurfaceState>>,
    rt_state: SharedRealtimeState,
    args: ConnectRealtimeArgs,
) {
    let cancel = CancelSignal::default();
    let outbound = LocalOutboundQueue::default();
    let desired_sub = {
        let mut guard = rt_state.borrow_mut();
        guard.cancel_connection();
        guard.active_cancel = Some(cancel.clone());
        guard.outbound = Some(outbound.clone());
        {
            let mut desired = guard.desired_sub.borrow_mut();
            desired.board_id = args.board_id.clone();
            desired.source_ids = args.source_ids.clone();
            desired.params = args.params.clone();
            desired.remote_room_id = args.remote_room_id.clone();
        }
        Rc::clone(&guard.desired_sub)
    };

    let resolved_ws_url = resolve_ws_url(&args.ws_url);

    spawn_local(async move {
        let cursors = Rc::new(RefCell::new(CursorTracker::default()));
        let mut attempt: usize = 0;
        let mut fatal_stopped = false;

        while !cancel.is_cancelled() {
            cursors.borrow_mut().last_telemetry_low16 = None;
            outbound.clear_pending_subscribes();
            emit_status(
                args.on_status.as_ref(),
                if attempt == 0 {
                    "connecting"
                } else {
                    "reconnecting"
                },
                "none",
                "",
            );

            let (hello_frame, sub_frame) = build_handshake_frames(
                &args.slug,
                args.revision.as_deref(),
                args.guest_token.as_deref(),
                &desired_sub.borrow(),
                &mut cursors.borrow_mut(),
            );
            let Some(hello_frame) = hello_frame else {
                return;
            };

            let mut attempt_established = false;

            if let Some(wt_url) = args
                .wt_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let target = append_slug_query(wt_url, &args.slug);
                if let Some(session) =
                    try_connect_wt_with_timeout(&target, args.cert_sha256_hex.as_deref(), &cancel)
                        .await
                {
                    match run_wt_loop(
                        session,
                        hello_frame.clone(),
                        sub_frame.clone(),
                        outbound.clone(),
                        Rc::clone(&cursors),
                        Rc::clone(&surface),
                        Rc::clone(&rt_state),
                        args.on_frame.clone(),
                        args.on_status.clone(),
                        cancel.clone(),
                    )
                    .await
                    {
                        SessionEnd::FatalAuthError(msg) => {
                            emit_status(
                                args.on_status.as_ref(),
                                "auth_error",
                                "webtransport",
                                &msg,
                            );
                            fatal_stopped = true;
                        }
                        SessionEnd::FatalTerminalError(msg) => {
                            emit_status(args.on_status.as_ref(), "error", "webtransport", &msg);
                            fatal_stopped = true;
                        }
                        SessionEnd::Disconnected { established } => {
                            attempt_established = established;
                        }
                    }
                }
            }

            if fatal_stopped || cancel.is_cancelled() {
                break;
            }

            if !attempt_established {
                match run_ws_loop(
                    &resolved_ws_url,
                    hello_frame,
                    sub_frame,
                    outbound.clone(),
                    Rc::clone(&cursors),
                    Rc::clone(&surface),
                    Rc::clone(&rt_state),
                    args.on_frame.clone(),
                    args.on_status.clone(),
                    cancel.clone(),
                )
                .await
                {
                    SessionEnd::FatalAuthError(msg) => {
                        emit_status(args.on_status.as_ref(), "auth_error", "websocket", &msg);
                        fatal_stopped = true;
                        break;
                    }
                    SessionEnd::FatalTerminalError(msg) => {
                        emit_status(args.on_status.as_ref(), "error", "websocket", &msg);
                        fatal_stopped = true;
                        break;
                    }
                    SessionEnd::Disconnected { established } => {
                        attempt_established = established;
                    }
                }
            }

            if cancel.is_cancelled() {
                break;
            }

            if attempt_established {
                attempt = 0;
            }
            let base_ms = RECONNECT_BACKOFF_MS[attempt.min(RECONNECT_BACKOFF_MS.len() - 1)];
            let jitter = (Math::random() * f64::from(base_ms) * 0.25) as i32;
            attempt = attempt.saturating_add(1);
            emit_status(args.on_status.as_ref(), "reconnecting", "none", "");
            let sleep_fut = CancelableTimer::new(base_ms + jitter);
            let cancel_fut = cancel.cancelled();
            let _ = futures_util::future::select(sleep_fut, cancel_fut).await;
        }

        if !fatal_stopped && !cancel.is_cancelled() {
            emit_status(args.on_status.as_ref(), "closed", "none", "");
        }
    });
}

fn resolve_ws_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.starts_with("ws://") || trimmed.starts_with("wss://") {
        return trimmed.to_owned();
    }
    if let Some(rest) = trimmed.strip_prefix("https://") {
        return format!("wss://{rest}");
    }
    if let Some(rest) = trimmed.strip_prefix("http://") {
        return format!("ws://{rest}");
    }
    if let Some(window) = web_sys::window() {
        let loc = window.location();
        if let (Ok(proto), Ok(host)) = (loc.protocol(), loc.host()) {
            let ws_proto = if proto == "https:" { "wss:" } else { "ws:" };
            let path = if trimmed.starts_with('/') {
                trimmed.to_owned()
            } else {
                format!("/{trimmed}")
            };
            return format!("{ws_proto}//{host}{path}");
        }
    }
    trimmed.to_owned()
}

fn build_handshake_frames(
    slug: &str,
    revision: Option<&str>,
    guest_token: Option<&str>,
    desired: &DesiredSubscription,
    cursors: &mut CursorTracker,
) -> (Option<Vec<u8>>, Option<Vec<u8>>) {
    let table_seqs: Vec<(String, u64)> = cursors
        .last_table_seqs
        .iter()
        .map(|(k, v)| (k.clone(), *v))
        .collect();
    let hello = encode_realtime_hello(&RealtimeHelloInput {
        slug,
        revision,
        board_id: desired.board_id.as_deref(),
        client_kind: Some("wasm"),
        guest_password: guest_token,
        params: &desired.params,
        last_table_seqs: &table_seqs,
        last_telemetry_seq: cursors.last_telemetry_seq,
    });
    let hello_seq = cursors.next_out_seq();
    let hello_frame = encode_dtrt_frame(DtrtLane::Control, hello_seq, 0, &hello, false).ok();

    let sub_frame = if desired.is_non_empty() {
        let sub = encode_realtime_subscribe(
            desired.board_id.as_deref(),
            &desired.source_ids,
            &desired.params,
            desired.remote_room_id.as_deref(),
        );
        let sub_seq = cursors.next_out_seq();
        encode_dtrt_frame(DtrtLane::Control, sub_seq, 0, &sub, false).ok()
    } else {
        None
    };

    (hello_frame, sub_frame)
}

fn append_slug_query(wt_url: &str, slug: &str) -> String {
    if wt_url.contains("slug=") {
        return wt_url.to_owned();
    }
    let sep = if wt_url.contains('?') { '&' } else { '?' };
    let encoded: String = url::form_urlencoded::byte_serialize(slug.as_bytes()).collect();
    format!("{wt_url}{sep}slug={encoded}")
}

async fn try_connect_wt_with_timeout(
    wt_url: &str,
    cert_sha256_hex: Option<&str>,
    cancel: &CancelSignal,
) -> Option<web_transport_wasm::Session> {
    if cancel.is_cancelled() {
        return None;
    }
    let parsed_url = url::Url::parse(wt_url).ok()?;
    let builder =
        web_transport_wasm::ClientBuilder::new().with_protocols([REALTIME_WS_SUBPROTOCOL]);
    let client = if let Some(fp_hex) = cert_sha256_hex.map(str::trim).filter(|s| !s.is_empty())
        && let Ok(fp_bytes) = hex::decode(fp_hex)
        && fp_bytes.len() == 32
    {
        builder.with_server_certificate_hashes(vec![fp_bytes])
    } else {
        builder.with_system_roots()
    };

    #[derive(Default)]
    struct RaceSlot {
        result: Option<Option<web_transport_wasm::Session>>,
        timed_out: bool,
        waker: Option<Waker>,
    }

    let slot = Rc::new(RefCell::new(RaceSlot::default()));
    let slot_spawn = Rc::clone(&slot);
    spawn_local(async move {
        let connected = client.connect(parsed_url).await.ok();
        let waker = {
            let mut guard = slot_spawn.borrow_mut();
            if guard.timed_out {
                if let Some(session) = connected {
                    session.close(0, "connect timed out");
                }
                return;
            }
            guard.result = Some(connected);
            guard.waker.take()
        };
        if let Some(waker) = waker {
            waker.wake();
        }
    });

    let wait_slot = Rc::clone(&slot);
    let connect_fut = futures_util::future::poll_fn(move |cx| {
        let mut guard = wait_slot.borrow_mut();
        if let Some(res) = guard.result.take() {
            return Poll::Ready(res);
        }
        guard.waker = Some(cx.waker().clone());
        Poll::Pending
    });
    let timer_fut = CancelableTimer::new(WT_RACE_TIMEOUT_MS);
    let cancel_fut = cancel.cancelled();
    let stop_fut = futures_util::future::select(timer_fut, cancel_fut);
    match futures_util::future::select(connect_fut, stop_fut).await {
        Either::Left((Some(session), _)) if !cancel.is_cancelled() => Some(session),
        Either::Left((Some(session), _)) => {
            session.close(0, "cancelled");
            None
        }
        _ => {
            slot.borrow_mut().timed_out = true;
            None
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_wt_loop(
    session: web_transport_wasm::Session,
    hello_frame: Vec<u8>,
    sub_frame: Option<Vec<u8>>,
    outbound: LocalOutboundQueue,
    cursors: Rc<RefCell<CursorTracker>>,
    surface: Rc<RefCell<TwinSurfaceState>>,
    rt_state: SharedRealtimeState,
    on_frame: Option<Function>,
    on_status: Option<Function>,
    cancel: CancelSignal,
) -> SessionEnd {
    let open_res = {
        let open_fut = Box::pin(session.open_bi());
        let stop_fut = futures_util::future::select(
            CancelableTimer::new(WT_OPEN_BI_TIMEOUT_MS),
            cancel.cancelled(),
        );
        match futures_util::future::select(open_fut, stop_fut).await {
            Either::Left((Ok(pair), _)) if !cancel.is_cancelled() => Some(pair),
            _ => None,
        }
    };
    let Some((mut send, mut recv)) = open_res else {
        session.close(1, "open_bi failed");
        return SessionEnd::Disconnected { established: false };
    };
    if send.write(&hello_frame).await.is_err() {
        session.close(1, "hello write failed");
        return SessionEnd::Disconnected { established: false };
    }
    if let Some(sub) = sub_frame
        && send.write(&sub).await.is_err()
    {
        session.close(1, "subscribe write failed");
        return SessionEnd::Disconnected { established: false };
    }

    let loop_done = Rc::new(Cell::new(false));
    let dg_session = session.clone();
    let dg_surface = Rc::clone(&surface);
    let dg_rt = Rc::clone(&rt_state);
    let dg_cursors = Rc::clone(&cursors);
    let dg_cancel = cancel.clone();
    let dg_done = Rc::clone(&loop_done);
    spawn_local(async move {
        while !dg_cancel.is_cancelled() && !dg_done.get() {
            let Ok(dg) = dg_session.recv_datagram().await else {
                break;
            };
            if let Ok((hdr, body)) = decode_dtrt_frame(&dg) {
                {
                    let mut st = dg_rt.borrow_mut();
                    st.telemetry_datagrams_rx = st.telemetry_datagrams_rx.saturating_add(1);
                }
                if hdr.lane == DtrtLane::Telemetry3d
                    && (hdr.flags & DTRT_FLAG_DROP_ELIGIBLE) != 0
                    && !dg_cursors
                        .borrow_mut()
                        .record_telemetry_low16(hdr.seq_low16)
                {
                    continue;
                }
                let _ = handle_incoming_dtdf(
                    &dg_surface,
                    &dg_rt,
                    &dg_cursors,
                    None,
                    None,
                    "webtransport",
                    &body,
                );
            }
        }
    });

    let write_done = Rc::clone(&loop_done);
    let write_cancel = cancel.clone();
    let write_cursors = Rc::clone(&cursors);
    let write_outbound = outbound.clone();
    let write_session = session.clone();
    spawn_local(async move {
        let mut hb_timer = CancelableTimer::new(HEARTBEAT_INTERVAL_MS);
        while !write_cancel.is_cancelled() && !write_done.get() {
            let out_fut = Box::pin(write_outbound.next_until(&write_cancel, &write_done));
            match futures_util::future::select(out_fut, &mut hb_timer).await {
                Either::Left((Some(frame), _)) => {
                    if send.write(&frame).await.is_err() {
                        write_done.set(true);
                        write_session.close(1, "write failed");
                        break;
                    }
                }
                Either::Left((None, _)) => break,
                Either::Right(((), _)) => {
                    hb_timer = CancelableTimer::new(HEARTBEAT_INTERVAL_MS);
                    if write_cancel.is_cancelled() || write_done.get() {
                        break;
                    }
                    let hb_frame = {
                        let mut c = write_cursors.borrow_mut();
                        c.heartbeat_nonce = c.heartbeat_nonce.wrapping_add(1);
                        let nonce = c.heartbeat_nonce;
                        let seq = c.next_out_seq();
                        let hb =
                            encode_realtime_heartbeat(nonce, Date::now().max(0.0) as u64, 0, false);
                        encode_dtrt_frame(DtrtLane::Control, seq, 0, &hb, false).ok()
                    };
                    if let Some(frame) = hb_frame
                        && send.write(&frame).await.is_err()
                    {
                        write_done.set(true);
                        write_session.close(1, "heartbeat write failed");
                        break;
                    }
                }
            }
        }
    });

    let mut established = false;
    let mut read_buf: Vec<u8> = Vec::with_capacity(4096);
    let mut fatal_auth: Option<String> = None;
    let mut fatal_terminal: Option<String> = None;

    while !cancel.is_cancelled() {
        let read_fut = futures_util::future::poll_fn(|cx| recv.poll_read_chunk(cx, 16 * 1024));
        let cancel_fut = cancel.cancelled();
        let chunk = match futures_util::future::select(read_fut, cancel_fut).await {
            Either::Left((Ok(Some(chunk)), _)) => chunk,
            _ => break,
        };
        if read_buf.len().saturating_add(chunk.len()) > MAX_STREAM_BUFFER_BYTES {
            break;
        }
        read_buf.extend_from_slice(&chunk);
        let mut offset = 0usize;
        let mut bad_frame = false;
        loop {
            match decode_dtrt_stream_prefix(&read_buf[offset..]) {
                Ok(Some(frame)) => {
                    let lane = frame.header.lane;
                    let flags = frame.header.flags;
                    let seq_low16 = frame.header.seq_low16;
                    let payload = frame.payload.into_owned();
                    offset += frame.consumed;
                    if lane == DtrtLane::Telemetry3d
                        && (flags & DTRT_FLAG_DROP_ELIGIBLE) != 0
                        && !cursors.borrow_mut().record_telemetry_low16(seq_low16)
                    {
                        continue;
                    }
                    match handle_incoming_dtdf(
                        &surface,
                        &rt_state,
                        &cursors,
                        on_frame.as_ref(),
                        on_status.as_ref(),
                        "webtransport",
                        &payload,
                    ) {
                        IncomingOutcome::Welcome => established = true,
                        IncomingOutcome::FatalAuth(msg) => {
                            fatal_auth = Some(msg);
                            break;
                        }
                        IncomingOutcome::FatalTerminal(msg) => {
                            fatal_terminal = Some(msg);
                            break;
                        }
                        IncomingOutcome::Normal => {}
                    }
                }
                Ok(None) => break,
                Err(_) => {
                    bad_frame = true;
                    break;
                }
            }
        }
        if offset > 0 {
            read_buf.drain(..offset);
        }
        if bad_frame || fatal_auth.is_some() || fatal_terminal.is_some() {
            break;
        }
    }

    loop_done.set(true);
    outbound.wake();
    session.close(0, "closed");
    if let Some(msg) = fatal_auth {
        SessionEnd::FatalAuthError(msg)
    } else if let Some(msg) = fatal_terminal {
        SessionEnd::FatalTerminalError(msg)
    } else {
        SessionEnd::Disconnected { established }
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_ws_loop(
    ws_url: &str,
    hello_frame: Vec<u8>,
    sub_frame: Option<Vec<u8>>,
    outbound: LocalOutboundQueue,
    cursors: Rc<RefCell<CursorTracker>>,
    surface: Rc<RefCell<TwinSurfaceState>>,
    rt_state: SharedRealtimeState,
    on_frame: Option<Function>,
    on_status: Option<Function>,
    cancel: CancelSignal,
) -> SessionEnd {
    let connect_fut = Box::pin(tokio_tungstenite_wasm::connect_with_protocols(
        ws_url,
        &[REALTIME_WS_SUBPROTOCOL],
    ));
    let cancel_fut = cancel.cancelled();
    let ws = match futures_util::future::select(connect_fut, cancel_fut).await {
        Either::Left((Ok(ws), _)) if !cancel.is_cancelled() => ws,
        _ => return SessionEnd::Disconnected { established: false },
    };
    let (mut ws_sink, mut ws_stream) = ws.split();
    if ws_sink
        .send(WsMessage::Binary(hello_frame.into()))
        .await
        .is_err()
    {
        return SessionEnd::Disconnected { established: false };
    }
    if let Some(sub) = sub_frame
        && ws_sink.send(WsMessage::Binary(sub.into())).await.is_err()
    {
        return SessionEnd::Disconnected { established: false };
    }

    let loop_done = Cell::new(false);
    let mut established = false;
    let mut fatal_auth: Option<String> = None;
    let mut fatal_terminal: Option<String> = None;
    let mut hb_timer = CancelableTimer::new(HEARTBEAT_INTERVAL_MS);

    while !cancel.is_cancelled() {
        let in_fut = ws_stream.next();
        let out_fut = Box::pin(outbound.next_until(&cancel, &loop_done));
        let send_or_hb = futures_util::future::select(out_fut, &mut hb_timer);

        match futures_util::future::select(in_fut, send_or_hb).await {
            Either::Left((Some(Ok(msg)), _)) => match msg {
                WsMessage::Binary(bin) => {
                    if let Ok((hdr, body)) = decode_dtrt_frame(&bin) {
                        if hdr.lane == DtrtLane::Telemetry3d
                            && (hdr.flags & DTRT_FLAG_DROP_ELIGIBLE) != 0
                            && !cursors.borrow_mut().record_telemetry_low16(hdr.seq_low16)
                        {
                            continue;
                        }
                        match handle_incoming_dtdf(
                            &surface,
                            &rt_state,
                            &cursors,
                            on_frame.as_ref(),
                            on_status.as_ref(),
                            "websocket",
                            &body,
                        ) {
                            IncomingOutcome::Welcome => established = true,
                            IncomingOutcome::FatalAuth(msg) => {
                                fatal_auth = Some(msg);
                                break;
                            }
                            IncomingOutcome::FatalTerminal(msg) => {
                                fatal_terminal = Some(msg);
                                break;
                            }
                            IncomingOutcome::Normal => {}
                        }
                    }
                }
                WsMessage::Close(_) => break,
                _ => {}
            },
            Either::Left((Some(Err(_)) | None, _)) => break,
            Either::Right((Either::Left((Some(frame), _)), _)) => {
                if ws_sink.send(WsMessage::Binary(frame.into())).await.is_err() {
                    break;
                }
            }
            Either::Right((Either::Left((None, _)), _)) => break,
            Either::Right((Either::Right(((), _)), _)) => {
                hb_timer = CancelableTimer::new(HEARTBEAT_INTERVAL_MS);
                let hb_frame = {
                    let mut c = cursors.borrow_mut();
                    c.heartbeat_nonce = c.heartbeat_nonce.wrapping_add(1);
                    let nonce = c.heartbeat_nonce;
                    let seq = c.next_out_seq();
                    let hb =
                        encode_realtime_heartbeat(nonce, Date::now().max(0.0) as u64, 0, false);
                    encode_dtrt_frame(DtrtLane::Control, seq, 0, &hb, false).ok()
                };
                if let Some(frame) = hb_frame
                    && ws_sink.send(WsMessage::Binary(frame.into())).await.is_err()
                {
                    break;
                }
            }
        }
    }

    loop_done.set(true);
    let _ = ws_sink.close().await;
    if let Some(msg) = fatal_auth {
        SessionEnd::FatalAuthError(msg)
    } else if let Some(msg) = fatal_terminal {
        SessionEnd::FatalTerminalError(msg)
    } else {
        SessionEnd::Disconnected { established }
    }
}

enum IncomingOutcome {
    Normal,
    Welcome,
    FatalAuth(String),
    FatalTerminal(String),
}

fn handle_incoming_dtdf(
    surface: &Rc<RefCell<TwinSurfaceState>>,
    rt_state: &SharedRealtimeState,
    cursors: &Rc<RefCell<CursorTracker>>,
    on_frame: Option<&Function>,
    on_status: Option<&Function>,
    transport: &str,
    dtdf_bytes: &[u8],
) -> IncomingOutcome {
    let Ok(env) = verify_dtdf_envelope(dtdf_bytes) else {
        return IncomingOutcome::Normal;
    };
    match env.kind() {
        df_wire::DataFeedKind::SymbolDictionaryFrame => {
            let _ = rt_state.borrow_mut().register_symbols_from_env(env);
            IncomingOutcome::Normal
        }
        df_wire::DataFeedKind::TwinTelemetryFrame => {
            let has_metrics = env
                .twin_telemetry()
                .and_then(|t| t.metrics())
                .is_some_and(|m| !m.is_empty());
            if let Some(t) = env.twin_telemetry() {
                let mut c = cursors.borrow_mut();
                c.last_telemetry_seq = c.last_telemetry_seq.max(t.sequence());
            }
            let applied = {
                let mut surf = surface.borrow_mut();
                rt_state
                    .borrow_mut()
                    .apply_telemetry_env(&mut surf, env)
                    .unwrap_or(0)
            };
            if applied > 0 || has_metrics {
                crate::twin_canvas::wake_canvas_activity();
            }
            IncomingOutcome::Normal
        }
        df_wire::DataFeedKind::RealtimeHeartbeat => IncomingOutcome::Normal,
        df_wire::DataFeedKind::ColumnarTableFrame => {
            if let Some(tbl) = env.columnar_table() {
                let src = tbl.source_id();
                if !src.is_empty() {
                    let mut c = cursors.borrow_mut();
                    let entry = c.last_table_seqs.entry_ref(src).or_insert(0);
                    *entry = (*entry).max(tbl.sequence());
                }
            }
            forward_to_js(on_frame, dtdf_bytes);
            crate::twin_canvas::wake_canvas_activity();
            IncomingOutcome::Normal
        }
        df_wire::DataFeedKind::RealtimeWelcome => {
            let rev = env
                .realtime_welcome()
                .and_then(|w| w.server_revision())
                .unwrap_or("");
            emit_status(on_status, "connected", transport, rev);
            forward_to_js(on_frame, dtdf_bytes);
            IncomingOutcome::Welcome
        }
        df_wire::DataFeedKind::Error => {
            let msg = env.error_message().unwrap_or("").to_owned();
            forward_to_js(on_frame, dtdf_bytes);
            if msg.contains("invalid guest password") {
                IncomingOutcome::FatalAuth(msg)
            } else if msg.contains("too many authentication attempts")
                || msg.contains("publication link has expired")
                || msg.contains("published project not found")
                || msg.contains("slug mismatch")
            {
                IncomingOutcome::FatalTerminal(msg)
            } else {
                IncomingOutcome::Normal
            }
        }
        _ => {
            forward_to_js(on_frame, dtdf_bytes);
            IncomingOutcome::Normal
        }
    }
}

fn forward_to_js(on_frame: Option<&Function>, dtdf_bytes: &[u8]) {
    if let Some(cb) = on_frame {
        let arr = js_sys::Uint8Array::from(dtdf_bytes);
        let _ = cb.call1(&JsValue::NULL, &arr);
    }
}
