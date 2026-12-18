//! Unified v2 3D digital-twin scene schema (`TwinSceneDocument`) and pure-Rust GIS/ENU helpers.
//!
//! Pure Rust domain types matching `canvas_document.fbs` (`DTCD`) 1:1 without `serde` or JSON.

use std::collections::BTreeMap;

use crate::types::CameraPose;

/// Safe Web Mercator latitude clamp limit (`±85°`), matching Shanhaibi GIS bounds.
pub const WEB_MERCATOR_MAX_LAT_DEG: f64 = 85.0;
/// Recommended ENU local-origin warning threshold in meters (`1 km`).
pub const ENU_ORIGIN_WARN_DISTANCE_M: f64 = 1_000.0;

const WGS84_SEMI_MAJOR_M: f64 = 6_378_137.0;
const WGS84_ECCENTRICITY_SQ: f64 = 6.694_379_990_141_316e-3;

/// Clamps a latitude in degrees to the safe Web Mercator range `[-85.0, 85.0]`.
///
/// Non-finite inputs return `0.0`.
#[must_use]
pub fn clamp_web_mercator_lat(lat: f64) -> f64 {
    if lat.is_finite() {
        lat.clamp(-WEB_MERCATOR_MAX_LAT_DEG, WEB_MERCATOR_MAX_LAT_DEG)
    } else {
        0.0
    }
}

fn geodetic_to_ecef(lon_deg: f64, lat_deg: f64, alt_m: f64) -> [f64; 3] {
    let lat_rad = lat_deg.clamp(-90.0, 90.0).to_radians();
    let lon_rad = lon_deg.to_radians();
    let (sin_lat, cos_lat) = lat_rad.sin_cos();
    let (sin_lon, cos_lon) = lon_rad.sin_cos();
    let prime_vertical_radius =
        WGS84_SEMI_MAJOR_M / (1.0 - WGS84_ECCENTRICITY_SQ * sin_lat * sin_lat).sqrt();
    let x = (prime_vertical_radius + alt_m) * cos_lat * cos_lon;
    let y = (prime_vertical_radius + alt_m) * cos_lat * sin_lon;
    let z = (prime_vertical_radius * (1.0 - WGS84_ECCENTRICITY_SQ) + alt_m) * sin_lat;
    [x, y, z]
}

/// Computes the 3D WGS84 Euclidean distance in meters between `(lon, lat, alt)` and
/// `(origin_lon, origin_lat, origin_alt)`.
///
/// Returns `0.0` if any coordinate is non-finite.
#[must_use]
pub fn enu_origin_distance_m(
    lon: f64,
    lat: f64,
    alt: f64,
    origin_lon: f64,
    origin_lat: f64,
    origin_alt: f64,
) -> f64 {
    if ![lon, lat, alt, origin_lon, origin_lat, origin_alt]
        .into_iter()
        .all(f64::is_finite)
    {
        return 0.0;
    }
    let p = geodetic_to_ecef(lon, lat, alt);
    let o = geodetic_to_ecef(origin_lon, origin_lat, origin_alt);
    let dx = p[0] - o[0];
    let dy = p[1] - o[1];
    let dz = p[2] - o[2];
    (dx * dx + dy * dy + dz * dz).sqrt()
}

/// Computes the Euclidean distance in meters from the local ENU origin `[0, 0, 0]`.
///
/// Non-finite inputs return `0.0`.
#[must_use]
pub fn local_origin_distance_m(pos: [f32; 3]) -> f64 {
    if !pos.into_iter().all(f32::is_finite) {
        return 0.0;
    }
    let x = f64::from(pos[0]);
    let y = f64::from(pos[1]);
    let z = f64::from(pos[2]);
    (x * x + y * y + z * z).sqrt()
}

/// Complete v2 3D digital-twin scene document shared across `engine-rs`, `api`, and `editor`.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinSceneDocument {
    /// Protocol version, normalized to `2` by the canvas codec.
    pub schema_version: u32,
    /// Global scene origin, day/night cycle, Light-3D, quality, post-processing, and helpers.
    pub scene_settings: TwinSceneSettings,
    /// Skybox, sun/cascaded shadows, IBL, volumetric clouds, fog, atmosphere, weather, and birds.
    pub sky: TwinSkySettings,
    /// Configured scene cameras and presets.
    pub cameras: Vec<TwinCameraDef>,
    /// Shared PBR, water, and AO-region materials referenced by `material_id`.
    pub materials: Vec<TwinMaterialDef>,
    /// Unified 3D node tree covering all 30 node kinds.
    pub nodes: Vec<TwinSceneNode>,
    /// Legacy input consumed by the canvas codec when constructing V2 nodes.
    pub cuboids: Vec<TwinLegacyCuboid>,
    /// 3D interaction rules (object/marker clicks, hover, distance, frustum triggers).
    pub interactions: Vec<TwinInteractionRule>,
    /// Spatial and GIS data bindings for 3D nodes.
    pub data_bindings: Vec<TwinDataBinding>,
    /// Per-scene or per-node JS extension lifecycle scripts.
    pub extensions: Vec<TwinExtensionScript>,
    /// Runtime indicator set when any `WebMercator` latitude exceeded `±85°` and was clamped.
    pub mercator_clamped: bool,
}

impl Default for TwinSceneDocument {
    fn default() -> Self {
        Self {
            schema_version: 2,
            scene_settings: TwinSceneSettings::default(),
            sky: TwinSkySettings::default(),
            cameras: Vec::new(),
            materials: Vec::new(),
            nodes: Vec::new(),
            cuboids: Vec::new(),
            interactions: Vec::new(),
            data_bindings: Vec::new(),
            extensions: Vec::new(),
            mercator_clamped: false,
        }
    }
}

/// Summary of GIS coordinate clamping and ENU origin offsets for a [`TwinSceneDocument`].
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct TwinGisGuardSummary {
    /// Maximum Euclidean distance in meters from the scene/ENU origin across nodes and presets.
    pub max_origin_distance_m: f32,
    /// Whether any `WebMercator` latitude exceeded `±85°` and was clamped.
    pub mercator_clamped: bool,
}

/// Clamps all `WebMercator` latitudes inside `doc` to `[-85.0, 85.0]` and returns `true` if any bound changed.
pub fn clamp_twin_web_mercator_bounds(doc: &mut TwinSceneDocument) -> bool {
    let mut clamped = false;
    for node in &mut doc.nodes {
        if let Some(TwinNodePayload::GisImagery {
            projection: TwinGisProjection::WebMercator,
            south_deg,
            north_deg,
            ..
        }) = &mut node.payload
        {
            let next_south = clamp_web_mercator_lat(*south_deg);
            let next_north = clamp_web_mercator_lat(*north_deg);
            if (*south_deg - next_south).abs() > f64::EPSILON
                || !south_deg.is_finite()
                || (*north_deg - next_north).abs() > f64::EPSILON
                || !north_deg.is_finite()
            {
                clamped = true;
            }
            *south_deg = next_south;
            *north_deg = next_north;
        }
    }
    if clamped {
        doc.mercator_clamped = true;
    }
    doc.mercator_clamped
}

/// Computes maximum ENU/local origin distance and `WebMercator` clamping status for a [`TwinSceneDocument`].
#[must_use]
pub fn inspect_twin_gis_guards(doc: &TwinSceneDocument) -> TwinGisGuardSummary {
    let origin = &doc.scene_settings.world_origin;
    let mut max_dist_m = 0.0_f64;
    let mut mercator_clamped = doc.mercator_clamped;

    for preset in &origin.presets {
        max_dist_m = max_dist_m.max(enu_origin_distance_m(
            preset.lon, preset.lat, preset.alt, origin.lon, origin.lat, origin.alt,
        ));
    }
    for node in &doc.nodes {
        max_dist_m = max_dist_m.max(local_origin_distance_m(node.position));
        if let Some(ind) = &node.independent_origin
            && ind.enabled
        {
            max_dist_m = max_dist_m.max(enu_origin_distance_m(
                ind.lon, ind.lat, ind.alt, origin.lon, origin.lat, origin.alt,
            ));
        }
        match &node.payload {
            Some(TwinNodePayload::GisImagery {
                projection: TwinGisProjection::WebMercator,
                south_deg,
                north_deg,
                ..
            }) => {
                if (*south_deg - clamp_web_mercator_lat(*south_deg)).abs() > f64::EPSILON
                    || (*north_deg - clamp_web_mercator_lat(*north_deg)).abs() > f64::EPSILON
                {
                    mercator_clamped = true;
                }
            }
            Some(TwinNodePayload::Heatmap { points, .. }) => {
                for pt in points {
                    let dist = if pt.use_geo {
                        enu_origin_distance_m(
                            pt.lon_lat_alt[0],
                            pt.lon_lat_alt[1],
                            pt.lon_lat_alt[2],
                            origin.lon,
                            origin.lat,
                            origin.alt,
                        )
                    } else {
                        local_origin_distance_m(pt.position)
                    };
                    max_dist_m = max_dist_m.max(dist);
                }
            }
            _ => {}
        }
    }
    for cuboid in &doc.cuboids {
        max_dist_m = max_dist_m.max(local_origin_distance_m(cuboid.center));
    }

    TwinGisGuardSummary {
        max_origin_distance_m: if max_dist_m.is_finite() {
            max_dist_m as f32
        } else {
            0.0
        },
        mercator_clamped,
    }
}

/// Legacy cuboid input that predates the [`TwinSceneNode`] representation.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinLegacyCuboid {
    pub id: Option<String>,
    pub name: Option<String>,
    pub category: Option<String>,
    pub preset_id: Option<String>,
    pub center: [f32; 3],
    pub size: [f32; 3],
    pub color: [f32; 3],
    pub rotation: Option<f32>,
    pub opacity: Option<f32>,
}

impl Default for TwinLegacyCuboid {
    fn default() -> Self {
        Self {
            id: None,
            name: None,
            category: None,
            preset_id: None,
            center: [0.0, 0.0, 0.0],
            size: [1.0, 1.0, 1.0],
            color: [0.0, 0.54, 1.0],
            rotation: None,
            opacity: None,
        }
    }
}

/// Global 3D scene settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinSceneSettings {
    pub world_origin: TwinWorldOriginSettings,
    pub day_night: TwinDayNightSettings,
    pub main_camera_id: Option<String>,
    pub use_cesium_camera: bool,
    pub viewport_shading: TwinViewportShading,
    pub scene_mode: TwinSceneDimensionMode,
    pub light3d: TwinLight3dSettings,
    pub quality: TwinRenderQualitySettings,
    pub post_process: TwinPostProcessSettings,
    pub compass: TwinCompassSettings,
    pub axis_helper: bool,
    pub plot_scale: f32,
    pub grid: TwinGridSettings,
    pub background: Option<String>,
    pub child_selection_exclusive: bool,
}

