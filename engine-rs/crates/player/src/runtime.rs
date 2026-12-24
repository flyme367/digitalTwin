//! Native Bevy desktop player runtime (`TwinNativePlayerPlugin` + windowed render systems).
//!
//! Architecture:
//! - Mounts [`TwinScriptingPlugin`] and spawns [`ScriptRuntimeHandle::spawn_native`] (`mlua` Lua 5.4
//!   on a dedicated OS background thread).
//! - Decouples rendering and scripting via Command Pattern (`ScriptInputStaging` -> `ScriptBridge` ->
//!   `ScriptCommandInbox`), never exposing `&mut World` to Lua and never running synchronous Lua on
//!   the main render thread.

use std::{
    fs,
    path::{Path, PathBuf},
};

use bevy::{
    camera::{ImageRenderTarget, RenderTarget, visibility::RenderLayers},
    core_pipeline::tonemapping::Tonemapping,
    ecs::system::SystemParam,
    input::{
        ButtonInput, ButtonState,
        mouse::{MouseButton, MouseButtonInput, MouseMotion, MouseScrollUnit, MouseWheel},
    },
    platform::collections::{Equivalent, HashMap, HashSet},
    prelude::*,
    render::render_resource::{TextureFormat, TextureUsages},
    window::{
        CursorGrabMode, CursorMoved, CursorOptions, PrimaryWindow, RequestRedraw, WindowMode,
    },
    winit::{UpdateMode, WinitSettings},
};
use bevy_egui::{EguiContext, EguiContextSettings, EguiFullOutput, EguiGlobalSettings, EguiPlugin};
use digitaltwin_charts::{Row as ChartRow, decode_chart};
use digitaltwin_controls::decode_control;
use digitaltwin_kits::{KitKind, KitTableRow, decode_kit};
use digitaltwin_media::decode_media;
use digitaltwin_protocol::{CanvasEvent, DecodedCanvasDocument};
use digitaltwin_render::{
    BinaryAssetHub, EnvAtmospherePlugin, ForeboardBackdropBlurSettings, FrameTelemetryInput,
    Light3dBackdropQuad, Light3dBackdropSyncInput, Light3dRuntimeState, LocalizedCloudMaterial,
    NodeVisualRegistry, Pending3dEvents, PostFxPlugin, Scene3dSyncContext, SceneRuntimeClock,
    ScriptAlarmRecord, ScriptEmittedEvent, ScriptFaultRecord, ScriptLogRecord, SyncedRevisions,
    TwinScene3dPlugin, TwinSceneEntity, TwinSurfaceState, WeatherRuntimeState,
    apply_script_commands_to_surface, extract_lua_scripts_from_state,
    extract_node_snapshots_for_slot, paint_surface_2d_split, project_3d_gizmo,
    project_selected_3d_boxes, resolve_foreboard_backdrop_blur, sync_camera_projection,
    sync_slot_3d_with_context, sync_slot_light3d_backdrop,
};
use digitaltwin_scripting::{
    SandboxPolicy, ScriptBridge, ScriptCommandInbox, ScriptEventInput, ScriptInputStaging,
    ScriptRuntimeHandle, ScriptingSystems, TwinScriptingPlugin,
};
use rustc_hash::{FxBuildHasher, FxHashMap};

use crate::package::{LoadedProjectPackage, load_local_package_assets};

const MAX_HISTORY_RECORDS: usize = 256;
const FRAME_PACING_COOLDOWN_MS: f64 = 1_500.0;
const IDLE_HEARTBEAT_FOCUSED: std::time::Duration = std::time::Duration::from_millis(250);
const IDLE_HEARTBEAT_UNFOCUSED: std::time::Duration = std::time::Duration::from_millis(1_000);
const ACTIVE_HEARTBEAT_UNFOCUSED: std::time::Duration = std::time::Duration::from_millis(100);

/// Builds a [`TwinSurfaceState`] from a decoded `DTCD` board (including charts, controls, media,
/// and kits).
#[must_use]
pub fn build_surface_state_from_decoded(decoded: &DecodedCanvasDocument) -> TwinSurfaceState {
    let mut charts = FxHashMap::with_capacity_and_hasher(decoded.chart_blobs.len(), FxBuildHasher);
    for (layer_id, bytes) in &decoded.chart_blobs {
        if let Ok(chart) = decode_chart(bytes) {
            charts.insert(layer_id.clone(), chart);
        }
    }
    let mut controls =
        FxHashMap::with_capacity_and_hasher(decoded.control_blobs.len(), FxBuildHasher);
    for (layer_id, bytes) in &decoded.control_blobs {
        if let Ok(ctrl) = decode_control(bytes) {
            controls.insert(layer_id.clone(), ctrl);
        }
    }
    let mut state = TwinSurfaceState::new(decoded.document.clone(), charts, controls, 0.0);
    for (layer_id, bytes) in &decoded.media_blobs {
        if let Ok(media) = decode_media(bytes) {
            state.media.insert(layer_id.clone(), media);
        }
    }
    for (layer_id, bytes) in &decoded.kit_blobs {
        if let Ok(kit) = decode_kit(bytes) {
            state.kits.insert(layer_id.clone(), kit);
        }
    }
    state.hydrate_kits_and_embedded_solvers(true);
    state
}

#[derive(Hash, PartialEq, Eq)]
pub(crate) struct StrPairRef<'a>(pub(crate) &'a str, pub(crate) &'a str);

impl Equivalent<(String, String)> for StrPairRef<'_> {
    #[inline]
    fn equivalent(&self, key: &(String, String)) -> bool {
        self.0 == key.0 && self.1 == key.1
    }
}

