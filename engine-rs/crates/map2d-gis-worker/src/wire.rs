//! Compact little-endian binary wire codecs (`DTG1`, `DTV1`, `DTL1`) for transferring
//! precomputed GIS geometry, vector basemap lines, and sorted labels from the standalone
//! `map2d_gis_worker` WASM to the main rendering `digitaltwin_web` WASM.

use crate::{
    basemap::{
        RawBasemapLabel, RawBasemapLabels, RawBasemapLake, RawBasemapLine, RawBasemapVectors,
    },
    geojson::{RawGeoCollection, RawGeoFeature, RawGeoPolygon},
    proj::{RawGeoBounds, project_plate_norm},
};

/// Binary magic header for precomputed GeoJSON collections (`GeoCollection`).
pub const MAGIC_GEO: [u8; 4] = *b"DTG1";
/// Binary magic header for precomputed vector basemap lines/lakes (`BasemapVectors`).
pub const MAGIC_VECTORS: [u8; 4] = *b"DTV1";
/// Binary magic header for precomputed sorted basemap labels (`BasemapLabels`).
pub const MAGIC_LABELS: [u8; 4] = *b"DTL1";
/// Current wire format version.
pub const WIRE_VERSION: u8 = 1;

/// Identifies which precomputed GIS binary payload is stored in a byte buffer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GeoBinaryKind {
    /// `DTG1` — triangulated + dissolved GeoJSON feature collection.
    GeoCollection,
    /// `DTV1` — projected vector basemap lines and lakes.
    BasemapVectors,
    /// `DTL1` — projected and scalerank-sorted place and marine labels.
    BasemapLabels,
}

/// Inspects the 4-byte magic header of a binary GIS payload.
#[must_use]
pub fn detect_binary_kind(bytes: &[u8]) -> Option<GeoBinaryKind> {
    if bytes.len() < 5 {
        return None;
    }
    match [bytes[0], bytes[1], bytes[2], bytes[3]] {
        MAGIC_GEO => Some(GeoBinaryKind::GeoCollection),
        MAGIC_VECTORS => Some(GeoBinaryKind::BasemapVectors),
        MAGIC_LABELS => Some(GeoBinaryKind::BasemapLabels),
        _ => None,
    }
}

struct Writer {
    buf: Vec<u8>,
}

impl Writer {
    fn new(magic: [u8; 4], initial_cap: usize) -> Self {
        let mut buf = Vec::with_capacity(initial_cap.max(16));
        buf.extend_from_slice(&magic);
        buf.push(WIRE_VERSION);
        Self { buf }
    }

    #[inline]
    fn push_u8(&mut self, v: u8) {
        self.buf.push(v);
    }

    #[inline]
    fn push_u32(&mut self, v: u32) {
        self.buf.extend_from_slice(&v.to_le_bytes());
    }

    #[inline]
    fn push_len(&mut self, len: usize) -> Result<(), String> {
        let v = u32::try_from(len).map_err(|_| "binary buffer length exceeds u32".to_owned())?;
        self.push_u32(v);
        Ok(())
    }

    #[inline]
    fn push_f64(&mut self, v: f64) {
        self.buf.extend_from_slice(&v.to_le_bytes());
    }

    fn push_bounds(&mut self, b: RawGeoBounds) {
        self.push_f64(b.min_lon);
        self.push_f64(b.min_lat);
        self.push_f64(b.max_lon);
        self.push_f64(b.max_lat);
    }

    fn push_str(&mut self, s: &str) -> Result<(), String> {
        self.push_len(s.len())?;
        self.buf.extend_from_slice(s.as_bytes());
        Ok(())
    }

    fn push_pts(&mut self, pts: &[[f64; 2]]) -> Result<(), String> {
        self.push_len(pts.len())?;
        self.buf.reserve(pts.len().saturating_mul(16));
        for &[x, y] in pts {
            self.push_f64(x);
            self.push_f64(y);
        }
        Ok(())
    }

    fn push_u32_slice(&mut self, vals: &[u32]) -> Result<(), String> {
        self.push_len(vals.len())?;
        self.buf.reserve(vals.len().saturating_mul(4));
        for &v in vals {
            self.push_u32(v);
        }
        Ok(())
    }

    fn push_bitvec(&mut self, bits: &[bool]) -> Result<(), String> {
        self.push_len(bits.len())?;
        let byte_len = bits.len().div_ceil(8);
        self.buf.reserve(byte_len);
        for chunk in bits.chunks(8) {
            let mut byte = 0u8;
            for (bit_idx, &flag) in chunk.iter().enumerate() {
                if flag {
                    byte |= 1u8 << bit_idx;
                }
            }
            self.buf.push(byte);
        }
        Ok(())
    }

