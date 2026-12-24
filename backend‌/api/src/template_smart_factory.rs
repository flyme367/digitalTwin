//! Bundled multi-board project template replicating the baked 3D Smart Factory digital twin
//! (`BV1Vo8QzcEW5`): Dark HUD panorama, Day white-model panorama, Dark clean viewport, and
//! Tank Farm drill-down sub-scene.

use std::collections::BTreeMap;

use digitaltwin_scene::{
    BackgroundFillMode, BoardLayerStack, BoardSettings, CameraPose, CanvasDocument, LayerNode,
    SceneView, TextAlign, TwinAlphaBlendMode, TwinAntiAliasingMode, TwinCameraDef, TwinCameraKind,
    TwinCameraLimits, TwinCameraPresetView, TwinEmitterShape, TwinExposureMode, TwinIblSource,
    TwinInteractionRule, TwinMaterialDef, TwinMaterialKind, TwinNodeKind, TwinNodePayload,
    TwinParticleSystemExt, TwinPathAnimationExt, TwinPathTrailKind, TwinPbrMaterialConfig,
    TwinPropValue, TwinSceneDocument, TwinSceneNode, TwinSceneSettings, TwinSkySettings,
    TwinSkyType, TwinToneMappingKind, TwinTransparencyMode, WidgetCategory, WidgetConfig,
};
use serde_json::{Value, json};

use crate::{
    project_catalog_generated::TemplateCategoryKind,
    scene,
    templates::{
        ProjectTemplate, make_2d_layer, make_3d_layer, make_builtin_group_props, wrap_board_doc,
    },
};

// Saved projects keep their embedded model URLs. Only new boards use the new bake.
const ASSET_ROOT: &str = "/kits/smart-factory/v2";
const HUD_ROOT: &str = "/kits/smart-factory";
const FACTORY_FOV: f32 = 16.05;
const TANK_FOV: f32 = 23.4;

const BOARD_DARK_HUD: &str = "board-dark-hud";
const BOARD_DAY_HUD: &str = "board-day-hud";
const BOARD_DARK_CLEAN: &str = "board-dark-clean";
const BOARD_TANK_FARM: &str = "board-tank-farm";

#[derive(Clone, Copy, PartialEq, Eq)]
enum FactoryTheme {
    Dark,
    Day,
}

struct KpiSpec<'a> {
    label: &'a str,
    value: &'a str,
    unit: &'a str,
    trend: &'a str,
}

struct HudBoardData<'a> {
    subtitle: &'a str,
    unit_id: &'a str,
    chart_prefix: &'a str,
    rank_title: &'a str,
    rank_cols: &'a [&'a str],
    rank_col_x: &'a [f32],
    rank_rows: &'a [&'a [&'a str]],
    area_title: &'a str,
    kpi_l1_val: &'a str,
    kpi_l1_sub: &'a str,
    kpi_l2_val: &'a str,
    kpi_l2_sub: &'a str,
    bar_title: &'a str,
    kpi_r1: KpiSpec<'a>,
    kpi_r2: KpiSpec<'a>,
    log_title: &'a str,
    log_cols: &'a [&'a str],
    log_col_x: &'a [f32],
    log_rows: &'a [&'a [&'a str]],
    line_title: &'a str,
    gauge_title: &'a str,
    gauge_tag: &'a str,
    gauge_v1: &'a str,
    gauge_v2: &'a str,
    kpi_r3: KpiSpec<'a>,
    kpi_r4: KpiSpec<'a>,
}

const HUD_DATA_DARK: HudBoardData<'static> = HudBoardData {
    subtitle: "3D BAKED DIGITAL TWIN CONTROL SYSTEM",
    unit_id: "ID-9527-SJX",
    chart_prefix: "dark",
    rank_title: "装置运行排行",
    rank_cols: &["单元", "负荷", "变化", "状态"],
    rank_col_x: &[6.0, 92.0, 166.0, 232.0],
    rank_rows: &[
        &["冷却塔 #1", "27,700", "+2.4%", "正常"],
        &["冷却塔 #2", "31,420", "+4.8%", "高负荷"],
        &["精馏塔 A", "25,860", "-0.6%", "正常"],
        &["西区管廊", "24,910", "+1.2%", "正常"],
        &["球罐区 B", "22,380", "+0.9%", "正常"],
        &["东区仓储", "19,640", "-1.1%", "待检"],
    ],
    area_title: "能耗与换热趋势",
    kpi_l1_val: "427",
    kpi_l1_sub: "循环水 m³/h",
    kpi_l2_val: "639",
    kpi_l2_sub: "蒸汽出力 t/h",
    bar_title: "机组负荷统计",
    kpi_r1: KpiSpec {
        label: "运行效率",
        value: "92",
        unit: "%",
        trend: "+0.8% 较昨日",
    },
    kpi_r2: KpiSpec {
        label: "瞬时能耗",
        value: "5.6",
        unit: "MWh",
        trend: "-1.4% 较昨日",
    },
    log_title: "工艺监控日志",
    log_cols: &["时间", "点位", "读数"],
    log_col_x: &[6.0, 68.0, 202.0],
    log_rows: &[
        &["09:01", "冷却塔#2 出口", "68.4°C"],
        &["09:00", "球罐 T-03 液位", "42.0%"],
        &["08:58", "主门岗车辆#04", "入园"],
        &["08:55", "西区管廊压力", "1.82 MPa"],
    ],
    line_title: "管网压力与温升曲线",
    gauge_title: "储罐区安全余量",
    gauge_tag: "OK",
    gauge_v1: "74%",
    gauge_v2: "61%",
    kpi_r3: KpiSpec {
        label: "在线设备",
        value: "375",
        unit: "台",
        trend: "100% 在线",
    },
    kpi_r4: KpiSpec {
        label: "物流车次",
        value: "499",
        unit: "次",
        trend: "+12 较昨日",
    },
};

const HUD_DATA_DAY: HudBoardData<'static> = HudBoardData {
    subtitle: "DAY SHIFT ARCHITECTURAL DIGITAL TWIN",
    unit_id: "ID-1890F2X",
    chart_prefix: "day",
    rank_title: "日班装置排行",
    rank_cols: &["单元", "负荷", "变化", "状态"],
    rank_col_x: &[6.0, 92.0, 166.0, 232.0],
    rank_rows: &[
        &["冷却塔 #2", "34,180", "+5.2%", "高负荷"],
        &["冷却塔 #1", "30,940", "+3.1%", "正常"],
        &["精馏塔 A", "28,520", "+1.4%", "正常"],
        &["西区管廊", "26,430", "+0.7%", "正常"],
        &["球罐区 B", "24,110", "-0.4%", "正常"],
        &["东区仓储", "21,880", "+1.8%", "正常"],
    ],
    area_title: "日班换热与出力",
    kpi_l1_val: "512",
    kpi_l1_sub: "循环水 m³/h",
    kpi_l2_val: "718",
    kpi_l2_sub: "蒸汽出力 t/h",
    bar_title: "日班负荷分布",
    kpi_r1: KpiSpec {
        label: "运行效率",
        value: "96",
        unit: "%",
        trend: "+2.1% 较昨日",
    },
    kpi_r2: KpiSpec {
        label: "瞬时能耗",
        value: "6.8",
        unit: "MWh",
        trend: "+0.6% 较昨日",
    },
    log_title: "工艺监控日志",
    log_cols: &["时间", "点位", "读数"],
    log_col_x: &[6.0, 68.0, 202.0],
    log_rows: &[
        &["14:22", "精馏塔 A 塔顶", "112.6°C"],
        &["14:19", "主门岗车辆#11", "出园"],
        &["14:14", "东区管廊流量", "512 m³/h"],
        &["14:08", "冷却塔#1 补水", "正常"],
    ],
    line_title: "管网压力与温升曲线",
    gauge_title: "储罐区安全余量",
    gauge_tag: "GOOD",
    gauge_v1: "81%",
    gauge_v2: "68%",
    kpi_r3: KpiSpec {
        label: "在线设备",
        value: "392",
        unit: "台",
        trend: "99.5% 在线",
    },
    kpi_r4: KpiSpec {
        label: "物流车次",
        value: "614",
        unit: "次",
        trend: "+28 较昨日",
    },
};

const HUD_DATA_TANK_FARM: HudBoardData<'static> = HudBoardData {
    subtitle: "TANK FARM TELEMETRY & LIQUID LEVEL",
    unit_id: "ID-9527-TF3",
    chart_prefix: "tf",
    rank_title: "储罐液位监测",
    rank_cols: &["罐号", "液位", "压力", "状态"],
    rank_col_x: &[6.0, 88.0, 162.0, 232.0],
    rank_rows: &[
        &["立罐 T-01", "38.2%", "0.42 MPa", "正常"],
        &["立罐 T-02", "65.0%", "0.68 MPa", "进料"],
        &["立罐 T-03", "41.5%", "0.45 MPa", "正常"],
        &["立罐 T-04", "54.0%", "0.91 MPa", "高负荷"],
        &["球罐 S-03", "44.0%", "1.46 MPa", "高温"],
        &["卧罐 B-01", "72.4%", "0.52 MPa", "正常"],
    ],
    area_title: "储罐进出料流量",
    kpi_l1_val: "184",
    kpi_l1_sub: "进料 m³/h",
    kpi_l2_val: "162",
    kpi_l2_sub: "出料 m³/h",
    bar_title: "罐组容积分布",
    kpi_r1: KpiSpec {
        label: "储罐利用率",
        value: "88",
        unit: "%",
        trend: "+1.6% 较昨日",
    },
    kpi_r2: KpiSpec {
        label: "泵组能耗",
        value: "2.4",
        unit: "MWh",
        trend: "-0.9% 较昨日",
    },
    log_title: "储罐告警日志",
    log_cols: &["时间", "点位", "读数"],
    log_col_x: &[6.0, 68.0, 202.0],
    log_rows: &[
        &["09:04", "立罐 T-04 标定", "54.0%"],
        &["09:02", "球罐 S-03 液位", "44.0%"],
        &["08:59", "输料蓝管流速", "1.4 m/s"],
        &["08:56", "装卸槽车#02", "就位"],
    ],
    line_title: "液位与管压曲线",
    gauge_title: "重点罐实时液位",
    gauge_tag: "LIVE",
    gauge_v1: "65%",
    gauge_v2: "54%",
    kpi_r3: KpiSpec {
        label: "在线储罐",
        value: "48",
        unit: "座",
        trend: "100% 在线",
    },
    kpi_r4: KpiSpec {
        label: "今日装卸",
        value: "126",
        unit: "批",
        trend: "+9 较昨日",
    },
};

fn str_prop(val: &str) -> TwinPropValue {
    TwinPropValue::Str(val.to_owned())
}

fn str_list_prop(vals: &[&str]) -> TwinPropValue {
    TwinPropValue::StrList(vals.iter().map(|s| (*s).to_owned()).collect())
}

fn make_group(id: &str, name: &str, role: &str, children: Vec<String>) -> TwinSceneNode {
    TwinSceneNode {
        id: id.to_owned(),
        name: name.to_owned(),
        kind: TwinNodeKind::TransformGroup,
        visible: true,
        selectable: false,
        children,
        extra_props: make_builtin_group_props(role),
        ..TwinSceneNode::default()
    }
}

fn make_postfx_config_node(id: &str, theme: FactoryTheme) -> TwinSceneNode {
    let mut props = BTreeMap::new();
    props.insert("ssrMinRoughness".to_owned(), TwinPropValue::Float(0.0));
    props.insert(
        "ssrMaxRoughness".to_owned(),
        // Only polished roofs and pads use the deterministic reflection path.
        // Keep the broad, rough road out of the single-ray GGX pass.
        TwinPropValue::Float(if theme == FactoryTheme::Dark {
            0.10
        } else {
            0.08
        }),
    );
    // Light, scene-local edge recovery after AA. HUD text and charts are composited separately.
    props.insert(
        "casStrength".to_owned(),
        TwinPropValue::Float(if theme == FactoryTheme::Dark {
            0.32
        } else {
            0.23
        }),
    );
    TwinSceneNode {
        id: id.to_owned(),
        name: "画面后处理配置".to_owned(),
        parent_id: Some("group-models".to_owned()),
        kind: TwinNodeKind::TransformGroup,
        visible: true,
        selectable: false,
        extra_props: props,
        ..TwinSceneNode::default()
    }
}

