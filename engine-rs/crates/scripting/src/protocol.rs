//! Platform-independent Command Pattern data structures shared by the Bevy ECS bridge,
//! the native `mlua` Lua 5.4 background worker, and the Web `Wasmoon` Worker.

use digitaltwin_scene::TwinExtensionScript;

/// Field bitmask selecting `position` updates in [`NodePatchCommand`].
pub const PATCH_POSITION: u32 = 1 << 0;
/// Field bitmask selecting `rotation_deg` updates in [`NodePatchCommand`].
pub const PATCH_ROTATION_DEG: u32 = 1 << 1;
/// Field bitmask selecting `scale` updates in [`NodePatchCommand`].
pub const PATCH_SCALE: u32 = 1 << 2;
/// Field bitmask selecting `visible` updates in [`NodePatchCommand`].
pub const PATCH_VISIBLE: u32 = 1 << 3;
/// Field bitmask selecting `opacity` updates in [`NodePatchCommand`].
pub const PATCH_OPACITY: u32 = 1 << 4;
/// Packed boolean bit carrying `visible = true` inside compact `flags` bitmasks.
pub const PATCH_VISIBLE_VALUE: u32 = 1 << 5;

/// Mask of all field-selection bits (excluding [`PATCH_VISIBLE_VALUE`]).
pub const PATCH_FIELD_MASK: u32 =
    PATCH_POSITION | PATCH_ROTATION_DEG | PATCH_SCALE | PATCH_VISIBLE | PATCH_OPACITY;

/// Snapshot bit flag indicating the node is currently visible.
pub const SNAPSHOT_NODE_VISIBLE: u32 = 1 << 0;

/// Strict Lua 5.4 sandbox resource limits enforced identically on Native (`mlua`) and Web
/// (`Wasmoon`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SandboxPolicy {
    /// Maximum Lua VM instructions allowed for a single script invocation (init/tick/event).
    pub max_instructions_per_tick: u32,
    /// Wall-clock deadline in milliseconds for a single script invocation.
    pub max_tick_duration_ms: u64,
    /// Maximum Lua heap memory in bytes allowed for the sandbox VM.
    pub max_memory_bytes: usize,
    /// Maximum number of commands a single tick batch may emit back to Bevy.
    pub max_commands_per_tick: usize,
    /// Maximum aggregate log bytes a single tick batch may emit.
    pub max_log_bytes_per_tick: usize,
}

impl Default for SandboxPolicy {
    fn default() -> Self {
        Self {
            max_instructions_per_tick: 200_000,
            max_tick_duration_ms: 50,
            max_memory_bytes: 16 * 1024 * 1024,
            max_commands_per_tick: 10_000,
            max_log_bytes_per_tick: 64 * 1024,
        }
    }
}

/// Source definition for a single user Lua 5.4 script loaded into the sandbox.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LuaScriptSource {
    /// Stable script identifier.
    pub id: String,
    /// Human-readable display name.
    pub name: String,
    /// Optional 3D node ID this script is attached to (`None` for scene-global scripts).
    pub target_node_id: Option<String>,
    /// Whether this script should execute during ticks and events.
    pub enabled: bool,
    /// Standard Lua 5.4 source text.
    pub code: String,
}

impl LuaScriptSource {
    /// Converts a [`TwinExtensionScript`] into a [`LuaScriptSource`] if it targets Lua 5.4.
    #[must_use]
    pub fn from_twin_extension(script: &TwinExtensionScript) -> Option<Self> {
        if !script.is_lua54() {
            return None;
        }
        let target_node_id = script
            .target_node_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty() && *id != "__scene__" && *id != "__wrapper__")
            .map(str::to_owned);
        Some(Self {
            id: script.id.clone(),
            name: script.name.clone(),
            target_node_id,
            enabled: script.enabled,
            code: script.body_without_pragmas(),
        })
    }
}

/// Immutable transform and visibility snapshot of a single 3D scene node sent to Lua in batches.
#[derive(Debug, Clone, PartialEq)]
pub struct NodeSnapshotEntry {
    /// Scene node identifier (`TwinSceneNode::id`).
    pub node_id: String,
    /// Local translation `[x, y, z]`.
    pub position: [f32; 3],
    /// Local Euler rotation in degrees `[rx, ry, rz]`.
    pub rotation_deg: [f32; 3],
    /// Local scale `[sx, sy, sz]`.
    pub scale: [f32; 3],
    /// Current visibility flag.
    pub visible: bool,
    /// Current opacity in `0.0..=1.0`.
    pub opacity: f32,
}

