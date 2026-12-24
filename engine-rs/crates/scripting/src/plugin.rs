//! Platform-independent Bevy ECS plugin (`TwinScriptingPlugin`) implementing the
//! "Batch Snapshot Input + Async Channel + Command Queue Writeback" architecture.
//!
//! Notice: ZERO `web_sys` or `#[cfg(target_arch = "wasm32")]` platform logic appears in any Bevy
//! system here. All platform differences live exclusively behind [`crate::ScriptRuntimeHandle`].

use std::collections::VecDeque;

use bevy::{
    app::{App, FixedUpdate, Plugin, Update},
    ecs::{
        resource::Resource,
        schedule::{IntoScheduleConfigs, SystemSet},
        system::{Res, ResMut},
    },
    platform::collections::{HashMap, HashSet, hash_map::Entry},
    time::{Fixed, Time},
};

use crate::{
    protocol::{
        LuaScriptSource, NodeSnapshotEntry, SandboxPolicy, ScriptBackendKind, ScriptCommand,
        ScriptEventInput, ScriptInput, TelemetrySample, TickBatchSnapshot,
    },
    runtime::{ScriptBridgeError, ScriptRuntimeHandle},
};

/// System ordering set for [`TwinScriptingPlugin`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, SystemSet)]
pub enum ScriptingSystems {
    /// Flushes script load/policy/event control inputs in `Update`.
    ControlFlush,
    /// Dispatches downsampled `TickBatch` snapshots in `FixedUpdate` (1–10Hz).
    BatchDispatch,
    /// Drains asynchronous [`ScriptCommand`] outputs into [`ScriptCommandInbox`] in `Update`.
    CommandDrain,
}

/// Configuration for downsampled IoT / script batching and backpressure.
#[derive(Debug, Clone, PartialEq, Resource)]
pub struct ScriptSchedulerConfig {
    /// Fixed update frequency in Hz (clamped to `1.0..=10.0`, default `5.0`).
    pub fixed_hz: f64,
    /// Maximum unacknowledged tick batches permitted in flight before dropping stale ticks.
    pub max_in_flight_ticks: u32,
    /// Maximum commands drained from the background runtime per render frame.
    pub max_commands_per_frame: usize,
    /// When `true`, skips dispatching `FixedUpdate` ticks if no scripts are loaded.
    pub skip_when_no_scripts: bool,
}

impl Default for ScriptSchedulerConfig {
    fn default() -> Self {
        Self {
            fixed_hz: 5.0,
            max_in_flight_ticks: 2,
            max_commands_per_frame: 4_096,
            skip_when_no_scripts: true,
        }
    }
}

/// Runtime telemetry counters for the asynchronous Lua 5.4 script bridge.
#[derive(Debug, Clone, Default, PartialEq, Eq, Resource)]
pub struct ScriptRuntimeStats {
    /// Total `TickBatch` messages successfully dispatched off-thread.
    pub ticks_sent: u64,
    /// Total `BatchComplete` acknowledgements received from the worker.
    pub ticks_completed: u64,
    /// Ticks skipped because `in_flight_ticks >= max_in_flight_ticks` or channel was full.
    pub ticks_dropped_backpressure: u64,
    /// Total non-control [`ScriptCommand`] items drained into [`ScriptCommandInbox`].
    pub commands_received: u64,
    /// Total [`ScriptCommand::ScriptError`] faults observed.
    pub errors_received: u64,
    /// Execution time of the latest completed batch in microseconds.
    pub last_batch_elapsed_us: u32,
    /// Number of Lua scripts executed in the latest completed batch.
    pub last_executed_scripts: u32,
}

/// Bevy ECS resource holding the platform-abstracted `Sender<ScriptInput>` +
/// `Receiver<ScriptCommand>` bridge.
#[derive(Debug, Default, Resource)]
pub struct ScriptBridge {
    handle: Option<ScriptRuntimeHandle>,
    in_flight_ticks: u32,
    next_tick_seq: u64,
    active_script_ids: HashSet<String>,
}

