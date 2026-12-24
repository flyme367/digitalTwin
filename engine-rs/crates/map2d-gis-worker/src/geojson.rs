//! Pure-Rust Bevy-free & egui-free GeoJSON parser, dual projection precomputation,
//! `earcutr` polygon triangulation, outer-edge classification, and shared-border dissolution.

use rustc_hash::{FxHashMap, FxHashSet};

use serde::Serialize;
use serde_json::Value;

use crate::proj::{RawGeoBounds, project_mercator_norm, project_plate_norm};

/// Precomputed polygon geometry with outer ring, holes, outer-edge mask, projected vertices,
/// and affine-invariant `earcutr` triangle indices.
#[derive(Debug, Clone, PartialEq)]
pub struct RawGeoPolygon {
    /// Exterior ring (`[lon, lat]`).
    pub outer: Vec<[f64; 2]>,
    /// Interior hole rings (`[lon, lat]`).
    pub holes: Vec<Vec<[f64; 2]>>,
    /// Per-segment mask marking outer frontier/coastline edges (`len == outer.len()` when computed).
    pub outer_edges: Vec<bool>,
    /// Precomputed normalized exterior vertices in Web Mercator space (`0..1`).
    pub outer_merc: Vec<[f64; 2]>,
    /// Precomputed normalized exterior vertices in Plate Carrée space (`0..1`).
    pub outer_plate: Vec<[f64; 2]>,
    /// Precomputed normalized hole vertices in Web Mercator space (`0..1`).
    pub holes_merc: Vec<Vec<[f64; 2]>>,
    /// Precomputed normalized hole vertices in Plate Carrée space (`0..1`).
    pub holes_plate: Vec<Vec<[f64; 2]>>,
    /// Precomputed `earcutr` triangle indices in Web Mercator normalized space.
    pub tri_merc: Option<Vec<u32>>,
    /// Precomputed `earcutr` triangle indices in Plate Carrée normalized space.
    pub tri_plate: Option<Vec<u32>>,
}

impl RawGeoPolygon {
    /// Builds a polygon and precomputes normalized coordinates and projection-invariant
    /// `earcutr` triangle indices once.
    #[must_use]
    pub fn new(outer: Vec<[f64; 2]>, holes: Vec<Vec<[f64; 2]>>) -> Self {
        let outer_merc: Vec<[f64; 2]> = outer
            .iter()
            .map(|&[lon, lat]| project_mercator_norm(lon, lat))
            .collect();
        let outer_plate: Vec<[f64; 2]> = outer
            .iter()
            .map(|&[lon, lat]| project_plate_norm(lon, lat))
            .collect();
        let holes_merc: Vec<Vec<[f64; 2]>> = holes
            .iter()
            .map(|ring| {
                ring.iter()
                    .map(|&[lon, lat]| project_mercator_norm(lon, lat))
                    .collect()
            })
            .collect();
        let holes_plate: Vec<Vec<[f64; 2]>> = holes
            .iter()
            .map(|ring| {
                ring.iter()
                    .map(|&[lon, lat]| project_plate_norm(lon, lat))
                    .collect()
            })
            .collect();
        let tri_merc = compute_normalized_triangles(&outer_merc, &holes_merc);
        let tri_plate = compute_normalized_triangles(&outer_plate, &holes_plate);
        Self {
            outer,
            holes,
            outer_edges: Vec::new(),
            outer_merc,
            outer_plate,
            holes_merc,
            holes_plate,
            tri_merc,
            tri_plate,
        }
    }
}

/// Parsed administrative or custom vector feature.
#[derive(Debug, Clone, PartialEq)]
pub struct RawGeoFeature {
    /// Display name (`properties.name` / `NAME_ZH` / `NAME` / `ADMIN`).
    pub name: String,
    /// Optional 6-digit administrative code (`properties.adcode` / `id`).
    pub adcode: Option<String>,
    /// Representative centroid `[lon, lat]`.
    pub center: [f64; 2],
    /// Feature bounding box.
    pub bounds: RawGeoBounds,
    /// Multi-polygon geometry.
    pub polygons: Vec<RawGeoPolygon>,
}

/// Parsed GeoJSON collection with precomputed triangulation and dissolved exterior rings.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RawGeoCollection {
    /// Features in draw order.
    pub features: Vec<RawGeoFeature>,
    /// Union bounding box across all non-Antarctica features.
    pub bounds: Option<RawGeoBounds>,
    /// Precomputed simple, mutually disjoint exterior rings obtained by dissolving shared internal
    /// borders across features.
    pub dissolved_outer_rings: Vec<Vec<[f64; 2]>>,
}

