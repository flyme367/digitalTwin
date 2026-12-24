//! Live native macOS/Desktop GPU visual verification for `digitaltwin-player` foreground
//! backdrop blur (`NativeBackdropBlurCamera2d` + `NativeForeboardCamera2d`), panel CSS
//! gradients (`panel_background_gradient_css`), translucent `Managed` egui textures, and
//! blur activation/teardown lifecycle (`0 -> 18px panel -> 20px full -> 0`).

use std::{env, path::PathBuf};

use bevy::{
    app::AppExit,
    asset::{
        AssetMetaCheck, AssetPlugin,
        io::{
            AssetSourceBuilder,
            memory::{Dir, MemoryAssetReader},
        },
    },
    prelude::*,
    render::view::screenshot::{Screenshot, ScreenshotCaptured, save_to_disk},
    window::{PrimaryWindow, WindowPlugin, WindowResolution},
};
use digitaltwin_player::{
    LoadedBoard, LoadedProjectPackage, PlayerSessionState, TwinNativePlayerPlugin,
    TwinNativeWindowedRenderPlugin,
};
use digitaltwin_protocol::{decode_canvas_document, encode_canvas_document};
use digitaltwin_render::MemoryAssetDir;
use digitaltwin_scene::{
    ActiveRole, BackgroundFillMode, BoardLayerStack, BoardSettings, CameraPose, CanvasDocument,
    DisplayMode, LayerNode, Rect2D, RenderMode, SceneView, TwinMaterialDef, TwinMaterialKind,
    TwinNodeKind, TwinPbrMaterialConfig, TwinSceneDocument, TwinSceneNode, WidgetBorderStyle,
    WidgetCategory, WidgetConfig, WidgetStyle, ZoomMode, board_rect_to_world,
};

const TRANSLUCENT_BADGE_KEY: &str = "/assets/native-translucent-badge.png";
const WARMUP_FRAMES_PER_STAGE: u32 = 35;

fn make_pbr_mat(id: &str, hex: &str) -> TwinMaterialDef {
    TwinMaterialDef {
        id: id.to_owned(),
        name: id.to_owned(),
        kind: TwinMaterialKind::Pbr,
        pbr: Some(TwinPbrMaterialConfig {
            albedo_color: hex.to_owned(),
            emissive_color: hex.to_owned(),
            emissive_intensity: 0.35,
            roughness: 0.35,
            ..TwinPbrMaterialConfig::default()
        }),
        ..TwinMaterialDef::default()
    }
}

fn make_3d_scene_doc() -> TwinSceneDocument {
    let materials = vec![
        make_pbr_mat("mat-orange", "#ff6b00"),
        make_pbr_mat("mat-cyan", "#00d8ff"),
        make_pbr_mat("mat-magenta", "#f43f5e"),
        make_pbr_mat("mat-yellow", "#fde047"),
        make_pbr_mat("mat-navy", "#0f172a"),
    ];
    let mut nodes = vec![
        TwinSceneNode {
            id: "cube-orange".to_owned(),
            name: "OrangeCube".to_owned(),
            kind: TwinNodeKind::Primitive,
            position: [-2.2, 0.2, 0.0],
            scale: [2.2, 3.0, 2.2],
            material_id: Some("mat-orange".to_owned()),
            visible: true,
            ..TwinSceneNode::default()
        },
        TwinSceneNode {
            id: "cube-cyan".to_owned(),
            name: "CyanCube".to_owned(),
            kind: TwinNodeKind::Primitive,
            position: [0.3, 0.4, 0.0],
            scale: [2.0, 2.8, 2.0],
            material_id: Some("mat-cyan".to_owned()),
            visible: true,
            ..TwinSceneNode::default()
        },
        TwinSceneNode {
            id: "cube-magenta".to_owned(),
            name: "MagentaCube".to_owned(),
            kind: TwinNodeKind::Primitive,
            position: [2.8, 0.0, 0.0],
            scale: [1.8, 2.6, 1.8],
            material_id: Some("mat-magenta".to_owned()),
            visible: true,
            ..TwinSceneNode::default()
        },
    ];
    // High-contrast vertical stripes in the background so Gaussian blur visibly softens edges.
    for idx in 0..8 {
        let x = -4.2 + (idx as f32) * 1.2;
        let is_bright = idx % 2 == 0;
        nodes.push(TwinSceneNode {
            id: format!("stripe-{idx}"),
            name: format!("Stripe {idx}"),
            kind: TwinNodeKind::Primitive,
            position: [x, 0.0, -3.2],
            scale: [0.42, 5.2, 0.35],
            material_id: Some(if is_bright { "mat-yellow" } else { "mat-navy" }.to_owned()),
            visible: true,
            ..TwinSceneNode::default()
        });
    }
    TwinSceneDocument {
        materials,
        nodes,
        ..TwinSceneDocument::default()
    }
}

