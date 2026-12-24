//! Pure FlatBuffers bundled project templates (`DTCD` -> `DTPJ` -> `DTPC`).
//! Replaces legacy `templates.json` with native Rust scene builders.

use std::sync::Arc;

use anyhow::Context;
use axum::{extract::State, response::Response};
use digitaltwin_scene::{
    ActiveRole, BackgroundFillMode, BoardLayerStack, BoardSettings, CameraPose, CanvasDocument,
    DisplayMode, LayerNode, Rect2D, RenderMode, SceneView, TextAlign, TwinAutoRotateSettings,
    TwinCameraDef, TwinCameraKind, TwinCameraLimits, TwinCloudQuality, TwinEasingKind,
    TwinFaceCameraMode, TwinGisImageryProvider, TwinGisProjection, TwinGisTerrainProvider,
    TwinLayerAnimationExt, TwinLayerSelectAnimMode, TwinMaterialDef, TwinMaterialKind, TwinNodeExt,
    TwinNodeKind, TwinNodePayload, TwinNodePopup, TwinPathAnimationExt, TwinPathTrailKind,
    TwinPbrMaterialConfig, TwinPopupMode, TwinPopupShowMode, TwinPrimitiveShape, TwinPropValue,
    TwinSceneDocument, TwinSceneNode, TwinSceneSettings, TwinSkySettings, TwinToneMappingKind,
    TwinTransparencyMode, TwinWaterKind, TwinWaterWaveKind, TwinWorldOriginPreset, WidgetCategory,
    WidgetConfig, WidgetStyle, ZoomMode, board_rect_to_world,
};
use flatbuffers::FlatBufferBuilder;

use crate::{
    AppState,
    project_catalog_generated::{
        CatalogMessageKind, ProjectCatalogEnvelope, ProjectCatalogEnvelopeArgs,
        ProjectTemplateCatalogMsg, ProjectTemplateCatalogMsgArgs, ProjectTemplateItem,
        ProjectTemplateItemArgs, TemplateCategoryKind, finish_project_catalog_envelope_buffer,
    },
    scene,
};

#[derive(Clone)]
pub(crate) struct ProjectTemplate {
    pub(crate) id: String,
    pub(crate) category: TemplateCategoryKind,
    pub(crate) name: String,
    pub(crate) description: String,
    pub(crate) suggested_name: String,
    pub(crate) dtpj_snapshot: Vec<u8>,
}

pub(crate) fn make_2d_layer(
    id: &str,
    name: &str,
    category: WidgetCategory,
    preset_id: &str,
    rect_px: [f32; 4],
    color: [f32; 3],
    config: WidgetConfig,
) -> LayerNode {
    let [x, y, w, h] = rect_px;
    let (center, size) = board_rect_to_world(Rect2D::new(x, y, w, h), 0.0, 0.1, 1920.0, 1080.0);
    LayerNode {
        id: id.to_owned(),
        name: name.to_owned(),
        group_id: None,
        parent_id: None,
        category,
        preset_id: Some(preset_id.to_owned()),
        center,
        size,
        color,
        hidden: false,
        locked: false,
        style: WidgetStyle::default(),
        widget_config: config,
        has_chart: category == WidgetCategory::Chart,
        twin_scene: None,
        node_ext: None,
    }
}

pub(crate) fn make_3d_layer(
    name: &str,
    preset_id: &str,
    center: [f32; 3],
    size: [f32; 3],
    color: [f32; 3],
) -> LayerNode {
    LayerNode {
        id: name.to_owned(),
        name: name.to_owned(),
        group_id: None,
        parent_id: None,
        category: WidgetCategory::ThreeD,
        preset_id: Some(preset_id.to_owned()),
        center,
        size,
        color,
        hidden: false,
        locked: false,
        style: WidgetStyle::default(),
        widget_config: WidgetConfig::default(),
        has_chart: false,
        twin_scene: None,
        node_ext: None,
    }
}

pub(crate) fn make_builtin_group_props(
    role: &str,
) -> std::collections::BTreeMap<String, TwinPropValue> {
    let mut props = std::collections::BTreeMap::new();
    props.insert("folderRole".to_owned(), TwinPropValue::Str(role.to_owned()));
    props.insert("isBuiltinGroup".to_owned(), TwinPropValue::Bool(true));
    props
}

fn build_twin_doc(camera: CameraPose, cuboids: Vec<LayerNode>) -> TwinSceneDocument {
    let mut scene_settings = TwinSceneSettings {
        axis_helper: false,
        background: Some("#0d192b".to_owned()),
        main_camera_id: Some("cam-main".to_owned()),
        ..TwinSceneSettings::default()
    };
    scene_settings.grid.enabled = false;
    scene_settings.grid.step = 5.0;
    scene_settings.day_night.hour = 8.0;
    scene_settings.day_night.cycle_minutes = 60.0;
    scene_settings.world_origin.lon = 120.0;
    scene_settings.world_origin.lat = 30.28;
    scene_settings.world_origin.alt = 5.1;
    scene_settings.world_origin.presets = vec![TwinWorldOriginPreset {
        name: "位置1".to_owned(),
        lon: 120.0,
        lat: 30.28,
        alt: 5.1,
    }];
    scene_settings.compass.scale_compensation = false;
    scene_settings.quality.msaa_samples = 4;
    scene_settings.quality.preload_volumetric_light = true;
    scene_settings.quality.warmup_file = Some("resources/warmup-bj4vctz3bxbo.bin".to_owned());
    scene_settings.post_process.tone_mapping = TwinToneMappingKind::Aces;

    let mut model_children = Vec::new();
    let mut shape_children = Vec::new();
    let mut paired_nodes = Vec::with_capacity(cuboids.len());

    for (idx, c) in cuboids.iter().enumerate() {
        let is_ground = c.preset_id.as_deref() == Some("3d-ground");
        let is_primary_ground = idx == 0 && is_ground;
        let parent_id = if is_ground || c.preset_id.as_deref() == Some("3d-water") {
            "group-shapes"
        } else {
            "group-models"
        };
        let node_id = format!("node-layer-{idx}");
        if parent_id == "group-shapes" {
            shape_children.push(node_id.clone());
        } else {
            model_children.push(node_id.clone());
        }
        let mut extra_props = std::collections::BTreeMap::new();
        extra_props.insert("sourceLayerId".to_owned(), TwinPropValue::Str(c.id.clone()));
        extra_props.insert(
            "width".to_owned(),
            TwinPropValue::Float(f64::from(c.size[0])),
        );
        extra_props.insert(
            "height".to_owned(),
            TwinPropValue::Float(f64::from(c.size[1])),
        );
        extra_props.insert(
            "depth".to_owned(),
            TwinPropValue::Float(f64::from(c.size[2])),
        );
        if is_primary_ground {
            extra_props.insert("shape".to_owned(), TwinPropValue::Str("ground".to_owned()));
            extra_props.insert(
                "ground-size".to_owned(),
                TwinPropValue::FloatList(vec![f64::from(c.size[0]), f64::from(c.size[2])]),
            );
        }

        paired_nodes.push(TwinSceneNode {
            id: node_id,
            name: c.name.clone(),
            parent_id: Some(parent_id.to_owned()),
            kind: TwinNodeKind::Primitive,
            position: c.center,
            selectable: !is_primary_ground,
            cast_shadows: !is_ground,
            receive_shadows: true,
            collision: is_ground,
            material_id: Some(
                if is_primary_ground {
                    "mat-ground-default"
                } else {
                    "mat-model-default"
                }
                .to_owned(),
            ),
            payload: Some(TwinNodePayload::Primitive {
                shape: if is_primary_ground {
                    TwinPrimitiveShape::Plane
                } else {
                    TwinPrimitiveShape::Box
                },
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width: c.size[0],
                height: c.size[1],
                depth: c.size[2],
                subdivisions: 16,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: is_ground,
                face_camera: TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 10.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: None,
            }),
            extra_props,
            ..TwinSceneNode::default()
        });
    }

    let mut nodes = vec![
        TwinSceneNode {
            id: "group-models".to_owned(),
            name: "模型层".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            children: model_children,
            extra_props: make_builtin_group_props("models"),
            ..TwinSceneNode::default()
        },
        TwinSceneNode {
            id: "group-shapes".to_owned(),
            name: "形状".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            children: shape_children,
            extra_props: make_builtin_group_props("shapes"),
            ..TwinSceneNode::default()
        },
    ];
    nodes.extend(paired_nodes);
    nodes.push(TwinSceneNode {
        id: "group-plotting".to_owned(),
        name: "标绘层".to_owned(),
        kind: TwinNodeKind::TransformGroup,
        extra_props: make_builtin_group_props("plotting"),
        ..TwinSceneNode::default()
    });

    TwinSceneDocument {
        schema_version: 2,
        scene_settings,
        sky: TwinSkySettings::default(),
        cameras: vec![TwinCameraDef {
            id: "cam-main".to_owned(),
            name: "鸟瞰相机".to_owned(),
            kind: TwinCameraKind::ArcRotate,
            preset_avatar: None,
            pose: camera,
            ortho: false,
            ortho_width: None,
            fov: 45.0,
            near: 1.0,
            far: 5_000.0,
            view_size: 1.0,
            z_distance: [1.0, 5_000.0],
            limits: TwinCameraLimits {
                min_radius: 1.0,
                max_radius: 10_000_000.0,
                min_beta_deg: 1.0,
                max_beta_deg: 85.0,
                ..TwinCameraLimits::default()
            },
            inertia: Default::default(),
            collision: Default::default(),
            auto_rotate: Default::default(),
            presets: Vec::new(),
            initial_preset_id: None,
            walk_path: Vec::new(),
            speed: 5.0,
            follow_target_id: None,
            light3d_prerender_url: None,
            spatial_detection: false,
            ..TwinCameraDef::default()
        }],
        materials: vec![
            TwinMaterialDef {
                id: "mat-ground-default".to_owned(),
                name: "平面材质".to_owned(),
                kind: TwinMaterialKind::Pbr,
                pbr: Some(TwinPbrMaterialConfig {
                    ior: 1.51,
                    backface_culling: true,
                    receive_video_fusion: true,
                    receive_snow: true,
                    receive_water: true,
                    receive_ao_region: true,
                    albedo_color: "#ffffff".to_owned(),
                    albedo_texture_url: Some("resources/Group 2.p_13.di".to_owned()),
                    albedo_uv_scale: [100.0, 100.0],
                    albedo_uv_offset: [0.0, 0.0],
                    albedo_strength: 1.0,
                    roughness: 0.88,
                    metallic: 0.0,
                    ..TwinPbrMaterialConfig::default()
                }),
                ..TwinMaterialDef::default()
            },
            TwinMaterialDef {
                id: "mat-model-default".to_owned(),
                name: "模型材质".to_owned(),
                kind: TwinMaterialKind::Pbr,
                pbr: Some(TwinPbrMaterialConfig {
                    ior: 1.5,
                    backface_culling: true,
                    albedo_color: "#5b9bd5".to_owned(),
                    albedo_strength: 1.0,
                    roughness: 0.45,
                    metallic: 0.15,
                    ..TwinPbrMaterialConfig::default()
                }),
                ..TwinMaterialDef::default()
            },
        ],
        nodes,
        cuboids: Vec::new(),
        interactions: Vec::new(),
        data_bindings: Vec::new(),
        extensions: Vec::new(),
        mercator_clamped: false,
    }
}

fn default_template_board_settings() -> BoardSettings {
    BoardSettings {
        display_mode: DisplayMode::Stretch,
        ..BoardSettings::default()
    }
}

pub(crate) fn wrap_board_doc(
    board_id: &str,
    board_name: &str,
    layers: Vec<LayerNode>,
) -> CanvasDocument {
    CanvasDocument {
        mode: RenderMode::Editor,
        active_role: ActiveRole::Board,
        active_board: BoardLayerStack {
            id: board_id.to_owned(),
            name: board_name.to_owned(),
            view: SceneView::Board,
            camera: CameraPose::default(),
            settings: default_template_board_settings(),
            layers,
            twin_scene_doc: None,
        },
        foreboard: None,
        backboard: None,
        transition: None,
        selected_ids: Vec::new(),
        show_grid: true,
        show_rulers: true,
        zoom: ZoomMode::Fit,
        pan_offset: [0.0, 0.0],
    }
}

fn wrap_whaletwin_viewport(
    preset_id: &str,
    title: &str,
    camera: CameraPose,
    scene_layers: Vec<LayerNode>,
    extra_2d: Vec<LayerNode>,
) -> CanvasDocument {
    let twin_doc = build_twin_doc(camera, scene_layers.clone());
    let embedded = BoardLayerStack {
        id: "whaletwin-scene".to_owned(),
        name: title.to_owned(),
        view: SceneView::Scene,
        camera,
        settings: BoardSettings::default(),
        layers: scene_layers,
        twin_scene_doc: Some(twin_doc),
    };
    let mut viewport = make_2d_layer(
        "whaletwin-main",
        title,
        WidgetCategory::ThreeD,
        preset_id,
        [24.0, 24.0, 1872.0, 1032.0],
        [0.12, 0.22, 0.34],
        WidgetConfig::default(),
    );
    viewport.twin_scene = Some(Box::new(embedded));

    let mut layers = vec![viewport];
    layers.extend(extra_2d);
    wrap_board_doc("board-main", "主看板", layers)
}

fn template_blank() -> ProjectTemplate {
    let doc = wrap_board_doc("board-blank", "看板 1", Vec::new());
    let dtpj = scene::build_dtpj_from_board_docs(
        "空白项目",
        &[("board-blank", "看板 1", &doc)],
        None,
        None,
    );
    ProjectTemplate {
        id: "blank".to_owned(),
        category: TemplateCategoryKind::Visualization,
        name: "空白项目".to_owned(),
        description: "从空白二维画布开始，自由添加并排列形状。".to_owned(),
        suggested_name: "新建空白大屏".to_owned(),
        dtpj_snapshot: dtpj,
    }
}

fn template_basic_dashboard() -> ProjectTemplate {
    let layers = vec![
        make_2d_layer(
            "bg-frame",
            "主边框装饰",
            WidgetCategory::Media,
            "media-border",
            [16.0, 16.0, 1888.0, 1048.0],
            [0.09, 0.16, 0.28],
            WidgetConfig::default(),
        ),
        make_2d_layer(
            "header-title",
            "主标题",
            WidgetCategory::Text,
            "text-title",
            [420.0, 28.0, 1080.0, 72.0],
            [0.22, 0.74, 0.97],
            WidgetConfig {
                title: Some("智慧数字孪生运营总览".to_owned()),
                subtitle: Some("SMART TWIN OPERATIONS CENTER".to_owned()),
                ..WidgetConfig::default()
            },
        ),
        make_2d_layer(
            "header-clock",
            "实时时钟",
            WidgetCategory::Text,
            "text-clock",
            [1540.0, 36.0, 320.0, 56.0],
            [0.56, 0.84, 0.99],
            WidgetConfig {
                time_format: Some("YYYY-MM-DD HH:mm:ss".to_owned()),
                ..WidgetConfig::default()
            },
        ),
        make_2d_layer(
            "kpi-1",
            "接入设备总数",
            WidgetCategory::Text,
            "text-kpi",
            [48.0, 128.0, 420.0, 150.0],
            [0.22, 0.74, 0.97],
            WidgetConfig {
                title: Some("接入设备总数".to_owned()),
                value: Some("12,480".to_owned()),
                unit: Some("台".to_owned()),
                trend: Some("+6.4%".to_owned()),
                ..WidgetConfig::default()
            },
        ),
        make_2d_layer(
            "kpi-2",
            "在线运行率",
            WidgetCategory::Text,
            "text-kpi",
            [48.0, 300.0, 420.0, 150.0],
            [0.16, 0.85, 0.62],
            WidgetConfig {
                title: Some("在线运行率".to_owned()),
                value: Some("99.4".to_owned()),
                unit: Some("%".to_owned()),
                trend: Some("+0.2%".to_owned()),
                ..WidgetConfig::default()
            },
        ),
        make_2d_layer(
            "kpi-3",
            "日累计能耗",
            WidgetCategory::Text,
            "text-kpi",
            [48.0, 472.0, 420.0, 150.0],
            [0.98, 0.68, 0.24],
            WidgetConfig {
                title: Some("日累计能耗".to_owned()),
                value: Some("48.6".to_owned()),
                unit: Some("MWh".to_owned()),
                trend: Some("-3.1%".to_owned()),
                ..WidgetConfig::default()
            },
        ),
        make_2d_layer(
            "chart-bar",
            "月度产能趋势柱状图",
            WidgetCategory::Chart,
            "chart-bar",
            [48.0, 646.0, 420.0, 360.0],
            [0.22, 0.74, 0.97],
            WidgetConfig {
                title: Some("月度产能趋势".to_owned()),
                ..WidgetConfig::default()
            },
        ),
        make_2d_layer(
            "map-center",
            "区域节点飞线地图",
            WidgetCategory::Map,
            "map-flyline",
            [496.0, 128.0, 928.0, 610.0],
            [0.18, 0.65, 0.95],
            WidgetConfig {
                title: Some("区域节点联动拓扑".to_owned()),
                ..WidgetConfig::default()
            },
        ),
        make_2d_layer(
            "chart-line",
            "负荷趋势折线图",
            WidgetCategory::Chart,
            "chart-line-smooth",
            [496.0, 760.0, 928.0, 246.0],
            [0.34, 0.82, 0.96],
            WidgetConfig {
                title: Some("实时负荷趋势".to_owned()),
                ..WidgetConfig::default()
            },
        ),
        make_2d_layer(
            "alarm-list",
            "实时告警动态",
            WidgetCategory::Suite,
            "suite-alarm-list",
            [1452.0, 128.0, 420.0, 878.0],
            [0.95, 0.42, 0.36],
            WidgetConfig {
                title: Some("实时告警动态".to_owned()),
                text_columns: vec!["时间".to_owned(), "设备".to_owned(), "状态".to_owned()],
                text_rows: vec![
                    vec![
                        "10:24".to_owned(),
                        "2# 变电站".to_owned(),
                        "正常".to_owned(),
                    ],
                    vec![
                        "10:26".to_owned(),
                        "A区冷水机".to_owned(),
                        "预警".to_owned(),
                    ],
                ],
                ..WidgetConfig::default()
            },
        ),
        make_2d_layer(
            "marquee-footer",
            "运行广播跑马灯",
            WidgetCategory::Text,
            "text-marquee",
            [48.0, 1020.0, 1824.0, 36.0],
            [0.45, 0.82, 0.98],
            WidgetConfig {
                content: Some(
                    "系统运行平稳 · 全区设备在线巡检已完成 · 数据链路实时同步中".to_owned(),
                ),
                ..WidgetConfig::default()
            },
        ),
    ];
    let doc = wrap_board_doc("board-dashboard", "基础看板布局", layers);
    let dtpj = scene::build_dtpj_from_board_docs(
        "基础看板布局",
        &[("board-dashboard", "基础看板布局", &doc)],
        None,
        None,
    );
    ProjectTemplate {
        id: "basic-dashboard".to_owned(),
        category: TemplateCategoryKind::Visualization,
        name: "基础看板布局".to_owned(),
        description: "预置可编辑的二维大屏标题、KPI 指标卡、实时图表、飞线地图与告警列表。"
            .to_owned(),
        suggested_name: "新建运营看板".to_owned(),
        dtpj_snapshot: dtpj,
    }
}

