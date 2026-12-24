//! Camera3d post-processing synchronization (`Hdr`, `Tonemapping`, `Bloom`, `Exposure` / `E2`,
//! `SSR` / `E3`, `DepthOfField`, `MotionBlur`, and unified shader uniform packing).

#[cfg(any(feature = "webgpu", not(target_arch = "wasm32")))]
use bevy::pbr::ScreenSpaceReflections;
use bevy::{
    anti_alias::{
        contrast_adaptive_sharpening::ContrastAdaptiveSharpening,
        fxaa::{Fxaa, Sensitivity},
        taa::TemporalAntiAliasing,
    },
    camera::{Exposure, Hdr, MainPassResolutionOverride, Projection},
    core_pipeline::{
        prepass::{DeferredPrepass, DepthPrepass, MotionVectorPrepass, NormalPrepass},
        tonemapping::{DebandDither, Tonemapping},
    },
    pbr::DefaultOpaqueRendererMethod,
    post_process::{
        bloom::{Bloom, BloomCompositeMode, BloomPrefilter},
        dof::{DepthOfField, DepthOfFieldMode},
        motion_blur::MotionBlur,
    },
    prelude::*,
    render::{
        RenderApp,
        extract_component::ExtractComponent,
        render_resource::{ShaderType, TextureUsages},
        sync_component::SyncComponent,
    },
};
use digitaltwin_scene::{
    TwinAoMode, TwinDofBlurLevel, TwinExposureMode, TwinNodePayload, TwinSceneDocument,
    TwinSkyType, TwinToneMappingKind,
};

use super::{
    lut::BinaryLutRegistry,
    quality::{
        AutoExposureTracker, BackendCapabilities, DepthSamplingMode, ResolvedQualityProfile,
        SceneRuntimeClock, parse_hex_color, resolve_quality_profile_with_screen,
    },
};

/// Main-world component attached to each 3D camera entity to drive [`super::PostFxPlugin`] passes.
#[derive(Component, Clone, Debug)]
pub struct PostFxRenderSettings {
    /// Packed GPU uniform uploaded to `postfx.wgsl`.
    pub uniform: PostFxUniform,
    /// Active 3D LUT texture handle (or identity `2×2×2` LUT when inactive).
    pub lut_image: Handle<Image>,
    /// Depth binding specialization required for this camera's `hdr_prepass`.
    pub depth_mode: DepthSamplingMode,
}

impl SyncComponent<RenderApp> for PostFxRenderSettings {
    type Target = (Self, PostFxUniform);
}

impl ExtractComponent<RenderApp> for PostFxRenderSettings {
    type QueryData = &'static Self;
    type QueryFilter = With<Camera3d>;
    type Out = (Self, PostFxUniform);

    fn extract_component(
        item: bevy::ecs::query::QueryItem<'_, '_, Self::QueryData>,
    ) -> Option<Self::Out> {
        Some((item.clone(), item.uniform))
    }
}

impl Default for PostFxRenderSettings {
    fn default() -> Self {
        Self {
            uniform: PostFxUniform::default(),
            lut_image: Handle::default(),
            depth_mode: DepthSamplingMode::None,
        }
    }
}

/// 16-byte aligned WGSL/WESL uniform buffer shared by `hdr_prepass` and `grading_pass`.
#[derive(Component, ShaderType, Clone, Copy, Debug, PartialEq)]
pub struct PostFxUniform {
    /// `(contrast, saturation_factor, hue_rad, hue_mix)`.
    pub color_params: Vec4,
    /// `(brightness_offset, lut_intensity, vignette_weight, dither_intensity)`.
    pub tone_params: Vec4,
    /// `(r, g, b, vignette_enabled)`.
    pub vignette_color: Vec4,
    /// `(glow_enabled, glow_intensity, glow_ratio, time_sec)`.
    pub glow_params: Vec4,
    /// `(ao_mode, ao_strength, ao_radius, ao_dark_factor)`.
    pub ao_params: Vec4,
    /// `(gtao_max_distance, gtao_max_pixel, gtao_steps, dither_enabled)`.
    pub gtao_params: Vec4,
    /// `(heat_enabled, heat_strength, heat_density, heat_frequency)`.
    pub heat_params: Vec4,
    /// `(hdr_pass_active, grading_pass_active, depth_available, lut_enabled)`.
    pub flags: Vec4,
    /// `(mask_active, rect_count, 0.0, 0.0)` gating heat ripple to `PrimitiveMeta::heat_distortion` boxes.
    pub heat_mask_meta: Vec4,
    /// `(bloom_r, bloom_g, bloom_b, bloom_tint_active)` highlight/halo tint from `bloom.tint`.
    pub bloom_tint: Vec4,
    /// Normalized viewport `[min_u, min_v, max_u, max_v]` heat-distortion emitter screen rects.
    pub heat_rects: [Vec4; 8],
    /// `(left_width, right_width, top_height, blur_radius_px)` feathered frosted-glass HUD edge blur.
    pub edge_blur_params: Vec4,
    /// `(r, g, b, tint_alpha)` linear frosted-glass edge tint blended over blurred margins.
    pub edge_blur_tint: Vec4,
}

impl Default for PostFxUniform {
    fn default() -> Self {
        Self {
            color_params: Vec4::new(1.0, 1.0, 0.0, 0.0),
            tone_params: Vec4::new(0.0, 0.0, 0.0, 0.0),
            vignette_color: Vec4::ZERO,
            glow_params: Vec4::ZERO,
            ao_params: Vec4::ZERO,
            gtao_params: Vec4::ZERO,
            heat_params: Vec4::ZERO,
            flags: Vec4::ZERO,
            heat_mask_meta: Vec4::ZERO,
            bloom_tint: Vec4::new(1.0, 1.0, 1.0, 0.0),
            heat_rects: [Vec4::ZERO; 8],
            edge_blur_params: Vec4::ZERO,
            edge_blur_tint: Vec4::ZERO,
        }
    }
}

fn prop_f32_opt(
    props: &std::collections::BTreeMap<String, digitaltwin_scene::TwinPropValue>,
    keys: &[&str],
) -> Option<f32> {
    for key in keys {
        match props.get(*key) {
            Some(digitaltwin_scene::TwinPropValue::Float(v)) if v.is_finite() => {
                let f = *v as f32;
                if f.is_finite() {
                    return Some(f);
                }
            }
            Some(digitaltwin_scene::TwinPropValue::Int(v)) => return Some(*v as f32),
            _ => {}
        }
    }
    None
}

// Opt in per scene. Bevy runs CAS after anti-aliasing on the 3D camera,
// before the separate overlay pass draws text and charts.
fn resolve_sharpening(doc: &TwinSceneDocument, caps: BackendCapabilities) -> f32 {
    // The Bevy CAS pass produces a black canvas on the WebGL2 path. Keep
    // the existing FXAA resolve there, including when switching boards.
    if !caps.is_webgpu {
        return 0.0;
    }
    doc.nodes
        .iter()
        .filter(|node| node.visible)
        .find_map(|node| prop_f32_opt(&node.extra_props, &["casStrength"]))
        .unwrap_or(0.0)
        .clamp(0.0, 1.0)
}

fn resolve_hud_edge_blur(doc: &TwinSceneDocument) -> (Vec4, Vec4) {
    use digitaltwin_scene::TwinPropValue;
    for node in &doc.nodes {
        if !node.visible {
            continue;
        }
        let is_blur_node = matches!(
            node.extra_props.get("kitPieceType"),
            Some(TwinPropValue::Str(s)) if s == "hud-edge-blur"
        ) || node.extra_props.contains_key("edgeBlurRadiusPx")
            || node.extra_props.contains_key("edge-blur-radius-px");
        if !is_blur_node {
            continue;
        }
        let radius = prop_f32_opt(
            &node.extra_props,
            &["edgeBlurRadiusPx", "edge-blur-radius-px", "blurRadiusPx"],
        )
        .unwrap_or(0.0)
        .clamp(0.0, 32.0);
        if radius <= 0.01 {
            continue;
        }
        let left = prop_f32_opt(&node.extra_props, &["edgeBlurLeft", "edge-blur-left"])
            .unwrap_or(0.22)
            .clamp(0.0, 0.5);
        let right = prop_f32_opt(&node.extra_props, &["edgeBlurRight", "edge-blur-right"])
            .unwrap_or(0.22)
            .clamp(0.0, 0.5);
        let top = prop_f32_opt(&node.extra_props, &["edgeBlurTop", "edge-blur-top"])
            .unwrap_or(0.09)
            .clamp(0.0, 0.4);
        let alpha = prop_f32_opt(&node.extra_props, &["edgeBlurAlpha", "edge-blur-alpha"])
            .unwrap_or(0.28)
            .clamp(0.0, 0.9);
        let tint = ["edgeBlurTint", "edge-blur-tint"]
            .into_iter()
            .find_map(|k| match node.extra_props.get(k) {
                Some(TwinPropValue::Str(s)) => parse_hex_color(s),
                _ => None,
            })
            .unwrap_or(Color::srgb(0.03, 0.07, 0.13))
            .to_linear();
        return (
            Vec4::new(left, right, top, radius),
            Vec4::new(tint.red, tint.green, tint.blue, alpha),
        );
    }
    (Vec4::ZERO, Vec4::ZERO)
}

