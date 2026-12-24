//! Pure-egui rendering for the 7 ShanHaiBi GIS tile maps (`satellite`, `basic`, `blackgold`,
//! `blueblack`, `grassgreen`, `lightblue`, `darkblue`), with real tile pyramids, `earcutr`
//! inverted-mask clipping, 3D outer contour sidewalls, South China Sea inset, scale bar, and
//! drill-down navigation HUD.

use rustc_hash::FxHashMap;

use egui::{
    Align2, Color32, FontId, Painter, Pos2, Rect, Shape, Stroke, StrokeKind, TextureId,
    epaint::PathShape, pos2, vec2,
};

use crate::{
    basemap::{self, BasemapLabels, BasemapVectors, paint_galley_with_halo},
    config::{MapTheme, RegionScope, TileMaskMode, WhaleMap2dConfig},
    geojson::{GeoCollection, GeoFeature, build_inverted_mask_mesh, triangulate_polygon_mesh},
    heatmap::{HeatmapCache, HeatmapParams, paint_heatmap},
    measure::paint_measure,
    military::paint_military_plots,
    mvt::{MvtTileCache, paint_mvt_tile},
    paint_outline::{
        match_sorted_choropleth_range, paint_styled_closed_ring, sorted_choropleth_ranges,
    },
    plotting::{HitElement, HitMarker, paint_plotting_layers},
    proj::{Camera2d, GeoBounds},
    theme::{ThemePalette, parse_css_color},
    tiles::{
        TileKeyScratch, TileLruCache, TileRequest, expand_tile_url_hidpi, prefers_2x_raster_tiles,
        upstream_max_zoom,
    },
    weather::{
        paint_weather_heatmap_with_samples, paint_weather_isoline_with_samples,
        paint_weather_wave_with_samples,
    },
    wind_field::{WindFieldParams, WindFieldState, paint_wind_field},
};

/// Minimum screen-space delta (px) between consecutive projected border vertices.
pub(crate) const MIN_BORDER_STEP_PX: f32 = 1.5;

/// Returns whether a feature's geographic bounds project to a rect intersecting `viewport`.
#[inline]
pub(crate) fn screen_bbox_intersects(bounds: GeoBounds, camera: Camera2d, viewport: Rect) -> bool {
    let nw = camera.project(viewport, bounds.min_lon, bounds.max_lat);
    let se = camera.project(viewport, bounds.max_lon, bounds.min_lat);
    let screen_rect = Rect::from_two_pos(nw, se);
    viewport.expand(8.0).intersects(screen_rect)
}

/// Computes projected screen-space bounding-box area for descending label priority sorting.
#[inline]
pub(crate) fn feature_bbox_area_px(feat: &GeoFeature, camera: Camera2d, viewport: Rect) -> f32 {
    let nw = camera.project(viewport, feat.bounds.min_lon, feat.bounds.max_lat);
    let se = camera.project(viewport, feat.bounds.max_lon, feat.bounds.min_lat);
    ((se.x - nw.x).abs() * (se.y - nw.y).abs()).max(0.0)
}

/// Projects precomputed normalized polygon ring coordinates into `out` (reusable scratch buffer)
/// using linear math only (zero per-frame trig).
#[inline]
pub(crate) fn project_norm_ring_into(
    out: &mut Vec<Pos2>,
    norm: &[[f64; 2]],
    camera: Camera2d,
    viewport: Rect,
) {
    out.clear();
    out.reserve(norm.len());
    for &[nx, ny] in norm {
        out.push(camera.project_norm_pt(viewport, nx, ny));
    }
}

/// Simplifies an already-projected polygon ring by skipping consecutive sub-pixel vertices (`< min_step_px`).
pub(crate) fn simplify_projected_ring(projected: &[Pos2], min_step_px: f32) -> Vec<Pos2> {
    let mut pts = Vec::with_capacity(projected.len().min(512));
    let min_d2 = min_step_px * min_step_px;
    let mut last: Option<Pos2> = None;
    for &p in projected {
        if let Some(prev) = last
            && (p - prev).length_sq() < min_d2
        {
            continue;
        }
        pts.push(p);
        last = Some(p);
    }
    while pts.len() >= 2 && (pts[pts.len() - 1] - pts[0]).length_sq() <= 1e-4 {
        pts.pop();
    }
    pts
}

/// Checks AABB label overlap against previously placed labels and records `candidate` if free.
pub(crate) fn try_place_label(placed: &mut Vec<Rect>, candidate: Rect) -> bool {
    if placed.iter().any(|r| r.intersects(candidate)) {
        return false;
    }
    placed.push(candidate);
    true
}

/// Collects contiguous outer frontier/coastline runs from an already-projected ring and
/// `outer_edges` mask, avoiding redundant vertex projection across glow and crisp border passes.
pub(crate) fn collect_outer_border_runs(
    projected: &[Pos2],
    outer_edges: &[bool],
    min_step_px: f32,
) -> Vec<Vec<Pos2>> {
    let n = projected.len();
    let mut runs = Vec::new();
    if n < 3 || outer_edges.len() != n {
        return runs;
    }
    let min_d2 = min_step_px * min_step_px;
    let mut i = 0usize;
    while i < n {
        if !outer_edges[i] {
            i += 1;
            continue;
        }
        let mut run = Vec::with_capacity(32);
        let start = projected[i];
        run.push(start);
        let mut last = start;
        let mut end_idx = (i + 1) % n;
        let mut last_pushed_idx = i;
        while i < n && outer_edges[i] {
            end_idx = (i + 1) % n;
            let p = projected[end_idx];
            if (p - last).length_sq() >= min_d2 {
                run.push(p);
                last = p;
                last_pushed_idx = end_idx;
            }
            i += 1;
        }
        if last_pushed_idx != end_idx {
            run.push(projected[end_idx]);
        }
        if run.len() >= 2 {
            runs.push(run);
        }
    }
    runs
}

/// Returns `true` when any interior corner of a closed ring is sharper than 90°, matching
/// `epaint::Path::add_line_loop`'s normal carry-forward across zero-length edges.
fn ring_has_sharp_corner(pts: &[Pos2]) -> bool {
    let n = pts.len();
    if n < 3 {
        return true;
    }
    let mut n0 = egui::Vec2::ZERO;
    for i in (0..n).rev() {
        let candidate = (pts[(i + 1) % n] - pts[i]).normalized().rot90();
        if candidate != egui::Vec2::ZERO {
            n0 = candidate;
            break;
        }
    }
    if n0 == egui::Vec2::ZERO {
        return true;
    }
    for i in 0..n {
        let n1 = (pts[(i + 1) % n] - pts[i]).normalized().rot90();
        if n1 == egui::Vec2::ZERO {
            continue;
        }
        if ((n0 + n1) * 0.5).length_sq() < 0.5 {
            return true;
        }
        n0 = n1;
    }
    false
}

/// Builds a closed ring stroke path, switching to a closed-endpoint open polyline when any corner
/// is sharper than 90° so `epaint::add_line_loop` cannot emit unbounded miter spikes.
pub(crate) fn closed_ring_path_safe(pts: &[Pos2], stroke: Stroke) -> PathShape {
    if ring_has_sharp_corner(pts) {
        let mut open = Vec::with_capacity(pts.len() + 1);
        for &p in pts {
            if open
                .last()
                .is_none_or(|prev: &Pos2| (p - *prev).length_sq() > 1e-4)
            {
                open.push(p);
            }
        }
        if let Some(&first) = open.first()
            && open
                .last()
                .is_some_and(|last| (*last - first).length_sq() > 1e-4)
        {
            open.push(first);
        }
        if open.len() == 1 {
            open.push(open[0]);
        }
        PathShape::line(open, stroke)
    } else {
        PathShape::closed_line(pts.to_vec(), stroke)
    }
}

/// Computes cumulative Euclidean arc lengths along `pts`.
fn polyline_cum_lengths(pts: &[Pos2]) -> Vec<f32> {
    let mut lens = Vec::with_capacity(pts.len());
    lens.push(0.0);
    for w in pts.windows(2) {
        lens.push(lens[lens.len() - 1] + (w[1] - w[0]).length());
    }
    lens
}

/// Samples a polyline at normalized arc-length parameter `t` in `[0.0, 1.0]`.
fn sample_polyline_arc(pts: &[Pos2], cum_lens: &[f32], t: f32) -> Pos2 {
    let total = *cum_lens.last().unwrap_or(&0.0);
    if total <= f32::EPSILON || pts.len() < 2 {
        return pts[0];
    }
    let target = t.clamp(0.0, 1.0) * total;
    for i in 1..cum_lens.len() {
        if cum_lens[i] >= target {
            let seg = cum_lens[i] - cum_lens[i - 1];
            let u = if seg <= f32::EPSILON {
                0.0
            } else {
                (target - cum_lens[i - 1]) / seg
            };
            return pts[i - 1].lerp(pts[i], u);
        }
    }
    pts[pts.len() - 1]
}