impl Default for TwinSceneSettings {
    fn default() -> Self {
        Self {
            world_origin: TwinWorldOriginSettings::default(),
            day_night: TwinDayNightSettings::default(),
            main_camera_id: None,
            use_cesium_camera: false,
            viewport_shading: TwinViewportShading::Rendered,
            scene_mode: TwinSceneDimensionMode::Only3d,
            light3d: TwinLight3dSettings::default(),
            quality: TwinRenderQualitySettings::default(),
            post_process: TwinPostProcessSettings::default(),
            compass: TwinCompassSettings::default(),
            axis_helper: true,
            plot_scale: 1.0,
            grid: TwinGridSettings::default(),
            background: Some("#131820".to_owned()),
            child_selection_exclusive: false,
        }
    }
}

/// Named ENU world-origin preset.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinWorldOriginPreset {
    pub name: String,
    pub lon: f64,
    pub lat: f64,
    pub alt: f64,
}

impl Default for TwinWorldOriginPreset {
    fn default() -> Self {
        Self {
            name: "默认原点".to_owned(),
            lon: 120.0,
            lat: 30.28,
            alt: 0.0,
        }
    }
}

/// ENU (`站心坐标系`) world-origin settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinWorldOriginSettings {
    pub adaptive: bool,
    pub lon: f64,
    pub lat: f64,
    pub alt: f64,
    pub active_preset_index: Option<u32>,
    pub presets: Vec<TwinWorldOriginPreset>,
}

impl Default for TwinWorldOriginSettings {
    fn default() -> Self {
        Self {
            adaptive: false,
            lon: 120.0,
            lat: 30.28,
            alt: 0.0,
            active_preset_index: None,
            presets: Vec::new(),
        }
    }
}

/// Day/night time progression mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinDayNightMode {
    #[default]
    Manual,
    Elapsed,
    System,
}

/// Day/night cycle configuration.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinDayNightSettings {
    pub mode: TwinDayNightMode,
    pub hour: f32,
    pub cycle_minutes: f32,
    pub timezone: i32,
}

impl Default for TwinDayNightSettings {
    fn default() -> Self {
        Self {
            mode: TwinDayNightMode::Manual,
            hour: 12.0,
            cycle_minutes: 10.0,
            timezone: 8,
        }
    }
}

/// Editor 3D viewport shading mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinViewportShading {
    Wireframe,
    Solid,
    #[default]
    Rendered,
}

/// Pure 3D vs 2.5D hybrid scene mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinSceneDimensionMode {
    #[default]
    Only3d,
    Hybrid25d,
}

/// Light-3D (`轻3D`) fallback policy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinLight3dMode {
    #[default]
    Off,
    On,
    MobileOnly,
    PromptBeforeLoad,
    AutoByPerformance,
}

/// Light-3D configuration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TwinLight3dSettings {
    pub mode: TwinLight3dMode,
    pub min_gpu_score: u32,
    pub cache_bytes: u64,
}

impl Default for TwinLight3dSettings {
    fn default() -> Self {
        Self {
            mode: TwinLight3dMode::Off,
            min_gpu_score: 50,
            cache_bytes: 0,
        }
    }
}

/// Anti-aliasing technique.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinAntiAliasingMode {
    None,
    #[default]
    Msaa,
    Taa,
}

/// Render resolution sizing reference.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinResolutionMode {
    #[default]
    Component,
    Screen,
}

/// Rendering quality & shader prepass/preload settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinRenderQualitySettings {
    pub aa: TwinAntiAliasingMode,
    pub msaa_samples: u8,
    pub resolution_mode: TwinResolutionMode,
    pub resolution_scale: f32,
    pub high_pos_precision: bool,
    pub high_color_precision: bool,
    pub disable_prepass: bool,
    pub preload_ssr: bool,
    pub preload_volumetric_light: bool,
    pub preload_ao: bool,
    pub preload_contact_shadow: bool,
    pub warmup_file: Option<String>,
    pub high_depth_precision: bool,
}

impl Default for TwinRenderQualitySettings {
    fn default() -> Self {
        Self {
            aa: TwinAntiAliasingMode::Msaa,
            msaa_samples: 4,
            resolution_mode: TwinResolutionMode::Component,
            resolution_scale: 1.0,
            high_pos_precision: false,
            high_color_precision: false,
            disable_prepass: false,
            preload_ssr: false,
            preload_volumetric_light: false,
            preload_ao: false,
            preload_contact_shadow: false,
            warmup_file: None,
            high_depth_precision: false,
        }
    }
}

/// Tone mapping operator.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinToneMappingKind {
    None,
    #[default]
    Aces,
}

/// Vignette effect settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinVignetteSettings {
    pub enabled: bool,
    pub weight: f32,
    pub color: String,
}

impl Default for TwinVignetteSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            weight: 0.35,
            color: "#000000".to_owned(),
        }
    }
}

/// Dithering settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinDitheringSettings {
    pub enabled: bool,
    pub intensity: f32,
}

impl Default for TwinDitheringSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            intensity: 0.5,
        }
    }
}

/// Color grading LUT settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinColorGradingSettings {
    pub enabled: bool,
    pub lut_url: Option<String>,
    pub intensity: f32,
}

impl Default for TwinColorGradingSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            lut_url: None,
            intensity: 1.0,
        }
    }
}

/// Exposure mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinExposureMode {
    #[default]
    Manual,
    BasicAuto,
    HistogramAuto,
}

/// Exposure & auto-exposure settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinExposureSettings {
    pub mode: TwinExposureMode,
    pub value: f32,
    pub compensation: f32,
    pub speed_up: f32,
    pub speed_down: f32,
    pub low_percent: f32,
    pub high_percent: f32,
}

impl Default for TwinExposureSettings {
    fn default() -> Self {
        Self {
            mode: TwinExposureMode::Manual,
            value: 1.0,
            compensation: 0.0,
            speed_up: 3.0,
            speed_down: 1.0,
            low_percent: 10.0,
            high_percent: 90.0,
        }
    }
}

/// Bloom settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinBloomSettings {
    pub enabled: bool,
    pub weight: f32,
    pub texture_ratio: f32,
    pub kernel: f32,
    pub tint: Option<String>,
}

impl Default for TwinBloomSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            weight: 0.25,
            texture_ratio: 0.5,
            kernel: 64.0,
            tint: None,
        }
    }
}

/// Glow layer settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinGlowSettings {
    pub enabled: bool,
    pub intensity: f32,
    pub main_texture_ratio: f32,
}

impl Default for TwinGlowSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            intensity: 0.5,
            main_texture_ratio: 0.5,
        }
    }
}

/// Screen-space reflection settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinSsrSettings {
    pub enabled: bool,
    pub strength: f32,
    pub attenuation: f32,
    pub blur_strength: f32,
    pub high_precision_edge: bool,
}

impl Default for TwinSsrSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            strength: 1.0,
            attenuation: 0.2,
            blur_strength: 0.02,
            high_precision_edge: false,
        }
    }
}

/// Ambient occlusion mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinAoMode {
    #[default]
    Off,
    Ssao,
    Gtao,
}

/// Ambient occlusion settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinAoSettings {
    pub enabled: bool,
    pub mode: TwinAoMode,
    pub ssao_strength: f32,
    pub ssao_radius: f32,
    pub gtao_max_distance: f32,
    pub gtao_max_pixel: f32,
    pub gtao_dark_factor: f32,
    pub gtao_steps: u8,
}

impl Default for TwinAoSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            mode: TwinAoMode::Off,
            ssao_strength: 1.0,
            ssao_radius: 1.5,
            gtao_max_distance: 2.0,
            gtao_max_pixel: 50.0,
            gtao_dark_factor: 0.35,
            gtao_steps: 16,
        }
    }
}

/// Motion blur settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinMotionBlurSettings {
    pub enabled: bool,
    pub strength: f32,
    pub samples: u8,
    pub per_object: bool,
}

impl Default for TwinMotionBlurSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            strength: 0.5,
            samples: 16,
            per_object: false,
        }
    }
}

/// Depth-of-field blur level.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinDofBlurLevel {
    Low,
    #[default]
    Medium,
    High,
}

/// Depth-of-field settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinDofSettings {
    pub enabled: bool,
    pub factor: f32,
    pub focus_distance: f32,
    pub blur_level: TwinDofBlurLevel,
}

impl Default for TwinDofSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            factor: 1.4,
            focus_distance: 25.0,
            blur_level: TwinDofBlurLevel::Medium,
        }
    }
}

/// Heat distortion post-process settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinHeatDistortionSettings {
    pub enabled: bool,
    pub strength: f32,
    pub density: f32,
    pub frequency: f32,
}

impl Default for TwinHeatDistortionSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            strength: 0.25,
            density: 1.0,
            frequency: 2.0,
        }
    }
}

/// Full post-processing stack settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinPostProcessSettings {
    pub contrast: f32,
    pub saturation: f32,
    pub hue: f32,
    pub hue_intensity: f32,
    pub brightness: f32,
    pub tone_mapping: TwinToneMappingKind,
    pub vignette: TwinVignetteSettings,
    pub dithering: TwinDitheringSettings,
    pub color_grading: TwinColorGradingSettings,
    pub exposure: TwinExposureSettings,
    pub bloom: TwinBloomSettings,
    pub glow: TwinGlowSettings,
    pub ssr: TwinSsrSettings,
    pub ao: TwinAoSettings,
    pub motion_blur: TwinMotionBlurSettings,
    pub dof: TwinDofSettings,
    pub heat_distortion: TwinHeatDistortionSettings,
}

impl Default for TwinPostProcessSettings {
    fn default() -> Self {
        Self {
            contrast: 1.0,
            saturation: 0.0,
            hue: 0.0,
            hue_intensity: 0.0,
            brightness: 0.0,
            tone_mapping: TwinToneMappingKind::Aces,
            vignette: TwinVignetteSettings::default(),
            dithering: TwinDitheringSettings::default(),
            color_grading: TwinColorGradingSettings::default(),
            exposure: TwinExposureSettings::default(),
            bloom: TwinBloomSettings::default(),
            glow: TwinGlowSettings::default(),
            ssr: TwinSsrSettings::default(),
            ao: TwinAoSettings::default(),
            motion_blur: TwinMotionBlurSettings::default(),
            dof: TwinDofSettings::default(),
            heat_distortion: TwinHeatDistortionSettings::default(),
        }
    }
}

/// 3D viewport compass HUD settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinCompassSettings {
    pub visible: bool,
    pub offset: [f32; 2],
    pub size: [f32; 2],
    pub background_image: Option<String>,
    pub needle_image: Option<String>,
    pub scale_compensation: bool,
}

impl Default for TwinCompassSettings {
    fn default() -> Self {
        Self {
            visible: false,
            offset: [20.0, 20.0],
            size: [48.0, 48.0],
            background_image: None,
            needle_image: None,
            scale_compensation: true,
        }
    }
}

/// Editor ground grid settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinGridSettings {
    pub enabled: bool,
    pub size: f32,
    pub step: f32,
}

impl Default for TwinGridSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            size: 100.0,
            step: 1.0,
        }
    }
}

/// Skybox mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinSkyType {
    #[default]
    Dynamic,
    Static,
}