fn resolve_ssr_roughness_bounds(
    doc: &TwinSceneDocument,
) -> (std::ops::Range<f32>, std::ops::Range<f32>) {
    let blur = doc.scene_settings.post_process.ssr.blur_strength;
    let default_max = if blur.is_finite() {
        (0.56 + blur.clamp(0.0, 0.5) * 0.5).clamp(0.25, 0.92)
    } else {
        0.60
    };
    let mut min_r = 0.0_f32;
    let mut max_r = default_max;
    for node in &doc.nodes {
        if !node.visible {
            continue;
        }
        if let Some(v) = prop_f32_opt(&node.extra_props, &["ssrMinRoughness", "ssr-min-roughness"])
        {
            min_r = v.clamp(0.0, 0.5);
        }
        if let Some(v) = prop_f32_opt(
            &node.extra_props,
            &[
                "ssrMaxRoughness",
                "ssr-max-roughness",
                "perceptual_roughness_threshold",
            ],
        ) {
            max_r = v.clamp(0.08, 0.98);
        }
    }
    let min_end = if min_r <= 1e-4 {
        // Bevy's `ssr.wesl` skips `smoothstep` and uses `step(min, r)` when `start >= end`,
        // so `0.0..0.0` gives `min_fade = 1.0` for `roughness = 0.0` mirrors instead of `0.0`.
        0.0
    } else {
        (min_r + 0.04).min(max_r - 0.04).max(min_r + 0.005)
    };
    let max_start = (max_r - 0.06).max(min_end);
    (min_r..min_end, max_start..max_r.max(max_start + 0.005))
}

fn resolve_dof_focus_and_aperture(
    doc: &TwinSceneDocument,
    live_focus_distance: Option<f32>,
) -> (f32, f32) {
    let pp = &doc.scene_settings.post_process;
    let blur_scale = match pp.dof.blur_level {
        TwinDofBlurLevel::Low => 0.6,
        TwinDofBlurLevel::Medium => 1.0,
        TwinDofBlurLevel::High => 2.2,
    };
    let effective_factor = (pp.dof.factor.max(0.2) * blur_scale).max(0.2);
    let base_f_stops = (0.9 / effective_factor).clamp(0.05, 16.0);

    let auto_focus = doc.nodes.iter().any(|node| {
        node.visible
            && matches!(
                node.extra_props.get("dofAutoFocusTarget"),
                Some(digitaltwin_scene::TwinPropValue::Bool(true))
            )
    });
    if !auto_focus {
        return (pp.dof.focus_distance.clamp(0.2, 2_000.0), base_f_stops);
    }

    let live_dist = live_focus_distance.filter(|d| d.is_finite() && *d > 0.2);
    let cam_dist = live_dist.unwrap_or_else(|| {
        let main_id = doc.scene_settings.main_camera_id.as_deref();
        let cam = doc
            .cameras
            .iter()
            .find(|c| main_id.is_some_and(|id| c.id == id))
            .or_else(|| doc.cameras.first());
        cam.map_or(pp.dof.focus_distance, |c| {
            let p = Vec3::from_array(c.pose.position);
            let t = Vec3::from_array(c.pose.target);
            let d = p.distance(t);
            if d.is_finite() && d > 0.2 {
                d
            } else {
                pp.dof.focus_distance
            }
        })
    });
    // Quantize auto-focus distance to 0.25 m so sub-pixel float jitter does not thrash `sync_token`.
    let focal = ((cam_dist.clamp(0.2, 2_000.0)) * 4.0).round() * 0.25;
    let focal = focal.max(0.2);
    // Keep wide overview shots sharp while allowing shallow bokeh on close-up camera stops.
    let dist_scale = ((focal - 36.0) / 55.0).clamp(0.0, 1.0);
    let f_stops = (base_f_stops * (1.0 + dist_scale * 7.5)).clamp(0.05, 16.0);
    (focal, f_stops)
}

/// Computes camera EV100 and **E2** auto-exposure compensation flag.
///
/// Edge Case **E2**: When `exposure.mode != Manual` (`BasicAuto`/`HistogramAuto`) and `sun.intensity`
/// is low (e.g. `<= 20.0`) with dynamic sky or sky IBL, auto-exposure can crush the scene to black
/// unless EV100/auto-exposure floor is compensated.
#[must_use]
pub fn resolve_exposure_profile(
    doc: &TwinSceneDocument,
    solar_elevation_rad: f32,
) -> (Exposure, bool) {
    let exp = &doc.scene_settings.post_process.exposure;
    let sun_intensity = doc.sky.sun.intensity.max(0.0);
    let dynamic_sky_or_ibl = doc.sky.sky_type == TwinSkyType::Dynamic
        || doc.sky.ibl.source == digitaltwin_scene::TwinIblSource::Sky;

    let e2_low_sun_guard =
        exp.mode != TwinExposureMode::Manual && dynamic_sky_or_ibl && sun_intensity < 100.0;

    let ev100 = match exp.mode {
        TwinExposureMode::Manual => {
            // Map Shanhaibi exposure `value` (default 1.0) + `compensation` cleanly around Bevy EV100=9.7,
            // with smooth nighttime exposure headroom (`9.7 -> 8.5`) so twilight/night transitions retain
            // dynamic range above sRGB quantization while keeping night strictly darker than noon.
            let val = if exp.value.is_finite() {
                exp.value.clamp(0.05, 20.0)
            } else {
                1.0
            };
            let comp = if exp.compensation.is_finite() {
                exp.compensation.clamp(-6.0, 6.0)
            } else {
                0.0
            };
            let night_headroom = if solar_elevation_rad.is_finite() && solar_elevation_rad < 0.0 {
                ((-solar_elevation_rad) / 0.6).clamp(0.0, 1.0) * 1.2
            } else {
                0.0
            };
            (9.7 - val.log2() - comp - night_headroom).clamp(2.0, 16.0)
        }
        TwinExposureMode::BasicAuto | TwinExposureMode::HistogramAuto => {
            // Analytic CPU/E2 auto-exposure via `Exposure { ev100 }` (works identically on
            // WebGPU and WebGL2 without triggering Bevy's broken `auto_exposure.wesl` shader).
            let day_shift = solar_elevation_rad.sin().max(-0.5) * 1.4;
            let comp = if exp.compensation.is_finite() {
                exp.compensation.clamp(-6.0, 6.0)
            } else {
                0.0
            };
            let hist_bias = if exp.mode == TwinExposureMode::HistogramAuto {
                let low = if exp.low_percent.is_finite() {
                    exp.low_percent.clamp(0.0, 99.0)
                } else {
                    10.0
                };
                let high = if exp.high_percent.is_finite() {
                    exp.high_percent.clamp(low + 0.5, 100.0)
                } else {
                    90.0
                };
                ((low + high) * 0.5 - 50.0) * 0.03
            } else {
                0.0
            };
            let speed_up = if exp.speed_up.is_finite() {
                exp.speed_up.clamp(0.1, 20.0)
            } else {
                3.0
            };
            let speed_down = if exp.speed_down.is_finite() {
                exp.speed_down.clamp(0.1, 20.0)
            } else {
                1.0
            };
            let adapt_bias = ((speed_up / speed_down).ln() * 0.05).clamp(-0.25, 0.25);
            if e2_low_sun_guard {
                // Uncalibrated low-sun auto-exposure holds a daylight metering floor (~EV100 11.8)
                // so low sun without sky calibration renders genuinely dark (E2).
                (11.5 + day_shift.max(-0.2) * 0.3 - comp + hist_bias + adapt_bias).clamp(4.0, 12.0)
            } else {
                let sun_log = (sun_intensity.max(100.0) / 100.0).log2().clamp(0.0, 8.0);
                (11.5 + sun_log * 0.22 + day_shift * 0.7 - comp + hist_bias + adapt_bias)
                    .clamp(4.0, 15.5)
            }
        }
    };

    (Exposure { ev100 }, e2_low_sun_guard)
}