/// Draws `100000_JD` nine-dash capsule rings along their medial centerline as single crisp thin
/// `line_segment` dashes (zero miter joins, zero hollow double-walls at high zoom, zero overdraw).
fn paint_jd_dash_segments(painter: &Painter, ring: &[Pos2], stroke: Stroke) {
    let n = ring.len();
    if n < 2 {
        return;
    }
    let (mut idx_a, mut idx_b, mut max_d2) = (0usize, 0usize, 0.0_f32);
    for a in 0..n {
        for b in (a + 1)..n {
            let d2 = (ring[b] - ring[a]).length_sq();
            if d2 > max_d2 {
                max_d2 = d2;
                idx_a = a;
                idx_b = b;
            }
        }
    }
    let chord = max_d2.sqrt();
    if chord < 1.0 {
        return;
    }
    let mut side1 = Vec::with_capacity((idx_b - idx_a) + 1);
    side1.extend_from_slice(&ring[idx_a..=idx_b]);
    let len2 = (n - idx_b) + idx_a + 1;
    let mut side2 = Vec::with_capacity(len2);
    for step in 0..len2 {
        side2.push(ring[(idx_a + n - step) % n]);
    }
    let cum1 = polyline_cum_lengths(&side1);
    let cum2 = polyline_cum_lengths(&side2);
    let steps = ((chord / 6.0).ceil() as usize).clamp(1, 8);
    let mut prev = ring[idx_a];
    for s in 1..steps {
        let t = s as f32 / steps as f32;
        let p1 = sample_polyline_arc(&side1, &cum1, t);
        let p2 = sample_polyline_arc(&side2, &cum2, t);
        let mid = p1.lerp(p2, 0.5);
        if (mid - prev).length_sq() >= 0.25 {
            painter.line_segment([prev, mid], stroke);
            prev = mid;
        }
    }
    let end = ring[idx_b];
    if (end - prev).length_sq() >= 0.25 {
        painter.line_segment([prev, end], stroke);
    }
}

/// Draws a 3-layer soft gradient outer bloom glow along a polyline or closed polygon ring.
pub(crate) fn paint_outer_glow_3layer(
    painter: &Painter,
    pts: &[Pos2],
    closed: bool,
    glow_color: Color32,
    zoom_scale: f32,
) {
    for (width, alpha) in [
        (8.0 * zoom_scale, 0.08_f32),
        (4.6 * zoom_scale, 0.16_f32),
        (2.4 * zoom_scale, 0.30_f32),
    ] {
        let stroke = Stroke::new(width, glow_color.gamma_multiply(alpha));
        let shape = if closed {
            closed_ring_path_safe(pts, stroke)
        } else {
            PathShape::line(pts.to_vec(), stroke)
        };
        painter.add(Shape::Path(shape));
    }
}

/// Draws a subtle 2-step pseudo-3D bottom bevel thickness shadow along an outer contour run.
pub(crate) fn paint_bevel_shadow_run(
    painter: &Painter,
    pts: &[Pos2],
    closed: bool,
    zoom_scale: f32,
    bevel_rgb: (u8, u8, u8),
) {
    for (dy, width, alpha) in [
        (5.5 * zoom_scale, 3.6 * zoom_scale, 75u8),
        (2.6 * zoom_scale, 2.2 * zoom_scale, 130u8),
    ] {
        let shifted: Vec<Pos2> = pts.iter().map(|p| *p + vec2(0.0, dy)).collect();
        let stroke = Stroke::new(
            width,
            Color32::from_rgba_unmultiplied(bevel_rgb.0, bevel_rgb.1, bevel_rgb.2, alpha),
        );
        let shape = if closed {
            closed_ring_path_safe(&shifted, stroke)
        } else {
            PathShape::line(shifted, stroke)
        };
        painter.add(Shape::Path(shape));
    }
}

