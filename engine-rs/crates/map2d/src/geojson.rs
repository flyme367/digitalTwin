//! GeoJSON parser (`FeatureCollection` of `Polygon`/`MultiPolygon` with holes), hit-testing,
//! `earcutr` polygon triangulation, and inverted-mask triangulation for drill-down clipping.

use digitaltwin_map2d_gis_worker::{
    RawGeoCollection, RawGeoPolygon, decode_geo_collection, point_in_ring as worker_point_in_ring,
};
use egui::{Color32, Mesh, Pos2, Rect, pos2};

use crate::{
    config::ProjectionMode,
    proj::{Camera2d, GeoBounds},
};

/// One closed polygon with an outer ring and zero or more hole rings in `[lon, lat]`.
#[derive(Debug, Clone)]
pub struct GeoPolygon {
    /// Exterior ring (`[lon, lat]`).
    pub outer: Vec<[f64; 2]>,
    /// Interior hole rings (`[lon, lat]`).
    pub holes: Vec<Vec<[f64; 2]>>,
    /// Per-segment mask marking outer frontier/coastline edges (`len == outer.len()` when computed;
    /// empty indicates all edges are outer).
    pub outer_edges: Vec<bool>,
    /// Precomputed normalized exterior vertices in Web Mercator space (`0..1`).
    outer_merc: Vec<[f64; 2]>,
    /// Precomputed normalized exterior vertices in Plate Carrée space (`0..1`).
    outer_plate: Vec<[f64; 2]>,
    /// Precomputed normalized hole vertices in Web Mercator space (`0..1`).
    holes_merc: Vec<Vec<[f64; 2]>>,
    /// Precomputed normalized hole vertices in Plate Carrée space (`0..1`).
    holes_plate: Vec<Vec<[f64; 2]>>,
    /// Precomputed `earcutr` triangle indices in Web Mercator normalized space (affine-invariant).
    tri_merc: Option<Vec<u32>>,
    /// Precomputed `earcutr` triangle indices in Plate Carrée normalized space (affine-invariant).
    tri_plate: Option<Vec<u32>>,
}

impl GeoPolygon {
    /// Creates a polygon and precomputes normalized coordinates and projection-invariant
    /// `earcutr` triangle indices once.
    #[must_use]
    pub fn new(outer: Vec<[f64; 2]>, holes: Vec<Vec<[f64; 2]>>) -> Self {
        Self::from_raw(RawGeoPolygon::new(outer, holes))
    }

    fn from_raw(p: RawGeoPolygon) -> Self {
        Self {
            outer: p.outer,
            holes: p.holes,
            outer_edges: p.outer_edges,
            outer_merc: p.outer_merc,
            outer_plate: p.outer_plate,
            holes_merc: p.holes_merc,
            holes_plate: p.holes_plate,
            tri_merc: p.tri_merc,
            tri_plate: p.tri_plate,
        }
    }

    /// Returns precomputed normalized exterior vertices for `mode`.
    #[inline]
    #[must_use]
    pub fn outer_norm(&self, mode: ProjectionMode) -> &[[f64; 2]] {
        match mode {
            ProjectionMode::WebMercator => &self.outer_merc,
            ProjectionMode::PlateCarree => &self.outer_plate,
        }
    }
}

fn screen_ring_signed_area(pts: &[Pos2]) -> f64 {
    let n = pts.len();
    if n < 3 {
        return 0.0;
    }
    let mut area = 0.0;
    for i in 0..n {
        let a = pts[i];
        let b = pts[(i + 1) % n];
        area += f64::from(a.x) * f64::from(b.y) - f64::from(b.x) * f64::from(a.y);
    }
    area * 0.5
}

/// Parsed administrative or custom vector feature.
#[derive(Debug, Clone)]
pub struct GeoFeature {
    /// Display name (`properties.name` / `NAME` / `ADMIN`).
    pub name: String,
    /// Optional 6-digit administrative code (`properties.adcode` / `id`).
    pub adcode: Option<String>,
    /// Representative centroid `[lon, lat]`.
    pub center: [f64; 2],
    /// Feature bounding box.
    pub bounds: GeoBounds,
    /// Multi-polygon geometry.
    pub polygons: Vec<GeoPolygon>,
}

