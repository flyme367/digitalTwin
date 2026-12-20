//! Shanhaibi 6-layer board compositor, artboard background/grid, and carousel transitions.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use digitaltwin_kits::{
    KitCameraKindIr, KitKind, KitNodeKindIr, KitOptValue, KitScene3d, KitVisual,
    extract_scene3d_ir, paint::KitPointer, paint_wastewater, scene3d_should_load,
};
use digitaltwin_scene::{
    ActiveRole, ArtboardTransform, BackgroundFillMode, BoardLayerStack, BoardSettings, CameraPose,
    CanvasDocument, CarouselAnimation, LayerNode, RenderMode, SceneView, TwinAoMode, TwinCameraDef,
    TwinCameraKind, TwinDayNightMode, TwinFaceCameraMode, TwinLight3dMode, TwinMaterialDef,
    TwinMaterialKind, TwinNodeKind, TwinNodePayload, TwinPbrMaterialConfig, TwinPrimitiveShape,
    TwinPropValue, TwinSceneDocument, TwinSceneNode, TwinSceneSettings, TwinSkySettings,
    TwinSkyType, TwinWaterMaterialConfig, TwinWeatherKind, compute_artboard_viewport,
    layer_rect_on_board,
};
use egui::{
    Align2, Color32, CornerRadius, FontId, LayerId, Pos2, Rect, Shape, Stroke, StrokeKind, Vec2,
    emath::Rot2, epaint::PathShape, layers::ShapeIdx, pos2, vec2,
};

use crate::{RenderContextData, components};

pub(crate) fn rgba_to_color32([r, g, b, a]: [u8; 4], alpha_mul: f32) -> Color32 {
    let scaled_a = ((f32::from(a) * alpha_mul.clamp(0.0, 1.0)).round()).clamp(0.0, 255.0) as u8;
    Color32::from_rgba_unmultiplied(r, g, b, scaled_a)
}

pub(crate) fn unit_rgb_to_color32([r, g, b]: [f32; 3], alpha_mul: f32) -> Color32 {
    let to_u8 = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    let a = (alpha_mul.clamp(0.0, 1.0) * 255.0).round() as u8;
    Color32::from_rgba_unmultiplied(to_u8(r), to_u8(g), to_u8(b), a)
}

/// Finds the topmost visible embedded 3D WhaleTwin (`鲸孪生`) layer on a 2D board
/// and returns `(layer, embedded_3d_scene, clipped_screen_rect)`.
#[must_use]
pub fn find_embedded_twin<'a>(
    doc: &'a CanvasDocument,
    viewport_rect: Rect,
    transform: ArtboardTransform,
) -> Option<(&'a LayerNode, &'a BoardLayerStack, Rect)> {
    if doc.active_board.view == SceneView::Scene {
        return None;
    }
    let settings = &doc.active_board.settings;
    let artboard_rect = Rect::from_min_size(
        pos2(
            viewport_rect.left() + transform.origin_x,
            viewport_rect.top() + transform.origin_y,
        ),
        vec2(
            settings.width_px * transform.scale_x,
            settings.height_px * transform.scale_y,
        ),
    );
    let clipped_artboard = artboard_rect.intersect(viewport_rect);
    if !clipped_artboard.is_positive() {
        return None;
    }

    let search_board =
        |board: &'a BoardLayerStack| -> Option<(&'a LayerNode, &'a BoardLayerStack, Rect)> {
            for layer in board.layers.iter().rev() {
                if digitaltwin_scene::is_layer_effectively_hidden(layer, &board.layers)
                    || layer.style.opacity <= 0.005
                    || !layer.widget_config.should_load
                {
                    continue;
                }
                let Some(twin) = layer.twin_scene.as_deref() else {
                    continue;
                };
                let local_rect =
                    layer_rect_on_board(layer, board.settings.width_px, board.settings.height_px);
                let vp_rect = Rect::from_min_size(
                    pos2(
                        artboard_rect.left() + local_rect.x * transform.scale_x,
                        artboard_rect.top() + local_rect.y * transform.scale_y,
                    ),
                    vec2(
                        local_rect.w * transform.scale_x,
                        local_rect.h * transform.scale_y,
                    ),
                );
                let clipped = vp_rect.intersect(clipped_artboard);
                if clipped.width() >= 2.0 && clipped.height() >= 2.0 {
                    return Some((layer, twin, clipped));
                }
            }
            None
        };

    search_board(&doc.active_board).or_else(|| {
        if doc.active_role != ActiveRole::Back {
            doc.backboard.as_ref().and_then(search_board)
        } else {
            None
        }
    })
}

/// Finds the transparent 3D viewport cutout rectangle for either an embedded `3d-whaletwin`
/// layer OR a `KitKind::Scene3D` (`widget.3d.city-builder`) kit with `shouldLoad != false`.
#[must_use]
pub fn find_embedded_twin_hole(
    doc: &CanvasDocument,
    kits: &HashMap<String, KitVisual>,
    viewport_rect: Rect,
    transform: ArtboardTransform,
) -> Option<Rect> {
    if let Some((_, _, rect)) = find_embedded_twin(doc, viewport_rect, transform) {
        return Some(rect);
    }
    if doc.active_board.view == SceneView::Scene {
        return None;
    }
    let settings = &doc.active_board.settings;
    let artboard_rect = Rect::from_min_size(
        pos2(
            viewport_rect.left() + transform.origin_x,
            viewport_rect.top() + transform.origin_y,
        ),
        vec2(
            settings.width_px * transform.scale_x,
            settings.height_px * transform.scale_y,
        ),
    );
    let clipped_artboard = artboard_rect.intersect(viewport_rect);
    if !clipped_artboard.is_positive() {
        return None;
    }

    let search_kit_board = |board: &BoardLayerStack| -> Option<Rect> {
        for layer in board.layers.iter().rev() {
            if digitaltwin_scene::is_layer_effectively_hidden(layer, &board.layers)
                || layer.style.opacity <= 0.005
                || !layer.widget_config.should_load
            {
                continue;
            }
            let Some(kit) = kits.get(&layer.id) else {
                continue;
            };
            if kit.kind != KitKind::Scene3D {
                continue;
            }
            let Some(scene3d) = kit.scene3d.as_ref() else {
                continue;
            };
            if !scene3d_should_load(scene3d) {
                continue;
            }
            let local_rect =
                layer_rect_on_board(layer, board.settings.width_px, board.settings.height_px);
            let vp_rect = Rect::from_min_size(
                pos2(
                    artboard_rect.left() + local_rect.x * transform.scale_x,
                    artboard_rect.top() + local_rect.y * transform.scale_y,
                ),
                vec2(
                    local_rect.w * transform.scale_x,
                    local_rect.h * transform.scale_y,
                ),
            );
            let clipped = vp_rect.intersect(clipped_artboard);
            if clipped.width() >= 2.0 && clipped.height() >= 2.0 {
                return Some(clipped);
            }
        }
        None
    };

    search_kit_board(&doc.active_board).or_else(|| {
        if doc.active_role != ActiveRole::Back {
            doc.backboard.as_ref().and_then(search_kit_board)
        } else {
            None
        }
    })
}

fn kit_opt_to_twin_prop(val: &KitOptValue) -> Option<TwinPropValue> {
    match val {
        KitOptValue::Bool(b) => Some(TwinPropValue::Bool(*b)),
        KitOptValue::Int(i) => Some(TwinPropValue::Int(*i)),
        KitOptValue::Float(f) => Some(TwinPropValue::Float(*f)),
        KitOptValue::Str(s) => Some(TwinPropValue::Str(s.clone())),
        KitOptValue::File(f) => {
            if !f.relative_path.is_empty() {
                Some(TwinPropValue::Str(f.relative_path.clone()))
            } else if !f.element_path.is_empty() {
                Some(TwinPropValue::Str(f.element_path.clone()))
            } else {
                None
            }
        }
        KitOptValue::Vec(items) => {
            if items.len() == 3
                && items
                    .iter()
                    .all(|v| matches!(v, KitOptValue::Float(_) | KitOptValue::Int(_)))
            {
                let as_f32 = |v: &KitOptValue| match v {
                    KitOptValue::Float(f) => *f as f32,
                    KitOptValue::Int(i) => *i as f32,
                    _ => 0.0,
                };
                Some(TwinPropValue::Vec3([
                    as_f32(&items[0]),
                    as_f32(&items[1]),
                    as_f32(&items[2]),
                ]))
            } else if items.iter().all(|v| matches!(v, KitOptValue::Str(_))) {
                let strs = items
                    .iter()
                    .filter_map(|v| match v {
                        KitOptValue::Str(s) => Some(s.clone()),
                        _ => None,
                    })
                    .collect();
                Some(TwinPropValue::StrList(strs))
            } else if items
                .iter()
                .all(|v| matches!(v, KitOptValue::Float(_) | KitOptValue::Int(_)))
            {
                let nums = items
                    .iter()
                    .filter_map(|v| match v {
                        KitOptValue::Float(f) => Some(*f),
                        KitOptValue::Int(i) => Some(*i as f64),
                        _ => None,
                    })
                    .collect();
                Some(TwinPropValue::FloatList(nums))
            } else {
                None
            }
        }
        KitOptValue::Map(map) => {
            let is_file = matches!(
                map.get("__opt_type").or_else(|| map.get("optType")),
                Some(KitOptValue::Str(t)) if t == "file"
            );
            if !is_file {
                return None;
            }
            ["relativePath", "elementPath"]
                .into_iter()
                .find_map(|key| match map.get(key) {
                    Some(KitOptValue::Str(s)) if !s.trim().is_empty() => Some(s.clone()),
                    _ => None,
                })
                .map(TwinPropValue::Str)
        }
    }
}

