//! Real-time pure-Rust volumetric cumulus clouds, directional terrain shadows, and soft
//! ocean/ridge sunlight shimmer for ShanHaiBi `世界地图一` (dark) & `世界地图二` (light).
//!
//! Renders at native 60–120 FPS on top of the cloudless `2560×1080` WebP relief base
//! (`world-relief-{dark,light}.webp`), honoring all ShanHaiBi `视频 | v0.1.1` playback controls
//! (`autoplay`, `loop_playback`, `loop_start`, `playback_rate`, `transparent_black`, `post_process`).

use std::sync::Arc;

use bevy_egui::egui::epaint::{Shape, Vertex, WHITE_UV};
use bevy_egui::egui::{Color32, Mesh, Painter, Rect, TextureId, pos2, vec2};

use crate::MediaKind;
use crate::model::{Media, MediaRuntime, PostProcess};
use crate::paint::{MediaViewState, TextureSource};

/// Shared texture slot key for the lazily generated `512×512` 2×2 cumulus cloud atlas.
pub const WORLD_CLOUD_ATLAS_KEY: &str = "__dt_world_cloud_atlas";
/// Canonical seamless animation cycle length (seconds), matching ShanHaiBi `深色世界地图.w.dv`.
pub const WORLD_RELIEF_CYCLE_SEC: f32 = 10.0;

const ATLAS_DIM: usize = 512;
const TILE_DIM: usize = 256;

#[derive(Clone, Copy)]
struct CloudCluster {
    base_u: f32,
    base_v: f32,
    rx: f32,
    ry: f32,
    speed_u_per_sec: f32,
    seed: f32,
    alpha: f32,
    variant: u8,
}

const WORLD_CLOUD_CLUSTERS: &[CloudCluster] = &[
    // South America / Andes (prominent mid-left cumulus matching ShanHaiBi)
    CloudCluster {
        base_u: 0.365,
        base_v: 0.635,
        rx: 0.068,
        ry: 0.056,
        speed_u_per_sec: 0.0145,
        seed: 1.7,
        alpha: 0.90,
        variant: 0,
    },
    // Arctic / Greenland northern rim
    CloudCluster {
        base_u: 0.495,
        base_v: 0.195,
        rx: 0.054,
        ry: 0.046,
        speed_u_per_sec: 0.0118,
        seed: 4.3,
        alpha: 0.84,
        variant: 1,
    },
    // East Asia / Japan & Western Pacific
    CloudCluster {
        base_u: 0.692,
        base_v: 0.425,
        rx: 0.058,
        ry: 0.044,
        speed_u_per_sec: 0.0155,
        seed: 7.9,
        alpha: 0.86,
        variant: 2,
    },
    // North Atlantic / Western Europe
    CloudCluster {
        base_u: 0.425,
        base_v: 0.435,
        rx: 0.038,
        ry: 0.036,
        speed_u_per_sec: 0.0130,
        seed: 11.2,
        alpha: 0.72,
        variant: 3,
    },
    // South Indian Ocean
    CloudCluster {
        base_u: 0.592,
        base_v: 0.785,
        rx: 0.044,
        ry: 0.034,
        speed_u_per_sec: 0.0165,
        seed: 15.6,
        alpha: 0.78,
        variant: 1,
    },
    // Australia / Coral Sea
    CloudCluster {
        base_u: 0.718,
        base_v: 0.715,
        rx: 0.036,
        ry: 0.030,
        speed_u_per_sec: 0.0142,
        seed: 19.4,
        alpha: 0.68,
        variant: 0,
    },
    // North Pacific / North America coast
    CloudCluster {
        base_u: 0.305,
        base_v: 0.335,
        rx: 0.045,
        ry: 0.035,
        speed_u_per_sec: 0.0126,
        seed: 23.1,
        alpha: 0.66,
        variant: 2,
    },
];

/// Returns whether `src` identifies a built-in ShanHaiBi world relief animated backdrop
/// (either canonical `*.w.dv` virtual video paths or legacy `/kits/map2d/relief/world-relief-*.webp`).
#[must_use]
pub fn is_world_relief_source(src: &str) -> bool {
    let trimmed = src.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    trimmed.contains("深色世界地图.w.dv")
        || trimmed.contains("浅色世界地图.w_1.dv")
        || trimmed.contains("浅色世界地图.w.dv")
        || lower.contains("world-relief-dark.webp")
        || lower.contains("world-relief-light.webp")
}

