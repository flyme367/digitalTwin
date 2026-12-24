//! Sun directional light, cascaded/standard shadow configuration (`E1`), fill/rim light,
//! WebGPU `ContactShadows`, and `VolumetricLight` synchronization (`F6.2`, `F6.3`).

#[cfg(feature = "webgpu")]
use bevy::pbr::ContactShadows;
use bevy::{
    camera::{
        primitives::{Aabb, Frustum, Sphere},
        visibility::RenderLayers,
    },
    ecs::query::QueryFilter,
    light::{
        CascadeShadowConfigBuilder, DirectionalLightShadowMap, NotShadowCaster, VolumetricLight,
    },
    math::Vec3A,
    platform::collections::HashMap,
    prelude::*,
};
use digitaltwin_scene::{
    TwinExposureMode, TwinShadowKind, TwinShadowRangeMode, TwinSkySettings, TwinSunSettings,
};

use crate::postfx::{
    SceneRuntimeClock, SolarLightingSample, compute_auto_exposure_lighting_scale,
    compute_solar_lighting, parse_hex_color,
};

use super::weather_birds::SlotSurfaceModifiers;

/// Per-slot resolved sun & shadow runtime status.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SlotSunStatus {
    /// Whether directional shadows are active on the slot's key light.
    pub shadows_enabled: bool,
    /// Active cascade count (`1` on WebGL2 or `Standard`, `1..=4` on WebGPU `Cascaded`).
    pub cascades: usize,
    /// Active shadow map resolution (`512..=4096`, capped at `2048` on WebGL2).
    pub shadow_resolution: usize,
    /// True when Bevy `ContactShadows` is active on `Camera3d`.
    pub contact_shadows_active: bool,
    /// True when screen-space / volumetric god rays are active.
    pub god_rays_active: bool,
    /// True when frustum culling of shadow casters is enabled.
    pub cull_outside_frustum: bool,
    /// Shadow map refresh cadence in frames (`>= 1`).
    pub refresh_interval: u8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct CachedSunSyncState {
    key_entity: Option<Entity>,
    cascades: usize,
    min_dist_bits: u32,
    max_dist_bits: u32,
    first_cascade_bits: u32,
    volumetric_light_active: bool,
    cam_entity: Entity,
    contact_shadows_active: bool,
    contact_steps: u32,
    contact_length_bits: u32,
    contact_thickness_bits: u32,
    rim_removed_entity: Option<Entity>,
}

/// Marker added by [`sync_shadow_caster_frustum_culling`] when an out-of-frustum mesh
/// temporarily receives [`NotShadowCaster`] so user-authored `NotShadowCaster` entities
/// are never unintentionally stripped (`DEF-TWIN-08`).
#[derive(Component, Debug, Clone, Copy, Default)]
pub struct FrustumCulledShadowCaster;

/// World-space AABB summary of active 3D scene geometry for adaptive shadow frustum fitting (`DEF-TWIN-08`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SceneShadowBounds {
    /// World-space center of active scene geometry.
    pub center: Vec3,
    /// World-space half-extents of active scene geometry.
    pub half_extents: Vec3,
}

/// Runtime sun & shadow summary per canvas slot.
#[derive(Resource, Debug, Clone, Default)]
pub struct SunShadowRuntimeState {
    /// Status entries keyed by canvas slot.
    pub slots: HashMap<usize, SlotSunStatus>,
    /// Active normalized direction *towards* the sun per canvas slot (used by PBR SSS shader, `DEF-TWIN-12`).
    pub sun_dirs: HashMap<usize, Vec3>,
    /// Per-slot monotonic frame counter used to gate `refresh_interval` shadow updates (`DEF-TWIN-08`).
    pub frame_counters: HashMap<usize, u64>,
    /// Frame number on which shadow cascades/direction were last refreshed per slot (`DEF-TWIN-08`).
    pub last_shadow_refresh_frame: HashMap<usize, u64>,
    /// Per-slot cached component attachment state to avoid per-frame `.insert`/`.remove` churn.
    pub(super) cached_sync: HashMap<usize, CachedSunSyncState>,
}

impl SunShadowRuntimeState {
    /// Returns the normalized direction pointing towards the active key sun light for `slot`.
    #[must_use]
    pub fn slot_sun_dir(&self, slot: usize) -> Option<Vec3> {
        self.sun_dirs.get(&slot).copied()
    }
}

/// Resolves safe cascade count (`1` on WebGL2 or `Standard`, `1..=4` on WebGPU `Cascaded`).
#[must_use]
pub fn resolve_cascade_count(sun: &TwinSunSettings, is_webgpu: bool) -> usize {
    if !is_webgpu || sun.shadow_type == TwinShadowKind::Standard {
        1
    } else {
        usize::from(sun.cascades).clamp(1, 4)
    }
}