impl GeoFeature {
    /// Returns whether geographic coordinate `[lon, lat]` lies inside any polygon of this feature.
    #[must_use]
    pub fn contains_point(&self, lon: f64, lat: f64) -> bool {
        lon >= self.bounds.min_lon
            && lon <= self.bounds.max_lon
            && lat >= self.bounds.min_lat
            && lat <= self.bounds.max_lat
            && self
                .polygons
                .iter()
                .any(|p| point_in_polygon_with_holes(lon, lat, p))
    }
}

/// Parsed GeoJSON collection ready for hit-testing, fitting, and rendering.
#[derive(Debug, Clone, Default)]
pub struct GeoCollection {
    /// Features in draw order.
    pub features: Vec<GeoFeature>,
    /// Union bounding box across all features.
    pub bounds: Option<GeoBounds>,
    /// Precomputed simple, mutually disjoint exterior rings obtained by dissolving shared internal
    /// borders across features (used for artifact-free `earcutr` inverted masking).
    pub dissolved_outer_rings: Vec<Vec<[f64; 2]>>,
}

impl GeoCollection {
    fn from_raw(raw: RawGeoCollection) -> Self {
        let features = raw
            .features
            .into_iter()
            .map(|f| GeoFeature {
                name: f.name,
                adcode: f.adcode,
                center: f.center,
                bounds: GeoBounds {
                    min_lon: f.bounds.min_lon,
                    min_lat: f.bounds.min_lat,
                    max_lon: f.bounds.max_lon,
                    max_lat: f.bounds.max_lat,
                },
                polygons: f.polygons.into_iter().map(GeoPolygon::from_raw).collect(),
            })
            .collect();
        Self {
            features,
            bounds: raw.bounds.map(|b| GeoBounds {
                min_lon: b.min_lon,
                min_lat: b.min_lat,
                max_lon: b.max_lon,
                max_lat: b.max_lat,
            }),
            dissolved_outer_rings: raw.dissolved_outer_rings,
        }
    }

    /// Reconstructs a precomputed [`GeoCollection`] directly from a `DTG1` binary buffer produced
    /// by the standalone `map2d_gis_worker` WASM without re-running JSON parsing, Web Mercator
    /// trig, `earcutr` triangulation, or shared-border dissolution on the main thread.
    ///
    /// # Errors
    /// Returns an error message when the binary payload is truncated, malformed, or incompatible.
    pub fn from_binary(bytes: &[u8]) -> Result<Self, String> {
        decode_geo_collection(bytes).map(Self::from_raw)
    }

    /// Parses a GeoJSON `FeatureCollection` JSON string into [`GeoCollection`].
    ///
    /// # Errors
    ///
    /// Returns an error message when JSON parsing fails or the document is not a valid GeoJSON object.
    pub fn parse_json(raw: &str) -> Result<Self, String> {
        RawGeoCollection::parse_json(raw).map(Self::from_raw)
    }

    /// Parses a GeoJSON `FeatureCollection` and overrides each feature's `name` from
    /// `properties[key_prop]` when `key_prop` is non-empty and not `"name"`.
    ///
    /// # Errors
    ///
    /// Returns an error message when JSON parsing fails or the document is not a valid GeoJSON object.
    pub fn parse_json_with_key_prop(raw: &str, key_prop: &str) -> Result<Self, String> {
        let mut col = Self::parse_json(raw)?;
        let prop = key_prop.trim();
        if !prop.is_empty()
            && !prop.eq_ignore_ascii_case("name")
            && let Ok(val) = serde_json::from_str::<serde_json::Value>(raw)
            && let Some(features) = val.get("features").and_then(serde_json::Value::as_array)
        {
            for (feat, json_feat) in col.features.iter_mut().zip(features.iter()) {
                if let Some(props) = json_feat
                    .get("properties")
                    .and_then(serde_json::Value::as_object)
                    && let Some(custom) = props.get(prop)
                {
                    let label = match custom {
                        serde_json::Value::String(s) => s.trim().to_owned(),
                        serde_json::Value::Number(n) => n.to_string(),
                        _ => String::new(),
                    };
                    if !label.is_empty() {
                        feat.name = label;
                    }
                }
            }
        }
        Ok(col)
    }

