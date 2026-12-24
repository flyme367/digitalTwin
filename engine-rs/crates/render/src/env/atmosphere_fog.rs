//! Atmospheric scattering (`Atmosphere` on WebGPU / `ProceduralSkyDome` on WebGL2),
//! dual height `DistanceFog`, WebGPU `VolumetricFog`, volumetric clouds, god rays,
//! and localized `VolumetricCloud` material (`F6.3`–`F6.5`, `F7.1`–`F7.3`).

#[cfg(feature = "webgpu")]
use bevy::{
    camera::visibility::RenderLayers,
    light::{
        Atmosphere, AtmosphereEnvironmentMapLight, FogVolume, SunDisk, VolumetricFog,
        atmosphere::{Falloff, PhaseFunction, ScatteringMedium, ScatteringTerm},
    },
    pbr::{AtmosphereMode, AtmosphereSettings},
};
use bevy::{
    mesh::MeshVertexBufferLayoutRef,
    pbr::{DistanceFog, FogFalloff, MaterialPipeline, MaterialPipelineKey},
    platform::collections::HashMap,
    prelude::*,
    render::{
        RenderApp,
        extract_component::ExtractComponent,
        render_resource::{
            AsBindGroup, RenderPipelineDescriptor, ShaderType, SpecializedMeshPipelineError,
        },
        sync_component::SyncComponent,
    },
    shader::ShaderRef,
};
use digitaltwin_scene::{
    TwinAtmosphereSettings, TwinCloudQuality, TwinExposureMode, TwinFogSettings, TwinSkySettings,
    TwinSkyType,
};

#[cfg(feature = "webgpu")]
use crate::postfx::compute_auto_exposure_lighting_scale;
use crate::postfx::{
    DepthSamplingMode, SceneRuntimeClock, compute_solar_lighting, compute_true_sun_direction,
    parse_hex_color,
};

use super::sky_ibl::SKY_CLOUDS_SHADER_HANDLE;
use super::weather_birds::SlotSurfaceModifiers;

/// Main-world component on `Camera3d` driving `env_sky_overlay_pass` (`sky_clouds.wgsl`).
#[derive(Component, Clone, Debug)]
pub struct EnvSkyRenderSettings {
    /// Packed GPU uniform uploaded to `sky_clouds.wgsl` (`ENV_POSTPROCESS_PASS`).
    pub uniform: EnvSkyUniform,
    /// Optional cloud density map texture handle (falls back to 1x1 white).
    pub cloud_map_image: Handle<Image>,
    /// Depth sampling mode matching `PostFxRenderSettings` WebGL2 MSAA safety.
    pub depth_mode: DepthSamplingMode,
}

impl SyncComponent<RenderApp> for EnvSkyRenderSettings {
    type Target = (Self, EnvSkyUniform);
}

impl ExtractComponent<RenderApp> for EnvSkyRenderSettings {
    type QueryData = &'static Self;
    type QueryFilter = With<Camera3d>;
    type Out = (Self, EnvSkyUniform);

    fn extract_component(
        item: bevy::ecs::query::QueryItem<'_, '_, Self::QueryData>,
    ) -> Option<Self::Out> {
        Some((item.clone(), item.uniform))
    }
}

impl Default for EnvSkyRenderSettings {
    fn default() -> Self {
        Self {
            uniform: EnvSkyUniform::default(),
            cloud_map_image: Handle::default(),
            depth_mode: DepthSamplingMode::None,
        }
    }
}

/// 16-byte aligned uniform buffer for `ENV_POSTPROCESS_PASS` in `sky_clouds.wgsl`.
#[derive(Component, ShaderType, Clone, Copy, Debug, PartialEq)]
pub struct EnvSkyUniform {
    /// `(clouds_enabled, steps, coverage, density)`.
    pub cloud_params: Vec4,
    /// `(altitude_m, thickness_m, repeat, erosion_strength)`.
    pub cloud_shape: Vec4,
    /// `(r, g, b, erosion_repeat)`.
    pub cloud_color: Vec4,
    /// `(scatter_r, scatter_g, scatter_b, cloud_shadow)`.
    pub cloud_scatter: Vec4,
    /// `(wind_x, wind_z, cirrus_ratio, cirrus_density)`.
    pub wind_and_cirrus: Vec4,
    /// `(god_rays_enabled, intensity, max_brightness, lens_flare_intensity)`.
    pub god_ray_params: Vec4,
    /// `(tint_r, tint_g, tint_b, time_sec)`.
    pub god_ray_color: Vec4,
    /// `(sun_dir_x, sun_dir_y, sun_dir_z, use_cloud_map)`.
    pub sun_dir_and_map: Vec4,
    /// `(is_night, cirrus_type, quality_scale, depth_available)`.
    pub flags: Vec4,
}

impl Default for EnvSkyUniform {
    fn default() -> Self {
        Self {
            cloud_params: Vec4::ZERO,
            cloud_shape: Vec4::new(1_500.0, 800.0, 1.0, 0.35),
            cloud_color: Vec4::new(1.0, 1.0, 1.0, 4.0),
            cloud_scatter: Vec4::new(0.78, 0.85, 0.94, 0.0),
            wind_and_cirrus: Vec4::ZERO,
            god_ray_params: Vec4::ZERO,
            god_ray_color: Vec4::new(1.0, 0.96, 0.86, 0.0),
            sun_dir_and_map: Vec4::new(0.4, 0.7, 0.4, 0.0),
            flags: Vec4::new(0.0, 0.0, 1.0, 0.0),
        }
    }
}

/// GPU uniform for localized `TwinNodeKind::VolumetricCloud` entities.
#[derive(ShaderType, Clone, Copy, Debug, PartialEq)]
pub struct LocalizedCloudUniform {
    /// Linear RGBA tint color.
    pub color: Vec4,
    /// `(speed, density, scale, time_sec)`.
    pub params: Vec4,
}

/// Custom shader material for localized `TwinNodeKind::VolumetricCloud` nodes.
#[derive(Asset, TypePath, AsBindGroup, Debug, Clone)]
pub struct LocalizedCloudMaterial {
    /// Packed uniform read by `LOCAL_CLOUD_PASS` in `sky_clouds.wgsl`.
    #[uniform(0)]
    pub uniforms: LocalizedCloudUniform,
}

impl Material for LocalizedCloudMaterial {
    fn fragment_shader() -> ShaderRef {
        SKY_CLOUDS_SHADER_HANDLE.into()
    }

    fn alpha_mode(&self) -> AlphaMode {
        AlphaMode::Blend
    }

    fn enable_prepass() -> bool {
        false
    }

    fn enable_shadows() -> bool {
        false
    }

    fn specialize(
        _pipeline: &MaterialPipeline,
        descriptor: &mut RenderPipelineDescriptor,
        _layout: &MeshVertexBufferLayoutRef,
        _key: MaterialPipelineKey<Self>,
    ) -> Result<(), SpecializedMeshPipelineError> {
        descriptor.primitive.cull_mode = None;
        if let Some(frag) = descriptor.fragment.as_mut() {
            frag.shader_defs.push("LOCAL_CLOUD_PASS".into());
        }
        Ok(())
    }
}

/// Marker on the per-slot WebGPU `Atmosphere` planet entity.
#[derive(Component)]
pub struct SlotAtmosphereEntity {
    /// Canvas slot index.
    pub slot: usize,
}

/// Marker on the per-slot WebGPU `FogVolume` entity.
#[derive(Component)]
pub struct SlotFogVolumeEntity {
    /// Canvas slot index.
    pub slot: usize,
}

