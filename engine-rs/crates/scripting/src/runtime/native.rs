//! Native desktop Lua 5.4 background thread runtime powered by `mlua` (`lua54` + `vendored`).

use std::{
    cell::{Cell, RefCell},
    rc::Rc,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};

use bevy::platform::collections::{HashMap, hash_map::Entry};
use crossbeam_channel::{Receiver, Sender, TrySendError, bounded, unbounded};
use mlua::{Function, HookTriggers, Lua, LuaOptions, StdLib, Table, Thread, Value, VmState};

use crate::{
    protocol::{
        AlarmSeverity, AnimationControlAction, NodePatchCommand, NodeSnapshotEntry,
        PATCH_FIELD_MASK, PATCH_OPACITY, PATCH_POSITION, PATCH_ROTATION_DEG, PATCH_SCALE,
        PATCH_VISIBLE, SandboxPolicy, ScriptCommand, ScriptErrorKind, ScriptEventInput,
        ScriptInput, ScriptLogLevel, TelemetrySample, TickBatchSnapshot,
    },
    runtime::{SANDBOX_PRELUDE_LUA54, ScriptBridgeError},
};

const INPUT_CHANNEL_CAPACITY: usize = 64;
const HOOK_INSTRUCTION_STEP: u32 = 1_000;

#[derive(Clone)]
pub(super) struct NativeSender {
    tx: Sender<ScriptInput>,
}

impl NativeSender {
    pub(super) fn try_send(&self, input: ScriptInput) -> Result<(), ScriptBridgeError> {
        match self.tx.try_send(input) {
            Ok(()) => Ok(()),
            Err(TrySendError::Full(_)) => Err(ScriptBridgeError::ChannelFull),
            Err(TrySendError::Disconnected(_)) => Err(ScriptBridgeError::Disconnected),
        }
    }
}

pub(super) struct NativeReceiver {
    rx: Receiver<ScriptCommand>,
}

impl NativeReceiver {
    pub(super) fn try_recv(&self) -> Option<ScriptCommand> {
        self.rx.try_recv().ok()
    }
}

pub(super) struct NativeWorkerGuard {
    tx: Option<Sender<ScriptInput>>,
    shutdown: Arc<AtomicBool>,
    join: Option<JoinHandle<()>>,
}

impl Drop for NativeWorkerGuard {
    fn drop(&mut self) {
        self.shutdown.store(true, Ordering::Relaxed);
        if let Some(tx) = self.tx.take() {
            // Never block Bevy's render thread on a full channel during shutdown;
            // dropping `tx` plus setting `shutdown` wakes and exits the worker promptly.
            let _ = tx.try_send(ScriptInput::Shutdown);
        }
        if let Some(handle) = self.join.take() {
            let _ = handle.join();
        }
    }
}

#[derive(Clone, Copy)]
struct InvocationGuard {
    active: bool,
    aborted: bool,
    abort_kind: u8,
    instructions: u32,
    hook_step: u32,
    max_instructions: u32,
    deadline: Instant,
    max_tick_duration_ms: u64,
    max_memory_bytes: usize,
}

impl InvocationGuard {
    fn new(policy: &SandboxPolicy) -> Self {
        Self {
            active: false,
            aborted: false,
            abort_kind: 0,
            instructions: 0,
            hook_step: compute_hook_step(policy.max_instructions_per_tick),
            max_instructions: policy.max_instructions_per_tick,
            deadline: Instant::now(),
            max_tick_duration_ms: policy.max_tick_duration_ms,
            max_memory_bytes: policy.max_memory_bytes,
        }
    }
}

const fn compute_hook_step(max_instructions: u32) -> u32 {
    if max_instructions > 0 && max_instructions < HOOK_INSTRUCTION_STEP {
        max_instructions
    } else {
        HOOK_INSTRUCTION_STEP
    }
}

struct TickState {
    policy: SandboxPolicy,
    nodes_by_id: HashMap<String, NodeSnapshotEntry>,
    telemetry_by_key: HashMap<(String, String), TelemetrySample>,
    patch_order: Vec<(String, String)>,
    patch_map: HashMap<(String, String), NodePatchCommand>,
    commands: Vec<ScriptCommand>,
    emitted_command_count: usize,
    emitted_log_bytes: usize,
    command_cap_warned: bool,
}

impl TickState {
    fn new(policy: SandboxPolicy) -> Self {
        Self {
            policy,
            nodes_by_id: HashMap::new(),
            telemetry_by_key: HashMap::new(),
            patch_order: Vec::new(),
            patch_map: HashMap::new(),
            commands: Vec::new(),
            emitted_command_count: 0,
            emitted_log_bytes: 0,
            command_cap_warned: false,
        }
    }

    fn begin_batch(&mut self) {
        self.patch_order.clear();
        self.patch_map.clear();
        self.commands.clear();
        self.emitted_command_count = 0;
        self.emitted_log_bytes = 0;
        self.command_cap_warned = false;
    }