/// Resolves shadow maximum distance in meters from `shadow_range_mode` and `max_building_height`.
#[must_use]
pub fn resolve_shadow_distance(sun: &TwinSunSettings) -> f32 {
    let raw = match sun.shadow_range_mode {
        TwinShadowRangeMode::Default | TwinShadowRangeMode::AutoUpdate => {
            if sun.spatial_size_m.is_finite() {
                sun.spatial_size_m.clamp(30.0, 2_000.0)
            } else {
                200.0
            }
        }
        TwinShadowRangeMode::ManualFrustum => {
            if sun.shadow_frustum_size.is_finite() {
                sun.shadow_frustum_size.clamp(30.0, 4_000.0)
            } else {
                1_024.0
            }
        }
        TwinShadowRangeMode::AreaBox => {
            let extent = sun
                .shadow_area_size
                .map_or(sun.spatial_size_m, |s| s[0].abs().max(s[2].abs()));
            let center_reach = sun.shadow_area_center.iter().fold(0.0_f32, |acc, v| {
                if v.is_finite() { acc.max(v.abs()) } else { acc }
            });
            if extent.is_finite() {
                (extent + center_reach * 0.25).clamp(30.0, 4_000.0)
            } else {
                200.0
            }
        }
    };
    let min_height = if sun.max_building_height.is_finite() {
        sun.max_building_height.clamp(10.0, 1_000.0)
    } else {
        100.0
    };
    let base = raw.max(min_height);
    let adaptive = if sun.spatial_adaptive {
        base * 0.85
    } else {
        base
    };
    if sun.auto_calc_shadow_z_bounds {
        (adaptive + min_height * 0.25).clamp(30.0, 4_000.0)
    } else {
        adaptive.clamp(30.0, 4_000.0)
    }
}

/// Resolves tight `(minimum_distance, maximum_distance)` cascade bounds using real scene geometry
/// bounds and camera position when `spatial_adaptive` or `auto_calc_shadow_z_bounds` is enabled (`DEF-TWIN-08`).
#[must_use]
pub fn resolve_shadow_bounds_adaptive(
    sun: &TwinSunSettings,
    scene_bounds: Option<SceneShadowBounds>,
    cam_pos: Vec3,
) -> (f32, f32) {
    let base_max = resolve_shadow_distance(sun);
    let Some(bounds) = scene_bounds else {
        return (0.1, base_max);
    };
    if !cam_pos.is_finite() || !bounds.center.is_finite() || !bounds.half_extents.is_finite() {
        return (0.1, base_max);
    }
    let scene_radius = bounds.half_extents.length().max(5.0);
    let cam_dist = cam_pos.distance(bounds.center);
    let max_dist = if sun.spatial_adaptive {
        let tight_far = (cam_dist + scene_radius * 1.15).clamp(30.0, base_max);
        if sun.auto_calc_shadow_z_bounds {
            let vertical_pad = (bounds.half_extents.y * 2.0)
                .max(sun.max_building_height.clamp(10.0, 1_000.0))
                * 0.25;
            (tight_far + vertical_pad).clamp(30.0, 4_000.0)
        } else {
            tight_far
        }
    } else if sun.auto_calc_shadow_z_bounds {
        let vertical_span = (bounds.half_extents.y * 2.0).clamp(0.0, 1_000.0);
        (base_max.min((cam_dist + scene_radius + vertical_span * 0.35).max(30.0)))
            .clamp(30.0, 4_000.0)
    } else {
        base_max
    };
    let min_dist = if sun.auto_calc_shadow_z_bounds {
        (cam_dist - scene_radius * 1.1).clamp(0.1, (max_dist * 0.25).max(0.1))
    } else {
        0.1
    };
    (min_dist, max_dist.max(min_dist + 10.0))
}

/// Resolves **E1**-safe Bevy shadow biases (`shadow_depth_bias >= 0.015`, `shadow_normal_bias >= 0.8`),
/// scaling Babylon-magnitude schema biases to Bevy units to prevent ground `Y=0` shadow acne/moire.
#[must_use]
pub fn resolve_shadow_biases(sun: &TwinSunSettings) -> (f32, f32) {
    let raw_depth = if sun.shadow_type == TwinShadowKind::Standard {
        sun.shadow_bias2
    } else {
        sun.shadow_bias
    };
    let raw_normal = if sun.shadow_type == TwinShadowKind::Standard {
        sun.shadow_normal_bias2
    } else {
        sun.shadow_normal_bias
    };
    let depth_bias = if raw_depth.is_finite() {
        (raw_depth * 4.0).clamp(0.015, 0.25)
    } else {
        0.02
    };
    let normal_bias = if raw_normal.is_finite() {
        (raw_normal * 1_000.0).clamp(0.8, 4.0)
    } else {
        1.2
    };
    (depth_bias, normal_bias)
}

