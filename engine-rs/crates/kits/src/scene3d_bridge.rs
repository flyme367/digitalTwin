//! Pure-Rust, zero-JSON intermediate representation (`KitScene3dIr`) extracting typed
//! scene settings, sky, cameras, materials, and all 36 `widget.3d.city-builder` piece types
//! directly from `DTKT` FlatBuffers [`KitScene3d`] trees.

use std::collections::BTreeMap;

use rustc_hash::FxHashSet;

use crate::model::{KitOptValue, KitPiece3d, KitScene3d};

/// All 36 known `widget.3d.city-builder` piece types supported by [`extract_scene3d_ir`].
pub const SUPPORTED_SCENE3D_PIECE_TYPES: [&str; 36] = [
    "animation",
    "arc-rotate-camera",
    "box",
    "data-marker-v2",
    "fence",
    "fence-manager",
    "flyline",
    "flyline-manager",
    "gltf",
    "ground",
    "heatmap",
    "marker",
    "marker-manager",
    "marker-manager-v2",
    "material-group",
    "material-ref",
    "mesh",
    "model",
    "model-layer",
    "model-manager-v2",
    "model-piece-v2",
    "particle-system",
    "particle-system-set",
    "pbr-material",
    "piece-group",
    "scene",
    "sky",
    "source-mesh-group",
    "thin-instance",
    "transform-node",
    "tree-manager",
    "volumetric-cloud",
    "volumetric-layer",
    "volumetric-spot-light",
    "walk-camera",
    "water-material",
];

/// High-level node kind mapped from a [`KitPiece3d`] type.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KitNodeKindIr {
    TransformGroup,
    GltfModel,
    Primitive,
    InstancedMesh,
    ParametricLine,
    GisImagery,
    GisTerrain,
    Tiles3d,
    GisVector,
    Water,
    ShallowWater,
    Terrain,
    VegetationBrush,
    MaterialBrush,
    Marker,
    Flyline,
    Fence,
    Pipeline,
    Streamer,
    Polygon,
    Heatmap,
    VideoFusion,
    MilitaryPlot,
    PathAnimation,
    LayerAnimation,
    ExplodeAnimation,
    CarouselAnimation,
    ParticleSystem,
    SpotLight,
    PointLight,
    VolumetricCloud,
    Panorama,
}

/// Camera controller kind mapped from `arc-rotate-camera` / `walk-camera` pieces.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KitCameraKindIr {
    ArcRotate,
    Follow,
    Walk,
    Fps,
    ThirdPerson,
    Cesium,
}

/// Camera viewpoint preset extracted from `perspective-cluster`.
#[derive(Debug, Clone, PartialEq)]
pub struct KitCameraPresetIr {
    pub id: String,
    pub name: String,
    pub position: [f32; 3],
    pub target: [f32; 3],
    pub duration_sec: f32,
    pub fov: Option<f32>,
    pub rotation_deg: Option<[f32; 3]>,
}

/// Extracted camera definition from `KitScene3d`.
#[derive(Debug, Clone, PartialEq)]
pub struct KitCameraIr {
    pub id: String,
    pub name: String,
    pub kind: KitCameraKindIr,
    pub position: [f32; 3],
    pub target: [f32; 3],
    pub ortho: bool,
    pub ortho_width: Option<f32>,
    pub fov: f32,
    pub near: f32,
    pub far: f32,
    pub min_radius: f32,
    pub max_radius: f32,
    pub min_beta_deg: f32,
    pub max_beta_deg: f32,
    pub min_alpha_deg: f32,
    pub max_alpha_deg: f32,
    pub auto_rotate_enabled: bool,
    pub auto_rotate_speed: f32,
    pub speed: f32,
    pub presets: Vec<KitCameraPresetIr>,
    pub initial_preset_id: Option<String>,
    pub walk_path: Vec<[f32; 3]>,
    pub preset_avatar: Option<String>,
    pub collision_enabled: bool,
    pub collision_gravity: bool,
    pub collision_jump: bool,
}

/// Extracted scene-level settings from the `scene` piece and outer widget options.
#[derive(Debug, Clone, PartialEq)]
pub struct KitSceneSettingsIr {
    pub origin_lon: f64,
    pub origin_lat: f64,
    pub origin_alt: f64,
    pub day_night_mode: String,
    pub day_hour: f32,
    pub cycle_minutes: f32,
    pub timezone: i32,
    pub main_camera_ref: Option<String>,
    pub light3d_mode: String,
    pub min_gpu_score: u32,
    pub show_compass: bool,
    pub compass_offset: [f32; 2],
    pub compass_size: [f32; 2],
    pub axis_helper: bool,
    pub show_grid: bool,
    pub background: Option<String>,
    pub ssr_enabled: bool,
    pub bloom_enabled: bool,
    pub bloom_weight: f32,
    pub ao_enabled: bool,
    pub exposure_value: f32,
}

impl Default for KitSceneSettingsIr {
    fn default() -> Self {
        Self {
            origin_lon: 120.0,
            origin_lat: 30.28,
            origin_alt: 0.0,
            day_night_mode: "manual".to_owned(),
            day_hour: 12.0,
            cycle_minutes: 10.0,
            timezone: 8,
            main_camera_ref: None,
            light3d_mode: "off".to_owned(),
            min_gpu_score: 50,
            show_compass: false,
            compass_offset: [20.0, 20.0],
            compass_size: [48.0, 48.0],
            axis_helper: true,
            show_grid: true,
            background: Some("#131820".to_owned()),
            ssr_enabled: false,
            bloom_enabled: false,
            bloom_weight: 0.25,
            ao_enabled: false,
            exposure_value: 1.0,
        }
    }
}

/// Extracted sky/weather/IBL settings from `sky` and `volumetric-layer` pieces.
#[derive(Debug, Clone, PartialEq)]
pub struct KitSkyIr {
    pub is_static: bool,
    pub hdri_url: Option<String>,
    pub sky_color: Option<String>,
    pub sun_intensity: f32,
    pub sun_azimuth_deg: f32,
    pub sun_shadows: bool,
    pub ibl_reflection: f32,
    pub ibl_diffuse: f32,
    pub fog_enabled: bool,
    pub fog_density: f32,
    pub clouds_enabled: bool,
    pub weather_type: String,
    pub rain_intensity: f32,
    pub snow_intensity: f32,
}

impl Default for KitSkyIr {
    fn default() -> Self {
        Self {
            is_static: false,
            hdri_url: None,
            sky_color: Some("#131820".to_owned()),
            sun_intensity: 2.0,
            sun_azimuth_deg: 45.0,
            sun_shadows: true,
            ibl_reflection: 1.0,
            ibl_diffuse: 1.0,
            fog_enabled: false,
            fog_density: 0.002,
            clouds_enabled: false,
            weather_type: "none".to_owned(),
            rain_intensity: 0.0,
            snow_intensity: 0.0,
        }
    }
}

/// Extracted PBR or Water material definition (`pbr-material`, `water-material`).
#[derive(Debug, Clone, PartialEq)]
pub struct KitMaterialIr {
    pub id: String,
    pub name: String,
    pub is_water: bool,
    pub albedo_color: String,
    pub albedo_texture_url: Option<String>,
    pub normal_texture_url: Option<String>,
    pub roughness_metallic_texture_url: Option<String>,
    pub emissive_color: String,
    pub emissive_intensity: f32,
    pub emissive_night_only: bool,
    pub roughness: f32,
    pub metallic: f32,
    pub alpha: f32,
    pub unlit: bool,
    pub backface_culling: bool,
    pub ssr_enabled: bool,
    pub receive_snow: bool,
    pub receive_water: bool,
    pub receive_ao_region: bool,
    pub water_wireframe: bool,
    pub water_foam_width: f32,
    pub water_anim_speed: f32,
}

