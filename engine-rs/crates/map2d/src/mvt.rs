//! Pure-Rust zero-`unsafe` Mapbox Vector Tile (MVT v2 `.pbf`) decoder, LRU cache, and painter.

use std::collections::VecDeque;

use rustc_hash::FxHashMap;
use std::io::{Cursor, Read};

use egui::{Color32, Painter, Pos2, Rect, Shape, Stroke, pos2};
use thiserror::Error;

use crate::config::MapTheme;

/// Maximum resident decoded vector tiles per map layer.
pub const MAX_MVT_TILES_PER_MAP: usize = 128;
/// Maximum accepted decompressed `.pbf` payload size (4 MiB) to prevent zip bombs.
const MAX_MVT_DECOMPRESSED_BYTES: u64 = 4 * 1024 * 1024;
/// Maximum accepted decoded feature count per tile.
const MAX_MVT_FEATURES: usize = 32_768;

/// Errors raised while decoding a Mapbox Vector Tile payload.
#[derive(Debug, Error, PartialEq, Eq)]
pub enum MvtError {
    /// Input payload was empty.
    #[error("empty MVT payload")]
    EmptyPayload,
    /// Input exceeded safety limits after decompression.
    #[error("MVT payload exceeds size limit")]
    PayloadTooLarge,
    /// Gzip decompression failed.
    #[error("invalid gzip MVT stream")]
    InvalidGzip,
    /// Protobuf wire structure was truncated or malformed.
    #[error("malformed MVT protobuf wire")]
    MalformedWire,
}

/// Geometry type matching MVT v2 `Tile.GeomType`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MvtGeomType {
    /// Unknown geometry.
    Unknown,
    /// Point or multipoint.
    Point,
    /// LineString or multilinestring.
    LineString,
    /// Polygon or multipolygon.
    Polygon,
}

/// Decoded MVT feature geometry rings in normalized tile coordinates `[0.0, 1.0]`.
#[derive(Debug, Clone, PartialEq)]
pub struct MvtFeature {
    /// Geometry kind.
    pub geom_type: MvtGeomType,
    /// Decoded coordinate paths (`[x_norm, y_norm]`).
    pub paths: Vec<Vec<[f32; 2]>>,
}

/// Decoded MVT layer.
#[derive(Debug, Clone, PartialEq)]
pub struct MvtLayer {
    /// Layer name (e.g. `water`, `road`, `building`, `boundary`).
    pub name: String,
    /// Coordinate extent (defaults to `4096`).
    pub extent: u32,
    /// Decoded vector features.
    pub features: Vec<MvtFeature>,
}

/// Decoded Mapbox Vector Tile.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct MvtTile {
    /// Ordered tile layers.
    pub layers: Vec<MvtLayer>,
}

/// LRU cache holding decoded MVT vector tiles keyed by cache key.
#[derive(Debug, Default)]
pub struct MvtTileCache {
    entries: FxHashMap<String, MvtTile>,
    order: VecDeque<String>,
}

impl MvtTileCache {
    /// Inserts a decoded MVT tile, evicting the oldest entry if over [`MAX_MVT_TILES_PER_MAP`].
    pub fn insert(&mut self, key: String, tile: MvtTile) {
        if self.entries.contains_key(&key) {
            self.order.retain(|k| k != &key);
        }
        self.order.push_back(key.clone());
        self.entries.insert(key, tile);
        while self.order.len() > MAX_MVT_TILES_PER_MAP {
            if let Some(evicted) = self.order.pop_front() {
                self.entries.remove(&evicted);
            }
        }
    }

    /// Looks up a cached MVT tile without mutating LRU order.
    #[must_use]
    pub fn get(&self, key: &str) -> Option<&MvtTile> {
        self.entries.get(key)
    }

    /// Removes a specific cached tile key.
    pub fn remove(&mut self, key: &str) {
        self.entries.remove(key);
        self.order.retain(|k| k != key);
    }

    /// Clears all cached vector tiles.
    pub fn clear(&mut self) {
        self.entries.clear();
        self.order.clear();
    }

