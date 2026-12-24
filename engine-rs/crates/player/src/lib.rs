//! Native Bevy desktop player (`digitaltwin-player`) for DigitalTwin `.dtpj` deployment packages.
//!
//! Implements the native desktop runtime outlined in `docs/DESKTOP_NATIVE_PLAYER_ARCHITECTURE.md`:
//! - Loads `.dtpj` (`DTPJ` FlatBuffers) deployment packages, `.dtcd` canvas snapshots, and `.dtscene`
//!   scenes with `--project` and `--board` CLI flags.
//! - Reuses `digitaltwin-scene`, `digitaltwin-protocol`, `digitaltwin-render`, and
//!   `digitaltwin-scripting`.
//! - Mounts [`digitaltwin_scripting::TwinScriptingPlugin`] +
//!   [`digitaltwin_scripting::ScriptRuntimeHandle::spawn_native`] (`mlua` Lua 5.4 background thread)
//!   so business logic runs off the main render thread via Command Pattern channels.
//! - Optional `mcp` feature enables first-party `bevy_remote` (`=0.20.1`, `http` + `bevy_asset`
//!   only, single localhost port without render-subapp port `15703`) on windowed launches for the
//!   external `bevy_brp_mcp` (`0.24.1`) MCP server (port via `BRP_EXTRAS_PORT`, `1024..=65534`,
//!   default `15702`).
//!   `bevy_brp_extras` (`0.24.1`) is intentionally excluded because it pins `image = "=0.25.9"`
//!   (downgrading `image`/`moxcms` workspace-wide), enables `serde_json/preserve_order`, and forces
//!   `bevy_remote/bevy_render` (port `15703`).

pub mod cli;
pub mod package;
pub mod realtime;
pub mod runtime;

use bevy::{
    MinimalPlugins,
    asset::{
        AssetMetaCheck, AssetPlugin,
        io::{
            AssetSourceBuilder,
            memory::{Dir, MemoryAssetReader},
        },
    },
    prelude::*,
    window::{WindowMode, WindowPlugin},
};
use digitaltwin_render::MemoryAssetDir;

pub use cli::{CliParseError, PlayerLaunchConfig, parse_args, usage_text};
pub use package::{
    LayerDataBinding, LoadedBoard, LoadedProjectPackage, PackageLoadError, RemoteDiscoveryHeaders,
    RemotePublishedPackage, builtin_demo_package, fetch_remote_published_package,
    fetch_remote_published_package_async, load_dtpj_bytes, load_local_package_assets,
    load_project_from_path,
};
pub use realtime::{
    ColumnarTableBatch, DecodedRealtimeTable, MAX_APPEND_ROWS, PlayerRealtimeConfig,
    PlayerRealtimeInbox, PlayerRealtimeStatus, PlayerRealtimeTransport, PlayerRealtimeWorker,
    PlayerSymbolTable, PublicationSyncEvent, RealtimeCellValue, RemoteRoomEvent,
    apply_columnar_batch, decode_columnar_table_frame, derive_ws_url, drain_player_realtime_system,
};
pub use runtime::{
    NativePlayerCamera2d, NativePlayerCamera3d, PlayerSessionState, TwinNativePlayerPlugin,
    TwinNativeWindowedRenderPlugin, apply_cjk_fonts_to_egui_context, build_cjk_font_definitions,
    build_surface_state_from_decoded, discover_native_cjk_fonts, is_supported_font_bytes,
    load_cjk_font_from_paths, native_cjk_font_candidates, setup_native_player_cameras,
};

/// Builds a headless Bevy [`App`] with [`MinimalPlugins`] and [`TwinNativePlayerPlugin`]
/// (`TwinScriptingPlugin` + native `mlua` Lua 5.4 background worker).
pub fn build_headless_player_app(package: LoadedProjectPackage, script_hz: f64) -> App {
    let mut app = App::new();
    app.add_plugins((
        MinimalPlugins,
        TwinNativePlayerPlugin::new(package, script_hz),
    ));
    app
}

/// Builds a headless Bevy [`App`] with an attached [`PlayerRealtimeWorker`] connected to `realtime`.
pub fn build_headless_player_app_with_realtime(
    package: LoadedProjectPackage,
    script_hz: f64,
    realtime: PlayerRealtimeConfig,
) -> App {
    let mut app = build_headless_player_app(package, script_hz);
    let (worker, inbox) = PlayerRealtimeWorker::spawn(realtime);
    app.insert_resource(inbox);
    app.insert_resource(worker);
    app
}

/// Matches `bevy_brp_mcp` 0.24.1 `VALID_PORT_RANGE` (non-privileged; avoids `u16::MAX` saturation).
#[cfg(feature = "mcp")]
const BRP_MIN_PORT: u16 = 1024;
#[cfg(feature = "mcp")]
const BRP_MAX_PORT: u16 = 65534;

#[cfg(feature = "mcp")]
fn resolve_brp_port_from(raw: Result<String, std::env::VarError>) -> u16 {
    let default_port = bevy_remote::http::DEFAULT_PORT;
    match raw {
        Ok(value) => {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                return default_port;
            }
            if !trimmed.bytes().all(|b| b.is_ascii_digit()) {
                bevy::log::warn!(
                    "digitaltwin-player: invalid BRP_EXTRAS_PORT {trimmed:?}, \
                     using default {default_port}"
                );
                return default_port;
            }
            match trimmed.parse::<u16>() {
                Ok(port) if (BRP_MIN_PORT..=BRP_MAX_PORT).contains(&port) => port,
                _ => {
                    bevy::log::warn!(
                        "digitaltwin-player: invalid BRP_EXTRAS_PORT {trimmed:?} \
                         (expected {BRP_MIN_PORT}..={BRP_MAX_PORT}), \
                         using default {default_port}"
                    );
                    default_port
                }
            }
        }
        Err(std::env::VarError::NotPresent) => default_port,
        Err(std::env::VarError::NotUnicode(_)) => {
            bevy::log::warn!(
                "digitaltwin-player: non-UTF-8 BRP_EXTRAS_PORT, using default {default_port}"
            );
            default_port
        }
    }
}

/// Probes `127.0.0.1:<port>` before registering `bevy_remote` plugins because
/// `RemoteHttpPlugin` detaches its bind task and silently drops bind errors.
/// A narrow TOCTOU window remains between dropping the probe listener and `Startup` binding.
#[cfg(feature = "mcp")]
fn configure_brp_plugins(
    app: &mut App,
    raw_port: Result<String, std::env::VarError>,
) -> Option<u16> {
    let brp_port = resolve_brp_port_from(raw_port);
    let brp_addr = bevy_remote::http::DEFAULT_ADDR;
    match std::net::TcpListener::bind((brp_addr, brp_port)) {
        Ok(listener) => {
            drop(listener);
            bevy::log::info!("digitaltwin-player: BRP enabled on http://{brp_addr}:{brp_port}");
            app.add_plugins((
                bevy_remote::RemotePlugin::default(),
                bevy_remote::http::RemoteHttpPlugin::default().with_port(brp_port),
            ));
            Some(brp_port)
        }
        Err(err) => {
            bevy::log::warn!(
                "digitaltwin-player: BRP disabled; cannot bind http://{brp_addr}:{brp_port}: {err}"
            );
            None
        }
    }
}

