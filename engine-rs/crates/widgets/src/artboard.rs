//! Shanhaibi 6-layer board compositor, artboard background/grid, and carousel transitions.

use std::collections::BTreeMap;

use rustc_hash::{FxHashMap, FxHashSet};
use std::sync::Arc;

use digitaltwin_kits::{
    KitCameraKindIr, KitFillStyle, KitGradientStop, KitImageFit, KitKind, KitNinePatch,
    KitNodeKindIr, KitOptValue, KitScene3d, KitVisual, RADIAL_GRADIENT_ANGLE_SENTINEL,
    extract_scene3d_ir,
    paint::{KitPointer, draw_fill_style},
    paint_wastewater, scene3d_should_load,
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

use crate::{BoardCompositeSlice, BoardPaintPass, RenderContextData, components};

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
    kits: &FxHashMap<String, KitVisual>,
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
            doc.backboard.as_ref().and_then(|back| {
                // Pure 3D scene backboard (`DEF-BOARD-09`): punch full clipped artboard cutout
                // so the underlying Camera3d renders cleanly beneath transparent 2D sub-boards.
                if back.view == SceneView::Scene {
                    Some(clipped_artboard)
                } else {
                    search_kit_board(back)
                }
            })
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
pub fn hydrate_scene3d_kits_into_doc(
    doc: &mut CanvasDocument,
    kits: &FxHashMap<String, KitVisual>,
) {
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
    draw_stage_and_boards_with_pass(ctx, doc, viewport_rect, data, BoardPaintPass::FULL)
}

/// Renders either the full board stack or an individual underlay/foreboard compositing slice
/// when the WebGPU foreground backdrop-blur render pass is active.
pub fn draw_stage_and_boards_with_pass(
    ctx: &egui::Context,
    doc: &CanvasDocument,
    viewport_rect: Rect,
    data: &mut RenderContextData<'_>,
    pass: BoardPaintPass,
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

    let paint_underlay = pass.slice != BoardCompositeSlice::ForeboardOnly;
    let paint_foreboard = pass.slice != BoardCompositeSlice::UnderlayOnly;

    let bg_painter = ctx
        .layer_painter(LayerId::background())
        .with_clip_rect(viewport_rect);

    let is_3d = doc.active_board.view == SceneView::Scene;
    let embedded_hole = find_embedded_twin_hole(doc, data.kits, viewport_rect, transform);

    // 1. Stage outer backdrop (only painted opaquely outside 3D viewports because Camera3d sits underneath).
    if !is_3d && paint_underlay {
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
        // In 3D mode, Camera3d renders the scene underneath; composite foreboard overlays on top.
        let artboard_rect = viewport_rect;
        if paint_foreboard
            && doc.active_role != ActiveRole::Fore
            && let Some(fore) = &doc.foreboard
        {
            if fore.settings.background_enabled
                && (fore.settings.background_color.is_some()
                    || fore.settings.background_media_key.is_some()
                    || fore.settings.background_gradient_css.is_some()
                    || fore.settings.background_blur_px > 0.0)
            {
                draw_board_background(
                    &bg_painter,
                    fore,
                    artboard_rect,
                    viewport_rect,
                    1.0,
                    None,
                    pass.gpu_backdrop_blur_active,
                    data,
                );
            }
            draw_board_contents_with_options(
                ctx,
                doc.mode,
                fore,
                artboard_rect,
                transform,
                1.0,
                false,
                pass.gpu_backdrop_blur_active,
                data,
            );
        }
        if paint_underlay
            && let Some(twin_doc) = doc.active_board.twin_scene_doc.as_ref()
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

    if doc.mode == RenderMode::Editor && paint_underlay {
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

    let click_pt = (doc.mode != RenderMode::Editor && data.clicked)
        .then_some(data.pointer)
        .flatten();
    let fore_occludes_click = click_pt.is_some_and(|pt| {
        !map2d_edit_isolating
            && doc.active_role != ActiveRole::Fore
            && doc.foreboard.as_ref().is_some_and(|fore| {
                topmost_occluding_layer_index(
                    fore,
                    artboard_rect,
                    clipped_artboard,
                    transform,
                    overlay_alpha,
                    pt,
                    data,
                )
                .is_some()
            })
    });
    let active_transition = doc.transition.as_ref().filter(|transition| {
        doc.mode != RenderMode::Editor
            && transition.duration_sec > 0.0
            && transition.animation != CarouselAnimation::None
    });
    let (active_occludes_click, prev_occludes_click) = if let Some(transition) = active_transition {
        let t = (transition.elapsed_sec / transition.duration_sec).clamp(0.0, 1.0);
        let ease = t * t * (3.0 - 2.0 * t);
        match transition.animation {
            CarouselAnimation::Fade => (
                click_pt.is_some_and(|pt| {
                    topmost_occluding_layer_index(
                        &doc.active_board,
                        artboard_rect,
                        clipped_artboard,
                        transform,
                        ease,
                        pt,
                        data,
                    )
                    .is_some()
                }),
                click_pt.is_some_and(|pt| {
                    topmost_occluding_layer_index(
                        &transition.previous,
                        artboard_rect,
                        clipped_artboard,
                        transform,
                        1.0 - ease,
                        pt,
                        data,
                    )
                    .is_some()
                }),
            ),
            CarouselAnimation::SlideX => {
                let dx_prev = -artboard_rect.width() * ease;
                let dx_curr = artboard_rect.width() * (1.0 - ease);
                (
                    click_pt.is_some_and(|pt| {
                        translated_board_occludes_point(
                            &doc.active_board,
                            artboard_rect,
                            clipped_artboard,
                            transform,
                            vec2(dx_curr, 0.0),
                            pt,
                            data,
                        )
                    }),
                    click_pt.is_some_and(|pt| {
                        translated_board_occludes_point(
                            &transition.previous,
                            artboard_rect,
                            clipped_artboard,
                            transform,
                            vec2(dx_prev, 0.0),
                            pt,
                            data,
                        )
                    }),
                )
            }
            CarouselAnimation::SlideY => {
                let dy_prev = -artboard_rect.height() * ease;
                let dy_curr = artboard_rect.height() * (1.0 - ease);
                (
                    click_pt.is_some_and(|pt| {
                        translated_board_occludes_point(
                            &doc.active_board,
                            artboard_rect,
                            clipped_artboard,
                            transform,
                            vec2(0.0, dy_curr),
                            pt,
                            data,
                        )
                    }),
                    click_pt.is_some_and(|pt| {
                        translated_board_occludes_point(
                            &transition.previous,
                            artboard_rect,
                            clipped_artboard,
                            transform,
                            vec2(0.0, dy_prev),
                            pt,
                            data,
                        )
                    }),
                )
            }
            CarouselAnimation::None => (false, false),
        }
    } else {
        (
            click_pt.is_some_and(|pt| {
                topmost_occluding_layer_index(
                    &doc.active_board,
                    artboard_rect,
                    clipped_artboard,
                    transform,
                    active_alpha,
                    pt,
                    data,
                )
                .is_some()
            }),
            false,
        )
    };

    // Shanhaibi 6-layer composition order (bottom to top):
    // 6. Backboard background -> 5. Backboard layers
    if paint_underlay
        && !map2d_edit_isolating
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
            false,
            data,
        );
        draw_board_contents_with_occlusion(
            ctx,
            doc.mode,
            back,
            artboard_rect,
            transform,
            underlay_alpha,
            fore_occludes_click || active_occludes_click || prev_occludes_click,
            data,
        );
    }

    // Check active carousel transition (Preview / Published only).
    if paint_underlay {
        if let Some(transition) = active_transition {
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
                        fore_occludes_click || active_occludes_click,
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
                        fore_occludes_click,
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
                        fore_occludes_click || active_occludes_click,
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
                        fore_occludes_click,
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
                        fore_occludes_click || active_occludes_click,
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
                        fore_occludes_click,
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
                fore_occludes_click,
                data,
            );
        }
    }

    // 2. Foreboard background -> 1. Foreboard layers
    if paint_foreboard
        && !map2d_edit_isolating
        && doc.active_role != ActiveRole::Fore
        && let Some(fore) = &doc.foreboard
    {
        if fore.settings.background_enabled
            && (fore.settings.background_color.is_some()
                || fore.settings.background_media_key.is_some()
                || fore.settings.background_gradient_css.is_some()
                || fore.settings.background_blur_px > 0.0)
        {
            draw_board_background(
                &bg_painter,
                fore,
                artboard_rect,
                clipped_artboard,
                overlay_alpha,
                if pass.gpu_backdrop_blur_active {
                    None
                } else {
                    embedded_hole
                },
                pass.gpu_backdrop_blur_active,
                data,
            );
        }
        draw_board_contents_with_options(
            ctx,
            doc.mode,
            fore,
            artboard_rect,
            transform,
            overlay_alpha,
            false,
            pass.gpu_backdrop_blur_active,
            data,
        );
    }

    if doc.mode == RenderMode::Editor && paint_foreboard {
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
    upper_occludes_click: bool,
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
        false,
        data,
    );
    if draw_grid && embedded_hole.is_none() {
        draw_artboard_grid(&painter, artboard_rect);
    }
    draw_board_contents_with_occlusion(
        ctx,
        mode,
        board,
        artboard_rect,
        transform,
        alpha_mul,
        upper_occludes_click,
        data,
    );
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
    upper_occludes_click: bool,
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
        upper_occludes_click,
        data,
    );
}