/// Compact summary statistics computed by the GIS Worker for diagnostics & inspection.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeoStats {
    /// Total parsed features.
    pub feature_count: usize,
    /// Total polygon count across all features.
    pub polygon_count: usize,
    /// Total exterior + hole vertices.
    pub vertex_count: usize,
    /// Total precomputed triangles (Web Mercator).
    pub triangle_count: usize,
    /// Number of dissolved exterior mask rings.
    pub dissolved_ring_count: usize,
    /// Optional union bounding box `[min_lon, min_lat, max_lon, max_lat]`.
    pub bounds: Option<[f64; 4]>,
}

impl RawGeoCollection {
    /// Parses a GeoJSON `FeatureCollection` JSON string into a fully triangulated & dissolved
    /// [`RawGeoCollection`].
    ///
    /// # Errors
    /// Returns an error message when JSON parsing fails or the document is not a valid GeoJSON object.
    pub fn parse_json(raw: &str) -> Result<Self, String> {
        let val: Value = serde_json::from_str(raw).map_err(|e| format!("invalid geojson: {e}"))?;
        let obj = val
            .as_object()
            .ok_or_else(|| "geojson root must be an object".to_owned())?;
        let feats_val = obj
            .get("features")
            .and_then(Value::as_array)
            .ok_or_else(|| "geojson missing features array".to_owned())?;

        let mut features = Vec::with_capacity(feats_val.len());
        let mut union: Option<RawGeoBounds> = None;

        for feat in feats_val {
            let Some(f_obj) = feat.as_object() else {
                continue;
            };
            let props = f_obj.get("properties").and_then(Value::as_object);
            let name = props
                .and_then(|p| {
                    p.get("name")
                        .or_else(|| p.get("NAME_ZH"))
                        .or_else(|| p.get("NAME"))
                        .or_else(|| p.get("ADMIN"))
                })
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_owned();
            let adcode = props
                .and_then(|p| p.get("adcode").or_else(|| p.get("id")))
                .and_then(|v| match v {
                    Value::String(s) => Some(s.trim().to_owned()),
                    Value::Number(n) => Some(n.to_string()),
                    _ => None,
                })
                .filter(|s| !s.is_empty());

            let Some(geom) = f_obj.get("geometry").and_then(Value::as_object) else {
                continue;
            };
            let polygons = parse_geometry_polygons(geom);
            if polygons.is_empty() {
                continue;
            }

            let mut f_bounds: Option<RawGeoBounds> = None;
            for poly in &polygons {
                for &[lon, lat] in &poly.outer {
                    if let Some(b) = &mut f_bounds {
                        b.extend(lon, lat);
                    } else {
                        f_bounds = Some(RawGeoBounds {
                            min_lon: lon,
                            min_lat: lat,
                            max_lon: lon,
                            max_lat: lat,
                        });
                    }
                }
            }
            let Some(bounds) = f_bounds else {
                continue;
            };
            let center = props
                .and_then(|p| p.get("center").or_else(|| p.get("centroid")))
                .and_then(Value::as_array)
                .and_then(|arr| {
                    if arr.len() >= 2 {
                        Some([arr[0].as_f64()?, arr[1].as_f64()?])
                    } else {
                        None
                    }
                })
                .or_else(|| {
                    let p = props?;
                    let lx = p.get("LABEL_X")?.as_f64()?;
                    let ly = p.get("LABEL_Y")?.as_f64()?;
                    (lx.is_finite()
                        && ly.is_finite()
                        && (-180.0..=180.0).contains(&lx)
                        && (-90.0..=90.0).contains(&ly))
                    .then_some([lx, ly])
                })
                .unwrap_or_else(|| bounds.center());

            let is_antarctica = name == "Antarctica" || name == "南极洲";
            let is_china_nine_dash = adcode.as_deref() == Some("100000_JD");
            if !is_antarctica && !is_china_nine_dash {
                if let Some(u) = &mut union {
                    u.extend(bounds.min_lon, bounds.min_lat);
                    u.extend(bounds.max_lon, bounds.max_lat);
                } else {
                    union = Some(bounds);
                }
            }

            features.push(RawGeoFeature {
                name,
                adcode,
                center,
                bounds,
                polygons,
            });
        }

        classify_outer_edges(&mut features);
        let dissolved_outer_rings = compute_dissolved_outer_rings(&features);

        Ok(Self {
            features,
            bounds: union,
            dissolved_outer_rings,
        })
    }

