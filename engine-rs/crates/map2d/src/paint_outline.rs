//! Pure-egui rendering for the 4 ShanHaiBi outline maps (`map-china`, `map-world`, `map-usa`,
//! `map-custom`) and `map-world-1`/`map-world-2` transparent relief panels, with all 7 overlay
//! layers (`底图`, `呼吸点`, `热力`, `柱状`, `路线`, `飞线`, `标记`) and 3-level drill-down.

use rustc_hash::FxHashMap;

use egui::{
    Align2, Color32, FontId, Painter, Pos2, Rect, Shape, Stroke, StrokeKind, TextureId,
    epaint::PathShape, pos2, vec2,
};

use crate::{
    basemap::paint_galley_with_halo,
    config::{ChoroplethRange, RegionScope, WhaleMap2dConfig},
    geojson::{GeoCollection, GeoFeature, triangulate_polygon_mesh},
    heatmap::{HeatmapCache, HeatmapParams, paint_heatmap},
    paint_gis::{
        GisPaintOutcome, MIN_BORDER_STEP_PX, closed_ring_path_safe, collect_outer_border_runs,
        draw_south_china_sea_inset_styled, feature_bbox_area_px, paint_outer_glow_3layer,
        project_norm_ring_into, screen_bbox_intersects, shorten_region_label,
        simplify_projected_ring, try_place_label,
    },
    plotting::{is_safe_local_icon_url, paint_plotting_layers},
    proj::Camera2d,
    theme::{ThemePalette, parse_css_color},
};

fn format_tooltip_number(val: f64, decimals: usize, percent: bool, thousand_sep: bool) -> String {
    let dec = decimals.min(4);
    let scaled = if percent { val * 100.0 } else { val };
    let raw = format!("{scaled:.dec$}");
    let body = if thousand_sep {
        let (neg, rest) = match raw.strip_prefix('-') {
            Some(r) => ("-", r),
            None => ("", raw.as_str()),
        };
        let (int_part, frac_part) = match rest.split_once('.') {
            Some((i, f)) => (i, Some(f)),
            None => (rest, None),
        };
        let mut grouped = String::with_capacity(int_part.len() + int_part.len() / 3);
        for (idx, ch) in int_part.chars().rev().enumerate() {
            if idx > 0 && idx % 3 == 0 {
                grouped.push(',');
            }
            grouped.push(ch);
        }
        let int_fmt: String = grouped.chars().rev().collect();
        match frac_part {
            Some(f) => format!("{neg}{int_fmt}.{f}"),
            None => format!("{neg}{int_fmt}"),
        }
    } else {
        raw
    };
    if percent { format!("{body}%") } else { body }
}

fn paint_breathing_symbol(painter: &Painter, p: Pos2, r: f32, shape: &str, col: Color32) {
    match shape {
        "rect" => {
            painter.rect_filled(Rect::from_center_size(p, vec2(r * 2.0, r * 2.0)), 0.0, col);
        }
        "roundRect" => {
            painter.rect_filled(
                Rect::from_center_size(p, vec2(r * 2.1, r * 2.1)),
                r * 0.45,
                col,
            );
        }
        "diamond" => {
            let pts = vec![
                pos2(p.x, p.y - r * 1.35),
                pos2(p.x + r * 1.15, p.y),
                pos2(p.x, p.y + r * 1.35),
                pos2(p.x - r * 1.15, p.y),
            ];
            painter.add(Shape::convex_polygon(pts, col, Stroke::NONE));
        }
        "triangle" => {
            let pts = vec![
                pos2(p.x, p.y - r * 1.35),
                pos2(p.x + r * 1.2, p.y + r * 0.95),
                pos2(p.x - r * 1.2, p.y + r * 0.95),
            ];
            painter.add(Shape::convex_polygon(pts, col, Stroke::NONE));
        }
        "pin" => {
            let head = pos2(p.x, p.y - r * 1.25);
            let tri = vec![
                pos2(p.x - r * 0.72, head.y + r * 0.35),
                pos2(p.x + r * 0.72, head.y + r * 0.35),
                p,
            ];
            painter.add(Shape::convex_polygon(tri, col, Stroke::NONE));
            painter.circle_filled(head, r, col);
            painter.circle_filled(head, r * 0.45, Color32::WHITE);
        }
        "arrow" => {
            let pts = vec![
                pos2(p.x, p.y - r * 1.5),
                pos2(p.x + r * 1.15, p.y + r * 1.1),
                pos2(p.x, p.y + r * 0.45),
                pos2(p.x - r * 1.15, p.y + r * 1.1),
            ];
            painter.add(Shape::convex_polygon(pts, col, Stroke::NONE));
        }
        _ => {
            painter.circle_filled(p, r, col);
        }
    }
}