/// Launches the full GPU-rendered native Bevy desktop window for `package` and `config`.
pub fn run_native_player(package: LoadedProjectPackage, config: &PlayerLaunchConfig) {
    let rt_cfg = PlayerRealtimeConfig::from_launch_config(config);
    run_native_player_with_realtime(package, config, rt_cfg);
}

/// Launches the full GPU-rendered native Bevy desktop window for `package` with an optional
/// pre-resolved [`PlayerRealtimeConfig`] (e.g. from remote discovery headers + guest token).
pub fn run_native_player_with_realtime(
    package: LoadedProjectPackage,
    config: &PlayerLaunchConfig,
    realtime: Option<PlayerRealtimeConfig>,
) {
    let window_title = format!(
        "{} — {}",
        package.project_name, package.boards[package.initial_board_index].name
    );
    let window_mode = if config.fullscreen {
        WindowMode::BorderlessFullscreen(MonitorSelection::Current)
    } else {
        WindowMode::Windowed
    };

    let mut app = App::new();
    let mem_dir = Dir::default();
    let mem_dir_reader = mem_dir.clone();
    app.register_asset_source(
        "mem",
        AssetSourceBuilder::new(move || {
            Box::new(MemoryAssetReader {
                root: mem_dir_reader.clone(),
            })
        }),
    );
    app.insert_resource(MemoryAssetDir(mem_dir));
    app.add_plugins(
        DefaultPlugins
            .set(AssetPlugin {
                meta_check: AssetMetaCheck::Never,
                ..default()
            })
            .set(WindowPlugin {
                primary_window: Some(Window {
                    title: window_title,
                    mode: window_mode,
                    ..default()
                }),
                ..default()
            }),
    )
    .add_plugins((
        TwinNativePlayerPlugin::new(package, config.script_hz),
        TwinNativeWindowedRenderPlugin,
    ));
    #[cfg(feature = "mcp")]
    let _ = configure_brp_plugins(&mut app, std::env::var("BRP_EXTRAS_PORT"));
    if !config.params.is_empty() {
        let mut session = app.world_mut().resource_mut::<PlayerSessionState>();
        for (k, v) in &config.params {
            session.runtime_params.insert(k.clone(), v.clone());
        }
    }
    if let Some(rt_cfg) = realtime {
        let (worker, inbox) = PlayerRealtimeWorker::spawn(rt_cfg);
        app.insert_resource(inbox);
        app.insert_resource(worker);
    }
    app.run();
}

#[cfg(test)]
mod tests {
    use std::time::{Duration, Instant};

    use digitaltwin_protocol::{
        PublishedBoardEntry, PublishedProjectPackage, encode_canvas_document,
        encode_published_project,
    };
    use digitaltwin_scene::{
        ActiveRole, BoardLayerStack, BoardSettings, CameraPose, CanvasDocument, RenderMode,
        SceneView, TwinAutoSelectMode, TwinExtensionScript, TwinMarkerItem, TwinMarkerState,
        TwinNodeKind, TwinNodePayload, TwinPropValue, TwinSceneDocument, TwinSceneNode, ZoomMode,
    };
    use digitaltwin_scripting::{
        AlarmSeverity, ScriptBackendKind, ScriptBridge, ScriptInputStaging, ScriptRuntimeStats,
        TelemetrySample,
    };

    use super::{
        CliParseError, PlayerLaunchConfig, PlayerSessionState, build_headless_player_app,
        load_dtpj_bytes, parse_args,
    };

    #[test]
    fn cli_parses_documented_player_launch_flags_and_rejects_invalid_inputs() {
        let cfg = parse_args([
            "--project",
            "/tmp/factory-deploy.dtpj",
            "--board",
            "board-workshop",
            "--asset-base",
            "http://127.0.0.1:8080",
            "--server",
            "http://127.0.0.1:8080/",
            "--slug",
            "smart-factory",
            "--wt-url",
            "https://127.0.0.1:4433/dt/realtime",
            "--wt-cert-sha256",
            &"ab".repeat(32),
            "--guest-password",
            "pw-123",
            "--param",
            "line=A1",
            "--param=zone=north",
            "--fullscreen",
            "--script-hz",
            "10",
            "--headless-ticks",
            "5",
        ])
        .expect("valid CLI flags");
        assert_eq!(
            cfg,
            PlayerLaunchConfig {
                project_path: Some("/tmp/factory-deploy.dtpj".into()),
                board_id: Some("board-workshop".to_owned()),
                asset_base: Some("http://127.0.0.1:8080".to_owned()),
                server_url: Some("http://127.0.0.1:8080".to_owned()),
                slug: Some("smart-factory".to_owned()),
                wt_url: Some("https://127.0.0.1:4433/dt/realtime".to_owned()),
                wt_cert_sha256: Some("ab".repeat(32)),
                guest_password: Some("pw-123".to_owned()),
                remote_room_id: None,
                params: vec![
                    ("line".to_owned(), "A1".to_owned()),
                    ("zone".to_owned(), "north".to_owned()),
                ],
                fullscreen: true,
                script_hz: 10.0,
                headless_ticks: Some(5),
                show_help: false,
            }
        );

        assert!(matches!(
            parse_args(["--wt-cert-sha256", "not-hex"]),
            Err(CliParseError::InvalidValue {
                flag: "--wt-cert-sha256",
                ..
            })
        ));
        assert!(matches!(
            parse_args(["--param", "missing_equals"]),
            Err(CliParseError::InvalidValue {
                flag: "--param",
                ..
            })
        ));

        let eq_cfg = parse_args(["--project=/tmp/a.dtpj", "--board=b2"]).expect("equals syntax");
        assert_eq!(eq_cfg.project_path, Some("/tmp/a.dtpj".into()));
        assert_eq!(eq_cfg.board_id.as_deref(), Some("b2"));

        assert!(matches!(
            parse_args(["--script-hz", "60"]),
            Err(CliParseError::InvalidValue {
                flag: "--script-hz",
                ..
            })
        ));
        assert!(matches!(
            parse_args(["--unknown"]),
            Err(CliParseError::UnknownFlag(_))
        ));
    }