/// Shadow projection mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinShadowKind {
    Standard,
    #[default]
    Cascaded,
}

/// God-rays settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinGodRaysSettings {
    pub enabled: bool,
    pub intensity: f32,
    pub max_brightness: f32,
    pub color: String,
}

impl Default for TwinGodRaysSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            intensity: 0.4,
            max_brightness: 1.0,
            color: "#fff5dd".to_owned(),
        }
    }
}

/// Cascaded sun shadow range mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinShadowRangeMode {
    #[default]
    Default,
    ManualFrustum,
    AutoUpdate,
    AreaBox,
}

/// Contact shadow settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinContactShadowsSettings {
    pub enabled: bool,
    pub intensity: f32,
    pub step_count: u16,
    pub ray_length: f32,
}

impl Default for TwinContactShadowsSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            intensity: 0.5,
            step_count: 8,
            ray_length: 500.0,
        }
    }
}

/// Sun & shadow configuration.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinSunSettings {
    pub intensity: f32,
    pub color: String,
    pub azimuth_deg: f32,
    pub affect_sky: bool,
    pub atmosphere_tint: bool,
    pub shadows_enabled: bool,
    pub shadow_type: TwinShadowKind,
    pub cascades: u8,
    pub shadow_resolution: u32,
    pub shadow_strength: f32,
    pub shadow_bias: f32,
    pub spatial_adaptive: bool,
    pub spatial_size_m: f32,
    pub refresh_interval: u8,
    pub cull_outside_frustum: bool,
    pub max_building_height: f32,
    pub god_rays: TwinGodRaysSettings,
    pub contact_shadows: TwinContactShadowsSettings,
    pub shadow_bias2: f32,
    pub shadow_normal_bias: f32,
    pub shadow_normal_bias2: f32,
    pub shadow_range_mode: TwinShadowRangeMode,
    pub auto_calc_shadow_z_bounds: bool,
    pub shadow_area_center: [f32; 3],
    pub shadow_area_size: Option<[f32; 3]>,
    pub shadow_frustum_size: f32,
    pub shadow_lambda: f32,
    pub sun_shadow_fill_light_color: Option<String>,
}

impl Default for TwinSunSettings {
    fn default() -> Self {
        Self {
            intensity: 1.0,
            color: "#ffffff".to_owned(),
            azimuth_deg: 45.0,
            affect_sky: true,
            atmosphere_tint: true,
            shadows_enabled: true,
            shadow_type: TwinShadowKind::Cascaded,
            cascades: 3,
            shadow_resolution: 2048,
            shadow_strength: 1.0,
            shadow_bias: 0.005,
            spatial_adaptive: false,
            spatial_size_m: 200.0,
            refresh_interval: 1,
            cull_outside_frustum: true,
            max_building_height: 200.0,
            god_rays: TwinGodRaysSettings::default(),
            contact_shadows: TwinContactShadowsSettings::default(),
            shadow_bias2: 0.000_05,
            shadow_normal_bias: 0.000_1,
            shadow_normal_bias2: 0.000_1,
            shadow_range_mode: TwinShadowRangeMode::Default,
            auto_calc_shadow_z_bounds: false,
            shadow_area_center: [0.0, 0.0, 0.0],
            shadow_area_size: None,
            shadow_frustum_size: 1024.0,
            shadow_lambda: 1.0,
            sun_shadow_fill_light_color: None,
        }
    }
}

/// Hemispheric ambient light settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinAmbientLightSettings {
    pub intensity: f32,
    pub top_color: String,
    pub bottom_color: String,
}

impl Default for TwinAmbientLightSettings {
    fn default() -> Self {
        Self {
            intensity: 0.5,
            top_color: "#8ab4f8".to_owned(),
            bottom_color: "#222938".to_owned(),
        }
    }
}

/// Image-based lighting source.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinIblSource {
    #[default]
    Sky,
    File,
    Url,
    Texture,
}

/// Image-based lighting settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinIblSettings {
    pub source: TwinIblSource,
    pub url: Option<String>,
    pub reflection_intensity: f32,
    pub diffuse_intensity: f32,
    pub rotation_deg: f32,
}

impl Default for TwinIblSettings {
    fn default() -> Self {
        Self {
            source: TwinIblSource::Sky,
            url: None,
            reflection_intensity: 1.0,
            diffuse_intensity: 1.0,
            rotation_deg: 0.0,
        }
    }
}

/// Volumetric cloud quality preset.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinCloudQuality {
    Low,
    #[default]
    Medium,
    High,
}

/// Volumetric cloud settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinVolumetricCloudSettings {
    pub enabled: bool,
    pub quality: TwinCloudQuality,
    pub primary_steps: u16,
    pub light_steps: u16,
    pub cloud_type: Option<String>,
    pub control_mode: Option<String>,
    pub use_cloud_map: bool,
    pub density: f32,
    pub coverage: f32,
    pub repeat: f32,
    pub erosion_strength: f32,
    pub erosion_repeat: f32,
    pub altitude_m: f32,
    pub thickness_m: f32,
    pub color: String,
    pub scatter_color: String,
    pub cirrus_ratio: f32,
    pub cirrus_type: Option<String>,
    pub cirrus_density: f32,
    pub independent_wind: bool,
    pub wind_speed_kmh: f32,
    pub wind_dir_deg: f32,
    pub cast_shadows: bool,
    pub density_map_url: Option<String>,
}

impl Default for TwinVolumetricCloudSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            quality: TwinCloudQuality::Medium,
            primary_steps: 48,
            light_steps: 6,
            cloud_type: None,
            control_mode: None,
            use_cloud_map: false,
            density: 0.4,
            coverage: 0.45,
            repeat: 1.0,
            erosion_strength: 0.35,
            erosion_repeat: 4.0,
            altitude_m: 1_500.0,
            thickness_m: 800.0,
            color: "#ffffff".to_owned(),
            scatter_color: "#c8d8f0".to_owned(),
            cirrus_ratio: 0.2,
            cirrus_type: None,
            cirrus_density: 0.2,
            independent_wind: false,
            wind_speed_kmh: 12.0,
            wind_dir_deg: 0.0,
            cast_shadows: false,
            density_map_url: None,
        }
    }
}

/// Height and volumetric fog settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinFogSettings {
    pub enabled: bool,
    pub density: f32,
    pub height_falloff: f32,
    pub height_offset: f32,
    pub max_opacity: f32,
    pub start_distance: f32,
    pub end_distance: f32,
    pub max_view_altitude_m: f32,
    pub color: String,
    pub affect_by_atmosphere: bool,
    pub affect_by_sun: bool,
    pub sun_scatter_exponent: f32,
    pub sun_scatter_start: f32,
    pub secondary_density: f32,
    pub secondary_falloff: f32,
    pub secondary_offset: f32,
    pub volumetric_enabled: bool,
    pub volumetric_extinction_range: f32,
    pub volumetric_color: String,
}

impl Default for TwinFogSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            density: 0.02,
            height_falloff: 0.2,
            height_offset: 0.0,
            max_opacity: 1.0,
            start_distance: 20.0,
            end_distance: 2_000.0,
            max_view_altitude_m: 5_000.0,
            color: "#9db4cc".to_owned(),
            affect_by_atmosphere: true,
            affect_by_sun: true,
            sun_scatter_exponent: 8.0,
            sun_scatter_start: 0.0,
            secondary_density: 0.0,
            secondary_falloff: 0.2,
            secondary_offset: 0.0,
            volumetric_enabled: false,
            volumetric_extinction_range: 500.0,
            volumetric_color: "#b4cce0".to_owned(),
        }
    }
}

/// Rayleigh/Mie atmospheric scattering settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinAtmosphereSettings {
    pub ground_color: String,
    pub aerial_perspective: bool,
    pub multi_scattering: f32,
    pub rayleigh_exponent: f32,
    pub rayleigh_scale: f32,
    pub mie_exponent: f32,
    pub mie_scale: f32,
    pub anisotropy: f32,
    pub mie_absorption_scale: f32,
}

impl Default for TwinAtmosphereSettings {
    fn default() -> Self {
        Self {
            ground_color: "#2a303a".to_owned(),
            aerial_perspective: true,
            multi_scattering: 1.0,
            rayleigh_exponent: 1.0,
            rayleigh_scale: 1.0,
            mie_exponent: 1.0,
            mie_scale: 1.0,
            anisotropy: 0.8,
            mie_absorption_scale: 0.00444,
        }
    }
}

/// Weather precipitation kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinWeatherKind {
    #[default]
    None,
    Rain,
    Snow,
}

/// Dynamic wind, rain, puddle, lightning, and snow settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinWeatherSettings {
    pub wind_speed: f32,
    pub wind_dir_deg: f32,
    pub weather_type: TwinWeatherKind,
    pub rain_intensity: f32,
    pub puddle_intensity: f32,
    pub lightning_frequency: f32,
    pub snow_intensity: f32,
    pub snow_accumulation: f32,
}

impl Default for TwinWeatherSettings {
    fn default() -> Self {
        Self {
            wind_speed: 0.0,
            wind_dir_deg: 0.0,
            weather_type: TwinWeatherKind::None,
            rain_intensity: 0.0,
            puddle_intensity: 0.0,
            lightning_frequency: 0.0,
            snow_intensity: 0.0,
            snow_accumulation: 0.0,
        }
    }
}

/// Ambient bird flock settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinBirdFlockSettings {
    pub enabled: bool,
    pub position: [f32; 3],
    pub range: f32,
    pub count: u16,
    pub position_range: [f32; 3],
}

impl Default for TwinBirdFlockSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            position: [0.0, 40.0, 0.0],
            range: 50.0,
            count: 20,
            position_range: [500.0, 50.0, 500.0],
        }
    }
}

/// Night sky starry & lunar settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinNightSkySettings {
    pub starry: f32,
    pub lunar_phase: f32,
    pub moon_scale: f32,
}

impl Default for TwinNightSkySettings {
    fn default() -> Self {
        Self {
            starry: 0.7,
            lunar_phase: 0.0,
            moon_scale: 1.0,
        }
    }
}

/// Full sky, lighting, atmosphere, and weather settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinSkySettings {
    pub sky_type: TwinSkyType,
    pub hdri_url: Option<String>,
    pub sky_color: Option<String>,
    pub sky_alpha: f32,
    pub sky_texture_type: Option<String>,
    pub sky_map_intensity: f32,
    pub lens_flare_intensity: f32,
    pub sun: TwinSunSettings,
    pub ambient: TwinAmbientLightSettings,
    pub ibl: TwinIblSettings,
    pub clouds: TwinVolumetricCloudSettings,
    pub fog: TwinFogSettings,
    pub atmosphere: TwinAtmosphereSettings,
    pub weather: TwinWeatherSettings,
    pub birds: TwinBirdFlockSettings,
    pub sky_textures_cluster: Vec<String>,
    pub night_sky: TwinNightSkySettings,
    pub allow_pick: bool,
    pub pick_distance: f32,
}