#[allow(clippy::too_many_arguments)]
fn translated_board_occludes_point(
    board: &BoardLayerStack,
    artboard_rect: Rect,
    clipped_artboard: Rect,
    transform: ArtboardTransform,
    offset: Vec2,
    pt: Pos2,
    data: &RenderContextData<'_>,
) -> bool {
    let moved_rect = artboard_rect.translate(offset);
    let moved_clip = moved_rect.intersect(clipped_artboard);
    if !moved_clip.is_positive() {
        return false;
    }
    let shifted_transform = ArtboardTransform {
        origin_x: transform.origin_x + offset.x,
        origin_y: transform.origin_y + offset.y,
        ..transform
    };
    topmost_occluding_layer_index(
        board,
        moved_rect,
        moved_clip,
        shifted_transform,
        1.0,
        pt,
        data,
    )
    .is_some()
}

#[allow(clippy::too_many_arguments)]
fn layer_occludes_viewport_point(
    layer: &LayerNode,
    board: &BoardLayerStack,
    artboard_rect: Rect,
    clipped_artboard: Rect,
    transform: ArtboardTransform,
    board_alpha: f32,
    pt: Pos2,
    data: &RenderContextData<'_>,
) -> bool {
    if !clipped_artboard.contains(pt) {
        return false;
    }
    if digitaltwin_scene::is_layer_effectively_hidden(layer, &board.layers) {
        return false;
    }
    let alpha = (layer.style.opacity * board_alpha).clamp(0.0, 1.0);
    if alpha <= 0.005 {
        return false;
    }
    if layer.widget_config.mouse_through
        || data.kits.get(&layer.id).is_some_and(|kit| kit.pass_through)
    {
        return false;
    }
    if data
        .kits
        .get(&layer.id)
        .and_then(paint_wastewater::connected_pipe_endpoints)
        .is_some()
    {
        return false;
    }

    let local_rect = layer_rect_on_board(layer, board.settings.width_px, board.settings.height_px);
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
    let layer_clip = if layer.style.rotation_deg.abs() > 0.01 {
        clipped_artboard
    } else {
        vp_rect.intersect(clipped_artboard)
    };
    if !layer_clip.is_positive() {
        return false;
    }

    let rotation = Rot2::from_angle(-layer.style.rotation_deg.to_radians());
    let local_pt = vp_rect.center() + rotation * (pt - vp_rect.center());

    if let Some(media) = data.media.get(&layer.id) {
        let draw_rect = components::foreshorten_3d_rect(
            vp_rect,
            layer.style.rotate_x_deg,
            layer.style.rotate_y_deg,
        );
        if draw_rect.contains(local_pt)
            || digitaltwin_media::paint::hit_test_outside_controls(
                media,
                draw_rect,
                transform.scale_x,
                local_pt,
            )
        {
            return true;
        }
        return data.kits.contains_key(&layer.id) && vp_rect.contains(local_pt);
    }

    vp_rect.contains(local_pt)
}