/// Estimates target scene exposure (`EV100`) from dynamic scene lighting contributors:
/// solar elevation & intensity, sky IBL/cloud cover, active local lights, and emissive surfaces
/// (`DEF-TWIN-07`). Preserves the E2 low-sun darkness guard.
#[must_use]
pub fn estimate_scene_luminance_ev100(
    doc: &TwinSceneDocument,
    solar_elevation_rad: f32,
    is_night: bool,
) -> (f32, bool) {
    let (base_exp, e2_guard) = resolve_exposure_profile(doc, solar_elevation_rad);
    if doc.scene_settings.post_process.exposure.mode == TwinExposureMode::Manual || e2_guard {
        return (base_exp.ev100, e2_guard);
    }
    let exp = &doc.scene_settings.post_process.exposure;
    let ibl_contrib = (doc.sky.ibl.diffuse_intensity.clamp(0.0, 4.0) * 0.65
        + doc.sky.ibl.reflection_intensity.clamp(0.0, 4.0) * 0.35)
        * (1.0
            - if doc.sky.clouds.enabled {
                doc.sky.clouds.coverage.clamp(0.0, 1.0) * 0.25
            } else {
                0.0
            });
    let mut local_light_flux = 0.0_f32;
    for node in &doc.nodes {
        if !node.visible || (node.night_only && !is_night) {
            continue;
        }
        match &node.payload {
            Some(TwinNodePayload::SpotLight {
                enabled: true,
                intensity,
                night_only,
                ..
            })
            | Some(TwinNodePayload::PointLight {
                enabled: true,
                intensity,
                night_only,
                ..
            }) if (!*night_only || is_night) && intensity.is_finite() && *intensity > 0.0 => {
                local_light_flux += intensity.clamp(0.0, 50_000.0);
            }
            _ => {}
        }
    }
    let mut emissive_sum = 0.0_f32;
    let mut emissive_cnt = 0_u32;
    for mat in &doc.materials {
        if let Some(pbr) = &mat.pbr
            && pbr.emissive_intensity.is_finite()
            && pbr.emissive_intensity > 0.01
            && (!pbr.emissive_night_only || is_night)
        {
            emissive_sum += pbr.emissive_intensity.clamp(0.0, 16.0);
            emissive_cnt += 1;
        }
    }
    let avg_emissive = if emissive_cnt > 0 {
        emissive_sum / emissive_cnt as f32
    } else {
        0.0
    };
    let local_ev_shift = (1.0 + local_light_flux / 4_000.0 + avg_emissive * 0.35).log2() * 0.42;
    let ibl_ev_shift = ibl_contrib.max(0.1).log2() * 0.28;
    let hist_spread = if exp.mode == TwinExposureMode::HistogramAuto {
        let low = exp.low_percent.clamp(0.0, 99.0);
        let high = exp.high_percent.clamp(low + 0.5, 100.0);
        ((high - low) / 80.0).clamp(0.4, 1.5)
    } else {
        1.0
    };
    let target_ev =
        (base_exp.ev100 + (local_ev_shift + ibl_ev_shift) * hist_spread).clamp(3.5, 16.0);
    (target_ev, false)
}

/// Steps temporal eye-adaptation (`EV100`) exponentially toward `target_ev100` using
/// `speed_up` (brightening) and `speed_down` (darkening) rates (`DEF-TWIN-07`).
#[must_use]
pub fn step_auto_exposure_adaptation(
    prev_ev100: f32,
    target_ev100: f32,
    dt_sec: f32,
    speed_up: f32,
    speed_down: f32,
) -> f32 {
    if !prev_ev100.is_finite() || !target_ev100.is_finite() {
        return target_ev100.clamp(2.0, 16.0);
    }
    let dt = if dt_sec.is_finite() {
        dt_sec.clamp(0.0, 0.5)
    } else {
        0.0
    };
    if dt <= 1e-5 {
        return prev_ev100;
    }
    let rate = if target_ev100 >= prev_ev100 {
        if speed_up.is_finite() {
            speed_up.clamp(0.1, 20.0)
        } else {
            3.0
        }
    } else if speed_down.is_finite() {
        speed_down.clamp(0.1, 20.0)
    } else {
        1.0
    };
    let alpha = 1.0 - (-rate * dt).exp();
    (prev_ev100 + (target_ev100 - prev_ev100) * alpha).clamp(2.0, 16.0)
}

/// Builds a [`PostFxRenderSettings`] component from [`TwinSceneDocument`].
#[must_use]
pub fn build_postfx_render_settings(
    doc: &TwinSceneDocument,
    profile: &ResolvedQualityProfile,
    lut_registry: &BinaryLutRegistry,
    time_sec: f32,
) -> PostFxRenderSettings {
    let pp = &doc.scene_settings.post_process;
    let contrast = if pp.contrast.is_finite() {
        pp.contrast.clamp(0.0, 5.0)
    } else {
        1.0
    };
    // Checklist F5.1: saturation (-100..100, default 0) -> multiplier (0..2).
    let sat_raw = if pp.saturation.is_finite() {
        pp.saturation.clamp(-100.0, 100.0)
    } else {
        0.0
    };
    let sat_factor = (1.0 + sat_raw / 100.0).clamp(0.0, 2.0);
    let hue_rad = if pp.hue.is_finite() {
        pp.hue.rem_euclid(360.0).to_radians()
    } else {
        0.0
    };
    let hue_mix = if pp.hue_intensity.is_finite() {
        (pp.hue_intensity.abs() / 100.0).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let brightness_offset = if pp.brightness.is_finite() {
        (pp.brightness / 100.0).clamp(-1.0, 1.0)
    } else {
        0.0
    };

    let lut_handle = lut_registry.resolve_handle(
        pp.color_grading.enabled,
        pp.color_grading.lut_url.as_deref(),
    );
    let lut_active = pp.color_grading.enabled && lut_handle != lut_registry.identity_lut;
    let lut_intensity = if lut_active && pp.color_grading.intensity.is_finite() {
        pp.color_grading.intensity.clamp(0.0, 1.0)
    } else {
        0.0
    };

    let vig_col = parse_hex_color(&pp.vignette.color)
        .unwrap_or(Color::BLACK)
        .to_linear();
    let vig_enabled = pp.vignette.enabled && pp.vignette.weight > 0.0;
    let vig_weight = if vig_enabled && pp.vignette.weight.is_finite() {
        pp.vignette.weight.clamp(0.0, 20.0)
    } else {
        0.0
    };

    let dither_enabled = pp.dithering.enabled && pp.dithering.intensity > 0.0;
    let dither_intensity = if dither_enabled && pp.dithering.intensity.is_finite() {
        pp.dithering.intensity.clamp(0.0, 2.0)
    } else {
        0.0
    };

    let glow_enabled = pp.glow.enabled && pp.glow.intensity > 0.0;
    let glow_intensity = if glow_enabled && pp.glow.intensity.is_finite() {
        pp.glow.intensity.clamp(0.0, 5.0)
    } else {
        0.0
    };
    let glow_ratio = if pp.glow.main_texture_ratio.is_finite() {
        pp.glow.main_texture_ratio.clamp(0.0, 2.0)
    } else {
        0.5
    };

    let ao_active = profile.postfx_depth_mode != DepthSamplingMode::None
        && pp.ao.enabled
        && pp.ao.mode != TwinAoMode::Off;
    let ao_mode_f = match (ao_active, pp.ao.mode) {
        (true, TwinAoMode::Ssao) => 1.0,
        (true, TwinAoMode::Gtao) => 2.0,
        _ => 0.0,
    };
    let ao_strength = match pp.ao.mode {
        TwinAoMode::Ssao => pp.ao.ssao_strength.clamp(0.0, 4.0),
        TwinAoMode::Gtao => pp.ao.gtao_dark_factor.clamp(0.01, 1.0),
        TwinAoMode::Off => 0.0,
    };
    let ao_radius = pp.ao.ssao_radius.clamp(0.05, 10.0);

    let heat_enabled = pp.heat_distortion.enabled && pp.heat_distortion.strength > 0.0;
    let heat_strength = if heat_enabled {
        pp.heat_distortion.strength.clamp(0.0, 4.0)
    } else {
        0.0
    };

    let bloom_tint_col = if pp.bloom.enabled {
        pp.bloom
            .tint
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("#ffffff"))
            .and_then(parse_hex_color)
            .map(|c| c.to_linear())
    } else {
        None
    };

    let (edge_blur_params, edge_blur_tint) = resolve_hud_edge_blur(doc);
    let edge_blur_active = edge_blur_params.w > 0.01;
    let hdr_pass_active =
        heat_enabled || ao_active || glow_enabled || profile.resolution_override.is_some();
    let grading_pass_active = (contrast - 1.0).abs() > 0.001
        || (sat_factor - 1.0).abs() > 0.001
        || (hue_mix > 0.001 && hue_rad.abs() > 0.001)
        || brightness_offset.abs() > 0.001
        || lut_intensity > 0.001
        || vig_enabled
        || dither_enabled
        || bloom_tint_col.is_some()
        || edge_blur_active;

    let effective_time_sec = if glow_enabled || heat_enabled {
        time_sec
    } else {
        0.0
    };

    let uniform = PostFxUniform {
        color_params: Vec4::new(contrast, sat_factor, hue_rad, hue_mix),
        tone_params: Vec4::new(
            brightness_offset,
            lut_intensity,
            vig_weight,
            dither_intensity,
        ),
        vignette_color: Vec4::new(
            vig_col.red,
            vig_col.green,
            vig_col.blue,
            if vig_enabled { 1.0 } else { 0.0 },
        ),
        glow_params: Vec4::new(
            if glow_enabled { 1.0 } else { 0.0 },
            glow_intensity,
            glow_ratio,
            effective_time_sec,
        ),
        ao_params: Vec4::new(ao_mode_f, ao_strength, ao_radius, pp.ao.gtao_dark_factor),
        gtao_params: Vec4::new(
            pp.ao.gtao_max_distance.clamp(0.1, 25.0),
            pp.ao.gtao_max_pixel.clamp(4.0, 64.0),
            f32::from(pp.ao.gtao_steps.clamp(4, 16)),
            if dither_enabled { 1.0 } else { 0.0 },
        ),
        heat_params: Vec4::new(
            if heat_enabled { 1.0 } else { 0.0 },
            heat_strength,
            pp.heat_distortion.density.clamp(0.1, 10.0),
            pp.heat_distortion.frequency.clamp(0.1, 20.0),
        ),
        flags: Vec4::new(
            if hdr_pass_active { 1.0 } else { 0.0 },
            if grading_pass_active { 1.0 } else { 0.0 },
            if profile.postfx_depth_mode != DepthSamplingMode::None {
                1.0
            } else {
                0.0
            },
            if lut_active { 1.0 } else { 0.0 },
        ),
        heat_mask_meta: Vec4::ZERO,
        bloom_tint: match bloom_tint_col {
            Some(c) => Vec4::new(c.red, c.green, c.blue, 1.0),
            None => Vec4::new(1.0, 1.0, 1.0, 0.0),
        },
        heat_rects: [Vec4::ZERO; 8],
        edge_blur_params,
        edge_blur_tint,
    };

    PostFxRenderSettings {
        uniform,
        lut_image: lut_handle,
        depth_mode: profile.postfx_depth_mode,
    }
}