fn paint_outline_axes(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    x_label: &str,
    y_label: &str,
    label_col: Color32,
) {
    let axis_col =
        Color32::from_rgba_unmultiplied(label_col.r(), label_col.g(), label_col.b(), 150);
    let grid_col = Color32::from_rgba_unmultiplied(label_col.r(), label_col.g(), label_col.b(), 36);
    let inset_l = 34.0_f32;
    let inset_b = 24.0_f32;
    if rect.width() < inset_l + 60.0 || rect.height() < inset_b + 50.0 {
        return;
    }
    let x_y = rect.bottom() - inset_b;
    let y_x = rect.left() + inset_l;
    painter.line_segment(
        [pos2(y_x, x_y), pos2(rect.right() - 8.0, x_y)],
        Stroke::new(1.0, axis_col),
    );
    painter.line_segment(
        [pos2(y_x, rect.top() + 8.0), pos2(y_x, x_y)],
        Stroke::new(1.0, axis_col),
    );

    let tick_font = FontId::proportional(9.0);
    let mut deg_buf = String::with_capacity(12);
    let x_ticks = 4usize;
    for i in 0..=x_ticks {
        let u = i as f32 / x_ticks as f32;
        let px = y_x + u * (rect.right() - 12.0 - y_x);
        let [lon, _] = camera.unproject(rect, pos2(px, x_y));
        painter.line_segment(
            [pos2(px, rect.top() + 8.0), pos2(px, x_y)],
            Stroke::new(0.6, grid_col),
        );
        painter.line_segment(
            [pos2(px, x_y), pos2(px, x_y + 4.0)],
            Stroke::new(1.0, axis_col),
        );
        deg_buf.clear();
        let _ = std::fmt::Write::write_fmt(&mut deg_buf, format_args!("{lon:.0}°"));
        painter.text(
            pos2(px, x_y + 5.0),
            Align2::CENTER_TOP,
            &deg_buf,
            tick_font.clone(),
            axis_col,
        );
    }
    let y_ticks = 4usize;
    for i in 0..=y_ticks {
        let u = i as f32 / y_ticks as f32;
        let py = x_y - u * (x_y - (rect.top() + 12.0));
        let [_, lat] = camera.unproject(rect, pos2(y_x, py));
        painter.line_segment(
            [pos2(y_x, py), pos2(rect.right() - 8.0, py)],
            Stroke::new(0.6, grid_col),
        );
        painter.line_segment(
            [pos2(y_x - 4.0, py), pos2(y_x, py)],
            Stroke::new(1.0, axis_col),
        );
        deg_buf.clear();
        let _ = std::fmt::Write::write_fmt(&mut deg_buf, format_args!("{lat:.0}°"));
        painter.text(
            pos2(y_x - 6.0, py),
            Align2::RIGHT_CENTER,
            &deg_buf,
            tick_font.clone(),
            axis_col,
        );
    }
    if !x_label.trim().is_empty() {
        painter.text(
            pos2(rect.right() - 10.0, x_y - 4.0),
            Align2::RIGHT_BOTTOM,
            x_label.trim(),
            FontId::proportional(9.5),
            label_col,
        );
    }
    if !y_label.trim().is_empty() {
        painter.text(
            pos2(y_x + 6.0, rect.top() + 10.0),
            Align2::LEFT_TOP,
            y_label.trim(),
            FontId::proportional(9.5),
            label_col,
        );
    }
}

/// Sorts custom choropleth buckets deterministically: ascending `max` (`None` = `+∞`),
/// then descending `min` (`None` = `-∞`) so narrower bounds win over broader fallbacks.
pub(crate) fn sorted_choropleth_ranges(ranges: &[ChoroplethRange]) -> Vec<&ChoroplethRange> {
    let mut sorted: Vec<_> = ranges.iter().collect();
    sorted.sort_by(|a, b| {
        let a_max = a.max.unwrap_or(f64::INFINITY);
        let b_max = b.max.unwrap_or(f64::INFINITY);
        a_max.total_cmp(&b_max).then_with(|| {
            let a_min = a.min.unwrap_or(f64::NEG_INFINITY);
            let b_min = b.min.unwrap_or(f64::NEG_INFINITY);
            b_min.total_cmp(&a_min)
        })
    });
    sorted
}

/// Returns the first matching choropleth bucket for `val` using inclusive `[min, max]` bounds.
pub(crate) fn match_sorted_choropleth_range<'a>(
    sorted: &[&'a ChoroplethRange],
    val: f64,
) -> Option<&'a ChoroplethRange> {
    sorted
        .iter()
        .copied()
        .find(|r| r.min.is_none_or(|lo| val >= lo) && r.max.is_none_or(|hi| val <= hi))
}