    fn finish(self) -> Vec<u8> {
        self.buf
    }
}

struct Reader<'a> {
    bytes: &'a [u8],
    pos: usize,
}

impl<'a> Reader<'a> {
    fn new(bytes: &'a [u8], expected_magic: [u8; 4]) -> Result<Self, String> {
        if bytes.len() < 5 {
            return Err("truncated GIS binary header".to_owned());
        }
        if bytes[0..4] != expected_magic {
            return Err("invalid GIS binary magic header".to_owned());
        }
        if bytes[4] != WIRE_VERSION {
            return Err(format!("unsupported GIS binary version: {}", bytes[4]));
        }
        Ok(Self { bytes, pos: 5 })
    }

    #[inline]
    fn remaining(&self) -> usize {
        self.bytes.len().saturating_sub(self.pos)
    }

    fn ensure_bytes(&self, count: usize) -> Result<(), String> {
        if self.remaining() < count {
            return Err("unexpected EOF in GIS binary payload".to_owned());
        }
        Ok(())
    }

    fn ensure_items(&self, count: usize, min_bytes_per_item: usize) -> Result<(), String> {
        let min_bytes = count
            .checked_mul(min_bytes_per_item)
            .ok_or_else(|| "item count overflow in GIS binary payload".to_owned())?;
        self.ensure_bytes(min_bytes)
    }

    fn read_u8(&mut self) -> Result<u8, String> {
        self.ensure_bytes(1)?;
        let v = self.bytes[self.pos];
        self.pos += 1;
        Ok(v)
    }

    fn read_u32(&mut self) -> Result<u32, String> {
        self.ensure_bytes(4)?;
        let arr: [u8; 4] = self.bytes[self.pos..self.pos + 4]
            .try_into()
            .map_err(|_| "failed reading u32".to_owned())?;
        self.pos += 4;
        Ok(u32::from_le_bytes(arr))
    }

    fn read_usize(&mut self) -> Result<usize, String> {
        usize::try_from(self.read_u32()?).map_err(|_| "length exceeds platform usize".to_owned())
    }

    fn read_f64(&mut self) -> Result<f64, String> {
        self.ensure_bytes(8)?;
        let arr: [u8; 8] = self.bytes[self.pos..self.pos + 8]
            .try_into()
            .map_err(|_| "failed reading f64".to_owned())?;
        self.pos += 8;
        let v = f64::from_le_bytes(arr);
        if !v.is_finite() {
            return Err("non-finite f64 coordinate in GIS binary payload".to_owned());
        }
        Ok(v)
    }

    fn read_bounds(&mut self) -> Result<RawGeoBounds, String> {
        let bounds = RawGeoBounds {
            min_lon: self.read_f64()?,
            min_lat: self.read_f64()?,
            max_lon: self.read_f64()?,
            max_lat: self.read_f64()?,
        };
        if !bounds.is_valid() {
            return Err("invalid bounding box in GIS binary payload".to_owned());
        }
        Ok(bounds)
    }

    fn read_str(&mut self) -> Result<String, String> {
        let len = self.read_usize()?;
        self.ensure_bytes(len)?;
        let slice = &self.bytes[self.pos..self.pos + len];
        self.pos += len;
        std::str::from_utf8(slice)
            .map(str::to_owned)
            .map_err(|e| format!("invalid UTF-8 string in GIS binary: {e}"))
    }

    fn read_pts(&mut self) -> Result<Vec<[f64; 2]>, String> {
        let len = self.read_usize()?;
        self.ensure_items(len, 16)?;
        let mut out = Vec::with_capacity(len);
        for _ in 0..len {
            let x = self.read_f64()?;
            let y = self.read_f64()?;
            out.push([x, y]);
        }
        Ok(out)
    }

    fn read_u32_vec(&mut self) -> Result<Vec<u32>, String> {
        let len = self.read_usize()?;
        self.ensure_items(len, 4)?;
        let mut out = Vec::with_capacity(len);
        for _ in 0..len {
            out.push(self.read_u32()?);
        }
        Ok(out)
    }

    fn read_bitvec(&mut self) -> Result<Vec<bool>, String> {
        let bit_len = self.read_usize()?;
        let byte_len = bit_len.div_ceil(8);
        self.ensure_bytes(byte_len)?;
        let mut out = Vec::with_capacity(bit_len);
        for idx in 0..bit_len {
            let byte = self.bytes[self.pos + (idx / 8)];
            out.push(((byte >> (idx % 8)) & 1) != 0);
        }
        self.pos += byte_len;
        Ok(out)
    }