pub(crate) fn apply_table_to_surface(
    source_id: &str,
    table_id: &str,
    table: &crate::realtime::DecodedRealtimeTable,
    package: &LoadedProjectPackage,
    active_board_index: usize,
    surface: &mut TwinSurfaceState,
) -> u32 {
    let mut matched: Vec<(&str, Option<&str>, &[String])> = Vec::new();
    if let Some(bindings) = package.board_bindings.get(active_board_index) {
        for b in bindings {
            if b.source_id != source_id {
                continue;
            }
            let table_ok = match b.table_id.as_deref() {
                None => true,
                Some(tid) => tid == table_id || table.table_name.as_deref() == Some(tid),
            };
            if table_ok {
                matched.push((
                    b.layer_id.as_str(),
                    b.label_column.as_deref(),
                    b.value_columns.as_slice(),
                ));
            }
        }
    }

    // Convention fallback: when a table/source ID matches a layer ID directly, bind it.
    if matched.is_empty() {
        for candidate in [table_id, source_id] {
            if surface.charts.contains_key(candidate)
                || surface.controls.contains_key(candidate)
                || surface.kits.contains_key(candidate)
            {
                matched.push((candidate, None, &[]));
                break;
            }
        }
    }

    let mut updated = 0_u32;
    for (layer_id, label_col, value_cols) in matched {
        if let Some(chart) = surface.charts.get_mut(layer_id) {
            let label_idx = label_col
                .and_then(|name| table.column_index(name))
                .or_else(|| table.first_text_column_index())
                .unwrap_or(0);
            let mut val_indices: Vec<usize> = value_cols
                .iter()
                .filter_map(|name| table.column_index(name))
                .collect();
            if val_indices.is_empty() {
                val_indices = table.numeric_column_indices(Some(label_idx));
            }
            let mut next_rows = Vec::with_capacity(table.rows.len());
            for (row_idx, cells) in table.rows.iter().enumerate() {
                let label = cells
                    .get(label_idx)
                    .map(|c| c.to_display_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| format!("{}", row_idx + 1));
                let values: Vec<Option<f64>> = val_indices
                    .iter()
                    .map(|&col_i| cells.get(col_i).and_then(|c| c.as_f64()))
                    .collect();
                next_rows.push(ChartRow {
                    label,
                    values,
                    ..ChartRow::default()
                });
            }
            chart.rows = next_rows;
            for (s_idx, &col_i) in val_indices.iter().enumerate() {
                if let (Some(series), Some(col_name)) =
                    (chart.series.get_mut(s_idx), table.columns.get(col_i))
                    && series.label.is_empty()
                {
                    series.label = col_name.clone();
                }
            }
            surface.dirty_draw = true;
            updated = updated.saturating_add(1);
        }

        if let Some(control) = surface.controls.get_mut(layer_id) {
            if let Some(last_row) = table.rows.last() {
                let val_idx = value_cols
                    .first()
                    .and_then(|name| table.column_index(name))
                    .or_else(|| table.numeric_column_indices(None).into_iter().next())
                    .unwrap_or_else(|| last_row.len().saturating_sub(1));
                if let Some(cell) = last_row.get(val_idx) {
                    control.value = cell.to_display_string();
                    if let Some(num) = cell.as_f64() {
                        control.number = num;
                    }
                    surface.dirty_draw = true;
                    updated = updated.saturating_add(1);
                }
            } else {
                control.value.clear();
                control.number = 0.0;
                surface.dirty_draw = true;
                updated = updated.saturating_add(1);
            }
        }

        if let Some(kit) = surface.kits.get_mut(layer_id) {
            if matches!(kit.kind, KitKind::Table) || !kit.table_columns.is_empty() {
                kit.table_columns = table.columns.clone();
                kit.table_rows = table
                    .rows
                    .iter()
                    .map(|row| KitTableRow {
                        cells: row.iter().map(|c| c.to_display_string()).collect(),
                    })
                    .collect();
                surface.dirty_draw = true;
                updated = updated.saturating_add(1);
            } else if let Some(last_row) = table.rows.last() {
                let val_idx = value_cols
                    .first()
                    .and_then(|name| table.column_index(name))
                    .or_else(|| table.numeric_column_indices(None).into_iter().next())
                    .unwrap_or_else(|| last_row.len().saturating_sub(1));
                if let Some(cell) = last_row.get(val_idx) {
                    kit.value = cell.to_display_string();
                    surface.dirty_draw = true;
                    updated = updated.saturating_add(1);
                }
            } else {
                kit.value.clear();
                surface.dirty_draw = true;
                updated = updated.saturating_add(1);
            }
        }
    }
    updated
}

/// Active native player session state stored as a Bevy ECS [`Resource`].
#[derive(Resource)]
pub struct PlayerSessionState {
    /// Loaded project package containing all boards and asset metadata.
    pub package: LoadedProjectPackage,
    /// Currently active board index inside `package.boards`.
    pub active_board_index: usize,
    /// Live Bevy surface state for the active board.
    pub surface: TwinSurfaceState,
    /// Monotonic counter incremented on initial boot and every board switch so Lua scripts reload.
    pub board_generation: u64,
    /// Last `board_generation` whose Lua 5.4 scripts were shipped to [`ScriptInputStaging`].
    pub synced_script_generation: u64,
    /// Total scene-mutating commands applied from Lua 5.4 scripts.
    pub total_applied_commands: u64,
    /// Recent alarms raised by Lua scripts (`twin.raise_alarm`).
    pub alarms: Vec<ScriptAlarmRecord>,
    /// Recent custom events emitted by Lua scripts (`twin.emit_event`).
    pub emitted_events: Vec<ScriptEmittedEvent>,
    /// Recent structured logs emitted by Lua scripts (`twin.log` / `print`).
    pub logs: Vec<ScriptLogRecord>,
    /// Recent sandbox / runtime faults reported by Lua scripts.
    pub faults: Vec<ScriptFaultRecord>,
    /// Symbol dictionary populated from realtime `SymbolDictionaryFrame` control messages.
    pub realtime_symbols: crate::realtime::PlayerSymbolTable,
    /// Last applied multi-state hash per `node_hash` to avoid redundant state switches.
    pub last_realtime_states: FxHashMap<u64, u32>,
    /// Latest publication hot-reload notice received from the server.
    pub latest_publication_sync: Option<crate::realtime::PublicationSyncEvent>,
    /// Live decoded 2D columnar tables keyed by `(source_id, table_id)`.
    pub realtime_tables: HashMap<(String, String), crate::realtime::DecodedRealtimeTable>,
    /// Active runtime project parameters (`--param` / remote-room `setParam`).
    pub runtime_params: HashMap<String, String>,
    /// Recent cross-device `RemoteRoomFrame` events received over realtime transport.
    pub remote_room_events: Vec<crate::realtime::RemoteRoomEvent>,
    /// Number of successful live `DTPJ` hot-reloads completed in this session.
    pub hot_reload_count: u64,
}

impl PlayerSessionState {
    /// Creates a new player session starting on `package.initial_board_index`.
    #[must_use]
    pub fn new(package: LoadedProjectPackage) -> Self {
        let idx = package
            .initial_board_index
            .min(package.boards.len().saturating_sub(1));
        let surface = build_surface_state_from_decoded(&package.boards[idx].decoded);
        Self {
            package,
            active_board_index: idx,
            surface,
            board_generation: 1,
            synced_script_generation: 0,
            total_applied_commands: 0,
            alarms: Vec::new(),
            emitted_events: Vec::new(),
            logs: Vec::new(),
            faults: Vec::new(),
            realtime_symbols: crate::realtime::PlayerSymbolTable::default(),
            last_realtime_states: FxHashMap::default(),
            latest_publication_sync: None,
            realtime_tables: HashMap::new(),
            runtime_params: HashMap::new(),
            remote_room_events: Vec::new(),
            hot_reload_count: 0,
        }
    }

    /// Returns the active board's ID.
    #[must_use]
    pub fn active_board_id(&self) -> &str {
        &self.package.boards[self.active_board_index].id
    }

    /// Returns the active board's display name.
    #[must_use]
    pub fn active_board_name(&self) -> &str {
        &self.package.boards[self.active_board_index].name
    }

    /// Switches to board `index`, rebuilding the surface state and flagging Lua scripts for reload.
    pub fn switch_to_board(&mut self, index: usize) -> bool {
        if index >= self.package.boards.len() || index == self.active_board_index {
            return false;
        }
        self.active_board_index = index;
        self.surface = build_surface_state_from_decoded(&self.package.boards[index].decoded);
        self.board_generation = self.board_generation.wrapping_add(1).max(1);
        self.reapply_all_realtime_tables_to_surface();
        true
    }

    /// Hot-reloads the loaded project package while preserving the currently active board ID
    /// when present in the new revision, rebuilding [`Self::surface`], re-applying cached
    /// realtime tables, and incrementing [`Self::board_generation`] so Lua 5.4 scripts reload.
    pub fn hot_reload_package(&mut self, next: LoadedProjectPackage) {
        if next.boards.is_empty() {
            return;
        }
        let current_board_id = self.active_board_id().to_owned();
        let next_idx = next
            .boards
            .iter()
            .position(|b| b.id == current_board_id)
            .unwrap_or_else(|| next.initial_board_index.min(next.boards.len() - 1));
        self.package = next;
        self.active_board_index = next_idx;
        self.surface = build_surface_state_from_decoded(&self.package.boards[next_idx].decoded);
        self.last_realtime_states.clear();
        self.board_generation = self.board_generation.wrapping_add(1).max(1);
        self.hot_reload_count = self.hot_reload_count.saturating_add(1);
        self.reapply_all_realtime_tables_to_surface();
    }