#[cfg(feature = "webgpu")]
#[derive(Debug, Clone, PartialEq, Eq)]
struct CachedSlotAtmosphere {
    atmo_entity: Entity,
    medium_id: bevy::asset::AssetId<ScatteringMedium>,
    ground_albedo_bits: [u32; 3],
    cam_entity: Entity,
    aerial_perspective: bool,
    atmo_env_intensity_bits: Option<u32>,
    key_light_sun_disk: Option<(Entity, bool)>,
}

/// Cached per-slot atmosphere medium handle + last settings snapshot.
#[derive(Resource, Default)]
pub struct AtmosphereRuntimeState {
    #[cfg(feature = "webgpu")]
    slot_media: HashMap<usize, (TwinAtmosphereSettings, Handle<ScatteringMedium>)>,
    #[cfg(feature = "webgpu")]
    cached_atmo: HashMap<usize, CachedSlotAtmosphere>,
    #[cfg(feature = "webgpu")]
    cached_vol_fog: HashMap<usize, (Entity, Option<(Entity, u64)>)>,
    cached_dist_fog: HashMap<usize, (Entity, Option<u64>)>,
    cached_overlay: HashMap<usize, (Entity, u64)>,
    /// Tracks slots with active WebGPU `Atmosphere`.
    pub active_slots: HashMap<usize, bool>,
    /// Uploaded 2D cloud density map textures keyed by asset URL.
    pub cloud_maps: HashMap<String, Handle<Image>>,
}

/// Computes effective Bevy [`DistanceFog`] from primary + secondary height fog parameters.
#[must_use]
pub fn compute_distance_fog(
    fog: &TwinFogSettings,
    sky: &TwinSkySettings,
    cam_y: f32,
    sun_dir: Vec3,
    sun_color: Color,
    is_night: bool,
) -> Option<DistanceFog> {
    if !fog.enabled {
        return None;
    }

    let max_alt = if fog.max_view_altitude_m.is_finite() {
        fog.max_view_altitude_m.max(10.0)
    } else {
        65_536.0
    };
    let alt_fade = if cam_y > max_alt {
        (1.0 - (cam_y - max_alt) / (max_alt * 0.25 + 100.0)).clamp(0.0, 1.0)
    } else {
        1.0
    };

    let h1 = (cam_y - fog.height_offset).max(0.0);
    let falloff1 = if fog.height_falloff.is_finite() {
        fog.height_falloff.clamp(0.001, 10.0)
    } else {
        0.2
    };
    let d1 = fog.density.clamp(0.0, 1.0) * (-falloff1 * h1).exp();

    let h2 = (cam_y - fog.secondary_offset).max(0.0);
    let falloff2 = if fog.secondary_falloff.is_finite() {
        fog.secondary_falloff.clamp(0.001, 10.0)
    } else {
        0.2
    };
    let d2 = fog.secondary_density.clamp(0.0, 1.0) * (-falloff2 * h2).exp();

    let max_opacity = if fog.max_opacity.is_finite() {
        fog.max_opacity.clamp(0.0, 1.0)
    } else {
        1.0
    };
    let eff_density = ((d1 + d2) * max_opacity * alt_fade).clamp(0.0, 1.0);

    let start = if fog.start_distance.is_finite() {
        fog.start_distance.max(0.0)
    } else {
        0.0
    };
    let end = if fog.end_distance.is_finite() {
        fog.end_distance.max(start)
    } else {
        start.max(2_000.0)
    };

    let base_color = parse_hex_color(&fog.color).unwrap_or(Color::srgb(0.62, 0.71, 0.80));
    let base_s = base_color.to_srgba();
    let base_luma = base_s.red * 0.2126 + base_s.green * 0.7152 + base_s.blue * 0.0722;

    // Official ShanHaiBi spec: when `颜色受大气影响` is checked, default black fog uses the sky
    // atmosphere tint directly and non-black fog color overlays on top of it; when unchecked,
    // `fog.color` is used directly without atmosphere override.
    let atmo_tint = if is_night {
        Color::srgb(0.08, 0.11, 0.18)
    } else {
        let day_elev = sun_dir.y.clamp(0.0, 1.0);
        Color::srgb(
            0.52 + 0.22 * day_elev,
            0.64 + 0.18 * day_elev,
            0.78 + 0.12 * day_elev,
        )
    };
    let color = if fog.affect_by_atmosphere {
        let atmo_s = atmo_tint.to_srgba();
        if base_luma < 0.02 {
            Color::srgba(atmo_s.red, atmo_s.green, atmo_s.blue, max_opacity)
        } else {
            Color::srgba(
                (atmo_s.red * 0.55 + base_s.red * 0.65).clamp(0.0, 1.0),
                (atmo_s.green * 0.55 + base_s.green * 0.65).clamp(0.0, 1.0),
                (atmo_s.blue * 0.55 + base_s.blue * 0.65).clamp(0.0, 1.0),
                max_opacity,
            )
        }
    } else {
        base_color.with_alpha(max_opacity)
    };

    let (directional_light_color, directional_light_exponent) = if fog.affect_by_sun && !is_night {
        let scatter_start = if fog.sun_scatter_start.is_finite() {
            fog.sun_scatter_start.max(0.0)
        } else {
            0.0
        };
        let scatter_start_atten = (1.0 / (1.0 + scatter_start * 0.001)).clamp(0.15, 1.0);
        (
            sun_color.with_alpha((0.45 * max_opacity * scatter_start_atten).clamp(0.0, 1.0)),
            fog.sun_scatter_exponent.clamp(2.0, 64.0),
        )
    } else {
        (Color::NONE, 8.0)
    };

    let falloff = if eff_density <= 0.000_2 {
        // Official ShanHaiBi spec: `消失距离 = 0` disables cutoff; with zero primary & secondary
        // height fog density and no cutoff distance, suppress distance fog completely.
        if fog.end_distance <= 0.0 {
            return None;
        }
        FogFalloff::Linear { start, end }
    } else {
        // Scale density cleanly while respecting `start_distance` and finite `end_distance` cutoff.
        let dist_scale = if start > 1.0 {
            (1.0 / (1.0 + start * 0.002)).clamp(0.25, 1.0)
        } else {
            1.0
        };
        let cutoff_scale = if fog.end_distance.is_finite() && fog.end_distance > 0.0 {
            let span = (end - start).max(1.0);
            (span / (span + 400.0)).clamp(0.15, 1.0)
        } else {
            1.0
        };
        let ext = (eff_density * 0.55 * dist_scale * cutoff_scale).clamp(0.0, 0.08);
        let inscat = if sky.atmosphere.aerial_perspective {
            ext * 0.92
        } else {
            ext * 0.7
        };
        FogFalloff::Atmospheric {
            extinction: Vec3::splat(ext),
            inscattering: Vec3::splat(inscat),
        }
    };

    Some(DistanceFog {
        color,
        directional_light_color,
        directional_light_exponent,
        falloff,
    })
}