fn make_hud_blur_node(id: &str, theme: FactoryTheme, is_tank_farm: bool) -> TwinSceneNode {
    let mut props = BTreeMap::new();
    props.insert("kitPieceType".to_owned(), str_prop("hud-edge-blur"));
    props.insert("edgeBlurLeft".to_owned(), TwinPropValue::Float(0.199));
    props.insert("edgeBlurRight".to_owned(), TwinPropValue::Float(0.211));
    props.insert("edgeBlurTop".to_owned(), TwinPropValue::Float(0.0));
    props.insert("edgeBlurRadiusPx".to_owned(), TwinPropValue::Float(1.35));
    match theme {
        FactoryTheme::Dark => {
            props.insert(
                "edgeBlurTint".to_owned(),
                str_prop(if is_tank_farm { "#061020" } else { "#060918" }),
            );
            props.insert(
                "edgeBlurAlpha".to_owned(),
                TwinPropValue::Float(if is_tank_farm { 0.68 } else { 0.70 }),
            );
        }
        FactoryTheme::Day => {
            props.insert("edgeBlurTint".to_owned(), str_prop("#cdd0d5"));
            props.insert("edgeBlurAlpha".to_owned(), TwinPropValue::Float(0.50));
        }
    }
    TwinSceneNode {
        id: id.to_owned(),
        name: "边缘毛玻璃蒙版".to_owned(),
        parent_id: Some("group-models".to_owned()),
        kind: TwinNodeKind::TransformGroup,
        visible: true,
        selectable: false,
        extra_props: props,
        ..TwinSceneNode::default()
    }
}

#[allow(clippy::too_many_arguments)]
fn make_smoke_emitter(
    id: &str,
    name: &str,
    pos: [f32; 3],
    emit_rate: u32,
    min_size: f32,
    max_size: f32,
    min_life: f32,
    max_life: f32,
    drift_x: f32,
    gravity_y: f32,
    color_start: &str,
    size_steps: &[&str],
    color_steps: &[&str],
    is_dark: bool,
) -> TwinSceneNode {
    let mut props = BTreeMap::new();
    props.insert("kitPieceType".to_owned(), str_prop("particle-system"));
    props.insert(
        "presetId".to_owned(),
        str_prop("3d-fx-particle-white-smoke"),
    );
    props.insert("sizeGradientSteps".to_owned(), str_list_prop(size_steps));
    props.insert("useColorGradient".to_owned(), TwinPropValue::Bool(true));
    props.insert("colorGradientSteps".to_owned(), str_list_prop(color_steps));
    TwinSceneNode {
        id: id.to_owned(),
        name: name.to_owned(),
        parent_id: Some("group-effects".to_owned()),
        kind: TwinNodeKind::ParticleSystem,
        visible: true,
        selectable: false,
        position: pos,
        cast_shadows: false,
        receive_shadows: false,
        payload: Some(TwinNodePayload::ParticleSystem {
            use_gpu: false,
            capacity: 360,
            texture_url: Some(format!("{ASSET_ROOT}/textures/smoke_puff.png")),
            update_speed: 0.018,
            gravity: [drift_x, gravity_y, -0.32],
            // A lower night emission rate keeps the white plume localized above the outlet.
            blend_mode: TwinAlphaBlendMode::Add,
            emitter_shape: TwinEmitterShape::Hemisphere,
            emit_rate,
            min_power: if is_dark { 0.45 } else { 1.4 },
            max_power: if is_dark { 1.05 } else { 2.8 },
            min_size,
            max_size,
            min_life,
            max_life,
            color_start: color_start.to_owned(),
            color_end: if is_dark {
                "#e6eef800".to_owned()
            } else {
                "#ffffff00".to_owned()
            },
            fluid_render: false,
            ext: Box::new(TwinParticleSystemExt {
                particle_role: 0,
                emitting: true,
                noise_strength: [0.95, 0.30, 0.95],
                cone_radius: 0.78,
                cone_angle: 22.0,
                pre_warm_cycles: 120,
                min_initial_rotation: 0.0,
                max_initial_rotation: std::f32::consts::TAU,
                is_billboard_based: true,
                billboard_mode: "always".to_owned(),
                color_dead: if is_dark {
                    "#ccd8e800".to_owned()
                } else {
                    "#ffffff00".to_owned()
                },
                ..TwinParticleSystemExt::default()
            }),
        }),
        extra_props: props,
        ..TwinSceneNode::default()
    }
}

fn make_moving_truck(
    id: &str,
    name: &str,
    glb_file: &str,
    waypoints: Vec<[f32; 3]>,
    speed: f32,
    scale: f32,
    curve_smooth: f32,
) -> (TwinSceneNode, TwinSceneNode) {
    let start_pos = waypoints.first().copied().unwrap_or([0.0, 0.0, 0.0]);
    let path_id = format!("{id}-path");
    let mut truck_props = BTreeMap::new();
    truck_props.insert("kitPieceType".to_owned(), str_prop("gltf"));
    let truck = TwinSceneNode {
        id: id.to_owned(),
        name: name.to_owned(),
        parent_id: Some("group-vehicles".to_owned()),
        kind: TwinNodeKind::GltfModel,
        visible: true,
        selectable: false,
        highlight_on_pick: false,
        position: start_pos,
        scale: [scale, scale, scale],
        cast_shadows: true,
        receive_shadows: true,
        children: vec![path_id.clone()],
        payload: Some(TwinNodePayload::GltfModel {
            model_url: format!("{ASSET_ROOT}/{glb_file}"),
            show_sub_elements: true,
            clipping_enabled: false,
            clipping_normal: [0.0, 1.0, 0.0],
            clipping_distance: 0.0,
            animation_clips: Vec::new(),
            active_clip: None,
        }),
        extra_props: truck_props,
        ..TwinSceneNode::default()
    };

    let mut path_props = BTreeMap::new();
    path_props.insert("kitPieceType".to_owned(), str_prop("path-animation-v2"));
    path_props.insert("enable".to_owned(), TwinPropValue::Bool(true));
    path_props.insert("targetNodeId".to_owned(), str_prop(id));
    path_props.insert("showTrail".to_owned(), TwinPropValue::Bool(false));
    path_props.insert("playing".to_owned(), TwinPropValue::Bool(true));
    path_props.insert("loopAnim".to_owned(), TwinPropValue::Bool(true));
    path_props.insert("closed".to_owned(), TwinPropValue::Bool(true));
    path_props.insert("speed".to_owned(), TwinPropValue::Float(f64::from(speed)));
    path_props.insert(
        "curveSmooth".to_owned(),
        TwinPropValue::Float(f64::from(curve_smooth)),
    );

    let path = TwinSceneNode {
        id: path_id,
        name: format!("{name}路径"),
        parent_id: Some(id.to_owned()),
        kind: TwinNodeKind::PathAnimation,
        visible: true,
        selectable: false,
        payload: Some(TwinNodePayload::PathAnimation {
            target_node_id: id.to_owned(),
            waypoints,
            trail_kind: TwinPathTrailKind::Pipe,
            trail_size: 0.0,
            passed_texture_url: None,
            unpassed_texture_url: None,
            playing: true,
            loop_anim: true,
            speed,
            start_frame: 0.0,
            end_frame: 3600.0,
            ext: Box::new(TwinPathAnimationExt {
                show_trail: false,
                hide_passed: true,
                hide_unpassed: true,
                curve_smooth,
                closed: true,
                ..TwinPathAnimationExt::default()
            }),
        }),
        extra_props: path_props,
        ..TwinSceneNode::default()
    };
    (truck, path)
}

#[allow(clippy::too_many_arguments)]
fn make_flowing_pipeline(
    id: &str,
    name: &str,
    points: Vec<[f32; 3]>,
    radius: f32,
    uv_speed: f32,
    albedo_hex: &str,
    emissive_hex: &str,
    emissive_intensity: f32,
) -> TwinSceneNode {
    let mut props = BTreeMap::new();
    props.insert("kitPieceType".to_owned(), str_prop("pipeline"));
    TwinSceneNode {
        id: id.to_owned(),
        name: name.to_owned(),
        parent_id: Some("group-effects".to_owned()),
        kind: TwinNodeKind::Pipeline,
        visible: true,
        selectable: false,
        cast_shadows: false,
        receive_shadows: false,
        opacity: 0.62,
        payload: Some(TwinNodePayload::Pipeline {
            points,
            radius,
            offset: [0.0, 0.0, 0.0],
            lod_distance: 400.0,
            connect_segments: true,
            base_texture_url: None,
            alpha_texture_url: None,
            emissive_texture_url: None,
            rough_metal_texture_url: None,
            uv_speed,
            disable_lighting: false,
            unlit: false,
            emissive_intensity,
            emissive_at_night: false,
            metallic: 0.1,
            albedo_color: Some(albedo_hex.to_owned()),
            emissive_color: Some(emissive_hex.to_owned()),
        }),
        extra_props: props,
        ..TwinSceneNode::default()
    }
}