fn template_blank_3d() -> ProjectTemplate {
    let camera = CameraPose {
        position: [0.0, 12.0, 30.0],
        target: [0.0, 0.0, -16.5],
    };
    let mut scene_settings = TwinSceneSettings {
        axis_helper: false,
        background: Some("#0d192b".to_owned()),
        main_camera_id: Some("cam-main".to_owned()),
        ..TwinSceneSettings::default()
    };
    scene_settings.grid.enabled = false;
    scene_settings.grid.step = 5.0;
    scene_settings.day_night.hour = 8.0;
    scene_settings.day_night.cycle_minutes = 60.0;
    scene_settings.world_origin.lon = 120.0;
    scene_settings.world_origin.lat = 30.28;
    scene_settings.world_origin.alt = 5.1;
    scene_settings.world_origin.presets = vec![TwinWorldOriginPreset {
        name: "位置1".to_owned(),
        lon: 120.0,
        lat: 30.28,
        alt: 5.1,
    }];
    scene_settings.compass.scale_compensation = false;
    scene_settings.quality.msaa_samples = 4;
    scene_settings.quality.preload_volumetric_light = true;
    scene_settings.quality.warmup_file = Some("resources/warmup-bj4vctz3bxbo.bin".to_owned());
    scene_settings.post_process.tone_mapping = TwinToneMappingKind::Aces;
    // Align blank-3d defaults 1:1 with ShanHaiBi v4.7.14 `场景`.
    scene_settings.light3d.min_gpu_score = 0;
    scene_settings.light3d.cache_bytes = 512;
    scene_settings.quality.msaa_samples = 4;
    scene_settings.quality.preload_volumetric_light = true;
    scene_settings.post_process.tone_mapping = TwinToneMappingKind::Aces;
    scene_settings.post_process.vignette.weight = 10.0;
    scene_settings.post_process.dithering.intensity = 0.12;
    scene_settings.post_process.bloom.weight = 1.0;
    scene_settings.post_process.bloom.texture_ratio = 1.0;
    scene_settings.post_process.bloom.kernel = 0.3;
    scene_settings.post_process.glow.intensity = 1.0;
    scene_settings.post_process.ssr.strength = 5.0;
    scene_settings.post_process.ssr.attenuation = 1.0;
    scene_settings.post_process.ssr.blur_strength = 0.03;
    scene_settings.post_process.ao.ssao_radius = 1.0;
    scene_settings.post_process.ao.gtao_max_distance = 10.0;
    scene_settings.post_process.ao.gtao_max_pixel = 10.0;
    scene_settings.post_process.ao.gtao_dark_factor = 1.0;
    scene_settings.post_process.ao.gtao_steps = 6;
    scene_settings.post_process.motion_blur.strength = 1.0;
    scene_settings.post_process.motion_blur.samples = 32;
    scene_settings.post_process.dof.factor = 10.0;
    scene_settings.post_process.dof.focus_distance = 2000.0;
    scene_settings.post_process.heat_distortion.strength = 1.0;
    scene_settings.post_process.heat_distortion.frequency = 1.0;

    let mut sky = TwinSkySettings {
        sky_color: Some("#0d192b".to_owned()),
        lens_flare_intensity: 0.0,
        ..TwinSkySettings::default()
    };
    sky.sun.intensity = 1.8;
    sky.sun.azimuth_deg = 0.0;
    sky.sun.atmosphere_tint = true;
    sky.sun.shadow_resolution = 4096;
    sky.sun.shadow_bias = 0.000_005;
    sky.sun.shadow_normal_bias = 0.000_1;
    sky.sun.spatial_size_m = 100.0;
    sky.sun.max_building_height = 100.0;
    sky.ambient.intensity = 0.1;
    sky.ambient.top_color = "#ffffff".to_owned();
    sky.ambient.bottom_color = "#222222".to_owned();
    sky.atmosphere.ground_color = "#0f1d33".to_owned();
    sky.atmosphere.rayleigh_exponent = 8.0;
    sky.atmosphere.mie_exponent = 1.2;
    sky.clouds.enabled = false;
    sky.clouds.quality = TwinCloudQuality::Low;
    sky.clouds.altitude_m = 1_500.0;
    sky.clouds.thickness_m = 4_000.0;
    sky.clouds.density = 0.335;
    sky.clouds.coverage = 0.538;
    sky.clouds.repeat = 3.0;
    sky.clouds.erosion_strength = 1.0;
    sky.clouds.erosion_repeat = 75.0;
    sky.fog.enabled = false;
    sky.fog.color = "#6a87a8".to_owned();
    sky.fog.density = 0.0;
    sky.fog.height_falloff = 10.0;
    sky.fog.height_offset = 0.0;
    sky.fog.max_opacity = 1.0;
    sky.fog.start_distance = 0.0;
    sky.fog.end_distance = 0.0;
    sky.fog.max_view_altitude_m = 65_536.0;

    let mut ground_props = std::collections::BTreeMap::new();
    ground_props.insert("shape".to_owned(), TwinPropValue::Str("ground".to_owned()));
    ground_props.insert(
        "ground-size".to_owned(),
        TwinPropValue::FloatList(vec![1000.0, 1000.0]),
    );
    ground_props.insert("width".to_owned(), TwinPropValue::Float(1000.0));
    ground_props.insert("depth".to_owned(), TwinPropValue::Float(1000.0));
    ground_props.insert(
        "sourceLayerId".to_owned(),
        TwinPropValue::Str("layer-ground-default".to_owned()),
    );

    let make_group_props = |role: &str| {
        let mut p = std::collections::BTreeMap::new();
        p.insert("folderRole".to_owned(), TwinPropValue::Str(role.to_owned()));
        p.insert("isBuiltinGroup".to_owned(), TwinPropValue::Bool(true));
        p
    };

    let ground_layer = LayerNode {
        id: "layer-ground-default".to_owned(),
        name: "平面".to_owned(),
        group_id: None,
        parent_id: None,
        category: WidgetCategory::ThreeD,
        preset_id: Some("3d-ground".to_owned()),
        center: [0.0, 0.0, 0.0],
        size: [1000.0, 0.02, 1000.0],
        color: [0.78, 0.76, 0.74],
        hidden: false,
        locked: false,
        style: WidgetStyle::default(),
        widget_config: WidgetConfig::default(),
        has_chart: false,
        twin_scene: None,
        node_ext: None,
    };

    let twin_doc = TwinSceneDocument {
        schema_version: 2,
        scene_settings,
        sky,
        cameras: vec![TwinCameraDef {
            id: "cam-main".to_owned(),
            name: "鸟瞰相机".to_owned(),
            kind: TwinCameraKind::ArcRotate,
            pose: camera,
            fov: 45.0,
            near: 1.0,
            far: 5_000.0,
            view_size: 1.0,
            z_distance: [1.0, 5_000.0],
            limits: TwinCameraLimits {
                min_radius: 1.0,
                max_radius: 10_000_000.0,
                min_beta_deg: 1.0,
                max_beta_deg: 85.0,
                ..TwinCameraLimits::default()
            },
            ..TwinCameraDef::default()
        }],
        materials: vec![TwinMaterialDef {
            id: "mat-ground-default".to_owned(),
            name: "平面材质".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                ior: 1.51,
                backface_culling: true,
                receive_video_fusion: true,
                receive_snow: true,
                receive_water: true,
                receive_ao_region: true,
                albedo_color: "#ffffff".to_owned(),
                albedo_texture_url: Some("resources/Group 2.p_13.di".to_owned()),
                albedo_uv_scale: [100.0, 100.0],
                albedo_uv_offset: [0.0, 0.0],
                albedo_strength: 1.0,
                roughness: 0.88,
                metallic: 0.0,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        }],
        nodes: vec![
            TwinSceneNode {
                id: "group-models".to_owned(),
                name: "模型层".to_owned(),
                kind: TwinNodeKind::TransformGroup,
                extra_props: make_group_props("models"),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "group-shapes".to_owned(),
                name: "形状".to_owned(),
                kind: TwinNodeKind::TransformGroup,
                children: vec!["node-ground-default".to_owned()],
                extra_props: make_group_props("shapes"),
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "node-ground-default".to_owned(),
                name: "平面".to_owned(),
                parent_id: Some("group-shapes".to_owned()),
                kind: TwinNodeKind::Primitive,
                selectable: false,
                cast_shadows: false,
                receive_shadows: true,
                collision: true,
                material_id: Some("mat-ground-default".to_owned()),
                payload: Some(TwinNodePayload::Primitive {
                    shape: TwinPrimitiveShape::Plane,
                    radius: 0.5,
                    hemisphere_ratio: 1.0,
                    width: 1000.0,
                    height: 0.02,
                    depth: 1000.0,
                    subdivisions: 16,
                    polygon_points: Vec::new(),
                    use_independent_origin: false,
                    follow_path_rotation: false,
                    receive_decals: true,
                    face_camera: TwinFaceCameraMode::None,
                    skip_shallow_water: false,
                    use_vertex_colors: false,
                    alpha_index: 0,
                    reflection_thickness: 10.0,
                    vr_ground: false,
                    heat_distortion: false,
                    is_room: false,
                    clipping_target_id: None,
                }),
                extra_props: ground_props,
                ..TwinSceneNode::default()
            },
            TwinSceneNode {
                id: "group-plotting".to_owned(),
                name: "标绘层".to_owned(),
                kind: TwinNodeKind::TransformGroup,
                extra_props: make_group_props("plotting"),
                ..TwinSceneNode::default()
            },
        ],
        cuboids: Vec::new(),
        interactions: Vec::new(),
        data_bindings: Vec::new(),
        extensions: Vec::new(),
        mercator_clamped: false,
    };

    let embedded = BoardLayerStack {
        id: "whaletwin-scene".to_owned(),
        name: "鲸孪生 · 3D空场景".to_owned(),
        view: SceneView::Scene,
        camera,
        settings: BoardSettings::default(),
        layers: vec![ground_layer],
        twin_scene_doc: Some(twin_doc),
    };
    let mut viewport = make_2d_layer(
        "whaletwin-main",
        "鲸孪生 · 3D空场景",
        WidgetCategory::ThreeD,
        "3d-whaletwin",
        [0.0, 0.0, 1920.0, 1080.0],
        [0.0, 0.54, 1.0],
        WidgetConfig::default(),
    );
    viewport.twin_scene = Some(Box::new(embedded));
    let doc = wrap_board_doc("board-main", "主看板", vec![viewport]);
    let dtpj = scene::build_dtpj_from_board_docs(
        "3D空场景",
        &[("board-main", "主看板", &doc)],
        None,
        None,
    );
    ProjectTemplate {
        id: "blank-3d".to_owned(),
        category: TemplateCategoryKind::Twin,
        name: "3D空场景".to_owned(),
        description: "二维大屏画布中预置空白鲸孪生组件，双击组件即可进入 3D 模型图层搭建场景。"
            .to_owned(),
        suggested_name: "新建3D空场景".to_owned(),
        dtpj_snapshot: dtpj,
    }
}

fn template_blank_gis_3d() -> ProjectTemplate {
    let mut tpl = make_twin_preset_template(TwinPresetSpec {
        id: "blank-gis-3d",
        category: TemplateCategoryKind::GisMap,
        preset_id: "3d-whaletwin-gis",
        name: "GIS空项目",
        description: "二维大屏画布中预置 3D GIS 底座鲸孪生组件（ENU 世界原点 + ArcGIS 卫星影像底图），适用于地理信息数字孪生空项目搭建。",
        camera: CameraPose {
            position: [0.0, 95.0, 340.0],
            target: [0.0, 0.0, -260.0],
        },
        layers: vec![],
        customize_v2: |v2| {
            v2.scene_settings.axis_helper = false;
            v2.scene_settings.grid.enabled = false;
            v2.scene_settings.day_night.hour = 8.0;
            v2.scene_settings.day_night.cycle_minutes = 60.0;
            v2.scene_settings.world_origin.lon = 120.0;
            v2.scene_settings.world_origin.lat = 30.28;
            v2.scene_settings.world_origin.alt = 5.1;
            v2.scene_settings.compass.scale_compensation = false;
            v2.scene_settings.quality.msaa_samples = 4;
            v2.scene_settings.post_process.tone_mapping = TwinToneMappingKind::Aces;
            v2.nodes.push(TwinSceneNode {
                id: "gis-imagery-arcgis".to_owned(),
                name: "ArcGIS影像".to_owned(),
                kind: TwinNodeKind::GisImagery,
                scale: [12.0, 1.0, 12.0],
                payload: Some(TwinNodePayload::GisImagery {
                    provider: TwinGisImageryProvider::ArcGis,
                    preset_id: None,
                    url_template: Some(
                        "/kits/whaletwin/assets/gis-base-arcgis-120-30.webp".to_owned(),
                    ),
                    wmts_layer: None,
                    wmts_style: None,
                    wmts_tile_matrix_set: None,
                    asset_id: None,
                    projection: TwinGisProjection::WebMercator,
                    max_lod: 18,
                    level0_tiles_x: 1,
                    level0_tiles_y: 1,
                    west_deg: -180.0,
                    south_deg: -85.0,
                    east_deg: 180.0,
                    north_deg: 85.0,
                    opacity: 1.0,
                    brightness: 1.04,
                    contrast: 1.06,
                    hue: 0.0,
                    saturation: 1.05,
                    is_test_imagery: false,
                }),
                ..TwinSceneNode::default()
            });
        },
    });
    tpl.category = TemplateCategoryKind::GisMap;
    tpl.suggested_name = "新建GIS空项目".to_owned();
    tpl
}