/// Draws an outline choropleth map (`map-china`, `map-world*`, `map-usa`, `map-custom`).
#[allow(clippy::too_many_arguments)]
pub fn paint_outline_map(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    cfg: &WhaleMap2dConfig,
    layer_id: &str,
    heatmap_cache: &mut HeatmapCache,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    icon_requests: &mut dyn FnMut(&str),
    geo: Option<&GeoCollection>,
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
) -> GisPaintOutcome {
    let palette = ThemePalette::for_theme(cfg.theme);
    let outline = &cfg.outline;
    let is_hidden = |group: &str| cfg.hidden_groups.iter().any(|g| g == group);
    let boundary_group = match cfg.region_scope {
        RegionScope::China => "admin-china",
        RegionScope::World => "world-outline",
        RegionScope::Usa => "usa-outline",
        RegionScope::Custom => "custom-geojson",
    };
    let mut outcome = GisPaintOutcome::default();

    if !outline.transparent_bg {
        painter.rect_filled(rect, 0.0, palette.ocean);
    }

    let base_fill = parse_css_color(
        &outline.base_fill_color,
        Color32::from_rgb(0x26, 0x88, 0xeb),
    );
    let hover_fill = parse_css_color(
        &outline.hover_fill_color,
        Color32::from_rgb(0x38, 0xbd, 0xf8),
    );
    let selected_fill = parse_css_color(
        &outline.selected_fill_color,
        Color32::from_rgb(0xf5, 0x9e, 0x0b),
    );
    let border_col = parse_css_color(&outline.border_color, Color32::from_white_alpha(120));
    let glow_col = parse_css_color(&outline.outer_glow_color, palette.outer_glow);
    let shadow_col = parse_css_color(
        &outline.shadow_color,
        Color32::from_rgba_unmultiplied(2, 6, 23, 150),
    );
    let label_col = parse_css_color(&outline.label_color, palette.label_text);
    let bar_col = parse_css_color(&outline.bar_color, Color32::from_rgb(0x38, 0xbd, 0xf8));
    let breath_col = parse_css_color(
        &outline.breathing_color,
        Color32::from_rgb(0x22, 0xd3, 0xee),
    );
    let mut tooltip_info: Option<(Pos2, String, Option<f64>, Option<String>)> = None;
    let mut carousel_key: Option<String> = None;

    *hovered_region = None;
    let pointer_ll = pointer
        .filter(|pt| rect.contains(*pt))
        .map(|pt| camera.unproject(rect, pt));

    if let Some(collection) = geo {
        let is_world_relief =
            outline.transparent_bg && cfg.region_scope == RegionScope::World && base_fill.a() == 0;
        // Skip `100000_JD` across all outline passes because its thin capsule dashes simplify into
        // 180° hairpin miter spikes and China outline maps draw the dedicated South China Sea inset.
        let skip_feature = |feat: &GeoFeature| {
            feat.adcode.as_deref() == Some("100000_JD")
                || (cfg.region_scope == RegionScope::World
                    && (feat.name == "南极洲" || feat.name == "Antarctica"))
        };
        if let Some([lon, lat]) = pointer_ll
            && let Some(hit) = collection.hit_test(lon, lat)
            && !skip_feature(hit)
        {
            *hovered_region = Some(hit.adcode.clone().unwrap_or_else(|| hit.name.clone()));
            if clicked {
                outcome.clicked_region = Some((hit.adcode.clone(), hit.name.clone()));
            }
        }

        // Showcase auto-carousel (`展示设置 -> 播放动画` / `提示信息 -> 循环提示`):
        // cycles region highlight + tooltip when pointer is not actively hovering a region.
        let carousel_active = (outline.display_anim.enabled || outline.tooltip.cycle_tooltip)
            && hovered_region.is_none();
        if carousel_active {
            let candidates: Vec<&GeoFeature> = if !outline.data.is_empty() {
                outline
                    .data
                    .iter()
                    .filter_map(|d| {
                        collection.find_by_code_or_name(d.adcode.as_deref().unwrap_or(&d.name))
                    })
                    .filter(|f| !skip_feature(f))
                    .collect()
            } else {
                collection
                    .features
                    .iter()
                    .filter(|f| !skip_feature(f) && !f.name.is_empty())
                    .collect()
            };
            if !candidates.is_empty() {
                let delay = outline.display_anim.delay_sec.max(0.0);
                let step_sec = outline.display_anim.duration_sec.clamp(0.5, 30.0);
                let pause_sec = outline.display_anim.loop_interval_sec.max(0.0);
                let elapsed_after = (elapsed_sec - delay).max(0.0);
                let total_cycle = step_sec * candidates.len() as f64 + pause_sec;
                let t = if outline.display_anim.loop_play || outline.tooltip.cycle_tooltip {
                    elapsed_after % total_cycle.max(step_sec)
                } else {
                    elapsed_after.min(step_sec * candidates.len() as f64)
                };
                let idx = (t / step_sec).floor() as usize;
                if let Some(feat) = candidates.get(idx) {
                    let key = feat.adcode.clone().unwrap_or_else(|| feat.name.clone());
                    let sp = camera.project(rect, feat.center[0], feat.center[1]);
                    let matched_datum = outline.data.iter().find(|d| {
                        d.adcode
                            .as_deref()
                            .zip(feat.adcode.as_deref())
                            .is_some_and(|(a, b)| !a.is_empty() && a == b)
                            || (!d.name.is_empty() && feat.name.contains(&d.name))
                    });
                    let val = matched_datum.map(|d| d.value);
                    let custom_tip = matched_datum.and_then(|d| d.tooltip.clone());
                    carousel_key = Some(key);
                    if rect.contains(sp) {
                        tooltip_info = Some((sp, feat.name.clone(), val, custom_tip));
                    }
                }
            }
        }

        // Layer 1: 底图 (shadow, choropleth polygon fill, outer glow, solid/dashed/dotted borders, labels).
        if outline.show_base && !is_hidden(boundary_group) && !is_hidden("basemap") {
            let zoom_scale = ((camera.zoom - 3.5) * 0.12 + 1.0).clamp(0.85, 1.35) as f32;
            if outline.show_shadow {
                let offset = outline.shadow_blur.clamp(1.0, 24.0) * 0.7;
                let shadow_rect = rect.translate(vec2(offset, offset));
                for feat in &collection.features {
                    if skip_feature(feat) || !screen_bbox_intersects(feat.bounds, camera, rect) {
                        continue;
                    }
                    for poly in &feat.polygons {
                        if let Some(mesh) =
                            triangulate_polygon_mesh(poly, camera, shadow_rect, shadow_col)
                        {
                            painter.add(Shape::mesh(mesh));
                        }
                    }
                }
            }

            let adaptive_palette: Vec<Color32> = if outline.data_colors.len() >= 2 {
                outline
                    .data_colors
                    .iter()
                    .map(|c| parse_css_color(c, base_fill))
                    .collect()
            } else {
                vec![
                    Color32::from_rgb(30, 64, 175),
                    Color32::from_rgb(29, 78, 216),
                    Color32::from_rgb(37, 99, 235),
                    Color32::from_rgb(14, 165, 233),
                    Color32::from_rgb(56, 189, 248),
                ]
            };
            let max_datum = if outline.max_range_mode == "custom" && outline.max_range_value > 0.0 {
                outline.max_range_value
            } else {
                outline
                    .data
                    .iter()
                    .map(|d| d.value.max(0.0))
                    .fold(1.0_f64, f64::max)
            };
            let fill_tex = if outline.fill_type == "image"
                && is_safe_local_icon_url(&outline.fill_image_url)
            {
                let url = outline.fill_image_url.trim();
                if textures.is_empty() {
                    icon_requests(url);
                    None
                } else {
                    let mut key_buf = String::with_capacity(11 + url.len());
                    crate::tiles::write_plain_icon_cache_key(&mut key_buf, url);
                    if let Some((tid, _)) = textures.get(key_buf.as_str()) {
                        Some(*tid)
                    } else {
                        icon_requests(url);
                        None
                    }
                }
            } else {
                None
            };
            let sorted_ranges = sorted_choropleth_ranges(&outline.ranges);
            let mut label_candidates: Vec<(Pos2, &str, Color32, bool, f32)> = Vec::new();
            let safe_label_rect = rect.shrink(12.0);

            struct BorderEntry {
                feat_idx: usize,
                custom_border: Option<Color32>,
                custom_bw: Option<f32>,
                is_hovered: bool,
                is_selected: bool,
            }
            // Pass 2: polygon fills + tooltip/label collection (keeps fills strictly beneath all borders & glow).
            let mut border_entries: Vec<BorderEntry> =
                Vec::with_capacity(collection.features.len());
            for (feat_idx, feat) in collection.features.iter().enumerate() {
                if skip_feature(feat) || !screen_bbox_intersects(feat.bounds, camera, rect) {
                    continue;
                }
                let key = feat.adcode.as_deref().unwrap_or(feat.name.as_str());
                let is_hovered =
                    hovered_region.as_deref() == Some(key) || carousel_key.as_deref() == Some(key);
                let is_selected = selected_region.as_deref() == Some(key);

                let matched_datum = outline.data.iter().find(|d| {
                    d.adcode
                        .as_deref()
                        .zip(feat.adcode.as_deref())
                        .is_some_and(|(a, b)| !a.is_empty() && a == b)
                        || (!d.name.is_empty() && feat.name.contains(&d.name))
                });
                let datum_val = matched_datum.map(|d| d.value);

                if hovered_region.as_deref() == Some(key)
                    && let Some(pt) = pointer
                {
                    tooltip_info = Some((
                        pt,
                        feat.name.clone(),
                        datum_val,
                        matched_datum.and_then(|d| d.tooltip.clone()),
                    ));
                }

                let (fill, custom_border, custom_bw, custom_text) = if is_selected {
                    (selected_fill, None, None, None)
                } else if is_hovered {
                    (hover_fill, None, None, None)
                } else if outline.color_mode == "custom"
                    && let Some(val) = datum_val
                    && let Some(range) = match_sorted_choropleth_range(&sorted_ranges, val)
                {
                    (
                        parse_css_color(&range.fill_color, base_fill),
                        range
                            .border_color
                            .as_deref()
                            .map(|c| parse_css_color(c, border_col)),
                        range.border_width,
                        range
                            .text_color
                            .as_deref()
                            .map(|c| parse_css_color(c, label_col)),
                    )
                } else if let Some(val) = datum_val
                    && outline.color_mode != "custom"
                {
                    let ratio = (val.max(0.0) / max_datum).clamp(0.0, 1.0);
                    let idx = (ratio * (adaptive_palette.len() - 1) as f64).round() as usize;
                    (
                        adaptive_palette[idx.min(adaptive_palette.len() - 1)],
                        None,
                        None,
                        None,
                    )
                } else {
                    (base_fill, None, None, None)
                };

                if fill.a() > 0 {
                    for poly in &feat.polygons {
                        if let Some(mut mesh) = triangulate_polygon_mesh(poly, camera, rect, fill) {
                            if let Some(tid) = fill_tex {
                                let tile_scale = if outline.fill_image_mode == "tile" {
                                    4.0_f32
                                } else {
                                    1.0_f32
                                };
                                mesh.texture_id = tid;
                                for v in &mut mesh.vertices {
                                    let u = ((v.pos.x - rect.left()) / rect.width().max(1.0))
                                        * tile_scale;
                                    let vv = ((v.pos.y - rect.top()) / rect.height().max(1.0))
                                        * tile_scale;
                                    v.uv = pos2(u, vv);
                                    v.color = Color32::WHITE;
                                }
                            }
                            painter.add(Shape::mesh(mesh));
                        }
                    }
                }
                border_entries.push(BorderEntry {
                    feat_idx,
                    custom_border,
                    custom_bw,
                    is_hovered,
                    is_selected,
                });

                if outline.show_labels && !feat.name.is_empty() && rect.width() >= 220.0 {
                    let sp = camera.project(rect, feat.center[0], feat.center[1]);
                    if safe_label_rect.contains(sp) {
                        label_candidates.push((
                            sp,
                            shorten_region_label(&feat.name),
                            custom_text.unwrap_or(label_col),
                            is_hovered || is_selected,
                            feature_bbox_area_px(feat, camera, rect),
                        ));
                    }
                }
            }

            // Pass 3: crisp internal dividers first, then outer-silhouette glow/border & active highlight.
            let base_border_w = if is_world_relief {
                0.85
            } else {
                outline.border_width.clamp(0.4, 8.0)
            };
            let outer_border_col = if outline.outer_border_color.trim().is_empty() {
                glow_col
            } else {
                parse_css_color(&outline.outer_border_color, glow_col)
            };
            let outer_border_w = outline.outer_border_width.clamp(0.0, 8.0);
            let glow_strength = outline.outer_glow_strength.clamp(0.0, 4.0);
            let mut active_rings: Vec<(Vec<Pos2>, bool)> = Vec::new();
            let mut outer_runs_buf: Vec<(Vec<Pos2>, bool, Stroke)> = Vec::new();
            let mut projected_buf: Vec<Pos2> = Vec::with_capacity(1024);
            for &BorderEntry {
                feat_idx,
                custom_border,
                custom_bw,
                is_hovered,
                is_selected,
            } in &border_entries
            {
                let feat = &collection.features[feat_idx];
                let bstroke = Stroke::new(
                    custom_bw.unwrap_or(base_border_w),
                    custom_border.unwrap_or(border_col),
                );
                for poly in &feat.polygons {
                    let norm = poly.outer_norm(camera.projection);
                    project_norm_ring_into(&mut projected_buf, norm, camera, rect);
                    let ring_pts = simplify_projected_ring(&projected_buf, MIN_BORDER_STEP_PX);
                    if ring_pts.len() < 3 {
                        continue;
                    }
                    if is_selected || is_hovered {
                        active_rings.push((ring_pts.clone(), is_selected));
                    }
                    paint_styled_closed_ring(painter, &ring_pts, bstroke, &outline.border_style);
                    if !is_world_relief && (outer_border_w > 0.05 || glow_strength > 0.05) {
                        let outer_stroke = Stroke::new(
                            custom_bw.unwrap_or(outer_border_w * zoom_scale),
                            custom_border.unwrap_or(outer_border_col),
                        );
                        if poly.outer_edges.is_empty() {
                            outer_runs_buf.push((ring_pts, true, outer_stroke));
                        } else {
                            for run in collect_outer_border_runs(
                                &projected_buf,
                                &poly.outer_edges,
                                MIN_BORDER_STEP_PX,
                            ) {
                                outer_runs_buf.push((run, false, outer_stroke));
                            }
                        }
                    }
                }
            }
            if !is_world_relief {
                if glow_strength > 0.05 {
                    let glow_scale = (zoom_scale * glow_strength).clamp(0.4, 3.0);
                    for (pts, closed, _) in &outer_runs_buf {
                        paint_outer_glow_3layer(painter, pts, *closed, glow_col, glow_scale);
                    }
                }
                if outer_border_w > 0.05 {
                    for (pts, closed, stroke) in outer_runs_buf {
                        if closed {
                            paint_styled_closed_ring(painter, &pts, stroke, &outline.border_style);
                        } else {
                            painter.add(Shape::Path(PathShape::line(pts, stroke)));
                        }
                    }
                }
            }
            for (ring_pts, is_selected) in active_rings {
                let hl_col = if is_selected {
                    Color32::from_rgb(245, 158, 11)
                } else {
                    glow_col
                };
                if !is_world_relief {
                    paint_outer_glow_3layer(painter, &ring_pts, true, hl_col, zoom_scale);
                }
                painter.add(Shape::Path(closed_ring_path_safe(
                    &ring_pts,
                    Stroke::new(1.9 * zoom_scale, hl_col),
                )));
            }

            if !label_candidates.is_empty() {
                label_candidates.sort_by(|a, b| b.3.cmp(&a.3).then_with(|| b.4.total_cmp(&a.4)));
                let font = FontId::proportional(outline.label_size.clamp(8.5, 18.0));
                let mut placed_labels: Vec<Rect> = Vec::with_capacity(label_candidates.len());
                for (sp, short, color, _active, _area) in label_candidates {
                    let galley = painter.layout_no_wrap(short.to_owned(), font.clone(), color);
                    let label_rect = Rect::from_center_size(sp, galley.size() + vec2(6.0, 3.0));
                    if !outline.force_show_labels
                        && !try_place_label(&mut placed_labels, label_rect)
                    {
                        continue;
                    }
                    let lum = 0.299 * f32::from(color.r())
                        + 0.587 * f32::from(color.g())
                        + 0.114 * f32::from(color.b());
                    let halo_col = if lum < 110.0 {
                        Color32::from_rgba_unmultiplied(244, 248, 252, 220)
                    } else if is_world_relief {
                        palette.label_shadow
                    } else {
                        Color32::from_rgba_unmultiplied(3, 10, 24, 225)
                    };
                    paint_galley_with_halo(painter, sp, galley, halo_col, 1.0);
                }
            }
        }

        // Layer 2: 呼吸点 (prefers isolated `breathing_data` over base `data`)
        if outline.show_breathing {
            let breathing_src = if !outline.breathing_data.is_empty() {
                &outline.breathing_data
            } else {
                &outline.data
            };
            let max_b_val = breathing_src
                .iter()
                .map(|d| d.value.max(0.0))
                .fold(1.0_f64, f64::max);
            let points: Vec<(Pos2, String, f64, Option<String>)> = if !breathing_src.is_empty() {
                breathing_src
                    .iter()
                    .filter_map(|d| {
                        let ll = d.lon_lat.or_else(|| {
                            collection
                                .find_by_code_or_name(d.adcode.as_deref().unwrap_or(&d.name))
                                .map(|f| f.center)
                        })?;
                        Some((
                            camera.project(rect, ll[0], ll[1]),
                            d.name.clone(),
                            d.value.max(0.0),
                            d.tooltip.clone(),
                        ))
                    })
                    .collect()
            } else {
                collection
                    .features
                    .iter()
                    .filter(|f| !skip_feature(f))
                    .take(8)
                    .enumerate()
                    .map(|(i, f)| {
                        (
                            camera.project(rect, f.center[0], f.center[1]),
                            shorten_region_label(&f.name).to_owned(),
                            (8 - i) as f64 / 8.0,
                            None,
                        )
                    })
                    .collect()
            };
            let has_range = outline.breathing_max_radius > outline.breathing_min_radius
                && outline.breathing_min_radius > 0.5;
            for (idx, (p, name, val, b_tip)) in points.into_iter().enumerate() {
                if !rect.contains(p) {
                    continue;
                }
                let phase = (elapsed_sec * 0.85 + idx as f64 * 0.23).fract() as f32;
                let r = if has_range {
                    let frac = if !breathing_src.is_empty() {
                        (val / max_b_val).clamp(0.0, 1.0) as f32
                    } else {
                        val.clamp(0.0, 1.0) as f32
                    };
                    (outline.breathing_min_radius
                        + (outline.breathing_max_radius - outline.breathing_min_radius) * frac)
                        .clamp(2.0, 28.0)
                } else {
                    outline.breathing_radius.clamp(2.5, 16.0)
                };
                if let Some(pt) = pointer
                    && pt.distance(p) <= (r + 6.0).max(10.0)
                    && (b_tip.is_some() || !breathing_src.is_empty())
                {
                    tooltip_info = Some((pt, name.clone(), Some(val), b_tip));
                }
                painter.circle_stroke(
                    p,
                    r + phase * r * 3.0,
                    Stroke::new(1.2, breath_col.gamma_multiply(1.0 - phase)),
                );
                paint_breathing_symbol(painter, p, r, &outline.breathing_shape, breath_col);
                if outline.breathing_show_name && !name.is_empty() {
                    painter.text(
                        pos2(p.x, p.y - r - 4.0),
                        Align2::CENTER_BOTTOM,
                        name,
                        FontId::proportional(9.5),
                        label_col,
                    );
                }
            }
        }

        // Layer 4: 柱状 (prefers isolated `bar_data` over base `data`; falls back to sample top-8 when empty).
        if outline.show_bars {
            let max_h = outline.bar_max_height.clamp(12.0, 140.0);
            let bw = outline.bar_width.clamp(3.0, 24.0);
            let bar_src = if !outline.bar_data.is_empty() {
                &outline.bar_data
            } else {
                &outline.data
            };
            let bar_items: Vec<(Pos2, f64)> = if !bar_src.is_empty() {
                let max_v = if outline.max_range_mode == "custom" && outline.max_range_value > 0.0 {
                    outline.max_range_value
                } else {
                    bar_src
                        .iter()
                        .map(|d| d.value.max(0.0))
                        .fold(1.0_f64, f64::max)
                };
                bar_src
                    .iter()
                    .filter_map(|d| {
                        let ll = d.lon_lat.or_else(|| {
                            collection
                                .find_by_code_or_name(d.adcode.as_deref().unwrap_or(&d.name))
                                .map(|f| f.center)
                        })?;
                        Some((
                            camera.project(rect, ll[0], ll[1]),
                            (d.value.max(0.0) / max_v).clamp(0.0, 1.0),
                        ))
                    })
                    .collect()
            } else {
                collection
                    .features
                    .iter()
                    .filter(|f| !skip_feature(f))
                    .take(8)
                    .enumerate()
                    .map(|(i, f)| {
                        let sample_frac = (0.95 - i as f64 * 0.09).clamp(0.25, 1.0);
                        (camera.project(rect, f.center[0], f.center[1]), sample_frac)
                    })
                    .collect()
            };
            for (base, frac) in bar_items {
                if !rect.contains(base) {
                    continue;
                }
                let bh = (frac as f32 * max_h).max(4.0);
                let bar_rect = Rect::from_min_max(
                    pos2(base.x - bw * 0.5, base.y - bh),
                    pos2(base.x + bw * 0.5, base.y),
                );
                painter.rect_filled(bar_rect, 1.0, bar_col);
                painter.rect_filled(
                    Rect::from_min_max(
                        bar_rect.left_top(),
                        pos2(bar_rect.right(), bar_rect.top() + 3.0),
                    ),
                    1.0,
                    Color32::WHITE.gamma_multiply(0.7),
                );
            }
        }
    }

    // Layer 3: 热力 (independent of GeoJSON load state so heat points render immediately).
    if outline.show_heatmap && !is_hidden("heatmap") {
        let heat_grad = if !outline.heat_colors.is_empty() {
            &outline.heat_colors
        } else {
            &cfg.heatmap_gradient
        };
        paint_heatmap(
            painter,
            rect,
            camera,
            layer_id,
            heatmap_cache,
            HeatmapParams {
                points: &cfg.heat_points,
                radius_px: outline.heat_radius,
                blur: outline.heat_blur,
                opacity: outline.heat_opacity,
                min_opacity: outline.heat_min_opacity,
                gradient: heat_grad,
            },
        );
    }

    // Layers 5, 6, 7: 路线 / 飞线 / 标记.
    let mut plotting_tooltip_painted = false;
    if outline.show_routes
        || outline.show_flylines
        || outline.show_markers
        || !cfg.elements.is_empty()
        || !cfg.shapes.is_empty()
        || !cfg.path_animations.is_empty()
    {
        let mut sub_cfg = cfg.clone();
        if !outline.show_routes {
            sub_cfg.polylines.clear();
        } else {
            for pl in &mut sub_cfg.polylines {
                pl.color.get_or_insert_with(|| outline.route_color.clone());
                pl.width.get_or_insert(outline.route_width);
                if outline.route_dashed {
                    pl.pattern = Some("dashed".to_owned());
                } else {
                    pl.pattern
                        .get_or_insert_with(|| outline.route_pattern.clone());
                }
            }
        }
        if !outline.show_flylines {
            sub_cfg.flylines.clear();
        } else {
            for fl in &mut sub_cfg.flylines {
                fl.color
                    .get_or_insert_with(|| outline.flyline_color.clone());
                fl.width.get_or_insert(outline.flyline_width);
                fl.curvature.get_or_insert(outline.flyline_curvature);
                fl.speed.get_or_insert(outline.flyline_speed);
                if outline.flyline_highlight {
                    fl.trail_glow = Some(true);
                }
                if outline.flyline_anim_type == "route" {
                    fl.line_style.get_or_insert_with(|| "straight".to_owned());
                }
            }
        }
        if !outline.show_markers {
            sub_cfg.markers.clear();
        } else {
            sub_cfg.marker_layer_style.opacity = outline.marker_opacity.clamp(0.08, 1.0);
            if outline.marker_width > 4.0 {
                sub_cfg.marker_layer_style.width = outline.marker_width;
            }
            if outline.marker_height > 4.0 {
                sub_cfg.marker_layer_style.height = outline.marker_height;
            }
            if !outline.marker_image_url.trim().is_empty() {
                sub_cfg.marker_layer_style.icon_url = outline.marker_image_url.clone();
            }
            sub_cfg.marker_layer_style.label.show = outline.marker_show_name;
            sub_cfg.marker_layer_style.label.offset_x = outline.marker_name_offset[0];
            sub_cfg.marker_layer_style.label.offset_y = outline.marker_name_offset[1];
            for mk in &mut sub_cfg.markers {
                mk.color.get_or_insert_with(|| outline.marker_color.clone());
                mk.size.get_or_insert(outline.marker_size);
                mk.shape.get_or_insert_with(|| outline.marker_shape.clone());
            }
        }
        let plot_hits = paint_plotting_layers(
            painter,
            rect,
            camera,
            &sub_cfg,
            textures,
            icon_requests,
            geo,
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
        plotting_tooltip_painted = plot_hits.hovered_tooltip_painted;
    }

    // Optional geographic coordinate axes (`轴`).
    if outline.show_axis {
        paint_outline_axes(
            painter,
            rect,
            camera,
            &outline.axis_x_label,
            &outline.axis_y_label,
            label_col,
        );
    }

    // Hover / Carousel tooltip card (`提示信息`).
    if !plotting_tooltip_painted
        && outline.show_tooltip
        && outline.tooltip.enabled
        && let Some((pt, name, val, custom_tip)) = tooltip_info
        && !name.is_empty()
    {
        let tip = &outline.tooltip;
        let name_col = parse_css_color(&tip.name_color, Color32::WHITE);
        let val_col = parse_css_color(&tip.value_color, Color32::from_rgb(56, 189, 248));
        let bg_col = parse_css_color(
            &tip.bg_color,
            Color32::from_rgba_unmultiplied(15, 23, 42, 232),
        );
        let pad_x = tip.padding_x.clamp(4.0, 28.0);
        let pad_y = tip.padding_y.clamp(2.0, 18.0);
        let radius = tip.border_radius.clamp(0.0, 16.0);
        let font_sz = tip.name_font_size.clamp(9.0, 22.0);
        let font = FontId::proportional(font_sz);
        let title_galley = if tip.show_title && !tip.title_text.trim().is_empty() {
            Some(painter.layout_no_wrap(
                tip.title_text.trim().to_owned(),
                FontId::proportional((font_sz - 1.0).max(9.0)),
                name_col.gamma_multiply(0.78),
            ))
        } else {
            None
        };
        let name_galley = painter.layout_no_wrap(
            if val.is_some() {
                format!("{name}: ")
            } else {
                name
            },
            font.clone(),
            name_col,
        );
        let val_galley = val.map(|v| {
            let formatted = format_tooltip_number(
                v,
                tip.decimal_places,
                tip.data_format == "percent",
                tip.thousand_separator,
            );
            painter.layout_no_wrap(formatted, font.clone(), val_col)
        });
        let custom_galley = custom_tip
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| {
                painter.layout_no_wrap(
                    s.to_owned(),
                    FontId::proportional((font_sz - 1.0).max(9.0)),
                    name_col.gamma_multiply(0.88),
                )
            });
        let row_w = name_galley.size().x + val_galley.as_ref().map_or(0.0, |g| g.size().x);
        let row_h = name_galley
            .size()
            .y
            .max(val_galley.as_ref().map_or(0.0, |g| g.size().y));
        let title_w = title_galley.as_ref().map_or(0.0, |g| g.size().x);
        let title_h = title_galley.as_ref().map_or(0.0, |g| g.size().y + 3.0);
        let custom_w = custom_galley.as_ref().map_or(0.0, |g| g.size().x);
        let custom_h = custom_galley.as_ref().map_or(0.0, |g| g.size().y + 3.0);
        let box_size = vec2(
            row_w.max(title_w).max(custom_w) + pad_x * 2.0,
            title_h + row_h + custom_h + pad_y * 2.0,
        );
        let tip_pos = pos2(
            (pt.x + 12.0)
                .min(rect.right() - box_size.x - 4.0)
                .max(rect.left() + 4.0),
            (pt.y - box_size.y - 8.0).max(rect.top() + 8.0),
        );
        let box_rect = Rect::from_min_size(tip_pos, box_size);
        painter.rect_filled(box_rect, radius, bg_col);
        painter.rect_stroke(
            box_rect,
            radius,
            Stroke::new(1.0, glow_col.gamma_multiply(0.8)),
            StrokeKind::Inside,
        );
        let mut cursor_y = box_rect.top() + pad_y;
        if let Some(tg) = title_galley {
            let th = tg.size().y;
            painter.galley(pos2(box_rect.left() + pad_x, cursor_y), tg, name_col);
            cursor_y += th + 3.0;
        }
        let name_w = name_galley.size().x;
        painter.galley(
            pos2(box_rect.left() + pad_x, cursor_y),
            name_galley,
            name_col,
        );
        if let Some(vg) = val_galley {
            painter.galley(
                pos2(box_rect.left() + pad_x + name_w, cursor_y),
                vg,
                val_col,
            );
        }
        if let Some(cg) = custom_galley {
            painter.galley(
                pos2(box_rect.left() + pad_x, cursor_y + row_h + 3.0),
                cg,
                name_col,
            );
        }
    }

    // Color-ramp Legend (`图例`, supporting all 6 anchor positions, icon shapes, glow & data range labels).
    if outline.legend.enabled && rect.width() >= 220.0 && rect.height() >= 140.0 {
        let stops: Vec<Color32> = if outline.data_colors.len() >= 2 {
            outline
                .data_colors
                .iter()
                .map(|c| parse_css_color(c, base_fill))
                .collect()
        } else {
            vec![
                Color32::from_rgb(30, 64, 175),
                Color32::from_rgb(37, 99, 235),
                Color32::from_rgb(14, 165, 233),
                Color32::from_rgb(56, 189, 248),
            ]
        };
        let swatch_sz = outline.legend.icon_size.clamp(6.0, 20.0);
        let bar_w = (104.0_f32)
            .max(stops.len() as f32 * (swatch_sz + outline.legend.item_gap.clamp(0.0, 14.0) * 0.4));
        let bar_h = swatch_sz.clamp(7.0, 14.0);
        let is_scroll_legend = outline.legend.legend_type.eq_ignore_ascii_case("scroll");
        let card_w = if is_scroll_legend {
            (bar_w + 34.0).min((rect.width() - 24.0).max(96.0))
        } else {
            bar_w + 20.0
        };
        let card_h = bar_h + 26.0;
        let pad = 12.0_f32;
        let pos = match outline.legend.position.as_str() {
            "top-left" => pos2(rect.left() + pad, rect.top() + pad),
            "top-center" => pos2(rect.center().x - card_w * 0.5, rect.top() + pad),
            "bottom-left" => pos2(rect.left() + pad, rect.bottom() - pad - card_h),
            "bottom-center" => pos2(rect.center().x - card_w * 0.5, rect.bottom() - pad - card_h),
            "bottom-right" => pos2(rect.right() - pad - card_w, rect.bottom() - pad - card_h),
            _ => pos2(rect.right() - pad - card_w, rect.top() + pad),
        };
        let leg_rect = Rect::from_min_size(pos, vec2(card_w, card_h));
        if !outline.legend.glow_color.trim().is_empty() && outline.legend.glow_blur > 0.5 {
            let gcol = parse_css_color(&outline.legend.glow_color, glow_col);
            let expand = (outline.legend.glow_blur * 0.35).clamp(1.0, 8.0);
            painter.rect_stroke(
                leg_rect.expand(expand),
                4.0,
                Stroke::new(1.5, gcol.gamma_multiply(0.55)),
                StrokeKind::Outside,
            );
        }
        painter.rect_filled(
            leg_rect,
            3.0,
            Color32::from_rgba_unmultiplied(15, 23, 42, 208),
        );
        let seg_w =
            (card_w - if is_scroll_legend { 34.0 } else { 20.0 }) / stops.len().max(1) as f32;
        let swatch_left = leg_rect.left() + if is_scroll_legend { 17.0 } else { 10.0 };
        if is_scroll_legend {
            let leg_hint_col =
                parse_css_color(&outline.legend.text_color, Color32::from_rgb(186, 230, 253));
            painter.text(
                pos2(leg_rect.left() + 5.0, leg_rect.top() + 8.0 + bar_h * 0.5),
                Align2::LEFT_CENTER,
                "‹",
                FontId::proportional(11.0),
                leg_hint_col,
            );
            painter.text(
                pos2(leg_rect.right() - 5.0, leg_rect.top() + 8.0 + bar_h * 0.5),
                Align2::RIGHT_CENTER,
                "›",
                FontId::proportional(11.0),
                leg_hint_col,
            );
        }
        for (i, &col) in stops.iter().enumerate() {
            let sr = Rect::from_min_size(
                pos2(swatch_left + i as f32 * seg_w, leg_rect.top() + 8.0),
                vec2((seg_w - 1.0).max(4.0), bar_h),
            );
            match outline.legend.icon_shape.as_str() {
                "circle" => {
                    painter.circle_filled(sr.center(), bar_h * 0.5, col);
                }
                "roundRect" => {
                    painter.rect_filled(sr, 3.0, col);
                }
                "diamond" => {
                    let c = sr.center();
                    let r = bar_h * 0.52;
                    painter.add(Shape::convex_polygon(
                        vec![
                            pos2(c.x, c.y - r),
                            pos2(c.x + r, c.y),
                            pos2(c.x, c.y + r),
                            pos2(c.x - r, c.y),
                        ],
                        col,
                        Stroke::NONE,
                    ));
                }
                "triangle" => {
                    let c = sr.center();
                    let r = bar_h * 0.52;
                    painter.add(Shape::convex_polygon(
                        vec![
                            pos2(c.x, c.y - r),
                            pos2(c.x + r, c.y + r),
                            pos2(c.x - r, c.y + r),
                        ],
                        col,
                        Stroke::NONE,
                    ));
                }
                _ => {
                    painter.rect_filled(
                        Rect::from_min_size(
                            pos2(swatch_left + i as f32 * seg_w, leg_rect.top() + 8.0),
                            vec2(seg_w + 0.5, bar_h),
                        ),
                        0.0,
                        col,
                    );
                }
            }
        }
        let leg_text_col =
            parse_css_color(&outline.legend.text_color, Color32::from_rgb(226, 241, 255));
        let leg_font = FontId::proportional(outline.legend.font_size.clamp(8.5, 16.0));
        let high_label = if outline.max_range_mode == "custom" && outline.max_range_value > 0.0 {
            format!("高 ({:.0})", outline.max_range_value)
        } else if !outline.data.is_empty() {
            let mx = outline
                .data
                .iter()
                .map(|d| d.value.max(0.0))
                .fold(0.0_f64, f64::max);
            format!("高 ({mx:.0})")
        } else {
            "高".to_owned()
        };
        painter.text(
            pos2(leg_rect.left() + 10.0, leg_rect.bottom() - 4.0),
            Align2::LEFT_BOTTOM,
            "低",
            leg_font.clone(),
            leg_text_col,
        );
        painter.text(
            pos2(leg_rect.right() - 10.0, leg_rect.bottom() - 4.0),
            Align2::RIGHT_BOTTOM,
            high_label,
            leg_font,
            leg_text_col,
        );
    }

    // China outline map automatically draws the South China Sea inset when enabled.
    if outline.show_minimap
        && cfg.region_scope == RegionScope::China
        && cfg.active_adcode == "100000"
        && rect.width() >= 280.0
        && rect.height() >= 180.0
    {
        let inset_rect = if outline.show_axis && rect.height() >= 210.0 {
            Rect::from_min_max(rect.min, pos2(rect.right(), rect.bottom() - 40.0))
        } else {
            rect
        };
        draw_south_china_sea_inset_styled(painter, inset_rect, palette, outline.transparent_bg);
    }

    if can_drill_back && outline.show_back_button {
        let label = if cfg.back_button_text.trim().is_empty() {
            "返回上一级"
        } else {
            cfg.back_button_text.trim()
        };
        let text = format!("← {label}");
        let btn_h = outline.back_button_size.clamp(18.0, 48.0);
        let font_sz = (btn_h * 0.48).clamp(10.0, 20.0);
        let text_col = if outline.back_button_color.trim().is_empty() {
            palette.back_btn_text
        } else {
            parse_css_color(&outline.back_button_color, palette.back_btn_text)
        };
        let galley = painter.layout_no_wrap(text.clone(), FontId::proportional(font_sz), text_col);
        let btn_size = vec2(galley.size().x + 20.0, btn_h.max(galley.size().y + 8.0));
        let margin = 12.0;
        let btn_pos = match outline
            .back_button_position
            .trim()
            .to_ascii_lowercase()
            .as_str()
        {
            "top-right" => pos2(rect.right() - margin - btn_size.x, rect.top() + margin),
            "bottom-left" => pos2(rect.left() + margin, rect.bottom() - margin - btn_size.y),
            "bottom-right" => pos2(
                rect.right() - margin - btn_size.x,
                rect.bottom() - margin - btn_size.y,
            ),
            _ => pos2(rect.left() + margin, rect.top() + margin),
        };
        let btn_rect = Rect::from_min_size(btn_pos, btn_size);
        let is_btn_hovered = pointer.is_some_and(|p| btn_rect.contains(p));
        let bg = if is_btn_hovered {
            Color32::from_rgba_unmultiplied(16, 46, 88, 245)
        } else {
            palette.back_btn_bg
        };
        painter.rect_filled(btn_rect, 3.0, bg);
        painter.rect_stroke(
            btn_rect,
            3.0,
            Stroke::new(
                1.1,
                if is_btn_hovered {
                    text_col
                } else {
                    palette.back_btn_border
                },
            ),
            StrokeKind::Inside,
        );
        painter.text(
            btn_rect.center(),
            Align2::CENTER_CENTER,
            text,
            FontId::proportional(font_sz),
            text_col,
        );
        outcome.back_button_rect = Some(btn_rect);
        if clicked && pointer.is_some_and(|p| btn_rect.contains(p)) {
            outcome.back_clicked = true;
            outcome.clicked_region = None;
            outcome.clicked_marker = None;
            outcome.clicked_element = None;
        }
    }

    outcome
}