/// A single IoT telemetry sample coalesced into a batch before crossing the script boundary.
#[derive(Debug, Clone, PartialEq)]
pub struct TelemetrySample {
    /// Target device / 3D node identifier.
    pub node_id: String,
    /// Metric or property name (e.g. `"temperature"`, `"rpm"`, `"status"`).
    pub metric: String,
    /// Optional numeric measurement value.
    pub value: Option<f64>,
    /// Optional text measurement value.
    pub text: Option<String>,
    /// Sample timestamp in Unix epoch milliseconds.
    pub timestamp_ms: f64,
}

/// A discrete user or scene event forwarded to Lua scripts (`on_event`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScriptEventInput {
    /// Optional target node ID associated with the event.
    pub target_node_id: Option<String>,
    /// Event name (e.g. `"click"`, `"hover"`, `"alarm_ack"`).
    pub event_name: String,
    /// Event payload string (plain text or serialized payload).
    pub payload_json: String,
}

/// Downsampled batched input snapshot sent from Bevy to the Lua 5.4 runtime.
#[derive(Debug, Clone, PartialEq)]
pub struct TickBatchSnapshot {
    /// Monotonically increasing tick sequence number.
    pub tick_seq: u64,
    /// Elapsed delta time in seconds since the previous script tick.
    pub dt_sec: f32,
    /// Total elapsed runtime time in seconds.
    pub elapsed_sec: f64,
    /// Batched 3D node snapshots.
    pub nodes: Vec<NodeSnapshotEntry>,
    /// Coalesced IoT telemetry samples collected since the last tick.
    pub telemetry: Vec<TelemetrySample>,
    /// Discrete events queued since the last tick.
    pub events: Vec<ScriptEventInput>,
}

/// Messages sent from Bevy (main render thread) to the off-thread Lua 5.4 runtime.
#[derive(Debug, Clone, PartialEq)]
pub enum ScriptInput {
    /// Updates the sandbox policy limits enforced on subsequent executions.
    ConfigureSandbox(SandboxPolicy),
    /// Replaces or updates the set of loaded Lua 5.4 scripts.
    LoadScripts { scripts: Vec<LuaScriptSource> },
    /// Unloads a single script by ID (invoking `on_destroy` if defined).
    UnloadScript { script_id: String },
    /// Unloads all currently loaded scripts.
    ClearScripts,
    /// Executes one downsampled tick batch (nodes + IoT telemetry + discrete events).
    TickBatch(TickBatchSnapshot),
    /// Dispatches an immediate discrete event without waiting for the next fixed tick.
    DispatchEvent(ScriptEventInput),
    /// Cleanly shuts down the background Lua runtime.
    Shutdown,
}

/// Coalesced incremental patch for a single 3D scene node emitted by Lua scripts.
///
/// Field layout and bitmasks match `digitaltwin_render::NodeLivePatch` 1:1 so commands apply
/// through the O(K) zero-rebuild fast path.
#[derive(Debug, Clone, PartialEq)]
pub struct NodePatchCommand {
    /// Target `TwinSceneNode::id`.
    pub node_id: String,
    /// Bitmask of `PATCH_*` flags selecting which fields are updated.
    pub flags: u32,
    /// Local translation `[x, y, z]`.
    pub position: [f32; 3],
    /// Local Euler rotation in degrees `[rx, ry, rz]`.
    pub rotation_deg: [f32; 3],
    /// Local scale `[sx, sy, sz]`.
    pub scale: [f32; 3],
    /// Visibility value (active when `flags & PATCH_VISIBLE != 0`).
    pub visible: bool,
    /// Opacity value in `0.0..=1.0` (active when `flags & PATCH_OPACITY != 0`).
    pub opacity: f32,
}

/// Playback action for model animation control commands emitted from Lua scripts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum AnimationControlAction {
    Play = 0,
    Pause = 1,
    Stop = 2,
    Seek = 3,
}

impl AnimationControlAction {
    /// Decodes a wire byte into [`AnimationControlAction`].
    #[must_use]
    pub const fn from_u8(raw: u8) -> Option<Self> {
        match raw {
            0 => Some(Self::Play),
            1 => Some(Self::Pause),
            2 => Some(Self::Stop),
            3 => Some(Self::Seek),
            _ => None,
        }
    }
}

/// Severity level for digital twin alarm commands raised from Lua scripts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum AlarmSeverity {
    Info = 0,
    Warning = 1,
    Critical = 2,
}

impl AlarmSeverity {
    /// Decodes a wire byte into [`AlarmSeverity`].
    #[must_use]
    pub const fn from_u8(raw: u8) -> Option<Self> {
        match raw {
            0 => Some(Self::Info),
            1 => Some(Self::Warning),
            2 => Some(Self::Critical),
            _ => None,
        }
    }
}