impl ScriptBridge {
    /// Creates a bridge pre-attached to an existing [`ScriptRuntimeHandle`].
    #[must_use]
    pub fn with_handle(handle: ScriptRuntimeHandle) -> Self {
        Self {
            handle: Some(handle),
            in_flight_ticks: 0,
            next_tick_seq: 1,
            active_script_ids: HashSet::new(),
        }
    }

    /// Replaces the underlying [`ScriptRuntimeHandle`] (dropping any previous handle cleanly).
    pub fn attach(&mut self, handle: ScriptRuntimeHandle) {
        self.handle = Some(handle);
        self.in_flight_ticks = 0;
        self.next_tick_seq = 1;
        self.active_script_ids.clear();
    }

    /// Detaches and drops the active [`ScriptRuntimeHandle`], shutting down the worker cleanly.
    pub fn detach(&mut self) {
        self.handle = None;
        self.in_flight_ticks = 0;
        self.active_script_ids.clear();
    }

    /// Returns `true` if a background runtime handle is attached.
    #[must_use]
    pub const fn is_connected(&self) -> bool {
        self.handle.is_some()
    }

    /// Returns the active backend kind if connected.
    #[must_use]
    pub fn backend_kind(&self) -> Option<ScriptBackendKind> {
        self.handle.as_ref().map(ScriptRuntimeHandle::backend_kind)
    }

    /// Number of tick batches currently awaiting `BatchComplete` from the worker.
    #[must_use]
    pub const fn in_flight_ticks(&self) -> u32 {
        self.in_flight_ticks
    }

    /// Number of currently enabled Lua 5.4 scripts loaded into the runtime.
    #[must_use]
    pub fn active_script_count(&self) -> usize {
        self.active_script_ids.len()
    }

    /// Sends a [`ScriptInput`] directly through the non-blocking channel.
    ///
    /// # Errors
    /// Returns [`ScriptBridgeError::Disconnected`] when unattached or channel errors from the
    /// underlying runtime.
    pub fn try_send(&mut self, input: ScriptInput) -> Result<(), ScriptBridgeError> {
        let Some(handle) = self.handle.as_ref() else {
            return Err(ScriptBridgeError::Disconnected);
        };
        enum ActiveUpdate {
            None,
            Replace(Vec<String>),
            Remove(String),
            Clear,
        }
        let update = match &input {
            ScriptInput::LoadScripts { scripts } => ActiveUpdate::Replace(
                scripts
                    .iter()
                    .filter(|s| s.enabled)
                    .map(|s| s.id.clone())
                    .collect(),
            ),
            ScriptInput::UnloadScript { script_id } => ActiveUpdate::Remove(script_id.clone()),
            ScriptInput::ClearScripts | ScriptInput::Shutdown => ActiveUpdate::Clear,
            _ => ActiveUpdate::None,
        };
        handle.try_send(input)?;
        match update {
            ActiveUpdate::None => {}
            ActiveUpdate::Replace(ids) => {
                self.active_script_ids.clear();
                self.active_script_ids.extend(ids);
            }
            ActiveUpdate::Remove(id) => {
                self.active_script_ids.remove(&id);
            }
            ActiveUpdate::Clear => {
                self.active_script_ids.clear();
            }
        }
        Ok(())
    }

    /// Drains up to `max_count` pending [`ScriptCommand`] items without blocking.
    pub fn drain_commands(&self, max_count: usize, out: &mut Vec<ScriptCommand>) -> usize {
        let Some(handle) = self.handle.as_ref() else {
            return 0;
        };
        handle.drain_commands(max_count, out)
    }
}

/// Per-frame staging area where Bevy systems push batched node snapshots, high-frequency IoT
/// telemetry (coalesced by `(node_id, metric)`), discrete events, and script reload requests.
#[derive(Debug, Default, Resource)]
pub struct ScriptInputStaging {
    pending_controls: VecDeque<ScriptInput>,
    nodes: Vec<NodeSnapshotEntry>,
    telemetry_order: Vec<(String, String)>,
    telemetry_map: HashMap<(String, String), TelemetrySample>,
    pending_events: Vec<ScriptEventInput>,
    immediate_events: VecDeque<ScriptEventInput>,
}