pub(crate) fn paint_styled_closed_ring(
    painter: &Painter,
    pts: &[Pos2],
    stroke: Stroke,
    style: &str,
) {
    match style {
        "dashed" | "dotted" => {
            let dash = if style == "dotted" { 2.5_f32 } else { 7.0_f32 };
            let gap = if style == "dotted" { 4.5_f32 } else { 5.0_f32 };
            let period = dash + gap;
            let n = pts.len();
            if n < 2 {
                return;
            }
            // Carry continuous arc-length phase across vertices so fine curves (circles,
            // high-resolution GeoJSON boundaries) still produce crisp dashes instead of solid rings.
            let mut phase = 0.0_f32;
            for i in 0..n {
                let a = pts[i];
                let b = pts[(i + 1) % n];
                let v = b - a;
                let len = v.length();
                if len < 0.01 {
                    continue;
                }
                let dir = v / len;
                let mut pos = 0.0_f32;
                while pos < len {
                    let rem = len - pos;
                    if phase < dash {
                        let draw = (dash - phase).min(rem);
                        if draw > 0.01 {
                            painter.line_segment([a + dir * pos, a + dir * (pos + draw)], stroke);
                        }
                        pos += draw;
                        phase += draw;
                        if phase >= period - 1e-4 {
                            phase = 0.0;
                        }
                    } else {
                        let skip = (period - phase).min(rem);
                        pos += skip;
                        phase += skip;
                        if phase >= period - 1e-4 {
                            phase = 0.0;
                        }
                    }
                }
            }
        }
        _ => {
            painter.add(Shape::Path(closed_ring_path_safe(pts, stroke)));
        }
    }
}