    #[test]
    fn native_player_loads_dtpj_board_and_runs_mlua_lua54_commands_end_to_end() {
        let board_1_doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "board-home".to_owned(),
                name: "首页总览".to_owned(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(TwinSceneDocument {
                    nodes: vec![TwinSceneNode {
                        id: "home_box".to_owned(),
                        name: "首页建筑".to_owned(),
                        kind: TwinNodeKind::Primitive,
                        ..TwinSceneNode::default()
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

        let board_2_doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "board-pump".to_owned(),
                name: "泵房监控".to_owned(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(TwinSceneDocument {
                    nodes: vec![
                        TwinSceneNode {
                            id: "pump_01".to_owned(),
                            name: "主循环泵".to_owned(),
                            kind: TwinNodeKind::Primitive,
                            position: [0.0, 1.0, 0.0],
                            ..TwinSceneNode::default()
                        },
                        TwinSceneNode {
                            id: "turbine_01".to_owned(),
                            name: "冷却风机".to_owned(),
                            kind: TwinNodeKind::GltfModel,
                            payload: Some(TwinNodePayload::GltfModel {
                                model_url: "fan.glb".to_owned(),
                                animation_clips: vec!["Idle".to_owned(), "Boost".to_owned()],
                                active_clip: Some("Idle".to_owned()),
                                show_sub_elements: false,
                                clipping_enabled: false,
                                clipping_normal: [0.0, 1.0, 0.0],
                                clipping_distance: 0.0,
                            }),
                            ..TwinSceneNode::default()
                        },
                        TwinSceneNode {
                            id: "badge_01".to_owned(),
                            name: "温度标牌".to_owned(),
                            kind: TwinNodeKind::Marker,
                            payload: Some(TwinNodePayload::Marker {
                                marker_key: "badge_01".to_owned(),
                                simultaneous_select: false,
                                click_to_deselect: true,
                                hide_unselected_on_select: false,
                                position_tween: false,
                                auto_select: TwinAutoSelectMode::None,
                                carousel_interval_sec: 5.0,
                                disable_lighting: false,
                                self_lit: true,
                                lod_distance: 500.0,
                                states: vec![TwinMarkerState {
                                    state_id: "default".to_owned(),
                                    label: "待机".to_owned(),
                                    body_kind: 0,
                                    body_url: None,
                                    text_color: "#ffffff".to_owned(),
                                    text_size: 14.0,
                                }],
                                items: vec![TwinMarkerItem {
                                    key: "m1".to_owned(),
                                    name: "待机".to_owned(),
                                    position: [0.0, 2.5, 0.0],
                                    lon_lat_alt: [0.0, 0.0, 0.0],
                                    use_geo: false,
                                    state_id: "default".to_owned(),
                                    popup_panel_uid: None,
                                }],
                            }),
                            ..TwinSceneNode::default()
                        },
                    ],
                    extensions: vec![TwinExtensionScript {
                        id: "lua_pump_guard".to_owned(),
                        target_node_id: Some("pump_01".to_owned()),
                        name: "原生Lua54泵房告警".to_owned(),
                        enabled: true,
                        code: r##"-- @lang: lua54
local THRESHOLD <const> = 85.0

function on_init(ctx)
  twin.emit_event("native_player_ready", { version = _VERSION, target = ctx.target_node_id })
end

function on_tick(snapshot, ctx)
  local temp = snapshot.telemetry["pump_01"]["temperature"]
  if type(temp) == "number" and temp >= THRESHOLD and not twin.state.alarmed then
    twin.state.alarmed = true
    twin.set_highlight("pump_01", "#ff2d2d", 3.0, 2.0)
    twin.play_animation("turbine_01", "Boost", { speed = 2.0, loop = true })
    twin.set_badge_text("badge_01", "过温 " .. tostring(temp) .. "°C", {
      item_key = "m1",
      color = "#ff4d4f",
      font_size = 18,
    })
    twin.raise_alarm("NATIVE_OVERHEAT", "temp=" .. tostring(temp), "critical", "pump_01")
  end
end
"##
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

        let dtcd_1 = encode_canvas_document(&board_1_doc, &[], &[], &[], &[]);
        let dtcd_2 = encode_canvas_document(&board_2_doc, &[], &[], &[], &[]);
        let dtpj_bytes = encode_published_project(&PublishedProjectPackage {
            name: "智慧厂区原生项目".to_owned(),
            project_id: Some("proj-native".to_owned()),
            published_slug: Some("native-factory".to_owned()),
            published_revision: Some("r1".to_owned()),
            draft_revision: None,
            exported_at_ms: 1_700_000_000_000,
            boards: vec![
                PublishedBoardEntry {
                    id: "board-home".to_owned(),
                    name: "首页总览".to_owned(),
                    canvas_snapshot: dtcd_1,
                    textures: Vec::new(),
                },
                PublishedBoardEntry {
                    id: "board-pump".to_owned(),
                    name: "泵房监控".to_owned(),
                    canvas_snapshot: dtcd_2,
                    textures: Vec::new(),
                },
            ],
            assets: Vec::new(),
        });

        let loaded = load_dtpj_bytes(&dtpj_bytes, Some("board-pump"), None).expect("load DTPJ");
        assert_eq!(loaded.initial_board_index, 1);

        let mut app = build_headless_player_app(loaded, 10.0);
        assert_eq!(
            app.world().resource::<ScriptBridge>().backend_kind(),
            Some(ScriptBackendKind::NativeMluaLua54)
        );
        assert_eq!(
            app.world()
                .resource::<PlayerSessionState>()
                .active_board_id(),
            "board-pump"
        );

        // Push IoT telemetry into staging; FixedUpdate will batch and ship to mlua worker.
        app.world_mut()
            .resource_mut::<ScriptInputStaging>()
            .push_telemetry(TelemetrySample {
                node_id: "pump_01".to_owned(),
                metric: "temperature".to_owned(),
                value: Some(93.5),
                text: None,
                timestamp_ms: 1_700_000_000_500.0,
            });

        let deadline = Instant::now() + Duration::from_secs(4);
        while Instant::now() < deadline {
            app.update();
            let stats = app.world().resource::<ScriptRuntimeStats>();
            let session = app.world().resource::<PlayerSessionState>();
            if stats.ticks_completed >= 1 && !session.alarms.is_empty() {
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }

        let session = app.world().resource::<PlayerSessionState>();
        assert!(
            session.emitted_events.iter().any(
                |e| e.event_name == "native_player_ready" && e.payload_json.contains("Lua 5.4")
            ),
            "expected native on_init event, got: {:?}",
            session.emitted_events
        );
        assert!(
            session.alarms.iter().any(|a| {
                a.code == "NATIVE_OVERHEAT"
                    && a.severity == AlarmSeverity::Critical
                    && a.message.contains("93.5")
            }),
            "expected NATIVE_OVERHEAT alarm, got: {:?}",
            session.alarms
        );

        let twin = session
            .surface
            .active_twin_settings()
            .expect("active twin doc");
        let pump = twin.nodes.iter().find(|n| n.id == "pump_01").unwrap();
        assert_eq!(pump.highlight_color.as_deref(), Some("#ff2d2d"));
        assert_eq!(pump.material_id.as_deref(), Some("__lua_emissive:pump_01"));

        let turbine = twin.nodes.iter().find(|n| n.id == "turbine_01").unwrap();
        assert_eq!(
            turbine.extra_props.get("play-animation"),
            Some(&TwinPropValue::Bool(true))
        );
        assert!(matches!(
            &turbine.payload,
            Some(TwinNodePayload::GltfModel { active_clip: Some(c), .. }) if c == "Boost"
        ));

        let badge = twin.nodes.iter().find(|n| n.id == "badge_01").unwrap();
        assert!(matches!(
            &badge.payload,
            Some(TwinNodePayload::Marker { items, states, .. })
                if items[0].name == "过温 93.5°C" && states[0].text_color == "#ff4d4f"
        ));

        // Verify board switching clears Lua scripts when moving to a script-free board.
        assert_eq!(session.total_applied_commands, 3);
        assert!(
            app.world_mut()
                .resource_mut::<PlayerSessionState>()
                .switch_to_board_id("board-home")
        );
        app.update();
        assert_eq!(
            app.world().resource::<ScriptBridge>().active_script_count(),
            0
        );
    }

    #[test]
    fn windowed_camera_setup_attaches_manual_egui_context_to_2d_camera_only() {
        use bevy::prelude::*;
        use bevy_egui::{EguiContext, EguiContextSettings};

        use super::{NativePlayerCamera2d, NativePlayerCamera3d, setup_native_player_cameras};

        let mut app = App::new();
        app.add_plugins(MinimalPlugins)
            .add_systems(Startup, setup_native_player_cameras);
        app.update();

        let world = app.world_mut();
        let mut cam2d_q = world
            .query_filtered::<(&mut EguiContext, &EguiContextSettings), With<NativePlayerCamera2d>>(
            );
        let (mut egui_ctx, settings) = cam2d_q
            .single_mut(world)
            .expect("NativePlayerCamera2d must have EguiContext + EguiContextSettings");
        assert!(settings.run_manually);

        // When a CJK font is available on this host/workspace, verify the 2D camera's EguiContext
        // actually resolves distinct non-tofu glyphs for Chinese characters.
        if super::discover_native_cjk_fonts(None).is_some() {
            let mut distinct_cjk = false;
            let mut out = egui_ctx.get_mut().run_ui(egui::RawInput::default(), |ui| {
                let g1 = ui.painter().layout_no_wrap(
                    "主".to_owned(),
                    egui::FontId::proportional(15.0),
                    egui::Color32::WHITE,
                );
                let g2 = ui.painter().layout_no_wrap(
                    "中".to_owned(),
                    egui::FontId::proportional(15.0),
                    egui::Color32::WHITE,
                );
                if let (Some(a), Some(b)) = (
                    g1.rows.first().and_then(|r| r.glyphs.first()),
                    g2.rows.first().and_then(|r| r.glyphs.first()),
                ) {
                    distinct_cjk =
                        a.uv_rect != b.uv_rect && a.uv_rect.size.x > 0.0 && b.uv_rect.size.x > 0.0;
                }
            });
            out.textures_delta.clear();
            assert!(
                distinct_cjk,
                "NativePlayerCamera2d EguiContext should render distinct CJK glyphs instead of tofu"
            );
        }

        let mut cam3d_egui_q =
            world.query_filtered::<Entity, (With<NativePlayerCamera3d>, With<EguiContext>)>();
        assert_eq!(cam3d_egui_q.iter(world).count(), 0);

        let mut light_q = world.query::<&DirectionalLight>();
        assert!(light_q.iter(world).count() >= 1);
    }

    #[test]
    fn load_local_package_assets_reads_safe_files_and_rejects_traversal_and_http() {
        use digitaltwin_protocol::{PublishedAssetEntry, PublishedTextureEntry};

        use super::{
            LoadedBoard, LoadedProjectPackage, builtin_demo_package, load_local_package_assets,
        };

        let tmp_dir =
            std::env::temp_dir().join(format!("dt_player_assets_test_{}", std::process::id()));
        // Sibling directory sharing the exact string prefix of `tmp_dir` tests component-aware
        // `Path::starts_with` containment (not naive string prefix matching).
        let outside_dir = std::env::temp_dir().join(format!(
            "dt_player_assets_test_{}_outside",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        let _ = std::fs::remove_dir_all(&outside_dir);
        let assets_sub = tmp_dir.join("assets");
        std::fs::create_dir_all(&assets_sub).expect("create temp assets dir");
        std::fs::create_dir_all(&outside_dir).expect("create temp outside dir");
        let fan_file = assets_sub.join("fan.glb");
        std::fs::write(&fan_file, b"glTF_mock").expect("write mock glb");
        std::fs::write(assets_sub.join("sky.png"), b"\x89PNGmock").expect("write mock png");
        let outside_secret = outside_dir.join("secret.txt");
        std::fs::write(&outside_secret, b"TOP_SECRET").expect("write outside secret");

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside_secret, assets_sub.join("symlink_secret.txt"))
                .expect("create escaping file symlink");
            std::os::unix::fs::symlink(&outside_dir, assets_sub.join("symlink_dir"))
                .expect("create escaping dir symlink");
            std::os::unix::fs::symlink(&fan_file, assets_sub.join("in_tree_alias.glb"))
                .expect("create valid in-tree symlink");
            std::os::unix::fs::symlink(
                assets_sub.join("missing_target.glb"),
                assets_sub.join("broken_symlink.glb"),
            )
            .expect("create broken symlink");
            let loop_a = assets_sub.join("loop_a.glb");
            let loop_b = assets_sub.join("loop_b.glb");
            std::os::unix::fs::symlink(&loop_b, &loop_a).expect("create symlink loop a");
            std::os::unix::fs::symlink(&loop_a, &loop_b).expect("create symlink loop b");
        }

        let mut pkg: LoadedProjectPackage = builtin_demo_package();
        pkg.asset_base = Some(tmp_dir.to_string_lossy().into_owned());
        pkg.assets = vec![
            PublishedAssetEntry {
                key: "fan_model".to_owned(),
                url: "assets/fan.glb".to_owned(),
                mime_type: Some("model/gltf-binary".to_owned()),
                byte_len: 9,
                sha256: None,
            },
            PublishedAssetEntry {
                key: "in_tree_symlink".to_owned(),
                url: "assets/in_tree_alias.glb".to_owned(),
                mime_type: None,
                byte_len: 9,
                sha256: None,
            },
            PublishedAssetEntry {
                key: "broken_symlink".to_owned(),
                url: "assets/broken_symlink.glb".to_owned(),
                mime_type: None,
                byte_len: 0,
                sha256: None,
            },
            PublishedAssetEntry {
                key: "loop_symlink".to_owned(),
                url: "assets/loop_a.glb".to_owned(),
                mime_type: None,
                byte_len: 0,
                sha256: None,
            },
            PublishedAssetEntry {
                key: "dir_not_file".to_owned(),
                url: "assets".to_owned(),
                mime_type: None,
                byte_len: 0,
                sha256: None,
            },
            PublishedAssetEntry {
                key: "evil_traversal".to_owned(),
                url: "../etc/passwd".to_owned(),
                mime_type: None,
                byte_len: 0,
                sha256: None,
            },
            PublishedAssetEntry {
                key: "evil_backslash_traversal".to_owned(),
                url: r"..\secret.txt".to_owned(),
                mime_type: None,
                byte_len: 0,
                sha256: None,
            },
            PublishedAssetEntry {
                key: "evil_backslash_sep".to_owned(),
                url: r"assets\fan.glb".to_owned(),
                mime_type: None,
                byte_len: 0,
                sha256: None,
            },
            PublishedAssetEntry {
                key: "evil_nul_byte".to_owned(),
                url: "assets/fan\0.glb".to_owned(),
                mime_type: None,
                byte_len: 0,
                sha256: None,
            },
            PublishedAssetEntry {
                key: "evil_symlink_file".to_owned(),
                url: "assets/symlink_secret.txt".to_owned(),
                mime_type: None,
                byte_len: 0,
                sha256: None,
            },
            PublishedAssetEntry {
                key: "evil_symlink_dir".to_owned(),
                url: "assets/symlink_dir/secret.txt".to_owned(),
                mime_type: None,
                byte_len: 0,
                sha256: None,
            },
            PublishedAssetEntry {
                key: "evil_file_scheme".to_owned(),
                url: format!("file://{}", outside_secret.display()),
                mime_type: None,
                byte_len: 0,
                sha256: None,
            },
            PublishedAssetEntry {
                key: "evil_protocol_relative".to_owned(),
                url: "//example.com/assets/fan.glb".to_owned(),
                mime_type: None,
                byte_len: 0,
                sha256: None,
            },
            PublishedAssetEntry {
                key: "remote_http".to_owned(),
                url: "https://example.com/model.glb".to_owned(),
                mime_type: None,
                byte_len: 0,
                sha256: None,
            },
        ];
        if let Some(board) = pkg.boards.first_mut() {
            let b: &mut LoadedBoard = board;
            b.textures.push(PublishedTextureEntry {
                key: "sky_tex".to_owned(),
                url: "./assets/sky.png".to_owned(),
            });
        }

        let loaded = load_local_package_assets(&pkg, 0);
        assert_eq!(
            loaded
                .get("fan_model")
                .map(|(m, b)| (m.as_str(), b.as_slice())),
            Some(("model/gltf-binary", b"glTF_mock".as_slice()))
        );
        assert_eq!(
            loaded.get("assets/fan.glb").map(|(_, b)| b.as_slice()),
            Some(b"glTF_mock".as_slice())
        );
        assert_eq!(
            loaded
                .get("sky_tex")
                .map(|(m, b)| (m.as_str(), b.as_slice())),
            Some(("image/png", b"\x89PNGmock".as_slice()))
        );
        #[cfg(unix)]
        assert_eq!(
            loaded.get("in_tree_symlink").map(|(_, b)| b.as_slice()),
            Some(b"glTF_mock".as_slice())
        );
        assert!(!loaded.contains_key("broken_symlink"));
        assert!(!loaded.contains_key("loop_symlink"));
        assert!(!loaded.contains_key("dir_not_file"));
        assert!(!loaded.contains_key("evil_traversal"));
        assert!(!loaded.contains_key("evil_backslash_traversal"));
        assert!(!loaded.contains_key("evil_backslash_sep"));
        assert!(!loaded.contains_key("evil_nul_byte"));
        assert!(!loaded.contains_key("evil_symlink_file"));
        assert!(!loaded.contains_key("evil_symlink_dir"));
        assert!(!loaded.contains_key("evil_file_scheme"));
        assert!(!loaded.contains_key("evil_protocol_relative"));
        assert!(!loaded.contains_key("remote_http"));

        let _ = std::fs::remove_dir_all(&tmp_dir);
        let _ = std::fs::remove_dir_all(&outside_dir);
    }

    #[test]
    fn cjk_font_helpers_handle_missing_invalid_and_valid_fonts_without_panicking() {
        use std::path::PathBuf;

        use bevy_egui::EguiContext;

        use super::{
            apply_cjk_fonts_to_egui_context, build_cjk_font_definitions, discover_native_cjk_fonts,
            is_supported_font_bytes, load_cjk_font_from_paths,
        };

        // Helper that returns `true` iff `ctx` renders distinct non-empty glyphs for '主' vs '中'
        // (whereas missing CJK fonts map both characters to the identical `.notdef` tofu glyph).
        let renders_distinct_cjk = |ctx: &mut EguiContext| -> bool {
            let mut distinct = false;
            let mut out = ctx.get_mut().run_ui(egui::RawInput::default(), |ui| {
                let g1 = ui.painter().layout_no_wrap(
                    "主".to_owned(),
                    egui::FontId::proportional(16.0),
                    egui::Color32::WHITE,
                );
                let g2 = ui.painter().layout_no_wrap(
                    "中".to_owned(),
                    egui::FontId::proportional(16.0),
                    egui::Color32::WHITE,
                );
                if let (Some(a), Some(b)) = (
                    g1.rows.first().and_then(|r| r.glyphs.first()),
                    g2.rows.first().and_then(|r| r.glyphs.first()),
                ) {
                    distinct = a.uv_rect != b.uv_rect
                        && a.uv_rect.size.x > 0.0
                        && a.uv_rect.size.y > 0.0
                        && b.uv_rect.size.x > 0.0
                        && b.uv_rect.size.y > 0.0;
                }
            });
            out.textures_delta.clear();
            distinct
        };

        // Sanity check: default EguiContext without CJK font maps both CJK chars to identical tofu.
        let mut default_ctx = EguiContext::default();
        assert!(!renders_distinct_cjk(&mut default_ctx));

        // Empty / truncated / bogus bytes are cleanly rejected.
        assert!(!is_supported_font_bytes(&[]));
        assert!(!is_supported_font_bytes(b"OTTO"));
        assert!(!is_supported_font_bytes(b"not-a-valid-font-header"));
        assert!(build_cjk_font_definitions(Vec::new()).is_none());
        assert!(build_cjk_font_definitions(b"not-a-valid-font-header".to_vec()).is_none());

        // Header-only corrupt OpenType bytes and valid Latin-only TTF bytes are both rejected
        // so corrupt/non-CJK candidates never poison fallback discovery.
        let corrupt_otto = b"OTTO\x00\x01\x00\x00\x00\x00\x00\x00".to_vec();
        assert!(is_supported_font_bytes(&corrupt_otto));
        assert!(build_cjk_font_definitions(corrupt_otto.clone()).is_none());

        let latin_only_ttf = egui::FontDefinitions::default()
            .font_data
            .get("Ubuntu-Light")
            .expect("egui default fonts include Ubuntu-Light")
            .font
            .as_ref()
            .to_vec();
        assert!(is_supported_font_bytes(&latin_only_ttf));
        assert!(build_cjk_font_definitions(latin_only_ttf.clone()).is_none());

        // Missing, garbage, corrupt-header, and Latin-only files are skipped safely, falling
        // through to the first genuine CJK font file.
        let tmp_dir =
            std::env::temp_dir().join(format!("dt_player_font_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        std::fs::create_dir_all(&tmp_dir).expect("create temp font dir");
        let missing = tmp_dir.join("missing.otf");
        let bad = tmp_dir.join("bad.otf");
        let corrupt = tmp_dir.join("corrupt_header.otf");
        let latin = tmp_dir.join("latin_only.ttf");
        std::fs::write(&bad, b"garbage bytes that are not a font").expect("write bad font");
        std::fs::write(&corrupt, &corrupt_otto).expect("write corrupt header font");
        std::fs::write(&latin, &latin_only_ttf).expect("write latin-only font");

        assert!(load_cjk_font_from_paths(std::slice::from_ref(&missing)).is_none());
        assert!(
            load_cjk_font_from_paths(&[
                missing.clone(),
                bad.clone(),
                corrupt.clone(),
                latin.clone()
            ])
            .is_none()
        );

        let repo_noto = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(
            "../../../backend\u{200c}/editor/src/vendor/data-wind/fonts/NotoSansSC-Regular.otf",
        );
        if repo_noto.is_file() {
            let loaded = load_cjk_font_from_paths(&[missing, bad, corrupt, latin, repo_noto])
                .expect("should skip missing/bad/corrupt/latin files and load real NotoSansSC OTF");
            assert!(loaded.font_data.contains_key("workspace-cjk"));
            assert!(
                loaded
                    .families
                    .get(&egui::FontFamily::Proportional)
                    .is_some_and(|list| list.iter().any(|name| name == "workspace-cjk"))
            );
            assert!(
                loaded
                    .families
                    .get(&egui::FontFamily::Monospace)
                    .is_some_and(|list| list.iter().any(|name| name == "workspace-cjk"))
            );
            let mut noto_ctx = EguiContext::default();
            assert!(apply_cjk_fonts_to_egui_context(
                &mut noto_ctx,
                Some(&loaded)
            ));
            assert!(renders_distinct_cjk(&mut noto_ctx));
        }

        let repo_subset = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(
            "../../../backend\u{200c}/editor/src/vendor/data-wind/fonts/NotoSansSC-Subset.otf",
        );
        if repo_subset.is_file() {
            let subset_bytes = std::fs::read(&repo_subset).expect("read NotoSansSC-Subset.otf");
            assert!(
                subset_bytes.len() < 2_500_000,
                "web subset font should stay compact (<2.5 MB), got {} bytes",
                subset_bytes.len()
            );
            assert!(is_supported_font_bytes(&subset_bytes));
            let subset_defs = build_cjk_font_definitions(subset_bytes)
                .expect("NotoSansSC-Subset.otf must parse cleanly in egui with CJK coverage");
            let mut subset_ctx = EguiContext::default();
            assert!(apply_cjk_fonts_to_egui_context(
                &mut subset_ctx,
                Some(&subset_defs)
            ));
            assert!(renders_distinct_cjk(&mut subset_ctx));
        }

        // Applying None returns false without panicking; applying real discovered CJK font renders
        // distinct Chinese glyphs for the demo badge text without panicking.
        let mut ctx = EguiContext::default();
        assert!(!apply_cjk_fonts_to_egui_context(&mut ctx, None));

        if let Some(real_fonts) = discover_native_cjk_fonts(None) {
            assert!(apply_cjk_fonts_to_egui_context(&mut ctx, Some(&real_fonts)));
            assert!(renders_distinct_cjk(&mut ctx));
            let mut out = ctx.get_mut().run_ui(egui::RawInput::default(), |ui| {
                ui.label("主循环泵 · 原生 Lua 5.4 运行中");
            });
            out.textures_delta.clear();
        }

        // Verify system TTC fallback (when present on macOS) also resolves distinct CJK glyphs.
        #[cfg(target_os = "macos")]
        {
            let sys_ttc = [
                PathBuf::from("/System/Library/Fonts/PingFang.ttc"),
                PathBuf::from("/System/Library/Fonts/Hiragino Sans GB.ttc"),
                PathBuf::from("/System/Library/Fonts/STHeiti Medium.ttc"),
            ];
            if let Some(ttc_fonts) = load_cjk_font_from_paths(&sys_ttc) {
                let mut ttc_ctx = EguiContext::default();
                assert!(apply_cjk_fonts_to_egui_context(
                    &mut ttc_ctx,
                    Some(&ttc_fonts)
                ));
                assert!(
                    renders_distinct_cjk(&mut ttc_ctx),
                    "macOS system TTC fallback must render distinct CJK glyphs"
                );
            }
        }

        // Non-existent asset_base still safely falls back without panicking.
        let missing_base = PathBuf::from(&tmp_dir).join("no_such_dir");
        let _ = discover_native_cjk_fonts(missing_base.to_str());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn blurred_foreboard_pointer_click_triggers_foreboard_mlua_script_and_drains_events() {
        use bevy::prelude::Mut;
        use digitaltwin_protocol::decode_canvas_document;
        use digitaltwin_render::resolve_foreboard_backdrop_blur;
        use digitaltwin_scene::{
            LayerNode, Rect2D, WidgetCategory, WidgetConfig, WidgetStyle, board_rect_to_world,
            compute_artboard_viewport,
        };

        use crate::{LoadedBoard, LoadedProjectPackage};

        let (center, size) = board_rect_to_world(
            Rect2D::new(140.0, 160.0, 760.0, 520.0),
            0.0,
            1.0,
            1920.0,
            1080.0,
        );
        let fore_btn = LayerNode {
            id: "fore-blur-btn".to_owned(),
            name: "前景毛玻璃按钮".to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Text,
            preset_id: Some("text-title".to_owned()),
            center,
            size,
            color: [0.22, 0.74, 0.97],
            hidden: false,
            locked: false,
            style: WidgetStyle {
                border_radius: 24.0,
                panel_background: Some([15, 23, 42, 72]),
                panel_background_blur_px: 18.0,
                ..WidgetStyle::default()
            },
            widget_config: WidgetConfig {
                title: Some("触发".to_owned()),
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };

        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-3d".to_owned(),
                name: "3D 主看板".to_owned(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: Some(TwinSceneDocument {
                    nodes: vec![TwinSceneNode {
                        id: "cube-1".to_owned(),
                        name: "Cube".to_owned(),
                        kind: TwinNodeKind::Primitive,
                        position: [0.0, 0.0, 0.0],
                        visible: true,
                        ..TwinSceneNode::default()
                    }],
                    ..TwinSceneDocument::default()
                }),
            },
            foreboard: Some(BoardLayerStack {
                id: "foreboard".to_owned(),
                name: "前景看板".to_owned(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![fore_btn],
                twin_scene_doc: Some(TwinSceneDocument {
                    extensions: vec![TwinExtensionScript {
                        id: "ext-fore-click".to_owned(),
                        target_node_id: Some("fore-blur-btn".to_owned()),
                        name: "前景点击脚本".to_owned(),
                        enabled: true,
                        code: r#"
function on_event(ev)
  if ev.name == "click" and ev.target_node_id == "fore-blur-btn" then
    twin.set_position("cube-1", 7.5, 2.0, -1.0)
    twin.log("FORE_BLUR_CLICK_OK", "info")
  end
end
"#
                        .to_owned(),
                    }],
                    ..TwinSceneDocument::default()
                }),
            }),
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };

        let blur = resolve_foreboard_backdrop_blur(&doc, [1280.0, 720.0], 2.0);
        assert!(blur.is_active(), "panel blur must be active on foreboard");

        let wire = encode_canvas_document(&doc, &[], &[], &[], &[]);
        let decoded = decode_canvas_document(&wire).expect("DTCD round-trip");
        let pkg = LoadedProjectPackage {
            project_name: "Foreboard Blur Click".to_owned(),
            project_id: None,
            published_slug: None,
            published_revision: None,
            boards: vec![LoadedBoard {
                id: "b-3d".to_owned(),
                name: "3D 主看板".to_owned(),
                decoded,
                textures: Vec::new(),
            }],
            initial_board_index: 0,
            asset_base: None,
            assets: Vec::new(),
            realtime_source_ids: Vec::new(),
            board_bindings: vec![Vec::new()],
        };

        let mut app = build_headless_player_app(pkg, 10.0);
        app.update();

        // Sync viewport transform identically to windowed rendering (1280x720 -> scale 2/3).
        {
            let mut session = app.world_mut().resource_mut::<PlayerSessionState>();
            session.surface.sync_viewport_size(1280.0, 720.0);
            let settings = &session.surface.doc.active_board.settings;
            session.surface.last_transform = compute_artboard_viewport(
                [1280.0, 720.0],
                [settings.width_px, settings.height_px],
                session.surface.doc.mode,
                settings.display_mode,
                session.surface.doc.zoom,
                session.surface.doc.pan_offset,
            );
            // Click center of `fore-blur-btn`: board (520, 420) * (1280/1920) = (346.7, 280.0).
            session.surface.pointer_move(346.7, 280.0, false, false);
            session
                .surface
                .pointer_down(346.7, 280.0, 0, false, false, false);
            session.surface.pointer_up(346.7, 280.0, true);
        }
        {
            let world = app.world_mut();
            let mut surface_events = {
                let mut session = world.resource_mut::<PlayerSessionState>();
                std::mem::take(&mut session.surface.outgoing_events)
            };
            assert!(
                !surface_events.is_empty(),
                "clicking blurred foreboard layer over 3D scene must emit runtime layer-click"
            );
            {
                let mut session = world.resource_mut::<PlayerSessionState>();
                session.surface.outgoing_events = std::mem::take(&mut surface_events);
            }
            world.resource_scope(|world, mut session: Mut<PlayerSessionState>| {
                let mut staging = world.resource_mut::<ScriptInputStaging>();
                let clicked = crate::runtime::forward_surface_events_to_scripts(
                    &mut session.surface,
                    &mut staging,
                    [346.7, 280.0],
                );
                assert!(
                    clicked.contains("fore-blur-btn"),
                    "forward_surface_events_to_scripts must emit click for blurred foreboard layer"
                );
                assert!(
                    session.surface.outgoing_events.is_empty(),
                    "outgoing_events must be completely drained"
                );
            });
        }

        let deadline = Instant::now() + Duration::from_secs(3);
        let mut saw_log = false;
        while Instant::now() < deadline {
            app.update();
            let session = app.world().resource::<PlayerSessionState>();
            if session
                .logs
                .iter()
                .any(|l| l.message == "FORE_BLUR_CLICK_OK")
            {
                saw_log = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        assert!(
            saw_log,
            "foreboard Lua 5.4 script must receive click event from blurred foreboard panel"
        );
        let session = app.world().resource::<PlayerSessionState>();
        let cube = session
            .surface
            .doc
            .active_board
            .twin_scene_doc
            .as_ref()
            .and_then(|d| d.nodes.iter().find(|n| n.id == "cube-1"))
            .expect("cube-1");
        assert_eq!(cube.position, [7.5, 2.0, -1.0]);
    }

    #[cfg(feature = "mcp")]
    #[test]
    fn brp_port_parsing_validates_digits_range_empty_and_non_unicode() {
        use std::env::VarError;
        use std::ffi::OsString;

        let default_port = bevy_remote::http::DEFAULT_PORT;
        assert_eq!(
            super::resolve_brp_port_from(Err(VarError::NotPresent)),
            default_port
        );
        assert_eq!(
            super::resolve_brp_port_from(Ok(String::new())),
            default_port
        );
        assert_eq!(
            super::resolve_brp_port_from(Ok("   ".to_owned())),
            default_port
        );
        assert_eq!(super::resolve_brp_port_from(Ok("1024".to_owned())), 1024);
        assert_eq!(super::resolve_brp_port_from(Ok("15710".to_owned())), 15710);
        assert_eq!(
            super::resolve_brp_port_from(Ok("0015710".to_owned())),
            15710
        );
        assert_eq!(
            super::resolve_brp_port_from(Ok(" 15711 \n".to_owned())),
            15711
        );
        assert_eq!(super::resolve_brp_port_from(Ok("65534".to_owned())), 65534);
        assert_eq!(
            super::resolve_brp_port_from(Ok("+15710".to_owned())),
            default_port
        );
        assert_eq!(
            super::resolve_brp_port_from(Ok("-15710".to_owned())),
            default_port
        );
        assert_eq!(
            super::resolve_brp_port_from(Ok("15710\0".to_owned())),
            default_port
        );
        assert_eq!(
            super::resolve_brp_port_from(Ok("15\x1b[31m710".to_owned())),
            default_port
        );
        assert_eq!(
            super::resolve_brp_port_from(Ok("١٥٧١٠".to_owned())),
            default_port
        );
        assert_eq!(
            super::resolve_brp_port_from(Ok("0".to_owned())),
            default_port
        );
        assert_eq!(
            super::resolve_brp_port_from(Ok("1023".to_owned())),
            default_port
        );
        assert_eq!(
            super::resolve_brp_port_from(Ok("65535".to_owned())),
            default_port
        );
        assert_eq!(
            super::resolve_brp_port_from(Ok("not-a-port".to_owned())),
            default_port
        );
        assert_eq!(
            super::resolve_brp_port_from(Ok("70000".to_owned())),
            default_port
        );
        assert_eq!(
            super::resolve_brp_port_from(Ok("99999999999999999999".to_owned())),
            default_port
        );
        assert_eq!(
            super::resolve_brp_port_from(Err(VarError::NotUnicode(OsString::from("bad")))),
            default_port
        );
    }

    #[cfg(feature = "mcp")]
    #[test]
    fn remote_plugins_probe_port_register_methods_and_serve_discover_over_http() {
        use std::io::{Read, Write};
        use std::net::{TcpListener, TcpStream};

        use bevy_remote::{
            RemoteMethods, builtin_methods,
            http::{DEFAULT_ADDR, HostAddress, HostPort},
        };

        let pick_port_in_range = || -> (TcpListener, u16) {
            for _ in 0..8 {
                let listener =
                    TcpListener::bind((DEFAULT_ADDR, 0)).expect("bind ephemeral loopback port");
                let port = listener.local_addr().expect("ephemeral local_addr").port();
                if (super::BRP_MIN_PORT..=super::BRP_MAX_PORT).contains(&port) {
                    return (listener, port);
                }
            }
            panic!("failed to allocate ephemeral port in BRP valid range");
        };

        // Occupied port must skip plugin registration instead of claiming BRP is enabled.
        let (occupied_listener, occupied_port) = pick_port_in_range();
        let mut occupied_app = build_headless_player_app(crate::builtin_demo_package(), 5.0);
        assert_eq!(
            super::configure_brp_plugins(&mut occupied_app, Ok(occupied_port.to_string())),
            None,
            "occupied port must disable BRP plugin registration"
        );
        assert!(!occupied_app.world().contains_resource::<RemoteMethods>());
        assert!(!occupied_app.world().contains_resource::<HostPort>());
        drop(occupied_listener);

        // Free port must register core + discovery methods, survive finish/cleanup/update, and
        // answer a live JSON-RPC `rpc.discover` request over localhost HTTP.
        let (free_probe, free_port) = pick_port_in_range();
        drop(free_probe);

        let mut app = build_headless_player_app(crate::builtin_demo_package(), 5.0);
        assert_eq!(
            super::configure_brp_plugins(&mut app, Ok(free_port.to_string())),
            Some(free_port)
        );
        assert_eq!(app.world().resource::<HostAddress>().0, DEFAULT_ADDR);
        assert_eq!(app.world().resource::<HostPort>().0, free_port);

        let methods = app.world().resource::<RemoteMethods>();
        let expected_methods = [
            builtin_methods::RPC_DISCOVER_METHOD,
            builtin_methods::BRP_QUERY_METHOD,
            builtin_methods::BRP_GET_COMPONENTS_METHOD,
            builtin_methods::BRP_LIST_RESOURCES_METHOD,
            builtin_methods::BRP_REGISTRY_SCHEMA_METHOD,
        ];
        for method in expected_methods {
            assert!(
                methods.get(method).is_some(),
                "expected BRP method '{method}' to be registered"
            );
        }

        app.finish();
        app.cleanup();
        app.update();

        let (tx, rx) = std::sync::mpsc::channel();
        let client = std::thread::spawn(move || {
            let body = r#"{"jsonrpc":"2.0","id":1,"method":"rpc.discover"}"#;
            // Use `/jsonrpc`, matching `bevy_brp_mcp` 0.24.1 `BRP_JSONRPC_PATH`.
            let request = format!(
                "POST /jsonrpc HTTP/1.1\r\nHost: {DEFAULT_ADDR}:{free_port}\r\n\
                 Content-Type: application/json\r\nContent-Length: {}\r\n\
                 Connection: close\r\n\r\n{body}",
                body.len()
            );
            let connect_deadline = Instant::now() + Duration::from_secs(3);
            let mut stream = loop {
                match TcpStream::connect_timeout(
                    &std::net::SocketAddr::new(DEFAULT_ADDR, free_port),
                    Duration::from_millis(200),
                ) {
                    Ok(stream) => break stream,
                    Err(_) if Instant::now() < connect_deadline => {
                        std::thread::sleep(Duration::from_millis(20));
                    }
                    Err(err) => {
                        let _ = tx.send(Err(format!("connect failed: {err}")));
                        return;
                    }
                }
            };
            let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
            let _ = stream.set_write_timeout(Some(Duration::from_secs(3)));
            if let Err(err) = stream.write_all(request.as_bytes()) {
                let _ = tx.send(Err(format!("write failed: {err}")));
                return;
            }
            let mut response = String::new();
            let result = stream
                .read_to_string(&mut response)
                .map(|_| response)
                .map_err(|err| format!("read failed: {err}"));
            let _ = tx.send(result);
        });

        let pump_deadline = Instant::now() + Duration::from_secs(5);
        let response = loop {
            app.update();
            match rx.try_recv() {
                Ok(res) => break res.expect("BRP HTTP rpc.discover response"),
                Err(std::sync::mpsc::TryRecvError::Empty) if Instant::now() < pump_deadline => {
                    std::thread::sleep(Duration::from_millis(15));
                }
                Err(err) => panic!("timed out waiting for BRP HTTP rpc.discover: {err}"),
            }
        };
        client.join().expect("BRP HTTP client thread join");
        let (headers, body) = response
            .split_once("\r\n\r\n")
            .expect("HTTP response header/body separator");
        let mut header_lines = headers.split("\r\n");
        assert_eq!(
            header_lines.next(),
            Some("HTTP/1.1 200 OK"),
            "expected HTTP/1.1 200 OK status line, got headers: {headers}"
        );
        let header_lines: Vec<&str> = header_lines.collect();
        assert!(
            header_lines.iter().any(|line| {
                line.split_once(':').is_some_and(|(k, v)| {
                    k.trim().eq_ignore_ascii_case("content-type")
                        && v.trim().eq_ignore_ascii_case("application/json")
                })
            }),
            "expected application/json content-type, got headers: {headers}"
        );
        let is_chunked = header_lines.iter().any(|line| {
            line.split_once(':').is_some_and(|(k, v)| {
                k.trim().eq_ignore_ascii_case("transfer-encoding")
                    && v.to_ascii_lowercase().contains("chunked")
            })
        });
        let json_body = if is_chunked {
            let mut decoded = Vec::new();
            let mut rest = body.as_bytes();
            loop {
                let crlf_pos = rest
                    .windows(2)
                    .position(|w| w == b"\r\n")
                    .expect("chunk size line terminated by CRLF");
                let size_line =
                    std::str::from_utf8(&rest[..crlf_pos]).expect("UTF-8 HTTP chunk size line");
                let size_hex = size_line.split(';').next().unwrap_or(size_line).trim();
                let chunk_len = usize::from_str_radix(size_hex, 16)
                    .expect("hex chunk size in HTTP chunked response");
                let after_size = &rest[crlf_pos + 2..];
                if chunk_len == 0 {
                    break;
                }
                let chunk = after_size
                    .get(..chunk_len)
                    .expect("chunk payload bytes present");
                decoded.extend_from_slice(chunk);
                rest = after_size
                    .get(chunk_len..)
                    .and_then(|s| s.strip_prefix(b"\r\n"))
                    .expect("chunk payload terminated by CRLF");
            }
            String::from_utf8(decoded).expect("UTF-8 decoded JSON-RPC body")
        } else {
            body.to_owned()
        };
        let payload: serde_json::Value =
            serde_json::from_str(&json_body).expect("valid JSON-RPC 2.0 response body");
        assert_eq!(payload.get("jsonrpc"), Some(&serde_json::json!("2.0")));
        assert_eq!(payload.get("id"), Some(&serde_json::json!(1)));
        assert!(
            payload.get("error").is_none(),
            "unexpected JSON-RPC error: {payload}"
        );
        let discovered: Vec<&str> = payload
            .pointer("/result/methods")
            .and_then(serde_json::Value::as_array)
            .expect("result.methods array")
            .iter()
            .filter_map(|entry| entry.get("name").and_then(serde_json::Value::as_str))
            .collect();
        for method in expected_methods {
            assert!(
                discovered.contains(&method),
                "expected rpc.discover to list '{method}', got: {discovered:?}"
            );
        }
    }
}