/// Resolves clamped shadow map size (`512`, `1024`, `2048`, or `4096` on WebGPU; max `2048` on WebGL2).
#[must_use]
pub fn resolve_shadow_map_resolution(sun: &TwinSunSettings, is_webgpu: bool) -> usize {
    let max_size = if is_webgpu { 4096 } else { 2048 };
    let clamped = (sun.shadow_resolution as usize).clamp(512, max_size);
    if clamped >= 3072 && is_webgpu {
        4096
    } else if clamped >= 1536 {
        2048
    } else if clamped >= 768 {
        1024
    } else {
        512
    }
}

/// Inputs for [`sync_sun_and_shadows`].
pub struct SunShadowSyncInput<'a> {
    /// Canvas slot index.
    pub slot: usize,
    /// Active sky configuration.
    pub sky: &'a TwinSkySettings,
    /// Active post-process exposure mode (`Manual` vs `BasicAuto` / `HistogramAuto`).
    pub exposure_mode: TwinExposureMode,
    /// True when a 3D viewport is active.
    pub active_3d: bool,
    /// True when the slot renders inside an embedded `SceneView::Board` sub-viewport.
    pub is_embedded_viewport: bool,
    /// True when `quality.disable_prepass` is set.
    pub disable_prepass: bool,
    /// True when Light-3D performance culling is active.
    pub light3d_active: bool,
    /// True when dynamic WebGPU `Atmosphere` is active on this slot.
    pub atmosphere_active: bool,
    /// Camera entity (`Camera3d`).
    pub cam_entity: Entity,
    /// Key directional light entity (`lights[0]`).
    pub key_light: Option<Entity>,
    /// Rim/fill directional light entity (`lights[1]`).
    pub rim_light: Option<Entity>,
    /// Weather surface & lightning modifiers for this frame.
    pub weather: SlotSurfaceModifiers,
    /// Active camera world position for adaptive shadow frustum fitting (`DEF-TWIN-08`).
    pub cam_pos: Vec3,
    /// Optional resolved world-space scene geometry bounds (`DEF-TWIN-08`).
    pub scene_bounds: Option<SceneShadowBounds>,
}

/// Folds `rim_light` / `sun_shadow_fill_light_color` fill contribution into `GlobalAmbientLight`
/// on WebGL2 where `MAX_DIRECTIONAL_LIGHTS == 1` restricts directional lights to `key_light` only.
pub fn fold_rim_fill_into_ambient(
    ambient_light: &mut GlobalAmbientLight,
    sky: &TwinSkySettings,
    solar: &SolarLightingSample,
) {
    let sun = &sky.sun;
    let shadow_soften = 1.0 + (1.0 - sun.shadow_strength.clamp(0.0, 1.0)) * 1.4;
    let fill_color = sun
        .sun_shadow_fill_light_color
        .as_deref()
        .and_then(parse_hex_color);
    let (rim_col, rim_illum) = if let Some(fill) = fill_color {
        let srgb = fill.to_srgba();
        let luma = srgb.red * 0.2126 + srgb.green * 0.7152 + srgb.blue * 0.0722;
        if luma > 0.01 {
            (fill, solar.rim_illuminance * shadow_soften * 1.25)
        } else {
            (solar.rim_color, solar.rim_illuminance * shadow_soften)
        }
    } else {
        (solar.rim_color, solar.rim_illuminance * shadow_soften)
    };

    let fill_brightness = (rim_illum * 0.14).clamp(0.0, 600.0);
    if fill_brightness <= 0.001 {
        return;
    }
    let base_brightness = ambient_light.brightness.max(0.0);
    let total_brightness = (base_brightness + fill_brightness).clamp(0.0, 4_000.0);
    if total_brightness <= 0.001 {
        return;
    }
    let mix_t = (fill_brightness / total_brightness).clamp(0.0, 1.0);
    let base_s = ambient_light.color.to_srgba();
    let fill_s = rim_col.to_srgba();
    ambient_light.color = Color::srgb(
        (base_s.red + (fill_s.red - base_s.red) * mix_t).clamp(0.0, 1.0),
        (base_s.green + (fill_s.green - base_s.green) * mix_t).clamp(0.0, 1.0),
        (base_s.blue + (fill_s.blue - base_s.blue) * mix_t).clamp(0.0, 1.0),
    );
    ambient_light.brightness = total_brightness;
}

/// Resolves contact shadow parameters `(linear_steps, ray_length, thickness)` from
/// ShanHaiBi `contact_shadows` settings.
///
/// Official ShanHaiBi spec: `intensity` (`亮度`, `0..1`) = `0` produces darkest/thickest
/// contact shadows, while `1` means fully bright (no contact shadows).
#[must_use]
pub fn resolve_contact_shadow_params(
    contact: &digitaltwin_scene::TwinContactShadowsSettings,
) -> Option<(u32, f32, f32)> {
    if !contact.enabled {
        return None;
    }
    let brightness = if contact.intensity.is_finite() {
        contact.intensity.clamp(0.0, 1.0)
    } else {
        0.2
    };
    if brightness >= 0.995 {
        return None;
    }
    let steps = u32::from(contact.step_count.clamp(1, 100).min(32));
    let length = if contact.ray_length.is_finite() {
        (contact.ray_length * 0.002).clamp(0.15, 2.5)
    } else {
        1.0
    };
    let thickness = (0.04 + (1.0 - brightness) * 0.20).clamp(0.04, 0.24);
    Some((steps, length, thickness))
}

