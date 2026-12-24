//! Dynamic/static sky dome, HDRI `Skybox`, `EnvironmentMapLight` IBL, hemisphere ambient dome,
//! and night stars/lunar phase rendering (`F6.1`, `F6.4`).

use bevy::{
    asset::uuid_handle,
    camera::visibility::RenderLayers,
    core_pipeline::Skybox,
    ecs::query::QueryFilter,
    light::{EnvironmentMapLight, NotShadowCaster, NotShadowReceiver},
    mesh::MeshVertexBufferLayoutRef,
    pbr::{MaterialPipeline, MaterialPipelineKey},
    platform::collections::HashMap,
    prelude::*,
    render::render_resource::{
        AsBindGroup, Face, RenderPipelineDescriptor, ShaderType, SpecializedMeshPipelineError,
    },
    shader::ShaderRef,
};
use digitaltwin_scene::{TwinExposureMode, TwinIblSource, TwinSkySettings, TwinSkyType};

use crate::postfx::quality::daylight_lighting_scale;
use crate::postfx::{
    SceneRuntimeClock, compute_auto_exposure_lighting_scale, compute_solar_lighting,
    compute_true_sun_direction, parse_hex_color,
};

use super::hdr_loader::HdrCubemapRegistry;

/// Internal handle to `sky_clouds.wgsl` shared by sky dome, localized clouds, and overlay pass.
pub const SKY_CLOUDS_SHADER_HANDLE: Handle<Shader> =
    uuid_handle!("7c92a410-1b5f-4c9d-9a77-61e04d2a1901");

/// Marker on the per-slot procedural Rayleigh/Mie + night sky dome sphere.
#[derive(Component)]
pub struct ProceduralSkyDome {
    /// Canvas slot index.
    pub slot: usize,
}

/// GPU uniform driving `ProceduralSkyMaterial` in `sky_clouds.wgsl`.
#[derive(ShaderType, Debug, Clone, Copy, PartialEq)]
pub struct ProceduralSkyUniform {
    /// Zenith RGB + sky alpha (`w`).
    pub zenith_and_alpha: Vec4,
    /// Horizon RGB + static mode flag (`w`: 0=dynamic, 1=static).
    pub horizon_and_static: Vec4,
    /// Ground albedo RGB + sun affect sky flag (`w`).
    pub ground_and_affect: Vec4,
    /// Sun direction (`xyz`, towards sun) + sun intensity (`w`).
    pub sun_dir_and_intensity: Vec4,
    /// Moon direction (`xyz`, towards moon) + lunar phase (`w`, radians).
    pub moon_dir_and_phase: Vec4,
    /// `(starry, moon_scale, night_factor, sky_map_intensity)`.
    pub night_params: Vec4,
    /// `(rayleigh_scale, mie_scale, anisotropy, rayleigh_exponent)`.
    pub atmo_params: Vec4,
}

impl Default for ProceduralSkyUniform {
    fn default() -> Self {
        Self {
            zenith_and_alpha: Vec4::new(0.14, 0.38, 0.78, 1.0),
            horizon_and_static: Vec4::new(0.55, 0.72, 0.90, 0.0),
            ground_and_affect: Vec4::new(0.16, 0.19, 0.23, 1.0),
            sun_dir_and_intensity: Vec4::new(0.4, 0.7, 0.4, 1.0),
            moon_dir_and_phase: Vec4::new(-0.4, 0.6, -0.4, 0.0),
            night_params: Vec4::new(0.7, 1.0, 0.0, 1.0),
            atmo_params: Vec4::new(1.0, 1.0, 0.8, 1.0),
        }
    }
}

/// Analytical Rayleigh/Mie + starry/lunar sky dome material (WebGL2 & night-sky fallback).
#[derive(Asset, TypePath, AsBindGroup, Debug, Clone)]
pub struct ProceduralSkyMaterial {
    /// Uniform parameters packed for `sky_clouds.wgsl`.
    #[uniform(0)]
    pub uniforms: ProceduralSkyUniform,
    /// Whether `sky_alpha < 0.999` requires alpha blending.
    pub transparent: bool,
    /// Whether only night stars and moon should render additively over WebGPU `Atmosphere`.
    pub stars_only: bool,
}

pub(crate) fn configure_procedural_sky_descriptor(descriptor: &mut RenderPipelineDescriptor) {
    descriptor.primitive.cull_mode = Some(Face::Front);
    if let Some(ds) = descriptor.depth_stencil.as_mut() {
        ds.depth_write_enabled = Some(false);
    }
    if let Some(frag) = descriptor.fragment.as_mut() {
        frag.shader_defs.push("SKY_DOME_PASS".into());
    }
}

impl Material for ProceduralSkyMaterial {
    fn fragment_shader() -> ShaderRef {
        SKY_CLOUDS_SHADER_HANDLE.into()
    }

    fn alpha_mode(&self) -> AlphaMode {
        if self.stars_only {
            AlphaMode::Add
        } else if self.transparent {
            AlphaMode::Blend
        } else {
            AlphaMode::Opaque
        }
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
        configure_procedural_sky_descriptor(descriptor);
        Ok(())
    }
}

/// Returns `true` when `ProceduralSkyDome` should be spawned for a slot.
///
/// When WebGPU native `Atmosphere` is active (`native_atmosphere_active`), the dome is suppressed
/// during daytime so it never occludes atmospheric scattering or `SunDisk`, and spawns only at
/// night (`is_night && starry > 0.05`) in additive stars-only mode.
#[must_use]
pub fn should_show_procedural_dome(
    use_skybox: bool,
    native_atmosphere_active: bool,
    is_night: bool,
    starry: f32,
) -> bool {
    !use_skybox && (!native_atmosphere_active || (is_night && starry > 0.05))
}

/// Per-slot sky & IBL runtime metadata (including `allow_pick` / `pick_distance`).
#[derive(Debug, Clone, PartialEq)]
pub struct SlotSkyStatus {
    /// True when an authored HDRI cubemap is driving `Skybox` / `EnvironmentMapLight`.
    pub has_hdri_ibl: bool,
    /// True when `EnvironmentMapLight` is attached on `Camera3d`.
    pub env_map_active: bool,
    /// True when sky picking is enabled (`allow_pick`).
    pub allow_pick: bool,
    /// Configured sky pick distance in meters (`pick_distance`).
    pub pick_distance: f32,
}