    /// Returns strictly disjoint exterior rings suitable for [`build_inverted_mask_mesh`].
    #[must_use]
    pub fn mask_hole_rings(&self) -> Vec<&[[f64; 2]]> {
        if !self.dissolved_outer_rings.is_empty() {
            return self
                .dissolved_outer_rings
                .iter()
                .map(Vec::as_slice)
                .collect();
        }
        self.features
            .iter()
            .filter(|f| f.adcode.as_deref() != Some("100000_JD") && !f.name.is_empty())
            .flat_map(|f| f.polygons.iter().map(|p| p.outer.as_slice()))
            .collect()
    }

    /// Builds a single-feature [`GeoCollection`] directly from an isolated leaf feature
    /// (e.g. a county/district cloned from its parent city pack for instant depth-3 drill-down).
    #[must_use]
    pub fn from_single_feature(mut feat: GeoFeature) -> Self {
        let bounds = Some(feat.bounds);
        for poly in &mut feat.polygons {
            // Isolated leaf region's entire perimeter is an outer frontier.
            poly.outer_edges.clear();
        }
        let dissolved_outer_rings: Vec<Vec<[f64; 2]>> =
            feat.polygons.iter().map(|p| p.outer.clone()).collect();
        Self {
            features: vec![feat],
            bounds,
            dissolved_outer_rings,
        }
    }

    /// Finds the topmost feature containing geographic coordinate `[lon, lat]`.
    #[must_use]
    pub fn hit_test(&self, lon: f64, lat: f64) -> Option<&GeoFeature> {
        self.features
            .iter()
            .rev()
            .find(|f| f.contains_point(lon, lat))
    }

    /// Finds a feature matching `adcode` or `name`.
    #[must_use]
    pub fn find_by_code_or_name(&self, query: &str) -> Option<&GeoFeature> {
        let q = query.trim();
        if q.is_empty() {
            return None;
        }
        self.features.iter().find(|f| {
            f.adcode.as_deref() == Some(q)
                || f.name == q
                || (!f.name.is_empty() && (f.name.contains(q) || q.contains(&f.name)))
        })
    }
}

/// Ray-casting point-in-ring test.
#[must_use]
pub fn point_in_ring(lon: f64, lat: f64, ring: &[[f64; 2]]) -> bool {
    worker_point_in_ring(lon, lat, ring)
}

/// Point-in-polygon respecting interior holes.
#[must_use]
pub fn point_in_polygon_with_holes(lon: f64, lat: f64, poly: &GeoPolygon) -> bool {
    if !point_in_ring(lon, lat, &poly.outer) {
        return false;
    }
    !poly.holes.iter().any(|hole| point_in_ring(lon, lat, hole))
}