/// Synchronizes key/rim `DirectionalLight`, `CascadeShadowConfig`, `DirectionalLightShadowMap`,
/// `VolumetricLight`, and WebGPU `ContactShadows` for a canvas slot.
#[allow(clippy::too_many_arguments)]
pub fn sync_sun_and_shadows<F: QueryFilter>(
    input: SunShadowSyncInput<'_>,
    clock: &SceneRuntimeClock,
    sun_state: &mut SunShadowRuntimeState,
    shadow_map: &mut DirectionalLightShadowMap,
    ambient_light: &mut GlobalAmbientLight,
    commands: &mut Commands,
    dir_lights: &mut Query<(&mut DirectionalLight, &mut Transform), F>,
) {
    let is_webgpu = cfg!(any(feature = "webgpu", not(target_arch = "wasm32")));
    let hour = clock.solar_hour(input.slot);
    let solar = compute_solar_lighting(hour, input.sky);
    let sun = &input.sky.sun;

    let shadows_enabled = input.active_3d && sun.shadows_enabled && !input.light3d_active;
    let cascades = resolve_cascade_count(sun, is_webgpu);
    let (min_dist, max_dist) =
        resolve_shadow_bounds_adaptive(sun, input.scene_bounds, input.cam_pos);
    let lambda = if sun.shadow_lambda.is_finite() {
        sun.shadow_lambda.clamp(0.01, 1.0)
    } else {
        1.0
    };
    let first_cascade = (max_dist * (0.22 - 0.14 * lambda)).clamp(min_dist + 4.0, max_dist * 0.5);
    let (depth_bias, normal_bias) = resolve_shadow_biases(sun);
    let resolution = resolve_shadow_map_resolution(sun, is_webgpu);
    let contact_params =
        if input.active_3d && is_webgpu && !input.disable_prepass && !input.light3d_active {
            resolve_contact_shadow_params(&sun.contact_shadows)
        } else {
            None
        };
    let contact_shadows_active = contact_params.is_some();
    // Allow VolumetricLight in embedded 3D viewports too when WebGPU + PrePass + shadows are active (`DEF-TWIN-08`).
    let volumetric_light_active = input.active_3d
        && is_webgpu
        && !input.disable_prepass
        && shadows_enabled
        && (input.sky.fog.volumetric_enabled || sun.god_rays.enabled);

    let frame_idx = {
        let counter = sun_state.frame_counters.entry(input.slot).or_insert(0);
        let cur = *counter;
        *counter = counter.wrapping_add(1);
        cur
    };
    let refresh_interval_u64 = u64::from(sun.refresh_interval.max(1));
    let prev_cached = sun_state.cached_sync.get(&input.slot).cloned();
    let force_shadow_refresh = prev_cached
        .as_ref()
        .is_none_or(|prev| prev.key_entity != input.key_light || prev.cascades != cascades);
    let should_refresh_shadows = force_shadow_refresh || (frame_idx % refresh_interval_u64 == 0);

    // Update global shadow map size on shadow refresh ticks.
    if should_refresh_shadows && shadow_map.size != resolution {
        shadow_map.size = resolution;
    }

    let auto_lighting = compute_auto_exposure_lighting_scale(input.exposure_mode, input.sky, hour);
    let secondary_scale = auto_lighting.map_or(1.0, |(_, scale)| scale);

    // Overcast / lightning modulation on key sunlight.
    let rain_dim = if matches!(
        input.weather.weather_type,
        digitaltwin_scene::TwinWeatherKind::Rain | digitaltwin_scene::TwinWeatherKind::Snow
    ) {
        0.72
    } else {
        1.0
    };
    let lightning_boost = 1.0 + input.weather.lightning_flash * 1.6;
    let atmo_gain = 1.0;

    let (contact_steps, contact_length, contact_thickness) =
        contact_params.unwrap_or((16, 1.0, 0.2));

    if let Some(key_entity) = input.key_light
        && let Ok((mut light, mut tf)) = dir_lights.get_mut(key_entity)
    {
        let base_key_lux = auto_lighting.map_or(solar.key_illuminance, |(k, _)| k);
        let raw_illuminance = if sun.intensity <= 0.001 {
            0.0
        } else {
            base_key_lux * rain_dim * lightning_boost * atmo_gain
        };
        let target_illuminance = raw_illuminance.clamp(0.0, 120_000.0);
        if (light.illuminance - target_illuminance).abs() > 1e-3 {
            light.illuminance = target_illuminance;
        }

        let base_rgb = solar.key_color.to_srgba();
        let tint = if input.weather.lightning_flash > 0.05 {
            let f = input.weather.lightning_flash.clamp(0.0, 1.0);
            Color::srgb(
                base_rgb.red * (1.0 - f) + 0.85 * f,
                base_rgb.green * (1.0 - f) + 0.92 * f,
                base_rgb.blue * (1.0 - f) + 1.0 * f,
            )
        } else {
            solar.key_color
        };
        if light.color != tint {
            light.color = tint;
        }
        let strength = if sun.shadow_strength.is_finite() {
            sun.shadow_strength.clamp(0.0, 1.0)
        } else {
            1.0
        };
        let effective_shadows = shadows_enabled && strength > 0.01;
        if light.shadow_maps_enabled != effective_shadows {
            light.shadow_maps_enabled = effective_shadows;
        }
        if light.contact_shadows_enabled != contact_shadows_active {
            light.contact_shadows_enabled = contact_shadows_active;
        }
        if should_refresh_shadows {
            sun_state
                .last_shadow_refresh_frame
                .insert(input.slot, frame_idx);
            if (light.shadow_depth_bias - depth_bias).abs() > 1e-6 {
                light.shadow_depth_bias = depth_bias;
            }
            if (light.shadow_normal_bias - normal_bias).abs() > 1e-6 {
                light.shadow_normal_bias = normal_bias;
            }
            if tf.rotation != solar.key_rotation {
                tf.rotation = solar.key_rotation;
            }

            let cascade_changed = prev_cached.as_ref().is_none_or(|prev| {
                prev.key_entity != Some(key_entity)
                    || prev.cascades != cascades
                    || prev.min_dist_bits != min_dist.to_bits()
                    || prev.max_dist_bits != max_dist.to_bits()
                    || prev.first_cascade_bits != first_cascade.to_bits()
            });
            if cascade_changed {
                let cascade_cfg = CascadeShadowConfigBuilder {
                    num_cascades: cascades,
                    minimum_distance: min_dist,
                    maximum_distance: max_dist,
                    first_cascade_far_bound: first_cascade,
                    overlap_proportion: 0.2,
                }
                .build();
                commands.entity(key_entity).insert(cascade_cfg);
            }
        }

        let vol_changed = prev_cached.as_ref().is_none_or(|prev| {
            prev.key_entity != Some(key_entity)
                || prev.volumetric_light_active != volumetric_light_active
        });
        if vol_changed {
            if volumetric_light_active {
                commands.entity(key_entity).insert(VolumetricLight);
            } else {
                commands.entity(key_entity).remove::<VolumetricLight>();
            }
        }
    }

    if is_webgpu {
        if let Some(rim_entity) = input.rim_light
            && let Ok((mut light, mut tf)) = dir_lights.get_mut(rim_entity)
        {
            let shadow_soften = 1.0 + (1.0 - sun.shadow_strength.clamp(0.0, 1.0)) * 1.4;
            let fill_color = sun
                .sun_shadow_fill_light_color
                .as_deref()
                .and_then(parse_hex_color);
            let (target_color, target_illum) = if let Some(fill) = fill_color {
                let srgb = fill.to_srgba();
                let luma = srgb.red * 0.2126 + srgb.green * 0.7152 + srgb.blue * 0.0722;
                if luma > 0.01 {
                    (
                        fill,
                        solar.rim_illuminance * shadow_soften * 1.25 * secondary_scale,
                    )
                } else {
                    (
                        solar.rim_color,
                        solar.rim_illuminance * shadow_soften * secondary_scale,
                    )
                }
            } else {
                (
                    solar.rim_color,
                    solar.rim_illuminance * shadow_soften * secondary_scale,
                )
            };
            if light.color != target_color {
                light.color = target_color;
            }
            if (light.illuminance - target_illum).abs() > 1e-3 {
                light.illuminance = target_illum;
            }
            if light.shadow_maps_enabled {
                light.shadow_maps_enabled = false;
            }
            if light.contact_shadows_enabled {
                light.contact_shadows_enabled = false;
            }
            if tf.rotation != solar.rim_rotation {
                tf.rotation = solar.rim_rotation;
            }
        }
    } else {
        if let Some(rim_entity) = input.rim_light
            && prev_cached
                .as_ref()
                .is_none_or(|prev| prev.rim_removed_entity != Some(rim_entity))
        {
            commands.entity(rim_entity).remove::<DirectionalLight>();
        }
        if input.active_3d && !input.light3d_active {
            let mut scaled_solar = solar;
            scaled_solar.rim_illuminance *= secondary_scale;
            fold_rim_fill_into_ambient(ambient_light, input.sky, &scaled_solar);
        }
    }

    #[cfg(feature = "webgpu")]
    {
        let contact_changed = prev_cached.as_ref().is_none_or(|prev| {
            prev.cam_entity != input.cam_entity
                || prev.contact_shadows_active != contact_shadows_active
                || (contact_shadows_active
                    && (prev.contact_steps != contact_steps
                        || prev.contact_length_bits != contact_length.to_bits()
                        || prev.contact_thickness_bits != contact_thickness.to_bits()))
        });
        if contact_changed {
            if contact_shadows_active {
                commands.entity(input.cam_entity).insert(ContactShadows {
                    linear_steps: contact_steps,
                    thickness: contact_thickness,
                    length: contact_length,
                });
            } else {
                commands.entity(input.cam_entity).remove::<ContactShadows>();
            }
        }
    }
    #[cfg(not(feature = "webgpu"))]
    {
        let _ = &commands;
    }

    let cached_min_bits = if should_refresh_shadows {
        min_dist.to_bits()
    } else {
        prev_cached
            .as_ref()
            .map_or(min_dist.to_bits(), |p| p.min_dist_bits)
    };
    let cached_max_bits = if should_refresh_shadows {
        max_dist.to_bits()
    } else {
        prev_cached
            .as_ref()
            .map_or(max_dist.to_bits(), |p| p.max_dist_bits)
    };
    let cached_first_bits = if should_refresh_shadows {
        first_cascade.to_bits()
    } else {
        prev_cached
            .as_ref()
            .map_or(first_cascade.to_bits(), |p| p.first_cascade_bits)
    };

    sun_state.cached_sync.insert(
        input.slot,
        CachedSunSyncState {
            key_entity: input.key_light,
            cascades,
            min_dist_bits: cached_min_bits,
            max_dist_bits: cached_max_bits,
            first_cascade_bits: cached_first_bits,
            volumetric_light_active,
            cam_entity: input.cam_entity,
            contact_shadows_active,
            contact_steps,
            contact_length_bits: contact_length.to_bits(),
            contact_thickness_bits: contact_thickness.to_bits(),
            rim_removed_entity: if !is_webgpu { input.rim_light } else { None },
        },
    );

    let sun_dir = (solar.key_rotation * Vec3::Z).normalize_or(Vec3::new(0.4, 0.78, 0.48));
    sun_state.sun_dirs.insert(input.slot, sun_dir);

    sun_state.slots.insert(
        input.slot,
        SlotSunStatus {
            shadows_enabled,
            cascades,
            shadow_resolution: resolution,
            contact_shadows_active,
            god_rays_active: input.active_3d
                && (sun.god_rays.enabled || input.sky.lens_flare_intensity > 0.01),
            cull_outside_frustum: sun.cull_outside_frustum,
            refresh_interval: sun.refresh_interval.max(1),
        },
    );
}