    fn load_snapshot(&mut self, batch: &TickBatchSnapshot) {
        self.nodes_by_id.clear();
        self.nodes_by_id.reserve(batch.nodes.len());
        for node in &batch.nodes {
            self.nodes_by_id.insert(node.node_id.clone(), node.clone());
        }
        self.telemetry_by_key.clear();
        self.telemetry_by_key.reserve(batch.telemetry.len());
        for sample in &batch.telemetry {
            self.telemetry_by_key.insert(
                (sample.node_id.clone(), sample.metric.clone()),
                sample.clone(),
            );
        }
    }

    fn clear_snapshot(&mut self) {
        self.nodes_by_id.clear();
        self.telemetry_by_key.clear();
    }

    fn can_emit_command(&mut self) -> bool {
        let cap = self.policy.max_commands_per_tick;
        if cap > 0 && self.emitted_command_count >= cap {
            if !self.command_cap_warned {
                self.command_cap_warned = true;
                self.commands.push(ScriptCommand::ScriptError {
                    script_id: "__runtime__".to_owned(),
                    kind: ScriptErrorKind::Runtime,
                    message: format!("command budget exceeded ({cap} commands per tick)"),
                });
            }
            return false;
        }
        self.emitted_command_count = self.emitted_command_count.saturating_add(1);
        true
    }

    fn record_patch(&mut self, slot_id: String, incoming: NodePatchCommand) {
        let key = (slot_id, incoming.node_id.clone());
        if let Some(existing) = self.patch_map.get_mut(&key) {
            let f = incoming.flags & PATCH_FIELD_MASK;
            existing.flags |= f;
            if (f & PATCH_POSITION) != 0 {
                existing.position = incoming.position;
            }
            if (f & PATCH_ROTATION_DEG) != 0 {
                existing.rotation_deg = incoming.rotation_deg;
            }
            if (f & PATCH_SCALE) != 0 {
                existing.scale = incoming.scale;
            }
            if (f & PATCH_VISIBLE) != 0 {
                existing.visible = incoming.visible;
            }
            if (f & PATCH_OPACITY) != 0 {
                existing.opacity = incoming.opacity;
            }
            return;
        }
        if !self.can_emit_command() {
            return;
        }
        self.patch_order.push(key.clone());
        self.patch_map.insert(key, incoming);
    }

    fn push_command(&mut self, cmd: ScriptCommand) {
        if matches!(cmd, ScriptCommand::ScriptError { .. }) {
            self.commands.push(cmd);
            return;
        }
        if let ScriptCommand::Log { ref message, .. } = cmd {
            let max_bytes = self.policy.max_log_bytes_per_tick;
            if max_bytes > 0 && self.emitted_log_bytes.saturating_add(message.len()) > max_bytes {
                return;
            }
            self.emitted_log_bytes = self.emitted_log_bytes.saturating_add(message.len());
        }
        if !self.can_emit_command() {
            return;
        }
        self.commands.push(cmd);
    }

    fn flush_to(&mut self, out: &Sender<ScriptCommand>) {
        if !self.patch_order.is_empty() {
            let mut slot_order: Vec<String> = Vec::new();
            let mut by_slot: HashMap<String, Vec<NodePatchCommand>> = HashMap::new();
            for key in self.patch_order.drain(..) {
                if let Some(patch) = self.patch_map.remove(&key) {
                    match by_slot.entry(key.0) {
                        Entry::Occupied(mut occ) => {
                            occ.get_mut().push(patch);
                        }
                        Entry::Vacant(vac) => {
                            slot_order.push(vac.key().clone());
                            vac.insert(vec![patch]);
                        }
                    }
                }
            }
            for slot_id in slot_order {
                if let Some(patches) = by_slot.remove(&slot_id)
                    && !patches.is_empty()
                {
                    let _ = out.send(ScriptCommand::PatchNodes { slot_id, patches });
                }
            }
        }
        for cmd in self.commands.drain(..) {
            let _ = out.send(cmd);
        }
    }
}

/// Validates standard Lua 5.4 syntax using a strict text-only `mlua` parser (no execution).
///
/// # Errors
/// Returns the Lua 5.4 compiler diagnostic string if `code` has syntax errors or is binary bytecode.
pub fn validate_lua54_syntax(code: &str) -> Result<(), String> {
    if code.as_bytes().starts_with(&[0x1b]) {
        return Err("sandbox: binary Lua bytecode is not permitted".to_owned());
    }
    let lua = Lua::new_with(StdLib::NONE, LuaOptions::default())
        .map_err(|err| format!("failed to create Lua 5.4 validator: {err}"))?;
    let load_fn: Function = lua
        .globals()
        .get("load")
        .map_err(|err| format!("Lua 5.4 load unavailable: {err}"))?;
    let empty_env = lua
        .create_table()
        .map_err(|err| format!("failed to allocate validator env: {err}"))?;
    let (chunk, err): (Value, Option<String>) = load_fn
        .call((code, "@validate", "t", empty_env))
        .map_err(|e| e.to_string())?;
    if matches!(chunk, Value::Function(_)) {
        Ok(())
    } else {
        Err(err.unwrap_or_else(|| "invalid Lua 5.4 syntax".to_owned()))
    }
}