fn template_blank_ground_3d_vehicle() -> ProjectTemplate {
    use std::collections::BTreeMap;

    let camera = CameraPose {
        position: [-17.5, 25.5, 74.0],
        target: [-4.5, 0.0, -11.0],
    };
    let mut scene_settings = TwinSceneSettings {
        axis_helper: false,
        background: Some("#0d192b".to_owned()),
        main_camera_id: Some("cam-main".to_owned()),
        ..TwinSceneSettings::default()
    };
    scene_settings.grid.enabled = false;
    scene_settings.grid.step = 5.0;
    scene_settings.day_night.hour = 8.0;
    scene_settings.day_night.cycle_minutes = 60.0;
    scene_settings.world_origin.lon = 120.0;
    scene_settings.world_origin.lat = 30.28;
    scene_settings.world_origin.alt = 5.1;
    scene_settings.world_origin.presets = vec![TwinWorldOriginPreset {
        name: "位置1".to_owned(),
        lon: 120.0,
        lat: 30.28,
        alt: 5.1,
    }];
    scene_settings.compass.scale_compensation = false;
    scene_settings.quality.msaa_samples = 4;
    scene_settings.quality.preload_volumetric_light = true;
    scene_settings.quality.warmup_file = Some("resources/warmup-bj4vctz3bxbo.bin".to_owned());
    scene_settings.post_process.tone_mapping = TwinToneMappingKind::Aces;
    scene_settings.light3d.min_gpu_score = 0;
    scene_settings.light3d.cache_bytes = 512;
    scene_settings.quality.msaa_samples = 8;
    scene_settings.quality.preload_volumetric_light = true;
    scene_settings.post_process.tone_mapping = TwinToneMappingKind::Aces;
    scene_settings.post_process.vignette.weight = 10.0;
    scene_settings.post_process.dithering.intensity = 0.12;
    scene_settings.post_process.bloom.weight = 1.0;
    scene_settings.post_process.bloom.texture_ratio = 1.0;
    scene_settings.post_process.bloom.kernel = 0.3;
    scene_settings.post_process.glow.intensity = 1.0;
    scene_settings.post_process.ssr.strength = 5.0;
    scene_settings.post_process.ssr.attenuation = 1.0;
    scene_settings.post_process.ssr.blur_strength = 0.03;
    scene_settings.post_process.ao.ssao_radius = 1.0;
    scene_settings.post_process.ao.gtao_max_distance = 10.0;
    scene_settings.post_process.ao.gtao_max_pixel = 10.0;
    scene_settings.post_process.ao.gtao_dark_factor = 1.0;
    scene_settings.post_process.ao.gtao_steps = 6;
    scene_settings.post_process.motion_blur.strength = 1.0;
    scene_settings.post_process.motion_blur.samples = 32;
    scene_settings.post_process.dof.factor = 10.0;
    scene_settings.post_process.dof.focus_distance = 2000.0;
    scene_settings.post_process.heat_distortion.strength = 1.0;
    scene_settings.post_process.heat_distortion.frequency = 1.0;

    let mut sky = TwinSkySettings {
        sky_color: Some("#0d192b".to_owned()),
        lens_flare_intensity: 0.0,
        ..TwinSkySettings::default()
    };
    sky.sun.intensity = 10.0;
    sky.sun.azimuth_deg = 11.0;
    sky.sun.atmosphere_tint = true;
    sky.sun.shadow_resolution = 4096;
    sky.sun.shadow_bias = 0.000_005;
    sky.sun.shadow_normal_bias = 0.000_1;
    sky.sun.spatial_size_m = 100.0;
    sky.sun.max_building_height = 100.0;
    sky.ambient.intensity = 0.1;
    sky.ambient.top_color = "#ffffff".to_owned();
    sky.ambient.bottom_color = "#222222".to_owned();
    sky.atmosphere.ground_color = "#0f1d33".to_owned();
    sky.atmosphere.rayleigh_exponent = 8.0;
    sky.atmosphere.mie_exponent = 1.2;
    sky.clouds.enabled = false;
    sky.clouds.quality = TwinCloudQuality::Low;
    sky.clouds.altitude_m = 1_500.0;
    sky.clouds.thickness_m = 4_000.0;
    sky.clouds.density = 0.335;
    sky.clouds.coverage = 0.538;
    sky.clouds.repeat = 3.0;
    sky.clouds.erosion_strength = 1.0;
    sky.clouds.erosion_repeat = 75.0;
    sky.fog.enabled = false;
    sky.fog.color = "#6a87a8".to_owned();
    sky.fog.density = 0.0;
    sky.fog.height_falloff = 10.0;
    sky.fog.height_offset = 0.0;
    sky.fog.max_opacity = 1.0;
    sky.fog.start_distance = 0.0;
    sky.fog.end_distance = 0.0;
    sky.fog.max_view_altitude_m = 65_536.0;

    let make_pbr_mat = |id: &str,
                        name: &str,
                        albedo: &str,
                        metallic: f32,
                        roughness: f32,
                        emissive: Option<&str>,
                        emissive_strength: f32,
                        alpha: f32,
                        transparency: TwinTransparencyMode,
                        ior: f32| {
        let mut pbr = TwinPbrMaterialConfig {
            ior,
            albedo_color: albedo.to_owned(),
            metallic,
            roughness,
            alpha,
            transparency_mode: transparency,
            backface_culling: true,
            ..TwinPbrMaterialConfig::default()
        };
        if let Some(em) = emissive {
            pbr.emissive_color = em.to_owned();
            pbr.emissive_intensity = emissive_strength;
        }
        TwinMaterialDef {
            id: id.to_owned(),
            name: name.to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(pbr),
            ..TwinMaterialDef::default()
        }
    };

    let materials = vec![
        TwinMaterialDef {
            id: "mat-ground-default".to_owned(),
            name: "平面材质".to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                ior: 1.51,
                backface_culling: true,
                receive_video_fusion: true,
                receive_snow: true,
                receive_water: true,
                receive_ao_region: true,
                albedo_color: "#ffffff".to_owned(),
                albedo_texture_url: Some("resources/Group 2.p_13.di".to_owned()),
                albedo_uv_scale: [100.0, 100.0],
                albedo_uv_offset: [0.0, 0.0],
                albedo_strength: 1.0,
                roughness: 0.88,
                metallic: 0.0,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        },
        make_pbr_mat(
            "mat-car-wheel-front",
            "Car_Mercedes_A45-2015_Wheel.001_TextureMerged_2_Material",
            "#2d323b",
            0.45,
            0.42,
            None,
            0.0,
            1.0,
            TwinTransparencyMode::Opaque,
            1.5,
        ),
        make_pbr_mat(
            "mat-car-wheel-rear",
            "Car_Mercedes_A45-2015_Wheel.034_TextureMerged_2_Material",
            "#2d323b",
            0.45,
            0.42,
            None,
            0.0,
            1.0,
            TwinTransparencyMode::Opaque,
            1.5,
        ),
        make_pbr_mat(
            "mat-car-lamps",
            "材质",
            "#faf4ea",
            0.10,
            0.10,
            Some("#f2ead0"),
            1.6,
            1.0,
            TwinTransparencyMode::Opaque,
            1.5,
        ),
        make_pbr_mat(
            "mat-car-underbody",
            "车身_TextureMerged_2_Material",
            "#1d1f24",
            0.12,
            0.78,
            None,
            0.0,
            1.0,
            TwinTransparencyMode::Opaque,
            1.5,
        ),
        make_pbr_mat(
            "mat-car-paint",
            "车漆",
            "#f2f5fa",
            0.18,
            0.16,
            None,
            0.0,
            1.0,
            TwinTransparencyMode::Opaque,
            1.5,
        ),
        make_pbr_mat(
            "mat-car-black",
            "黑色",
            "#1a1d24",
            0.14,
            0.62,
            None,
            0.0,
            1.0,
            TwinTransparencyMode::Opaque,
            1.5,
        ),
        make_pbr_mat(
            "mat-car-metal",
            "金属",
            "#cfd8e3",
            0.92,
            0.18,
            None,
            0.0,
            1.0,
            TwinTransparencyMode::Opaque,
            1.5,
        ),
        make_pbr_mat(
            "mat-car-plate",
            "车牌",
            "#1f57d6",
            0.15,
            0.35,
            None,
            0.0,
            1.0,
            TwinTransparencyMode::Opaque,
            1.5,
        ),
        make_pbr_mat(
            "mat-car-glass",
            "车玻璃",
            "#10161f",
            0.14,
            0.06,
            None,
            0.0,
            0.94,
            TwinTransparencyMode::AlphaBlend,
            1.52,
        ),
        make_pbr_mat(
            "mat-car-grille",
            "中网",
            "#22262d",
            0.45,
            0.42,
            None,
            0.0,
            1.0,
            TwinTransparencyMode::Opaque,
            1.5,
        ),
        make_pbr_mat(
            "mat-car-caliper",
            "刹车卡钳",
            "#db2424",
            0.25,
            0.22,
            Some("#a61010"),
            0.6,
            1.0,
            TwinTransparencyMode::Opaque,
            1.5,
        ),
    ];

    let car_glb_url = "/kits/modellib/glb/vehicles/hatchback-white.glb";
    let make_group_props = |role: &str| {
        let mut p = BTreeMap::new();
        p.insert("folderRole".to_owned(), TwinPropValue::Str(role.to_owned()));
        p.insert("isBuiltinGroup".to_owned(), TwinPropValue::Bool(true));
        p
    };

    let mut mgr_props = BTreeMap::new();
    mgr_props.insert(
        "kitPieceType".to_owned(),
        TwinPropValue::Str("model-manager-v2".to_owned()),
    );
    mgr_props.insert("isLibraryModel".to_owned(), TwinPropValue::Bool(true));
    mgr_props.insert(
        "presetId".to_owned(),
        TwinPropValue::Str("3d-modellib-vehicles-hatchback-white".to_owned()),
    );
    mgr_props.insert(
        "modellibSlug".to_owned(),
        TwinPropValue::Str("vehicles".to_owned()),
    );
    mgr_props.insert(
        "modellibItemId".to_owned(),
        TwinPropValue::Str("hatchback-white".to_owned()),
    );
    mgr_props.insert(
        "modelUrl".to_owned(),
        TwinPropValue::Str(car_glb_url.to_owned()),
    );
    mgr_props.insert(
        "gltfUrl".to_owned(),
        TwinPropValue::Str(car_glb_url.to_owned()),
    );
    mgr_props.insert(
        "catalogSubCategory".to_owned(),
        TwinPropValue::Str("交通工具".to_owned()),
    );
    mgr_props.insert(
        "catalogTag".to_owned(),
        TwinPropValue::Str("中小型汽车".to_owned()),
    );

    let mut piece_props = BTreeMap::new();
    piece_props.insert(
        "kitPieceType".to_owned(),
        TwinPropValue::Str("model-piece-v2".to_owned()),
    );
    piece_props.insert(
        "sourceLayerId".to_owned(),
        TwinPropValue::Str("layer-hatchback-1".to_owned()),
    );
    piece_props.insert("isLibraryModel".to_owned(), TwinPropValue::Bool(true));
    piece_props.insert(
        "presetId".to_owned(),
        TwinPropValue::Str("3d-modellib-vehicles-hatchback-white".to_owned()),
    );
    piece_props.insert(
        "modellibSlug".to_owned(),
        TwinPropValue::Str("vehicles".to_owned()),
    );
    piece_props.insert(
        "modellibItemId".to_owned(),
        TwinPropValue::Str("hatchback-white".to_owned()),
    );
    piece_props.insert(
        "modelUrl".to_owned(),
        TwinPropValue::Str(car_glb_url.to_owned()),
    );
    piece_props.insert(
        "gltfUrl".to_owned(),
        TwinPropValue::Str(car_glb_url.to_owned()),
    );
    piece_props.insert("panel".to_owned(), TwinPropValue::Bool(true));
    piece_props.insert(
        "panel-uid".to_owned(),
        TwinPropValue::Str("popup-vehicle-info".to_owned()),
    );
    piece_props.insert("panel-way".to_owned(), TwinPropValue::Str("3D".to_owned()));
    piece_props.insert(
        "panel-size-3D".to_owned(),
        TwinPropValue::FloatList(vec![20.0, 10.0]),
    );
    piece_props.insert(
        "panel-offset-3D".to_owned(),
        TwinPropValue::Vec3([0.0, 10.0, 0.0]),
    );
    piece_props.insert(
        "panel-face-mode".to_owned(),
        TwinPropValue::Str("y".to_owned()),
    );
    piece_props.insert(
        "panel-show-mode".to_owned(),
        TwinPropValue::Str("default-show".to_owned()),
    );
    piece_props.insert("sync-rotation".to_owned(), TwinPropValue::Bool(true));
    piece_props.insert("receive-decal".to_owned(), TwinPropValue::Bool(true));
    piece_props.insert("width".to_owned(), TwinPropValue::Float(1.84));
    piece_props.insert("height".to_owned(), TwinPropValue::Float(1.44));
    piece_props.insert("depth".to_owned(), TwinPropValue::Float(4.36));

    let make_anim_node = |id: &str, clip_name: &str| {
        let mut p = BTreeMap::new();
        p.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("animation".to_owned()),
        );
        p.insert(
            "targetNodeId".to_owned(),
            TwinPropValue::Str("node-hatchback-1".to_owned()),
        );
        p.insert(
            "target-id".to_owned(),
            TwinPropValue::Str("node-hatchback-1".to_owned()),
        );
        p.insert(
            "animation-name".to_owned(),
            TwinPropValue::Str(clip_name.to_owned()),
        );
        p.insert(
            "activeClip".to_owned(),
            TwinPropValue::Str(clip_name.to_owned()),
        );
        p.insert("play-animation".to_owned(), TwinPropValue::Bool(true));
        p.insert("playing".to_owned(), TwinPropValue::Bool(true));
        p.insert("animation-loop".to_owned(), TwinPropValue::Bool(true));
        p.insert("loopAnim".to_owned(), TwinPropValue::Bool(true));
        p.insert("animation-speed".to_owned(), TwinPropValue::Float(1.0));
        p.insert("speed".to_owned(), TwinPropValue::Float(1.0));
        p.insert("animation-subframes".to_owned(), TwinPropValue::Bool(false));
        p.insert(
            "animation-count-frame".to_owned(),
            TwinPropValue::Float(30.0),
        );
        p.insert("animation-from".to_owned(), TwinPropValue::Float(0.0));
        p.insert("animation-to".to_owned(), TwinPropValue::Float(30.0));
        p.insert("isLibraryModel".to_owned(), TwinPropValue::Bool(true));
        TwinSceneNode {
            id: id.to_owned(),
            name: clip_name.to_owned(),
            parent_id: Some("node-hatchback-1".to_owned()),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            selectable: false,
            extra_props: p,
            ..TwinSceneNode::default()
        }
    };

    let make_headlight_node = |id: &str, name: &str, x: f32| {
        let mut p = BTreeMap::new();
        p.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("volumetric-spot-light".to_owned()),
        );
        p.insert("enable".to_owned(), TwinPropValue::Bool(true));
        p.insert("show-at-night".to_owned(), TwinPropValue::Bool(true));
        p.insert("sync-rotation".to_owned(), TwinPropValue::Bool(true));
        p.insert("isLibraryModel".to_owned(), TwinPropValue::Bool(true));
        TwinSceneNode {
            id: id.to_owned(),
            name: name.to_owned(),
            parent_id: Some("node-hatchback-1".to_owned()),
            kind: TwinNodeKind::SpotLight,
            visible: true,
            night_only: true,
            selectable: true,
            position: [x, 0.56, -2.02],
            payload: Some(TwinNodePayload::SpotLight {
                enabled: true,
                night_only: true,
                intensity: 3.5,
                volumetric_god_ray: true,
                shadow_strength: 1.0,
                color: "#fff7e6".to_owned(),
                range_m: 18.0,
                light_radius: 0.16,
                cone_radius: 2.2,
                direction: [0.0, -0.15, -1.0],
            }),
            extra_props: p,
            ..TwinSceneNode::default()
        }
    };

    let path_waypoints: Vec<[f32; 3]> = vec![
        [-7.607_268, 0.009_203, -36.688_046],
        [-30.285_43, 0.000_11, -8.283_046],
        [-2.923_523, -0.000_829, 16.763_063],
        [19.314_253, -0.000_5, 6.812_822],
        [5.659_47, -0.000_414, -15.611_944],
        [-19.127_5, -0.001_084, -8.267_191],
        [-28.041_853, -0.000_512, -35.524_87],
        [-14.511_266, 0.000_087, -42.498_24],
    ];
    let mut path_props = BTreeMap::new();
    path_props.insert(
        "kitPieceType".to_owned(),
        TwinPropValue::Str("path-animation-v2".to_owned()),
    );
    path_props.insert("enable".to_owned(), TwinPropValue::Bool(true));
    path_props.insert(
        "targetNodeId".to_owned(),
        TwinPropValue::Str("node-hatchback-1".to_owned()),
    );
    path_props.insert(
        "target-id".to_owned(),
        TwinPropValue::Str("node-hatchback-1".to_owned()),
    );
    path_props.insert("showTrail".to_owned(), TwinPropValue::Bool(true));
    path_props.insert("show-trail".to_owned(), TwinPropValue::Bool(true));
    path_props.insert("trailSize".to_owned(), TwinPropValue::Float(0.4));
    path_props.insert("trail-size".to_owned(), TwinPropValue::Float(0.4));
    path_props.insert(
        "trailKind".to_owned(),
        TwinPropValue::Str("pipe".to_owned()),
    );
    path_props.insert(
        "trail-kind".to_owned(),
        TwinPropValue::Str("pipe".to_owned()),
    );
    path_props.insert("hideUnpassed".to_owned(), TwinPropValue::Bool(false));
    path_props.insert("hidePassed".to_owned(), TwinPropValue::Bool(false));
    path_props.insert(
        "unpassedTextureUrl".to_owned(),
        TwinPropValue::Str("resources/Rectangle 1268.p_1.di".to_owned()),
    );
    path_props.insert(
        "unpassed-texture".to_owned(),
        TwinPropValue::Str("resources/Rectangle 1268.p_1.di".to_owned()),
    );
    path_props.insert(
        "passedTextureUrl".to_owned(),
        TwinPropValue::Str("resources/Rectangle 1267 (2).p_1.di".to_owned()),
    );
    path_props.insert(
        "passed-texture".to_owned(),
        TwinPropValue::Str("resources/Rectangle 1267 (2).p_1.di".to_owned()),
    );
    path_props.insert("playing".to_owned(), TwinPropValue::Bool(true));
    path_props.insert("play-animation".to_owned(), TwinPropValue::Bool(true));
    path_props.insert("loopAnim".to_owned(), TwinPropValue::Bool(true));
    path_props.insert("animation-loop".to_owned(), TwinPropValue::Bool(true));
    path_props.insert("speed".to_owned(), TwinPropValue::Float(4.0));
    path_props.insert("animation-speed".to_owned(), TwinPropValue::Float(4.0));
    path_props.insert("closed".to_owned(), TwinPropValue::Bool(true));
    path_props.insert("closedLoop".to_owned(), TwinPropValue::Bool(true));
    path_props.insert("closed-loop".to_owned(), TwinPropValue::Bool(true));
    path_props.insert("curveSmooth".to_owned(), TwinPropValue::Float(1.0));
    path_props.insert("curve-smooth".to_owned(), TwinPropValue::Float(1.0));
    path_props.insert("subframes".to_owned(), TwinPropValue::Bool(true));
    path_props.insert("animFps".to_owned(), TwinPropValue::Float(30.0));
    path_props.insert("totalFrames".to_owned(), TwinPropValue::Float(6395.0));
    path_props.insert("startFrame".to_owned(), TwinPropValue::Float(0.0));
    path_props.insert("endFrame".to_owned(), TwinPropValue::Float(6395.0));

    let make_inline_group = |id: &str, name: &str, parent_id: &str, children: Vec<&str>| {
        let mut p = BTreeMap::new();
        p.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("inline-library-mesh".to_owned()),
        );
        p.insert(
            "inlineMeshKind".to_owned(),
            TwinPropValue::Str("inline-library-model".to_owned()),
        );
        p.insert(
            "inlineLibraryTypeLabel".to_owned(),
            TwinPropValue::Str("内联库模型节点".to_owned()),
        );
        p.insert("gltfSubGroup".to_owned(), TwinPropValue::Bool(true));
        p.insert(
            "gltfRootId".to_owned(),
            TwinPropValue::Str("node-hatchback-1".to_owned()),
        );
        p.insert("isLibraryModel".to_owned(), TwinPropValue::Bool(true));
        TwinSceneNode {
            id: id.to_owned(),
            name: name.to_owned(),
            parent_id: Some(parent_id.to_owned()),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            selectable: false,
            children: children.into_iter().map(str::to_owned).collect(),
            extra_props: p,
            ..TwinSceneNode::default()
        }
    };

    let make_inline_leaf = |id: &str, name: &str, parent_id: &str, mat_id: Option<&str>| {
        let mut p = BTreeMap::new();
        p.insert(
            "kitPieceType".to_owned(),
            TwinPropValue::Str("inline-library-mesh".to_owned()),
        );
        p.insert(
            "inlineMeshKind".to_owned(),
            TwinPropValue::Str("inline-library-highperf".to_owned()),
        );
        p.insert(
            "inlineLibraryTypeLabel".to_owned(),
            TwinPropValue::Str("内联库高性能模型".to_owned()),
        );
        p.insert("gltfSubMesh".to_owned(), TwinPropValue::Bool(true));
        p.insert(
            "gltfRootId".to_owned(),
            TwinPropValue::Str("node-hatchback-1".to_owned()),
        );
        p.insert(
            "gltfMeshName".to_owned(),
            TwinPropValue::Str(name.to_owned()),
        );
        p.insert("meshName".to_owned(), TwinPropValue::Str(name.to_owned()));
        p.insert("use-vertex-color".to_owned(), TwinPropValue::Bool(false));
        p.insert("useVertexColor".to_owned(), TwinPropValue::Bool(false));
        p.insert(
            "vertex-color".to_owned(),
            TwinPropValue::Str("#ffffff".to_owned()),
        );
        p.insert("isLibraryModel".to_owned(), TwinPropValue::Bool(true));
        TwinSceneNode {
            id: id.to_owned(),
            name: name.to_owned(),
            parent_id: Some(parent_id.to_owned()),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            selectable: false,
            material_id: mat_id.map(str::to_owned),
            extra_props: p,
            ..TwinSceneNode::default()
        }
    };

    let mut inline_root_props = BTreeMap::new();
    inline_root_props.insert(
        "kitPieceType".to_owned(),
        TwinPropValue::Str("piece-group".to_owned()),
    );
    inline_root_props.insert("gltfSubGroup".to_owned(), TwinPropValue::Bool(true));
    inline_root_props.insert(
        "gltfRootId".to_owned(),
        TwinPropValue::Str("node-hatchback-1".to_owned()),
    );
    inline_root_props.insert("isLibraryModel".to_owned(), TwinPropValue::Bool(true));

    let mut ground_props = BTreeMap::new();
    ground_props.insert("shape".to_owned(), TwinPropValue::Str("ground".to_owned()));
    ground_props.insert(
        "ground-size".to_owned(),
        TwinPropValue::FloatList(vec![1000.0, 1000.0]),
    );
    ground_props.insert("width".to_owned(), TwinPropValue::Float(1000.0));
    ground_props.insert("depth".to_owned(), TwinPropValue::Float(1000.0));
    ground_props.insert(
        "sourceLayerId".to_owned(),
        TwinPropValue::Str("layer-ground-default".to_owned()),
    );

    let nodes = vec![
        TwinSceneNode {
            id: "group-models".to_owned(),
            name: "模型层".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            children: vec!["node-hatchback-mgr".to_owned()],
            extra_props: make_group_props("models"),
            ..TwinSceneNode::default()
        },
        TwinSceneNode {
            id: "node-hatchback-mgr".to_owned(),
            name: "俩厢车白".to_owned(),
            parent_id: Some("group-models".to_owned()),
            kind: TwinNodeKind::TransformGroup,
            children: vec!["node-hatchback-1".to_owned()],
            extra_props: mgr_props,
            ..TwinSceneNode::default()
        },
        TwinSceneNode {
            id: "node-hatchback-1".to_owned(),
            name: "俩厢车白1".to_owned(),
            parent_id: Some("node-hatchback-mgr".to_owned()),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            selectable: true,
            highlight_on_pick: true,
            position: [-7.607_268, 0.0, -36.688_046],
            cast_shadows: true,
            receive_shadows: true,
            children: vec![
                "node-hatchback-anim-front".to_owned(),
                "node-hatchback-anim-rear".to_owned(),
                "node-hatchback-light-right".to_owned(),
                "node-hatchback-light-left".to_owned(),
                "node-hatchback-path-1".to_owned(),
                "node-hatchback-inline".to_owned(),
            ],
            popup: Some(TwinNodePopup {
                enabled: true,
                panel_uid: Some("popup-vehicle-info".to_owned()),
                mode: TwinPopupMode::ThreeDFollow,
                size: [20.0, 10.0],
                offset: [0.0, 10.0, 0.0],
                face_mode: Some(TwinFaceCameraMode::VerticalOnly),
                show_mode: TwinPopupShowMode::All,
                sync_hover_click: false,
            }),
            payload: Some(TwinNodePayload::GltfModel {
                model_url: car_glb_url.to_owned(),
                show_sub_elements: true,
                clipping_enabled: false,
                clipping_normal: [0.0, 1.0, 0.0],
                clipping_distance: 0.0,
                animation_clips: vec!["前轮滚动动画".to_owned(), "后轮滚动动画".to_owned()],
                active_clip: Some("前轮滚动动画".to_owned()),
            }),
            extra_props: piece_props,
            ..TwinSceneNode::default()
        },
        make_anim_node("node-hatchback-anim-front", "前轮滚动动画"),
        make_anim_node("node-hatchback-anim-rear", "后轮滚动动画"),
        make_headlight_node("node-hatchback-light-right", "右大灯", 0.64),
        make_headlight_node("node-hatchback-light-left", "左大灯", -0.64),
        TwinSceneNode {
            id: "node-hatchback-path-1".to_owned(),
            name: "路径动画1".to_owned(),
            parent_id: Some("node-hatchback-1".to_owned()),
            kind: TwinNodeKind::PathAnimation,
            visible: true,
            selectable: false,
            payload: Some(TwinNodePayload::PathAnimation {
                target_node_id: "node-hatchback-1".to_owned(),
                waypoints: path_waypoints,
                trail_kind: TwinPathTrailKind::Pipe,
                trail_size: 0.4,
                passed_texture_url: Some("resources/Rectangle 1267 (2).p_1.di".to_owned()),
                unpassed_texture_url: Some("resources/Rectangle 1268.p_1.di".to_owned()),
                playing: true,
                loop_anim: true,
                speed: 4.0,
                start_frame: 0.0,
                end_frame: 6395.0,
                ext: Box::new(TwinPathAnimationExt {
                    show_trail: true,
                    hide_passed: false,
                    hide_unpassed: false,
                    passed_uv_scale: 1.0,
                    unpassed_uv_scale: 1.0,
                    trail_alpha: 1.0,
                    transparency_mode: 0,
                    alpha_mode_name: "combine".to_owned(),
                    curve_smooth: 1.0,
                    offset: [0.0, 0.0, 0.0],
                    up_down_angle: 0.0,
                    use_node_rotation: false,
                    closed: true,
                    ..TwinPathAnimationExt::default()
                }),
            }),
            extra_props: path_props,
            ..TwinSceneNode::default()
        },
        TwinSceneNode {
            id: "node-hatchback-inline".to_owned(),
            name: "内联节点".to_owned(),
            parent_id: Some("node-hatchback-1".to_owned()),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            selectable: false,
            children: vec![
                "node-hatchback-body".to_owned(),
                "node-hatchback-inline-light-r".to_owned(),
                "node-hatchback-inline-light-l".to_owned(),
                "node-hatchback-lamps".to_owned(),
                "node-hatchback-underbody".to_owned(),
            ],
            extra_props: inline_root_props,
            ..TwinSceneNode::default()
        },
        make_inline_group(
            "node-hatchback-body",
            "车身",
            "node-hatchback-inline",
            vec![
                "node-hatchback-prim-0",
                "node-hatchback-prim-1",
                "node-hatchback-prim-2",
                "node-hatchback-prim-3",
                "node-hatchback-prim-4",
                "node-hatchback-prim-5",
                "node-hatchback-prim-6",
                "node-hatchback-wheel-front",
                "node-hatchback-wheel-rear",
            ],
        ),
        make_inline_leaf(
            "node-hatchback-prim-0",
            "车身_primitive0",
            "node-hatchback-body",
            Some("mat-car-paint"),
        ),
        make_inline_leaf(
            "node-hatchback-prim-1",
            "车身_primitive1",
            "node-hatchback-body",
            Some("mat-car-black"),
        ),
        make_inline_leaf(
            "node-hatchback-prim-2",
            "车身_primitive2",
            "node-hatchback-body",
            Some("mat-car-metal"),
        ),
        make_inline_leaf(
            "node-hatchback-prim-3",
            "车身_primitive3",
            "node-hatchback-body",
            Some("mat-car-plate"),
        ),
        make_inline_leaf(
            "node-hatchback-prim-4",
            "车身_primitive4",
            "node-hatchback-body",
            Some("mat-car-glass"),
        ),
        make_inline_leaf(
            "node-hatchback-prim-5",
            "车身_primitive5",
            "node-hatchback-body",
            Some("mat-car-grille"),
        ),
        make_inline_leaf(
            "node-hatchback-prim-6",
            "车身_primitive6",
            "node-hatchback-body",
            Some("mat-car-caliper"),
        ),
        make_inline_leaf(
            "node-hatchback-wheel-front",
            "前轮_TextureMerged_2",
            "node-hatchback-body",
            Some("mat-car-wheel-front"),
        ),
        make_inline_leaf(
            "node-hatchback-wheel-rear",
            "后轮_TextureMerged_2",
            "node-hatchback-body",
            Some("mat-car-wheel-rear"),
        ),
        make_inline_group(
            "node-hatchback-inline-light-r",
            "右大灯",
            "node-hatchback-inline",
            vec!["node-hatchback-inline-light-r-leaf"],
        ),
        make_inline_leaf(
            "node-hatchback-inline-light-r-leaf",
            "右大灯",
            "node-hatchback-inline-light-r",
            None,
        ),
        make_inline_group(
            "node-hatchback-inline-light-l",
            "左大灯",
            "node-hatchback-inline",
            vec!["node-hatchback-inline-light-l-leaf"],
        ),
        make_inline_leaf(
            "node-hatchback-inline-light-l-leaf",
            "左大灯",
            "node-hatchback-inline-light-l",
            None,
        ),
        make_inline_leaf(
            "node-hatchback-lamps",
            "车灯",
            "node-hatchback-inline",
            Some("mat-car-lamps"),
        ),
        make_inline_leaf(
            "node-hatchback-underbody",
            "车身_TextureMerged_2",
            "node-hatchback-inline",
            Some("mat-car-underbody"),
        ),
        TwinSceneNode {
            id: "group-shapes".to_owned(),
            name: "形状".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            children: vec!["node-ground-default".to_owned()],
            extra_props: make_group_props("shapes"),
            ..TwinSceneNode::default()
        },
        TwinSceneNode {
            id: "node-ground-default".to_owned(),
            name: "平面".to_owned(),
            parent_id: Some("group-shapes".to_owned()),
            kind: TwinNodeKind::Primitive,
            selectable: false,
            cast_shadows: false,
            receive_shadows: true,
            collision: true,
            material_id: Some("mat-ground-default".to_owned()),
            payload: Some(TwinNodePayload::Primitive {
                shape: TwinPrimitiveShape::Plane,
                radius: 0.5,
                hemisphere_ratio: 1.0,
                width: 1000.0,
                height: 0.02,
                depth: 1000.0,
                subdivisions: 16,
                polygon_points: Vec::new(),
                use_independent_origin: false,
                follow_path_rotation: false,
                receive_decals: true,
                face_camera: TwinFaceCameraMode::None,
                skip_shallow_water: false,
                use_vertex_colors: false,
                alpha_index: 0,
                reflection_thickness: 10.0,
                vr_ground: false,
                heat_distortion: false,
                is_room: false,
                clipping_target_id: None,
            }),
            extra_props: ground_props,
            ..TwinSceneNode::default()
        },
        TwinSceneNode {
            id: "group-plotting".to_owned(),
            name: "标绘层".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            extra_props: make_group_props("plotting"),
            ..TwinSceneNode::default()
        },
    ];

    let ground_layer = LayerNode {
        id: "layer-ground-default".to_owned(),
        name: "平面".to_owned(),
        group_id: None,
        parent_id: None,
        category: WidgetCategory::ThreeD,
        preset_id: Some("3d-ground".to_owned()),
        center: [0.0, 0.0, 0.0],
        size: [1000.0, 0.02, 1000.0],
        color: [0.78, 0.76, 0.74],
        hidden: false,
        locked: false,
        style: WidgetStyle::default(),
        widget_config: WidgetConfig::default(),
        has_chart: false,
        twin_scene: None,
        node_ext: None,
    };
    let car_layer = LayerNode {
        id: "layer-hatchback-1".to_owned(),
        name: "俩厢车白1".to_owned(),
        group_id: None,
        parent_id: None,
        category: WidgetCategory::ThreeD,
        preset_id: Some("3d-modellib-vehicles-hatchback-white".to_owned()),
        center: [-7.607_268, 0.0, -36.688_046],
        size: [1.84, 1.44, 4.36],
        color: [0.95, 0.96, 0.98],
        hidden: false,
        locked: false,
        style: WidgetStyle::default(),
        widget_config: WidgetConfig::default(),
        has_chart: false,
        twin_scene: None,
        node_ext: None,
    };

    let twin_doc = TwinSceneDocument {
        schema_version: 2,
        scene_settings,
        sky,
        cameras: vec![TwinCameraDef {
            id: "cam-main".to_owned(),
            name: "鸟瞰相机".to_owned(),
            kind: TwinCameraKind::ArcRotate,
            pose: camera,
            fov: 45.0,
            near: 1.0,
            far: 5_000.0,
            view_size: 1.0,
            z_distance: [1.0, 5_000.0],
            limits: TwinCameraLimits {
                min_radius: 1.0,
                max_radius: 10_000_000.0,
                min_beta_deg: 1.0,
                max_beta_deg: 85.0,
                ..TwinCameraLimits::default()
            },
            ..TwinCameraDef::default()
        }],
        materials,
        nodes,
        cuboids: Vec::new(),
        interactions: Vec::new(),
        data_bindings: Vec::new(),
        extensions: Vec::new(),
        mercator_clamped: false,
    };

    let embedded = BoardLayerStack {
        id: "whaletwin-blank-ground-scene".to_owned(),
        name: "我的空白地面3D场景".to_owned(),
        view: SceneView::Scene,
        camera,
        settings: BoardSettings::default(),
        layers: vec![ground_layer, car_layer],
        twin_scene_doc: Some(twin_doc),
    };
    let mut viewport = make_2d_layer(
        "whaletwin-main",
        "我的空白地面3D场景",
        WidgetCategory::ThreeD,
        "3d-whaletwin",
        [0.0, 0.0, 1920.0, 1080.0],
        [0.0, 0.54, 1.0],
        WidgetConfig::default(),
    );
    viewport.twin_scene = Some(Box::new(embedded));

    // Exact ShanHaiBi `车辆信息弹窗` (`350×208` at `[745, 423]`, hidden on 2D artboard,
    // projected live above `俩厢车白1` via Plan B 3D-to-2D overlay).
    let (px, py) = (745.0_f32, 423.0_f32);
    let mut popup_close_props = BTreeMap::new();
    popup_close_props.insert(
        "close-btn-color".to_owned(),
        TwinPropValue::Str("#5B9ACCFF".to_owned()),
    );
    popup_close_props.insert("close-btn-size".to_owned(), TwinPropValue::Float(15.0));
    popup_close_props.insert("close-btn-offsetX".to_owned(), TwinPropValue::Float(12.0));
    popup_close_props.insert("close-btn-offsetY".to_owned(), TwinPropValue::Float(7.0));
    popup_close_props.insert("close-btn-visible".to_owned(), TwinPropValue::Bool(true));

    let mut popup_root = make_2d_layer(
        "popup-vehicle-info",
        "车辆信息弹窗",
        WidgetCategory::Suite,
        "kit-popup",
        [px, py, 350.0, 208.0],
        [0.08, 0.24, 0.42],
        WidgetConfig::default(),
    );
    popup_root.hidden = true;
    popup_root.style.panel_background = Some([0, 0, 0, 0]);
    popup_root.style.panel_background_media_key =
        Some("resources/图层 2.p_1699965077628.di".to_owned());
    popup_root.style.panel_background_fill_mode = BackgroundFillMode::Stretch;
    popup_root.node_ext = Some(Box::new(TwinNodeExt {
        extra_props: popup_close_props,
        ..TwinNodeExt::default()
    }));

    let mut popup_icon = make_2d_layer(
        "popup-vehicle-icon",
        "设备图标",
        WidgetCategory::Media,
        "media-image",
        [px + 23.0, py + 15.0, 33.0, 30.0],
        [0.77, 0.93, 1.0],
        WidgetConfig::default(),
    );
    popup_icon.parent_id = Some("popup-vehicle-info".to_owned());
    popup_icon.group_id = Some("popup-vehicle-info".to_owned());
    popup_icon.style.panel_background_media_key = Some("resources/设备.png".to_owned());
    popup_icon.style.panel_background_fill_mode = BackgroundFillMode::Stretch;

    let mut popup_title = make_2d_layer(
        "popup-vehicle-title",
        "车辆信息",
        WidgetCategory::Text,
        "text-single",
        [px + 62.0, py + 16.0, 120.0, 29.0],
        [197.0 / 255.0, 238.0 / 255.0, 1.0],
        WidgetConfig {
            content: Some("车辆信息".to_owned()),
            text_align: TextAlign::Left,
            ..WidgetConfig::default()
        },
    );
    popup_title.parent_id = Some("popup-vehicle-info".to_owned());
    popup_title.group_id = Some("popup-vehicle-info".to_owned());
    popup_title.style.font_size = 17.0;

    let mut popup_passengers = make_2d_layer(
        "popup-vehicle-passengers",
        "基础单行文本",
        WidgetCategory::Text,
        "text-single",
        [px + 45.0, py + 57.0, 260.0, 60.0],
        [169.0 / 255.0, 177.0 / 255.0, 201.0 / 255.0],
        WidgetConfig {
            content: Some("载客人数：6人".to_owned()),
            text_align: TextAlign::Left,
            ..WidgetConfig::default()
        },
    );
    popup_passengers.parent_id = Some("popup-vehicle-info".to_owned());
    popup_passengers.group_id = Some("popup-vehicle-info".to_owned());
    popup_passengers.style.font_size = 20.0;

    let mut popup_plate = make_2d_layer(
        "popup-vehicle-plate",
        "基础单行文本副本",
        WidgetCategory::Text,
        "text-single",
        [px + 45.0, py + 125.0, 260.0, 60.0],
        [169.0 / 255.0, 177.0 / 255.0, 201.0 / 255.0],
        WidgetConfig {
            content: Some("车牌号：浙A88888".to_owned()),
            text_align: TextAlign::Left,
            ..WidgetConfig::default()
        },
    );
    popup_plate.parent_id = Some("popup-vehicle-info".to_owned());
    popup_plate.group_id = Some("popup-vehicle-info".to_owned());
    popup_plate.style.font_size = 20.0;

    let doc = wrap_board_doc(
        "board-main",
        "子看板1",
        vec![
            viewport,
            popup_root,
            popup_icon,
            popup_title,
            popup_passengers,
            popup_plate,
        ],
    );
    let dtpj = scene::build_dtpj_from_board_docs(
        "我的空白地面3D场景",
        &[("board-main", "子看板1", &doc)],
        None,
        None,
    );
    ProjectTemplate {
        id: "blank-ground-3d-vehicle".to_owned(),
        category: TemplateCategoryKind::Twin,
        name: "空白地面3D场景".to_owned(),
        description: "1:1 复刻山海鲸「空白地面3D场景」：俩厢车白沿闭合路径循环行驶、自动注册 11 组 PBR 材质与三维跟随车辆信息弹窗。"
            .to_owned(),
        suggested_name: "我的空白地面3D场景".to_owned(),
        dtpj_snapshot: dtpj,
    }
}

