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

pub mod cli;
pub mod package;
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
    LoadedBoard, LoadedProjectPackage, PackageLoadError, builtin_demo_package, load_dtpj_bytes,
    load_local_package_assets, load_project_from_path,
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

/// Launches the full GPU-rendered native Bevy desktop window for `package` and `config`.
pub fn run_native_player(package: LoadedProjectPackage, config: &PlayerLaunchConfig) {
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
                fullscreen: true,
                script_hz: 10.0,
                headless_ticks: Some(5),
                show_help: false,
            }
        );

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
}