type ShadowCasterMeshQueryItem<'a> = (
    Entity,
    &'a crate::scene3d::TwinSceneEntity,
    &'a GlobalTransform,
    &'a Aabb,
    Option<&'a NotShadowCaster>,
    Option<&'a FrustumCulledShadowCaster>,
);

/// Dynamically adds/removes [`NotShadowCaster`] (guarded by [`FrustumCulledShadowCaster`])
/// for 3D scene mesh entities outside the active camera frustum when `sun.cull_outside_frustum`
/// is enabled on the slot (`DEF-TWIN-08`).
pub fn sync_shadow_caster_frustum_culling(
    mut commands: Commands,
    sun_state: Res<SunShadowRuntimeState>,
    cameras: Query<(&Camera, &Frustum, Option<&RenderLayers>), With<Camera3d>>,
    meshes_q: Query<ShadowCasterMeshQueryItem<'_>, With<Mesh3d>>,
) {
    let mut slot_frusta: HashMap<usize, Vec<Frustum>> = HashMap::new();
    for (cam, frustum, layers) in &cameras {
        if !cam.is_active {
            continue;
        }
        for (&slot, status) in &sun_state.slots {
            if !status.shadows_enabled || !status.cull_outside_frustum {
                continue;
            }
            if layers.is_none_or(|rl| rl.intersects(&RenderLayers::layer(slot))) {
                slot_frusta.entry(slot).or_default().push(*frustum);
            }
        }
    }

    for (entity, twin_ent, gt, aabb, not_caster, culled_marker) in &meshes_q {
        let Some(frusta) = slot_frusta.get(&twin_ent.slot) else {
            if culled_marker.is_some() {
                commands
                    .entity(entity)
                    .remove::<(NotShadowCaster, FrustumCulledShadowCaster)>();
            }
            continue;
        };
        let world_center = gt.transform_point(Vec3::from(aabb.center));
        let scale = gt.to_scale_rotation_translation().0.abs();
        if !world_center.is_finite() || !scale.is_finite() {
            continue;
        }
        let max_scale = scale.x.max(scale.y).max(scale.z).max(1e-3);
        // Conservative shadow-overhang expansion so tall casters near frustum edges keep casting into view.
        let radius = aabb.half_extents.length() * max_scale * 1.25 + 4.0;
        let sphere = Sphere {
            center: Vec3A::from(world_center),
            radius,
        };
        let in_any_frustum = frusta.iter().any(|f| f.intersects_sphere(&sphere, true));
        if in_any_frustum {
            if culled_marker.is_some() {
                commands
                    .entity(entity)
                    .remove::<(NotShadowCaster, FrustumCulledShadowCaster)>();
            }
        } else if not_caster.is_none() {
            commands
                .entity(entity)
                .insert((NotShadowCaster, FrustumCulledShadowCaster));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webgl2_clamps_cascades_to_one_and_resolution_to_2048() {
        let mut sun = TwinSunSettings {
            shadow_type: TwinShadowKind::Cascaded,
            cascades: 4,
            shadow_resolution: 4096,
            ..TwinSunSettings::default()
        };

        assert_eq!(resolve_cascade_count(&sun, false), 1);
        assert_eq!(resolve_cascade_count(&sun, true), 4);
        assert_eq!(resolve_shadow_map_resolution(&sun, false), 2048);
        assert_eq!(resolve_shadow_map_resolution(&sun, true), 4096);

        sun.shadow_type = TwinShadowKind::Standard;
        assert_eq!(resolve_cascade_count(&sun, true), 1);
    }

    #[test]
    fn e1_bias_scaling_prevents_tiny_babylon_biases() {
        let sun = TwinSunSettings {
            shadow_bias: 0.0005,
            shadow_normal_bias: 0.0001,
            ..TwinSunSettings::default()
        };
        let (depth, normal) = resolve_shadow_biases(&sun);
        assert!(
            depth >= 0.015,
            "E1 depth bias must be >= 0.015, got {depth}"
        );
        assert!(normal >= 0.8, "E1 normal bias must be >= 0.8, got {normal}");
    }

    #[test]
    fn shadow_distance_honors_range_modes_and_max_building_height() {
        let mut sun = TwinSunSettings {
            spatial_size_m: 120.0,
            max_building_height: 240.0,
            ..TwinSunSettings::default()
        };
        assert!((resolve_shadow_distance(&sun) - 240.0).abs() < 1e-4);

        sun.shadow_range_mode = TwinShadowRangeMode::ManualFrustum;
        sun.shadow_frustum_size = 900.0;
        assert!((resolve_shadow_distance(&sun) - 900.0).abs() < 1e-4);

        sun.shadow_range_mode = TwinShadowRangeMode::AreaBox;
        sun.shadow_area_size = Some([420.0, 80.0, 680.0]);
        assert!((resolve_shadow_distance(&sun) - 680.0).abs() < 1e-4);
    }

    #[test]
    fn webgl2_folds_fill_light_and_shadow_strength_into_ambient() {
        let mut sky = TwinSkySettings::default();
        sky.sun.shadow_strength = 0.2;
        sky.sun.sun_shadow_fill_light_color = Some("#ff6622".into());
        let solar = compute_solar_lighting(12.0, &sky);

        let mut ambient = GlobalAmbientLight {
            color: Color::srgb(0.2, 0.3, 0.4),
            brightness: 200.0,
            ..default()
        };
        let initial_brightness = ambient.brightness;
        fold_rim_fill_into_ambient(&mut ambient, &sky, &solar);

        assert!(
            ambient.brightness > initial_brightness,
            "fill contribution must boost ambient brightness"
        );
        let srgb = ambient.color.to_srgba();
        assert!(
            srgb.red > srgb.blue,
            "warm #ff6622 fill color must shift ambient red ({}) > blue ({})",
            srgb.red,
            srgb.blue
        );
    }

    #[test]
    fn contact_shadow_brightness_1_disables_and_0_maximizes_thickness() {
        let mut cfg = digitaltwin_scene::TwinContactShadowsSettings {
            enabled: false,
            intensity: 0.2,
            step_count: 16,
            ray_length: 500.0,
        };
        assert!(resolve_contact_shadow_params(&cfg).is_none());

        cfg.enabled = true;
        cfg.intensity = 1.0;
        assert!(
            resolve_contact_shadow_params(&cfg).is_none(),
            "brightness=1.0 must disable contact shadows"
        );

        cfg.intensity = 0.0;
        let (steps0, len0, thick0) =
            resolve_contact_shadow_params(&cfg).expect("brightness=0.0 enables contact shadows");
        assert_eq!(steps0, 16);
        assert!((len0 - 1.0).abs() < 1e-4);

        cfg.intensity = 0.5;
        let (_, _, thick_mid) =
            resolve_contact_shadow_params(&cfg).expect("brightness=0.5 enables contact shadows");
        assert!(
            thick0 > thick_mid,
            "darker brightness=0 ({thick0}) must produce thicker contact shadow than 0.5 ({thick_mid})"
        );

        cfg.intensity = f32::NAN;
        assert!(
            resolve_contact_shadow_params(&cfg).is_some(),
            "non-finite brightness must fall back to default 0.2"
        );
    }

    #[test]
    fn def_twin_08_adaptive_shadow_bounds_and_frustum_culling_toggle() {
        // 1. Adaptive shadow bounds shrink cascade far distance tightly around small scenes
        let sun = digitaltwin_scene::TwinSunSettings {
            max_building_height: 200.0,
            spatial_adaptive: true,
            auto_calc_shadow_z_bounds: true,
            ..Default::default()
        };

        let bounds = SceneShadowBounds {
            center: Vec3::new(0.0, 5.0, 0.0),
            half_extents: Vec3::new(20.0, 8.0, 20.0),
        };
        let (min_d, max_d) =
            resolve_shadow_bounds_adaptive(&sun, Some(bounds), Vec3::new(0.0, 30.0, 80.0));
        assert!(
            min_d > 10.0,
            "auto_calc_shadow_z_bounds should advance min_d, got {min_d}"
        );
        assert!(
            max_d < 300.0,
            "spatial_adaptive should tighten max_d well below 1000m, got {max_d}"
        );

        // 2. sync_shadow_caster_frustum_culling adds NotShadowCaster for far off-frustum meshes
        //    and removes it when cull_outside_frustum is disabled, preserving manual NotShadowCaster.
        let mut app = App::new();
        let mut rt = SunShadowRuntimeState::default();
        rt.slots.insert(
            0,
            SlotSunStatus {
                shadows_enabled: true,
                cull_outside_frustum: true,
                ..SlotSunStatus::default()
            },
        );
        app.insert_resource(rt);
        app.add_systems(Update, sync_shadow_caster_frustum_culling);

        // Camera looking toward -Z from origin with a frustum covering Z in [-100, -0.1]
        let proj = Projection::Perspective(PerspectiveProjection {
            fov: 60_f32.to_radians(),
            aspect_ratio: 16.0 / 9.0,
            near: 0.1,
            far: 100.0,
            ..Default::default()
        });
        let cam_tf = GlobalTransform::IDENTITY;
        let frustum = proj.compute_frustum(&cam_tf);
        app.world_mut()
            .spawn((Camera::default(), Camera3d::default(), frustum));

        let in_view = app
            .world_mut()
            .spawn((
                crate::scene3d::TwinSceneEntity {
                    slot: 0,
                    layer_id: "in-view".into(),
                    is_root: true,
                },
                Mesh3d::default(),
                bevy::camera::primitives::Aabb::from_min_max(Vec3::splat(-1.0), Vec3::splat(1.0)),
                GlobalTransform::from_translation(Vec3::new(0.0, 0.0, -20.0)),
            ))
            .id();
        let behind_cam = app
            .world_mut()
            .spawn((
                crate::scene3d::TwinSceneEntity {
                    slot: 0,
                    layer_id: "behind-cam".into(),
                    is_root: true,
                },
                Mesh3d::default(),
                bevy::camera::primitives::Aabb::from_min_max(Vec3::splat(-1.0), Vec3::splat(1.0)),
                GlobalTransform::from_translation(Vec3::new(0.0, 0.0, 50.0)),
            ))
            .id();
        let manual_no_shadow = app
            .world_mut()
            .spawn((
                crate::scene3d::TwinSceneEntity {
                    slot: 0,
                    layer_id: "manual-no-shadow".into(),
                    is_root: true,
                },
                Mesh3d::default(),
                bevy::camera::primitives::Aabb::from_min_max(Vec3::splat(-1.0), Vec3::splat(1.0)),
                GlobalTransform::from_translation(Vec3::new(0.0, 0.0, 50.0)),
                bevy::light::NotShadowCaster,
            ))
            .id();

        app.update();
        assert!(
            !app.world()
                .entity(in_view)
                .contains::<bevy::light::NotShadowCaster>()
        );
        assert!(
            app.world()
                .entity(behind_cam)
                .contains::<bevy::light::NotShadowCaster>()
        );
        assert!(
            app.world()
                .entity(behind_cam)
                .contains::<FrustumCulledShadowCaster>()
        );
        assert!(
            !app.world()
                .entity(manual_no_shadow)
                .contains::<FrustumCulledShadowCaster>()
        );

        // Disable culling: system-culled entity restores casting; manually flagged keeps NotShadowCaster.
        app.world_mut()
            .resource_mut::<SunShadowRuntimeState>()
            .slots
            .get_mut(&0)
            .expect("slot 0")
            .cull_outside_frustum = false;
        app.update();
        assert!(
            !app.world()
                .entity(behind_cam)
                .contains::<bevy::light::NotShadowCaster>()
        );
        assert!(
            app.world()
                .entity(manual_no_shadow)
                .contains::<bevy::light::NotShadowCaster>()
        );
    }
}