fn make_card_layer(
    id: &str,
    title: &str,
    rect_px: Rect2D,
    style: WidgetStyle,
    text_color: [u8; 4],
) -> LayerNode {
    let (center, size) = board_rect_to_world(rect_px, 0.0, 1.0, 1920.0, 1080.0);
    LayerNode {
        id: id.to_owned(),
        name: title.to_owned(),
        group_id: None,
        parent_id: None,
        category: WidgetCategory::Text,
        preset_id: Some("text-title".to_owned()),
        center,
        size,
        color: [0.22, 0.74, 0.97],
        hidden: false,
        locked: false,
        style,
        widget_config: WidgetConfig {
            title: Some(title.to_owned()),
            title_color: Some(text_color),
            title_font_size: 40.0,
            ..WidgetConfig::default()
        },
        has_chart: false,
        twin_scene: None,
        node_ext: None,
    }
}

fn make_board(
    id: &str,
    name: &str,
    fore_bg_enabled: bool,
    fore_bg_blur_px: f32,
    left_card_blur_px: f32,
    left_card_title: &str,
    include_badge_image: bool,
) -> LoadedBoard {
    let left_card = make_card_layer(
        "fore-blur-card",
        left_card_title,
        Rect2D::new(140.0, 160.0, 760.0, 520.0),
        WidgetStyle {
            border_radius: 28.0,
            border_width: 2.0,
            border_color: Some([255, 255, 255, 160]),
            panel_background: Some([15, 23, 42, 72]),
            border_style: WidgetBorderStyle::Solid,
            panel_background_blur_px: left_card_blur_px,
            ..WidgetStyle::default()
        },
        [255, 255, 255, 255],
    );

    let gradient_card = make_card_layer(
        "fore-gradient-card",
        "CSS 渐变面板验收",
        Rect2D::new(1120.0, 680.0, 640.0, 260.0),
        WidgetStyle {
            border_radius: 20.0,
            border_width: 2.0,
            border_color: Some([255, 255, 255, 190]),
            panel_background: None,
            panel_background_gradient_css: Some(
                "linear-gradient(135deg, #0ea5e9cc 0%, #8b5cf6cc 100%)".to_owned(),
            ),
            border_style: WidgetBorderStyle::Solid,
            panel_background_blur_px: 0.0,
            ..WidgetStyle::default()
        },
        [255, 255, 255, 255],
    );

    let mut fore_layers = vec![left_card, gradient_card];
    if include_badge_image {
        // Translucent RGBA Managed texture rendered on top of the blurred card.
        let badge_card = make_card_layer(
            "fore-translucent-badge",
            "透明图",
            Rect2D::new(220.0, 440.0, 220.0, 180.0),
            WidgetStyle {
                border_radius: 16.0,
                border_width: 2.0,
                border_color: Some([56, 189, 248, 220]),
                panel_background: None,
                panel_background_media_key: Some(TRANSLUCENT_BADGE_KEY.to_owned()),
                panel_background_fill_mode: BackgroundFillMode::Stretch,
                border_style: WidgetBorderStyle::Solid,
                panel_background_blur_px: 0.0,
                ..WidgetStyle::default()
            },
            [255, 255, 255, 255],
        );
        fore_layers.push(badge_card);
    }

    let doc = CanvasDocument {
        mode: RenderMode::Preview,
        active_role: ActiveRole::Board,
        active_board: BoardLayerStack {
            id: id.to_owned(),
            name: name.to_owned(),
            view: SceneView::Scene,
            camera: CameraPose {
                position: [0.0, 2.2, 9.2],
                target: [0.0, 0.1, 0.0],
            },
            settings: BoardSettings {
                display_mode: DisplayMode::Contain,
                background_enabled: true,
                background_color: Some([12, 22, 38, 255]),
                ..BoardSettings::default()
            },
            layers: Vec::new(),
            twin_scene_doc: Some(make_3d_scene_doc()),
        },
        foreboard: Some(BoardLayerStack {
            id: "foreboard".to_owned(),
            name: "前景看板".to_owned(),
            view: SceneView::Board,
            camera: CameraPose::default(),
            settings: BoardSettings {
                display_mode: DisplayMode::Contain,
                background_enabled: fore_bg_enabled,
                background_color: None,
                background_blur_px: fore_bg_blur_px,
                ..BoardSettings::default()
            },
            layers: fore_layers,
            twin_scene_doc: None,
        }),
        backboard: None,
        transition: None,
        selected_ids: Vec::new(),
        show_grid: false,
        show_rulers: false,
        zoom: ZoomMode::Fit,
        pan_offset: [0.0, 0.0],
    };

    // Round-trip through official flatc-generated DTCD codec to verify full wire parity.
    let wire = encode_canvas_document(&doc, &[], &[], &[], &[]);
    let decoded = decode_canvas_document(&wire).expect("DTCD round-trip must succeed");

    LoadedBoard {
        id: id.to_owned(),
        name: name.to_owned(),
        decoded,
        textures: Vec::new(),
    }
}