/// Extracted 3D node intermediate representation.
#[derive(Debug, Clone, PartialEq)]
pub struct KitNode3dIr {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub piece_type: String,
    pub kind: KitNodeKindIr,
    pub visible: bool,
    pub night_only: bool,
    pub selectable: bool,
    pub cast_shadows: bool,
    pub receive_shadows: bool,
    pub opacity: f32,
    pub position: [f32; 3],
    pub rotation_deg: [f32; 3],
    pub scale: [f32; 3],
    pub material_id: Option<String>,
    pub children: Vec<String>,
    pub model_url: Option<String>,
    pub show_sub_elements: bool,
    pub animation_clips: Vec<String>,
    pub active_clip: Option<String>,
    pub primitive_shape: Option<String>,
    pub width: f32,
    pub height: f32,
    pub depth: f32,
    pub radius: f32,
    pub is_room: bool,
    pub clipping_enabled: bool,
    pub clipping_target_id: Option<String>,
    pub use_vertex_colors: bool,
    pub alpha_index: i32,
    pub reflection_thickness: f32,
    pub lod_distance: f32,
    pub options: BTreeMap<String, KitOptValue>,
}

/// Complete extracted IR for a `KitKind::Scene3D` widget.
#[derive(Debug, Clone, PartialEq)]
pub struct KitScene3dIr {
    pub should_load: bool,
    pub cover_url: Option<String>,
    pub scene_settings: KitSceneSettingsIr,
    pub sky: KitSkyIr,
    pub cameras: Vec<KitCameraIr>,
    pub materials: Vec<KitMaterialIr>,
    pub nodes: Vec<KitNode3dIr>,
}

/// Returns whether a [`KitScene3d`] is configured to load live 3D (`shouldLoad` / `default-load`, default `true`).
#[must_use]
pub fn scene3d_should_load(scene3d: &KitScene3d) -> bool {
    opt_bool(&scene3d.options, &["shouldLoad", "default-load"], true)
}

/// Extracts optional cover image URL from [`KitScene3d`] options (`cover-path` / `background-image`).
#[must_use]
pub fn scene3d_cover_url(scene3d: &KitScene3d) -> Option<String> {
    scene3d
        .options
        .get("cover-path")
        .or_else(|| scene3d.options.get("background-image"))
        .and_then(|v| normalize_kit_asset_url(v, scene3d.base_assets_url.as_deref()))
}

fn opt_bool(map: &BTreeMap<String, KitOptValue>, keys: &[&str], fallback: bool) -> bool {
    for k in keys {
        if let Some(val) = map.get(*k) {
            match val {
                KitOptValue::Bool(b) => return *b,
                KitOptValue::Int(i) => return *i != 0,
                KitOptValue::Str(s) => return s != "false" && s != "0",
                _ => {}
            }
        }
    }
    fallback
}

fn opt_f32(map: &BTreeMap<String, KitOptValue>, keys: &[&str], fallback: f32) -> f32 {
    for k in keys {
        if let Some(val) = map.get(*k) {
            match val {
                KitOptValue::Float(f) if f.is_finite() => return *f as f32,
                KitOptValue::Int(i) => return *i as f32,
                KitOptValue::Str(s) => {
                    if let Ok(p) = s.trim().parse::<f32>()
                        && p.is_finite()
                    {
                        return p;
                    }
                }
                _ => {}
            }
        }
    }
    fallback
}

fn opt_f64(map: &BTreeMap<String, KitOptValue>, keys: &[&str], fallback: f64) -> f64 {
    for k in keys {
        if let Some(val) = map.get(*k) {
            match val {
                KitOptValue::Float(f) if f.is_finite() => return *f,
                KitOptValue::Int(i) => return *i as f64,
                KitOptValue::Str(s) => {
                    if let Ok(p) = s.trim().parse::<f64>()
                        && p.is_finite()
                    {
                        return p;
                    }
                }
                _ => {}
            }
        }
    }
    fallback
}

fn opt_str<'a>(map: &'a BTreeMap<String, KitOptValue>, keys: &[&str]) -> Option<&'a str> {
    for k in keys {
        if let Some(KitOptValue::Str(s)) = map.get(*k) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
}

fn opt_vec2(map: &BTreeMap<String, KitOptValue>, keys: &[&str], fallback: [f32; 2]) -> [f32; 2] {
    for k in keys {
        if let Some(KitOptValue::Vec(v)) = map.get(*k)
            && v.len() >= 2
            && let (Some(x), Some(y)) = (val_as_f32(&v[0]), val_as_f32(&v[1]))
        {
            return [x, y];
        }
    }
    fallback
}

fn opt_vec3(map: &BTreeMap<String, KitOptValue>, keys: &[&str], fallback: [f32; 3]) -> [f32; 3] {
    for k in keys {
        if let Some(KitOptValue::Vec(v)) = map.get(*k)
            && v.len() >= 3
            && let (Some(x), Some(y), Some(z)) =
                (val_as_f32(&v[0]), val_as_f32(&v[1]), val_as_f32(&v[2]))
        {
            return [x, y, z];
        }
    }
    fallback
}

fn val_as_f32(val: &KitOptValue) -> Option<f32> {
    match val {
        KitOptValue::Float(f) if f.is_finite() => Some(*f as f32),
        KitOptValue::Int(i) => Some(*i as f32),
        KitOptValue::Str(s) => s.trim().parse::<f32>().ok().filter(|v| v.is_finite()),
        _ => None,
    }
}

fn normalize_kit_url_str(raw: &str, base_assets_url: Option<&str>) -> Option<String> {
    if raw.is_empty()
        || raw != raw.trim()
        || raw.chars().any(char::is_control)
        || raw.contains('\\')
    {
        return None;
    }
    let normalized =
        if raw.starts_with("http://") || raw.starts_with("https://") || raw.starts_with('/') {
            raw.to_owned()
        } else if let Some(rest) = raw.strip_prefix("./kits/assets/") {
            format!("/kits/assets/{rest}")
        } else if let Some(rest) = raw.strip_prefix("kits/assets/") {
            format!("/kits/assets/{rest}")
        } else if let Some(rest) = raw.strip_prefix("./") {
            let base = base_assets_url
                .unwrap_or("/kits/assets/")
                .trim_end_matches('/');
            format!("{base}/{rest}")
        } else {
            raw.to_owned()
        };
    digitaltwin_protocol::is_safe_media_stream_url(&normalized).then_some(normalized)
}

fn normalize_kit_asset_url(val: &KitOptValue, base_assets_url: Option<&str>) -> Option<String> {
    match val {
        KitOptValue::Str(s) => normalize_kit_url_str(s, base_assets_url),
        KitOptValue::File(f) => {
            if !f.relative_path.trim().is_empty() {
                normalize_kit_url_str(&f.relative_path, base_assets_url)
            } else {
                None
            }
        }
        KitOptValue::Map(m) => opt_str(m, &["relativePath", "url", "path"])
            .and_then(|s| normalize_kit_url_str(s, base_assets_url)),
        _ => None,
    }
}

fn extract_element_uid(val: &KitOptValue) -> Option<String> {
    match val {
        KitOptValue::Str(s) if !s.trim().is_empty() => Some(s.trim().to_owned()),
        KitOptValue::File(f) if !f.element_path.trim().is_empty() => f
            .element_path
            .split(['/', ','])
            .rfind(|seg| !seg.trim().is_empty())
            .map(|s| s.trim().to_owned()),
        KitOptValue::Map(m) => {
            if let Some(KitOptValue::Vec(ep)) = m.get("elementPath") {
                for item in ep.iter().rev() {
                    if let KitOptValue::Str(s) = item
                        && !s.trim().is_empty()
                    {
                        return Some(s.trim().to_owned());
                    }
                }
            }
            opt_str(m, &["uid"]).map(str::to_owned)
        }
        KitOptValue::Vec(list) => list.first().and_then(extract_element_uid),
        _ => None,
    }
}