pub(super) fn spawn_worker(
    policy: SandboxPolicy,
) -> Result<(NativeSender, NativeReceiver, NativeWorkerGuard), ScriptBridgeError> {
    let (in_tx, in_rx) = bounded::<ScriptInput>(INPUT_CHANNEL_CAPACITY);
    let (out_tx, out_rx) = unbounded::<ScriptCommand>();
    let (ready_tx, ready_rx) = bounded::<Result<(), String>>(1);
    let shutdown = Arc::new(AtomicBool::new(false));
    let worker_shutdown = Arc::clone(&shutdown);

    let thread_tx_clone = in_tx.clone();
    let handle = thread::Builder::new()
        .name("digitaltwin-lua54-worker".to_owned())
        .spawn(move || {
            run_native_worker_loop(policy, in_rx, out_tx, ready_tx, worker_shutdown);
        })
        .map_err(|err| ScriptBridgeError::SpawnFailed(err.to_string()))?;

    match ready_rx.recv() {
        Ok(Ok(())) => Ok((
            NativeSender { tx: in_tx },
            NativeReceiver { rx: out_rx },
            NativeWorkerGuard {
                tx: Some(thread_tx_clone),
                shutdown,
                join: Some(handle),
            },
        )),
        Ok(Err(msg)) => {
            let _ = handle.join();
            Err(ScriptBridgeError::SpawnFailed(msg))
        }
        Err(_) => {
            let _ = handle.join();
            Err(ScriptBridgeError::SpawnFailed(
                "worker thread terminated during Lua 5.4 VM startup".to_owned(),
            ))
        }
    }
}

fn check_hook_tick(
    lua: &Lua,
    guard: &Cell<InvocationGuard>,
    shutdown: &AtomicBool,
    step: u32,
) -> mlua::Result<VmState> {
    let mut g = guard.get();
    if !g.active {
        return Ok(VmState::Continue);
    }
    if shutdown.load(Ordering::Relaxed) {
        g.aborted = true;
        g.abort_kind = 3;
        guard.set(g);
        return Err(mlua::Error::RuntimeError(
            "__DT_ABORT_TIMEOUT__: runtime shutting down".to_owned(),
        ));
    }
    if g.aborted {
        // Immediately stop runaway `<close>` metamethods during stack unwinding.
        let msg = match g.abort_kind {
            3 => "__DT_ABORT_TIMEOUT__: tick duration exceeded",
            4 => "__DT_ABORT_MEMORY__: memory limit exceeded",
            _ => "__DT_ABORT_FUEL__: instruction budget exceeded",
        };
        return Err(mlua::Error::RuntimeError(msg.to_owned()));
    }
    g.instructions = g.instructions.saturating_add(step);
    if g.max_instructions > 0 && g.instructions > g.max_instructions {
        g.aborted = true;
        g.abort_kind = 2;
        guard.set(g);
        return Err(mlua::Error::RuntimeError(format!(
            "__DT_ABORT_FUEL__: instruction budget exceeded ({})",
            g.max_instructions
        )));
    }
    if g.max_tick_duration_ms > 0 && Instant::now() > g.deadline {
        g.aborted = true;
        g.abort_kind = 3;
        guard.set(g);
        return Err(mlua::Error::RuntimeError(format!(
            "__DT_ABORT_TIMEOUT__: tick duration exceeded ({}ms)",
            g.max_tick_duration_ms
        )));
    }
    if g.max_memory_bytes > 0 && lua.used_memory() > g.max_memory_bytes {
        g.aborted = true;
        g.abort_kind = 4;
        guard.set(g);
        return Err(mlua::Error::RuntimeError(format!(
            "__DT_ABORT_MEMORY__: memory limit exceeded ({} bytes)",
            g.max_memory_bytes
        )));
    }
    guard.set(g);
    Ok(VmState::Continue)
}

fn install_main_hook(
    lua: &Lua,
    guard: &Rc<Cell<InvocationGuard>>,
    shutdown: &Arc<AtomicBool>,
) -> mlua::Result<()> {
    let step = guard.get().hook_step.max(1);
    let hook_guard = Rc::clone(guard);
    let hook_shutdown = Arc::clone(shutdown);
    lua.set_hook(
        HookTriggers::new().every_nth_instruction(step),
        move |lua, _debug| check_hook_tick(lua, &hook_guard, &hook_shutdown, step),
    )
}

