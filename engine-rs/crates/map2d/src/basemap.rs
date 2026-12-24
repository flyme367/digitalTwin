//! Local crisp vector basemap detail lines (`basemap-vectors.json`) and zoom-tiered Chinese
//! city / ocean / water labels (`basemap-labels.json`) with 4-way soft Halo rendering and AABB
//! collision culling.

use std::sync::Arc;

use digitaltwin_map2d_gis_worker::{
    RawBasemapLabel, RawBasemapLabels, RawBasemapLine, RawBasemapVectors, decode_basemap_labels,
    decode_basemap_vectors,
};
use egui::{
    Color32, FontId, Galley, Painter, Pos2, Rect, Shape, Stroke,
    epaint::{PathShape, TextShape},
    pos2, vec2,
};

use crate::{
    config::{MapTheme, ProjectionMode},
    paint_gis::{
        MIN_BORDER_STEP_PX, closed_ring_path_safe, screen_bbox_intersects, simplify_projected_ring,
        try_place_label,
    },
    proj::{Camera2d, GeoBounds, project_norm, snap_to_physical_px, y_scale_for},
    theme::ThemePalette,
};

/// One precomputed vector polyline (`admin1`, `rivers`, or `roads`).
#[derive(Debug, Clone)]
pub struct BasemapLine {
    /// Geographic bounding box for fast viewport culling.
    pub bounds: GeoBounds,
    /// Precomputed normalized Web Mercator bbox `[min_nx, min_ny, max_nx, max_ny]`.
    bounds_merc: [f64; 4],
    /// Natural Earth scalerank (`0` = highest priority, `6` = finest detail).
    pub sr: u8,
    /// Normalized Web Mercator vertices `[nx, ny]`.
    merc: Vec<[f64; 2]>,
    /// Original `[lon, lat]` vertices (used when projection is `PlateCarree`).
    raw: Vec<[f64; 2]>,
}

/// One precomputed vector lake polygon (`lakes`).
#[derive(Debug, Clone)]
pub struct BasemapLake {
    /// Geographic bounding box for fast viewport culling.
    pub bounds: GeoBounds,
    /// Precomputed normalized Web Mercator bbox `[min_nx, min_ny, max_nx, max_ny]`.
    bounds_merc: [f64; 4],
    /// Natural Earth scalerank.
    pub sr: u8,
    /// Exterior/interior rings normalized in Web Mercator space.
    rings_merc: Vec<Vec<[f64; 2]>>,
    /// Original rings in `[lon, lat]` (used when projection is `PlateCarree`).
    rings_raw: Vec<Vec<[f64; 2]>>,
}

/// Parsed local `basemap-vectors.json` dataset cached once on `Map2dRuntime`.
#[derive(Debug, Clone, Default)]
pub struct BasemapVectors {
    /// Global first-order administrative boundaries.
    pub admin1: Vec<BasemapLine>,
    /// Rivers & waterways.
    pub rivers: Vec<BasemapLine>,
    /// Lakes & inland waters.
    pub lakes: Vec<BasemapLake>,
    /// Major highway / road corridors.
    pub roads: Vec<BasemapLine>,
}

/// One precomputed label point from `basemap-labels.json`.
#[derive(Debug, Clone)]
pub struct BasemapLabel {
    /// Longitude (degrees).
    pub lon: f64,
    /// Latitude (degrees).
    pub lat: f64,
    /// Localized Chinese label name.
    pub name: String,
    /// Natural Earth scalerank (`0` = most important).
    pub sr: u8,
    /// Normalized Web Mercator position `[nx, ny]`.
    merc: [f64; 2],
}

/// Parsed local `basemap-labels.json` dataset cached once on `Map2dRuntime`.
#[derive(Debug, Clone, Default)]
pub struct BasemapLabels {
    /// World & neighboring city labels (`东京`, `首尔`, `河内`, etc.).
    pub places: Vec<BasemapLabel>,
    /// Ocean, sea, bay, and strait labels (`南海`, `东海`, `黄海`, `渤海`, etc.).
    pub marine: Vec<BasemapLabel>,
}