fn arc_rotate_spherical_to_pose(
    alpha_rad: f32,
    beta_rad: f32,
    radius: f32,
    target: [f32; 3],
) -> ([f32; 3], [f32; 3]) {
    let safe_t = [
        target[0].clamp(-900_000.0, 900_000.0),
        target[1].clamp(-900_000.0, 900_000.0),
        target[2].clamp(-900_000.0, 900_000.0),
    ];
    let r = if radius.is_finite() {
        radius.clamp(0.05, 900_000.0)
    } else {
        18.0
    };
    let beta = if beta_rad.is_finite() {
        beta_rad.clamp(0.01, std::f32::consts::PI - 0.01)
    } else {
        1.0
    };
    let alpha = if alpha_rad.is_finite() {
        alpha_rad
    } else {
        0.78
    };
    let px = (safe_t[0] + r * beta.sin() * alpha.cos()).clamp(-950_000.0, 950_000.0);
    let py = (safe_t[1] + r * beta.cos()).clamp(-950_000.0, 950_000.0);
    let pz = (safe_t[2] + r * beta.sin() * alpha.sin()).clamp(-950_000.0, 950_000.0);
    if (px - safe_t[0]).abs() < 1e-4
        && (py - safe_t[1]).abs() < 1e-4
        && (pz - safe_t[2]).abs() < 1e-4
    {
        return (
            [safe_t[0] + 11.0, safe_t[1] + 8.5, safe_t[2] + 13.0],
            safe_t,
        );
    }
    ([px, py, pz], safe_t)
}

fn target_from_position_and_rotation(position: [f32; 3], rotation_deg: [f32; 3]) -> [f32; 3] {
    let pitch_rad = if rotation_deg[0].is_finite() {
        rotation_deg[0].clamp(-89.0, 89.0).to_radians()
    } else {
        0.0
    };
    let yaw_rad = if rotation_deg[1].is_finite() {
        rotation_deg[1].to_radians()
    } else {
        0.0
    };
    let cos_p = pitch_rad.cos();
    let fx = cos_p * yaw_rad.sin();
    let fy = -pitch_rad.sin();
    let fz = cos_p * yaw_rad.cos();
    let len = (fx * fx + fy * fy + fz * fz).sqrt();
    if !len.is_finite() || len < 1e-5 {
        return [position[0], position[1], position[2] - 10.0];
    }
    [
        (position[0] + (fx / len) * 10.0).clamp(-950_000.0, 950_000.0),
        (position[1] + (fy / len) * 10.0).clamp(-950_000.0, 950_000.0),
        (position[2] + (fz / len) * 10.0).clamp(-950_000.0, 950_000.0),
    ]
}

fn normalize_kit_fov_deg(raw: f32, fallback: f32) -> f32 {
    if !raw.is_finite() || raw <= 0.0 {
        return fallback;
    }
    let deg = if raw <= 3.2 { raw.to_degrees() } else { raw };
    deg.clamp(1.0, 179.0)
}

fn parse_camera_mode_ortho(opts: &BTreeMap<String, KitOptValue>) -> bool {
    if let Some(KitOptValue::Bool(b)) = opts.get("ortho") {
        return *b;
    }
    if let Some(mode) = opt_str(opts, &["camera-mode"]) {
        let lower = mode.to_ascii_lowercase();
        if mode == "正交" || lower == "ortho" || lower == "orthographic" {
            return true;
        }
        if mode == "透视" || lower == "perspective" || lower == "persp" {
            return false;
        }
    }
    false
}

fn opt_num_vec(map: &BTreeMap<String, KitOptValue>, key: &str) -> Option<Vec<f32>> {
    let KitOptValue::Vec(items) = map.get(key)? else {
        return None;
    };
    let nums: Vec<f32> = items.iter().map(|v| val_as_f32(v).unwrap_or(0.0)).collect();
    Some(nums)
}

struct ParsedPresetVector {
    position: [f32; 3],
    target: [f32; 3],
    fov: Option<f32>,
    rotation_deg: Option<[f32; 3]>,
}

fn parse_preset_vector(
    val: Option<&KitOptValue>,
    fallback_target: [f32; 3],
    base_fov: f32,
) -> Option<ParsedPresetVector> {
    let KitOptValue::Vec(items) = val? else {
        return None;
    };
    if items.len() < 3 {
        return None;
    }
    let nums: Vec<f32> = items.iter().map(|v| val_as_f32(v).unwrap_or(0.0)).collect();
    if nums.len() >= 7 {
        let position = [nums[0], nums[1], nums[2]];
        let rotation_deg = [nums[3], nums[4], nums[5]];
        let target = target_from_position_and_rotation(position, rotation_deg);
        let fov = Some(normalize_kit_fov_deg(nums[6], base_fov));
        return Some(ParsedPresetVector {
            position,
            target,
            fov,
            rotation_deg: Some(rotation_deg),
        });
    }
    if nums.len() >= 6 {
        let (position, target) =
            arc_rotate_spherical_to_pose(nums[0], nums[1], nums[2], [nums[3], nums[4], nums[5]]);
        return Some(ParsedPresetVector {
            position,
            target,
            fov: None,
            rotation_deg: None,
        });
    }
    if nums.len() == 4 {
        let a = if nums[1] != 0.0 { nums[1] } else { 0.78 };
        let b = if nums[2] != 0.0 { nums[2] } else { 0.95 };
        let r = if nums[0] != 0.0 { nums[0] } else { 18.0 };
        let (position, target) = arc_rotate_spherical_to_pose(a, b, r, fallback_target);
        return Some(ParsedPresetVector {
            position,
            target,
            fov: None,
            rotation_deg: None,
        });
    }
    None
}

fn parse_preset_perspectives(
    raw: Option<&KitOptValue>,
    fallback_target: [f32; 3],
    base_fov: f32,
) -> Vec<KitCameraPresetIr> {
    let mut out = Vec::new();
    let Some(val) = raw else {
        return out;
    };
    match val {
        KitOptValue::Vec(items) => {
            for (idx, item) in items.iter().enumerate() {
                if let KitOptValue::Map(map) = item {
                    let pv = map.get("preset-perspective").or_else(|| map.get("vector"));
                    if let Some(parsed) = parse_preset_vector(pv, fallback_target, base_fov) {
                        out.push(KitCameraPresetIr {
                            id: opt_str(map, &["id"])
                                .map_or_else(|| format!("preset-{}", idx + 1), str::to_owned),
                            name: opt_str(map, &["preset-perspective-name", "name"])
                                .map_or_else(|| format!("视角 {}", idx + 1), str::to_owned),
                            position: parsed.position,
                            target: parsed.target,
                            duration_sec: opt_f32(map, &["duration", "durationSec"], 1.2).max(0.0),
                            fov: parsed.fov,
                            rotation_deg: parsed.rotation_deg,
                        });
                    }
                } else if let Some(parsed) =
                    parse_preset_vector(Some(item), fallback_target, base_fov)
                {
                    out.push(KitCameraPresetIr {
                        id: format!("preset-{}", idx + 1),
                        name: format!("视角 {}", idx + 1),
                        position: parsed.position,
                        target: parsed.target,
                        duration_sec: 1.2,
                        fov: parsed.fov,
                        rotation_deg: parsed.rotation_deg,
                    });
                }
            }
        }
        KitOptValue::Map(rec) => {
            let keys: Vec<String> = if let Some(KitOptValue::Vec(indexes)) = rec.get("indexes") {
                indexes
                    .iter()
                    .filter_map(|v| match v {
                        KitOptValue::Str(s) if !s.trim().is_empty() => Some(s.trim().to_owned()),
                        _ => None,
                    })
                    .collect()
            } else {
                rec.keys()
                    .filter(|k| k.as_str() != "indexes")
                    .cloned()
                    .collect()
            };
            for (idx, key) in keys.into_iter().enumerate() {
                let Some(KitOptValue::Map(item)) = rec.get(&key) else {
                    continue;
                };
                let pv = item
                    .get("preset-perspective")
                    .or_else(|| item.get("vector"));
                if let Some(parsed) = parse_preset_vector(pv, fallback_target, base_fov) {
                    out.push(KitCameraPresetIr {
                        id: key,
                        name: opt_str(item, &["preset-perspective-name", "name"])
                            .map_or_else(|| format!("视角 {}", idx + 1), str::to_owned),
                        position: parsed.position,
                        target: parsed.target,
                        duration_sec: opt_f32(item, &["duration", "durationSec"], 1.2).max(0.0),
                        fov: parsed.fov,
                        rotation_deg: parsed.rotation_deg,
                    });
                }
            }
        }
        _ => {}
    }
    out
}