fn create_sandboxed_lua(
    policy: &SandboxPolicy,
    guard: &Rc<Cell<InvocationGuard>>,
    state: &Rc<RefCell<TickState>>,
    boot_instant: Instant,
    shutdown: &Arc<AtomicBool>,
) -> Result<(Lua, Table), String> {
    // Load ONLY safe standard libraries; io / os / package / debug are never even registered.
    let safe_libs =
        StdLib::COROUTINE | StdLib::TABLE | StdLib::STRING | StdLib::UTF8 | StdLib::MATH;
    let lua = Lua::new_with(safe_libs, LuaOptions::default()).map_err(|err| err.to_string())?;

    // Verify Lua 5.4 dialect explicitly at VM creation.
    let version: String = lua
        .globals()
        .get("_VERSION")
        .map_err(|err| err.to_string())?;
    if version != "Lua 5.4" {
        return Err(format!("expected unified Lua 5.4 runtime, got '{version}'"));
    }

    // Install native instruction & wall-clock hook (runs at C-API speed).
    install_main_hook(&lua, guard, shutdown).map_err(|err| err.to_string())?;

    let host_api = build_host_api_table(&lua, guard, state, boot_instant, shutdown)
        .map_err(|err| format!("failed to build host_api: {err}"))?;

    // Execute unified Lua 5.4 sandbox bootstrap (passes use_lua_hook = false because Rust set_hook
    // handles instruction & timeout accounting directly, including child coroutines via
    // `host_api.attach_thread_hook`).
    let prelude_chunk = lua
        .load(SANDBOX_PRELUDE_LUA54)
        .set_name("@sandbox_prelude.lua")
        .into_function()
        .map_err(|err| format!("failed to compile sandbox prelude: {err}"))?;
    let runtime: Table = prelude_chunk
        .call((host_api, false))
        .map_err(|err| format!("failed to initialize Lua 5.4 sandbox: {err}"))?;

    let configure_fn: Function = runtime
        .get("configure_policy")
        .map_err(|err| err.to_string())?;
    configure_fn
        .call::<()>((
            policy.max_instructions_per_tick,
            policy.max_tick_duration_ms,
            policy.max_memory_bytes,
        ))
        .map_err(|err| err.to_string())?;

    // Keep memory limit lifted outside untrusted script invocations (`begin_invocation` enables
    // it and `end_invocation` restores 0 so host orchestration never trips script OOM).
    let _ = lua.set_memory_limit(0);

    Ok((lua, runtime))
}

type EmitPatchArgs = (
    String,
    String,
    u32,
    f32,
    f32,
    f32,
    f32,
    f32,
    f32,
    f32,
    f32,
    f32,
    bool,
    f32,
);

type EmitControlAnimationArgs = (
    String,
    String,
    u8,
    Option<String>,
    Option<f32>,
    Option<bool>,
    Option<f32>,
);

