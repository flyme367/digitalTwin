//! Standalone Bevy-free, wgpu-free, egui-free pure-compute GIS Web Worker WASM crate.
//!
//! Offloads heavy 2D map geometry & raster compute off the main rendering thread:
//! - GeoJSON `FeatureCollection` parsing, dual Web Mercator / Plate Carrée projection,
//!   `earcutr` polygon + hole triangulation, outer-edge classification, and shared-border
//!   dissolution into compact `DTG1` binary buffers.
//! - `basemap-vectors.json` (1.8 MB) and `basemap-labels.json` parsing + projection + scalerank
//!   sorting into compact `DTV1` / `DTL1` binary buffers.
//! - 7-theme semantic dark/satellite/pastel color grading and 8-field `MapFilter` RGBA tile
//!   processing.
//!
//! Loaded dynamically on demand ONLY when a board opens a 2D map component.

pub mod basemap;
pub mod geojson;
pub mod proj;
pub mod tile_grade;
pub mod wire;

pub use basemap::{
    RawBasemapLabel, RawBasemapLabels, RawBasemapLake, RawBasemapLine, RawBasemapVectors,
};
pub use geojson::{GeoStats, RawGeoCollection, RawGeoFeature, RawGeoPolygon, point_in_ring};
pub use proj::{MAX_MERCATOR_LAT, RawGeoBounds, project_mercator_norm, project_plate_norm};
pub use tile_grade::{
    TileFilterParams, TileThemeKind, apply_theme_and_filter_rgba_raw, grade_tile_rgba_by_key,
    is_icon_texture_key, parse_theme_and_filter_from_tile_key, tile_key_needs_grading,
};
pub use wire::{
    GeoBinaryKind, MAGIC_GEO, MAGIC_LABELS, MAGIC_VECTORS, WIRE_VERSION, decode_basemap_labels,
    decode_basemap_vectors, decode_geo_collection, detect_binary_kind, encode_basemap_labels,
    encode_basemap_vectors, encode_geo_collection,
};

/// Normalizes a GeoJSON / basemap cache scope key.
fn normalize_scope_key(scope: &str) -> String {
    let trimmed = scope.trim();
    if trimmed.starts_with("url:") || trimmed.starts_with("inline:") {
        trimmed.to_owned()
    } else {
        trimmed.to_ascii_lowercase()
    }
}

/// Decodes a GeoJSON `FeatureCollection`, `basemap-vectors`, or `basemap-labels` JSON document
/// into a precomputed compact binary payload (`DTG1`, `DTV1`, or `DTL1`).
///
/// # Errors
/// Returns an error string when JSON parsing or binary encoding fails.
pub fn decode_geo_asset_to_binary(scope_or_adcode: &str, json: &str) -> Result<Vec<u8>, String> {
    let key = normalize_scope_key(scope_or_adcode);
    if key == "basemap-vectors" || key == "basemap" {
        let parsed = RawBasemapVectors::parse_json(json)?;
        return encode_basemap_vectors(&parsed);
    }
    if key == "basemap-labels" || key == "labels" {
        let parsed = RawBasemapLabels::parse_json(json)?;
        return encode_basemap_labels(&parsed);
    }
    let parsed = RawGeoCollection::parse_json(json)?;
    encode_geo_collection(&parsed)
}

/// Parses a GeoJSON document and returns summary geometry statistics.
///
/// # Errors
/// Returns an error string when JSON parsing fails.
pub fn compute_geo_stats(geojson_json: &str) -> Result<GeoStats, String> {
    let parsed = RawGeoCollection::parse_json(geojson_json)?;
    Ok(parsed.stats())
}

#[cfg(all(target_arch = "wasm32", feature = "wasm-exports"))]
mod wasm_bindings {
    use js_sys::Uint8Array;
    use wasm_bindgen::prelude::*;

    use crate::{compute_geo_stats, decode_geo_asset_to_binary, grade_tile_rgba_by_key};