fn make_base_settings(
    theme: FactoryTheme,
    is_tank_farm: bool,
) -> (TwinSceneSettings, TwinSkySettings) {
    let is_dark = theme == FactoryTheme::Dark;
    // Separate the midnight sky from the lighter, fogged ground behind the plant.
    // The tank view uses a shorter fog ramp to blend its much smaller floor.
    let (bg_hex, sky_int, fog_hex) = match (is_dark, is_tank_farm) {
        (true, false) => ("#50678c", 0.83_f32, "#7398c8"),
        (true, true) => ("#63789c", 0.81_f32, "#8197b9"),
        (false, _) => ("#ffffff", 1.32_f32, "#ffffff"),
    };
    let mut settings = TwinSceneSettings {
        axis_helper: false,
        background: Some(bg_hex.to_owned()),
        main_camera_id: Some("cam-main".to_owned()),
        ..TwinSceneSettings::default()
    };
    settings.grid.enabled = false;
    settings.day_night.hour = if is_dark { 19.8 } else { 12.0 };
    settings.quality.msaa_samples = 4;
    if is_dark {
        settings.quality.aa = TwinAntiAliasingMode::Taa;
    }
    settings.quality.preload_ssr = is_dark && !is_tank_farm;
    settings.post_process.tone_mapping = TwinToneMappingKind::Aces;
    settings.post_process.exposure.mode = TwinExposureMode::Manual;
    settings.post_process.exposure.value = 1.0;
    settings.post_process.exposure.compensation = match (is_dark, is_tank_farm) {
        (true, false) => -0.015,
        (true, true) => -0.04,
        (false, _) => -0.32,
    };

    // Keep foreground pipework and distant steelwork in focus throughout the tour.
    settings.post_process.dof.enabled = false;
    settings.post_process.glow.enabled = false;
    settings.post_process.dithering.enabled = true;
    settings.post_process.dithering.intensity = 0.14;
    if is_dark {
        settings.post_process.bloom.enabled = true;
        settings.post_process.bloom.weight = if is_tank_farm { 0.32 } else { 0.40 };
        settings.post_process.bloom.texture_ratio = if is_tank_farm { 0.76 } else { 0.82 };
        settings.post_process.bloom.kernel = if is_tank_farm { 14.0 } else { 17.0 };
        settings.post_process.ssr.enabled = !is_tank_farm;
        settings.post_process.ssr.strength = 1.6;
        settings.post_process.ssr.attenuation = 1.25;
        settings.post_process.ssr.blur_strength = 0.04;
        settings.post_process.ssr.high_precision_edge = true;
        settings.post_process.vignette.enabled = true;
        settings.post_process.vignette.weight = 0.22;
        settings.post_process.vignette.color =
            if is_tank_farm { "#0a1422" } else { "#080e16" }.to_owned();
        // Contrast is applied in linear light. A larger offset clips the dark steel.
        settings.post_process.contrast = if is_tank_farm { 1.001 } else { 1.004 };
        settings.post_process.saturation = if is_tank_farm { 5.0 } else { 9.0 };
    } else {
        settings.post_process.bloom.enabled = false;
        settings.post_process.ssr.enabled = false;
        settings.post_process.vignette.enabled = false;
        settings.post_process.brightness = 7.0;
        settings.post_process.contrast = 1.08;
        settings.post_process.saturation = 1.85;
    }

    let mut sky = TwinSkySettings {
        sky_type: TwinSkyType::Static,
        sky_color: Some(bg_hex.to_owned()),
        sky_map_intensity: sky_int,
        lens_flare_intensity: 0.0,
        ..TwinSkySettings::default()
    };
    sky.clouds.enabled = false;
    sky.ibl.source = TwinIblSource::Sky;
    sky.fog.enabled = true;
    sky.fog.affect_by_atmosphere = false;
    sky.fog.affect_by_sun = false;
    sky.fog.density = 0.0;
    sky.fog.secondary_density = 0.0;
    sky.fog.max_opacity = 1.0;
    sky.fog.color = fog_hex.to_owned();

    match (is_dark, is_tank_farm) {
        (true, false) => {
            sky.ibl.reflection_intensity = 1.85;
            sky.ibl.diffuse_intensity = 1.34;
            sky.fog.start_distance = 272.0;
            sky.fog.end_distance = 397.0;
            sky.sun.intensity = 0.95;
            sky.sun.azimuth_deg = 110.0;
            sky.sun.atmosphere_tint = false;
            sky.sun.color = "#e0e6f0".to_owned();
            sky.sun.shadows_enabled = true;
            sky.sun.shadow_resolution = 2048;
            sky.ambient.intensity = 1.15;
            sky.ambient.top_color = "#b8c6da".to_owned();
            sky.ambient.bottom_color = "#3d4858".to_owned();
        }
        (true, true) => {
            sky.ibl.reflection_intensity = 1.45;
            sky.ibl.diffuse_intensity = 1.45;
            sky.fog.start_distance = 132.0;
            sky.fog.end_distance = 181.0;
            sky.sun.intensity = 0.59;
            sky.sun.azimuth_deg = -145.0;
            sky.sun.atmosphere_tint = false;
            sky.sun.color = "#dce7f6".to_owned();
            sky.sun.shadows_enabled = true;
            sky.sun.shadow_resolution = 2048;
            sky.ambient.intensity = 1.8;
            sky.ambient.top_color = "#b8cce4".to_owned();
            sky.ambient.bottom_color = "#3e526b".to_owned();
        }
        (false, _) => {
            sky.ibl.reflection_intensity = 1.15;
            sky.ibl.diffuse_intensity = 0.96;
            sky.fog.start_distance = 260.0;
            sky.fog.end_distance = 500.0;
            sky.sun.intensity = 1.45;
            sky.sun.azimuth_deg = -42.0;
            sky.sun.atmosphere_tint = false;
            sky.sun.color = "#fffdf8".to_owned();
            sky.sun.shadows_enabled = true;
            sky.sun.shadow_resolution = 2048;
            sky.ambient.intensity = 0.85;
            sky.ambient.top_color = "#f6f9fc".to_owned();
            sky.ambient.bottom_color = "#cfd8e3".to_owned();
        }
    }
    (settings, sky)
}

fn make_hud_text(
    id: &str,
    name: &str,
    rect: [f32; 4],
    text: &str,
    font_size: f32,
    color: [f32; 3],
    align: TextAlign,
) -> LayerNode {
    let mut layer = make_2d_layer(
        id,
        name,
        WidgetCategory::Text,
        "text-single",
        rect,
        color,
        WidgetConfig {
            content: Some(text.to_owned()),
            text_align: align,
            ..WidgetConfig::default()
        },
    );
    layer.widget_config.mouse_through = true;
    layer.style.font_size = font_size;
    layer.style.panel_background = None;
    layer.style.border_width = 0.0;
    layer.style.border_color = None;
    layer
}

fn make_hud_image(
    id: &str,
    name: &str,
    rect: [f32; 4],
    filename: &str,
    mouse_through: bool,
) -> LayerNode {
    let mut layer = make_2d_layer(
        id,
        name,
        WidgetCategory::Media,
        "media-image",
        rect,
        [1.0, 1.0, 1.0],
        WidgetConfig::default(),
    );
    layer.widget_config.mouse_through = mouse_through;
    layer.style.panel_background = None;
    layer.style.panel_background_media_key = Some(format!("{HUD_ROOT}/textures/{filename}"));
    layer.style.panel_background_fill_mode = BackgroundFillMode::Stretch;
    layer.style.border_width = 0.0;
    layer.style.border_color = None;
    layer
}

#[allow(clippy::too_many_arguments)]
fn push_hud_kpi(
    out: &mut Vec<LayerNode>,
    id: &str,
    rect: [f32; 4],
    spec: &KpiSpec<'_>,
    is_dark: bool,
    accent: [f32; 3],
    text_main: [f32; 3],
    text_dim: [f32; 3],
) {
    let [x, y, w, h] = rect;
    let mut bg = make_2d_layer(
        &format!("{id}-bg"),
        spec.label,
        WidgetCategory::Shape,
        "shape-rect",
        rect,
        if is_dark {
            [0.04, 0.09, 0.16]
        } else {
            [0.96, 0.98, 1.0]
        },
        WidgetConfig::default(),
    );
    bg.widget_config.mouse_through = true;
    bg.style.border_radius = 4.0;
    bg.style.border_width = 1.0;
    bg.style.panel_background = Some(if is_dark {
        [8, 18, 34, 76]
    } else {
        [255, 255, 255, 206]
    });
    bg.style.border_color = Some(if is_dark {
        [118, 178, 245, 72]
    } else {
        [152, 174, 202, 102]
    });
    out.push(bg);
    out.push(make_hud_text(
        &format!("{id}-lbl"),
        spec.label,
        [x + 6.0, y + 6.0, w - 12.0, 20.0],
        spec.label,
        12.0,
        text_dim,
        TextAlign::Left,
    ));
    let val_str = if spec.unit.is_empty() {
        spec.value.to_owned()
    } else {
        format!("{} {}", spec.value, spec.unit)
    };
    out.push(make_hud_text(
        &format!("{id}-val"),
        spec.label,
        [x + 6.0, y + 26.0, w - 12.0, (h - 46.0).max(24.0)],
        &val_str,
        24.0,
        if is_dark { accent } else { text_main },
        TextAlign::Left,
    ));
    let trend_col = if spec.trend.trim_start().starts_with('-') {
        if is_dark {
            [0.98, 0.48, 0.44]
        } else {
            [0.84, 0.20, 0.16]
        }
    } else if is_dark {
        [0.34, 0.86, 0.68]
    } else {
        [0.10, 0.56, 0.42]
    };
    out.push(make_hud_text(
        &format!("{id}-trd"),
        spec.label,
        [x + 6.0, y + h - 22.0, w - 12.0, 18.0],
        spec.trend,
        11.0,
        trend_col,
        TextAlign::Left,
    ));
}

#[allow(clippy::too_many_arguments)]
fn push_section_header(
    out: &mut Vec<LayerNode>,
    id: &str,
    rect: [f32; 4],
    title: &str,
    tag: &str,
    accent: [f32; 3],
    text_main: [f32; 3],
    text_dim: [f32; 3],
) {
    let [x, y, w, h] = rect;
    out.push(make_hud_text(
        &format!("{id}-dot"),
        title,
        [x - 4.0, y, 18.0, h],
        "▪",
        14.0,
        accent,
        TextAlign::Left,
    ));
    out.push(make_hud_text(
        &format!("{id}-ttl"),
        title,
        [x + 12.0, y, w - 82.0, h],
        title,
        14.0,
        text_main,
        TextAlign::Left,
    ));
    out.push(make_hud_text(
        &format!("{id}-tag"),
        tag,
        [x + w - 72.0, y, 76.0, h],
        tag,
        11.0,
        text_dim,
        TextAlign::Right,
    ));
}

#[allow(clippy::too_many_arguments)]
fn push_day_table(
    out: &mut Vec<LayerNode>,
    id: &str,
    rect: [f32; 4],
    cols: &[&str],
    col_x: &[f32],
    rows: &[&[&str]],
    text_main: [f32; 3],
    text_dim: [f32; 3],
    accent: [f32; 3],
) {
    let [x, y, w, h] = rect;
    let row_count = rows.len().max(1);
    let bg_file = if row_count <= 4 {
        "hud_day_table_bg_4.png"
    } else {
        "hud_day_table_bg_6.png"
    };
    out.push(make_hud_image(&format!("{id}-bg"), id, rect, bg_file, true));
    let total_src_h = 68.0 + row_count as f32 * 68.5;
    let hdr_h = h * (68.0 / total_src_h);
    for (ci, col) in cols.iter().enumerate() {
        let cx = x + col_x[ci];
        let cw = col_x.get(ci + 1).copied().unwrap_or(w) - col_x[ci];
        out.push(make_hud_text(
            &format!("{id}-h{ci}"),
            col,
            [cx, y, cw, hdr_h],
            col,
            11.0,
            text_dim,
            TextAlign::Left,
        ));
    }
    let row_h = (h - hdr_h) / row_count as f32;
    for (ri, row) in rows.iter().enumerate() {
        let ry = y + hdr_h + ri as f32 * row_h;
        for (ci, cell) in row.iter().enumerate() {
            let cx = x + col_x[ci];
            let cw = col_x.get(ci + 1).copied().unwrap_or(w) - col_x[ci];
            let col = if cell.starts_with('+') {
                [0.10, 0.56, 0.42]
            } else if cell.starts_with('-') || *cell == "高负荷" || *cell == "高温" {
                [0.84, 0.22, 0.16]
            } else if ci == 1 {
                accent
            } else {
                text_main
            };
            out.push(make_hud_text(
                &format!("{id}-r{ri}c{ci}"),
                cell,
                [cx, ry, cw, row_h],
                cell,
                11.0,
                col,
                TextAlign::Left,
            ));
        }
    }
}

fn build_floating_toolbar(
    prefix: &str,
    theme: FactoryTheme,
    hud_visible: bool,
    in_place_hud_toggle: bool,
) -> Vec<LayerNode> {
    let is_dark = theme == FactoryTheme::Dark;
    let mode = if is_dark { "dark" } else { "day" };
    let hud_icon = if hud_visible {
        format!("hud_tb_hud_on_{mode}.png")
    } else {
        format!("hud_tb_hud_off_{mode}.png")
    };
    let mut items = vec![
        make_hud_image(
            &format!("{prefix}-tb-theme"),
            "切换明暗主题",
            [1858.0, 754.0, 42.0, 42.0],
            &format!("hud_tb_theme_{mode}.png"),
            false,
        ),
        make_hud_image(
            &format!("{prefix}-tb-tour"),
            "镜头巡游",
            [1858.0, 806.0, 42.0, 42.0],
            &format!("hud_tb_tour_{mode}.png"),
            false,
        ),
        make_hud_image(
            &format!("{prefix}-tb-home"),
            "返回总览",
            [1858.0, 858.0, 42.0, 42.0],
            &format!("hud_tb_home_{mode}.png"),
            false,
        ),
        make_hud_image(
            &format!("{prefix}-tb-hud"),
            "显隐仪表盘",
            [1858.0, 910.0, 42.0, 42.0],
            &hud_icon,
            false,
        ),
    ];
    if in_place_hud_toggle {
        let mut hud_off = make_hud_image(
            &format!("{prefix}-tb-hud-off"),
            "恢复仪表盘",
            [1858.0, 910.0, 42.0, 42.0],
            &format!("hud_tb_hud_off_{mode}.png"),
            false,
        );
        hud_off.hidden = true;
        items.push(hud_off);
    }
    items
}

