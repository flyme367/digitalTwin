//! L0 map projections (`WebMercator` / `PlateCarree`), tile pyramid math, camera tweening,
//! fit-bounds padding, and spherical geodesic distance/area calculations.

use std::f64::consts::PI;

use egui::{Pos2, Rect, pos2};

use crate::config::ProjectionMode;

/// Tile edge size in CSS/logical world pixels.
pub const TILE_SIZE_PX: f64 = 256.0;
/// Maximum Web Mercator latitude before spherical projection diverges.
pub const MAX_MERCATOR_LAT: f64 = 85.051_128_78;
/// Mean WGS-84 authalic Earth radius in meters.
pub const EARTH_RADIUS_M: f64 = 6_371_008.8;
/// Default ShanHaiBi smooth drill-down animation duration (ms).
pub const DEFAULT_TWEEN_DURATION_MS: f64 = 500.0;
/// Default ShanHaiBi fit-bounds viewport padding (px).
pub const DEFAULT_FIT_PADDING_PX: f32 = 150.0;
/// Hard cap on tiles returned by [`Camera2d::visible_tiles_hidpi`] to bound memory/GPU uploads
/// while leaving LRU headroom inside `MAX_TILES_PER_MAP` (`256`).
/// `224` fits Retina `1920×1080` at `zoom = 3.8` (`z = 5`, `18×11 = 198` tiles) without dropping to `z = 4`.
pub const MAX_VISIBLE_TILES: usize = 224;

/// Snaps a logical coordinate to the nearest physical pixel boundary for `pixels_per_point`.
#[inline]
#[must_use]
pub fn snap_to_physical_px(value: f32, pixels_per_point: f32) -> f32 {
    let ppp = if pixels_per_point.is_finite() && pixels_per_point > 0.0 {
        pixels_per_point
    } else {
        1.0
    };
    (value * ppp).round() / ppp
}

/// Geographic bounding box `[min_lon, min_lat, max_lon, max_lat]`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GeoBounds {
    /// Westernmost longitude in degrees.
    pub min_lon: f64,
    /// Southernmost latitude in degrees.
    pub min_lat: f64,
    /// Easternmost longitude in degrees.
    pub max_lon: f64,
    /// Northernmost latitude in degrees.
    pub max_lat: f64,
}

impl GeoBounds {
    /// China national default extent.
    pub const CHINA: Self = Self {
        min_lon: 73.5,
        min_lat: 18.0,
        max_lon: 135.1,
        max_lat: 53.6,
    };

    /// World extent clipped to inhabited continents (excluding Antarctica so Mercator centers evenly).
    pub const WORLD: Self = Self {
        min_lon: -178.0,
        min_lat: -56.0,
        max_lon: 179.0,
        max_lat: 74.0,
    };

    /// Full 50-state USA extent including Alaska & Hawaii (matching ShanHaiBi `美国地图`).
    pub const USA: Self = Self {
        min_lon: -172.0,
        min_lat: 18.5,
        max_lon: -66.9,
        max_lat: 71.5,
    };

    /// Computes geographic center `[lon, lat]`.
    #[must_use]
    pub fn center(self) -> [f64; 2] {
        [
            (self.min_lon + self.max_lon) * 0.5,
            (self.min_lat + self.max_lat) * 0.5,
        ]
    }

    /// Expands this bounding box to include `[lon, lat]`.
    pub fn extend(&mut self, lon: f64, lat: f64) {
        if lon.is_finite() && lat.is_finite() {
            self.min_lon = self.min_lon.min(lon);
            self.max_lon = self.max_lon.max(lon);
            self.min_lat = self.min_lat.min(lat);
            self.max_lat = self.max_lat.max(lat);
        }
    }

    /// Returns whether the bounds represent a non-degenerate finite extent.
    #[must_use]
    pub fn is_valid(self) -> bool {
        self.min_lon.is_finite()
            && self.max_lon.is_finite()
            && self.min_lat.is_finite()
            && self.max_lat.is_finite()
            && self.max_lon >= self.min_lon
            && self.max_lat >= self.min_lat
    }
}