    fn ensure_eof(&self) -> Result<(), String> {
        if self.pos != self.bytes.len() {
            return Err("trailing bytes in GIS binary payload".to_owned());
        }
        Ok(())
    }
}

/// Serializes a precomputed [`RawGeoCollection`] into a compact `DTG1` binary buffer.
///
/// # Errors
/// Returns an error if any collection length exceeds `u32::MAX`.
pub fn encode_geo_collection(collection: &RawGeoCollection) -> Result<Vec<u8>, String> {
    let mut w = Writer::new(MAGIC_GEO, 4096);
    match collection.bounds {
        Some(b) => {
            w.push_u8(1);
            w.push_bounds(b);
        }
        None => w.push_u8(0),
    }

    w.push_len(collection.features.len())?;
    for feat in &collection.features {
        w.push_str(&feat.name)?;
        match &feat.adcode {
            Some(code) => {
                w.push_u8(1);
                w.push_str(code)?;
            }
            None => w.push_u8(0),
        }
        w.push_f64(feat.center[0]);
        w.push_f64(feat.center[1]);
        w.push_bounds(feat.bounds);

        w.push_len(feat.polygons.len())?;
        for poly in &feat.polygons {
            w.push_pts(&poly.outer)?;
            w.push_pts(&poly.outer_merc)?;
            w.push_len(poly.holes.len())?;
            for (hole, hole_merc) in poly.holes.iter().zip(poly.holes_merc.iter()) {
                w.push_pts(hole)?;
                w.push_pts(hole_merc)?;
            }
            w.push_bitvec(&poly.outer_edges)?;
            match &poly.tri_merc {
                Some(tris) => {
                    w.push_u8(1);
                    w.push_u32_slice(tris)?;
                }
                None => w.push_u8(0),
            }
            match (&poly.tri_plate, &poly.tri_merc) {
                (None, _) => w.push_u8(0),
                (Some(tp), Some(tm)) if tp == tm => w.push_u8(1),
                (Some(tp), _) => {
                    w.push_u8(2);
                    w.push_u32_slice(tp)?;
                }
            }
        }
    }

    w.push_len(collection.dissolved_outer_rings.len())?;
    for ring in &collection.dissolved_outer_rings {
        w.push_pts(ring)?;
    }

    Ok(w.finish())
}

fn validate_triangle_indices(tris: &[u32], vertex_count: usize) -> Result<(), String> {
    if !tris.len().is_multiple_of(3) {
        return Err("triangle index buffer length is not a multiple of 3 in DTG1".to_owned());
    }
    for &idx in tris {
        let Ok(v) = usize::try_from(idx) else {
            return Err("triangle index exceeds platform usize in DTG1".to_owned());
        };
        if v >= vertex_count {
            return Err(format!(
                "triangle index {v} out of bounds for {vertex_count} vertices in DTG1"
            ));
        }
    }
    Ok(())
}