fn build_hud_layers(prefix: &str, theme: FactoryTheme, data: &HudBoardData<'_>) -> Vec<LayerNode> {
    let is_dark = theme == FactoryTheme::Dark;
    let mode = if is_dark { "dark" } else { "day" };
    let cp = data.chart_prefix;
    let accent_cyan = if is_dark {
        [0.28, 0.80, 1.0]
    } else {
        [0.14, 0.40, 0.90]
    };
    let accent_warm = if is_dark {
        [0.98, 0.64, 0.22]
    } else {
        [0.88, 0.24, 0.18]
    };
    let text_main = if is_dark {
        [0.93, 0.96, 1.0]
    } else {
        [0.12, 0.17, 0.25]
    };
    let text_dim = if is_dark {
        [0.64, 0.76, 0.90]
    } else {
        [0.34, 0.41, 0.52]
    };

    let mut out = Vec::new();

    // Top-left logo + title
    out.push(make_hud_image(
        &format!("{prefix}-logo"),
        "系统徽标",
        [22.0, 20.0, 48.0, 48.0],
        &format!("hud_logo_{mode}.png"),
        true,
    ));
    out.push(make_hud_text(
        &format!("{prefix}-title"),
        "主标题",
        [74.0, 16.0, 240.0, 40.0],
        "SMART  工厂",
        27.0,
        text_main,
        TextAlign::Left,
    ));
    out.push(make_hud_text(
        &format!("{prefix}-subtitle"),
        "副标题",
        [76.0, 52.0, 320.0, 22.0],
        data.subtitle,
        10.5,
        text_dim,
        TextAlign::Left,
    ));

    // Top-right unit ID + live clock (widened to 276px so low-zoom editor never clips)
    out.push(make_hud_text(
        &format!("{prefix}-badge"),
        "园区编号",
        [1540.0, 16.0, 302.0, 36.0],
        data.unit_id,
        24.0,
        text_main,
        TextAlign::Right,
    ));
    let mut clock = make_2d_layer(
        &format!("{prefix}-clock"),
        "实时时钟",
        WidgetCategory::Text,
        "text-clock",
        [1566.0, 52.0, 276.0, 26.0],
        accent_cyan,
        WidgetConfig {
            time_format: Some("YYYY-MM-DD HH:mm:ss".to_owned()),
            text_align: TextAlign::Right,
            ..WidgetConfig::default()
        },
    );
    clock.widget_config.mouse_through = true;
    clock.style.font_size = 14.0;
    clock.style.panel_background = Some([0, 0, 0, 0]);
    clock.style.border_width = 0.0;
    out.push(clock);

    // Left panel (sleek 302px column at x=20..322)
    push_section_header(
        &mut out,
        &format!("{prefix}-rank-hdr"),
        [22.0, 102.0, 300.0, 24.0],
        data.rank_title,
        "D / W / M",
        accent_cyan,
        text_main,
        text_dim,
    );
    if is_dark {
        let mut left_table = make_2d_layer(
            &format!("{prefix}-rank"),
            data.rank_title,
            WidgetCategory::Text,
            "text-table",
            [20.0, 130.0, 302.0, 268.0],
            text_main,
            WidgetConfig {
                text_align: TextAlign::Left,
                text_columns: data.rank_cols.iter().map(|s| (*s).to_owned()).collect(),
                text_rows: data
                    .rank_rows
                    .iter()
                    .map(|r| r.iter().map(|c| (*c).to_owned()).collect())
                    .collect(),
                ..WidgetConfig::default()
            },
        );
        left_table.widget_config.mouse_through = true;
        left_table.style.font_size = 13.0;
        left_table.style.panel_background = Some([0, 0, 0, 0]);
        left_table.style.border_width = 0.0;
        out.push(left_table);
    } else {
        push_day_table(
            &mut out,
            &format!("{prefix}-rank"),
            [20.0, 130.0, 302.0, 268.0],
            data.rank_cols,
            data.rank_col_x,
            data.rank_rows,
            text_main,
            text_dim,
            accent_cyan,
        );
    }

    push_section_header(
        &mut out,
        &format!("{prefix}-area-hdr"),
        [22.0, 420.0, 300.0, 24.0],
        data.area_title,
        "D / W / M",
        accent_cyan,
        text_main,
        text_dim,
    );
    out.push(make_hud_text(
        &format!("{prefix}-kpi-l1-val"),
        data.kpi_l1_sub,
        [20.0, 450.0, 84.0, 38.0],
        data.kpi_l1_val,
        28.0,
        if is_dark {
            text_main
        } else {
            [0.10, 0.14, 0.22]
        },
        TextAlign::Left,
    ));
    out.push(make_hud_image(
        &format!("{prefix}-eq"),
        "波形指示",
        [102.0, 454.0, 118.0, 28.0],
        &format!("hud_eq_{mode}.png"),
        true,
    ));
    out.push(make_hud_text(
        &format!("{prefix}-kpi-l2-val"),
        data.kpi_l2_sub,
        [222.0, 450.0, 100.0, 38.0],
        data.kpi_l2_val,
        28.0,
        if is_dark {
            [1.0, 0.78, 0.36]
        } else {
            accent_cyan
        },
        TextAlign::Right,
    ));
    out.push(make_hud_text(
        &format!("{prefix}-kpi-l1-sub"),
        data.kpi_l1_sub,
        [20.0, 486.0, 140.0, 18.0],
        data.kpi_l1_sub,
        10.5,
        text_dim,
        TextAlign::Left,
    ));
    out.push(make_hud_text(
        &format!("{prefix}-kpi-l2-sub"),
        data.kpi_l2_sub,
        [182.0, 486.0, 140.0, 18.0],
        data.kpi_l2_sub,
        10.5,
        text_dim,
        TextAlign::Right,
    ));
    out.push(make_hud_image(
        &format!("{prefix}-trend-area"),
        "趋势分析波形",
        [20.0, 512.0, 302.0, 186.0],
        &format!("hud_{cp}_area.png"),
        true,
    ));

    push_section_header(
        &mut out,
        &format!("{prefix}-bar-hdr"),
        [22.0, 720.0, 300.0, 24.0],
        data.bar_title,
        "LIVE",
        accent_warm,
        text_main,
        text_dim,
    );
    if is_dark && let Some(tag_layer) = out.last_mut() {
        tag_layer.style.panel_background = Some([6, 14, 26, 185]);
        tag_layer.style.border_radius = 4.0;
    }
    out.push(make_hud_image(
        &format!("{prefix}-stats-bar"),
        data.bar_title,
        [20.0, 748.0, 302.0, 168.0],
        &format!("hud_{cp}_bar.png"),
        true,
    ));

    // Right panel (sleek 302px column at x=1540..1842, leaving x=1858..1900 for floating toolbar)
    push_hud_kpi(
        &mut out,
        &format!("{prefix}-kpi-r1"),
        [1540.0, 102.0, 145.0, 88.0],
        &data.kpi_r1,
        is_dark,
        accent_cyan,
        text_main,
        text_dim,
    );
    push_hud_kpi(
        &mut out,
        &format!("{prefix}-kpi-r2"),
        [1697.0, 102.0, 145.0, 88.0],
        &data.kpi_r2,
        is_dark,
        accent_warm,
        text_main,
        text_dim,
    );

    push_section_header(
        &mut out,
        &format!("{prefix}-log-hdr"),
        [1542.0, 208.0, 300.0, 24.0],
        data.log_title,
        "AUTO",
        accent_cyan,
        text_main,
        text_dim,
    );
    if is_dark {
        let mut right_table = make_2d_layer(
            &format!("{prefix}-events"),
            data.log_title,
            WidgetCategory::Text,
            "text-table",
            [1540.0, 236.0, 302.0, 192.0],
            text_main,
            WidgetConfig {
                text_align: TextAlign::Left,
                text_columns: data.log_cols.iter().map(|s| (*s).to_owned()).collect(),
                text_rows: data
                    .log_rows
                    .iter()
                    .map(|r| r.iter().map(|c| (*c).to_owned()).collect())
                    .collect(),
                ..WidgetConfig::default()
            },
        );
        right_table.widget_config.mouse_through = true;
        right_table.style.font_size = 13.0;
        right_table.style.panel_background = Some([0, 0, 0, 0]);
        right_table.style.border_width = 0.0;
        out.push(right_table);
    } else {
        push_day_table(
            &mut out,
            &format!("{prefix}-events"),
            [1540.0, 236.0, 302.0, 192.0],
            data.log_cols,
            data.log_col_x,
            data.log_rows,
            text_main,
            text_dim,
            accent_cyan,
        );
    }

    push_section_header(
        &mut out,
        &format!("{prefix}-line-hdr"),
        [1542.0, 448.0, 300.0, 24.0],
        data.line_title,
        "D / W / M",
        accent_cyan,
        text_main,
        text_dim,
    );
    out.push(make_hud_image(
        &format!("{prefix}-trend-line"),
        data.line_title,
        [1540.0, 476.0, 302.0, 188.0],
        &format!("hud_{cp}_line.png"),
        true,
    ));

    push_section_header(
        &mut out,
        &format!("{prefix}-gauge-hdr"),
        [1542.0, 688.0, 300.0, 24.0],
        data.gauge_title,
        data.gauge_tag,
        accent_warm,
        text_main,
        text_dim,
    );
    out.push(make_hud_image(
        &format!("{prefix}-gauge-img"),
        data.gauge_title,
        [1540.0, 718.0, 302.0, 122.0],
        &format!("hud_{cp}_gauge.png"),
        true,
    ));
    let mut gauge_v1 = make_hud_text(
        &format!("{prefix}-gauge-v1"),
        "余量一",
        [1560.0, 764.0, 68.0, 32.0],
        data.gauge_v1,
        17.0,
        accent_cyan,
        TextAlign::Center,
    );
    let mut gauge_v2 = make_hud_text(
        &format!("{prefix}-gauge-v2"),
        "余量二",
        [1646.0, 764.0, 68.0, 32.0],
        data.gauge_v2,
        17.0,
        accent_warm,
        TextAlign::Center,
    );
    if is_dark {
        gauge_v1.style.panel_background = Some([6, 14, 26, 175]);
        gauge_v1.style.border_radius = 6.0;
        gauge_v2.style.panel_background = Some([6, 14, 26, 175]);
        gauge_v2.style.border_radius = 6.0;
    }
    out.push(gauge_v1);
    out.push(gauge_v2);

    push_hud_kpi(
        &mut out,
        &format!("{prefix}-kpi-r3"),
        [1540.0, 868.0, 145.0, 84.0],
        &data.kpi_r3,
        is_dark,
        accent_cyan,
        text_main,
        text_dim,
    );
    push_hud_kpi(
        &mut out,
        &format!("{prefix}-kpi-r4"),
        [1697.0, 868.0, 145.0, 84.0],
        &data.kpi_r4,
        is_dark,
        text_main,
        text_main,
        text_dim,
    );

    out
}

