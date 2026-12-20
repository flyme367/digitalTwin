//! Bilinear U/V vector-field wind streamline overlay (`气象风场`) with persistent drifting trails.

use std::collections::VecDeque;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

use egui::{Color32, Painter, Rect, Stroke};
use serde_json::Value;

use crate::{
    proj::{Camera2d, GeoBounds},
    theme::parse_css_color,
};

const MAX_TRAIL_SAMPLES: usize = 12;
const MIN_PARTICLES: usize = 16;
const MAX_PARTICLES: usize = 420;

/// Bilinearly interpolated geographic U/V wind vector grid (`u` east-west m/s, `v` north-south m/s).
#[derive(Debug, Clone)]
pub struct WindUvGrid {
    /// Columns along longitude.
    pub nx: usize,
    /// Rows along latitude.
    pub ny: usize,
    /// Geographic coverage `[min_lon, max_lon]`.
    pub min_lon: f64,
    /// Geographic max longitude.
    pub max_lon: f64,
    /// Geographic min latitude.
    pub min_lat: f64,
    /// Geographic max latitude.
    pub max_lat: f64,
    /// Zonal (eastward) velocity samples in row-major `[y * nx + x]` order.
    pub u: Vec<f32>,
    /// Meridional (northward) velocity samples in row-major `[y * nx + x]` order.
    pub v: Vec<f32>,
}

impl WindUvGrid {
    /// Built-in realistic East-Asian synoptic wind field featuring the subtropical westerly jet,
    /// tropical trade winds, inland anticyclone, and East China Sea cyclonic circulation.
    #[must_use]
    pub fn east_asia_synoptic() -> Self {
        let nx = 28usize;
        let ny = 20usize;
        let min_lon = 60.0_f64;
        let max_lon = 150.0_f64;
        let min_lat = 5.0_f64;
        let max_lat = 60.0_f64;
        let mut u = Vec::with_capacity(nx * ny);
        let mut v = Vec::with_capacity(nx * ny);

        for iy in 0..ny {
            let lat = min_lat + (max_lat - min_lat) * (iy as f64 / (ny - 1) as f64);
            for ix in 0..nx {
                let lon = min_lon + (max_lon - min_lon) * (ix as f64 / (nx - 1) as f64);
                // Base planetary flow: subtropical westerlies vs tropical easterlies.
                let jet = 12.0 * (-((lat - 39.0) / 9.5).powi(2)).exp();
                let trades = -6.5 * (-((lat - 14.0) / 7.5).powi(2)).exp();
                let mut ux = jet + trades + 2.2 * (lat * 0.08 + lon * 0.05).sin();
                let mut vy = 1.6 * (lon * 0.09 - lat * 0.04).cos();

                // East China Sea low-pressure cyclone (counter-clockwise inflow).
                let cdx = lon - 126.0;
                let cdy = lat - 27.0;
                let cr2 = cdx * cdx + cdy * cdy + 14.0;
                let c_strength = 135.0 / cr2 * (-cr2 / 260.0).exp();
                ux += -cdy * c_strength;
                vy += cdx * c_strength;

                // Continental high-pressure ridge over Mongolia / Gansu (clockwise outflow).
                let adx = lon - 98.0;
                let ady = lat - 43.0;
                let ar2 = adx * adx + ady * ady + 20.0;
                let a_strength = 95.0 / ar2 * (-ar2 / 340.0).exp();
                ux += ady * a_strength;
                vy += -adx * a_strength;

                u.push(ux.clamp(-25.0, 25.0) as f32);
                v.push(vy.clamp(-25.0, 25.0) as f32);
            }
        }
        Self {
            nx,
            ny,
            min_lon,
            max_lon,
            min_lat,
            max_lat,
            u,
            v,
        }
    }