/// Context passed into [`sync_camera_postfx_and_quality`] to avoid excessive function arguments.
pub struct CameraPostFxSyncInput<'a> {
    /// Canvas slot index (`0..31`).
    pub slot: usize,
    /// Active 3D scene document (`None` when viewing a pure 2D board without embedded 3D).
    pub twin_doc: Option<&'a TwinSceneDocument>,
    /// Physical viewport size in pixels for the active 3D camera.
    pub viewport_phys: UVec2,
    /// Optional physical screen/window size for `TwinResolutionMode::Screen` (`DEF-TWIN-07`).
    pub screen_phys: Option<UVec2>,
    /// Continuous elapsed time in seconds for animated postfx (heat distortion, auto exposure).
    pub time_sec: f32,
    /// Projection mode check (`true` when perspective, `false` when orthographic).
    pub is_perspective: bool,
    /// Target `Camera3d` entity.
    pub cam_entity: Entity,
    /// Optional live distance from the active 3D camera position to its orbit/fly-to target.
    pub live_focus_distance: Option<f32>,
    /// True when `quality.warmup_file` has been preloaded into `BinaryAssetHub` (`DEF-TWIN-07`).
    pub warmup_file_loaded: bool,
}

/// Synchronizes all M2.2 quality, prepass, exposure, tonemapping, and post-FX components onto `Camera3d`.
pub fn sync_camera_postfx_and_quality(
    input: CameraPostFxSyncInput<'_>,
    commands: &mut Commands,
    cam3d: &mut Camera3d,
    opaque_method: &mut DefaultOpaqueRendererMethod,
    clock: &SceneRuntimeClock,
    lut_registry: &BinaryLutRegistry,
    prepass_state: &mut super::quality::PrepassRuntimeState,
) {
    let mut ecmd = commands.entity(input.cam_entity);

    let Some(doc) = input.twin_doc else {
        use std::hash::{Hash, Hasher};
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        0_u8.hash(&mut hasher);
        lut_registry.identity_lut.id().hash(&mut hasher);
        let sync_token = hasher.finish();
        if prepass_state.last_camera_sync.get(&input.slot) == Some(&(input.cam_entity, sync_token))
        {
            return;
        }
        prepass_state
            .last_camera_sync
            .insert(input.slot, (input.cam_entity, sync_token));

        let desired_usage = TextureUsages::RENDER_ATTACHMENT.bits();
        if cam3d.depth_texture_usages.0 != desired_usage {
            cam3d.depth_texture_usages = bevy::camera::Camera3dDepthTextureUsage(desired_usage);
        }
        if prepass_state
            .slots
            .get(&input.slot)
            .is_none_or(|s| s.deferred_active)
        {
            opaque_method.set_to_forward();
        }
        ecmd.insert((
            Tonemapping::AcesFitted,
            DebandDither::Disabled,
            Msaa::Off,
            PostFxRenderSettings {
                lut_image: lut_registry.identity_lut.clone(),
                ..PostFxRenderSettings::default()
            },
        ));
        ecmd.remove::<(
            Hdr,
            Bloom,
            DepthOfField,
            MotionBlur,
            TemporalAntiAliasing,
            Fxaa,
            ContrastAdaptiveSharpening,
            DepthPrepass,
            NormalPrepass,
            MotionVectorPrepass,
            DeferredPrepass,
            MainPassResolutionOverride,
        )>();
        #[cfg(any(feature = "webgpu", not(target_arch = "wasm32")))]
        ecmd.remove::<ScreenSpaceReflections>();
        prepass_state
            .slots
            .insert(input.slot, super::quality::SlotPrepassStatus::default());
        prepass_state.auto_exposure.remove(&input.slot);
        return;
    };

    let caps = BackendCapabilities {
        is_night: clock.is_night(input.slot),
        ..BackendCapabilities::default()
    };
    let profile =
        resolve_quality_profile_with_screen(doc, input.viewport_phys, input.screen_phys, caps);
    let sharpening = resolve_sharpening(doc, caps);
    let pp = &doc.scene_settings.post_process;
    let (target_ev100, e2_guard) =
        estimate_scene_luminance_ev100(doc, clock.solar_elevation_rad(input.slot), caps.is_night);
    let exposure = if pp.exposure.mode == TwinExposureMode::Manual || e2_guard {
        prepass_state.auto_exposure.remove(&input.slot);
        Exposure {
            ev100: target_ev100,
        }
    } else {
        let tracker =
            prepass_state
                .auto_exposure
                .entry(input.slot)
                .or_insert(AutoExposureTracker {
                    current_ev100: target_ev100,
                    last_time_sec: input.time_sec,
                });
        let dt = (input.time_sec - tracker.last_time_sec).max(0.0);
        if dt > 1e-4 {
            tracker.current_ev100 = step_auto_exposure_adaptation(
                tracker.current_ev100,
                target_ev100,
                dt,
                pp.exposure.speed_up,
                pp.exposure.speed_down,
            );
            tracker.last_time_sec = input.time_sec;
        }
        Exposure {
            ev100: tracker.current_ev100,
        }
    };
    if input.warmup_file_loaded
        && let Some(wf) = doc
            .scene_settings
            .quality
            .warmup_file
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
    {
        prepass_state.warmed_files.insert(input.slot, wf.to_owned());
    }
    let postfx_settings = build_postfx_render_settings(doc, &profile, lut_registry, input.time_sec);

    let need_atmosphere_hdr = caps.is_webgpu
        && !doc.scene_settings.quality.disable_prepass
        && doc.sky.sky_type == TwinSkyType::Dynamic;
    let need_hdr = pp.bloom.enabled
        || pp.glow.enabled
        || pp.tone_mapping != TwinToneMappingKind::None
        || pp.exposure.mode != TwinExposureMode::Manual
        || profile.deferred_ssr_active
        || profile.high_color_precision
        || need_atmosphere_hdr;
    let dof_active = caps.is_webgpu
        && !doc.scene_settings.quality.disable_prepass
        && pp.dof.enabled
        && input.is_perspective;
    let motion_blur_active = !doc.scene_settings.quality.disable_prepass
        && pp.motion_blur.enabled
        && (caps.is_webgpu || profile.msaa == Msaa::Off);

    let sync_token = {
        use std::hash::{Hash, Hasher};
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        1_u8.hash(&mut hasher);
        (profile.msaa as u8).hash(&mut hasher);
        profile.use_taa.hash(&mut hasher);
        profile.use_fxaa.hash(&mut hasher);
        sharpening.to_bits().hash(&mut hasher);
        profile.resolution_override.hash(&mut hasher);
        profile.depth_prepass.hash(&mut hasher);
        profile.normal_prepass.hash(&mut hasher);
        profile.motion_vector_prepass.hash(&mut hasher);
        profile.deferred_active.hash(&mut hasher);
        profile.deferred_ssr_active.hash(&mut hasher);
        profile.prepass_active.hash(&mut hasher);
        profile.depth_texture_usages.bits().hash(&mut hasher);
        need_hdr.hash(&mut hasher);
        matches!(pp.tone_mapping, TwinToneMappingKind::Aces).hash(&mut hasher);
        exposure.ev100.to_bits().hash(&mut hasher);
        (pp.bloom.enabled && need_hdr).hash(&mut hasher);
        if pp.bloom.enabled && need_hdr {
            pp.bloom.weight.to_bits().hash(&mut hasher);
            pp.bloom.kernel.to_bits().hash(&mut hasher);
            pp.bloom.texture_ratio.to_bits().hash(&mut hasher);
        }
        let ssr_roughness = resolve_ssr_roughness_bounds(doc);
        if profile.deferred_ssr_active {
            pp.ssr.high_precision_edge.hash(&mut hasher);
            pp.ssr.attenuation.to_bits().hash(&mut hasher);
            pp.ssr.blur_strength.to_bits().hash(&mut hasher);
            ssr_roughness.0.start.to_bits().hash(&mut hasher);
            ssr_roughness.1.end.to_bits().hash(&mut hasher);
        }
        dof_active.hash(&mut hasher);
        let resolved_dof =
            dof_active.then(|| resolve_dof_focus_and_aperture(doc, input.live_focus_distance));
        if let Some((focal_distance, aperture_f_stops)) = resolved_dof {
            (pp.dof.blur_level as u8).hash(&mut hasher);
            focal_distance.to_bits().hash(&mut hasher);
            aperture_f_stops.to_bits().hash(&mut hasher);
        }
        motion_blur_active.hash(&mut hasher);
        if motion_blur_active {
            pp.motion_blur.strength.to_bits().hash(&mut hasher);
            pp.motion_blur.samples.hash(&mut hasher);
            pp.motion_blur.per_object.hash(&mut hasher);
        }
        let u = &postfx_settings.uniform;
        for v in [
            u.color_params,
            u.tone_params,
            u.vignette_color,
            u.glow_params,
            u.ao_params,
            u.gtao_params,
            u.heat_params,
            u.flags,
            u.heat_mask_meta,
            u.bloom_tint,
            u.edge_blur_params,
            u.edge_blur_tint,
        ] {
            for f in v.to_array() {
                f.to_bits().hash(&mut hasher);
            }
        }
        postfx_settings.lut_image.id().hash(&mut hasher);
        (postfx_settings.depth_mode as u8).hash(&mut hasher);
        hasher.finish()
    };

    if prepass_state.last_camera_sync.get(&input.slot) == Some(&(input.cam_entity, sync_token)) {
        return;
    }
    prepass_state
        .last_camera_sync
        .insert(input.slot, (input.cam_entity, sync_token));

    // 1. DefaultOpaqueRendererMethod (E3 + U8.3)
    if profile.deferred_active {
        opaque_method.set_to_deferred();
    } else {
        opaque_method.set_to_forward();
    }

    // 2. Camera3d depth texture usages (WebGL2 MSAA-safe; always preserves RENDER_ATTACHMENT)
    let desired_usage = (profile.depth_texture_usages | TextureUsages::RENDER_ATTACHMENT).bits();
    if cam3d.depth_texture_usages.0 != desired_usage {
        cam3d.depth_texture_usages = bevy::camera::Camera3dDepthTextureUsage(desired_usage);
    }

    // 3. MSAA & Anti-aliasing
    ecmd.insert(profile.msaa);
    if profile.use_taa {
        ecmd.insert(TemporalAntiAliasing::default());
        ecmd.remove::<Fxaa>();
    } else if profile.use_fxaa {
        ecmd.insert(Fxaa {
            enabled: true,
            edge_threshold: Sensitivity::High,
            edge_threshold_min: Sensitivity::High,
        });
        ecmd.remove::<TemporalAntiAliasing>();
    } else {
        ecmd.remove::<(TemporalAntiAliasing, Fxaa)>();
    }
    if sharpening > 0.0 {
        ecmd.insert(ContrastAdaptiveSharpening {
            sharpening_strength: sharpening,
            ..default()
        });
    } else {
        ecmd.remove::<ContrastAdaptiveSharpening>();
    }

    // 4. Resolution Scale override (`MainPassResolutionOverride` extracted via custom system)
    if let Some(res) = profile.resolution_override {
        ecmd.insert(MainPassResolutionOverride(res));
    } else {
        ecmd.remove::<MainPassResolutionOverride>();
    }

    // 5. PrePass markers
    if profile.depth_prepass {
        ecmd.insert(DepthPrepass);
    } else {
        ecmd.remove::<DepthPrepass>();
    }
    if profile.normal_prepass {
        ecmd.insert(NormalPrepass);
    } else {
        ecmd.remove::<NormalPrepass>();
    }
    if profile.motion_vector_prepass {
        ecmd.insert(MotionVectorPrepass);
    } else {
        ecmd.remove::<MotionVectorPrepass>();
    }
    if profile.deferred_active {
        ecmd.insert(DeferredPrepass);
    } else {
        ecmd.remove::<DeferredPrepass>();
    }

    // 6. HDR + Tonemapping + DebandDither (dithering handled in grading_pass so it works with None too!)
    if need_hdr {
        ecmd.insert(Hdr);
    } else {
        ecmd.remove::<Hdr>();
    }

    let tonemapping = match pp.tone_mapping {
        TwinToneMappingKind::Aces => Tonemapping::AcesFitted,
        TwinToneMappingKind::None => Tonemapping::None,
    };
    ecmd.insert((tonemapping, DebandDither::Disabled));

    // 7. Analytic Exposure (E2 safe across WebGPU & WebGL2 without AutoExposurePlugin)
    ecmd.insert(exposure);

    // 8. Bloom
    if pp.bloom.enabled && need_hdr {
        let weight = pp.bloom.weight.clamp(0.0, 4.0);
        let kernel_norm = (pp.bloom.kernel / 64.0).clamp(0.0, 1.0);
        let threshold = (1.6 - pp.bloom.texture_ratio.clamp(0.0, 1.4)).clamp(0.15, 2.0);
        ecmd.insert(Bloom {
            intensity: (weight * 0.25).clamp(0.0, 1.5),
            low_frequency_boost: kernel_norm * 0.7,
            prefilter: BloomPrefilter {
                threshold,
                threshold_softness: 0.4,
            },
            composite_mode: BloomCompositeMode::EnergyConserving,
            ..default()
        });
    } else {
        ecmd.remove::<Bloom>();
    }

    // 9. SSR (E3 dual-gated on WebGPU and native GPU backends)
    #[cfg(any(feature = "webgpu", not(target_arch = "wasm32")))]
    if profile.deferred_ssr_active {
        let (min_perceptual_roughness, max_perceptual_roughness) =
            resolve_ssr_roughness_bounds(doc);
        ecmd.insert(ScreenSpaceReflections {
            min_perceptual_roughness,
            max_perceptual_roughness,
            linear_steps: if pp.ssr.high_precision_edge { 96 } else { 24 },
            bisection_steps: if pp.ssr.high_precision_edge { 8 } else { 5 },
            thickness: pp.ssr.attenuation.clamp(0.02, 2.0),
            ..default()
        });
    } else {
        ecmd.remove::<ScreenSpaceReflections>();
    }

    // 10. Depth of Field (WebGPU + !disable_prepass + perspective)
    if let Some((focal_distance, aperture_f_stops)) =
        dof_active.then(|| resolve_dof_focus_and_aperture(doc, input.live_focus_distance))
    {
        let max_coc = match pp.dof.blur_level {
            TwinDofBlurLevel::Low => 24.0,
            TwinDofBlurLevel::Medium => 48.0,
            TwinDofBlurLevel::High => 64.0,
        };
        ecmd.insert(DepthOfField {
            mode: match pp.dof.blur_level {
                TwinDofBlurLevel::High => DepthOfFieldMode::Bokeh,
                TwinDofBlurLevel::Low | TwinDofBlurLevel::Medium => DepthOfFieldMode::Gaussian,
            },
            focal_distance,
            aperture_f_stops,
            max_circle_of_confusion_diameter: max_coc,
            ..default()
        });
    } else {
        ecmd.remove::<DepthOfField>();
    }

    // 11. Motion Blur (WebGL2 requires Msaa::Off; per_object toggles true per-object vs camera-only
    // velocity vectors in `pbr_ext_prepass.wesl` via `SlotPrepassStatus.motion_blur_per_object`, `DEF-TWIN-23`).
    if motion_blur_active {
        let strength = pp.motion_blur.strength.clamp(0.0, 2.0);
        ecmd.insert(MotionBlur {
            shutter_angle: strength,
            samples: u32::from((pp.motion_blur.samples / 2).clamp(1, 16)),
        });
    } else {
        ecmd.remove::<MotionBlur>();
    }

    // 12. Unified PostFxRenderSettings (custom fragment HDR + grading passes)
    ecmd.insert(postfx_settings);

    prepass_state.slots.insert(
        input.slot,
        super::quality::SlotPrepassStatus {
            prepass_active: profile.prepass_active,
            deferred_ssr_active: profile.deferred_ssr_active,
            deferred_active: profile.deferred_active,
            // Only suppress per-object velocity vectors when Motion Blur is explicitly active
            // with `per_object == false`. When Motion Blur is OFF, preserve true per-object
            // motion vectors so TAA does not ghost on moving objects (`DEF-TWIN-23`).
            motion_blur_per_object: !motion_blur_active || pp.motion_blur.per_object,
            high_pos_precision: profile.high_pos_precision,
            high_color_precision: profile.high_color_precision,
            warmup_file_loaded: input.warmup_file_loaded && profile.has_warmup_file,
        },
    );
}