fn piece_type_to_node_kind(piece_type: &str) -> KitNodeKindIr {
    match piece_type {
        "gltf" | "model-piece-v2" => KitNodeKindIr::GltfModel,
        "mesh" | "box" | "ground" => KitNodeKindIr::Primitive,
        "thin-instance" => KitNodeKindIr::InstancedMesh,
        "parametric-line" | "parametricLine" => KitNodeKindIr::ParametricLine,
        "gis-imagery" | "gisImagery" | "map" | "bottomImaLayer" => KitNodeKindIr::GisImagery,
        "gis-terrain" | "gisTerrain" => KitNodeKindIr::GisTerrain,
        "tiles3d" | "3d-tiles" => KitNodeKindIr::Tiles3d,
        "gis-vector" | "gisVector" => KitNodeKindIr::GisVector,
        "water" => KitNodeKindIr::Water,
        "shallow-water" | "shallowWater" => KitNodeKindIr::ShallowWater,
        "terrain" => KitNodeKindIr::Terrain,
        "tree-manager" => KitNodeKindIr::VegetationBrush,
        "material-brush" | "materialBrush" => KitNodeKindIr::MaterialBrush,
        "marker" | "data-marker-v2" | "marker-manager" | "marker-manager-v2" => {
            KitNodeKindIr::Marker
        }
        "flyline" | "flyline-manager" => KitNodeKindIr::Flyline,
        "fence" => KitNodeKindIr::Fence,
        "pipeline" => KitNodeKindIr::Pipeline,
        "streamer" => KitNodeKindIr::Streamer,
        "polygon" => KitNodeKindIr::Polygon,
        "heatmap" => KitNodeKindIr::Heatmap,
        "video-fusion" | "videoFusion" => KitNodeKindIr::VideoFusion,
        "military-plot" | "militaryPlot" => KitNodeKindIr::MilitaryPlot,
        "path-animation" | "pathAnimation" => KitNodeKindIr::PathAnimation,
        "layer-animation" | "layerAnimation" => KitNodeKindIr::LayerAnimation,
        "explode-animation" | "explodeAnimation" => KitNodeKindIr::ExplodeAnimation,
        "carousel-animation" | "carouselAnimation" => KitNodeKindIr::CarouselAnimation,
        "particle-system" => KitNodeKindIr::ParticleSystem,
        "volumetric-spot-light" => KitNodeKindIr::SpotLight,
        "point-light" | "pointLight" => KitNodeKindIr::PointLight,
        "volumetric-cloud" => KitNodeKindIr::VolumetricCloud,
        "panorama" | "photo-dome" | "skybox" => KitNodeKindIr::Panorama,
        _ => KitNodeKindIr::TransformGroup,
    }
}

