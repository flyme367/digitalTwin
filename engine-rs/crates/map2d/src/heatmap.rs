//! Offscreen float Gaussian KDE heatmap overlay rendered as a cached `egui` texture.

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

use egui::{Color32, ColorImage, Painter, Rect, TextureHandle, TextureOptions, pos2};

use crate::{config::HeatPoint, proj::Camera2d, theme::parse_css_color};

/// Maximum dimension of the low-resolution offscreen KDE buffer (keeps WASM frame cost < 1 ms).
const MAX_KDE_DIM: usize = 128;
/// Minimum KDE grid dimension.
const MIN_KDE_DIM: usize = 16;
/// Precomputed gradient LUT length.
const LUT_SIZE: usize = 256;

/// Default ShanHaiBi thermal color ramp (transparent blue -> cyan -> green -> yellow -> red).
const DEFAULT_GRADIENT: [&str; 5] = ["#2563eb", "#06b6d4", "#22c55e", "#facc15", "#ef4444"];

/// Rendering parameters for the Gaussian KDE heatmap layer.
#[derive(Debug, Clone, Copy)]
pub struct HeatmapParams<'a> {
    /// Weighted geographic sample points.
    pub points: &'a [HeatPoint],
    /// Influence radius in screen logical pixels.
    pub radius_px: f32,
    /// Kernel softness factor (`0.1..=1.5`, higher = softer wider Gaussian spread).
    pub blur: f32,
    /// Layer opacity (`0.0..=1.0`).
    pub opacity: f32,
    /// Minimum opacity floor (`0.0..=1.0`) for low-intensity heat regions (`最小透明度`).
    pub min_opacity: f32,
    /// CSS color stops from low density to high density (empty uses built-in ramp).
    pub gradient: &'a [String],
}

/// Per-layer cached heatmap texture handle to avoid recomputing KDE every frame.
#[derive(Default)]
pub struct HeatmapCache {
    signature: u64,
    texture: Option<TextureHandle>,
}

impl std::fmt::Debug for HeatmapCache {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HeatmapCache")
            .field("signature", &self.signature)
            .field("has_texture", &self.texture.is_some())
            .finish()
    }
}

/// Builds a 256-entry RGBA color lookup table from CSS color stops.
#[must_use]
pub fn build_gradient_lut(gradient: &[String]) -> [[u8; 4]; LUT_SIZE] {
    let stops: Vec<Color32> = if gradient.len() >= 2 {
        gradient
            .iter()
            .map(|css| parse_css_color(css, Color32::from_rgb(239, 68, 68)))
            .collect()
    } else {
        DEFAULT_GRADIENT
            .iter()
            .map(|css| parse_css_color(css, Color32::from_rgb(239, 68, 68)))
            .collect()
    };

    let mut lut = [[0u8; 4]; LUT_SIZE];
    let last_idx = (stops.len() - 1) as f32;
    for (i, slot) in lut.iter_mut().enumerate() {
        let t = i as f32 / (LUT_SIZE - 1) as f32;
        let scaled = t * last_idx;
        let idx0 = scaled.floor() as usize;
        let idx1 = (idx0 + 1).min(stops.len() - 1);
        let frac = scaled - idx0 as f32;
        let a = stops[idx0];
        let b = stops[idx1];
        let r = lerp_u8(a.r(), b.r(), frac);
        let g = lerp_u8(a.g(), b.g(), frac);
        let bl = lerp_u8(a.b(), b.b(), frac);
        let alpha_curve = if t < 0.04 {
            0.0
        } else {
            ((t - 0.04) / 0.96).powf(0.72).clamp(0.0, 1.0)
        };
        *slot = [r, g, bl, (alpha_curve * 255.0).round() as u8];
    }
    lut
}

fn lerp_u8(a: u8, b: u8, t: f32) -> u8 {
    (f32::from(a) + (f32::from(b) - f32::from(a)) * t)
        .round()
        .clamp(0.0, 255.0) as u8
}