/// Ensures `Projection` matches `TwinCameraDef.ortho` (`F8` / M2.2 DoF perspective guard).
#[must_use]
pub fn is_projection_perspective(projection: Option<&Projection>) -> bool {
    !matches!(projection, Some(Projection::Orthographic(_)))
}

/// Projects `PrimitiveMeta { heat_distortion: true }` world AABBs into per-camera normalized
/// viewport UV masks (`heat_mask_meta`, `heat_rects`) so scenes without heat primitives never
/// distort fullscreen (`PostUpdate` after `TransformSystems::Propagate`).
pub fn sync_heat_distortion_masks(
    mut cameras: Query<
        (
            &Camera,
            &GlobalTransform,
            Option<&bevy::camera::visibility::RenderLayers>,
            &mut PostFxRenderSettings,
        ),
        With<Camera3d>,
    >,
    heat_prims: Query<(
        &crate::models::primitives::PrimitiveMeta,
        &crate::scene3d::TwinSceneEntity,
        &Mesh3d,
        &GlobalTransform,
        Option<&ViewVisibility>,
    )>,
    meshes: Res<Assets<Mesh>>,
) {
    use bevy::camera::primitives::MeshAabb;

    for (cam, cam_gt, cam_layers, mut settings) in &mut cameras {
        if !cam.is_active || settings.uniform.heat_params.x < 0.5 {
            settings.uniform.heat_mask_meta = Vec4::ZERO;
            continue;
        }

        let vp_origin = cam.logical_viewport_rect().map_or(Vec2::ZERO, |r| r.min);
        let vp_size = cam
            .logical_viewport_size()
            .filter(|s| s.x > 1.0 && s.y > 1.0)
            .unwrap_or_else(|| Vec2::new(1280.0, 720.0));

        let mut rects = [Vec4::ZERO; 8];
        let mut count = 0_usize;

        for (meta, ent, mesh3d, prim_gt, view_vis) in &heat_prims {
            if !meta.heat_distortion || count >= 8 {
                continue;
            }
            if view_vis.is_some_and(|vv| !vv.get()) {
                continue;
            }
            if let Some(rl) = cam_layers
                && !rl.intersects(&bevy::camera::visibility::RenderLayers::layer(ent.slot))
            {
                continue;
            }
            let Some(mesh) = meshes.get(&mesh3d.0) else {
                continue;
            };
            let Some(aabb) = mesh.get_aabb() else {
                continue;
            };
            let c = Vec3::from(aabb.center);
            let h = Vec3::from(aabb.half_extents);
            let mut min_uv = Vec2::splat(f32::INFINITY);
            let mut max_uv = Vec2::splat(f32::NEG_INFINITY);
            let mut any_projected = false;
            for sx in [-1.0_f32, 1.0] {
                for sy in [-1.0_f32, 1.0] {
                    for sz in [-1.0_f32, 1.0] {
                        let wp =
                            prim_gt.transform_point(c + Vec3::new(h.x * sx, h.y * sy, h.z * sz));
                        if let Ok(vp_pt) = cam.world_to_viewport(cam_gt, wp) {
                            let uv = (vp_pt - vp_origin) / vp_size;
                            if uv.is_finite() {
                                min_uv = min_uv.min(uv);
                                max_uv = max_uv.max(uv);
                                any_projected = true;
                            }
                        }
                    }
                }
            }
            if any_projected {
                let min_c = min_uv.clamp(Vec2::ZERO, Vec2::ONE);
                let max_c = max_uv.clamp(Vec2::ZERO, Vec2::ONE);
                if max_c.x > min_c.x + 0.002 && max_c.y > min_c.y + 0.002 {
                    rects[count] = Vec4::new(min_c.x, min_c.y, max_c.x, max_c.y);
                    count += 1;
                }
            }
        }

        // Always set `mask_active = 1.0` in live ECS scenes so scenes with 0 heat primitives
        // emit `rect_count = 0` (zero unintended fullscreen ripple).
        settings.uniform.heat_mask_meta = Vec4::new(1.0, count as f32, 0.0, 0.0);
        settings.uniform.heat_rects = rects;
    }
}