impl Default for TwinSkySettings {
    fn default() -> Self {
        Self {
            sky_type: TwinSkyType::Dynamic,
            hdri_url: None,
            sky_color: Some("#131820".to_owned()),
            sky_alpha: 1.0,
            sky_texture_type: None,
            sky_map_intensity: 1.0,
            lens_flare_intensity: 0.0,
            sun: TwinSunSettings::default(),
            ambient: TwinAmbientLightSettings::default(),
            ibl: TwinIblSettings::default(),
            clouds: TwinVolumetricCloudSettings::default(),
            fog: TwinFogSettings::default(),
            atmosphere: TwinAtmosphereSettings::default(),
            weather: TwinWeatherSettings::default(),
            birds: TwinBirdFlockSettings::default(),
            sky_textures_cluster: Vec::new(),
            night_sky: TwinNightSkySettings::default(),
            allow_pick: false,
            pick_distance: 200.0,
        }
    }
}

/// 3D camera controller kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinCameraKind {
    #[default]
    ArcRotate,
    Follow,
    Walk,
    Fps,
    ThirdPerson,
    Cesium,
}

/// Orbit/polar angle and zoom limits.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinCameraLimits {
    pub min_radius: f32,
    pub max_radius: f32,
    pub min_beta_deg: f32,
    pub max_beta_deg: f32,
    pub min_alpha_deg: f32,
    pub max_alpha_deg: f32,
}

impl Default for TwinCameraLimits {
    fn default() -> Self {
        Self {
            min_radius: 1.0,
            max_radius: 5_000.0,
            min_beta_deg: 2.0,
            max_beta_deg: 89.0,
            min_alpha_deg: -360.0,
            max_alpha_deg: 360.0,
        }
    }
}

/// Camera inertia and sensitivity configuration.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinCameraInertia {
    pub custom_controls: bool,
    pub wheel_sensitivity: f32,
    pub zoom_inertia: f32,
    pub pan_sensitivity: f32,
    pub pan_inertia: f32,
    pub rotation_damping_x: f32,
    pub rotation_damping_y: f32,
}

impl Default for TwinCameraInertia {
    fn default() -> Self {
        Self {
            custom_controls: false,
            wheel_sensitivity: 1.0,
            zoom_inertia: 0.9,
            pan_sensitivity: 1.0,
            pan_inertia: 0.9,
            rotation_damping_x: 0.9,
            rotation_damping_y: 0.9,
        }
    }
}

/// Auto-orbit settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinAutoRotateSettings {
    pub enabled: bool,
    pub speed: f32,
}

impl Default for TwinAutoRotateSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            speed: 0.2,
        }
    }
}

/// Named camera viewpoint preset for fly-to transitions.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinCameraPresetView {
    pub id: String,
    pub name: String,
    pub position: [f32; 3],
    pub target: [f32; 3],
    pub duration_sec: f32,
    pub fov: Option<f32>,
    pub rotation_deg: Option<[f32; 3]>,
}

impl Default for TwinCameraPresetView {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            position: [11.0, 8.5, 13.0],
            target: [0.0, 0.7, 0.0],
            duration_sec: 1.2,
            fov: None,
            rotation_deg: None,
        }
    }
}

/// Walk/FPS camera collision & gravity settings.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinCameraCollision {
    pub enabled: bool,
    pub size: [f32; 3],
    pub gravity: bool,
    pub jump: bool,
    pub lock_pointer: bool,
}

impl Default for TwinCameraCollision {
    fn default() -> Self {
        Self {
            enabled: false,
            size: [0.8, 1.8, 0.8],
            gravity: true,
            jump: true,
            lock_pointer: false,
        }
    }
}

/// Fast-3D pre-rendered snapshot metadata attached to a camera.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TwinFast3dSnapshot {
    pub name: String,
    pub images: Vec<String>,
    pub viewpoint: Option<String>,
}

/// Complete camera definition.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinCameraDef {
    pub id: String,
    pub name: String,
    pub kind: TwinCameraKind,
    pub preset_avatar: Option<String>,
    pub pose: CameraPose,
    pub ortho: bool,
    pub ortho_width: Option<f32>,
    pub fov: f32,
    pub near: f32,
    pub far: f32,
    pub limits: TwinCameraLimits,
    pub inertia: TwinCameraInertia,
    pub auto_rotate: TwinAutoRotateSettings,
    pub presets: Vec<TwinCameraPresetView>,
    pub initial_preset_id: Option<String>,
    pub walk_path: Vec<[f32; 3]>,
    pub collision: Option<TwinCameraCollision>,
    pub speed: f32,
    pub follow_target_id: Option<String>,
    pub light3d_prerender_url: Option<String>,
    pub spatial_detection: bool,
    pub follow_distance: f32,
    pub follow_distance_limits: Option<[f32; 2]>,
    pub follow_height_offset: f32,
    pub follow_height_offset_limits: Option<[f32; 2]>,
    pub follow_rotation_deg: f32,
    pub follow_rotation_limits: Option<[f32; 2]>,
    pub view_size: f32,
    pub z_distance: [f32; 2],
    pub screen_offset: [f32; 2],
    pub preheat_on_init: bool,
    pub earth_perspective: bool,
    pub perspective_vector: Vec<f64>,
    pub fast3d_index: Option<i32>,
    pub fast3d_snapshots: Vec<TwinFast3dSnapshot>,
    pub wheel_fov: bool,
    pub limit_up_move: bool,
    pub arrow_key_control: bool,
    pub angular_speed: f32,
    pub panning_speed: f32,
    pub wheel_precision: f32,
    pub rotation_deg: [f32; 3],
    pub camera_distance_check: bool,
    pub check_camera: Option<String>,
}

impl Default for TwinCameraDef {
    fn default() -> Self {
        Self {
            id: "cam-main".to_owned(),
            name: "主相机".to_owned(),
            kind: TwinCameraKind::ArcRotate,
            preset_avatar: None,
            pose: CameraPose::default(),
            ortho: false,
            ortho_width: None,
            fov: 45.0,
            near: 0.1,
            far: 10_000.0,
            limits: TwinCameraLimits::default(),
            inertia: TwinCameraInertia::default(),
            auto_rotate: TwinAutoRotateSettings::default(),
            presets: Vec::new(),
            initial_preset_id: None,
            walk_path: Vec::new(),
            collision: None,
            speed: 5.0,
            follow_target_id: None,
            light3d_prerender_url: None,
            spatial_detection: false,
            follow_distance: 10.0,
            follow_distance_limits: None,
            follow_height_offset: 3.0,
            follow_height_offset_limits: None,
            follow_rotation_deg: 0.0,
            follow_rotation_limits: None,
            view_size: 0.8,
            z_distance: [1.0, 10_000.0],
            screen_offset: [0.0, 0.0],
            preheat_on_init: false,
            earth_perspective: false,
            perspective_vector: Vec::new(),
            fast3d_index: None,
            fast3d_snapshots: Vec::new(),
            wheel_fov: false,
            limit_up_move: true,
            arrow_key_control: true,
            angular_speed: 1.0,
            panning_speed: 1.0,
            wheel_precision: 3.0,
            rotation_deg: [0.0, 0.0, 0.0],
            camera_distance_check: false,
            check_camera: None,
        }
    }
}

/// Material category.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinMaterialKind {
    #[default]
    Pbr,
    Water,
    AoRegion,
}

/// Normal map coordinate space.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinNormalSpace {
    #[default]
    Tangent,
    Object,
}

/// Material transparency mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinTransparencyMode {
    #[default]
    Opaque,
    AlphaTest,
    AlphaBlend,
    AlphaTestAndBlend,
}

/// Material alpha blend equation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinAlphaBlendMode {
    #[default]
    Combine,
    OneOne,
    Add,
    Subtract,
    Multiply,
    Maximized,
    PreMultiplied,
    ScreenMode,
    Disable,
    Interpolate,
}

/// 10-section PBR material definition.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinPbrMaterialConfig {
    pub lit: bool,
    pub ior: f32,
    pub unlit: bool,
    pub disable_lighting: bool,
    pub backface_culling: bool,
    pub two_sided_lighting: bool,
    pub receive_video_fusion: bool,
    pub receive_snow: bool,
    pub receive_water: bool,
    pub receive_ao_region: bool,
    pub albedo_color: String,
    pub albedo_texture_url: Option<String>,
    pub albedo_uv_scale: [f32; 2],
    pub albedo_uv_offset: [f32; 2],
    pub albedo_uv_set: u8,
    pub albedo_strength: f32,
    pub albedo_alpha_channel: bool,
    pub roughness: f32,
    pub metallic: f32,
    pub roughness_metallic_texture_url: Option<String>,
    pub roughness_metallic_uv_set: u8,
    pub normal_texture_url: Option<String>,
    pub normal_uv_set: u8,
    pub normal_strength: f32,
    pub normal_space: TwinNormalSpace,
    pub emissive_color: String,
    pub emissive_night_only: bool,
    pub emissive_texture_url: Option<String>,
    pub emissive_intensity: f32,
    pub lightmap_texture_url: Option<String>,
    pub lightmap_night_only: bool,
    pub alpha: f32,
    pub transparency_mode: TwinTransparencyMode,
    pub alpha_mode: TwinAlphaBlendMode,
    pub alpha_texture_url: Option<String>,
    pub ssr_enabled: bool,
    pub reflectivity_color: String,
    pub f0_coeff: f32,
    pub ao_texture_url: Option<String>,
    pub sss_color: Option<String>,
    pub depth_offset: f32,
    pub depth_write: bool,
    pub alpha_cutoff: f32,
}

impl Default for TwinPbrMaterialConfig {
    fn default() -> Self {
        Self {
            lit: true,
            ior: 1.5,
            unlit: false,
            disable_lighting: false,
            backface_culling: true,
            two_sided_lighting: false,
            receive_video_fusion: true,
            receive_snow: true,
            receive_water: true,
            receive_ao_region: true,
            albedo_color: "#ffffff".to_owned(),
            albedo_texture_url: None,
            albedo_uv_scale: [1.0, 1.0],
            albedo_uv_offset: [0.0, 0.0],
            albedo_uv_set: 0,
            albedo_strength: 1.0,
            albedo_alpha_channel: false,
            roughness: 0.5,
            metallic: 0.0,
            roughness_metallic_texture_url: None,
            roughness_metallic_uv_set: 0,
            normal_texture_url: None,
            normal_uv_set: 0,
            normal_strength: 1.0,
            normal_space: TwinNormalSpace::Tangent,
            emissive_color: "#000000".to_owned(),
            emissive_night_only: false,
            emissive_texture_url: None,
            emissive_intensity: 0.0,
            lightmap_texture_url: None,
            lightmap_night_only: false,
            alpha: 1.0,
            transparency_mode: TwinTransparencyMode::Opaque,
            alpha_mode: TwinAlphaBlendMode::Combine,
            alpha_texture_url: None,
            ssr_enabled: false,
            reflectivity_color: "#ffffff".to_owned(),
            f0_coeff: 0.04,
            ao_texture_url: None,
            sss_color: None,
            depth_offset: 0.0,
            depth_write: true,
            alpha_cutoff: 0.5,
        }
    }
}