    /// Number of cached vector tiles.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Returns true if no vector tiles are cached.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

fn read_varint(buf: &[u8], pos: &mut usize) -> Result<u64, MvtError> {
    let mut val = 0u64;
    let mut shift = 0u32;
    for _ in 0..10 {
        let &byte = buf.get(*pos).ok_or(MvtError::MalformedWire)?;
        *pos += 1;
        val |= u64::from(byte & 0x7f) << shift;
        if (byte & 0x80) == 0 {
            return Ok(val);
        }
        shift += 7;
    }
    Err(MvtError::MalformedWire)
}

fn skip_field(buf: &[u8], pos: &mut usize, wire_type: u64) -> Result<(), MvtError> {
    match wire_type {
        0 => {
            let _ = read_varint(buf, pos)?;
            Ok(())
        }
        1 => {
            *pos = pos.checked_add(8).ok_or(MvtError::MalformedWire)?;
            if *pos > buf.len() {
                return Err(MvtError::MalformedWire);
            }
            Ok(())
        }
        2 => {
            let len = read_varint(buf, pos)? as usize;
            *pos = pos.checked_add(len).ok_or(MvtError::MalformedWire)?;
            if *pos > buf.len() {
                return Err(MvtError::MalformedWire);
            }
            Ok(())
        }
        5 => {
            *pos = pos.checked_add(4).ok_or(MvtError::MalformedWire)?;
            if *pos > buf.len() {
                return Err(MvtError::MalformedWire);
            }
            Ok(())
        }
        _ => Err(MvtError::MalformedWire),
    }
}

fn read_len_delimited<'a>(buf: &'a [u8], pos: &mut usize) -> Result<&'a [u8], MvtError> {
    let len = read_varint(buf, pos)? as usize;
    let end = pos.checked_add(len).ok_or(MvtError::MalformedWire)?;
    let slice = buf.get(*pos..end).ok_or(MvtError::MalformedWire)?;
    *pos = end;
    Ok(slice)
}

const fn zigzag_decode(raw: u64) -> i64 {
    ((raw >> 1) as i64) ^ -((raw & 1) as i64)
}

fn decode_geometry_commands(bytes: &[u8], extent: f32) -> Result<Vec<Vec<[f32; 2]>>, MvtError> {
    let inv = if extent > 0.0 {
        1.0 / extent
    } else {
        1.0 / 4096.0
    };
    let mut ints = Vec::new();
    let mut pos = 0usize;
    while pos < bytes.len() {
        ints.push(read_varint(bytes, &mut pos)?);
    }
    let mut paths: Vec<Vec<[f32; 2]>> = Vec::new();
    let mut cur_path: Vec<[f32; 2]> = Vec::new();
    let mut cx = 0i64;
    let mut cy = 0i64;
    let mut i = 0usize;
    while i < ints.len() {
        let cmd_int = ints[i];
        i += 1;
        let cmd_id = cmd_int & 0x7;
        let count = (cmd_int >> 3) as usize;
        match cmd_id {
            1 => {
                // MoveTo
                for _ in 0..count {
                    if i + 1 >= ints.len() {
                        return Err(MvtError::MalformedWire);
                    }
                    cx = cx.saturating_add(zigzag_decode(ints[i]));
                    cy = cy.saturating_add(zigzag_decode(ints[i + 1]));
                    i += 2;
                    if !cur_path.is_empty() {
                        paths.push(std::mem::take(&mut cur_path));
                    }
                    cur_path.push([cx as f32 * inv, cy as f32 * inv]);
                }
            }
            2 => {
                // LineTo
                for _ in 0..count {
                    if i + 1 >= ints.len() {
                        return Err(MvtError::MalformedWire);
                    }
                    cx = cx.saturating_add(zigzag_decode(ints[i]));
                    cy = cy.saturating_add(zigzag_decode(ints[i + 1]));
                    i += 2;
                    cur_path.push([cx as f32 * inv, cy as f32 * inv]);
                }
            }
            7 => {
                // ClosePath
                if let Some(&first) = cur_path.first()
                    && cur_path.len() >= 2
                {
                    cur_path.push(first);
                }
                if !cur_path.is_empty() {
                    paths.push(std::mem::take(&mut cur_path));
                }
            }
            _ => return Err(MvtError::MalformedWire),
        }
    }
    if !cur_path.is_empty() {
        paths.push(cur_path);
    }
    Ok(paths)
}