    /// Updates bound 2D `Chart`, `Control`, and `KitVisual` widgets on [`Self::surface`] from
    /// the cached [`crate::realtime::DecodedRealtimeTable`] identified by `(source_id, table_id)`.
    pub fn apply_realtime_table_to_surface(&mut self, source_id: &str, table_id: &str) -> u32 {
        let Self {
            realtime_tables,
            package,
            active_board_index,
            surface,
            ..
        } = self;
        let Some(table) = realtime_tables.get(&StrPairRef(source_id, table_id)) else {
            return 0;
        };
        apply_table_to_surface(
            source_id,
            table_id,
            table,
            package,
            *active_board_index,
            surface,
        )
    }

    fn reapply_all_realtime_tables_to_surface(&mut self) {
        let Self {
            realtime_tables,
            package,
            active_board_index,
            surface,
            ..
        } = self;
        for ((source_id, table_id), table) in realtime_tables.iter() {
            let _ = apply_table_to_surface(
                source_id,
                table_id,
                table,
                package,
                *active_board_index,
                surface,
            );
        }
    }

    /// Appends one remote room event to the bounded diagnostic history.
    pub fn record_remote_room_event(&mut self, ev: crate::realtime::RemoteRoomEvent) {
        Self::push_capped(&mut self.remote_room_events, vec![ev]);
    }

    /// Switches to the board matching `board_id` (or name).
    pub fn switch_to_board_id(&mut self, board_id: &str) -> bool {
        let Some(idx) = self
            .package
            .boards
            .iter()
            .position(|b| b.id == board_id || b.name == board_id)
        else {
            return false;
        };
        self.switch_to_board(idx)
    }

    /// Switches to the next board in the project (wrapping around).
    pub fn next_board(&mut self) -> bool {
        if self.package.boards.len() <= 1 {
            return false;
        }
        let next = (self.active_board_index + 1) % self.package.boards.len();
        self.switch_to_board(next)
    }

    /// Switches to the previous board in the project (wrapping around).
    pub fn prev_board(&mut self) -> bool {
        if self.package.boards.len() <= 1 {
            return false;
        }
        let prev =
            (self.active_board_index + self.package.boards.len() - 1) % self.package.boards.len();
        self.switch_to_board(prev)
    }

    fn push_capped<T>(buf: &mut Vec<T>, items: Vec<T>) {
        buf.extend(items);
        if buf.len() > MAX_HISTORY_RECORDS {
            let drain_count = buf.len() - MAX_HISTORY_RECORDS;
            buf.drain(0..drain_count);
        }
    }
}

/// Core native player Bevy plugin mounting [`TwinScriptingPlugin`] +
/// [`ScriptRuntimeHandle::spawn_native`] (`mlua` Lua 5.4 background thread) and wiring the
/// decoupled Command Pattern writeback into [`PlayerSessionState`].
pub struct TwinNativePlayerPlugin {
    pub package: LoadedProjectPackage,
    pub script_hz: f64,
    pub sandbox_policy: SandboxPolicy,
}

impl TwinNativePlayerPlugin {
    /// Creates a new native player plugin for `package`.
    #[must_use]
    pub fn new(package: LoadedProjectPackage, script_hz: f64) -> Self {
        Self {
            package,
            script_hz: script_hz.clamp(1.0, 10.0),
            sandbox_policy: SandboxPolicy::default(),
        }
    }
}

impl Plugin for TwinNativePlayerPlugin {
    fn build(&self, app: &mut App) {
        let session = PlayerSessionState::new(self.package.clone());
        let initial_scripts = extract_lua_scripts_from_state(&session.surface, "");
        let initial_snapshots = extract_node_snapshots_for_slot(&session.surface, "");

        app.add_plugins(TwinScriptingPlugin::with_fixed_hz(self.script_hz));

        match ScriptRuntimeHandle::spawn_native(self.sandbox_policy.clone()) {
            Ok(handle) => {
                app.world_mut()
                    .resource_mut::<ScriptBridge>()
                    .attach(handle);
            }
            Err(err) => {
                bevy::log::error!("failed to spawn native mlua Lua 5.4 runtime: {err}");
            }
        }

        {
            let mut staging = app.world_mut().resource_mut::<ScriptInputStaging>();
            staging.set_node_snapshots(initial_snapshots);
            if !initial_scripts.is_empty() {
                staging.load_scripts(initial_scripts);
            }
        }

        let mut synced_session = session;
        synced_session.synced_script_generation = synced_session.board_generation;

        app.insert_resource(synced_session).add_systems(
            Update,
            (
                crate::realtime::drain_player_realtime_system
                    .before(sync_player_snapshots_to_staging),
                sync_player_snapshots_to_staging.before(ScriptingSystems::ControlFlush),
                apply_player_script_commands.after(ScriptingSystems::CommandDrain),
            ),
        );
    }
}

fn sync_player_snapshots_to_staging(
    mut session: ResMut<PlayerSessionState>,
    mut staging: ResMut<ScriptInputStaging>,
) {
    if session.synced_script_generation != session.board_generation {
        let scripts = extract_lua_scripts_from_state(&session.surface, "");
        if scripts.is_empty() {
            staging.clear_scripts();
        } else {
            staging.load_scripts(scripts);
        }
        session.synced_script_generation = session.board_generation;
    }
    let snapshots = extract_node_snapshots_for_slot(&session.surface, "");
    staging.set_node_snapshots(snapshots);
}

fn apply_player_script_commands(
    mut session: ResMut<PlayerSessionState>,
    mut inbox: ResMut<ScriptCommandInbox>,
) {
    if inbox.is_empty() {
        return;
    }
    let commands = inbox.drain_all();
    let outcome = apply_script_commands_to_surface(&mut session.surface, &commands);
    session.total_applied_commands = session
        .total_applied_commands
        .saturating_add(u64::from(outcome.applied_command_count));

    if !outcome.alarms.is_empty() {
        PlayerSessionState::push_capped(&mut session.alarms, outcome.alarms);
    }
    if !outcome.emitted_events.is_empty() {
        PlayerSessionState::push_capped(&mut session.emitted_events, outcome.emitted_events);
    }
    if !outcome.logs.is_empty() {
        PlayerSessionState::push_capped(&mut session.logs, outcome.logs);
    }
    if !outcome.faults.is_empty() {
        PlayerSessionState::push_capped(&mut session.faults, outcome.faults);
    }
}

/// Marker component for the primary native desktop 3D camera.
#[derive(Component)]
pub struct NativePlayerCamera3d;

/// Marker component for the primary native desktop 2D/egui overlay camera.
#[derive(Component)]
pub struct NativePlayerCamera2d;

/// Marker component for the native GPU foreground backdrop-blur pass camera (`order: 2`).
#[derive(Component)]
struct NativeBackdropBlurCamera2d;

/// Marker component for the native foreboard `egui` overlay camera (`order: 3`).
#[derive(Component)]
struct NativeForeboardCamera2d;

/// Cached native CJK font definitions discovered at startup so toggling foreboard backdrop blur
/// never re-reads multi-megabyte font files from disk.
#[derive(Resource, Default)]
struct NativePlayerCjkFonts(Option<egui::FontDefinitions>);

/// Full GPU windowed rendering plugin for desktop `digitaltwin-player`, reusing
/// [`TwinScene3dPlugin`], [`EnvAtmospherePlugin`], [`PostFxPlugin`], and `egui` 2D compositing.
pub struct TwinNativeWindowedRenderPlugin;