fn map_ir_node_kind(kind: KitNodeKindIr) -> TwinNodeKind {
    match kind {
        KitNodeKindIr::TransformGroup => TwinNodeKind::TransformGroup,
        KitNodeKindIr::GltfModel => TwinNodeKind::GltfModel,
        KitNodeKindIr::Primitive => TwinNodeKind::Primitive,
        KitNodeKindIr::InstancedMesh => TwinNodeKind::InstancedMesh,
        KitNodeKindIr::ParametricLine => TwinNodeKind::ParametricLine,
        KitNodeKindIr::GisImagery => TwinNodeKind::GisImagery,
        KitNodeKindIr::GisTerrain => TwinNodeKind::GisTerrain,
        KitNodeKindIr::Tiles3d => TwinNodeKind::Tiles3d,
        KitNodeKindIr::GisVector => TwinNodeKind::GisVector,
        KitNodeKindIr::Water => TwinNodeKind::Water,
        KitNodeKindIr::ShallowWater => TwinNodeKind::ShallowWater,
        KitNodeKindIr::Terrain => TwinNodeKind::Terrain,
        KitNodeKindIr::VegetationBrush => TwinNodeKind::VegetationBrush,
        KitNodeKindIr::MaterialBrush => TwinNodeKind::MaterialBrush,
        KitNodeKindIr::Marker => TwinNodeKind::Marker,
        KitNodeKindIr::Flyline => TwinNodeKind::Flyline,
        KitNodeKindIr::Fence => TwinNodeKind::Fence,
        KitNodeKindIr::Pipeline => TwinNodeKind::Pipeline,
        KitNodeKindIr::Streamer => TwinNodeKind::Streamer,
        KitNodeKindIr::Polygon => TwinNodeKind::Polygon,
        KitNodeKindIr::Heatmap => TwinNodeKind::Heatmap,
        KitNodeKindIr::VideoFusion => TwinNodeKind::VideoFusion,
        KitNodeKindIr::MilitaryPlot => TwinNodeKind::MilitaryPlot,
        KitNodeKindIr::PathAnimation => TwinNodeKind::PathAnimation,
        KitNodeKindIr::LayerAnimation => TwinNodeKind::LayerAnimation,
        KitNodeKindIr::ExplodeAnimation => TwinNodeKind::ExplodeAnimation,
        KitNodeKindIr::CarouselAnimation => TwinNodeKind::CarouselAnimation,
        KitNodeKindIr::ParticleSystem => TwinNodeKind::ParticleSystem,
        KitNodeKindIr::SpotLight => TwinNodeKind::SpotLight,
        KitNodeKindIr::PointLight => TwinNodeKind::PointLight,
        KitNodeKindIr::VolumetricCloud => TwinNodeKind::VolumetricCloud,
        KitNodeKindIr::Panorama => TwinNodeKind::Panorama,
    }
}