fn template_industrial_park() -> ProjectTemplate {
    let camera = CameraPose {
        position: [11.0, 8.5, 13.0],
        target: [0.0, 0.7, 0.0],
    };
    let scene_layers = vec![
        make_3d_layer(
            "场地",
            "3d-ground",
            [0.0, -0.21, 0.0],
            [9.5, 0.42, 7.5],
            [0.12, 0.25, 0.37],
        ),
        make_3d_layer(
            "办公塔楼 A",
            "3d-building",
            [-2.8, 1.6, -1.1],
            [1.25, 3.2, 1.4],
            [0.2, 0.66, 0.91],
        ),
        make_3d_layer(
            "办公塔楼 B",
            "3d-building",
            [-0.6, 2.05, -1.6],
            [1.32, 4.1, 1.35],
            [0.3, 0.53, 0.97],
        ),
        make_3d_layer(
            "办公塔楼 C",
            "3d-building",
            [1.6, 1.25, -1.9],
            [1.38, 2.5, 1.48],
            [0.26, 0.81, 0.82],
        ),
        make_3d_layer(
            "研发中心",
            "3d-building",
            [2.65, 0.77, 0.15],
            [2.2, 1.54, 1.85],
            [0.37, 0.57, 0.92],
        ),
        make_3d_layer(
            "服务中心",
            "3d-building",
            [-2.15, 0.55, 1.8],
            [2.3, 1.1, 1.45],
            [0.22, 0.42, 0.73],
        ),
        make_3d_layer(
            "中心水景",
            "3d-ground",
            [0.65, 0.035, 1.65],
            [2.1, 0.07, 2.0],
            [0.13, 0.67, 0.79],
        ),
        make_3d_layer(
            "绿化带",
            "3d-ground",
            [3.3, 0.1, 2.15],
            [1.25, 0.2, 1.25],
            [0.22, 0.7, 0.66],
        ),
        make_3d_layer(
            "塔楼信号站",
            "3d-sensor-tower",
            [-0.6, 4.35, -1.6],
            [0.55, 0.5, 0.55],
            [0.62, 0.77, 1.0],
        ),
        make_3d_layer(
            "园区主干道",
            "3d-ground",
            [0.0, 0.016, 3.02],
            [8.5, 0.032, 0.52],
            [0.3, 0.37, 0.5],
        ),
    ];
    let title_overlay = make_2d_layer(
        "twin-header-title",
        "园区大屏标题",
        WidgetCategory::Text,
        "text-title",
        [520.0, 28.0, 880.0, 64.0],
        [0.25, 0.78, 0.98],
        WidgetConfig {
            title: Some("未来智慧园区数字孪生平台".to_owned()),
            ..WidgetConfig::default()
        },
    );
    let doc = wrap_whaletwin_viewport(
        "3d-whaletwin-park",
        "鲸孪生 · 园区沙盘",
        camera,
        scene_layers,
        vec![title_overlay],
    );
    let dtpj = scene::build_dtpj_from_board_docs(
        "未来园区沙盘",
        &[("board-main", "主看板", &doc)],
        None,
        None,
    );
    ProjectTemplate {
        id: "industrial-park".to_owned(),
        category: TemplateCategoryKind::Twin,
        name: "未来园区沙盘".to_owned(),
        description:
            "二维大屏内嵌鲸孪生园区沙盘组件，双击鲸孪生即可进入 3D 模型图层编辑楼宇与道路。"
                .to_owned(),
        suggested_name: "未来园区沙盘".to_owned(),
        dtpj_snapshot: dtpj,
    }
}

fn template_warehouse() -> ProjectTemplate {
    let camera = CameraPose {
        position: [11.0, 8.5, 12.0],
        target: [0.0, 0.35, 0.0],
    };
    let scene_layers = vec![
        make_3d_layer(
            "仓储地坪",
            "3d-ground",
            [0.0, -0.22, 0.0],
            [9.2, 0.44, 7.1],
            [0.22, 0.24, 0.31],
        ),
        make_3d_layer(
            "货架 A1",
            "3d-equipment",
            [-2.9, 0.65, -1.2],
            [0.67, 1.3, 2.95],
            [0.54, 0.42, 0.58],
        ),
        make_3d_layer(
            "货架 A2",
            "3d-equipment",
            [-1.65, 0.65, -1.2],
            [0.67, 1.3, 2.95],
            [0.54, 0.42, 0.58],
        ),
        make_3d_layer(
            "货架 A3",
            "3d-equipment",
            [-0.4, 0.65, -1.2],
            [0.67, 1.3, 2.95],
            [0.54, 0.42, 0.58],
        ),
        make_3d_layer(
            "货架 B1",
            "3d-equipment",
            [1.1, 0.65, -1.2],
            [0.67, 1.3, 2.95],
            [0.54, 0.42, 0.58],
        ),
        make_3d_layer(
            "货架 B2",
            "3d-equipment",
            [2.4, 0.65, -1.2],
            [0.67, 1.3, 2.95],
            [0.54, 0.42, 0.58],
        ),
        make_3d_layer(
            "装载平台",
            "3d-ground",
            [1.7, 0.19, 1.52],
            [3.28, 0.38, 1.28],
            [0.52, 0.34, 0.29],
        ),
        make_3d_layer(
            "调度车",
            "3d-equipment",
            [-2.15, 0.25, 2.04],
            [1.22, 0.5, 0.67],
            [0.99, 0.66, 0.26],
        ),
        make_3d_layer(
            "托盘货物",
            "3d-building",
            [1.15, 0.65, 1.48],
            [0.81, 0.55, 0.74],
            [0.94, 0.55, 0.22],
        ),
        make_3d_layer(
            "待检区",
            "3d-ground",
            [2.48, 0.05, 2.72],
            [2.9, 0.1, 0.7],
            [0.85, 0.52, 0.25],
        ),
        make_3d_layer(
            "标线",
            "3d-ground",
            [0.0, 0.02, 0.45],
            [7.95, 0.04, 0.07],
            [0.95, 0.72, 0.34],
        ),
    ];
    let doc = wrap_whaletwin_viewport(
        "3d-whaletwin-warehouse",
        "鲸孪生 · 仓储调度",
        camera,
        scene_layers,
        Vec::new(),
    );
    let dtpj = scene::build_dtpj_from_board_docs(
        "仓储调度模型",
        &[("board-main", "主看板", &doc)],
        None,
        None,
    );
    ProjectTemplate {
        id: "warehouse".to_owned(),
        category: TemplateCategoryKind::Twin,
        name: "仓储调度模型".to_owned(),
        description: "二维大屏内嵌鲸孪生仓储组件，双击鲸孪生即可进入 3D 模型图层编辑货架与调度车。"
            .to_owned(),
        suggested_name: "仓储调度模型".to_owned(),
        dtpj_snapshot: dtpj,
    }
}

struct TwinPresetSpec<'a> {
    id: &'a str,
    category: TemplateCategoryKind,
    preset_id: &'a str,
    name: &'a str,
    description: &'a str,
    camera: CameraPose,
    layers: Vec<LayerNode>,
    customize_v2: fn(&mut TwinSceneDocument),
}

fn make_twin_preset_template(spec: TwinPresetSpec<'_>) -> ProjectTemplate {
    let mut doc = wrap_whaletwin_viewport(
        spec.preset_id,
        spec.name,
        spec.camera,
        spec.layers,
        Vec::new(),
    );
    if let Some(twin_layer) = doc
        .active_board
        .layers
        .iter_mut()
        .find(|l| l.category == WidgetCategory::ThreeD)
        && let Some(board) = twin_layer.twin_scene.as_deref_mut()
        && let Some(v2) = board.twin_scene_doc.as_mut()
    {
        (spec.customize_v2)(v2);
        let mut gis_children = Vec::new();
        let mut extra_shapes = Vec::new();
        let mut extra_plotting = Vec::new();
        for node in &mut v2.nodes {
            if node.kind == TwinNodeKind::TransformGroup || node.parent_id.is_some() {
                continue;
            }
            let target_group = match node.kind {
                TwinNodeKind::GisImagery
                | TwinNodeKind::GisTerrain
                | TwinNodeKind::GisVector
                | TwinNodeKind::Tiles3d => {
                    gis_children.push(node.id.clone());
                    "group-gis"
                }
                TwinNodeKind::Water | TwinNodeKind::Terrain | TwinNodeKind::Primitive => {
                    extra_shapes.push(node.id.clone());
                    "group-shapes"
                }
                _ => {
                    extra_plotting.push(node.id.clone());
                    "group-plotting"
                }
            };
            node.parent_id = Some(target_group.to_owned());
        }
        if !gis_children.is_empty() {
            v2.nodes.insert(
                1,
                TwinSceneNode {
                    id: "group-gis".to_owned(),
                    name: "GIS层".to_owned(),
                    kind: TwinNodeKind::TransformGroup,
                    children: gis_children,
                    extra_props: make_builtin_group_props("gis"),
                    ..TwinSceneNode::default()
                },
            );
        }
        if !extra_shapes.is_empty()
            && let Some(g) = v2.nodes.iter_mut().find(|n| n.id == "group-shapes")
        {
            g.children.extend(extra_shapes);
        }
        if !extra_plotting.is_empty()
            && let Some(g) = v2.nodes.iter_mut().find(|n| n.id == "group-plotting")
        {
            g.children.extend(extra_plotting);
        }
    }
    let dtpj =
        scene::build_dtpj_from_board_docs(spec.name, &[("board-main", "主看板", &doc)], None, None);
    ProjectTemplate {
        id: spec.id.to_owned(),
        category: spec.category,
        name: spec.name.to_owned(),
        description: spec.description.to_owned(),
        suggested_name: spec.name.to_owned(),
        dtpj_snapshot: dtpj,
    }
}

fn official_3d_templates() -> Vec<ProjectTemplate> {
    vec![
        make_twin_preset_template(TwinPresetSpec {
            id: "gis-base-3d",
            category: TemplateCategoryKind::GisMap,
            preset_id: "3d-whaletwin-gis",
            name: "3D GIS底座",
            description: "预置 ENU 站心坐标与 ArcGIS 卫星影像/Cesium 全球地形底座节点，适用于区域数字孪生底图搭建。",
            camera: CameraPose {
                position: [0.0, 95.0, 340.0],
                target: [0.0, 0.0, -260.0],
            },
            layers: vec![],
            customize_v2: |v2| {
                v2.scene_settings.axis_helper = false;
                v2.scene_settings.grid.enabled = false;
                v2.scene_settings.day_night.hour = 15.37;
                v2.scene_settings.world_origin.lon = 120.0;
                v2.scene_settings.world_origin.lat = 30.28;
                v2.scene_settings.world_origin.alt = 5.1;
                v2.sky.sun.azimuth_deg = 28.0;
                v2.sky.clouds.enabled = true;
                v2.sky.clouds.coverage = 0.51;
                v2.nodes.push(TwinSceneNode {
                    id: "gis-imagery-arcgis".to_owned(),
                    name: "ArcGIS影像".to_owned(),
                    kind: TwinNodeKind::GisImagery,
                    scale: [12.0, 1.0, 12.0],
                    payload: Some(TwinNodePayload::GisImagery {
                        provider: TwinGisImageryProvider::ArcGis,
                        preset_id: None,
                        url_template: Some(
                            "/kits/whaletwin/assets/gis-base-arcgis-120-30.webp".to_owned(),
                        ),
                        wmts_layer: None,
                        wmts_style: None,
                        wmts_tile_matrix_set: None,
                        asset_id: None,
                        projection: TwinGisProjection::WebMercator,
                        max_lod: 18,
                        level0_tiles_x: 1,
                        level0_tiles_y: 1,
                        west_deg: -180.0,
                        south_deg: -85.0,
                        east_deg: 180.0,
                        north_deg: 85.0,
                        opacity: 1.0,
                        brightness: 1.04,
                        contrast: 1.06,
                        hue: 0.0,
                        saturation: 1.05,
                        is_test_imagery: false,
                    }),
                    ..TwinSceneNode::default()
                });
            },
        }),
        make_twin_preset_template(TwinPresetSpec {
            id: "realistic-map-3d",
            category: TemplateCategoryKind::GisMap,
            preset_id: "3d-whaletwin-realistic-map",
            name: "写实风3D地图",
            description: "安徽省写实卫星地形 3D 地图、暗色中国卫星地形圆盘底图与动态刻度圆环，适用于省域数字孪生态势展示。",
            camera: CameraPose {
                position: [6.82, 11.08, -12.54],
                target: [0.01, 0.25, -0.75],
            },
            layers: vec![
                make_3d_layer(
                    "写实风通用地面",
                    "3d-ground",
                    [0.0, 0.192, 0.0],
                    [46.0, 0.01, 46.0],
                    [0.09, 0.11, 0.11],
                ),
                make_3d_layer(
                    "写实风刻度圆环",
                    "3d-ground",
                    [0.0, 0.196, 0.0],
                    [12.3, 0.01, 12.3],
                    [0.95, 0.92, 0.82],
                ),
                make_3d_layer(
                    "安徽省",
                    "3d-building",
                    [0.0, 0.22, 0.0],
                    [4.8, 0.45, 4.8],
                    [0.34, 0.56, 0.32],
                ),
            ],
            customize_v2: |v2| {
                v2.scene_settings.axis_helper = false;
                v2.scene_settings.grid.enabled = false;
                v2.scene_settings.day_night.hour = 14.09;
                v2.scene_settings.world_origin.lon = 117.261;
                v2.scene_settings.world_origin.lat = 32.0632;
                v2.scene_settings.world_origin.alt = 0.0;
                v2.scene_settings.background = Some("#374438".to_owned());
                v2.scene_settings.post_process.contrast = 1.0;
                v2.scene_settings.post_process.saturation = -12.0;
                v2.scene_settings.post_process.brightness = 0.0;
                v2.scene_settings.post_process.exposure.value = 0.44;
                v2.sky.sky_color = Some("#374438".to_owned());
                v2.sky.sun.intensity = 1.66;
                v2.sky.sun.azimuth_deg = 37.0;
                v2.sky.ambient.intensity = 0.16;
                v2.sky.ambient.top_color = "#f7fffc".to_owned();
                v2.sky.ambient.bottom_color = "#144a4c".to_owned();
            },
        }),
        make_twin_preset_template(TwinPresetSpec {
            id: "tech-map-3d",
            category: TemplateCategoryKind::GisMap,
            preset_id: "3d-whaletwin-tech-map",
            name: "科技风3D地图",
            description: "浙江省科技风全息发光 3D 地图配合发光圆环底座与坐标标记，适用于智慧政务与态势感知。",
            camera: CameraPose {
                position: [-2.454, 20.883, 12.736],
                target: [-1.091, 0.0, 1.588],
            },
            layers: vec![
                make_3d_layer(
                    "科技风地面网格",
                    "3d-ground",
                    [0.116, 0.0, 0.116],
                    [41.69, 0.01, 41.69],
                    [0.08, 0.10, 0.15],
                ),
                make_3d_layer(
                    "科技风全息圆环",
                    "3d-ground",
                    [-0.389, 0.0015, 0.716],
                    [14.59, 0.01, 14.59],
                    [0.24, 0.38, 0.62],
                ),
                make_3d_layer(
                    "浙江省_科技风",
                    "3d-building",
                    [0.0, 0.07, 0.0],
                    [11.5, 0.12, 11.1],
                    [0.18, 0.45, 0.88],
                ),
            ],
            customize_v2: |v2| {
                v2.scene_settings.axis_helper = false;
                v2.scene_settings.grid.enabled = false;
                v2.scene_settings.day_night.hour = 13.51;
                v2.scene_settings.world_origin.lon = 120.484;
                v2.scene_settings.world_origin.lat = 29.1336;
                v2.scene_settings.world_origin.alt = 0.0;
                v2.scene_settings.background = Some("#23283d".to_owned());
                v2.scene_settings.post_process.contrast = 1.0;
                v2.scene_settings.post_process.saturation = 0.0;
                v2.scene_settings.post_process.brightness = 0.0;
                v2.scene_settings.post_process.exposure.value = 1.0;
                v2.scene_settings.post_process.bloom.enabled = true;
                v2.scene_settings.post_process.bloom.weight = 0.48;
                v2.sky.sky_color = Some("#23283d".to_owned());
                v2.sky.sun.intensity = 2.05;
                v2.sky.sun.azimuth_deg = -90.0;
                v2.sky.ambient.intensity = 0.16;
                v2.sky.ambient.top_color = "#d6e0ff".to_owned();
                v2.sky.ambient.bottom_color = "#0c1c54".to_owned();
            },
        }),
        make_twin_preset_template(TwinPresetSpec {
            id: "building-base-a",
            category: TemplateCategoryKind::Twin,
            preset_id: "3d-whaletwin-building-a",
            name: "建筑底座场景A（性能优先）",
            description: "现代园区建筑群、鸟瞰植被与电子围栏底座鲸孪生 3D 场景（性能优先）。",
            camera: CameraPose {
                position: [-235.0, 195.0, 255.0],
                target: [26.0, 6.0, -8.0],
            },
            layers: vec![
                make_3d_layer(
                    "模板",
                    "3d-ground",
                    [0.0, -0.15, 0.0],
                    [360.0, 2.0, 296.0],
                    [0.25, 0.36, 0.16],
                ),
                make_3d_layer(
                    "医药厂房",
                    "3d-building",
                    [27.66, 5.0, -10.6],
                    [33.6, 10.0, 28.0],
                    [0.9, 0.88, 0.84],
                ),
                make_3d_layer(
                    "宿舍楼",
                    "3d-building",
                    [164.83, 10.0, 7.88],
                    [32.0, 20.0, 14.0],
                    [0.86, 0.81, 0.73],
                ),
            ],
            customize_v2: |v2| {
                v2.scene_settings.axis_helper = false;
                v2.scene_settings.grid.enabled = false;
                v2.scene_settings.day_night.hour = 15.41;
                v2.sky.sun.azimuth_deg = 90.0;
                v2.sky.sun.shadows_enabled = true;
            },
        }),
        make_twin_preset_template(TwinPresetSpec {
            id: "building-base-b",
            category: TemplateCategoryKind::Twin,
            preset_id: "3d-whaletwin-building-b",
            name: "建筑底座场景B(视觉优先)",
            description: "现代岛式城市综合体、双子高塔与高品质体积云黄昏光影鲸孪生 3D 场景（视觉优先）。",
            camera: CameraPose {
                position: [-265.0, 225.0, 285.0],
                target: [-22.0, 10.0, -16.0],
            },
            layers: vec![
                make_3d_layer(
                    "建筑底座B",
                    "3d-ground",
                    [0.0, -0.15, 0.0],
                    [476.0, 2.0, 420.0],
                    [0.36, 0.46, 0.32],
                ),
                make_3d_layer(
                    "办公楼C",
                    "3d-building",
                    [-30.94, 34.0, 118.94],
                    [30.0, 68.0, 24.0],
                    [0.76, 0.82, 0.88],
                ),
                make_3d_layer(
                    "办公楼C-2",
                    "3d-building",
                    [30.97, 34.0, 122.88],
                    [30.0, 68.0, 24.0],
                    [0.76, 0.82, 0.88],
                ),
            ],
            customize_v2: |v2| {
                v2.scene_settings.axis_helper = false;
                v2.scene_settings.grid.enabled = false;
                v2.scene_settings.day_night.hour = 16.5;
                v2.sky.sun.azimuth_deg = -24.0;
                v2.sky.clouds.enabled = true;
            },
        }),
        make_twin_preset_template(TwinPresetSpec {
            id: "product-showcase-3d",
            category: TemplateCategoryKind::Twin,
            preset_id: "3d-whaletwin-product",
            name: "产品展示3D场景",
            description: "展台聚光与自动旋转镜头配置，适用于设备/工业产品细节 360° 展示。",
            camera: CameraPose {
                position: [6.5, 4.2, 7.5],
                target: [0.0, 0.8, 0.0],
            },
            layers: vec![
                make_3d_layer(
                    "展示圆台",
                    "3d-ground",
                    [0.0, -0.12, 0.0],
                    [4.2, 0.24, 4.2],
                    [0.16, 0.19, 0.24],
                ),
                make_3d_layer(
                    "核心展品",
                    "3d-equipment",
                    [0.0, 0.95, 0.0],
                    [1.6, 1.9, 1.6],
                    [0.86, 0.68, 0.28],
                ),
            ],
            customize_v2: |v2| {
                if let Some(cam) = v2.cameras.first_mut() {
                    cam.auto_rotate = TwinAutoRotateSettings {
                        enabled: true,
                        speed: 0.4,
                    };
                }
            },
        }),
        make_twin_preset_template(TwinPresetSpec {
            id: "pipeline-3d",
            category: TemplateCategoryKind::Physics,
            preset_id: "3d-whaletwin-pipeline",
            name: "管道3D场景",
            description: "工业管廊与流动管网节点预设，适用于水务、能源与地下管网监控。",
            camera: CameraPose {
                position: [11.0, 7.2, 11.5],
                target: [0.0, 0.6, 0.0],
            },
            layers: vec![
                make_3d_layer(
                    "管廊地坪",
                    "3d-ground",
                    [0.0, -0.15, 0.0],
                    [9.6, 0.3, 6.8],
                    [0.18, 0.22, 0.27],
                ),
                make_3d_layer(
                    "主泵站",
                    "3d-equipment",
                    [-2.4, 0.8, 0.0],
                    [1.5, 1.6, 1.5],
                    [0.24, 0.68, 0.88],
                ),
                make_3d_layer(
                    "储罐单元",
                    "3d-equipment",
                    [2.4, 1.0, -0.6],
                    [1.4, 2.0, 1.4],
                    [0.52, 0.64, 0.72],
                ),
            ],
            customize_v2: |v2| {
                v2.nodes.push(TwinSceneNode {
                    id: "main-pipeline".to_owned(),
                    name: "主管网".to_owned(),
                    kind: TwinNodeKind::Pipeline,
                    payload: Some(TwinNodePayload::Pipeline {
                        points: vec![[-2.4, 0.6, 0.0], [0.0, 0.6, 0.0], [2.4, 0.6, -0.6]],
                        radius: 0.25,
                        offset: [0.0, 0.0, 0.0],
                        lod_distance: 250.0,
                        connect_segments: true,
                        base_texture_url: None,
                        alpha_texture_url: None,
                        emissive_texture_url: None,
                        rough_metal_texture_url: None,
                        uv_speed: 1.5,
                        disable_lighting: false,
                        unlit: false,
                        emissive_intensity: 1.0,
                        emissive_at_night: false,
                        metallic: 0.0,
                        albedo_color: None,
                        emissive_color: None,
                    }),
                    ..TwinSceneNode::default()
                });
            },
        }),
        make_twin_preset_template(TwinPresetSpec {
            id: "tech-city-3d",
            category: TemplateCategoryKind::Twin,
            preset_id: "3d-whaletwin-city",
            name: "科技风3D城市",
            description: "科幻暗调天际线与中心地标建筑群，适用于城市大脑与宏观治理看板。",
            camera: CameraPose {
                position: [12.5, 9.2, 13.5],
                target: [0.0, 1.1, 0.0],
            },
            layers: vec![
                make_3d_layer(
                    "城市基底",
                    "3d-ground",
                    [0.0, -0.15, 0.0],
                    [10.0, 0.3, 8.2],
                    [0.08, 0.12, 0.2],
                ),
                make_3d_layer(
                    "地标主塔",
                    "3d-building",
                    [0.0, 2.5, 0.0],
                    [1.3, 5.0, 1.3],
                    [0.16, 0.78, 0.98],
                ),
                make_3d_layer(
                    "金融塔 A",
                    "3d-building",
                    [-2.4, 1.8, -1.0],
                    [1.2, 3.6, 1.2],
                    [0.14, 0.56, 0.88],
                ),
                make_3d_layer(
                    "金融塔 B",
                    "3d-building",
                    [2.4, 1.6, 1.1],
                    [1.2, 3.2, 1.2],
                    [0.14, 0.56, 0.88],
                ),
            ],
            customize_v2: |v2| {
                v2.scene_settings.post_process.glow.enabled = true;
                v2.scene_settings.post_process.bloom.enabled = true;
            },
        }),
        make_twin_preset_template(TwinPresetSpec {
            id: "cesium-dev-3d",
            category: TemplateCategoryKind::GisMap,
            preset_id: "3d-whaletwin-cesium",
            name: "Cesium集成开发",
            description: "开启 Cesium 相机同步与自适应站心原点，适用于大尺度地球与倾斜摄影融合。",
            camera: CameraPose {
                position: [13.0, 10.0, 14.0],
                target: [0.0, 0.4, 0.0],
            },
            layers: vec![
                make_3d_layer(
                    "地球局部曲面",
                    "3d-ground",
                    [0.0, -0.15, 0.0],
                    [10.2, 0.3, 8.2],
                    [0.11, 0.24, 0.39],
                ),
                make_3d_layer(
                    "3D Tiles 区块",
                    "3d-building",
                    [0.0, 1.0, 0.0],
                    [2.2, 2.0, 2.2],
                    [0.32, 0.72, 0.92],
                ),
            ],
            customize_v2: |v2| {
                v2.scene_settings.use_cesium_camera = true;
                v2.scene_settings.world_origin.adaptive = true;
                v2.nodes.push(TwinSceneNode {
                    id: "cesium-terrain".to_owned(),
                    name: "Cesium 地形".to_owned(),
                    kind: TwinNodeKind::GisTerrain,
                    payload: Some(TwinNodePayload::GisTerrain {
                        provider: TwinGisTerrainProvider::CesiumTerrain,
                        preset_id: Some("world".to_owned()),
                        url: None,
                        asset_id: None,
                        flatten_zones: Vec::new(),
                    }),
                    ..TwinSceneNode::default()
                });
            },
        }),
        make_twin_preset_template(TwinPresetSpec {
            id: "oblique-photo-3d",
            category: TemplateCategoryKind::GisMap,
            preset_id: "3d-whaletwin-oblique",
            name: "倾斜摄影3D场景",
            description: "预置 3D Tiles 倾斜摄影容器与单体化示例区块，适用于实景三维展示。",
            camera: CameraPose {
                position: [11.8, 8.6, 12.2],
                target: [0.0, 0.8, 0.0],
            },
            layers: vec![
                make_3d_layer(
                    "测绘地面",
                    "3d-ground",
                    [0.0, -0.15, 0.0],
                    [9.5, 0.3, 7.6],
                    [0.24, 0.27, 0.25],
                ),
                make_3d_layer(
                    "倾斜摄影建筑群",
                    "3d-building",
                    [-1.1, 1.1, 0.2],
                    [2.2, 2.2, 1.8],
                    [0.64, 0.62, 0.58],
                ),
            ],
            customize_v2: |v2| {
                v2.nodes.push(TwinSceneNode {
                    id: "oblique-tileset".to_owned(),
                    name: "倾斜摄影模型".to_owned(),
                    kind: TwinNodeKind::Tiles3d,
                    payload: Some(TwinNodePayload::Tiles3d {
                        tileset_url: "/kits/assets/tileset.json".to_owned(),
                        lon_offset: 0.0,
                        lat_offset: 0.0,
                        height_offset: 0.0,
                        opacity: 1.0,
                        exposure: 1.0,
                        independent_lighting: false,
                        env_intensity: 1.0,
                        sun_intensity: 1.0,
                        brightness: 1.0,
                        contrast: 1.0,
                        hue: 0.0,
                        value: 1.0,
                        saturation: 1.0,
                        skip_levels: true,
                        prefer_leaf_tiles: false,
                        preload_hidden: false,
                        image_roughness: 0.8,
                        cache_mb: 256,
                        color_rules: Vec::new(),
                        monomers: Vec::new(),
                    }),
                    ..TwinSceneNode::default()
                });
            },
        }),
        make_twin_preset_template(TwinPresetSpec {
            id: "reservoir-oblique-3d",
            category: TemplateCategoryKind::GisMap,
            preset_id: "3d-whaletwin-reservoir",
            name: "水库河道倾斜摄影",
            description: "结合河谷坝体、动态水体与倾斜摄影节点，适用于水利数字孪生流域调度。",
            camera: CameraPose {
                position: [12.4, 8.8, 12.8],
                target: [0.0, 0.4, 0.0],
            },
            layers: vec![
                make_3d_layer(
                    "河道岸坡",
                    "3d-ground",
                    [0.0, -0.15, 0.0],
                    [10.0, 0.3, 8.0],
                    [0.24, 0.3, 0.25],
                ),
                make_3d_layer(
                    "拦河大坝",
                    "3d-building",
                    [0.0, 0.9, -1.2],
                    [6.8, 1.8, 1.0],
                    [0.54, 0.58, 0.62],
                ),
                make_3d_layer(
                    "库区水体",
                    "3d-water",
                    [0.0, 0.25, 1.4],
                    [7.2, 0.16, 4.0],
                    [0.12, 0.62, 0.82],
                ),
            ],
            customize_v2: |v2| {
                v2.nodes.push(TwinSceneNode {
                    id: "reservoir-water".to_owned(),
                    name: "库区水面".to_owned(),
                    kind: TwinNodeKind::Water,
                    payload: Some(TwinNodePayload::Water {
                        water_kind: TwinWaterKind::Lake,
                        wave_kind: TwinWaterWaveKind::Gerstner,
                        size_x: 120.0,
                        size_z: 80.0,
                        subdivisions: 32,
                        use_curve: false,
                        points: Vec::new(),
                        width_ratio: 1.0,
                        smoothness: 0.8,
                        closed: true,
                        ssr_thickness: 0.5,
                    }),
                    ..TwinSceneNode::default()
                });
            },
        }),
        make_twin_preset_template(TwinPresetSpec {
            id: "undersea-3d",
            category: TemplateCategoryKind::Twin,
            preset_id: "3d-whaletwin-undersea",
            name: "海底3D场景",
            description: "深海雾效与海床地形光影配置，适用于海洋牧场、海底管缆与水下探测。",
            camera: CameraPose {
                position: [11.0, 6.2, 12.0],
                target: [0.0, 0.3, 0.0],
            },
            layers: vec![
                make_3d_layer(
                    "海床地形",
                    "3d-ground",
                    [0.0, -0.2, 0.0],
                    [10.0, 0.4, 8.0],
                    [0.05, 0.22, 0.34],
                ),
                make_3d_layer(
                    "海底观测舱",
                    "3d-equipment",
                    [0.0, 0.7, 0.0],
                    [1.6, 1.4, 1.6],
                    [0.24, 0.76, 0.92],
                ),
            ],
            customize_v2: |v2| {
                v2.scene_settings.background = Some("#062840".to_owned());
                v2.sky.sky_color = Some("#062840".to_owned());
                v2.sky.fog.enabled = true;
                v2.sky.fog.color = "#083a5c".to_owned();
                v2.sky.fog.density = 0.06;
            },
        }),
        make_twin_preset_template(TwinPresetSpec {
            id: "point-cloud-3d",
            category: TemplateCategoryKind::Twin,
            preset_id: "3d-whaletwin-pointcloud",
            name: "点云3D场景",
            description: "暗色测量背景与高对比度点云标定框，适用于激光雷达点云扫描可视化。",
            camera: CameraPose {
                position: [11.0, 8.0, 11.5],
                target: [0.0, 0.8, 0.0],
            },
            layers: vec![
                make_3d_layer(
                    "点云基准网格",
                    "3d-ground",
                    [0.0, -0.1, 0.0],
                    [9.6, 0.2, 7.6],
                    [0.07, 0.1, 0.16],
                ),
                make_3d_layer(
                    "点云采样结构",
                    "3d-building",
                    [0.0, 1.1, 0.0],
                    [2.2, 2.2, 2.2],
                    [0.22, 0.9, 0.82],
                ),
            ],
            customize_v2: |v2| {
                v2.scene_settings.background = Some("#0a0f18".to_owned());
                v2.sky.sky_color = Some("#0a0f18".to_owned());
            },
        }),
        make_twin_preset_template(TwinPresetSpec {
            id: "physics-fluid-sim",
            category: TemplateCategoryKind::Physics,
            preset_id: "3d-whaletwin-physics",
            name: "物理力学与流体仿真",
            description: "预置工业流体管网与动态水体物理仿真底座，适用于能耗、流体压力与热力场仿真演示。",
            camera: CameraPose {
                position: [12.0, 8.2, 13.0],
                target: [0.0, 0.5, 0.0],
            },
            layers: vec![
                make_3d_layer(
                    "实验台基座",
                    "3d-ground",
                    [0.0, -0.15, 0.0],
                    [10.0, 0.3, 8.0],
                    [0.14, 0.18, 0.24],
                ),
                make_3d_layer(
                    "循环流体池",
                    "3d-water",
                    [0.0, 0.18, 0.8],
                    [6.4, 0.16, 3.8],
                    [0.12, 0.58, 0.86],
                ),
                make_3d_layer(
                    "动力机组",
                    "3d-equipment",
                    [-2.2, 0.9, -1.6],
                    [1.6, 1.8, 1.4],
                    [0.26, 0.72, 0.92],
                ),
            ],
            customize_v2: |v2| {
                v2.nodes.push(TwinSceneNode {
                    id: "physics-water-basin".to_owned(),
                    name: "流体仿真水面".to_owned(),
                    kind: TwinNodeKind::Water,
                    payload: Some(TwinNodePayload::Water {
                        water_kind: TwinWaterKind::Lake,
                        wave_kind: TwinWaterWaveKind::Gerstner,
                        size_x: 64.0,
                        size_z: 42.0,
                        subdivisions: 32,
                        use_curve: false,
                        points: Vec::new(),
                        width_ratio: 1.0,
                        smoothness: 0.85,
                        closed: true,
                        ssr_thickness: 0.45,
                    }),
                    ..TwinSceneNode::default()
                });
            },
        }),
    ]
}

