//! Pure-egui meteorological visualization overlays for ShanHaiBi `GIS -> 气象`:
//! - `气象热力图` (synoptic scalar field heatmap)
//! - `波浪` (animated ocean swell / wave crests)
//! - `等值线` (Marching-Squares isobar / isotherm contour lines with labels)

use egui::{Color32, FontId, Mesh, Painter, Pos2, Rect, Shape, Stroke, pos2};

use crate::{
    basemap::paint_galley_with_halo,
    config::{WeatherHeatmapConfig, WeatherIsolineConfig, WeatherSample, WeatherWaveConfig},
    geojson::GeoCollection,
    proj::Camera2d,
    theme::parse_css_color,
};

const OCEAN_MASK_W: usize = 1440;
const OCEAN_MASK_H: usize = 720;
const OCEAN_MASK_BITS: &[u8; (OCEAN_MASK_W * OCEAN_MASK_H) / 8] =
    include_bytes!("ocean_mask_1440x720.bin");

/// Returns `true` when geographic coordinate `(lon, lat)` falls over global ocean/coastal waters
/// (using the embedded 0.25° conservative land mask plus optional high-resolution GeoJSON polygons).
#[must_use]
pub fn is_ocean_point(lon: f64, lat: f64, land_geo: Option<&GeoCollection>) -> bool {
    if !lon.is_finite() || !lat.is_finite() || lat.abs() >= 85.0 {
        return false;
    }
    let wrapped_lon = (lon + 180.0).rem_euclid(360.0);
    let px = ((wrapped_lon * 4.0).floor() as usize).min(OCEAN_MASK_W - 1);
    let py = (((90.0 - lat) * 4.0)
        .floor()
        .clamp(0.0, (OCEAN_MASK_H - 1) as f64)) as usize;
    let bit_idx = py * OCEAN_MASK_W + px;
    if (OCEAN_MASK_BITS[bit_idx >> 3] & (1u8 << (bit_idx & 7))) != 0 {
        return false;
    }
    if let Some(geo) = land_geo
        && let Some(hit) = geo.hit_test(lon, lat)
        && hit.adcode.as_deref() != Some("100000_JD")
    {
        return false;
    }
    true
}

/// Evaluates a smooth synoptic scalar field (`0.0..=1.0`, mapping to `992..=1032 hPa`) at `(lon, lat)`
/// with spatial kernel spread scaled by `spread` (`1.0` = nominal).
#[must_use]
pub fn sample_synoptic_field_scaled(lon: f64, lat: f64, elapsed_sec: f64, spread: f64) -> f32 {
    let sp = spread.clamp(0.45, 2.6);
    let phase = elapsed_sec * 0.08;
    // Continental high-pressure ridge over Mongolia / Gansu
    let h_dx = (lon - (99.0 + (phase * 0.5).sin() * 1.4)) / (18.0 * sp);
    let h_dy = (lat - 43.0) / (13.0 * sp);
    let high = (-0.5 * (h_dx * h_dx + h_dy * h_dy)).exp();

    // Western Pacific subtropical high
    let p_dx = (lon - 134.0) / (22.0 * sp);
    let p_dy = (lat - 24.0) / (14.0 * sp);
    let pac_high = 0.72 * (-0.5 * (p_dx * p_dx + p_dy * p_dy)).exp();

    // East China Sea cyclone trough (low pressure)
    let l_dx = (lon - (123.0 + (phase * 0.7).cos() * 1.2)) / (12.5 * sp);
    let l_dy = (lat - 28.5) / (10.5 * sp);
    let low = -0.85 * (-0.5 * (l_dx * l_dx + l_dy * l_dy)).exp();

    // Bay of Bengal / South China Sea monsoon low
    let s_dx = (lon - 110.0) / (15.0 * sp);
    let s_dy = (lat - 15.0) / (11.0 * sp);
    let south_low = -0.55 * (-0.5 * (s_dx * s_dx + s_dy * s_dy)).exp();

    let wave = 0.08 * ((lon * 0.09 + phase).sin() * (lat * 0.08).cos());
    let raw = 0.48 + 0.42 * high + 0.28 * pac_high + 0.36 * low + 0.22 * south_low + wave;
    raw.clamp(0.0, 1.0) as f32
}