fn generate_translucent_badge_rgba() -> (u32, u32, Vec<u8>) {
    let (w, h) = (96_u32, 96_u32);
    let mut rgba = vec![0_u8; (w * h * 4) as usize];
    for y in 0..h {
        for x in 0..w {
            let dx = x as f32 - 48.0;
            let dy = y as f32 - 48.0;
            let dist = (dx * dx + dy * dy).sqrt();
            let idx = ((y * w + x) * 4) as usize;
            if dist <= 40.0 {
                // Translucent emerald/gold disc with alpha < 255 (triggers Managed egui texture path).
                rgba[idx] = 16;
                rgba[idx + 1] = 235;
                rgba[idx + 2] = 150;
                rgba[idx + 3] = 200;
            }
        }
    }
    (w, h, rgba)
}

#[derive(Resource)]
struct CaptureSequence {
    out_dir: PathBuf,
    stage: usize,
    stage_frames: u32,
    in_flight: bool,
    captured: usize,
    total_frames: u32,
}

const STAGES: &[(usize, u32, u32, &str)] = &[
    (0, 1280, 720, "01_no_blur.png"),
    (1, 1280, 720, "02_panel_blur_18px.png"),
    (1, 960, 540, "03_panel_blur_resized_960x540.png"),
    (2, 1280, 720, "04_full_foreboard_blur_20px.png"),
    (0, 1280, 720, "05_teardown_back_to_no_blur.png"),
];

fn inject_translucent_badge_image(mut session: ResMut<PlayerSessionState>) {
    if !session.surface.textures.contains_key(TRANSLUCENT_BADGE_KEY)
        && !session
            .surface
            .pending_images
            .contains_key(TRANSLUCENT_BADGE_KEY)
    {
        session.surface.pending_images.insert(
            TRANSLUCENT_BADGE_KEY.to_owned(),
            generate_translucent_badge_rgba(),
        );
        session.surface.dirty_draw = true;
    }
}