impl ScriptInputStaging {
    /// Queues a [`SandboxPolicy`] update for the off-thread Lua 5.4 runtime.
    pub fn configure_sandbox(&mut self, policy: SandboxPolicy) {
        self.pending_controls
            .push_back(ScriptInput::ConfigureSandbox(policy));
    }

    /// Queues a full script set load/reload.
    pub fn load_scripts(&mut self, scripts: Vec<LuaScriptSource>) {
        self.pending_controls
            .push_back(ScriptInput::LoadScripts { scripts });
    }

    /// Queues unloading a single script by ID.
    pub fn unload_script(&mut self, script_id: impl Into<String>) {
        self.pending_controls.push_back(ScriptInput::UnloadScript {
            script_id: script_id.into(),
        });
    }

    /// Queues unloading all active scripts.
    pub fn clear_scripts(&mut self) {
        self.pending_controls.push_back(ScriptInput::ClearScripts);
    }

    /// Replaces the staged 3D node snapshot vector that will be shipped on the next `FixedUpdate`.
    pub fn set_node_snapshots(&mut self, nodes: Vec<NodeSnapshotEntry>) {
        self.nodes = nodes;
    }

    /// Coalesces a high-frequency IoT telemetry sample by `(node_id, metric)` so only the latest
    /// value per device metric crosses the boundary on the next downsampled tick.
    pub fn push_telemetry(&mut self, sample: TelemetrySample) {
        let key = (sample.node_id.clone(), sample.metric.clone());
        match self.telemetry_map.entry(key) {
            Entry::Occupied(mut occ) => {
                occ.insert(sample);
            }
            Entry::Vacant(vac) => {
                self.telemetry_order.push(vac.key().clone());
                vac.insert(sample);
            }
        }
    }

    /// Queues a discrete event to be delivered in the next batched tick snapshot.
    pub fn push_batched_event(&mut self, event: ScriptEventInput) {
        self.pending_events.push(event);
    }

    /// Queues a low-latency discrete event (e.g. 3D click) to flush immediately on the next
    /// `Update` pass without waiting for the fixed IoT tick cadence.
    pub fn push_immediate_event(&mut self, event: ScriptEventInput) {
        self.immediate_events.push_back(event);
    }

    fn clone_telemetry_batch(&self) -> Vec<TelemetrySample> {
        let mut out = Vec::with_capacity(self.telemetry_order.len());
        for key in &self.telemetry_order {
            if let Some(sample) = self.telemetry_map.get(key) {
                out.push(sample.clone());
            }
        }
        out
    }

    fn clear_telemetry_batch(&mut self) {
        self.telemetry_order.clear();
        self.telemetry_map.clear();
    }
}

#[derive(Debug, Default, Resource)]
struct ScriptTickAccumulator {
    elapsed_sec: f64,
}

/// Frame-buffered [`ScriptCommand`] queue drained from the background runtime during `Update`.
///
/// Downstream Bevy systems (such as `TwinSurfaceState` sync or UI alarm handlers) consume commands
/// from this resource without ever touching Lua or platform-specific channels.
#[derive(Debug, Default, Resource)]
pub struct ScriptCommandInbox {
    commands: Vec<ScriptCommand>,
}

impl ScriptCommandInbox {
    /// Returns the number of commands currently buffered.
    #[must_use]
    pub fn len(&self) -> usize {
        self.commands.len()
    }

    /// Returns `true` when no commands are buffered.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.commands.is_empty()
    }

    /// Borrows the currently buffered commands.
    #[must_use]
    pub fn as_slice(&self) -> &[ScriptCommand] {
        &self.commands
    }

    /// Drains all buffered commands, returning them to the caller.
    pub fn drain_all(&mut self) -> Vec<ScriptCommand> {
        std::mem::take(&mut self.commands)
    }

    /// Appends a command directly into the inbox (useful in tests or external adapters).
    pub fn push(&mut self, command: ScriptCommand) {
        self.commands.push(command);
    }
}