/// Converts a decoded `DTKT` [`KitScene3d`] tree into an embedded [`BoardLayerStack`]
/// containing a full pure-Rust [`TwinSceneDocument`] (zero JSON).
#[must_use]
pub fn kit_scene3d_to_twin_doc(kit: &KitScene3d) -> BoardLayerStack {
    let ir = extract_scene3d_ir(kit);

    let mut scene_settings = TwinSceneSettings::default();
    scene_settings.world_origin.lon = ir.scene_settings.origin_lon;
    scene_settings.world_origin.lat = ir.scene_settings.origin_lat;
    scene_settings.world_origin.alt = ir.scene_settings.origin_alt;
    scene_settings.day_night.mode = match ir.scene_settings.day_night_mode.as_str() {
        "elapsed" | "pass" => TwinDayNightMode::Elapsed,
        "system" => TwinDayNightMode::System,
        _ => TwinDayNightMode::Manual,
    };
    scene_settings.day_night.hour = ir.scene_settings.day_hour;
    scene_settings.day_night.cycle_minutes = ir.scene_settings.cycle_minutes;
    scene_settings.day_night.timezone = ir.scene_settings.timezone;
    scene_settings.main_camera_id = ir.scene_settings.main_camera_ref.clone();
    scene_settings.light3d.mode = match ir.scene_settings.light3d_mode.as_str() {
        "always" | "on" => TwinLight3dMode::On,
        "mobile" | "mobileOnly" => TwinLight3dMode::MobileOnly,
        "choose" | "promptBeforeLoad" => TwinLight3dMode::PromptBeforeLoad,
        "performance" | "autoByPerformance" => TwinLight3dMode::AutoByPerformance,
        _ => TwinLight3dMode::Off,
    };
    scene_settings.light3d.min_gpu_score = ir.scene_settings.min_gpu_score;
    scene_settings.compass.visible = ir.scene_settings.show_compass;
    scene_settings.compass.offset = ir.scene_settings.compass_offset;
    scene_settings.compass.size = ir.scene_settings.compass_size;
    scene_settings.axis_helper = ir.scene_settings.axis_helper;
    scene_settings.grid.enabled = ir.scene_settings.show_grid;
    scene_settings.background = ir.scene_settings.background.clone();
    scene_settings.post_process.ssr.enabled = ir.scene_settings.ssr_enabled;
    scene_settings.post_process.bloom.enabled = ir.scene_settings.bloom_enabled;
    scene_settings.post_process.bloom.weight = ir.scene_settings.bloom_weight;
    scene_settings.post_process.ao.enabled = ir.scene_settings.ao_enabled;
    if ir.scene_settings.ao_enabled {
        scene_settings.post_process.ao.mode = TwinAoMode::Gtao;
    }
    scene_settings.post_process.exposure.value = ir.scene_settings.exposure_value;

    let mut sky = TwinSkySettings::default();
    sky.sky_type = if ir.sky.is_static {
        TwinSkyType::Static
    } else {
        TwinSkyType::Dynamic
    };
    sky.hdri_url = ir.sky.hdri_url.clone();
    sky.sky_color = ir.sky.sky_color.clone();
    sky.sun.intensity = ir.sky.sun_intensity;
    sky.sun.azimuth_deg = ir.sky.sun_azimuth_deg;
    sky.sun.shadows_enabled = ir.sky.sun_shadows;
    sky.ibl.reflection_intensity = ir.sky.ibl_reflection;
    sky.ibl.diffuse_intensity = ir.sky.ibl_diffuse;
    sky.fog.enabled = ir.sky.fog_enabled;
    sky.fog.density = ir.sky.fog_density;
    sky.clouds.enabled = ir.sky.clouds_enabled;
    sky.weather.weather_type = match ir.sky.weather_type.as_str() {
        "rain" => TwinWeatherKind::Rain,
        "snow" => TwinWeatherKind::Snow,
        _ => TwinWeatherKind::None,
    };
    sky.weather.rain_intensity = ir.sky.rain_intensity;
    sky.weather.snow_intensity = ir.sky.snow_intensity;

    let mut cameras: Vec<TwinCameraDef> = ir
        .cameras
        .iter()
        .map(|cam| {
            let limits = digitaltwin_scene::TwinCameraLimits {
                min_radius: cam.min_radius,
                max_radius: cam.max_radius,
                min_beta_deg: cam.min_beta_deg,
                max_beta_deg: cam.max_beta_deg,
                min_alpha_deg: cam.min_alpha_deg,
                max_alpha_deg: cam.max_alpha_deg,
            };
            let auto_rotate = digitaltwin_scene::TwinAutoRotateSettings {
                enabled: cam.auto_rotate_enabled,
                speed: cam.auto_rotate_speed,
            };
            let presets = cam
                .presets
                .iter()
                .map(|p| digitaltwin_scene::TwinCameraPresetView {
                    id: p.id.clone(),
                    name: p.name.clone(),
                    position: p.position,
                    target: p.target,
                    duration_sec: p.duration_sec,
                    fov: p.fov,
                    rotation_deg: p.rotation_deg,
                })
                .collect();
            TwinCameraDef {
                id: cam.id.clone(),
                name: cam.name.clone(),
                kind: match cam.kind {
                    KitCameraKindIr::ArcRotate => TwinCameraKind::ArcRotate,
                    KitCameraKindIr::Follow => TwinCameraKind::Follow,
                    KitCameraKindIr::Walk => TwinCameraKind::Walk,
                    KitCameraKindIr::Fps => TwinCameraKind::Fps,
                    KitCameraKindIr::ThirdPerson => TwinCameraKind::ThirdPerson,
                    KitCameraKindIr::Cesium => TwinCameraKind::Cesium,
                },
                pose: CameraPose {
                    position: cam.position,
                    target: cam.target,
                },
                ortho: cam.ortho,
                ortho_width: cam.ortho_width,
                fov: cam.fov,
                near: cam.near,
                far: cam.far,
                z_distance: [cam.near, cam.far],
                limits,
                auto_rotate,
                presets,
                initial_preset_id: cam.initial_preset_id.clone(),
                walk_path: cam.walk_path.clone(),
                speed: cam.speed,
                preset_avatar: cam.preset_avatar.clone(),
                ..TwinCameraDef::default()
            }
        })
        .collect();
    if cameras.is_empty() {
        cameras.push(TwinCameraDef::default());
    }
    let primary_pose = cameras[0].pose;

    let materials: Vec<TwinMaterialDef> = ir
        .materials
        .iter()
        .map(|mat| {
            let pbr = TwinPbrMaterialConfig {
                albedo_color: mat.albedo_color.clone(),
                albedo_texture_url: mat.albedo_texture_url.clone(),
                normal_texture_url: mat.normal_texture_url.clone(),
                roughness_metallic_texture_url: mat.roughness_metallic_texture_url.clone(),
                emissive_color: mat.emissive_color.clone(),
                emissive_intensity: mat.emissive_intensity,
                emissive_night_only: mat.emissive_night_only,
                roughness: mat.roughness,
                metallic: mat.metallic,
                alpha: mat.alpha,
                unlit: mat.unlit,
                backface_culling: mat.backface_culling,
                ssr_enabled: mat.ssr_enabled,
                receive_snow: mat.receive_snow,
                receive_water: mat.receive_water,
                receive_ao_region: mat.receive_ao_region,
                ..TwinPbrMaterialConfig::default()
            };
            if mat.is_water {
                TwinMaterialDef {
                    id: mat.id.clone(),
                    name: mat.name.clone(),
                    kind: TwinMaterialKind::Water,
                    pbr: Some(pbr),
                    water: Some(TwinWaterMaterialConfig {
                        wireframe: mat.water_wireframe,
                        foam_width: mat.water_foam_width,
                        anim_speed: mat.water_anim_speed,
                        ..TwinWaterMaterialConfig::default()
                    }),
                    ao_region: None,
                    extra_props: BTreeMap::new(),
                }
            } else {
                TwinMaterialDef {
                    id: mat.id.clone(),
                    name: mat.name.clone(),
                    kind: TwinMaterialKind::Pbr,
                    pbr: Some(pbr),
                    water: None,
                    ao_region: None,
                    extra_props: BTreeMap::new(),
                }
            }
        })
        .collect();

    let nodes: Vec<TwinSceneNode> = ir
        .nodes
        .iter()
        .map(|n| {
            let kind = map_ir_node_kind(n.kind);
            let mut extra_props: BTreeMap<String, TwinPropValue> = BTreeMap::new();
            for (k, v) in &n.options {
                if let Some(pv) = kit_opt_to_twin_prop(v) {
                    extra_props.insert(k.clone(), pv);
                }
            }
            extra_props.insert(
                "kitPieceType".to_owned(),
                TwinPropValue::Str(n.piece_type.clone()),
            );
            if n.clipping_enabled {
                extra_props.insert("clippingEnabled".to_owned(), TwinPropValue::Bool(true));
            }
            let payload = match kind {
                TwinNodeKind::TransformGroup => Some(TwinNodePayload::TransformGroup {
                    kit_piece_type: Some(n.piece_type.clone()),
                    collapsed: false,
                }),
                TwinNodeKind::GltfModel => Some(TwinNodePayload::GltfModel {
                    model_url: n.model_url.clone().unwrap_or_default(),
                    show_sub_elements: n.show_sub_elements,
                    clipping_enabled: false,
                    clipping_normal: [0.0, 1.0, 0.0],
                    clipping_distance: 0.0,
                    animation_clips: n.animation_clips.clone(),
                    active_clip: n.active_clip.clone(),
                }),
                TwinNodeKind::Primitive => {
                    let shape = match n.primitive_shape.as_deref() {
                        Some("plane") => TwinPrimitiveShape::Plane,
                        Some("sphere") => TwinPrimitiveShape::Sphere,
                        Some("cylinder") => TwinPrimitiveShape::Cylinder,
                        Some("cone") => TwinPrimitiveShape::Cone,
                        Some("polygonPlane") => TwinPrimitiveShape::PolygonPlane,
                        Some("curvedPatch") => TwinPrimitiveShape::CurvedPatch,
                        _ => TwinPrimitiveShape::Box,
                    };
                    Some(TwinNodePayload::Primitive {
                        shape,
                        radius: n.radius,
                        hemisphere_ratio: 1.0,
                        width: n.width,
                        height: n.height,
                        depth: n.depth,
                        subdivisions: 12,
                        polygon_points: Vec::new(),
                        use_independent_origin: false,
                        follow_path_rotation: false,
                        receive_decals: false,
                        face_camera: TwinFaceCameraMode::None,
                        skip_shallow_water: false,
                        use_vertex_colors: n.use_vertex_colors,
                        alpha_index: n.alpha_index,
                        reflection_thickness: n.reflection_thickness,
                        vr_ground: false,
                        heat_distortion: false,
                        is_room: n.is_room,
                        clipping_target_id: n.clipping_target_id.clone(),
                    })
                }
                TwinNodeKind::InstancedMesh => Some(TwinNodePayload::InstancedMesh {
                    source_model_url: n.model_url.clone().unwrap_or_default(),
                    instances: Vec::new(),
                    lod_distance: n.lod_distance,
                }),
                TwinNodeKind::Panorama => {
                    let opt_s = |keys: &[&str]| -> Option<String> {
                        for &k in keys {
                            if let Some(TwinPropValue::Str(s)) = extra_props.get(k) {
                                let t = s.trim();
                                if !t.is_empty() {
                                    return Some(t.to_owned());
                                }
                            }
                        }
                        None
                    };
                    let opt_b = |key: &str, def: bool| -> bool {
                        match extra_props.get(key) {
                            Some(TwinPropValue::Bool(b)) => *b,
                            _ => def,
                        }
                    };
                    let opt_f = |key: &str, def: f32| -> f32 {
                        match extra_props.get(key) {
                            Some(TwinPropValue::Float(v)) if v.is_finite() => *v as f32,
                            Some(TwinPropValue::Int(v)) => *v as f32,
                            _ => def,
                        }
                    };
                    Some(TwinNodePayload::Panorama {
                        enabled: opt_b("enable", true) && opt_b("enabled", true),
                        texture_mode: opt_s(&["panorama-texture-type", "textureMode"])
                            .unwrap_or_else(|| "single".to_owned()),
                        media_type: opt_s(&["panorama-type-video", "mediaType"])
                            .unwrap_or_else(|| "image".to_owned()),
                        preset_id: opt_s(&["presetId", "preset"])
                            .unwrap_or_else(|| "clear".to_owned()),
                        texture_url: opt_s(&["panorama-texture", "textureUrl"]),
                        video_url: opt_s(&["panorama-texture-video", "videoUrl"]),
                        cube_faces: [
                            opt_s(&["cubePx", "px"]),
                            opt_s(&["cubePy", "py"]),
                            opt_s(&["cubePz", "pz"]),
                            opt_s(&["cubeNx", "nx"]),
                            opt_s(&["cubeNy", "ny"]),
                            opt_s(&["cubeNz", "nz"]),
                        ],
                        panorama_color: opt_s(&["panorama-color", "panoramaColor"])
                            .unwrap_or_else(|| "#ffffffff".to_owned()),
                        skybox_color: opt_s(&["skybox-color", "skyboxColor"])
                            .unwrap_or_else(|| "#000000".to_owned()),
                        intensity: opt_f("panorama-texture-intensity", opt_f("intensity", 1.0))
                            .clamp(0.0, 100.0),
                        follow_camera_id: opt_s(&["follow-camera", "followCameraId"]),
                        allow_pick: opt_b("allow-pick", opt_b("allowPick", true)),
                    })
                }
                _ => None,
            };

            TwinSceneNode {
                id: n.id.clone(),
                name: n.name.clone(),
                parent_id: n.parent_id.clone(),
                kind,
                visible: n.visible,
                night_only: n.night_only,
                selectable: n.selectable,
                highlight_on_pick: false,
                highlight_color: None,
                position: n.position,
                rotation_deg: n.rotation_deg,
                scale: n.scale,
                independent_origin: None,
                material_id: n.material_id.clone(),
                cast_shadows: n.cast_shadows,
                receive_shadows: n.receive_shadows,
                opacity: n.opacity,
                collision: false,
                popup: None,
                distance_check: None,
                frustum_check: false,
                children: n.children.clone(),
                payload,
                extra_props,
                physics: None,
                constraint: None,
            }
        })
        .collect();

    let twin_doc = TwinSceneDocument {
        schema_version: 2,
        scene_settings,
        sky,
        cameras,
        materials,
        nodes,
        cuboids: Vec::new(),
        interactions: Vec::new(),
        data_bindings: Vec::new(),
        extensions: Vec::new(),
        mercator_clamped: false,
    };

    BoardLayerStack {
        id: "kit-scene3d".to_owned(),
        name: "3D Kit Scene".to_owned(),
        view: SceneView::Scene,
        camera: primary_pose,
        settings: BoardSettings::default(),
        layers: Vec::new(),
        twin_scene_doc: Some(twin_doc),
    }
}