/// Builds a [`EnvSkyRenderSettings`] component for the camera's volumetric clouds & radial god rays.
#[must_use]
pub fn build_env_sky_render_settings(
    sky: &TwinSkySettings,
    sun_dir: Vec3,
    wind_vec: Vec2,
    is_night: bool,
    time_sec: f32,
    depth_mode: DepthSamplingMode,
    cloud_map_image: Handle<Image>,
) -> EnvSkyRenderSettings {
    let cl = &sky.clouds;
    let clouds_enabled = cl.enabled && sky.sky_type == TwinSkyType::Dynamic;
    let quality_scale = match cl.quality {
        TwinCloudQuality::Low => 0.25,
        TwinCloudQuality::Medium => 0.5,
        TwinCloudQuality::High => 1.0,
    };
    let light_step_factor = (f32::from(cl.light_steps.clamp(1, 32)) / 6.0).clamp(0.5, 1.5);
    let steps = (f32::from(cl.primary_steps.clamp(8, 1024)) * quality_scale * light_step_factor)
        .round()
        .clamp(6.0, 48.0);

    let cloud_wind = if cl.independent_wind {
        let rad = cl.wind_dir_deg.to_radians();
        let spd = cl.wind_speed_kmh.clamp(0.0, 500.0) * (1000.0 / 3600.0);
        Vec2::new(rad.sin(), rad.cos()) * spd
    } else {
        wind_vec
    };

    let c_col = parse_hex_color(&cl.color)
        .unwrap_or(Color::WHITE)
        .to_linear();
    let s_col = parse_hex_color(&cl.scatter_color)
        .unwrap_or(Color::BLACK)
        .to_linear();
    let s_luma = s_col.red * 0.2126 + s_col.green * 0.7152 + s_col.blue * 0.0722;
    let has_custom_scatter = s_luma >= 0.01;
    let scatter_rgb = if has_custom_scatter {
        Vec3::new(s_col.red, s_col.green, s_col.blue)
    } else {
        Vec3::new(0.78, 0.85, 0.94)
    };
    // Official ShanHaiBi spec: when `云层颜色` (`scattering-tint`) is non-black, overlay it on top
    // of the sun/atmosphere-lit cloud albedo so warm sunset ("火烧云") or storm clouds tint cleanly.
    let cloud_lit_rgb = if has_custom_scatter {
        Vec3::new(
            (c_col.red * 0.65 + s_col.red * 0.75).clamp(0.0, 2.0),
            (c_col.green * 0.65 + s_col.green * 0.75).clamp(0.0, 2.0),
            (c_col.blue * 0.65 + s_col.blue * 0.75).clamp(0.0, 2.0),
        )
    } else {
        Vec3::new(c_col.red, c_col.green, c_col.blue)
    };
    let is_simple_control = cl
        .control_mode
        .as_deref()
        .is_some_and(|m| m.eq_ignore_ascii_case("simple"));
    let cloud_type_norm = cl
        .cloud_type
        .as_deref()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let (type_cov_mul, type_dens_mul, type_alt_offset) = match cloud_type_norm.as_str() {
        "stratus" | "layer" | "1" => (1.15, 0.9, -200.0),
        "storm" | "cumulonimbus" | "2" => (1.25, 1.25, -400.0),
        "cirrus" | "thin" | "3" => (0.7, 0.65, 1200.0),
        _ => (1.0, 1.0, 0.0),
    };
    let eff_coverage = (cl.coverage * type_cov_mul).clamp(0.0, 1.0);
    let eff_density = if is_simple_control {
        ((0.22 + eff_coverage * 0.45) * type_dens_mul).clamp(0.05, 1.0)
    } else {
        (cl.density * type_dens_mul).clamp(0.0, 1.5)
    };

    let gr = &sky.sun.god_rays;
    let gr_col = parse_hex_color(&gr.color)
        .unwrap_or(Color::srgb(1.0, 0.96, 0.86))
        .to_linear();

    let cirrus_type_f = match cl.cirrus_type.as_deref() {
        Some("0.5") => 0.5,
        Some("1") => 1.0,
        _ => 0.0,
    };

    let use_cloud_map = !is_simple_control && cl.use_cloud_map && cl.density_map_url.is_some();
    let effective_time_sec = if clouds_enabled || gr.enabled || sky.lens_flare_intensity > 0.001 {
        time_sec
    } else {
        0.0
    };

    EnvSkyRenderSettings {
        uniform: EnvSkyUniform {
            cloud_params: Vec4::new(
                if clouds_enabled { 1.0 } else { 0.0 },
                steps,
                eff_coverage,
                eff_density,
            ),
            cloud_shape: Vec4::new(
                (cl.altitude_m + type_alt_offset).clamp(50.0, 20_000.0),
                cl.thickness_m.clamp(50.0, 20_000.0),
                cl.repeat.clamp(0.25, 16.0),
                cl.erosion_strength.clamp(0.0, 1.0),
            ),
            cloud_color: Vec4::new(
                cloud_lit_rgb.x,
                cloud_lit_rgb.y,
                cloud_lit_rgb.z,
                cl.erosion_repeat.clamp(0.5, 100.0),
            ),
            cloud_scatter: Vec4::new(
                scatter_rgb.x,
                scatter_rgb.y,
                scatter_rgb.z,
                if cl.cast_shadows { 1.0 } else { 0.0 },
            ),
            wind_and_cirrus: Vec4::new(
                cloud_wind.x,
                cloud_wind.y,
                cl.cirrus_ratio.clamp(0.0, 1.0),
                cl.cirrus_density.clamp(0.0, 2.0),
            ),
            god_ray_params: Vec4::new(
                if gr.enabled { 1.0 } else { 0.0 },
                gr.intensity.clamp(0.0, 5.0),
                gr.max_brightness.clamp(0.0, 20.0),
                sky.lens_flare_intensity.clamp(0.0, 1.0),
            ),
            god_ray_color: Vec4::new(gr_col.red, gr_col.green, gr_col.blue, effective_time_sec),
            sun_dir_and_map: Vec4::new(
                sun_dir.x,
                sun_dir.y,
                sun_dir.z,
                if use_cloud_map { 1.0 } else { 0.0 },
            ),
            flags: Vec4::new(
                if is_night { 1.0 } else { 0.0 },
                cirrus_type_f,
                quality_scale,
                if depth_mode != DepthSamplingMode::None {
                    1.0
                } else {
                    0.0
                },
            ),
        },
        cloud_map_image,
        depth_mode,
    }
}

/// Inputs for [`sync_atmosphere_and_fog`].
pub struct AtmosphereFogSyncInput<'a> {
    /// Canvas slot index.
    pub slot: usize,
    /// Active sky settings.
    pub sky: &'a TwinSkySettings,
    /// Active post-process exposure mode (`Manual` vs `BasicAuto` / `HistogramAuto`).
    pub exposure_mode: TwinExposureMode,
    /// True when a 3D viewport is active.
    pub active_3d: bool,
    /// True when the slot renders inside an embedded `SceneView::Board` sub-viewport.
    pub is_embedded_viewport: bool,
    /// True when the slot contains an active volumetric `SpotLight` / `PointLight`.
    pub has_volumetric_light: bool,
    /// True when the slot camera is inside a `room-sky-culling` volume.
    pub sky_culled: bool,
    /// True when `quality.disable_prepass` is set.
    pub disable_prepass: bool,
    /// True when Light-3D performance culling is active.
    pub light3d_active: bool,
    /// True when an HDRI `EnvironmentMapLight` already overrides dynamic sky IBL.
    pub has_hdri_ibl: bool,
    /// True when an active `TwinNodeKind::Panorama` skybox overrides the procedural/dynamic sky.
    pub has_panorama_sky: bool,
    /// Safe depth mode for `env_sky_overlay_pass` (never multisampled on WebGL2 MSAA).
    pub depth_mode: DepthSamplingMode,
    /// Optional cloud map handle (or fallback white image).
    pub cloud_map_image: Handle<Image>,
    /// Camera entity (`Camera3d`).
    pub cam_entity: Entity,
    /// Camera world position.
    pub cam_pos: Vec3,
    /// Key directional light entity (`lights[0]`).
    pub key_light: Option<Entity>,
    /// Weather modifiers for wind & elapsed time.
    pub weather: SlotSurfaceModifiers,
    /// Continuous elapsed time in seconds.
    pub time_sec: f32,
}