#[cfg(test)]
mod tests {
    use super::super::quality::resolve_quality_profile;
    use super::*;

    #[test]
    fn sharpening_is_opt_in_and_tracks_visibility_and_scene_switches() {
        use digitaltwin_scene::{TwinPropValue, TwinSceneNode};

        let mut world = World::new();
        let camera = world.spawn_empty().id();
        let mut prepass = crate::PrepassRuntimeState::default();
        let mut lens = Camera3d::default();
        let mut opaque = DefaultOpaqueRendererMethod::default();
        let clock = SceneRuntimeClock::default();
        let lut = BinaryLutRegistry::with_images(&mut Assets::default());
        let mut apply = |twin_doc: Option<&TwinSceneDocument>| {
            sync_camera_postfx_and_quality(
                CameraPostFxSyncInput {
                    slot: 0,
                    twin_doc,
                    viewport_phys: UVec2::new(1280, 720),
                    screen_phys: None,
                    time_sec: 0.0,
                    is_perspective: true,
                    cam_entity: camera,
                    live_focus_distance: None,
                    warmup_file_loaded: false,
                },
                &mut world.commands(),
                &mut lens,
                &mut opaque,
                &clock,
                &lut,
                &mut prepass,
            );
            world.flush();
            world
                .get::<ContrastAdaptiveSharpening>(camera)
                .map(|cas| cas.sharpening_strength)
        };
        let mut doc = TwinSceneDocument::default();
        assert_eq!(apply(Some(&doc)), None);
        doc.nodes.push(TwinSceneNode {
            visible: true,
            ..default()
        });
        for (raw, expected) in [
            (0.32, Some(0.32)),
            (2.0, Some(1.0)),
            (-1.0, None),
            (f64::NAN, None),
            (0.25, Some(0.25)),
        ] {
            doc.nodes[0]
                .extra_props
                .insert("casStrength".into(), TwinPropValue::Float(raw));
            assert_eq!(apply(Some(&doc)), expected);
        }
        let webgl = BackendCapabilities {
            is_wasm: true,
            is_webgpu: false,
            is_night: false,
        };
        assert_eq!(resolve_sharpening(&doc, webgl), 0.0);
        doc.nodes[0].visible = false;
        assert_eq!(apply(Some(&doc)), None);
        doc.nodes[0].visible = true;
        assert_eq!(apply(Some(&doc)), Some(0.25));
        assert_eq!(apply(None), None);
    }

    #[test]
    fn e2_low_sun_auto_exposure_guard_prevents_blackout() {
        let mut doc = TwinSceneDocument::default();
        doc.scene_settings.post_process.exposure.mode = TwinExposureMode::BasicAuto;
        doc.sky.sky_type = TwinSkyType::Dynamic;
        doc.sky.sun.intensity = 6.0;

        let (exposure, guard_triggered) = resolve_exposure_profile(&doc, 0.75);
        assert!(guard_triggered);
        assert!(exposure.ev100 >= 4.0 && exposure.ev100 <= 12.0);

        doc.sky.sun.intensity = 10_000.0;
        let (_, guard_high) = resolve_exposure_profile(&doc, 0.75);
        assert!(!guard_high);
    }

    #[test]
    fn grading_settings_enable_vignette_and_dither_even_when_tonemapping_none() {
        let mut doc = TwinSceneDocument::default();
        doc.scene_settings.post_process.tone_mapping = TwinToneMappingKind::None;
        doc.scene_settings.post_process.vignette.enabled = true;
        doc.scene_settings.post_process.vignette.weight = 3.5;
        doc.scene_settings.post_process.dithering.enabled = true;
        doc.scene_settings.post_process.dithering.intensity = 1.2;
        doc.scene_settings.post_process.saturation = -50.0;

        let mut images = Assets::<Image>::default();
        let lut_registry = BinaryLutRegistry::with_images(&mut images);
        let profile =
            resolve_quality_profile(&doc, UVec2::new(1280, 720), BackendCapabilities::default());
        let settings = build_postfx_render_settings(&doc, &profile, &lut_registry, 1.5);
        assert!(
            settings.uniform.flags.y > 0.5,
            "grading pass must be active"
        );
        assert!((settings.uniform.color_params.y - 0.5).abs() < 1e-4);
        assert!(settings.uniform.vignette_color.w > 0.5);
        assert!(settings.uniform.gtao_params.w > 0.5);
    }

    #[test]
    fn hdr_prepass_uniform_activates_for_glow_gtao_and_heat_distortion() {
        let mut doc = TwinSceneDocument::default();
        doc.scene_settings.post_process.glow.enabled = true;
        doc.scene_settings.post_process.glow.intensity = 1.25;
        doc.scene_settings.post_process.ao.enabled = true;
        doc.scene_settings.post_process.ao.mode = TwinAoMode::Gtao;
        doc.scene_settings.post_process.heat_distortion.enabled = true;
        doc.scene_settings.post_process.heat_distortion.strength = 0.8;

        let mut images = Assets::<Image>::default();
        let lut_registry = BinaryLutRegistry::with_images(&mut images);
        let profile = resolve_quality_profile(
            &doc,
            UVec2::new(1280, 720),
            BackendCapabilities {
                is_wasm: true,
                is_webgpu: true,
                is_night: false,
            },
        );
        let settings = build_postfx_render_settings(&doc, &profile, &lut_registry, 2.5);
        assert!(settings.uniform.flags.x > 0.5, "hdr prepass must be active");
        assert!((settings.uniform.ao_params.x - 2.0).abs() < 1e-4);
        assert!(settings.uniform.glow_params.x > 0.5);
        assert!(settings.uniform.heat_params.x > 0.5);
    }