/// Hydrates any [`KitKind::Scene3D`] layers inside `doc` that do not yet have a populated
/// `layer.twin_scene`, setting `widget_config.should_load` and `twin_scene` in place.
pub fn hydrate_scene3d_kits_into_doc(doc: &mut CanvasDocument, kits: &HashMap<String, KitVisual>) {
    let hydrate_board = |board: &mut BoardLayerStack| {
        for layer in &mut board.layers {
            if layer.twin_scene.is_some() {
                continue;
            }
            let Some(kit) = kits.get(&layer.id) else {
                continue;
            };
            if kit.kind != KitKind::Scene3D {
                continue;
            }
            let Some(scene3d) = kit.scene3d.as_ref() else {
                continue;
            };
            let hydrated = kit_scene3d_to_twin_doc(scene3d);
            if let Some(ref twin_doc) = hydrated.twin_scene_doc
                && digitaltwin_protocol::validate_twin_scene_doc(twin_doc).is_err()
            {
                continue;
            }
            layer.widget_config.should_load = scene3d_should_load(scene3d);
            layer.twin_scene = Some(Box::new(hydrated));
        }
    };

    hydrate_board(&mut doc.active_board);
    if let Some(back) = doc.backboard.as_mut() {
        hydrate_board(back);
    }
    if let Some(fore) = doc.foreboard.as_mut() {
        hydrate_board(fore);
    }
}

fn fill_rect_excluding_hole(
    painter: &egui::Painter,
    outer: Rect,
    hole: Option<Rect>,
    color: Color32,
) {
    let Some(h) = hole.map(|r| r.intersect(outer)).filter(|r| r.is_positive()) else {
        painter.rect_filled(outer, 0, color);
        return;
    };
    if h.top() > outer.top() {
        painter.rect_filled(
            Rect::from_min_max(outer.min, pos2(outer.right(), h.top())),
            0,
            color,
        );
    }
    if outer.bottom() > h.bottom() {
        painter.rect_filled(
            Rect::from_min_max(pos2(outer.left(), h.bottom()), outer.max),
            0,
            color,
        );
    }
    if h.left() > outer.left() {
        painter.rect_filled(
            Rect::from_min_max(pos2(outer.left(), h.top()), pos2(h.left(), h.bottom())),
            0,
            color,
        );
    }
    if outer.right() > h.right() {
        painter.rect_filled(
            Rect::from_min_max(pos2(h.right(), h.top()), pos2(outer.right(), h.bottom())),
            0,
            color,
        );
    }
}

/// Clears the 36px floating 3D-edit-mode top banner (`3D 模型图层 · ... 退出编辑`) and avoids
/// overlapping the bottom-left `Hud3DLayout` orientation axis gizmo in `RenderMode::Editor`.
#[must_use]
pub fn effective_scene_compass_viewport(
    viewport_rect: Rect,
    mode: RenderMode,
    axis_helper: bool,
    compass: &digitaltwin_scene::TwinCompassSettings,
) -> Rect {
    if mode != RenderMode::Editor || !compass.visible {
        return viewport_rect;
    }
    const EDITOR_3D_BANNER_CLEARANCE_PX: f32 = 38.0;
    let cleared_top =
        (viewport_rect.top() + EDITOR_3D_BANNER_CLEARANCE_PX).min(viewport_rect.bottom());
    let base_rect = Rect::from_min_max(pos2(viewport_rect.left(), cleared_top), viewport_rect.max);
    if !axis_helper {
        return base_rect;
    }
    let raw_rect = crate::hud3d::compute_runtime_compass_rect(base_rect, compass, 1.0);
    // `Hud3DLayout` places the bottom-left orientation gizmo + `透视` pill at:
    // x in [left .. left + 96], y in [bottom - 108 .. bottom].
    let gizmo_zone = Rect::from_min_max(
        pos2(
            viewport_rect.left(),
            (viewport_rect.bottom() - 108.0).max(base_rect.top()),
        ),
        pos2(
            (viewport_rect.left() + 96.0).min(viewport_rect.right()),
            viewport_rect.bottom(),
        ),
    );
    if raw_rect.intersects(gizmo_zone) {
        let min_left = (gizmo_zone.right() + 4.0).min(base_rect.right());
        Rect::from_min_max(pos2(min_left, base_rect.top()), base_rect.max)
    } else {
        base_rect
    }
}

/// Renders the outer stage, dot grid / fill color, 6-layer composited boards, and carousel transitions.
pub fn draw_stage_and_boards(
    ctx: &egui::Context,
    doc: &CanvasDocument,
    viewport_rect: Rect,
    data: &mut RenderContextData<'_>,
) -> ArtboardTransform {
    let settings = &doc.active_board.settings;
    let transform = compute_artboard_viewport(
        [viewport_rect.width(), viewport_rect.height()],
        [settings.width_px, settings.height_px],
        doc.mode,
        settings.display_mode,
        doc.zoom,
        doc.pan_offset,
    );

    let bg_painter = ctx
        .layer_painter(LayerId::background())
        .with_clip_rect(viewport_rect);

    let is_3d = doc.active_board.view == SceneView::Scene;
    let embedded_hole = find_embedded_twin_hole(doc, data.kits, viewport_rect, transform);

    // 1. Stage outer backdrop (only painted opaquely outside 3D viewports because Camera3d sits underneath).
    if !is_3d {
        let stage_color = match doc.mode {
            RenderMode::Editor => Color32::from_rgb(0x13, 0x14, 0x15),
            RenderMode::Preview | RenderMode::Published => {
                rgba_to_color32(settings.fill_color, 1.0)
            }
        };
        fill_rect_excluding_hole(&bg_painter, viewport_rect, embedded_hole, stage_color);

        if doc.mode == RenderMode::Editor {
            draw_editor_dot_grid(&bg_painter, viewport_rect, transform, embedded_hole);
        }
    }

    if is_3d {
        // In 3D mode, Camera3d renders the scene underneath; we still composite foreboard/backboard overlays if present.
        let artboard_rect = viewport_rect;
        if let Some(fore) = &doc.foreboard {
            draw_board_contents(ctx, doc.mode, fore, artboard_rect, transform, 1.0, data);
        }
        if let Some(twin_doc) = doc.active_board.twin_scene_doc.as_ref()
            && twin_doc.scene_settings.compass.visible
        {
            let hud_painter = ctx
                .layer_painter(LayerId::new(
                    egui::Order::Foreground,
                    egui::Id::new("scene3d-runtime-compass"),
                ))
                .with_clip_rect(viewport_rect);
            let yaw = crate::hud3d::camera_yaw_rad_from_pose(doc.active_board.camera);
            let compass_vp = effective_scene_compass_viewport(
                viewport_rect,
                doc.mode,
                twin_doc.scene_settings.axis_helper,
                &twin_doc.scene_settings.compass,
            );
            crate::hud3d::draw_runtime_compass(
                &hud_painter,
                compass_vp,
                &twin_doc.scene_settings.compass,
                yaw,
                1.0,
                1.0,
                data.textures,
            );
        }
        return transform;
    }

    let artboard_rect = Rect::from_min_size(
        pos2(
            viewport_rect.left() + transform.origin_x,
            viewport_rect.top() + transform.origin_y,
        ),
        vec2(
            settings.width_px * transform.scale_x,
            settings.height_px * transform.scale_y,
        ),
    );

    if doc.mode == RenderMode::Editor {
        // Subtle drop shadow + 1px artboard border like Shanhaibi.
        let shadow_rect = artboard_rect.expand(1.0);
        bg_painter.rect_stroke(
            shadow_rect,
            CornerRadius::ZERO,
            Stroke::new(1.0, Color32::from_rgb(0x2e, 0x33, 0x3b)),
            StrokeKind::Outside,
        );
    }

    let clipped_artboard = artboard_rect.intersect(viewport_rect);
    if !clipped_artboard.is_positive() {
        return transform;
    }

    let (underlay_alpha, active_alpha, overlay_alpha) = match (doc.mode, doc.active_role) {
        (RenderMode::Editor, ActiveRole::Fore) => (0.45, 1.0, 1.0),
        (RenderMode::Editor, ActiveRole::Back) => (1.0, 1.0, 0.35),
        _ => (1.0, 1.0, 1.0),
    };

    let map2d_edit_isolating =
        doc.mode == RenderMode::Editor && data.map2d_editing_layer_id.is_some();

    // Shanhaibi 6-layer composition order (bottom to top):
    // 6. Backboard background -> 5. Backboard layers
    if !map2d_edit_isolating
        && doc.active_role != ActiveRole::Back
        && let Some(back) = &doc.backboard
    {
        draw_board_background(
            &bg_painter,
            back,
            artboard_rect,
            clipped_artboard,
            underlay_alpha,
            embedded_hole,
            data,
        );
        draw_board_contents(
            ctx,
            doc.mode,
            back,
            artboard_rect,
            transform,
            underlay_alpha,
            data,
        );
    }

    // Check active carousel transition (Preview / Published only).
    if let Some(transition) = &doc.transition
        && doc.mode != RenderMode::Editor
        && transition.duration_sec > 0.0
        && transition.animation != CarouselAnimation::None
    {
        let t = (transition.elapsed_sec / transition.duration_sec).clamp(0.0, 1.0);
        let ease = t * t * (3.0 - 2.0 * t);
        match transition.animation {
            CarouselAnimation::Fade => {
                draw_single_board_with_bg(
                    ctx,
                    doc.mode,
                    &transition.previous,
                    artboard_rect,
                    clipped_artboard,
                    transform,
                    1.0 - ease,
                    false,
                    embedded_hole,
                    data,
                );
                draw_single_board_with_bg(
                    ctx,
                    doc.mode,
                    &doc.active_board,
                    artboard_rect,
                    clipped_artboard,
                    transform,
                    ease,
                    doc.show_grid,
                    embedded_hole,
                    data,
                );
            }
            CarouselAnimation::SlideX => {
                let dx_prev = -artboard_rect.width() * ease;
                let dx_curr = artboard_rect.width() * (1.0 - ease);
                draw_translated_board(
                    ctx,
                    doc.mode,
                    &transition.previous,
                    artboard_rect,
                    clipped_artboard,
                    transform,
                    vec2(dx_prev, 0.0),
                    embedded_hole,
                    data,
                );
                draw_translated_board(
                    ctx,
                    doc.mode,
                    &doc.active_board,
                    artboard_rect,
                    clipped_artboard,
                    transform,
                    vec2(dx_curr, 0.0),
                    embedded_hole,
                    data,
                );
            }
            CarouselAnimation::SlideY => {
                let dy_prev = -artboard_rect.height() * ease;
                let dy_curr = artboard_rect.height() * (1.0 - ease);
                draw_translated_board(
                    ctx,
                    doc.mode,
                    &transition.previous,
                    artboard_rect,
                    clipped_artboard,
                    transform,
                    vec2(0.0, dy_prev),
                    embedded_hole,
                    data,
                );
                draw_translated_board(
                    ctx,
                    doc.mode,
                    &doc.active_board,
                    artboard_rect,
                    clipped_artboard,
                    transform,
                    vec2(0.0, dy_curr),
                    embedded_hole,
                    data,
                );
            }
            CarouselAnimation::None => {}
        }
    } else {
        // 4. Active board background -> 3. Active board layers
        draw_single_board_with_bg(
            ctx,
            doc.mode,
            &doc.active_board,
            artboard_rect,
            clipped_artboard,
            transform,
            active_alpha,
            doc.mode == RenderMode::Editor && doc.show_grid,
            embedded_hole,
            data,
        );
    }

    // 2. Foreboard background -> 1. Foreboard layers
    if !map2d_edit_isolating
        && doc.active_role != ActiveRole::Fore
        && let Some(fore) = &doc.foreboard
    {
        if fore.settings.background_enabled
            && (fore.settings.background_color.is_some()
                || fore.settings.background_media_key.is_some())
        {
            draw_board_background(
                &bg_painter,
                fore,
                artboard_rect,
                clipped_artboard,
                overlay_alpha,
                embedded_hole,
                data,
            );
        }
        draw_board_contents(
            ctx,
            doc.mode,
            fore,
            artboard_rect,
            transform,
            overlay_alpha,
            data,
        );
    }

    if doc.mode == RenderMode::Editor {
        // Subtle 1px full-viewport guide lines along artboard edges (Shanhaibi editor cross-guides).
        let guide_stroke = Stroke::new(1.0, Color32::from_rgba_unmultiplied(128, 128, 128, 120));
        bg_painter.hline(viewport_rect.x_range(), artboard_rect.top(), guide_stroke);
        bg_painter.hline(
            viewport_rect.x_range(),
            artboard_rect.bottom(),
            guide_stroke,
        );
        bg_painter.vline(artboard_rect.left(), viewport_rect.y_range(), guide_stroke);
        bg_painter.vline(artboard_rect.right(), viewport_rect.y_range(), guide_stroke);
    }

    transform
}