/// Decodes a `DTG1` binary buffer produced by [`encode_geo_collection`] into [`RawGeoCollection`].
///
/// # Errors
/// Returns an error if the buffer is truncated, malformed, or uses an unsupported version.
pub fn decode_geo_collection(bytes: &[u8]) -> Result<RawGeoCollection, String> {
    let mut r = Reader::new(bytes, MAGIC_GEO)?;
    let has_bounds = r.read_u8()?;
    let bounds = match has_bounds {
        0 => None,
        1 => Some(r.read_bounds()?),
        _ => return Err("invalid bounds flag in DTG1".to_owned()),
    };

    let feat_count = r.read_usize()?;
    // Minimum per feature: name len (4) + adcode flag (1) + center (16) + bounds (32) + poly count (4) = 57 bytes
    r.ensure_items(feat_count, 57)?;
    let mut features = Vec::with_capacity(feat_count);
    for _ in 0..feat_count {
        let name = r.read_str()?;
        let adcode = match r.read_u8()? {
            0 => None,
            1 => Some(r.read_str()?),
            _ => return Err("invalid adcode flag in DTG1".to_owned()),
        };
        let center = [r.read_f64()?, r.read_f64()?];
        let f_bounds = r.read_bounds()?;
        let poly_count = r.read_usize()?;
        // Minimum per polygon: outer len (4) + merc len (4) + holes len (4) + bitvec len (4) + tri flags (2) = 18 bytes
        r.ensure_items(poly_count, 18)?;
        let mut polygons = Vec::with_capacity(poly_count);
        for _ in 0..poly_count {
            let outer = r.read_pts()?;
            let outer_merc = r.read_pts()?;
            if outer.len() != outer_merc.len() {
                return Err("outer / outer_merc length mismatch in DTG1".to_owned());
            }
            let outer_plate: Vec<[f64; 2]> = outer
                .iter()
                .map(|&[lon, lat]| project_plate_norm(lon, lat))
                .collect();

            let hole_count = r.read_usize()?;
            r.ensure_items(hole_count, 8)?;
            let mut holes = Vec::with_capacity(hole_count);
            let mut holes_merc = Vec::with_capacity(hole_count);
            let mut holes_plate = Vec::with_capacity(hole_count);
            for _ in 0..hole_count {
                let hole = r.read_pts()?;
                let hole_merc = r.read_pts()?;
                if hole.len() != hole_merc.len() {
                    return Err("hole / hole_merc length mismatch in DTG1".to_owned());
                }
                let hole_plate: Vec<[f64; 2]> = hole
                    .iter()
                    .map(|&[lon, lat]| project_plate_norm(lon, lat))
                    .collect();
                holes.push(hole);
                holes_merc.push(hole_merc);
                holes_plate.push(hole_plate);
            }

            let outer_edges = r.read_bitvec()?;
            if !outer_edges.is_empty() && outer_edges.len() != outer.len() {
                return Err("outer_edges length mismatch in DTG1".to_owned());
            }
            let vertex_count = outer.len()
                + holes
                    .iter()
                    .filter(|h| h.len() >= 3)
                    .map(Vec::len)
                    .sum::<usize>();
            let tri_merc = match r.read_u8()? {
                0 => None,
                1 => {
                    let tris = r.read_u32_vec()?;
                    validate_triangle_indices(&tris, vertex_count)?;
                    Some(tris)
                }
                _ => return Err("invalid tri_merc flag in DTG1".to_owned()),
            };
            let tri_plate = match r.read_u8()? {
                0 => None,
                1 => tri_merc.clone(),
                2 => {
                    let tris = r.read_u32_vec()?;
                    validate_triangle_indices(&tris, vertex_count)?;
                    Some(tris)
                }
                _ => return Err("invalid tri_plate flag in DTG1".to_owned()),
            };

            polygons.push(RawGeoPolygon {
                outer,
                holes,
                outer_edges,
                outer_merc,
                outer_plate,
                holes_merc,
                holes_plate,
                tri_merc,
                tri_plate,
            });
        }

        features.push(RawGeoFeature {
            name,
            adcode,
            center,
            bounds: f_bounds,
            polygons,
        });
    }

    let dissolved_count = r.read_usize()?;
    r.ensure_items(dissolved_count, 4)?;
    let mut dissolved_outer_rings = Vec::with_capacity(dissolved_count);
    for _ in 0..dissolved_count {
        dissolved_outer_rings.push(r.read_pts()?);
    }

    r.ensure_eof()?;
    Ok(RawGeoCollection {
        features,
        bounds,
        dissolved_outer_rings,
    })
}

fn write_lines(w: &mut Writer, lines: &[RawBasemapLine]) -> Result<(), String> {
    w.push_len(lines.len())?;
    for line in lines {
        w.push_bounds(line.bounds);
        for v in line.bounds_merc {
            w.push_f64(v);
        }
        w.push_u8(line.sr);
        w.push_pts(&line.merc)?;
        w.push_pts(&line.raw)?;
    }
    Ok(())
}

fn read_lines(r: &mut Reader<'_>) -> Result<Vec<RawBasemapLine>, String> {
    let count = r.read_usize()?;
    // Minimum per line: bounds (32) + bounds_merc (32) + sr (1) + merc len (4) + raw len (4) = 73 bytes
    r.ensure_items(count, 73)?;
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        let bounds = r.read_bounds()?;
        let bounds_merc = [r.read_f64()?, r.read_f64()?, r.read_f64()?, r.read_f64()?];
        let sr = r.read_u8()?;
        let merc = r.read_pts()?;
        let raw = r.read_pts()?;
        if merc.len() != raw.len() {
            return Err("basemap line merc / raw length mismatch in DTV1".to_owned());
        }
        out.push(RawBasemapLine {
            bounds,
            bounds_merc,
            sr,
            merc,
            raw,
        });
    }
    Ok(out)
}