    #[test]
    fn resolution_override_activates_hdr_prepass_even_without_other_hdr_fx() {
        let mut doc = TwinSceneDocument::default();
        doc.scene_settings.quality.resolution_scale = 0.5;
        let mut images = Assets::<Image>::default();
        let lut_registry = BinaryLutRegistry::with_images(&mut images);
        let profile = resolve_quality_profile(
            &doc,
            UVec2::new(1280, 720),
            BackendCapabilities {
                is_wasm: true,
                is_webgpu: false,
                is_night: false,
            },
        );
        assert_eq!(profile.resolution_override, Some(UVec2::new(640, 360)));
        let settings = build_postfx_render_settings(&doc, &profile, &lut_registry, 0.0);
        assert!(
            settings.uniform.flags.x > 0.5,
            "hdr_prepass must run to upscale main_pass_viewport -> viewport"
        );
    }

    #[test]
    fn gtao_dark_factor_polarity_increases_strength_with_higher_value() {
        let mut doc = TwinSceneDocument::default();
        doc.scene_settings.post_process.ao.enabled = true;
        doc.scene_settings.post_process.ao.mode = TwinAoMode::Gtao;
        let mut images = Assets::<Image>::default();
        let lut_registry = BinaryLutRegistry::with_images(&mut images);
        let profile = resolve_quality_profile(
            &doc,
            UVec2::new(1280, 720),
            BackendCapabilities {
                is_wasm: true,
                is_webgpu: false,
                is_night: false,
            },
        );

        doc.scene_settings.post_process.ao.gtao_dark_factor = 0.01;
        let weak = build_postfx_render_settings(&doc, &profile, &lut_registry, 0.0);
        doc.scene_settings.post_process.ao.gtao_dark_factor = 1.0;
        let strong = build_postfx_render_settings(&doc, &profile, &lut_registry, 0.0);
        assert!(
            strong.uniform.ao_params.y > weak.uniform.ao_params.y,
            "gtao_dark_factor=1.0 ({}) must produce stronger AO than 0.01 ({})",
            strong.uniform.ao_params.y,
            weak.uniform.ao_params.y
        );
    }