fn viewport_norm_bounds(camera: Camera2d, rect: Rect) -> [f64; 4] {
    let world = camera.world_px().max(1.0);
    let world_y = world * y_scale_for(camera.projection);
    let [cx, cy] = project_norm(camera.lon, camera.lat, camera.projection);
    let pad_x = f64::from(rect.width() * 0.5 + 8.0) / world;
    let pad_y = f64::from(rect.height() * 0.5 + 8.0) / world_y;
    [cx - pad_x, cy - pad_y, cx + pad_x, cy + pad_y]
}

#[inline]
fn norm_bbox_intersects(b: [f64; 4], vp: [f64; 4]) -> bool {
    b[2] >= vp[0] && b[0] <= vp[2] && b[3] >= vp[1] && b[1] <= vp[3]
}

impl BasemapVectors {
    fn from_raw(raw: RawBasemapVectors) -> Self {
        let map_line = |l: RawBasemapLine| BasemapLine {
            bounds: GeoBounds {
                min_lon: l.bounds.min_lon,
                min_lat: l.bounds.min_lat,
                max_lon: l.bounds.max_lon,
                max_lat: l.bounds.max_lat,
            },
            bounds_merc: l.bounds_merc,
            sr: l.sr,
            merc: l.merc,
            raw: l.raw,
        };
        Self {
            admin1: raw.admin1.into_iter().map(map_line).collect(),
            rivers: raw.rivers.into_iter().map(map_line).collect(),
            lakes: raw
                .lakes
                .into_iter()
                .map(|lk| BasemapLake {
                    bounds: GeoBounds {
                        min_lon: lk.bounds.min_lon,
                        min_lat: lk.bounds.min_lat,
                        max_lon: lk.bounds.max_lon,
                        max_lat: lk.bounds.max_lat,
                    },
                    bounds_merc: lk.bounds_merc,
                    sr: lk.sr,
                    rings_merc: lk.rings_merc,
                    rings_raw: lk.rings_raw,
                })
                .collect(),
            roads: raw.roads.into_iter().map(map_line).collect(),
        }
    }

    /// Decodes precomputed vector basemap layers from a `DTV1` binary buffer produced by
    /// `map2d_gis_worker` without main-thread JSON parsing or projection trig.
    ///
    /// # Errors
    /// Returns an error string when binary decoding fails.
    pub fn from_binary(bytes: &[u8]) -> Result<Self, String> {
        decode_basemap_vectors(bytes).map(Self::from_raw)
    }

    /// Parses `basemap-vectors.json` payload into normalized vector layers.
    ///
    /// # Errors
    /// Returns an error string when JSON parsing fails.
    pub fn parse_json(json: &str) -> Result<Self, String> {
        RawBasemapVectors::parse_json(json).map(Self::from_raw)
    }

    /// Total number of parsed vector line/lake features.
    #[must_use]
    pub fn feature_count(&self) -> usize {
        self.admin1.len() + self.rivers.len() + self.lakes.len() + self.roads.len()
    }
}

impl BasemapLabels {
    fn from_raw(raw: RawBasemapLabels) -> Self {
        let map_lbl = |l: RawBasemapLabel| BasemapLabel {
            lon: l.lon,
            lat: l.lat,
            name: l.name,
            sr: l.sr,
            merc: l.merc,
        };
        Self {
            places: raw.places.into_iter().map(map_lbl).collect(),
            marine: raw.marine.into_iter().map(map_lbl).collect(),
        }
    }

    /// Decodes precomputed scalerank-sorted labels from a `DTL1` binary buffer produced by
    /// `map2d_gis_worker`.
    ///
    /// # Errors
    /// Returns an error string when binary decoding fails.
    pub fn from_binary(bytes: &[u8]) -> Result<Self, String> {
        decode_basemap_labels(bytes).map(Self::from_raw)
    }

    /// Parses `basemap-labels.json` payload and sorts entries by priority (`sr` ascending).
    ///
    /// # Errors
    /// Returns an error string when JSON parsing fails.
    pub fn parse_json(json: &str) -> Result<Self, String> {
        RawBasemapLabels::parse_json(json).map(Self::from_raw)
    }

    /// Total number of parsed place + marine labels.
    #[must_use]
    pub fn label_count(&self) -> usize {
        self.places.len() + self.marine.len()
    }
}

/// Returns the maximum Natural Earth `sr` rank shown for city places at `zoom`.
#[must_use]
pub fn max_place_sr_for_zoom(zoom: f64) -> u8 {
    if zoom < 2.2 {
        0
    } else if zoom < 3.4 {
        1
    } else if zoom < 4.6 {
        2
    } else if zoom < 5.8 {
        3
    } else if zoom < 7.2 {
        4
    } else {
        6
    }
}