/// Water material configuration.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinWaterMaterialConfig {
    pub wireframe: bool,
    pub foam_width: f32,
    pub anim_speed: f32,
    pub flow_dir: [f32; 2],
    pub use_flow_map: bool,
    pub flow_map_url: Option<String>,
    pub flow_uv_scale: [f32; 2],
    pub flow_uv_offset: [f32; 2],
    pub main_dir_ratio: f32,
    pub adaptive_bloom: bool,
    pub depth_alpha_factor: f32,
    pub refraction_color: String,
    pub scatter_color: String,
    pub max_transparent_depth: f32,
    /// Wave spectrum / normal-map synthesis mode.
    pub waveshape_type: TwinWaterWaveshape,
    /// Water surface archetype used for wave & foam shading.
    pub water_type: TwinWaterSurfaceType,
    /// Enables horizontal vertex chop displacement alongside wave height.
    pub use_vertex_displacement: bool,
    /// Multiplier for procedural crest foam intensity (`0.0..=2.0`).
    pub crest_foam_strength: f32,
    /// Multiplier for shoreline / shallow-sim bankside foam intensity (`0.0..=2.0`).
    pub bankside_foam_strength: f32,
    /// Per-axis `(x, y, z)` wave strength multipliers.
    pub wave_strength: [f32; 3],
    /// Global toggle for water surface foam rendering.
    pub foam_enabled: bool,
}

impl Default for TwinWaterMaterialConfig {
    fn default() -> Self {
        Self {
            wireframe: false,
            foam_width: 0.6,
            anim_speed: 1.0,
            flow_dir: [1.0, 0.0],
            use_flow_map: false,
            flow_map_url: None,
            flow_uv_scale: [1.0, 1.0],
            flow_uv_offset: [0.0, 0.0],
            main_dir_ratio: 0.7,
            adaptive_bloom: true,
            depth_alpha_factor: 0.5,
            refraction_color: "#1b6b84".to_owned(),
            scatter_color: "#0e4d64".to_owned(),
            max_transparent_depth: 12.0,
            waveshape_type: TwinWaterWaveshape::Gerstner,
            water_type: TwinWaterSurfaceType::Ocean,
            use_vertex_displacement: false,
            crest_foam_strength: 1.0,
            bankside_foam_strength: 1.0,
            wave_strength: [1.0, 1.0, 1.0],
            foam_enabled: true,
        }
    }
}

/// AO region volume material configuration.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinAoRegionConfig {
    pub center: [f32; 3],
    pub size: [f32; 3],
    pub intensity: f32,
    pub radius: f32,
}

impl Default for TwinAoRegionConfig {
    fn default() -> Self {
        Self {
            center: [0.0, 0.0, 0.0],
            size: [100.0, 100.0, 100.0],
            intensity: 1.0,
            radius: 1.5,
        }
    }
}

/// Shared material asset referenced by nodes via `material_id`.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct TwinMaterialDef {
    pub id: String,
    pub name: String,
    pub kind: TwinMaterialKind,
    pub pbr: Option<TwinPbrMaterialConfig>,
    pub water: Option<TwinWaterMaterialConfig>,
    pub ao_region: Option<TwinAoRegionConfig>,
    pub extra_props: BTreeMap<String, TwinPropValue>,
}

/// All 30 unified 3D node types in the Shanhaibi parity matrix.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinNodeKind {
    #[default]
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

/// Per-node independent geographic origin override.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinIndependentOrigin {
    pub enabled: bool,
    pub lon: f64,
    pub lat: f64,
    pub alt: f64,
}

impl Default for TwinIndependentOrigin {
    fn default() -> Self {
        Self {
            enabled: false,
            lon: 120.0,
            lat: 30.28,
            alt: 0.0,
        }
    }
}

/// Popup attachment mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinPopupMode {
    ThreeDFollow,
    #[default]
    TwoDFollow,
    TwoDFixed,
}

/// Popup display trigger mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinPopupShowMode {
    All,
    Carousel,
    Hover,
    #[default]
    Click,
}

/// Billboard / camera-facing mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinFaceCameraMode {
    #[default]
    None,
    Always,
    VerticalOnly,
}

/// Linked 2D/3D popup configuration on a 3D node or marker.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinNodePopup {
    pub enabled: bool,
    pub panel_uid: Option<String>,
    pub mode: TwinPopupMode,
    pub size: [f32; 2],
    pub offset: [f32; 3],
    pub face_mode: Option<TwinFaceCameraMode>,
    pub show_mode: TwinPopupShowMode,
    pub sync_hover_click: bool,
}

impl Default for TwinNodePopup {
    fn default() -> Self {
        Self {
            enabled: false,
            panel_uid: None,
            mode: TwinPopupMode::TwoDFollow,
            size: [280.0, 160.0],
            offset: [0.0, 1.5, 0.0],
            face_mode: None,
            show_mode: TwinPopupShowMode::Click,
            sync_hover_click: false,
        }
    }
}

/// Camera-distance near/far trigger thresholds for a node.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinDistanceCheck {
    pub enabled: bool,
    pub near_m: f32,
    pub far_m: f32,
    pub camera_id: Option<String>,
}

impl Default for TwinDistanceCheck {
    fn default() -> Self {
        Self {
            enabled: false,
            near_m: 20.0,
            far_m: 120.0,
            camera_id: None,
        }
    }
}

/// 3D transform entry used by instanced meshes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TwinTransform3d {
    pub position: [f32; 3],
    pub rotation_deg: [f32; 3],
    pub scale: [f32; 3],
}

impl Default for TwinTransform3d {
    fn default() -> Self {
        Self {
            position: [0.0, 0.0, 0.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
        }
    }
}

/// 3D line segment pair.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct TwinLineSegment {
    pub start: [f32; 3],
    pub end: [f32; 3],
}

/// Primitive mesh shape kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinPrimitiveShape {
    #[default]
    Box,
    Sphere,
    Plane,
    Cylinder,
    Cone,
    PolygonPlane,
    CurvedPatch,
}

/// Parametric line rendering style.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinLineKind {
    #[default]
    Solid,
    Dashed,
    SegmentGroup,
}

/// GIS imagery tile provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinGisImageryProvider {
    #[default]
    UrlTemplate,
    Wmts,
    ArcGis,
    SuperMap,
    CesiumIon,
    Preset,
}

/// GIS map projection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinGisProjection {
    #[default]
    WebMercator,
    PlateCarree,
    CustomLocal,
}

/// GIS terrain tile provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinGisTerrainProvider {
    #[default]
    CesiumTerrain,
    ArcGisTerrain,
    Preset,
}

/// GIS vector data format.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinGisVectorFormat {
    #[default]
    GeoJson,
    Wfs,
    Mvt,
    Shapefile,
}

/// Water body preset kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinWaterKind {
    Ocean,
    #[default]
    Lake,
    Pool,
    River,
}

/// Water surface wave simulation model.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinWaterWaveKind {
    #[default]
    Gerstner,
    Fft,
}

/// Water material waveshape synthesis mode (`Gerstner`, `Fft`, or `NormalMap`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinWaterWaveshape {
    #[default]
    Gerstner,
    Fft,
    NormalMap,
}

/// Water material surface archetype (`Ocean`, `River`, `Stream`, or `Pool`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinWaterSurfaceType {
    #[default]
    Ocean,
    River,
    Stream,
    Pool,
}

/// Marker auto-selection mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinAutoSelectMode {
    #[default]
    None,
    Carousel,
    Distance,
}

/// Heatmap visualization mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinHeatmapMode {
    #[default]
    Heatmap,
    Bar3d,
}

/// Video fusion projection kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinVideoFusionKind {
    #[default]
    Projection,
    Plane,
}

/// Path animation trail geometry kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinPathTrailKind {
    #[default]
    Pipe,
    Plane,
}

/// Streamer UV flow direction.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinStreamerDirection {
    #[default]
    Forward,
    Reverse,
}

/// Building floor selection animation mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinLayerSelectAnimMode {
    #[default]
    VerticalLift,
    DrawerPull,
}

/// Animation easing curve.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinEasingKind {
    None,
    ExpIn,
    #[default]
    ExpOut,
    ExpInOut,
}

/// Particle emitter volume shape.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinEmitterShape {
    Box,
    Cone,
    Cylinder,
    Hemisphere,
    #[default]
    Point,
    Sphere,
}

/// Terrain polygon flattening zone.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct TwinTerrainFlattenZone {
    pub id: String,
    pub name: String,
    pub polygon: Vec<[f64; 3]>,
    pub height_offset: f64,
}

/// 3D Tiles conditional color rule.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TwinTilesColorRule {
    pub expression: String,
    pub color: String,
}

/// 3D Tiles polygon monomerization zone (`单体化`).
#[derive(Debug, Clone, PartialEq)]
pub struct TwinMonomerZone {
    pub id: String,
    pub name: String,
    pub polygon: Vec<[f64; 3]>,
    pub overlay_color: String,
    pub cull: bool,
    pub flatten: bool,
    pub height_offset: f64,
    pub listen_hover: bool,
    pub cull_precision: f32,
    pub popup_panel_uid: Option<String>,
}

impl Default for TwinMonomerZone {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            polygon: Vec::new(),
            overlay_color: "#38bdf8".to_owned(),
            cull: false,
            flatten: false,
            height_offset: 0.0,
            listen_hover: true,
            cull_precision: 1.0,
            popup_panel_uid: None,
        }
    }
}

/// Shallow water outflow emitter point.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TwinOutflowPoint {
    pub position: [f32; 3],
    pub radius: f32,
    pub flow_rate: f32,
}

impl Default for TwinOutflowPoint {
    fn default() -> Self {
        Self {
            position: [0.0, 0.0, 0.0],
            radius: 1.0,
            flow_rate: 1.0,
        }
    }
}

/// Placed vegetation brush instance.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinVegetationInstance {
    pub position: [f32; 3],
    pub rotation_y_deg: f32,
    pub scale: f32,
    pub model_url: String,
}

impl Default for TwinVegetationInstance {
    fn default() -> Self {
        Self {
            position: [0.0, 0.0, 0.0],
            rotation_y_deg: 0.0,
            scale: 1.0,
            model_url: String::new(),
        }
    }
}

/// Surface material brush stroke.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinBrushStroke {
    pub points: Vec<[f32; 3]>,
    pub radius: f32,
    pub strength: f32,
}

impl Default for TwinBrushStroke {
    fn default() -> Self {
        Self {
            points: Vec::new(),
            radius: 2.0,
            strength: 1.0,
        }
    }
}

/// Marker visual state appearance.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinMarkerState {
    pub state_id: String,
    pub label: String,
    pub body_kind: u8,
    pub body_url: Option<String>,
    pub text_color: String,
    pub text_size: f32,
}