/// Extracts a pure-Rust zero-JSON [`KitScene3dIr`] from a decoded [`KitScene3d`].
#[must_use]
pub fn extract_scene3d_ir(scene3d: &KitScene3d) -> KitScene3dIr {
    let base_url = scene3d.base_assets_url.as_deref();
    let mut scene_settings = KitSceneSettingsIr::default();
    let mut sky = KitSkyIr::default();
    let mut cameras: Vec<KitCameraIr> = Vec::new();
    let mut materials: Vec<KitMaterialIr> = Vec::new();
    let mut seen_materials: FxHashSet<String> = FxHashSet::default();
    let mut nodes: Vec<KitNode3dIr> = Vec::new();
    let mut auto_idx: usize = 0;

    let mut next_uid = |piece: &KitPiece3d, prefix: &str| -> String {
        if let Some(uid) = piece.uid.as_deref().filter(|s| !s.trim().is_empty()) {
            uid.trim().to_owned()
        } else {
            auto_idx += 1;
            format!("{prefix}-{auto_idx}")
        }
    };

    #[allow(clippy::too_many_arguments)]
    fn visit_piece(
        piece: &KitPiece3d,
        parent_id: Option<&str>,
        base_url: Option<&str>,
        next_uid: &mut dyn FnMut(&KitPiece3d, &str) -> String,
        scene_settings: &mut KitSceneSettingsIr,
        sky: &mut KitSkyIr,
        cameras: &mut Vec<KitCameraIr>,
        materials: &mut Vec<KitMaterialIr>,
        seen_materials: &mut FxHashSet<String>,
        nodes: &mut Vec<KitNode3dIr>,
    ) -> Option<String> {
        let ptype = piece.piece_type.trim();
        let uid = next_uid(piece, ptype);
        let name = piece
            .name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&uid)
            .to_owned();
        let opts = &piece.options;

        match ptype {
            "scene" => {
                scene_settings.origin_lon = opt_f64(opts, &["origin-lon"], 120.0);
                scene_settings.origin_lat = opt_f64(opts, &["origin-lat"], 30.28);
                scene_settings.origin_alt = opt_f64(opts, &["origin-alt"], 0.0);
                if let Some(m) = opt_str(opts, &["day-night-switching-mode"]) {
                    scene_settings.day_night_mode = m.to_owned();
                }
                scene_settings.day_hour = opt_f32(opts, &["daytime"], 12.0);
                scene_settings.cycle_minutes = opt_f32(opts, &["time-scale"], 10.0);
                scene_settings.timezone = opt_f32(opts, &["time-zone"], 8.0) as i32;
                scene_settings.main_camera_ref =
                    opts.get("active-camera").and_then(extract_element_uid);
                if let Some(l3d) = opt_str(opts, &["fast3d-mode"]) {
                    scene_settings.light3d_mode = l3d.to_owned();
                }
                scene_settings.min_gpu_score = opt_f32(opts, &["gpu-scores"], 50.0) as u32;
                scene_settings.show_compass = opt_bool(opts, &["show-compass"], false);
                scene_settings.compass_offset = opt_vec2(opts, &["compass-offset"], [20.0, 20.0]);
                scene_settings.compass_size = opt_vec2(opts, &["compass-size"], [48.0, 48.0]);
                scene_settings.axis_helper = opt_bool(opts, &["axis-helper"], true);
                scene_settings.show_grid = opt_bool(opts, &["show-grid"], true);
                if let Some(bg) = opt_str(opts, &["background-color", "background"]) {
                    scene_settings.background = Some(bg.to_owned());
                }
                scene_settings.ssr_enabled = opt_bool(opts, &["SSR", "ssr"], false);
                scene_settings.bloom_enabled = opt_bool(opts, &["bloom"], false);
                scene_settings.bloom_weight = opt_f32(opts, &["bloom-weight"], 0.25);
                scene_settings.ao_enabled = opt_bool(opts, &["ao"], false);
                scene_settings.exposure_value = opt_f32(opts, &["exposure"], 1.0);
                for child in &piece.pieces {
                    let _ = visit_piece(
                        child,
                        None,
                        base_url,
                        next_uid,
                        scene_settings,
                        sky,
                        cameras,
                        materials,
                        seen_materials,
                        nodes,
                    );
                }
                return None;
            }
            "sky" => {
                sky.is_static = opt_str(opts, &["sky-type"]) == Some("static");
                sky.hdri_url = opts
                    .get("sky-texture")
                    .or_else(|| opts.get("hdri"))
                    .and_then(|v| normalize_kit_asset_url(v, base_url));
                if let Some(col) = opt_str(opts, &["sky-color"]) {
                    sky.sky_color = Some(col.to_owned());
                }
                sky.sun_intensity = opt_f32(opts, &["sun-intensity", "sunIntensity"], 2.0);
                sky.sun_azimuth_deg = opt_f32(opts, &["sun-azimuth", "sunAzimuth"], 45.0);
                sky.sun_shadows = opt_bool(opts, &["sun-shadows", "shadow"], true);
                sky.ibl_reflection =
                    opt_f32(opts, &["ibl-reflection", "reflection-intensity"], 1.0);
                sky.ibl_diffuse = opt_f32(opts, &["ibl-diffuse", "diffuse-intensity"], 1.0);
                sky.fog_enabled = opt_bool(opts, &["fog", "fog-enable"], false);
                sky.fog_density = opt_f32(opts, &["fog-density"], 0.002);
                sky.clouds_enabled = opt_bool(opts, &["cloud", "volumetric-cloud"], false);
                if let Some(wt) = opt_str(opts, &["weather-type"]) {
                    sky.weather_type = wt.to_owned();
                }
                sky.rain_intensity = opt_f32(opts, &["rain-intensity"], 0.0);
                sky.snow_intensity = opt_f32(opts, &["snow-intensity"], 0.0);
                for child in &piece.pieces {
                    let _ = visit_piece(
                        child,
                        None,
                        base_url,
                        next_uid,
                        scene_settings,
                        sky,
                        cameras,
                        materials,
                        seen_materials,
                        nodes,
                    );
                }
                return None;
            }
            "arc-rotate-camera"
            | "walk-camera"
            | "follow-camera"
            | "fps-camera"
            | "third-person-camera"
            | "cesium-camera" => {
                let preset_avatar = opts
                    .get("preset-avatar")
                    .or_else(|| opts.get("presetAvatar"))
                    .and_then(|v| normalize_kit_asset_url(v, base_url));
                let kind = match ptype {
                    "walk-camera" => {
                        if preset_avatar.is_some() {
                            KitCameraKindIr::ThirdPerson
                        } else {
                            KitCameraKindIr::Walk
                        }
                    }
                    "follow-camera" => KitCameraKindIr::Follow,
                    "fps-camera" => KitCameraKindIr::Fps,
                    "third-person-camera" => KitCameraKindIr::ThirdPerson,
                    "cesium-camera" => KitCameraKindIr::Cesium,
                    _ => KitCameraKindIr::ArcRotate,
                };
                let raw_pv = opt_num_vec(opts, "perspective-vector");
                let explicit_target =
                    if opts.contains_key("camera-target") || opts.contains_key("target") {
                        Some(opt_vec3(
                            opts,
                            &["camera-target", "target"],
                            [0.0, 0.7, 0.0],
                        ))
                    } else {
                        None
                    };
                let rotation_deg = if opts.contains_key("rotation") {
                    Some(opt_vec3(opts, &["rotation"], [0.0, 0.0, 0.0]))
                } else {
                    None
                };

                let (position, target) = if kind == KitCameraKindIr::ArcRotate {
                    if opts.contains_key("camera-radius")
                        || (opts.contains_key("camera-alpha") && opts.contains_key("camera-beta"))
                    {
                        let alpha_deg = opt_f32(opts, &["camera-alpha"], 45.0);
                        let beta_deg = opt_f32(opts, &["camera-beta"], 55.0);
                        let radius = opt_f32(opts, &["camera-radius"], 18.0);
                        arc_rotate_spherical_to_pose(
                            alpha_deg.to_radians(),
                            beta_deg.to_radians(),
                            radius,
                            explicit_target.unwrap_or([0.0, 0.7, 0.0]),
                        )
                    } else if let Some(pv) = raw_pv.as_ref().filter(|v| v.len() >= 6) {
                        arc_rotate_spherical_to_pose(pv[0], pv[1], pv[2], [pv[3], pv[4], pv[5]])
                    } else if let Some(pv) = raw_pv.as_ref().filter(|v| v.len() == 4) {
                        let a = if pv[1] != 0.0 { pv[1] } else { 0.78 };
                        let b = if pv[2] != 0.0 { pv[2] } else { 0.95 };
                        let r = if pv[0] != 0.0 { pv[0] } else { 18.0 };
                        arc_rotate_spherical_to_pose(
                            a,
                            b,
                            r,
                            explicit_target.unwrap_or([0.0, 0.7, 0.0]),
                        )
                    } else if opts.contains_key("alpha")
                        || opts.contains_key("beta")
                        || opts.contains_key("radius")
                    {
                        let alpha = opt_f32(opts, &["alpha"], 0.78);
                        let beta = opt_f32(opts, &["beta"], 1.0);
                        let radius = opt_f32(opts, &["radius"], 24.0);
                        arc_rotate_spherical_to_pose(
                            alpha,
                            beta,
                            radius,
                            explicit_target.unwrap_or([0.0, 0.0, 0.0]),
                        )
                    } else if opts.contains_key("position")
                        || raw_pv.as_ref().is_some_and(|v| v.len() >= 3)
                    {
                        let pos =
                            opt_vec3(opts, &["position", "perspective-vector"], [11.0, 8.5, 13.0]);
                        let tgt = explicit_target.unwrap_or_else(|| {
                            rotation_deg.map_or([0.0, 0.7, 0.0], |r| {
                                target_from_position_and_rotation(pos, r)
                            })
                        });
                        (pos, tgt)
                    } else {
                        arc_rotate_spherical_to_pose(
                            0.78,
                            1.0,
                            24.0,
                            explicit_target.unwrap_or([0.0, 0.0, 0.0]),
                        )
                    }
                } else {
                    let pos = opt_vec3(opts, &["position", "perspective-vector"], [0.0, 2.0, 10.0]);
                    let tgt = explicit_target.unwrap_or_else(|| {
                        rotation_deg.map_or([pos[0], pos[1], pos[2] - 10.0], |r| {
                            target_from_position_and_rotation(pos, r)
                        })
                    });
                    (pos, tgt)
                };

                let fov = normalize_kit_fov_deg(opt_f32(opts, &["fov"], 45.0), 45.0);
                let (near, far) = if let Some(zd) = opt_num_vec(opts, "z-distance")
                    && zd.len() >= 2
                {
                    let n = zd[0].max(0.01);
                    let f = zd[1].max(n + 1.0);
                    (n, f)
                } else {
                    let n = opt_f32(opts, &["minZ", "near"], 0.1).max(0.01);
                    let f = opt_f32(opts, &["maxZ", "far"], 10_000.0).max(n + 1.0);
                    (n, f)
                };
                let ortho = parse_camera_mode_ortho(opts);
                let ortho_width = if opts.contains_key("ortho-width") {
                    Some(opt_f32(opts, &["ortho-width"], 40.0).max(0.01))
                } else {
                    None
                };

                let (min_radius, max_radius) = if let Some(pr) =
                    opt_num_vec(opts, "perspective-radius")
                    && pr.len() >= 2
                {
                    let min_r = pr[0].max(0.05);
                    (min_r, pr[1].max(min_r))
                } else {
                    let min_r = opt_f32(opts, &["lower-radius-limit"], 1.0).max(0.05);
                    (
                        min_r,
                        opt_f32(opts, &["upper-radius-limit"], 5_000.0).max(min_r),
                    )
                };
                let (min_beta_deg, max_beta_deg) = if let Some(pb) =
                    opt_num_vec(opts, "perspective-beta")
                    && pb.len() >= 2
                {
                    let min_b = pb[0].clamp(0.5, 179.5);
                    (min_b, pb[1].clamp(min_b, 179.5))
                } else {
                    let min_b = opt_f32(opts, &["lower-beta-limit"], 0.05).to_degrees();
                    let max_b = opt_f32(opts, &["upper-beta-limit"], 1.55).to_degrees();
                    (min_b, max_b.max(min_b))
                };
                let (min_alpha_deg, max_alpha_deg) = if let Some(pa) =
                    opt_num_vec(opts, "perspective-alpha")
                    && pa.len() >= 2
                {
                    (pa[0], pa[1].max(pa[0]))
                } else {
                    (-360.0, 360.0)
                };

                let auto_rotate_enabled = opt_bool(
                    opts,
                    &["perspective-alpha-rotation", "autoRotate", "auto-rotate"],
                    false,
                );
                let auto_rotate_speed = opt_f32(
                    opts,
                    &["perspective-alpha-rotation-speed", "auto-rotate-speed"],
                    0.2,
                );
                let presets =
                    parse_preset_perspectives(opts.get("preset-perspectives"), target, fov);
                let initial_preset_id = opt_str(opts, &["perspective-init"]).map(|raw| {
                    if raw.chars().all(|c| c.is_ascii_digit())
                        && let Ok(idx) = raw.parse::<usize>()
                        && let Some(preset) = presets.get(idx)
                    {
                        return preset.id.clone();
                    }
                    presets
                        .iter()
                        .find(|p| p.id == raw || p.name == raw)
                        .map_or_else(|| raw.to_owned(), |p| p.id.clone())
                });
                let walk_path = opts
                    .get("walk-path")
                    .or_else(|| opts.get("walkPath"))
                    .or_else(|| opts.get("waypoints"))
                    .and_then(|v| match v {
                        KitOptValue::Vec(items) => {
                            let pts: Vec<[f32; 3]> = items
                                .iter()
                                .filter_map(|pt| match pt {
                                    KitOptValue::Vec(coords) if coords.len() >= 3 => Some([
                                        val_as_f32(&coords[0]).unwrap_or(0.0),
                                        val_as_f32(&coords[1]).unwrap_or(0.0),
                                        val_as_f32(&coords[2]).unwrap_or(0.0),
                                    ]),
                                    _ => None,
                                })
                                .collect();
                            Some(pts)
                        }
                        _ => None,
                    })
                    .unwrap_or_default();

                cameras.push(KitCameraIr {
                    id: uid,
                    name,
                    kind,
                    position,
                    target,
                    ortho,
                    ortho_width,
                    fov,
                    near,
                    far,
                    min_radius,
                    max_radius,
                    min_beta_deg,
                    max_beta_deg,
                    min_alpha_deg,
                    max_alpha_deg,
                    auto_rotate_enabled,
                    auto_rotate_speed,
                    speed: opt_f32(opts, &["speed"], 5.0),
                    presets,
                    initial_preset_id,
                    walk_path,
                    preset_avatar,
                    collision_enabled: opt_bool(opts, &["collision"], false),
                    collision_gravity: opt_bool(opts, &["gravity"], true),
                    collision_jump: opt_bool(opts, &["enable-jumping"], true),
                });
                for child in &piece.pieces {
                    let _ = visit_piece(
                        child,
                        None,
                        base_url,
                        next_uid,
                        scene_settings,
                        sky,
                        cameras,
                        materials,
                        seen_materials,
                        nodes,
                    );
                }
                return None;
            }
            "material-group" => {
                for child in &piece.pieces {
                    let _ = visit_piece(
                        child,
                        None,
                        base_url,
                        next_uid,
                        scene_settings,
                        sky,
                        cameras,
                        materials,
                        seen_materials,
                        nodes,
                    );
                }
                return None;
            }
            "pbr-material" | "water-material" => {
                if seen_materials.insert(uid.clone()) {
                    materials.push(KitMaterialIr {
                        id: uid,
                        name,
                        is_water: ptype == "water-material",
                        albedo_color: opt_str(opts, &["albedo-color"])
                            .unwrap_or("#ffffff")
                            .to_owned(),
                        albedo_texture_url: opts
                            .get("albedo-texture")
                            .and_then(|v| normalize_kit_asset_url(v, base_url)),
                        normal_texture_url: opts
                            .get("bump-texture")
                            .and_then(|v| normalize_kit_asset_url(v, base_url)),
                        roughness_metallic_texture_url: opts
                            .get("metallic-texture")
                            .and_then(|v| normalize_kit_asset_url(v, base_url)),
                        emissive_color: opt_str(opts, &["emissive-color"])
                            .unwrap_or("#000000")
                            .to_owned(),
                        emissive_intensity: opt_f32(opts, &["emissive-intensity"], 0.0),
                        emissive_night_only: opt_bool(opts, &["emissive-at-night"], false),
                        roughness: opt_f32(opts, &["roughness"], 0.5),
                        metallic: opt_f32(opts, &["metallic"], 0.0),
                        alpha: opt_f32(opts, &["material-alpha", "material-alpha-for-water"], 1.0),
                        unlit: opt_bool(opts, &["unlit"], false),
                        backface_culling: opt_bool(opts, &["backFaceCulling"], true),
                        ssr_enabled: opt_bool(opts, &["ssr-enabled"], false),
                        receive_snow: opt_bool(opts, &["plugin-snow-cover"], true),
                        receive_water: opt_bool(opts, &["plugin-ponding"], true),
                        receive_ao_region: opt_bool(opts, &["receive-ao-area"], true),
                        water_wireframe: opt_bool(opts, &["wireframe"], false),
                        water_foam_width: opt_f32(opts, &["foam-width"], 0.6),
                        water_anim_speed: opt_f32(opts, &["bump-texture-animation-speed"], 1.0),
                    });
                }
                return None;
            }
            "material-ref" => {
                return None;
            }
            _ => {}
        }

        let kind = piece_type_to_node_kind(ptype);
        let model_url =
            if kind == KitNodeKindIr::GltfModel || ptype == "gltf" || ptype == "model-piece-v2" {
                opts.get("model")
                    .or_else(|| opts.get("model-url"))
                    .or_else(|| opts.get("mark-gltf-template"))
                    .or_else(|| opts.get("url"))
                    .or_else(|| opts.get("path"))
                    .or_else(|| opts.get("src"))
                    .and_then(|v| normalize_kit_asset_url(v, base_url))
            } else {
                None
            };

        let mat_ref_id = piece
            .pieces
            .iter()
            .find(|c| c.piece_type == "material-ref")
            .and_then(|c| {
                opt_str(&c.options, &["target-uid", "targetUid", "material"])
                    .map(str::to_owned)
                    .or_else(|| c.options.get("target-uid").and_then(extract_element_uid))
            })
            .or_else(|| opt_str(opts, &["materialId"]).map(str::to_owned));

        let (primitive_shape, width, height, depth, clipping_enabled, clipping_target_id) =
            if kind == KitNodeKindIr::Primitive {
                if ptype == "ground" {
                    let [gw, gd] = opt_vec2(opts, &["ground-size"], [1000.0, 1000.0]);
                    let target = opts.get("affect-targets").and_then(extract_element_uid);
                    (
                        Some("plane".to_owned()),
                        gw,
                        1.0,
                        gd,
                        opt_bool(opts, &["clip"], false),
                        target,
                    )
                } else {
                    let shape = if ptype == "box" {
                        "box"
                    } else {
                        opt_str(opts, &["shape"]).unwrap_or("box")
                    };
                    let [bw, bh, bd] = opt_vec3(opts, &["box-size"], [1.0, 1.0, 1.0]);
                    (Some(shape.to_owned()), bw, bh, bd, false, None)
                }
            } else {
                (None, 1.0, 1.0, 1.0, false, None)
            };

        let raw_op = opt_f32(opts, &["opacity"], 100.0);
        let opacity = if (ptype == "mesh" || ptype == "box" || ptype == "ground")
            && opts.contains_key("opacity")
        {
            if raw_op > 1.0 {
                (raw_op / 100.0).clamp(0.0, 1.0)
            } else {
                raw_op.clamp(0.0, 1.0)
            }
        } else {
            1.0
        };

        if ptype == "animation"
            && let Some(pid) = parent_id
            && let Some(gltf_parent) = nodes
                .iter_mut()
                .rev()
                .find(|n| n.id == pid || n.kind == KitNodeKindIr::GltfModel)
        {
            if !gltf_parent.animation_clips.contains(&name) {
                gltf_parent.animation_clips.push(name.clone());
            }
            if opt_bool(opts, &["play-animation"], true) && gltf_parent.active_clip.is_none() {
                gltf_parent.active_clip = Some(name.clone());
            }
        }

        let active_children: Vec<&KitPiece3d> = piece
            .pieces
            .iter()
            .filter(|c| c.piece_type != "material-ref")
            .collect();

        let node_idx = nodes.len();
        nodes.push(KitNode3dIr {
            id: uid.clone(),
            name,
            parent_id: parent_id.map(str::to_owned),
            piece_type: ptype.to_owned(),
            kind,
            visible: opt_bool(opts, &["visible"], true) && opt_bool(opts, &["enable"], true),
            night_only: opt_bool(opts, &["show-at-night", "nightOnly"], false),
            selectable: opt_bool(opts, &["pickable", "is-pickable"], true),
            cast_shadows: opt_bool(
                opts,
                &["castShadows"],
                ptype != "ground"
                    && kind != KitNodeKindIr::VolumetricCloud
                    && kind != KitNodeKindIr::Panorama,
            ),
            receive_shadows: opt_bool(opts, &["receiveShadows"], true),
            opacity,
            position: opt_vec3(opts, &["position"], [0.0, 0.0, 0.0]),
            rotation_deg: opt_vec3(opts, &["rotation"], [0.0, 0.0, 0.0]),
            scale: opt_vec3(opts, &["scaling", "scale"], [1.0, 1.0, 1.0]),
            material_id: mat_ref_id,
            children: Vec::new(),
            model_url,
            show_sub_elements: opt_bool(opts, &["show-children"], true),
            animation_clips: Vec::new(),
            active_clip: None,
            primitive_shape,
            width,
            height,
            depth,
            radius: opt_f32(opts, &["radius"], 0.5),
            is_room: opt_bool(opts, &["room"], false),
            clipping_enabled,
            clipping_target_id,
            use_vertex_colors: opt_bool(opts, &["use-vertex-color"], false),
            alpha_index: opt_f32(opts, &["alphaIndex"], 0.0) as i32,
            reflection_thickness: opt_f32(opts, &["SSR-depth"], 10.0),
            lod_distance: opt_f32(opts, &["lod-radius", "lodDistance"], 0.0),
            options: opts.clone(),
        });

        let mut child_ids = Vec::new();
        for child in active_children {
            if let Some(child_uid) = visit_piece(
                child,
                Some(&uid),
                base_url,
                next_uid,
                scene_settings,
                sky,
                cameras,
                materials,
                seen_materials,
                nodes,
            ) {
                child_ids.push(child_uid);
            }
        }
        nodes[node_idx].children = child_ids;
        Some(uid)
    }

    for piece in &scene3d.pieces {
        let _ = visit_piece(
            piece,
            None,
            base_url,
            &mut next_uid,
            &mut scene_settings,
            &mut sky,
            &mut cameras,
            &mut materials,
            &mut seen_materials,
            &mut nodes,
        );
    }

    KitScene3dIr {
        should_load: scene3d_should_load(scene3d),
        cover_url: scene3d_cover_url(scene3d),
        scene_settings,
        sky,
        cameras,
        materials,
        nodes,
    }
}

