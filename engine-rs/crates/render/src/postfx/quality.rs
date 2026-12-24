//! ENU world origin, day/night cycle clock, Light-3D policy (`E10`), quality/MSAA, and PrePass (`U8.3`, `E3`).

use bevy::{platform::collections::HashMap, prelude::*, render::render_resource::TextureUsages};
use digitaltwin_scene::{
    TwinAntiAliasingMode, TwinDayNightMode, TwinDayNightSettings, TwinExposureMode,
    TwinLight3dMode, TwinLight3dSettings, TwinNodeKind, TwinNodePayload, TwinPostProcessSettings,
    TwinPropValue, TwinRenderQualitySettings, TwinSceneDocument, TwinSceneNode, TwinSceneSettings,
    TwinSkySettings, TwinWorldOriginSettings,
};

use crate::node_props::prop_bool_opt as node_prop_bool_flag;

const WGS84_SEMI_MAJOR_M: f64 = 6_378_137.0;
const WGS84_ECCENTRICITY_SQ: f64 = 6.694_379_990_141_316e-3;
const MANUAL_HOUR_TRANSITION_SEC: f32 = 0.55;

#[derive(Debug, Clone, Copy)]
struct ManualHourTransition {
    target: f32,
    from: f32,
    delta: f32,
    elapsed_sec: f32,
}

impl ManualHourTransition {
    fn advance(&mut self, hour: f32, target: f32, dt_sec: f32) -> f32 {
        if self.target != target {
            let forward = (target - hour).rem_euclid(24.0);
            *self = Self {
                target,
                from: hour,
                delta: if forward > 12.0 {
                    forward - 24.0
                } else {
                    forward
                },
                elapsed_sec: 0.0,
            };
        }
        self.elapsed_sec =
            (self.elapsed_sec + dt_sec.clamp(0.0, 0.1).max(0.0)).min(MANUAL_HOUR_TRANSITION_SEC);
        if self.elapsed_sec >= MANUAL_HOUR_TRANSITION_SEC {
            return self.target;
        }
        let t = self.elapsed_sec / MANUAL_HOUR_TRANSITION_SEC;
        normalize_hour(self.from + self.delta * (t * t * (3.0 - 2.0 * t)))
    }
}

/// Runtime day/night clock state across canvas slots (`F3.3`).
#[derive(Resource, Debug, Clone, Default)]
pub struct SceneRuntimeClock {
    /// Per-slot active solar hour (`0.0..24.0`).
    pub slot_hours: HashMap<usize, f32>,
    /// Per-slot elapsed accumulator in hours for `Elapsed` mode.
    elapsed_hours: HashMap<usize, f32>,
    /// Per-slot last sampled solar elevation (radians).
    pub slot_elevations_rad: HashMap<usize, f32>,
    /// Per-slot last sampled night state (`hour < 6.0 || hour >= 18.0`).
    pub slot_is_night: HashMap<usize, bool>,
    manual_transitions: HashMap<usize, ManualHourTransition>,
    board_ids: HashMap<usize, String>,
}

impl SceneRuntimeClock {
    /// Clears the previous board's clock state when a slot starts displaying a new board.
    pub fn set_slot_board(&mut self, slot: usize, board_id: &str) {
        if self.board_ids.get(&slot).map(String::as_str) != Some(board_id) {
            self.clear_slot(slot);
            self.board_ids.insert(slot, board_id.to_owned());
        }
    }

    /// Clears clock state for a closed surface or a slot without an active 3D board.
    pub fn clear_slot(&mut self, slot: usize) {
        self.slot_hours.remove(&slot);
        self.elapsed_hours.remove(&slot);
        self.slot_elevations_rad.remove(&slot);
        self.slot_is_night.remove(&slot);
        self.manual_transitions.remove(&slot);
        self.board_ids.remove(&slot);
    }

    /// Advances or resolves the solar hour for `slot` from `settings`, `dt_sec`, and `unix_sec`.
    pub fn update_slot(
        &mut self,
        slot: usize,
        settings: &TwinDayNightSettings,
        dt_sec: f32,
        unix_sec: f64,
    ) -> f32 {
        if settings.mode != TwinDayNightMode::Manual {
            self.manual_transitions.remove(&slot);
        }
        let hour = match settings.mode {
            TwinDayNightMode::Manual => {
                let target = normalize_hour(settings.hour);
                let hour = self.slot_hours.get(&slot).copied().unwrap_or(target);
                self.manual_transitions
                    .entry(slot)
                    .or_insert(ManualHourTransition {
                        target,
                        from: target,
                        delta: 0.0,
                        elapsed_sec: MANUAL_HOUR_TRANSITION_SEC,
                    })
                    .advance(hour, target, dt_sec)
            }
            TwinDayNightMode::Elapsed => {
                let cycle_min = if settings.cycle_minutes.is_finite() {
                    settings.cycle_minutes.clamp(0.5, 60.0)
                } else {
                    10.0
                };
                let hours_per_sec = 24.0 / (cycle_min * 60.0);
                let base = self
                    .elapsed_hours
                    .entry(slot)
                    .or_insert_with(|| normalize_hour(settings.hour));
                let step = dt_sec.max(0.0) * hours_per_sec;
                *base = normalize_hour(*base + step);
                *base
            }
            TwinDayNightMode::System => {
                let offset_sec = f64::from(settings.timezone.clamp(-12, 14)) * 3600.0;
                let local_sec = (unix_sec + offset_sec).rem_euclid(86_400.0);
                normalize_hour((local_sec / 3600.0) as f32)
            }
        };
        let elev = solar_elevation_rad(hour);
        self.slot_hours.insert(slot, hour);
        self.slot_elevations_rad.insert(slot, elev);
        self.slot_is_night.insert(slot, is_night_hour(hour));
        hour
    }

    /// Returns the resolved solar hour for `slot`, defaulting to noon (`12.0`).
    #[must_use]
    pub fn solar_hour(&self, slot: usize) -> f32 {
        self.slot_hours.get(&slot).copied().unwrap_or(12.0)
    }

    /// Returns whether `slot` is currently in night phase (`hour < 6.0 || hour >= 18.0`).
    #[must_use]
    pub fn is_night(&self, slot: usize) -> bool {
        self.slot_is_night.get(&slot).copied().unwrap_or(false)
    }

    /// Returns the solar elevation angle in radians for `slot`.
    #[must_use]
    pub fn solar_elevation_rad(&self, slot: usize) -> f32 {
        self.slot_elevations_rad
            .get(&slot)
            .copied()
            .unwrap_or_else(|| solar_elevation_rad(self.solar_hour(slot)))
    }
}

/// Normalizes a 24-hour clock value into `[0.0, 24.0)`.
#[must_use]
pub fn normalize_hour(hour: f32) -> f32 {
    if hour.is_finite() {
        hour.rem_euclid(24.0)
    } else {
        12.0
    }
}

/// Returns `true` when `hour` corresponds to nighttime (`< 6:00` or `>= 18:00`).
#[must_use]
pub fn is_night_hour(hour: f32) -> bool {
    let h = normalize_hour(hour);
    !(6.0..18.0).contains(&h)
}

/// Computes solar elevation angle in radians (`-pi/2..=pi/2`) for a 24H solar clock.
#[must_use]
pub fn solar_elevation_rad(hour: f32) -> f32 {
    let h = normalize_hour(hour);
    // 12:00 = zenith (~68 deg), 06:00/18:00 = horizon (0 deg), 00:00 = nadir (-68 deg).
    let phase = ((h - 6.0) / 24.0) * std::f32::consts::TAU;
    phase.sin() * 1.186_823_9
}

/// Fades daylight illumination after sunset while retaining some night-time fill.
pub(crate) fn daylight_lighting_scale(elevation_rad: f32) -> f32 {
    0.08 + 0.92 * (elevation_rad.min(0.0) * 2.85).exp()
}

/// Computes the true geometric unit direction vector **pointing toward the sun** from 24H solar
/// clock and azimuth.
///
/// Unlike `compute_solar_lighting().key_rotation * Vec3::Z` (which switches to the elevated
/// moonlight shadow direction at night), this vector tracks the actual sun elevation so it goes
/// cleanly below the horizon (`y < 0`) at night — preventing phantom daytime sun disks, Mie
/// halos, lens flares, and sun god rays during night hours.
#[must_use]
pub fn compute_true_sun_direction(hour: f32, azimuth_deg: f32) -> Vec3 {
    let elev = solar_elevation_rad(hour);
    let azim = if azimuth_deg.is_finite() {
        azimuth_deg.to_radians()
    } else {
        0.0
    };
    Vec3::new(
        -azim.sin() * elev.cos(),
        elev.sin(),
        -azim.cos() * elev.cos(),
    )
    .normalize_or(Vec3::Y)
}

/// Computed directional & ambient lighting derived from day/night hour and sky settings.
#[derive(Debug, Clone, Copy)]
pub struct SolarLightingSample {
    /// Key directional light rotation quaternion.
    pub key_rotation: Quat,
    /// Key directional light illuminance (lux).
    pub key_illuminance: f32,
    /// Key directional light color.
    pub key_color: Color,
    /// Rim directional light rotation quaternion.
    pub rim_rotation: Quat,
    /// Rim directional light illuminance (lux).
    pub rim_illuminance: f32,
    /// Rim directional light color.
    pub rim_color: Color,
    /// Global ambient light color.
    pub ambient_color: Color,
    /// Global ambient light brightness.
    pub ambient_brightness: f32,
    /// True when solar elevation is below horizon (`is_night_hour`).
    pub is_night: bool,
}