impl Plugin for TwinNativeWindowedRenderPlugin {
    fn build(&self, app: &mut App) {
        app.insert_resource(GlobalAmbientLight {
            color: Color::srgb(0.75, 0.85, 1.0),
            brightness: 220.0,
            ..default()
        })
        .insert_resource(EguiGlobalSettings {
            auto_create_primary_context: false,
            enable_cursor_icon_updates: false,
            enable_ime: false,
            ..default()
        })
        .insert_resource(WinitSettings {
            focused_mode: UpdateMode::Continuous,
            unfocused_mode: UpdateMode::reactive_low_power(ACTIVE_HEARTBEAT_UNFOCUSED),
        })
        .add_plugins((
            TwinScene3dPlugin,
            EnvAtmospherePlugin,
            PostFxPlugin,
            EguiPlugin::default(),
        ))
        .add_systems(Startup, setup_native_player_cameras)
        .add_systems(
            Update,
            (
                handle_native_player_shortcuts,
                handle_native_player_pointer_input.after(handle_native_player_shortcuts),
                sync_native_package_assets_system.after(handle_native_player_shortcuts),
                sync_native_3d_scene_system
                    .after(crate::realtime::drain_player_realtime_system)
                    .after(apply_player_script_commands)
                    .after(handle_native_player_pointer_input)
                    .after(sync_native_package_assets_system)
                    .before(
                        digitaltwin_render::plotting::markers::step_marker_animations_and_billboards,
                    )
                    .before(digitaltwin_render::models::poll_pending_instanced_meshes)
                    .before(digitaltwin_render::gis::update_monomer_overlays),
                paint_native_2d_overlay_system
                    .after(sync_native_3d_scene_system)
                    .after(digitaltwin_render::fx::path_anim::step_path_animations)
                    .after(digitaltwin_render::models::poll_pending_instanced_meshes)
                    .after(digitaltwin_render::gis::update_tiles3d_lod_and_lighting)
                    .after(digitaltwin_render::plotting::markers::step_marker_auto_select)
                    .after(digitaltwin_render::plotting::triggers::step_plotting_triggers),
                forward_native_surface_events_system.after(paint_native_2d_overlay_system),
                update_native_frame_pacing_system.after(forward_native_surface_events_system),
            ),
        );
    }
}

/// Returns `true` when `bytes` starts with a recognized OpenType (`OTTO`), TrueType
/// (`0x00010000` / `true`), or TrueType/OpenType Collection (`ttcf`) header.
#[must_use]
pub fn is_supported_font_bytes(bytes: &[u8]) -> bool {
    bytes.len() >= 12
        && (bytes.starts_with(b"OTTO")
            || bytes.starts_with(&[0x00, 0x01, 0x00, 0x00])
            || bytes.starts_with(b"true")
            || bytes.starts_with(b"ttcf"))
}

/// Returns `true` when `font_data` parses cleanly in `egui`/`epaint` and renders distinct
/// non-empty CJK glyphs (ruling out corrupt font tables and Latin-only fonts that fall back to
/// `.notdef` tofu boxes).
fn egui_font_supports_cjk(font_data: &std::sync::Arc<egui::FontData>) -> bool {
    let mut probe_defs = egui::FontDefinitions::empty();
    probe_defs
        .font_data
        .insert("probe-cjk".to_owned(), std::sync::Arc::clone(font_data));
    probe_defs
        .families
        .entry(egui::FontFamily::Proportional)
        .or_default()
        .push("probe-cjk".to_owned());

    let ctx = egui::Context::default();
    ctx.set_fonts(probe_defs);

    let mut supported = false;
    let mut output = ctx.run_ui(egui::RawInput::default(), |ui| {
        let font_id = egui::FontId::proportional(16.0);
        let g_zhong =
            ui.painter()
                .layout_no_wrap("中".to_owned(), font_id.clone(), egui::Color32::WHITE);
        let g_zhu = ui
            .painter()
            .layout_no_wrap("主".to_owned(), font_id, egui::Color32::WHITE);
        if let (Some(zhong), Some(zhu)) = (
            g_zhong.rows.first().and_then(|r| r.glyphs.first()),
            g_zhu.rows.first().and_then(|r| r.glyphs.first()),
        ) {
            let valid_size = zhong.uv_rect.size.x > 0.0
                && zhong.uv_rect.size.y > 0.0
                && zhu.uv_rect.size.x > 0.0
                && zhu.uv_rect.size.y > 0.0;
            // Distinct CJK characters must map to distinct atlas rectangles; a Latin-only font
            // maps both to the same `.notdef` tofu rectangle.
            supported = valid_size && zhong.uv_rect != zhu.uv_rect;
        }
    });
    output.textures_delta.clear();
    supported
}

/// Builds [`egui::FontDefinitions`] with a CJK fallback font via
/// [`digitaltwin_charts::canvas_fonts`] when `bytes` is a valid OpenType/TrueType/TTC font with
/// real CJK glyph coverage, or returns `None` without panicking otherwise.
#[must_use]
pub fn build_cjk_font_definitions(bytes: Vec<u8>) -> Option<egui::FontDefinitions> {
    if !is_supported_font_bytes(&bytes) {
        return None;
    }
    let defs = digitaltwin_charts::canvas_fonts(bytes);
    let font_data = defs.font_data.get("workspace-cjk")?;
    if !egui_font_supports_cjk(font_data) {
        return None;
    }
    Some(defs)
}

/// Attempts to load and validate the first usable CJK font from `paths`, skipping missing,
/// unreadable, or malformed files without panicking.
#[must_use]
pub fn load_cjk_font_from_paths(paths: &[PathBuf]) -> Option<egui::FontDefinitions> {
    for path in paths {
        if !path.is_file() {
            continue;
        }
        let Ok(bytes) = fs::read(path) else {
            continue;
        };
        if let Some(fonts) = build_cjk_font_definitions(bytes) {
            return Some(fonts);
        }
    }
    None
}

/// Collects candidate CJK font file paths in priority order:
/// 1. `DIGITALTWIN_CJK_FONT` environment override
/// 2. Local package `asset_base` font assets
/// 3. Executable-adjacent bundled fonts
/// 4. Workspace/repository bundled `NotoSansSC-Regular.otf`
/// 5. OS system CJK font fallbacks
#[must_use]
pub fn native_cjk_font_candidates(asset_base: Option<&str>) -> Vec<PathBuf> {
    let mut candidates = Vec::new();

    if let Some(env_path) = std::env::var_os("DIGITALTWIN_CJK_FONT")
        && !env_path.is_empty()
    {
        candidates.push(PathBuf::from(env_path));
    }

    if let Some(base) = asset_base.map(str::trim).filter(|s| !s.is_empty()) {
        let lower = base.to_ascii_lowercase();
        if !lower.starts_with("http://") && !lower.starts_with("https://") {
            let base_dir = Path::new(base);
            for rel in [
                "NotoSansSC-Regular.otf",
                "fonts/NotoSansSC-Regular.otf",
                "assets/NotoSansSC-Regular.otf",
                "chart-assets/NotoSansSC-Regular.otf",
            ] {
                candidates.push(base_dir.join(rel));
            }
        }
    }

    if let Ok(exe) = std::env::current_exe()
        && let Some(exe_dir) = exe.parent()
    {
        for rel in [
            "fonts/NotoSansSC-Regular.otf",
            "assets/NotoSansSC-Regular.otf",
            "NotoSansSC-Regular.otf",
        ] {
            candidates.push(exe_dir.join(rel));
        }
    }

    const REPO_FONT_RELS: &[&str] = &[
        "backend\u{200c}/editor/src/vendor/data-wind/fonts/NotoSansSC-Regular.otf",
        "backend/editor/src/vendor/data-wind/fonts/NotoSansSC-Regular.otf",
    ];
    if let Ok(cwd) = std::env::current_dir() {
        for rel in REPO_FONT_RELS {
            candidates.push(cwd.join(rel));
        }
    }
    if let Some(repo_root) = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent)
    {
        for rel in REPO_FONT_RELS {
            candidates.push(repo_root.join(rel));
        }
    }

    #[cfg(target_os = "macos")]
    for sys in [
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
        "/System/Library/Fonts/STHeiti Medium.ttc",
        "/System/Library/Fonts/STHeiti Light.ttc",
        "/System/Library/Fonts/Supplemental/Songti.ttc",
        "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
    ] {
        candidates.push(PathBuf::from(sys));
    }

    #[cfg(target_os = "windows")]
    for sys in [
        r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\msyh.ttf",
        r"C:\Windows\Fonts\simhei.ttf",
        r"C:\Windows\Fonts\simsun.ttc",
    ] {
        candidates.push(PathBuf::from(sys));
    }

    #[cfg(target_os = "linux")]
    for sys in [
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/noto/NotoSansSC-Regular.otf",
        "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
        "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
        "/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf",
    ] {
        candidates.push(PathBuf::from(sys));
    }

    candidates
}