/// Returns `true` for the light-theme `世界地图二` backdrop (`浅色世界地图` / `world-relief-light`).
#[must_use]
pub fn is_world_relief_light_source(src: &str) -> bool {
    src.contains("浅色") || src.to_ascii_lowercase().contains("world-relief-light")
}

/// Returns whether a typed `DTMD` media widget is backed by the built-in world relief animation.
#[must_use]
pub fn is_world_relief_media(media: &Media) -> bool {
    matches!(media.kind, MediaKind::Video | MediaKind::Image)
        && media
            .src_urls
            .first()
            .is_some_and(|s| is_world_relief_source(s))
}

/// Returns whether a world relief media layer is currently playing (drives continuous redraw).
#[must_use]
pub fn is_world_relief_playing(media: &Media, runtime: &MediaRuntime) -> bool {
    if !is_world_relief_media(media) {
        return false;
    }
    if media.kind == MediaKind::Image {
        return true;
    }
    if runtime.duration_sec > 0.0 {
        runtime.playing
    } else {
        media.autoplay
    }
}

/// Advances the smooth per-frame animation phase (in seconds) for a world relief layer,
/// running at native display FPS while honoring pause, playback rate, looping, and explicit seek.
pub fn advance_world_relief_phase(
    media: &Media,
    runtime: &MediaRuntime,
    view: &mut MediaViewState,
    now_ms: f64,
) -> f32 {
    let loop_start = f64::from(media.loop_start.max(0.0));
    if !view.world_relief_initialized {
        view.world_relief_initialized = true;
        view.world_relief_phase_sec =
            if runtime.duration_sec > 0.0 && runtime.current_sec.is_finite() {
                f64::from(runtime.current_sec.max(0.0))
            } else {
                loop_start
            };
        view.world_relief_last_runtime_sec = runtime.current_sec;
        view.world_relief_last_ms = Some(now_ms);
        return (view.world_relief_phase_sec % 10_000.0) as f32;
    }

    if runtime.duration_sec > 0.0 && runtime.current_sec.is_finite() {
        let rt_sec = runtime.current_sec.max(0.0);
        // Snap phase when host runtime reports an explicit jump (seek / restart / loopStart edit).
        let delta_rt = (rt_sec - view.world_relief_last_runtime_sec).abs();
        let expected_step = f64::from(media.playback_rate.clamp(0.25, 4.0)) * 0.65;
        let wrapped_cycle = (f64::from(WORLD_RELIEF_CYCLE_SEC) - f64::from(delta_rt)).abs() < 1.0;
        if f64::from(delta_rt) > expected_step.max(0.75) && !wrapped_cycle {
            view.world_relief_phase_sec = f64::from(rt_sec);
        }
        view.world_relief_last_runtime_sec = rt_sec;
    }

    let dt_sec = view
        .world_relief_last_ms
        .map_or(0.0, |prev| ((now_ms - prev) / 1000.0).clamp(0.0, 0.25));
    view.world_relief_last_ms = Some(now_ms);

    if is_world_relief_playing(media, runtime) {
        let rate = f64::from(media.playback_rate.clamp(0.25, 4.0));
        view.world_relief_phase_sec += dt_sec * rate;
        if !media.loop_playback {
            let max_phase = f64::from(WORLD_RELIEF_CYCLE_SEC).max(loop_start);
            if view.world_relief_phase_sec > max_phase {
                view.world_relief_phase_sec = max_phase;
            }
        }
    }

    (view.world_relief_phase_sec % 10_000.0) as f32
}