/// Draws the complete GIS tile map widget inside `rect`.
#[allow(clippy::too_many_arguments)]
pub fn paint_gis_map(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    cfg: &WhaleMap2dConfig,
    layer_id: &str,
    tile_cache: &mut TileLruCache,
    tile_requests: &mut Vec<TileRequest>,
    heatmap_cache: &mut HeatmapCache,
    wind_state: &mut WindFieldState,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    mvt_cache: Option<&MvtTileCache>,
    icon_requests: &mut dyn FnMut(&str),
    base_geo: Option<&GeoCollection>,
    active_geo: Option<&GeoCollection>,
    overlay_geo: Option<&GeoCollection>,
    wfs_geo: Option<&GeoCollection>,
    basemap_vectors: Option<&BasemapVectors>,
    basemap_labels: Option<&BasemapLabels>,
    elapsed_sec: f64,
    pointer: Option<Pos2>,
    clicked: bool,
    hovered_region: &mut Option<String>,
    selected_region: &Option<String>,
    hovered_marker: &mut Option<String>,
    selected_marker: &Option<String>,
    hovered_element: &mut Option<String>,
    selected_element: &Option<String>,
    can_drill_back: bool,
    tween_target_camera: Option<Camera2d>,
) -> GisPaintOutcome {
    let palette = ThemePalette::for_theme(cfg.theme);
    let mut outcome = GisPaintOutcome::default();

    // 1. Ocean background + subtle graticule grid (crisper grid emphasis in `"svg"`/`"vector"` render mode).
    let is_vector_render = cfg.outline.render_mode.eq_ignore_ascii_case("svg")
        || cfg.outline.render_mode.eq_ignore_ascii_case("vector");
    painter.rect_filled(rect, 0.0, palette.ocean);
    let grid_col = if is_vector_render {
        palette.grid.gamma_multiply(1.35)
    } else {
        palette.grid
    };
    draw_graticule(painter, rect, camera, grid_col);

    // 2. Raster imagery tile pyramid (HiDPI supersampled, physical-pixel snapped, LRU ≤ 256).
    let is_hidden = |group: &str| cfg.hidden_groups.iter().any(|g| g == group);
    let ppp = painter.ctx().pixels_per_point();
    let imagery_zoom_ok =
        camera.zoom >= cfg.imagery_min_zoom && camera.zoom <= cfg.imagery_max_zoom;
    let draw_imagery_enabled = cfg.show_imagery && imagery_zoom_ok && !is_hidden("imagery");
    let admin_above_plotting = cfg.admin_z_index > 300;
    let imagery_above_admin = cfg.imagery_z_index > cfg.admin_z_index;
    let imagery_above_plotting = cfg.imagery_z_index > 300;

    let paint_imagery_pass = |tile_cache: &mut TileLruCache,
                              tile_requests: &mut Vec<TileRequest>|
     -> bool {
        if !draw_imagery_enabled {
            return false;
        }
        let mut drew_any = false;
        let max_z = (cfg.max_zoom.ceil().clamp(0.0, 18.0) as u8).min(upstream_max_zoom(cfg));
        let min_z = cfg.min_zoom.floor().clamp(0.0, f64::from(max_z)) as u8;
        let base_res = if cfg.render_resolution.is_finite() && cfg.render_resolution > 0.0 {
            cfg.render_resolution.clamp(0.10, 2.0)
        } else {
            1.0
        };
        let eff_res = if prefers_2x_raster_tiles(cfg, ppp) {
            // Mapbox `@2x` tiles already carry 2x pixels per tile, so halve the extra zoom boost.
            (base_res * 0.5).max(0.10)
        } else {
            base_res
        };
        let (z, tiles) = camera.visible_tiles_hidpi(rect, min_z, max_z, ppp, eff_res);
        let tile_tint = Color32::from_white_alpha((cfg.tile_opacity.clamp(0.0, 1.0) * 255.0) as u8);
        let zoom_tweening =
            tween_target_camera.is_some_and(|target| (target.zoom - camera.zoom).abs() > 0.35);

        let mut key_scratch = TileKeyScratch::new(cfg);
        let mut key_buf = String::with_capacity(64);

        for (tx, ty, tile_rect) in tiles {
            if !rect.intersects(tile_rect) {
                continue;
            }
            key_scratch.write_key(&mut key_buf, cfg, z, tx, ty, ppp);
            if let Some(mvt_tile) = mvt_cache.and_then(|c| c.get(key_buf.as_str())) {
                paint_mvt_tile(painter, tile_rect, mvt_tile, cfg.theme);
                drew_any = true;
                continue;
            }
            let cached_key = tile_cache.get_key(z, tx, ty);
            if cached_key == Some(key_buf.as_str())
                && let Some((tex_id, _)) = textures.get(key_buf.as_str())
            {
                let uv = Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0));
                painter.image(*tex_id, tile_rect, uv, tile_tint);
                drew_any = true;
                continue;
            }
            let stale_tex = cached_key.and_then(|stale_key| textures.get(stale_key).copied());

            if let Some((tex_id, _)) = textures.get(key_buf.as_str()) {
                tile_cache.record_loaded(z, tx, ty, key_buf.clone());
                painter.image(
                    *tex_id,
                    tile_rect,
                    Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0)),
                    tile_tint,
                );
                drew_any = true;
                continue;
            }

            // Use a stale variant (`1x` vs `@2x`) or ancestor tile while the exact HiDPI tile loads.
            if let Some((tex_id, _)) = stale_tex {
                let uv = Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0));
                painter.image(tex_id, tile_rect, uv, tile_tint);
                drew_any = true;
            } else if let Some((parent_id, parent_uv)) =
                tile_cache.find_parent_texture(z, tx, ty, textures)
            {
                painter.image(parent_id, tile_rect, parent_uv, tile_tint);
                drew_any = true;
            }

            // Skip intermediate zoom-level tile HTTP storms while flying to a distant target zoom.
            if !zoom_tweening && tile_cache.should_request(&key_buf) {
                tile_requests.push(TileRequest {
                    layer_id: layer_id.to_owned(),
                    key: key_buf.clone(),
                    url: expand_tile_url_hidpi(cfg, z, tx, ty, ppp),
                    preset: cfg.theme.api_slug().to_owned(),
                    z,
                    x: tx,
                    y: ty,
                });
            }
        }

        // Prefetch the destination LOD tiles immediately when a drill/fly-to zoom tween starts
        // so high-resolution satellite/road tiles arrive by the time the 500ms tween settles.
        if zoom_tweening && let Some(target_cam) = tween_target_camera {
            let (tz, target_tiles) =
                target_cam.visible_tiles_hidpi(rect, min_z, max_z, ppp, eff_res);
            for (tx, ty, tile_rect) in target_tiles {
                if !rect.intersects(tile_rect) {
                    continue;
                }
                key_scratch.write_key(&mut key_buf, cfg, tz, tx, ty, ppp);
                if textures.contains_key(key_buf.as_str()) {
                    tile_cache.record_loaded(tz, tx, ty, key_buf.clone());
                    continue;
                }
                if tile_cache.should_request(&key_buf) {
                    tile_requests.push(TileRequest {
                        layer_id: layer_id.to_owned(),
                        key: key_buf.clone(),
                        url: expand_tile_url_hidpi(cfg, tz, tx, ty, ppp),
                        preset: cfg.theme.api_slug().to_owned(),
                        z: tz,
                        x: tx,
                        y: ty,
                    });
                }
            }
        }
        drew_any
    };

    let imagery_drawn_early = !imagery_above_admin && !imagery_above_plotting;
    let any_tile_drawn = if imagery_drawn_early {
        paint_imagery_pass(tile_cache, tile_requests)
    } else {
        false
    };

    // 3. Vector land fallback when imagery tiles are unavailable/loading or disabled.
    let boundary_group = match cfg.region_scope {
        RegionScope::China => "admin-china",
        RegionScope::World => "world-outline",
        RegionScope::Usa => "usa-outline",
        RegionScope::Custom => "custom-geojson",
    };
    let show_boundaries = !is_hidden(boundary_group)
        && camera.zoom >= cfg.admin_min_zoom
        && camera.zoom <= cfg.admin_max_zoom;
    let show_basemap = cfg.basemap_visible && !is_hidden("basemap");
    if !any_tile_drawn
        && show_basemap
        && let Some(geo) = base_geo
    {
        for feat in &geo.features {
            if feat.adcode.as_deref() == Some("100000_JD") {
                continue;
            }
            for poly in &feat.polygons {
                if let Some(mesh) = triangulate_polygon_mesh(poly, camera, rect, palette.land) {
                    painter.add(Shape::mesh(mesh));
                }
            }
        }
    }

    // 3b. Local crisp vector detail lines (lakes, rivers, admin1, roads).
    // Skip coarse global Natural Earth polylines whenever live satellite/road imagery or high-zoom
    // province/city raster tiles already render crisp terrain/roads/water, avoiding diagonal lines
    // slicing across drilled-down cities (offline fallback with `any_tile_drawn == false` still draws them).
    // Note: AMap `style=8` road tiles only display rich Chinese city/district labels at `zoom >= 6.5`;
    // at low national zoom (`z < 6.5`), China provinces are unlabeled on tiles so vector province labels render.
    let tiles_are_zh_road =
        any_tile_drawn && matches!(cfg.theme, MapTheme::Basic | MapTheme::LightBlue);
    let tiles_carry_zh_labels = tiles_are_zh_road && camera.zoom >= 6.5;
    let tiles_supersede_coarse_vectors = any_tile_drawn
        && (tiles_are_zh_road
            || camera.zoom >= 6.2
            || active_geo.is_some()
            || matches!(
                cfg.theme,
                MapTheme::Satellite
                    | MapTheme::BlackGold
                    | MapTheme::BlueBlack
                    | MapTheme::GrassGreen
            ));
    if show_basemap
        && !tiles_supersede_coarse_vectors
        && let Some(vectors) = basemap_vectors
    {
        basemap::paint_basemap_vectors(painter, rect, camera, vectors, cfg.theme, any_tile_drawn);
    }

    // 4. `earcutr` inverted-mask clipping (`DimOutside` / `ClipInside`, plus ShanHaiBi dark-spotlight outer veil on dark/satellite GIS maps).
    let mask_target_geo = active_geo.or(base_geo);
    let apply_dark_spotlight =
        cfg.mask_mode == TileMaskMode::Full && any_tile_drawn && cfg.theme.is_dark();
    if (cfg.mask_mode != TileMaskMode::Full || apply_dark_spotlight)
        && show_boundaries
        && let Some(geo) = mask_target_geo
    {
        let hole_rings = geo.mask_hole_rings();
        let mask_color = match cfg.mask_mode {
            TileMaskMode::Full => palette.mask_dim.gamma_multiply(0.92),
            TileMaskMode::DimOutside => palette.mask_dim,
            TileMaskMode::ClipInside => palette.ocean,
        };
        if let Some(mask_mesh) = build_inverted_mask_mesh(rect, &hole_rings, camera, mask_color) {
            painter.add(Shape::mesh(mask_mesh));
        }
    }

    // Resolve effective GIS border/glow colors once so both China boundaries and South China Sea inset stay in sync.
    let is_default_border = {
        let s = cfg.outline.border_color.trim();
        s.is_empty()
            || s.eq_ignore_ascii_case("#4fa0db")
            || s.eq_ignore_ascii_case("#ffffff66")
            || s.eq_ignore_ascii_case("#ffffff33")
            || s.eq_ignore_ascii_case("#ffffff44")
            || s.eq_ignore_ascii_case("#0f172a44")
    };
    let is_default_glow = {
        let s = cfg.outline.outer_glow_color.trim();
        s.is_empty() || s.eq_ignore_ascii_case("#00abff")
    };
    let custom_border_col = if !is_default_border {
        Some(parse_css_color(
            &cfg.outline.border_color,
            palette.outer_border,
        ))
    } else {
        None
    };
    let custom_glow_col = if !is_default_glow {
        Some(parse_css_color(
            &cfg.outline.outer_glow_color,
            palette.outer_glow,
        ))
    } else {
        None
    };
    let eff_outer_border = custom_border_col.unwrap_or(palette.outer_border);
    let eff_outer_glow = custom_glow_col.unwrap_or(palette.outer_glow);

    let paint_admin_and_labels = |hovered_region: &mut Option<String>,
                                  outcome: &mut GisPaintOutcome| {
        *hovered_region = None;
        let pointer_ll = pointer
            .filter(|pt| rect.contains(*pt))
            .map(|pt| camera.unproject(rect, pt));

        if show_boundaries && let Some(geo) = mask_target_geo {
            let find_region_override = |feat: &GeoFeature| {
                feat.adcode
                    .as_deref()
                    .and_then(|code| cfg.region_overrides.iter().find(|ov| ov.adcode == code))
            };

            // Stable z-ordered visible feature indices honoring per-region `visible` and `z_index`.
            let mut ordered_indices: Vec<usize> = geo
                .features
                .iter()
                .enumerate()
                .filter_map(|(idx, feat)| {
                    if find_region_override(feat).is_some_and(|ov| !ov.visible) {
                        None
                    } else {
                        Some(idx)
                    }
                })
                .collect();
            if !cfg.region_overrides.is_empty() {
                ordered_indices.sort_by_key(|&idx| {
                    find_region_override(&geo.features[idx])
                        .map_or(cfg.admin_z_index, |ov| ov.z_index)
                });
            }

            // Visibility- and z-order-aware hit-test: hidden regions cannot be hovered, selected, or drilled.
            if let Some([lon, lat]) = pointer_ll
                && let Some(&hit_idx) = ordered_indices.iter().rev().find(|&&idx| {
                    let feat = &geo.features[idx];
                    !feat.name.is_empty()
                        && feat.adcode.as_deref() != Some("100000_JD")
                        && feat.contains_point(lon, lat)
                })
            {
                let hit = &geo.features[hit_idx];
                *hovered_region = Some(hit.adcode.clone().unwrap_or_else(|| hit.name.clone()));
                if clicked && cfg.geo_json_clickable {
                    outcome.clicked_region = Some((hit.adcode.clone(), hit.name.clone()));
                }
            }

            if cfg.enable_3d_contour || cfg.admin_layer_style.enable_3d_shadow {
                let side_h = cfg.contour_height_px.clamp(2.0, 40.0);
                let side_col =
                    parse_css_color(&cfg.contour_side_color, Color32::from_rgb(11, 59, 102));
                let shifted_rect = rect.translate(vec2(0.0, side_h));
                for feat in &geo.features {
                    if feat.adcode.as_deref() == Some("100000_JD") {
                        continue;
                    }
                    for poly in &feat.polygons {
                        if let Some(mesh) =
                            triangulate_polygon_mesh(poly, camera, shifted_rect, side_col)
                        {
                            painter.add(Shape::mesh(mesh));
                        }
                    }
                }
            }

            let zoom_scale = ((camera.zoom - 3.5) * 0.12 + 1.0).clamp(0.85, 1.35) as f32;
            let is_basic = cfg.theme == MapTheme::Basic;
            let rich_theme = matches!(
                cfg.theme,
                MapTheme::BlackGold
                    | MapTheme::BlueBlack
                    | MapTheme::GrassGreen
                    | MapTheme::DarkBlue
            );
            let bevel_rgb = if cfg.theme == MapTheme::BlackGold {
                (0, 0, 0)
            } else {
                (2, 6, 16)
            };
            let inner_stroke = Stroke::new(
                0.9 * zoom_scale,
                custom_border_col
                    .map(|c| c.gamma_multiply(0.55))
                    .unwrap_or(palette.inner_border),
            );
            let outer_stroke = Stroke::new(
                if is_basic { 1.75 } else { 1.55 } * zoom_scale,
                eff_outer_border,
            );
            let glow_stroke = Stroke::new(2.6 * zoom_scale, eff_outer_glow.gamma_multiply(0.22));
            let is_default_base_fill = {
                let s = cfg.outline.base_fill_color.trim();
                s.is_empty()
                    || s.eq_ignore_ascii_case("#2688eb")
                    || s.eq_ignore_ascii_case("transparent")
                    || s.eq_ignore_ascii_case("#00000000")
            };
            let drilled_default_fill = if active_geo.is_some() {
                match cfg.theme {
                    MapTheme::BlackGold => Color32::from_rgba_unmultiplied(150, 118, 52, 52),
                    MapTheme::DarkBlue => Color32::from_rgba_unmultiplied(14, 116, 214, 44),
                    MapTheme::BlueBlack => Color32::from_rgba_unmultiplied(96, 150, 235, 44),
                    MapTheme::GrassGreen => Color32::from_rgba_unmultiplied(34, 197, 148, 42),
                    MapTheme::Satellite => Color32::from_rgba_unmultiplied(56, 189, 248, 36),
                    MapTheme::Basic | MapTheme::LightBlue => {
                        Color32::from_rgba_unmultiplied(22, 119, 255, 28)
                    }
                }
            } else {
                Color32::TRANSPARENT
            };
            let custom_base_fill = if !is_default_base_fill {
                let c = parse_css_color(&cfg.outline.base_fill_color, Color32::TRANSPARENT);
                if c.a() == 255 {
                    Color32::from_rgba_unmultiplied(c.r(), c.g(), c.b(), 72)
                } else {
                    c
                }
            } else {
                drilled_default_fill
            };
            let eff_hover_fill = {
                let s = cfg.outline.hover_fill_color.trim();
                if s.is_empty() || s.eq_ignore_ascii_case("#38bdf8") {
                    palette.hover_fill
                } else {
                    let c = parse_css_color(s, palette.hover_fill);
                    if c.a() == 255 {
                        Color32::from_rgba_unmultiplied(c.r(), c.g(), c.b(), 88)
                    } else {
                        c
                    }
                }
            };
            let (eff_selected_fill, eff_selected_border) = {
                let s = cfg.outline.selected_fill_color.trim();
                if s.is_empty() || s.eq_ignore_ascii_case("#f59e0b") {
                    (palette.selected_fill, Color32::from_rgb(245, 158, 11))
                } else {
                    let c = parse_css_color(s, palette.selected_fill);
                    let border = Color32::from_rgb(c.r(), c.g(), c.b());
                    let fill = if c.a() == 255 {
                        Color32::from_rgba_unmultiplied(c.r(), c.g(), c.b(), 96)
                    } else {
                        c
                    };
                    (fill, border)
                }
            };

            // Choropleth (`数据样式`) data matching for GIS administrative boundaries.
            let adaptive_palette = [
                Color32::from_rgba_unmultiplied(30, 64, 175, 118),
                Color32::from_rgba_unmultiplied(29, 78, 216, 128),
                Color32::from_rgba_unmultiplied(37, 99, 235, 138),
                Color32::from_rgba_unmultiplied(14, 165, 233, 148),
                Color32::from_rgba_unmultiplied(56, 189, 248, 158),
            ];
            let max_datum = cfg
                .outline
                .data
                .iter()
                .map(|d| d.value.max(0.0))
                .fold(1.0_f64, f64::max);
            let sorted_ranges = sorted_choropleth_ranges(&cfg.outline.ranges);

            // First draw optional choropleth/per-region/custom/hover/selected fills beneath border & glow strokes.
            for &feat_idx in &ordered_indices {
                let feat = &geo.features[feat_idx];
                if feat.adcode.as_deref() == Some("100000_JD")
                    || !screen_bbox_intersects(feat.bounds, camera, rect)
                {
                    continue;
                }
                let ov = find_region_override(feat);
                let ov_fill = ov
                    .and_then(|o| o.fill_color.as_deref())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| {
                        let c = parse_css_color(s, Color32::TRANSPARENT);
                        if c.a() == 255 {
                            Color32::from_rgba_unmultiplied(c.r(), c.g(), c.b(), 110)
                        } else {
                            c
                        }
                    });
                let key = feat.adcode.as_deref().unwrap_or(feat.name.as_str());
                let datum_val = if !cfg.outline.data.is_empty() {
                    cfg.outline
                        .data
                        .iter()
                        .find(|d| {
                            d.adcode
                                .as_deref()
                                .zip(feat.adcode.as_deref())
                                .is_some_and(|(a, b)| !a.is_empty() && a == b)
                                || (!d.name.is_empty() && feat.name.contains(&d.name))
                        })
                        .map(|d| d.value)
                } else {
                    None
                };
                let fill = if selected_region.as_deref() == Some(key) {
                    eff_selected_fill
                } else if hovered_region.as_deref() == Some(key) {
                    eff_hover_fill
                } else if let Some(custom_ov) = ov_fill {
                    custom_ov
                } else if let Some(val) = datum_val {
                    if cfg.outline.color_mode == "custom"
                        && let Some(range) = match_sorted_choropleth_range(&sorted_ranges, val)
                    {
                        let c = parse_css_color(&range.fill_color, custom_base_fill);
                        if c.a() == 255 {
                            Color32::from_rgba_unmultiplied(c.r(), c.g(), c.b(), 132)
                        } else {
                            c
                        }
                    } else if cfg.outline.color_mode != "custom" {
                        let idx = ((val.max(0.0) / max_datum) * (adaptive_palette.len() - 1) as f64)
                            .round() as usize;
                        adaptive_palette[idx.min(adaptive_palette.len() - 1)]
                    } else {
                        custom_base_fill
                    }
                } else if custom_base_fill.a() > 0 {
                    custom_base_fill
                } else {
                    continue;
                };
                if fill.a() > 0 {
                    for poly in &feat.polygons {
                        if let Some(mesh) = triangulate_polygon_mesh(poly, camera, rect, fill) {
                            painter.add(Shape::mesh(mesh));
                        }
                    }
                }
            }

            let border_style = cfg.outline.border_style.as_str();
            let mut projected_buf: Vec<Pos2> = Vec::with_capacity(2048);
            for &feat_idx in &ordered_indices {
                let feat = &geo.features[feat_idx];
                if !screen_bbox_intersects(feat.bounds, camera, rect) {
                    continue;
                }
                if feat.adcode.as_deref() == Some("100000_JD") {
                    let dash_stroke = Stroke::new((1.2 * zoom_scale).min(1.6), eff_outer_border);
                    for poly in &feat.polygons {
                        let norm = poly.outer_norm(camera.projection);
                        project_norm_ring_into(&mut projected_buf, norm, camera, rect);
                        paint_jd_dash_segments(painter, &projected_buf, dash_stroke);
                    }
                    continue;
                }
                let ov_border = find_region_override(feat)
                    .and_then(|o| o.border_color.as_deref())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| parse_css_color(s, eff_outer_border));
                let feat_outer_stroke = ov_border
                    .map(|c| Stroke::new(outer_stroke.width, c))
                    .unwrap_or(outer_stroke);
                let feat_inner_stroke = ov_border
                    .map(|c| Stroke::new(inner_stroke.width, c))
                    .unwrap_or(inner_stroke);
                let key = feat.adcode.as_deref().unwrap_or(feat.name.as_str());
                let is_hovered = hovered_region.as_deref() == Some(key);
                let is_selected = selected_region.as_deref() == Some(key);

                for poly in &feat.polygons {
                    let norm = poly.outer_norm(camera.projection);
                    project_norm_ring_into(&mut projected_buf, norm, camera, rect);
                    let ring_pts = simplify_projected_ring(&projected_buf, MIN_BORDER_STEP_PX);
                    if ring_pts.len() >= 3 {
                        if is_selected {
                            if rich_theme {
                                paint_bevel_shadow_run(
                                    painter, &ring_pts, true, zoom_scale, bevel_rgb,
                                );
                                paint_outer_glow_3layer(
                                    painter,
                                    &ring_pts,
                                    true,
                                    eff_selected_border,
                                    zoom_scale,
                                );
                            } else if !is_basic {
                                painter.add(Shape::Path(closed_ring_path_safe(
                                    &ring_pts,
                                    glow_stroke,
                                )));
                            }
                            paint_styled_closed_ring(
                                painter,
                                &ring_pts,
                                Stroke::new(2.0 * zoom_scale, eff_selected_border),
                                border_style,
                            );
                        } else if is_hovered {
                            if rich_theme {
                                paint_outer_glow_3layer(
                                    painter,
                                    &ring_pts,
                                    true,
                                    eff_outer_glow,
                                    zoom_scale,
                                );
                            } else if !is_basic {
                                painter.add(Shape::Path(closed_ring_path_safe(
                                    &ring_pts,
                                    glow_stroke,
                                )));
                            }
                            paint_styled_closed_ring(
                                painter,
                                &ring_pts,
                                Stroke::new(
                                    2.0 * zoom_scale,
                                    ov_border.unwrap_or(eff_outer_border),
                                ),
                                border_style,
                            );
                        } else if poly.outer_edges.is_empty() {
                            if rich_theme {
                                paint_bevel_shadow_run(
                                    painter, &ring_pts, true, zoom_scale, bevel_rgb,
                                );
                                paint_outer_glow_3layer(
                                    painter,
                                    &ring_pts,
                                    true,
                                    ov_border.unwrap_or(eff_outer_glow),
                                    zoom_scale,
                                );
                            } else if !is_basic {
                                painter.add(Shape::Path(closed_ring_path_safe(
                                    &ring_pts,
                                    glow_stroke,
                                )));
                            }
                            paint_styled_closed_ring(
                                painter,
                                &ring_pts,
                                feat_outer_stroke,
                                border_style,
                            );
                        } else {
                            paint_styled_closed_ring(
                                painter,
                                &ring_pts,
                                feat_inner_stroke,
                                border_style,
                            );
                            let runs = collect_outer_border_runs(
                                &projected_buf,
                                &poly.outer_edges,
                                MIN_BORDER_STEP_PX,
                            );
                            if rich_theme {
                                for run in &runs {
                                    paint_bevel_shadow_run(
                                        painter, run, false, zoom_scale, bevel_rgb,
                                    );
                                    paint_outer_glow_3layer(
                                        painter,
                                        run,
                                        false,
                                        ov_border.unwrap_or(eff_outer_glow),
                                        zoom_scale,
                                    );
                                }
                            } else if !is_basic {
                                for run in &runs {
                                    painter.add(Shape::Path(PathShape::line(
                                        run.clone(),
                                        glow_stroke,
                                    )));
                                }
                            }
                            for run in runs {
                                painter.add(Shape::Path(PathShape::line(run, feat_outer_stroke)));
                            }
                        }
                    }
                }
            }

            // Labels pass with AABB collision culling sorted by z-index / active / bbox area descending.
            // On `Basic`/`LightBlue`, render province labels at low zoom (`z < 6.5` where tiles lack province names)
            // and ALWAYS honor explicit per-region `region_overrides` labels/offsets/colors at every zoom.
            let mut placed_labels: Vec<Rect> = Vec::new();
            if cfg.outline.show_labels && rect.width() >= 220.0 && rect.height() >= 150.0 {
                let mut candidates: Vec<(Pos2, &str, Color32, i32, bool, f32)> = Vec::new();
                let safe_rect = rect.shrink(12.0);
                let eff_label_col = {
                    let s = cfg.outline.label_color.trim();
                    if s.is_empty()
                        || s.eq_ignore_ascii_case("#e2f1ff")
                        || s.eq_ignore_ascii_case("#cde6ff")
                        || s.eq_ignore_ascii_case("#0f172a")
                    {
                        palette.label_text
                    } else {
                        parse_css_color(s, palette.label_text)
                    }
                };
                for &feat_idx in &ordered_indices {
                    let feat = &geo.features[feat_idx];
                    if feat.name.is_empty() || feat.adcode.as_deref() == Some("100000_JD") {
                        continue;
                    }
                    let ov = find_region_override(feat);
                    let has_custom_label = ov.is_some_and(|o| {
                        o.label.as_deref().is_some_and(|s| !s.trim().is_empty())
                            || o.label_offset[0].abs() > 0.1
                            || o.label_offset[1].abs() > 0.1
                            || o.text_color
                                .as_deref()
                                .is_some_and(|s| !s.trim().is_empty())
                    });
                    if tiles_carry_zh_labels && !has_custom_label {
                        continue;
                    }
                    let offset = ov.map_or([0.0, 0.0], |o| o.label_offset);
                    let sp = camera.project(rect, feat.center[0], feat.center[1])
                        + vec2(offset[0], offset[1]);
                    if !safe_rect.contains(sp) {
                        continue;
                    }
                    let key = feat.adcode.as_deref().unwrap_or(feat.name.as_str());
                    let is_active = selected_region.as_deref() == Some(key)
                        || hovered_region.as_deref() == Some(key);
                    let display_label = ov
                        .and_then(|o| o.label.as_deref())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| shorten_region_label(&feat.name));
                    let label_col = ov
                        .and_then(|o| o.text_color.as_deref())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(|s| parse_css_color(s, eff_label_col))
                        .unwrap_or(eff_label_col);
                    let z_pri = ov.map_or(cfg.admin_z_index, |o| o.z_index);
                    candidates.push((
                        sp,
                        display_label,
                        label_col,
                        z_pri,
                        is_active || has_custom_label,
                        feature_bbox_area_px(feat, camera, rect),
                    ));
                }
                candidates.sort_by(|a, b| {
                    b.4.cmp(&a.4)
                        .then_with(|| b.3.cmp(&a.3))
                        .then_with(|| b.5.total_cmp(&a.5))
                });
                let font = FontId::proportional(cfg.outline.label_size.clamp(8.5, 18.0));
                placed_labels.reserve(candidates.len());
                for (sp, label, label_col, _z_pri, _is_active, _area) in candidates {
                    let galley = painter.layout_no_wrap(label.to_owned(), font.clone(), label_col);
                    let label_rect = Rect::from_center_size(sp, galley.size() + vec2(6.0, 3.0));
                    if !try_place_label(&mut placed_labels, label_rect) {
                        continue;
                    }
                    paint_galley_with_halo(painter, sp, galley, palette.label_shadow, 1.0);
                }
            }
            // Suppress global foreign `basemap_labels` when drilled into a province/city (`active_geo.is_some()`),
            // keeping the dimmed surround clean like live ShanHaiBi `k-1`.
            if show_basemap
                && active_geo.is_none()
                && !tiles_are_zh_road
                && let Some(labels) = basemap_labels
            {
                basemap::paint_basemap_labels(
                    painter,
                    rect,
                    camera,
                    labels,
                    palette,
                    cfg.theme,
                    &mut placed_labels,
                );
            }
        } else if show_basemap
            && active_geo.is_none()
            && !tiles_are_zh_road
            && let Some(labels) = basemap_labels
        {
            let mut placed_labels: Vec<Rect> = Vec::new();
            basemap::paint_basemap_labels(
                painter,
                rect,
                camera,
                labels,
                palette,
                cfg.theme,
                &mut placed_labels,
            );
        }
    };

    // 5. Administrative boundary overlays (drawn beneath plotting layers by default `admin_z_index <= 300`,
    //    or raised above plotting layers when user increases `图层层级 > 300`).
    if !admin_above_plotting {
        paint_admin_and_labels(hovered_region, &mut outcome);
    }
    if !imagery_drawn_early && imagery_above_admin && !imagery_above_plotting {
        paint_imagery_pass(tile_cache, tile_requests);
    }

    // 5b. Custom GeoJSON & WFS vector overlays (independent layers honoring `geoJsonLayerStyle` / `wfsLayerStyle`).
    let mut vector_layers: [(i32, u8); 2] = [
        (cfg.geo_json_layer_style.z_index, 0),
        (cfg.wfs_layer_style.z_index, 1),
    ];
    vector_layers.sort_by_key(|&(z, slot)| (z, slot));
    let paint_vector_overlay =
        |ov_geo: &GeoCollection, vec_style: &crate::config::VectorLayerStyleConfig| {
            if !vec_style.visible
                || camera.zoom < vec_style.min_zoom
                || camera.zoom > vec_style.max_zoom
            {
                return;
            }
            let default_ov_fill = if !vec_style.fill_color.trim().is_empty() {
                parse_css_color(
                    &vec_style.fill_color,
                    Color32::from_rgba_unmultiplied(56, 189, 248, 56),
                )
            } else {
                Color32::from_rgba_unmultiplied(56, 189, 248, 56)
            };
            let hover_ov_fill = if !vec_style.hover_fill_color.trim().is_empty() {
                parse_css_color(&vec_style.hover_fill_color, default_ov_fill)
            } else {
                default_ov_fill
            };
            let ov_stroke_col = if !vec_style.stroke_color.trim().is_empty() {
                parse_css_color(&vec_style.stroke_color, Color32::from_rgb(56, 189, 248))
            } else {
                Color32::from_rgb(56, 189, 248)
            };
            let ov_stroke_w = if vec_style.stroke_width > 0.05 {
                vec_style.stroke_width.clamp(0.5, 12.0)
            } else {
                1.6
            };
            let ov_stroke = Stroke::new(ov_stroke_w, ov_stroke_col);
            let ov_line_type = vec_style.line_type.as_str();
            let ov_label_col = if !vec_style.label.color.trim().is_empty() {
                parse_css_color(&vec_style.label.color, palette.label_text)
            } else {
                palette.label_text
            };
            let ov_label_font = FontId::proportional(vec_style.label.font_size.clamp(8.0, 28.0));
            let ov_pointer_ll = pointer
                .filter(|pt| rect.contains(*pt))
                .map(|pt| camera.unproject(rect, pt));
            let mut ov_buf: Vec<Pos2> = Vec::with_capacity(512);
            for feat in &ov_geo.features {
                if !screen_bbox_intersects(feat.bounds, camera, rect) {
                    continue;
                }
                let is_hov = ov_pointer_ll.is_some_and(|[lon, lat]| feat.contains_point(lon, lat));
                let feat_fill = if is_hov {
                    hover_ov_fill
                } else {
                    default_ov_fill
                };
                for poly in &feat.polygons {
                    if feat_fill.a() > 0
                        && let Some(mesh) = triangulate_polygon_mesh(poly, camera, rect, feat_fill)
                    {
                        painter.add(Shape::mesh(mesh));
                    }
                    let norm = poly.outer_norm(camera.projection);
                    project_norm_ring_into(&mut ov_buf, norm, camera, rect);
                    let ring_pts = simplify_projected_ring(&ov_buf, MIN_BORDER_STEP_PX);
                    if ring_pts.len() >= 3 {
                        paint_styled_closed_ring(painter, &ring_pts, ov_stroke, ov_line_type);
                    }
                }
                if vec_style.label.visible && !feat.name.is_empty() {
                    let sp = camera.project(rect, feat.center[0], feat.center[1]);
                    if rect.contains(sp) {
                        let galley = painter.layout_no_wrap(
                            feat.name.clone(),
                            ov_label_font.clone(),
                            ov_label_col,
                        );
                        paint_galley_with_halo(painter, sp, galley, palette.label_shadow, 1.0);
                    }
                }
            }
        };
    for &(_, slot) in &vector_layers {
        match slot {
            0 => {
                if !is_hidden("custom-geojson")
                    && let Some(ov_geo) = overlay_geo
                {
                    paint_vector_overlay(ov_geo, &cfg.geo_json_layer_style);
                }
            }
            1 => {
                if !is_hidden("wfs")
                    && let Some(ov_geo) = wfs_geo
                {
                    paint_vector_overlay(ov_geo, &cfg.wfs_layer_style);
                }
            }
            _ => {}
        }
    }

    // 6. Meteorological layers sorted by `z_index` (split around plotting at z=300 so user `图层层级` controls stacking).
    let mut weather_order: [(i32, u8); 3] = [
        (cfg.weather_heatmap.z_index, 0),
        (cfg.weather_wave.z_index, 1),
        (cfg.weather_isoline.z_index, 2),
    ];
    weather_order.sort_by_key(|&(z, slot)| (z, slot));
    let paint_weather_slot = |slot: u8| match slot {
        0 => {
            if !is_hidden("weather-heatmap") {
                paint_weather_heatmap_with_samples(
                    painter,
                    rect,
                    camera,
                    &cfg.weather_heatmap,
                    &cfg.weather_samples,
                    elapsed_sec,
                );
            }
        }
        1 => {
            if !is_hidden("weather-wave") {
                paint_weather_wave_with_samples(
                    painter,
                    rect,
                    camera,
                    &cfg.weather_wave,
                    base_geo,
                    &cfg.weather_samples,
                    cfg.theme.is_dark(),
                    elapsed_sec,
                );
            }
        }
        _ => {
            if !is_hidden("weather-isoline") {
                paint_weather_isoline_with_samples(
                    painter,
                    rect,
                    camera,
                    &cfg.weather_isoline,
                    &cfg.weather_samples,
                    cfg.theme.is_dark(),
                    elapsed_sec,
                );
            }
        }
    };
    for &(z, slot) in &weather_order {
        if z <= 300 {
            paint_weather_slot(slot);
        }
    }
    if cfg.heatmap_visible && !is_hidden("heatmap") {
        paint_heatmap(
            painter,
            rect,
            camera,
            layer_id,
            heatmap_cache,
            HeatmapParams {
                points: &cfg.heat_points,
                radius_px: cfg.heatmap_radius_px,
                blur: cfg.heatmap_blur,
                opacity: cfg.heatmap_opacity,
                min_opacity: 0.0,
                gradient: &cfg.heatmap_gradient,
            },
        );
    }
    if !is_hidden("wind-field") {
        let wind_color_css = if !cfg.theme.is_dark()
            && (cfg.wind_field_color.trim().is_empty()
                || cfg.wind_field_color.trim().eq_ignore_ascii_case("#38bdf8"))
        {
            "#0284c7"
        } else {
            cfg.wind_field_color.as_str()
        };
        paint_wind_field(
            painter,
            rect,
            camera,
            wind_state,
            WindFieldParams {
                enabled: cfg.wind_field_enabled,
                particle_count: cfg.wind_field_particle_count,
                speed: cfg.wind_field_speed,
                line_width: cfg.wind_field_line_width,
                color_css: wind_color_css,
                opacity: cfg.wind_field_opacity,
                custom_uv_json: cfg.wind_field_uv_json.as_deref(),
                weather_samples: &cfg.weather_samples,
            },
            elapsed_sec,
        );
    }
    if !is_hidden("military-plots") {
        paint_military_plots(painter, rect, camera, &cfg.military_plots, elapsed_sec);
    }
    let plot_hits = paint_plotting_layers(
        painter,
        rect,
        camera,
        cfg,
        textures,
        icon_requests,
        mask_target_geo,
        elapsed_sec,
        pointer,
        clicked,
        hovered_marker,
        selected_marker,
        hovered_element,
        selected_element,
    );
    outcome.clicked_marker = plot_hits.clicked_marker;
    outcome.clicked_element = plot_hits.clicked_element;
    if !is_hidden("measure") {
        paint_measure(painter, rect, camera, &cfg.measure);
    }
    for &(z, slot) in &weather_order {
        if z > 300 {
            paint_weather_slot(slot);
        }
    }
    if admin_above_plotting {
        if !imagery_drawn_early && imagery_above_plotting && !imagery_above_admin {
            paint_imagery_pass(tile_cache, tile_requests);
        }
        paint_admin_and_labels(hovered_region, &mut outcome);
        if !imagery_drawn_early && imagery_above_plotting && imagery_above_admin {
            paint_imagery_pass(tile_cache, tile_requests);
        }
    } else if !imagery_drawn_early && imagery_above_plotting {
        paint_imagery_pass(tile_cache, tile_requests);
    }

    // 7. South China Sea real tiled inset minimap (China national view, matching ShanHaiBi 1:1).
    if cfg.show_south_china_sea
        && cfg.region_scope == RegionScope::China
        && cfg.active_adcode == "100000"
        && rect.width() >= 280.0
        && rect.height() >= 180.0
    {
        draw_south_china_sea_tiled_inset(
            painter,
            rect,
            cfg,
            draw_imagery_enabled,
            layer_id,
            palette,
            eff_outer_border,
            tile_cache,
            tile_requests,
            textures,
            base_geo,
            ppp,
        );
    }

    // 8. Scale bar (bottom-left).
    if cfg.show_scale_bar && rect.width() >= 180.0 && rect.height() >= 100.0 {
        draw_scale_bar_themed(painter, rect, camera, palette, cfg.theme);
    }

    // 9. Customizable top-left `◀ 返回上一级` button when drilled down (matching ShanHaiBi 1:1).
    if can_drill_back && cfg.show_back_button {
        let label = if cfg.back_button_text.trim().is_empty() {
            "返回上一级"
        } else {
            cfg.back_button_text.trim()
        };
        let display = format!("◀ {label}");
        let galley = painter.layout_no_wrap(
            display.clone(),
            FontId::proportional(11.5),
            palette.back_btn_text,
        );
        let admin_btn = &cfg.admin_layer_style;
        let btn_x = if admin_btn.back_btn_x.is_finite() {
            admin_btn
                .back_btn_x
                .clamp(4.0, (rect.width() - 40.0).max(4.0))
        } else {
            14.0
        };
        let btn_y = if admin_btn.back_btn_y.is_finite() {
            admin_btn
                .back_btn_y
                .clamp(4.0, (rect.height() - 24.0).max(4.0))
        } else {
            14.0
        };
        let auto_size = galley.size() + vec2(26.0, 10.0);
        let btn_w = if admin_btn.back_btn_width > 20.0 {
            admin_btn.back_btn_width.clamp(44.0, 260.0)
        } else {
            auto_size.x
        };
        let btn_h = if admin_btn.back_btn_height > 14.0 {
            admin_btn.back_btn_height.clamp(20.0, 72.0)
        } else {
            auto_size.y
        };
        let btn_rect = Rect::from_min_size(
            pos2(rect.left() + btn_x, rect.top() + btn_y),
            vec2(btn_w, btn_h),
        );
        let btn_bg = if !admin_btn.back_btn_bg_color.trim().is_empty() {
            parse_css_color(&admin_btn.back_btn_bg_color, palette.back_btn_bg)
        } else {
            palette.back_btn_bg
        };
        let corner = if cfg.theme == MapTheme::BlackGold {
            12.0
        } else {
            3.0
        };
        painter.rect_filled(btn_rect, corner, btn_bg);
        painter.rect_stroke(
            btn_rect,
            corner,
            Stroke::new(1.0, palette.back_btn_border),
            StrokeKind::Inside,
        );
        painter.text(
            btn_rect.center(),
            Align2::CENTER_CENTER,
            display,
            FontId::proportional(11.5),
            palette.back_btn_text,
        );
        outcome.back_button_rect = Some(btn_rect);
        if clicked && pointer.is_some_and(|p| btn_rect.contains(p)) {
            outcome.back_clicked = true;
            // Suppress accidental region, marker, or element clicks beneath the button.
            outcome.clicked_region = None;
            outcome.clicked_marker = None;
            outcome.clicked_element = None;
        }
    }

    outcome
}