/// Discovers and loads the first usable CJK font for the native desktop player.
#[must_use]
pub fn discover_native_cjk_fonts(asset_base: Option<&str>) -> Option<egui::FontDefinitions> {
    let candidates = native_cjk_font_candidates(asset_base);
    load_cjk_font_from_paths(&candidates)
}

/// Applies `fonts` to `context` when present. Returns `true` if CJK fonts were installed.
pub fn apply_cjk_fonts_to_egui_context(
    context: &mut EguiContext,
    fonts: Option<&egui::FontDefinitions>,
) -> bool {
    let Some(defs) = fonts else {
        return false;
    };
    context.get_mut().set_fonts(defs.clone());
    true
}

/// Spawns the paired 3D scene camera, default studio directional lights, and manual-run 2D `egui`
/// overlay camera (with CJK font fallback when available) for the native desktop player window.
pub fn setup_native_player_cameras(
    mut commands: Commands,
    session: Option<Res<PlayerSessionState>>,
) {
    let render_layer = RenderLayers::layer(0);
    commands.spawn((
        NativePlayerCamera3d,
        Camera3d::default(),
        Camera {
            order: 0,
            ..default()
        },
        Tonemapping::AcesFitted,
        render_layer.clone(),
        Transform::from_xyz(8.0, 6.0, 10.0).looking_at(Vec3::ZERO, Vec3::Y),
    ));
    commands.spawn((
        DirectionalLight {
            illuminance: 6_500.0,
            color: Color::srgb(1.0, 0.98, 0.94),
            shadow_maps_enabled: false,
            ..default()
        },
        Transform::from_rotation(Quat::from_euler(EulerRot::XYZ, -0.72, 0.58, 0.0)),
        render_layer.clone(),
    ));
    commands.spawn((
        DirectionalLight {
            illuminance: 1_800.0,
            color: Color::srgb(0.55, 0.78, 1.0),
            ..default()
        },
        Transform::from_rotation(Quat::from_euler(EulerRot::XYZ, -0.45, -2.2, 0.0)),
        render_layer,
    ));

    let mut egui_context = EguiContext::default();
    let asset_base = session
        .as_deref()
        .and_then(|s| s.package.asset_base.as_deref());
    let cjk_fonts = discover_native_cjk_fonts(asset_base);
    if !apply_cjk_fonts_to_egui_context(&mut egui_context, cjk_fonts.as_ref()) {
        bevy::log::warn!(
            "digitaltwin-player: no CJK font found; set DIGITALTWIN_CJK_FONT to enable Chinese glyph rendering"
        );
    }
    commands.insert_resource(NativePlayerCjkFonts(cjk_fonts));

    commands.spawn((
        NativePlayerCamera2d,
        Camera2d,
        Camera {
            order: 1,
            clear_color: ClearColorConfig::Custom(Color::NONE),
            ..default()
        },
        RenderLayers::none(),
        Msaa::Off,
        Tonemapping::None,
        egui_context,
        EguiContextSettings {
            run_manually: true,
            enable_ime: false,
            ..default()
        },
    ));
    commands.spawn((
        NativeBackdropBlurCamera2d,
        Camera2d,
        Camera {
            order: 2,
            is_active: false,
            clear_color: ClearColorConfig::Custom(Color::BLACK),
            ..default()
        },
        RenderLayers::none(),
        Msaa::Off,
        Tonemapping::None,
    ));
}

fn sync_native_package_assets_system(
    session: Res<PlayerSessionState>,
    mut synced_gen: Local<u64>,
    mut binary_hub: ResMut<BinaryAssetHub>,
    mut images: ResMut<Assets<Image>>,
    asset_server: Option<Res<AssetServer>>,
) {
    binary_hub.ensure_builtin_textures(&mut images);
    if *synced_gen == session.board_generation {
        return;
    }
    *synced_gen = session.board_generation;
    let mut local_assets = load_local_package_assets(&session.package, session.active_board_index);
    if !local_assets.is_empty() {
        let empty_rgba = HashMap::new();
        binary_hub.ingest_pending_assets(
            &mut local_assets,
            &empty_rgba,
            asset_server.as_deref(),
            &mut images,
        );
    }
}

/// Drains queued [`CanvasEvent`] items from `surface.outgoing_events`, forwarding runtime 2D,
/// foreboard, and 3D click/control events into [`ScriptInputStaging`] and preventing unbounded
/// queue growth in native desktop player sessions.
///
/// Returns the set of target layer/node IDs for which a `"click"` event was dispatched during
/// this drain so callers can avoid emitting duplicate clicks.
pub(crate) fn forward_surface_events_to_scripts(
    surface: &mut TwinSurfaceState,
    staging: &mut ScriptInputStaging,
    pointer_xy: [f32; 2],
) -> HashSet<String> {
    let mut clicked_targets = HashSet::new();
    if surface.outgoing_events.is_empty() {
        return clicked_targets;
    }
    for ev in surface.outgoing_events.drain(..) {
        match ev {
            CanvasEvent::WidgetInteraction {
                layer_id,
                kind,
                value,
            } => {
                if layer_id.is_empty() {
                    continue;
                }
                match kind.as_str() {
                    "layer-click" | "button" | "kit" => {
                        if clicked_targets.insert(layer_id.clone()) {
                            let payload_json = serde_json::json!({
                                "layerId": layer_id,
                                "kind": kind,
                                "value": value,
                                "button": 0,
                                "x": pointer_xy[0],
                                "y": pointer_xy[1],
                            })
                            .to_string();
                            staging.push_immediate_event(ScriptEventInput {
                                target_node_id: Some(layer_id),
                                event_name: "click".to_owned(),
                                payload_json,
                            });
                        }
                    }
                    "select" | "tabs" | "switch" | "input" | "search" => {
                        let payload_json = serde_json::json!({
                            "layerId": layer_id,
                            "kind": kind,
                            "value": value,
                        })
                        .to_string();
                        staging.push_immediate_event(ScriptEventInput {
                            target_node_id: Some(layer_id),
                            event_name: kind,
                            payload_json,
                        });
                    }
                    _ => {}
                }
            }
            CanvasEvent::ObjectClicked {
                layer_id,
                node_id,
                button,
                ..
            } => {
                if !node_id.is_empty() && clicked_targets.insert(node_id.clone()) {
                    let payload_json = serde_json::json!({
                        "layerId": layer_id,
                        "nodeId": node_id,
                        "button": button.unwrap_or(0),
                        "x": pointer_xy[0],
                        "y": pointer_xy[1],
                    })
                    .to_string();
                    staging.push_immediate_event(ScriptEventInput {
                        target_node_id: Some(node_id),
                        event_name: "click".to_owned(),
                        payload_json,
                    });
                }
            }
            CanvasEvent::MarkerClicked {
                layer_id,
                node_id,
                marker_id,
                marker_key,
                marker_state,
            } if !node_id.is_empty() => {
                let payload_json = serde_json::json!({
                    "layerId": layer_id,
                    "nodeId": node_id,
                    "markerId": marker_id,
                    "markerKey": marker_key,
                    "markerState": marker_state,
                })
                .to_string();
                staging.push_immediate_event(ScriptEventInput {
                    target_node_id: Some(node_id),
                    event_name: "marker_click".to_owned(),
                    payload_json,
                });
            }
            _ => {}
        }
    }
    clicked_targets
}

