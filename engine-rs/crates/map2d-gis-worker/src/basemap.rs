//! Pure-Rust Bevy-free & egui-free `basemap-vectors.json` and `basemap-labels.json` parsers.

use serde::Deserialize;

use crate::proj::{RawGeoBounds, project_mercator_norm};

/// One precomputed vector polyline (`admin1`, `rivers`, or `roads`).
#[derive(Debug, Clone, PartialEq)]
pub struct RawBasemapLine {
    /// Geographic bounding box for fast viewport culling.
    pub bounds: RawGeoBounds,
    /// Precomputed normalized Web Mercator bbox `[min_nx, min_ny, max_nx, max_ny]`.
    pub bounds_merc: [f64; 4],
    /// Natural Earth scalerank (`0` = highest priority, `6` = finest detail).
    pub sr: u8,
    /// Normalized Web Mercator vertices `[nx, ny]`.
    pub merc: Vec<[f64; 2]>,
    /// Original `[lon, lat]` vertices (used for `PlateCarree`).
    pub raw: Vec<[f64; 2]>,
}

/// One precomputed vector lake polygon (`lakes`).
#[derive(Debug, Clone, PartialEq)]
pub struct RawBasemapLake {
    /// Geographic bounding box for fast viewport culling.
    pub bounds: RawGeoBounds,
    /// Precomputed normalized Web Mercator bbox `[min_nx, min_ny, max_nx, max_ny]`.
    pub bounds_merc: [f64; 4],
    /// Natural Earth scalerank.
    pub sr: u8,
    /// Exterior/interior rings normalized in Web Mercator space.
    pub rings_merc: Vec<Vec<[f64; 2]>>,
    /// Original rings in `[lon, lat]` (used for `PlateCarree`).
    pub rings_raw: Vec<Vec<[f64; 2]>>,
}

/// Parsed `basemap-vectors.json` dataset.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RawBasemapVectors {
    /// Global first-order administrative boundaries.
    pub admin1: Vec<RawBasemapLine>,
    /// Rivers & waterways.
    pub rivers: Vec<RawBasemapLine>,
    /// Lakes & inland waters.
    pub lakes: Vec<RawBasemapLake>,
    /// Major highway / road corridors.
    pub roads: Vec<RawBasemapLine>,
}

/// One precomputed label point from `basemap-labels.json`.
#[derive(Debug, Clone, PartialEq)]
pub struct RawBasemapLabel {
    /// Longitude (degrees).
    pub lon: f64,
    /// Latitude (degrees).
    pub lat: f64,
    /// Localized Chinese label name.
    pub name: String,
    /// Natural Earth scalerank (`0` = most important).
    pub sr: u8,
    /// Normalized Web Mercator position `[nx, ny]`.
    pub merc: [f64; 2],
}

/// Parsed `basemap-labels.json` dataset sorted ascending by `sr`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RawBasemapLabels {
    /// City / place labels.
    pub places: Vec<RawBasemapLabel>,
    /// Ocean / sea / marine labels.
    pub marine: Vec<RawBasemapLabel>,
}

#[derive(Deserialize)]
struct JsonVectors {
    #[serde(default)]
    admin1: Vec<JsonLine>,
    #[serde(default)]
    rivers: Vec<JsonLine>,
    #[serde(default)]
    lakes: Vec<JsonLake>,
    #[serde(default)]
    roads: Vec<JsonLine>,
}

#[derive(Deserialize)]
struct JsonLine {
    #[serde(default)]
    b: [f64; 4],
    #[serde(default = "default_sr")]
    sr: u8,
    #[serde(default)]
    p: Vec<[f64; 2]>,
}

#[derive(Deserialize)]
struct JsonLake {
    #[serde(default)]
    b: [f64; 4],
    #[serde(default = "default_sr")]
    sr: u8,
    #[serde(default)]
    r: Vec<Vec<[f64; 2]>>,
}

const fn default_sr() -> u8 {
    4
}

#[derive(Deserialize)]
struct JsonLabels {
    #[serde(default)]
    places: Vec<JsonLabel>,
    #[serde(default)]
    marine: Vec<JsonLabel>,
}

#[derive(Deserialize)]
struct JsonLabel {
    lon: f64,
    lat: f64,
    name: String,
    #[serde(default = "default_sr")]
    sr: u8,
}