fn build_factory_board(
    board_id: &str,
    board_name: &str,
    theme: FactoryTheme,
    with_hud: bool,
) -> (CanvasDocument, Vec<String>) {
    let is_dark = theme == FactoryTheme::Dark;
    let mode = if is_dark { "dark" } else { "day" };
    let hero_pose = CameraPose {
        position: [-105.0, 79.5, 146.0],
        target: [0.0, 8.0, 0.0],
    };
    let (settings, sky) = make_base_settings(theme, false);

    let mut root_props = BTreeMap::new();
    root_props.insert("kitPieceType".to_owned(), str_prop("gltf"));
    if is_dark {
        root_props.insert("ssrEnabled".to_owned(), TwinPropValue::Bool(true));
    }

    let factory_name = if is_dark {
        "智慧工厂烘焙模型（暗色）"
    } else {
        "智慧工厂烘焙模型（白模）"
    };
    let factory_glb = TwinSceneNode {
        id: format!("factory-{mode}-root"),
        name: factory_name.to_owned(),
        parent_id: Some("group-models".to_owned()),
        kind: TwinNodeKind::GltfModel,
        visible: true,
        // Keep the wide ground/compound root non-selectable so runtime clicks on the standalone
        // front-left orange tank always hit `node-accent-tank-orange` directly.
        selectable: false,
        cast_shadows: true,
        receive_shadows: true,
        payload: Some(TwinNodePayload::GltfModel {
            model_url: format!("{ASSET_ROOT}/factory_{mode}.glb"),
            show_sub_elements: true,
            clipping_enabled: false,
            clipping_normal: [0.0, 1.0, 0.0],
            clipping_distance: 0.0,
            animation_clips: Vec::new(),
            active_clip: None,
        }),
        extra_props: root_props,
        ..TwinSceneNode::default()
    };

    // Standalone clickable front-left orange accent tank (Blender (-20.08, -5.50, 0.38) -> Bevy).
    let mut orange_tank_props = BTreeMap::new();
    orange_tank_props.insert("kitPieceType".to_owned(), str_prop("gltf"));
    let accent_tank_orange = TwinSceneNode {
        id: "node-accent-tank-orange".to_owned(),
        name: "橙色储罐（点击进入详情）".to_owned(),
        parent_id: Some("group-models".to_owned()),
        kind: TwinNodeKind::GltfModel,
        visible: true,
        selectable: true,
        highlight_on_pick: true,
        position: [-20.08, 0.38, 5.50],
        cast_shadows: true,
        receive_shadows: true,
        payload: Some(TwinNodePayload::GltfModel {
            model_url: format!("{ASSET_ROOT}/accent_tank_orange_{mode}.glb"),
            show_sub_elements: true,
            clipping_enabled: false,
            clipping_normal: [0.0, 1.0, 0.0],
            clipping_distance: 0.0,
            animation_clips: Vec::new(),
            active_clip: None,
        }),
        extra_props: orange_tank_props,
        ..TwinSceneNode::default()
    };

    let stack_size_steps_dark = [
        "0|0.62|0.78",
        "0.32|1.28|1.58",
        "0.68|2.10|2.55",
        "1|2.90|3.50",
    ];
    let stack_size_steps_day = [
        "0|0.55|0.70",
        "0.30|1.15|1.38",
        "0.70|1.95|2.35",
        "1|2.80|3.35",
    ];
    let tower_size_steps_dark = ["0|0.82|1.00", "0.42|1.48|1.78", "1|2.25|2.70"];
    let tower_size_steps_day = ["0|0.72|0.88", "0.35|1.35|1.62", "1|2.25|2.75"];
    let stack_color_steps_dark = [
        "0|#ffffff83",
        "0.12|#ffffffce",
        "0.58|#eef4fca0",
        "1|#d8e4f200",
    ];
    let stack_color_steps_day = [
        "0|#ffffff18",
        "0.12|#eef4fca0",
        "0.60|#e2ecf854",
        "1|#ffffff00",
    ];
    let tower_color_steps_dark = [
        "0|#ffffff44",
        "0.14|#ffffffcd",
        "0.56|#eaf2fca2",
        "1|#d8e4f200",
    ];
    let tower_color_steps_day = [
        "0|#ffffff14",
        "0.14|#eaf2fc86",
        "0.60|#dce6f444",
        "1|#ffffff00",
    ];

    let smoke_stack = make_smoke_emitter(
        "fx-smoke-stack",
        "主烟囱白烟",
        [-0.6, 21.88, 2.0],
        if is_dark { 36 } else { 44 },
        if is_dark { 1.16 } else { 1.34 },
        if is_dark { 1.66 } else { 1.96 },
        if is_dark { 2.5 } else { 2.6 },
        if is_dark { 3.3 } else { 3.6 },
        if is_dark { 0.23 } else { 0.35 },
        if is_dark { 3.36 } else { 3.9 },
        if is_dark { "#ffffffa4" } else { "#ffffffc8" },
        if is_dark {
            &stack_size_steps_dark
        } else {
            &stack_size_steps_day
        },
        if is_dark {
            &stack_color_steps_dark
        } else {
            &stack_color_steps_day
        },
        is_dark,
    );
    let smoke_tower = make_smoke_emitter(
        "fx-smoke-tower",
        "右冷却塔水汽",
        [17.5, 16.15, -9.8],
        if is_dark { 30 } else { 33 },
        if is_dark { 1.82 } else { 2.3 },
        if is_dark { 2.34 } else { 2.9 },
        if is_dark { 1.8 } else { 2.0 },
        if is_dark { 2.3 } else { 2.8 },
        if is_dark { 1.10 } else { 2.1 },
        if is_dark { 2.53 } else { 2.62 },
        if is_dark { "#ffffffa0" } else { "#f4f8ffc0" },
        if is_dark {
            &tower_size_steps_dark
        } else {
            &tower_size_steps_day
        },
        if is_dark {
            &tower_color_steps_dark
        } else {
            &tower_color_steps_day
        },
        is_dark,
    );

    // Right-hand-lane moving semi-trucks with chamfered corners (verified >= 2.7m clear of all lamps).
    let truck_scale = if is_dark { 0.66 } else { 0.85 };
    let (trk1, path1) = make_moving_truck(
        "veh-truck-1",
        "物流重卡-01",
        if is_dark {
            "truck_amber.glb"
        } else {
            "truck_day.glb"
        },
        vec![
            [22.0, 0.0, 30.75],
            [-24.0, 0.0, 30.75],
            [-28.5, 0.0, 29.0],
            [-30.75, 0.0, 24.5],
            [-30.75, 0.0, -24.5],
            [-28.5, 0.0, -29.0],
            [-24.0, 0.0, -30.8],
            [28.5, 0.0, -30.8],
            [33.0, 0.0, -29.0],
            [34.75, 0.0, -24.5],
            [34.75, 0.0, 24.5],
            [33.0, 0.0, 29.0],
            [28.5, 0.0, 30.75],
        ],
        6.2,
        truck_scale,
        0.45,
    );
    let (trk2, path2) = make_moving_truck(
        "veh-truck-2",
        "物流重卡-02",
        if is_dark {
            "truck_blue.glb"
        } else {
            "truck_day.glb"
        },
        vec![
            [-46.5, 0.0, -18.0],
            [-46.5, 0.0, 39.5],
            [-43.5, 0.0, 44.5],
            [-38.5, 0.0, 46.75],
            [58.5, 0.0, 46.75],
            [64.0, 0.0, 44.0],
            [66.3, 0.0, 38.5],
            [66.3, 0.0, -29.5],
            [63.5, 0.0, -34.2],
            [58.0, 0.0, -36.2],
            [-32.0, 0.0, -36.2],
            [-40.5, 0.0, -33.5],
            [-45.0, 0.0, -27.5],
        ],
        7.6,
        truck_scale,
        0.45,
    );
    let (trk3, path3) = make_moving_truck(
        "veh-truck-3",
        "物流重卡-03",
        if is_dark {
            "truck_amber.glb"
        } else {
            "truck_day.glb"
        },
        vec![
            [-35.25, 0.0, -4.0],
            [-35.25, 0.0, 25.0],
            [-32.5, 0.0, 32.0],
            [-25.5, 0.0, 35.25],
            [29.0, 0.0, 35.25],
            [36.0, 0.0, 32.0],
            [39.25, 0.0, 25.0],
            [39.25, 0.0, -25.0],
            [36.0, 0.0, -32.0],
            [29.0, 0.0, -35.3],
            [-25.5, 0.0, -35.3],
            [-32.5, 0.0, -32.0],
            [-35.25, 0.0, -25.0],
        ],
        5.8,
        truck_scale,
        0.45,
    );

    // The gate opens once. Hold the last pose with the truck parked inside.
    let gate = TwinSceneNode {
        id: "factory-gate".to_owned(),
        name: "门岗车辆与道闸".to_owned(),
        parent_id: Some("group-models".to_owned()),
        kind: TwinNodeKind::GltfModel,
        visible: true,
        selectable: false,
        position: [9.30, 0.0, 24.0],
        cast_shadows: true,
        receive_shadows: true,
        payload: Some(TwinNodePayload::GltfModel {
            model_url: format!("{ASSET_ROOT}/gate_{mode}.glb"),
            show_sub_elements: true,
            clipping_enabled: false,
            clipping_normal: [0.0, 1.0, 0.0],
            clipping_distance: 0.0,
            animation_clips: vec!["GateCycle".to_owned()],
            active_clip: Some("GateCycle".to_owned()),
        }),
        extra_props: BTreeMap::from([
            ("kitPieceType".to_owned(), str_prop("gltf")),
            ("animation-loop".to_owned(), TwinPropValue::Bool(false)),
        ]),
        ..TwinSceneNode::default()
    };
    let postfx_node = make_postfx_config_node("fx-postfx-cfg", theme);
    let mut model_children = vec![
        factory_glb.id.clone(),
        accent_tank_orange.id.clone(),
        gate.id.clone(),
        postfx_node.id.clone(),
    ];
    let mut nodes = vec![factory_glb, accent_tank_orange, gate, postfx_node];
    if with_hud {
        let blur_node = make_hud_blur_node("fx-hud-blur", theme, false);
        model_children.push(blur_node.id.clone());
        nodes.push(blur_node);
    }
    let mut all_nodes = vec![make_group("group-models", "模型", "models", model_children)];
    all_nodes.extend(nodes);
    all_nodes.extend([
        make_group(
            "group-vehicles",
            "车辆",
            "vehicles",
            vec![trk1.id.clone(), trk2.id.clone(), trk3.id.clone()],
        ),
        trk1,
        path1,
        trk2,
        path2,
        trk3,
        path3,
        make_group(
            "group-effects",
            "特效",
            "effects",
            vec![smoke_stack.id.clone(), smoke_tower.id.clone()],
        ),
        smoke_stack,
        smoke_tower,
    ]);

    let presets = vec![
        TwinCameraPresetView {
            id: "preset-hero".to_owned(),
            name: "总览视角".to_owned(),
            position: hero_pose.position,
            target: hero_pose.target,
            duration_sec: 1.2,
            fov: Some(FACTORY_FOV),
            rotation_deg: None,
        },
        TwinCameraPresetView {
            id: "preset-tour-low".to_owned(),
            name: "低角度双塔特写".to_owned(),
            position: [-52.0, 17.8, 60.0],
            target: [0.0, 7.4, 0.0],
            duration_sec: 2.0,
            fov: Some(32.0),
            rotation_deg: None,
        },
        TwinCameraPresetView {
            id: "preset-gallery".to_owned(),
            name: "管廊与冷却塔".to_owned(),
            position: [-30.0, 20.8, 35.0],
            target: [1.0, 6.6, 0.0],
            duration_sec: 1.6,
            fov: Some(36.0),
            rotation_deg: None,
        },
        TwinCameraPresetView {
            id: "preset-roofs".to_owned(),
            name: "围栏与屋顶倒影".to_owned(),
            position: [-30.0, 11.5, 34.0],
            target: [-1.5, 4.8, -2.0],
            duration_sec: 1.6,
            fov: Some(35.0),
            rotation_deg: None,
        },
        TwinCameraPresetView {
            id: "preset-gate".to_owned(),
            name: "厂门与货车".to_owned(),
            position: [12.8, 1.78, 36.0],
            target: [9.2, 1.22, 22.0],
            duration_sec: 1.8,
            fov: Some(30.0),
            rotation_deg: None,
        },
    ];

    let interactions = vec![TwinInteractionRule {
        id: format!("{board_id}-drill-tank-farm"),
        name: Some("点击橙色储罐进入储罐区详情".to_owned()),
        enabled: true,
        trigger: "objectClick".to_owned(),
        target_node_id: Some("node-accent-tank-orange".to_owned()),
        action: "navigate-board".to_owned(),
        target: BOARD_TANK_FARM.to_owned(),
        ..TwinInteractionRule::default()
    }];

    let twin_doc = TwinSceneDocument {
        schema_version: 2,
        scene_settings: settings,
        sky,
        cameras: vec![TwinCameraDef {
            id: "cam-main".to_owned(),
            name: "主视角相机".to_owned(),
            kind: TwinCameraKind::ArcRotate,
            pose: hero_pose,
            fov: FACTORY_FOV,
            near: 0.5,
            far: 1000.0,
            view_size: 1.0,
            z_distance: [0.5, 1000.0],
            presets,
            limits: TwinCameraLimits {
                min_radius: 6.0,
                max_radius: 300.0,
                min_beta_deg: 5.0,
                max_beta_deg: 84.0,
                ..TwinCameraLimits::default()
            },
            ..TwinCameraDef::default()
        }],
        nodes: all_nodes,
        interactions,
        ..TwinSceneDocument::default()
    };

    let mut proxy = make_3d_layer(
        factory_name,
        "3d-model",
        [0.0, -50.0, 0.0],
        [0.01, 0.01, 0.01],
        if is_dark {
            [0.16, 0.28, 0.44]
        } else {
            [0.92, 0.94, 0.97]
        },
    );
    proxy.id = format!("layer-proxy-{board_id}");

    let embedded = BoardLayerStack {
        id: format!("scene-{board_id}"),
        name: board_name.to_owned(),
        view: SceneView::Scene,
        camera: hero_pose,
        settings: BoardSettings::default(),
        layers: vec![proxy],
        twin_scene_doc: Some(twin_doc),
    };
    let mut viewport = make_2d_layer(
        &format!("vp-{board_id}"),
        board_name,
        WidgetCategory::ThreeD,
        "3d-whaletwin",
        [0.0, 0.0, 1920.0, 1080.0],
        if is_dark {
            [0.14, 0.21, 0.31]
        } else {
            [0.93, 0.95, 0.96]
        },
        WidgetConfig::default(),
    );
    viewport.twin_scene = Some(Box::new(embedded));

    let mut layers = vec![viewport];
    let mut hud_ids = Vec::new();
    if with_hud {
        let hud_data = if is_dark {
            &HUD_DATA_DARK
        } else {
            &HUD_DATA_DAY
        };
        let hud_layers = build_hud_layers(board_id, theme, hud_data);
        hud_ids.extend(hud_layers.iter().map(|l| l.id.clone()));
        layers.extend(hud_layers);
    }
    layers.extend(build_floating_toolbar(
        board_id,
        theme,
        with_hud,
        !is_dark && with_hud,
    ));
    (wrap_board_doc(board_id, board_name, layers), hud_ids)
}