fn drive_capture_sequence(
    mut commands: Commands,
    mut seq: ResMut<CaptureSequence>,
    mut session: ResMut<PlayerSessionState>,
    mut window_q: Query<&mut Window, With<PrimaryWindow>>,
    mut exit: MessageWriter<AppExit>,
) {
    seq.total_frames += 1;
    if seq.total_frames > 1600 {
        eprintln!("native_foreboard_blur_smoke: timed out waiting for screenshots");
        exit.write(AppExit::from_code(1));
        return;
    }

    if seq.captured >= STAGES.len() {
        exit.write(AppExit::Success);
        return;
    }

    if seq.in_flight {
        return;
    }

    let (board_idx, target_w, target_h, file_name) = STAGES[seq.stage];
    let mut changed = false;
    if session.active_board_index != board_idx {
        let _ = session.switch_to_board(board_idx);
        changed = true;
    }
    if let Ok(mut win) = window_q.single_mut() {
        let cur_w = win.width().round() as u32;
        let cur_h = win.height().round() as u32;
        if cur_w != target_w || cur_h != target_h {
            win.resolution.set(target_w as f32, target_h as f32);
            changed = true;
        }
    }
    if changed {
        seq.stage_frames = 0;
        return;
    }

    seq.stage_frames += 1;
    if seq.stage_frames < WARMUP_FRAMES_PER_STAGE {
        return;
    }

    let out_path = seq.out_dir.join(file_name);
    seq.in_flight = true;
    let stage_num = seq.stage + 1;
    commands
        .spawn(Screenshot::primary_window())
        .observe(move |event: On<ScreenshotCaptured>, mut seq: ResMut<CaptureSequence>| {
            let mut save = save_to_disk(out_path.clone());
            save(event);
            println!("captured stage {stage_num}: {}", out_path.display());
            seq.captured += 1;
            seq.stage += 1;
            seq.stage_frames = 0;
            seq.in_flight = false;
        });
}

fn main() {
    let out_dir = env::args()
        .nth(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| env::temp_dir().join("digitaltwin-native-blur-verify"));
    std::fs::create_dir_all(&out_dir).expect("create output dir");

    let package = LoadedProjectPackage {
        project_name: "Native Foreboard Blur Verify".to_owned(),
        project_id: None,
        published_slug: None,
        published_revision: None,
        boards: vec![
            make_board("b0", "无模糊基准", false, 0.0, 0.0, "无模糊基准卡片", true),
            make_board(
                "b1",
                "单卡毛玻璃18px",
                false,
                0.0,
                18.0,
                "原生 GPU 单卡模糊 18px",
                true,
            ),
            make_board(
                "b2",
                "全屏模糊20px",
                true,
                20.0,
                0.0,
                "全屏前景模糊 20px",
                true,
            ),
        ],
        initial_board_index: 0,
        asset_base: None,
        assets: Vec::new(),
        realtime_source_ids: Vec::new(),
        board_bindings: vec![Vec::new(); 3],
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
    app.insert_resource(CaptureSequence {
        out_dir,
        stage: 0,
        stage_frames: 0,
        in_flight: false,
        captured: 0,
        total_frames: 0,
    });
    app.add_plugins(
        DefaultPlugins
            .set(AssetPlugin {
                meta_check: AssetMetaCheck::Never,
                ..default()
            })
            .set(WindowPlugin {
                primary_window: Some(Window {
                    title: "DigitalTwin Native GPU Foreboard Blur Verification".to_owned(),
                    resolution: WindowResolution::new(1280, 720),
                    ..default()
                }),
                ..default()
            }),
    )
    .add_plugins((
        TwinNativePlayerPlugin::new(package, 5.0),
        TwinNativeWindowedRenderPlugin,
    ))
    .add_systems(
        Update,
        (inject_translucent_badge_image, drive_capture_sequence),
    );

    app.run();
}