/// Evaluates physically coherent day/night sun, moon, and ambient lighting from [`TwinSkySettings`].
#[must_use]
pub fn compute_solar_lighting(hour: f32, sky: &TwinSkySettings) -> SolarLightingSample {
    let h = normalize_hour(hour);
    let elev = solar_elevation_rad(h);
    let azim = sky.sun.azimuth_deg.to_radians();
    let base_sun = sky.sun.intensity.max(0.0);
    let sun_tint = parse_hex_color(&sky.sun.color).unwrap_or(Color::srgb(0.98, 0.97, 0.94));
    let sun_rgb = sun_tint.to_srgba();

    let day_factor = (elev.sin().max(0.0)).powf(0.75);
    let twilight = ((-elev.abs() * 4.5).exp()).clamp(0.0, 1.0);
    let is_night = is_night_hour(h);
    let night_depth = if is_night {
        (-elev / 1.186_823_9).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let night_curve = (night_depth * night_depth).clamp(0.0, 1.0);
    let daylight_scale = daylight_lighting_scale(elev);

    // Light direction points from sun towards origin; pitch negative rotates -Z downward.
    // Lower lunar elevation (0.28..0.68 rad) casts longer shadows across ground and buildings
    // while sweeping lunar azimuth across night hours (e.g. 22:00..22:48) so shading shifts visibly.
    let effective_elev = if is_night {
        (0.28 + 0.40 * (1.0 - night_depth)).clamp(0.24, 0.72)
    } else {
        elev.clamp(0.06, 1.35)
    };
    let phase_azim = ((h - 6.0) / 24.0) * std::f32::consts::TAU;
    let effective_azim = if is_night {
        azim + phase_azim.cos() * 1.35
    } else {
        azim
    };
    let sun_dir = Vec3::new(
        effective_azim.sin() * effective_elev.cos(),
        -effective_elev.sin(),
        effective_azim.cos() * effective_elev.cos(),
    )
    .normalize_or(Vec3::NEG_Y);
    let key_rotation = Transform::IDENTITY.looking_to(sun_dir, Vec3::Y).rotation;

    let eff_sun = if base_sun <= 2.0 {
        base_sun.max(0.0)
    } else {
        2.0 + (base_sun.min(100.0) - 2.0).ln_1p() * 0.65
    };
    let key_illuminance =
        (520.0 + day_factor * 1_650.0 + twilight * 280.0) * eff_sun * daylight_scale;

    let key_color = if !sky.sun.atmosphere_tint {
        // Official ShanHaiBi spec: when `颜色受大气影响` is unchecked, `太阳光颜色` is used directly
        // as the final directional light color without atmospheric Rayleigh/Mie scattering shift.
        sun_tint
    } else if is_night {
        // Cool silver-blue at dusk shifting smoothly toward deeper indigo toward midnight.
        Color::srgb(
            (sun_rgb.red * (0.62 - 0.28 * night_curve)).clamp(0.0, 1.0),
            (sun_rgb.green * (0.72 - 0.24 * night_curve)).clamp(0.0, 1.0),
            (sun_rgb.blue * (0.96 - 0.14 * night_curve)).clamp(0.0, 1.0),
        )
    } else {
        // Subtle warm tint only near true sunrise/sunset (< ~17 deg); keep 08:00..16:00 crisp neutral daylight
        // so Bevy WebGPU Atmosphere Rayleigh scattering does not double-orange the sky and ground.
        let low_sun = (1.0 - (elev / 0.30).clamp(0.0, 1.0)).powi(2);
        Color::srgb(
            (sun_rgb.red * (1.0 - 0.04 * low_sun)).clamp(0.0, 1.0),
            (sun_rgb.green * (1.0 - 0.16 * low_sun)).clamp(0.0, 1.0),
            (sun_rgb.blue * (1.0 - 0.30 * low_sun)).clamp(0.0, 1.0),
        )
    };

    let rim_azim = if is_night {
        effective_azim + 2.55
    } else {
        azim + 2.55
    };
    let rim_elev = if is_night { 0.14_f32 } else { 0.36_f32 };
    let rim_dir = Vec3::new(
        rim_azim.sin() * rim_elev.cos(),
        -rim_elev.sin(),
        rim_azim.cos() * rim_elev.cos(),
    )
    .normalize_or(Vec3::NEG_Y);
    let rim_rotation = Transform::IDENTITY.looking_to(rim_dir, Vec3::Y).rotation;
    let rim_illuminance = if is_night {
        (340.0 - 175.0 * night_curve) * daylight_scale
    } else {
        340.0 + day_factor * 520.0
    };
    let rim_color = if is_night {
        Color::srgb(
            (0.38 - 0.16 * night_curve).clamp(0.0, 1.0),
            (0.52 - 0.16 * night_curve).clamp(0.0, 1.0),
            (0.84 - 0.14 * night_curve).clamp(0.0, 1.0),
        )
    } else {
        Color::srgb(0.76, 0.85, 0.98)
    };

    let amb_scale = sky.ambient.intensity.max(0.0);
    let top = parse_hex_color(&sky.ambient.top_color).unwrap_or(Color::srgb(0.54, 0.71, 0.97));
    let bot = parse_hex_color(&sky.ambient.bottom_color).unwrap_or(Color::srgb(0.13, 0.16, 0.22));
    let top_s = top.to_srgba();
    let bot_s = bot.to_srgba();
    let mix_t = if is_night {
        (0.42 - 0.22 * night_curve).clamp(0.15, 0.45)
    } else {
        0.55 + 0.35 * day_factor
    };
    let ambient_color = Color::srgb(
        bot_s.red + (top_s.red - bot_s.red) * mix_t,
        bot_s.green + (top_s.green - bot_s.green) * mix_t,
        bot_s.blue + (top_s.blue - bot_s.blue) * mix_t,
    );
    let ambient_brightness = if is_night {
        (180.0 - 100.0 * night_curve) * amb_scale.clamp(0.0, 4.0) * daylight_scale.sqrt()
    } else {
        let day_amb_eff = if amb_scale <= 0.001 {
            0.0
        } else {
            (0.28 + 0.72 * amb_scale).clamp(0.0, 4.0)
        };
        (180.0 + day_factor * 260.0) * day_amb_eff
    };

    SolarLightingSample {
        key_rotation,
        key_illuminance,
        key_color,
        rim_rotation,
        rim_illuminance,
        rim_color,
        ambient_color,
        ambient_brightness,
        is_night,
    }
}

/// Computes physical auto-exposure lighting `(key_illuminance_lux, secondary_light_scale)`
/// for `TwinExposureMode::BasicAuto` / `HistogramAuto` (**E2**).
///
/// Returns `None` in `TwinExposureMode::Manual` so manual scene lighting remains unchanged.
#[must_use]
pub fn compute_auto_exposure_lighting_scale(
    exposure_mode: TwinExposureMode,
    sky: &TwinSkySettings,
    solar_hour: f32,
) -> Option<(f32, f32)> {
    if exposure_mode == TwinExposureMode::Manual {
        return None;
    }
    let h = normalize_hour(solar_hour);
    let elev = solar_elevation_rad(h);
    let day_factor = (elev.sin().max(0.0)).powf(0.75);
    let is_night = is_night_hour(h);
    let sun_i = if sky.sun.intensity.is_finite() {
        sky.sun.intensity.max(0.0)
    } else {
        0.0
    };

    let key_lux = if is_night {
        (sun_i * 0.25).clamp(0.0, 2_000.0)
    } else {
        (sun_i * 10.0 * (0.20 + 0.80 * day_factor)).clamp(0.0, 120_000.0)
    };

    let secondary_scale = if sun_i < 100.0 {
        if !sky.sun.affect_sky { 0.02 } else { 0.08 }
    } else {
        (sun_i / 10_000.0).clamp(0.15, 1.0)
    };

    Some((key_lux, secondary_scale))
}

/// Resolves the active ENU origin `(lon, lat, alt)` from `world_origin` and `active_preset_index`.
#[must_use]
pub fn resolve_world_origin_llh(origin: &TwinWorldOriginSettings) -> [f64; 3] {
    if let Some(idx) = origin.active_preset_index
        && let Some(preset) = origin.presets.get(idx as usize)
    {
        return [preset.lon, preset.lat, preset.alt];
    }
    [origin.lon, origin.lat, origin.alt]
}

fn geodetic_to_ecef(lon_deg: f64, lat_deg: f64, alt_m: f64) -> [f64; 3] {
    let lat_rad = lat_deg.clamp(-90.0, 90.0).to_radians();
    let lon_rad = lon_deg.to_radians();
    let (sin_lat, cos_lat) = lat_rad.sin_cos();
    let (sin_lon, cos_lon) = lon_rad.sin_cos();
    let n = WGS84_SEMI_MAJOR_M / (1.0 - WGS84_ECCENTRICITY_SQ * sin_lat * sin_lat).sqrt();
    let x = (n + alt_m) * cos_lat * cos_lon;
    let y = (n + alt_m) * cos_lat * sin_lon;
    let z = (n * (1.0 - WGS84_ECCENTRICITY_SQ) + alt_m) * sin_lat;
    [x, y, z]
}

/// Double-precision WGS84 ECEF->ENU offset `[east, up, south]` in meters (`DEF-TWIN-07`).
#[must_use]
pub fn lon_lat_alt_to_enu_f64(
    lon: f64,
    lat: f64,
    alt: f64,
    origin_lon: f64,
    origin_lat: f64,
    origin_alt: f64,
) -> [f64; 3] {
    if ![lon, lat, alt, origin_lon, origin_lat, origin_alt]
        .into_iter()
        .all(f64::is_finite)
    {
        return [0.0, 0.0, 0.0];
    }
    let p = geodetic_to_ecef(lon, lat, alt);
    let o = geodetic_to_ecef(origin_lon, origin_lat, origin_alt);
    let dx = p[0] - o[0];
    let dy = p[1] - o[1];
    let dz = p[2] - o[2];

    let lat_rad = origin_lat.clamp(-90.0, 90.0).to_radians();
    let lon_rad = origin_lon.to_radians();
    let (sin_lat, cos_lat) = lat_rad.sin_cos();
    let (sin_lon, cos_lon) = lon_rad.sin_cos();

    let east = -sin_lon * dx + cos_lon * dy;
    let north = -sin_lat * cos_lon * dx - sin_lat * sin_lon * dy + cos_lat * dz;
    let up = cos_lat * cos_lon * dx + cos_lat * sin_lon * dy + sin_lat * dz;
    [east, up, -north]
}

/// Converts `(lon, lat, alt)` relative to `(origin_lon, origin_lat, origin_alt)` into
/// Bevy right-handed Y-up ENU world coordinates `(East = +X, Up = +Y, South = +Z / North = -Z)`.
#[must_use]
pub fn enu_offset_vec3(
    lon: f64,
    lat: f64,
    alt: f64,
    origin_lon: f64,
    origin_lat: f64,
    origin_alt: f64,
) -> Vec3 {
    let [east, up, south] =
        lon_lat_alt_to_enu_f64(lon, lat, alt, origin_lon, origin_lat, origin_alt);
    Vec3::new(east as f32, up as f32, south as f32)
}

fn node_origin_preset_index(node: &TwinSceneNode) -> Option<u32> {
    for key in ["origin-current", "originPresetIndex"] {
        if let Some(val) = node.extra_props.get(key) {
            let parsed = match val {
                digitaltwin_scene::TwinPropValue::Int(i) if *i >= 0 => u32::try_from(*i).ok(),
                digitaltwin_scene::TwinPropValue::Float(f) if f.is_finite() && *f >= 0.0 => {
                    Some(*f as u32)
                }
                digitaltwin_scene::TwinPropValue::Str(s) => s.trim().parse::<u32>().ok(),
                _ => None,
            };
            if parsed.is_some() {
                return parsed;
            }
        }
    }
    None
}

/// Returns `true` when `node` participates in Shanhaibi's `needCompareCityOrigin` gating
/// (e.g. `模型 > 3D地图` root `gltfModel` nodes or nodes explicitly marked `needCompareCityOrigin`).
#[must_use]
pub fn is_origin_compared_node(node: &TwinSceneNode) -> bool {
    if let Some(flag) = node_prop_bool_flag(node, &["needCompareCityOrigin"]) {
        return flag;
    }
    node_prop_bool_flag(node, &["isMap3d"]).unwrap_or(false)
}

/// Evaluates Shanhaibi's `compareCityOrigin()` visibility rule on a scene node:
/// - Always `true` when `!is_origin_compared_node(node)` or `origin.adaptive` is `true`.
/// - When `origin.adaptive` is `false`, returns `false` if `independent_origin` is enabled,
///   or if the node's `origin-current` (`originPresetIndex`) differs from `origin.active_preset_index`.
#[must_use]
pub fn matches_city_origin(node: &TwinSceneNode, origin: &TwinWorldOriginSettings) -> bool {
    if !is_origin_compared_node(node) || origin.adaptive {
        return true;
    }
    let independent_enabled = node
        .independent_origin
        .as_ref()
        .is_some_and(|ind| ind.enabled)
        || node_prop_bool_flag(node, &["independent-origin-enable"]).unwrap_or(false);
    if independent_enabled {
        return false;
    }
    if let Some(node_idx) = node_origin_preset_index(node)
        && (!origin.presets.is_empty() || origin.active_preset_index.is_some())
    {
        let active_idx = origin.active_preset_index.unwrap_or(0);
        return node_idx == active_idx;
    }
    true
}

/// Resolves a node's world position in the scene's ENU frame (`F3.4`), optionally using
/// full `f64` double-precision offset arithmetic when `high_pos_precision` is enabled (`DEF-TWIN-07`).
#[must_use]
pub fn resolve_node_enu_position_with_precision(
    node: &TwinSceneNode,
    origin: &TwinWorldOriginSettings,
    high_pos_precision: bool,
) -> Vec3 {
    let local = Vec3::from_array(node.position);
    let offset_f64: [f64; 3] = if let Some(ind) = &node.independent_origin
        && ind.enabled
    {
        let [ox, oy, oz] = resolve_world_origin_llh(origin);
        let [e, u, s] = lon_lat_alt_to_enu_f64(ind.lon, ind.lat, ind.alt, ox, oy, oz);
        [e, u, s]
    } else if origin.adaptive
        && is_origin_compared_node(node)
        && let Some(preset_idx) = node_origin_preset_index(node)
        && let Some(preset) = origin.presets.get(preset_idx as usize)
    {
        let [ox, oy, oz] = resolve_world_origin_llh(origin);
        let [e, u, s] = lon_lat_alt_to_enu_f64(preset.lon, preset.lat, preset.alt, ox, oy, oz);
        [e, u, s]
    } else {
        [0.0, 0.0, 0.0]
    };
    let pos = if high_pos_precision {
        Vec3::new(
            (f64::from(local.x) + offset_f64[0]) as f32,
            (f64::from(local.y) + offset_f64[1]) as f32,
            (f64::from(local.z) + offset_f64[2]) as f32,
        )
    } else {
        local
            + Vec3::new(
                offset_f64[0] as f32,
                offset_f64[1] as f32,
                offset_f64[2] as f32,
            )
    };
    if pos.is_finite() { pos } else { local }
}

/// Resolves a node's world position in the scene's ENU frame (`F3.4`).
///
/// Supports both `independent_origin` and adaptive multi-origin preset offsets (`origin.adaptive`).
#[must_use]
pub fn resolve_node_enu_position(node: &TwinSceneNode, origin: &TwinWorldOriginSettings) -> Vec3 {
    resolve_node_enu_position_with_precision(node, origin, false)
}

/// Returns the clamped plotting scale multiplier from [`TwinSceneSettings`].
#[must_use]
pub fn effective_plot_scale(settings: &TwinSceneSettings) -> f32 {
    if settings.plot_scale.is_finite() {
        settings.plot_scale.clamp(0.05, 50.0)
    } else {
        1.0
    }
}

/// Evaluates whether a node kind belongs to the interactive plotting layers (`标绘层`)
/// kept active under Light-3D (`E10`), vs heavy 3D geometry/vegetation layers culled by Light-3D.
#[must_use]
pub const fn is_light3d_plotting_or_helper_node(kind: TwinNodeKind) -> bool {
    matches!(
        kind,
        TwinNodeKind::Marker
            | TwinNodeKind::Flyline
            | TwinNodeKind::Fence
            | TwinNodeKind::Pipeline
            | TwinNodeKind::Streamer
            | TwinNodeKind::Polygon
            | TwinNodeKind::Heatmap
            | TwinNodeKind::VideoFusion
            | TwinNodeKind::MilitaryPlot
            | TwinNodeKind::TransformGroup
            | TwinNodeKind::SpotLight
            | TwinNodeKind::PointLight
            | TwinNodeKind::Panorama
    )
}

/// Returns `true` when `kind` must be hidden/culled under active Light-3D mode (`E10`).
#[must_use]
pub const fn should_cull_node_for_light3d(light3d_active: bool, kind: TwinNodeKind) -> bool {
    light3d_active && !is_light3d_plotting_or_helper_node(kind)
}

/// Classifies whether a browser user-agent/query represents a mobile web browser (`E10`),
/// excluding Shanhaibi companion remote-control native apps (`ShanHaiBiApp`, `DigitalTwinViewer`,
/// `RemoteControlApp`, `?companionApp=1`, `?companion_app=1`).
#[must_use]
pub fn is_mobile_browser_ua(ua: &str, search: &str) -> bool {
    let lower = ua.to_ascii_lowercase();
    let lower_search = search.to_ascii_lowercase();
    let is_companion_app = [
        "shanhaibiapp",
        "digitaltwinviewer",
        "remotecontrolapp",
        "companionapp=1",
        "companion_app=1",
    ]
    .iter()
    .any(|marker| lower.contains(marker) || lower_search.contains(marker));
    if is_companion_app {
        return false;
    }
    ["android", "iphone", "ipad", "ipod", "mobile", "harmonyos"]
        .iter()
        .any(|needle| lower.contains(needle))
}

/// Minimum consecutive low-FPS frames (`< 24 FPS`) required before latching Light-3D on,
/// preventing single-frame spikes and culling-induced 60 FPS <-> 20 FPS oscillation (`DEF-TWIN-20`).
pub const LIGHT3D_LOW_FPS_HYSTERESIS_FRAMES: u32 = 30;
/// Default Light-3D binary/snapshot cache budget (`512 MiB`).
pub const DEFAULT_LIGHT3D_CACHE_BUDGET_BYTES: usize = 512 * 1024 * 1024;
/// Minimum clamped Light-3D cache budget (`64 MiB`).
const MIN_LIGHT3D_CACHE_BUDGET_BYTES: usize = 64 * 1024 * 1024;
/// Maximum clamped Light-3D cache budget (`2 GiB`).
const MAX_LIGHT3D_CACHE_BUDGET_BYTES: usize = 2 * 1024 * 1024 * 1024;

/// Normalizes `min_gpu_score` into the unified `0..=100` score scale (`DEF-TWIN-20`).
///
/// Values `<= 100` pass through directly; legacy 3DMark-style values `> 100` (e.g. `5000`)
/// are scaled down by `100` and clamped to `100` so discrete GPUs are never falsely downgraded.
#[must_use]
pub fn normalize_light3d_min_gpu_score(raw: u32) -> u32 {
    if raw <= 100 {
        raw
    } else {
        ((f64::from(raw) / 100.0).round() as u32).clamp(1, 100)
    }
}

/// Normalizes Light-3D `cache_bytes` accepting both MB values (`1..=65536`, e.g. `512` from UI)
/// and raw byte values (`> 65536`, e.g. `536_870_912` from legacy presets) into bytes (`DEF-TWIN-17`).
#[must_use]
pub fn normalize_light3d_cache_budget_bytes(raw: u64) -> usize {
    if raw == 0 {
        return DEFAULT_LIGHT3D_CACHE_BUDGET_BYTES;
    }
    let bytes_u64 = if raw <= 65_536 {
        raw.saturating_mul(1024 * 1024)
    } else {
        raw
    };
    let clamped = bytes_u64.clamp(
        MIN_LIGHT3D_CACHE_BUDGET_BYTES as u64,
        MAX_LIGHT3D_CACHE_BUDGET_BYTES as u64,
    );
    usize::try_from(clamped).unwrap_or(DEFAULT_LIGHT3D_CACHE_BUDGET_BYTES)
}

/// Runtime Light-3D (`轻3D`) evaluation state per canvas slot (`F4.1`, `E10`, `DEF-TWIN-02/17/20`).
#[derive(Resource, Debug, Clone, Default)]
pub struct Light3dRuntimeState {
    /// Per-slot active Light-3D boolean.
    pub slot_active: HashMap<usize, bool>,
    /// Per-slot consecutive `< 24 FPS` frame counter for hysteresis.
    low_fps_frames: HashMap<usize, u32>,
    /// Per-slot one-way FPS latch preventing cull->60fps->rebuild->20fps flicker.
    fps_latched: HashMap<usize, bool>,
    /// Per-slot normalized Light-3D cache budget in bytes.
    slot_cache_budget_bytes: HashMap<usize, usize>,
}

/// Inputs used to evaluate whether Light-3D fallback is active for a frame.
#[derive(Debug, Clone, Copy)]
pub struct Light3dEvalContext {
    /// True when running on a software/CPU rasterizer (e.g. SwiftShader/llvmpipe).
    pub software_rasterizer: bool,
    /// True when running inside a mobile web browser (never companion native app per `E10`).
    pub is_mobile_browser: bool,
    /// Measured rolling FPS (`0.0` if unknown).
    pub current_fps: f32,
    /// Estimated GPU score (`0..=100`).
    pub gpu_score: u32,
    /// True when the active scene actually has at least one valid pre-rendered snapshot (`DEF-TWIN-02`).
    pub has_valid_snapshot: bool,
}

impl Default for Light3dEvalContext {
    fn default() -> Self {
        Self {
            software_rasterizer: false,
            is_mobile_browser: false,
            current_fps: 60.0,
            gpu_score: 100,
            has_valid_snapshot: true,
        }
    }
}

impl Light3dRuntimeState {
    /// Evaluates and records Light-3D status for `slot` (`E10`, `DEF-TWIN-02/17/20`).
    pub fn evaluate_slot(
        &mut self,
        slot: usize,
        settings: &TwinLight3dSettings,
        ctx: Light3dEvalContext,
    ) -> bool {
        let budget = normalize_light3d_cache_budget_bytes(settings.cache_bytes);
        self.slot_cache_budget_bytes.insert(slot, budget);

        if settings.mode != TwinLight3dMode::AutoByPerformance {
            self.low_fps_frames.remove(&slot);
            self.fps_latched.remove(&slot);
        }

        if !ctx.has_valid_snapshot {
            self.low_fps_frames.insert(slot, 0);
            self.slot_active.insert(slot, false);
            return false;
        }

        let active = match settings.mode {
            TwinLight3dMode::Off | TwinLight3dMode::PromptBeforeLoad => false,
            TwinLight3dMode::On => true,
            TwinLight3dMode::MobileOnly => ctx.is_mobile_browser,
            TwinLight3dMode::AutoByPerformance => {
                let min_score = normalize_light3d_min_gpu_score(settings.min_gpu_score);
                let static_low = ctx.software_rasterizer || ctx.gpu_score < min_score;
                let latched = self.fps_latched.get(&slot).copied().unwrap_or(false);
                if !latched {
                    if ctx.current_fps > 0.0 && ctx.current_fps < 24.0 {
                        let count = self.low_fps_frames.entry(slot).or_insert(0);
                        *count = count.saturating_add(1);
                        if *count >= LIGHT3D_LOW_FPS_HYSTERESIS_FRAMES {
                            self.fps_latched.insert(slot, true);
                        }
                    } else if ctx.current_fps >= 30.0 {
                        self.low_fps_frames.insert(slot, 0);
                    }
                }
                static_low || self.fps_latched.get(&slot).copied().unwrap_or(false)
            }
        };
        self.slot_active.insert(slot, active);
        active
    }

    /// Returns whether Light-3D is currently active for `slot`.
    #[must_use]
    pub fn is_active(&self, slot: usize) -> bool {
        self.slot_active.get(&slot).copied().unwrap_or(false)
    }

    /// Returns the normalized Light-3D cache budget in bytes for `slot` (`DEF-TWIN-17`).
    #[must_use]
    pub fn cache_budget_bytes(&self, slot: usize) -> usize {
        self.slot_cache_budget_bytes
            .get(&slot)
            .copied()
            .unwrap_or(DEFAULT_LIGHT3D_CACHE_BUDGET_BYTES)
    }

    /// Clears any latched FPS Light-3D downgrade for `slot` (e.g. on scene reload).
    pub fn reset_slot(&mut self, slot: usize) {
        self.slot_active.remove(&slot);
        self.low_fps_frames.remove(&slot);
        self.fps_latched.remove(&slot);
        self.slot_cache_budget_bytes.remove(&slot);
    }
}

/// Temporal eye-adaptation state for dynamic Auto Exposure per canvas slot (`DEF-TWIN-07`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AutoExposureTracker {
    /// Current temporally adapted `EV100`.
    pub current_ev100: f32,
    /// Last scene elapsed time in seconds when adaptation stepped.
    pub last_time_sec: f32,
}