/// Resolves WebGPU `VolumetricFog` / `FogVolume` parameters `(color, density_factor, scattering,
/// absorption, volume_extent_m)` from ShanHaiBi `fog` and `atmosphere` settings.
///
/// Official ShanHaiBi spec:
/// - `消光范围` (`volumetric_extinction_range = scale * 500.0`, where `scale` is `0.1..=10.0`)
///   governs how strongly volumetric fog absorbs/scatters light (higher values accentuate god rays).
/// - Near-black `#000000` `体积雾颜色` falls back to atmospheric tint rather than dark smoke.
#[must_use]
pub fn resolve_volumetric_fog_params(
    fog: &TwinFogSettings,
    atmo: &TwinAtmosphereSettings,
    is_night: bool,
) -> (Color, f32, f32, f32, f32, f32) {
    let fallback_col = if is_night {
        Color::srgb(0.14, 0.19, 0.28)
    } else {
        Color::srgb(0.70, 0.80, 0.88)
    };
    let parsed_col = parse_hex_color(&fog.volumetric_color).unwrap_or(fallback_col);
    let ps = parsed_col.to_srgba();
    let luma = ps.red * 0.2126 + ps.green * 0.7152 + ps.blue * 0.0722;
    let vol_color = if luma < 0.02 {
        fallback_col
    } else {
        parsed_col
    };

    let raw_range = if fog.volumetric_extinction_range.is_finite() {
        fog.volumetric_extinction_range.max(1.0)
    } else {
        500.0
    };
    let extinction_scale = (raw_range / 500.0).clamp(0.1, 10.0);
    let base_density = if fog.density.is_finite() {
        fog.density.max(0.004)
    } else {
        0.004
    };
    let density_factor = (base_density * 0.35 * extinction_scale).clamp(0.002, 0.35);
    let absorption = (0.12 * extinction_scale).clamp(0.02, 1.0);
    let scattering = (0.35 * (0.6 + 0.4 * extinction_scale.min(3.0))).clamp(0.15, 0.95);
    let anisotropy = if atmo.anisotropy.is_finite() {
        atmo.anisotropy.clamp(-0.9, 0.95)
    } else {
        0.8
    };
    let volume_extent_m = 2_000.0;
    (
        vol_color,
        density_factor,
        scattering,
        absorption,
        anisotropy,
        volume_extent_m,
    )
}