fn bounds_from_arr(b: [f64; 4], fallback: &[[f64; 2]]) -> RawGeoBounds {
    let candidate = RawGeoBounds {
        min_lon: b[0],
        min_lat: b[1],
        max_lon: b[2],
        max_lat: b[3],
    };
    if candidate.is_valid() && (b[0] != 0.0 || b[1] != 0.0 || b[2] != 0.0 || b[3] != 0.0) {
        return candidate;
    }
    let mut out = RawGeoBounds {
        min_lon: f64::INFINITY,
        min_lat: f64::INFINITY,
        max_lon: f64::NEG_INFINITY,
        max_lat: f64::NEG_INFINITY,
    };
    for &[lon, lat] in fallback {
        out.extend(lon, lat);
    }
    out
}

fn merc_bounds_from_geo(bounds: RawGeoBounds) -> [f64; 4] {
    let [x0, y0] = project_mercator_norm(bounds.min_lon, bounds.max_lat);
    let [x1, y1] = project_mercator_norm(bounds.max_lon, bounds.min_lat);
    [x0.min(x1), y0.min(y1), x0.max(x1), y0.max(y1)]
}

fn convert_lines(raw_lines: Vec<JsonLine>) -> Vec<RawBasemapLine> {
    raw_lines
        .into_iter()
        .filter(|l| l.p.len() >= 2)
        .map(|l| {
            let bounds = bounds_from_arr(l.b, &l.p);
            let bounds_merc = merc_bounds_from_geo(bounds);
            let merc =
                l.p.iter()
                    .map(|&[lon, lat]| project_mercator_norm(lon, lat))
                    .collect();
            RawBasemapLine {
                bounds,
                bounds_merc,
                sr: l.sr,
                merc,
                raw: l.p,
            }
        })
        .collect()
}

impl RawBasemapVectors {
    /// Parses `basemap-vectors.json` payload into normalized vector layers.
    ///
    /// # Errors
    /// Returns an error string when JSON parsing fails.
    pub fn parse_json(json: &str) -> Result<Self, String> {
        let raw: JsonVectors =
            serde_json::from_str(json).map_err(|e| format!("invalid basemap-vectors json: {e}"))?;
        let lakes = raw
            .lakes
            .into_iter()
            .filter_map(|lk| {
                let first = lk.r.first()?;
                let bounds = bounds_from_arr(lk.b, first);
                let rings_merc =
                    lk.r.iter()
                        .filter(|r| r.len() >= 3)
                        .map(|r| {
                            r.iter()
                                .map(|&[lon, lat]| project_mercator_norm(lon, lat))
                                .collect()
                        })
                        .collect();
                let rings_raw = lk.r.into_iter().filter(|r| r.len() >= 3).collect();
                Some(RawBasemapLake {
                    bounds,
                    bounds_merc: merc_bounds_from_geo(bounds),
                    sr: lk.sr,
                    rings_merc,
                    rings_raw,
                })
            })
            .collect();
        Ok(Self {
            admin1: convert_lines(raw.admin1),
            rivers: convert_lines(raw.rivers),
            lakes,
            roads: convert_lines(raw.roads),
        })
    }

    /// Total number of parsed vector line/lake features.
    #[must_use]
    pub fn feature_count(&self) -> usize {
        self.admin1.len() + self.rivers.len() + self.lakes.len() + self.roads.len()
    }
}

impl RawBasemapLabels {
    /// Parses `basemap-labels.json` payload and sorts entries ascending by `sr`.
    ///
    /// # Errors
    /// Returns an error string when JSON parsing fails.
    pub fn parse_json(json: &str) -> Result<Self, String> {
        let raw: JsonLabels =
            serde_json::from_str(json).map_err(|e| format!("invalid basemap-labels json: {e}"))?;
        let mut places: Vec<RawBasemapLabel> = raw
            .places
            .into_iter()
            .filter(|p| !p.name.trim().is_empty() && p.lon.is_finite() && p.lat.is_finite())
            .map(|p| RawBasemapLabel {
                lon: p.lon,
                lat: p.lat,
                name: p.name,
                sr: p.sr,
                merc: project_mercator_norm(p.lon, p.lat),
            })
            .collect();
        places.sort_by_key(|p| p.sr);

        let mut marine: Vec<RawBasemapLabel> = raw
            .marine
            .into_iter()
            .filter(|m| !m.name.trim().is_empty() && m.lon.is_finite() && m.lat.is_finite())
            .map(|m| RawBasemapLabel {
                lon: m.lon,
                lat: m.lat,
                name: m.name,
                sr: m.sr,
                merc: project_mercator_norm(m.lon, m.lat),
            })
            .collect();
        marine.sort_by_key(|m| m.sr);

        Ok(Self { places, marine })
    }

    /// Total number of parsed place + marine labels.
    #[must_use]
    pub fn label_count(&self) -> usize {
        self.places.len() + self.marine.len()
    }
}