/// Structured log severity emitted by `twin.log(...)` or `print(...)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum ScriptLogLevel {
    Debug = 0,
    Info = 1,
    Warn = 2,
    Error = 3,
}

impl ScriptLogLevel {
    /// Decodes a wire byte into [`ScriptLogLevel`].
    #[must_use]
    pub const fn from_u8(raw: u8) -> Option<Self> {
        match raw {
            0 => Some(Self::Debug),
            1 => Some(Self::Info),
            2 => Some(Self::Warn),
            3 => Some(Self::Error),
            _ => None,
        }
    }
}

/// Categorized fault reported by the Lua 5.4 runtime.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum ScriptErrorKind {
    Syntax = 0,
    Runtime = 1,
    InstructionLimitExceeded = 2,
    Timeout = 3,
    MemoryLimitExceeded = 4,
    SandboxViolation = 5,
    WorkerCrashed = 6,
}

impl ScriptErrorKind {
    /// Decodes a wire byte into [`ScriptErrorKind`].
    #[must_use]
    pub const fn from_u8(raw: u8) -> Option<Self> {
        match raw {
            0 => Some(Self::Syntax),
            1 => Some(Self::Runtime),
            2 => Some(Self::InstructionLimitExceeded),
            3 => Some(Self::Timeout),
            4 => Some(Self::MemoryLimitExceeded),
            5 => Some(Self::SandboxViolation),
            6 => Some(Self::WorkerCrashed),
            _ => None,
        }
    }
}

/// Commands emitted asynchronously by the Lua 5.4 runtime and applied by Bevy in `Update`.
#[derive(Debug, Clone, PartialEq)]
pub enum ScriptCommand {
    /// Applies a coalesced batch of transform/visibility/opacity patches to 3D nodes.
    PatchNodes {
        slot_id: String,
        patches: Vec<NodePatchCommand>,
    },
    /// Switches the named visual state of a 3D node or marker.
    SwitchNodeState {
        slot_id: String,
        node_id: String,
        state_name: String,
    },
    /// Updates the selected/highlighted 3D nodes.
    SelectNodes {
        slot_id: String,
        node_ids: Vec<String>,
    },
    /// Moves the active 3D camera to an explicit position and target pose.
    SetCameraPose {
        position: [f32; 3],
        target: [f32; 3],
    },
    /// Smoothly flies the specified camera to a preset viewpoint.
    FlyToPreset {
        camera_id: String,
        preset_id: String,
        duration_sec: f32,
    },
    /// Raises a digital twin IoT alarm from user business rules.
    RaiseAlarm {
        script_id: String,
        node_id: Option<String>,
        severity: AlarmSeverity,
        code: String,
        message: String,
    },
    /// Emits a custom event for UI or cross-component linkage.
    EmitEvent {
        script_id: String,
        target_node_id: Option<String>,
        event_name: String,
        payload_json: String,
    },
    /// Emits a structured log message from the script.
    Log {
        script_id: String,
        level: ScriptLogLevel,
        message: String,
    },
    /// Reports a syntax, runtime, fuel, timeout, memory, or worker fault.
    ScriptError {
        script_id: String,
        kind: ScriptErrorKind,
        message: String,
    },
    /// Signals completion of a tick batch (used for metrics and in-flight backpressure).
    BatchComplete {
        tick_seq: u64,
        elapsed_us: u32,
        executed_scripts: u32,
    },
    /// Sets or clears alarm highlight and emissive glow color on a 3D scene node.
    SetNodeHighlight {
        slot_id: String,
        node_id: String,
        color: Option<String>,
        intensity: f32,
        pulse_hz: f32,
    },
    /// Controls glTF / procedural model animation playback on a 3D scene node.
    ControlAnimation {
        slot_id: String,
        node_id: String,
        action: AnimationControlAction,
        clip_name: Option<String>,
        speed: Option<f32>,
        loop_anim: Option<bool>,
        frame: Option<f32>,
    },
    /// Updates the floating 3D badge / marker label text and style on a 3D scene node.
    SetNodeBadgeText {
        slot_id: String,
        node_id: String,
        item_key: Option<String>,
        text: String,
        text_color: Option<String>,
        font_size: Option<f32>,
    },
}

/// Identifies the active platform runtime backend.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ScriptBackendKind {
    /// Native desktop background OS thread running `mlua` (Lua 5.4 vendored).
    NativeMluaLua54,
    /// Browser Web Worker running `Wasmoon` (Lua 5.4 Wasm) via binary `ArrayBuffer` transfer.
    WasmWorkerWasmoonLua54,
}