    /// Parses a custom U/V JSON grid.
    ///
    /// Supports either:
    /// 1. `{ "nx": 4, "ny": 4, "bounds": [minLon, minLat, maxLon, maxLat], "u": [...], "v": [...] }`
    /// 2. GFS-style pair `[{ "header": { "nx", "ny", "lo1", "la1", "dx", "dy" }, "data": [...] }, ...]`
    #[must_use]
    pub fn from_json(raw: &str) -> Option<Self> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return None;
        }
        let val: Value = serde_json::from_str(trimmed).ok()?;
        if let Some(obj) = val.as_object() {
            let nx = obj.get("nx").and_then(Value::as_u64)? as usize;
            let ny = obj.get("ny").and_then(Value::as_u64)? as usize;
            let expected = nx.checked_mul(ny)?;
            if nx < 2 || ny < 2 || expected > 65_536 {
                return None;
            }
            let bounds = obj.get("bounds").and_then(Value::as_array)?;
            if bounds.len() < 4 {
                return None;
            }
            let min_lon = bounds[0].as_f64().filter(|x| x.is_finite())?;
            let min_lat = bounds[1].as_f64().filter(|x| x.is_finite())?;
            let max_lon = bounds[2].as_f64().filter(|x| x.is_finite())?;
            let max_lat = bounds[3].as_f64().filter(|x| x.is_finite())?;
            if max_lon <= min_lon || max_lat <= min_lat {
                return None;
            }
            let u: Vec<f32> = obj
                .get("u")
                .and_then(Value::as_array)?
                .iter()
                .filter_map(|n| {
                    let f = n.as_f64()? as f32;
                    f.is_finite().then_some(f)
                })
                .collect();
            let v: Vec<f32> = obj
                .get("v")
                .and_then(Value::as_array)?
                .iter()
                .filter_map(|n| {
                    let f = n.as_f64()? as f32;
                    f.is_finite().then_some(f)
                })
                .collect();
            if u.len() != expected || v.len() != expected {
                return None;
            }
            return Some(Self {
                nx,
                ny,
                min_lon,
                max_lon,
                min_lat,
                max_lat,
                u,
                v,
            });
        }
        if let Some(arr) = val.as_array()
            && arr.len() >= 2
        {
            let h0 = arr[0].get("header")?.as_object()?;
            let nx = h0.get("nx")?.as_u64()? as usize;
            let ny = h0.get("ny")?.as_u64()? as usize;
            let expected = nx.checked_mul(ny)?;
            if nx < 2 || ny < 2 || expected > 65_536 {
                return None;
            }
            let lo1 = h0.get("lo1")?.as_f64().filter(|x| x.is_finite())?;
            let la1 = h0.get("la1")?.as_f64().filter(|x| x.is_finite())?;
            let dx = h0.get("dx")?.as_f64().filter(|x| x.is_finite())?.abs();
            let dy_raw = h0.get("dy")?.as_f64().filter(|x| x.is_finite())?;
            let dy = dy_raw.abs();
            let min_lon = lo1;
            let max_lon = lo1 + dx * (nx - 1) as f64;
            let la_end = la1 - dy * (ny - 1) as f64;
            let (min_lat, max_lat, north_to_south) = if let Some(la2) = h0
                .get("la2")
                .and_then(Value::as_f64)
                .filter(|x| x.is_finite())
            {
                (la1.min(la2), la1.max(la2), la1 > la2)
            } else if dy_raw < 0.0 {
                let end = la1 + dy * (ny - 1) as f64;
                (la1.min(end), la1.max(end), false)
            } else {
                // Standard GFS / leaflet-velocity layout starts at northernmost latitude `la1`
                // and scans north-to-south (`iy = 0` -> `max_lat`).
                (la_end.min(la1), la_end.max(la1), true)
            };
            let mut u: Vec<f32> = arr[0]
                .get("data")?
                .as_array()?
                .iter()
                .filter_map(|n| {
                    let f = n.as_f64()? as f32;
                    f.is_finite().then_some(f)
                })
                .collect();
            let mut v: Vec<f32> = arr[1]
                .get("data")?
                .as_array()?
                .iter()
                .filter_map(|n| {
                    let f = n.as_f64()? as f32;
                    f.is_finite().then_some(f)
                })
                .collect();
            if u.len() != expected || v.len() != expected || max_lon <= min_lon || max_lat <= min_lat {
                return None;
            }
            if north_to_south {
                flip_rows_vertical(&mut u, nx, ny);
                flip_rows_vertical(&mut v, nx, ny);
            }
            return Some(Self {
                nx,
                ny,
                min_lon,
                max_lon,
                min_lat,
                max_lat,
                u,
                v,
            });
        }
        None
    }

    /// Bilinearly interpolates wind velocity `(u, v)` at geographic coordinate `(lon, lat)`.
    #[must_use]
    pub fn sample_uv(&self, lon: f64, lat: f64) -> (f32, f32) {
        if self.nx < 2 || self.ny < 2 {
            return (0.0, 0.0);
        }
        let fx = (((lon - self.min_lon) / (self.max_lon - self.min_lon)).clamp(0.0, 1.0))
            * (self.nx - 1) as f64;
        let fy = (((lat - self.min_lat) / (self.max_lat - self.min_lat)).clamp(0.0, 1.0))
            * (self.ny - 1) as f64;
        let x0 = (fx.floor() as usize).min(self.nx - 2);
        let y0 = (fy.floor() as usize).min(self.ny - 2);
        let x1 = x0 + 1;
        let y1 = y0 + 1;
        let tx = (fx - x0 as f64) as f32;
        let ty = (fy - y0 as f64) as f32;

        let i00 = y0 * self.nx + x0;
        let i10 = y0 * self.nx + x1;
        let i01 = y1 * self.nx + x0;
        let i11 = y1 * self.nx + x1;

        let u_top = self.u[i00] + (self.u[i10] - self.u[i00]) * tx;
        let u_bot = self.u[i01] + (self.u[i11] - self.u[i01]) * tx;
        let v_top = self.v[i00] + (self.v[i10] - self.v[i00]) * tx;
        let v_bot = self.v[i01] + (self.v[i11] - self.v[i01]) * tx;

        (u_top + (u_bot - u_top) * ty, v_top + (v_bot - v_top) * ty)
    }
}