/// Runtime PrePass / Deferred status per canvas slot (`F4.4`, `U8.3`, `E3`).
#[derive(Resource, Debug, Clone, Default)]
pub struct PrepassRuntimeState {
    /// Per-slot `(prepass_active, deferred_ssr_active)` flags.
    pub slots: HashMap<usize, SlotPrepassStatus>,
    /// Per-slot cached post-FX fingerprint to skip redundant per-frame component inserts.
    pub(super) last_camera_sync: HashMap<usize, (Entity, u64)>,
    /// Per-slot temporal Auto Exposure eye-adaptation state (`DEF-TWIN-07`).
    pub auto_exposure: HashMap<usize, AutoExposureTracker>,
    /// Per-slot shader warmup manifest/file verified from [`crate::asset_hub::BinaryAssetHub`].
    pub warmed_files: HashMap<usize, String>,
}

/// PrePass and Deferred renderer summary for one slot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SlotPrepassStatus {
    /// True when `PrePassRenderer` is active (depth/motion/prepass available).
    pub prepass_active: bool,
    /// True when **E3** dual gate activates `ScreenSpaceReflections` + Deferred rendering.
    pub deferred_ssr_active: bool,
    /// True when Deferred rendering is enabled (SSR or local spot/point lights on WebGPU).
    pub deferred_active: bool,
    /// True when Motion Blur computes per-object + camera velocity vectors vs camera-only (`DEF-TWIN-23`).
    pub motion_blur_per_object: bool,
    /// True when high position precision (`f64` ENU origin subtraction) is active (`DEF-TWIN-07`).
    pub high_pos_precision: bool,
    /// True when high color precision (`Hdr` 16-bit half-float target) is active (`DEF-TWIN-07`).
    pub high_color_precision: bool,
    /// True when the configured `warmup_file` has been preloaded in `BinaryAssetHub` (`DEF-TWIN-07`).
    pub warmup_file_loaded: bool,
}