impl Default for TwinMarkerState {
    fn default() -> Self {
        Self {
            state_id: "default".to_owned(),
            label: String::new(),
            body_kind: 0,
            body_url: None,
            text_color: "#ffffff".to_owned(),
            text_size: 14.0,
        }
    }
}

/// Individual 3D marker item.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinMarkerItem {
    pub key: String,
    pub name: String,
    pub position: [f32; 3],
    pub lon_lat_alt: [f64; 3],
    pub use_geo: bool,
    pub state_id: String,
    pub popup_panel_uid: Option<String>,
}

impl Default for TwinMarkerItem {
    fn default() -> Self {
        Self {
            key: String::new(),
            name: String::new(),
            position: [0.0, 0.0, 0.0],
            lon_lat_alt: [0.0, 0.0, 0.0],
            use_geo: false,
            state_id: "default".to_owned(),
            popup_panel_uid: None,
        }
    }
}

/// 3D flyline origin-destination pair.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinFlylinePair {
    pub id: String,
    pub start: [f32; 3],
    pub end: [f32; 3],
    pub start_geo: [f64; 3],
    pub end_geo: [f64; 3],
    pub use_geo: bool,
    pub speed: f32,
    pub curvature: f32,
}

impl Default for TwinFlylinePair {
    fn default() -> Self {
        Self {
            id: String::new(),
            start: [0.0, 0.0, 0.0],
            end: [0.0, 0.0, 0.0],
            start_geo: [0.0, 0.0, 0.0],
            end_geo: [0.0, 0.0, 0.0],
            use_geo: false,
            speed: 1.0,
            curvature: 0.35,
        }
    }
}

/// 3D heatmap data sample point.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct TwinHeatmapPoint {
    pub position: [f32; 3],
    pub lon_lat_alt: [f64; 3],
    pub use_geo: bool,
    pub value: f64,
}

/// Carousel animation target group with optional per-group camera perspective preset.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct TwinCarouselGroup {
    pub target_node_ids: Vec<String>,
    /// `0 = none`, `1 = arcRotate [alpha,beta,radius,tx,ty,tz]`, `2 = freeCam [px,py,pz,rx,ry,rz,fov]`.
    pub perspective_kind: u8,
    pub perspective_values: Vec<f32>,
}

/// Per-node rigid-body physics configuration (`物理仿真`).
#[derive(Debug, Clone, PartialEq)]
pub struct TwinPhysicsConfig {
    pub enabled: bool,
    pub dynamic: bool,
    pub disable_sync: bool,
    pub mass: f32,
    pub shape: String,
}

impl Default for TwinPhysicsConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            dynamic: false,
            disable_sync: false,
            mass: 0.0,
            shape: "box".to_owned(),
        }
    }
}

/// Physics joint constraint configuration (`铰链/球和套接/距离/棱柱/滑动约束`).
#[derive(Debug, Clone, PartialEq)]
pub struct TwinConstraintConfig {
    pub constraint_type: String,
    pub body_a_node_id: String,
    pub body_b_node_id: String,
    pub min_angle_deg: f32,
    pub max_angle_deg: f32,
    pub distance: f32,
    pub enabled: bool,
}

impl Default for TwinConstraintConfig {
    fn default() -> Self {
        Self {
            constraint_type: "hinge".to_owned(),
            body_a_node_id: String::new(),
            body_b_node_id: String::new(),
            min_angle_deg: 0.0,
            max_angle_deg: 0.0,
            distance: 0.0,
            enabled: true,
        }
    }
}

/// Extended ShanHaiBi v4.7.14 fields for `PathAnimation` & `walk-animation`.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinPathAnimationExt {
    pub show_trail: bool,
    pub hide_passed: bool,
    pub hide_unpassed: bool,
    pub passed_uv_scale: f32,
    pub unpassed_uv_scale: f32,
    pub trail_alpha: f32,
    pub transparency_mode: u8,
    pub alpha_mode_name: String,
    pub curve_smooth: f32,
    pub offset: [f32; 3],
    pub up_down_angle: f32,
    pub use_node_rotation: bool,
    pub closed: bool,
    pub movement_tracks_type: String,
    pub is_walk_animation: bool,
    pub enable_animation_blending: bool,
    pub idle_animation: String,
    pub walk_animation: String,
    pub walk_speed_threshold: f32,
    pub run_animation: String,
    pub run_speed_threshold: f32,
}

impl Default for TwinPathAnimationExt {
    fn default() -> Self {
        Self {
            show_trail: false,
            hide_passed: false,
            hide_unpassed: false,
            passed_uv_scale: 1.0,
            unpassed_uv_scale: 1.0,
            trail_alpha: 1.0,
            transparency_mode: 2,
            alpha_mode_name: "combine".to_owned(),
            curve_smooth: 1.0,
            offset: [0.0, 0.0, 0.0],
            up_down_angle: 0.0,
            use_node_rotation: false,
            closed: false,
            movement_tracks_type: "history".to_owned(),
            is_walk_animation: false,
            enable_animation_blending: false,
            idle_animation: String::new(),
            walk_animation: String::new(),
            walk_speed_threshold: 2.0,
            run_animation: String::new(),
            run_speed_threshold: 5.0,
        }
    }
}

/// Extended ShanHaiBi v4.7.14 fields for `LayerAnimation`.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinLayerAnimationExt {
    pub enable: bool,
    pub allow_click: bool,
    pub click_anim_enabled: bool,
    pub floor_bindings: Vec<String>,
    pub pull_distance_xz: [f32; 2],
    pub lift_easing_name: String,
    pub pull_easing_name: String,
    pub push_easing_name: String,
    pub relationship_field: String,
    pub relationship_values: Vec<String>,
}

impl Default for TwinLayerAnimationExt {
    fn default() -> Self {
        Self {
            enable: true,
            allow_click: true,
            click_anim_enabled: true,
            floor_bindings: Vec::new(),
            pull_distance_xz: [0.0, 6.0],
            lift_easing_name: "Cubic.easeIn".to_owned(),
            pull_easing_name: "Cubic.easeOut".to_owned(),
            push_easing_name: "Cubic.easeOut".to_owned(),
            relationship_field: String::new(),
            relationship_values: Vec::new(),
        }
    }
}

/// Extended ShanHaiBi v4.7.14 fields for `ExplodeAnimation`.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinExplodeAnimationExt {
    pub fragment_bindings: Vec<String>,
    pub explode_easing_name: String,
    pub gather_easing_name: String,
}

impl Default for TwinExplodeAnimationExt {
    fn default() -> Self {
        Self {
            fragment_bindings: Vec::new(),
            explode_easing_name: "none".to_owned(),
            gather_easing_name: "none".to_owned(),
        }
    }
}

/// Extended ShanHaiBi v4.7.14 fields for `CarouselAnimation`.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct TwinCarouselAnimationExt {
    pub switch_perspective: bool,
    pub select_camera_id: Option<String>,
    pub groups: Vec<TwinCarouselGroup>,
}

/// Extended ShanHaiBi v4.7.14 fields for `ParticleSystem` (manager & child particle).
#[derive(Debug, Clone, PartialEq)]
pub struct TwinParticleSystemExt {
    /// `0 = manager`, `1 = particle`, `2 = particle-data`.
    pub particle_role: u8,
    pub emitting: bool,
    pub follow_mesh_id: Option<String>,
    /// `0 = per-second`, `1 = only-once`.
    pub emit_mode: u8,
    pub manual_emit_count: u32,
    pub noise_strength: [f32; 3],
    pub min_scale: [f32; 2],
    pub max_scale: [f32; 2],
    pub sprite_cell: [f32; 2],
    pub cone_angle: f32,
    pub cone_radius: f32,
    pub cone_radius_range: f32,
    pub cone_height_range: f32,
    pub emit_from_spawn_point_only: bool,
    pub direction_randomizer: f32,
    pub pre_warm_cycles: u32,
    pub min_initial_rotation: f32,
    pub max_initial_rotation: f32,
    pub is_billboard_based: bool,
    pub billboard_mode: String,
    pub fluid_color: String,
    pub color_dead: String,
}

impl Default for TwinParticleSystemExt {
    fn default() -> Self {
        Self {
            particle_role: 0,
            emitting: true,
            follow_mesh_id: None,
            emit_mode: 0,
            manual_emit_count: 10,
            noise_strength: [10.0, 10.0, 10.0],
            min_scale: [1.0, 1.0],
            max_scale: [1.0, 1.0],
            sprite_cell: [64.0, 64.0],
            cone_angle: 45.0,
            cone_radius: 1.0,
            cone_radius_range: 1.0,
            cone_height_range: 1.0,
            emit_from_spawn_point_only: false,
            direction_randomizer: 0.0,
            pre_warm_cycles: 0,
            min_initial_rotation: 0.0,
            max_initial_rotation: 0.0,
            is_billboard_based: true,
            billboard_mode: "always".to_owned(),
            fluid_color: "#D0D2D7".to_owned(),
            color_dead: "#00000000".to_owned(),
        }
    }
}