/// Synchronizes WebGPU `Atmosphere`, `DistanceFog`, WebGPU `VolumetricFog`/`FogVolume`,
/// `EnvSkyRenderSettings`, and localized `LocalizedCloudMaterial` drift animation.
#[allow(clippy::too_many_arguments)]
pub fn sync_atmosphere_and_fog(
    input: AtmosphereFogSyncInput<'_>,
    clock: &SceneRuntimeClock,
    atmo_state: &mut AtmosphereRuntimeState,
    commands: &mut Commands,
    atmo_query: &Query<(Entity, &SlotAtmosphereEntity)>,
    fog_vol_query: &Query<(Entity, &SlotFogVolumeEntity)>,
    #[cfg(feature = "webgpu")] media: &mut Assets<ScatteringMedium>,
    local_clouds: &mut Assets<LocalizedCloudMaterial>,
) -> bool {
    let sky = input.sky;
    let is_webgpu = cfg!(any(feature = "webgpu", not(target_arch = "wasm32")));
    let hour = clock.solar_hour(input.slot);
    let solar = compute_solar_lighting(hour, sky);
    let sun_dir = compute_true_sun_direction(hour, sky.sun.azimuth_deg);
    #[cfg(feature = "webgpu")]
    let auto_secondary_scale = compute_auto_exposure_lighting_scale(input.exposure_mode, sky, hour)
        .map_or(1.0, |(_, scale)| scale);

    // Step localized `VolumetricCloud` material clocks so node clouds drift smoothly every frame.
    for (_, mat) in local_clouds.iter_mut() {
        mat.uniforms.params.w = input.time_sec;
    }

    let atmosphere_active = input.active_3d
        && is_webgpu
        && !input.disable_prepass
        && !input.light3d_active
        && !input.sky_culled
        && !input.has_panorama_sky
        && sky.sky_type == TwinSkyType::Dynamic;
    atmo_state
        .active_slots
        .insert(input.slot, atmosphere_active);

    // 1. WebGPU Native Atmosphere + ScatteringMedium + SunDisk + AtmosphereEnvironmentMapLight.
    #[cfg(feature = "webgpu")]
    {
        let prev_atmo = atmo_state.cached_atmo.get(&input.slot).cloned();
        if atmosphere_active {
            let atmo_cfg = &sky.atmosphere;
            let medium_handle = if let Some((prev_cfg, handle)) =
                atmo_state.slot_media.get(&input.slot)
                && *prev_cfg == *atmo_cfg
            {
                handle.clone()
            } else {
                let medium = build_scattering_medium(atmo_cfg);
                let handle = media.add(medium);
                atmo_state
                    .slot_media
                    .insert(input.slot, (atmo_cfg.clone(), handle.clone()));
                handle
            };

            let raw_ground = parse_hex_color(&atmo_cfg.ground_color)
                .unwrap_or(Color::srgb(0.48, 0.50, 0.53))
                .to_linear();
            let raw_luma =
                raw_ground.red * 0.2126 + raw_ground.green * 0.7152 + raw_ground.blue * 0.0722;
            let ground_col = if raw_luma < 0.04 {
                Color::srgb(0.48, 0.50, 0.53).to_linear()
            } else {
                raw_ground
            };
            let ground_albedo = Vec3::new(ground_col.red, ground_col.green, ground_col.blue);
            let ground_albedo_bits = ground_albedo.to_array().map(f32::to_bits);
            let medium_id = medium_handle.id();

            let existing_atmo = atmo_query
                .iter()
                .find(|(_, a)| a.slot == input.slot)
                .map(|(e, _)| e);
            let atmo_entity = if let Some(e) = existing_atmo {
                let planet_changed = prev_atmo.as_ref().is_none_or(|p| {
                    p.atmo_entity != e
                        || p.medium_id != medium_id
                        || p.ground_albedo_bits != ground_albedo_bits
                });
                if planet_changed {
                    let mut planet = Atmosphere::earth(medium_handle);
                    planet.ground_albedo = ground_albedo;
                    commands.entity(e).insert(planet);
                }
                e
            } else {
                let mut planet = Atmosphere::earth(medium_handle);
                planet.ground_albedo = ground_albedo;
                commands
                    .spawn((
                        planet,
                        Transform::from_translation(-Vec3::Y * 6_360_000.0),
                        RenderLayers::layer(input.slot),
                        SlotAtmosphereEntity { slot: input.slot },
                    ))
                    .id()
            };

            if prev_atmo.as_ref().is_none_or(|p| {
                p.cam_entity != input.cam_entity
                    || p.aerial_perspective != atmo_cfg.aerial_perspective
            }) {
                commands
                    .entity(input.cam_entity)
                    .insert(AtmosphereSettings {
                        aerial_view_lut_max_distance: if atmo_cfg.aerial_perspective {
                            32_000.0
                        } else {
                            0.0
                        },
                        rendering_method: AtmosphereMode::LookupTexture,
                        ..default()
                    });
            }

            let next_env_bits = if !input.has_hdri_ibl
                && sky.ibl.reflection_intensity.is_finite()
                && sky.ibl.reflection_intensity > 0.001
            {
                let multi_scat_gain = 0.65 + 0.35 * atmo_cfg.multi_scattering.clamp(0.0, 2.0);
                let daylight = crate::postfx::quality::daylight_lighting_scale(
                    clock.solar_elevation_rad(input.slot),
                );
                let intensity = (sky.ibl.reflection_intensity.clamp(0.0, 10.0)
                    * 0.78
                    * multi_scat_gain
                    * auto_secondary_scale
                    * daylight)
                    .clamp(0.005, 4.0);
                let bits = intensity.to_bits();
                if prev_atmo.as_ref().is_none_or(|p| {
                    p.cam_entity != input.cam_entity || p.atmo_env_intensity_bits != Some(bits)
                }) {
                    commands
                        .entity(input.cam_entity)
                        .insert(AtmosphereEnvironmentMapLight {
                            intensity,
                            affects_lightmapped_mesh_diffuse: true,
                            size: UVec2::new(64, 64),
                        });
                }
                Some(bits)
            } else {
                if prev_atmo.as_ref().is_none_or(|p| {
                    p.cam_entity != input.cam_entity || p.atmo_env_intensity_bits.is_some()
                }) {
                    commands
                        .entity(input.cam_entity)
                        .remove::<AtmosphereEnvironmentMapLight>();
                }
                None
            };

            let next_sun_disk = input.key_light.map(|key_entity| {
                let show_disk = !solar.is_night && sky.sun.intensity > 0.01 && sky.sun.affect_sky;
                if prev_atmo
                    .as_ref()
                    .is_none_or(|p| p.key_light_sun_disk != Some((key_entity, show_disk)))
                {
                    if show_disk {
                        commands.entity(key_entity).insert(SunDisk::EARTH);
                    } else {
                        commands.entity(key_entity).insert(SunDisk::OFF);
                    }
                }
                (key_entity, show_disk)
            });

            atmo_state.cached_atmo.insert(
                input.slot,
                CachedSlotAtmosphere {
                    atmo_entity,
                    medium_id,
                    ground_albedo_bits,
                    cam_entity: input.cam_entity,
                    aerial_perspective: atmo_cfg.aerial_perspective,
                    atmo_env_intensity_bits: next_env_bits,
                    key_light_sun_disk: next_sun_disk,
                },
            );
        } else {
            for (e, a) in atmo_query.iter() {
                if a.slot == input.slot {
                    commands.entity(e).despawn();
                }
            }
            if prev_atmo.is_some() {
                atmo_state.cached_atmo.remove(&input.slot);
                commands
                    .entity(input.cam_entity)
                    .remove::<(AtmosphereSettings, AtmosphereEnvironmentMapLight)>();
                if let Some(key_entity) = input.key_light {
                    commands.entity(key_entity).remove::<SunDisk>();
                }
            }
        }
    }
    #[cfg(not(feature = "webgpu"))]
    {
        for (e, a) in atmo_query.iter() {
            if a.slot == input.slot {
                commands.entity(e).despawn();
            }
        }
    }

    // 2. Dual Height DistanceFog (both WebGPU & WebGL2).
    let next_dist_fog = if input.active_3d && !input.light3d_active {
        compute_distance_fog(
            &sky.fog,
            sky,
            input.cam_pos.y,
            sun_dir,
            solar.key_color,
            solar.is_night,
        )
    } else {
        None
    };
    let dist_fog_hash = next_dist_fog.as_ref().map(|df| {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        for c in df.color.to_srgba().to_f32_array() {
            c.to_bits().hash(&mut h);
        }
        for c in df.directional_light_color.to_srgba().to_f32_array() {
            c.to_bits().hash(&mut h);
        }
        df.directional_light_exponent.to_bits().hash(&mut h);
        match df.falloff {
            FogFalloff::Linear { start, end } => {
                0_u8.hash(&mut h);
                start.to_bits().hash(&mut h);
                end.to_bits().hash(&mut h);
            }
            FogFalloff::Atmospheric {
                extinction,
                inscattering,
            } => {
                1_u8.hash(&mut h);
                for f in extinction.to_array() {
                    f.to_bits().hash(&mut h);
                }
                for f in inscattering.to_array() {
                    f.to_bits().hash(&mut h);
                }
            }
            FogFalloff::Exponential { density } => {
                2_u8.hash(&mut h);
                density.to_bits().hash(&mut h);
            }
            FogFalloff::ExponentialSquared { density } => {
                3_u8.hash(&mut h);
                density.to_bits().hash(&mut h);
            }
        }
        h.finish()
    });
    let prev_dist_fog = atmo_state.cached_dist_fog.get(&input.slot).copied();
    if prev_dist_fog != Some((input.cam_entity, dist_fog_hash)) {
        if let Some(dist_fog) = next_dist_fog {
            commands.entity(input.cam_entity).insert(dist_fog);
        } else {
            commands.entity(input.cam_entity).remove::<DistanceFog>();
        }
        atmo_state
            .cached_dist_fog
            .insert(input.slot, (input.cam_entity, dist_fog_hash));
    }

    // 3. WebGPU VolumetricFog + FogVolume (ONLY when camera.viewport.is_none() due to Bevy 0.20.1
    //    volumetric_fog/render.rs:424 omitting `set_viewport`).
    let vol_fog_active = is_webgpu
        && input.active_3d
        && !input.light3d_active
        && !input.is_embedded_viewport
        && !input.sky_culled
        && (sky.fog.volumetric_enabled || input.has_volumetric_light);
    #[cfg(feature = "webgpu")]
    {
        let prev_vol = atmo_state.cached_vol_fog.get(&input.slot).cloned();
        if vol_fog_active {
            let (vol_color, density_factor, scattering, absorption, anisotropy, extent) =
                resolve_volumetric_fog_params(&sky.fog, &sky.atmosphere, solar.is_night);
            let existing_fv = fog_vol_query
                .iter()
                .find(|(_, f)| f.slot == input.slot)
                .map(|(e, _)| e);

            let vol_hash = {
                use std::hash::{Hash, Hasher};
                let mut h = std::collections::hash_map::DefaultHasher::new();
                for c in vol_color.to_srgba().to_f32_array() {
                    c.to_bits().hash(&mut h);
                }
                extent.to_bits().hash(&mut h);
                density_factor.to_bits().hash(&mut h);
                scattering.to_bits().hash(&mut h);
                absorption.to_bits().hash(&mut h);
                anisotropy.to_bits().hash(&mut h);
                h.finish()
            };

            if prev_vol.as_ref().is_none_or(|(ce, fv)| {
                *ce != input.cam_entity || *fv != existing_fv.map(|e| (e, vol_hash))
            }) {
                commands.entity(input.cam_entity).insert(VolumetricFog {
                    ambient_color: vol_color,
                    ambient_intensity: 0.22,
                    jitter: 0.5,
                    step_count: 32,
                });
                let vol_bundle = FogVolume {
                    fog_color: vol_color,
                    density_factor,
                    scattering,
                    absorption,
                    scattering_asymmetry: anisotropy,
                    ..default()
                };
                let fv_entity = if let Some(e) = existing_fv {
                    commands
                        .entity(e)
                        .insert((vol_bundle, Transform::from_scale(Vec3::splat(extent * 2.0))));
                    e
                } else {
                    commands
                        .spawn((
                            vol_bundle,
                            Transform::from_scale(Vec3::splat(extent * 2.0)),
                            RenderLayers::layer(input.slot),
                            SlotFogVolumeEntity { slot: input.slot },
                        ))
                        .id()
                };
                atmo_state
                    .cached_vol_fog
                    .insert(input.slot, (input.cam_entity, Some((fv_entity, vol_hash))));
            }
        } else {
            if prev_vol.as_ref().is_some_and(|(_, fv)| fv.is_some()) {
                commands.entity(input.cam_entity).remove::<VolumetricFog>();
            }
            for (e, f) in fog_vol_query.iter() {
                if f.slot == input.slot {
                    commands.entity(e).despawn();
                }
            }
            atmo_state
                .cached_vol_fog
                .insert(input.slot, (input.cam_entity, None));
        }
    }
    #[cfg(not(feature = "webgpu"))]
    {
        let _ = vol_fog_active;
        for (e, f) in fog_vol_query.iter() {
            if f.slot == input.slot {
                commands.entity(e).despawn();
            }
        }
    }

    // 4. Viewport/scissor-safe Volumetric Clouds + Radial God Rays overlay pass (`sky_clouds.wgsl`).
    let mut overlay = build_env_sky_render_settings(
        sky,
        sun_dir,
        input.weather.wind_vec,
        solar.is_night,
        input.time_sec,
        input.depth_mode,
        input.cloud_map_image,
    );
    if !input.active_3d || input.light3d_active || input.sky_culled {
        overlay.uniform.cloud_params.x = 0.0;
        overlay.uniform.god_ray_params.x = 0.0;
        overlay.uniform.god_ray_params.w = 0.0;
    }
    let overlay_hash = {
        use std::hash::{Hash, Hasher};
        let mut h = std::collections::hash_map::DefaultHasher::new();
        let u = &overlay.uniform;
        for v in [
            u.cloud_params,
            u.cloud_shape,
            u.cloud_color,
            u.cloud_scatter,
            u.wind_and_cirrus,
            u.god_ray_params,
            u.god_ray_color,
            u.sun_dir_and_map,
            u.flags,
        ] {
            for f in v.to_array() {
                f.to_bits().hash(&mut h);
            }
        }
        overlay.cloud_map_image.id().hash(&mut h);
        (overlay.depth_mode as u8).hash(&mut h);
        h.finish()
    };
    if atmo_state.cached_overlay.get(&input.slot) != Some(&(input.cam_entity, overlay_hash)) {
        commands.entity(input.cam_entity).insert(overlay);
        atmo_state
            .cached_overlay
            .insert(input.slot, (input.cam_entity, overlay_hash));
    }

    atmosphere_active
}