/// Cross-platform Bevy plugin driving decoupled Lua 5.4 script execution.
///
/// - `FixedUpdate` (1–10Hz): ships batched node snapshots + coalesced IoT telemetry via
///   [`ScriptBridge`].
/// - `Update`: flushes control/immediate-event messages and drains [`ScriptCommand`] results into
///   [`ScriptCommandInbox`].
#[derive(Debug, Default)]
pub struct TwinScriptingPlugin {
    /// Initial downsampled tick cadence and backpressure configuration.
    pub config: ScriptSchedulerConfig,
}

impl TwinScriptingPlugin {
    /// Creates a plugin configured with a custom `FixedUpdate` cadence in Hz (`1.0..=10.0`).
    #[must_use]
    pub fn with_fixed_hz(fixed_hz: f64) -> Self {
        Self {
            config: ScriptSchedulerConfig {
                fixed_hz: fixed_hz.clamp(1.0, 10.0),
                ..ScriptSchedulerConfig::default()
            },
        }
    }
}

impl Plugin for TwinScriptingPlugin {
    fn build(&self, app: &mut App) {
        let clamped_hz = self.config.fixed_hz.clamp(1.0, 10.0);
        let mut config = self.config.clone();
        config.fixed_hz = clamped_hz;

        // Avoid mutating Bevy's global `Time::<Fixed>` so physics / other FixedUpdate systems keep
        // their native cadence while `dispatch_script_tick_batch` downsamples cleanly via
        // `ScriptTickAccumulator`.
        app.insert_resource(config)
            .init_resource::<ScriptTickAccumulator>()
            .init_resource::<ScriptBridge>()
            .init_resource::<ScriptInputStaging>()
            .init_resource::<ScriptCommandInbox>()
            .init_resource::<ScriptRuntimeStats>()
            .add_systems(
                Update,
                (
                    flush_script_control_inputs.in_set(ScriptingSystems::ControlFlush),
                    drain_script_commands
                        .in_set(ScriptingSystems::CommandDrain)
                        .after(ScriptingSystems::ControlFlush),
                ),
            )
            .add_systems(
                FixedUpdate,
                dispatch_script_tick_batch.in_set(ScriptingSystems::BatchDispatch),
            );
    }
}

fn flush_script_control_inputs(
    config: Res<ScriptSchedulerConfig>,
    mut bridge: ResMut<ScriptBridge>,
    mut staging: ResMut<ScriptInputStaging>,
) {
    if !bridge.is_connected() {
        return;
    }
    while let Some(control) = staging.pending_controls.front().cloned() {
        match bridge.try_send(control) {
            Ok(()) => {
                staging.pending_controls.pop_front();
            }
            Err(ScriptBridgeError::ChannelFull) => break,
            Err(_) => {
                staging.pending_controls.pop_front();
                break;
            }
        }
    }
    if bridge.active_script_count() == 0 {
        // Prevent unbounded growth and stale event replay when no Lua scripts are active.
        staging.immediate_events.clear();
        if config.skip_when_no_scripts {
            staging.pending_events.clear();
        }
        return;
    }
    while let Some(ev) = staging.immediate_events.front().cloned() {
        match bridge.try_send(ScriptInput::DispatchEvent(ev)) {
            Ok(()) => {
                staging.immediate_events.pop_front();
            }
            Err(ScriptBridgeError::ChannelFull) => break,
            Err(_) => {
                staging.immediate_events.pop_front();
                break;
            }
        }
    }
}