#[cfg(test)]
mod tests {
    use super::{
        KitCameraKindIr, KitNodeKindIr, SUPPORTED_SCENE3D_PIECE_TYPES, extract_scene3d_ir,
        scene3d_should_load,
    };
    use crate::model::{KitOptFile, KitOptValue, KitPiece3d, KitScene3d};
    use std::collections::BTreeMap;

    #[test]
    fn extracts_all_36_piece_types_and_preserves_hierarchy_and_clipping() {
        let pieces: Vec<KitPiece3d> = SUPPORTED_SCENE3D_PIECE_TYPES
            .iter()
            .enumerate()
            .map(|(i, ptype)| {
                let mut options = BTreeMap::new();
                if *ptype == "gltf" {
                    options.insert(
                        "model".to_owned(),
                        KitOptValue::File(KitOptFile {
                            opt_type: "file".to_owned(),
                            relative_path: "./kits/assets/building.obj3".to_owned(),
                            element_path: String::new(),
                            relative_dir: String::new(),
                        }),
                    );
                } else if *ptype == "ground" {
                    options.insert("clip".to_owned(), KitOptValue::Bool(true));
                    options.insert(
                        "affect-targets".to_owned(),
                        KitOptValue::Str("gltf-node".to_owned()),
                    );
                } else if *ptype == "arc-rotate-camera" {
                    options.insert("alpha".to_owned(), KitOptValue::Float(1.0));
                    options.insert("beta".to_owned(), KitOptValue::Float(1.0));
                    options.insert("radius".to_owned(), KitOptValue::Float(30.0));
                }
                KitPiece3d {
                    uid: Some(format!("p-{i}")),
                    name: Some((*ptype).to_owned()),
                    piece_type: (*ptype).to_owned(),
                    options,
                    states_options: BTreeMap::new(),
                    pieces: Vec::new(),
                }
            })
            .collect();

        let scene = KitScene3d {
            widget_type: "widget.3d.city-builder".to_owned(),
            base_assets_url: Some("/kits/assets/".to_owned()),
            options: BTreeMap::from([("shouldLoad".to_owned(), KitOptValue::Bool(true))]),
            pieces,
        };

        assert!(scene3d_should_load(&scene));
        let ir = extract_scene3d_ir(&scene);
        assert!(ir.should_load);
        assert_eq!(ir.cameras.len(), 2);
        assert_eq!(ir.cameras[0].kind, KitCameraKindIr::ArcRotate);
        assert_eq!(ir.cameras[1].kind, KitCameraKindIr::Walk);
        assert_eq!(ir.materials.len(), 2);

        let gltf_node = ir
            .nodes
            .iter()
            .find(|n| n.kind == KitNodeKindIr::GltfModel)
            .expect("gltf node");
        assert_eq!(
            gltf_node.model_url.as_deref(),
            Some("/kits/assets/building.obj3")
        );
        let ground_node = ir
            .nodes
            .iter()
            .find(|n| n.piece_type == "ground")
            .expect("ground node");
        assert!(ground_node.clipping_enabled);
        assert_eq!(ground_node.clipping_target_id.as_deref(), Some("gltf-node"));
    }