#[allow(clippy::too_many_arguments)]
fn draw_single_board_with_bg(
    ctx: &egui::Context,
    mode: RenderMode,
    board: &BoardLayerStack,
    artboard_rect: Rect,
    clipped_artboard: Rect,
    transform: ArtboardTransform,
    alpha_mul: f32,
    draw_grid: bool,
    embedded_hole: Option<Rect>,
    data: &mut RenderContextData<'_>,
) {
    let painter = ctx
        .layer_painter(LayerId::background())
        .with_clip_rect(clipped_artboard);
    draw_board_background(
        &painter,
        board,
        artboard_rect,
        clipped_artboard,
        alpha_mul,
        embedded_hole,
        data,
    );
    if draw_grid && embedded_hole.is_none() {
        draw_artboard_grid(&painter, artboard_rect);
    }
    draw_board_contents(ctx, mode, board, artboard_rect, transform, alpha_mul, data);
}

#[allow(clippy::too_many_arguments)]
fn draw_translated_board(
    ctx: &egui::Context,
    mode: RenderMode,
    board: &BoardLayerStack,
    artboard_rect: Rect,
    clipped_artboard: Rect,
    transform: ArtboardTransform,
    offset: Vec2,
    embedded_hole: Option<Rect>,
    data: &mut RenderContextData<'_>,
) {
    let moved_rect = artboard_rect.translate(offset);
    let moved_clip = moved_rect.intersect(clipped_artboard);
    if !moved_clip.is_positive() {
        return;
    }
    let shifted_transform = ArtboardTransform {
        origin_x: transform.origin_x + offset.x,
        origin_y: transform.origin_y + offset.y,
        ..transform
    };
    draw_single_board_with_bg(
        ctx,
        mode,
        board,
        moved_rect,
        moved_clip,
        shifted_transform,
        1.0,
        false,
        embedded_hole,
        data,
    );
}

fn draw_editor_dot_grid(
    painter: &egui::Painter,
    viewport: Rect,
    transform: ArtboardTransform,
    hole: Option<Rect>,
) {
    let spacing = (24.0 * transform.scale_x).clamp(14.0, 36.0);
    let ox = transform.origin_x.rem_euclid(spacing);
    let oy = transform.origin_y.rem_euclid(spacing);
    let dot_color = Color32::from_rgba_unmultiplied(154, 169, 182, 34);

    let mut x = viewport.left() + ox;
    while x < viewport.right() {
        let mut y = viewport.top() + oy;
        while y < viewport.bottom() {
            let p = pos2(x, y);
            if hole.is_none_or(|h| !h.contains(p)) {
                painter.circle_filled(p, 0.9, dot_color);
            }
            y += spacing;
        }
        x += spacing;
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_board_background(
    painter: &egui::Painter,
    board: &BoardLayerStack,
    artboard_rect: Rect,
    clip_rect: Rect,
    alpha_mul: f32,
    embedded_hole: Option<Rect>,
    data: &RenderContextData<'_>,
) {
    if !board.settings.background_enabled {
        return;
    }
    let p = painter.with_clip_rect(clip_rect);
    let bg_color = board
        .settings
        .background_color
        .map(|rgba| rgba_to_color32(rgba, alpha_mul))
        .unwrap_or_else(|| rgba_to_color32([0x1c, 0x22, 0x2a, 255], alpha_mul));
    fill_rect_excluding_hole(&p, artboard_rect, embedded_hole, bg_color);

    if let Some(key) = &board.settings.background_media_key
        && let Some(&(tex_id, [tex_w, tex_h])) = data.textures.get(key)
        && tex_w > 0.0
        && tex_h > 0.0
    {
        let tint = Color32::from_rgba_unmultiplied(255, 255, 255, (255.0 * alpha_mul) as u8);
        let uv_full = Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0));
        match board.settings.background_fill_mode {
            BackgroundFillMode::Stretch => {
                p.image(tex_id, artboard_rect, uv_full, tint);
            }
            BackgroundFillMode::Tile => {
                let scale = artboard_rect.width() / board.settings.width_px.max(1.0);
                let tile_w = (tex_w * scale).max(24.0);
                let tile_h = (tex_h * scale).max(24.0);
                let mut y = artboard_rect.top();
                while y < artboard_rect.bottom() {
                    let mut x = artboard_rect.left();
                    while x < artboard_rect.right() {
                        p.image(
                            tex_id,
                            Rect::from_min_size(pos2(x, y), vec2(tile_w, tile_h)),
                            uv_full,
                            tint,
                        );
                        x += tile_w;
                    }
                    y += tile_h;
                }
            }
            BackgroundFillMode::None => {
                let scale = artboard_rect.width() / board.settings.width_px.max(1.0);
                let size = vec2(tex_w * scale, tex_h * scale);
                let target = Rect::from_center_size(artboard_rect.center(), size);
                p.image(tex_id, target, uv_full, tint);
            }
        }
        if board.settings.background_blur_px > 0.0 {
            let blur_alpha = ((board.settings.background_blur_px / 40.0).clamp(0.05, 0.65)
                * 255.0
                * alpha_mul) as u8;
            p.rect_filled(
                artboard_rect,
                0,
                Color32::from_rgba_unmultiplied(
                    bg_color.r(),
                    bg_color.g(),
                    bg_color.b(),
                    blur_alpha,
                ),
            );
        }
    }
}