fn read_node_prop_bool_ssr(node: &TwinSceneNode, keys: &[&str]) -> Option<bool> {
    for key in keys {
        if let Some(val) = node.extra_props.get(*key) {
            return match val {
                TwinPropValue::Bool(b) => Some(*b),
                TwinPropValue::Str(s) => {
                    let norm = s.trim().to_ascii_lowercase();
                    if matches!(norm.as_str(), "true" | "1") {
                        Some(true)
                    } else if matches!(norm.as_str(), "false" | "0") {
                        Some(false)
                    } else {
                        None
                    }
                }
                TwinPropValue::Int(i) => Some(*i != 0),
                _ => None,
            };
        }
    }
    None
}

fn read_node_prop_f32_ssr(node: &TwinSceneNode, keys: &[&str]) -> Option<f32> {
    for key in keys {
        if let Some(val) = node.extra_props.get(*key) {
            let parsed = match val {
                TwinPropValue::Float(f) => Some(*f as f32),
                TwinPropValue::Int(i) => Some(*i as f32),
                TwinPropValue::Str(s) => s.trim().parse::<f32>().ok(),
                _ => None,
            };
            if let Some(v) = parsed
                && v.is_finite()
            {
                return Some(v);
            }
        }
    }
    None
}

fn resolve_ssr_enabled_with_ancestors(
    doc: &TwinSceneDocument,
    node: &TwinSceneNode,
) -> Option<bool> {
    let mut inherited_ssr: Option<bool> = None;
    let mut parent_opt = node.parent_id.as_deref();
    for _ in 0..8 {
        let Some(pid) = parent_opt else { break };
        let Some(parent) = doc.nodes.iter().find(|n| n.id == pid) else {
            break;
        };
        if !parent.visible {
            return Some(false);
        }
        if inherited_ssr.is_none() {
            inherited_ssr =
                read_node_prop_bool_ssr(parent, &["ssrEnabled", "ssr-enabled", "ssr_enabled"]);
        }
        parent_opt = parent.parent_id.as_deref();
    }
    read_node_prop_bool_ssr(node, &["ssrEnabled", "ssr-enabled", "ssr_enabled"]).or(inherited_ssr)
}

/// Checks **E3** dual gate: at least one material (or visible node `ssrEnabled`/`ssr-enabled`/`ssr_enabled`
/// prop / `preload_ssr`) enables SSR with non-zero roughness or metallic
/// (`ssr_enabled && (roughness > 0 || metallic > 0)`).
#[must_use]
pub fn has_ssr_capable_material(doc: &TwinSceneDocument) -> bool {
    if doc.scene_settings.quality.preload_ssr {
        return true;
    }
    let mat_hit = doc.materials.iter().any(|mat| {
        mat.pbr
            .as_ref()
            .is_some_and(|pbr| pbr.ssr_enabled && (pbr.roughness > 0.0 || pbr.metallic > 0.0))
    });
    if mat_hit {
        return true;
    }

    doc.nodes.iter().any(|node| {
        if !node.visible {
            return false;
        }
        let Some(true) = resolve_ssr_enabled_with_ancestors(doc, node) else {
            return false;
        };
        let bound_pbr = node
            .material_id
            .as_deref()
            .and_then(|id| doc.materials.iter().find(|m| m.id == id))
            .and_then(|m| m.pbr.as_ref());
        let (default_r, default_m) = (0.5_f32, 0.0_f32);
        let roughness = read_node_prop_f32_ssr(node, &["roughness"])
            .or_else(|| bound_pbr.map(|p| p.roughness))
            .unwrap_or(default_r);
        let metallic = read_node_prop_f32_ssr(node, &["metallic"])
            .or_else(|| bound_pbr.map(|p| p.metallic))
            .unwrap_or(default_m);
        roughness > 0.0 || metallic > 0.0
    })
}

/// Returns `true` if `doc` contains at least one visible active `SpotLight` or `PointLight` node.
#[must_use]
pub fn has_active_local_lights(doc: &TwinSceneDocument, is_night: bool) -> bool {
    doc.nodes.iter().any(|node| {
        if !node.visible || (node.night_only && !is_night) {
            return false;
        }
        match &node.payload {
            Some(TwinNodePayload::SpotLight {
                enabled,
                night_only,
                ..
            })
            | Some(TwinNodePayload::PointLight {
                enabled,
                night_only,
                ..
            }) => *enabled && (!*night_only || is_night),
            _ => matches!(
                node.kind,
                TwinNodeKind::SpotLight | TwinNodeKind::PointLight
            ),
        }
    })
}

/// Depth sampling capability resolved for `postfx` pipeline specialization.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum DepthSamplingMode {
    /// Depth sampling disabled (e.g. `disable_prepass`, or WebGL2 with `Msaa != Off`).
    #[default]
    None,
    /// Single-sample `texture_2d<f32>` (`Msaa::Off` + `TEXTURE_BINDING`).
    SingleSample,
    /// Multisampled `texture_multisampled_2d<f32>` (WebGPU/native with `Msaa != Off`).
    Multisampled,
}

/// Resolved Bevy camera quality and prepass configuration for one 3D viewport.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedQualityProfile {
    /// Clamped MSAA sample count (`Off` or `Sample4` on `wasm32`).
    pub msaa: Msaa,
    /// True when Bevy `TemporalAntiAliasing` should be attached.
    pub use_taa: bool,
    /// True when Bevy `Fxaa` fallback should be attached (e.g. TAA requested on WebGL2).
    pub use_fxaa: bool,
    /// Clamped `MainPassResolutionOverride` when `resolution_scale < 1.0`.
    pub resolution_override: Option<UVec2>,
    /// True when `DepthPrepass` should be attached.
    pub depth_prepass: bool,
    /// True when `NormalPrepass` should be attached.
    pub normal_prepass: bool,
    /// True when `MotionVectorPrepass` should be attached.
    pub motion_vector_prepass: bool,
    /// True when `DeferredPrepass` + `DefaultOpaqueRendererMethod::deferred()` are active.
    pub deferred_active: bool,
    /// True when **E3** dual gate activates `ScreenSpaceReflections`.
    pub deferred_ssr_active: bool,
    /// True when `PrePass` is active (`U8.3`).
    pub prepass_active: bool,
    /// Depth texture usages applied to `Camera3d.depth_texture_usages`.
    pub depth_texture_usages: TextureUsages,
    /// Depth sampling mode passed to `postfx` pipeline specialization.
    pub postfx_depth_mode: DepthSamplingMode,
    /// Configured resolution sizing mode (`Component` vs `Screen`).
    pub resolution_mode: digitaltwin_scene::TwinResolutionMode,
    /// Precision flags carried from `TwinRenderQualitySettings`.
    pub high_pos_precision: bool,
    pub high_color_precision: bool,
    pub high_depth_precision: bool,
    /// True when a shader warmup manifest/file is configured.
    pub has_warmup_file: bool,
}