/// Interactive outcomes computed during one frame of GIS map painting.
#[derive(Debug, Default)]
pub struct GisPaintOutcome {
    /// Clicked administrative region `(adcode, name)`.
    pub clicked_region: Option<(Option<String>, String)>,
    /// Clicked marker metadata.
    pub clicked_marker: Option<HitMarker>,
    /// Clicked industry element metadata (`元素层` / `默认元素 | v4.7.14`).
    pub clicked_element: Option<HitElement>,
    /// Rendered rect of the top-left return button (when drilled down).
    pub back_button_rect: Option<Rect>,
    /// Whether the user clicked the return button this frame.
    pub back_clicked: bool,
}

/// Draws subtle latitude/longitude graticule lines for geographic orientation.
pub fn draw_graticule(painter: &Painter, rect: Rect, camera: Camera2d, color: Color32) {
    let step = if camera.zoom >= 7.0 {
        2.0
    } else if camera.zoom >= 4.5 {
        5.0
    } else if camera.zoom >= 2.5 {
        10.0
    } else {
        30.0
    };
    let stroke = Stroke::new(0.7, color);
    let mut lon = -180.0_f64;
    while lon <= 180.0 {
        let p = camera.project(rect, lon, camera.lat);
        if p.x >= rect.left() && p.x <= rect.right() {
            painter.line_segment([pos2(p.x, rect.top()), pos2(p.x, rect.bottom())], stroke);
        }
        lon += step;
    }
    let mut lat = -80.0_f64;
    while lat <= 80.0 {
        let p = camera.project(rect, camera.lon, lat);
        if p.y >= rect.top() && p.y <= rect.bottom() {
            painter.line_segment([pos2(rect.left(), p.y), pos2(rect.right(), p.y)], stroke);
        }
        lat += step;
    }
}