fn decode_feature(buf: &[u8]) -> Result<(MvtGeomType, Vec<u8>), MvtError> {
    let mut pos = 0usize;
    let mut geom_type = MvtGeomType::Unknown;
    let mut geom_bytes = Vec::new();
    while pos < buf.len() {
        let tag = read_varint(buf, &mut pos)?;
        let field = tag >> 3;
        let wire = tag & 0x7;
        match (field, wire) {
            (3, 0) => {
                geom_type = match read_varint(buf, &mut pos)? {
                    1 => MvtGeomType::Point,
                    2 => MvtGeomType::LineString,
                    3 => MvtGeomType::Polygon,
                    _ => MvtGeomType::Unknown,
                };
            }
            (4, 2) => {
                geom_bytes = read_len_delimited(buf, &mut pos)?.to_vec();
            }
            _ => skip_field(buf, &mut pos, wire)?,
        }
    }
    Ok((geom_type, geom_bytes))
}

fn decode_layer(buf: &[u8], remaining_features: &mut usize) -> Result<MvtLayer, MvtError> {
    let mut pos = 0usize;
    let mut name = String::new();
    let mut extent = 4096u32;
    let mut raw_features = Vec::new();
    while pos < buf.len() {
        let tag = read_varint(buf, &mut pos)?;
        let field = tag >> 3;
        let wire = tag & 0x7;
        match (field, wire) {
            (1, 2) => {
                let s = read_len_delimited(buf, &mut pos)?;
                name = String::from_utf8_lossy(s).into_owned();
            }
            (2, 2) => {
                if *remaining_features == 0 {
                    let _ = read_len_delimited(buf, &mut pos)?;
                } else {
                    *remaining_features -= 1;
                    let fbuf = read_len_delimited(buf, &mut pos)?;
                    raw_features.push(decode_feature(fbuf)?);
                }
            }
            (5, 0) => {
                let val = read_varint(buf, &mut pos)?;
                if val > 0 && val <= u64::from(u32::MAX) {
                    extent = val as u32;
                }
            }
            _ => skip_field(buf, &mut pos, wire)?,
        }
    }
    let mut features = Vec::with_capacity(raw_features.len());
    for (geom_type, geom_bytes) in raw_features {
        if geom_type == MvtGeomType::Unknown || geom_bytes.is_empty() {
            continue;
        }
        let paths = decode_geometry_commands(&geom_bytes, extent as f32)?;
        if !paths.is_empty() {
            features.push(MvtFeature { geom_type, paths });
        }
    }
    Ok(MvtLayer {
        name,
        extent,
        features,
    })
}

/// Decodes a raw or gzip-compressed Mapbox Vector Tile v2 (`.pbf`/`.mvt`) payload.
///
/// # Errors
/// Returns [`MvtError`] if the payload is empty, exceeds limits, has corrupt gzip, or malformed protobuf wire.
pub fn decode_mvt_tile(bytes: &[u8]) -> Result<MvtTile, MvtError> {
    if bytes.is_empty() {
        return Err(MvtError::EmptyPayload);
    }
    let owned: Vec<u8>;
    let data = if bytes.len() >= 2 && bytes[0] == 0x1f && bytes[1] == 0x8b {
        let mut decoder = flate2::read::GzDecoder::new(Cursor::new(bytes));
        let mut out = Vec::new();
        decoder
            .by_ref()
            .take(MAX_MVT_DECOMPRESSED_BYTES + 1)
            .read_to_end(&mut out)
            .map_err(|_| MvtError::InvalidGzip)?;
        if out.len() as u64 > MAX_MVT_DECOMPRESSED_BYTES {
            return Err(MvtError::PayloadTooLarge);
        }
        owned = out;
        &owned[..]
    } else {
        if bytes.len() as u64 > MAX_MVT_DECOMPRESSED_BYTES {
            return Err(MvtError::PayloadTooLarge);
        }
        bytes
    };

    let mut pos = 0usize;
    let mut layers = Vec::new();
    let mut remaining_features = MAX_MVT_FEATURES;
    while pos < data.len() {
        let tag = read_varint(data, &mut pos)?;
        let field = tag >> 3;
        let wire = tag & 0x7;
        if field == 3 && wire == 2 {
            let lbuf = read_len_delimited(data, &mut pos)?;
            layers.push(decode_layer(lbuf, &mut remaining_features)?);
        } else {
            skip_field(data, &mut pos, wire)?;
        }
    }
    Ok(MvtTile { layers })
}