/// Evaluates a normalized Gaussian KDE scalar field over a `(gw, gh)` offscreen grid.
///
/// Returns `(gw, gh, values)` where every cell is normalized to `0.0..=1.0`.
#[must_use]
pub fn compute_kde_grid(
    rect: Rect,
    camera: Camera2d,
    points: &[HeatPoint],
    radius_px: f32,
    blur: f32,
) -> (usize, usize, Vec<f32>) {
    let w = rect.width().max(1.0);
    let h = rect.height().max(1.0);
    let (gw, gh) = if w >= h {
        let gh = ((MAX_KDE_DIM as f32) * (h / w)).round() as usize;
        (MAX_KDE_DIM, gh.clamp(MIN_KDE_DIM, MAX_KDE_DIM))
    } else {
        let gw = ((MAX_KDE_DIM as f32) * (w / h)).round() as usize;
        (gw.clamp(MIN_KDE_DIM, MAX_KDE_DIM), MAX_KDE_DIM)
    };
    let mut field = vec![0.0_f32; gw * gh];
    if points.is_empty() {
        return (gw, gh, field);
    }

    let r_px = radius_px.clamp(8.0, 160.0);
    let blur_factor = blur.clamp(0.15, 1.5);
    let sx = gw as f32 / w;
    let sy = gh as f32 / h;
    // Standard deviation scales smoothly with `blur` while staying bounded inside `r_px`.
    let sigma_x = (r_px * sx * (0.28 + 0.34 * blur_factor)).max(0.75);
    let sigma_y = (r_px * sy * (0.28 + 0.34 * blur_factor)).max(0.75);
    let inv_2sx2 = 0.5 / (sigma_x * sigma_x);
    let inv_2sy2 = 0.5 / (sigma_y * sigma_y);
    let cutoff_x = (sigma_x * 2.85).ceil() as isize;
    let cutoff_y = (sigma_y * 2.85).ceil() as isize;

    let max_weight = points
        .iter()
        .map(|p| p.value.max(0.0))
        .fold(1.0_f64, f64::max) as f32;

    for pt in points {
        let sp = camera.project(rect, pt.lon, pt.lat);
        if !rect.expand(r_px * 1.6).contains(sp) {
            continue;
        }
        let weight = (pt.value.max(0.0) as f32 / max_weight).clamp(0.0, 2.0);
        if weight <= 1e-4 {
            continue;
        }
        let cx = (sp.x - rect.left()) * sx;
        let cy = (sp.y - rect.top()) * sy;
        let min_x = ((cx.floor() as isize) - cutoff_x).max(0) as usize;
        let max_x = ((cx.ceil() as isize) + cutoff_x)
            .min((gw - 1) as isize)
            .max(0) as usize;
        let min_y = ((cy.floor() as isize) - cutoff_y).max(0) as usize;
        let max_y = ((cy.ceil() as isize) + cutoff_y)
            .min((gh - 1) as isize)
            .max(0) as usize;

        for gy in min_y..=max_y {
            let dy = (gy as f32 + 0.5) - cy;
            let ey = dy * dy * inv_2sy2;
            let row = gy * gw;
            for gx in min_x..=max_x {
                let dx = (gx as f32 + 0.5) - cx;
                let exponent = -(dx * dx * inv_2sx2 + ey);
                if exponent > -8.5 {
                    field[row + gx] += weight * exponent.exp();
                }
            }
        }
    }

    let peak = field.iter().copied().fold(0.0_f32, f32::max);
    if peak > 1e-5 {
        let inv_peak = 1.0 / peak;
        for v in &mut field {
            *v = (*v * inv_peak).clamp(0.0, 1.0);
        }
    }
    (gw, gh, field)
}

fn compute_signature(rect: Rect, camera: Camera2d, params: HeatmapParams<'_>) -> u64 {
    let mut h = DefaultHasher::new();
    (rect.width().round() as i32).hash(&mut h);
    (rect.height().round() as i32).hash(&mut h);
    (camera.lon * 1000.0).round().to_bits().hash(&mut h);
    (camera.lat * 1000.0).round().to_bits().hash(&mut h);
    (camera.zoom * 200.0).round().to_bits().hash(&mut h);
    core::mem::discriminant(&camera.projection).hash(&mut h);
    (params.radius_px * 10.0).round().to_bits().hash(&mut h);
    (params.blur * 100.0).round().to_bits().hash(&mut h);
    (params.opacity * 100.0).round().to_bits().hash(&mut h);
    (params.min_opacity * 100.0).round().to_bits().hash(&mut h);
    params.gradient.hash(&mut h);
    params.points.len().hash(&mut h);
    for pt in params.points {
        (pt.lon * 10000.0).round().to_bits().hash(&mut h);
        (pt.lat * 10000.0).round().to_bits().hash(&mut h);
        (pt.value * 100.0).round().to_bits().hash(&mut h);
    }
    h.finish()
}

/// Paints a smooth cached Gaussian KDE heatmap over `rect`.
pub fn paint_heatmap(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    layer_id: &str,
    cache: &mut HeatmapCache,
    params: HeatmapParams<'_>,
) {
    if params.points.is_empty() || params.opacity <= 0.01 || !rect.is_positive() {
        return;
    }

    let sig = compute_signature(rect, camera, params);
    if cache.texture.is_none() || cache.signature != sig {
        let (gw, gh, field) =
            compute_kde_grid(rect, camera, params.points, params.radius_px, params.blur);
        let lut = build_gradient_lut(params.gradient);
        let opacity = params.opacity.clamp(0.0, 1.0);
        let min_opacity = params.min_opacity.clamp(0.0, opacity);
        let mut pixels = Vec::with_capacity(gw * gh * 4);
        for v in field {
            let idx = ((v * (LUT_SIZE - 1) as f32).round() as usize).min(LUT_SIZE - 1);
            let [r, g, b, base_a] = lut[idx];
            let alpha_norm = if v > 0.015 {
                let raw = (f32::from(base_a) / 255.0) * opacity;
                raw.max(min_opacity * (v / 0.12).clamp(0.0, 1.0))
            } else {
                0.0
            };
            let a = (alpha_norm * 255.0).round().clamp(0.0, 255.0) as u8;
            pixels.push(r);
            pixels.push(g);
            pixels.push(b);
            pixels.push(a);
        }
        let image = ColorImage::from_rgba_unmultiplied([gw, gh], &pixels);
        if let Some(handle) = &mut cache.texture {
            handle.set(image, TextureOptions::LINEAR);
        } else {
            let name = format!("map2d-heat-{layer_id}");
            cache.texture = Some(
                painter
                    .ctx()
                    .load_texture(name, image, TextureOptions::LINEAR),
            );
        }
        cache.signature = sig;
    }

    if let Some(handle) = &cache.texture {
        painter.image(
            handle.id(),
            rect,
            Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0)),
            Color32::WHITE,
        );
    }
}