fn forward_native_surface_events_system(
    mut session: ResMut<PlayerSessionState>,
    mut staging: ResMut<ScriptInputStaging>,
) {
    let pointer_xy = session
        .surface
        .pointer_pos2()
        .map_or([0.0, 0.0], |p| [p.x, p.y]);
    let _ = forward_surface_events_to_scripts(&mut session.surface, &mut staging, pointer_xy);
}

#[derive(Default)]
struct NativeFramePacingState {
    last_activity_ms: f64,
    last_board_gen: u64,
    last_commands: u64,
    last_hot_reloads: u64,
    was_active: bool,
    initialized: bool,
}

#[allow(clippy::too_many_arguments)]
fn update_native_frame_pacing_system(
    time: Res<Time>,
    session: Res<PlayerSessionState>,
    binary_hub: Option<Res<BinaryAssetHub>>,
    keys: Res<ButtonInput<KeyCode>>,
    mut cursor_moved: MessageReader<CursorMoved>,
    mut mouse_motion: MessageReader<MouseMotion>,
    mut mouse_buttons: MessageReader<MouseButtonInput>,
    mut mouse_wheel: MessageReader<MouseWheel>,
    mut winit_settings: Option<ResMut<WinitSettings>>,
    mut redraw_writer: MessageWriter<RequestRedraw>,
    mut state: Local<NativeFramePacingState>,
) {
    let now_ms = time.elapsed_secs_f64() * 1000.0;
    let had_input = cursor_moved.read().count() > 0
        || mouse_motion.read().count() > 0
        || mouse_buttons.read().count() > 0
        || mouse_wheel.read().count() > 0
        || keys.get_pressed().next().is_some();
    let session_changed = !state.initialized
        || state.last_board_gen != session.board_generation
        || state.last_commands != session.total_applied_commands
        || state.last_hot_reloads != session.hot_reload_count;
    if had_input || session_changed {
        state.last_activity_ms = now_ms;
        state.last_board_gen = session.board_generation;
        state.last_commands = session.total_applied_commands;
        state.last_hot_reloads = session.hot_reload_count;
        state.initialized = true;
    }

    let hub_loading = binary_hub
        .as_deref()
        .is_some_and(|hub| hub.decode_summary().loading > 0);
    let in_cooldown = now_ms - state.last_activity_ms < FRAME_PACING_COOLDOWN_MS;
    let surface_active = session.surface.has_active_frame_activity(now_ms);
    let active = hub_loading || in_cooldown || surface_active;

    if let Some(settings) = winit_settings.as_mut() {
        let next_focused = if active {
            UpdateMode::Continuous
        } else {
            UpdateMode::Reactive {
                wait: IDLE_HEARTBEAT_FOCUSED,
                react_to_device_events: true,
                react_to_user_events: true,
                react_to_window_events: true,
            }
        };
        let next_unfocused = if active {
            UpdateMode::reactive_low_power(ACTIVE_HEARTBEAT_UNFOCUSED)
        } else {
            UpdateMode::reactive_low_power(IDLE_HEARTBEAT_UNFOCUSED)
        };
        if settings.focused_mode != next_focused || settings.unfocused_mode != next_unfocused {
            settings.focused_mode = next_focused;
            settings.unfocused_mode = next_unfocused;
        }
    }
    if active || state.was_active {
        redraw_writer.write(RequestRedraw);
    }
    state.was_active = active;
}

#[allow(clippy::too_many_arguments)]
fn handle_native_player_pointer_input(
    keys: Res<ButtonInput<KeyCode>>,
    mut cursor_moved: MessageReader<CursorMoved>,
    mut mouse_motion: MessageReader<MouseMotion>,
    mut mouse_buttons: MessageReader<MouseButtonInput>,
    mut mouse_wheel: MessageReader<MouseWheel>,
    mut cursor_q: Query<&mut CursorOptions, With<PrimaryWindow>>,
    mut session: ResMut<PlayerSessionState>,
    mut staging: ResMut<ScriptInputStaging>,
) {
    let shift = keys.pressed(KeyCode::ShiftLeft) || keys.pressed(KeyCode::ShiftRight);
    let ctrl = keys.pressed(KeyCode::ControlLeft)
        || keys.pressed(KeyCode::ControlRight)
        || keys.pressed(KeyCode::SuperLeft)
        || keys.pressed(KeyCode::SuperRight);
    let space = keys.pressed(KeyCode::Space);
    let wants_pointer_lock = session.surface.active_camera_requests_pointer_lock();

    if (keys.just_pressed(KeyCode::Escape) || !wants_pointer_lock)
        && let Ok(mut cursor_opts) = cursor_q.single_mut()
        && cursor_opts.grab_mode != CursorGrabMode::None
    {
        cursor_opts.grab_mode = CursorGrabMode::None;
        cursor_opts.visible = true;
        session.surface.set_pointer_lock(false);
    }

    let is_locked = cursor_q
        .single()
        .is_ok_and(|c| c.grab_mode == CursorGrabMode::Locked);
    if is_locked {
        for ev in mouse_motion.read() {
            session.surface.pointer_move_delta(ev.delta.x, ev.delta.y);
        }
    } else {
        let _ = mouse_motion.read().count();
    }

    for ev in cursor_moved.read() {
        session
            .surface
            .pointer_move(ev.position.x, ev.position.y, shift, space);
    }

    let pointer_xy = session
        .surface
        .pointer_pos2()
        .map_or([0.0, 0.0], |p| [p.x, p.y]);
    for ev in mouse_buttons.read() {
        let btn = match ev.button {
            MouseButton::Left => 0,
            MouseButton::Middle => 1,
            MouseButton::Right => 2,
            _ => continue,
        };
        match ev.state {
            ButtonState::Pressed => {
                if btn == 0
                    && wants_pointer_lock
                    && let Ok(mut cursor_opts) = cursor_q.single_mut()
                {
                    cursor_opts.grab_mode = CursorGrabMode::Locked;
                    cursor_opts.visible = false;
                    session.surface.set_pointer_lock(true);
                }
                session
                    .surface
                    .pointer_down(pointer_xy[0], pointer_xy[1], btn, shift, ctrl, space);
            }
            ButtonState::Released => {
                let prev_selected = session.surface.doc.selected_ids.clone();
                session
                    .surface
                    .pointer_up(pointer_xy[0], pointer_xy[1], true);
                let already_clicked = forward_surface_events_to_scripts(
                    &mut session.surface,
                    &mut staging,
                    pointer_xy,
                );
                if btn == 0 {
                    let next_selected = session.surface.doc.selected_ids.clone();
                    if let Some(target_node) = next_selected.first()
                        && next_selected != prev_selected
                        && !already_clicked.contains(target_node)
                    {
                        staging.push_immediate_event(ScriptEventInput {
                            target_node_id: Some(target_node.clone()),
                            event_name: "click".to_owned(),
                            payload_json: format!(
                                r#"{{"button":0,"x":{:.1},"y":{:.1}}}"#,
                                pointer_xy[0], pointer_xy[1]
                            ),
                        });
                    }
                }
            }
        }
    }

    for ev in mouse_wheel.read() {
        let scale = match ev.unit {
            MouseScrollUnit::Line => 40.0,
            MouseScrollUnit::Pixel => 1.0,
        };
        session.surface.wheel(
            pointer_xy[0],
            pointer_xy[1],
            -ev.x * scale,
            -ev.y * scale,
            ctrl,
            shift,
        );
    }
}