/// Vertical scale multiplier keeping `PlateCarree` at true 2:1 equirectangular proportions
/// (`360°` longitude across `world_px`, `180°` latitude across `0.5 * world_px`).
#[inline]
#[must_use]
pub const fn y_scale_for(mode: ProjectionMode) -> f64 {
    match mode {
        ProjectionMode::WebMercator => 1.0,
        ProjectionMode::PlateCarree => 0.5,
    }
}

/// Exact horizontal world span fraction calibrated against `kits/map2d/relief/world-relief-{dark,light}.webp`
/// (`2560×1080` backdrop containing a centered `1440×720` equirectangular 2:1 world map: `1440/2560 = 9/16 = 0.5625`).
pub const WORLD_RELIEF_SPAN_X: f64 = 9.0 / 16.0;
/// Exact latitude center of the centered `1440×720` world region in `world-relief-{dark,light}.webp`.
pub const WORLD_RELIEF_CENTER_LAT: f64 = 0.0;

/// Normalizes `(lon, lat)` to world space `[0..1, 0..1]` for the chosen projection.
#[must_use]
pub fn project_norm(lon: f64, lat: f64, mode: ProjectionMode) -> [f64; 2] {
    let x = ((lon + 180.0) / 360.0).clamp(0.0, 1.0);
    let y = match mode {
        ProjectionMode::WebMercator => {
            let clamped = lat.clamp(-MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
            let rad = clamped.to_radians();
            (1.0 - (rad.tan() + 1.0 / rad.cos()).ln() / PI) * 0.5
        }
        ProjectionMode::PlateCarree => (90.0 - lat.clamp(-90.0, 90.0)) / 180.0,
    };
    [x, y.clamp(0.0, 1.0)]
}

/// Inverse-projects normalized world coordinates `[0..1, 0..1]` back to `[lon, lat]`.
#[must_use]
pub fn unproject_norm(nx: f64, ny: f64, mode: ProjectionMode) -> [f64; 2] {
    let lon = nx.clamp(0.0, 1.0) * 360.0 - 180.0;
    let lat = match mode {
        ProjectionMode::WebMercator => {
            let n = PI * (1.0 - 2.0 * ny.clamp(0.0, 1.0));
            n.sinh().atan().to_degrees().clamp(-MAX_MERCATOR_LAT, MAX_MERCATOR_LAT)
        }
        ProjectionMode::PlateCarree => (90.0 - ny.clamp(0.0, 1.0) * 180.0).clamp(-90.0, 90.0),
    };
    [lon, lat]
}

/// Active 2D map camera state with smooth tween interpolation.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Camera2d {
    /// Center longitude (degrees).
    pub lon: f64,
    /// Center latitude (degrees).
    pub lat: f64,
    /// Continuous fractional zoom level (`1.0..=18.0`).
    pub zoom: f64,
    /// Projection model.
    pub projection: ProjectionMode,
}

impl Default for Camera2d {
    fn default() -> Self {
        Self {
            lon: 104.2,
            lat: 35.8,
            zoom: 3.8,
            projection: ProjectionMode::WebMercator,
        }
    }
}

impl Camera2d {
    /// Total world edge length in logical pixels at the current zoom.
    #[must_use]
    pub fn world_px(self) -> f64 {
        TILE_SIZE_PX * 2.0_f64.powf(self.zoom.clamp(-1.0, 20.0))
    }

    /// Projects precomputed normalized coordinates `[nx, ny]` (`0..1`) into viewport screen pixels
    /// without repeating transcendental Web Mercator math per frame.
    #[inline]
    #[must_use]
    pub fn project_norm_pt(self, rect: Rect, nx: f64, ny: f64) -> Pos2 {
        let world = self.world_px();
        let [cx, cy] = project_norm(self.lon, self.lat, self.projection);
        let dx = (nx - cx) * world;
        let dy = (ny - cy) * world * y_scale_for(self.projection);
        pos2(rect.center().x + dx as f32, rect.center().y + dy as f32)
    }

    /// Projects geographic `[lon, lat]` into viewport screen coordinates.
    #[must_use]
    pub fn project(self, rect: Rect, lon: f64, lat: f64) -> Pos2 {
        let [px, py] = project_norm(lon, lat, self.projection);
        self.project_norm_pt(rect, px, py)
    }