/// Evaluates a smooth synoptic scalar field (`0.0..=1.0`, mapping to `992..=1032 hPa`) at `(lon, lat)`.
#[must_use]
pub fn sample_synoptic_field(lon: f64, lat: f64, elapsed_sec: f64) -> f32 {
    sample_synoptic_field_scaled(lon, lat, elapsed_sec, 1.0)
}

struct ScalarWeatherField {
    points: Vec<(f64, f64, f64)>,
    min_v: f64,
    max_v: f64,
    sigma: f64,
}

impl ScalarWeatherField {
    fn from_samples(samples: &[WeatherSample], spread: f64) -> Option<Self> {
        let mut points = Vec::with_capacity(samples.len());
        let mut min_v = f64::INFINITY;
        let mut max_v = f64::NEG_INFINITY;
        let mut min_lon = f64::INFINITY;
        let mut max_lon = f64::NEG_INFINITY;
        let mut min_lat = f64::INFINITY;
        let mut max_lat = f64::NEG_INFINITY;

        for s in samples {
            if !s.lon.is_finite() || !s.lat.is_finite() {
                continue;
            }
            if s.lon.abs() <= 1e-6 && s.lat.abs() <= 1e-6 {
                continue;
            }
            let val = s.value.filter(|v| v.is_finite()).or_else(|| {
                let u = s.u.filter(|x| x.is_finite())?;
                let v = s.v.filter(|y| y.is_finite())?;
                Some(u.hypot(v))
            });
            let Some(v) = val else {
                continue;
            };
            points.push((s.lon, s.lat, v));
            min_v = min_v.min(v);
            max_v = max_v.max(v);
            min_lon = min_lon.min(s.lon);
            max_lon = max_lon.max(s.lon);
            min_lat = min_lat.min(s.lat);
            max_lat = max_lat.max(s.lat);
        }
        if points.is_empty() {
            return None;
        }
        let span = (max_lon - min_lon).abs().max((max_lat - min_lat).abs());
        let base_sigma = if span > 1e-3 { span * 0.35 } else { 6.0 };
        let sigma = base_sigma.clamp(2.0, 18.0) * spread.clamp(0.45, 2.6);
        Some(Self {
            points,
            min_v,
            max_v,
            sigma,
        })
    }

    fn sample(&self, lon: f64, lat: f64, elapsed_sec: f64) -> f32 {
        let two_sig2 = 2.0 * self.sigma * self.sigma;
        let range = (self.max_v - self.min_v).abs();
        let mut sum_g = 0.0_f64;
        let mut sum_gv = 0.0_f64;
        for &(plon, plat, v) in &self.points {
            let norm = if range > 1e-6 {
                0.15 + 0.85 * ((v - self.min_v) / range)
            } else {
                (v.abs() / (v.abs() + 20.0)).clamp(0.35, 0.95)
            };
            let dx = lon - plon;
            let dy = lat - plat;
            let g = (-(dx * dx + dy * dy) / two_sig2).exp();
            sum_g += g;
            sum_gv += g * norm;
        }
        let pulse = 0.97 + 0.03 * (elapsed_sec * 0.25).sin();
        ((sum_gv / (sum_g + 0.12)) * pulse).clamp(0.0, 1.0) as f32
    }

    fn format_iso_label(&self, iso: f32) -> String {
        let range = (self.max_v - self.min_v).abs();
        if range > 1e-6 {
            let v = self.min_v + f64::from(iso) * range;
            if range >= 10.0 {
                format!("{v:.0}")
            } else {
                format!("{v:.1}")
            }
        } else {
            let v = self.max_v * f64::from(iso);
            format!("{v:.1}")
        }
    }
}