/// Platform capabilities passed to [`resolve_quality_profile`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BackendCapabilities {
    /// True on `wasm32` targets where MSAA is restricted to `Off` (1) or `Sample4` (4).
    pub is_wasm: bool,
    /// True on WebGPU/native; false on WebGL2 fallback.
    pub is_webgpu: bool,
    /// True when `is_night` is active for night-only local lights.
    pub is_night: bool,
}

impl Default for BackendCapabilities {
    fn default() -> Self {
        Self {
            is_wasm: cfg!(target_arch = "wasm32"),
            is_webgpu: cfg!(any(feature = "webgpu", not(target_arch = "wasm32"))),
            is_night: false,
        }
    }
}

/// Resolves safe WebGPU/WebGL2 MSAA, TAA/FXAA, resolution override, and PrePass/Deferred gates.
#[must_use]
pub fn resolve_quality_profile(
    doc: &TwinSceneDocument,
    viewport_phys: UVec2,
    caps: BackendCapabilities,
) -> ResolvedQualityProfile {
    resolve_quality_profile_with_screen(doc, viewport_phys, None, caps)
}

/// Resolves safe WebGPU/WebGL2 quality profile with explicit physical screen size so
/// [`digitaltwin_scene::TwinResolutionMode::Screen`] and [`digitaltwin_scene::TwinResolutionMode::Component`]
/// compute genuinely distinct render targets (`DEF-TWIN-07`).
#[must_use]
pub fn resolve_quality_profile_with_screen(
    doc: &TwinSceneDocument,
    viewport_phys: UVec2,
    screen_phys: Option<UVec2>,
    caps: BackendCapabilities,
) -> ResolvedQualityProfile {
    let quality: &TwinRenderQualitySettings = &doc.scene_settings.quality;
    let pp: &TwinPostProcessSettings = &doc.scene_settings.post_process;
    let prepass_allowed = !quality.disable_prepass;

    // E3 dual gate + U8.3 deferred switch (WebGPU only, requires !disable_prepass).
    let deferred_ssr_active =
        caps.is_webgpu && prepass_allowed && pp.ssr.enabled && has_ssr_capable_material(doc);
    let deferred_active = caps.is_webgpu
        && prepass_allowed
        && (deferred_ssr_active || has_active_local_lights(doc, caps.is_night));

    let want_taa = quality.aa == TwinAntiAliasingMode::Taa;
    let use_taa = want_taa && prepass_allowed && !deferred_active && caps.is_webgpu;
    let use_fxaa = want_taa && !use_taa;

    // On WebGL2, MotionBlur requires Msaa::Off (otherwise MotionBlur forces TEXTURE_BINDING on MSAA depth).
    let webgl2_motion_blur = !caps.is_webgpu && prepass_allowed && pp.motion_blur.enabled;

    let msaa = if use_taa || deferred_active || webgl2_motion_blur {
        Msaa::Off
    } else {
        match quality.aa {
            TwinAntiAliasingMode::None | TwinAntiAliasingMode::Taa => Msaa::Off,
            TwinAntiAliasingMode::Msaa => clamp_msaa_samples(quality.msaa_samples, caps.is_wasm),
        }
    };

    let resolution_override = resolve_resolution_override_for_mode(
        quality.resolution_mode,
        quality.resolution_scale,
        viewport_phys,
        screen_phys,
    );

    let need_ao_depth = prepass_allowed
        && (quality.preload_ao
            || (pp.ao.enabled && pp.ao.mode != digitaltwin_scene::TwinAoMode::Off));
    let need_motion_blur =
        prepass_allowed && pp.motion_blur.enabled && (caps.is_webgpu || msaa == Msaa::Off);
    let need_dof = caps.is_webgpu && prepass_allowed && pp.dof.enabled;
    let need_heat_depth = prepass_allowed && pp.heat_distortion.enabled;
    let need_contact_shadows = caps.is_webgpu
        && prepass_allowed
        && (doc.sky.sun.contact_shadows.enabled || quality.preload_contact_shadow);
    let need_env_sky_depth = doc.sky.clouds.enabled
        || doc.sky.sun.god_rays.enabled
        || quality.preload_volumetric_light
        || doc.sky.lens_flare_intensity > 0.001;

    let depth_prepass = caps.is_webgpu
        && prepass_allowed
        && (use_taa
            || deferred_active
            || quality.high_depth_precision
            || need_dof
            || need_motion_blur
            || need_ao_depth
            || need_heat_depth
            || need_contact_shadows);
    let motion_vector_prepass = use_taa || (caps.is_webgpu && need_motion_blur);
    let normal_prepass = deferred_active;

    let can_read_depth = prepass_allowed && (caps.is_webgpu || msaa == Msaa::Off);
    let depth_texture_usages = if can_read_depth
        && (need_ao_depth
            || need_motion_blur
            || need_dof
            || deferred_active
            || need_contact_shadows
            || need_env_sky_depth)
    {
        TextureUsages::RENDER_ATTACHMENT | TextureUsages::TEXTURE_BINDING
    } else {
        TextureUsages::RENDER_ATTACHMENT
    };

    let postfx_depth_mode = if !can_read_depth || !need_ao_depth {
        DepthSamplingMode::None
    } else if msaa == Msaa::Off {
        DepthSamplingMode::SingleSample
    } else {
        DepthSamplingMode::Multisampled
    };

    ResolvedQualityProfile {
        msaa,
        use_taa,
        use_fxaa,
        resolution_override,
        depth_prepass,
        normal_prepass,
        motion_vector_prepass,
        deferred_active,
        deferred_ssr_active,
        prepass_active: prepass_allowed,
        depth_texture_usages,
        postfx_depth_mode,
        resolution_mode: quality.resolution_mode,
        high_pos_precision: quality.high_pos_precision,
        high_color_precision: quality.high_color_precision,
        high_depth_precision: quality.high_depth_precision,
        has_warmup_file: quality
            .warmup_file
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty()),
    }
}

/// Clamps `msaa_samples` safely: on `wasm32` only `Off` (`<= 1`) and `Sample4` (`>= 2`) are valid.
#[must_use]
pub const fn clamp_msaa_samples(samples: u8, is_wasm: bool) -> Msaa {
    if is_wasm {
        if samples <= 1 {
            Msaa::Off
        } else {
            Msaa::Sample4
        }
    } else {
        match samples {
            0 | 1 => Msaa::Off,
            2 => Msaa::Sample2,
            3..=4 => Msaa::Sample4,
            _ => Msaa::Sample8,
        }
    }
}

/// Computes `MainPassResolutionOverride` distinguishing `Screen` vs `Component` sizing (`DEF-TWIN-07`).
///
/// - `Component`: scales `viewport_phys` directly by `resolution_scale` (`0.2..=1.0`).
/// - `Screen`: computes target density from `screen_phys` (when available) fit to `viewport_phys`'s
///   aspect ratio with `0.25..=1.0` screen-resolution scaling and even-pixel alignment; clamped
///   strictly below `viewport_phys` so Bevy's main pass never exceeds attachment bounds.
#[must_use]
pub fn resolve_resolution_override_for_mode(
    mode: digitaltwin_scene::TwinResolutionMode,
    resolution_scale: f32,
    viewport_phys: UVec2,
    screen_phys: Option<UVec2>,
) -> Option<UVec2> {
    if !resolution_scale.is_finite() || viewport_phys.x <= 2 || viewport_phys.y <= 2 {
        return None;
    }
    match mode {
        digitaltwin_scene::TwinResolutionMode::Component => {
            resolve_resolution_override(resolution_scale, viewport_phys)
        }
        digitaltwin_scene::TwinResolutionMode::Screen => {
            let scale = resolution_scale.clamp(0.25, 1.0);
            let base = screen_phys
                .filter(|s| s.x > 2 && s.y > 2)
                .unwrap_or(viewport_phys);
            let max_w = viewport_phys.x.saturating_sub(1);
            let max_h = viewport_phys.y.saturating_sub(1);
            if max_w < 2 || max_h < 2 {
                return None;
            }
            // Fit scaled screen budget into the viewport's aspect ratio.
            let target_w_f = (base.x as f32) * scale;
            let target_h_f = (base.y as f32) * scale;
            let vp_aspect = (viewport_phys.x as f32) / (viewport_phys.y as f32);
            let fit_w_f = target_w_f.min(target_h_f * vp_aspect);
            let fit_h_f = (fit_w_f / vp_aspect).min(target_h_f);
            if scale >= 0.999 && fit_w_f >= (viewport_phys.x as f32 - 0.5) {
                return None;
            }
            let snap_even = |v: u32, max_v: u32| -> u32 {
                let c = v.clamp(2, max_v);
                if c > 2 && c % 2 == 1 { c - 1 } else { c }
            };
            let clamped_w = snap_even(fit_w_f.round() as u32, max_w);
            let clamped_h = snap_even(fit_h_f.round() as u32, max_h);
            if clamped_w >= viewport_phys.x || clamped_h >= viewport_phys.y {
                return None;
            }
            Some(UVec2::new(clamped_w, clamped_h))
        }
    }
}

/// Computes `MainPassResolutionOverride` clamped strictly within `0.2..1.0` and `< viewport_phys`.
#[must_use]
pub fn resolve_resolution_override(resolution_scale: f32, viewport_phys: UVec2) -> Option<UVec2> {
    if !resolution_scale.is_finite() {
        return None;
    }
    let scale = resolution_scale.clamp(0.2, 1.0);
    if scale >= 0.999 || viewport_phys.x <= 2 || viewport_phys.y <= 2 {
        return None;
    }
    let max_w = viewport_phys.x.saturating_sub(1);
    let max_h = viewport_phys.y.saturating_sub(1);
    if max_w < 2 || max_h < 2 {
        return None;
    }
    let w = ((viewport_phys.x as f32) * scale).round() as u32;
    let h = ((viewport_phys.y as f32) * scale).round() as u32;
    let clamped_w = w.clamp(2, max_w);
    let clamped_h = h.clamp(2, max_h);
    if clamped_w >= viewport_phys.x || clamped_h >= viewport_phys.y {
        return None;
    }
    Some(UVec2::new(clamped_w, clamped_h))
}