    /// Unprojects a screen coordinate inside `rect` back into `[lon, lat]`.
    #[must_use]
    pub fn unproject(self, rect: Rect, pt: Pos2) -> [f64; 2] {
        let world = self.world_px().max(1.0);
        let [cx, cy] = project_norm(self.lon, self.lat, self.projection);
        let nx = cx + f64::from(pt.x - rect.center().x) / world;
        let ny = cy + f64::from(pt.y - rect.center().y) / (world * y_scale_for(self.projection));
        unproject_norm(nx, ny, self.projection)
    }

    /// Shifts camera center by a screen-space drag delta `(dx_px, dy_px)`.
    pub fn pan_by_screen_delta(&mut self, dx_px: f32, dy_px: f32) {
        let world = self.world_px().max(1.0);
        let [cx, cy] = project_norm(self.lon, self.lat, self.projection);
        let nx = (cx - f64::from(dx_px) / world).clamp(0.0, 1.0);
        let ny = (cy - f64::from(dy_px) / (world * y_scale_for(self.projection))).clamp(0.0, 1.0);
        let [lon, lat] = unproject_norm(nx, ny, self.projection);
        self.lon = lon;
        self.lat = lat;
    }

    /// Computes a camera framing `bounds` within `rect` with symmetric `padding_px`
    /// capped proportionally to viewport dimensions (`12%` per side) so both compact cards
    /// and 1080p boards frame regions at ~70–75% coverage.
    #[must_use]
    pub fn fit_bounds(
        bounds: GeoBounds,
        rect: Rect,
        padding_px: f32,
        projection: ProjectionMode,
        min_zoom: f64,
        max_zoom: f64,
    ) -> Self {
        Self::fit_bounds_insets(
            bounds,
            rect,
            [padding_px; 4],
            projection,
            min_zoom,
            max_zoom,
        )
    }

    /// Computes a camera framing `bounds` within `rect` using per-side viewport padding
    /// `[top, right, bottom, left]` (ShanHaiBi `视窗内边距`, default `150px` each).
    #[must_use]
    pub fn fit_bounds_insets(
        bounds: GeoBounds,
        rect: Rect,
        padding_trbl: [f32; 4],
        projection: ProjectionMode,
        min_zoom: f64,
        max_zoom: f64,
    ) -> Self {
        let [x0, y0] = project_norm(bounds.min_lon, bounds.max_lat, projection);
        let [x1, y1] = project_norm(bounds.max_lon, bounds.min_lat, projection);
        let dx = (x1 - x0).abs().max(1e-6);
        let dy = ((y1 - y0).abs() * y_scale_for(projection)).max(1e-6);
        let cap = rect.width().min(rect.height()) * 0.12;
        let clamp_pad = |p: f32| {
            if p <= 0.0 {
                0.0
            } else {
                p.min(cap).max(8.0)
            }
        };
        let pad_t = clamp_pad(padding_trbl[0]);
        let pad_r = clamp_pad(padding_trbl[1]);
        let pad_b = clamp_pad(padding_trbl[2]);
        let pad_l = clamp_pad(padding_trbl[3]);
        let avail_w = f64::from((rect.width() - pad_l - pad_r).max(24.0));
        let avail_h = f64::from((rect.height() - pad_t - pad_b).max(24.0));
        let z_x = (avail_w / (dx * TILE_SIZE_PX)).log2();
        let z_y = (avail_h / (dy * TILE_SIZE_PX)).log2();
        let effective_min_zoom = if dx > 0.30 {
            min_zoom.min(-1.0)
        } else {
            min_zoom
        };
        let zoom = z_x.min(z_y).clamp(effective_min_zoom, max_zoom.max(effective_min_zoom));
        let world = TILE_SIZE_PX * 2.0_f64.powf(zoom.clamp(-1.0, 20.0));
        let shift_x = f64::from((pad_r - pad_l) * 0.5) / world.max(1.0);
        let shift_y = f64::from((pad_b - pad_t) * 0.5) / (world * y_scale_for(projection)).max(1.0);
        let cx = ((x0 + x1) * 0.5 + shift_x).clamp(0.0, 1.0);
        let cy = ((y0 + y1) * 0.5 + shift_y).clamp(0.0, 1.0);
        let [lon, lat] = unproject_norm(cx, cy, projection);
        Self {
            lon,
            lat,
            zoom,
            projection,
        }
    }