fn handle_native_player_shortcuts(
    keys: Res<ButtonInput<KeyCode>>,
    mut session: ResMut<PlayerSessionState>,
    mut window_q: Query<&mut Window, With<PrimaryWindow>>,
    worker: Option<Res<crate::realtime::PlayerRealtimeWorker>>,
) {
    let toggle_fullscreen = keys.just_pressed(KeyCode::F11)
        || (keys.just_pressed(KeyCode::Enter)
            && (keys.pressed(KeyCode::AltLeft) || keys.pressed(KeyCode::AltRight)));
    if toggle_fullscreen && let Ok(mut window) = window_q.single_mut() {
        window.mode = match window.mode {
            WindowMode::Windowed => WindowMode::BorderlessFullscreen(MonitorSelection::Current),
            _ => WindowMode::Windowed,
        };
    }

    let switched =
        if keys.just_pressed(KeyCode::BracketRight) || keys.just_pressed(KeyCode::PageDown) {
            session.next_board()
        } else if keys.just_pressed(KeyCode::BracketLeft) || keys.just_pressed(KeyCode::PageUp) {
            session.prev_board()
        } else {
            false
        };
    if switched {
        if let Ok(mut window) = window_q.single_mut() {
            window.title = format!(
                "{} — {}",
                session.package.project_name,
                session.active_board_name()
            );
        }
        if let Some(w) = worker.as_ref() {
            w.update_subscribe(Some(session.active_board_id().to_owned()), None);
        }
    }
}

#[derive(SystemParam)]
struct Native3dSyncAssets<'w, 's> {
    meshes: ResMut<'w, Assets<Mesh>>,
    materials: ResMut<'w, Assets<StandardMaterial>>,
    local_cloud_materials: ResMut<'w, Assets<LocalizedCloudMaterial>>,
    binary_hub: Res<'w, BinaryAssetHub>,
    visual_registry: ResMut<'w, NodeVisualRegistry>,
    clock: Res<'w, SceneRuntimeClock>,
    light3d_state: Res<'w, Light3dRuntimeState>,
    weather_state: Res<'w, WeatherRuntimeState>,
    revisions: Local<'s, SyncedRevisions>,
}

fn sync_native_3d_scene_system(
    mut commands: Commands,
    session: Res<PlayerSessionState>,
    window_q: Query<&Window, With<PrimaryWindow>>,
    mut cam_q: Query<(&mut Transform, &mut Camera, &mut Projection), With<NativePlayerCamera3d>>,
    existing_3d: Query<(Entity, &TwinSceneEntity)>,
    mut light3d_backdrops: Query<
        (
            Entity,
            &mut Light3dBackdropQuad,
            &mut Transform,
            &mut Visibility,
        ),
        Without<NativePlayerCamera3d>,
    >,
    mut assets: Native3dSyncAssets,
) {
    let Ok(window) = window_q.single() else {
        return;
    };
    let Ok((mut transform, mut camera, mut projection)) = cam_q.single_mut() else {
        return;
    };

    let window_phys = UVec2::new(
        window.physical_width().max(1),
        window.physical_height().max(1),
    );
    let weather_mods = assets.weather_state.slot_surface_modifiers(0);
    sync_slot_3d_with_context(Scene3dSyncContext {
        slot: 0,
        state: &session.surface,
        window_logical_size: Vec2::new(window.width().max(1.0), window.height().max(1.0)),
        window_phys_size: window_phys,
        scale_factor: window.scale_factor().max(0.1),
        clock: &assets.clock,
        light3d: &assets.light3d_state,
        weather_mods,
        revisions: &mut assets.revisions,
        commands: &mut commands,
        meshes: &mut assets.meshes,
        materials: &mut assets.materials,
        local_cloud_materials: &mut assets.local_cloud_materials,
        existing: &existing_3d,
        binary_hub: Some(&assets.binary_hub),
        visual_registry: Some(&mut assets.visual_registry),
        fx_diagnostics: None,
        cam_transform: &mut transform,
        cam_component: &mut camera,
    });

    let viewport_phys = camera
        .viewport
        .as_ref()
        .map_or(window_phys, |vp| vp.physical_size);
    let scale_factor = window.scale_factor().max(0.1);
    let proj_params = session.surface.active_projection_params([
        viewport_phys.x.max(1) as f32 / scale_factor,
        viewport_phys.y.max(1) as f32 / scale_factor,
    ]);
    sync_camera_projection(&mut camera, &mut projection, &proj_params, viewport_phys);
    sync_slot_light3d_backdrop(
        Light3dBackdropSyncInput {
            slot: 0,
            active_3d: camera.is_active,
            light3d_active: assets.light3d_state.is_active(0),
            twin_doc: session.surface.active_twin_settings(),
            active_camera_id: session.surface.active_camera_id.as_deref(),
            cam_transform: &transform,
            projection: &projection,
            binary_hub: Some(&assets.binary_hub),
        },
        &mut commands,
        &mut assets.meshes,
        &mut assets.materials,
        &mut light3d_backdrops,
    );
}

type NativeCam2dFilter = (
    With<NativePlayerCamera2d>,
    Without<NativePlayerCamera3d>,
    Without<NativeBackdropBlurCamera2d>,
    Without<NativeForeboardCamera2d>,
);

type NativeBlurCamFilter = (
    With<NativeBackdropBlurCamera2d>,
    Without<NativePlayerCamera3d>,
    Without<NativePlayerCamera2d>,
    Without<NativeForeboardCamera2d>,
);

type NativeForeCamFilter = (
    With<NativeForeboardCamera2d>,
    Without<NativePlayerCamera3d>,
    Without<NativePlayerCamera2d>,
    Without<NativeBackdropBlurCamera2d>,
);

#[derive(Default)]
struct NativeBackdropBlurState {
    active: bool,
    fore_cam_entity: Option<Entity>,
    underlay_target: Option<(UVec2, f32, Handle<Image>)>,
}

#[derive(SystemParam)]
struct NativeForeboardBlurParams<'w, 's> {
    commands: Commands<'w, 's>,
    images: ResMut<'w, Assets<Image>>,
    cjk_fonts: Option<Res<'w, NativePlayerCjkFonts>>,
    state: Local<'s, NativeBackdropBlurState>,
    blur_cam_q: Query<'w, 's, (Entity, &'static mut Camera), NativeBlurCamFilter>,
    fore_cam_q: Query<
        'w,
        's,
        (
            &'static mut Camera,
            &'static mut EguiContext,
            &'static mut EguiFullOutput,
        ),
        NativeForeCamFilter,
    >,
}

#[allow(clippy::too_many_arguments)]
fn paint_native_2d_overlay_system(
    time: Res<Time>,
    mut session: ResMut<PlayerSessionState>,
    visual_registry: Res<NodeVisualRegistry>,
    mut pending_3d_events: ResMut<Pending3dEvents>,
    window_q: Query<&Window, With<PrimaryWindow>>,
    cam3d_q: Query<(Entity, &Camera, &GlobalTransform), With<NativePlayerCamera3d>>,
    mut cam2d_q: Query<
        (Entity, &mut Camera, &mut EguiContext, &mut EguiFullOutput),
        NativeCam2dFilter,
    >,
    mut foreboard_blur: NativeForeboardBlurParams<'_, '_>,
) {
    let Ok(window) = window_q.single() else {
        return;
    };
    let Ok((cam2d_entity, mut cam2d, mut egui_ctx, mut egui_output)) = cam2d_q.single_mut() else {
        return;
    };
    let now_ms = time.elapsed_secs_f64() * 1000.0;
    let unix_sec = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0.0, |d| d.as_secs_f64());