    /// Decodes a GeoJSON / basemap JSON asset into a compact precomputed binary buffer
    /// (`DTG1` / `DTV1` / `DTL1`) ready for zero-copy transfer to `TwinCanvas::map2d_register_geo_binary`.
    ///
    /// # Errors
    /// Returns a JS error string if JSON parsing or binary encoding fails.
    #[wasm_bindgen(js_name = "decodeGeoAsset")]
    pub fn decode_geo_asset_wasm(scope_or_adcode: &str, json: &str) -> Result<Uint8Array, JsValue> {
        let bytes =
            decode_geo_asset_to_binary(scope_or_adcode, json).map_err(|e| JsValue::from_str(&e))?;
        Ok(Uint8Array::from(bytes.as_slice()))
    }

    /// Grades a raster tile's RGBA pixels in place using the 7-theme palette and 8-field filter
    /// encoded inside `cache_key`, returning a fresh `Uint8Array` backed by a transferable buffer.
    #[wasm_bindgen(js_name = "gradeTileRgba")]
    #[must_use]
    pub fn grade_tile_rgba_wasm(cache_key: &str, mut rgba: Vec<u8>) -> Uint8Array {
        grade_tile_rgba_by_key(cache_key, &mut rgba);
        Uint8Array::from(rgba.as_slice())
    }