/// Strongly-typed node payload covering all 30 [`TwinNodeKind`] variants.
#[derive(Debug, Clone, PartialEq)]
pub enum TwinNodePayload {
    TransformGroup {
        kit_piece_type: Option<String>,
        collapsed: bool,
    },
    GltfModel {
        model_url: String,
        show_sub_elements: bool,
        clipping_enabled: bool,
        clipping_normal: [f32; 3],
        clipping_distance: f32,
        animation_clips: Vec<String>,
        active_clip: Option<String>,
    },
    Primitive {
        shape: TwinPrimitiveShape,
        radius: f32,
        hemisphere_ratio: f32,
        width: f32,
        height: f32,
        depth: f32,
        subdivisions: u32,
        polygon_points: Vec<[f32; 2]>,
        use_independent_origin: bool,
        follow_path_rotation: bool,
        receive_decals: bool,
        face_camera: TwinFaceCameraMode,
        skip_shallow_water: bool,
        use_vertex_colors: bool,
        alpha_index: i32,
        reflection_thickness: f32,
        vr_ground: bool,
        heat_distortion: bool,
        is_room: bool,
        clipping_target_id: Option<String>,
    },
    InstancedMesh {
        source_model_url: String,
        instances: Vec<TwinTransform3d>,
        lod_distance: f32,
    },
    ParametricLine {
        line_kind: TwinLineKind,
        points: Vec<[f32; 3]>,
        segments: Vec<TwinLineSegment>,
        color: String,
        width: f32,
        dash_size: f32,
        gap_size: f32,
    },
    GisImagery {
        provider: TwinGisImageryProvider,
        preset_id: Option<String>,
        url_template: Option<String>,
        wmts_layer: Option<String>,
        wmts_style: Option<String>,
        wmts_tile_matrix_set: Option<String>,
        asset_id: Option<String>,
        projection: TwinGisProjection,
        max_lod: u8,
        level0_tiles_x: u8,
        level0_tiles_y: u8,
        west_deg: f64,
        south_deg: f64,
        east_deg: f64,
        north_deg: f64,
        opacity: f32,
        brightness: f32,
        contrast: f32,
        hue: f32,
        saturation: f32,
        is_test_imagery: bool,
    },
    GisTerrain {
        provider: TwinGisTerrainProvider,
        preset_id: Option<String>,
        url: Option<String>,
        asset_id: Option<String>,
        flatten_zones: Vec<TwinTerrainFlattenZone>,
    },
    Tiles3d {
        tileset_url: String,
        lon_offset: f64,
        lat_offset: f64,
        height_offset: f64,
        opacity: f32,
        exposure: f32,
        independent_lighting: bool,
        env_intensity: f32,
        sun_intensity: f32,
        brightness: f32,
        contrast: f32,
        hue: f32,
        value: f32,
        saturation: f32,
        skip_levels: bool,
        prefer_leaf_tiles: bool,
        preload_hidden: bool,
        image_roughness: f32,
        cache_mb: u32,
        color_rules: Vec<TwinTilesColorRule>,
        monomers: Vec<TwinMonomerZone>,
    },
    GisVector {
        format: TwinGisVectorFormat,
        url: String,
        overlay_color: String,
        clickable: bool,
        selected_color: String,
        decimal_precision: u8,
        height_property: Option<String>,
        show_label: bool,
        label_template: Option<String>,
        disable_depth_test: bool,
        extrude_scale: f32,
    },
    Water {
        water_kind: TwinWaterKind,
        wave_kind: TwinWaterWaveKind,
        size_x: f32,
        size_z: f32,
        subdivisions: u32,
        use_curve: bool,
        points: Vec<[f32; 3]>,
        width_ratio: f32,
        smoothness: f32,
        closed: bool,
        ssr_thickness: f32,
    },
    ShallowWater {
        sim_width: f32,
        sim_length: f32,
        precision: f32,
        update_speed: f32,
        running: bool,
        refraction_color: String,
        scatter_color: String,
        max_transparent_depth: f32,
        foam_enabled: bool,
        outflow_points: Vec<TwinOutflowPoint>,
    },
    Terrain {
        width: f32,
        height: f32,
        subdivisions: u32,
        heightmap_url: Option<String>,
        flatten_zones: Vec<TwinTerrainFlattenZone>,
    },
    VegetationBrush {
        brush_radius: f32,
        density: f32,
        size_min: f32,
        size_max: f32,
        rot_min_deg: f32,
        rot_max_deg: f32,
        lod_distance: f32,
        cull_distance: f32,
        instances: Vec<TwinVegetationInstance>,
    },
    MaterialBrush {
        brush_radius: f32,
        target_material_id: Option<String>,
        strokes: Vec<TwinBrushStroke>,
    },
    Marker {
        marker_key: String,
        simultaneous_select: bool,
        click_to_deselect: bool,
        hide_unselected_on_select: bool,
        position_tween: bool,
        auto_select: TwinAutoSelectMode,
        carousel_interval_sec: f32,
        disable_lighting: bool,
        self_lit: bool,
        lod_distance: f32,
        states: Vec<TwinMarkerState>,
        items: Vec<TwinMarkerItem>,
    },
    Flyline {
        pairs: Vec<TwinFlylinePair>,
        straight: bool,
        thickness: f32,
        y_offset: f32,
        base_texture_url: Option<String>,
        emissive_texture_url: Option<String>,
        uv_speed: f32,
        tessellation: i32,
        emissive_intensity: f32,
        emissive_at_night: bool,
        albedo_color: Option<String>,
        emissive_color: Option<String>,
        uv_direction: Option<String>,
    },
    Fence {
        points: Vec<[f32; 3]>,
        straight: bool,
        height: f32,
        y_offset: f32,
        base_texture_url: Option<String>,
        emissive_texture_url: Option<String>,
        uv_speed: f32,
        has_pipe: bool,
        pipe_radius: f32,
        offset: [f32; 3],
        closed: bool,
        emissive_intensity: f32,
        emissive_at_night: bool,
        pipe_y_offset: f32,
        albedo_color: Option<String>,
        emissive_color: Option<String>,
        uv_direction: Option<String>,
    },
    Pipeline {
        points: Vec<[f32; 3]>,
        radius: f32,
        offset: [f32; 3],
        lod_distance: f32,
        connect_segments: bool,
        base_texture_url: Option<String>,
        alpha_texture_url: Option<String>,
        emissive_texture_url: Option<String>,
        rough_metal_texture_url: Option<String>,
        uv_speed: f32,
        disable_lighting: bool,
        unlit: bool,
        emissive_intensity: f32,
        emissive_at_night: bool,
        metallic: f32,
        albedo_color: Option<String>,
        emissive_color: Option<String>,
    },
    Streamer {
        points: Vec<[f32; 3]>,
        width: f32,
        offset: [f32; 3],
        smoothness: f32,
        speed: f32,
        direction: TwinStreamerDirection,
        texture_url: Option<String>,
        gradient_colors: Vec<String>,
        emissive_intensity: f32,
    },
    Polygon {
        points: Vec<[f32; 3]>,
        curved: bool,
        thickness: f32,
        color: String,
        texture_url: Option<String>,
        offset: [f32; 3],
        outline_color: Option<String>,
        disable_lighting: bool,
        unlit: bool,
    },
    Heatmap {
        mode: TwinHeatmapMode,
        radius: f32,
        intensity: f32,
        precision: f32,
        gradient_colors: Vec<String>,
        max_threshold: f64,
        max_height: f32,
        wireframe: bool,
        alpha_index: i32,
        alpha_mode: TwinAlphaBlendMode,
        points: Vec<TwinHeatmapPoint>,
        render_mode: Option<String>,
        blur: f32,
        divisions: i32,
        bar_size: f32,
        bar_min_height: f32,
        bar_bloom_weight: f32,
        bar_gradient_weight: f32,
        position_offset: [f32; 3],
        rotation_y_offset: f32,
        bump_texture_url: Option<String>,
        opacity_texture_url: Option<String>,
    },
    VideoFusion {
        kind: TwinVideoFusionKind,
        target_node_ids: Vec<String>,
        fov: f32,
        size: [f32; 2],
        near: f32,
        far: f32,
        depth_bias: f32,
        video_url: String,
        alpha: f32,
        alpha_map_url: Option<String>,
        camera_pose: Option<CameraPose>,
        protocol_type: Option<String>,
        hls_url: Option<String>,
        rtsp_url: Option<String>,
        rtsp_transport: Option<String>,
        allow_h265: bool,
        plane_distance: f32,
        back_face_culling: bool,
    },
    MilitaryPlot {
        symbol_kind: String,
        points: Vec<[f32; 3]>,
        color: String,
        fill_color: String,
        stroke_width: f32,
        animated: bool,
        clamp_to_ground: bool,
        solid_height: f32,
        active_outline_color: Option<String>,
    },
    PathAnimation {
        target_node_id: String,
        waypoints: Vec<[f32; 3]>,
        trail_kind: TwinPathTrailKind,
        trail_size: f32,
        passed_texture_url: Option<String>,
        unpassed_texture_url: Option<String>,
        playing: bool,
        loop_anim: bool,
        speed: f32,
        start_frame: f32,
        end_frame: f32,
        ext: Box<TwinPathAnimationExt>,
    },
    LayerAnimation {
        target_building_id: String,
        expand_speed: f32,
        collapse_speed: f32,
        expand_distance: f32,
        select_mode: TwinLayerSelectAnimMode,
        select_speed: f32,
        reset_speed: f32,
        easing: TwinEasingKind,
        select_distance: f32,
        ext: Box<TwinLayerAnimationExt>,
    },
    ExplodeAnimation {
        target_group_id: String,
        explode_speed: f32,
        gather_speed: f32,
        distance_factor: f32,
        ext: Box<TwinExplodeAnimationExt>,
    },
    CarouselAnimation {
        target_node_ids: Vec<String>,
        interval_sec: f32,
        duration_sec: f32,
        loop_anim: bool,
        playing: bool,
        ext: Box<TwinCarouselAnimationExt>,
    },
    ParticleSystem {
        use_gpu: bool,
        capacity: u32,
        texture_url: Option<String>,
        update_speed: f32,
        gravity: [f32; 3],
        blend_mode: TwinAlphaBlendMode,
        emitter_shape: TwinEmitterShape,
        emit_rate: u32,
        min_power: f32,
        max_power: f32,
        min_size: f32,
        max_size: f32,
        min_life: f32,
        max_life: f32,
        color_start: String,
        color_end: String,
        fluid_render: bool,
        ext: Box<TwinParticleSystemExt>,
    },
    SpotLight {
        enabled: bool,
        night_only: bool,
        intensity: f32,
        volumetric_god_ray: bool,
        shadow_strength: f32,
        color: String,
        range_m: f32,
        light_radius: f32,
        cone_radius: f32,
        direction: [f32; 3],
    },
    PointLight {
        enabled: bool,
        night_only: bool,
        intensity: f32,
        volumetric_god_ray: bool,
        shadow_strength: f32,
        color: String,
        range_m: f32,
    },
    VolumetricCloud {
        enabled: bool,
        cloud_speed: f32,
        cloud_density: f32,
        cloud_scale: f32,
        cloud_color: String,
    },
    Panorama {
        enabled: bool,
        texture_mode: String,
        media_type: String,
        preset_id: String,
        texture_url: Option<String>,
        video_url: Option<String>,
        cube_faces: [Option<String>; 6],
        panorama_color: String,
        skybox_color: String,
        intensity: f32,
        follow_camera_id: Option<String>,
        allow_pick: bool,
    },
}

/// Typed value entry for extensible / kit-bridged properties without JSON.
#[derive(Debug, Clone, PartialEq)]
pub enum TwinPropValue {
    Bool(bool),
    Int(i64),
    Float(f64),
    Str(String),
    Vec3([f32; 3]),
    StrList(Vec<String>),
    FloatList(Vec<f64>),
}

/// Per-layer 3D extension metadata stored natively on `LayerNode` (`DTCD` `CanvasLayer.node_ext`).
#[derive(Debug, Clone, PartialEq, Default)]
pub struct TwinNodeExt {
    pub node_kind: Option<TwinNodeKind>,
    pub material_id: Option<String>,
    pub payload: Option<TwinNodePayload>,
    pub extra_props: BTreeMap<String, TwinPropValue>,
}

/// Unified 3D scene node supporting all 30 node kinds, typed payload, and extra typed props.
#[derive(Debug, Clone, PartialEq)]
pub struct TwinSceneNode {
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub kind: TwinNodeKind,
    pub visible: bool,
    pub night_only: bool,
    pub selectable: bool,
    pub highlight_on_pick: bool,
    pub highlight_color: Option<String>,
    pub position: [f32; 3],
    pub rotation_deg: [f32; 3],
    pub scale: [f32; 3],
    pub independent_origin: Option<TwinIndependentOrigin>,
    pub material_id: Option<String>,
    pub cast_shadows: bool,
    pub receive_shadows: bool,
    pub opacity: f32,
    pub collision: bool,
    pub popup: Option<TwinNodePopup>,
    pub distance_check: Option<TwinDistanceCheck>,
    pub frustum_check: bool,
    pub children: Vec<String>,
    pub payload: Option<TwinNodePayload>,
    pub extra_props: BTreeMap<String, TwinPropValue>,
    pub physics: Option<TwinPhysicsConfig>,
    pub constraint: Option<TwinConstraintConfig>,
}