/// Evaluates the weather scalar field (`0.0..=1.0`) using geolocated `weather_samples` when present,
/// falling back to the built-in East-Asian synoptic field otherwise.
#[must_use]
pub fn sample_weather_field_with_samples(
    lon: f64,
    lat: f64,
    elapsed_sec: f64,
    spread: f64,
    weather_samples: &[WeatherSample],
) -> f32 {
    if let Some(field) = ScalarWeatherField::from_samples(weather_samples, spread) {
        field.sample(lon, lat, elapsed_sec)
    } else {
        sample_synoptic_field_scaled(lon, lat, elapsed_sec, spread)
    }
}

fn lerp_color(a: Color32, b: Color32, t: f32) -> Color32 {
    let t = t.clamp(0.0, 1.0);
    let mix = |u: u8, v: u8| -> u8 {
        ((f32::from(u) + (f32::from(v) - f32::from(u)) * t).round()).clamp(0.0, 255.0) as u8
    };
    Color32::from_rgba_unmultiplied(
        mix(a.r(), b.r()),
        mix(a.g(), b.g()),
        mix(a.b(), b.b()),
        mix(a.a(), b.a()),
    )
}

fn sample_gradient(stops: &[Color32], t: f32) -> Color32 {
    if stops.is_empty() {
        return Color32::from_rgb(56, 189, 248);
    }
    if stops.len() == 1 {
        return stops[0];
    }
    let scaled = t.clamp(0.0, 1.0) * (stops.len() - 1) as f32;
    let idx = (scaled.floor() as usize).min(stops.len() - 2);
    let frac = scaled - idx as f32;
    lerp_color(stops[idx], stops[idx + 1], frac)
}

fn parse_weather_stops(raw: &[String]) -> Vec<Color32> {
    let parsed: Vec<Color32> = raw
        .iter()
        .filter(|s| !s.trim().is_empty())
        .map(|s| parse_css_color(s, Color32::from_rgb(56, 189, 248)))
        .collect();
    if parsed.len() >= 2 {
        parsed
    } else {
        vec![
            Color32::from_rgb(30, 64, 175),
            Color32::from_rgb(6, 182, 212),
            Color32::from_rgb(34, 197, 94),
            Color32::from_rgb(250, 204, 21),
            Color32::from_rgb(239, 68, 68),
        ]
    }
}

/// Renders ShanHaiBi `GIS -> 气象 -> 气象热力图` scalar field heatmap as a single
/// seamless vertex-colored mesh (zero grid seam artifacts, responsive to `radius_px` & `blur`).
pub fn paint_weather_heatmap(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    cfg: &WeatherHeatmapConfig,
    elapsed_sec: f64,
) {
    paint_weather_heatmap_with_samples(painter, rect, camera, cfg, &[], elapsed_sec);
}