fn layer_palette(layer_name: &str, theme: MapTheme) -> (Color32, Color32) {
    let lower = layer_name.to_ascii_lowercase();
    let dark = !matches!(
        theme,
        MapTheme::Basic | MapTheme::LightBlue | MapTheme::GrassGreen
    );
    if lower.contains("water") || lower.contains("river") || lower.contains("ocean") {
        return (
            if dark {
                Color32::from_rgb(16, 48, 82)
            } else {
                Color32::from_rgb(168, 212, 240)
            },
            Color32::from_rgb(44, 108, 168),
        );
    }
    if lower.contains("building") {
        return (
            if dark {
                Color32::from_rgb(38, 56, 78)
            } else {
                Color32::from_rgb(206, 214, 224)
            },
            if dark {
                Color32::from_rgb(64, 96, 128)
            } else {
                Color32::from_rgb(154, 166, 180)
            },
        );
    }
    if lower.contains("road") || lower.contains("street") || lower.contains("transport") {
        return (
            Color32::TRANSPARENT,
            if dark {
                Color32::from_rgb(84, 122, 160)
            } else {
                Color32::from_rgb(138, 152, 168)
            },
        );
    }
    (
        if dark {
            Color32::from_rgb(24, 38, 54)
        } else {
            Color32::from_rgb(228, 234, 240)
        },
        if dark {
            Color32::from_rgb(56, 152, 212)
        } else {
            Color32::from_rgb(120, 148, 176)
        },
    )
}