/// Applies ShanHaiBi `后期` post-process parameters (`brightness`, `contrast`, `saturate`, `hue`)
/// to an sRGB `[0..1]` color triplet so procedural clouds & shadows stay color-matched with the base.
#[must_use]
pub fn apply_rgb_post_process_f32(rgb: [f32; 3], post: &PostProcess) -> [f32; 3] {
    let b = post.brightness.clamp(0.0, 10.0);
    let ct = post.contrast.clamp(0.0, 5.0);
    let sat = post.saturate.clamp(0.0, 10.0);
    let hue_rad = post.hue.to_radians();

    let mut r = (rgb[0] * b - 0.5) * ct + 0.5;
    let mut g = (rgb[1] * b - 0.5) * ct + 0.5;
    let mut bl = (rgb[2] * b - 0.5) * ct + 0.5;

    let luma = 0.2126 * r + 0.7152 * g + 0.0722 * bl;
    r = luma + (r - luma) * sat;
    g = luma + (g - luma) * sat;
    bl = luma + (bl - luma) * sat;

    if hue_rad.abs() > 1e-5 {
        let cos_a = hue_rad.cos();
        let sin_a = hue_rad.sin();
        let nr = r * (0.213 + cos_a * 0.787 - sin_a * 0.213)
            + g * (0.715 - cos_a * 0.715 - sin_a * 0.715)
            + bl * (0.072 - cos_a * 0.072 + sin_a * 0.928);
        let ng = r * (0.213 - cos_a * 0.213 + sin_a * 0.143)
            + g * (0.715 + cos_a * 0.285 + sin_a * 0.140)
            + bl * (0.072 - cos_a * 0.072 - sin_a * 0.283);
        let nb = r * (0.213 - cos_a * 0.213 - sin_a * 0.787)
            + g * (0.715 - cos_a * 0.715 + sin_a * 0.715)
            + bl * (0.072 + cos_a * 0.928 + sin_a * 0.072);
        r = nr;
        g = ng;
        bl = nb;
    }

    [r.clamp(0.0, 1.0), g.clamp(0.0, 1.0), bl.clamp(0.0, 1.0)]
}

#[inline]
fn puff_hash(ix: i32, iy: i32, seed: u32) -> f32 {
    let mut h = (ix as u32).wrapping_mul(374_761_393)
        ^ (iy as u32).wrapping_mul(668_265_263)
        ^ seed.wrapping_mul(2_246_822_519);
    h = (h ^ (h >> 13)).wrapping_mul(1_274_126_177);
    ((h ^ (h >> 16)) as f32) * (1.0 / 4_294_967_296.0)
}

#[inline]
fn puff_noise(x: f32, y: f32, seed: u32) -> f32 {
    let ix = x.floor() as i32;
    let iy = y.floor() as i32;
    let fx = x - ix as f32;
    let fy = y - iy as f32;
    let ux = fx * fx * (3.0 - 2.0 * fx);
    let uy = fy * fy * (3.0 - 2.0 * fy);
    let a = puff_hash(ix, iy, seed);
    let b = puff_hash(ix + 1, iy, seed);
    let c = puff_hash(ix, iy + 1, seed);
    let d = puff_hash(ix + 1, iy + 1, seed);
    a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy
}

fn puff_fbm(x: f32, y: f32, seed: u32) -> f32 {
    let mut sum = 0.0;
    let mut amp = 0.5;
    let mut norm = 0.0;
    let mut fx = x;
    let mut fy = y;
    for i in 0..4u32 {
        sum += amp * puff_noise(fx, fy, seed.wrapping_add(i * 67));
        norm += amp;
        amp *= 0.52;
        fx *= 2.05;
        fy *= 2.05;
    }
    sum / norm
}