/// Draws the ShanHaiBi GIS bottom-right South China Sea real tiled minimap viewport.
#[allow(clippy::too_many_arguments)]
fn draw_south_china_sea_tiled_inset(
    painter: &Painter,
    rect: Rect,
    cfg: &WhaleMap2dConfig,
    draw_imagery_enabled: bool,
    layer_id: &str,
    palette: ThemePalette,
    border_color: Color32,
    tile_cache: &mut TileLruCache,
    tile_requests: &mut Vec<TileRequest>,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    base_geo: Option<&GeoCollection>,
    ppp: f32,
) {
    let w = (rect.width() * 0.088).clamp(66.0, 118.0);
    let h = w * 1.44;
    let inset = Rect::from_min_size(
        pos2(rect.right() - w - 14.0, rect.bottom() - h - 14.0),
        vec2(w, h),
    );
    let sub_painter = painter.with_clip_rect(inset);
    sub_painter.rect_filled(inset, 0.0, palette.ocean);

    // Frame the full South China Sea + `100000_JD` nine-dash bounding box (`106.5..123.5°E, 2.5..24.5°N`)
    // cleanly inside `inset` so all 9 dashes, Hainan, and Taiwan fit inside the minimap box.
    let scs_bounds = GeoBounds {
        min_lon: 106.5,
        max_lon: 123.5,
        min_lat: 2.5,
        max_lat: 24.5,
    };
    let scs_cam = Camera2d::fit_bounds(scs_bounds, inset, 4.0, cfg.projection, 1.5, 5.5);

    if draw_imagery_enabled {
        let max_z = upstream_max_zoom(cfg).min(6);
        let (z, tiles) = scs_cam.visible_tiles_hidpi(inset, 2, max_z, ppp.min(1.5), 1.0);
        let tile_tint = Color32::from_white_alpha((cfg.tile_opacity.clamp(0.0, 1.0) * 255.0) as u8);
        let mut key_scratch = TileKeyScratch::new(cfg);
        let mut key_buf = String::with_capacity(64);
        for (tx, ty, tile_rect) in tiles {
            if !inset.intersects(tile_rect) {
                continue;
            }
            key_scratch.write_key(&mut key_buf, cfg, z, tx, ty, ppp);
            if let Some((tex_id, _)) = textures.get(key_buf.as_str()) {
                if tile_cache.get_key(z, tx, ty) != Some(key_buf.as_str()) {
                    tile_cache.record_loaded(z, tx, ty, key_buf.clone());
                }
                sub_painter.image(
                    *tex_id,
                    tile_rect,
                    Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0)),
                    tile_tint,
                );
            } else if let Some((parent_id, parent_uv)) =
                tile_cache.find_parent_texture(z, tx, ty, textures)
            {
                sub_painter.image(parent_id, tile_rect, parent_uv, tile_tint);
                if tile_cache.should_request(&key_buf) {
                    tile_requests.push(TileRequest {
                        layer_id: layer_id.to_owned(),
                        key: key_buf.clone(),
                        url: expand_tile_url_hidpi(cfg, z, tx, ty, ppp),
                        preset: cfg.theme.api_slug().to_owned(),
                        z,
                        x: tx,
                        y: ty,
                    });
                }
            } else if tile_cache.should_request(&key_buf) {
                tile_requests.push(TileRequest {
                    layer_id: layer_id.to_owned(),
                    key: key_buf.clone(),
                    url: expand_tile_url_hidpi(cfg, z, tx, ty, ppp),
                    preset: cfg.theme.api_slug().to_owned(),
                    z,
                    x: tx,
                    y: ty,
                });
            }
        }
    }

    // Project `100000_JD` dashes cleanly inside the real tiled inset.
    if let Some(geo) = base_geo {
        let mut buf: Vec<Pos2> = Vec::with_capacity(64);
        let dash_stroke = Stroke::new(1.25, border_color.gamma_multiply(0.95));
        for feat in &geo.features {
            if feat.adcode.as_deref() != Some("100000_JD") {
                continue;
            }
            for poly in &feat.polygons {
                let norm = poly.outer_norm(scs_cam.projection);
                project_norm_ring_into(&mut buf, norm, scs_cam, inset);
                paint_jd_dash_segments(&sub_painter, &buf, dash_stroke);
            }
        }
    }

    let scs_label_col = if cfg.theme.is_dark() {
        palette.label_text.gamma_multiply(0.82)
    } else {
        Color32::from_rgba_unmultiplied(30, 86, 152, 190)
    };
    sub_painter.text(
        pos2(inset.center().x, inset.bottom() - 10.0),
        Align2::CENTER_CENTER,
        "南中国海",
        FontId::proportional((w * 0.105).clamp(7.5, 9.5)),
        scs_label_col,
    );

    painter.rect_stroke(
        inset,
        0.0,
        Stroke::new(1.15, border_color.gamma_multiply(0.92)),
        StrokeKind::Inside,
    );
}