/// Paints a decoded MVT vector tile directly inside `tile_rect` using theme colors.
pub fn paint_mvt_tile(painter: &Painter, tile_rect: Rect, tile: &MvtTile, theme: MapTheme) {
    let clipped = painter.with_clip_rect(tile_rect);
    let bg = if matches!(
        theme,
        MapTheme::Basic | MapTheme::LightBlue | MapTheme::GrassGreen
    ) {
        Color32::from_rgb(242, 246, 250)
    } else {
        Color32::from_rgb(12, 22, 36)
    };
    clipped.rect_filled(tile_rect, 0.0, bg);
    let project = |pt: [f32; 2]| -> Pos2 {
        pos2(
            tile_rect.left() + pt[0] * tile_rect.width(),
            tile_rect.top() + pt[1] * tile_rect.height(),
        )
    };
    for layer in &tile.layers {
        let (fill, stroke) = layer_palette(&layer.name, theme);
        let stroke_w = if layer.name.to_ascii_lowercase().contains("road") {
            1.4
        } else {
            1.0
        };
        for feat in &layer.features {
            match feat.geom_type {
                MvtGeomType::Polygon => {
                    for path in &feat.paths {
                        if path.len() >= 3 {
                            let pts: Vec<Pos2> = path.iter().copied().map(project).collect();
                            clipped.add(Shape::convex_polygon(pts, fill, Stroke::new(0.6, stroke)));
                        }
                    }
                }
                MvtGeomType::LineString => {
                    for path in &feat.paths {
                        if path.len() >= 2 {
                            let pts: Vec<Pos2> = path.iter().copied().map(project).collect();
                            clipped.add(Shape::line(pts, Stroke::new(stroke_w, stroke)));
                        }
                    }
                }
                MvtGeomType::Point => {
                    for path in &feat.paths {
                        for &p in path {
                            clipped.circle_filled(project(p), 2.2, stroke);
                        }
                    }
                }
                MvtGeomType::Unknown => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn encode_varint(out: &mut Vec<u8>, mut v: u64) {
        loop {
            let mut b = (v & 0x7f) as u8;
            v >>= 7;
            if v != 0 {
                b |= 0x80;
            }
            out.push(b);
            if v == 0 {
                break;
            }
        }
    }

    const fn zigzag_encode(v: i64) -> u64 {
        ((v << 1) ^ (v >> 63)) as u64
    }

    fn encode_field_bytes(out: &mut Vec<u8>, field: u64, data: &[u8]) {
        encode_varint(out, (field << 3) | 2);
        encode_varint(out, data.len() as u64);
        out.extend_from_slice(data);
    }

    fn build_sample_mvt() -> Vec<u8> {
        let mut poly_geom = Vec::new();
        for v in [
            (1u64) | (1 << 3),
            zigzag_encode(100),
            zigzag_encode(100),
            (2u64) | (2 << 3),
            zigzag_encode(1000),
            zigzag_encode(0),
            zigzag_encode(0),
            zigzag_encode(1000),
            (7u64) | (1 << 3),
        ] {
            encode_varint(&mut poly_geom, v);
        }
        let mut poly_feat = Vec::new();
        encode_varint(&mut poly_feat, 3 << 3);
        encode_varint(&mut poly_feat, 3); // Polygon
        encode_field_bytes(&mut poly_feat, 4, &poly_geom);

        let mut line_geom = Vec::new();
        for v in [
            (1u64) | (1 << 3),
            zigzag_encode(0),
            zigzag_encode(512),
            (2u64) | (1 << 3),
            zigzag_encode(2048),
            zigzag_encode(0),
        ] {
            encode_varint(&mut line_geom, v);
        }
        let mut line_feat = Vec::new();
        encode_varint(&mut line_feat, 3 << 3);
        encode_varint(&mut line_feat, 2); // LineString
        encode_field_bytes(&mut line_feat, 4, &line_geom);

        let mut pt_geom = Vec::new();
        for v in [(1u64) | (1 << 3), zigzag_encode(2048), zigzag_encode(2048)] {
            encode_varint(&mut pt_geom, v);
        }
        let mut pt_feat = Vec::new();
        encode_varint(&mut pt_feat, 3 << 3);
        encode_varint(&mut pt_feat, 1); // Point
        encode_field_bytes(&mut pt_feat, 4, &pt_geom);

        let mut layer = Vec::new();
        encode_field_bytes(&mut layer, 1, b"roads");
        encode_field_bytes(&mut layer, 2, &poly_feat);
        encode_field_bytes(&mut layer, 2, &line_feat);
        encode_field_bytes(&mut layer, 2, &pt_feat);
        encode_varint(&mut layer, 5 << 3);
        encode_varint(&mut layer, 4096);

        let mut tile = Vec::new();
        encode_field_bytes(&mut tile, 3, &layer);
        tile
    }

    #[test]
    fn decodes_mvt_v2_polygon_line_point_and_gzip_variant() {
        let raw = build_sample_mvt();
        let tile = decode_mvt_tile(&raw).expect("decode raw mvt");
        assert_eq!(tile.layers.len(), 1);
        assert_eq!(tile.layers[0].name, "roads");
        assert_eq!(tile.layers[0].features.len(), 3);
        assert_eq!(tile.layers[0].features[0].geom_type, MvtGeomType::Polygon);
        assert_eq!(
            tile.layers[0].features[1].geom_type,
            MvtGeomType::LineString
        );
        assert_eq!(tile.layers[0].features[2].geom_type, MvtGeomType::Point);

        use std::io::Write;
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        gz.write_all(&raw).expect("gz write");
        let compressed = gz.finish().expect("gz finish");
        let tile_gz = decode_mvt_tile(&compressed).expect("decode gzipped mvt");
        assert_eq!(tile_gz, tile);

        assert_eq!(decode_mvt_tile(&[]), Err(MvtError::EmptyPayload));
        assert!(decode_mvt_tile(&[0xff, 0xff, 0xff]).is_err());
    }

    #[test]
    fn mvt_cache_evicts_oldest_when_over_limit() {
        let mut cache = MvtTileCache::default();
        for i in 0..=MAX_MVT_TILES_PER_MAP {
            cache.insert(format!("k{i}"), MvtTile::default());
        }
        assert_eq!(cache.len(), MAX_MVT_TILES_PER_MAP);
        assert!(cache.get("k0").is_none());
        assert!(cache.get("k1").is_some());
    }
}