/// Serializes precomputed [`RawBasemapVectors`] into a compact `DTV1` binary buffer.
///
/// # Errors
/// Returns an error if any vector length exceeds `u32::MAX`.
pub fn encode_basemap_vectors(vectors: &RawBasemapVectors) -> Result<Vec<u8>, String> {
    let mut w = Writer::new(MAGIC_VECTORS, 16 * 1024);
    write_lines(&mut w, &vectors.admin1)?;
    write_lines(&mut w, &vectors.rivers)?;
    w.push_len(vectors.lakes.len())?;
    for lake in &vectors.lakes {
        w.push_bounds(lake.bounds);
        for v in lake.bounds_merc {
            w.push_f64(v);
        }
        w.push_u8(lake.sr);
        w.push_len(lake.rings_merc.len())?;
        for (rm, rr) in lake.rings_merc.iter().zip(lake.rings_raw.iter()) {
            w.push_pts(rm)?;
            w.push_pts(rr)?;
        }
    }
    write_lines(&mut w, &vectors.roads)?;
    Ok(w.finish())
}

/// Decodes a `DTV1` binary buffer produced by [`encode_basemap_vectors`].
///
/// # Errors
/// Returns an error if the buffer is truncated or malformed.
pub fn decode_basemap_vectors(bytes: &[u8]) -> Result<RawBasemapVectors, String> {
    let mut r = Reader::new(bytes, MAGIC_VECTORS)?;
    let admin1 = read_lines(&mut r)?;
    let rivers = read_lines(&mut r)?;
    let lake_count = r.read_usize()?;
    // Minimum per lake: bounds (32) + bounds_merc (32) + sr (1) + ring count (4) = 69 bytes
    r.ensure_items(lake_count, 69)?;
    let mut lakes = Vec::with_capacity(lake_count);
    for _ in 0..lake_count {
        let bounds = r.read_bounds()?;
        let bounds_merc = [r.read_f64()?, r.read_f64()?, r.read_f64()?, r.read_f64()?];
        let sr = r.read_u8()?;
        let ring_count = r.read_usize()?;
        r.ensure_items(ring_count, 8)?;
        let mut rings_merc = Vec::with_capacity(ring_count);
        let mut rings_raw = Vec::with_capacity(ring_count);
        for _ in 0..ring_count {
            let rm = r.read_pts()?;
            let rr = r.read_pts()?;
            if rm.len() != rr.len() {
                return Err("basemap lake ring merc / raw length mismatch in DTV1".to_owned());
            }
            rings_merc.push(rm);
            rings_raw.push(rr);
        }
        lakes.push(RawBasemapLake {
            bounds,
            bounds_merc,
            sr,
            rings_merc,
            rings_raw,
        });
    }
    let roads = read_lines(&mut r)?;
    r.ensure_eof()?;
    Ok(RawBasemapVectors {
        admin1,
        rivers,
        lakes,
        roads,
    })
}

fn write_labels(w: &mut Writer, labels: &[RawBasemapLabel]) -> Result<(), String> {
    w.push_len(labels.len())?;
    for lbl in labels {
        w.push_f64(lbl.lon);
        w.push_f64(lbl.lat);
        w.push_f64(lbl.merc[0]);
        w.push_f64(lbl.merc[1]);
        w.push_u8(lbl.sr);
        w.push_str(&lbl.name)?;
    }
    Ok(())
}

fn read_labels(r: &mut Reader<'_>) -> Result<Vec<RawBasemapLabel>, String> {
    let count = r.read_usize()?;
    // Minimum per label: 4*f64 (32) + sr (1) + name len (4) = 37 bytes
    r.ensure_items(count, 37)?;
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        let lon = r.read_f64()?;
        let lat = r.read_f64()?;
        let mx = r.read_f64()?;
        let my = r.read_f64()?;
        let sr = r.read_u8()?;
        let name = r.read_str()?;
        out.push(RawBasemapLabel {
            lon,
            lat,
            name,
            sr,
            merc: [mx, my],
        });
    }
    Ok(out)
}

/// Serializes precomputed [`RawBasemapLabels`] into a compact `DTL1` binary buffer.
///
/// # Errors
/// Returns an error if any list or label length exceeds `u32::MAX`.
pub fn encode_basemap_labels(labels: &RawBasemapLabels) -> Result<Vec<u8>, String> {
    let mut w = Writer::new(MAGIC_LABELS, 4096);
    write_labels(&mut w, &labels.places)?;
    write_labels(&mut w, &labels.marine)?;
    Ok(w.finish())
}

/// Decodes a `DTL1` binary buffer produced by [`encode_basemap_labels`].
///
/// # Errors
/// Returns an error if the buffer is truncated or malformed.
pub fn decode_basemap_labels(bytes: &[u8]) -> Result<RawBasemapLabels, String> {
    let mut r = Reader::new(bytes, MAGIC_LABELS)?;
    let places = read_labels(&mut r)?;
    let marine = read_labels(&mut r)?;
    r.ensure_eof()?;
    Ok(RawBasemapLabels { places, marine })
}