/// Returns the maximum Natural Earth `sr` rank shown for marine/ocean labels at `zoom`.
#[must_use]
pub fn max_marine_sr_for_zoom(zoom: f64) -> u8 {
    if zoom < 2.5 {
        1
    } else if zoom < 4.0 {
        2
    } else if zoom < 4.8 {
        3
    } else {
        4
    }
}

/// Returns the maximum road scalerank shown at `zoom` (`None` hides roads when zoomed far out).
#[must_use]
pub fn max_road_sr_for_zoom(zoom: f64) -> Option<u8> {
    if zoom >= 7.2 {
        Some(5)
    } else if zoom >= 5.8 {
        Some(4)
    } else if zoom >= 4.5 {
        Some(3)
    } else {
        None
    }
}

/// Returns the maximum river scalerank shown at `zoom` (`None` hides rivers when zoomed far out).
#[must_use]
pub fn max_river_sr_for_zoom(zoom: f64) -> Option<u8> {
    if zoom >= 5.8 {
        Some(6)
    } else if zoom >= 4.0 {
        Some(3)
    } else if zoom >= 2.5 {
        Some(1)
    } else {
        None
    }
}

fn project_line_into(out: &mut Vec<Pos2>, line: &BasemapLine, camera: Camera2d, rect: Rect) {
    out.clear();
    if camera.projection == ProjectionMode::WebMercator {
        out.reserve(line.merc.len());
        for &[nx, ny] in &line.merc {
            out.push(camera.project_norm_pt(rect, nx, ny));
        }
    } else {
        out.reserve(line.raw.len());
        for &[lon, lat] in &line.raw {
            out.push(camera.project(rect, lon, lat));
        }
    }
}