impl Default for TwinSceneNode {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: String::new(),
            parent_id: None,
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            night_only: false,
            selectable: true,
            highlight_on_pick: false,
            highlight_color: None,
            position: [0.0, 0.0, 0.0],
            rotation_deg: [0.0, 0.0, 0.0],
            scale: [1.0, 1.0, 1.0],
            independent_origin: None,
            material_id: None,
            cast_shadows: true,
            receive_shadows: true,
            opacity: 1.0,
            collision: false,
            popup: None,
            distance_check: None,
            frustum_check: false,
            children: Vec::new(),
            payload: None,
            extra_props: BTreeMap::new(),
            physics: None,
            constraint: None,
        }
    }
}

/// 3D interaction rule stored on a [`TwinSceneDocument`].
#[derive(Debug, Clone, PartialEq)]
pub struct TwinInteractionRule {
    pub id: String,
    pub name: Option<String>,
    pub enabled: bool,
    pub trigger: String,
    pub target_node_id: Option<String>,
    pub action: String,
    pub target: String,
    pub event_name: Option<String>,
    pub action_payload: Option<String>,
    pub delay_ms: u32,
    pub order: Option<String>,
    pub data_condition_id: Option<String>,
    pub target_state_id: Option<String>,
    pub trigger_threshold: Option<f32>,
}

impl Default for TwinInteractionRule {
    fn default() -> Self {
        Self {
            id: String::new(),
            name: None,
            enabled: true,
            trigger: "objectClick".to_owned(),
            target_node_id: None,
            action: "emit-event".to_owned(),
            target: String::new(),
            event_name: None,
            action_payload: None,
            delay_ms: 0,
            order: None,
            data_condition_id: None,
            target_state_id: None,
            trigger_threshold: None,
        }
    }
}

/// Spatial data binding mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum TwinDataBindingMode {
    #[default]
    Space,
    LonLatAlt,
}

/// Data binding attaching live data sources to a 3D node's transform/properties.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TwinDataBinding {
    pub id: String,
    pub target_node_id: String,
    pub mode: TwinDataBindingMode,
    pub source_id: Option<String>,
    pub field_map: BTreeMap<String, String>,
    pub tween_ms: u32,
    pub micro_script: Option<String>,
}

impl Default for TwinDataBinding {
    fn default() -> Self {
        Self {
            id: String::new(),
            target_node_id: String::new(),
            mode: TwinDataBindingMode::Space,
            source_id: None,
            field_map: BTreeMap::new(),
            tween_ms: 300,
            micro_script: None,
        }
    }
}

/// Script language dialect persisted inside [`TwinExtensionScript::code`] via `@lang:` pragma.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Hash)]
pub enum TwinScriptLanguage {
    /// Legacy browser JavaScript extension script.
    #[default]
    JavaScript,
    /// Cross-platform standard Lua 5.4 script (Wasmoon Web Worker on Web, `mlua` Lua 5.4 on Native).
    Lua54,
}

/// Extension lifecycle script attached to the 3D scene or a specific node.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TwinExtensionScript {
    pub id: String,
    pub target_node_id: Option<String>,
    pub name: String,
    pub enabled: bool,
    pub code: String,
}

impl Default for TwinExtensionScript {
    fn default() -> Self {
        Self {
            id: String::new(),
            target_node_id: None,
            name: String::new(),
            enabled: true,
            code: String::new(),
        }
    }
}

impl TwinExtensionScript {
    /// Detects the script language from leading `@lang:` pragma comments (`-- @lang: lua54` or
    /// `// @lang: lua54`). Defaults to [`TwinScriptLanguage::JavaScript`] when omitted.
    #[must_use]
    pub fn language(&self) -> TwinScriptLanguage {
        detect_extension_script_language(&self.code)
    }

    /// Returns `true` when this script targets the unified Lua 5.4 cross-platform runtime.
    #[must_use]
    pub fn is_lua54(&self) -> bool {
        self.language() == TwinScriptLanguage::Lua54
    }

    /// Returns the script body with leading `@lang:`, `@hook:`, and `@settings:` pragma lines removed.
    #[must_use]
    pub fn body_without_pragmas(&self) -> String {
        strip_extension_script_pragmas(&self.code)
    }
}

/// Detects [`TwinScriptLanguage`] from leading `-- @lang:` or `// @lang:` pragma comments.
#[must_use]
pub fn detect_extension_script_language(code: &str) -> TwinScriptLanguage {
    let code = code.strip_prefix('\u{feff}').unwrap_or(code);
    for line in code.lines().take(12) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let rest = if let Some(after) = trimmed.strip_prefix("--") {
            after.trim()
        } else if let Some(after) = trimmed.strip_prefix("//") {
            after.trim()
        } else {
            break;
        };
        if rest.len() >= 6 && rest.is_char_boundary(6) && rest[..6].eq_ignore_ascii_case("@lang:") {
            let token = rest[6..].trim().to_ascii_lowercase();
            if matches!(token.as_str(), "lua" | "lua54" | "lua5.4") {
                return TwinScriptLanguage::Lua54;
            }
            if matches!(token.as_str(), "js" | "javascript") {
                return TwinScriptLanguage::JavaScript;
            }
        }
    }
    TwinScriptLanguage::JavaScript
}

/// Strips leading `@lang:`, `@hook:`, and `@settings:` pragma comments (`--` or `//`).
#[must_use]
pub fn strip_extension_script_pragmas(code: &str) -> String {
    let code = code.strip_prefix('\u{feff}').unwrap_or(code);
    let mut lines = code.lines().peekable();
    while let Some(line) = lines.peek() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            lines.next();
            continue;
        }
        let comment = trimmed
            .strip_prefix("--")
            .or_else(|| trimmed.strip_prefix("//"))
            .map(str::trim);
        let is_pragma = comment.is_some_and(|c| {
            let lower = c.to_ascii_lowercase();
            lower.starts_with("@lang:")
                || lower.starts_with("@hook:")
                || lower.starts_with("@settings:")
        });
        if is_pragma {
            lines.next();
        } else {
            break;
        }
    }
    lines.collect::<Vec<_>>().join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constructs_v2_scene_with_defaults_and_typed_node_payload() {
        let doc = TwinSceneDocument {
            nodes: vec![TwinSceneNode {
                id: "n1".to_owned(),
                name: "主塔".to_owned(),
                kind: TwinNodeKind::GltfModel,
                payload: Some(TwinNodePayload::GltfModel {
                    model_url: "/api/project-assets/tower.glb".to_owned(),
                    show_sub_elements: true,
                    clipping_enabled: true,
                    clipping_normal: [0.0, 1.0, 0.0],
                    clipping_distance: 2.5,
                    animation_clips: vec!["Idle".to_owned()],
                    active_clip: Some("Idle".to_owned()),
                }),
                extra_props: BTreeMap::from([(
                    "kitPieceType".to_owned(),
                    TwinPropValue::Str("gltf".to_owned()),
                )]),
                ..TwinSceneNode::default()
            }],
            ..TwinSceneDocument::default()
        };
        assert_eq!(doc.schema_version, 2);
        assert_eq!(doc.scene_settings.quality.msaa_samples, 4);
        assert_eq!(doc.sky.sun.cascades, 3);
        assert_eq!(doc.nodes.len(), 1);
    }

    #[test]
    fn clamps_web_mercator_latitude_to_85_deg() {
        assert_eq!(clamp_web_mercator_lat(90.0), 85.0);
        assert_eq!(clamp_web_mercator_lat(-90.0), -85.0);
        assert_eq!(clamp_web_mercator_lat(30.28), 30.28);
        assert_eq!(clamp_web_mercator_lat(f64::NAN), 0.0);
        assert_eq!(clamp_web_mercator_lat(f64::INFINITY), 0.0);
    }

    #[test]
    fn computes_enu_origin_and_local_distances_in_meters() {
        assert_eq!(
            enu_origin_distance_m(120.0, 30.28, 10.0, 120.0, 30.28, 10.0),
            0.0
        );
        assert_eq!(
            enu_origin_distance_m(f64::NAN, 30.28, 0.0, 120.0, 30.28, 0.0),
            0.0
        );
        let d_north = enu_origin_distance_m(120.0, 30.29, 0.0, 120.0, 30.28, 0.0);
        assert!(d_north > 1_050.0 && d_north < 1_150.0, "d_north={d_north}");
        let d_up = enu_origin_distance_m(120.0, 30.28, 1_000.0, 120.0, 30.28, 0.0);
        assert!((d_up - 1_000.0).abs() < 1e-6, "d_up={d_up}");

        assert_eq!(local_origin_distance_m([3.0, 4.0, 0.0]), 5.0);
        assert_eq!(local_origin_distance_m([f32::NAN, 0.0, 0.0]), 0.0);
    }

    #[test]
    fn detects_extension_script_language_and_strips_pragmas() {
        let lua_script = TwinExtensionScript {
            id: "s1".to_owned(),
            target_node_id: Some("pump_1".to_owned()),
            name: "泵告警".to_owned(),
            enabled: true,
            code: "-- @lang: lua54\n-- @hook: update\n-- @settings: {\"threshold\":80}\nfunction on_tick(s)\nend\n".to_owned(),
        };
        assert_eq!(lua_script.language(), TwinScriptLanguage::Lua54);
        assert!(lua_script.is_lua54());
        assert_eq!(
            lua_script.body_without_pragmas(),
            "function on_tick(s)\nend"
        );

        let js_script = TwinExtensionScript {
            id: "s2".to_owned(),
            code: "// @hook: mounted\nconst x = 1;".to_owned(),
            ..TwinExtensionScript::default()
        };
        assert_eq!(js_script.language(), TwinScriptLanguage::JavaScript);
        assert!(!js_script.is_lua54());
        assert_eq!(js_script.body_without_pragmas(), "const x = 1;");

        // Mixed-case header pragma and UTF-8 BOM must be recognized cleanly.
        let bom_lua = TwinExtensionScript {
            id: "s3".to_owned(),
            code: "\u{feff}-- @Lang: LUA5.4\nfunction on_tick() end".to_owned(),
            ..TwinExtensionScript::default()
        };
        assert_eq!(bom_lua.language(), TwinScriptLanguage::Lua54);
        assert_eq!(bom_lua.body_without_pragmas(), "function on_tick() end");

        // Mid-file comments inside JS code must NOT flip language to Lua 5.4.
        let mid_js = TwinExtensionScript {
            id: "s4".to_owned(),
            code: "const msg = 'hi';\n// @lang: lua54\nconsole.log(msg);".to_owned(),
            ..TwinExtensionScript::default()
        };
        assert_eq!(mid_js.language(), TwinScriptLanguage::JavaScript);
    }
}