/// Parses `#RGB`, `#RRGGBB`, or `#RRGGBBAA` CSS hex strings into Bevy [`Color`].
#[must_use]
pub fn parse_hex_color(hex: &str) -> Option<Color> {
    let raw = hex.trim().strip_prefix('#').unwrap_or(hex.trim());
    match raw.len() {
        3 => {
            let bytes = raw.as_bytes();
            let nibble = |b: u8| -> Option<f32> {
                let d = (b as char).to_digit(16)?;
                Some(((d << 4) | d) as f32 / 255.0)
            };
            Some(Color::srgb(
                nibble(bytes[0])?,
                nibble(bytes[1])?,
                nibble(bytes[2])?,
            ))
        }
        6 => {
            let r = u8::from_str_radix(&raw[0..2], 16).ok()?;
            let g = u8::from_str_radix(&raw[2..4], 16).ok()?;
            let b = u8::from_str_radix(&raw[4..6], 16).ok()?;
            Some(Color::srgb(
                f32::from(r) / 255.0,
                f32::from(g) / 255.0,
                f32::from(b) / 255.0,
            ))
        }
        8 => {
            let r = u8::from_str_radix(&raw[0..2], 16).ok()?;
            let g = u8::from_str_radix(&raw[2..4], 16).ok()?;
            let b = u8::from_str_radix(&raw[4..6], 16).ok()?;
            let a = u8::from_str_radix(&raw[6..8], 16).ok()?;
            Some(Color::srgba(
                f32::from(r) / 255.0,
                f32::from(g) / 255.0,
                f32::from(b) / 255.0,
                f32::from(a) / 255.0,
            ))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use digitaltwin_scene::{TwinMaterialDef, TwinMaterialKind, TwinPbrMaterialConfig};

    use super::*;

    #[test]
    fn wasm_msaa_clamps_2_and_8_to_sample4() {
        assert_eq!(clamp_msaa_samples(1, true), Msaa::Off);
        assert_eq!(clamp_msaa_samples(2, true), Msaa::Sample4);
        assert_eq!(clamp_msaa_samples(4, true), Msaa::Sample4);
        assert_eq!(clamp_msaa_samples(8, true), Msaa::Sample4);
    }

    #[test]
    fn resolution_override_clamps_strictly_below_viewport() {
        let vp = UVec2::new(1280, 720);
        assert_eq!(resolve_resolution_override(1.5, vp), None);
        assert_eq!(resolve_resolution_override(1.0, vp), None);
        assert_eq!(
            resolve_resolution_override(0.5, vp),
            Some(UVec2::new(640, 360))
        );
        let tiny = resolve_resolution_override(0.05, vp).expect("clamped to 0.2");
        assert_eq!(tiny, UVec2::new(256, 144));
        // Almost-1.0 scale on small viewport must stay strictly < viewport_phys.
        assert_eq!(
            resolve_resolution_override(0.998, UVec2::new(100, 100)),
            Some(UVec2::new(99, 99))
        );
        // Too-small viewport cannot satisfy strictly smaller >= 2.
        assert_eq!(resolve_resolution_override(0.5, UVec2::new(2, 2)), None);
        assert_eq!(
            resolve_resolution_override(0.5, UVec2::new(3, 100)),
            Some(UVec2::new(2, 50))
        );
    }

    #[test]
    fn depth_texture_usages_always_includes_render_attachment() {
        let doc = TwinSceneDocument::default();
        for caps in [
            BackendCapabilities {
                is_wasm: true,
                is_webgpu: false,
                is_night: false,
            },
            BackendCapabilities {
                is_wasm: true,
                is_webgpu: true,
                is_night: false,
            },
        ] {
            let prof = resolve_quality_profile(&doc, UVec2::new(960, 600), caps);
            assert!(
                prof.depth_texture_usages
                    .contains(TextureUsages::RENDER_ATTACHMENT),
                "depth_texture_usages must always include RENDER_ATTACHMENT"
            );
        }
    }

    #[test]
    fn webgl2_disables_ssr_dof_taa_and_multisampled_depth() {
        let mut doc = TwinSceneDocument::default();
        doc.scene_settings.quality.aa = TwinAntiAliasingMode::Taa;
        doc.scene_settings.post_process.ssr.enabled = true;
        doc.scene_settings.post_process.dof.enabled = true;
        doc.scene_settings.post_process.ao.enabled = true;
        doc.scene_settings.post_process.ao.mode = digitaltwin_scene::TwinAoMode::Gtao;
        doc.materials.push(TwinMaterialDef {
            id: "m1".into(),
            name: "metal".into(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                ssr_enabled: true,
                roughness: 0.2,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        });

        let webgl2 = resolve_quality_profile(
            &doc,
            UVec2::new(1280, 720),
            BackendCapabilities {
                is_wasm: true,
                is_webgpu: false,
                is_night: false,
            },
        );
        assert!(!webgl2.deferred_ssr_active);
        assert!(!webgl2.deferred_active);
        assert!(!webgl2.use_taa);
        assert!(webgl2.use_fxaa);
        assert_eq!(webgl2.msaa, Msaa::Off);
        assert_eq!(webgl2.postfx_depth_mode, DepthSamplingMode::SingleSample);

        // If MSAA is enabled on WebGL2, postfx depth sampling MUST drop to None.
        doc.scene_settings.quality.aa = TwinAntiAliasingMode::Msaa;
        doc.scene_settings.quality.msaa_samples = 4;
        let webgl2_msaa = resolve_quality_profile(
            &doc,
            UVec2::new(1280, 720),
            BackendCapabilities {
                is_wasm: true,
                is_webgpu: false,
                is_night: false,
            },
        );
        assert_eq!(webgl2_msaa.msaa, Msaa::Sample4);
        assert_eq!(webgl2_msaa.postfx_depth_mode, DepthSamplingMode::None);
    }

    #[test]
    fn e3_ssr_dual_gate_requires_material_and_prepass() {
        let mut doc = TwinSceneDocument::default();
        doc.scene_settings.post_process.ssr.enabled = true;
        let webgpu = BackendCapabilities {
            is_wasm: true,
            is_webgpu: true,
            is_night: false,
        };
        // Scene SSR alone without any SSR material must keep deferred off!
        let p0 = resolve_quality_profile(&doc, UVec2::new(1280, 720), webgpu);
        assert!(!p0.deferred_ssr_active);
        assert!(!p0.deferred_active);

        // Adding a material with ssr_enabled && roughness > 0 activates Deferred SSR.
        doc.materials.push(TwinMaterialDef {
            id: "floor".into(),
            name: "floor".into(),
            kind: TwinMaterialKind::Pbr,
            pbr: Some(TwinPbrMaterialConfig {
                ssr_enabled: true,
                roughness: 0.15,
                metallic: 0.0,
                ..TwinPbrMaterialConfig::default()
            }),
            ..TwinMaterialDef::default()
        });
        let p1 = resolve_quality_profile(&doc, UVec2::new(1280, 720), webgpu);
        assert!(p1.deferred_ssr_active);
        assert!(p1.deferred_active);
        assert_eq!(p1.msaa, Msaa::Off);

        // Disabling PrePass turns off SSR even when material qualifies.
        doc.scene_settings.quality.disable_prepass = true;
        let p2 = resolve_quality_profile(&doc, UVec2::new(1280, 720), webgpu);
        assert!(!p2.deferred_ssr_active);
        assert!(!p2.prepass_active);
    }

    #[test]
    fn e3_ssr_dual_gate_checks_visible_node_ssr_props_and_roughness_metallic() {
        let mut doc = TwinSceneDocument::default();
        doc.scene_settings.post_process.ssr.enabled = true;
        let webgpu = BackendCapabilities {
            is_wasm: true,
            is_webgpu: true,
            is_night: false,
        };

        // Invisible node with ssrEnabled must not trigger deferred SSR.
        let mut hidden_gltf = TwinSceneNode {
            id: "hidden-tree".into(),
            kind: TwinNodeKind::GltfModel,
            visible: false,
            ..TwinSceneNode::default()
        };
        hidden_gltf
            .extra_props
            .insert("ssrEnabled".into(), TwinPropValue::Bool(true));
        doc.nodes.push(hidden_gltf);
        assert!(!has_ssr_capable_material(&doc));

        // Visible GltfModel with ssr-enabled=true and roughness=0.0, metallic=0.0 must stay false.
        let mut zero_rm = TwinSceneNode {
            id: "zero-rm".into(),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            ..TwinSceneNode::default()
        };
        zero_rm
            .extra_props
            .insert("ssr-enabled".into(), TwinPropValue::Bool(true));
        zero_rm
            .extra_props
            .insert("roughness".into(), TwinPropValue::Float(0.0));
        zero_rm
            .extra_props
            .insert("metallic".into(), TwinPropValue::Float(0.0));
        doc.nodes.push(zero_rm);
        assert!(!has_ssr_capable_material(&doc));

        // Visible GltfModel with ssr-enabled=true and default or positive roughness/metallic activates SSR.
        let mut valid_gltf = TwinSceneNode {
            id: "car".into(),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            ..TwinSceneNode::default()
        };
        valid_gltf
            .extra_props
            .insert("ssr-enabled".into(), TwinPropValue::Bool(true));
        doc.nodes.push(valid_gltf);
        assert!(has_ssr_capable_material(&doc));
        let prof = resolve_quality_profile(&doc, UVec2::new(1280, 720), webgpu);
        assert!(prof.deferred_ssr_active);
        assert!(prof.deferred_active);

        // Case-insensitive string booleans: "FALSE" must disable, " True " must enable.
        let mut str_doc = TwinSceneDocument::default();
        str_doc.scene_settings.post_process.ssr.enabled = true;
        let mut str_false = TwinSceneNode {
            id: "str-false".into(),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            ..TwinSceneNode::default()
        };
        str_false
            .extra_props
            .insert("ssr-enabled".into(), TwinPropValue::Str("FALSE".into()));
        str_doc.nodes.push(str_false);
        assert!(!has_ssr_capable_material(&str_doc));

        str_doc.nodes[0]
            .extra_props
            .insert("ssr-enabled".into(), TwinPropValue::Str(" True ".into()));
        assert!(has_ssr_capable_material(&str_doc));
    }

    #[test]
    fn contact_shadows_enables_depth_prepass_on_webgpu_only() {
        let mut doc = TwinSceneDocument::default();
        doc.sky.sun.contact_shadows.enabled = true;

        let webgpu = resolve_quality_profile(
            &doc,
            UVec2::new(1280, 720),
            BackendCapabilities {
                is_wasm: true,
                is_webgpu: true,
                is_night: false,
            },
        );
        assert!(webgpu.depth_prepass);
        assert!(
            webgpu
                .depth_texture_usages
                .contains(TextureUsages::TEXTURE_BINDING)
        );

        let webgl2 = resolve_quality_profile(
            &doc,
            UVec2::new(1280, 720),
            BackendCapabilities {
                is_wasm: true,
                is_webgpu: false,
                is_night: false,
            },
        );
        assert!(!webgl2.depth_prepass);
    }

    #[test]
    fn day_night_clock_supports_manual_elapsed_and_system_modes() {
        let mut clock = SceneRuntimeClock::default();
        let elapsed_cfg = TwinDayNightSettings {
            mode: TwinDayNightMode::Elapsed,
            hour: 23.0,
            cycle_minutes: 0.5, // 24h in 30s -> 0.8 h/s
            timezone: 8,
        };
        let h0 = clock.update_slot(0, &elapsed_cfg, 0.0, 0.0);
        assert!((h0 - 23.0).abs() < 1e-4);
        assert!(clock.is_night(0));

        // 2.5s * 0.8 h/s = +2.0h -> wraps 23.0 + 2.0 = 1.0
        let h1 = clock.update_slot(0, &elapsed_cfg, 2.5, 0.0);
        assert!((h1 - 1.0).abs() < 1e-3);

        // System UTC midnight + UTC+8 -> 08:00 (daytime)
        let sys_cfg = TwinDayNightSettings {
            mode: TwinDayNightMode::System,
            hour: 0.0,
            cycle_minutes: 10.0,
            timezone: 8,
        };
        let h_sys = clock.update_slot(1, &sys_cfg, 0.0, 0.0);
        assert!((h_sys - 8.0).abs() < 1e-4);
        assert!(!clock.is_night(1));
    }

    #[test]
    fn manual_hour_changes_use_the_displayed_hour_and_reset_for_a_new_board() {
        let mut clock = SceneRuntimeClock::default();
        clock.set_slot_board(0, "station");
        let mut cfg = TwinDayNightSettings {
            hour: 12.0,
            ..Default::default()
        };
        assert!((clock.update_slot(0, &cfg, 0.0, 0.0) - 12.0).abs() < f32::EPSILON);

        cfg.hour = 23.0;
        let first = clock.update_slot(0, &cfg, 0.1, 0.0);
        assert!((12.0..18.0).contains(&first));
        assert!(!clock.is_night(0));
        for _ in 0..5 {
            clock.update_slot(0, &cfg, 0.1, 0.0);
        }
        assert!((clock.solar_hour(0) - 23.0).abs() < f32::EPSILON);
        assert!(clock.is_night(0));

        cfg.hour = 1.0;
        for _ in 0..3 {
            clock.update_slot(0, &cfg, 0.1, 0.0);
            assert!(
                clock.is_night(0),
                "crossing midnight should stay in darkness"
            );
        }
        let displayed = clock.solar_hour(0);
        cfg.hour = 9.0;
        assert!((clock.update_slot(0, &cfg, 0.0, 0.0) - displayed).abs() < f32::EPSILON);

        clock.set_slot_board(0, "other-board");
        assert!((clock.update_slot(0, &cfg, 0.0, 0.0) - 9.0).abs() < f32::EPSILON);
        assert!(!clock.is_night(0));
    }

    #[test]
    fn light3d_classifies_plotting_vs_geometry_and_respects_e10() {
        assert!(is_light3d_plotting_or_helper_node(TwinNodeKind::Marker));
        assert!(is_light3d_plotting_or_helper_node(TwinNodeKind::Flyline));
        assert!(is_light3d_plotting_or_helper_node(TwinNodeKind::Fence));
        assert!(is_light3d_plotting_or_helper_node(TwinNodeKind::Pipeline));
        assert!(is_light3d_plotting_or_helper_node(
            TwinNodeKind::MilitaryPlot
        ));
        assert!(!is_light3d_plotting_or_helper_node(TwinNodeKind::GltfModel));
        assert!(!is_light3d_plotting_or_helper_node(
            TwinNodeKind::VegetationBrush
        ));
        assert!(should_cull_node_for_light3d(true, TwinNodeKind::GltfModel));
        assert!(!should_cull_node_for_light3d(true, TwinNodeKind::Marker));

        let mut l3d = Light3dRuntimeState::default();
        let mobile_only = TwinLight3dSettings {
            mode: TwinLight3dMode::MobileOnly,
            min_gpu_score: 50,
            cache_bytes: 0,
        };
        assert!(!l3d.evaluate_slot(0, &mobile_only, Light3dEvalContext::default()));
        assert!(l3d.evaluate_slot(
            0,
            &mobile_only,
            Light3dEvalContext {
                is_mobile_browser: true,
                ..Light3dEvalContext::default()
            }
        ));
    }

    #[test]
    fn enu_offset_maps_east_to_plus_x_and_north_to_minus_z() {
        let east_offset = enu_offset_vec3(120.001, 30.28, 0.0, 120.0, 30.28, 0.0);
        assert!(east_offset.x > 80.0 && east_offset.x < 120.0);
        assert!(east_offset.z.abs() < 1.0);

        let north_offset = enu_offset_vec3(120.0, 30.281, 0.0, 120.0, 30.28, 0.0);
        assert!(north_offset.z < -90.0 && north_offset.z > -130.0);
        assert!(north_offset.x.abs() < 1.0);
    }

    #[test]
    fn mobile_browser_ua_excludes_companion_remote_control_apps() {
        assert!(is_mobile_browser_ua(
            "Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile Safari/537.36",
            ""
        ));
        assert!(is_mobile_browser_ua(
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148",
            ""
        ));
        assert!(!is_mobile_browser_ua(
            "Mozilla/5.0 (Linux; Android 14) ShanHaiBiApp/2.1 Mobile",
            ""
        ));
        assert!(!is_mobile_browser_ua(
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) DigitalTwinViewer/1.0",
            ""
        ));
        assert!(!is_mobile_browser_ua(
            "Mozilla/5.0 (Linux; Android 14) RemoteControlApp/1.0",
            ""
        ));
        assert!(!is_mobile_browser_ua(
            "Mozilla/5.0 (Linux; Android 14) Mobile Safari/537.36",
            "?companionApp=1"
        ));
        assert!(!is_mobile_browser_ua(
            "Mozilla/5.0 (Linux; Android 14) Mobile Safari/537.36",
            "?foo=bar&companion_app=1"
        ));
    }

    #[test]
    fn night_lighting_varies_smoothly_across_late_evening_hours() {
        let sky = TwinSkySettings::default();
        let daylight = compute_solar_lighting(12.0, &sky);
        let s22 = compute_solar_lighting(22.0, &sky);
        let s2248 = compute_solar_lighting(22.8, &sky);
        assert!(s22.is_night && s2248.is_night);
        assert!(s22.key_illuminance > 0.0 && s22.key_illuminance < daylight.key_illuminance * 0.1);
        assert!(s22.ambient_brightness < daylight.ambient_brightness * 0.2);
        let rot_diff = (s22.key_rotation * Vec3::Z).distance(s2248.key_rotation * Vec3::Z);
        assert!(
            rot_diff > 0.10,
            "expected key light direction to advance significantly from 22:00 to 22:48, diff={rot_diff}"
        );
        let rim_rot_diff = (s22.rim_rotation * Vec3::Z).distance(s2248.rim_rotation * Vec3::Z);
        assert!(
            rim_rot_diff > 0.08,
            "expected rim light direction to advance from 22:00 to 22:48, diff={rim_rot_diff}"
        );
        assert!(
            s2248.key_illuminance < s22.key_illuminance * 0.95,
            "expected substantial key illuminance progression from 22:00 ({}) to 22:48 ({})",
            s22.key_illuminance,
            s2248.key_illuminance
        );
        assert!(
            s2248.rim_illuminance < s22.rim_illuminance * 0.95,
            "expected rim illuminance progression from 22:00 ({}) to 22:48 ({})",
            s22.rim_illuminance,
            s2248.rim_illuminance
        );
        let c22 = s22.key_color.to_srgba();
        let c2248 = s2248.key_color.to_srgba();
        assert!(
            (c22.red - c2248.red).abs() > 0.02 && (c22.green - c2248.green).abs() > 0.02,
            "expected cool-to-indigo key color temperature shift from 22:00 to 22:48"
        );
        assert!(
            s2248.ambient_brightness < s22.ambient_brightness * 0.95,
            "expected ambient brightness progression from 22:00 ({}) to 22:48 ({})",
            s22.ambient_brightness,
            s2248.ambient_brightness
        );

        // Midnight crossing also sweeps key direction cleanly.
        let s00 = compute_solar_lighting(0.0, &sky);
        let s0048 = compute_solar_lighting(0.8, &sky);
        assert!(s00.is_night && s0048.is_night);
        assert!(
            (s00.key_rotation * Vec3::Z).distance(s0048.key_rotation * Vec3::Z) > 0.10,
            "expected midnight directional sweep between 00:00 and 00:48"
        );
    }

    #[test]
    fn e2_auto_exposure_lighting_scale_separates_uncalibrated_dark_from_calibrated_daylight() {
        let mut sky = TwinSkySettings::default();
        sky.sun.intensity = 5.0;
        sky.sun.affect_sky = false;

        assert!(
            compute_auto_exposure_lighting_scale(TwinExposureMode::Manual, &sky, 12.0).is_none()
        );

        let (dark_lux, dark_sec) =
            compute_auto_exposure_lighting_scale(TwinExposureMode::BasicAuto, &sky, 12.0)
                .expect("auto mode active");
        assert!(
            dark_lux <= 60.0 && dark_sec <= 0.03,
            "uncalibrated sun=5 !affect_sky must be dim: lux={dark_lux}, sec={dark_sec}"
        );

        sky.sun.intensity = 10_000.0;
        sky.sun.affect_sky = true;
        let (bright_lux, bright_sec) =
            compute_auto_exposure_lighting_scale(TwinExposureMode::BasicAuto, &sky, 12.0)
                .expect("auto mode active");
        assert!(
            bright_lux >= 80_000.0 && (bright_sec - 1.0).abs() < 1e-4,
            "calibrated sun=10000 affect_sky must be full daylight: lux={bright_lux}, sec={bright_sec}"
        );
    }

    #[test]
    fn compare_city_origin_hides_mismatched_map3d_until_adaptive_or_matched() {
        use digitaltwin_scene::{TwinIndependentOrigin, TwinPropValue, TwinWorldOriginPreset};

        let mut origin = TwinWorldOriginSettings {
            adaptive: false,
            lon: 120.0,
            lat: 30.28,
            alt: 0.0,
            active_preset_index: Some(0),
            presets: vec![
                TwinWorldOriginPreset {
                    name: "位置1".to_owned(),
                    lon: 120.0,
                    lat: 30.28,
                    alt: 0.0,
                },
                TwinWorldOriginPreset {
                    name: "北京市".to_owned(),
                    lon: 116.4074,
                    lat: 39.9042,
                    alt: 0.0,
                },
            ],
        };

        let mut map_node = TwinSceneNode::default();
        map_node
            .extra_props
            .insert("isMap3d".to_owned(), TwinPropValue::Bool(true));
        map_node
            .extra_props
            .insert("origin-current".to_owned(), TwinPropValue::Int(1));

        // Non-adaptive: active=0 (`位置1`) vs node=1 (`北京市`) -> hidden (`compareCityOrigin() == false`)
        assert!(!super::matches_city_origin(&map_node, &origin));

        // Switching active origin to 1 (`北京市`) makes it visible at local `[0, 0, 0]`
        origin.active_preset_index = Some(1);
        assert!(super::matches_city_origin(&map_node, &origin));

        // Enabling `independent_origin` while `!adaptive` hides it again (`compareCityOrigin() == false`)
        map_node.independent_origin = Some(TwinIndependentOrigin {
            enabled: true,
            lon: 87.6177,
            lat: 43.7928,
            alt: 0.0,
        });
        assert!(!super::matches_city_origin(&map_node, &origin));

        // Enabling `adaptive = true` makes all origins visible and computes real ENU offsets
        origin.adaptive = true;
        origin.active_preset_index = Some(0);
        assert!(super::matches_city_origin(&map_node, &origin));
        map_node.independent_origin = None;
        let adaptive_pos = super::resolve_node_enu_position(&map_node, &origin);
        assert!(
            adaptive_pos.length() > 100_000.0,
            "Beijing relative to Hangzhou must produce non-zero ENU offset in adaptive mode, got {adaptive_pos:?}"
        );
    }

    #[test]
    fn library_piece_inherits_ssr_enabled_and_visibility_from_manager() {
        let mut doc = TwinSceneDocument::default();
        doc.scene_settings.post_process.ssr.enabled = true;

        let mut mgr = TwinSceneNode {
            id: "mgr-1".to_owned(),
            kind: TwinNodeKind::TransformGroup,
            visible: true,
            ..TwinSceneNode::default()
        };
        mgr.extra_props
            .insert("ssr-enabled".to_owned(), TwinPropValue::Bool(true));

        let piece = TwinSceneNode {
            id: "piece-1".to_owned(),
            parent_id: Some("mgr-1".to_owned()),
            kind: TwinNodeKind::GltfModel,
            visible: true,
            ..TwinSceneNode::default()
        };

        doc.nodes.push(mgr);
        doc.nodes.push(piece);
        assert!(has_ssr_capable_material(&doc));

        // Disabling SSR on manager disables SSR when piece does not override it.
        doc.nodes[0]
            .extra_props
            .insert("ssr-enabled".to_owned(), TwinPropValue::Bool(false));
        assert!(!has_ssr_capable_material(&doc));

        // Hiding parent manager suppresses piece SSR even if piece explicitly sets ssr-enabled.
        doc.nodes[0].visible = false;
        doc.nodes[1]
            .extra_props
            .insert("ssr-enabled".to_owned(), TwinPropValue::Bool(true));
        assert!(!has_ssr_capable_material(&doc));
    }

    #[test]
    fn daytime_solar_lighting_calibrated_for_ev100_9_7_without_overexposure() {
        let mut sky = TwinSkySettings::default();
        sky.sun.intensity = 1.8;
        sky.ambient.intensity = 0.1;

        let morning = compute_solar_lighting(8.0, &sky);
        assert!(!morning.is_night, "08:00 must be daytime (is_night=false)");
        assert!(
            (1_500.0..=3_500.0).contains(&morning.key_illuminance),
            "08:00 key illuminance for sun.intensity=1.8 should stay calibrated for EV100=9.7 without blowing out matte surfaces, got {}",
            morning.key_illuminance
        );
        assert!(
            morning.ambient_brightness <= 500.0,
            "ambient brightness should remain restrained, got {}",
            morning.ambient_brightness
        );
        // Clean neutral daylight at 08:00 (not double-orange before Atmosphere scattering)
        let morning_rgb = morning.key_color.to_srgba();
        assert!(
            morning_rgb.blue >= 0.90,
            "08:00 key_color should remain near-neutral daylight, got {morning_rgb:?}"
        );

        // High sun.intensity=10.0 stays monotonic yet soft-compressed below 8,000 lux (vs 100k lux previously)
        sky.sun.intensity = 10.0;
        let bright = compute_solar_lighting(12.0, &sky);
        assert!(bright.key_illuminance > morning.key_illuminance);
        assert!(
            bright.key_illuminance <= 8_000.0,
            "sun.intensity=10.0 must soft-compress instead of spiking to 100k lux, got {}",
            bright.key_illuminance
        );

        // Night remains cooler/dimmer moonlight than daytime at default intensity
        sky.sun.intensity = 1.8;
        let night = compute_solar_lighting(23.0, &sky);
        assert!(night.is_night);
        assert!(night.key_illuminance < morning.key_illuminance);
    }

    #[test]
    fn sun_atmosphere_tint_false_uses_raw_sun_color_directly() {
        let mut sky = TwinSkySettings::default();
        sky.sun.color = "#40c0ff".to_owned();

        sky.sun.atmosphere_tint = false;
        let raw_dawn = compute_solar_lighting(6.2, &sky);
        let raw_rgb = raw_dawn.key_color.to_srgba();
        assert!((raw_rgb.red - 0x40 as f32 / 255.0).abs() < 0.02);
        assert!((raw_rgb.green - 0xc0 as f32 / 255.0).abs() < 0.02);
        assert!((raw_rgb.blue - 1.0).abs() < 0.02);

        sky.sun.atmosphere_tint = true;
        let scattered_dawn = compute_solar_lighting(6.2, &sky);
        let scat_rgb = scattered_dawn.key_color.to_srgba();
        assert!(
            scat_rgb.blue < raw_rgb.blue - 0.1,
            "atmosphere_tint=true at dawn must attenuate blue channel, raw={raw_rgb:?} scat={scat_rgb:?}"
        );
    }

    #[test]
    fn rim_light_shines_downward_from_opposite_hemisphere_so_shaded_walls_receive_sky_fill() {
        let mut sky = TwinSkySettings::default();
        sky.sun.azimuth_deg = 0.0;
        sky.sun.intensity = 1.8;
        sky.ambient.intensity = 0.1;

        let day = compute_solar_lighting(10.0, &sky);
        let key_photon_dir = day.key_rotation * Vec3::NEG_Z;
        let rim_photon_dir = day.rim_rotation * Vec3::NEG_Z;

        assert!(
            key_photon_dir.y < -0.1 && rim_photon_dir.y < -0.1,
            "both key ({key_photon_dir:?}) and rim ({rim_photon_dir:?}) must shine downward from sky"
        );
        let key_xz = Vec2::new(key_photon_dir.x, key_photon_dir.z).normalize();
        let rim_xz = Vec2::new(rim_photon_dir.x, rim_photon_dir.z).normalize();
        assert!(
            key_xz.dot(rim_xz) < -0.5,
            "rim light ({rim_xz:?}) must oppose key sun ({key_xz:?}) horizontally to illuminate shaded walls"
        );
        assert!(
            day.ambient_brightness >= 90.0 && day.ambient_brightness <= 500.0,
            "blank-3d daytime ambient brightness should lift pitch-black crevices without wash, got {}",
            day.ambient_brightness
        );
    }

    #[test]
    fn def_twin_02_20_light3d_snapshot_guard_30_frame_hysteresis_and_unit_normalization() {
        assert_eq!(normalize_light3d_min_gpu_score(50), 50);
        assert_eq!(normalize_light3d_min_gpu_score(5000), 50);
        assert_eq!(normalize_light3d_cache_budget_bytes(512), 512 * 1024 * 1024);
        assert_eq!(
            normalize_light3d_cache_budget_bytes(512 * 1024 * 1024),
            512 * 1024 * 1024
        );

        let cfg_on = digitaltwin_scene::TwinLight3dSettings {
            mode: digitaltwin_scene::TwinLight3dMode::On,
            min_gpu_score: 50,
            cache_bytes: 512,
        };
        let mut rt = Light3dRuntimeState::default();
        // Without a valid snapshot, Light-3D must NOT activate and blank the scene (DEF-TWIN-02).
        let no_snap = rt.evaluate_slot(
            0,
            &cfg_on,
            Light3dEvalContext {
                has_valid_snapshot: false,
                ..Light3dEvalContext::default()
            },
        );
        assert!(
            !no_snap,
            "Light-3D must stay inactive when no valid snapshot exists"
        );

        // With valid snapshot + AutoByPerformance, FPS < 24 requires 30 consecutive frames to latch,
        // and stays latched once active without flickering on a 60fps spike.
        let cfg_auto = digitaltwin_scene::TwinLight3dSettings {
            mode: digitaltwin_scene::TwinLight3dMode::AutoByPerformance,
            min_gpu_score: 0, // GPU score passes; rely on FPS hysteresis
            cache_bytes: 256,
        };
        let mut rt_hyst = Light3dRuntimeState::default();
        for _ in 0..(LIGHT3D_LOW_FPS_HYSTERESIS_FRAMES - 1) {
            assert!(!rt_hyst.evaluate_slot(
                1,
                &cfg_auto,
                Light3dEvalContext {
                    gpu_score: 90,
                    current_fps: 15.0,
                    has_valid_snapshot: true,
                    ..Light3dEvalContext::default()
                },
            ));
        }
        assert!(
            rt_hyst.evaluate_slot(
                1,
                &cfg_auto,
                Light3dEvalContext {
                    gpu_score: 90,
                    current_fps: 15.0,
                    has_valid_snapshot: true,
                    ..Light3dEvalContext::default()
                },
            ),
            "30th consecutive low-FPS frame must activate Light-3D"
        );
        // Once latched, a momentary 60fps spike must not deactivate and cause thrashing.
        assert!(rt_hyst.evaluate_slot(
            1,
            &cfg_auto,
            Light3dEvalContext {
                gpu_score: 90,
                current_fps: 60.0,
                has_valid_snapshot: true,
                ..Light3dEvalContext::default()
            },
        ));
        assert_eq!(rt_hyst.cache_budget_bytes(1), 256 * 1024 * 1024);
    }

    #[test]
    fn def_twin_07_screen_vs_component_resolution_and_high_precision_enu() {
        // Component mode scales viewport directly (0.5 * 1000x600 => 500x300)
        let comp = resolve_resolution_override_for_mode(
            digitaltwin_scene::TwinResolutionMode::Component,
            0.5,
            UVec2::new(1000, 600),
            Some(UVec2::new(1920, 1080)),
        )
        .expect("component resolution override");
        assert_eq!(comp, UVec2::new(500, 300));

        // Screen mode derives budget from screen_phys (0.5 * 1920x1080 = 960x540, fit to 1000x600 aspect)
        let scr = resolve_resolution_override_for_mode(
            digitaltwin_scene::TwinResolutionMode::Screen,
            0.5,
            UVec2::new(1000, 600),
            Some(UVec2::new(1920, 1080)),
        )
        .expect("screen resolution override");
        assert!(
            scr.x > comp.x && scr.y > comp.y,
            "Screen mode with larger screen_phys must produce higher target ({scr:?}) than Component ({comp:?})"
        );

        // high_pos_precision preserves sub-centimeter f64 ENU relative to scene origin
        let origin = digitaltwin_scene::TwinWorldOriginSettings {
            lon: 120.0,
            lat: 30.0,
            alt: 10.0,
            ..Default::default()
        };
        let node = digitaltwin_scene::TwinSceneNode {
            id: "gps-node".into(),
            position: [0.0, 0.0, 0.0],
            independent_origin: Some(digitaltwin_scene::TwinIndependentOrigin {
                enabled: true,
                lon: 120.0001,
                lat: 30.0001,
                alt: 15.5,
            }),
            ..Default::default()
        };
        let high = resolve_node_enu_position_with_precision(&node, &origin, true);
        assert!(high.x > 5.0 && (high.y - 5.5).abs() < 1e-3 && high.z < -5.0);
    }
}