#[allow(clippy::too_many_lines)]
fn build_host_api_table(
    lua: &Lua,
    guard: &Rc<Cell<InvocationGuard>>,
    state: &Rc<RefCell<TickState>>,
    boot_instant: Instant,
    shutdown: &Arc<AtomicBool>,
) -> mlua::Result<Table> {
    let host = lua.create_table()?;

    host.set(
        "now_ms",
        lua.create_function(move |_, ()| Ok(boot_instant.elapsed().as_secs_f64() * 1000.0))?,
    )?;

    let begin_guard = Rc::clone(guard);
    host.set(
        "begin_invocation",
        lua.create_function(move |lua, ()| {
            let mut g = begin_guard.get();
            g.active = true;
            g.aborted = false;
            g.abort_kind = 0;
            g.instructions = 0;
            g.deadline = Instant::now() + Duration::from_millis(g.max_tick_duration_ms);
            begin_guard.set(g);
            let _ = lua.set_memory_limit(g.max_memory_bytes);
            Ok(())
        })?,
    )?;

    let end_guard = Rc::clone(guard);
    host.set(
        "end_invocation",
        lua.create_function(move |lua, ()| {
            let mut g = end_guard.get();
            g.active = false;
            g.aborted = false;
            g.abort_kind = 0;
            end_guard.set(g);
            let _ = lua.set_memory_limit(0);
            Ok(())
        })?,
    )?;

    let aborted_guard = Rc::clone(guard);
    host.set(
        "is_aborted",
        lua.create_function(move |_, ()| Ok(aborted_guard.get().aborted))?,
    )?;

    let abort_kind_guard = Rc::clone(guard);
    host.set(
        "get_abort_kind",
        lua.create_function(move |_, ()| Ok(abort_kind_guard.get().abort_kind))?,
    )?;

    let thread_hook_guard = Rc::clone(guard);
    let thread_hook_shutdown = Arc::clone(shutdown);
    host.set(
        "attach_thread_hook",
        lua.create_function(move |lua, thread: Thread| {
            let step = thread_hook_guard.get().hook_step.max(1);
            // Charge one hook step up front so chaining short-lived coroutines cannot evade
            // instruction fuel, wall-clock deadline, or memory accounting.
            let _ = check_hook_tick(lua, &thread_hook_guard, &thread_hook_shutdown, step)?;
            let inner_guard = Rc::clone(&thread_hook_guard);
            let inner_shutdown = Arc::clone(&thread_hook_shutdown);
            thread.set_hook(
                HookTriggers::new().every_nth_instruction(step),
                move |lua, _debug| check_hook_tick(lua, &inner_guard, &inner_shutdown, step),
            )
        })?,
    )?;

    host.set(
        "detach_thread_hook",
        lua.create_function(move |_, thread: Thread| {
            thread.remove_hook();
            Ok(())
        })?,
    )?;

    host.set(
        "recover_after_oom",
        lua.create_function(move |lua, ()| {
            let _ = lua.set_memory_limit(0);
            let _ = lua.gc_collect();
            Ok(())
        })?,
    )?;

    let patch_state = Rc::clone(state);
    host.set(
        "emit_patch",
        lua.create_function(
            move |_,
                  (
                slot_id,
                node_id,
                flags,
                px,
                py,
                pz,
                rx,
                ry,
                rz,
                sx,
                sy,
                sz,
                visible,
                opacity,
            ): EmitPatchArgs| {
                patch_state.borrow_mut().record_patch(
                    slot_id,
                    NodePatchCommand {
                        node_id,
                        flags: flags & PATCH_FIELD_MASK,
                        position: [px, py, pz],
                        rotation_deg: [rx, ry, rz],
                        scale: [sx, sy, sz],
                        visible,
                        opacity,
                    },
                );
                Ok(())
            },
        )?,
    )?;

    let switch_state = Rc::clone(state);
    host.set(
        "emit_switch_state",
        lua.create_function(
            move |_, (slot_id, node_id, state_name): (String, String, String)| {
                switch_state
                    .borrow_mut()
                    .push_command(ScriptCommand::SwitchNodeState {
                        slot_id,
                        node_id,
                        state_name,
                    });
                Ok(())
            },
        )?,
    )?;

    let select_state = Rc::clone(state);
    host.set(
        "emit_select_nodes",
        lua.create_function(move |_, (slot_id, node_ids): (String, Vec<String>)| {
            select_state
                .borrow_mut()
                .push_command(ScriptCommand::SelectNodes { slot_id, node_ids });
            Ok(())
        })?,
    )?;

    let highlight_state = Rc::clone(state);
    host.set(
        "emit_node_highlight",
        lua.create_function(
            move |_,
                  (slot_id, node_id, color, intensity, pulse_hz): (
                String,
                String,
                Option<String>,
                f32,
                f32,
            )| {
                highlight_state
                    .borrow_mut()
                    .push_command(ScriptCommand::SetNodeHighlight {
                        slot_id,
                        node_id,
                        color,
                        intensity,
                        pulse_hz,
                    });
                Ok(())
            },
        )?,
    )?;

    let anim_state = Rc::clone(state);
    host.set(
        "emit_control_animation",
        lua.create_function(
            move |_,
                  (slot_id, node_id, action_raw, clip_name, speed, loop_anim, frame): EmitControlAnimationArgs| {
                let action = AnimationControlAction::from_u8(action_raw)
                    .unwrap_or(AnimationControlAction::Play);
                anim_state
                    .borrow_mut()
                    .push_command(ScriptCommand::ControlAnimation {
                        slot_id,
                        node_id,
                        action,
                        clip_name,
                        speed,
                        loop_anim,
                        frame,
                    });
                Ok(())
            },
        )?,
    )?;

    let badge_state = Rc::clone(state);
    host.set(
        "emit_badge_text",
        lua.create_function(
            move |_,
                  (slot_id, node_id, item_key, text, text_color, font_size): (
                String,
                String,
                Option<String>,
                String,
                Option<String>,
                Option<f32>,
            )| {
                badge_state
                    .borrow_mut()
                    .push_command(ScriptCommand::SetNodeBadgeText {
                        slot_id,
                        node_id,
                        item_key,
                        text,
                        text_color,
                        font_size,
                    });
                Ok(())
            },
        )?,
    )?;

    let cam_state = Rc::clone(state);
    host.set(
        "emit_camera_pose",
        lua.create_function(
            move |_, (px, py, pz, tx, ty, tz): (f32, f32, f32, f32, f32, f32)| {
                cam_state
                    .borrow_mut()
                    .push_command(ScriptCommand::SetCameraPose {
                        position: [px, py, pz],
                        target: [tx, ty, tz],
                    });
                Ok(())
            },
        )?,
    )?;

    let fly_state = Rc::clone(state);
    host.set(
        "emit_fly_to_preset",
        lua.create_function(
            move |_, (camera_id, preset_id, duration_sec): (String, String, f32)| {
                fly_state
                    .borrow_mut()
                    .push_command(ScriptCommand::FlyToPreset {
                        camera_id,
                        preset_id,
                        duration_sec,
                    });
                Ok(())
            },
        )?,
    )?;

    let alarm_state = Rc::clone(state);
    host.set(
        "emit_alarm",
        lua.create_function(
            move |_,
                  (script_id, node_id, severity, code, message): (
                String,
                Option<String>,
                u8,
                String,
                String,
            )| {
                let sev = AlarmSeverity::from_u8(severity).unwrap_or(AlarmSeverity::Warning);
                alarm_state
                    .borrow_mut()
                    .push_command(ScriptCommand::RaiseAlarm {
                        script_id,
                        node_id,
                        severity: sev,
                        code,
                        message,
                    });
                Ok(())
            },
        )?,
    )?;

    let event_state = Rc::clone(state);
    host.set(
        "emit_event",
        lua.create_function(
            move |_,
                  (script_id, target_node_id, event_name, payload_json): (
                String,
                Option<String>,
                String,
                String,
            )| {
                event_state
                    .borrow_mut()
                    .push_command(ScriptCommand::EmitEvent {
                        script_id,
                        target_node_id,
                        event_name,
                        payload_json,
                    });
                Ok(())
            },
        )?,
    )?;

    let log_state = Rc::clone(state);
    host.set(
        "emit_log",
        lua.create_function(
            move |_, (script_id, level, message): (String, u8, String)| {
                let lvl = ScriptLogLevel::from_u8(level).unwrap_or(ScriptLogLevel::Info);
                log_state.borrow_mut().push_command(ScriptCommand::Log {
                    script_id,
                    level: lvl,
                    message,
                });
                Ok(())
            },
        )?,
    )?;

    let err_state = Rc::clone(state);
    host.set(
        "emit_error",
        lua.create_function(move |_, (script_id, kind, message): (String, u8, String)| {
            let err_kind = ScriptErrorKind::from_u8(kind).unwrap_or(ScriptErrorKind::Runtime);
            err_state
                .borrow_mut()
                .push_command(ScriptCommand::ScriptError {
                    script_id,
                    kind: err_kind,
                    message,
                });
            Ok(())
        })?,
    )?;

    let node_state = Rc::clone(state);
    host.set(
        "get_node",
        lua.create_function(move |lua, node_id: String| {
            let borrowed = node_state.borrow();
            let Some(node) = borrowed.nodes_by_id.get(&node_id) else {
                return Ok(Value::Nil);
            };
            let tbl = lua.create_table()?;
            tbl.set("id", node.node_id.as_str())?;
            let pos = lua.create_table()?;
            pos.set(1, node.position[0])?;
            pos.set(2, node.position[1])?;
            pos.set(3, node.position[2])?;
            pos.set("x", node.position[0])?;
            pos.set("y", node.position[1])?;
            pos.set("z", node.position[2])?;
            tbl.set("position", pos)?;
            let rot = lua.create_table()?;
            rot.set(1, node.rotation_deg[0])?;
            rot.set(2, node.rotation_deg[1])?;
            rot.set(3, node.rotation_deg[2])?;
            rot.set("x", node.rotation_deg[0])?;
            rot.set("y", node.rotation_deg[1])?;
            rot.set("z", node.rotation_deg[2])?;
            tbl.set("rotation", rot)?;
            let scl = lua.create_table()?;
            scl.set(1, node.scale[0])?;
            scl.set(2, node.scale[1])?;
            scl.set(3, node.scale[2])?;
            scl.set("x", node.scale[0])?;
            scl.set("y", node.scale[1])?;
            scl.set("z", node.scale[2])?;
            tbl.set("scale", scl)?;
            tbl.set("visible", node.visible)?;
            tbl.set("opacity", node.opacity)?;
            Ok(Value::Table(tbl))
        })?,
    )?;

    let tel_state = Rc::clone(state);
    host.set(
        "get_telemetry",
        lua.create_function(move |lua, (node_id, metric): (String, String)| {
            let borrowed = tel_state.borrow();
            let Some(sample) = borrowed.telemetry_by_key.get(&(node_id, metric)) else {
                return Ok(Value::Nil);
            };
            let tbl = lua.create_table()?;
            tbl.set("node_id", sample.node_id.as_str())?;
            tbl.set("metric", sample.metric.as_str())?;
            if let Some(v) = sample.value {
                tbl.set("value", v)?;
            }
            if let Some(ref text) = sample.text {
                tbl.set("text", text.as_str())?;
            }
            tbl.set("timestamp_ms", sample.timestamp_ms)?;
            Ok(Value::Table(tbl))
        })?,
    )?;

    Ok(host)
}