fn build_tank_farm_board() -> (CanvasDocument, Vec<String>) {
    let board_id = BOARD_TANK_FARM;
    let board_name = "储罐区详情";
    let hero_pose = CameraPose {
        position: [0.0, 56.0, 88.0],
        target: [0.0, 1.3, -1.5],
    };
    let (settings, sky) = make_base_settings(FactoryTheme::Dark, true);

    #[allow(clippy::too_many_arguments)]
    let make_liquid_mat = |id: &str,
                           mesh_name: &str,
                           level: f64,
                           y_min: f64,
                           y_max: f64,
                           density: [f64; 2],
                           albedo: &str,
                           grid_color: &str,
                           liquid_color: &str,
                           liquid_strength: f64| {
        let mut extra = BTreeMap::new();
        extra.insert(
            "gltfMeshNames".to_owned(),
            TwinPropValue::StrList(vec![mesh_name.to_owned(), format!("{mesh_name}_mesh")]),
        );
        extra.insert("holo-grid".to_owned(), TwinPropValue::Bool(true));
        extra.insert(
            "holo-grid-density".to_owned(),
            TwinPropValue::FloatList(vec![density[0], density[1]]),
        );
        extra.insert("holo-grid-width".to_owned(), TwinPropValue::Float(0.023));
        extra.insert("holo-grid-color".to_owned(), str_prop(grid_color));
        extra.insert("holo-grid-strength".to_owned(), TwinPropValue::Float(0.18));
        extra.insert("liquid-level".to_owned(), TwinPropValue::Float(level));
        extra.insert("liquid-y-min".to_owned(), TwinPropValue::Float(y_min));
        extra.insert("liquid-y-max".to_owned(), TwinPropValue::Float(y_max));
        extra.insert("liquid-color".to_owned(), str_prop(liquid_color));
        extra.insert(
            "liquid-strength".to_owned(),
            TwinPropValue::Float(liquid_strength),
        );
        TwinMaterialDef {
            id: id.to_owned(),
            name: id.to_owned(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                albedo_color: albedo.to_owned(),
                roughness: 0.22,
                metallic: 0.08,
                alpha: 0.86,
                transparency_mode: TwinTransparencyMode::AlphaBlend,
                backface_culling: false,
                ..TwinPbrMaterialConfig::default()
            }),
            extra_props: extra,
            ..TwinMaterialDef::default()
        }
    };

    let materials = vec![
        make_liquid_mat(
            "mat-tf-cyl-blue",
            "front_cyl_1",
            0.65,
            0.2,
            6.2,
            [24.0, 11.0],
            "#061426",
            "#2cb8ff",
            "#0094ff",
            1.15,
        ),
        make_liquid_mat(
            "mat-tf-cyl-orange",
            "front_cyl_3",
            0.54,
            0.2,
            6.2,
            [24.0, 11.0],
            "#1c0802",
            "#ff7a1c",
            "#ff6208",
            1.27,
        ),
        make_liquid_mat(
            "mat-tf-sphere-hot",
            "mid_sphere_2",
            0.44,
            1.8,
            8.3,
            [28.0, 14.0],
            "#1e0902",
            "#ff7e18",
            "#ff6e0c",
            1.31,
        ),
    ];

    let mut root_props = BTreeMap::new();
    root_props.insert("kitPieceType".to_owned(), str_prop("gltf"));
    root_props.insert(
        "boundMaterialIds".to_owned(),
        TwinPropValue::StrList(vec![
            "mat-tf-cyl-blue".to_owned(),
            "mat-tf-cyl-orange".to_owned(),
            "mat-tf-sphere-hot".to_owned(),
        ]),
    );

    let tf_glb = TwinSceneNode {
        id: "tank-farm-root".to_owned(),
        name: "储罐区烘焙模型".to_owned(),
        parent_id: Some("group-models".to_owned()),
        kind: TwinNodeKind::GltfModel,
        visible: true,
        selectable: false,
        cast_shadows: true,
        receive_shadows: true,
        payload: Some(TwinNodePayload::GltfModel {
            model_url: format!("{ASSET_ROOT}/tank_farm.glb"),
            show_sub_elements: true,
            clipping_enabled: false,
            clipping_normal: [0.0, 1.0, 0.0],
            clipping_distance: 0.0,
            animation_clips: Vec::new(),
            active_clip: None,
        }),
        extra_props: root_props,
        ..TwinSceneNode::default()
    };

    // Bobbing inverted magenta warning marker above `front_cyl_3` (Blender (5.8, -16.8, 8.3) -> Bevy).
    let mut pin_props = BTreeMap::new();
    pin_props.insert("kitPieceType".to_owned(), str_prop("gltf"));
    let warning_pin = TwinSceneNode {
        id: "tf-warning-pin".to_owned(),
        name: "重点罐告警标".to_owned(),
        parent_id: Some("group-effects".to_owned()),
        kind: TwinNodeKind::GltfModel,
        visible: true,
        selectable: false,
        position: [5.8, 8.3, 16.8],
        cast_shadows: false,
        receive_shadows: false,
        children: vec!["tf-warning-pin-bob".to_owned()],
        payload: Some(TwinNodePayload::GltfModel {
            model_url: format!("{ASSET_ROOT}/warning_pin.glb"),
            show_sub_elements: true,
            clipping_enabled: false,
            clipping_normal: [0.0, 1.0, 0.0],
            clipping_distance: 0.0,
            animation_clips: Vec::new(),
            active_clip: None,
        }),
        extra_props: pin_props,
        ..TwinSceneNode::default()
    };
    let mut pin_path_props = BTreeMap::new();
    pin_path_props.insert("kitPieceType".to_owned(), str_prop("path-animation-v2"));
    pin_path_props.insert("enable".to_owned(), TwinPropValue::Bool(true));
    pin_path_props.insert("targetNodeId".to_owned(), str_prop("tf-warning-pin"));
    pin_path_props.insert("showTrail".to_owned(), TwinPropValue::Bool(false));
    pin_path_props.insert("playing".to_owned(), TwinPropValue::Bool(true));
    pin_path_props.insert("loopAnim".to_owned(), TwinPropValue::Bool(true));
    pin_path_props.insert("closed".to_owned(), TwinPropValue::Bool(true));
    pin_path_props.insert("followPathRotation".to_owned(), TwinPropValue::Bool(false));
    pin_path_props.insert("sync-rotation".to_owned(), TwinPropValue::Bool(false));
    pin_path_props.insert("speed".to_owned(), TwinPropValue::Float(1.35));
    let warning_pin_bob = TwinSceneNode {
        id: "tf-warning-pin-bob".to_owned(),
        name: "告警标上下浮动".to_owned(),
        parent_id: Some("tf-warning-pin".to_owned()),
        kind: TwinNodeKind::PathAnimation,
        visible: true,
        selectable: false,
        payload: Some(TwinNodePayload::PathAnimation {
            target_node_id: "tf-warning-pin".to_owned(),
            waypoints: vec![
                [5.8, 7.85, 16.8],
                [5.8, 8.55, 16.8],
                [5.8, 9.25, 16.8],
                [5.8, 8.55, 16.8],
            ],
            trail_kind: TwinPathTrailKind::Pipe,
            trail_size: 0.0,
            passed_texture_url: None,
            unpassed_texture_url: None,
            playing: true,
            loop_anim: true,
            speed: 1.35,
            start_frame: 0.0,
            end_frame: 3600.0,
            ext: Box::new(TwinPathAnimationExt {
                show_trail: false,
                hide_passed: true,
                hide_unpassed: true,
                curve_smooth: 0.85,
                use_node_rotation: true,
                closed: true,
                ..TwinPathAnimationExt::default()
            }),
        }),
        extra_props: pin_path_props,
        ..TwinSceneNode::default()
    };

    // Animated flowing pipeline overlays tracing the cyan & orange orthogonal pipe network.
    let pipe_flow_blue = make_flowing_pipeline(
        "tf-flow-pipe-blue",
        "蓝色输料流动管线",
        vec![
            [-5.85, 0.58, 16.8],
            [-4.8, 0.58, 16.8],
            [-4.8, 0.37, 16.0],
            [-4.8, 0.35, 8.7],
            [11.8, 0.35, 8.7],
            [11.8, 0.35, 5.1],
            [11.8, -0.052, 4.58],
            [11.8, -0.052, 2.1],
            [11.8, 0.35, 1.5],
            [11.8, 0.35, -3.3],
            [11.8, -0.052, -3.9],
            [11.8, -0.052, -6.7],
            [11.8, 0.35, -7.3],
            [11.8, 0.35, -13.5],
            [4.5, 0.35, -13.5],
        ],
        0.143,
        1.45,
        "#22b4ff",
        "#60dcff",
        2.6,
    );
    let pipe_flow_orange_1 = make_flowing_pipeline(
        "tf-flow-pipe-orange-1",
        "橙色输料流动管线-1",
        vec![
            [-3.5, 0.145, -13.5],
            [-3.5, 0.145, -7.3],
            [-3.5, -0.032, -6.7],
            [-3.5, -0.032, -3.9],
            [-3.5, 0.145, -3.3],
            [-3.5, 0.145, -0.55],
            [20.4, 0.145, -0.55],
        ],
        0.074,
        1.0,
        "#ff6818",
        "#ffaa44",
        2.5,
    );
    let pipe_flow_orange_2 = make_flowing_pipeline(
        "tf-flow-pipe-orange-2",
        "橙色输料流动管线-2",
        vec![
            [5.8, 0.145, 14.2],
            [5.8, 0.145, 12.55],
            [20.4, 0.145, 12.55],
            [20.4, 0.145, 5.1],
            [20.4, -0.032, 4.58],
            [20.4, -0.032, 2.1],
            [20.4, 0.145, 1.5],
            [20.4, 0.145, -3.3],
            [20.4, -0.032, -3.9],
            [20.4, -0.032, -6.7],
            [20.4, 0.145, -7.3],
            [20.4, 0.145, -13.5],
            [14.5, 0.145, -13.5],
        ],
        0.074,
        0.9,
        "#ff6818",
        "#ffaa44",
        2.4,
    );

    // The inner lane crosses the three recessed pipe runs. The outer lane
    // goes around the service silos, beyond the back row of bullet tanks.
    let (tf_trk_1, tf_path_1) = make_moving_truck(
        "tf-truck-1",
        "储罐区槽车-01",
        "truck_amber.glb",
        vec![
            [-31.5, 0.0, 3.35],
            [29.0, 0.0, 3.35],
            [37.5, 0.0, -4.0],
            [37.5, 0.0, -35.0],
            [27.5, 0.0, -44.0],
            [-27.5, 0.0, -44.0],
            [-37.5, 0.0, -35.0],
            [-37.5, 0.0, -4.0],
        ],
        5.9,
        0.88,
        0.08,
    );
    let (tf_trk_2, tf_path_2) = make_moving_truck(
        "tf-truck-2",
        "储罐区槽车-02",
        "truck_blue.glb",
        vec![
            [22.0, 0.0, 22.4],
            [-30.0, 0.0, 22.4],
            [-42.0, 0.0, 8.0],
            [-42.0, 0.0, -39.0],
            [-30.0, 0.0, -48.0],
            [30.0, 0.0, -48.0],
            [42.0, 0.0, -39.0],
            [42.0, 0.0, 8.0],
        ],
        5.0,
        0.96,
        0.45,
    );

    let (tf_trk_3, tf_path_3) = make_moving_truck(
        "tf-truck-3",
        "储罐区槽车-03",
        "truck_blue.glb",
        vec![
            [-29.0, 0.0, -5.3],
            [28.0, 0.0, -5.3],
            [35.0, 0.0, -12.0],
            [35.0, 0.0, -35.0],
            [28.0, 0.0, -40.0],
            [-28.0, 0.0, -40.0],
            [-35.0, 0.0, -35.0],
            [-35.0, 0.0, -12.0],
        ],
        4.5,
        0.88,
        0.08,
    );

    let postfx_node = make_postfx_config_node("tf-postfx-cfg", FactoryTheme::Dark);
    let blur_node = make_hud_blur_node("tf-hud-blur", FactoryTheme::Dark, true);
    let nodes = vec![
        make_group(
            "group-models",
            "模型",
            "models",
            vec![
                tf_glb.id.clone(),
                postfx_node.id.clone(),
                blur_node.id.clone(),
            ],
        ),
        tf_glb,
        postfx_node,
        blur_node,
        make_group(
            "group-vehicles",
            "车辆",
            "vehicles",
            vec![
                tf_trk_1.id.clone(),
                tf_trk_2.id.clone(),
                tf_trk_3.id.clone(),
            ],
        ),
        tf_trk_1,
        tf_path_1,
        tf_trk_2,
        tf_path_2,
        tf_trk_3,
        tf_path_3,
        make_group(
            "group-effects",
            "特效",
            "effects",
            vec![
                warning_pin.id.clone(),
                pipe_flow_blue.id.clone(),
                pipe_flow_orange_1.id.clone(),
                pipe_flow_orange_2.id.clone(),
            ],
        ),
        warning_pin,
        warning_pin_bob,
        pipe_flow_blue,
        pipe_flow_orange_1,
        pipe_flow_orange_2,
    ];

    let presets = vec![
        TwinCameraPresetView {
            id: "tf-hero".to_owned(),
            name: "储罐区总览".to_owned(),
            position: hero_pose.position,
            target: hero_pose.target,
            duration_sec: 1.2,
            fov: Some(TANK_FOV),
            rotation_deg: None,
        },
        TwinCameraPresetView {
            id: "tf-hot-sphere".to_owned(),
            name: "高温球罐特写".to_owned(),
            position: [-14.0, 9.0, 6.5],
            target: [-3.5, 4.8, -13.5],
            duration_sec: 1.6,
            fov: Some(35.0),
            rotation_deg: None,
        },
        TwinCameraPresetView {
            id: "tf-front-row".to_owned(),
            name: "前排立罐巡检".to_owned(),
            position: [-27.3, 11.0, 36.8],
            target: [2.7, 3.2, 14.8],
            duration_sec: 1.8,
            fov: Some(36.0),
            rotation_deg: None,
        },
    ];

    let twin_doc = TwinSceneDocument {
        schema_version: 2,
        scene_settings: settings,
        sky,
        cameras: vec![TwinCameraDef {
            id: "cam-main".to_owned(),
            name: "储罐区相机".to_owned(),
            kind: TwinCameraKind::ArcRotate,
            pose: hero_pose,
            fov: TANK_FOV,
            near: 0.4,
            far: 700.0,
            view_size: 1.0,
            z_distance: [0.4, 700.0],
            presets,
            limits: TwinCameraLimits {
                min_radius: 5.0,
                max_radius: 190.0,
                min_beta_deg: 5.0,
                max_beta_deg: 84.0,
                ..TwinCameraLimits::default()
            },
            ..TwinCameraDef::default()
        }],
        materials,
        nodes,
        ..TwinSceneDocument::default()
    };

    let mut proxy = make_3d_layer(
        "储罐区烘焙模型",
        "3d-model",
        [0.0, -50.0, 0.0],
        [0.01, 0.01, 0.01],
        [0.08, 0.14, 0.24],
    );
    proxy.id = "layer-proxy-tank-farm".to_owned();

    let embedded = BoardLayerStack {
        id: format!("scene-{board_id}"),
        name: board_name.to_owned(),
        view: SceneView::Scene,
        camera: hero_pose,
        settings: BoardSettings::default(),
        layers: vec![proxy],
        twin_scene_doc: Some(twin_doc),
    };
    let mut viewport = make_2d_layer(
        "vp-tank-farm",
        board_name,
        WidgetCategory::ThreeD,
        "3d-whaletwin",
        [0.0, 0.0, 1920.0, 1080.0],
        [0.06, 0.11, 0.18],
        WidgetConfig::default(),
    );
    viewport.twin_scene = Some(Box::new(embedded));

    let mut layers = vec![viewport];
    let hud_layers = build_hud_layers(board_id, FactoryTheme::Dark, &HUD_DATA_TANK_FARM);
    let hud_ids: Vec<String> = hud_layers.iter().map(|l| l.id.clone()).collect();
    layers.extend(hud_layers);
    layers.extend(build_floating_toolbar(
        board_id,
        FactoryTheme::Dark,
        true,
        true,
    ));
    (wrap_board_doc(board_id, board_name, layers), hud_ids)
}