/// Renders ShanHaiBi `GIS -> 气象 -> 气象热力图` using data-bound `weather_samples` when provided.
pub fn paint_weather_heatmap_with_samples(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    cfg: &WeatherHeatmapConfig,
    weather_samples: &[WeatherSample],
    elapsed_sec: f64,
) {
    if !cfg.enabled
        || rect.width() < 24.0
        || rect.height() < 24.0
        || camera.zoom < cfg.min_zoom
        || camera.zoom > cfg.max_zoom
    {
        return;
    }
    let opacity = cfg.opacity.clamp(0.05, 1.0);
    let spread = f64::from((cfg.radius_px.clamp(12.0, 120.0) / 34.0).clamp(0.45, 2.6));
    let blur = cfg.blur.clamp(0.2, 1.5);
    let contrast_pow = (1.65 - blur * 0.7).clamp(0.55, 1.55);
    let stops = parse_weather_stops(&cfg.gradient);
    let custom_field = ScalarWeatherField::from_samples(weather_samples, spread);
    let cols = ((rect.width() / 24.0).round() as usize).clamp(16, 48);
    let rows = ((rect.height() / 24.0).round() as usize).clamp(12, 34);
    let cell_w = rect.width() / cols as f32;
    let cell_h = rect.height() / rows as f32;

    let stride = cols + 1;
    let mut mesh = Mesh::default();
    mesh.vertices.reserve(stride * (rows + 1));
    mesh.indices.reserve(cols * rows * 6);
    for r in 0..=rows {
        let py = rect.top() + r as f32 * cell_h;
        for c in 0..=cols {
            let px = rect.left() + c as f32 * cell_w;
            let [lon, lat] = camera.unproject(rect, pos2(px, py));
            let base_val = custom_field.as_ref().map_or_else(
                || sample_synoptic_field_scaled(lon, lat, elapsed_sec, spread),
                |f| f.sample(lon, lat, elapsed_sec),
            );
            let val = base_val.powf(contrast_pow).clamp(0.0, 1.0);
            let base = sample_gradient(&stops, val);
            let alpha_floor = 0.16 + 0.16 * (blur / 1.5);
            let alpha = ((opacity * (alpha_floor + (0.86 - alpha_floor) * val)) * 255.0)
                .round()
                .clamp(8.0, 224.0) as u8;
            mesh.colored_vertex(
                pos2(px, py),
                Color32::from_rgba_unmultiplied(base.r(), base.g(), base.b(), alpha),
            );
        }
    }
    for r in 0..rows {
        for c in 0..cols {
            let i00 = (r * stride + c) as u32;
            let i10 = i00 + 1;
            let i01 = ((r + 1) * stride + c) as u32;
            let i11 = i01 + 1;
            mesh.indices
                .extend_from_slice(&[i00, i10, i11, i00, i11, i01]);
        }
    }
    painter.with_clip_rect(rect).add(Shape::mesh(mesh));
}

/// Renders ShanHaiBi `GIS -> 气象 -> 波浪` animated ocean swell / wave crests strictly over
/// ocean & coastal waters (masked against the global land bitmask + active coastal GeoJSON).
pub fn paint_weather_wave(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    cfg: &WeatherWaveConfig,
    land_geo: Option<&GeoCollection>,
    is_dark_theme: bool,
    elapsed_sec: f64,
) {
    paint_weather_wave_with_samples(
        painter,
        rect,
        camera,
        cfg,
        land_geo,
        &[],
        is_dark_theme,
        elapsed_sec,
    );
}