    let bounds_rev = visual_registry.bounds_revision(0);
    if session.surface.node_world_bounds_revision != bounds_rev {
        session
            .surface
            .sync_node_world_bounds(visual_registry.slot_bounds_snapshot(0));
        session.surface.node_world_bounds_revision = bounds_rev;
    }
    let poses_rev = visual_registry.live_poses_revision(0);
    if session.surface.live_poses_revision != poses_rev {
        session.surface.sync_live_animation_poses(
            visual_registry.slot_live_node_poses_snapshot(0),
            visual_registry.slot_live_camera_poses_snapshot(0),
        );
        session.surface.live_poses_revision = poses_rev;
    }
    let extra_3d = pending_3d_events.drain_for_slot(0);
    if !extra_3d.is_empty() {
        session.surface.sync_marker_events_from_3d(&extra_3d);
    }

    let cam3d_info = cam3d_q.single().ok();
    let cam3d_entity = cam3d_info.map(|(entity, _, _)| entity);
    let (projected_boxes, projected_gizmo) = if let Some((_, cam3d, cam3d_gt)) = cam3d_info {
        (
            project_selected_3d_boxes(&session.surface, cam3d, cam3d_gt),
            project_3d_gizmo(&session.surface, cam3d, cam3d_gt),
        )
    } else {
        (Vec::new(), None)
    };

    session
        .surface
        .step_frame_with_telemetry(now_ms, FrameTelemetryInput::default());

    let scale_factor = window.scale_factor().max(0.1);
    let blur_uniform = resolve_foreboard_backdrop_blur(
        &session.surface.doc,
        [window.width().max(1.0), window.height().max(1.0)],
        scale_factor,
    );
    if blur_uniform.is_active() {
        if foreboard_blur.state.fore_cam_entity.is_none() {
            let mut fore_egui_context = EguiContext::default();
            if let Some(cached) = foreboard_blur.cjk_fonts.as_deref() {
                let _ = apply_cjk_fonts_to_egui_context(&mut fore_egui_context, cached.0.as_ref());
            } else {
                let cjk_fonts = discover_native_cjk_fonts(session.package.asset_base.as_deref());
                let _ = apply_cjk_fonts_to_egui_context(&mut fore_egui_context, cjk_fonts.as_ref());
            }
            let init_out = {
                let fctx = fore_egui_context.get_mut();
                fctx.begin_pass(bevy_egui::egui::RawInput::default());
                fctx.end_pass()
            };
            let fore_e = foreboard_blur
                .commands
                .spawn((
                    NativeForeboardCamera2d,
                    Camera2d,
                    Camera {
                        order: 3,
                        is_active: false,
                        clear_color: ClearColorConfig::Custom(Color::NONE),
                        ..default()
                    },
                    RenderLayers::none(),
                    Msaa::Off,
                    Tonemapping::None,
                    fore_egui_context,
                    EguiContextSettings {
                        run_manually: true,
                        enable_ime: false,
                        ..default()
                    },
                    EguiFullOutput(Some(init_out)),
                ))
                .id();
            foreboard_blur.state.fore_cam_entity = Some(fore_e);
            session.surface.dirty_draw = true;
        }
        if let Ok((mut fore_cam, mut fore_ctx, mut fore_out)) =
            foreboard_blur.fore_cam_q.single_mut()
        {
            let phys_size = UVec2::new(
                window.physical_width().max(1),
                window.physical_height().max(1),
            );
            let mut need_rebind = !foreboard_blur.state.active;
            let underlay_handle = match foreboard_blur.state.underlay_target.as_ref() {
                Some((sz, sf, handle)) if *sz == phys_size && (*sf - scale_factor).abs() < 1e-4 => {
                    handle.clone()
                }
                _ => {
                    let mut img = Image::new_target_texture(
                        phys_size.x,
                        phys_size.y,
                        TextureFormat::Rgba8UnormSrgb,
                        None,
                    );
                    img.texture_descriptor.usage |=
                        TextureUsages::TEXTURE_BINDING | TextureUsages::RENDER_ATTACHMENT;
                    let handle = foreboard_blur.images.add(img);
                    foreboard_blur.state.underlay_target =
                        Some((phys_size, scale_factor, handle.clone()));
                    need_rebind = true;
                    handle
                }
            };
            if need_rebind {
                let img_target = RenderTarget::Image(ImageRenderTarget {
                    handle: underlay_handle.clone(),
                    scale_factor,
                });
                if let Some(cam3d_e) = cam3d_entity {
                    foreboard_blur
                        .commands
                        .entity(cam3d_e)
                        .insert(img_target.clone());
                }
                foreboard_blur
                    .commands
                    .entity(cam2d_entity)
                    .insert(img_target);
                foreboard_blur.state.active = true;
            }
            if let Ok((blur_entity, mut blur_cam)) = foreboard_blur.blur_cam_q.single_mut() {
                blur_cam.is_active = true;
                foreboard_blur
                    .commands
                    .entity(blur_entity)
                    .insert(ForeboardBackdropBlurSettings {
                        uniform: blur_uniform,
                        underlay_image: underlay_handle,
                    });
            }
            fore_cam.is_active = true;
            paint_surface_2d_split(
                &mut session.surface,
                window.width().max(1.0),
                window.height().max(1.0),
                scale_factor,
                now_ms,
                unix_sec,
                &projected_boxes,
                projected_gizmo.as_ref(),
                &mut cam2d,
                &mut egui_ctx,
                &mut egui_output,
                Some((&mut fore_cam, &mut fore_ctx, &mut fore_out)),
            );
        } else {
            paint_surface_2d_split(
                &mut session.surface,
                window.width().max(1.0),
                window.height().max(1.0),
                scale_factor,
                now_ms,
                unix_sec,
                &projected_boxes,
                projected_gizmo.as_ref(),
                &mut cam2d,
                &mut egui_ctx,
                &mut egui_output,
                None,
            );
        }
    } else {
        if foreboard_blur.state.active {
            let default_win = RenderTarget::default();
            if let Some(cam3d_e) = cam3d_entity {
                foreboard_blur
                    .commands
                    .entity(cam3d_e)
                    .insert(default_win.clone());
            }
            foreboard_blur
                .commands
                .entity(cam2d_entity)
                .insert(default_win);
            if let Ok((blur_entity, _)) = foreboard_blur.blur_cam_q.single_mut() {
                foreboard_blur
                    .commands
                    .entity(blur_entity)
                    .remove::<ForeboardBackdropBlurSettings>();
            }
            foreboard_blur.state.active = false;
            foreboard_blur.state.underlay_target = None;
            session.surface.dirty_draw = true;
        }
        if let Some(fore_e) = foreboard_blur.state.fore_cam_entity.take() {
            foreboard_blur.commands.entity(fore_e).try_despawn();
        }
        if let Ok((_, mut blur_cam)) = foreboard_blur.blur_cam_q.single_mut() {
            blur_cam.is_active = false;
        }
        paint_surface_2d_split(
            &mut session.surface,
            window.width().max(1.0),
            window.height().max(1.0),
            scale_factor,
            now_ms,
            unix_sec,
            &projected_boxes,
            projected_gizmo.as_ref(),
            &mut cam2d,
            &mut egui_ctx,
            &mut egui_output,
            None,
        );
    }
}