    #[test]
    fn extracts_real_city_builder_camera_keys_and_consistent_child_uids() {
        // Case 1: camera-alpha/beta/radius/target + z-distance + perspective-radius/beta/alpha-rotation + preset-perspectives + ortho
        let cam1_opts = BTreeMap::from([
            ("camera-alpha".to_owned(), KitOptValue::Float(180.0)),
            ("camera-beta".to_owned(), KitOptValue::Float(90.0)),
            ("camera-radius".to_owned(), KitOptValue::Float(100.0)),
            (
                "camera-target".to_owned(),
                KitOptValue::Vec(vec![
                    KitOptValue::Float(10.0),
                    KitOptValue::Float(2.0),
                    KitOptValue::Float(-5.0),
                ]),
            ),
            (
                "z-distance".to_owned(),
                KitOptValue::Vec(vec![KitOptValue::Float(15.0), KitOptValue::Float(3000.0)]),
            ),
            (
                "perspective-radius".to_owned(),
                KitOptValue::Vec(vec![KitOptValue::Float(80.0), KitOptValue::Float(250.0)]),
            ),
            (
                "perspective-beta".to_owned(),
                KitOptValue::Vec(vec![KitOptValue::Float(10.0), KitOptValue::Float(75.0)]),
            ),
            (
                "perspective-alpha-rotation".to_owned(),
                KitOptValue::Bool(true),
            ),
            (
                "perspective-alpha-rotation-speed".to_owned(),
                KitOptValue::Float(0.45),
            ),
            (
                "camera-mode".to_owned(),
                KitOptValue::Str("正交".to_owned()),
            ),
            ("ortho-width".to_owned(), KitOptValue::Float(120.0)),
            ("fov".to_owned(), KitOptValue::Float(0.8)),
            (
                "preset-perspectives".to_owned(),
                KitOptValue::Map(BTreeMap::from([
                    (
                        "indexes".to_owned(),
                        KitOptValue::Vec(vec![KitOptValue::Str("idx-1".to_owned())]),
                    ),
                    (
                        "idx-1".to_owned(),
                        KitOptValue::Map(BTreeMap::from([
                            (
                                "preset-perspective-name".to_owned(),
                                KitOptValue::Str("默认视角".to_owned()),
                            ),
                            (
                                "preset-perspective".to_owned(),
                                KitOptValue::Vec(vec![
                                    KitOptValue::Float(0.0),
                                    KitOptValue::Float(1.0),
                                    KitOptValue::Float(50.0),
                                    KitOptValue::Float(1.0),
                                    KitOptValue::Float(2.0),
                                    KitOptValue::Float(3.0),
                                ]),
                            ),
                        ])),
                    ),
                ])),
            ),
            (
                "perspective-init".to_owned(),
                KitOptValue::Str("0".to_owned()),
            ),
        ]);

        // Case 2: perspective-vector only (like china-red-100 / glazed-gold-079 / star-blue-061)
        let cam2_opts = BTreeMap::from([(
            "perspective-vector".to_owned(),
            KitOptValue::Vec(vec![
                KitOptValue::Float(0.0),
                KitOptValue::Float(std::f64::consts::FRAC_PI_2),
                KitOptValue::Float(500.0),
                KitOptValue::Float(200.0),
                KitOptValue::Float(10.0),
                KitOptValue::Float(-40.0),
            ]),
        )]);

        let scene = KitScene3d {
            widget_type: "widget.3d.city-builder".to_owned(),
            base_assets_url: Some("/kits/assets/".to_owned()),
            options: BTreeMap::new(),
            pieces: vec![
                KitPiece3d {
                    uid: Some("mainCamera".to_owned()),
                    name: Some("主相机".to_owned()),
                    piece_type: "arc-rotate-camera".to_owned(),
                    options: cam1_opts,
                    states_options: BTreeMap::new(),
                    pieces: Vec::new(),
                },
                KitPiece3d {
                    uid: Some("vecCamera".to_owned()),
                    name: Some("向量相机".to_owned()),
                    piece_type: "arc-rotate-camera".to_owned(),
                    options: cam2_opts,
                    states_options: BTreeMap::new(),
                    pieces: Vec::new(),
                },
                // Parent with auto-UID child to verify KitNode3dIr.children matches child.id
                KitPiece3d {
                    uid: Some("group-root".to_owned()),
                    name: Some("RootGroup".to_owned()),
                    piece_type: "transform-node".to_owned(),
                    options: BTreeMap::new(),
                    states_options: BTreeMap::new(),
                    pieces: vec![KitPiece3d {
                        uid: None,
                        name: Some("UnnamedBox".to_owned()),
                        piece_type: "box".to_owned(),
                        options: BTreeMap::new(),
                        states_options: BTreeMap::new(),
                        pieces: Vec::new(),
                    }],
                },
            ],
        };

        let ir = extract_scene3d_ir(&scene);
        assert_eq!(ir.cameras.len(), 2);

        let c1 = &ir.cameras[0];
        assert_eq!(c1.target, [10.0, 2.0, -5.0]);
        // alpha=180 deg, beta=90 deg, radius=100 => offset (-100, 0, 0) => pos (-90, 2, -5)
        assert!((c1.position[0] - (-90.0)).abs() < 1e-2, "{:?}", c1.position);
        assert!((c1.position[1] - 2.0).abs() < 1e-2, "{:?}", c1.position);
        assert!((c1.position[2] - (-5.0)).abs() < 1e-2, "{:?}", c1.position);
        assert!((c1.near - 15.0).abs() < 1e-4);
        assert!((c1.far - 3000.0).abs() < 1e-4);
        assert!((c1.min_radius - 80.0).abs() < 1e-4);
        assert!((c1.max_radius - 250.0).abs() < 1e-4);
        assert!((c1.min_beta_deg - 10.0).abs() < 1e-4);
        assert!((c1.max_beta_deg - 75.0).abs() < 1e-4);
        assert!(c1.auto_rotate_enabled);
        assert!((c1.auto_rotate_speed - 0.45).abs() < 1e-4);
        assert!(c1.ortho);
        assert_eq!(c1.ortho_width, Some(120.0));
        assert!((c1.fov - 0.8_f32.to_degrees()).abs() < 1e-2);
        assert_eq!(c1.presets.len(), 1);
        assert_eq!(c1.presets[0].id, "idx-1");
        assert_eq!(c1.initial_preset_id.as_deref(), Some("idx-1"));

        let c2 = &ir.cameras[1];
        assert_eq!(c2.target, [200.0, 10.0, -40.0]);
        // alpha=0, beta=pi/2, radius=500 => offset (500, 0, 0) => pos (700, 10, -40)
        assert!((c2.position[0] - 700.0).abs() < 1e-1, "{:?}", c2.position);
        assert!((c2.position[1] - 10.0).abs() < 1e-1, "{:?}", c2.position);
        assert!((c2.position[2] - (-40.0)).abs() < 1e-1, "{:?}", c2.position);

        let parent = ir
            .nodes
            .iter()
            .find(|n| n.id == "group-root")
            .expect("group-root");
        let child = ir
            .nodes
            .iter()
            .find(|n| n.parent_id.as_deref() == Some("group-root"))
            .expect("child node");
        assert_eq!(parent.children, vec![child.id.clone()]);
    }
}