/// Renders ShanHaiBi `GIS -> 气象 -> 波浪` modulating wave intensity with `weather_samples` when provided.
#[allow(clippy::too_many_arguments)]
pub fn paint_weather_wave_with_samples(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    cfg: &WeatherWaveConfig,
    land_geo: Option<&GeoCollection>,
    weather_samples: &[WeatherSample],
    is_dark_theme: bool,
    elapsed_sec: f64,
) {
    if !cfg.enabled
        || rect.width() < 24.0
        || rect.height() < 24.0
        || camera.zoom < cfg.min_zoom
        || camera.zoom > cfg.max_zoom
    {
        return;
    }
    let custom_field = ScalarWeatherField::from_samples(weather_samples, 1.0);
    let is_default_wave =
        cfg.color.trim().is_empty() || cfg.color.trim().eq_ignore_ascii_case("#38bdf8");
    let base_col = if is_default_wave && !is_dark_theme {
        Color32::from_rgb(2, 132, 199)
    } else {
        parse_css_color(&cfg.color, Color32::from_rgb(56, 189, 248))
    };
    let opacity = cfg.opacity.clamp(0.08, 1.0);
    let width = cfg.line_width.clamp(0.6, 5.0);
    let speed = cfg.speed.clamp(0.1, 5.0) as f64;
    let density = cfg.density.clamp(24, 240);
    // Oversample grid slightly so ocean basins stay rich even when continents fill half the frame.
    let cols = ((density as f32).sqrt() * 1.85).round().clamp(8.0, 28.0) as usize;
    let rows = (((density as f32) * 1.45) / cols.max(1) as f32)
        .round()
        .clamp(6.0, 20.0) as usize;
    let cell_w = rect.width() / cols as f32;
    let cell_h = rect.height() / rows as f32;
    let sub = painter.with_clip_rect(rect);

    for r in 0..rows {
        for c in 0..cols {
            let phase = (elapsed_sec * speed * 0.95 + (c as f64 * 0.43 + r as f64 * 0.67)) % 1.0;
            let drift_x = ((phase - 0.5) * cell_w as f64 * 0.55) as f32;
            let drift_y = ((phase - 0.5) * cell_h as f64 * 0.25) as f32;
            let center = pos2(
                rect.left() + (c as f32 + 0.5) * cell_w + drift_x,
                rect.top() + (r as f32 + 0.5) * cell_h + drift_y,
            );
            let span = (cell_w * 0.58).clamp(12.0, 32.0);
            let [lon, lat] = camera.unproject(rect, center);
            let [lon_l, lat_l] = camera.unproject(rect, pos2(center.x - span * 0.55, center.y));
            let [lon_r, lat_r] = camera.unproject(rect, pos2(center.x + span * 0.55, center.y));
            let [lon_t, lat_t] = camera.unproject(rect, pos2(center.x, center.y - 6.0));
            let [lon_b, lat_b] = camera.unproject(rect, pos2(center.x, center.y + 6.0));
            if !is_ocean_point(lon, lat, land_geo)
                || !is_ocean_point(lon_l, lat_l, land_geo)
                || !is_ocean_point(lon_r, lat_r, land_geo)
                || !is_ocean_point(lon_t, lat_t, land_geo)
                || !is_ocean_point(lon_b, lat_b, land_geo)
            {
                continue;
            }
            let intensity = custom_field.as_ref().map_or_else(
                || sample_synoptic_field(lon, lat, elapsed_sec),
                |f| f.sample(lon, lat, elapsed_sec),
            );
            let fade = (phase as f32 * std::f32::consts::PI).sin().clamp(0.0, 1.0);
            let alpha = (fade * opacity * (0.48 + 0.52 * intensity) * 255.0)
                .round()
                .clamp(14.0, 238.0) as u8;
            let col =
                Color32::from_rgba_unmultiplied(base_col.r(), base_col.g(), base_col.b(), alpha);
            let foam = if is_dark_theme {
                Color32::from_rgba_unmultiplied(
                    base_col.r().saturating_add(75),
                    base_col.g().saturating_add(75),
                    base_col.b().saturating_add(75),
                    alpha / 2,
                )
            } else {
                Color32::from_rgba_unmultiplied(255, 255, 255, ((alpha as u16) * 2 / 3) as u8)
            };
            let amp = (2.4 + intensity * 4.2).clamp(2.0, 7.5);
            let mut pts = Vec::with_capacity(9);
            let mut crest_pts = Vec::with_capacity(9);
            for i in 0..=8 {
                let u = i as f32 / 8.0;
                let x = center.x + (u - 0.5) * span;
                let dy =
                    ((u * std::f32::consts::TAU * 1.2 + phase as f32 * 4.0).sin()) * amp * 0.45;
                pts.push(pos2(x, center.y + dy));
                crest_pts.push(pos2(x, center.y + dy - width * 1.6));
            }
            sub.add(Shape::line(pts, Stroke::new(width, col)));
            sub.add(Shape::line(
                crest_pts,
                Stroke::new((width * 0.6).max(0.6), foam),
            ));
        }
    }
}

/// Renders ShanHaiBi `GIS -> 气象 -> 等值线` using Marching Squares over the synoptic field.
pub fn paint_weather_isoline(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    cfg: &WeatherIsolineConfig,
    is_dark_theme: bool,
    elapsed_sec: f64,
) {
    paint_weather_isoline_with_samples(painter, rect, camera, cfg, &[], is_dark_theme, elapsed_sec);
}