/// Projects a geographic polygon (outer + holes) into an `egui::Mesh` using precomputed
/// projection-invariant `earcutr` triangle indices (O(N) per frame, zero runtime triangulation).
#[must_use]
pub fn triangulate_polygon_mesh(
    poly: &GeoPolygon,
    camera: Camera2d,
    rect: Rect,
    fill: Color32,
) -> Option<Mesh> {
    if poly.outer.len() < 3 {
        return None;
    }
    let (cached, outer_norm, holes_norm) = match camera.projection {
        ProjectionMode::WebMercator => (
            poly.tri_merc.as_deref(),
            poly.outer_merc.as_slice(),
            poly.holes_merc.as_slice(),
        ),
        ProjectionMode::PlateCarree => (
            poly.tri_plate.as_deref(),
            poly.outer_plate.as_slice(),
            poly.holes_plate.as_slice(),
        ),
    };
    let indices = cached?;
    if indices.len() < 3 {
        return None;
    }
    let total_pts: usize = outer_norm.len() + holes_norm.iter().map(Vec::len).sum::<usize>();
    let mut mesh = Mesh::default();
    mesh.vertices.reserve(total_pts);
    for &[nx, ny] in outer_norm {
        mesh.colored_vertex(camera.project_norm_pt(rect, nx, ny), fill);
    }
    for hole in holes_norm {
        if hole.len() < 3 {
            continue;
        }
        for &[nx, ny] in hole {
            mesh.colored_vertex(camera.project_norm_pt(rect, nx, ny), fill);
        }
    }
    mesh.indices.extend_from_slice(indices);
    Some(mesh)
}

/// Builds an **inverted-mask** `egui::Mesh` covering `viewport_rect` with the given geographic
/// rings punched out as holes via `earcutr`. Used for `DimOutside` and `ClipInside` tile masking!
#[must_use]
pub fn build_inverted_mask_mesh(
    viewport_rect: Rect,
    hole_rings: &[&[[f64; 2]]],
    camera: Camera2d,
    fill: Color32,
) -> Option<Mesh> {
    if hole_rings.is_empty() {
        return None;
    }

    let min_step_sq = 1.6_f32 * 1.6_f32;
    let mut sampled_holes: Vec<Vec<Pos2>> = Vec::with_capacity(hole_rings.len());
    let mut holes_bbox = viewport_rect;

    for ring in hole_rings {
        if ring.len() < 3 {
            continue;
        }
        let mut sampled: Vec<Pos2> = Vec::with_capacity(ring.len().min(512));
        let mut last: Option<Pos2> = None;
        for &[lon, lat] in *ring {
            let p = camera.project(viewport_rect, lon, lat);
            if !p.x.is_finite() || !p.y.is_finite() {
                continue;
            }
            if let Some(prev) = last
                && (p - prev).length_sq() < min_step_sq
            {
                continue;
            }
            sampled.push(p);
            last = Some(p);
        }
        while sampled.len() >= 2
            && (sampled[sampled.len() - 1] - sampled[0]).length_sq() < min_step_sq
        {
            sampled.pop();
        }
        if sampled.len() < 3 {
            continue;
        }
        let area = screen_ring_signed_area(&sampled);
        if area.abs() < 9.0 {
            continue;
        }
        // Outer box is CW (positive signed area in Y-down screen space); force holes CCW (negative).
        if area > 0.0 {
            sampled.reverse();
        }
        for &p in &sampled {
            holes_bbox.extend_with(p);
        }
        sampled_holes.push(sampled);
    }

    if sampled_holes.is_empty() {
        return None;
    }

    // Expand outer rectangle to strictly enclose both viewport and every projected hole ring
    // (guarantees valid `earcutr` input even when zoomed inside a province/city; GPU clip_rect trims).
    let outer_rect = holes_bbox.expand(64.0);
    let outer = [
        pos2(outer_rect.left(), outer_rect.top()),
        pos2(outer_rect.right(), outer_rect.top()),
        pos2(outer_rect.right(), outer_rect.bottom()),
        pos2(outer_rect.left(), outer_rect.bottom()),
    ];

    let total_pts: usize = 4 + sampled_holes.iter().map(Vec::len).sum::<usize>();
    let mut flat = Vec::with_capacity(total_pts * 2);
    let mut screen_pts = Vec::with_capacity(total_pts);
    let mut hole_indices = Vec::with_capacity(sampled_holes.len());

    for p in outer {
        flat.push(f64::from(p.x));
        flat.push(f64::from(p.y));
        screen_pts.push(p);
    }

    for sampled in sampled_holes {
        hole_indices.push(screen_pts.len());
        for p in sampled {
            flat.push(f64::from(p.x));
            flat.push(f64::from(p.y));
            screen_pts.push(p);
        }
    }

    let indices = earcutr::earcut(&flat, &hole_indices, 2).ok()?;
    if indices.len() < 3 {
        return None;
    }
    let mut mesh = Mesh::default();
    mesh.vertices.reserve(screen_pts.len());
    for p in screen_pts {
        mesh.colored_vertex(p, fill);
    }
    mesh.indices
        .extend(indices.into_iter().filter_map(|i| u32::try_from(i).ok()));
    Some(mesh)
}