#[allow(clippy::too_many_arguments)]
fn topmost_occluding_layer_index(
    board: &BoardLayerStack,
    artboard_rect: Rect,
    clipped_artboard: Rect,
    transform: ArtboardTransform,
    board_alpha: f32,
    pt: Pos2,
    data: &RenderContextData<'_>,
) -> Option<usize> {
    if !clipped_artboard.is_positive() || !clipped_artboard.contains(pt) {
        return None;
    }
    board
        .layers
        .iter()
        .enumerate()
        .rev()
        .find_map(|(idx, layer)| {
            layer_occludes_viewport_point(
                layer,
                board,
                artboard_rect,
                clipped_artboard,
                transform,
                board_alpha,
                pt,
                data,
            )
            .then_some(idx)
        })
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

/// Splits `outer` into up to 4 non-overlapping rectangles excluding `hole` (zero heap allocation).
fn subrects_excluding_hole(outer: Rect, hole: Option<Rect>) -> ([Option<Rect>; 4], usize) {
    let Some(h) = hole.map(|r| r.intersect(outer)).filter(|r| r.is_positive()) else {
        return ([Some(outer), None, None, None], 1);
    };
    let mut out = [None; 4];
    let mut len = 0;
    if h.top() > outer.top() {
        out[len] = Some(Rect::from_min_max(outer.min, pos2(outer.right(), h.top())));
        len += 1;
    }
    if outer.bottom() > h.bottom() {
        out[len] = Some(Rect::from_min_max(
            pos2(outer.left(), h.bottom()),
            outer.max,
        ));
        len += 1;
    }
    if h.left() > outer.left() {
        out[len] = Some(Rect::from_min_max(
            pos2(outer.left(), h.top()),
            pos2(h.left(), h.bottom()),
        ));
        len += 1;
    }
    if outer.right() > h.right() {
        out[len] = Some(Rect::from_min_max(
            pos2(h.right(), h.top()),
            pos2(outer.right(), h.bottom()),
        ));
        len += 1;
    }
    (out, len)
}

fn parse_css_color_packed(raw: &str) -> Option<u32> {
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case("transparent") || trimmed.eq_ignore_ascii_case("none") {
        return Some(0);
    }
    if let Some(hex) = trimmed.strip_prefix('#') {
        let bytes = hex.as_bytes();
        let hex_nibble = |b: u8| -> Option<u8> {
            match b {
                b'0'..=b'9' => Some(b - b'0'),
                b'a'..=b'f' => Some(b - b'a' + 10),
                b'A'..=b'F' => Some(b - b'A' + 10),
                _ => None,
            }
        };
        let pair =
            |hi: u8, lo: u8| -> Option<u8> { Some((hex_nibble(hi)? << 4) | hex_nibble(lo)?) };
        let (r, g, b, a) = match bytes.len() {
            3 => (
                pair(bytes[0], bytes[0])?,
                pair(bytes[1], bytes[1])?,
                pair(bytes[2], bytes[2])?,
                255,
            ),
            4 => (
                pair(bytes[0], bytes[0])?,
                pair(bytes[1], bytes[1])?,
                pair(bytes[2], bytes[2])?,
                pair(bytes[3], bytes[3])?,
            ),
            6 => (
                pair(bytes[0], bytes[1])?,
                pair(bytes[2], bytes[3])?,
                pair(bytes[4], bytes[5])?,
                255,
            ),
            8 => (
                pair(bytes[0], bytes[1])?,
                pair(bytes[2], bytes[3])?,
                pair(bytes[4], bytes[5])?,
                pair(bytes[6], bytes[7])?,
            ),
            _ => return None,
        };
        return Some(u32::from_be_bytes([r, g, b, a]));
    }
    let lower = trimmed.to_ascii_lowercase();
    if let Some(inner) = lower
        .strip_prefix("rgba(")
        .or_else(|| lower.strip_prefix("rgb("))
        .and_then(|s| s.strip_suffix(')'))
    {
        let parts: Vec<&str> = inner
            .split([',', '/'])
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .collect();
        if parts.len() >= 3 {
            let r = parts[0].parse::<f32>().ok()?.round().clamp(0.0, 255.0) as u8;
            let g = parts[1].parse::<f32>().ok()?.round().clamp(0.0, 255.0) as u8;
            let b = parts[2].parse::<f32>().ok()?.round().clamp(0.0, 255.0) as u8;
            let a = if let Some(a_str) = parts.get(3) {
                let f = if let Some(pct) = a_str.strip_suffix('%') {
                    pct.trim().parse::<f32>().ok()? / 100.0
                } else {
                    a_str.parse::<f32>().ok()?
                };
                (f.clamp(0.0, 1.0) * 255.0).round() as u8
            } else {
                255
            };
            return Some(u32::from_be_bytes([r, g, b, a]));
        }
    }
    None
}

fn split_top_level_commas(body: &str) -> Vec<&str> {
    let mut parts = Vec::new();
    let mut depth = 0_usize;
    let mut start = 0_usize;
    for (idx, ch) in body.char_indices() {
        match ch {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            ',' if depth == 0 => {
                let seg = body[start..idx].trim();
                if !seg.is_empty() {
                    parts.push(seg);
                }
                start = idx + 1;
            }
            _ => {}
        }
    }
    let tail = body[start..].trim();
    if !tail.is_empty() {
        parts.push(tail);
    }
    parts
}

/// Parses a CSS `linear-gradient(...)` or `radial-gradient(...)` string into `(angle_deg, stops)`
/// suitable for [`draw_fill_style`] (`DEF-LAYOUT-04` / `DEF-BOARD-24`).
fn parse_css_gradient_spec(css: &str) -> Option<(f32, Vec<KitGradientStop>)> {
    let trimmed = css.trim();
    let lower = trimmed.to_ascii_lowercase();
    let is_radial = if lower.starts_with("radial-gradient(") {
        true
    } else if lower.starts_with("linear-gradient(") {
        false
    } else {
        return None;
    };
    let open = trimmed.find('(')?;
    let close = trimmed.rfind(')')?;
    if close <= open {
        return None;
    }
    let tokens = split_top_level_commas(&trimmed[open + 1..close]);
    if tokens.len() < 2 {
        return None;
    }

    let parse_stop = |tok: &str| -> Option<(u32, Option<f32>)> {
        let t = tok.trim();
        if let Some(pct_idx) = t.rfind('%') {
            // Find start of numeric stop percent token
            let before_pct = t[..pct_idx].trim_end();
            if let Some(split_pos) = before_pct.rfind(|c: char| c.is_whitespace()) {
                let color_part = before_pct[..split_pos].trim();
                let num_part = before_pct[split_pos..].trim();
                if let (Some(col), Ok(pct)) =
                    (parse_css_color_packed(color_part), num_part.parse::<f32>())
                {
                    return Some((col, Some((pct / 100.0).clamp(0.0, 1.0))));
                }
            }
        }
        parse_css_color_packed(t).map(|col| (col, None))
    };

    let mut angle_deg = if is_radial {
        RADIAL_GRADIENT_ANGLE_SENTINEL
    } else {
        180.0
    };
    let mut stop_start = 0_usize;

    if is_radial {
        if parse_stop(tokens[0]).is_none() {
            stop_start = 1;
        }
    } else {
        let first_lower = tokens[0].trim().to_ascii_lowercase();
        if let Some(deg_str) = first_lower.strip_suffix("deg")
            && let Ok(deg) = deg_str.trim().parse::<f32>()
            && deg.is_finite()
        {
            angle_deg = deg.rem_euclid(360.0);
            stop_start = 1;
        } else {
            let side_angle = match first_lower.as_str() {
                "to top" => Some(0.0),
                "to top right" | "to right top" => Some(45.0),
                "to right" => Some(90.0),
                "to bottom right" | "to right bottom" => Some(135.0),
                "to bottom" => Some(180.0),
                "to bottom left" | "to left bottom" => Some(225.0),
                "to left" => Some(270.0),
                "to top left" | "to left top" => Some(315.0),
                _ => None,
            };
            if let Some(deg) = side_angle {
                angle_deg = deg;
                stop_start = 1;
            }
        }
    }

    let raw_stops = &tokens[stop_start..];
    if raw_stops.len() < 2 {
        return None;
    }
    let last_idx = (raw_stops.len() - 1).max(1) as f32;
    let mut stops = Vec::with_capacity(raw_stops.len());
    for (idx, tok) in raw_stops.iter().enumerate() {
        let (color, pos) = parse_stop(tok)?;
        stops.push(KitGradientStop {
            color,
            position: pos.unwrap_or_else(|| idx as f32 / last_idx),
        });
    }
    stops.sort_by(|a, b| a.position.total_cmp(&b.position));
    Some((angle_deg, stops))
}

/// Renders a CSS `linear-gradient(...)` or `radial-gradient(...)` into `rect` with corner `radius`
/// (in logical pixels) and opacity multiplier `alpha_mul`. Returns `true` when `css` parsed as a gradient.
pub(crate) fn draw_css_gradient_fill(
    painter: &egui::Painter,
    rect: Rect,
    radius: f32,
    css: &str,
    alpha_mul: f32,
) -> bool {
    let Some((angle_deg, stops)) = parse_css_gradient_spec(css) else {
        return false;
    };
    let grad_fill = KitFillStyle {
        gradient_angle_deg: angle_deg,
        gradient_stops: stops,
        border_radius: radius.max(0.0),
        ..KitFillStyle::default()
    };
    let empty_textures = FxHashMap::default();
    draw_fill_style(painter, &grad_fill, rect, 1.0, alpha_mul, &empty_textures);
    true
}

#[allow(clippy::too_many_arguments)]
fn draw_board_background(
    painter: &egui::Painter,
    board: &BoardLayerStack,
    artboard_rect: Rect,
    clip_rect: Rect,
    alpha_mul: f32,
    embedded_hole: Option<Rect>,
    skip_frost_fallback: bool,
    data: &RenderContextData<'_>,
) {
    if !board.settings.background_enabled {
        return;
    }
    let bg_color = board
        .settings
        .background_color
        .map(|rgba| rgba_to_color32(rgba, alpha_mul))
        .unwrap_or_else(|| rgba_to_color32([0x1c, 0x22, 0x2a, 255], alpha_mul));
    let (sub_rects, sub_count) = subrects_excluding_hole(artboard_rect, embedded_hole);

    // 1. CSS 9-way linear/radial gradient OR solid fill (`DEF-LAYOUT-04` / `DEF-BOARD-24`).
    // When a foreboard has blur enabled without an explicit background color, skip the opaque
    // default `#1c222a` slab on BOTH WebGPU (real GPU backdrop blur) and WebGL2 (so the
    // translucent frosted-glass fallback lets the 3D/2D scene shine through instead of occluding it).
    if let Some(css_grad) = board.settings.background_gradient_css.as_deref()
        && let Some((angle_deg, stops)) = parse_css_gradient_spec(css_grad)
    {
        let grad_fill = KitFillStyle {
            gradient_angle_deg: angle_deg,
            gradient_stops: stops,
            ..KitFillStyle::default()
        };
        let empty_textures = FxHashMap::default();
        for sub in sub_rects.iter().take(sub_count).flatten() {
            let clipped = sub.intersect(clip_rect);
            if clipped.is_positive() {
                let p = painter.with_clip_rect(clipped);
                draw_fill_style(
                    &p,
                    &grad_fill,
                    artboard_rect,
                    1.0,
                    alpha_mul,
                    &empty_textures,
                );
            }
        }
    } else if board.settings.background_color.is_some()
        || (!skip_frost_fallback && board.settings.background_blur_px <= 0.0)
    {
        let p = painter.with_clip_rect(clip_rect);
        fill_rect_excluding_hole(&p, artboard_rect, embedded_hole, bg_color);
    }

    // 2. Background media image (Stretch / 9-Patch / Tile / None), clipped around `embedded_hole` (`DEF-BOARD-09` / `DEF-LAYOUT-04`).
    if let Some(key) = &board.settings.background_media_key
        && let Some(&(tex_id, [tex_w, tex_h])) = data.textures.get(key)
        && tex_w > 0.0
        && tex_h > 0.0
    {
        let scale = artboard_rect.width() / board.settings.width_px.max(1.0);
        let tint = Color32::from_rgba_unmultiplied(255, 255, 255, (255.0 * alpha_mul) as u8);
        let uv_full = Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0));
        let use_nine_patch = board.settings.background_fill_mode == BackgroundFillMode::Stretch
            && board.settings.background_nine_patch.is_some();

        for sub in sub_rects.iter().take(sub_count).flatten() {
            let clipped = sub.intersect(clip_rect);
            if !clipped.is_positive() {
                continue;
            }
            let p = painter.with_clip_rect(clipped);
            if use_nine_patch
                && let Some([top, right, bottom, left]) = board.settings.background_nine_patch
            {
                let np_fill = KitFillStyle {
                    bg_image_key: key.clone(),
                    bg_fit: KitImageFit::NinePatch,
                    nine_patch: KitNinePatch {
                        top,
                        right,
                        bottom,
                        left,
                    },
                    ..KitFillStyle::default()
                };
                draw_fill_style(&p, &np_fill, artboard_rect, scale, alpha_mul, data.textures);
            } else {
                match board.settings.background_fill_mode {
                    BackgroundFillMode::Stretch => {
                        p.image(tex_id, artboard_rect, uv_full, tint);
                    }
                    BackgroundFillMode::Tile => {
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
                        let size = vec2(tex_w * scale, tex_h * scale);
                        let target = Rect::from_center_size(artboard_rect.center(), size);
                        p.image(tex_id, target, uv_full, tint);
                    }
                }
            }
        }
    }

    // 3. Background blur / frosted glass overlay fallback (only used when WebGPU foreground
    //    backdrop-blur render pass is NOT active; respects `embedded_hole` — `DEF-BOARD-08` / `DEF-BOARD-09`).
    if board.settings.background_blur_px > 0.0 && !skip_frost_fallback {
        let strength = (board.settings.background_blur_px / 32.0).clamp(0.08, 0.72);
        let frost_alpha = (strength * 180.0 * alpha_mul).round().clamp(0.0, 255.0) as u8;
        let sheen_alpha = (strength * 32.0 * alpha_mul).round().clamp(0.0, 255.0) as u8;
        for sub in sub_rects.iter().take(sub_count).flatten() {
            let clipped = sub.intersect(clip_rect);
            if !clipped.is_positive() {
                continue;
            }
            let p = painter.with_clip_rect(clipped);
            p.rect_filled(
                artboard_rect,
                0,
                Color32::from_rgba_unmultiplied(
                    bg_color.r(),
                    bg_color.g(),
                    bg_color.b(),
                    frost_alpha,
                ),
            );
            p.rect_filled(
                artboard_rect,
                0,
                Color32::from_rgba_unmultiplied(255, 255, 255, sheen_alpha),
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

#[cfg(test)]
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
    draw_board_contents_with_occlusion(
        ctx,
        mode,
        board,
        artboard_rect,
        transform,
        board_alpha,
        false,
        data,
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_board_contents_with_occlusion(
    ctx: &egui::Context,
    mode: RenderMode,
    board: &BoardLayerStack,
    artboard_rect: Rect,
    transform: ArtboardTransform,
    board_alpha: f32,
    upper_occludes_click: bool,
    data: &mut RenderContextData<'_>,
) {
    draw_board_contents_with_options(
        ctx,
        mode,
        board,
        artboard_rect,
        transform,
        board_alpha,
        upper_occludes_click,
        false,
        data,
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_board_contents_with_options(
    ctx: &egui::Context,
    mode: RenderMode,
    board: &BoardLayerStack,
    artboard_rect: Rect,
    transform: ArtboardTransform,
    board_alpha: f32,
    upper_occludes_click: bool,
    skip_panel_blur_fallback: bool,
    data: &mut RenderContextData<'_>,
) {
    let clipped_artboard = artboard_rect.intersect(ctx.content_rect());
    if !clipped_artboard.is_positive() {
        return;
    }

    let click_pt = (mode != RenderMode::Editor && data.clicked)
        .then_some(data.pointer)
        .flatten();
    let click_outside_board = click_pt.is_some_and(|pt| !clipped_artboard.contains(pt));
    let topmost_click_occluder_idx = if upper_occludes_click || click_outside_board {
        None
    } else {
        click_pt.and_then(|pt| {
            topmost_occluding_layer_index(
                board,
                artboard_rect,
                clipped_artboard,
                transform,
                board_alpha,
                pt,
                data,
            )
        })
    };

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
    let connected_layer_rects: FxHashMap<&str, paint_wastewater::PipeEndpointRect> =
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
            FxHashMap::default()
        };

    let occupied_parents: FxHashSet<&str> = if mode == RenderMode::Editor {
        board
            .layers
            .iter()
            .filter_map(|layer| layer.parent_id.as_deref())
            .collect()
    } else {
        FxHashSet::default()
    };
    for (layer_idx, layer) in board.layers.iter().enumerate() {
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
        let click_occluded = mode != RenderMode::Editor
            && data.clicked
            && (upper_occludes_click
                || click_outside_board
                || topmost_click_occluder_idx.is_some_and(|top_idx| layer_idx < top_idx));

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
                clicked: data.clicked && !click_occluded,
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
        let saved_clicked = data.clicked;
        let saved_double_clicked = data.double_clicked;
        if click_occluded {
            data.clicked = false;
            data.double_clicked = false;
        }
        components::draw_layer_widget_with_blur_mode(
            &painter,
            &unclipped_painter,
            layer,
            vp_rect,
            transform.scale_x,
            alpha,
            allow_interact,
            skip_panel_blur_fallback,
            data,
        );
        data.clicked = saved_clicked;
        data.double_clicked = saved_double_clicked;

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
        let charts = FxHashMap::default();
        let controls = FxHashMap::default();
        let media = FxHashMap::default();
        let kits = FxHashMap::from_iter([(
            panel.id.clone(),
            KitVisual {
                kind: KitKind::Panel,
                ..KitVisual::default()
            },
        )]);
        let media_runtimes = FxHashMap::default();
        let mut media_views = FxHashMap::default();
        let textures = FxHashMap::default();
        let mut chart_interactions = FxHashMap::default();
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
            primary_down: false,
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
        let kits = FxHashMap::from_iter([("city-kit-1".to_owned(), kit_visual)]);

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

        let mut kits = FxHashMap::default();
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

        let charts = FxHashMap::default();
        let controls = FxHashMap::default();
        let media = FxHashMap::default();
        let media_runtimes = FxHashMap::default();
        let mut media_views = FxHashMap::default();
        let textures = FxHashMap::default();
        let mut chart_interactions = FxHashMap::default();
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
            primary_down: false,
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
        let kits = FxHashMap::from_iter([("bad-kit".to_owned(), bad_kit)]);
        hydrate_scene3d_kits_into_doc(&mut doc, &kits);
        assert!(
            doc.active_board.layers[0].twin_scene.is_none(),
            "unsafe KitScene3d URL must not hydrate into layer.twin_scene"
        );
    }

    fn media_test_layer(
        id: &str,
        rect: Rect2D,
        category: WidgetCategory,
        preset_id: Option<&str>,
    ) -> LayerNode {
        let (center, size) = board_rect_to_world(rect, 0.0, 1.0, 1920.0, 1080.0);
        LayerNode {
            id: id.to_owned(),
            name: id.to_owned(),
            group_id: None,
            parent_id: None,
            category,
            preset_id: preset_id.map(str::to_owned),
            center,
            size,
            color: [1.0, 1.0, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        }
    }

    fn run_stage_click(
        doc: &CanvasDocument,
        media: &FxHashMap<String, digitaltwin_media::Media>,
        kits: &FxHashMap<String, KitVisual>,
        viewport: Rect,
        pt: Pos2,
    ) -> Vec<crate::WidgetClickFeedback> {
        let ctx = egui::Context::default();
        let charts = FxHashMap::default();
        let controls = FxHashMap::default();
        let media_runtimes = FxHashMap::default();
        let mut media_views = FxHashMap::default();
        let textures = FxHashMap::default();
        let mut chart_interactions = FxHashMap::default();
        let mut widget_events = Vec::new();
        let mut data = RenderContextData {
            charts: &charts,
            controls: &controls,
            media,
            kits,
            media_runtimes: &media_runtimes,
            media_views: &mut media_views,
            textures: &textures,
            chart_interactions: &mut chart_interactions,
            pointer_press: None,
            pointer: Some(pt),
            editor_hovered_layer: None,
            clicked: true,
            primary_down: false,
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
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(viewport),
            ..Default::default()
        });
        let _ = draw_stage_and_boards(&ctx, doc, viewport, &mut data);
        let mut out = ctx.end_pass();
        out.textures_delta.clear();
        widget_events
    }

    #[test]
    fn stacked_non_mouse_through_layer_occludes_media_clicks_and_mouse_through_passes_through() {
        let viewport = Rect::from_min_size(Pos2::ZERO, vec2(1920.0, 1080.0));
        let bottom_rect = Rect2D::new(200.0, 200.0, 400.0, 240.0);
        let partial_top_rect = Rect2D::new(360.0, 200.0, 240.0, 240.0);

        let bottom_img = media_test_layer(
            "img-bottom",
            bottom_rect,
            WidgetCategory::Media,
            Some("media-image"),
        );
        let mid_carousel = media_test_layer(
            "car-mid",
            bottom_rect,
            WidgetCategory::Media,
            Some("media-carousel"),
        );
        let mut top_panel = media_test_layer(
            "panel-top",
            partial_top_rect,
            WidgetCategory::Shape,
            Some("shape-rect"),
        );

        let mut media = FxHashMap::default();
        media.insert(
            "img-bottom".to_owned(),
            digitaltwin_media::Media {
                kind: digitaltwin_media::MediaKind::Image,
                show_selected: true,
                src_urls: vec!["a.png".into()],
                ..Default::default()
            },
        );
        media.insert(
            "car-mid".to_owned(),
            digitaltwin_media::Media {
                kind: digitaltwin_media::MediaKind::Carousel,
                src_urls: vec!["s1.png".into(), "s2.png".into()],
                arrows: digitaltwin_media::Arrows::Never,
                indicator_enabled: false,
                ..Default::default()
            },
        );
        let kits = FxHashMap::default();

        for mode in [RenderMode::Published, RenderMode::Preview] {
            let mut doc = CanvasDocument {
                mode,
                active_role: ActiveRole::Board,
                active_board: BoardLayerStack {
                    id: "b-occ".into(),
                    name: "Board".into(),
                    view: SceneView::Board,
                    camera: CameraPose::default(),
                    settings: BoardSettings::default(),
                    layers: vec![bottom_img.clone(), mid_carousel.clone(), top_panel.clone()],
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

            // 1) Click in overlapped region (x=460, y=320): opaque non-mouse_through top_panel blocks BOTH car-mid & img-bottom.
            let occluded = run_stage_click(&doc, &media, &kits, viewport, pos2(460.0, 320.0));
            assert!(
                occluded.is_empty(),
                "opaque non-mouse_through top layer must block occluded media clicks in {mode:?}, got {occluded:?}"
            );

            // 2) Click in non-overlapping left strip (x=260, y=320): top_panel doesn't cover it;
            // car-mid IS hit and occludes img-bottom underneath!
            let non_overlap = run_stage_click(&doc, &media, &kits, viewport, pos2(260.0, 320.0));
            assert_eq!(non_overlap.len(), 1);
            assert_eq!(non_overlap[0].layer_id, "car-mid");
            assert_eq!(non_overlap[0].value, "{\"cmd\":\"imageClick\"}");

            // 3) Enable mouse_through on top_panel: click at (460, 320) passes through to car-mid (and still occludes img-bottom).
            doc.active_board.layers[2].widget_config.mouse_through = true;
            let pass_mid = run_stage_click(&doc, &media, &kits, viewport, pos2(460.0, 320.0));
            assert_eq!(pass_mid.len(), 1);
            assert_eq!(pass_mid[0].layer_id, "car-mid");
            assert_eq!(pass_mid[0].value, "{\"cmd\":\"imageClick\"}");

            // 4) Enable mouse_through on car-mid as well: click passes all the way to img-bottom.
            doc.active_board.layers[1].widget_config.mouse_through = true;
            let pass_bottom = run_stage_click(&doc, &media, &kits, viewport, pos2(460.0, 320.0));
            assert_eq!(pass_bottom.len(), 1);
            assert_eq!(pass_bottom[0].layer_id, "img-bottom");
            assert_eq!(pass_bottom[0].value, "{\"cmd\":\"toggle\"}");

            // 5) Hidden or zero-opacity top layer must NOT occlude.
            doc.active_board.layers[1].widget_config.mouse_through = false;
            doc.active_board.layers[2].widget_config.mouse_through = false;
            doc.active_board.layers[2].hidden = true;
            let hidden_top = run_stage_click(&doc, &media, &kits, viewport, pos2(460.0, 320.0));
            assert_eq!(hidden_top.len(), 1);
            assert_eq!(hidden_top[0].layer_id, "car-mid");

            doc.active_board.layers[2].hidden = false;
            doc.active_board.layers[2].style.opacity = 0.0;
            let invisible_top = run_stage_click(&doc, &media, &kits, viewport, pos2(460.0, 320.0));
            assert_eq!(invisible_top.len(), 1);
            assert_eq!(invisible_top[0].layer_id, "car-mid");
            top_panel.widget_config.mouse_through = false;
        }
    }

    #[test]
    fn outside_carousel_controls_work_occlude_lower_media_and_respect_upper_occlusion() {
        let viewport = Rect::from_min_size(Pos2::ZERO, vec2(1920.0, 1080.0));
        let bg_rect = Rect2D::new(300.0, 200.0, 600.0, 360.0);
        let car_rect = Rect2D::new(450.0, 260.0, 300.0, 200.0);
        // Center-only cover over the carousel (leaves outside arrows & pills exposed)
        let center_cover_rect = Rect2D::new(500.0, 280.0, 200.0, 160.0);
        // Right outside arrow sits at x = 750 + 30*0.7 = 771, y = 360
        let right_arrow_pt = pos2(771.0, 360.0);
        // Outside pills sit at y = 460 + 12*0.5 + 8 = 474; 2 pills of width 30, gap 6 -> pill 1 at x = 600 + 18 = 618
        let pill1_pt = pos2(618.0, 474.0);
        let arrow_cover_rect = Rect2D::new(752.0, 340.0, 40.0, 40.0);

        let bg_img = media_test_layer(
            "bg-img",
            bg_rect,
            WidgetCategory::Media,
            Some("media-image"),
        );
        let car_layer = media_test_layer(
            "car-out",
            car_rect,
            WidgetCategory::Media,
            Some("media-carousel"),
        );
        let center_cover = media_test_layer(
            "center-cover",
            center_cover_rect,
            WidgetCategory::Shape,
            Some("shape-rect"),
        );
        let mut arrow_cover = media_test_layer(
            "arrow-cover",
            arrow_cover_rect,
            WidgetCategory::Shape,
            Some("shape-rect"),
        );
        arrow_cover.hidden = true;

        let mut media = FxHashMap::default();
        media.insert(
            "bg-img".to_owned(),
            digitaltwin_media::Media {
                kind: digitaltwin_media::MediaKind::Image,
                show_selected: true,
                src_urls: vec!["bg.png".into()],
                ..Default::default()
            },
        );
        media.insert(
            "car-out".to_owned(),
            digitaltwin_media::Media {
                kind: digitaltwin_media::MediaKind::Carousel,
                arrows: digitaltwin_media::Arrows::Always,
                button_position: digitaltwin_media::ButtonPosition::Outside,
                indicator_enabled: true,
                button_width: 30.0,
                button_height: 12.0,
                src_urls: vec!["s1.png".into(), "s2.png".into()],
                ..Default::default()
            },
        );
        let kits = FxHashMap::default();
        let mut doc = CanvasDocument {
            mode: RenderMode::Published,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-out".into(),
                name: "Board".into(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![bg_img, car_layer, center_cover, arrow_cover],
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

        // 1) Center is occluded by center-cover -> neither car-out nor bg-img fires.
        assert!(
            run_stage_click(&doc, &media, &kits, viewport, pos2(600.0, 360.0)).is_empty(),
            "center-cover must occlude both car-out and bg-img"
        );

        // 2) Outside right arrow is NOT covered by center-cover -> triggers car-out Step(+1) AND occludes bg-img underneath!
        let arrow_ev = run_stage_click(&doc, &media, &kits, viewport, right_arrow_pt);
        assert_eq!(arrow_ev.len(), 1);
        assert_eq!(arrow_ev[0].layer_id, "car-out");
        assert_eq!(arrow_ev[0].value, "{\"cmd\":\"step\",\"delta\":1}");

        // 3) Outside pill #1 is NOT covered -> triggers car-out Goto(1) AND occludes bg-img underneath!
        let pill_ev = run_stage_click(&doc, &media, &kits, viewport, pill1_pt);
        assert_eq!(pill_ev.len(), 1);
        assert_eq!(pill_ev[0].layer_id, "car-out");
        assert_eq!(pill_ev[0].value, "{\"cmd\":\"goto\",\"index\":1}");

        // 4) Reveal opaque arrow-cover over the outside right arrow -> clicking right_arrow_pt is now occluded!
        doc.active_board.layers[3].hidden = false;
        assert!(
            run_stage_click(&doc, &media, &kits, viewport, right_arrow_pt).is_empty(),
            "opaque layer covering outside arrow must occlude it"
        );

        // 5) Making arrow-cover mouse_through restores clicking the outside right arrow.
        doc.active_board.layers[3].widget_config.mouse_through = true;
        let arrow_pass = run_stage_click(&doc, &media, &kits, viewport, right_arrow_pt);
        assert_eq!(arrow_pass.len(), 1);
        assert_eq!(arrow_pass[0].layer_id, "car-out");
        assert_eq!(arrow_pass[0].value, "{\"cmd\":\"step\",\"delta\":1}");

        // 6) Outside arrow clipped past the artboard edge (in letterboxed Contain viewport) must not fire.
        let edge_car = media_test_layer(
            "car-edge",
            Rect2D::new(0.0, 260.0, 300.0, 200.0),
            WidgetCategory::Media,
            Some("media-carousel"),
        );
        let mut edge_media = FxHashMap::default();
        edge_media.insert("car-edge".to_owned(), media["car-out"].clone());
        let edge_doc = CanvasDocument {
            mode: RenderMode::Published,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-edge".into(),
                name: "Edge".into(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![edge_car],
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
        // Viewport wider than 16:9 creates left letterbox margin [0..160]; artboard starts at x=160,
        // so left outside arrow sits at x = 160 - 21 = 139 (clipped outside artboard).
        let wide_vp = Rect::from_min_size(Pos2::ZERO, vec2(2240.0, 1080.0));
        assert!(
            run_stage_click(&edge_doc, &edge_media, &kits, wide_vp, pos2(139.0, 360.0)).is_empty(),
            "outside arrow clipped outside the artboard must not trigger"
        );
    }

    #[test]
    fn foreboard_foreshortened_and_rotated_upper_layers_occlude_precisely() {
        let viewport = Rect::from_min_size(Pos2::ZERO, vec2(1920.0, 1080.0));
        let box_rect = Rect2D::new(400.0, 300.0, 400.0, 200.0);

        let bottom_car = media_test_layer(
            "car-bot",
            box_rect,
            WidgetCategory::Media,
            Some("media-carousel"),
        );
        let mut top_foreshortened = media_test_layer(
            "img-rot-y",
            box_rect,
            WidgetCategory::Media,
            Some("media-image"),
        );
        top_foreshortened.style.rotate_y_deg = 60.0; // cos(60°)=0.5 -> drawn x in [500, 700]

        let mut fore_cover = media_test_layer(
            "fore-cover",
            Rect2D::new(400.0, 300.0, 120.0, 200.0), // covers x in [400, 520]
            WidgetCategory::Shape,
            Some("shape-rect"),
        );

        let mut media = FxHashMap::default();
        media.insert(
            "car-bot".to_owned(),
            digitaltwin_media::Media {
                kind: digitaltwin_media::MediaKind::Carousel,
                src_urls: vec!["s1.png".into(), "s2.png".into()],
                arrows: digitaltwin_media::Arrows::Never,
                indicator_enabled: false,
                ..Default::default()
            },
        );
        media.insert(
            "img-rot-y".to_owned(),
            digitaltwin_media::Media {
                kind: digitaltwin_media::MediaKind::Image,
                show_selected: true,
                src_urls: vec!["top.png".into()],
                ..Default::default()
            },
        );
        let kits = FxHashMap::default();

        let mut doc = CanvasDocument {
            mode: RenderMode::Published,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b-active".into(),
                name: "Active".into(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![bottom_car, top_foreshortened],
                twin_scene_doc: None,
            },
            foreboard: Some(BoardLayerStack {
                id: "b-fore".into(),
                name: "Fore".into(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![fore_cover.clone()],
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

        // 1) Click inside foreshortened top image (x=600, y=400): ONLY img-rot-y fires; car-bot is occluded.
        let center_ev = run_stage_click(&doc, &media, &kits, viewport, pos2(600.0, 400.0));
        assert_eq!(center_ev.len(), 1);
        assert_eq!(center_ev[0].layer_id, "img-rot-y");
        assert_eq!(center_ev[0].value, "{\"cmd\":\"toggle\"}");

        // 2) Click inside right foreshortened empty margin (x=760, y=400): passes through img-rot-y to car-bot!
        let margin_ev = run_stage_click(&doc, &media, &kits, viewport, pos2(760.0, 400.0));
        assert_eq!(margin_ev.len(), 1);
        assert_eq!(margin_ev[0].layer_id, "car-bot");
        assert_eq!(margin_ev[0].value, "{\"cmd\":\"imageClick\"}");

        // 3) Click inside left foreboard cover (x=450, y=400): opaque foreboard blocks active_board car-bot!
        assert!(
            run_stage_click(&doc, &media, &kits, viewport, pos2(450.0, 400.0)).is_empty(),
            "opaque foreboard layer must occlude active_board media"
        );

        // 4) Enable mouse_through on foreboard cover -> click at (450, 400) passes through to active_board car-bot!
        fore_cover.widget_config.mouse_through = true;
        doc.foreboard.as_mut().expect("foreboard").layers[0] = fore_cover;
        let fore_pass = run_stage_click(&doc, &media, &kits, viewport, pos2(450.0, 400.0));
        assert_eq!(fore_pass.len(), 1);
        assert_eq!(fore_pass[0].layer_id, "car-bot");
        assert_eq!(fore_pass[0].value, "{\"cmd\":\"imageClick\"}");

        // 5) Rotated 90° upper shape (400x100 around (1300, 400) -> 100x400 rotated):
        // occludes (1300, 260) inside rotated vertical strip, but passes through (1150, 400) outside rotated shape!
        let mut rot_top = media_test_layer(
            "rot-top",
            Rect2D::new(1100.0, 350.0, 400.0, 100.0),
            WidgetCategory::Shape,
            Some("shape-rect"),
        );
        rot_top.style.rotation_deg = 90.0;
        let rot_bot = media_test_layer(
            "rot-bot",
            Rect2D::new(1100.0, 200.0, 400.0, 400.0),
            WidgetCategory::Media,
            Some("media-image"),
        );
        media.insert(
            "rot-bot".to_owned(),
            digitaltwin_media::Media {
                kind: digitaltwin_media::MediaKind::Image,
                show_selected: true,
                src_urls: vec!["r.png".into()],
                ..Default::default()
            },
        );
        doc.active_board.layers.push(rot_bot);
        doc.active_board.layers.push(rot_top);
        assert!(
            run_stage_click(&doc, &media, &kits, viewport, pos2(1300.0, 260.0)).is_empty(),
            "click inside rotated upper shape must occlude lower media"
        );
        let rot_miss = run_stage_click(&doc, &media, &kits, viewport, pos2(1150.0, 400.0));
        assert_eq!(rot_miss.len(), 1);
        assert_eq!(rot_miss[0].layer_id, "rot-bot");

        // 6) Kit pass_through=true lets clicks pass through even when widget_config.mouse_through=false.
        let kit_cover = media_test_layer(
            "kit-pt",
            Rect2D::new(1100.0, 200.0, 400.0, 400.0),
            WidgetCategory::Suite,
            Some("widget.basic.panel"),
        );
        doc.active_board.layers.push(kit_cover);
        let mut kits_with_pt = FxHashMap::default();
        kits_with_pt.insert(
            "kit-pt".to_owned(),
            KitVisual {
                pass_through: true,
                ..KitVisual::default()
            },
        );
        let kit_pass = run_stage_click(&doc, &media, &kits_with_pt, viewport, pos2(1150.0, 400.0));
        assert_eq!(kit_pass.len(), 1);
        assert_eq!(kit_pass[0].layer_id, "rot-bot");

        // 7) Active board opaque layer occludes backboard interactive media.
        let back_img = media_test_layer(
            "back-img",
            Rect2D::new(50.0, 50.0, 200.0, 200.0),
            WidgetCategory::Media,
            Some("media-image"),
        );
        let active_cover = media_test_layer(
            "active-cover",
            Rect2D::new(50.0, 50.0, 100.0, 200.0),
            WidgetCategory::Shape,
            Some("shape-rect"),
        );
        media.insert(
            "back-img".to_owned(),
            digitaltwin_media::Media {
                kind: digitaltwin_media::MediaKind::Image,
                show_selected: true,
                src_urls: vec!["back.png".into()],
                ..Default::default()
            },
        );
        doc.active_board.layers.push(active_cover);
        doc.backboard = Some(BoardLayerStack {
            id: "b-back".into(),
            name: "Back".into(),
            view: SceneView::Board,
            camera: CameraPose::default(),
            settings: BoardSettings::default(),
            layers: vec![back_img],
            twin_scene_doc: None,
        });
        assert!(
            run_stage_click(&doc, &media, &kits_with_pt, viewport, pos2(100.0, 150.0)).is_empty(),
            "opaque active_board layer must occlude backboard media"
        );
        let back_exposed =
            run_stage_click(&doc, &media, &kits_with_pt, viewport, pos2(200.0, 150.0));
        assert_eq!(back_exposed.len(), 1);
        assert_eq!(back_exposed[0].layer_id, "back-img");
    }

    #[test]
    fn parse_css_gradient_and_hole_subrects_and_3d_backboard_cutout() {
        // 1) All 8 linear directions + radial + rgba stops parse accurately (no "0deg" substring bug).
        let (ang_down, stops_down) =
            parse_css_gradient_spec("linear-gradient(180deg, #ff0000ff 0%, #0089ffff 85%)")
                .expect("180deg linear");
        assert!((ang_down - 180.0).abs() < 1e-3);
        assert_eq!(stops_down.len(), 2);
        assert_eq!(stops_down[0].color, 0xff00_00ff);
        assert_eq!(stops_down[1].color, 0x0089_ffff);
        assert!((stops_down[1].position - 0.85).abs() < 1e-3);

        let (ang_up, _) =
            parse_css_gradient_spec("linear-gradient(0deg, #ff0000 0%, #00ff00 100%)")
                .expect("0deg linear");
        assert!(ang_up.abs() < 1e-3);

        let (ang_side, _) =
            parse_css_gradient_spec("linear-gradient(to top left, rgba(255,0,0,0.5), #0000ff)")
                .expect("to top left");
        assert!((ang_side - 315.0).abs() < 1e-3);

        let (ang_rad, stops_rad) =
            parse_css_gradient_spec("radial-gradient(circle, #ff0000ff 0%, #0000ffff 100%)")
                .expect("radial");
        assert!(digitaltwin_kits::is_radial_gradient_angle(ang_rad));
        assert_eq!(stops_rad.len(), 2);

        assert!(parse_css_gradient_spec("#ff0000").is_none());

        // 2) Hole exclusion produces 4 non-overlapping rects around interior hole, 0 when covered.
        let outer = Rect::from_min_size(pos2(0.0, 0.0), vec2(1000.0, 600.0));
        let hole = Rect::from_min_size(pos2(200.0, 100.0), vec2(400.0, 300.0));
        let (subs, count) = subrects_excluding_hole(outer, Some(hole));
        assert_eq!(count, 4);
        let hole_area = hole.width() * hole.height();
        let covered_area: f32 = subs[..count]
            .iter()
            .flatten()
            .map(|r| {
                assert!(
                    !r.intersect(hole).is_positive(),
                    "subrect must not overlap hole"
                );
                r.width() * r.height()
            })
            .sum();
        assert!((covered_area + hole_area - outer.width() * outer.height()).abs() < 1e-2);

        let (_, full_cover_count) = subrects_excluding_hole(outer, Some(outer));
        assert_eq!(full_cover_count, 0);

        // 3) Pure 3D scene backboard (`DEF-BOARD-09`) cuts transparent hole across active 2D artboard.
        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "active-2d".to_owned(),
                name: "Active2D".to_owned(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: None,
            },
            foreboard: None,
            backboard: Some(BoardLayerStack {
                id: "back-3d".to_owned(),
                name: "Back3D".to_owned(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: None,
            }),
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };
        let vp = Rect::from_min_size(pos2(0.0, 0.0), vec2(1920.0, 1080.0));
        let xf = compute_artboard_viewport(
            [1920.0, 1080.0],
            [1920.0, 1080.0],
            doc.mode,
            doc.active_board.settings.display_mode,
            doc.zoom,
            doc.pan_offset,
        );
        let cut = find_embedded_twin_hole(&doc, &FxHashMap::default(), vp, xf);
        assert_eq!(cut, Some(vp));
    }

    #[test]
    fn component_panel_gradient_fill_emits_mesh_and_rejects_solid() {
        let ctx = egui::Context::default();
        let vp = Rect::from_min_size(pos2(0.0, 0.0), vec2(400.0, 300.0));
        let rect = Rect::from_min_size(pos2(20.0, 20.0), vec2(200.0, 120.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(vp),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::new(
            egui::Order::Foreground,
            egui::Id::new("test_panel_grad"),
        ));
        let linear_ok = draw_css_gradient_fill(
            &painter,
            rect,
            8.0,
            "linear-gradient(135deg, #ff0000ff 0%, #0000ffff 100%)",
            1.0,
        );
        let radial_ok = draw_css_gradient_fill(
            &painter,
            rect,
            8.0,
            "radial-gradient(circle, #00ff0088 0%, #0000ff00 100%)",
            0.8,
        );
        let solid_ok = draw_css_gradient_fill(&painter, rect, 8.0, "#38bdf8", 1.0);
        let mut out = ctx.end_pass();
        out.textures_delta.clear();
        assert!(
            linear_ok,
            "linear-gradient CSS must render via gradient fill"
        );
        assert!(
            radial_ok,
            "radial-gradient CSS must render via gradient fill"
        );
        assert!(
            !solid_ok,
            "solid CSS color must return false so caller falls back to solid fill"
        );
        assert!(
            !out.shapes.is_empty(),
            "gradient draws must emit tessellated paint shapes"
        );
    }

    #[test]
    fn gpu_backdrop_blur_foreboard_pass_skips_opaque_frost_fallback_over_3d_scene() {
        use digitaltwin_scene::ZoomMode;
        let ctx = egui::Context::default();
        let vp = Rect::from_min_size(pos2(0.0, 0.0), vec2(800.0, 450.0));
        let doc = CanvasDocument {
            mode: RenderMode::Preview,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "main3d".into(),
                name: "3D看板".into(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: None,
            },
            foreboard: Some(BoardLayerStack {
                id: "fore".into(),
                name: "前景".into(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings {
                    background_enabled: true,
                    background_color: None,
                    background_blur_px: 18.0,
                    ..BoardSettings::default()
                },
                layers: Vec::new(),
                twin_scene_doc: None,
            }),
            backboard: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
            transition: None,
        };

        let render_shapes = |pass: BoardPaintPass| -> Vec<egui::epaint::ClippedShape> {
            let charts = FxHashMap::default();
            let controls = FxHashMap::default();
            let media = FxHashMap::default();
            let kits = FxHashMap::default();
            let media_runtimes = FxHashMap::default();
            let mut media_views = FxHashMap::default();
            let textures = FxHashMap::default();
            let mut chart_interactions = FxHashMap::default();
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
                primary_down: false,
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
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(vp),
                ..Default::default()
            });
            draw_stage_and_boards_with_pass(&ctx, &doc, vp, &mut data, pass);
            let mut out = ctx.end_pass();
            out.textures_delta.clear();
            out.shapes
        };

        let fallback_shapes = render_shapes(BoardPaintPass::FULL);
        let gpu_blur_fore_shapes = render_shapes(BoardPaintPass::FOREBOARD_WITH_GPU_BLUR);
        assert!(
            fallback_shapes.len() >= 2,
            "fallback path without GPU blur must emit frosted overlay rectangles"
        );
        assert!(
            fallback_shapes.iter().all(|cs| match &cs.shape {
                Shape::Rect(r) => r.fill.a() < 255,
                _ => true,
            }),
            "WebGL2 frosted fallback without explicit background_color must remain translucent so 3D scenes shine through"
        );
        assert_eq!(
            gpu_blur_fore_shapes.len(),
            0,
            "GPU backdrop-blur foreboard pass must skip frosted overlay fallback when no explicit background color is set"
        );
    }
}