fn dispatch_script_tick_batch(
    time: Res<Time>,
    fixed_time: Res<Time<Fixed>>,
    config: Res<ScriptSchedulerConfig>,
    mut accum: ResMut<ScriptTickAccumulator>,
    mut bridge: ResMut<ScriptBridge>,
    mut staging: ResMut<ScriptInputStaging>,
    mut stats: ResMut<ScriptRuntimeStats>,
) {
    if !bridge.is_connected() {
        return;
    }
    if config.skip_when_no_scripts && bridge.active_script_count() == 0 {
        accum.elapsed_sec = 0.0;
        return;
    }

    let hz = config.fixed_hz.clamp(1.0, 10.0);
    let interval_sec = 1.0 / hz;
    accum.elapsed_sec += fixed_time.delta_secs_f64();
    if accum.elapsed_sec + 1e-9 < interval_sec {
        return;
    }
    let dt_sec = accum.elapsed_sec.min(interval_sec * 2.0) as f32;

    if bridge.in_flight_ticks >= config.max_in_flight_ticks.max(1) {
        accum.elapsed_sec = 0.0;
        stats.ticks_dropped_backpressure = stats.ticks_dropped_backpressure.saturating_add(1);
        return;
    }

    let tick_seq = bridge.next_tick_seq.max(1);
    let batch = TickBatchSnapshot {
        tick_seq,
        dt_sec,
        elapsed_sec: time.elapsed_secs_f64(),
        nodes: staging.nodes.clone(),
        telemetry: staging.clone_telemetry_batch(),
        events: staging.pending_events.clone(),
    };

    match bridge.try_send(ScriptInput::TickBatch(batch)) {
        Ok(()) => {
            accum.elapsed_sec = (accum.elapsed_sec - interval_sec).clamp(0.0, interval_sec);
            staging.clear_telemetry_batch();
            staging.pending_events.clear();
            bridge.next_tick_seq = tick_seq.wrapping_add(1).max(1);
            bridge.in_flight_ticks = bridge.in_flight_ticks.saturating_add(1);
            stats.ticks_sent = stats.ticks_sent.saturating_add(1);
        }
        Err(ScriptBridgeError::ChannelFull) => {
            // Preserve staged telemetry and events for the next tick rather than dropping them.
            accum.elapsed_sec = interval_sec;
            stats.ticks_dropped_backpressure = stats.ticks_dropped_backpressure.saturating_add(1);
        }
        Err(_) => {
            accum.elapsed_sec = 0.0;
        }
    }
}

fn drain_script_commands(
    config: Res<ScriptSchedulerConfig>,
    mut bridge: ResMut<ScriptBridge>,
    mut inbox: ResMut<ScriptCommandInbox>,
    mut stats: ResMut<ScriptRuntimeStats>,
) {
    if !bridge.is_connected() {
        return;
    }
    let mut batch = Vec::new();
    bridge.drain_commands(config.max_commands_per_frame, &mut batch);
    for cmd in batch {
        match cmd {
            ScriptCommand::BatchComplete {
                elapsed_us,
                executed_scripts,
                ..
            } => {
                bridge.in_flight_ticks = bridge.in_flight_ticks.saturating_sub(1);
                stats.ticks_completed = stats.ticks_completed.saturating_add(1);
                stats.last_batch_elapsed_us = elapsed_us;
                stats.last_executed_scripts = executed_scripts;
            }
            ScriptCommand::ScriptError { .. } => {
                stats.errors_received = stats.errors_received.saturating_add(1);
                stats.commands_received = stats.commands_received.saturating_add(1);
                inbox.push(cmd);
            }
            other => {
                stats.commands_received = stats.commands_received.saturating_add(1);
                inbox.push(other);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn telemetry_staging_coalesces_in_place_preserving_first_insertion_order() {
        let mut staging = ScriptInputStaging::default();
        staging.push_telemetry(TelemetrySample {
            node_id: "n1".to_owned(),
            metric: "temp".to_owned(),
            value: Some(10.0),
            text: None,
            timestamp_ms: 1.0,
        });
        staging.push_telemetry(TelemetrySample {
            node_id: "n2".to_owned(),
            metric: "rpm".to_owned(),
            value: Some(500.0),
            text: None,
            timestamp_ms: 2.0,
        });
        // Overwrite first key: must preserve first-insertion order without duplicating keys.
        staging.push_telemetry(TelemetrySample {
            node_id: "n1".to_owned(),
            metric: "temp".to_owned(),
            value: Some(42.5),
            text: None,
            timestamp_ms: 3.0,
        });

        let batch = staging.clone_telemetry_batch();
        assert_eq!(batch.len(), 2);
        assert_eq!(batch[0].node_id, "n1");
        assert_eq!(batch[0].metric, "temp");
        assert_eq!(batch[0].value, Some(42.5));
        assert_eq!(batch[1].node_id, "n2");
        assert_eq!(batch[1].metric, "rpm");
        assert_eq!(batch[1].value, Some(500.0));

        staging.clear_telemetry_batch();
        assert!(staging.clone_telemetry_batch().is_empty());
    }
}