    /// Parses a GeoJSON `FeatureCollection` and returns JSON-serialized geometry statistics.
    ///
    /// # Errors
    /// Returns a JS error string if JSON parsing fails.
    #[wasm_bindgen(js_name = "computeGeoStats")]
    pub fn compute_geo_stats_wasm(geojson_json: &str) -> Result<String, JsValue> {
        let stats = compute_geo_stats(geojson_json).map_err(|e| JsValue::from_str(&e))?;
        serde_json::to_string(&stats).map_err(|e| JsValue::from_str(&e.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ADJACENT_GEOJSON: &str = r#"{
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": { "name": "左省", "adcode": "110000", "center": [101.0, 31.0] },
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                        [[100.0, 30.0], [102.0, 30.0], [102.0, 32.0], [100.0, 32.0], [100.0, 30.0]],
                        [[100.5, 30.5], [100.5, 31.5], [101.5, 31.5], [101.5, 30.5], [100.5, 30.5]]
                    ]
                }
            },
            {
                "type": "Feature",
                "properties": { "name": "右省", "adcode": "120000", "center": [103.0, 31.0] },
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [
                        [[102.0, 30.0], [104.0, 30.0], [104.0, 32.0], [102.0, 32.0], [102.0, 30.0]]
                    ]
                }
            },
            {
                "type": "Feature",
                "properties": { "name": "Antarctica" },
                "geometry": {
                    "type": "Polygon",
                    "coordinates": [[[-10.0, -80.0], [10.0, -80.0], [10.0, -70.0], [-10.0, -70.0], [-10.0, -80.0]]]
                }
            }
        ]
    }"#;

    #[test]
    fn geojson_binary_roundtrip_preserves_holes_triangles_outer_edges_and_dissolved_rings() {
        let parsed = RawGeoCollection::parse_json(ADJACENT_GEOJSON).expect("parse geojson");
        assert_eq!(parsed.features.len(), 3);
        assert_eq!(parsed.features[0].polygons[0].holes.len(), 1);
        assert!(parsed.features[0].polygons[0].tri_merc.is_some());
        assert!(parsed.features[0].polygons[0].tri_plate.is_some());
        // Shared border at lon=102 must be marked interior (false) in outer_edges
        assert!(parsed.features[0].polygons[0].outer_edges.contains(&false));
        assert!(parsed.features[0].polygons[0].outer_edges.contains(&true));
        // Union bounds must exclude Antarctica
        let union = parsed.bounds.expect("union bounds");
        assert!((union.min_lon - 100.0).abs() < 1e-9);
        assert!((union.max_lon - 104.0).abs() < 1e-9);
        assert!(!parsed.dissolved_outer_rings.is_empty());

        let bin = decode_geo_asset_to_binary("china", ADJACENT_GEOJSON).expect("encode DTG1");
        assert_eq!(detect_binary_kind(&bin), Some(GeoBinaryKind::GeoCollection));
        let decoded = decode_geo_collection(&bin).expect("decode DTG1");
        assert_eq!(decoded, parsed);
    }

    #[test]
    fn basemap_vectors_and_labels_binary_roundtrip() {
        let vectors_json = r#"{
            "admin1": [{"b":[100.0,30.0,104.0,34.0],"sr":2,"p":[[100.0,30.0],[104.0,34.0]]}],
            "rivers": [{"b":[0,0,0,0],"sr":1,"p":[[110.0,30.0],[115.0,31.0],[120.0,31.2]]}],
            "lakes": [{"b":[119.5,30.0,120.5,31.0],"sr":3,"r":[[[119.5,30.0],[120.5,30.0],[120.5,31.0],[119.5,31.0]]]}],
            "roads": [{"b":[116.0,39.5,117.0,40.0],"sr":4,"p":[[116.0,39.5],[117.0,40.0]]}]
        }"#;
        let expected_v = RawBasemapVectors::parse_json(vectors_json).expect("parse vectors");
        let bin_v =
            decode_geo_asset_to_binary("basemap-vectors", vectors_json).expect("encode DTV1");
        assert_eq!(
            detect_binary_kind(&bin_v),
            Some(GeoBinaryKind::BasemapVectors)
        );
        let decoded_v = decode_basemap_vectors(&bin_v).expect("decode DTV1");
        assert_eq!(decoded_v, expected_v);

        let labels_json = r#"{
            "places": [
                {"lon": 120.15, "lat": 30.28, "name": "杭州", "sr": 2},
                {"lon": 116.40, "lat": 39.90, "name": "北京", "sr": 0},
                {"lon": 120.0, "lat": 30.0, "name": "   ", "sr": 0}
            ],
            "marine": [
                {"lon": 125.0, "lat": 29.0, "name": "东海", "sr": 1},
                {"lon": 114.0, "lat": 16.0, "name": "南海", "sr": 0}
            ]
        }"#;
        let expected_l = RawBasemapLabels::parse_json(labels_json).expect("parse labels");
        assert_eq!(expected_l.places.len(), 2);
        assert_eq!(expected_l.places[0].name, "北京");
        assert_eq!(expected_l.marine[0].name, "南海");

        let bin_l = decode_geo_asset_to_binary("basemap-labels", labels_json).expect("encode DTL1");
        assert_eq!(
            detect_binary_kind(&bin_l),
            Some(GeoBinaryKind::BasemapLabels)
        );
        let decoded_l = decode_basemap_labels(&bin_l).expect("decode DTL1");
        assert_eq!(decoded_l, expected_l);
    }

    #[test]
    fn binary_decoders_reject_corrupt_truncated_and_oversized_inputs() {
        assert!(decode_geo_collection(&[]).is_err());
        assert!(decode_geo_collection(b"BAD!1").is_err());
        assert!(decode_geo_collection(b"DTG1\x02").is_err());
        // Oversized feature count (u32::MAX) must fail bounds check without OOM
        let mut poison = Vec::new();
        poison.extend_from_slice(&MAGIC_GEO);
        poison.push(WIRE_VERSION);
        poison.push(0); // no union bounds
        poison.extend_from_slice(&u32::MAX.to_le_bytes());
        assert!(decode_geo_collection(&poison).is_err());

        // Truncated valid buffer
        let valid = decode_geo_asset_to_binary("china", ADJACENT_GEOJSON).expect("encode");
        assert!(decode_geo_collection(&valid[..valid.len() - 3]).is_err());
        // Trailing garbage byte
        let mut trailing = valid.clone();
        trailing.push(0xFF);
        assert!(decode_geo_collection(&trailing).is_err());

        // Invalid JSON
        assert!(decode_geo_asset_to_binary("china", "").is_err());
        assert!(decode_geo_asset_to_binary("china", "{}").is_err());
        assert!(decode_geo_asset_to_binary("basemap-vectors", "not-json").is_err());
        assert!(decode_geo_asset_to_binary("basemap-labels", "not-json").is_err());

        // Malformed DTG1 with out-of-bounds triangle index must be rejected cleanly
        let mut bad_tri = RawGeoCollection::parse_json(ADJACENT_GEOJSON).expect("parse");
        bad_tri.features[0].polygons[0].tri_merc = Some(vec![0, 1, 9999]);
        let bad_tri_bin = encode_geo_collection(&bad_tri).expect("encode bad_tri");
        assert!(decode_geo_collection(&bad_tri_bin).is_err());

        // Non-multiple-of-3 triangle index buffer must be rejected
        let mut odd_tri = RawGeoCollection::parse_json(ADJACENT_GEOJSON).expect("parse");
        odd_tri.features[0].polygons[0].tri_merc = Some(vec![0, 1]);
        let odd_tri_bin = encode_geo_collection(&odd_tri).expect("encode odd_tri");
        assert!(decode_geo_collection(&odd_tri_bin).is_err());

        // Mismatched outer_edges length must be rejected
        let mut bad_edges = RawGeoCollection::parse_json(ADJACENT_GEOJSON).expect("parse");
        bad_edges.features[0].polygons[0].outer_edges = vec![true, false];
        let bad_edges_bin = encode_geo_collection(&bad_edges).expect("encode bad_edges");
        assert!(decode_geo_collection(&bad_edges_bin).is_err());

        // Non-finite (NaN) coordinate must be rejected
        let mut nan_geo = RawGeoCollection::parse_json(ADJACENT_GEOJSON).expect("parse");
        nan_geo.features[0].center = [f64::NAN, 31.0];
        let nan_bin = encode_geo_collection(&nan_geo).expect("encode nan_geo");
        assert!(decode_geo_collection(&nan_bin).is_err());
    }

    #[test]
    fn tile_rgba_grading_handles_all_themes_filters_and_icon_bypass() {
        let orig = [210u8, 225, 240, 255, 240, 200, 120, 200];

        // Icon keys bypass grading untouched
        let mut icon_buf = orig;
        grade_tile_rgba_by_key("map2d:icon:pin-01", &mut icon_buf);
        assert_eq!(icon_buf, orig);
        assert!(!tile_key_needs_grading("map2d:icon:pin-01"));

        // Satellite with f0 is identity
        let mut sat_buf = orig;
        grade_tile_rgba_by_key("map2d:satellite:f0:4/12/6", &mut sat_buf);
        assert_eq!(sat_buf, orig);
        assert!(!tile_key_needs_grading("map2d:satellite:f0:4/12/6"));

        // Satellite with active filter DOES grade
        assert!(tile_key_needs_grading(
            "map2d:satellite:f100_0_0_0_100_100_100:4/12/6"
        ));
        let mut sat_gray = orig;
        grade_tile_rgba_by_key(
            "map2d:satellite:f100_0_0_0_100_100_100:4/12/6",
            &mut sat_gray,
        );
        assert_eq!(sat_gray[0], sat_gray[1]);
        assert_eq!(sat_gray[1], sat_gray[2]);
        assert_eq!(sat_gray[3], 255); // alpha preserved

        // Dark themes transform bright tiles into dark graded palettes while preserving alpha
        for slug in [
            "darkblue",
            "blackgold",
            "blueblack",
            "grassgreen",
            "basic",
            "lightblue",
        ] {
            let key = format!("map2d:{slug}:f0:4/12/6");
            assert!(tile_key_needs_grading(&key));
            let mut buf = orig;
            grade_tile_rgba_by_key(&key, &mut buf);
            assert_eq!(buf[3], 255);
            assert_eq!(buf[7], 200);
            if matches!(slug, "darkblue" | "blackgold" | "blueblack" | "grassgreen") {
                assert!(
                    buf[0] < 210 || buf[1] < 225,
                    "dark theme {slug} should darken bright pixel"
                );
            }
        }
    }

    #[test]
    fn compute_geo_stats_reports_counts_and_bounds() {
        let stats = compute_geo_stats(ADJACENT_GEOJSON).expect("stats");
        assert_eq!(stats.feature_count, 3);
        assert_eq!(stats.polygon_count, 3);
        assert!(stats.vertex_count >= 12);
        assert!(stats.triangle_count >= 4);
        assert!(stats.dissolved_ring_count >= 1);
        assert!(stats.bounds.is_some());
    }
}