/// Suppresses fullscreen clouds/god-rays/atmosphere on slots whose camera entered a
/// `room-sky-culling` volume during `Update` (`F9.5`), and restores saved overlay parameters
/// when the slot exits the room volume. Runs in `PostUpdate`.
pub fn sync_room_sky_culling(
    room_culling: Option<Res<crate::models::room_culling::RoomCullingState>>,
    mut saved_overlays: Local<HashMap<Entity, (f32, f32, f32)>>,
    mut atmo_state: Option<ResMut<AtmosphereRuntimeState>>,
    mut commands: Commands,
    mut cameras_q: Query<
        (
            Entity,
            Option<&bevy::camera::visibility::RenderLayers>,
            &mut EnvSkyRenderSettings,
        ),
        With<Camera3d>,
    >,
    atmo_q: Query<(Entity, &SlotAtmosphereEntity)>,
) {
    let Some(rc) = room_culling.as_deref() else {
        return;
    };
    #[cfg(feature = "webgpu")]
    if let Some(state) = atmo_state.as_deref_mut() {
        for slot in &rc.sky_culled_slots {
            state.cached_atmo.remove(slot);
        }
    }
    #[cfg(not(feature = "webgpu"))]
    let _ = &mut atmo_state;
    for (cam_e, layers, mut overlay) in &mut cameras_q {
        let culled = rc.sky_culled_slots.iter().any(|&slot| {
            layers.is_none_or(|rl| {
                rl.intersects(&bevy::camera::visibility::RenderLayers::layer(slot))
            })
        });
        if culled {
            if overlay.uniform.cloud_params.x > 0.0
                || overlay.uniform.god_ray_params.x > 0.0
                || overlay.uniform.god_ray_params.w > 0.0
            {
                saved_overlays.insert(
                    cam_e,
                    (
                        overlay.uniform.cloud_params.x,
                        overlay.uniform.god_ray_params.x,
                        overlay.uniform.god_ray_params.w,
                    ),
                );
            }
            overlay.uniform.cloud_params.x = 0.0;
            overlay.uniform.god_ray_params.x = 0.0;
            overlay.uniform.god_ray_params.w = 0.0;
            #[cfg(feature = "webgpu")]
            commands
                .entity(cam_e)
                .remove::<(AtmosphereSettings, AtmosphereEnvironmentMapLight)>();
            #[cfg(not(feature = "webgpu"))]
            let _ = cam_e;
        } else if let Some((cloud_x, ray_x, flare_w)) = saved_overlays.remove(&cam_e) {
            if overlay.uniform.cloud_params.x == 0.0 {
                overlay.uniform.cloud_params.x = cloud_x;
            }
            if overlay.uniform.god_ray_params.x == 0.0 {
                overlay.uniform.god_ray_params.x = ray_x;
            }
            if overlay.uniform.god_ray_params.w == 0.0 {
                overlay.uniform.god_ray_params.w = flare_w;
            }
        }
    }
    if !rc.sky_culled_slots.is_empty() {
        for (e, slot_atmo) in &atmo_q {
            if rc.sky_culled_slots.contains(&slot_atmo.slot) {
                commands.entity(e).despawn();
            }
        }
    }
}

#[cfg(feature = "webgpu")]
fn resolve_atmosphere_falloff_scales(atmo: &TwinAtmosphereSettings) -> (f32, f32) {
    // Bevy 0.20 `Atmosphere::earth` uses a 60 km atmosphere (`6_420_000 - 6_360_000`);
    // `Falloff::Exponential { scale }` is `scale_height_km / 60.0` (Earth: 8/60 and 1.2/60).
    // ShanHaiBi authors scale heights in km (`rayleigh_exponent = 8.0`, `mie_exponent = 1.2`),
    // while `TwinAtmosphereSettings::default()` uses normalized `1.0`.
    let rayleigh_km = if (atmo.rayleigh_exponent - 1.0).abs() < 1e-4 {
        8.0
    } else {
        atmo.rayleigh_exponent.clamp(0.5, 48.0)
    };
    let mie_km = if (atmo.mie_exponent - 1.0).abs() < 1e-4 {
        1.2
    } else {
        atmo.mie_exponent.clamp(0.1, 12.0)
    };
    (
        (rayleigh_km / 60.0).clamp(0.01, 0.8),
        (mie_km / 60.0).clamp(0.005, 0.4),
    )
}