fn flip_rows_vertical(data: &mut [f32], nx: usize, ny: usize) {
    for y in 0..(ny / 2) {
        let top = y * nx;
        let bot = (ny - 1 - y) * nx;
        for x in 0..nx {
            data.swap(top + x, bot + x);
        }
    }
}

/// Persistent drifting streamline particle.
#[derive(Debug, Clone)]
pub struct WindParticle {
    /// Current longitude.
    pub lon: f64,
    /// Current latitude.
    pub lat: f64,
    /// Current age in seconds.
    pub age: f32,
    /// Lifetime before respawn in seconds.
    pub max_age: f32,
    /// Recent geographic trail vertices `[lon, lat]`.
    pub trail: VecDeque<[f64; 2]>,
}

/// Rendering parameters for the wind vector-field layer.
#[derive(Debug, Clone, Copy)]
pub struct WindFieldParams<'a> {
    /// Whether the wind layer is visible.
    pub enabled: bool,
    /// Number of persistent drifting particles (`16..=420`).
    pub particle_count: usize,
    /// Advection speed multiplier.
    pub speed: f32,
    /// Stroke width in logical pixels.
    pub line_width: f32,
    /// CSS stroke color.
    pub color_css: &'a str,
    /// Global opacity (`0.0..=1.0`).
    pub opacity: f32,
    /// Optional custom U/V JSON grid text.
    pub custom_uv_json: Option<&'a str>,
}

/// Persistent per-layer wind simulation state.
#[derive(Debug)]
pub struct WindFieldState {
    particles: Vec<WindParticle>,
    default_grid: WindUvGrid,
    custom_grid: Option<(u64, WindUvGrid)>,
    last_elapsed_sec: Option<f64>,
    rng: u64,
}

impl Default for WindFieldState {
    fn default() -> Self {
        Self {
            particles: Vec::new(),
            default_grid: WindUvGrid::east_asia_synoptic(),
            custom_grid: None,
            last_elapsed_sec: None,
            rng: 0x9e37_79b9_7f4a_7c15,
        }
    }
}

impl WindFieldState {
    fn next_rand(&mut self) -> f64 {
        let mut x = self.rng;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.rng = x;
        (x as f64) / (u64::MAX as f64)
    }

    fn respawn(&mut self, bounds: GeoBounds) -> WindParticle {
        let lon = bounds.min_lon + self.next_rand() * (bounds.max_lon - bounds.min_lon).max(0.5);
        let lat = bounds.min_lat + self.next_rand() * (bounds.max_lat - bounds.min_lat).max(0.5);
        let max_age = 2.0 + self.next_rand() as f32 * 4.5;
        let mut trail = VecDeque::with_capacity(MAX_TRAIL_SAMPLES);
        trail.push_back([lon, lat]);
        WindParticle {
            lon,
            lat,
            age: 0.0,
            max_age,
            trail,
        }
    }

    fn active_grid(&mut self, custom_json: Option<&str>) -> &WindUvGrid {
        if let Some(raw) = custom_json.map(str::trim).filter(|s| !s.is_empty()) {
            let mut h = DefaultHasher::new();
            raw.hash(&mut h);
            let hash = h.finish();
            let needs_parse = self.custom_grid.as_ref().is_none_or(|(prev, _)| *prev != hash);
            if needs_parse {
                self.custom_grid = WindUvGrid::from_json(raw).map(|g| (hash, g));
            }
            if let Some((_, ref g)) = self.custom_grid {
                return g;
            }
        } else {
            self.custom_grid = None;
        }
        &self.default_grid
    }