fn nav_rule(id: &str, target_board: &str) -> Value {
    json!({
        "id": id,
        "enabled": true,
        "trigger": "click",
        "action": "navigate-board",
        "target": target_board,
        "order": "parallel",
        "delayMs": 0
    })
}

fn fly_rule(
    id: &str,
    preset_id: &str,
    duration_sec: f64,
    delay_ms: u32,
    sequential: bool,
) -> Value {
    json!({
        "id": id,
        "enabled": true,
        "trigger": "click",
        "action": "camera-preset-flyto",
        "target": format!("cam-main::{preset_id}"),
        "actionPayload": format!("{{\"durationSec\":{duration_sec:.1}}}"),
        "order": if sequential { "sequential" } else { "parallel" },
        "delayMs": delay_ms
    })
}

fn toggle_hud_rules(prefix: &str, hud_ids: &[String], blur_node_id: &str) -> Vec<Value> {
    let mut rules = Vec::with_capacity(hud_ids.len() + 3);
    for (idx, layer_id) in hud_ids.iter().enumerate() {
        rules.push(json!({
            "id": format!("{prefix}-tog-hud-{idx}"),
            "enabled": true,
            "trigger": "click",
            "action": "toggle-layer",
            "target": layer_id,
            "order": "parallel",
            "delayMs": 0
        }));
    }
    for (suffix, target) in [
        ("blur", blur_node_id.to_owned()),
        ("icon-on", format!("{prefix}-tb-hud")),
        ("icon-off", format!("{prefix}-tb-hud-off")),
    ] {
        rules.push(json!({
            "id": format!("{prefix}-tog-{suffix}"),
            "enabled": true,
            "trigger": "click",
            "action": "toggle-layer",
            "target": target,
            "order": "parallel",
            "delayMs": 0
        }));
    }
    rules
}

fn factory_tour_rules(prefix: &str) -> Vec<Value> {
    vec![
        fly_rule(&format!("{prefix}-tour-0"), "preset-tour-low", 2.0, 0, true),
        fly_rule(
            &format!("{prefix}-tour-1"),
            "preset-gallery",
            2.0,
            2600,
            true,
        ),
        fly_rule(&format!("{prefix}-tour-2"), "preset-roofs", 1.8, 2500, true),
        fly_rule(&format!("{prefix}-tour-3"), "preset-gate", 2.0, 2400, true),
        fly_rule(&format!("{prefix}-tour-4"), "preset-hero", 2.2, 2600, true),
    ]
}

fn tank_farm_tour_rules(prefix: &str) -> Vec<Value> {
    vec![
        fly_rule(&format!("{prefix}-tour-0"), "tf-hot-sphere", 1.8, 0, true),
        fly_rule(&format!("{prefix}-tour-1"), "tf-front-row", 1.8, 2400, true),
        fly_rule(&format!("{prefix}-tour-2"), "tf-hero", 1.8, 2400, true),
    ]
}

fn build_board_layer_interactions(
    board_id: &str,
    day_hud_ids: &[String],
    tf_hud_ids: &[String],
) -> Value {
    match board_id {
        BOARD_DARK_HUD => json!({
            format!("{board_id}-tb-theme"): [nav_rule("r-dh-theme", BOARD_DAY_HUD)],
            format!("{board_id}-tb-tour"): factory_tour_rules(board_id),
            format!("{board_id}-tb-home"): [fly_rule("r-dh-home", "preset-hero", 1.2, 0, false)],
            format!("{board_id}-tb-hud"): [nav_rule("r-dh-hud", BOARD_DARK_CLEAN)],
        }),
        BOARD_DAY_HUD => {
            let hud_toggle = toggle_hud_rules(board_id, day_hud_ids, "fx-hud-blur");
            json!({
                format!("{board_id}-tb-theme"): [nav_rule("r-day-theme", BOARD_DARK_HUD)],
                format!("{board_id}-tb-tour"): factory_tour_rules(board_id),
                format!("{board_id}-tb-home"): [fly_rule("r-day-home", "preset-hero", 1.2, 0, false)],
                format!("{board_id}-tb-hud"): hud_toggle.clone(),
                format!("{board_id}-tb-hud-off"): hud_toggle,
            })
        }
        BOARD_DARK_CLEAN => json!({
            format!("{board_id}-tb-theme"): [nav_rule("r-dc-theme", BOARD_DAY_HUD)],
            format!("{board_id}-tb-tour"): factory_tour_rules(board_id),
            format!("{board_id}-tb-home"): [fly_rule("r-dc-home", "preset-hero", 1.2, 0, false)],
            format!("{board_id}-tb-hud"): [nav_rule("r-dc-hud", BOARD_DARK_HUD)],
        }),
        BOARD_TANK_FARM => {
            let hud_toggle = toggle_hud_rules(board_id, tf_hud_ids, "tf-hud-blur");
            json!({
                format!("{board_id}-tb-theme"): [nav_rule("r-tf-theme", BOARD_DAY_HUD)],
                format!("{board_id}-tb-tour"): tank_farm_tour_rules(board_id),
                format!("{board_id}-tb-home"): [nav_rule("r-tf-home", BOARD_DARK_HUD)],
                format!("{board_id}-tb-hud"): hud_toggle.clone(),
                format!("{board_id}-tb-hud-off"): hud_toggle,
            })
        }
        _ => json!({}),
    }
}