    /// Computes summary statistics for this collection.
    #[must_use]
    pub fn stats(&self) -> GeoStats {
        let mut polygon_count = 0usize;
        let mut vertex_count = 0usize;
        let mut triangle_count = 0usize;
        for feat in &self.features {
            polygon_count += feat.polygons.len();
            for poly in &feat.polygons {
                vertex_count += poly.outer.len() + poly.holes.iter().map(Vec::len).sum::<usize>();
                if let Some(tris) = &poly.tri_merc {
                    triangle_count += tris.len() / 3;
                }
            }
        }
        GeoStats {
            feature_count: self.features.len(),
            polygon_count,
            vertex_count,
            triangle_count,
            dissolved_ring_count: self.dissolved_outer_rings.len(),
            bounds: self
                .bounds
                .map(|b| [b.min_lon, b.min_lat, b.max_lon, b.max_lat]),
        }
    }
}

type QuantizedVertex = (i32, i32);
type QuantizedEdgeKey = (QuantizedVertex, QuantizedVertex);

fn quantize_ll(pt: [f64; 2]) -> QuantizedVertex {
    (
        (pt[0] * 1000.0).round() as i32,
        (pt[1] * 1000.0).round() as i32,
    )
}

fn quantized_edge_key(a: [f64; 2], b: [f64; 2]) -> Option<QuantizedEdgeKey> {
    let qa = quantize_ll(a);
    let qb = quantize_ll(b);
    if qa == qb {
        return None;
    }
    Some(if qa < qb { (qa, qb) } else { (qb, qa) })
}

fn classify_outer_edges(features: &mut [RawGeoFeature]) {
    if features.len() <= 1 {
        return;
    }
    let mut counts: FxHashMap<QuantizedEdgeKey, u32> = FxHashMap::default();
    for feat in features.iter() {
        if feat.adcode.as_deref() == Some("100000_JD") {
            continue;
        }
        for poly in &feat.polygons {
            let n = poly.outer.len();
            if n < 3 {
                continue;
            }
            for i in 0..n {
                if let Some(key) = quantized_edge_key(poly.outer[i], poly.outer[(i + 1) % n]) {
                    *counts.entry(key).or_insert(0) += 1;
                }
            }
        }
    }
    for feat in features.iter_mut() {
        if feat.adcode.as_deref() == Some("100000_JD") {
            continue;
        }
        for poly in &mut feat.polygons {
            let n = poly.outer.len();
            if n < 3 {
                continue;
            }
            poly.outer_edges = (0..n)
                .map(|i| {
                    quantized_edge_key(poly.outer[i], poly.outer[(i + 1) % n])
                        .is_some_and(|key| counts.get(&key).copied().unwrap_or(1) <= 1)
                })
                .collect();
        }
    }
}

fn ring_signed_area_ll(ring: &[[f64; 2]]) -> f64 {
    let n = ring.len();
    if n < 3 {
        return 0.0;
    }
    let mut area = 0.0;
    for i in 0..n {
        let a = ring[i];
        let b = ring[(i + 1) % n];
        area += a[0] * b[1] - b[0] * a[1];
    }
    area * 0.5
}