fn template_bi_report_overview() -> ProjectTemplate {
    let layers = vec![
        make_2d_layer(
            "bi-header-title",
            "BI报表主标题",
            WidgetCategory::Text,
            "text-title",
            [40.0, 24.0, 960.0, 64.0],
            [0.22, 0.74, 0.97],
            WidgetConfig {
                title: Some("企业经营多维BI分析报表".to_owned()),
                subtitle: Some("BUSINESS INTELLIGENCE REPORT".to_owned()),
                ..WidgetConfig::default()
            },
        ),
        make_2d_layer(
            "bi-kpi-revenue",
            "年度累计营收",
            WidgetCategory::Text,
            "text-kpi",
            [40.0, 112.0, 440.0, 148.0],
            [0.22, 0.74, 0.97],
            WidgetConfig {
                title: Some("年度累计营收".to_owned()),
                value: Some("8,642.5".to_owned()),
                unit: Some("万元".to_owned()),
                trend: Some("+14.2%".to_owned()),
                ..WidgetConfig::default()
            },
        ),
        make_2d_layer(
            "bi-kpi-margin",
            "综合毛利率",
            WidgetCategory::Text,
            "text-kpi",
            [504.0, 112.0, 440.0, 148.0],
            [0.16, 0.85, 0.62],
            WidgetConfig {
                title: Some("综合毛利率".to_owned()),
                value: Some("38.6".to_owned()),
                unit: Some("%".to_owned()),
                trend: Some("+1.8%".to_owned()),
                ..WidgetConfig::default()
            },
        ),
        make_2d_layer(
            "bi-chart-bar",
            "区域营收对比",
            WidgetCategory::Chart,
            "chart-bar",
            [40.0, 284.0, 904.0, 360.0],
            [0.22, 0.74, 0.97],
            WidgetConfig {
                title: Some("分区域营收对比分析".to_owned()),
                ..WidgetConfig::default()
            },
        ),
        make_2d_layer(
            "bi-chart-line",
            "季度利润趋势",
            WidgetCategory::Chart,
            "chart-line-smooth",
            [40.0, 668.0, 904.0, 372.0],
            [0.34, 0.82, 0.96],
            WidgetConfig {
                title: Some("季度利润率趋势".to_owned()),
                ..WidgetConfig::default()
            },
        ),
        make_2d_layer(
            "bi-detail-table",
            "业务明细报表",
            WidgetCategory::Suite,
            "suite-alarm-list",
            [968.0, 112.0, 912.0, 928.0],
            [0.22, 0.74, 0.97],
            WidgetConfig {
                title: Some("部门经营指标明细表".to_owned()),
                text_columns: vec![
                    "事业部".to_owned(),
                    "营收(万)".to_owned(),
                    "同比".to_owned(),
                ],
                text_rows: vec![
                    vec![
                        "智慧园区".to_owned(),
                        "3,240".to_owned(),
                        "+18.4%".to_owned(),
                    ],
                    vec![
                        "工业孪生".to_owned(),
                        "2,980".to_owned(),
                        "+12.1%".to_owned(),
                    ],
                    vec![
                        "能源水利".to_owned(),
                        "2,422".to_owned(),
                        "+9.6%".to_owned(),
                    ],
                ],
                ..WidgetConfig::default()
            },
        ),
    ];
    let doc = wrap_board_doc("board-bi-report", "BI经营分析报表", layers);
    let dtpj = scene::build_dtpj_from_board_docs(
        "企业经营BI分析报表",
        &[("board-bi-report", "BI经营分析报表", &doc)],
        None,
        None,
    );
    ProjectTemplate {
        id: "bi-report-overview".to_owned(),
        category: TemplateCategoryKind::BiReport,
        name: "企业经营BI分析报表".to_owned(),
        description:
            "面向经营复盘的 BI 多维报表看板模板，预置 KPI 指标卡、对比柱图、趋势折线与明细表格。"
                .to_owned(),
        suggested_name: "新建BI报表看板".to_owned(),
        dtpj_snapshot: dtpj,
    }
}

fn make_gltf_node(
    id: &str,
    name: &str,
    model_url: &str,
    position: [f32; 3],
    rotation_deg: [f32; 3],
    scale: [f32; 3],
) -> TwinSceneNode {
    let mut extra_props = std::collections::BTreeMap::new();
    extra_props.insert("originAtBase".to_owned(), TwinPropValue::Bool(true));
    extra_props.insert("isLibraryModel".to_owned(), TwinPropValue::Bool(true));
    extra_props.insert(
        "gltfUrl".to_owned(),
        TwinPropValue::Str(model_url.to_owned()),
    );
    extra_props.insert(
        "modelUrl".to_owned(),
        TwinPropValue::Str(model_url.to_owned()),
    );
    TwinSceneNode {
        id: id.to_owned(),
        name: name.to_owned(),
        parent_id: Some("group-models".to_owned()),
        kind: TwinNodeKind::GltfModel,
        visible: true,
        selectable: true,
        position,
        rotation_deg,
        scale,
        cast_shadows: true,
        receive_shadows: true,
        payload: Some(TwinNodePayload::GltfModel {
            model_url: model_url.to_owned(),
            show_sub_elements: true,
            clipping_enabled: false,
            clipping_normal: [0.0, 1.0, 0.0],
            clipping_distance: 0.0,
            animation_clips: Vec::new(),
            active_clip: None,
        }),
        extra_props,
        ..TwinSceneNode::default()
    }
}

fn attach_gltf_models(v2: &mut TwinSceneDocument, models: Vec<TwinSceneNode>) {
    let ids: Vec<String> = models.iter().map(|m| m.id.clone()).collect();
    if let Some(group) = v2.nodes.iter_mut().find(|n| n.id == "group-models") {
        group.children.extend(ids);
    }
    v2.nodes.extend(models);
}

fn make_2d_board_template(
    id: &str,
    category: TemplateCategoryKind,
    name: &str,
    description: &str,
    suggested_name: &str,
    board_id: &str,
    layers: Vec<LayerNode>,
) -> ProjectTemplate {
    let doc = wrap_board_doc(board_id, name, layers);
    let dtpj = scene::build_dtpj_from_board_docs(name, &[(board_id, name, &doc)], None, None);
    ProjectTemplate {
        id: id.to_owned(),
        category,
        name: name.to_owned(),
        description: description.to_owned(),
        suggested_name: suggested_name.to_owned(),
        dtpj_snapshot: dtpj,
    }
}

struct ExpandedTwinMeta<'a> {
    id: &'a str,
    category: TemplateCategoryKind,
    preset_id: &'a str,
    name: &'a str,
    description: &'a str,
}

fn make_expanded_twin_template(
    meta: ExpandedTwinMeta<'_>,
    camera: CameraPose,
    layers: Vec<LayerNode>,
    extra_2d: Vec<LayerNode>,
    customize_v2: fn(&mut TwinSceneDocument),
) -> ProjectTemplate {
    let ExpandedTwinMeta {
        id,
        category,
        preset_id,
        name,
        description,
    } = meta;
    let mut doc = wrap_whaletwin_viewport(preset_id, name, camera, layers, extra_2d);
    if let Some(twin_layer) = doc
        .active_board
        .layers
        .iter_mut()
        .find(|l| l.category == WidgetCategory::ThreeD)
        && let Some(board) = twin_layer.twin_scene.as_deref_mut()
        && let Some(v2) = board.twin_scene_doc.as_mut()
    {
        customize_v2(v2);
        let mut gis_children = Vec::new();
        let mut extra_shapes = Vec::new();
        let mut extra_plotting = Vec::new();
        for node in &mut v2.nodes {
            if node.kind == TwinNodeKind::TransformGroup || node.parent_id.is_some() {
                continue;
            }
            let target_group = match node.kind {
                TwinNodeKind::GisImagery
                | TwinNodeKind::GisTerrain
                | TwinNodeKind::GisVector
                | TwinNodeKind::Tiles3d => {
                    gis_children.push(node.id.clone());
                    "group-gis"
                }
                TwinNodeKind::Water | TwinNodeKind::Terrain | TwinNodeKind::Primitive => {
                    extra_shapes.push(node.id.clone());
                    "group-shapes"
                }
                _ => {
                    extra_plotting.push(node.id.clone());
                    "group-plotting"
                }
            };
            node.parent_id = Some(target_group.to_owned());
        }
        if !gis_children.is_empty() {
            v2.nodes.insert(
                1,
                TwinSceneNode {
                    id: "group-gis".to_owned(),
                    name: "GIS层".to_owned(),
                    kind: TwinNodeKind::TransformGroup,
                    children: gis_children,
                    extra_props: make_builtin_group_props("gis"),
                    ..TwinSceneNode::default()
                },
            );
        }
        if !extra_shapes.is_empty()
            && let Some(g) = v2.nodes.iter_mut().find(|n| n.id == "group-shapes")
        {
            g.children.extend(extra_shapes);
        }
        if !extra_plotting.is_empty()
            && let Some(g) = v2.nodes.iter_mut().find(|n| n.id == "group-plotting")
        {
            g.children.extend(extra_plotting);
        }
    }
    let dtpj =
        scene::build_dtpj_from_board_docs(name, &[("board-main", "主看板", &doc)], None, None);
    ProjectTemplate {
        id: id.to_owned(),
        category,
        name: name.to_owned(),
        description: description.to_owned(),
        suggested_name: name.to_owned(),
        dtpj_snapshot: dtpj,
    }
}

fn make_hud_title(id: &str, title: &str, subtitle: &str) -> LayerNode {
    make_2d_layer(
        id,
        title,
        WidgetCategory::Text,
        "text-title",
        [480.0, 24.0, 960.0, 64.0],
        [0.22, 0.74, 0.97],
        WidgetConfig {
            title: Some(title.to_owned()),
            subtitle: Some(subtitle.to_owned()),
            ..WidgetConfig::default()
        },
    )
}

fn make_hud_kpi(
    id: &str,
    title: &str,
    value: &str,
    unit: &str,
    trend: &str,
    rect: [f32; 4],
) -> LayerNode {
    make_2d_layer(
        id,
        title,
        WidgetCategory::Text,
        "text-kpi",
        rect,
        [0.22, 0.74, 0.97],
        WidgetConfig {
            title: Some(title.to_owned()),
            value: Some(value.to_owned()),
            unit: Some(unit.to_owned()),
            trend: Some(trend.to_owned()),
            ..WidgetConfig::default()
        },
    )
}