/// Draws the ShanHaiBi bottom-right South China Sea (`南海诸岛`) inset minimap for outline maps.
pub fn draw_south_china_sea_inset(painter: &Painter, rect: Rect, palette: ThemePalette) {
    draw_south_china_sea_inset_styled(painter, rect, palette, true);
}

/// Draws the bottom-right South China Sea (`南海诸岛`) inset with either a transparent dashed frame
/// (matching live ShanHaiBi `k-1` outline maps) or an opaque filled frame.
pub fn draw_south_china_sea_inset_styled(
    painter: &Painter,
    rect: Rect,
    palette: ThemePalette,
    transparent_bg: bool,
) {
    let w = (rect.width() * 0.088).clamp(52.0, 96.0);
    let h = w * 1.48;
    let inset = Rect::from_min_size(
        pos2(rect.right() - w - 12.0, rect.bottom() - h - 12.0),
        vec2(w, h),
    );
    let box_stroke = Stroke::new(1.0, palette.outer_border.gamma_multiply(0.85));
    if transparent_bg {
        // Dashed border with transparent interior matching ShanHaiBi `中国地图`.
        let dash = 5.0_f32;
        let gap = 4.0_f32;
        let draw_dashed = |a: Pos2, b: Pos2| {
            let v = b - a;
            let len = v.length();
            if len < 1.0 {
                return;
            }
            let dir = v / len;
            let mut d = 0.0_f32;
            while d < len {
                let end = (d + dash).min(len);
                painter.line_segment([a + dir * d, a + dir * end], box_stroke);
                d += dash + gap;
            }
        };
        draw_dashed(inset.left_top(), inset.right_top());
        draw_dashed(inset.right_top(), inset.right_bottom());
        draw_dashed(inset.right_bottom(), inset.left_bottom());
        draw_dashed(inset.left_bottom(), inset.left_top());
    } else {
        painter.rect_filled(inset, 2.0, palette.ocean.gamma_multiply(0.92));
        painter.rect_stroke(inset, 2.0, box_stroke, StrokeKind::Inside);
    }

    // Simplified nine-dash line arc + Hainan/Taiwan markers inside inset box.
    let dashes: [[(f32, f32); 2]; 9] = [
        [(0.78, 0.24), (0.80, 0.31)],
        [(0.77, 0.36), (0.76, 0.44)],
        [(0.74, 0.50), (0.70, 0.58)],
        [(0.64, 0.65), (0.56, 0.72)],
        [(0.47, 0.78), (0.38, 0.84)],
        [(0.29, 0.83), (0.22, 0.77)],
        [(0.18, 0.69), (0.16, 0.60)],
        [(0.19, 0.51), (0.24, 0.43)],
        [(0.32, 0.35), (0.38, 0.28)],
    ];
    let stroke = Stroke::new(1.2, palette.outer_border);
    for seg in dashes {
        let a = pos2(
            inset.left() + inset.width() * seg[0].0,
            inset.top() + inset.height() * seg[0].1,
        );
        let b = pos2(
            inset.left() + inset.width() * seg[1].0,
            inset.top() + inset.height() * seg[1].1,
        );
        painter.line_segment([a, b], stroke);
    }
    painter.text(
        pos2(inset.center().x, inset.bottom() - 8.0),
        Align2::CENTER_CENTER,
        "南海诸岛",
        FontId::proportional((w * 0.13).clamp(7.5, 10.0)),
        palette.label_text.gamma_multiply(0.85),
    );
}