fn build_telemetry_lua_table(lua: &Lua, samples: &[TelemetrySample]) -> mlua::Result<Table> {
    let list = lua.create_table_with_capacity(samples.len(), 0)?;
    for (idx, sample) in samples.iter().enumerate() {
        let row = lua.create_table()?;
        row.set("node_id", sample.node_id.as_str())?;
        row.set("metric", sample.metric.as_str())?;
        if let Some(v) = sample.value {
            row.set("value", v)?;
        }
        if let Some(ref text) = sample.text {
            row.set("text", text.as_str())?;
        }
        row.set("timestamp_ms", sample.timestamp_ms)?;
        list.set(idx + 1, row)?;
    }
    Ok(list)
}

fn build_events_lua_table(lua: &Lua, events: &[ScriptEventInput]) -> mlua::Result<Table> {
    let list = lua.create_table_with_capacity(events.len(), 0)?;
    for (idx, ev) in events.iter().enumerate() {
        let row = lua.create_table()?;
        if let Some(ref nid) = ev.target_node_id {
            row.set("target_node_id", nid.as_str())?;
        }
        row.set("name", ev.event_name.as_str())?;
        row.set("payload", ev.payload_json.as_str())?;
        list.set(idx + 1, row)?;
    }
    Ok(list)
}