/// Renders ShanHaiBi `GIS -> 气象 -> 等值线` using Marching Squares over `weather_samples` when present.
pub fn paint_weather_isoline_with_samples(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    cfg: &WeatherIsolineConfig,
    weather_samples: &[WeatherSample],
    is_dark_theme: bool,
    elapsed_sec: f64,
) {
    if !cfg.enabled
        || rect.width() < 24.0
        || rect.height() < 24.0
        || camera.zoom < cfg.min_zoom
        || camera.zoom > cfg.max_zoom
    {
        return;
    }
    let custom_field = ScalarWeatherField::from_samples(weather_samples, 1.0);
    let interval_hpa = cfg.interval.clamp(1.0, 20.0);
    let levels_from_interval = (40.0 / interval_hpa).round() as usize;
    let levels = if (cfg.interval - 4.0).abs() > 0.05 {
        levels_from_interval.clamp(3, 20)
    } else {
        cfg.levels.clamp(3, 20)
    };
    let is_default_iso =
        cfg.color.trim().is_empty() || cfg.color.trim().eq_ignore_ascii_case("#7dd3fc");
    let line_col = if is_default_iso && !is_dark_theme {
        Color32::from_rgb(3, 105, 161)
    } else {
        parse_css_color(&cfg.color, Color32::from_rgb(125, 211, 252))
    };
    let opacity = cfg.opacity.clamp(0.1, 1.0);
    let stroke = Stroke::new(
        cfg.line_width.clamp(0.6, 5.0),
        Color32::from_rgba_unmultiplied(
            line_col.r(),
            line_col.g(),
            line_col.b(),
            (opacity * 235.0).round().clamp(24.0, 255.0) as u8,
        ),
    );
    let cols = ((rect.width() / 24.0).round() as usize).clamp(18, 44);
    let rows = ((rect.height() / 24.0).round() as usize).clamp(12, 32);
    let cell_w = rect.width() / cols as f32;
    let cell_h = rect.height() / rows as f32;

    let stride = cols + 1;
    let mut grid = vec![0.0_f32; stride * (rows + 1)];
    for r in 0..=rows {
        let py = rect.top() + r as f32 * cell_h;
        for c in 0..=cols {
            let px = rect.left() + c as f32 * cell_w;
            let [lon, lat] = camera.unproject(rect, pos2(px, py));
            grid[r * stride + c] = custom_field.as_ref().map_or_else(
                || sample_synoptic_field(lon, lat, elapsed_sec),
                |f| f.sample(lon, lat, elapsed_sec),
            );
        }
    }

    let sub = painter.with_clip_rect(rect);

    if cfg.fill_bands {
        let stops = parse_weather_stops(&[]);
        let band_alpha = (opacity * 64.0).round().clamp(10.0, 128.0) as u8;
        let mut mesh = Mesh::default();
        mesh.vertices.reserve(stride * (rows + 1));
        mesh.indices.reserve(cols * rows * 6);
        for r in 0..=rows {
            let py = rect.top() + r as f32 * cell_h;
            for c in 0..=cols {
                let px = rect.left() + c as f32 * cell_w;
                let v = grid[r * stride + c];
                let q = (v * levels as f32).floor() / levels as f32;
                let col = sample_gradient(&stops, q);
                mesh.colored_vertex(
                    pos2(px, py),
                    Color32::from_rgba_unmultiplied(col.r(), col.g(), col.b(), band_alpha),
                );
            }
        }
        for r in 0..rows {
            for c in 0..cols {
                let i00 = (r * stride + c) as u32;
                let i10 = i00 + 1;
                let i01 = ((r + 1) * stride + c) as u32;
                let i11 = i01 + 1;
                mesh.indices
                    .extend_from_slice(&[i00, i10, i11, i00, i11, i01]);
            }
        }
        sub.add(Shape::mesh(mesh));
    }

    let interp = |p0: Pos2, p1: Pos2, v0: f32, v1: f32, iso: f32| -> Pos2 {
        let denom = v1 - v0;
        let t = if denom.abs() < 1e-6 {
            0.5
        } else {
            ((iso - v0) / denom).clamp(0.0, 1.0)
        };
        pos2(p0.x + (p1.x - p0.x) * t, p0.y + (p1.y - p0.y) * t)
    };

    let font = FontId::proportional(cfg.label_font_size.clamp(8.0, 16.0));
    let label_col = if is_dark_theme {
        Color32::from_rgba_unmultiplied(
            line_col.r().saturating_add(40),
            line_col.g().saturating_add(40),
            line_col.b().saturating_add(40),
            (opacity * 255.0).round().clamp(40.0, 255.0) as u8,
        )
    } else {
        Color32::from_rgba_unmultiplied(
            line_col.r().saturating_sub(15),
            line_col.g().saturating_sub(15),
            line_col.b().saturating_sub(15),
            (opacity * 255.0).round().clamp(60.0, 255.0) as u8,
        )
    };
    let label_halo = if is_dark_theme {
        Color32::from_rgba_unmultiplied(5, 14, 28, 210)
    } else {
        Color32::from_rgba_unmultiplied(255, 255, 255, 232)
    };

    for lvl in 1..levels {
        let iso = lvl as f32 / levels as f32;
        let mut label_placed = false;
        for r in 0..rows {
            let y0 = rect.top() + r as f32 * cell_h;
            let y1 = y0 + cell_h;
            for c in 0..cols {
                let x0 = rect.left() + c as f32 * cell_w;
                let x1 = x0 + cell_w;
                let v00 = grid[r * (cols + 1) + c];
                let v10 = grid[r * (cols + 1) + c + 1];
                let v11 = grid[(r + 1) * (cols + 1) + c + 1];
                let v01 = grid[(r + 1) * (cols + 1) + c];

                let mut mask = 0u8;
                if v00 >= iso {
                    mask |= 1;
                }
                if v10 >= iso {
                    mask |= 2;
                }
                if v11 >= iso {
                    mask |= 4;
                }
                if v01 >= iso {
                    mask |= 8;
                }
                if mask == 0 || mask == 15 {
                    continue;
                }

                let p00 = pos2(x0, y0);
                let p10 = pos2(x1, y0);
                let p11 = pos2(x1, y1);
                let p01 = pos2(x0, y1);

                let e_top = || interp(p00, p10, v00, v10, iso);
                let e_right = || interp(p10, p11, v10, v11, iso);
                let e_bottom = || interp(p01, p11, v01, v11, iso);
                let e_left = || interp(p00, p01, v00, v01, iso);

                let segs: &[(u8, u8)] = match mask {
                    1 | 14 => &[(3, 0)],
                    2 | 13 => &[(0, 1)],
                    3 | 12 => &[(3, 1)],
                    4 | 11 => &[(1, 2)],
                    5 => &[(3, 0), (1, 2)],
                    6 | 9 => &[(0, 2)],
                    7 | 8 => &[(3, 2)],
                    10 => &[(0, 1), (3, 2)],
                    _ => &[],
                };
                let edge_pt = |e: u8| match e {
                    0 => e_top(),
                    1 => e_right(),
                    2 => e_bottom(),
                    _ => e_left(),
                };
                for &(ea, eb) in segs {
                    let a = edge_pt(ea);
                    let b = edge_pt(eb);
                    sub.line_segment([a, b], stroke);
                    if cfg.show_labels
                        && !label_placed
                        && c > cols / 5
                        && c < (cols * 4) / 5
                        && r > rows / 5
                        && r < (rows * 4) / 5
                    {
                        let label_text = custom_field.as_ref().map_or_else(
                            || format!("{:.0} hPa", 992.0 + iso * 40.0),
                            |f| f.format_iso_label(iso),
                        );
                        let mid = pos2((a.x + b.x) * 0.5, (a.y + b.y) * 0.5);
                        let galley = sub.layout_no_wrap(label_text, font.clone(), label_col);
                        paint_galley_with_halo(&sub, mid, galley, label_halo, 1.0);
                        label_placed = true;
                    }
                }
            }
        }
    }
}