pub(crate) fn template_smart_factory_baked() -> ProjectTemplate {
    let (dark_hud, _) = build_factory_board(BOARD_DARK_HUD, "暗色全景", FactoryTheme::Dark, true);
    let (day_hud, day_hud_ids) =
        build_factory_board(BOARD_DAY_HUD, "白模日景", FactoryTheme::Day, true);
    let (dark_clean, _) =
        build_factory_board(BOARD_DARK_CLEAN, "暗色纯净", FactoryTheme::Dark, false);
    let (tank_farm, tf_hud_ids) = build_tank_farm_board();

    let base_dtpj = scene::build_dtpj_from_board_docs(
        "智慧工厂烘焙数字孪生",
        &[
            (BOARD_DARK_HUD, "暗色全景", &dark_hud),
            (BOARD_DAY_HUD, "白模日景", &day_hud),
            (BOARD_DARK_CLEAN, "暗色纯净", &dark_clean),
            (BOARD_TANK_FARM, "储罐区详情", &tank_farm),
        ],
        None,
        None,
    );
    let dtpj = scene::rewrite_dtpj_runtime_json(&base_dtpj, "", |boards_meta, runtimes| {
        for (meta, rt) in boards_meta.iter().zip(runtimes.iter_mut()) {
            let map = build_board_layer_interactions(&meta.id, &day_hud_ids, &tf_hud_ids);
            if let Some(obj) = rt.as_object_mut() {
                obj.insert("layerInteractions".to_owned(), map);
            }
        }
        Ok(())
    })
    .map_or(base_dtpj, |(bytes, ())| bytes);

    ProjectTemplate {
        id: "smart-factory-baked".to_owned(),
        category: TemplateCategoryKind::Twin,
        name: "智慧工厂烘焙数字孪生".to_owned(),
        description: "Sculta 精密硬表面 + Blender Cycles Metal 2K 烘焙 GI/AO + Bevy 实时 WebGPU（SSR/CAS/局部泛光/全息液位/白烟粒子/流动管线/货车路径），含暗色全景、白模日景、暗色纯净与储罐区详情 4 个可交互看板。".to_owned(),
        suggested_name: "智慧工厂烘焙数字孪生".to_owned(),
        dtpj_snapshot: dtpj,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use digitaltwin_scene::RenderMode;

    #[test]
    fn factory_keeps_detail_across_views_and_the_hud() {
        for (theme, is_tank) in [
            (FactoryTheme::Dark, false),
            (FactoryTheme::Dark, true),
            (FactoryTheme::Day, false),
        ] {
            let (settings, sky) = make_base_settings(theme, is_tank);
            let pp = settings.post_process;
            assert!(!pp.dof.enabled && !pp.glow.enabled);
            assert!(!pp.bloom.enabled || (pp.bloom.weight <= 0.4 && pp.bloom.kernel <= 17.0));
            assert!(sky.fog.start_distance >= if is_tank { 130.0 } else { 260.0 });
            assert!(sky.fog.end_distance > sky.fog.start_distance);
            let hud = make_hud_blur_node("hud", theme, is_tank);
            assert_eq!(hud.extra_props["edgeBlurTop"], TwinPropValue::Float(0.0));
            assert!(
                matches!(hud.extra_props["edgeBlurRadiusPx"], TwinPropValue::Float(r) if r <= 1.5)
            );
            let fx = make_postfx_config_node("postfx", theme);
            assert!(!fx.extra_props.contains_key("dofAutoFocusTarget"));
            assert!(
                matches!(fx.extra_props["casStrength"], TwinPropValue::Float(s) if (0.2..=0.4).contains(&s))
            );
        }
    }

    #[test]
    fn runtime_anchors_match_baked_geometry() {
        // These coordinates are exported by Blender in Bevy's Y-up space.
        let manifest: Value = serde_json::from_str(include_str!(
            "../../kits/smart-factory/v2/scene_manifest.json"
        ))
        .expect("smart factory asset manifest");
        let xyz = |value: &Value| {
            serde_json::from_value::<[f32; 3]>(value.clone()).expect("asset position")
        };
        let (dark, _) = build_factory_board(BOARD_DARK_HUD, "暗色全景", FactoryTheme::Dark, true);
        let (day, _) = build_factory_board(BOARD_DAY_HUD, "白模日景", FactoryTheme::Day, true);
        let (farm, _) = build_tank_farm_board();
        for (board, name) in [
            (dark, "factory_dark"),
            (day, "factory_day"),
            (farm, "tank_farm"),
        ] {
            let model = &manifest[name];
            let scene = board
                .active_board
                .layers
                .iter()
                .filter_map(|layer| layer.twin_scene.as_deref())
                .find_map(|stack| stack.twin_scene_doc.as_ref())
                .expect("embedded scene");
            let node = |id: &str| scene.nodes.iter().find(|n| n.id == id).expect("scene node");
            let hero = &model["cameras"]["hero"];
            assert_eq!(scene.cameras[0].pose.position, xyz(&hero["pos"]));
            assert_eq!(scene.cameras[0].pose.target, xyz(&hero["target"]));
            assert_eq!(scene.cameras[0].fov, hero["fov"].as_f64().unwrap() as f32);
            let presets = &scene.cameras[0].presets;
            assert_eq!(presets.len(), model["cameras"].as_object().unwrap().len());
            for preset in presets {
                let key = match preset.id.as_str() {
                    "preset-hero" | "tf-hero" => "hero",
                    "preset-tour-low" => "tour_low",
                    "preset-gallery" => "closeup_gallery",
                    "preset-roofs" => "closeup_roofs",
                    "preset-gate" => "closeup_gate",
                    "tf-hot-sphere" => "closeup_hot_sphere",
                    "tf-front-row" => "front_row",
                    id => panic!("missing Blender camera for {id}"),
                };
                let pose = &model["cameras"][key];
                assert_eq!(preset.position, xyz(&pose["pos"]), "{name}/{key}");
                assert_eq!(preset.target, xyz(&pose["target"]), "{name}/{key}");
                assert_eq!(
                    preset.fov,
                    Some(pose["fov"].as_f64().unwrap() as f32),
                    "{name}/{key}"
                );
            }
            if name == "tank_farm" {
                assert_eq!(node("tf-warning-pin").position, xyz(&model["warning_pin"]));
                for (i, id) in [
                    "tf-flow-pipe-blue",
                    "tf-flow-pipe-orange-1",
                    "tf-flow-pipe-orange-2",
                ]
                .iter()
                .enumerate()
                {
                    let Some(TwinNodePayload::Pipeline { points, .. }) = &node(id).payload else {
                        panic!("missing pipeline for {id}");
                    };
                    let path: Vec<_> = model["pipes"][i]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(xyz)
                        .collect();
                    assert_eq!(points, &path, "pipe and floor lighting diverged for {id}");
                }
            } else {
                assert_eq!(
                    node("node-accent-tank-orange").position,
                    xyz(&model["orange_tank"])
                );
                assert_eq!(
                    node("fx-smoke-stack").position,
                    xyz(&model["smoke_emitters"]["smokestack"])
                );
                assert_eq!(
                    node("fx-smoke-tower").position,
                    xyz(&model["smoke_emitters"]["orange_tower"])
                );
                let gate = node("factory-gate");
                assert_eq!(gate.position, xyz(&model["gate"]["position"]));
                assert_eq!(
                    gate.extra_props["animation-loop"],
                    TwinPropValue::Bool(false)
                );
                assert_eq!(model["gate"]["loop"], false);
                let Some(TwinNodePayload::GltfModel { active_clip, .. }) = &gate.payload else {
                    panic!("missing gate animation");
                };
                assert_eq!(active_clip.as_deref(), model["gate"]["clip"].as_str());
            }
        }
    }

    #[test]
    fn template_encodes_toolbar_interactions_and_remaps_board_ids() {
        let tpl = template_smart_factory_baked();
        let (boards, runtimes) =
            scene::extract_dtpj_runtime_json(&tpl.dtpj_snapshot).expect("extract template runtime");
        assert_eq!(boards.len(), 4);
        assert_eq!(runtimes.len(), 4);
        for (meta, rt) in boards.iter().zip(runtimes.iter()) {
            let li = rt
                .get("layerInteractions")
                .and_then(Value::as_object)
                .expect("board runtime stub must carry layerInteractions");
            for suffix in ["tb-theme", "tb-tour", "tb-home", "tb-hud"] {
                let key = format!("{}-{suffix}", meta.id);
                assert!(
                    li.get(&key)
                        .and_then(Value::as_array)
                        .is_some_and(|a| !a.is_empty()),
                    "missing toolbar interactions for {key}"
                );
            }
        }

        // Simulate `create_project` regenerating board UUIDs and verify `navigate-board` targets remap.
        let cloned = scene::rewrite_dtpj(
            &tpl.dtpj_snapshot,
            Some("clone"),
            Some("proj-1"),
            Some("rev-1"),
            None,
            None,
            0,
            Some(RenderMode::Editor),
            true,
            None,
        )
        .expect("rewrite_dtpj regenerate_board_ids");
        let (new_boards, new_runtimes) =
            scene::extract_dtpj_runtime_json(&cloned).expect("extract cloned runtime");
        let new_day_id = &new_boards[1].id;
        let new_tf_id = &new_boards[3].id;
        assert_ne!(new_day_id, BOARD_DAY_HUD);
        assert_ne!(new_tf_id, BOARD_TANK_FARM);
        let dark_theme_target = new_runtimes[0]["layerInteractions"]["board-dark-hud-tb-theme"][0]
            ["target"]
            .as_str()
            .expect("remapped theme target");
        assert_eq!(dark_theme_target, new_day_id);

        // Also check embedded 3D `TwinInteractionRule` orange-tank drill-down target remapped.
        let parsed = scene::validate_dtpj(&cloned).expect("valid cloned dtpj");
        let snap0 = parsed.boards().get(0).canvas_snapshot().bytes();
        let doc0 = scene::validate_dtcd(snap0)
            .expect("valid cloned dtcd")
            .document;
        let vp0 = doc0
            .active_board
            .layers
            .iter()
            .find(|l| l.id == "vp-board-dark-hud")
            .expect("viewport layer");
        let twin0 = vp0
            .twin_scene
            .as_deref()
            .and_then(|s| s.twin_scene_doc.as_ref())
            .expect("embedded twin scene");
        let drill = twin0
            .interactions
            .iter()
            .find(|r| r.target_node_id.as_deref() == Some("node-accent-tank-orange"))
            .expect("orange tank drill-down rule");
        assert_eq!(&drill.target, new_tf_id);

        // Day and Tank Farm boards include initially-hidden `tb-hud-off` swapped eye icons.
        for (idx, orig_id) in [(1, BOARD_DAY_HUD), (3, BOARD_TANK_FARM)] {
            let snap = parsed.boards().get(idx).canvas_snapshot().bytes();
            let doc = scene::validate_dtcd(snap).expect("valid dtcd").document;
            let off_id = format!("{orig_id}-tb-hud-off");
            let off_layer = doc
                .active_board
                .layers
                .iter()
                .find(|l| l.id == off_id)
                .expect("tb-hud-off icon layer");
            assert!(off_layer.hidden, "{off_id} must start hidden");
            let rules = new_runtimes[idx]["layerInteractions"][&format!("{orig_id}-tb-hud")]
                .as_array()
                .expect("tb-hud toggle rules");
            assert!(
                rules
                    .iter()
                    .any(|r| r["target"].as_str() == Some(off_id.as_str())),
                "{orig_id}-tb-hud must toggle {off_id}"
            );
            assert!(
                new_runtimes[idx]["layerInteractions"][&off_id]
                    .as_array()
                    .is_some_and(|a| a.len() == rules.len()),
                "{off_id} must carry matching restore rules"
            );
        }
    }

    #[test]
    fn hud_boards_have_distinct_kpis() {
        assert_ne!(HUD_DATA_DARK.kpi_r1.value, HUD_DATA_DAY.kpi_r1.value);
        assert_ne!(HUD_DATA_DARK.kpi_r1.value, HUD_DATA_TANK_FARM.kpi_r1.value);
        assert_ne!(HUD_DATA_DAY.kpi_r1.value, HUD_DATA_TANK_FARM.kpi_r1.value);
        assert_ne!(HUD_DATA_DARK.kpi_l1_val, HUD_DATA_DAY.kpi_l1_val);
        assert_ne!(HUD_DATA_DARK.kpi_r4.value, HUD_DATA_DAY.kpi_r4.value);
    }
}