    /// Returns the calibrated 2:1 `PlateCarree` camera locking the transparent world outline
    /// overlay 1:1 onto `kits/map2d/relief/world-relief-{dark,light}.webp` (`2560×1080`, where the
    /// continents occupy `1440×720` centered at `X:[560..2000], Y:[180..900]`):
    /// - Exact ShanHaiBi `1440×1080` (`4:3`) child rect: `world_w = 1440` (`100%` of width)
    /// - Legacy `1920×810` / `2560×1080` (`2560:1080`) rect: `world_w = rect.height() * 4/3` (`9/16` of width)
    #[must_use]
    pub fn fit_world_relief(rect: Rect, min_zoom: f64, max_zoom: f64) -> Self {
        let world_w = (f64::from(rect.height().max(1.0)) * (4.0 / 3.0))
            .min(f64::from(rect.width().max(1.0)))
            .max(1.0);
        let lo = min_zoom.min(-1.0);
        let hi = max_zoom.max(lo);
        let zoom = (world_w / TILE_SIZE_PX).log2().clamp(lo, hi);
        Self {
            lon: 0.0,
            lat: WORLD_RELIEF_CENTER_LAT,
            zoom,
            projection: ProjectionMode::PlateCarree,
        }
    }

    /// Computes the supersampled physical tile zoom level for Retina/HiDPI displays and
    /// `地图渲染分辨率` (`resolution_scale`): `ceil(zoom + log2(dpr) + log2(resolution_scale))`.
    #[must_use]
    pub fn physical_tile_zoom(
        self,
        min_z: u8,
        max_z: u8,
        pixels_per_point: f32,
        resolution_scale: f32,
    ) -> u8 {
        let ppp = if pixels_per_point.is_finite() && pixels_per_point > 0.0 {
            f64::from(pixels_per_point).clamp(0.5, 4.0)
        } else {
            1.0
        };
        let res = if resolution_scale.is_finite() && resolution_scale > 0.0 {
            f64::from(resolution_scale).clamp(0.10, 4.0)
        } else {
            1.0
        };
        let raw_z = (self.zoom + ppp.log2() + res.log2()).ceil();
        let lo = i32::from(min_z);
        let hi = i32::from(max_z).max(lo);
        (raw_z as i32).clamp(lo, hi) as u8
    }

    /// Returns tile address `(z, x, y)` covering `rect` at logical zoom (`dpr = 1`, `scale = 1`).
    #[must_use]
    pub fn visible_tiles(self, rect: Rect, min_z: u8, max_z: u8) -> (u8, Vec<(u32, u32, Rect)>) {
        self.visible_tiles_hidpi(rect, min_z, max_z, 1.0, 1.0)
    }