/// Ray-casting point-in-ring test.
#[must_use]
pub fn point_in_ring(lon: f64, lat: f64, ring: &[[f64; 2]]) -> bool {
    if ring.len() < 3 {
        return false;
    }
    let mut inside = false;
    let mut j = ring.len() - 1;
    for i in 0..ring.len() {
        let xi = ring[i][0];
        let yi = ring[i][1];
        let xj = ring[j][0];
        let yj = ring[j][1];
        let intersects = ((yi > lat) != (yj > lat))
            && (lon
                < (xj - xi) * (lat - yi) / ((yj - yi).abs().max(1e-12) * (yj - yi).signum()) + xi);
        if intersects {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn compute_dissolved_outer_rings(features: &[RawGeoFeature]) -> Vec<Vec<[f64; 2]>> {
    let valid_feats: Vec<&RawGeoFeature> = features
        .iter()
        .filter(|f| f.adcode.as_deref() != Some("100000_JD") && !f.name.is_empty())
        .collect();
    if valid_feats.is_empty() {
        return Vec::new();
    }

    let mut dir_counts: FxHashMap<(QuantizedVertex, QuantizedVertex), u32> = FxHashMap::default();
    let mut coord_map: FxHashMap<QuantizedVertex, [f64; 2]> = FxHashMap::default();

    for feat in &valid_feats {
        for poly in &feat.polygons {
            let n = poly.outer.len();
            if n < 3 {
                continue;
            }
            let ccw = ring_signed_area_ll(&poly.outer) >= 0.0;
            for i in 0..n {
                let (a, b) = if ccw {
                    (poly.outer[i], poly.outer[(i + 1) % n])
                } else {
                    (poly.outer[(i + 1) % n], poly.outer[i])
                };
                let qa = quantize_ll(a);
                let qb = quantize_ll(b);
                if qa == qb {
                    continue;
                }
                coord_map.entry(qa).or_insert(a);
                coord_map.entry(qb).or_insert(b);
                if let Some(rev) = dir_counts.get_mut(&(qb, qa))
                    && *rev > 0
                {
                    *rev -= 1;
                    if *rev == 0 {
                        dir_counts.remove(&(qb, qa));
                    }
                } else {
                    *dir_counts.entry((qa, qb)).or_insert(0) += 1;
                }
            }
        }
    }

    let mut adj: FxHashMap<QuantizedVertex, Vec<QuantizedVertex>> = FxHashMap::default();
    let mut active_starts: Vec<QuantizedVertex> = Vec::new();
    for ((qa, qb), count) in dir_counts {
        if count == 0 {
            continue;
        }
        let entry = adj.entry(qa).or_default();
        if entry.is_empty() {
            active_starts.push(qa);
        }
        for _ in 0..count {
            entry.push(qb);
        }
    }
    active_starts.sort_unstable();

    let mut candidate_loops: Vec<(f64, Vec<QuantizedVertex>, Vec<[f64; 2]>)> = Vec::new();
    let mut start_cursor = 0usize;

    while start_cursor < active_starts.len() {
        let start = active_starts[start_cursor];
        let Some(first_next) = adj.get_mut(&start).and_then(Vec::pop) else {
            start_cursor += 1;
            continue;
        };

        let mut path: Vec<QuantizedVertex> = vec![start, first_next];
        let mut pos_in_path: FxHashMap<QuantizedVertex, usize> = FxHashMap::default();
        pos_in_path.insert(start, 0);
        pos_in_path.insert(first_next, 1);

        let mut prev = start;
        let mut cur = first_next;
        let mut guard = 0usize;

        while guard < 200_000 {
            guard += 1;
            let next_opt = adj.get_mut(&cur).and_then(|outs| {
                if outs.is_empty() {
                    None
                } else if outs.len() == 1 {
                    outs.pop()
                } else {
                    let in_ang = f64::from(prev.1 - cur.1).atan2(f64::from(prev.0 - cur.0));
                    let mut best_idx = 0usize;
                    let mut best_turn = f64::INFINITY;
                    for (idx, &cand) in outs.iter().enumerate() {
                        let out_ang = f64::from(cand.1 - cur.1).atan2(f64::from(cand.0 - cur.0));
                        let mut turn = (out_ang - in_ang).rem_euclid(std::f64::consts::TAU);
                        if turn <= 1e-12 {
                            turn = std::f64::consts::TAU;
                        }
                        if turn < best_turn {
                            best_turn = turn;
                            best_idx = idx;
                        }
                    }
                    Some(outs.swap_remove(best_idx))
                }
            });
            let Some(nxt) = next_opt else {
                break;
            };

            if let Some(&loop_start_idx) = pos_in_path.get(&nxt) {
                let cycle_q: Vec<QuantizedVertex> = path.drain(loop_start_idx..).collect();
                for &v in &cycle_q {
                    pos_in_path.remove(&v);
                }
                if cycle_q.len() >= 3 {
                    let coords: Vec<[f64; 2]> = cycle_q
                        .iter()
                        .filter_map(|v| coord_map.get(v).copied())
                        .collect();
                    let area = ring_signed_area_ll(&coords);
                    if coords.len() >= 3 && area > 1e-5 {
                        candidate_loops.push((area, cycle_q, coords));
                    }
                }
                if path.is_empty() {
                    break;
                }
                path.push(nxt);
                pos_in_path.insert(nxt, path.len() - 1);
                prev = if path.len() >= 2 {
                    path[path.len() - 2]
                } else {
                    cur
                };
                cur = nxt;
            } else {
                pos_in_path.insert(nxt, path.len());
                path.push(nxt);
                prev = cur;
                cur = nxt;
            }
        }
    }

    candidate_loops.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut used_vertices: FxHashSet<QuantizedVertex> = FxHashSet::default();
    let mut kept: Vec<Vec<[f64; 2]>> = Vec::with_capacity(candidate_loops.len());
    let mut kept_bboxes: Vec<RawGeoBounds> = Vec::with_capacity(candidate_loops.len());

    for (_area, qverts, coords) in candidate_loops {
        if qverts.iter().any(|v| used_vertices.contains(v)) {
            continue;
        }
        let sample = coords[0];
        let nested = kept.iter().zip(kept_bboxes.iter()).any(|(outer, bb)| {
            sample[0] >= bb.min_lon
                && sample[0] <= bb.max_lon
                && sample[1] >= bb.min_lat
                && sample[1] <= bb.max_lat
                && point_in_ring(sample[0], sample[1], outer)
        });
        if nested {
            continue;
        }
        let mut bb = RawGeoBounds {
            min_lon: coords[0][0],
            min_lat: coords[0][1],
            max_lon: coords[0][0],
            max_lat: coords[0][1],
        };
        for &[lon, lat] in &coords {
            bb.extend(lon, lat);
        }
        used_vertices.extend(qverts);
        kept_bboxes.push(bb);
        kept.push(coords);
    }

    kept
}

fn compute_normalized_triangles(
    outer_norm: &[[f64; 2]],
    holes_norm: &[Vec<[f64; 2]>],
) -> Option<Vec<u32>> {
    if outer_norm.len() < 3 {
        return None;
    }
    let total_pts: usize = outer_norm.len() + holes_norm.iter().map(Vec::len).sum::<usize>();
    let mut flat = Vec::with_capacity(total_pts * 2);
    let mut hole_indices = Vec::with_capacity(holes_norm.len());
    let mut vertex_count = 0usize;

    for &[nx, ny] in outer_norm {
        flat.push(nx);
        flat.push(ny);
        vertex_count += 1;
    }
    for hole in holes_norm {
        if hole.len() < 3 {
            continue;
        }
        hole_indices.push(vertex_count);
        for &[nx, ny] in hole {
            flat.push(nx);
            flat.push(ny);
            vertex_count += 1;
        }
    }
    let raw = earcutr::earcut(&flat, &hole_indices, 2).ok()?;
    if raw.len() < 3 {
        return None;
    }
    Some(
        raw.into_iter()
            .filter_map(|i| u32::try_from(i).ok())
            .collect(),
    )
}

fn parse_ring(val: &Value) -> Vec<[f64; 2]> {
    let Some(arr) = val.as_array() else {
        return Vec::new();
    };
    let mut ring = Vec::with_capacity(arr.len());
    for pt in arr {
        let Some(pair) = pt.as_array() else {
            continue;
        };
        if pair.len() < 2 {
            continue;
        }
        if let (Some(lon), Some(lat)) = (pair[0].as_f64(), pair[1].as_f64())
            && lon.is_finite()
            && lat.is_finite()
        {
            ring.push([lon.clamp(-179.9, 179.9), lat.clamp(-85.05, 85.05)]);
        }
    }
    if ring.len() >= 2 && ring.first() == ring.last() {
        ring.pop();
    }
    ring
}

fn parse_polygon_rings(arr: &[Value]) -> Option<RawGeoPolygon> {
    let outer = parse_ring(arr.first()?);
    if outer.len() < 3 {
        return None;
    }
    if outer.iter().all(|p| p[0] <= -179.89) || outer.iter().all(|p| p[0] >= 179.89) {
        return None;
    }
    let holes = arr[1..]
        .iter()
        .map(parse_ring)
        .filter(|r| r.len() >= 3)
        .collect();
    Some(RawGeoPolygon::new(outer, holes))
}

fn parse_geometry_polygons(geom: &serde_json::Map<String, Value>) -> Vec<RawGeoPolygon> {
    let g_type = geom.get("type").and_then(Value::as_str).unwrap_or("");
    let Some(coords) = geom.get("coordinates").and_then(Value::as_array) else {
        return Vec::new();
    };
    match g_type {
        "Polygon" => parse_polygon_rings(coords).into_iter().collect(),
        "MultiPolygon" => coords
            .iter()
            .filter_map(Value::as_array)
            .filter_map(|poly| parse_polygon_rings(poly))
            .collect(),
        _ => Vec::new(),
    }
}