/// Built-in compact offline China silhouette used before `/api/map2d/geo/china` resolves.
#[must_use]
pub fn builtin_china_fallback() -> GeoCollection {
    let ring: Vec<[f64; 2]> = vec![
        [73.7, 39.4],
        [79.2, 42.1],
        [86.5, 48.2],
        [91.0, 47.0],
        [96.5, 42.8],
        [104.5, 41.8],
        [111.5, 45.0],
        [119.5, 49.5],
        [124.0, 53.2],
        [134.8, 48.2],
        [131.0, 43.2],
        [124.2, 40.0],
        [121.6, 38.9],
        [118.2, 39.1],
        [122.4, 37.3],
        [120.4, 35.9],
        [121.8, 31.2],
        [122.2, 29.8],
        [120.4, 27.2],
        [118.0, 24.4],
        [114.2, 22.3],
        [110.2, 20.1],
        [108.5, 21.6],
        [104.0, 22.6],
        [98.2, 24.2],
        [97.2, 28.2],
        [91.8, 27.8],
        [86.0, 28.0],
        [80.8, 30.8],
        [77.8, 35.4],
    ];
    let mut bounds = GeoBounds {
        min_lon: ring[0][0],
        min_lat: ring[0][1],
        max_lon: ring[0][0],
        max_lat: ring[0][1],
    };
    for &[lon, lat] in &ring {
        bounds.extend(lon, lat);
    }
    GeoCollection {
        dissolved_outer_rings: vec![ring.clone()],
        features: vec![GeoFeature {
            name: "中国".to_owned(),
            adcode: Some("100000".to_owned()),
            center: [104.2, 35.8],
            bounds,
            polygons: vec![GeoPolygon::new(ring, Vec::new())],
        }],
        bounds: Some(bounds),
    }
}

/// Built-in 4-region sample GeoJSON matching ShanHaiBi's `自定义地图` default silhouette
/// until the user uploads a local `.geojson` file or configures a `geoJsonUrl`.
#[must_use]
pub fn builtin_custom_sample() -> GeoCollection {
    let raw = r#"{
        "type": "FeatureCollection",
        "features": [
            {
                "type": "Feature",
                "properties": { "name": "北区", "adcode": "custom-1", "center": [103.5, 37.8] },
                "geometry": { "type": "Polygon", "coordinates": [[[101.0,36.2],[105.6,36.6],[106.1,39.4],[101.6,39.0],[101.0,36.2]]] }
            },
            {
                "type": "Feature",
                "properties": { "name": "东区", "adcode": "custom-2", "center": [108.0, 36.8] },
                "geometry": { "type": "Polygon", "coordinates": [[[105.6,36.6],[110.2,37.0],[110.8,39.8],[106.1,39.4],[105.6,36.6]]] }
            },
            {
                "type": "Feature",
                "properties": { "name": "西南区", "adcode": "custom-3", "center": [103.0, 34.4] },
                "geometry": { "type": "Polygon", "coordinates": [[[100.4,32.6],[105.0,33.0],[105.6,36.6],[101.0,36.2],[100.4,32.6]]] }
            },
            {
                "type": "Feature",
                "properties": { "name": "东南区", "adcode": "custom-4", "center": [107.6, 34.8] },
                "geometry": { "type": "Polygon", "coordinates": [[[105.0,33.0],[109.6,33.4],[110.2,37.0],[105.6,36.6],[105.0,33.0]]] }
            }
        ]
    }"#;
    GeoCollection::parse_json(raw).unwrap_or_else(|_| builtin_china_fallback())
}