fn expanded_templates() -> Vec<ProjectTemplate> {
    vec![
        // 1. Visualization (+2)
        make_2d_board_template(
            "starter-onboarding-tutorial",
            TemplateCategoryKind::Visualization,
            "新手入门示例（含视频教程）",
            "官方 7 步新手入门教学大屏示例：预置可视化图表、指标卡、教学指引清单与绑定数据演示。",
            "新手入门示例",
            "board-starter-onboarding",
            vec![
                make_2d_layer(
                    "starter-frame",
                    "教学大屏边框",
                    WidgetCategory::Media,
                    "media-border",
                    [16.0, 16.0, 1888.0, 1048.0],
                    [0.09, 0.16, 0.28],
                    WidgetConfig::default(),
                ),
                make_hud_title(
                    "starter-title",
                    "山海鲸可视化 · 新手入门示例大屏",
                    "QUICK START ONBOARDING DASHBOARD",
                ),
                make_hud_kpi(
                    "starter-kpi-1",
                    "本周访问量",
                    "46,820",
                    "次",
                    "+12.8%",
                    [48.0, 120.0, 420.0, 140.0],
                ),
                make_hud_kpi(
                    "starter-kpi-2",
                    "转化完成率",
                    "84.6",
                    "%",
                    "+3.4%",
                    [48.0, 280.0, 420.0, 140.0],
                ),
                make_2d_layer(
                    "starter-chart-bar",
                    "课程学习趋势柱状图",
                    WidgetCategory::Chart,
                    "chart-bar",
                    [48.0, 444.0, 620.0, 560.0],
                    [0.22, 0.74, 0.97],
                    WidgetConfig {
                        title: Some("7步新手任务完成趋势".to_owned()),
                        ..WidgetConfig::default()
                    },
                ),
                make_2d_layer(
                    "starter-chart-line",
                    "实时活跃折线图",
                    WidgetCategory::Chart,
                    "chart-line-smooth",
                    [696.0, 120.0, 720.0, 420.0],
                    [0.34, 0.82, 0.96],
                    WidgetConfig {
                        title: Some("实时接入数据流监控".to_owned()),
                        ..WidgetConfig::default()
                    },
                ),
                make_2d_layer(
                    "starter-chart-pie",
                    "组件使用分布饼图",
                    WidgetCategory::Chart,
                    "chart-pie",
                    [696.0, 564.0, 720.0, 440.0],
                    [0.28, 0.78, 0.68],
                    WidgetConfig {
                        title: Some("常用可视化组件占比".to_owned()),
                        ..WidgetConfig::default()
                    },
                ),
                make_2d_layer(
                    "starter-guide-table",
                    "视频教程学习清单",
                    WidgetCategory::Suite,
                    "suite-alarm-list",
                    [1444.0, 120.0, 428.0, 884.0],
                    [0.22, 0.74, 0.97],
                    WidgetConfig {
                        title: Some("新手入门 7 步学习清单".to_owned()),
                        text_columns: vec![
                            "步骤".to_owned(),
                            "课程主题".to_owned(),
                            "时长".to_owned(),
                        ],
                        text_rows: vec![
                            vec![
                                "01".to_owned(),
                                "新建项目与尺寸".to_owned(),
                                "03:20".to_owned(),
                            ],
                            vec![
                                "02".to_owned(),
                                "套用素材广场模板".to_owned(),
                                "04:10".to_owned(),
                            ],
                            vec![
                                "03".to_owned(),
                                "连接本地与接口数据".to_owned(),
                                "06:45".to_owned(),
                            ],
                            vec![
                                "04".to_owned(),
                                "绑定字段至图表".to_owned(),
                                "05:15".to_owned(),
                            ],
                            vec![
                                "05".to_owned(),
                                "样式与条件联动".to_owned(),
                                "04:50".to_owned(),
                            ],
                        ],
                        ..WidgetConfig::default()
                    },
                ),
            ],
        ),
        make_2d_board_template(
            "twin-2d-demo",
            TemplateCategoryKind::Visualization,
            "二维孪生示例",
            "基于二维组态拓扑、设备状态监控与实时数据流构建的纯 2D 数字孪生看板示例。",
            "二维孪生示例",
            "board-twin-2d",
            vec![
                make_2d_layer(
                    "twin2d-frame",
                    "二维孪生边框",
                    WidgetCategory::Media,
                    "media-border",
                    [16.0, 16.0, 1888.0, 1048.0],
                    [0.08, 0.15, 0.26],
                    WidgetConfig::default(),
                ),
                make_hud_title(
                    "twin2d-title",
                    "产线二维数字孪生监控大屏",
                    "2D DIGITAL TWIN TELEMETRY",
                ),
                make_hud_kpi(
                    "twin2d-kpi-1",
                    "产线综合效率 OEE",
                    "92.8",
                    "%",
                    "+1.6%",
                    [48.0, 120.0, 420.0, 140.0],
                ),
                make_hud_kpi(
                    "twin2d-kpi-2",
                    "今日良品产出",
                    "18,940",
                    "件",
                    "+5.2%",
                    [48.0, 280.0, 420.0, 140.0],
                ),
                make_2d_layer(
                    "twin2d-chart-bar",
                    "工段产能柱状图",
                    WidgetCategory::Chart,
                    "chart-bar",
                    [48.0, 444.0, 420.0, 560.0],
                    [0.22, 0.74, 0.97],
                    WidgetConfig {
                        title: Some("各工段实时产能统计".to_owned()),
                        ..WidgetConfig::default()
                    },
                ),
                make_2d_layer(
                    "twin2d-topology-map",
                    "产线二维组态视图",
                    WidgetCategory::Map,
                    "map-flyline",
                    [496.0, 120.0, 920.0, 560.0],
                    [0.16, 0.68, 0.92],
                    WidgetConfig {
                        title: Some("产线工位物流流转拓扑".to_owned()),
                        ..WidgetConfig::default()
                    },
                ),
                make_2d_layer(
                    "twin2d-trend",
                    "设备功耗趋势",
                    WidgetCategory::Chart,
                    "chart-line-smooth",
                    [496.0, 704.0, 920.0, 300.0],
                    [0.34, 0.82, 0.96],
                    WidgetConfig {
                        title: Some("实时功耗与温度波形".to_owned()),
                        ..WidgetConfig::default()
                    },
                ),
                make_2d_layer(
                    "twin2d-status-table",
                    "工位状态列表",
                    WidgetCategory::Suite,
                    "suite-alarm-list",
                    [1444.0, 120.0, 428.0, 884.0],
                    [0.22, 0.74, 0.97],
                    WidgetConfig {
                        title: Some("二维孪生节点状态".to_owned()),
                        text_columns: vec![
                            "工位".to_owned(),
                            "节拍(s)".to_owned(),
                            "状态".to_owned(),
                        ],
                        text_rows: vec![
                            vec!["上料工位".to_owned(), "12.4".to_owned(), "运行".to_owned()],
                            vec!["焊接单元".to_owned(), "18.1".to_owned(), "运行".to_owned()],
                            vec!["质检分拣".to_owned(), "9.6".to_owned(), "待机".to_owned()],
                        ],
                        ..WidgetConfig::default()
                    },
                ),
            ],
        ),
        // 2. Twin (+11)
        make_expanded_twin_template(
            ExpandedTwinMeta {
                id: "floor-explode-demo",
                category: TemplateCategoryKind::Twin,
                preset_id: "3d-whaletwin-floor-explode",
                name: "楼层分层动画示例",
                description: "预置多楼层建筑 GLB 模型与 LayerAnimation 楼层抽拉/升起动画控制，适用于智慧楼宇分层浏览。",
            },
            CameraPose {
                position: [13.5, 11.5, 15.0],
                target: [0.0, 5.2, 0.0],
            },
            vec![make_3d_layer(
                "楼宇地坪",
                "3d-ground",
                [0.0, -0.1, 0.0],
                [28.0, 0.2, 28.0],
                [0.18, 0.22, 0.28],
            )],
            vec![make_hud_title(
                "floor-title",
                "智慧楼宇 · 楼层分层交互展示",
                "FLOOR EXPLODE ANIMATION",
            )],
            |v2| {
                attach_gltf_models(
                    v2,
                    vec![make_gltf_node(
                        "node-layered-building",
                        "分层办公楼",
                        "/kits/modellib/glb/buildings/layered-office-building.glb",
                        [0.0, 0.0, 0.0],
                        [0.0, 0.0, 0.0],
                        [1.0, 1.0, 1.0],
                    )],
                );
                v2.nodes.push(TwinSceneNode {
                    id: "anim-floor-explode".to_owned(),
                    name: "楼层分层动画".to_owned(),
                    kind: TwinNodeKind::LayerAnimation,
                    payload: Some(TwinNodePayload::LayerAnimation {
                        target_building_id: "node-layered-building".to_owned(),
                        expand_speed: 1.5,
                        collapse_speed: 1.5,
                        expand_distance: 2.8,
                        select_mode: TwinLayerSelectAnimMode::DrawerPull,
                        select_speed: 1.8,
                        reset_speed: 1.8,
                        easing: TwinEasingKind::ExpOut,
                        select_distance: 3.5,
                        ext: Box::new(TwinLayerAnimationExt::default()),
                    }),
                    ..TwinSceneNode::default()
                });
            },
        ),
        make_expanded_twin_template(
            ExpandedTwinMeta {
                id: "factory-base-scene",
                category: TemplateCategoryKind::Twin,
                preset_id: "3d-whaletwin-factory-base",
                name: "工厂底座场景",
                description: "独立使用 industrial-kit 工业套件模型（六轴机械臂、皮带输送机、AGV小车）搭建的通用工厂底座场景。",
            },
            CameraPose {
                position: [12.0, 8.2, 13.0],
                target: [0.0, 0.8, 0.0],
            },
            vec![make_3d_layer(
                "厂房地坪",
                "3d-ground",
                [0.0, -0.1, 0.0],
                [32.0, 0.2, 24.0],
                [0.22, 0.25, 0.30],
            )],
            vec![make_hud_title(
                "factory-base-title",
                "工业产线底座数字孪生",
                "INDUSTRIAL FACTORY BASE",
            )],
            |v2| {
                attach_gltf_models(
                    v2,
                    vec![
                        make_gltf_node(
                            "node-base-robot-1",
                            "六轴机械臂A",
                            "/kits/modellib/glb/industrial-kit/six-axis-robot-arm.glb",
                            [-3.2, 0.0, -1.6],
                            [0.0, 22.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-base-conveyor",
                            "自动皮带输送线",
                            "/kits/modellib/glb/industrial-kit/belt-conveyor.glb",
                            [0.0, 0.0, -1.6],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-base-agv",
                            "AGV搬运小车",
                            "/kits/modellib/glb/industrial-kit/agv-standard.glb",
                            [2.6, 0.0, 2.2],
                            [0.0, -35.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                    ],
                );
            },
        ),
        make_expanded_twin_template(
            ExpandedTwinMeta {
                id: "product-showcase-demo",
                category: TemplateCategoryKind::Twin,
                preset_id: "3d-whaletwin-product-demo",
                name: "产品展示示例",
                description: "工业设备产品 360° 展台自动旋转展示模板，搭载高精度风机 GLB 模型与聚光灯照明。",
            },
            CameraPose {
                position: [8.5, 5.2, 9.5],
                target: [0.0, 2.4, 0.0],
            },
            vec![make_3d_layer(
                "展示展台",
                "3d-ground",
                [0.0, -0.1, 0.0],
                [16.0, 0.2, 16.0],
                [0.14, 0.17, 0.22],
            )],
            vec![make_hud_title(
                "prod-demo-title",
                "高精度工业装备 360° 展厅",
                "PRODUCT 360 SHOWCASE",
            )],
            |v2| {
                if let Some(cam) = v2.cameras.first_mut() {
                    cam.auto_rotate = TwinAutoRotateSettings {
                        enabled: true,
                        speed: 0.45,
                    };
                }
                attach_gltf_models(
                    v2,
                    vec![make_gltf_node(
                        "node-showcase-turbine",
                        "展示主机 · 风力发电机",
                        "/kits/modellib/glb/equipment/wind-turbine.glb",
                        [0.0, 0.0, 0.0],
                        [0.0, 0.0, 0.0],
                        [1.0, 1.0, 1.0],
                    )],
                );
            },
        ),
        make_expanded_twin_template(
            ExpandedTwinMeta {
                id: "smart-park-solution",
                category: TemplateCategoryKind::Twin,
                preset_id: "3d-whaletwin-smart-park",
                name: "智慧园区解决方案",
                description: "集成高层办公楼群、公用设施亭、道路路灯、植被绿化与园区指标浮层的智慧园区数字孪生方案。",
            },
            CameraPose {
                position: [22.0, 16.0, 24.0],
                target: [0.0, 2.0, 0.0],
            },
            vec![make_3d_layer(
                "园区地面",
                "3d-ground",
                [0.0, -0.1, 0.0],
                [60.0, 0.2, 60.0],
                [0.20, 0.28, 0.24],
            )],
            vec![
                make_hud_title(
                    "park-sol-title",
                    "智慧园区综合运营管理平台",
                    "SMART CAMPUS DIGITAL TWIN",
                ),
                make_hud_kpi(
                    "park-sol-kpi",
                    "园区在线能耗",
                    "1,284",
                    "kW",
                    "-4.2%",
                    [40.0, 120.0, 320.0, 130.0],
                ),
            ],
            |v2| {
                attach_gltf_models(
                    v2,
                    vec![
                        make_gltf_node(
                            "node-park-bld-a",
                            "研发办公主楼",
                            "/kits/modellib/glb/buildings/highrise-a.glb",
                            [-6.0, 0.0, -4.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-park-bld-b",
                            "商务中心副楼",
                            "/kits/modellib/glb/buildings/highrise-b.glb",
                            [6.0, 0.0, -4.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-park-pav",
                            "访客服务中心",
                            "/kits/modellib/glb/buildings/public-pavilion.glb",
                            [0.0, 0.0, 6.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-park-tree",
                            "景观柳树",
                            "/kits/modellib/glb/vegetation/willow.glb",
                            [-3.5, 0.0, 4.5],
                            [0.0, 0.0, 0.0],
                            [1.2, 1.2, 1.2],
                        ),
                        make_gltf_node(
                            "node-park-lamp",
                            "园区路灯",
                            "/kits/modellib/glb/traffic/streetlight-standard.glb",
                            [3.5, 0.0, 4.5],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                    ],
                );
            },
        ),
        make_expanded_twin_template(
            ExpandedTwinMeta {
                id: "smart-water-four-preview",
                category: TemplateCategoryKind::Twin,
                preset_id: "3d-whaletwin-smart-water",
                name: "智慧水利四预可视化",
                description: "面向预报、预警、预演、预案四预业务的水利大坝、沉淀池与库区动态水体数字孪生场景。",
            },
            CameraPose {
                position: [15.0, 10.5, 16.5],
                target: [0.0, 1.0, 0.0],
            },
            vec![make_3d_layer(
                "流域地形底板",
                "3d-ground",
                [0.0, -0.1, 0.0],
                [48.0, 0.2, 48.0],
                [0.16, 0.25, 0.22],
            )],
            vec![
                make_hud_title(
                    "water-4p-title",
                    "智慧水利“四预”流域数字孪生平台",
                    "SMART WATER CONSERVANCY",
                ),
                make_hud_kpi(
                    "water-4p-kpi",
                    "当前库容水位",
                    "148.6",
                    "m",
                    "+0.3m",
                    [40.0, 120.0, 320.0, 130.0],
                ),
            ],
            |v2| {
                attach_gltf_models(
                    v2,
                    vec![
                        make_gltf_node(
                            "node-water-dam",
                            "枢纽水闸大坝",
                            "/kits/modellib/glb/buildings/sluice-dam.glb",
                            [0.0, 0.0, -2.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-water-tank",
                            "净水沉淀池",
                            "/kits/modellib/glb/equipment/sedimentation-tank.glb",
                            [8.0, 0.0, 3.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                    ],
                );
                v2.nodes.push(TwinSceneNode {
                    id: "water-reservoir-surface".to_owned(),
                    name: "上游库区水体".to_owned(),
                    kind: TwinNodeKind::Water,
                    position: [0.0, 0.6, -10.0],
                    payload: Some(TwinNodePayload::Water {
                        water_kind: TwinWaterKind::Lake,
                        wave_kind: TwinWaterWaveKind::Gerstner,
                        size_x: 36.0,
                        size_z: 16.0,
                        subdivisions: 32,
                        use_curve: false,
                        points: Vec::new(),
                        width_ratio: 1.0,
                        smoothness: 0.8,
                        closed: true,
                        ssr_thickness: 0.45,
                    }),
                    ..TwinSceneNode::default()
                });
            },
        ),
        make_expanded_twin_template(
            ExpandedTwinMeta {
                id: "smart-city-ioc",
                category: TemplateCategoryKind::Twin,
                preset_id: "3d-whaletwin-city-ioc",
                name: "智慧城市IOC解决方案",
                description: "城市级 IOC 运营中心：未来科技城建筑集群、发光城市天际线、科技风高层与 2D 态势大屏融合。",
            },
            CameraPose {
                position: [20.0, 14.0, 22.0],
                target: [0.0, 2.5, 0.0],
            },
            vec![make_3d_layer(
                "城市底座",
                "3d-ground",
                [0.0, -0.1, 0.0],
                [64.0, 0.2, 64.0],
                [0.08, 0.12, 0.20],
            )],
            vec![
                make_hud_title(
                    "ioc-title",
                    "智慧城市 IOC 联合指挥运营中心",
                    "SMART CITY IOC",
                ),
                make_hud_kpi(
                    "ioc-kpi",
                    "城市运行健康指数",
                    "96.4",
                    "分",
                    "+1.2",
                    [40.0, 120.0, 320.0, 130.0],
                ),
            ],
            |v2| {
                v2.scene_settings.post_process.bloom.enabled = true;
                v2.scene_settings.post_process.glow.enabled = true;
                attach_gltf_models(
                    v2,
                    vec![
                        make_gltf_node(
                            "node-ioc-future",
                            "未来科技城核心区",
                            "/kits/modellib/glb/buildings/future-city.glb",
                            [0.0, 0.0, 0.0],
                            [0.0, 0.0, 0.0],
                            [1.4, 1.4, 1.4],
                        ),
                        make_gltf_node(
                            "node-ioc-tower",
                            "城市地标写字楼",
                            "/kits/modellib/glb/buildings/tech-building-11.glb",
                            [-8.0, 0.0, -3.0],
                            [0.0, 0.0, 0.0],
                            [1.2, 1.2, 1.2],
                        ),
                        make_gltf_node(
                            "node-ioc-glow",
                            "流光建筑群",
                            "/kits/modellib/glb/buildings/glow-city-blue.glb",
                            [8.0, 0.0, 2.0],
                            [0.0, 0.0, 0.0],
                            [1.2, 1.2, 1.2],
                        ),
                    ],
                );
            },
        ),
        make_expanded_twin_template(
            ExpandedTwinMeta {
                id: "highway-integrated-platform",
                category: TemplateCategoryKind::Twin,
                preset_id: "3d-whaletwin-highway",
                name: "高速综合管理平台",
                description: "高速公路路段数字孪生：包含 ETC 门架、高速指路牌、双向运行车辆模型及路段车流态势浮层。",
            },
            CameraPose {
                position: [12.0, 7.5, 16.0],
                target: [0.0, 0.8, 0.0],
            },
            vec![make_3d_layer(
                "高速路基路面",
                "3d-ground",
                [0.0, -0.05, 0.0],
                [16.0, 0.1, 48.0],
                [0.16, 0.18, 0.22],
            )],
            vec![
                make_hud_title(
                    "hwy-title",
                    "高速公路智慧综合管理平台",
                    "HIGHWAY INTEGRATED MANAGEMENT",
                ),
                make_hud_kpi(
                    "hwy-kpi",
                    "断面实时车流量",
                    "3,420",
                    "辆/h",
                    "+8.4%",
                    [40.0, 120.0, 320.0, 130.0],
                ),
            ],
            |v2| {
                attach_gltf_models(
                    v2,
                    vec![
                        make_gltf_node(
                            "node-hwy-etc",
                            "ETC智能门架",
                            "/kits/modellib/glb/traffic-kit/tk-etc-gantry.glb",
                            [0.0, 0.0, -4.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-hwy-sign",
                            "高速指路标牌",
                            "/kits/modellib/glb/traffic/highway-sign.glb",
                            [4.8, 0.0, 4.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-hwy-car",
                            "通行轿车",
                            "/kits/modellib/glb/vehicles/sedan-silver.glb",
                            [-2.0, 0.0, 3.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-hwy-truck",
                            "干线物流货车",
                            "/kits/modellib/glb/vehicles/truck-box-logistics.glb",
                            [2.2, 0.0, -9.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                    ],
                );
            },
        ),
        make_expanded_twin_template(
            ExpandedTwinMeta {
                id: "smart-utility-tunnel",
                category: TemplateCategoryKind::Twin,
                preset_id: "3d-whaletwin-tunnel",
                name: "智慧管廊可视化平台",
                description: "地下综合管廊数字孪生：电力/给排水管线流动动画、低压配电柜、环控箱与半球安防监控。",
            },
            CameraPose {
                position: [11.0, 6.8, 13.0],
                target: [0.0, 1.0, 0.0],
            },
            vec![make_3d_layer(
                "管廊底板",
                "3d-ground",
                [0.0, -0.1, 0.0],
                [12.0, 0.2, 32.0],
                [0.18, 0.21, 0.26],
            )],
            vec![
                make_hud_title(
                    "tunnel-title",
                    "城市地下综合管廊可视化平台",
                    "SMART UTILITY TUNNEL",
                ),
                make_hud_kpi(
                    "tunnel-kpi",
                    "管廊氧气浓度",
                    "20.9",
                    "%VOL",
                    "正常",
                    [40.0, 120.0, 320.0, 130.0],
                ),
            ],
            |v2| {
                attach_gltf_models(
                    v2,
                    vec![
                        make_gltf_node(
                            "node-tunnel-ggd",
                            "GGD配电控制柜",
                            "/kits/modellib/glb/datacenter-kit/ggd-cabinet.glb",
                            [-3.2, 0.0, -4.0],
                            [0.0, 90.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-tunnel-cab",
                            "环控监测终端箱",
                            "/kits/modellib/glb/equipment/cabinet-low.glb",
                            [-3.2, 0.0, 3.0],
                            [0.0, 90.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-tunnel-cam",
                            "廊内球型摄像头",
                            "/kits/modellib/glb/outdoor/dome-camera.glb",
                            [3.0, 2.8, 0.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                    ],
                );
                v2.nodes.push(TwinSceneNode {
                    id: "tunnel-pipe-main".to_owned(),
                    name: "高压给水主管线".to_owned(),
                    kind: TwinNodeKind::Pipeline,
                    payload: Some(TwinNodePayload::Pipeline {
                        points: vec![[1.8, 0.8, -12.0], [1.8, 0.8, 0.0], [1.8, 0.8, 12.0]],
                        radius: 0.35,
                        offset: [0.0, 0.0, 0.0],
                        lod_distance: 250.0,
                        connect_segments: true,
                        base_texture_url: None,
                        alpha_texture_url: None,
                        emissive_texture_url: None,
                        rough_metal_texture_url: None,
                        uv_speed: 2.0,
                        disable_lighting: false,
                        unlit: false,
                        emissive_intensity: 1.0,
                        emissive_at_night: false,
                        metallic: 0.4,
                        albedo_color: Some("#0284c7".to_owned()),
                        emissive_color: None,
                    }),
                    ..TwinSceneNode::default()
                });
            },
        ),
        make_expanded_twin_template(
            ExpandedTwinMeta {
                id: "wind-turbine-twin",
                category: TemplateCategoryKind::Twin,
                preset_id: "3d-whaletwin-wind-turbine",
                name: "风力发电机数字孪生",
                description: "陆上风电场数字孪生模板：多台风力发电机组、箱式升压变电站与实时发电功率看板。",
            },
            CameraPose {
                position: [18.0, 12.0, 22.0],
                target: [0.0, 4.0, 0.0],
            },
            vec![make_3d_layer(
                "风场山地台地",
                "3d-ground",
                [0.0, -0.1, 0.0],
                [64.0, 0.2, 64.0],
                [0.22, 0.30, 0.24],
            )],
            vec![
                make_hud_title(
                    "wind-title",
                    "清洁能源 · 风力发电机组数字孪生",
                    "WIND TURBINE DIGITAL TWIN",
                ),
                make_hud_kpi(
                    "wind-kpi",
                    "当前实时风速",
                    "8.6",
                    "m/s",
                    "满发运行",
                    [40.0, 120.0, 320.0, 130.0],
                ),
            ],
            |v2| {
                attach_gltf_models(
                    v2,
                    vec![
                        make_gltf_node(
                            "node-wind-1",
                            "1# 风力发电机",
                            "/kits/modellib/glb/equipment/wind-turbine.glb",
                            [-5.0, 0.0, -4.0],
                            [0.0, 18.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-wind-2",
                            "2# 风力发电机",
                            "/kits/modellib/glb/equipment/wind-turbine.glb",
                            [6.0, 0.0, -7.0],
                            [0.0, 18.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-wind-sub",
                            "风场升压配电室",
                            "/kits/modellib/glb/datacenter-kit/outdoor-substation.glb",
                            [0.0, 0.0, 6.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-wind-rock",
                            "山体岩块",
                            "/kits/modellib/glb/environment/rock-1.glb",
                            [-10.0, 0.0, 4.0],
                            [0.0, 28.0, 0.0],
                            [1.4, 1.4, 1.4],
                        ),
                    ],
                );
            },
        ),
        make_expanded_twin_template(
            ExpandedTwinMeta {
                id: "substation-twin",
                category: TemplateCategoryKind::Twin,
                preset_id: "3d-whaletwin-substation",
                name: "变电站数字孪生",
                description: "220kV 智能变电站数字孪生：主变压器、GIS 组合电器开关站、箱式变电站与输电铁塔全套装备。",
            },
            CameraPose {
                position: [16.0, 11.0, 18.0],
                target: [0.0, 1.8, 0.0],
            },
            vec![make_3d_layer(
                "站区碎石地坪",
                "3d-ground",
                [0.0, -0.1, 0.0],
                [42.0, 0.2, 42.0],
                [0.24, 0.26, 0.29],
            )],
            vec![
                make_hud_title(
                    "sub-title",
                    "220kV 智能变电站设备数字孪生",
                    "SMART SUBSTATION TWIN",
                ),
                make_hud_kpi(
                    "sub-kpi",
                    "主变有功负荷",
                    "142.8",
                    "MW",
                    "负载率 68%",
                    [40.0, 120.0, 320.0, 130.0],
                ),
            ],
            |v2| {
                attach_gltf_models(
                    v2,
                    vec![
                        make_gltf_node(
                            "node-sub-tx",
                            "220kV主变压器",
                            "/kits/modellib/glb/industrial-kit/transformer-220kv.glb",
                            [-4.0, 0.0, -2.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-sub-gis",
                            "GIS组合电器开关站",
                            "/kits/modellib/glb/datacenter-kit/substation-gis.glb",
                            [4.5, 0.0, -2.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-sub-box",
                            "箱式配电站",
                            "/kits/modellib/glb/industrial-kit/box-substation.glb",
                            [-4.0, 0.0, 5.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-sub-tower",
                            "出线输电铁塔",
                            "/kits/modellib/glb/equipment/power-tower-1.glb",
                            [6.0, 0.0, 6.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                    ],
                );
            },
        ),
        make_expanded_twin_template(
            ExpandedTwinMeta {
                id: "smart-mining-visualization",
                category: TemplateCategoryKind::Twin,
                preset_id: "3d-whaletwin-mining",
                name: "智慧矿区可视化",
                description: "集露天采掘与井下掘进于一体的智慧矿区数字孪生：盾构机、矿用自卸车、轨道矿车与矿井皮带输送机。",
            },
            CameraPose {
                position: [18.0, 12.0, 20.0],
                target: [0.0, 1.5, 0.0],
            },
            vec![make_3d_layer(
                "矿区岩层地面",
                "3d-ground",
                [0.0, -0.1, 0.0],
                [56.0, 0.2, 56.0],
                [0.24, 0.22, 0.19],
            )],
            vec![
                make_hud_title(
                    "mine-title",
                    "智慧矿区安全生产数字孪生平台",
                    "SMART MINING VISUALIZATION",
                ),
                make_hud_kpi(
                    "mine-kpi",
                    "井下安全在岗",
                    "186",
                    "人",
                    "零告警",
                    [40.0, 120.0, 320.0, 130.0],
                ),
            ],
            |v2| {
                attach_gltf_models(
                    v2,
                    vec![
                        make_gltf_node(
                            "node-mine-tbm",
                            "全断面掘进盾构机",
                            "/kits/modellib/glb/outdoor/tbm-shield-machine.glb",
                            [-5.0, 0.0, -3.0],
                            [0.0, 18.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-mine-conv",
                            "主井皮带输送机",
                            "/kits/modellib/glb/outdoor/mining-conveyor.glb",
                            [4.5, 0.0, -2.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-mine-dump",
                            "矿用大型自卸车",
                            "/kits/modellib/glb/vehicles/mining-dump-truck.glb",
                            [-2.5, 0.0, 6.0],
                            [0.0, 45.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-mine-cart",
                            "轨道矿车",
                            "/kits/modellib/glb/vehicles/mine-cart.glb",
                            [4.5, 0.0, 5.5],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                    ],
                );
            },
        ),
        // 3. Physics (+4)
        make_expanded_twin_template(
            ExpandedTwinMeta {
                id: "calculator-simulation",
                category: TemplateCategoryKind::Physics,
                preset_id: "3d-whaletwin-calculator",
                name: "计算器模拟",
                description: "三维物理按键矩阵与数字显示面板仿真场景，支持点击按键交互触发物理回弹反馈。",
            },
            CameraPose {
                position: [0.0, 9.0, 8.5],
                target: [0.0, 0.5, 0.0],
            },
            vec![
                make_3d_layer(
                    "计算器底壳",
                    "3d-ground",
                    [0.0, 0.15, 0.0],
                    [6.4, 0.3, 9.2],
                    [0.16, 0.20, 0.26],
                ),
                make_3d_layer(
                    "液晶显示屏",
                    "3d-building",
                    [0.0, 0.42, -2.8],
                    [5.2, 0.24, 1.8],
                    [0.14, 0.52, 0.48],
                ),
                make_3d_layer(
                    "按键7",
                    "3d-equipment",
                    [-1.6, 0.45, -0.4],
                    [1.1, 0.3, 1.1],
                    [0.28, 0.34, 0.44],
                ),
                make_3d_layer(
                    "按键8",
                    "3d-equipment",
                    [0.0, 0.45, -0.4],
                    [1.1, 0.3, 1.1],
                    [0.28, 0.34, 0.44],
                ),
                make_3d_layer(
                    "按键9",
                    "3d-equipment",
                    [1.6, 0.45, -0.4],
                    [1.1, 0.3, 1.1],
                    [0.28, 0.34, 0.44],
                ),
                make_3d_layer(
                    "等号键",
                    "3d-equipment",
                    [1.6, 0.45, 2.6],
                    [1.1, 0.3, 2.4],
                    [0.92, 0.48, 0.18],
                ),
            ],
            vec![make_hud_title(
                "calc-title",
                "三维物理计算器交互仿真",
                "PHYSICS CALCULATOR SIM",
            )],
            |_v2| {},
        ),
        make_expanded_twin_template(
            ExpandedTwinMeta {
                id: "coal-mine-line-sim",
                category: TemplateCategoryKind::Physics,
                preset_id: "3d-whaletwin-coal-sim",
                name: "煤矿产线模拟",
                description: "煤矿皮带输送线与轨道矿车路径动画物理仿真场景，演示连续输煤节拍与矿车调度。",
            },
            CameraPose {
                position: [13.0, 8.5, 15.0],
                target: [0.0, 0.8, 0.0],
            },
            vec![make_3d_layer(
                "矿井巷道地面",
                "3d-ground",
                [0.0, -0.1, 0.0],
                [32.0, 0.2, 24.0],
                [0.15, 0.17, 0.20],
            )],
            vec![make_hud_title(
                "coal-sim-title",
                "煤矿井下运输产线物理仿真",
                "COAL MINE LINE SIMULATION",
            )],
            |v2| {
                attach_gltf_models(
                    v2,
                    vec![
                        make_gltf_node(
                            "node-coal-conv-1",
                            "主运煤皮带机",
                            "/kits/modellib/glb/outdoor/mining-conveyor.glb",
                            [-2.0, 0.0, 0.0],
                            [0.0, 90.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-coal-conv-2",
                            "转载皮带机",
                            "/kits/modellib/glb/industrial-kit/belt-conveyor.glb",
                            [4.5, 0.0, 0.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-coal-cart",
                            "调度矿车",
                            "/kits/modellib/glb/vehicles/mine-cart.glb",
                            [-4.0, 0.0, 4.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                    ],
                );
                v2.nodes.push(TwinSceneNode {
                    id: "coal-cart-path".to_owned(),
                    name: "矿车循环轨道路径".to_owned(),
                    kind: TwinNodeKind::PathAnimation,
                    payload: Some(TwinNodePayload::PathAnimation {
                        target_node_id: "node-coal-cart".to_owned(),
                        waypoints: vec![
                            [-6.0, 0.0, 4.0],
                            [6.0, 0.0, 4.0],
                            [6.0, 0.0, 7.0],
                            [-6.0, 0.0, 7.0],
                        ],
                        trail_kind: TwinPathTrailKind::Pipe,
                        trail_size: 0.25,
                        passed_texture_url: None,
                        unpassed_texture_url: None,
                        speed: 3.0,
                        playing: true,
                        loop_anim: true,
                        start_frame: 0.0,
                        end_frame: 100.0,
                        ext: Box::new(TwinPathAnimationExt {
                            show_trail: true,
                            closed: true,
                            ..TwinPathAnimationExt::default()
                        }),
                    }),
                    ..TwinSceneNode::default()
                });
            },
        ),
        make_expanded_twin_template(
            ExpandedTwinMeta {
                id: "third-person-collision",
                category: TemplateCategoryKind::Physics,
                preset_id: "3d-whaletwin-third-person",
                name: "第三人称碰撞",
                description: "预置第三人称角色重力碰撞相机与园区障碍物场景，支持 WASD 行走与刚体碰撞检测。",
            },
            CameraPose {
                position: [0.0, 4.0, 10.0],
                target: [0.0, 1.2, 0.0],
            },
            vec![make_3d_layer(
                "碰撞测试场地",
                "3d-ground",
                [0.0, -0.1, 0.0],
                [40.0, 0.2, 40.0],
                [0.22, 0.26, 0.30],
            )],
            vec![make_hud_title(
                "tp-col-title",
                "第三人称角色漫游与物理碰撞",
                "THIRD PERSON COLLISION",
            )],
            |v2| {
                if let Some(cam) = v2.cameras.first_mut() {
                    cam.kind = TwinCameraKind::ThirdPerson;
                    cam.preset_avatar = Some("robot".to_owned());
                    cam.collision = Some(digitaltwin_scene::TwinCameraCollision {
                        enabled: true,
                        ..Default::default()
                    });
                }
                attach_gltf_models(
                    v2,
                    vec![
                        make_gltf_node(
                            "node-tp-pavilion",
                            "测试展亭建筑",
                            "/kits/modellib/glb/buildings/public-pavilion.glb",
                            [0.0, 0.0, -6.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-tp-barrier",
                            "交通路障",
                            "/kits/modellib/glb/traffic-kit/barrier.glb",
                            [-3.0, 0.0, 2.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                        make_gltf_node(
                            "node-tp-bench",
                            "休闲长椅",
                            "/kits/modellib/glb/outdoor/city-bench.glb",
                            [3.5, 0.0, 2.0],
                            [0.0, 0.0, 0.0],
                            [1.0, 1.0, 1.0],
                        ),
                    ],
                );
            },
        ),
        make_expanded_twin_template(
            ExpandedTwinMeta {
                id: "finger-motion-simulation",
                category: TemplateCategoryKind::Physics,
                preset_id: "3d-whaletwin-finger-sim",
                name: "手指模拟仿真",
                description: "五指多关节机械灵巧手运动学层次结构仿真场景，支持逐指节旋转控制与抓取姿态演练。",
            },
            CameraPose {
                position: [5.5, 6.0, 7.5],
                target: [0.0, 1.8, 0.0],
            },
            vec![
                make_3d_layer(
                    "仿真实验台",
                    "3d-ground",
                    [0.0, -0.1, 0.0],
                    [12.0, 0.2, 12.0],
                    [0.14, 0.17, 0.22],
                ),
                make_3d_layer(
                    "机械手掌基座",
                    "3d-equipment",
                    [0.0, 0.9, 0.0],
                    [2.4, 1.8, 0.7],
                    [0.76, 0.80, 0.86],
                ),
                make_3d_layer(
                    "拇指关节",
                    "3d-equipment",
                    [-1.5, 1.4, 0.2],
                    [0.5, 1.2, 0.5],
                    [0.32, 0.72, 0.96],
                ),
                make_3d_layer(
                    "食指关节",
                    "3d-equipment",
                    [-0.8, 2.5, 0.0],
                    [0.42, 1.6, 0.42],
                    [0.32, 0.72, 0.96],
                ),
                make_3d_layer(
                    "中指关节",
                    "3d-equipment",
                    [-0.1, 2.7, 0.0],
                    [0.44, 1.9, 0.44],
                    [0.32, 0.72, 0.96],
                ),
                make_3d_layer(
                    "无名指关节",
                    "3d-equipment",
                    [0.6, 2.5, 0.0],
                    [0.42, 1.65, 0.42],
                    [0.32, 0.72, 0.96],
                ),
                make_3d_layer(
                    "小指关节",
                    "3d-equipment",
                    [1.2, 2.2, 0.0],
                    [0.38, 1.3, 0.38],
                    [0.32, 0.72, 0.96],
                ),
            ],
            vec![make_hud_title(
                "finger-title",
                "灵巧手多关节运动学仿真",
                "ARTICULATED HAND SIMULATION",
            )],
            |_v2| {},
        ),
        // 4. GisMap (+3)
        make_expanded_twin_template(
            ExpandedTwinMeta {
                id: "gis-swipe-comparison",
                category: TemplateCategoryKind::GisMap,
                preset_id: "3d-whaletwin-gis-swipe",
                name: "卷帘示例项目",
                description: "双时相卫星影像与矢量路网 GIS 卷帘对比示例，支持左右分屏对比区域变化。",
            },
            CameraPose {
                position: [0.0, 95.0, 260.0],
                target: [0.0, 0.0, -180.0],
            },
            vec![],
            vec![
                make_hud_title(
                    "swipe-title",
                    "遥感影像时空卷帘对比分析",
                    "GIS IMAGERY SWIPE COMPARISON",
                ),
                make_hud_kpi(
                    "swipe-kpi",
                    "监测变化斑块",
                    "128",
                    "处",
                    "2024 vs 2026",
                    [40.0, 120.0, 320.0, 130.0],
                ),
            ],
            |v2| {
                v2.nodes.push(TwinSceneNode {
                    id: "gis-swipe-left".to_owned(),
                    name: "左卷帘 · 卫星影像".to_owned(),
                    kind: TwinNodeKind::GisImagery,
                    scale: [12.0, 1.0, 12.0],
                    payload: Some(TwinNodePayload::GisImagery {
                        provider: TwinGisImageryProvider::ArcGis,
                        preset_id: None,
                        url_template: Some(
                            "/kits/whaletwin/assets/gis-base-arcgis-120-30.webp".to_owned(),
                        ),
                        wmts_layer: None,
                        wmts_style: None,
                        wmts_tile_matrix_set: None,
                        asset_id: None,
                        projection: TwinGisProjection::WebMercator,
                        max_lod: 18,
                        level0_tiles_x: 1,
                        level0_tiles_y: 1,
                        west_deg: -180.0,
                        south_deg: -85.0,
                        east_deg: 0.0,
                        north_deg: 85.0,
                        opacity: 1.0,
                        brightness: 1.0,
                        contrast: 1.0,
                        hue: 0.0,
                        saturation: 1.0,
                        is_test_imagery: false,
                    }),
                    ..TwinSceneNode::default()
                });
                v2.nodes.push(TwinSceneNode {
                    id: "gis-swipe-right".to_owned(),
                    name: "右卷帘 · 规划底图".to_owned(),
                    kind: TwinNodeKind::GisImagery,
                    scale: [12.0, 1.0, 12.0],
                    payload: Some(TwinNodePayload::GisImagery {
                        provider: TwinGisImageryProvider::UrlTemplate,
                        preset_id: None,
                        url_template: Some(
                            "/kits/whaletwin/assets/gis-base-arcgis-120-30.webp".to_owned(),
                        ),
                        wmts_layer: None,
                        wmts_style: None,
                        wmts_tile_matrix_set: None,
                        asset_id: None,
                        projection: TwinGisProjection::WebMercator,
                        max_lod: 18,
                        level0_tiles_x: 1,
                        level0_tiles_y: 1,
                        west_deg: 0.0,
                        south_deg: -85.0,
                        east_deg: 180.0,
                        north_deg: 85.0,
                        opacity: 0.9,
                        brightness: 0.9,
                        contrast: 1.15,
                        hue: 0.1,
                        saturation: 0.7,
                        is_test_imagery: false,
                    }),
                    ..TwinSceneNode::default()
                });
            },
        ),
        make_2d_board_template(
            "tech-2d-map-demo",
            TemplateCategoryKind::GisMap,
            "科技风2D地图可视化示例",
            "暗夜科技蓝风格二维飞线地图与省域数据联动可视化看板模板。",
            "科技风2D地图示例",
            "board-tech-2d-map",
            vec![
                make_2d_layer(
                    "t2dmap-frame",
                    "科技风边框",
                    WidgetCategory::Media,
                    "media-border",
                    [16.0, 16.0, 1888.0, 1048.0],
                    [0.06, 0.13, 0.24],
                    WidgetConfig::default(),
                ),
                make_hud_title(
                    "t2dmap-title",
                    "全国业务节点科技风 2D 态势图",
                    "TECH 2D GEO DASHBOARD",
                ),
                make_hud_kpi(
                    "t2dmap-kpi-1",
                    "覆盖省级节点",
                    "34",
                    "个",
                    "100% 连通",
                    [48.0, 120.0, 420.0, 140.0],
                ),
                make_2d_layer(
                    "t2dmap-bar",
                    "大区指标排行",
                    WidgetCategory::Chart,
                    "chart-bar",
                    [48.0, 284.0, 420.0, 720.0],
                    [0.22, 0.74, 0.97],
                    WidgetConfig {
                        title: Some("各大区实时调度量".to_owned()),
                        ..WidgetConfig::default()
                    },
                ),
                make_2d_layer(
                    "t2dmap-main",
                    "科技风飞线地图",
                    WidgetCategory::Map,
                    "map-flyline",
                    [496.0, 120.0, 940.0, 884.0],
                    [0.14, 0.62, 0.96],
                    WidgetConfig {
                        title: Some("全国核心节点飞线航路".to_owned()),
                        ..WidgetConfig::default()
                    },
                ),
                make_2d_layer(
                    "t2dmap-line",
                    "流量波峰趋势",
                    WidgetCategory::Chart,
                    "chart-line-smooth",
                    [1464.0, 120.0, 408.0, 884.0],
                    [0.34, 0.82, 0.96],
                    WidgetConfig {
                        title: Some("跨区链路吞吐趋势".to_owned()),
                        ..WidgetConfig::default()
                    },
                ),
            ],
        ),
        make_expanded_twin_template(
            ExpandedTwinMeta {
                id: "realistic-3d-map-demo",
                category: TemplateCategoryKind::GisMap,
                preset_id: "3d-whaletwin-realistic-3d-map",
                name: "写实风3D地图可视化示例",
                description: "融合高程 DEM 山体、写实卫星底图与省市标绘浮层的写实风 3D 地图可视化示例。",
            },
            CameraPose {
                position: [12.0, 14.0, 18.0],
                target: [0.0, 1.0, 0.0],
            },
            vec![make_3d_layer(
                "写实卫星底图",
                "3d-ground",
                [0.0, -0.1, 0.0],
                [48.0, 0.2, 48.0],
                [0.18, 0.28, 0.22],
            )],
            vec![
                make_hud_title(
                    "real3d-title",
                    "写实风省域 3D 地理信息可视化",
                    "REALISTIC 3D MAP DEMO",
                ),
                make_hud_kpi(
                    "real3d-kpi",
                    "生态森林覆盖率",
                    "61.4",
                    "%",
                    "+1.9%",
                    [40.0, 120.0, 320.0, 130.0],
                ),
            ],
            |v2| {
                attach_gltf_models(
                    v2,
                    vec![make_gltf_node(
                        "node-real3d-mtn",
                        "区域山体地形",
                        "/kits/modellib/glb/environment/mountain-a.glb",
                        [0.0, 0.0, 0.0],
                        [0.0, 0.0, 0.0],
                        [1.2, 1.2, 1.2],
                    )],
                );
            },
        ),
        // 5. BiReport (+4)
        make_2d_board_template(
            "bi-crosstab-demo",
            TemplateCategoryKind::BiReport,
            "交叉表格示例",
            "支持行列交叉汇总、区域与季度多维钻取对比的 BI 交叉分析报表模板。",
            "交叉表格示例",
            "board-bi-crosstab",
            vec![
                make_hud_title(
                    "bi-ct-title",
                    "多维区域×季度交叉汇总报表",
                    "BI CROSSTAB PIVOT REPORT",
                ),
                make_hud_kpi(
                    "bi-ct-kpi1",
                    "全国总销售额",
                    "24,680",
                    "万元",
                    "+16.4%",
                    [40.0, 112.0, 440.0, 140.0],
                ),
                make_hud_kpi(
                    "bi-ct-kpi2",
                    "目标达成率",
                    "108.5",
                    "%",
                    "+4.1%",
                    [504.0, 112.0, 440.0, 140.0],
                ),
                make_2d_layer(
                    "bi-ct-table",
                    "区域季度交叉表",
                    WidgetCategory::Suite,
                    "suite-alarm-list",
                    [40.0, 276.0, 1160.0, 760.0],
                    [0.22, 0.74, 0.97],
                    WidgetConfig {
                        title: Some("华东/华南/华北 × Q1-Q4 销售交叉矩阵".to_owned()),
                        text_columns: vec![
                            "大区".to_owned(),
                            "Q1".to_owned(),
                            "Q2".to_owned(),
                            "Q3".to_owned(),
                            "Q4".to_owned(),
                            "合计".to_owned(),
                        ],
                        text_rows: vec![
                            vec![
                                "华东区".to_owned(),
                                "2,140".to_owned(),
                                "2,480".to_owned(),
                                "2,690".to_owned(),
                                "3,120".to_owned(),
                                "10,430".to_owned(),
                            ],
                            vec![
                                "华南区".to_owned(),
                                "1,620".to_owned(),
                                "1,850".to_owned(),
                                "2,010".to_owned(),
                                "2,340".to_owned(),
                                "7,820".to_owned(),
                            ],
                            vec![
                                "华北区".to_owned(),
                                "1,310".to_owned(),
                                "1,490".to_owned(),
                                "1,680".to_owned(),
                                "1,950".to_owned(),
                                "6,430".to_owned(),
                            ],
                        ],
                        ..WidgetConfig::default()
                    },
                ),
                make_2d_layer(
                    "bi-ct-bar",
                    "大区汇总对比图",
                    WidgetCategory::Chart,
                    "chart-bar",
                    [1224.0, 112.0, 656.0, 924.0],
                    [0.22, 0.74, 0.97],
                    WidgetConfig {
                        title: Some("各大区年度汇总对比".to_owned()),
                        ..WidgetConfig::default()
                    },
                ),
            ],
        ),
        make_2d_board_template(
            "bi-inventory-ledger",
            TemplateCategoryKind::BiReport,
            "出入库登记记录表",
            "仓储物流入库、出库、盘点结存台账登记报表，含每日吞吐趋势与库位明细。",
            "出入库登记记录表",
            "board-bi-inventory",
            vec![
                make_hud_title(
                    "bi-inv-title",
                    "智能仓储出入库登记台账",
                    "WAREHOUSE INVENTORY LEDGER",
                ),
                make_hud_kpi(
                    "bi-inv-in",
                    "今日累计入库",
                    "4,820",
                    "件",
                    "+9.2%",
                    [40.0, 112.0, 440.0, 140.0],
                ),
                make_hud_kpi(
                    "bi-inv-out",
                    "今日累计出库",
                    "4,395",
                    "件",
                    "+6.8%",
                    [504.0, 112.0, 440.0, 140.0],
                ),
                make_2d_layer(
                    "bi-inv-table",
                    "出入库登记流水表",
                    WidgetCategory::Suite,
                    "suite-alarm-list",
                    [40.0, 276.0, 1180.0, 760.0],
                    [0.22, 0.74, 0.97],
                    WidgetConfig {
                        title: Some("最新出入库单据明细".to_owned()),
                        text_columns: vec![
                            "单号".to_owned(),
                            "物料名称".to_owned(),
                            "类型".to_owned(),
                            "数量".to_owned(),
                            "库位".to_owned(),
                        ],
                        text_rows: vec![
                            vec![
                                "RK-20261218-01".to_owned(),
                                "伺服电机模组".to_owned(),
                                "入库".to_owned(),
                                "+240".to_owned(),
                                "A03-02".to_owned(),
                            ],
                            vec![
                                "CK-20261218-09".to_owned(),
                                "PLC控制器".to_owned(),
                                "出库".to_owned(),
                                "-120".to_owned(),
                                "B01-05".to_owned(),
                            ],
                            vec![
                                "RK-20261218-14".to_owned(),
                                "工业传感器".to_owned(),
                                "入库".to_owned(),
                                "+560".to_owned(),
                                "C02-01".to_owned(),
                            ],
                        ],
                        ..WidgetConfig::default()
                    },
                ),
                make_2d_layer(
                    "bi-inv-chart",
                    "周出入库趋势",
                    WidgetCategory::Chart,
                    "chart-line-smooth",
                    [1244.0, 112.0, 636.0, 924.0],
                    [0.16, 0.85, 0.62],
                    WidgetConfig {
                        title: Some("近7日出入库吞吐对比".to_owned()),
                        ..WidgetConfig::default()
                    },
                ),
            ],
        ),
        make_2d_board_template(
            "bi-university-analytics",
            TemplateCategoryKind::BiReport,
            "大学师生分析看板",
            "高校教务与科研 BI 分析看板：在校师生规模、院系学科分布、科研经费及就业率统计。",
            "大学师生分析看板",
            "board-bi-university",
            vec![
                make_hud_title(
                    "bi-uni-title",
                    "智慧高校 · 师生结构与学科分析看板",
                    "UNIVERSITY ANALYTICS BI",
                ),
                make_hud_kpi(
                    "bi-uni-stu",
                    "在校学生总数",
                    "32,480",
                    "人",
                    "+3.1%",
                    [40.0, 112.0, 440.0, 140.0],
                ),
                make_hud_kpi(
                    "bi-uni-fac",
                    "专任教师人数",
                    "2,160",
                    "人",
                    "生师比 15:1",
                    [504.0, 112.0, 440.0, 140.0],
                ),
                make_2d_layer(
                    "bi-uni-pie",
                    "学科门类占比",
                    WidgetCategory::Chart,
                    "chart-pie",
                    [40.0, 276.0, 600.0, 760.0],
                    [0.22, 0.74, 0.97],
                    WidgetConfig {
                        title: Some("各院系学生人数分布".to_owned()),
                        ..WidgetConfig::default()
                    },
                ),
                make_2d_layer(
                    "bi-uni-bar",
                    "科研成果趋势",
                    WidgetCategory::Chart,
                    "chart-bar",
                    [664.0, 276.0, 600.0, 760.0],
                    [0.34, 0.82, 0.96],
                    WidgetConfig {
                        title: Some("近五年高水平论文发表量".to_owned()),
                        ..WidgetConfig::default()
                    },
                ),
                make_2d_layer(
                    "bi-uni-table",
                    "重点学院指标表",
                    WidgetCategory::Suite,
                    "suite-alarm-list",
                    [1288.0, 112.0, 592.0, 924.0],
                    [0.22, 0.74, 0.97],
                    WidgetConfig {
                        title: Some("重点学院教学科研考核表".to_owned()),
                        text_columns: vec![
                            "学院".to_owned(),
                            "学生数".to_owned(),
                            "就业率".to_owned(),
                        ],
                        text_rows: vec![
                            vec![
                                "计算机学院".to_owned(),
                                "4,820".to_owned(),
                                "97.4%".to_owned(),
                            ],
                            vec![
                                "智能制造学院".to_owned(),
                                "3,960".to_owned(),
                                "96.8%".to_owned(),
                            ],
                            vec![
                                "经济管理学院".to_owned(),
                                "4,150".to_owned(),
                                "95.2%".to_owned(),
                            ],
                        ],
                        ..WidgetConfig::default()
                    },
                ),
            ],
        ),
        make_2d_board_template(
            "bi-talent-archive-report",
            TemplateCategoryKind::BiReport,
            "人才档案中国式报表",
            "符合国内人事/组织档案规范的中国式复杂网格报表，含人员履历、职称评审与绩效考核明细。",
            "人才档案中国式报表",
            "board-bi-talent",
            vec![
                make_hud_title(
                    "bi-tal-title",
                    "高层次人才档案信息综合登记表",
                    "CHINESE STYLE TALENT ARCHIVE",
                ),
                make_hud_kpi(
                    "bi-tal-total",
                    "在库高层次人才",
                    "1,426",
                    "人",
                    "+11.2%",
                    [40.0, 112.0, 440.0, 140.0],
                ),
                make_hud_kpi(
                    "bi-tal-phd",
                    "博士及正高占比",
                    "64.8",
                    "%",
                    "+2.5%",
                    [504.0, 112.0, 440.0, 140.0],
                ),
                make_2d_layer(
                    "bi-tal-table",
                    "人才档案明细网格表",
                    WidgetCategory::Suite,
                    "suite-alarm-list",
                    [40.0, 276.0, 1220.0, 760.0],
                    [0.22, 0.74, 0.97],
                    WidgetConfig {
                        title: Some("人才档案核心履历与评定登记表".to_owned()),
                        text_columns: vec![
                            "编号".to_owned(),
                            "姓名".to_owned(),
                            "学历/职称".to_owned(),
                            "研究方向".to_owned(),
                            "考核等级".to_owned(),
                        ],
                        text_rows: vec![
                            vec![
                                "RC-001".to_owned(),
                                "张明远".to_owned(),
                                "博士 / 正高级".to_owned(),
                                "数字孪生引擎".to_owned(),
                                "优秀".to_owned(),
                            ],
                            vec![
                                "RC-002".to_owned(),
                                "林思琪".to_owned(),
                                "博士 / 副研究员".to_owned(),
                                "工业大数据".to_owned(),
                                "优秀".to_owned(),
                            ],
                            vec![
                                "RC-003".to_owned(),
                                "陈志强".to_owned(),
                                "硕士 / 高级工程师".to_owned(),
                                "三维图形渲染".to_owned(),
                                "称职".to_owned(),
                            ],
                        ],
                        ..WidgetConfig::default()
                    },
                ),
                make_2d_layer(
                    "bi-tal-pie",
                    "人才梯队结构",
                    WidgetCategory::Chart,
                    "chart-pie",
                    [1284.0, 112.0, 596.0, 924.0],
                    [0.28, 0.78, 0.68],
                    WidgetConfig {
                        title: Some("人才年龄与职称结构分布".to_owned()),
                        ..WidgetConfig::default()
                    },
                ),
            ],
        ),
    ]
}

pub(crate) fn load() -> anyhow::Result<Arc<[ProjectTemplate]>> {
    let mut templates = vec![
        template_blank(),
        template_basic_dashboard(),
        template_bi_report_overview(),
        template_blank_3d(),
        template_blank_gis_3d(),
        template_blank_ground_3d_vehicle(),
        crate::template_smart_factory::template_smart_factory_baked(),
        template_industrial_park(),
        template_warehouse(),
    ];
    templates.extend(official_3d_templates());
    templates.extend(expanded_templates());
    for template in &templates {
        let _ = scene::validate_dtpj(&template.dtpj_snapshot)
            .map_err(|err| anyhow::anyhow!("validate bundled template {}: {err}", template.id))
            .context("validate bundled project template DTPJ")?;
    }
    Ok(templates.into())
}

pub(crate) fn encode_catalog(templates: &[ProjectTemplate]) -> Vec<u8> {
    let mut fbb = FlatBufferBuilder::new();
    let items: Vec<_> = templates
        .iter()
        .map(|tpl| {
            let id = fbb.create_string(&tpl.id);
            let name = fbb.create_string(&tpl.name);
            let description = fbb.create_string(&tpl.description);
            let suggested_name = fbb.create_string(&tpl.suggested_name);
            let dtpj_snapshot = fbb.create_vector(&tpl.dtpj_snapshot);
            ProjectTemplateItem::create(
                &mut fbb,
                &ProjectTemplateItemArgs {
                    id: Some(id),
                    category: tpl.category,
                    name: Some(name),
                    description: Some(description),
                    suggested_name: Some(suggested_name),
                    dtpj_snapshot: Some(dtpj_snapshot),
                },
            )
        })
        .collect();
    let items_vec = fbb.create_vector(&items);
    let catalog = ProjectTemplateCatalogMsg::create(
        &mut fbb,
        &ProjectTemplateCatalogMsgArgs {
            templates: Some(items_vec),
        },
    );
    let env = ProjectCatalogEnvelope::create(
        &mut fbb,
        &ProjectCatalogEnvelopeArgs {
            kind: CatalogMessageKind::TemplateCatalog,
            template_catalog: Some(catalog),
            ..Default::default()
        },
    );
    finish_project_catalog_envelope_buffer(&mut fbb, env);
    fbb.finished_data().to_vec()
}

pub(crate) async fn list(State(state): State<AppState>) -> Response {
    scene::fb_response(encode_catalog(&state.templates))
}

#[cfg(test)]
mod tests {
    use super::{encode_catalog, load};
    use crate::project_catalog_generated::{
        CatalogMessageKind, project_catalog_envelope_buffer_has_identifier,
        root_as_project_catalog_envelope_with_opts,
    };
    use crate::scene;

    #[test]
    fn bundled_templates_build_valid_dtpj_and_dtpc_without_json() {
        let templates = load().expect("bundled templates must validate cleanly");
        assert_eq!(templates.len(), 47);
        assert!(
            templates
                .iter()
                .any(|t| t.id == "starter-onboarding-tutorial"),
            "starter-onboarding-tutorial template must exist"
        );

        let dtpc = encode_catalog(&templates);
        assert!(project_catalog_envelope_buffer_has_identifier(&dtpc));
        let env =
            root_as_project_catalog_envelope_with_opts(&scene::dtpc_verifier_options(), &dtpc)
                .expect("valid DTPC catalog");
        assert_eq!(env.kind(), CatalogMessageKind::TemplateCatalog);
        let items = env
            .template_catalog()
            .and_then(|c| c.templates())
            .expect("templates vector");
        assert_eq!(items.len(), templates.len());
        let mut seen_categories = std::collections::HashSet::new();
        for item in items {
            seen_categories.insert(item.category().0);
            scene::validate_dtpj(item.dtpj_snapshot().bytes()).expect("valid template DTPJ");
        }
        for expected in [
            crate::project_catalog_generated::TemplateCategoryKind::Visualization.0,
            crate::project_catalog_generated::TemplateCategoryKind::Twin.0,
            crate::project_catalog_generated::TemplateCategoryKind::Physics.0,
            crate::project_catalog_generated::TemplateCategoryKind::GisMap.0,
            crate::project_catalog_generated::TemplateCategoryKind::BiReport.0,
        ] {
            assert!(
                seen_categories.contains(&expected),
                "expected template category {expected} in catalog"
            );
        }

        let blank_tpl = templates
            .iter()
            .find(|t| t.id == "blank-3d")
            .expect("blank-3d template must exist");
        let blank_pkg =
            scene::validate_dtpj(&blank_tpl.dtpj_snapshot).expect("decode blank-3d dtpj");
        let first_board = blank_pkg.boards().get(0);
        let decoded_cd = scene::validate_dtcd(first_board.canvas_snapshot().bytes())
            .expect("decode blank-3d dtcd");
        let blank_doc = decoded_cd
            .document
            .active_board
            .layers
            .first()
            .and_then(|l| l.twin_scene.as_ref())
            .and_then(|ts| ts.twin_scene_doc.clone())
            .expect("blank-3d embedded twin_scene_doc");
        let ss = &blank_doc.scene_settings;
        assert!(!ss.axis_helper);
        assert_eq!(ss.background.as_deref(), Some("#0d192b"));
        assert_eq!(ss.main_camera_id.as_deref(), Some("cam-main"));
        assert!(!ss.grid.enabled);
        assert_eq!(ss.grid.size, 100.0);
        assert_eq!(ss.grid.step, 5.0);
        assert_eq!(ss.day_night.hour, 8.0);
        assert_eq!(ss.day_night.cycle_minutes, 60.0);
        assert_eq!(ss.day_night.timezone, 8);
        assert!((ss.world_origin.lon - 120.0).abs() < 1e-6);
        assert!((ss.world_origin.lat - 30.28).abs() < 1e-6);
        assert!((ss.world_origin.alt - 5.1).abs() < 1e-6);
        assert_eq!(ss.world_origin.presets.len(), 1);
        assert_eq!(ss.world_origin.presets[0].name, "位置1");
        assert_eq!(
            ss.quality.warmup_file.as_deref(),
            Some("resources/warmup-bj4vctz3bxbo.bin")
        );
        assert!(!ss.compass.scale_compensation);
        assert_eq!(ss.light3d.min_gpu_score, 0);
        assert_eq!(ss.light3d.cache_bytes, 512);
        assert_eq!(ss.quality.msaa_samples, 4);
        assert!(ss.quality.preload_volumetric_light);
        assert_eq!(
            ss.post_process.tone_mapping,
            super::TwinToneMappingKind::Aces
        );
        assert_eq!(ss.post_process.vignette.weight, 10.0);
        assert!((ss.post_process.dithering.intensity - 0.12).abs() < 1e-5);
        assert_eq!(ss.post_process.bloom.weight, 1.0);
        assert_eq!(ss.post_process.bloom.texture_ratio, 1.0);
        assert!((ss.post_process.bloom.kernel - 0.3).abs() < 1e-5);
        assert_eq!(ss.post_process.glow.intensity, 1.0);
        assert_eq!(ss.post_process.ssr.strength, 5.0);
        assert_eq!(ss.post_process.ssr.attenuation, 1.0);
        assert!((ss.post_process.ssr.blur_strength - 0.03).abs() < 1e-5);
        assert_eq!(ss.post_process.ao.ssao_radius, 1.0);
        assert_eq!(ss.post_process.ao.gtao_max_distance, 10.0);
        assert_eq!(ss.post_process.ao.gtao_max_pixel, 10.0);
        assert_eq!(ss.post_process.ao.gtao_dark_factor, 1.0);
        assert_eq!(ss.post_process.ao.gtao_steps, 6);
        assert_eq!(ss.post_process.motion_blur.strength, 1.0);
        assert_eq!(ss.post_process.motion_blur.samples, 32);
        assert_eq!(ss.post_process.dof.factor, 10.0);
        assert_eq!(ss.post_process.dof.focus_distance, 2000.0);
        assert_eq!(ss.post_process.heat_distortion.strength, 1.0);
        assert_eq!(ss.post_process.heat_distortion.frequency, 1.0);
        let gis_tpl = templates
            .iter()
            .find(|t| t.id == "blank-gis-3d")
            .expect("blank-gis-3d template must exist");
        assert_eq!(gis_tpl.name, "GIS空项目");
        let gis_pkg =
            scene::validate_dtpj(&gis_tpl.dtpj_snapshot).expect("decode blank-gis-3d dtpj");
        let gis_board = gis_pkg.boards().get(0);
        let gis_cd = scene::validate_dtcd(gis_board.canvas_snapshot().bytes())
            .expect("decode blank-gis-3d dtcd");
        let gis_doc = gis_cd
            .document
            .active_board
            .layers
            .first()
            .and_then(|l| l.twin_scene.as_ref())
            .and_then(|ts| ts.twin_scene_doc.clone())
            .expect("blank-gis-3d embedded twin_scene_doc");
        assert!(!gis_doc.scene_settings.axis_helper);
        assert_eq!(gis_doc.scene_settings.quality.msaa_samples, 4);
        assert_eq!(
            gis_doc.scene_settings.post_process.tone_mapping,
            super::TwinToneMappingKind::Aces
        );
        assert!(!gis_doc.scene_settings.compass.scale_compensation);
        assert!(gis_doc.nodes.iter().any(|n| n.id == "gis-imagery-arcgis"));

        let sky = &blank_doc.sky;
        assert_eq!(sky.sky_color.as_deref(), Some("#0d192b"));
        assert_eq!(sky.lens_flare_intensity, 0.0);
        assert!((sky.sun.intensity - 1.8).abs() < 1e-5);
        assert_eq!(sky.sun.azimuth_deg, 0.0);
        assert!(sky.sun.atmosphere_tint);
        assert_eq!(sky.sun.shadow_resolution, 4096);
        assert!((sky.sun.shadow_bias - 0.000_005).abs() < 1e-8);
        assert!((sky.sun.shadow_normal_bias - 0.000_1).abs() < 1e-7);
        assert_eq!(sky.sun.spatial_size_m, 100.0);
        assert_eq!(sky.sun.max_building_height, 100.0);
        assert!((sky.ambient.intensity - 0.1).abs() < 1e-5);
        assert_eq!(sky.ambient.top_color, "#ffffff");
        assert_eq!(sky.ambient.bottom_color, "#222222");
        assert_eq!(sky.ibl.reflection_intensity, 1.0);
        assert_eq!(sky.ibl.diffuse_intensity, 1.0);
        assert_eq!(sky.ibl.rotation_deg, 0.0);
        assert_eq!(sky.atmosphere.ground_color, "#0f1d33");
        assert!(sky.atmosphere.aerial_perspective);
        assert_eq!(sky.atmosphere.multi_scattering, 1.0);
        assert_eq!(sky.atmosphere.rayleigh_scale, 1.0);
        assert!((sky.atmosphere.rayleigh_exponent - 8.0).abs() < 1e-5);
        assert_eq!(sky.atmosphere.mie_scale, 1.0);
        assert!((sky.atmosphere.mie_exponent - 1.2).abs() < 1e-5);
        assert!((sky.atmosphere.anisotropy - 0.8).abs() < 1e-5);
        assert!(!sky.clouds.enabled);
        assert_eq!(sky.clouds.quality, super::TwinCloudQuality::Low);
        assert_eq!(sky.clouds.altitude_m, 1_500.0);
        assert_eq!(sky.clouds.thickness_m, 4_000.0);
        assert!((sky.clouds.density - 0.335).abs() < 1e-5);
        assert!((sky.clouds.coverage - 0.538).abs() < 1e-5);
        assert_eq!(sky.clouds.repeat, 3.0);
        assert_eq!(sky.clouds.erosion_strength, 1.0);
        assert_eq!(sky.clouds.erosion_repeat, 75.0);
        assert!(!sky.fog.enabled);
        assert_eq!(sky.fog.color, "#6a87a8");
        assert_eq!(sky.fog.density, 0.0);
        assert_eq!(sky.fog.height_falloff, 10.0);
        assert_eq!(sky.fog.height_offset, 0.0);
        assert_eq!(sky.fog.max_opacity, 1.0);
        assert_eq!(sky.fog.start_distance, 0.0);
        assert_eq!(sky.fog.end_distance, 0.0);
        assert_eq!(sky.fog.max_view_altitude_m, 65_536.0);

        let cam = blank_doc.cameras.first().expect("blank-3d main camera");
        assert_eq!(cam.id, "cam-main");
        assert_eq!(cam.name, "鸟瞰相机");
        assert_eq!(cam.pose.position, [0.0, 12.0, 30.0]);
        assert_eq!(cam.pose.target, [0.0, 0.0, -16.5]);
        assert_eq!(cam.near, 1.0);
        assert_eq!(cam.far, 5_000.0);
        assert_eq!(cam.limits.min_radius, 1.0);
        assert_eq!(cam.limits.max_radius, 10_000_000.0);
        assert_eq!(cam.limits.min_beta_deg, 1.0);
        assert_eq!(cam.limits.max_beta_deg, 85.0);

        let ground_mat = blank_doc
            .materials
            .first()
            .expect("blank-3d ground material");
        assert_eq!(ground_mat.id, "mat-ground-default");
        assert_eq!(ground_mat.name, "平面材质");
        let ground_pbr = ground_mat.pbr.as_ref().expect("ground pbr config");
        assert!((ground_pbr.ior - 1.51).abs() < 1e-5);
        assert_eq!(
            ground_pbr.albedo_texture_url.as_deref(),
            Some("resources/Group 2.p_13.di")
        );
        assert_eq!(ground_pbr.albedo_uv_scale, [100.0, 100.0]);
        assert!((ground_pbr.roughness - 0.88).abs() < 1e-5);
        assert_eq!(ground_pbr.metallic, 0.0);

        let node_ids: Vec<&str> = blank_doc.nodes.iter().map(|n| n.id.as_str()).collect();
        assert_eq!(
            node_ids,
            vec![
                "group-models",
                "group-shapes",
                "node-ground-default",
                "group-plotting"
            ]
        );
    }

    #[test]
    fn blank_ground_3d_vehicle_template_matches_shanhaibi_hierarchy_pbr_path_and_popup() {
        let templates = load().expect("bundled templates must validate cleanly");
        let tpl = templates
            .iter()
            .find(|t| t.id == "blank-ground-3d-vehicle")
            .expect("blank-ground-3d-vehicle template must exist");
        assert_eq!(tpl.name, "空白地面3D场景");
        assert_eq!(tpl.suggested_name, "我的空白地面3D场景");

        let decoded = scene::validate_dtpj(&tpl.dtpj_snapshot).expect("decode vehicle dtpj");
        let first_board = decoded.boards().get(0);
        let board_doc = scene::validate_dtcd(first_board.canvas_snapshot().bytes())
            .expect("decode vehicle board dtcd");
        assert_eq!(board_doc.document.active_board.layers.len(), 6);

        let popup_root = board_doc
            .document
            .active_board
            .layers
            .iter()
            .find(|l| l.id == "popup-vehicle-info")
            .expect("popup-vehicle-info layer");
        assert!(popup_root.hidden, "popup must be hidden on 2D artboard");
        assert_eq!(
            popup_root.style.panel_background_media_key.as_deref(),
            Some("resources/图层 2.p_1699965077628.di")
        );
        let popup_children: Vec<&str> = board_doc
            .document
            .active_board
            .layers
            .iter()
            .filter(|l| l.parent_id.as_deref() == Some("popup-vehicle-info"))
            .map(|l| l.id.as_str())
            .collect();
        assert_eq!(
            popup_children,
            vec![
                "popup-vehicle-icon",
                "popup-vehicle-title",
                "popup-vehicle-passengers",
                "popup-vehicle-plate"
            ]
        );

        let twin_doc = board_doc
            .document
            .active_board
            .layers
            .first()
            .and_then(|l| l.twin_scene.as_ref())
            .and_then(|b| b.twin_scene_doc.as_ref())
            .expect("embedded twin_scene_doc");
        // 1 ground material + 11 car PBR materials = 12 materials.
        assert_eq!(twin_doc.materials.len(), 12);
        assert_eq!(
            twin_doc.scene_settings.post_process.tone_mapping,
            digitaltwin_scene::TwinToneMappingKind::Aces
        );
        assert!((twin_doc.sky.sun.intensity - 10.0).abs() < 1e-4);
        assert!((twin_doc.sky.sun.azimuth_deg - 11.0).abs() < 1e-4);

        // Wheel animation nodes must be unlocked and play full 30-frame 1.0s clips smoothly.
        for anim_id in ["node-hatchback-anim-front", "node-hatchback-anim-rear"] {
            let anim = twin_doc
                .nodes
                .iter()
                .find(|n| n.id == anim_id)
                .expect("wheel anim node");
            assert!(
                !matches!(
                    anim.extra_props.get("locked"),
                    Some(digitaltwin_scene::TwinPropValue::Bool(true))
                ),
                "{anim_id} must not be locked"
            );
            assert_eq!(
                anim.extra_props.get("animation-subframes"),
                Some(&digitaltwin_scene::TwinPropValue::Bool(false))
            );
        }

        // Inline body group must be `内联库模型节点`, and primitive leaves must be `内联库高性能模型`.
        let body_group = twin_doc
            .nodes
            .iter()
            .find(|n| n.id == "node-hatchback-body")
            .expect("车身 group");
        assert_eq!(
            body_group.extra_props.get("inlineMeshKind"),
            Some(&digitaltwin_scene::TwinPropValue::Str(
                "inline-library-model".to_owned()
            ))
        );
        let prim0 = twin_doc
            .nodes
            .iter()
            .find(|n| n.id == "node-hatchback-prim-0")
            .expect("车身_primitive0 leaf");
        assert_eq!(
            prim0.extra_props.get("kitPieceType"),
            Some(&digitaltwin_scene::TwinPropValue::Str(
                "inline-library-mesh".to_owned()
            ))
        );
        assert_eq!(
            prim0.extra_props.get("inlineMeshKind"),
            Some(&digitaltwin_scene::TwinPropValue::Str(
                "inline-library-highperf".to_owned()
            ))
        );
        let car_node = twin_doc
            .nodes
            .iter()
            .find(|n| n.id == "node-hatchback-1")
            .expect("俩厢车白1 node");
        let popup = car_node.popup.as_ref().expect("car popup binding");
        assert!(popup.enabled);
        assert_eq!(popup.panel_uid.as_deref(), Some("popup-vehicle-info"));
        assert_eq!(popup.size, [20.0, 10.0]);
        assert_eq!(popup.offset, [0.0, 10.0, 0.0]);

        let path_node = twin_doc
            .nodes
            .iter()
            .find(|n| n.id == "node-hatchback-path-1")
            .expect("路径动画1 node");
        match path_node.payload.as_ref() {
            Some(digitaltwin_scene::TwinNodePayload::PathAnimation {
                target_node_id,
                waypoints,
                trail_size,
                speed,
                playing,
                loop_anim,
                ext,
                ..
            }) => {
                assert_eq!(target_node_id, "node-hatchback-1");
                assert_eq!(waypoints.len(), 8);
                assert!((trail_size - 0.4).abs() < 1e-4);
                assert!((speed - 4.0).abs() < 1e-4);
                assert!(*playing && *loop_anim);
                assert!(ext.show_trail && ext.closed);
            }
            other => panic!("expected PathAnimation payload, got {other:?}"),
        }
    }
}