    /// Advances all drifting particles along the bilinear U/V vector field by `dt` seconds.
    pub fn step(
        &mut self,
        bounds: GeoBounds,
        count: usize,
        speed: f32,
        dt: f64,
        custom_uv_json: Option<&str>,
    ) {
        let target = count.clamp(MIN_PARTICLES, MAX_PARTICLES);
        while self.particles.len() < target {
            let mut p = self.respawn(bounds);
            p.age = (self.next_rand() as f32) * p.max_age * 0.8;
            self.particles.push(p);
        }
        if self.particles.len() > target {
            self.particles.truncate(target);
        }

        let step_dt = dt.clamp(0.0, 0.08);
        let spd = f64::from(speed.clamp(0.1, 5.0));
        let span_deg = (bounds.max_lon - bounds.min_lon).abs().clamp(0.5, 180.0);
        // Scale angular velocity visually proportional to viewport span so particles stay legible at any zoom.
        let deg_per_ms = (span_deg * 0.0085) * spd;

        let _ = self.active_grid(custom_uv_json);

        for idx in 0..self.particles.len() {
            let (lon, lat, expired) = {
                let p = &self.particles[idx];
                let grid = self
                    .custom_grid
                    .as_ref()
                    .map_or(&self.default_grid, |(_, g)| g);
                let (u, v) = grid.sample_uv(p.lon, p.lat);
                let next_lon = p.lon + f64::from(u) * deg_per_ms * step_dt;
                let next_lat = (p.lat + f64::from(v) * deg_per_ms * step_dt).clamp(-82.0, 82.0);
                let next_age = p.age + step_dt as f32;
                let out = next_lon < bounds.min_lon - 2.0
                    || next_lon > bounds.max_lon + 2.0
                    || next_lat < bounds.min_lat - 2.0
                    || next_lat > bounds.max_lat + 2.0
                    || next_age >= p.max_age
                    || (u.abs() + v.abs()) < 0.05;
                (next_lon, next_lat, out)
            };

            if expired {
                self.particles[idx] = self.respawn(bounds);
            } else {
                let p = &mut self.particles[idx];
                p.lon = lon;
                p.lat = lat;
                p.age += step_dt as f32;
                if p.trail.len() >= MAX_TRAIL_SAMPLES {
                    p.trail.pop_front();
                }
                p.trail.push_back([lon, lat]);
            }
        }
    }

    /// Returns read-only slice of current simulated particles (used in tests).
    #[must_use]
    pub fn particles(&self) -> &[WindParticle] {
        &self.particles
    }
}

/// Paints persistent bilinear U/V wind particle trails projected accurately onto `camera`.
pub fn paint_wind_field(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    state: &mut WindFieldState,
    params: WindFieldParams<'_>,
    elapsed_sec: f64,
) {
    if !params.enabled || !rect.is_positive() {
        state.last_elapsed_sec = None;
        return;
    }

    let dt = match state.last_elapsed_sec {
        Some(prev) if elapsed_sec >= prev => (elapsed_sec - prev).clamp(0.0, 0.08),
        _ => 1.0 / 60.0,
    };
    state.last_elapsed_sec = Some(elapsed_sec);

    let [west, north] = camera.unproject(rect, rect.left_top());
    let [east, south] = camera.unproject(rect, rect.right_bottom());
    let bounds = GeoBounds {
        min_lon: west.min(east),
        max_lon: west.max(east),
        min_lat: south.min(north),
        max_lat: south.max(north),
    };

    state.step(
        bounds,
        params.particle_count,
        params.speed,
        dt,
        params.custom_uv_json,
    );

    let col = parse_css_color(params.color_css, Color32::from_rgb(56, 189, 248));
    let base_alpha = params.opacity.clamp(0.0, 1.0);
    let width = params.line_width.clamp(0.6, 5.0);

    for p in &state.particles {
        if p.trail.len() < 2 {
            continue;
        }
        let life_frac = (p.age / p.max_age).clamp(0.0, 1.0);
        let life_fade = (life_frac * std::f32::consts::PI).sin().clamp(0.15, 1.0);
        let n = p.trail.len();
        for i in 0..(n - 1) {
            let a_ll = p.trail[i];
            let b_ll = p.trail[i + 1];
            let a = camera.project(rect, a_ll[0], a_ll[1]);
            let b = camera.project(rect, b_ll[0], b_ll[1]);
            if (b - a).length_sq() > rect.width().max(rect.height()).powi(2) * 0.25 {
                continue;
            }
            let seg_fade = ((i + 1) as f32 / n as f32) * life_fade * base_alpha;
            painter.line_segment(
                [a, b],
                Stroke::new(width * (0.55 + 0.55 * (i + 1) as f32 / n as f32), col.gamma_multiply(seg_fade)),
            );
        }
        if let Some(&head_ll) = p.trail.back() {
            let head = camera.project(rect, head_ll[0], head_ll[1]);
            painter.circle_filled(
                head,
                (width * 0.95).clamp(1.2, 3.5),
                col.gamma_multiply(life_fade * base_alpha),
            );
        }
    }
}