/// Draws crisp vector basemap detail lines (`lakes`, `rivers`, `admin1`, `roads`) scaled by zoom.
pub fn paint_basemap_vectors(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    vectors: &BasemapVectors,
    theme: MapTheme,
    tiles_drawn: bool,
) {
    let is_dark = theme.is_dark();
    let water_col = match theme {
        MapTheme::BlackGold => {
            Color32::from_rgba_unmultiplied(120, 96, 48, if tiles_drawn { 82 } else { 155 })
        }
        MapTheme::BlueBlack | MapTheme::DarkBlue => {
            Color32::from_rgba_unmultiplied(56, 189, 248, if tiles_drawn { 72 } else { 145 })
        }
        MapTheme::Satellite => {
            Color32::from_rgba_unmultiplied(125, 211, 252, if tiles_drawn { 64 } else { 120 })
        }
        MapTheme::GrassGreen => {
            Color32::from_rgba_unmultiplied(34, 139, 148, if tiles_drawn { 85 } else { 150 })
        }
        MapTheme::LightBlue | MapTheme::Basic => {
            Color32::from_rgba_unmultiplied(59, 130, 246, if tiles_drawn { 80 } else { 145 })
        }
    };
    let road_col = match theme {
        MapTheme::BlackGold => {
            Color32::from_rgba_unmultiplied(234, 179, 8, if tiles_drawn { 112 } else { 170 })
        }
        MapTheme::BlueBlack | MapTheme::DarkBlue => {
            Color32::from_rgba_unmultiplied(103, 212, 255, if tiles_drawn { 88 } else { 145 })
        }
        MapTheme::Satellite => {
            Color32::from_rgba_unmultiplied(253, 224, 71, if tiles_drawn { 92 } else { 140 })
        }
        MapTheme::GrassGreen => {
            Color32::from_rgba_unmultiplied(21, 128, 61, if tiles_drawn { 95 } else { 145 })
        }
        MapTheme::LightBlue | MapTheme::Basic => {
            Color32::from_rgba_unmultiplied(100, 116, 139, if tiles_drawn { 105 } else { 150 })
        }
    };
    let admin1_col = if is_dark {
        Color32::from_rgba_unmultiplied(148, 184, 224, if tiles_drawn { 55 } else { 96 })
    } else {
        Color32::from_rgba_unmultiplied(71, 85, 105, if tiles_drawn { 64 } else { 105 })
    };

    let mut buf: Vec<Pos2> = Vec::with_capacity(256);
    let is_merc = camera.projection == ProjectionMode::WebMercator;
    let vp_merc = viewport_norm_bounds(camera, rect);
    let line_visible = |bounds: GeoBounds, bounds_merc: [f64; 4]| -> bool {
        if is_merc {
            norm_bbox_intersects(bounds_merc, vp_merc)
        } else {
            screen_bbox_intersects(bounds, camera, rect)
        }
    };

    // Lakes shoreline (skip solid lake fill over live satellite/raster tiles to keep imagery crisp).
    let max_lake_sr = if camera.zoom >= 4.5 {
        6
    } else if camera.zoom >= 2.5 {
        2
    } else {
        0
    };
    if max_lake_sr > 0 {
        let lake_stroke = Stroke::new(0.75, water_col);
        for lake in &vectors.lakes {
            if lake.sr > max_lake_sr || !line_visible(lake.bounds, lake.bounds_merc) {
                continue;
            }
            if is_merc {
                for ring in &lake.rings_merc {
                    buf.clear();
                    for &[nx, ny] in ring {
                        buf.push(camera.project_norm_pt(rect, nx, ny));
                    }
                    let pts = simplify_projected_ring(&buf, MIN_BORDER_STEP_PX);
                    if pts.len() >= 3 {
                        painter.add(Shape::Path(closed_ring_path_safe(&pts, lake_stroke)));
                    }
                }
            } else {
                for ring in &lake.rings_raw {
                    buf.clear();
                    for &[lon, lat] in ring {
                        buf.push(camera.project(rect, lon, lat));
                    }
                    let pts = simplify_projected_ring(&buf, MIN_BORDER_STEP_PX);
                    if pts.len() >= 3 {
                        painter.add(Shape::Path(closed_ring_path_safe(&pts, lake_stroke)));
                    }
                }
            }
        }
    }

    // Rivers.
    if let Some(max_sr) = max_river_sr_for_zoom(camera.zoom) {
        let river_w = ((camera.zoom - 3.0) * 0.14 + 0.75).clamp(0.75, 1.55) as f32;
        let river_stroke = Stroke::new(river_w, water_col);
        for river in &vectors.rivers {
            if river.sr > max_sr || !line_visible(river.bounds, river.bounds_merc) {
                continue;
            }
            project_line_into(&mut buf, river, camera, rect);
            let pts = simplify_projected_ring(&buf, MIN_BORDER_STEP_PX);
            if pts.len() >= 2 {
                painter.add(Shape::Path(PathShape::line(pts, river_stroke)));
            }
        }
    }

    // Secondary admin1 borders outside or supplementing national layer at mid/high zoom.
    if camera.zoom >= 4.2 {
        let admin_stroke = Stroke::new(0.65, admin1_col);
        for line in &vectors.admin1 {
            if !line_visible(line.bounds, line.bounds_merc) {
                continue;
            }
            project_line_into(&mut buf, line, camera, rect);
            let pts = simplify_projected_ring(&buf, MIN_BORDER_STEP_PX);
            if pts.len() >= 2 {
                painter.add(Shape::Path(PathShape::line(pts, admin_stroke)));
            }
        }
    }

    // Major roads / highways.
    if let Some(max_sr) = max_road_sr_for_zoom(camera.zoom) {
        let road_w = ((camera.zoom - 4.0) * 0.16 + 0.65).clamp(0.65, 1.45) as f32;
        let road_stroke = Stroke::new(road_w, road_col);
        for road in &vectors.roads {
            if road.sr > max_sr || !line_visible(road.bounds, road.bounds_merc) {
                continue;
            }
            project_line_into(&mut buf, road, camera, rect);
            let pts = simplify_projected_ring(&buf, MIN_BORDER_STEP_PX);
            if pts.len() >= 2 {
                painter.add(Shape::Path(PathShape::line(pts, road_stroke)));
            }
        }
    }
}