    /// Returns supersampled tile addresses `(tx, ty, snapped_rect)` covering `rect` for the given
    /// display `pixels_per_point` (DPR) and `resolution_scale` (`地图渲染分辨率`).
    ///
    /// Adjacent tile edges are snapped independently to physical pixel boundaries via
    /// [`snap_to_physical_px`] so neighbors share exact coordinates with zero seam or `+0.5` blur.
    /// If the computed zoom would require more than [`MAX_VISIBLE_TILES`], `z` steps down until
    /// the full viewport fits cleanly without dropping bottom rows.
    #[must_use]
    pub fn visible_tiles_hidpi(
        self,
        rect: Rect,
        min_z: u8,
        max_z: u8,
        pixels_per_point: f32,
        resolution_scale: f32,
    ) -> (u8, Vec<(u32, u32, Rect)>) {
        let lo = min_z.min(max_z);
        let hi = max_z.max(lo);
        let ppp_f32 = if pixels_per_point.is_finite() && pixels_per_point > 0.0 {
            pixels_per_point.clamp(0.5, 4.0)
        } else {
            1.0
        };
        let mut z = self.physical_tile_zoom(lo, hi, ppp_f32, resolution_scale);
        let world = self.world_px();
        let y_scale = y_scale_for(self.projection);
        let world_y = world * y_scale;
        let [cx, cy] = project_norm(self.lon, self.lat, self.projection);
        let left_norm = cx - f64::from(rect.width() * 0.5) / world;
        let right_norm = cx + f64::from(rect.width() * 0.5) / world;
        let top_norm = (cy - f64::from(rect.height() * 0.5) / world_y).clamp(0.0, 1.0);
        let bottom_norm = (cy + f64::from(rect.height() * 0.5) / world_y).clamp(0.0, 1.0);

        let tile_span = |level: u8| -> (i64, i64, u32, u32) {
            let dim_f = f64::from(1u32 << level);
            let x_start = (left_norm * dim_f).floor() as i64;
            let x_end = (right_norm * dim_f).floor() as i64;
            let y_start = (top_norm * dim_f).floor().clamp(0.0, dim_f - 1.0) as u32;
            let y_end = (bottom_norm * dim_f).floor().clamp(0.0, dim_f - 1.0) as u32;
            (x_start, x_end, y_start, y_end)
        };

        while z > lo {
            let (xs, xe, ys, ye) = tile_span(z);
            let cols = (xe - xs + 1).max(0) as u128;
            let rows = u128::from(ye.saturating_sub(ys)) + 1;
            if cols.saturating_mul(rows) <= MAX_VISIBLE_TILES as u128 {
                break;
            }
            z -= 1;
        }

        let dim = 1u32 << z;
        let dim_f = f64::from(dim);
        let (x_start, x_end, y_start, y_end) = tile_span(z);
        let center_x = rect.center().x;
        let center_y = rect.center().y;

        let mut out = Vec::new();
        for ty in y_start..=y_end {
            let tile_top_norm = f64::from(ty) / dim_f;
            let tile_bottom_norm = f64::from(ty + 1) / dim_f;
            let y0 = snap_to_physical_px(
                center_y + ((tile_top_norm - cy) * world_y) as f32,
                ppp_f32,
            );
            let y1 = snap_to_physical_px(
                center_y + ((tile_bottom_norm - cy) * world_y) as f32,
                ppp_f32,
            );
            for tx_signed in x_start..=x_end {
                let tx = tx_signed.rem_euclid(i64::from(dim)) as u32;
                let tile_left_norm = (tx_signed as f64) / dim_f;
                let tile_right_norm = ((tx_signed + 1) as f64) / dim_f;
                let x0 = snap_to_physical_px(
                    center_x + ((tile_left_norm - cx) * world) as f32,
                    ppp_f32,
                );
                let x1 = snap_to_physical_px(
                    center_x + ((tile_right_norm - cx) * world) as f32,
                    ppp_f32,
                );
                out.push((tx, ty, Rect::from_min_max(pos2(x0, y0), pos2(x1, y1))));
                if out.len() >= MAX_VISIBLE_TILES {
                    return (z, out);
                }
            }
        }
        (z, out)
    }
}

/// Active smooth camera tween (ShanHaiBi default 500ms cubic ease-out).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CameraTween {
    /// Start camera snapshot.
    pub from: Camera2d,
    /// Target camera snapshot.
    pub to: Camera2d,
    /// Clock time (seconds) when tween started.
    pub start_sec: f64,
    /// Total tween duration (seconds).
    pub duration_sec: f64,
}

impl CameraTween {
    /// Evaluates tween progress at `now_sec`. Returns `(camera, finished)`.
    #[must_use]
    pub fn sample(self, now_sec: f64) -> (Camera2d, bool) {
        if self.duration_sec <= 1e-4 {
            return (self.to, true);
        }
        let raw_t = ((now_sec - self.start_sec) / self.duration_sec).clamp(0.0, 1.0);
        let eased = 1.0 - (1.0 - raw_t).powi(3);
        let [sx, sy] = project_norm(self.from.lon, self.from.lat, self.to.projection);
        let [tx, ty] = project_norm(self.to.lon, self.to.lat, self.to.projection);
        let [lon, lat] = unproject_norm(
            sx + (tx - sx) * eased,
            sy + (ty - sy) * eased,
            self.to.projection,
        );
        let zoom = self.from.zoom + (self.to.zoom - self.from.zoom) * eased;
        (
            Camera2d {
                lon,
                lat,
                zoom,
                projection: self.to.projection,
            },
            raw_t >= 1.0,
        )
    }
}