fn classify_mlua_error(err: &mlua::Error) -> ScriptErrorKind {
    match err {
        mlua::Error::SyntaxError { .. } => ScriptErrorKind::Syntax,
        mlua::Error::MemoryError(_) => ScriptErrorKind::MemoryLimitExceeded,
        _ => {
            let text = err.to_string();
            if text.contains("__DT_ABORT_FUEL__") {
                ScriptErrorKind::InstructionLimitExceeded
            } else if text.contains("__DT_ABORT_TIMEOUT__") {
                ScriptErrorKind::Timeout
            } else if text.contains("__DT_ABORT_MEMORY__") || text.contains("not enough memory") {
                ScriptErrorKind::MemoryLimitExceeded
            } else if text.contains("sandbox:") {
                ScriptErrorKind::SandboxViolation
            } else {
                ScriptErrorKind::Runtime
            }
        }
    }
}

fn recover_lua_memory(lua: &Lua) {
    let _ = lua.set_memory_limit(0);
    let _ = lua.gc_collect();
}

fn run_native_worker_loop(
    initial_policy: SandboxPolicy,
    in_rx: Receiver<ScriptInput>,
    out_tx: Sender<ScriptCommand>,
    ready_tx: Sender<Result<(), String>>,
    shutdown: Arc<AtomicBool>,
) {
    let boot_instant = Instant::now();
    let guard = Rc::new(Cell::new(InvocationGuard::new(&initial_policy)));
    let state = Rc::new(RefCell::new(TickState::new(initial_policy.clone())));

    let (lua, runtime) =
        match create_sandboxed_lua(&initial_policy, &guard, &state, boot_instant, &shutdown) {
            Ok(pair) => {
                let _ = ready_tx.send(Ok(()));
                pair
            }
            Err(err) => {
                let _ = ready_tx.send(Err(err));
                return;
            }
        };

    while let Ok(input) = in_rx.recv() {
        if shutdown.load(Ordering::Relaxed) && !matches!(input, ScriptInput::Shutdown) {
            break;
        }
        match input {
            ScriptInput::Shutdown => {
                state.borrow_mut().begin_batch();
                let _ = lua.set_memory_limit(0);
                if let Ok(clear_fn) = runtime.get::<Function>("clear_scripts") {
                    let _ = clear_fn.call::<()>(());
                }
                state.borrow_mut().flush_to(&out_tx);
                break;
            }
            ScriptInput::ConfigureSandbox(policy) => {
                let mut g = guard.get();
                g.max_instructions = policy.max_instructions_per_tick;
                g.hook_step = compute_hook_step(policy.max_instructions_per_tick);
                g.max_tick_duration_ms = policy.max_tick_duration_ms;
                g.max_memory_bytes = policy.max_memory_bytes;
                guard.set(g);
                state.borrow_mut().policy = policy.clone();
                let _ = lua.set_memory_limit(0);
                let _ = install_main_hook(&lua, &guard, &shutdown);
                if let Ok(cfg_fn) = runtime.get::<Function>("configure_policy") {
                    let _ = cfg_fn.call::<()>((
                        policy.max_instructions_per_tick,
                        policy.max_tick_duration_ms,
                        policy.max_memory_bytes,
                    ));
                }
            }
            ScriptInput::LoadScripts { scripts } => {
                state.borrow_mut().begin_batch();
                let _ = lua.set_memory_limit(0);
                if let Ok(clear_fn) = runtime.get::<Function>("clear_scripts") {
                    let _ = clear_fn.call::<()>(());
                }
                let max_mem = guard.get().max_memory_bytes;
                let max_source_bytes = if max_mem > 0 {
                    max_mem.clamp(64 * 1024, 4 * 1024 * 1024)
                } else {
                    4 * 1024 * 1024
                };
                if let Ok(load_fn) = runtime.get::<Function>("load_script") {
                    for script in scripts {
                        if script.code.len() > max_source_bytes {
                            state.borrow_mut().push_command(ScriptCommand::ScriptError {
                                script_id: script.id,
                                kind: ScriptErrorKind::MemoryLimitExceeded,
                                message: format!(
                                    "script source size ({} bytes) exceeds limit ({max_source_bytes} bytes)",
                                    script.code.len()
                                ),
                            });
                            continue;
                        }
                        if let Err(err) = load_fn.call::<()>((
                            script.id.as_str(),
                            script.name.as_str(),
                            script.target_node_id.as_deref(),
                            script.enabled,
                            script.code.as_str(),
                        )) {
                            let kind = classify_mlua_error(&err);
                            recover_lua_memory(&lua);
                            state.borrow_mut().push_command(ScriptCommand::ScriptError {
                                script_id: script.id,
                                kind,
                                message: err.to_string(),
                            });
                        }
                    }
                }
                state.borrow_mut().flush_to(&out_tx);
            }
            ScriptInput::UnloadScript { script_id } => {
                state.borrow_mut().begin_batch();
                let _ = lua.set_memory_limit(0);
                if let Ok(unload_fn) = runtime.get::<Function>("unload_script")
                    && let Err(err) = unload_fn.call::<()>(script_id.as_str())
                {
                    let kind = classify_mlua_error(&err);
                    recover_lua_memory(&lua);
                    state.borrow_mut().push_command(ScriptCommand::ScriptError {
                        script_id,
                        kind,
                        message: err.to_string(),
                    });
                }
                state.borrow_mut().flush_to(&out_tx);
            }
            ScriptInput::ClearScripts => {
                state.borrow_mut().begin_batch();
                let _ = lua.set_memory_limit(0);
                if let Ok(clear_fn) = runtime.get::<Function>("clear_scripts") {
                    let _ = clear_fn.call::<()>(());
                }
                state.borrow_mut().flush_to(&out_tx);
            }
            ScriptInput::TickBatch(batch) => {
                let tick_start = Instant::now();
                let tick_seq = batch.tick_seq;
                state.borrow_mut().begin_batch();
                state.borrow_mut().load_snapshot(&batch);

                let _ = lua.set_memory_limit(0);
                let prep = (|| -> mlua::Result<(Function, Table, Table)> {
                    let run_fn: Function = runtime.get("run_tick")?;
                    let tel_tbl = build_telemetry_lua_table(&lua, &batch.telemetry)?;
                    let ev_tbl = build_events_lua_table(&lua, &batch.events)?;
                    Ok((run_fn, tel_tbl, ev_tbl))
                })();

                let executed_scripts = match prep {
                    Ok((run_fn, tel_tbl, ev_tbl)) => {
                        match run_fn.call::<u32>((
                            batch.tick_seq,
                            batch.dt_sec,
                            batch.elapsed_sec,
                            tel_tbl,
                            ev_tbl,
                        )) {
                            Ok(count) => count,
                            Err(err) => {
                                let kind = classify_mlua_error(&err);
                                recover_lua_memory(&lua);
                                state.borrow_mut().push_command(ScriptCommand::ScriptError {
                                    script_id: "__runtime__".to_owned(),
                                    kind,
                                    message: err.to_string(),
                                });
                                0
                            }
                        }
                    }
                    Err(err) => {
                        let kind = classify_mlua_error(&err);
                        recover_lua_memory(&lua);
                        state.borrow_mut().push_command(ScriptCommand::ScriptError {
                            script_id: "__runtime__".to_owned(),
                            kind,
                            message: err.to_string(),
                        });
                        0
                    }
                };

                state.borrow_mut().clear_snapshot();
                state.borrow_mut().flush_to(&out_tx);
                let elapsed_us =
                    u32::try_from(tick_start.elapsed().as_micros()).unwrap_or(u32::MAX);
                let _ = out_tx.send(ScriptCommand::BatchComplete {
                    tick_seq,
                    elapsed_us,
                    executed_scripts,
                });
            }
            ScriptInput::DispatchEvent(ev) => {
                state.borrow_mut().begin_batch();
                let _ = lua.set_memory_limit(0);
                if let Ok(dispatch_fn) = runtime.get::<Function>("dispatch_event")
                    && let Err(err) = dispatch_fn.call::<u32>((
                        ev.target_node_id.as_deref(),
                        ev.event_name.as_str(),
                        ev.payload_json.as_str(),
                    ))
                {
                    let kind = classify_mlua_error(&err);
                    recover_lua_memory(&lua);
                    state.borrow_mut().push_command(ScriptCommand::ScriptError {
                        script_id: "__runtime__".to_owned(),
                        kind,
                        message: err.to_string(),
                    });
                }
                state.borrow_mut().flush_to(&out_tx);
            }
        }
    }
}