/// Draws a dynamic geodesic scale bar in the bottom-left corner matching ShanHaiBi's crisp pill style.
pub fn draw_scale_bar(painter: &Painter, rect: Rect, camera: Camera2d, palette: ThemePalette) {
    draw_scale_bar_themed(painter, rect, camera, palette, MapTheme::Basic);
}

fn draw_scale_bar_themed(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    palette: ThemePalette,
    _theme: MapTheme,
) {
    let meters_per_px =
        156_543.033_92 * camera.lat.to_radians().cos().abs().max(0.1) / 2.0_f64.powf(camera.zoom);
    let target_m = meters_per_px * 90.0;
    let steps = [
        100.0,
        200.0,
        500.0,
        1_000.0,
        2_000.0,
        5_000.0,
        10_000.0,
        20_000.0,
        50_000.0,
        100_000.0,
        200_000.0,
        500_000.0,
        1_000_000.0,
        2_000_000.0,
    ];
    let chosen_m = steps
        .iter()
        .copied()
        .find(|&s| s >= target_m * 0.65)
        .unwrap_or(2_000_000.0);
    let bar_w = (chosen_m / meters_per_px).clamp(48.0, 132.0) as f32;
    let label = if chosen_m >= 1000.0 {
        format!("{:.0} km", chosen_m / 1000.0)
    } else {
        format!("{chosen_m:.0} m")
    };
    let pill_bg = palette.scale_bg;
    let pill_border = palette.scale_border;
    let text_col = palette.scale_fg;
    let pill = Rect::from_min_size(
        pos2(rect.left() + 10.0, rect.bottom() - 25.0),
        vec2(bar_w, 16.0),
    );
    painter.rect_filled(pill, 1.5, pill_bg);
    // ShanHaiBi OpenLayers-style crisp bottom + side bracket frame.
    let stroke = Stroke::new(1.1, pill_border);
    painter.line_segment([pill.left_top(), pill.left_bottom()], stroke);
    painter.line_segment([pill.left_bottom(), pill.right_bottom()], stroke);
    painter.line_segment([pill.right_bottom(), pill.right_top()], stroke);
    painter.text(
        pill.center(),
        Align2::CENTER_CENTER,
        label,
        FontId::proportional(9.5),
        text_col,
    );
}

/// Shortens verbose official Chinese administrative names for clean map labeling.
#[must_use]
pub fn shorten_region_label(name: &str) -> &str {
    for suffix in [
        "维吾尔自治区",
        "壮族自治区",
        "回族自治区",
        "特别行政区",
        "自治区",
        "省",
        "市",
    ] {
        if let Some(stripped) = name.strip_suffix(suffix)
            && !stripped.is_empty()
        {
            return stripped;
        }
    }
    name
}