impl Default for SlotSkyStatus {
    fn default() -> Self {
        Self {
            has_hdri_ibl: false,
            env_map_active: false,
            allow_pick: false,
            pick_distance: 200.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CachedEnvMapKey {
    diffuse_id: bevy::asset::AssetId<Image>,
    specular_id: bevy::asset::AssetId<Image>,
    intensity_bits: u32,
    rotation_bits: [u32; 4],
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct CachedSkyboxKey {
    image_id: bevy::asset::AssetId<Image>,
    brightness_bits: u32,
    rotation_bits: [u32; 4],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct CachedSkyIblComponents {
    cam_entity: Entity,
    skybox_key: Option<CachedSkyboxKey>,
    env_map_key: Option<CachedEnvMapKey>,
}

/// Resource tracking sky/IBL state per canvas slot.
#[derive(Resource, Debug, Clone, Default)]
pub struct SkyIblRuntimeState {
    /// Per-slot status entries.
    pub slots: HashMap<usize, SlotSkyStatus>,
    dome_mesh: Option<Handle<Mesh>>,
    pub(super) cached_cam: HashMap<usize, CachedSkyIblComponents>,
}

/// Computes moon direction vector (pointing towards the moon) from 24H solar clock and azimuth.
#[must_use]
pub fn compute_moon_direction(solar_hour: f32, azimuth_deg: f32) -> Vec3 {
    let phase = ((solar_hour - 6.0) / 24.0) * std::f32::consts::TAU;
    let moon_elev = -phase.sin() * 1.05;
    let azim = (azimuth_deg + 180.0).to_radians() + phase.cos() * 0.25;
    let eff_elev = moon_elev.clamp(-1.35, 1.35);
    Vec3::new(
        azim.sin() * eff_elev.cos(),
        eff_elev.sin(),
        azim.cos() * eff_elev.cos(),
    )
    .normalize_or(Vec3::Y)
}

/// Resolves the primary `.hdr` URL for skybox & IBL according to `sky_type`, `sky_texture_type`, and `ibl`.
#[must_use]
pub fn resolve_hdr_urls(sky: &TwinSkySettings) -> (Option<&str>, Option<&str>) {
    let is_multi = sky
        .sky_texture_type
        .as_deref()
        .is_some_and(|t| t.eq_ignore_ascii_case("multi") || t.eq_ignore_ascii_case("cube"));
    let sky_hdr = if is_multi {
        sky.sky_textures_cluster
            .first()
            .map(String::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
    } else {
        sky.hdri_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
    };

    let ibl_hdr = match sky.ibl.source {
        TwinIblSource::Sky => sky_hdr,
        TwinIblSource::File | TwinIblSource::Url | TwinIblSource::Texture => sky
            .ibl
            .url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("sky"))
            .or(sky_hdr),
    };

    (sky_hdr, ibl_hdr)
}

/// Inputs for [`sync_sky_and_ibl`].
pub struct SkyIblSyncInput<'a> {
    /// Canvas slot index.
    pub slot: usize,
    /// Active sky settings.
    pub sky: &'a TwinSkySettings,
    /// Active post-process exposure mode (`Manual` vs `BasicAuto` / `HistogramAuto`).
    pub exposure_mode: TwinExposureMode,
    /// True when a 3D viewport is active.
    pub active_3d: bool,
    /// True when Light-3D fallback is active.
    pub light3d_active: bool,
    /// True when native WebGPU `Atmosphere` is active on `Camera3d`.
    pub native_atmosphere_active: bool,
    /// Camera entity (`Camera3d`).
    pub cam_entity: Entity,
    /// Camera world position.
    pub cam_pos: Vec3,
    /// Camera far clip distance (used to scale procedural sky dome inside frustum).
    pub cam_far: f32,
    /// Instantaneous lightning flash `[0, 1]`.
    pub lightning_flash: f32,
    /// Optional active panoramic sky resolved from `TwinNodeKind::Panorama`.
    pub active_panorama: Option<super::panorama_sky::ResolvedPanoramaSky>,
    /// Optional fallback static sky bundle resolved from an sRGB image or 6-face cluster.
    pub static_sky_fallback: Option<(super::hdr_loader::HdrCubemapBundle, bool)>,
}

#[inline]
fn clamp_finite(value: f32, min: f32, max: f32, fallback: f32) -> f32 {
    if value.is_finite() {
        value.clamp(min, max)
    } else {
        fallback
    }
}

/// Synchronizes `Skybox`, `EnvironmentMapLight`, `GlobalAmbientLight`, and `ProceduralSkyDome`.
#[allow(clippy::too_many_arguments)]
pub fn sync_sky_and_ibl<F: QueryFilter>(
    input: SkyIblSyncInput<'_>,
    clock: &SceneRuntimeClock,
    hdr_registry: &mut HdrCubemapRegistry,
    sky_state: &mut SkyIblRuntimeState,
    ambient_light: &mut GlobalAmbientLight,
    commands: &mut Commands,
    meshes: &mut Assets<Mesh>,
    images: &mut Assets<Image>,
    sky_materials: &mut Assets<ProceduralSkyMaterial>,
    dome_query: &mut Query<
        (
            Entity,
            &ProceduralSkyDome,
            &mut Transform,
            &MeshMaterial3d<ProceduralSkyMaterial>,
        ),
        F,
    >,
) -> SlotSkyStatus {
    let sky = input.sky;
    let solar_hour = clock.solar_hour(input.slot);
    let solar = compute_solar_lighting(solar_hour, sky);

    // Update GlobalAmbientLight from TwinAmbientLightSettings + day/night cycle.
    let top_col = parse_hex_color(&sky.ambient.top_color).unwrap_or(Color::srgb(0.54, 0.71, 0.97));
    let bot_col =
        parse_hex_color(&sky.ambient.bottom_color).unwrap_or(Color::srgb(0.13, 0.16, 0.22));
    let top_s = top_col.to_srgba();
    let bot_s = bot_col.to_srgba();
    let elev = clock.solar_elevation_rad(input.slot);
    let daylight_scale = daylight_lighting_scale(elev);
    let night_depth = if solar.is_night {
        (-elev / 1.186_823_9).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let hemi_mix = if solar.is_night {
        (0.42 - 0.22 * (night_depth * night_depth)).clamp(0.15, 0.45)
    } else {
        (0.55 + 0.35 * elev.sin().max(0.0)).clamp(0.0, 1.0)
    };
    let blended_ambient = Color::srgb(
        (bot_s.red + (top_s.red - bot_s.red) * hemi_mix).clamp(0.0, 1.0),
        (bot_s.green + (top_s.green - bot_s.green) * hemi_mix).clamp(0.0, 1.0),
        (bot_s.blue + (top_s.blue - bot_s.blue) * hemi_mix).clamp(0.0, 1.0),
    );

    let auto_secondary_scale =
        compute_auto_exposure_lighting_scale(input.exposure_mode, sky, solar_hour)
            .map_or(1.0, |(_, scale)| scale);
    let prev_cam = sky_state.cached_cam.get(&input.slot).cloned();

    if !input.active_3d {
        let target_amb_b = solar.ambient_brightness * auto_secondary_scale;
        if ambient_light.color != blended_ambient {
            ambient_light.color = blended_ambient;
        }
        if (ambient_light.brightness - target_amb_b).abs() > 1e-3 {
            ambient_light.brightness = target_amb_b;
        }
        for (e, dome, _, _) in dome_query.iter() {
            if dome.slot == input.slot {
                commands.entity(e).despawn();
            }
        }
        if prev_cam.as_ref().is_none_or(|p| {
            p.cam_entity != input.cam_entity || p.skybox_key.is_some() || p.env_map_key.is_some()
        }) {
            commands
                .entity(input.cam_entity)
                .remove::<(Skybox, EnvironmentMapLight)>();
            sky_state.cached_cam.insert(
                input.slot,
                CachedSkyIblComponents {
                    cam_entity: input.cam_entity,
                    skybox_key: None,
                    env_map_key: None,
                },
            );
        }
        let status = SlotSkyStatus::default();
        sky_state.slots.insert(input.slot, status.clone());
        return status;
    }

    let (raw_sky_hdr_url, raw_ibl_hdr_url) = resolve_hdr_urls(sky);
    let fallback_color = sky
        .sky_color
        .as_deref()
        .and_then(parse_hex_color)
        .unwrap_or(Color::srgb(0.08, 0.11, 0.16));

    let is_static_sky = sky.sky_type == TwinSkyType::Static;
    // Only bind `hdri_url` / static cubemap when `sky_type == Static`; switching back to
    // `Dynamic` must immediately restore dynamic atmospheric sky & dynamic sky IBL even if a
    // static sky texture URL remains persisted on the document.
    let sky_hdr_url = is_static_sky.then_some(raw_sky_hdr_url).flatten();
    let ibl_hdr_url = if is_static_sky {
        raw_ibl_hdr_url
    } else if sky.ibl.source == TwinIblSource::Sky {
        None
    } else {
        sky.ibl
            .url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("sky"))
    };
    let sky_hdr_loaded = sky_hdr_url.is_some_and(|u| hdr_registry.entries.contains_key(u));
    let ibl_hdr_loaded = ibl_hdr_url.is_some_and(|u| hdr_registry.entries.contains_key(u));

    if let Some(pano) = input.active_panorama
        && !input.light3d_active
    {
        let sky_brightness =
            (pano.skybox_intensity * 950.0 * auto_secondary_scale).clamp(0.0, 100_000.0);
        let sky_key = CachedSkyboxKey {
            image_id: pano.bundle.skybox.id(),
            brightness_bits: sky_brightness.to_bits(),
            rotation_bits: pano.rotation.to_array().map(f32::to_bits),
        };
        if prev_cam.as_ref().is_none_or(|p| {
            p.cam_entity != input.cam_entity || p.skybox_key.as_ref() != Some(&sky_key)
        }) {
            commands.entity(input.cam_entity).insert(Skybox {
                image: Some(pano.bundle.skybox.clone()),
                brightness: sky_brightness,
                rotation: pano.rotation,
            });
        }

        let mut env_map_active = false;
        let next_env_key = if pano.ibl_gain > 0.001 {
            let env_intensity = (pano.ibl_gain * 650.0 * auto_secondary_scale).clamp(0.0, 25_000.0);
            let key = CachedEnvMapKey {
                diffuse_id: pano.bundle.diffuse_ibl.id(),
                specular_id: pano.bundle.specular_ibl.id(),
                intensity_bits: env_intensity.to_bits(),
                rotation_bits: pano.rotation.to_array().map(f32::to_bits),
            };
            if prev_cam.as_ref().is_none_or(|p| {
                p.cam_entity != input.cam_entity || p.env_map_key.as_ref() != Some(&key)
            }) {
                commands
                    .entity(input.cam_entity)
                    .insert(EnvironmentMapLight {
                        diffuse_map: pano.bundle.diffuse_ibl,
                        specular_map: pano.bundle.specular_ibl,
                        intensity: env_intensity,
                        rotation: pano.rotation,
                        affects_lightmapped_mesh_diffuse: true,
                    });
            }
            env_map_active = true;
            Some(key)
        } else {
            if prev_cam
                .as_ref()
                .is_none_or(|p| p.cam_entity != input.cam_entity || p.env_map_key.is_some())
            {
                commands
                    .entity(input.cam_entity)
                    .remove::<EnvironmentMapLight>();
            }
            None
        };

        sky_state.cached_cam.insert(
            input.slot,
            CachedSkyIblComponents {
                cam_entity: input.cam_entity,
                skybox_key: Some(sky_key),
                env_map_key: next_env_key,
            },
        );

        if ambient_light.color != blended_ambient {
            ambient_light.color = blended_ambient;
        }
        let target_amb_b = if env_map_active {
            solar.ambient_brightness * 0.65 * auto_secondary_scale
        } else {
            solar.ambient_brightness * auto_secondary_scale
        };
        if (ambient_light.brightness - target_amb_b).abs() > 1e-3 {
            ambient_light.brightness = target_amb_b;
        }

        for (e, dome, _, _) in dome_query.iter() {
            if dome.slot == input.slot {
                commands.entity(e).despawn();
            }
        }

        let status = SlotSkyStatus {
            has_hdri_ibl: true,
            env_map_active,
            allow_pick: pano.allow_pick,
            pick_distance: super::panorama_sky::DEFAULT_PANORAMA_PICK_DISTANCE_M,
        };
        sky_state.slots.insert(input.slot, status.clone());
        return status;
    }

    // Official ShanHaiBi spec: `环境贴图 > 旋转` only applies to file/URL IBL textures (hidden in `天空` mode).
    let ibl_rot = if sky.ibl.source == TwinIblSource::Sky || !sky.ibl.rotation_deg.is_finite() {
        Quat::IDENTITY
    } else {
        Quat::from_rotation_y(sky.ibl.rotation_deg.to_radians())
    };
    let sky_intensity = if sky.sky_map_intensity.is_finite() {
        sky.sky_map_intensity.clamp(0.0, 100.0)
    } else {
        1.0
    };
    let sky_alpha = if sky.sky_alpha.is_finite() {
        sky.sky_alpha.clamp(0.0, 1.0)
    } else {
        1.0
    };

    let static_fallback = input.static_sky_fallback;
    let fallback_is_cube = static_fallback.as_ref().is_some_and(|(_, cube)| *cube);

    // 1. Skybox attachment (strictly in `Static` sky mode so switching back to `Dynamic`
    //    never leaves a leftover static `.hdr`/`.dds` skybox covering the dynamic sky).
    let use_skybox = is_static_sky && !input.light3d_active;
    let next_skybox_key = if use_skybox {
        let (bundle, eff_intensity) = if let Some((fb_bundle, is_cube)) = static_fallback.as_ref()
            && is_static_sky
            && (!sky_hdr_loaded || *is_cube)
        {
            (
                fb_bundle.clone(),
                if *is_cube { 1.0 } else { sky_intensity },
            )
        } else {
            (
                hdr_registry
                    .resolve_bundle_or_fallback(sky_hdr_url, fallback_color, images)
                    .0,
                sky_intensity,
            )
        };
        let sky_light = if sky.sun.affect_sky {
            daylight_scale
        } else {
            1.0
        };
        let brightness = (eff_intensity * 950.0 * sky_alpha * auto_secondary_scale * sky_light)
            .clamp(0.0, 100_000.0);
        let skybox_rot = Quat::IDENTITY;
        let key = CachedSkyboxKey {
            image_id: bundle.skybox.id(),
            brightness_bits: brightness.to_bits(),
            rotation_bits: skybox_rot.to_array().map(f32::to_bits),
        };
        if prev_cam
            .as_ref()
            .is_none_or(|p| p.cam_entity != input.cam_entity || p.skybox_key.as_ref() != Some(&key))
        {
            commands.entity(input.cam_entity).insert(Skybox {
                image: Some(bundle.skybox),
                brightness,
                rotation: skybox_rot,
            });
        }
        Some(key)
    } else {
        if prev_cam
            .as_ref()
            .is_none_or(|p| p.cam_entity != input.cam_entity || p.skybox_key.is_some())
        {
            commands.entity(input.cam_entity).remove::<Skybox>();
        }
        None
    };

    // 2. EnvironmentMapLight attachment (`Static` sky or custom/sky HDRI IBL, or WebGL2 ambient IBL).
    let refl = if sky.ibl.reflection_intensity.is_finite() {
        sky.ibl.reflection_intensity.clamp(0.0, 20.0)
    } else {
        1.0
    };
    let diff = if sky.ibl.diffuse_intensity.is_finite() {
        sky.ibl.diffuse_intensity.clamp(0.0, 20.0)
    } else {
        1.0
    };
    let ibl_gain = if sky.ibl.source == TwinIblSource::Sky {
        // Official ShanHaiBi spec: in `天空` IBL mode, `反射强度` governs both specular and
        // diffuse sky lighting intensity (`漫反射强度` only applies to file/URL HDRI textures).
        refl.clamp(0.0, 20.0)
    } else {
        ((refl + diff) * 0.5).clamp(0.0, 20.0)
    };
    let ibl_enabled = (ibl_hdr_loaded || is_static_sky || !input.native_atmosphere_active)
        && ibl_gain > 0.001
        && !input.light3d_active;

    let mut env_map_active = false;
    let mut next_env_key = None;
    if ibl_enabled {
        let env_fallback = if is_static_sky {
            fallback_color
        } else {
            blended_ambient
        };
        let (bundle, hit) = if let Some((fb_bundle, is_cube)) = static_fallback.as_ref()
            && is_static_sky
            && (!ibl_hdr_loaded || (*is_cube && sky.ibl.source == TwinIblSource::Sky))
        {
            (fb_bundle.clone(), true)
        } else {
            hdr_registry.resolve_bundle_or_fallback(ibl_hdr_url, env_fallback, images)
        };
        let has_static_fallback = is_static_sky && static_fallback.is_some();
        let is_webgl2_dynamic_fallback =
            !hit && !is_static_sky && !has_static_fallback && !input.native_atmosphere_active;
        if hit || is_static_sky || has_static_fallback || !input.native_atmosphere_active {
            // Calibrate WebGL2 dynamic-sky 1x1 fallback cubemap IBL to match WebGPU
            // `AtmosphereEnvironmentMapLight` (0.24x at EV100=9.7) without overexposing matte grounds.
            let base_scale = if is_webgl2_dynamic_fallback {
                180.0
            } else {
                650.0
            };
            let sky_light = if sky.ibl.source == TwinIblSource::Sky {
                daylight_scale
            } else {
                1.0
            };
            let intensity =
                (ibl_gain * base_scale * auto_secondary_scale * sky_light).clamp(0.0, 25_000.0);
            let key = CachedEnvMapKey {
                diffuse_id: bundle.diffuse_ibl.id(),
                specular_id: bundle.specular_ibl.id(),
                intensity_bits: intensity.to_bits(),
                rotation_bits: ibl_rot.to_array().map(f32::to_bits),
            };
            if prev_cam.as_ref().is_none_or(|p| {
                p.cam_entity != input.cam_entity || p.env_map_key.as_ref() != Some(&key)
            }) {
                commands
                    .entity(input.cam_entity)
                    .insert(EnvironmentMapLight {
                        diffuse_map: bundle.diffuse_ibl,
                        specular_map: bundle.specular_ibl,
                        intensity,
                        rotation: ibl_rot,
                        affects_lightmapped_mesh_diffuse: true,
                    });
            }
            next_env_key = Some(key);
            env_map_active = true;
        }
    }
    if !env_map_active
        && prev_cam
            .as_ref()
            .is_none_or(|p| p.cam_entity != input.cam_entity || p.env_map_key.is_some())
    {
        commands
            .entity(input.cam_entity)
            .remove::<EnvironmentMapLight>();
    }
    sky_state.cached_cam.insert(
        input.slot,
        CachedSkyIblComponents {
            cam_entity: input.cam_entity,
            skybox_key: next_skybox_key,
            env_map_key: next_env_key,
        },
    );

    // Scale GlobalAmbientLight cleanly when EnvironmentMapLight is active to prevent double-lighting.
    if ambient_light.color != blended_ambient {
        ambient_light.color = blended_ambient;
    }
    let target_amb_b = if env_map_active {
        solar.ambient_brightness * 0.65 * auto_secondary_scale
    } else {
        solar.ambient_brightness * auto_secondary_scale
    };
    if (ambient_light.brightness - target_amb_b).abs() > 1e-3 {
        ambient_light.brightness = target_amb_b;
    }

    // 3. ProceduralSkyDome (WebGL2 dynamic sky, or WebGPU additive night stars/moon).
    let moon_scale_eff = clamp_finite(sky.night_sky.moon_scale, 0.0, 10.0, 1.0);
    let show_procedural_dome = should_show_procedural_dome(
        use_skybox,
        input.native_atmosphere_active,
        solar.is_night,
        sky.night_sky.starry,
    ) || (!use_skybox && solar.is_night && moon_scale_eff > 0.05);
    let stars_only = input.native_atmosphere_active && solar.is_night;

    let existing_domes: Vec<(Entity, Handle<ProceduralSkyMaterial>)> = dome_query
        .iter()
        .filter(|(_, d, _, _)| d.slot == input.slot)
        .map(|(e, _, _, m)| (e, m.0.clone()))
        .collect();

    if show_procedural_dome {
        let sun_dir = compute_true_sun_direction(solar_hour, sky.sun.azimuth_deg);
        let moon_dir = compute_moon_direction(solar_hour, sky.sun.azimuth_deg);
        let day_factor = elev.sin().max(0.0);
        let twilight = (-elev.abs() * 4.0).exp().clamp(0.0, 1.0);
        let night_factor = if solar.is_night {
            (0.25 + 0.75 * night_depth).clamp(0.2, 1.0)
        } else {
            0.0
        };

        let atmo_ground = parse_hex_color(&sky.atmosphere.ground_color)
            .unwrap_or(Color::srgb(0.16, 0.19, 0.23))
            .to_linear();
        let sun_tint = parse_hex_color(&sky.sun.color)
            .unwrap_or(Color::WHITE)
            .to_linear();

        let lightning_flash = clamp_finite(input.lightning_flash, 0.0, 1.0, 0.0);
        let multi_scat = clamp_finite(sky.atmosphere.multi_scattering, 0.0, 2.0, 1.0);
        let scat_brightness = 0.55 + 0.45 * multi_scat;
        let zenith = if is_static_sky {
            fallback_color.to_linear()
        } else {
            let day_z = Vec3::new(0.18, 0.42, 0.82) * (0.35 + 0.65 * day_factor) * scat_brightness;
            let night_z = Vec3::new(0.012, 0.020, 0.045);
            let flash = Vec3::splat(lightning_flash * 0.45);
            let c = day_z * (1.0 - night_factor) + night_z * night_factor + flash;
            LinearRgba::rgb(c.x, c.y, c.z)
        };
        let horizon = if is_static_sky {
            fallback_color.to_linear()
        } else {
            let day_h = Vec3::new(0.72, 0.84, 0.96) * (0.45 + 0.55 * day_factor) * scat_brightness;
            let dusk_h = Vec3::new(0.85, 0.45, 0.24) * twilight * 0.7;
            let night_h = Vec3::new(0.035, 0.055, 0.11);
            let sun_mix = Vec3::new(sun_tint.red, sun_tint.green, sun_tint.blue);
            let c = (day_h * (1.0 - night_factor) + night_h * night_factor + dusk_h)
                * (Vec3::ONE * 0.75 + sun_mix * 0.25)
                + Vec3::splat(lightning_flash * 0.55);
            LinearRgba::rgb(c.x, c.y, c.z)
        };

        let mode_flag = if stars_only {
            2.0
        } else if is_static_sky {
            1.0
        } else {
            0.0
        };
        let uniform = ProceduralSkyUniform {
            zenith_and_alpha: Vec4::new(zenith.red, zenith.green, zenith.blue, sky_alpha),
            horizon_and_static: Vec4::new(horizon.red, horizon.green, horizon.blue, mode_flag),
            ground_and_affect: Vec4::new(
                atmo_ground.red,
                atmo_ground.green,
                atmo_ground.blue,
                if sky.sun.affect_sky { 1.0 } else { 0.0 },
            ),
            sun_dir_and_intensity: Vec4::new(
                sun_dir.x,
                sun_dir.y,
                sun_dir.z,
                clamp_finite(sky.sun.intensity, 0.0, 100.0, 1.0),
            ),
            moon_dir_and_phase: Vec4::new(
                moon_dir.x,
                moon_dir.y,
                moon_dir.z,
                if sky.night_sky.lunar_phase.is_finite() {
                    sky.night_sky.lunar_phase
                } else {
                    0.0
                },
            ),
            night_params: Vec4::new(
                clamp_finite(sky.night_sky.starry, 0.0, 1.0, 0.5),
                clamp_finite(sky.night_sky.moon_scale, 0.1, 10.0, 1.0),
                night_factor,
                sky_intensity * auto_secondary_scale,
            ),
            atmo_params: Vec4::new(
                {
                    let raw_r = clamp_finite(sky.atmosphere.rayleigh_scale, 0.0, 5.0, 1.0);
                    if raw_r <= 0.2 {
                        (raw_r / 0.0331).clamp(0.0, 5.0)
                    } else {
                        raw_r
                    }
                },
                {
                    let raw_m = clamp_finite(sky.atmosphere.mie_scale, 0.0, 5.0, 1.0);
                    if raw_m <= 0.05 {
                        (raw_m / 0.003_996).clamp(0.0, 5.0)
                    } else {
                        raw_m
                    }
                },
                clamp_finite(sky.atmosphere.anisotropy, -0.95, 0.99, 0.8),
                clamp_finite(sky.atmosphere.rayleigh_exponent, 0.05, 80.0, 1.0),
            ),
        };

        let dome_radius = clamp_finite(input.cam_far * 0.72, 150.0, 4_500.0, 1_500.0);
        let dome_scale = Vec3::splat(dome_radius);
        let next_transparent = sky_alpha < 0.999;
        if let Some((_, mat_handle)) = existing_domes.first() {
            let needs_mat_update = sky_materials.get(mat_handle).is_some_and(|cur| {
                cur.uniforms != uniform
                    || cur.transparent != next_transparent
                    || cur.stars_only != stars_only
            });
            if needs_mat_update && let Some(mut mat) = sky_materials.get_mut(mat_handle) {
                mat.uniforms = uniform;
                mat.transparent = next_transparent;
                mat.stars_only = stars_only;
            }
            for (_, d, mut tf, _) in dome_query.iter_mut() {
                if d.slot == input.slot
                    && (tf.translation != input.cam_pos || tf.scale != dome_scale)
                {
                    tf.translation = input.cam_pos;
                    tf.scale = dome_scale;
                }
            }
        } else {
            let dome_mesh = sky_state
                .dome_mesh
                .get_or_insert_with(|| meshes.add(Sphere::new(1.0).mesh().uv(48, 24)))
                .clone();
            let mat_handle = sky_materials.add(ProceduralSkyMaterial {
                uniforms: uniform,
                transparent: sky_alpha < 0.999,
                stars_only,
            });
            commands.spawn((
                Mesh3d(dome_mesh),
                MeshMaterial3d(mat_handle),
                Transform::from_translation(input.cam_pos).with_scale(Vec3::splat(dome_radius)),
                RenderLayers::layer(input.slot),
                NotShadowCaster,
                NotShadowReceiver,
                ProceduralSkyDome { slot: input.slot },
            ));
        }
    } else {
        for (e, _) in existing_domes {
            commands.entity(e).despawn();
        }
    }

    let status = SlotSkyStatus {
        has_hdri_ibl: sky_hdr_loaded
            || ibl_hdr_loaded
            || fallback_is_cube
            || static_fallback.is_some(),
        env_map_active,
        allow_pick: sky.allow_pick,
        pick_distance: if sky.pick_distance.is_finite() {
            sky.pick_distance.max(0.0)
        } else {
            200.0
        },
    };
    sky_state.slots.insert(input.slot, status.clone());
    status
}

#[cfg(test)]
mod tests {
    use bevy::ecs::system::RunSystemOnce;

    use super::*;

    #[test]
    fn resolve_hdr_urls_handles_sky_vs_custom_ibl_and_multi_cluster() {
        let mut sky = TwinSkySettings {
            hdri_url: Some("/kits/assets/noon.hdr".into()),
            ..TwinSkySettings::default()
        };
        sky.ibl.source = TwinIblSource::Sky;
        sky.ibl.url = Some("sky".into());
        assert_eq!(
            resolve_hdr_urls(&sky),
            (Some("/kits/assets/noon.hdr"), Some("/kits/assets/noon.hdr"))
        );

        sky.ibl.source = TwinIblSource::Url;
        sky.ibl.url = Some("/kits/assets/custom_ibl.hdr".into());
        assert_eq!(
            resolve_hdr_urls(&sky),
            (
                Some("/kits/assets/noon.hdr"),
                Some("/kits/assets/custom_ibl.hdr")
            )
        );

        sky.hdri_url = None;
        sky.sky_texture_type = Some("multi".into());
        sky.sky_textures_cluster = vec!["/kits/assets/cluster_0.hdr".into()];
        sky.ibl.source = TwinIblSource::Sky;
        assert_eq!(
            resolve_hdr_urls(&sky),
            (
                Some("/kits/assets/cluster_0.hdr"),
                Some("/kits/assets/cluster_0.hdr")
            )
        );

        // Stale single `hdri_url` must not leak when `sky_texture_type == "multi"` and cluster[0] is empty.
        sky.hdri_url = Some("/kits/assets/stale_single.hdr".into());
        sky.sky_textures_cluster = vec![String::new(), "/api/py.png".into()];
        assert_eq!(resolve_hdr_urls(&sky), (None, None));
    }

    #[test]
    fn procedural_sky_dome_skipped_on_webgpu_daytime_and_additive_at_night() {
        let sky = TwinSkySettings::default();
        assert!(
            (sky.night_sky.starry - 0.7).abs() < 1e-4,
            "default starry should be 0.7"
        );
        assert!(!should_show_procedural_dome(
            false,
            true,
            false,
            sky.night_sky.starry
        ));
        assert!(should_show_procedural_dome(
            false,
            true,
            true,
            sky.night_sky.starry
        ));
        assert!(should_show_procedural_dome(
            false,
            false,
            false,
            sky.night_sky.starry
        ));

        let mut world = World::new();
        world.init_resource::<SceneRuntimeClock>();
        world.init_resource::<HdrCubemapRegistry>();
        world.init_resource::<SkyIblRuntimeState>();
        world.init_resource::<GlobalAmbientLight>();
        world.init_resource::<Assets<Mesh>>();
        world.init_resource::<Assets<Image>>();
        world.init_resource::<Assets<ProceduralSkyMaterial>>();
        let cam_entity = world.spawn_empty().id();

        fn run_sync(
            world: &mut World,
            cam_entity: Entity,
            solar_hour: f32,
            native_atmosphere_active: bool,
        ) {
            let mut clock = world.resource_mut::<SceneRuntimeClock>();
            clock.slot_hours.insert(0, solar_hour);
            clock
                .slot_is_night
                .insert(0, !(6.0..18.0).contains(&solar_hour));
            world
                .run_system_once(
                    move |clock: Res<SceneRuntimeClock>,
                          mut hdr: ResMut<HdrCubemapRegistry>,
                          mut sky_state: ResMut<SkyIblRuntimeState>,
                          mut ambient: ResMut<GlobalAmbientLight>,
                          mut commands: Commands,
                          mut meshes: ResMut<Assets<Mesh>>,
                          mut images: ResMut<Assets<Image>>,
                          mut mats: ResMut<Assets<ProceduralSkyMaterial>>,
                          mut domes: Query<(
                        Entity,
                        &ProceduralSkyDome,
                        &mut Transform,
                        &MeshMaterial3d<ProceduralSkyMaterial>,
                    )>| {
                        sync_sky_and_ibl(
                            SkyIblSyncInput {
                                slot: 0,
                                sky: &TwinSkySettings::default(),
                                exposure_mode: TwinExposureMode::Manual,
                                active_3d: true,
                                light3d_active: false,
                                native_atmosphere_active,
                                cam_entity,
                                cam_pos: Vec3::ZERO,
                                cam_far: 400.0,
                                lightning_flash: 0.0,
                                active_panorama: None,
                                static_sky_fallback: None,
                            },
                            &clock,
                            &mut hdr,
                            &mut sky_state,
                            &mut ambient,
                            &mut commands,
                            &mut meshes,
                            &mut images,
                            &mut mats,
                            &mut domes,
                        );
                    },
                )
                .expect("sync_sky_and_ibl system");
        }

        // WebGPU daytime with default starry=0.7 must NOT spawn ProceduralSkyDome.
        run_sync(&mut world, cam_entity, 12.0, true);
        assert_eq!(
            world.query::<&ProceduralSkyDome>().iter(&world).count(),
            0,
            "ProceduralSkyDome must not occlude WebGPU Atmosphere during daytime"
        );

        // WebGPU nighttime spawns additive stars-only ProceduralSkyDome.
        run_sync(&mut world, cam_entity, 22.0, true);
        let mat_handles: Vec<Handle<ProceduralSkyMaterial>> = world
            .query::<(&ProceduralSkyDome, &MeshMaterial3d<ProceduralSkyMaterial>)>()
            .iter(&world)
            .map(|(_, m)| m.0.clone())
            .collect();
        assert_eq!(mat_handles.len(), 1);
        let night_mat = world
            .resource::<Assets<ProceduralSkyMaterial>>()
            .get(&mat_handles[0])
            .expect("night sky material");
        assert!(night_mat.stars_only);
        assert_eq!(night_mat.alpha_mode(), AlphaMode::Add);
        assert!((night_mat.uniforms.horizon_and_static.w - 2.0).abs() < 1e-4);

        // WebGL2 daytime spawns opaque ProceduralSkyDome.
        run_sync(&mut world, cam_entity, 12.0, false);
        let webgl_handles: Vec<Handle<ProceduralSkyMaterial>> = world
            .query::<(&ProceduralSkyDome, &MeshMaterial3d<ProceduralSkyMaterial>)>()
            .iter(&world)
            .map(|(_, m)| m.0.clone())
            .collect();
        assert_eq!(webgl_handles.len(), 1);
        let webgl_mat = world
            .resource::<Assets<ProceduralSkyMaterial>>()
            .get(&webgl_handles[0])
            .expect("webgl sky material");
        assert!(!webgl_mat.stars_only);
        assert_eq!(webgl_mat.alpha_mode(), AlphaMode::Opaque);
    }

    #[test]
    fn procedural_sky_material_disables_depth_write_preserving_compare() {
        use bevy::render::render_resource::{
            CompareFunction, DepthBiasState, DepthStencilState, StencilState, TextureFormat,
        };

        let mut descriptor = RenderPipelineDescriptor {
            label: None,
            layout: Vec::new(),
            immediate_size: 0,
            vertex: default(),
            primitive: default(),
            depth_stencil: Some(DepthStencilState {
                format: TextureFormat::Depth32Float,
                depth_write_enabled: Some(true),
                depth_compare: Some(CompareFunction::GreaterEqual),
                stencil: StencilState::default(),
                bias: DepthBiasState::default(),
            }),
            multisample: default(),
            fragment: None,
            zero_initialize_workgroup_memory: false,
        };
        configure_procedural_sky_descriptor(&mut descriptor);

        assert_eq!(descriptor.primitive.cull_mode, Some(Face::Front));
        let ds = descriptor.depth_stencil.expect("depth_stencil");
        assert_eq!(ds.depth_write_enabled, Some(false));
        assert_eq!(ds.depth_compare, Some(CompareFunction::GreaterEqual));
    }

    #[test]
    fn moon_direction_and_night_factor_progress_between_2200_and_2248() {
        let m22 = compute_moon_direction(22.0, 45.0);
        let m2248 = compute_moon_direction(22.8, 45.0);
        assert!(
            m22.distance(m2248) > 0.05,
            "expected moon direction to progress between 22:00 and 22:48"
        );
    }

    #[test]
    fn procedural_sky_clamps_non_finite_sky_and_cam_far_safely() {
        use bevy::ecs::system::RunSystemOnce;

        let mut world = World::new();
        world.init_resource::<SceneRuntimeClock>();
        world.init_resource::<HdrCubemapRegistry>();
        world.init_resource::<SkyIblRuntimeState>();
        world.init_resource::<GlobalAmbientLight>();
        world.init_resource::<Assets<Mesh>>();
        world.init_resource::<Assets<Image>>();
        world.init_resource::<Assets<ProceduralSkyMaterial>>();
        let cam_entity = world.spawn_empty().id();
        world
            .resource_mut::<SceneRuntimeClock>()
            .slot_hours
            .insert(0, 12.0);

        let mut bad_sky = TwinSkySettings::default();
        bad_sky.sun.intensity = f32::NAN;
        bad_sky.night_sky.starry = f32::INFINITY;
        bad_sky.night_sky.moon_scale = f32::NEG_INFINITY;
        bad_sky.night_sky.lunar_phase = f32::NAN;
        bad_sky.atmosphere.rayleigh_scale = f32::NAN;
        bad_sky.atmosphere.mie_scale = f32::INFINITY;
        bad_sky.atmosphere.anisotropy = f32::NEG_INFINITY;
        bad_sky.atmosphere.rayleigh_exponent = f32::NAN;

        world
            .run_system_once(
                move |clock: Res<SceneRuntimeClock>,
                      mut hdr: ResMut<HdrCubemapRegistry>,
                      mut sky_state: ResMut<SkyIblRuntimeState>,
                      mut ambient: ResMut<GlobalAmbientLight>,
                      mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut images: ResMut<Assets<Image>>,
                      mut mats: ResMut<Assets<ProceduralSkyMaterial>>,
                      mut domes: Query<(
                    Entity,
                    &ProceduralSkyDome,
                    &mut Transform,
                    &MeshMaterial3d<ProceduralSkyMaterial>,
                )>| {
                    sync_sky_and_ibl(
                        SkyIblSyncInput {
                            slot: 0,
                            sky: &bad_sky,
                            exposure_mode: TwinExposureMode::Manual,
                            active_3d: true,
                            light3d_active: false,
                            native_atmosphere_active: false,
                            cam_entity,
                            cam_pos: Vec3::ZERO,
                            cam_far: f32::NAN,
                            lightning_flash: f32::INFINITY,
                            active_panorama: None,
                            static_sky_fallback: None,
                        },
                        &clock,
                        &mut hdr,
                        &mut sky_state,
                        &mut ambient,
                        &mut commands,
                        &mut meshes,
                        &mut images,
                        &mut mats,
                        &mut domes,
                    );
                },
            )
            .expect("sync_sky_and_ibl system");

        let (tf, mat_handle) = world
            .query::<(&Transform, &MeshMaterial3d<ProceduralSkyMaterial>)>()
            .iter(&world)
            .next()
            .expect("spawned dome");
        assert!(tf.scale.is_finite());
        assert!((tf.scale.x - 1_500.0).abs() < 1e-3);
        let u = world
            .resource::<Assets<ProceduralSkyMaterial>>()
            .get(&mat_handle.0)
            .expect("mat")
            .uniforms;
        assert!(u.sun_dir_and_intensity.is_finite());
        assert!(u.moon_dir_and_phase.is_finite());
        assert!(u.night_params.is_finite());
        assert!(u.atmo_params.is_finite());
        assert!(u.zenith_and_alpha.is_finite());
        assert!(u.horizon_and_static.is_finite());
    }

    #[test]
    fn webgl2_dynamic_sky_fallback_ibl_is_calibrated_without_overexposure() {
        let mut world = World::new();
        world.insert_resource(SceneRuntimeClock::default());
        world.insert_resource(HdrCubemapRegistry::default());
        world.insert_resource(SkyIblRuntimeState::default());
        world.insert_resource(GlobalAmbientLight::default());
        world.insert_resource(Assets::<Mesh>::default());
        world.insert_resource(Assets::<Image>::default());
        world.insert_resource(Assets::<ProceduralSkyMaterial>::default());

        let cam_entity = world.spawn_empty().id();
        let sky = TwinSkySettings::default();

        world
            .run_system_once(
                move |clock: Res<SceneRuntimeClock>,
                      mut hdr: ResMut<HdrCubemapRegistry>,
                      mut sky_state: ResMut<SkyIblRuntimeState>,
                      mut ambient: ResMut<GlobalAmbientLight>,
                      mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut images: ResMut<Assets<Image>>,
                      mut mats: ResMut<Assets<ProceduralSkyMaterial>>,
                      mut domes: Query<(
                    Entity,
                    &ProceduralSkyDome,
                    &mut Transform,
                    &MeshMaterial3d<ProceduralSkyMaterial>,
                )>| {
                    sync_sky_and_ibl(
                        SkyIblSyncInput {
                            slot: 0,
                            sky: &sky,
                            exposure_mode: TwinExposureMode::Manual,
                            active_3d: true,
                            light3d_active: false,
                            native_atmosphere_active: false,
                            cam_entity,
                            cam_pos: Vec3::ZERO,
                            cam_far: 5_000.0,
                            lightning_flash: 0.0,
                            active_panorama: None,
                            static_sky_fallback: None,
                        },
                        &clock,
                        &mut hdr,
                        &mut sky_state,
                        &mut ambient,
                        &mut commands,
                        &mut meshes,
                        &mut images,
                        &mut mats,
                        &mut domes,
                    );
                },
            )
            .expect("sync_sky_and_ibl webgl2 fallback");

        let env_light = world
            .entity(cam_entity)
            .get::<EnvironmentMapLight>()
            .expect("webgl2 fallback attaches EnvironmentMapLight");
        assert!(
            (env_light.intensity - 180.0).abs() < 1e-3,
            "WebGL2 dynamic-sky fallback IBL should be calibrated to 180.0, got {}",
            env_light.intensity
        );
    }

    #[test]
    fn sky_ibl_mode_uses_reflection_intensity_even_when_diffuse_zero_and_moon_renders_without_stars()
     {
        let mut sky = TwinSkySettings::default();
        sky.ibl.source = TwinIblSource::Sky;
        sky.ibl.reflection_intensity = 1.5;
        sky.ibl.diffuse_intensity = 0.0;
        sky.night_sky.starry = 0.0;
        sky.night_sky.moon_scale = 2.0;

        let mut world = World::new();
        let mut clock = SceneRuntimeClock::default();
        clock.slot_hours.insert(0, 23.0);
        clock.slot_is_night.insert(0, true);
        world.insert_resource(clock);
        world.init_resource::<HdrCubemapRegistry>();
        world.init_resource::<SkyIblRuntimeState>();
        world.init_resource::<GlobalAmbientLight>();
        world.init_resource::<Assets<Mesh>>();
        world.init_resource::<Assets<Image>>();
        world.init_resource::<Assets<ProceduralSkyMaterial>>();
        let cam_entity = world.spawn_empty().id();

        let sky_clone = sky.clone();
        world
            .run_system_once(
                move |clock: Res<SceneRuntimeClock>,
                      mut hdr: ResMut<HdrCubemapRegistry>,
                      mut sky_state: ResMut<SkyIblRuntimeState>,
                      mut ambient: ResMut<GlobalAmbientLight>,
                      mut commands: Commands,
                      mut meshes: ResMut<Assets<Mesh>>,
                      mut images: ResMut<Assets<Image>>,
                      mut mats: ResMut<Assets<ProceduralSkyMaterial>>,
                      mut domes: Query<(
                    Entity,
                    &ProceduralSkyDome,
                    &mut Transform,
                    &MeshMaterial3d<ProceduralSkyMaterial>,
                )>| {
                    sync_sky_and_ibl(
                        SkyIblSyncInput {
                            slot: 0,
                            sky: &sky_clone,
                            exposure_mode: TwinExposureMode::Manual,
                            active_3d: true,
                            light3d_active: false,
                            native_atmosphere_active: false,
                            cam_entity,
                            cam_pos: Vec3::ZERO,
                            cam_far: 5_000.0,
                            lightning_flash: 0.0,
                            active_panorama: None,
                            static_sky_fallback: None,
                        },
                        &clock,
                        &mut hdr,
                        &mut sky_state,
                        &mut ambient,
                        &mut commands,
                        &mut meshes,
                        &mut images,
                        &mut mats,
                        &mut domes,
                    );
                },
            )
            .expect("sync_sky_and_ibl sky ibl & moon");

        let env_light = world
            .entity(cam_entity)
            .get::<EnvironmentMapLight>()
            .expect("sky IBL active");
        let elevation = world.resource::<SceneRuntimeClock>().solar_elevation_rad(0);
        let night_intensity = 1.5 * 180.0 * daylight_lighting_scale(elevation);
        assert!(
            (env_light.intensity - night_intensity).abs() < 1e-3,
            "Sky IBL must scale reflection intensity with the clock even when diffuse is zero, got {}",
            env_light.intensity
        );

        let dome_count = world.query::<&ProceduralSkyDome>().iter(&world).count();
        assert_eq!(
            dome_count, 1,
            "Moon must still spawn ProceduralSkyDome at night even when starry == 0"
        );
    }

    #[test]
    fn switching_from_static_hdr_sky_to_dynamic_removes_skybox_and_keeps_night_sun_below_horizon() {
        let mut world = World::new();
        world.init_resource::<SceneRuntimeClock>();
        let mut hdr_reg = HdrCubemapRegistry::default();
        let mut images = Assets::<Image>::default();
        let eq = super::super::hdr_loader::DecodedHdrEquirect {
            width: 4,
            height: 2,
            pixels: vec![[0.2, 0.8, 0.9]; 8],
        };
        let (s_img, d_img, sp_img) =
            super::super::hdr_loader::build_cubemap_images_from_equirect(&eq, 4, 4, 4);
        let hdr_url = "/api/project-assets/test-static/image/vnd.radiance";
        hdr_reg.entries.insert(
            hdr_url.to_owned(),
            super::super::hdr_loader::HdrCubemapBundle {
                skybox: images.add(s_img),
                diffuse_ibl: images.add(d_img),
                specular_ibl: images.add(sp_img),
            },
        );
        world.insert_resource(hdr_reg);
        world.insert_resource(SkyIblRuntimeState::default());
        world.insert_resource(GlobalAmbientLight::default());
        world.insert_resource(Assets::<Mesh>::default());
        world.insert_resource(images);
        world.insert_resource(Assets::<ProceduralSkyMaterial>::default());
        let cam_entity = world.spawn_empty().id();

        let run_with = |world: &mut World, sky: TwinSkySettings| -> SlotSkyStatus {
            world
                .run_system_once(
                    move |clock: Res<SceneRuntimeClock>,
                          mut hdr: ResMut<HdrCubemapRegistry>,
                          mut sky_state: ResMut<SkyIblRuntimeState>,
                          mut ambient: ResMut<GlobalAmbientLight>,
                          mut commands: Commands,
                          mut meshes: ResMut<Assets<Mesh>>,
                          mut images: ResMut<Assets<Image>>,
                          mut mats: ResMut<Assets<ProceduralSkyMaterial>>,
                          mut domes: Query<(
                        Entity,
                        &ProceduralSkyDome,
                        &mut Transform,
                        &MeshMaterial3d<ProceduralSkyMaterial>,
                    )>| {
                        sync_sky_and_ibl(
                            SkyIblSyncInput {
                                slot: 0,
                                sky: &sky,
                                exposure_mode: TwinExposureMode::Manual,
                                active_3d: true,
                                light3d_active: false,
                                native_atmosphere_active: false,
                                cam_entity,
                                cam_pos: Vec3::ZERO,
                                cam_far: 5_000.0,
                                lightning_flash: 0.0,
                                active_panorama: None,
                                static_sky_fallback: None,
                            },
                            &clock,
                            &mut hdr,
                            &mut sky_state,
                            &mut ambient,
                            &mut commands,
                            &mut meshes,
                            &mut images,
                            &mut mats,
                            &mut domes,
                        )
                    },
                )
                .expect("sync_sky_and_ibl")
        };

        // 1. Static sky with uploaded HDRI attaches Skybox & HDRI IBL.
        let mut sky = TwinSkySettings {
            sky_type: TwinSkyType::Static,
            hdri_url: Some(hdr_url.to_owned()),
            ..Default::default()
        };
        sky.ibl.source = TwinIblSource::Sky;
        sky.ibl.rotation_deg = 120.0;
        let st_static = run_with(&mut world, sky.clone());
        assert!(st_static.has_hdri_ibl);
        let skybox = world
            .entity(cam_entity)
            .get::<Skybox>()
            .expect("static sky attaches Skybox");
        assert_eq!(skybox.rotation, Quat::IDENTITY);
        let day_brightness = skybox.brightness;
        let day_ibl = world
            .entity(cam_entity)
            .get::<EnvironmentMapLight>()
            .expect("static sky supplies environment lighting")
            .intensity;
        let mut clock = world.resource_mut::<SceneRuntimeClock>();
        clock.slot_hours.insert(0, 22.0);
        clock.slot_is_night.insert(0, true);
        run_with(&mut world, sky.clone());
        let night = world.entity(cam_entity);
        assert!(night.get::<Skybox>().unwrap().brightness < day_brightness * 0.2);
        assert!(night.get::<EnvironmentMapLight>().unwrap().intensity < day_ibl * 0.2);

        // 2. Switching back to Dynamic (with stale hdri_url still present) MUST remove Skybox,
        //    clear has_hdri_ibl for Sky IBL mode, spawn ProceduralSkyDome, and keep true sun below horizon at 22:00.
        sky.sky_type = TwinSkyType::Dynamic;
        let st_dyn = run_with(&mut world, sky);
        assert!(
            !st_dyn.has_hdri_ibl,
            "Dynamic sky + Sky IBL must not stay hijacked by leftover static hdri_url"
        );
        assert!(
            world.entity(cam_entity).get::<Skybox>().is_none(),
            "Switching back to Dynamic sky must remove static Skybox"
        );
        let mat_handle = world
            .query::<(&ProceduralSkyDome, &MeshMaterial3d<ProceduralSkyMaterial>)>()
            .iter(&world)
            .next()
            .expect("Dynamic night sky must spawn ProceduralSkyDome")
            .1
            .0
            .clone();
        let mat = world
            .resource::<Assets<ProceduralSkyMaterial>>()
            .get(&mat_handle)
            .expect("dome material");
        assert!(
            mat.uniforms.sun_dir_and_intensity.y < -0.5,
            "22:00 ProceduralSkyUniform sun_dir.y must be negative (below horizon), got {}",
            mat.uniforms.sun_dir_and_intensity.y
        );
    }
}