/// Haversine geodesic distance in meters between two `[lon, lat]` points.
#[must_use]
pub fn haversine_distance_m(a: [f64; 2], b: [f64; 2]) -> f64 {
    let d_lat = (b[1] - a[1]).to_radians();
    let d_lon = (b[0] - a[0]).to_radians();
    let lat1 = a[1].to_radians();
    let lat2 = b[1].to_radians();
    let h = (d_lat * 0.5).sin().powi(2) + lat1.cos() * lat2.cos() * (d_lon * 0.5).sin().powi(2);
    2.0 * EARTH_RADIUS_M * h.sqrt().min(1.0).asin()
}

/// Geodesic spherical polygon area in square meters.
#[must_use]
pub fn spherical_polygon_area_m2(points: &[[f64; 2]]) -> f64 {
    if points.len() < 3 {
        return 0.0;
    }
    let mut sum = 0.0;
    for i in 0..points.len() {
        let p1 = points[i];
        let p2 = points[(i + 1) % points.len()];
        sum += (p2[0] - p1[0]).to_radians()
            * (2.0 + p1[1].to_radians().sin() + p2[1].to_radians().sin());
    }
    (sum * EARTH_RADIUS_M * EARTH_RADIUS_M * 0.5).abs()
}

/// Formats distance meters as `"12.34 km"` or `"420.5 m"`.
#[must_use]
pub fn format_distance(meters: f64) -> String {
    if !meters.is_finite() || meters <= 0.0 {
        return "0 m".to_owned();
    }
    if meters >= 1000.0 {
        format!("{:.2} km", meters / 1000.0)
    } else {
        format!("{meters:.1} m")
    }
}

/// Formats area square meters as `"123.45 km²"` or `"850.0 m²"`.
#[must_use]
pub fn format_area(sq_meters: f64) -> String {
    if !sq_meters.is_finite() || sq_meters <= 0.0 {
        return "0 m²".to_owned();
    }
    if sq_meters >= 1_000_000.0 {
        format!("{:.2} km²", sq_meters / 1_000_000.0)
    } else {
        format!("{sq_meters:.1} m²")
    }
}

/// Formats `[lon, lat]` badge string (`"120.1551°E, 30.2741°N"`).
#[must_use]
pub fn format_lon_lat(lon: f64, lat: f64) -> String {
    let ew = if lon >= 0.0 { 'E' } else { 'W' };
    let ns = if lat >= 0.0 { 'N' } else { 'S' };
    format!("{:.4}°{ew}, {:.4}°{ns}", lon.abs(), lat.abs())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fit_world_relief_aligns_both_shanhaibi_1440x1080_and_legacy_1920x810() {
        // Exact ShanHaiBi child rect: 1440×1080 centered at X:[560..2000], Y:[0..1080]
        let rect_shb = Rect::from_min_size(pos2(560.0, 0.0), egui::vec2(1440.0, 1080.0));
        let cam_shb = Camera2d::fit_world_relief(rect_shb, 0.5, 18.0);
        let nw = cam_shb.project(rect_shb, -180.0, 90.0);
        let se = cam_shb.project(rect_shb, 180.0, -90.0);
        assert!((nw.x - 560.0).abs() < 0.5, "nw.x={}", nw.x);
        assert!((se.x - 2000.0).abs() < 0.5, "se.x={}", se.x);
        assert!((nw.y - 180.0).abs() < 0.5, "nw.y={}", nw.y);
        assert!((se.y - 900.0).abs() < 0.5, "se.y={}", se.y);

        // Legacy 1920×810 full-span rect: continents occupy 9/16 width = 1080px, 2/3 height = 540px
        let rect_legacy = Rect::from_min_size(pos2(0.0, 0.0), egui::vec2(1920.0, 810.0));
        let cam_legacy = Camera2d::fit_world_relief(rect_legacy, 0.5, 18.0);
        let nw_l = cam_legacy.project(rect_legacy, -180.0, 90.0);
        let se_l = cam_legacy.project(rect_legacy, 180.0, -90.0);
        assert!((se_l.x - nw_l.x - 1080.0).abs() < 0.5);
        assert!((se_l.y - nw_l.y - 540.0).abs() < 0.5);
    }
}