/// Renders an already-shaped `galley` centered at `center` with a crisp **4-way soft Halo stroke**
/// snapped to physical pixels, reusing the single shaped galley across all 5 draw calls.
pub fn paint_galley_with_halo(
    painter: &Painter,
    center: Pos2,
    galley: Arc<Galley>,
    halo: Color32,
    halo_radius_px: f32,
) -> Rect {
    let ppp = painter.ctx().pixels_per_point();
    let size = galley.size();
    let top_left = pos2(
        snap_to_physical_px(center.x - size.x * 0.5, ppp),
        snap_to_physical_px(center.y - size.y * 0.5, ppp),
    );
    let r = (halo_radius_px.max(0.5) * ppp).round().max(1.0) / ppp;
    let offsets = [vec2(-r, 0.0), vec2(r, 0.0), vec2(0.0, -r), vec2(0.0, r)];
    let halo_col = halo.gamma_multiply(0.86);
    for off in offsets {
        painter.add(Shape::Text(
            TextShape::new(top_left + off, galley.clone(), halo_col)
                .with_override_text_color(halo_col),
        ));
    }
    painter.add(Shape::Text(TextShape::new(
        top_left,
        galley,
        Color32::PLACEHOLDER,
    )));
    Rect::from_min_size(top_left, size)
}

/// Renders `text` centered at `center` with a crisp **4-way soft Halo stroke** snapped to physical pixels.
/// Returns the laid-out label bounding box (without padding) so callers can reuse collision tracking.
pub fn paint_text_with_halo(
    painter: &Painter,
    center: Pos2,
    text: &str,
    font: FontId,
    fg: Color32,
    halo: Color32,
    halo_radius_px: f32,
) -> Rect {
    let galley = painter.layout_no_wrap(text.to_owned(), font, fg);
    paint_galley_with_halo(painter, center, galley, halo, halo_radius_px)
}

/// Draws zoom-tiered Chinese city and ocean/marine labels from `basemap-labels.json` using
/// shared AABB collision culling so zero labels overlap.
pub fn paint_basemap_labels(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    labels: &BasemapLabels,
    palette: ThemePalette,
    theme: MapTheme,
    placed_labels: &mut Vec<Rect>,
) {
    if rect.width() < 220.0 || rect.height() < 150.0 {
        return;
    }
    let safe_rect = rect.shrink(14.0);
    let clip_rect = rect.shrink(4.0);
    let max_place_sr = max_place_sr_for_zoom(camera.zoom);
    let max_marine_sr = max_marine_sr_for_zoom(camera.zoom);

    let place_font = FontId::proportional(if camera.zoom >= 6.0 { 11.0 } else { 10.0 });
    let place_fg = palette.label_text.gamma_multiply(0.92);
    for place in &labels.places {
        if place.sr > max_place_sr {
            break; // sorted ascending by `sr`
        }
        let sp = if camera.projection == ProjectionMode::WebMercator {
            camera.project_norm_pt(rect, place.merc[0], place.merc[1])
        } else {
            camera.project(rect, place.lon, place.lat)
        };
        if !safe_rect.contains(sp) {
            continue;
        }
        let galley = painter.layout_no_wrap(place.name.clone(), place_font.clone(), place_fg);
        let candidate = Rect::from_center_size(sp, galley.size() + vec2(8.0, 4.0));
        if !clip_rect.contains_rect(candidate) || !try_place_label(placed_labels, candidate) {
            continue;
        }
        paint_galley_with_halo(painter, sp, galley, palette.label_shadow, 1.0);
    }

    let marine_font = FontId::proportional(if camera.zoom >= 4.5 { 11.5 } else { 10.5 });
    let marine_fg = if theme.is_dark() {
        match theme {
            MapTheme::BlackGold => Color32::from_rgba_unmultiplied(212, 184, 118, 178),
            _ => Color32::from_rgba_unmultiplied(125, 211, 252, 175),
        }
    } else {
        Color32::from_rgba_unmultiplied(3, 105, 161, 185)
    };
    for sea in &labels.marine {
        if sea.sr > max_marine_sr {
            break; // sorted ascending by `sr`
        }
        let sp = if camera.projection == ProjectionMode::WebMercator {
            camera.project_norm_pt(rect, sea.merc[0], sea.merc[1])
        } else {
            camera.project(rect, sea.lon, sea.lat)
        };
        if !safe_rect.contains(sp) {
            continue;
        }
        let galley = painter.layout_no_wrap(sea.name.clone(), marine_font.clone(), marine_fg);
        let candidate = Rect::from_center_size(sp, galley.size() + vec2(10.0, 6.0));
        if !clip_rect.contains_rect(candidate) || !try_place_label(placed_labels, candidate) {
            continue;
        }
        paint_galley_with_halo(painter, sp, galley, palette.label_shadow, 1.0);
    }
}