    #[test]
    fn sync_heat_distortion_masks_emits_zero_rects_without_heat_primitives() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins);
        app.init_resource::<Assets<Mesh>>();

        let mut settings = PostFxRenderSettings::default();
        settings.uniform.heat_params.x = 1.0;

        let cam_entity = app
            .world_mut()
            .spawn((
                Camera::default(),
                Camera3d::default(),
                GlobalTransform::default(),
                bevy::camera::visibility::RenderLayers::layer(0),
                settings,
            ))
            .id();

        app.add_systems(Update, sync_heat_distortion_masks);
        app.update();

        let updated = app
            .world()
            .entity(cam_entity)
            .get::<PostFxRenderSettings>()
            .expect("settings present");
        assert_eq!(updated.uniform.heat_mask_meta.x, 1.0);
        assert_eq!(updated.uniform.heat_mask_meta.y, 0.0);
    }

    #[test]
    fn dof_aperture_and_coc_scale_noticeably_with_factor_and_blur_level() {
        use crate::PrepassRuntimeState;
        use bevy::ecs::system::RunSystemOnce;

        let mut world = World::new();
        world.init_resource::<SceneRuntimeClock>();
        world.init_resource::<PrepassRuntimeState>();
        world.init_resource::<DefaultOpaqueRendererMethod>();
        let mut images = Assets::<Image>::default();
        let lut_registry = BinaryLutRegistry::with_images(&mut images);
        world.insert_resource(lut_registry);
        let cam_entity = world.spawn(Camera3d::default()).id();

        let mut doc = TwinSceneDocument::default();
        doc.scene_settings.post_process.dof.enabled = true;
        doc.scene_settings.post_process.dof.focus_distance = 8.0;
        doc.scene_settings.post_process.dof.factor = 1.4;
        doc.scene_settings.post_process.dof.blur_level = TwinDofBlurLevel::Medium;

        let doc_med = doc.clone();
        world
            .run_system_once(
                move |mut commands: Commands,
                      mut q: Query<&mut Camera3d>,
                      mut opaque: ResMut<DefaultOpaqueRendererMethod>,
                      clock: Res<SceneRuntimeClock>,
                      lut: Res<BinaryLutRegistry>,
                      mut prepass: ResMut<PrepassRuntimeState>| {
                    let mut c3d = q.get_mut(cam_entity).expect("cam3d");
                    sync_camera_postfx_and_quality(
                        CameraPostFxSyncInput {
                            slot: 0,
                            twin_doc: Some(&doc_med),
                            viewport_phys: UVec2::new(1280, 720),
                            screen_phys: None,
                            time_sec: 0.0,
                            is_perspective: true,
                            cam_entity,
                            live_focus_distance: None,
                            warmup_file_loaded: false,
                        },
                        &mut commands,
                        &mut c3d,
                        &mut opaque,
                        &clock,
                        &lut,
                        &mut prepass,
                    );
                },
            )
            .expect("sync medium dof");
        let dof_med = *world
            .entity(cam_entity)
            .get::<DepthOfField>()
            .expect("medium DepthOfField attached");

        doc.scene_settings.post_process.dof.blur_level = TwinDofBlurLevel::High;
        let doc_high = doc;
        world
            .run_system_once(
                move |mut commands: Commands,
                      mut q: Query<&mut Camera3d>,
                      mut opaque: ResMut<DefaultOpaqueRendererMethod>,
                      clock: Res<SceneRuntimeClock>,
                      lut: Res<BinaryLutRegistry>,
                      mut prepass: ResMut<PrepassRuntimeState>| {
                    let mut c3d = q.get_mut(cam_entity).expect("cam3d");
                    sync_camera_postfx_and_quality(
                        CameraPostFxSyncInput {
                            slot: 0,
                            twin_doc: Some(&doc_high),
                            viewport_phys: UVec2::new(1280, 720),
                            screen_phys: None,
                            time_sec: 0.0,
                            is_perspective: true,
                            cam_entity,
                            live_focus_distance: None,
                            warmup_file_loaded: false,
                        },
                        &mut commands,
                        &mut c3d,
                        &mut opaque,
                        &clock,
                        &lut,
                        &mut prepass,
                    );
                },
            )
            .expect("sync high dof");
        let dof_high = world
            .entity(cam_entity)
            .get::<DepthOfField>()
            .expect("high DepthOfField attached");

        assert_eq!(dof_high.mode, DepthOfFieldMode::Bokeh);
        assert!(
            dof_high.aperture_f_stops < dof_med.aperture_f_stops && dof_high.aperture_f_stops < 1.0,
            "High blur DOF should use shallow aperture (< 1.0 and < Medium), got high={} med={}",
            dof_high.aperture_f_stops,
            dof_med.aperture_f_stops
        );
        assert!(
            dof_high.max_circle_of_confusion_diameter > dof_med.max_circle_of_confusion_diameter
        );
    }

    #[test]
    fn manual_exposure_adapts_nighttime_headroom_while_preserving_day_night_order() {
        let doc = TwinSceneDocument::default();
        let noon_elev = crate::postfx::quality::solar_elevation_rad(12.0);
        let dusk_elev = crate::postfx::quality::solar_elevation_rad(18.5);
        let night_elev = crate::postfx::quality::solar_elevation_rad(22.0);

        let (noon_exp, _) = resolve_exposure_profile(&doc, noon_elev);
        let (dusk_exp, _) = resolve_exposure_profile(&doc, dusk_elev);
        let (night_exp, _) = resolve_exposure_profile(&doc, night_elev);

        assert!((noon_exp.ev100 - 9.7).abs() < 1e-4);
        assert!(dusk_exp.ev100 < noon_exp.ev100 && dusk_exp.ev100 > night_exp.ev100);
        assert!((night_exp.ev100 - 8.5).abs() < 1e-4);
    }

    #[test]
    fn e2_auto_exposure_keeps_low_sun_ev100_high_enough_for_dark_render_and_scales_calibrated_sun()
    {
        let mut doc = TwinSceneDocument::default();
        doc.scene_settings.post_process.exposure.mode = TwinExposureMode::BasicAuto;
        doc.sky.sky_type = digitaltwin_scene::TwinSkyType::Dynamic;
        doc.sky.sun.intensity = 5.0;
        doc.sky.sun.affect_sky = false;

        let noon_elev = crate::postfx::quality::solar_elevation_rad(12.0);
        let (dark_exp, dark_guard) = resolve_exposure_profile(&doc, noon_elev);
        assert!(dark_guard);
        assert!(
            dark_exp.ev100 >= 11.0 && dark_exp.ev100 <= 12.0,
            "expected uncalibrated E2 ev100 in [11, 12], got {}",
            dark_exp.ev100
        );

        doc.sky.sun.intensity = 10_000.0;
        doc.sky.sun.affect_sky = true;
        let (bright_exp, bright_guard) = resolve_exposure_profile(&doc, noon_elev);
        assert!(!bright_guard);
        assert!(
            bright_exp.ev100 >= 13.0 && bright_exp.ev100 <= 15.0,
            "expected calibrated daylight E2 ev100 in [13, 15], got {}",
            bright_exp.ev100
        );
    }

    #[test]
    fn hud_edge_blur_and_ssr_roughness_bounds_resolve_from_scene_nodes() {
        let mut doc = TwinSceneDocument::default();
        let mut node = digitaltwin_scene::TwinSceneNode {
            id: "fx-edge-blur".to_owned(),
            visible: true,
            ..Default::default()
        };
        node.extra_props.insert(
            "kitPieceType".to_owned(),
            digitaltwin_scene::TwinPropValue::Str("hud-edge-blur".to_owned()),
        );
        node.extra_props.insert(
            "edgeBlurLeft".to_owned(),
            digitaltwin_scene::TwinPropValue::Float(0.24),
        );
        node.extra_props.insert(
            "edgeBlurRadiusPx".to_owned(),
            digitaltwin_scene::TwinPropValue::Float(10.0),
        );
        node.extra_props.insert(
            "edgeBlurTint".to_owned(),
            digitaltwin_scene::TwinPropValue::Str("#081424".to_owned()),
        );
        node.extra_props.insert(
            "ssrMaxRoughness".to_owned(),
            digitaltwin_scene::TwinPropValue::Float(0.72),
        );
        doc.nodes.push(node);

        let (params, tint) = resolve_hud_edge_blur(&doc);
        assert!((params.x - 0.24).abs() < 1e-5);
        assert!((params.w - 10.0).abs() < 1e-5);
        assert!(tint.w > 0.2);

        let (min_r, max_r) = resolve_ssr_roughness_bounds(&doc);
        assert_eq!(min_r.start, 0.0);
        assert_eq!(
            min_r.end, 0.0,
            "zero min roughness must emit 0.0..0.0 so Bevy ssr.wesl uses step(0, 0) = 1.0 on pure mirrors"
        );
        assert!((max_r.end - 0.72).abs() < 1e-5);

        let mut images = Assets::<Image>::default();
        let lut_reg = BinaryLutRegistry::with_images(&mut images);
        let profile =
            resolve_quality_profile(&doc, UVec2::new(1280, 720), BackendCapabilities::default());
        let settings = build_postfx_render_settings(&doc, &profile, &lut_reg, 0.0);
        assert_eq!(settings.uniform.flags.y, 1.0);
    }

    #[test]
    fn dof_auto_focus_tracks_live_distance_and_widens_aperture_at_overview() {
        let mut doc = TwinSceneDocument::default();
        doc.scene_settings.post_process.dof.enabled = true;
        doc.scene_settings.post_process.dof.focus_distance = 14.0;
        doc.scene_settings.post_process.dof.factor = 1.35;
        doc.scene_settings.post_process.dof.blur_level = TwinDofBlurLevel::Medium;

        // Without `dofAutoFocusTarget`, uses static focus_distance and ignores live distance.
        let (static_focal, static_f) = resolve_dof_focus_and_aperture(&doc, Some(120.0));
        assert!((static_focal - 14.0).abs() < 1e-5);

        let mut node = digitaltwin_scene::TwinSceneNode {
            id: "fx-dof".to_owned(),
            visible: true,
            ..Default::default()
        };
        node.extra_props.insert(
            "dofAutoFocusTarget".to_owned(),
            digitaltwin_scene::TwinPropValue::Bool(true),
        );
        doc.nodes.push(node);

        let (close_focal, close_f) = resolve_dof_focus_and_aperture(&doc, Some(22.1));
        assert!((close_focal - 22.0).abs() < 1e-5);
        assert!(
            (close_f - static_f).abs() < 1e-5,
            "close-up <= 36 m should keep shallow base aperture"
        );

        let (far_focal, far_f) = resolve_dof_focus_and_aperture(&doc, Some(140.0));
        assert!((far_focal - 140.0).abs() < 1e-5);
        assert!(
            far_f > close_f * 6.0,
            "overview should stop down aperture sharply: close={close_f}, far={far_f}"
        );
    }

    #[test]
    fn def_twin_07_23_auto_exposure_adaptation_high_color_precision_hdr_and_motion_blur_per_object()
    {
        // 1. Auto-exposure estimates dynamic EV100 and adapts asymmetrically via speed_up/speed_down
        let mut doc = TwinSceneDocument::default();
        doc.scene_settings.post_process.exposure.mode = TwinExposureMode::HistogramAuto;
        doc.scene_settings.post_process.exposure.speed_up = 3.0;
        doc.scene_settings.post_process.exposure.speed_down = 0.5;
        doc.sky.sun.intensity = 10_000.0;

        let (noon_ev, noon_guard) = estimate_scene_luminance_ev100(&doc, 1.0, false);
        assert!(
            !noon_guard,
            "physically lit sun >= 100 lux must not trip E2 low-sun guard"
        );
        doc.sky.sun.intensity = 10.0;
        let (low_sun_ev, low_sun_guard) = estimate_scene_luminance_ev100(&doc, -0.3, true);
        assert!(
            low_sun_guard,
            "low sun intensity < 100 lux must preserve E2 low-sun guard"
        );
        assert!(
            (noon_ev - low_sun_ev).abs() > 0.2,
            "noon EV100 ({noon_ev}) and low-sun EV100 ({low_sun_ev}) should differ"
        );

        // Brightening step (speed_up = 3.0) moves faster than darkening step (speed_down = 0.5)
        let dark_after = step_auto_exposure_adaptation(11.0, 7.0, 0.2, 3.0, 0.5);
        let bright_after = step_auto_exposure_adaptation(7.0, 11.0, 0.2, 3.0, 0.5);
        let delta_down = (11.0 - dark_after).abs();
        let delta_up = (bright_after - 7.0).abs();
        assert!(
            delta_up > delta_down * 2.0,
            "speed_up ({delta_up}) must adapt faster than speed_down ({delta_down})"
        );

        // 2. high_color_precision forces Hdr; motion_blur.per_object propagates to SlotPrepassStatus
        doc.scene_settings.quality.high_color_precision = true;
        doc.scene_settings.post_process.motion_blur.enabled = true;
        doc.scene_settings.post_process.motion_blur.strength = 0.65;
        doc.scene_settings.post_process.motion_blur.per_object = false;

        let mut app = App::new();
        let cam_entity = app.world_mut().spawn(Camera3d::default()).id();
        let mut opaque_method = DefaultOpaqueRendererMethod::forward();
        let clock = SceneRuntimeClock::default();
        let mut images = Assets::<Image>::default();
        let lut_reg = BinaryLutRegistry::with_images(&mut images);
        let mut prepass_rt = super::super::quality::PrepassRuntimeState::default();
        let mut cam3d = Camera3d::default();
        {
            let mut cmds = app.world_mut().commands();
            sync_camera_postfx_and_quality(
                CameraPostFxSyncInput {
                    slot: 0,
                    twin_doc: Some(&doc),
                    viewport_phys: UVec2::new(1280, 720),
                    screen_phys: Some(UVec2::new(1920, 1080)),
                    time_sec: 1.0,
                    is_perspective: true,
                    cam_entity,
                    live_focus_distance: None,
                    warmup_file_loaded: false,
                },
                &mut cmds,
                &mut cam3d,
                &mut opaque_method,
                &clock,
                &lut_reg,
                &mut prepass_rt,
            );
        }
        app.world_mut().flush();

        assert!(
            app.world().entity(cam_entity).contains::<Hdr>(),
            "high_color_precision must insert Hdr (16-bit render target)"
        );
        let mb = app
            .world()
            .entity(cam_entity)
            .get::<MotionBlur>()
            .expect("MotionBlur component");
        assert!(
            (mb.shutter_angle - 0.65).abs() < 1e-4,
            "shutter_angle must match exact motion_blur.strength (0.65), got {}",
            mb.shutter_angle
        );
        let slot_status = prepass_rt.slots.get(&0).expect("slot 0 prepass status");
        assert!(
            !slot_status.motion_blur_per_object,
            "motion_blur.enabled=true + per_object=false must suppress per-object velocity"
        );

        // 3. When motion_blur is disabled, TAA must retain per-object motion vectors even if per_object=false.
        doc.scene_settings.post_process.motion_blur.enabled = false;
        doc.scene_settings.post_process.motion_blur.per_object = false;
        {
            let mut cmds = app.world_mut().commands();
            sync_camera_postfx_and_quality(
                CameraPostFxSyncInput {
                    slot: 0,
                    twin_doc: Some(&doc),
                    viewport_phys: UVec2::new(1280, 720),
                    screen_phys: Some(UVec2::new(1920, 1080)),
                    time_sec: 2.0,
                    is_perspective: true,
                    cam_entity,
                    live_focus_distance: None,
                    warmup_file_loaded: false,
                },
                &mut cmds,
                &mut cam3d,
                &mut opaque_method,
                &clock,
                &lut_reg,
                &mut prepass_rt,
            );
        }
        app.world_mut().flush();
        let slot_status_off = prepass_rt.slots.get(&0).expect("slot 0 prepass status");
        assert!(
            slot_status_off.motion_blur_per_object,
            "when motion_blur is disabled, per-object motion vectors must remain active for TAA"
        );
    }
}
