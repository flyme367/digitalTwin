//! Pure-Rust Bevy-free & egui-free map projection helpers shared between the standalone
//! `map2d_gis_worker` WASM and `digitaltwin-map2d`.

use std::f64::consts::PI;

/// Maximum Web Mercator latitude before spherical projection diverges.
pub const MAX_MERCATOR_LAT: f64 = 85.051_128_78;

/// Raw geographic bounding box `[min_lon, min_lat, max_lon, max_lat]`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RawGeoBounds {
    /// Westernmost longitude in degrees.
    pub min_lon: f64,
    /// Southernmost latitude in degrees.
    pub min_lat: f64,
    /// Easternmost longitude in degrees.
    pub max_lon: f64,
    /// Northernmost latitude in degrees.
    pub max_lat: f64,
}

impl RawGeoBounds {
    /// Computes the bounding-box midpoint `[lon, lat]`.
    #[inline]
    #[must_use]
    pub fn center(self) -> [f64; 2] {
        [
            (self.min_lon + self.max_lon) * 0.5,
            (self.min_lat + self.max_lat) * 0.5,
        ]
    }

    /// Expands this bounding box to include `[lon, lat]` when finite.
    #[inline]
    pub fn extend(&mut self, lon: f64, lat: f64) {
        if lon.is_finite() && lat.is_finite() {
            self.min_lon = self.min_lon.min(lon);
            self.max_lon = self.max_lon.max(lon);
            self.min_lat = self.min_lat.min(lat);
            self.max_lat = self.max_lat.max(lat);
        }
    }

    /// Returns whether all coordinates are finite and properly ordered.
    #[inline]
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

/// Projects `(lon, lat)` into normalized Web Mercator space `[0..1, 0..1]`.
#[inline]
#[must_use]
pub fn project_mercator_norm(lon: f64, lat: f64) -> [f64; 2] {
    let x = ((lon + 180.0) / 360.0).clamp(0.0, 1.0);
    let clamped = lat.clamp(-MAX_MERCATOR_LAT, MAX_MERCATOR_LAT);
    let rad = clamped.to_radians();
    let y = ((1.0 - (rad.tan() + 1.0 / rad.cos()).ln() / PI) * 0.5).clamp(0.0, 1.0);
    [x, y]
}

/// Projects `(lon, lat)` into normalized Plate Carrée space `[0..1, 0..1]`.
#[inline]
#[must_use]
pub fn project_plate_norm(lon: f64, lat: f64) -> [f64; 2] {
    let x = ((lon + 180.0) / 360.0).clamp(0.0, 1.0);
    let y = ((90.0 - lat.clamp(-90.0, 90.0)) / 180.0).clamp(0.0, 1.0);
    [x, y]
}