#[cfg(feature = "webgpu")]
fn build_scattering_medium(atmo: &TwinAtmosphereSettings) -> ScatteringMedium {
    let multi_scat_factor = 0.65 + 0.35 * atmo.multi_scattering.clamp(0.0, 2.0);
    let rayleigh_mul = if atmo.rayleigh_scale <= 0.2 {
        (atmo.rayleigh_scale / 0.0331).clamp(0.0, 10.0)
    } else {
        atmo.rayleigh_scale.clamp(0.0, 10.0)
    } * multi_scat_factor;
    let mie_mul = if atmo.mie_scale <= 0.05 {
        (atmo.mie_scale / 0.003_996).clamp(0.0, 10.0)
    } else {
        atmo.mie_scale.clamp(0.0, 10.0)
    } * multi_scat_factor;
    let mie_abs_mul = if atmo.mie_absorption_scale <= 0.05 {
        (atmo.mie_absorption_scale / 0.004_44).clamp(0.0, 5.0)
    } else {
        atmo.mie_absorption_scale.clamp(0.0, 5.0)
    };
    let (rayleigh_falloff, mie_falloff) = resolve_atmosphere_falloff_scales(atmo);

    ScatteringMedium::new(
        128,
        128,
        [
            ScatteringTerm {
                absorption: Vec3::ZERO,
                scattering: Vec3::new(5.802e-6, 13.558e-6, 33.100e-6) * rayleigh_mul,
                falloff: Falloff::Exponential {
                    scale: rayleigh_falloff,
                },
                phase: PhaseFunction::Rayleigh,
            },
            ScatteringTerm {
                absorption: Vec3::splat(0.444e-6 * mie_abs_mul),
                scattering: Vec3::splat(3.996e-6 * mie_mul),
                falloff: Falloff::Exponential { scale: mie_falloff },
                phase: PhaseFunction::Mie {
                    asymmetry: atmo.anisotropy.clamp(-0.95, 0.95),
                },
            },
            ScatteringTerm {
                absorption: Vec3::new(0.650e-6, 1.881e-6, 0.085e-6),
                scattering: Vec3::ZERO,
                falloff: Falloff::Tent {
                    center: 0.75,
                    width: 0.3,
                },
                phase: PhaseFunction::Isotropic,
            },
        ],
    )
    .with_label("twin_atmosphere_medium")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn distance_fog_clamps_inverted_start_end_and_computes_dual_height_attenuation() {
        let mut sky = TwinSkySettings {
            fog: TwinFogSettings {
                enabled: true,
                density: 0.04,
                height_falloff: 0.5,
                height_offset: 0.0,
                max_opacity: 0.9,
                start_distance: 100.0,
                end_distance: 50.0, // Inverted! Must clamp end >= start.
                secondary_density: 0.02,
                secondary_falloff: 0.25,
                secondary_offset: 10.0,
                ..TwinFogSettings::default()
            },
            ..TwinSkySettings::default()
        };

        let low = compute_distance_fog(&sky.fog, &sky, 0.0, Vec3::Y, Color::WHITE, false)
            .expect("fog enabled");
        let high = compute_distance_fog(&sky.fog, &sky, 12.0, Vec3::Y, Color::WHITE, false)
            .expect("fog enabled");

        let ext_low = match low.falloff {
            FogFalloff::Atmospheric { extinction, .. } => extinction.x,
            other => panic!("expected Atmospheric falloff, got {other:?}"),
        };
        let ext_high = match high.falloff {
            FogFalloff::Atmospheric { extinction, .. } => extinction.x,
            other => panic!("expected Atmospheric falloff, got {other:?}"),
        };
        assert!(
            ext_low > ext_high,
            "ground-level fog ({ext_low}) must exceed high-altitude fog ({ext_high})"
        );

        // Low density linear mode clamps inverted start > end.
        sky.fog.density = 0.0;
        sky.fog.secondary_density = 0.0;
        let linear = compute_distance_fog(&sky.fog, &sky, 0.0, Vec3::Y, Color::WHITE, false)
            .expect("linear fog");
        match linear.falloff {
            FogFalloff::Linear { start, end } => assert!(end >= start),
            other => panic!("expected Linear falloff, got {other:?}"),
        }
    }

    #[test]
    fn cloud_overlay_uniform_scales_steps_by_quality_tier() {
        let mut sky = TwinSkySettings::default();
        sky.clouds.enabled = true;
        sky.clouds.primary_steps = 48;
        sky.clouds.quality = TwinCloudQuality::Low;
        let low = build_env_sky_render_settings(
            &sky,
            Vec3::Y,
            Vec2::ZERO,
            false,
            1.0,
            DepthSamplingMode::None,
            Handle::default(),
        );
        sky.clouds.quality = TwinCloudQuality::High;
        let high = build_env_sky_render_settings(
            &sky,
            Vec3::Y,
            Vec2::ZERO,
            false,
            1.0,
            DepthSamplingMode::SingleSample,
            Handle::default(),
        );

        assert!(low.uniform.cloud_params.y < high.uniform.cloud_params.y);
        assert_eq!(low.uniform.flags.w, 0.0);
        assert_eq!(high.uniform.flags.w, 1.0);
    }

    #[test]
    fn sync_room_sky_culling_suppresses_overlay_and_despawns_sky_dome() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<crate::models::room_culling::RoomCullingState>();
        {
            let mut rc = app
                .world_mut()
                .resource_mut::<crate::models::room_culling::RoomCullingState>();
            rc.sky_culled_slots.insert(0);
        }

        let mut overlay = EnvSkyRenderSettings::default();
        overlay.uniform.cloud_params.x = 1.0;
        overlay.uniform.god_ray_params.x = 1.0;
        overlay.uniform.god_ray_params.w = 1.0;

        let cam_slot0 = app
            .world_mut()
            .spawn((
                Camera3d::default(),
                bevy::camera::visibility::RenderLayers::layer(0),
                overlay,
            ))
            .id();
        let dome_slot0 = app.world_mut().spawn(SlotAtmosphereEntity { slot: 0 }).id();
        let dome_slot1 = app.world_mut().spawn(SlotAtmosphereEntity { slot: 1 }).id();

        app.add_systems(Update, sync_room_sky_culling);
        app.update();

        let culled_overlay = app
            .world()
            .entity(cam_slot0)
            .get::<EnvSkyRenderSettings>()
            .expect("camera overlay present");
        assert_eq!(culled_overlay.uniform.cloud_params.x, 0.0);
        assert_eq!(culled_overlay.uniform.god_ray_params.x, 0.0);
        assert_eq!(culled_overlay.uniform.god_ray_params.w, 0.0);
        assert!(app.world().get_entity(dome_slot0).is_err());
        assert!(app.world().get_entity(dome_slot1).is_ok());

        // Exiting the RoomVolume empties `sky_culled_slots` -> `cloud_params.x` and god rays restore!
        app.world_mut()
            .resource_mut::<crate::models::room_culling::RoomCullingState>()
            .sky_culled_slots
            .clear();
        app.update();

        let restored_overlay = app
            .world()
            .entity(cam_slot0)
            .get::<EnvSkyRenderSettings>()
            .expect("camera overlay present after room exit");
        assert_eq!(restored_overlay.uniform.cloud_params.x, 1.0);
        assert_eq!(restored_overlay.uniform.god_ray_params.x, 1.0);
        assert_eq!(restored_overlay.uniform.god_ray_params.w, 1.0);
    }

    #[test]
    fn static_scene_skips_redundant_atmosphere_and_sun_disk_inserts_and_hides_sun_disk_when_affect_sky_false()
     {
        use bevy::ecs::system::RunSystemOnce;

        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()));
        app.init_resource::<SceneRuntimeClock>();
        app.init_resource::<AtmosphereRuntimeState>();
        app.init_asset::<LocalizedCloudMaterial>();
        #[cfg(feature = "webgpu")]
        app.init_asset::<ScatteringMedium>();

        let cam_e = app.world_mut().spawn(Camera3d::default()).id();
        let key_e = app.world_mut().spawn(DirectionalLight::default()).id();

        let mut sky = TwinSkySettings::default();
        sky.sun.intensity = 5.0;
        sky.sun.affect_sky = false;

        let run_frame =
            |app: &mut App, sky_cfg: TwinSkySettings, time_sec: f32| {
                app.world_mut()
                .run_system_once(
                    move |clock: Res<SceneRuntimeClock>,
                          mut atmo_state: ResMut<AtmosphereRuntimeState>,
                          mut commands: Commands,
                          atmo_q: Query<(Entity, &SlotAtmosphereEntity)>,
                          fv_q: Query<(Entity, &SlotFogVolumeEntity)>,
                          #[cfg(feature = "webgpu")] mut media: ResMut<Assets<ScatteringMedium>>,
                          mut clouds: ResMut<Assets<LocalizedCloudMaterial>>| {
                        sync_atmosphere_and_fog(
                            AtmosphereFogSyncInput {
                                slot: 0,
                                sky: &sky_cfg,
                                exposure_mode: TwinExposureMode::BasicAuto,
                                active_3d: true,
                                is_embedded_viewport: false,
                                has_volumetric_light: false,
                                sky_culled: false,
                                disable_prepass: false,
                                light3d_active: false,
                                has_hdri_ibl: false,
                                has_panorama_sky: false,
                                depth_mode: DepthSamplingMode::None,
                                cloud_map_image: Handle::default(),
                                cam_entity: cam_e,
                                cam_pos: Vec3::new(0.0, 10.0, 10.0),
                                key_light: Some(key_e),
                                weather: SlotSurfaceModifiers::default(),
                                time_sec,
                            },
                            &clock,
                            &mut atmo_state,
                            &mut commands,
                            &atmo_q,
                            &fv_q,
                            #[cfg(feature = "webgpu")]
                            &mut media,
                            &mut clouds,
                        );
                    },
                )
                .expect("sync_atmosphere_and_fog");
            };

        run_frame(&mut app, sky.clone(), 1.0);
        #[cfg(feature = "webgpu")]
        {
            let sun_disk = app
                .world()
                .entity(key_e)
                .get::<SunDisk>()
                .expect("SunDisk attached");
            assert_eq!(sun_disk.intensity, SunDisk::OFF.intensity);
        }

        // Advance frame so Added/Changed ticks clear, then re-run static scene with advancing time_sec.
        app.update();
        run_frame(&mut app, sky, 2.0);
        let changed_overlay = app
            .world_mut()
            .query_filtered::<Entity, Changed<EnvSkyRenderSettings>>()
            .iter(app.world())
            .count();
        assert_eq!(
            changed_overlay, 0,
            "EnvSkyRenderSettings must not re-insert on static frame"
        );
        #[cfg(feature = "webgpu")]
        {
            let changed_atmo_settings = app
                .world_mut()
                .query_filtered::<Entity, Changed<AtmosphereSettings>>()
                .iter(app.world())
                .count();
            let changed_atmo_env = app
                .world_mut()
                .query_filtered::<Entity, Changed<AtmosphereEnvironmentMapLight>>()
                .iter(app.world())
                .count();
            let changed_sun_disk = app
                .world_mut()
                .query_filtered::<Entity, Changed<SunDisk>>()
                .iter(app.world())
                .count();
            assert_eq!(changed_atmo_settings, 0);
            assert_eq!(changed_atmo_env, 0);
            assert_eq!(changed_sun_disk, 0);
        }
    }

    #[cfg(feature = "webgpu")]
    #[test]
    fn earth_atmosphere_falloff_scales_match_bevy_60km_thickness() {
        let shanhaibi = TwinAtmosphereSettings {
            rayleigh_exponent: 8.0,
            mie_exponent: 1.2,
            ..TwinAtmosphereSettings::default()
        };
        let (r_scale, m_scale) = resolve_atmosphere_falloff_scales(&shanhaibi);
        assert!(
            (r_scale - 8.0 / 60.0).abs() < 1e-4,
            "Rayleigh scale must match Earth 8/60 (~0.1333), got {r_scale}"
        );
        assert!(
            (m_scale - 1.2 / 60.0).abs() < 1e-4,
            "Mie scale must match Earth 1.2/60 (~0.0200), got {m_scale}"
        );

        let default_cfg = TwinAtmosphereSettings::default();
        let (r_def, m_def) = resolve_atmosphere_falloff_scales(&default_cfg);
        assert!((r_def - 8.0 / 60.0).abs() < 1e-4);
        assert!((m_def - 1.2 / 60.0).abs() < 1e-4);
    }

    #[test]
    fn zero_cutoff_and_zero_density_disables_distance_fog_and_clouds_honor_scatter_and_cirrus_modes()
     {
        let mut sky = TwinSkySettings::default();
        sky.fog.enabled = true;
        sky.fog.density = 0.0;
        sky.fog.secondary_density = 0.0;
        sky.fog.end_distance = 0.0;
        assert!(
            compute_distance_fog(&sky.fog, &sky, 5.0, Vec3::Y, Color::WHITE, false).is_none(),
            "zero density + end_distance=0 must suppress distance fog"
        );

        sky.clouds.enabled = true;
        sky.clouds.control_mode = Some("simple".to_owned());
        sky.clouds.coverage = 0.8;
        sky.clouds.scatter_color = "#ff5522".to_owned();
        sky.clouds.cirrus_type = Some("1".to_owned());
        let fx = build_env_sky_render_settings(
            &sky,
            Vec3::Y,
            Vec2::ZERO,
            false,
            1.0,
            DepthSamplingMode::None,
            Handle::default(),
        );
        assert!(fx.uniform.cloud_color.x > fx.uniform.cloud_color.z);
        assert!((fx.uniform.flags.y - 1.0).abs() < 1e-4);
        assert!(fx.uniform.cloud_params.w > 0.5);
    }

    #[test]
    fn fog_honors_affect_by_atmosphere_false_sun_scatter_start_and_volumetric_extinction() {
        let mut sky = TwinSkySettings::default();
        sky.fog.enabled = true;
        sky.fog.density = 0.02;
        sky.fog.color = "#080808".to_owned();
        sky.fog.affect_by_atmosphere = false;
        sky.fog.affect_by_sun = true;
        sky.fog.sun_scatter_start = 0.0;

        let direct_near = compute_distance_fog(&sky.fog, &sky, 0.0, Vec3::Y, Color::WHITE, false)
            .expect("fog enabled");
        let direct_s = direct_near.color.to_srgba();
        assert!(
            direct_s.red < 0.1 && direct_s.blue < 0.1,
            "affect_by_atmosphere=false must preserve dark fog color directly without sky override"
        );

        sky.fog.sun_scatter_start = 5_000.0;
        let direct_far = compute_distance_fog(&sky.fog, &sky, 0.0, Vec3::Y, Color::WHITE, false)
            .expect("fog enabled");
        assert!(
            direct_far.directional_light_color.alpha()
                < direct_near.directional_light_color.alpha(),
            "larger sun_scatter_start must attenuate directional inscattering"
        );

        // Volumetric fog: `#000000` falls back to atmospheric tint, and higher extinction_range
        // strengthens absorption & density without collapsing volume extent.
        sky.fog.volumetric_color = "#000000".to_owned();
        sky.fog.volumetric_extinction_range = 100.0; // scale = 0.2
        let (col_lo, dens_lo, scat_lo, abs_lo, _, ext_lo) =
            resolve_volumetric_fog_params(&sky.fog, &sky.atmosphere, false);
        assert!(
            col_lo.to_srgba().blue > 0.5,
            "black volumetric_color must fall back to atmospheric tint"
        );

        sky.fog.volumetric_extinction_range = 3_000.0; // scale = 6.0
        let (_, dens_hi, scat_hi, abs_hi, _, ext_hi) =
            resolve_volumetric_fog_params(&sky.fog, &sky.atmosphere, false);
        assert!(abs_hi > abs_lo && dens_hi > dens_lo && scat_hi > scat_lo);
        assert!((ext_lo - ext_hi).abs() < 1e-3 && ext_lo >= 1_000.0);

        // Nighttime true sun direction goes below horizon so lens flare/god rays never blaze at night.
        let night_sun = compute_true_sun_direction(22.0, 0.0);
        assert!(
            night_sun.y < -0.5,
            "22:00 true sun direction must be well below horizon, got y={}",
            night_sun.y
        );
    }
}