#[inline]
fn smoothstep_f32(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = ((x - edge0) / (edge1 - edge0)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn sample_cumulus_variant(u: f32, v: f32, variant: usize) -> f32 {
    let px = (u - 0.5) * 2.0;
    let py = (v - 0.5) * 2.0;
    let lobes: [(f32, f32, f32, f32); 5] = match variant {
        0 => [
            (-0.34, 0.06, 0.44, 0.38),
            (-0.06, -0.10, 0.52, 0.45),
            (0.24, -0.02, 0.46, 0.38),
            (0.42, 0.14, 0.34, 0.28),
            (-0.18, 0.18, 0.40, 0.30),
        ],
        1 => [
            (-0.38, 0.02, 0.40, 0.34),
            (-0.10, -0.06, 0.50, 0.40),
            (0.20, -0.10, 0.48, 0.42),
            (0.40, 0.08, 0.36, 0.32),
            (0.04, 0.16, 0.44, 0.30),
        ],
        2 => [
            (-0.30, -0.06, 0.46, 0.38),
            (0.02, -0.12, 0.48, 0.42),
            (0.32, 0.02, 0.42, 0.36),
            (-0.14, 0.14, 0.42, 0.34),
            (0.16, 0.18, 0.36, 0.28),
        ],
        _ => [
            (-0.36, 0.10, 0.38, 0.32),
            (-0.04, -0.08, 0.54, 0.44),
            (0.28, -0.06, 0.44, 0.36),
            (0.44, 0.12, 0.30, 0.26),
            (0.00, 0.18, 0.46, 0.30),
        ],
    };
    let mut base = 0.0_f32;
    for (lx, ly, rx, ry) in lobes {
        let d = ((px - lx) / rx).hypot((py - ly) / ry);
        base = base.max(smoothstep_f32(1.0, 0.16, d));
    }
    if base <= 0.001 {
        return 0.0;
    }
    let s = (variant as u32 + 1) * 131;
    let wx = puff_fbm(u * 4.2 + 1.3 + variant as f32 * 2.1, v * 4.2 + 0.7, 19 + s) - 0.5;
    let wy = puff_fbm(u * 4.2 + 5.7, v * 4.2 + 3.1 + variant as f32 * 1.7, 47 + s) - 0.5;
    let f = puff_fbm((u + wx * 0.18) * 6.4, (v + wy * 0.18) * 6.4, 89 + s);
    // Strict border taper so adjacent atlas tiles never bleed under bilinear filtering.
    let edge = smoothstep_f32(0.02, 0.16, u)
        * smoothstep_f32(0.98, 0.84, u)
        * smoothstep_f32(0.02, 0.16, v)
        * smoothstep_f32(0.98, 0.84, v);
    let sculpted = ((base * (0.58 + 0.68 * f) - 0.22) / 0.62).clamp(0.0, 1.0);
    sculpted.powf(1.06) * edge
}

/// Generates a `512×512` `2×2` RGBA texture atlas containing 4 distinct 3D-lit cumulus silhouettes.
#[must_use]
pub fn generate_world_cloud_atlas_rgba() -> (u32, u32, Vec<u8>) {
    let mut rgba = vec![0_u8; ATLAS_DIM * ATLAS_DIM * 4];
    let mut density = vec![0.0_f32; TILE_DIM * TILE_DIM];

    for variant in 0..4usize {
        let tile_col = variant % 2;
        let tile_row = variant / 2;
        for y in 0..TILE_DIM {
            let v = (y as f32 + 0.5) / TILE_DIM as f32;
            for x in 0..TILE_DIM {
                let u = (x as f32 + 0.5) / TILE_DIM as f32;
                density[y * TILE_DIM + x] = sample_cumulus_variant(u, v, variant);
            }
        }
        for y in 0..TILE_DIM {
            let y_up = y.saturating_sub(4);
            let y_dn = (y + 4).min(TILE_DIM - 1);
            let out_y = tile_row * TILE_DIM + y;
            for x in 0..TILE_DIM {
                let cur = density[y * TILE_DIM + x];
                if cur <= 0.002 {
                    continue;
                }
                let x_rt = (x + 4).min(TILE_DIM - 1);
                let x_lt = x.saturating_sub(4);
                // Directional sunlight from upper-right -> bright sunlit crowns & soft slate undersides.
                let grad = (cur - density[y_up * TILE_DIM + x_rt]) * 0.85
                    + (density[y_dn * TILE_DIM + x_lt] - cur) * 0.35;
                let lit = (0.85 + grad * 0.65).clamp(0.60, 1.0);
                let out_x = tile_col * TILE_DIM + x;
                let idx = (out_y * ATLAS_DIM + out_x) * 4;
                rgba[idx] = (255.0 * lit).round() as u8;
                rgba[idx + 1] = (255.0 * (lit * 0.988 + 0.012)).round() as u8;
                rgba[idx + 2] = (255.0 * (lit * 0.968 + 0.032)).round() as u8;
                rgba[idx + 3] = (cur * 255.0).round() as u8;
            }
        }
    }
    (ATLAS_DIM as u32, ATLAS_DIM as u32, rgba)
}

#[inline]
fn atlas_uv_rect(variant: u8, flip_x: bool, flip_y: bool) -> (f32, f32, f32, f32) {
    let col = f32::from(variant % 2);
    let row = f32::from((variant / 2) % 2);
    let inset = 2.0 / ATLAS_DIM as f32;
    let mut u0 = col * 0.5 + inset;
    let mut u1 = (col + 1.0) * 0.5 - inset;
    let mut v0 = row * 0.5 + inset;
    let mut v1 = (row + 1.0) * 0.5 - inset;
    if flip_x {
        std::mem::swap(&mut u0, &mut u1);
    }
    if flip_y {
        std::mem::swap(&mut v0, &mut v1);
    }
    (u0, v0, u1, v1)
}

fn push_atlas_quad(
    mesh: &mut Mesh,
    q: Rect,
    variant: u8,
    flip_x: bool,
    flip_y: bool,
    col: Color32,
) {
    let (u0, v0, u1, v1) = atlas_uv_rect(variant, flip_x, flip_y);
    let base = mesh.vertices.len() as u32;
    mesh.vertices.extend([
        Vertex {
            pos: q.left_top(),
            uv: pos2(u0, v0),
            color: col,
        },
        Vertex {
            pos: q.right_top(),
            uv: pos2(u1, v0),
            color: col,
        },
        Vertex {
            pos: q.right_bottom(),
            uv: pos2(u1, v1),
            color: col,
        },
        Vertex {
            pos: q.left_bottom(),
            uv: pos2(u0, v1),
            color: col,
        },
    ]);
    mesh.indices
        .extend([base, base + 1, base + 2, base, base + 2, base + 3]);
}

/// Paints a soft diagonal sunlight/ocean shimmer wave sweeping across the relief surface.
fn paint_sunlight_shimmer(
    painter: &Painter,
    rect: Rect,
    alpha: f32,
    is_light: bool,
    post: &PostProcess,
    time_sec: f32,
) {
    // Seamless 10-second period matching ShanHaiBi's relief shimmer rhythm.
    let cycle = (time_sec / WORLD_RELIEF_CYCLE_SEC).rem_euclid(1.0);
    let wave_center_u = 0.08 + cycle * 0.88;
    let band_half_w = 0.16_f32;
    let skew_u = 0.14_f32;
    let env = smoothstep_f32(0.08, 0.24, wave_center_u) * smoothstep_f32(0.96, 0.78, wave_center_u);
    if env <= 0.01 {
        return;
    }

    let raw_tint = if is_light {
        [1.0, 0.99, 0.95]
    } else {
        [0.92, 0.95, 0.86]
    };
    let [sr, sg, sb] = apply_rgb_post_process_f32(raw_tint, post);
    let peak_alpha = ((if is_light { 24.0 } else { 20.0 }) * env * alpha.clamp(0.0, 1.0))
        .clamp(0.0, 48.0)
        .round() as u8;
    if peak_alpha == 0 {
        return;
    }

    let col_zero = Color32::from_rgba_unmultiplied(
        (sr * 255.0).round() as u8,
        (sg * 255.0).round() as u8,
        (sb * 255.0).round() as u8,
        0,
    );
    let col_peak = Color32::from_rgba_unmultiplied(
        (sr * 255.0).round() as u8,
        (sg * 255.0).round() as u8,
        (sb * 255.0).round() as u8,
        peak_alpha,
    );

    let x_at = |u: f32| rect.left() + rect.width() * u;
    let y_at = |v: f32| rect.top() + rect.height() * v;
    let rows: &[(f32, f32, Color32)] = &[
        (0.0, skew_u, col_zero),
        (0.18, skew_u * 0.64, col_peak),
        (0.82, -skew_u * 0.64, col_peak),
        (1.0, -skew_u, col_zero),
    ];

    // 4-row × 3-column feathered diagonal shimmer strip (0 alpha on all 4 outer edges, zero hard seam).
    let mut mesh = Mesh::default();
    for &(v, row_skew, center_col) in rows {
        let y = y_at(v);
        mesh.vertices.extend([
            Vertex {
                pos: pos2(x_at(wave_center_u - band_half_w + row_skew), y),
                uv: WHITE_UV,
                color: col_zero,
            },
            Vertex {
                pos: pos2(x_at(wave_center_u + row_skew), y),
                uv: WHITE_UV,
                color: center_col,
            },
            Vertex {
                pos: pos2(x_at(wave_center_u + band_half_w + row_skew), y),
                uv: WHITE_UV,
                color: col_zero,
            },
        ]);
    }
    for row in 0..3u32 {
        let r0 = row * 3;
        let r1 = (row + 1) * 3;
        mesh.indices.extend([
            r0,
            r0 + 1,
            r1 + 1,
            r0,
            r1 + 1,
            r1,
            r0 + 1,
            r0 + 2,
            r1 + 2,
            r0 + 1,
            r1 + 2,
            r1 + 1,
        ]);
    }
    painter.add(Shape::Mesh(Arc::new(mesh)));
}

/// Paints real-time animated sunlight shimmer, directional ground cloud shadows, and dual-layer
/// billowing 3D cumulus clouds over a world relief backdrop rect.
#[allow(clippy::too_many_arguments)]
pub fn paint_world_relief_overlay(
    painter: &Painter,
    rect: Rect,
    clip_rect: Rect,
    alpha: f32,
    is_light: bool,
    transparent_black: bool,
    post: &PostProcess,
    time_sec: f32,
    textures: &dyn TextureSource,
) {
    if !rect.is_positive() || !clip_rect.is_positive() || alpha <= 0.005 {
        return;
    }
    let clipped = painter.with_clip_rect(clip_rect);

    // 1. Soft animated sunlight / ocean sheen sweep (suppressed when dark ocean is keyed out).
    if !transparent_black {
        paint_sunlight_shimmer(&clipped, rect, alpha, is_light, post, time_sec);
    }

    // 2. Volumetric drifting cumulus clouds + directional ground shadows.
    let Some((atlas_tex_id, _)) = textures.texture(WORLD_CLOUD_ATLAS_KEY) else {
        return;
    };
    let meshes = build_world_relief_cloud_meshes(
        rect,
        alpha,
        is_light,
        transparent_black,
        post,
        time_sec,
        atlas_tex_id,
    );
    for mesh in meshes {
        clipped.add(Shape::Mesh(Arc::new(mesh)));
    }
}

/// Builds the shadow and volumetric cloud meshes for [`paint_world_relief_overlay`] (also used by unit tests).
#[must_use]
pub fn build_world_relief_cloud_meshes(
    rect: Rect,
    alpha: f32,
    is_light: bool,
    transparent_black: bool,
    post: &PostProcess,
    time_sec: f32,
    atlas_tex_id: TextureId,
) -> Vec<Mesh> {
    if !rect.is_positive() {
        return Vec::new();
    }
    let mut shadow_mesh = Mesh::with_texture(atlas_tex_id);
    let mut cloud_mesh = Mesh::with_texture(atlas_tex_id);

    let blur_factor = 1.0 + (post.blur.max(0.0) * 0.035).clamp(0.0, 1.8);
    let blur_alpha_atten = 1.0 / blur_factor.sqrt();
    let [cr, cg, cb] = apply_rgb_post_process_f32(
        if is_light {
            [0.98, 0.99, 1.0]
        } else {
            [0.93, 0.955, 1.0]
        },
        post,
    );
    let [sr, sg, sb] = apply_rgb_post_process_f32(
        if is_light {
            [0.10, 0.16, 0.22]
        } else {
            [0.0, 0.012, 0.025]
        },
        &PostProcess {
            brightness: post.brightness.min(1.5),
            ..*post
        },
    );
    let shadow_alpha_scale = if transparent_black && !is_light {
        0.0
    } else if is_light {
        56.0 * alpha
    } else {
        118.0 * alpha
    };
    let cloud_alpha_scale = (if is_light { 244.0 } else { 228.0 }) * blur_alpha_atten * alpha;

    let band_min = 0.14_f32;
    let band_span = 0.72_f32;
    let sh_offset = vec2(-rect.width() * 0.006, rect.height() * 0.012);

    for (idx, c) in WORLD_CLOUD_CLUSTERS.iter().enumerate() {
        let u =
            band_min + (c.base_u - band_min + time_sec * c.speed_u_per_sec).rem_euclid(band_span);
        let v = c.base_v + (time_sec * 0.28 + c.seed).sin() * 0.0085;
        let edge_fade = smoothstep_f32(band_min, band_min + 0.09, u)
            * smoothstep_f32(band_min + band_span, band_min + band_span - 0.09, u);
        let a = (c.alpha * edge_fade).clamp(0.0, 1.0);
        if a <= 0.01 {
            continue;
        }
        let breathe = 1.0 + (time_sec * 0.42 + c.seed * 1.3).sin() * 0.035;
        let cx = rect.left() + rect.width() * u;
        let cy = rect.top() + rect.height() * v;
        // Preserve natural cumulus fluff proportions (~1.55–1.78:1) on wide 2560×1080 canvases.
        let hh = rect.height() * (c.ry * 1.48) * blur_factor * breathe;
        let hw = (rect.width() * c.rx * 0.88 * blur_factor * breathe).min(hh * 1.78);
        let cloud_rect = Rect::from_center_size(pos2(cx, cy), vec2(hw * 2.0, hh * 2.0));
        let shadow_rect = cloud_rect.translate(sh_offset);
        let flip_x = idx % 2 == 1;
        let flip_y = idx % 3 == 2;

        // Secondary overlapping billow puff drifting at slight parallax for organic cloud morphing.
        let billow_dx = (time_sec * 0.34 + c.seed).cos() * hw * 0.16;
        let billow_dy = (time_sec * 0.26 + c.seed * 2.1).sin() * hh * 0.12;
        let billow_rect = Rect::from_center_size(
            pos2(cx + billow_dx, cy + billow_dy),
            vec2(hw * 1.56, hh * 1.48),
        );
        let billow_variant = (c.variant + 1) % 4;

        if shadow_alpha_scale > 0.0 {
            let s_col = Color32::from_rgba_unmultiplied(
                (sr * 255.0).round() as u8,
                (sg * 255.0).round() as u8,
                (sb * 255.0).round() as u8,
                (shadow_alpha_scale * a).clamp(0.0, 255.0).round() as u8,
            );
            push_atlas_quad(
                &mut shadow_mesh,
                shadow_rect,
                c.variant,
                flip_x,
                flip_y,
                s_col,
            );
        }

        let c_col = Color32::from_rgba_unmultiplied(
            (cr * 255.0).round() as u8,
            (cg * 255.0).round() as u8,
            (cb * 255.0).round() as u8,
            (cloud_alpha_scale * a * 0.88).clamp(0.0, 255.0).round() as u8,
        );
        let b_col = Color32::from_rgba_unmultiplied(
            (cr * 255.0).round() as u8,
            (cg * 255.0).round() as u8,
            (cb * 255.0).round() as u8,
            (cloud_alpha_scale * a * 0.42).clamp(0.0, 255.0).round() as u8,
        );
        push_atlas_quad(
            &mut cloud_mesh,
            cloud_rect,
            c.variant,
            flip_x,
            flip_y,
            c_col,
        );
        push_atlas_quad(
            &mut cloud_mesh,
            billow_rect,
            billow_variant,
            !flip_x,
            flip_y,
            b_col,
        );
    }

    let mut out = Vec::with_capacity(2);
    if !shadow_mesh.is_empty() {
        out.push(shadow_mesh);
    }
    if !cloud_mesh.is_empty() {
        out.push(cloud_mesh);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_detection_matches_shanhaibi_dv_and_legacy_webp() {
        assert!(is_world_relief_source("resources/深色世界地图.w.dv"));
        assert!(is_world_relief_source("resources/浅色世界地图.w_1.dv"));
        assert!(is_world_relief_source(
            "/kits/map2d/relief/world-relief-dark.webp"
        ));
        assert!(is_world_relief_source(
            "/kits/map2d/relief/world-relief-light.webp"
        ));
        assert!(!is_world_relief_source("https://example.com/other.mp4"));
        assert!(!is_world_relief_light_source("resources/深色世界地图.w.dv"));
        assert!(is_world_relief_light_source(
            "resources/浅色世界地图.w_1.dv"
        ));
        assert!(is_world_relief_light_source(
            "/kits/map2d/relief/world-relief-light.webp"
        ));
    }

    #[test]
    fn cloud_atlas_has_4_sculpted_tiles_and_clean_zero_alpha_borders() {
        let (w, h, rgba) = generate_world_cloud_atlas_rgba();
        assert_eq!((w, h), (512, 512));
        assert_eq!(rgba.len(), 512 * 512 * 4);
        // Corner pixels must be fully transparent so bilinear UV filtering never bleeds.
        assert_eq!(rgba[3], 0);
        assert_eq!(rgba[(511 * 512 + 511) * 4 + 3], 0);
        // Each of the 4 tile centers must have non-zero cloud alpha.
        for (tx, ty) in [(128, 128), (384, 128), (128, 384), (384, 384)] {
            let a = rgba[(ty * 512 + tx) * 4 + 3];
            assert!(
                a > 80,
                "tile center ({tx},{ty}) alpha should be substantial, got {a}"
            );
        }
    }

    #[test]
    fn cloud_meshes_drift_over_time_and_respect_transparent_black() {
        let rect = Rect::from_min_size(pos2(0.0, 0.0), vec2(2560.0, 1080.0));
        let post = PostProcess::default();
        let m0 = build_world_relief_cloud_meshes(
            rect,
            1.0,
            false,
            false,
            &post,
            0.0,
            TextureId::default(),
        );
        let m3 = build_world_relief_cloud_meshes(
            rect,
            1.0,
            false,
            false,
            &post,
            3.0,
            TextureId::default(),
        );
        assert_eq!(m0.len(), 2, "expected shadow + cloud mesh");
        assert_eq!(m3.len(), 2);
        let x0 = m0[1].vertices[0].pos.x;
        let x3 = m3[1].vertices[0].pos.x;
        assert!(
            (x3 - x0).abs() > 20.0,
            "clouds must drift visibly between t=0s and t=3s (x0={x0}, x3={x3})"
        );

        let m_trans = build_world_relief_cloud_meshes(
            rect,
            1.0,
            false,
            true,
            &post,
            0.0,
            TextureId::default(),
        );
        assert_eq!(
            m_trans.len(),
            1,
            "dark transparent_black must suppress shadow mesh over transparent ocean"
        );
    }

    #[test]
    fn phase_advances_with_rate_freezes_when_paused_and_stops_when_non_looping() {
        let mut media = Media {
            kind: MediaKind::Video,
            src_urls: vec!["resources/深色世界地图.w.dv".to_owned()],
            autoplay: true,
            loop_playback: true,
            playback_rate: 1.0,
            ..Media::default()
        };
        let rt = MediaRuntime::default();
        let mut view = MediaViewState::default();

        let t0 = advance_world_relief_phase(&media, &rt, &mut view, 1000.0);
        let t1 = advance_world_relief_phase(&media, &rt, &mut view, 1200.0);
        assert!(
            (t1 - t0 - 0.2).abs() < 1e-3,
            "1.0x rate should advance 0.2s over 200ms"
        );

        // 2.0x rate doubles speed.
        media.playback_rate = 2.0;
        let t2 = advance_world_relief_phase(&media, &rt, &mut view, 1400.0);
        assert!(
            (t2 - t1 - 0.4).abs() < 1e-3,
            "2.0x rate should advance 0.4s over 200ms"
        );

        // Pausing via autoplay=false freezes phase cleanly.
        media.autoplay = false;
        let t3 = advance_world_relief_phase(&media, &rt, &mut view, 1600.0);
        assert!((t3 - t2).abs() < 1e-5, "paused phase must freeze");

        // Non-looping clamps at WORLD_RELIEF_CYCLE_SEC.
        media.autoplay = true;
        media.loop_playback = false;
        media.playback_rate = 4.0;
        let mut now = 1600.0;
        let mut last = t3;
        for _ in 0..30 {
            now += 200.0;
            last = advance_world_relief_phase(&media, &rt, &mut view, now);
        }
        assert!(
            (last - WORLD_RELIEF_CYCLE_SEC).abs() < 1e-3,
            "non-looping playback must clamp at {WORLD_RELIEF_CYCLE_SEC}s, got {last}"
        );
    }
}