fn draw_artboard_grid(painter: &egui::Painter, artboard_rect: Rect) {
    let cols = 16;
    let rows = 9;
    let minor = Stroke::new(0.75, Color32::from_rgba_unmultiplied(133, 166, 189, 34));
    let major = Stroke::new(1.0, Color32::from_rgba_unmultiplied(133, 166, 189, 64));

    for c in 1..cols {
        let x = artboard_rect.left() + artboard_rect.width() * (c as f32 / cols as f32);
        painter.vline(
            x,
            artboard_rect.y_range(),
            if c == cols / 2 { major } else { minor },
        );
    }
    for r in 1..rows {
        let y = artboard_rect.top() + artboard_rect.height() * (r as f32 / rows as f32);
        painter.hline(
            artboard_rect.x_range(),
            y,
            if r == rows / 2 { major } else { minor },
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_board_contents(
    ctx: &egui::Context,
    mode: RenderMode,
    board: &BoardLayerStack,
    artboard_rect: Rect,
    transform: ArtboardTransform,
    board_alpha: f32,
    data: &mut RenderContextData<'_>,
) {
    let clipped_artboard = artboard_rect.intersect(ctx.content_rect());
    if !clipped_artboard.is_positive() {
        return;
    }

    // Precompute screen-space rectangles for every visible board layer when the board
    // contains at least one component-bound 2.5D flowing pipeline so pipes track moves
    // and resizes at 60fps across Editor, Preview, and Publish without clipping.
    let has_connected_pipes = board.layers.iter().any(|layer| {
        !layer.hidden
            && data
                .kits
                .get(&layer.id)
                .and_then(paint_wastewater::connected_pipe_endpoints)
                .is_some()
    });
    let connected_layer_rects: HashMap<&str, paint_wastewater::PipeEndpointRect> =
        if has_connected_pipes {
            board
                .layers
                .iter()
                .filter(|layer| !layer.hidden)
                .map(|layer| {
                    let local_rect = layer_rect_on_board(
                        layer,
                        board.settings.width_px,
                        board.settings.height_px,
                    );
                    let vp_rect = Rect::from_min_size(
                        pos2(
                            artboard_rect.left() + local_rect.x * transform.scale_x,
                            artboard_rect.top() + local_rect.y * transform.scale_y,
                        ),
                        vec2(
                            local_rect.w * transform.scale_x,
                            local_rect.h * transform.scale_y,
                        ),
                    );
                    let kit_opt = data.kits.get(&layer.id);
                    let endpoint = paint_wastewater::PipeEndpointRect {
                        rect: vp_rect,
                        is_equipment: kit_opt.is_some_and(paint_wastewater::is_25d_equipment_body),
                        has_label_band: kit_opt
                            .is_some_and(paint_wastewater::has_equipment_label_band),
                    };
                    (layer.id.as_str(), endpoint)
                })
                .collect()
        } else {
            HashMap::new()
        };

    let occupied_parents: HashSet<&str> = if mode == RenderMode::Editor {
        board
            .layers
            .iter()
            .filter_map(|layer| layer.parent_id.as_deref())
            .collect()
    } else {
        HashSet::new()
    };
    for layer in &board.layers {
        if mode == RenderMode::Editor
            && let Some(edit_id) = data.map2d_editing_layer_id
            && layer.id != edit_id
        {
            continue;
        }
        if digitaltwin_scene::is_layer_effectively_hidden(layer, &board.layers) {
            continue;
        }
        let alpha = (layer.style.opacity * board_alpha).clamp(0.0, 1.0);
        if alpha <= 0.005 {
            continue;
        }

        // Render component-bound 2.5D flowing pipelines directly between their resolved
        // endpoint rectangles using the artboard-clipped painter (never clipped to stale
        // bounding rects during live drag/resize).
        if let Some(kit) = data.kits.get(&layer.id)
            && let Some((from_id, to_id)) = paint_wastewater::connected_pipe_endpoints(kit)
            && let (Some(&from_ep), Some(&to_ep)) = (
                connected_layer_rects.get(from_id),
                connected_layer_rects.get(to_id),
            )
        {
            let mut pipe_painter = ctx
                .layer_painter(LayerId::background())
                .with_clip_rect(clipped_artboard);
            pipe_painter.set_opacity(alpha);
            let allow_interact = mode != RenderMode::Editor;
            let pointer = allow_interact.then_some(KitPointer {
                position: data.pointer,
                clicked: data.clicked,
            });
            if let Some(value) = paint_wastewater::draw_connected_pipe_25d(
                &pipe_painter,
                kit,
                from_ep,
                to_ep,
                transform.scale_x,
                alpha,
                pointer,
                data.elapsed_sec,
            ) {
                data.widget_events.push(crate::WidgetClickFeedback {
                    layer_id: layer.id.clone(),
                    kind: "kit".into(),
                    value,
                });
            }
            continue;
        }

        let local_rect =
            layer_rect_on_board(layer, board.settings.width_px, board.settings.height_px);
        let vp_rect = Rect::from_min_size(
            pos2(
                artboard_rect.left() + local_rect.x * transform.scale_x,
                artboard_rect.top() + local_rect.y * transform.scale_y,
            ),
            vec2(
                local_rect.w * transform.scale_x,
                local_rect.h * transform.scale_y,
            ),
        );

        let start_idx = ctx.graphics(|g| {
            g.get(LayerId::background())
                .map_or(0, |list| list.next_idx().0)
        });

        let layer_clip = if layer.style.rotation_deg.abs() > 0.01 {
            clipped_artboard
        } else {
            vp_rect.intersect(clipped_artboard)
        };
        if !layer_clip.is_positive() {
            continue;
        }

        let mut painter = ctx
            .layer_painter(LayerId::background())
            .with_clip_rect(layer_clip);
        painter.set_opacity(alpha);
        // Unclipped painter (artboard-wide): lets rotated image animation meshes
        // extend past the layer rect without being cut off.
        let mut unclipped_painter = ctx
            .layer_painter(LayerId::background())
            .with_clip_rect(clipped_artboard);
        unclipped_painter.set_opacity(alpha);

        let is_outline_map = layer.category == digitaltwin_scene::WidgetCategory::Map
            && layer.preset_id.as_deref().is_some_and(|p| {
                matches!(
                    p,
                    "map-china"
                        | "map-world"
                        | "map-world-1"
                        | "map-world-2"
                        | "map-usa"
                        | "map-custom"
                )
            });
        let allow_interact = mode != RenderMode::Editor
            || data.map2d_editing_layer_id == Some(layer.id.as_str())
            || (is_outline_map && data.editor_hovered_layer == Some(layer.id.as_str()));
        components::draw_layer_widget(
            &painter,
            &unclipped_painter,
            layer,
            vp_rect,
            transform.scale_x,
            alpha,
            allow_interact,
            data,
        );

        if mode == RenderMode::Editor
            && layer.preset_id.as_deref() == Some("board-group-panel")
            && !occupied_parents.contains(layer.id.as_str())
        {
            draw_empty_group_panel(&painter, vp_rect, transform.scale_x);
        }

        let end_idx = ctx.graphics(|g| {
            g.get(LayerId::background())
                .map_or(0, |list| list.next_idx().0)
        });

        if layer.style.rotation_deg.abs() > 0.01 && end_idx > start_idx {
            let rad = layer.style.rotation_deg.to_radians();
            let rot = Rot2::from_angle(rad);
            let origin = vp_rect.center();
            ctx.graphics_mut(|g| {
                let list = g.entry(LayerId::background());
                for idx in start_idx..end_idx {
                    list.mutate_shape(ShapeIdx(idx), |clipped| {
                        clipped.clip_rect = clipped_artboard;
                        rotate_shape_in_place(&mut clipped.shape, rot, origin, rad);
                    });
                }
            });
        }
    }
}

fn draw_empty_group_panel(painter: &egui::Painter, rect: Rect, scale: f32) {
    let scale = scale.max(0.01);
    painter.rect_filled(rect, 0.0, Color32::from_rgb(0x09, 0x0d, 0x16));
    for (text, offset, font_size, color) in [
        (
            "未添加组件",
            -16.0,
            14.0,
            Color32::from_rgb(0x10, 0x87, 0xe4),
        ),
        (
            "请先添加组件到当前分组面板中",
            7.0,
            12.0,
            Color32::from_rgb(0xc5, 0xcb, 0xd3),
        ),
        (
            "双击组件进入编辑状态",
            25.0,
            12.0,
            Color32::from_rgb(0xc5, 0xcb, 0xd3),
        ),
    ] {
        painter.text(
            rect.center() + vec2(0.0, offset * scale),
            Align2::CENTER_CENTER,
            text,
            FontId::proportional(font_size * scale),
            color,
        );
    }
}

fn rotate_pos(p: Pos2, origin: Pos2, rot: Rot2) -> Pos2 {
    origin + rot * (p - origin)
}

fn rotate_shape_in_place(shape: &mut Shape, rot: Rot2, origin: Pos2, angle: f32) {
    match shape {
        Shape::Noop | Shape::Callback(_) => {}
        Shape::Vec(shapes) => {
            for s in shapes {
                rotate_shape_in_place(s, rot, origin, angle);
            }
        }
        Shape::Circle(circle) => {
            circle.center = rotate_pos(circle.center, origin, rot);
        }
        Shape::Ellipse(ellipse) => {
            ellipse.center = rotate_pos(ellipse.center, origin, rot);
            ellipse.angle += angle;
        }
        Shape::LineSegment { points, .. } => {
            points[0] = rotate_pos(points[0], origin, rot);
            points[1] = rotate_pos(points[1], origin, rot);
        }
        Shape::Path(PathShape { points, .. }) => {
            for p in points {
                *p = rotate_pos(*p, origin, rot);
            }
        }
        Shape::Rect(rect_shape) => {
            let next_center = rotate_pos(rect_shape.rect.center(), origin, rot);
            rect_shape.rect = Rect::from_center_size(next_center, rect_shape.rect.size());
            rect_shape.angle += angle;
        }
        Shape::Text(text_shape) => {
            text_shape.pos = rotate_pos(text_shape.pos, origin, rot);
            text_shape.angle += angle;
        }
        Shape::Mesh(mesh) => {
            Arc::make_mut(mesh).rotate(rot, origin);
        }
        Shape::QuadraticBezier(q) => {
            for p in &mut q.points {
                *p = rotate_pos(*p, origin, rot);
            }
        }
        Shape::CubicBezier(c) => {
            for p in &mut c.points {
                *p = rotate_pos(*p, origin, rot);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use digitaltwin_scene::{
        ActiveRole, BoardLayerStack, BoardSettings, CameraPose, CanvasDocument, LayerNode, Rect2D,
        RenderMode, SceneView, WidgetCategory, WidgetConfig, WidgetStyle, ZoomMode,
        board_rect_to_world, compute_artboard_viewport,
    };

    use super::*;

    #[test]
    fn empty_group_placeholder_appears_only_in_the_editor_and_disappears_with_a_child() {
        let panel = LayerNode {
            id: "panel".into(),
            name: "分组面板".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Suite,
            preset_id: Some("board-group-panel".into()),
            center: [0.0, 0.0, 0.0],
            size: [4.0, 1.0, 2.5],
            color: [0.0; 3],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };
        let mut board = BoardLayerStack {
            id: "board".into(),
            name: "Board".into(),
            view: SceneView::Board,
            camera: CameraPose::default(),
            settings: BoardSettings::default(),
            layers: vec![panel.clone()],
            twin_scene_doc: None,
        };
        let charts = HashMap::new();
        let controls = HashMap::new();
        let media = HashMap::new();
        let kits = HashMap::from([(
            panel.id.clone(),
            KitVisual {
                kind: KitKind::Panel,
                ..KitVisual::default()
            },
        )]);
        let media_runtimes = HashMap::new();
        let mut media_views = HashMap::new();
        let textures = HashMap::new();
        let mut chart_interactions = HashMap::new();
        let mut widget_events = Vec::new();
        let mut data = RenderContextData {
            charts: &charts,
            controls: &controls,
            media: &media,
            kits: &kits,
            media_runtimes: &media_runtimes,
            media_views: &mut media_views,
            textures: &textures,
            chart_interactions: &mut chart_interactions,
            pointer_press: None,
            pointer: None,
            editor_hovered_layer: None,
            clicked: false,
            double_clicked: false,
            map2d_editing_layer_id: None,
            elapsed_sec: 0.0,
            unix_time_sec: 0.0,
            projected_3d_boxes: &[],
            projected_3d_gizmo: None,
            hud_3d: None,
            widget_events: &mut widget_events,
            #[cfg(feature = "map2d")]
            map2d: None,
        };
        let ctx = egui::Context::default();
        let vp = Rect::from_min_size(Pos2::ZERO, vec2(1280.0, 720.0));
        let transform = compute_artboard_viewport(
            [vp.width(), vp.height()],
            [board.settings.width_px, board.settings.height_px],
            RenderMode::Editor,
            board.settings.display_mode,
            ZoomMode::Fit,
            [0.0, 0.0],
        );
        let mut contains_placeholder = |mode, board: &BoardLayerStack| {
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(vp),
                ..Default::default()
            });
            draw_board_contents(&ctx, mode, board, vp, transform, 1.0, &mut data);
            let mut output = ctx.end_pass();
            output.textures_delta.clear();
            output.shapes.iter().any(|shape| {
                matches!(&shape.shape, Shape::Text(text) if text.galley.job.text == "未添加组件")
            })
        };
        assert!(contains_placeholder(RenderMode::Editor, &board));
        assert!(!contains_placeholder(RenderMode::Preview, &board));
        let mut child = panel;
        child.id = "chart".into();
        child.parent_id = Some("panel".into());
        child.preset_id = None;
        board.layers.push(child);
        assert!(!contains_placeholder(RenderMode::Editor, &board));
    }

    #[test]
    fn find_embedded_twin_respects_should_load_flag() {
        let (center, size) = board_rect_to_world(
            Rect2D::new(160.0, 90.0, 960.0, 540.0),
            0.0,
            0.1,
            1920.0,
            1080.0,
        );
        let twin_board = BoardLayerStack {
            id: "twin-inner".to_owned(),
            name: "3D".to_owned(),
            view: SceneView::Scene,
            camera: CameraPose::default(),
            settings: BoardSettings::default(),
            layers: Vec::new(),
            twin_scene_doc: None,
        };
        let mut doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "board-1".to_owned(),
                name: "Board".to_owned(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![LayerNode {
                    id: "whaletwin".to_owned(),
                    name: "3D场景".to_owned(),
                    group_id: None,
                    parent_id: None,
                    category: WidgetCategory::ThreeD,
                    preset_id: Some("3d-whaletwin".to_owned()),
                    center,
                    size,
                    color: [1.0, 1.0, 1.0],
                    hidden: false,
                    locked: false,
                    style: WidgetStyle::default(),
                    widget_config: WidgetConfig {
                        should_load: true,
                        ..WidgetConfig::default()
                    },
                    has_chart: false,
                    twin_scene: Some(Box::new(twin_board)),
                    node_ext: None,
                }],
                twin_scene_doc: None,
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

        let vp = Rect::from_min_size(Pos2::ZERO, vec2(1280.0, 720.0));
        let tf = compute_artboard_viewport(
            [1280.0, 720.0],
            [1920.0, 1080.0],
            doc.mode,
            doc.active_board.settings.display_mode,
            doc.zoom,
            doc.pan_offset,
        );
        assert!(find_embedded_twin(&doc, vp, tf).is_some());

        doc.active_board.layers[0].widget_config.should_load = false;
        assert!(find_embedded_twin(&doc, vp, tf).is_none());
    }

    #[test]
    fn editor_runtime_compass_avoids_overlapping_axis_helper_gizmo() {
        let vp = Rect::from_min_size(Pos2::ZERO, vec2(1280.0, 720.0));
        let compass = digitaltwin_scene::TwinCompassSettings {
            visible: true,
            offset: [20.0, 20.0],
            size: [48.0, 48.0],
            background_image: None,
            needle_image: None,
            scale_compensation: true,
        };
        let hud =
            crate::hud3d::Hud3DLayout::compute_with_axis_helper(vp, CameraPose::default(), true);
        let gizmo_bounds = Rect::from_center_size(
            hud.compass_center,
            vec2(hud.compass_radius * 2.0, hud.compass_radius * 2.0),
        )
        .union(hud.persp_rect);

        let adj_vp = effective_scene_compass_viewport(vp, RenderMode::Editor, true, &compass);
        let runtime_rect = crate::hud3d::compute_runtime_compass_rect(adj_vp, &compass, 1.0);
        assert!(
            runtime_rect.top() >= vp.top() + 38.0,
            "runtime compass {runtime_rect:?} must clear the 36px 3D editor top banner"
        );
        assert!(
            !runtime_rect.intersects(gizmo_bounds),
            "runtime compass {runtime_rect:?} must not intersect axis helper {gizmo_bounds:?}"
        );

        // In Preview mode keep exact viewport top-left offset.
        let preview_vp = effective_scene_compass_viewport(vp, RenderMode::Preview, true, &compass);
        assert_eq!(preview_vp, vp);
    }

    #[test]
    fn hydrates_kit_scene3d_into_doc_and_cuts_embedded_hole() {
        use digitaltwin_kits::{KitOptFile, KitPiece3d};
        use std::collections::BTreeMap;

        let (center, size) = board_rect_to_world(
            Rect2D::new(100.0, 80.0, 800.0, 450.0),
            0.0,
            0.1,
            1920.0,
            1080.0,
        );
        let mut doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "board-kit".to_owned(),
                name: "Board".to_owned(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![LayerNode {
                    id: "city-kit-1".to_owned(),
                    name: "City3D".to_owned(),
                    group_id: None,
                    parent_id: None,
                    category: WidgetCategory::ThreeD,
                    preset_id: Some("kit-3d".to_owned()),
                    center,
                    size,
                    color: [1.0, 1.0, 1.0],
                    hidden: false,
                    locked: false,
                    style: WidgetStyle::default(),
                    widget_config: WidgetConfig {
                        should_load: true,
                        ..WidgetConfig::default()
                    },
                    has_chart: false,
                    twin_scene: None,
                    node_ext: None,
                }],
                twin_scene_doc: None,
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

        let kit_visual = KitVisual {
            kind: KitKind::Scene3D,
            scene3d: Some(KitScene3d {
                widget_type: "widget.3d.city-builder".to_owned(),
                base_assets_url: Some("/kits/assets/".to_owned()),
                options: BTreeMap::from([("shouldLoad".to_owned(), KitOptValue::Bool(true))]),
                pieces: vec![
                    KitPiece3d {
                        uid: Some("gltf-1".to_owned()),
                        name: Some("Building".to_owned()),
                        piece_type: "gltf".to_owned(),
                        options: BTreeMap::from([(
                            "model".to_owned(),
                            KitOptValue::File(KitOptFile {
                                opt_type: "file".to_owned(),
                                relative_path: "./kits/assets/bldg.glb".to_owned(),
                                element_path: String::new(),
                                relative_dir: String::new(),
                            }),
                        )]),
                        states_options: BTreeMap::new(),
                        pieces: Vec::new(),
                    },
                    KitPiece3d {
                        uid: Some("ground-1".to_owned()),
                        name: Some("Ground".to_owned()),
                        piece_type: "ground".to_owned(),
                        options: BTreeMap::from([
                            ("clip".to_owned(), KitOptValue::Bool(true)),
                            (
                                "affect-targets".to_owned(),
                                KitOptValue::Str("gltf-1".to_owned()),
                            ),
                        ]),
                        states_options: BTreeMap::new(),
                        pieces: Vec::new(),
                    },
                ],
            }),
            ..KitVisual::default()
        };
        let kits = HashMap::from([("city-kit-1".to_owned(), kit_visual)]);

        let vp = Rect::from_min_size(Pos2::ZERO, vec2(1280.0, 720.0));
        let tf = compute_artboard_viewport(
            [1280.0, 720.0],
            [1920.0, 1080.0],
            doc.mode,
            doc.active_board.settings.display_mode,
            doc.zoom,
            doc.pan_offset,
        );
        // Before hydration, hole-cutting still finds the Scene3D kit viewport!
        assert!(find_embedded_twin_hole(&doc, &kits, vp, tf).is_some());

        hydrate_scene3d_kits_into_doc(&mut doc, &kits);
        let (_, twin, _) = find_embedded_twin(&doc, vp, tf).expect("hydrated embedded twin");
        let twin_doc = twin.twin_scene_doc.as_ref().expect("twin_scene_doc");
        assert_eq!(twin_doc.nodes.len(), 2);
        assert_eq!(twin_doc.nodes[0].kind, TwinNodeKind::GltfModel);
        assert_eq!(twin_doc.nodes[1].kind, TwinNodeKind::Primitive);
    }

    #[test]
    fn kit_opt_to_twin_prop_extracts_file_path_from_map_fallback() {
        use std::collections::BTreeMap;

        let map_with_rel = KitOptValue::Map(BTreeMap::from([
            ("__opt_type".to_owned(), KitOptValue::Str("file".to_owned())),
            (
                "relativePath".to_owned(),
                KitOptValue::Str("models/car.glb".to_owned()),
            ),
            ("sizeBytes".to_owned(), KitOptValue::Int(1234)),
        ]));
        assert_eq!(
            kit_opt_to_twin_prop(&map_with_rel),
            Some(TwinPropValue::Str("models/car.glb".to_owned()))
        );

        let map_with_elem = KitOptValue::Map(BTreeMap::from([
            ("optType".to_owned(), KitOptValue::Str("file".to_owned())),
            (
                "elementPath".to_owned(),
                KitOptValue::Str("/kits/assets/tree.glb".to_owned()),
            ),
        ]));
        assert_eq!(
            kit_opt_to_twin_prop(&map_with_elem),
            Some(TwinPropValue::Str("/kits/assets/tree.glb".to_owned()))
        );

        let non_file_map = KitOptValue::Map(BTreeMap::from([(
            "relativePath".to_owned(),
            KitOptValue::Str("models/car.glb".to_owned()),
        )]));
        assert_eq!(kit_opt_to_twin_prop(&non_file_map), None);

        let empty_path_file_map = KitOptValue::Map(BTreeMap::from([
            ("__opt_type".to_owned(), KitOptValue::Str("file".to_owned())),
            ("relativePath".to_owned(), KitOptValue::Str("  ".to_owned())),
        ]));
        assert_eq!(kit_opt_to_twin_prop(&empty_path_file_map), None);
    }

    #[test]
    fn connected_pipe_renders_live_between_board_layers_without_clipping() {
        let make_layer = |id: &str, center: [f32; 3], size: [f32; 3]| LayerNode {
            id: id.to_owned(),
            name: id.to_owned(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Shape,
            preset_id: None,
            center,
            size,
            color: [0.1, 0.2, 0.4],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        };

        let eq_a = make_layer("eq-a", [-4.0, 0.0, 0.0], [1.4, 1.4, 0.2]);
        let eq_b = make_layer("eq-b", [4.0, 1.2, 0.0], [1.4, 1.4, 0.2]);
        // Intentionally tiny stale box far from endpoints to verify live artboard rendering
        let pipe = make_layer("pipe-ab", [0.0, -3.5, 0.0], [0.2, 0.2, 0.1]);

        let board = BoardLayerStack {
            id: "b1".to_owned(),
            name: "Board".to_owned(),
            view: SceneView::Board,
            settings: BoardSettings::default(),
            layers: vec![pipe, eq_a, eq_b],
            camera: CameraPose::default(),
            twin_scene_doc: None,
        };

        let mut kits = HashMap::new();
        kits.insert(
            "eq-a".to_owned(),
            KitVisual {
                kind: KitKind::ProcessEquipment25d,
                subtext: "influent-tank".to_owned(),
                ..KitVisual::default()
            },
        );
        kits.insert(
            "eq-b".to_owned(),
            KitVisual {
                kind: KitKind::ProcessEquipment25d,
                subtext: "submersible-pump".to_owned(),
                ..KitVisual::default()
            },
        );
        kits.insert(
            "pipe-ab".to_owned(),
            KitVisual {
                kind: KitKind::ProcessEquipment25d,
                subtext: "pipe-flow".to_owned(),
                weather_city: "eq-a".to_owned(),
                weather_condition: "eq-b".to_owned(),
                weather_temp: "auto".to_owned(),
                weather_wind: "auto".to_owned(),
                value: "iso".to_owned(),
                unit: "water".to_owned(),
                control_size: 10.0,
                animate_enabled: true,
                control_flags: paint_wastewater::FLAG_SHOW_ARROW,
                ..KitVisual::default()
            },
        );

        let charts = HashMap::new();
        let controls = HashMap::new();
        let media = HashMap::new();
        let media_runtimes = HashMap::new();
        let mut media_views = HashMap::new();
        let textures = HashMap::new();
        let mut chart_interactions = HashMap::new();
        let mut widget_events = Vec::new();
        let mut data = RenderContextData {
            charts: &charts,
            controls: &controls,
            media: &media,
            kits: &kits,
            media_runtimes: &media_runtimes,
            media_views: &mut media_views,
            textures: &textures,
            chart_interactions: &mut chart_interactions,
            pointer_press: None,
            pointer: None,
            editor_hovered_layer: None,
            clicked: false,
            double_clicked: false,
            map2d_editing_layer_id: None,
            elapsed_sec: 1.5,
            unix_time_sec: 0.0,
            projected_3d_boxes: &[],
            projected_3d_gizmo: None,
            hud_3d: None,
            widget_events: &mut widget_events,
            #[cfg(feature = "map2d")]
            map2d: None,
        };

        let ctx = egui::Context::default();
        let vp = Rect::from_min_size(Pos2::ZERO, vec2(1280.0, 720.0));
        let tf = compute_artboard_viewport(
            [1280.0, 720.0],
            [1920.0, 1080.0],
            RenderMode::Preview,
            board.settings.display_mode,
            ZoomMode::Fit,
            [0.0, 0.0],
        );
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(vp),
            ..egui::RawInput::default()
        });
        draw_board_contents(&ctx, RenderMode::Preview, &board, vp, tf, 1.0, &mut data);
        let mut output = ctx.end_pass();
        assert!(
            output.shapes.len() > 15,
            "expected live connected pipe + 2 equipment shapes on board"
        );
        output.textures_delta.clear();
    }

    #[test]
    fn hydrate_scene3d_kits_into_doc_blocks_unsafe_urls_via_twin_validation() {
        use digitaltwin_kits::KitPiece3d;
        use std::collections::BTreeMap;

        let mut doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "board-bad-kit".to_owned(),
                name: "Board".to_owned(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![LayerNode {
                    id: "bad-kit".to_owned(),
                    name: "BadKit".to_owned(),
                    group_id: None,
                    parent_id: None,
                    category: WidgetCategory::Suite,
                    preset_id: Some("widget.3d.city-builder".to_owned()),
                    center: [0.0, 0.0, 0.0],
                    size: [10.0, 1.0, 6.0],
                    color: [1.0, 1.0, 1.0],
                    hidden: false,
                    locked: false,
                    style: WidgetStyle::default(),
                    widget_config: WidgetConfig::default(),
                    has_chart: false,
                    twin_scene: None,
                    node_ext: None,
                }],
                twin_scene_doc: None,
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
        let bad_kit = KitVisual {
            kind: KitKind::Scene3D,
            scene3d: Some(KitScene3d {
                widget_type: "widget.3d.city-builder".to_owned(),
                base_assets_url: Some("/kits/assets/".to_owned()),
                options: BTreeMap::new(),
                pieces: vec![KitPiece3d {
                    uid: Some("p1".to_owned()),
                    name: Some("Panorama".to_owned()),
                    piece_type: "panorama".to_owned(),
                    options: BTreeMap::from([(
                        "panorama-texture".to_owned(),
                        KitOptValue::Str("javascript:alert(1)".to_owned()),
                    )]),
                    states_options: BTreeMap::new(),
                    pieces: Vec::new(),
                }],
            }),
            ..KitVisual::default()
        };
        let kits = HashMap::from([("bad-kit".to_owned(), bad_kit)]);
        hydrate_scene3d_kits_into_doc(&mut doc, &kits);
        assert!(
            doc.active_board.layers[0].twin_scene.is_none(),
            "unsafe KitScene3d URL must not hydrate into layer.twin_scene"
        );
    }
}
