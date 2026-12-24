//! Pure-egui rendering for 2D plotting layers: markers (+ spatial clustering + hide-outside-region),
//! flylines (curved/straight + comet trail), polylines (stripe/arrow flow animations),
//! circles/polygons, and path animations.

use std::fmt::Write as _;

use rustc_hash::FxHashMap;

use egui::{
    Align2, Color32, FontId, Painter, Pos2, Rect, Shape, Stroke, TextureId, epaint::PathShape,
    pos2, vec2,
};

use crate::{
    basemap::paint_galley_with_halo,
    config::{EndpointStyleConfig, MapMarker, WhaleMap2dConfig},
    geojson::GeoCollection,
    paint_gis::closed_ring_path_safe,
    paint_outline::paint_styled_closed_ring,
    proj::{Camera2d, haversine_distance_m},
    theme::{ThemePalette, parse_css_color},
    tiles::{write_element_icon_cache_key, write_plain_icon_cache_key},
};

/// Result of marker hit-testing for click/hover interaction.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HitMarker {
    /// Marker ID.
    pub id: String,
    /// Marker display name.
    pub name: String,
    /// Optional linked popup layer ID.
    pub popup_layer_id: Option<String>,
}

/// Result of industry element (`元素层` / `默认元素 | v4.7.14`) hit-testing for click/hover interaction.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HitElement {
    /// Element ID.
    pub id: String,
    /// Element display name.
    pub name: String,
    /// Optional linked popup layer ID (`面板设置`).
    pub popup_layer_id: Option<String>,
}

/// Combined marker & element click outcomes returned by [`paint_plotting_layers`].
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct PlottingHitOutcome {
    /// Clicked marker pin, if any.
    pub clicked_marker: Option<HitMarker>,
    /// Clicked clickable industry element, if any.
    pub clicked_element: Option<HitElement>,
    /// Whether a marker or flyline hover tooltip card was rendered this frame.
    pub hovered_tooltip_painted: bool,
}

#[derive(Debug, Clone)]
struct FloatingOverlayCard {
    anchor: Pos2,
    title: String,
    value: Option<f64>,
    body: String,
}

#[derive(Debug, Default)]
struct MarkerPaintResult {
    clicked: Option<HitMarker>,
    hovered_tooltip: Option<FloatingOverlayCard>,
    selected_popup: Option<FloatingOverlayCard>,
}

/// Paints all plotting layers and returns any marker or element clicked this frame.
#[allow(clippy::too_many_arguments)]
pub fn paint_plotting_layers(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    cfg: &WhaleMap2dConfig,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    icon_requests: &mut dyn FnMut(&str),
    active_geo: Option<&GeoCollection>,
    elapsed_sec: f64,
    pointer: Option<Pos2>,
    clicked: bool,
    hovered_marker_id: &mut Option<String>,
    selected_marker_id: &Option<String>,
    hovered_element_id: &mut Option<String>,
    selected_element_id: &Option<String>,
) -> PlottingHitOutcome {
    let is_hidden = |group: &str| cfg.hidden_groups.iter().any(|g| g == group);
    if !is_hidden("shapes") {
        paint_shapes(
            painter,
            rect,
            camera,
            cfg,
            !is_hidden("circles") && cfg.circle_layer_style.visible,
            !is_hidden("polygons") && cfg.polygon_layer_style.visible,
            pointer,
        );
    }
    if !is_hidden("polylines") && cfg.polyline_layer_style.visible {
        paint_polylines(painter, rect, camera, cfg, elapsed_sec, pointer);
    }
    let hovered_flyline_tip = if !is_hidden("flylines") && cfg.flyline_layer_style.visible {
        paint_flylines(
            painter,
            rect,
            camera,
            cfg,
            textures,
            icon_requests,
            elapsed_sec,
            pointer,
        )
    } else {
        None
    };
    if !is_hidden("path-anims") {
        paint_path_animations(painter, rect, camera, cfg, elapsed_sec);
    }
    let clicked_element = if is_hidden("elements") {
        *hovered_element_id = None;
        None
    } else {
        paint_elements(
            painter,
            rect,
            camera,
            cfg,
            textures,
            icon_requests,
            elapsed_sec,
            pointer,
            clicked,
            hovered_element_id,
            selected_element_id,
        )
    };
    let marker_res = if is_hidden("markers")
        || !cfg.marker_layer_style.visible
        || camera.zoom < cfg.marker_layer_style.min_zoom
        || camera.zoom > cfg.marker_layer_style.max_zoom
    {
        *hovered_marker_id = None;
        MarkerPaintResult::default()
    } else {
        paint_markers(
            painter,
            rect,
            camera,
            cfg,
            textures,
            icon_requests,
            active_geo,
            elapsed_sec,
            pointer,
            clicked,
            hovered_marker_id,
            selected_marker_id,
        )
    };
    if let Some(popup) = marker_res.selected_popup {
        paint_marker_popup_card(painter, rect, &popup, cfg.theme.is_dark());
    }
    let mut hovered_tooltip_painted = false;
    if let Some(tip) = marker_res.hovered_tooltip.or(hovered_flyline_tip)
        && rect.width() >= 48.0
        && rect.height() >= 32.0
        && !tip.body.is_empty()
    {
        paint_plotting_tooltip_card(painter, rect, &tip, cfg.theme.is_dark());
        hovered_tooltip_painted = true;
    }
    PlottingHitOutcome {
        clicked_marker: marker_res.clicked,
        clicked_element,
        hovered_tooltip_painted,
    }
}

pub(crate) fn is_safe_local_icon_url(url: &str) -> bool {
    let u = url.trim();
    !u.is_empty()
        && !u.contains("..")
        && (u.starts_with("/kits/map2d/icons/")
            || u.starts_with("/kits/modellib/thumbs/")
            || u.starts_with("/kits/plotting/thumbs/")
            || u.starts_with("/kits/")
            || u.starts_with("/api/assets/"))
}

fn dist_to_segment(pt: Pos2, a: Pos2, b: Pos2) -> f32 {
    let ab = b - a;
    let len_sq = ab.length_sq();
    if len_sq < 1e-4 {
        return pt.distance(a);
    }
    let t = ((pt - a).dot(ab) / len_sq).clamp(0.0, 1.0);
    pt.distance(a + ab * t)
}

#[allow(clippy::too_many_arguments)]
fn paint_elements(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    cfg: &WhaleMap2dConfig,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    icon_requests: &mut dyn FnMut(&str),
    elapsed_sec: f64,
    pointer: Option<Pos2>,
    clicked: bool,
    hovered_element_id: &mut Option<String>,
    selected_element_id: &Option<String>,
) -> Option<HitElement> {
    *hovered_element_id = None;
    let mut ordered: Vec<&crate::config::MapElementItem> = cfg
        .elements
        .iter()
        .filter(|el| el.visible && camera.zoom >= el.min_zoom && camera.zoom <= el.max_zoom)
        .collect();
    ordered.sort_by_key(|el| el.z_index);

    // Precompute projected geometry once so hit-testing can evaluate top-to-bottom (highest z_index wins).
    let projected: Vec<(&crate::config::MapElementItem, Pos2, f32, f32, f32)> = ordered
        .into_iter()
        .filter_map(|el| {
            let p = camera.project(rect, el.lon, el.lat);
            let w = el.width.unwrap_or(el.size).clamp(12.0, 240.0);
            let h = el.height.unwrap_or(el.size).clamp(12.0, 240.0);
            if !rect.expand(w.max(h) * 0.6 + 24.0).contains(p) {
                return None;
            }
            let angle_deg = el.rotation_deg
                + if el.auto_rotate {
                    ((elapsed_sec * 48.0) % 360.0) as f32
                } else {
                    0.0
                };
            Some((el, p, w, h, angle_deg.to_radians()))
        })
        .collect();

    let mut clicked_element = None;
    if let Some(pt) = pointer.filter(|p| rect.contains(*p)) {
        for &(el, p, w, h, angle_rad) in projected.iter().rev() {
            if !el.clickable {
                continue;
            }
            let rel = pt - p;
            let (sin_a, cos_a) = (-angle_rad).sin_cos();
            let lx = rel.x * cos_a - rel.y * sin_a;
            let ly = rel.x * sin_a + rel.y * cos_a;
            if lx.abs() <= w * 0.5 + 4.0 && ly.abs() <= h * 0.5 + 4.0 {
                *hovered_element_id = Some(el.id.clone());
                if clicked {
                    clicked_element = Some(HitElement {
                        id: el.id.clone(),
                        name: el.name.clone(),
                        popup_layer_id: el
                            .popup_layer_id
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_owned),
                    });
                }
                break;
            }
        }
    }

    let palette = ThemePalette::for_theme(cfg.theme);
    let mut key_buf = String::with_capacity(64);
    let mut base_key_buf = String::with_capacity(64);
    for (el, p, w, h, angle_rad) in projected {
        let is_hovered = hovered_element_id.as_deref() == Some(el.id.as_str());
        let is_selected = el.clickable && selected_element_id.as_deref() == Some(el.id.as_str());
        let tint = el
            .color
            .as_deref()
            .map_or(Color32::from_rgb(56, 189, 248), |c| {
                parse_css_color(c, Color32::from_rgb(56, 189, 248))
            });
        let box_rect = Rect::from_center_size(p, vec2(w, h));
        if is_hovered || is_selected {
            let hl = if is_selected {
                Color32::from_rgb(245, 158, 11)
            } else {
                Color32::from_rgb(56, 189, 248)
            };
            if angle_rad.abs() > 1e-3 {
                let (sin_a, cos_a) = angle_rad.sin_cos();
                let hw = w * 0.5 + 2.5;
                let hh = h * 0.5 + 2.5;
                let rot = |dx: f32, dy: f32| {
                    pos2(p.x + dx * cos_a - dy * sin_a, p.y + dx * sin_a + dy * cos_a)
                };
                let corners = [rot(-hw, -hh), rot(hw, -hh), rot(hw, hh), rot(-hw, hh)];
                painter.add(Shape::Path(closed_ring_path_safe(
                    &corners,
                    Stroke::new(1.5, hl),
                )));
            } else {
                painter.rect_stroke(
                    box_rect.expand(2.5),
                    5.0,
                    Stroke::new(1.5, hl),
                    egui::StrokeKind::Inside,
                );
            }
        }
        let tex_tint = if el.tint_enabled {
            tint
        } else {
            Color32::WHITE
        };
        let mut drew_tex = false;
        if is_safe_local_icon_url(&el.icon_url) {
            let trimmed_url = el.icon_url.trim();
            write_element_icon_cache_key(&mut key_buf, el);
            write_plain_icon_cache_key(&mut base_key_buf, trimmed_url);
            let resolved_tex = if let Some(&entry) = textures.get(key_buf.as_str()) {
                Some(entry)
            } else {
                if key_buf == base_key_buf {
                    icon_requests(trimmed_url);
                } else {
                    icon_requests(&key_buf);
                }
                if key_buf != base_key_buf {
                    textures.get(base_key_buf.as_str()).copied()
                } else {
                    None
                }
            };
            if let Some((tex_id, [tw, th])) = resolved_tex {
                let (draw_w, draw_h) = if el.lock_aspect && tw > 0.5 && th > 0.5 {
                    let scale = (w / tw).min(h / th);
                    ((tw * scale).max(6.0), (th * scale).max(6.0))
                } else {
                    (w, h)
                };
                let draw_rect = Rect::from_center_size(p, vec2(draw_w, draw_h));
                if angle_rad.abs() > 1e-3 {
                    let (sin_a, cos_a) = angle_rad.sin_cos();
                    let hw = draw_w * 0.5;
                    let hh = draw_h * 0.5;
                    let rot = |dx: f32, dy: f32| {
                        pos2(p.x + dx * cos_a - dy * sin_a, p.y + dx * sin_a + dy * cos_a)
                    };
                    let mut mesh = egui::Mesh::with_texture(tex_id);
                    mesh.vertices.push(egui::epaint::Vertex {
                        pos: rot(-hw, -hh),
                        uv: pos2(0.0, 0.0),
                        color: tex_tint,
                    });
                    mesh.vertices.push(egui::epaint::Vertex {
                        pos: rot(hw, -hh),
                        uv: pos2(1.0, 0.0),
                        color: tex_tint,
                    });
                    mesh.vertices.push(egui::epaint::Vertex {
                        pos: rot(hw, hh),
                        uv: pos2(1.0, 1.0),
                        color: tex_tint,
                    });
                    mesh.vertices.push(egui::epaint::Vertex {
                        pos: rot(-hw, hh),
                        uv: pos2(0.0, 1.0),
                        color: tex_tint,
                    });
                    mesh.indices.extend_from_slice(&[0, 1, 2, 0, 2, 3]);
                    painter.add(Shape::mesh(mesh));
                } else {
                    painter.image(
                        tex_id,
                        draw_rect,
                        Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0)),
                        tex_tint,
                    );
                }
                drew_tex = true;
            }
        }
        if !drew_tex {
            painter.circle_filled(p, (w.min(h) * 0.28).max(4.0), tint.gamma_multiply(0.9));
            painter.circle_stroke(
                p,
                (w.min(h) * 0.34).max(5.0),
                Stroke::new(1.3, Color32::WHITE),
            );
        }
        if el.water_ball_enabled {
            let radius = (w.min(h) * 0.44).max(10.0);
            let frac = el.water_ball_value.clamp(0.05, 0.95);
            let water_y = p.y + radius - 2.0 * radius * frac;
            let wave_phase = (elapsed_sec * 2.4) as f32;
            let steps = 28usize;
            let fill_col = Color32::from_rgba_unmultiplied(tint.r(), tint.g(), tint.b(), 110);
            let crest_col = Color32::from_rgba_unmultiplied(
                tint.r().saturating_add(55),
                tint.g().saturating_add(55),
                tint.b().saturating_add(55),
                195,
            );
            // Build an exact vertical-strip mesh between wave crest and lower semicircle arc
            // (immune to non-convex fan artifacts produced by `PathShape::convex_polygon`).
            let mut mesh = egui::Mesh::default();
            mesh.vertices.reserve((steps + 1) * 2);
            mesh.indices.reserve(steps * 6);
            let mut crest_pts: Vec<Pos2> = Vec::with_capacity(steps + 1);
            for i in 0..=steps {
                let u = i as f32 / steps as f32;
                let ang = std::f32::consts::PI * u;
                let x = p.x - radius * ang.cos();
                let dy = (radius * radius - (x - p.x).powi(2)).max(0.0).sqrt();
                let y_top = (water_y
                    + (u * std::f32::consts::TAU * 1.35 + wave_phase).sin() * (radius * 0.08))
                    .clamp(p.y - dy, p.y + dy);
                let y_bot = p.y + dy;
                mesh.colored_vertex(pos2(x, y_top), fill_col);
                mesh.colored_vertex(pos2(x, y_bot), fill_col);
                crest_pts.push(pos2(x, y_top));
            }
            for i in 0..steps {
                let a = (i * 2) as u32;
                let b = a + 1;
                let c = a + 2;
                let d = a + 3;
                mesh.indices.extend_from_slice(&[a, b, d, a, d, c]);
            }
            painter.add(Shape::mesh(mesh));
            painter.add(Shape::line(crest_pts, Stroke::new(1.2, crest_col)));
            painter.circle_stroke(p, radius, Stroke::new(1.5, tint));
        }
        if el.show_label && !el.name.is_empty() {
            let galley = painter.layout_no_wrap(
                el.name.clone(),
                FontId::proportional(10.0),
                palette.label_text,
            );
            paint_galley_with_halo(
                painter,
                pos2(p.x, box_rect.bottom() + 9.0),
                galley,
                palette.label_shadow,
                1.0,
            );
        }
    }
    clicked_element
}

fn point_in_screen_polygon(pt: Pos2, poly: &[Pos2]) -> bool {
    let mut inside = false;
    let n = poly.len();
    if n < 3 {
        return false;
    }
    let mut j = n - 1;
    for i in 0..n {
        let a = poly[i];
        let b = poly[j];
        if ((a.y > pt.y) != (b.y > pt.y)) && (pt.x < (b.x - a.x) * (pt.y - a.y) / (b.y - a.y) + a.x)
        {
            inside = !inside;
        }
        j = i;
    }
    inside
}

fn paint_shapes(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    cfg: &WhaleMap2dConfig,
    show_circles: bool,
    show_polygons: bool,
    pointer: Option<Pos2>,
) {
    let palette = ThemePalette::for_theme(cfg.theme);
    for shape in &cfg.shapes {
        let is_circle = shape.kind == "circle";
        let layer_style = if is_circle {
            &cfg.circle_layer_style
        } else {
            &cfg.polygon_layer_style
        };
        let default_fill = if !layer_style.fill_color.trim().is_empty() {
            parse_css_color(
                &layer_style.fill_color,
                Color32::from_rgba_unmultiplied(56, 189, 248, 64),
            )
        } else {
            parse_css_color(
                shape.fill_color.as_deref().unwrap_or("#38bdf840"),
                Color32::from_rgba_unmultiplied(56, 189, 248, 64),
            )
        };
        let stroke_col = if !layer_style.stroke_color.trim().is_empty() {
            parse_css_color(&layer_style.stroke_color, Color32::from_rgb(56, 189, 248))
        } else {
            parse_css_color(
                shape.stroke_color.as_deref().unwrap_or("#38bdf8"),
                Color32::from_rgb(56, 189, 248),
            )
        };
        let stroke_w = if layer_style.stroke_width > 0.05 {
            layer_style.stroke_width.clamp(0.5, 12.0)
        } else {
            shape.stroke_width.unwrap_or(1.8).clamp(0.5, 12.0)
        };
        let border_style = if !layer_style.line_type.trim().is_empty() {
            layer_style.line_type.trim()
        } else {
            shape
                .line_type
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("solid")
        };
        let show_shape_label = shape.show_label.unwrap_or(true);

        if is_circle {
            if !show_circles {
                continue;
            }
            if let Some(center_ll) = shape.center {
                let c = camera.project(rect, center_ll[0], center_ll[1]);
                let radius_km = shape.radius_km.unwrap_or(100.0).max(1.0);
                // Convert km radius along latitude to screen pixels accurately at this zoom.
                let delta_lat = radius_km / 111.32;
                let edge = camera.project(rect, center_ll[0], (center_ll[1] + delta_lat).min(84.0));
                let r_px = (c.y - edge.y).abs().max(4.0);
                let is_hovered = layer_style.clickable
                    && pointer.is_some_and(|pt| rect.contains(pt) && pt.distance(c) <= r_px);
                let fill = if is_hovered && !layer_style.hover_fill_color.trim().is_empty() {
                    parse_css_color(&layer_style.hover_fill_color, default_fill)
                } else {
                    default_fill
                };
                painter.circle_filled(c, r_px, fill);
                if border_style == "dashed" || border_style == "dotted" {
                    let segs =
                        ((r_px * std::f32::consts::TAU / 6.0).round() as usize).clamp(24, 96);
                    let ring: Vec<Pos2> = (0..segs)
                        .map(|i| {
                            let ang = (i as f32 / segs as f32) * std::f32::consts::TAU;
                            pos2(c.x + r_px * ang.cos(), c.y + r_px * ang.sin())
                        })
                        .collect();
                    paint_styled_closed_ring(
                        painter,
                        &ring,
                        Stroke::new(stroke_w, stroke_col),
                        border_style,
                    );
                } else {
                    painter.circle_stroke(c, r_px, Stroke::new(stroke_w, stroke_col));
                }
                if show_shape_label && !shape.name.is_empty() {
                    let galley = painter.layout_no_wrap(
                        shape.name.clone(),
                        FontId::proportional(10.5),
                        palette.label_text,
                    );
                    paint_galley_with_halo(painter, c, galley, palette.label_shadow, 1.0);
                }
            }
        } else if show_polygons && shape.points.len() >= 3 {
            let pts: Vec<Pos2> = shape
                .points
                .iter()
                .map(|&[lon, lat]| camera.project(rect, lon, lat))
                .collect();
            let is_hovered = layer_style.clickable
                && pointer.is_some_and(|pt| rect.contains(pt) && point_in_screen_polygon(pt, &pts));
            let fill = if is_hovered && !layer_style.hover_fill_color.trim().is_empty() {
                parse_css_color(&layer_style.hover_fill_color, default_fill)
            } else {
                default_fill
            };
            let mut flat = Vec::with_capacity(pts.len() * 2);
            for p in &pts {
                flat.push(f64::from(p.x));
                flat.push(f64::from(p.y));
            }
            if let Ok(tris) = earcutr::earcut(&flat, &[], 2) {
                let mut mesh = egui::Mesh::default();
                for &p in &pts {
                    mesh.colored_vertex(p, fill);
                }
                mesh.indices
                    .extend(tris.into_iter().filter_map(|i| u32::try_from(i).ok()));
                painter.add(Shape::mesh(mesh));
            }
            paint_styled_closed_ring(
                painter,
                &pts,
                Stroke::new(stroke_w, stroke_col),
                border_style,
            );
            if show_shape_label && !shape.name.is_empty() {
                let cx = pts.iter().map(|p| p.x).sum::<f32>() / pts.len() as f32;
                let cy = pts.iter().map(|p| p.y).sum::<f32>() / pts.len() as f32;
                let galley = painter.layout_no_wrap(
                    shape.name.clone(),
                    FontId::proportional(10.5),
                    palette.label_text,
                );
                paint_galley_with_halo(painter, pos2(cx, cy), galley, palette.label_shadow, 1.0);
            }
        }
    }
}

fn paint_polylines(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    cfg: &WhaleMap2dConfig,
    elapsed_sec: f64,
    pointer: Option<Pos2>,
) {
    let layer_style = &cfg.polyline_layer_style;
    for line in &cfg.polylines {
        if line.points.len() < 2 {
            continue;
        }
        let pts: Vec<Pos2> = line
            .points
            .iter()
            .map(|&[lon, lat]| camera.project(rect, lon, lat))
            .collect();
        let width = if layer_style.width > 0.05 {
            layer_style.width.clamp(0.8, 16.0)
        } else {
            line.width.unwrap_or(2.5).clamp(0.8, 16.0)
        };
        let is_hovered = layer_style.clickable
            && pointer.is_some_and(|pt| {
                rect.contains(pt)
                    && pts
                        .windows(2)
                        .any(|w| dist_to_segment(pt, w[0], w[1]) <= width + 6.0)
            });
        let base_css = if !layer_style.color.trim().is_empty() {
            layer_style.color.as_str()
        } else {
            line.color.as_deref().unwrap_or("#38bdf8")
        };
        let col = if is_hovered && !layer_style.hover_color.trim().is_empty() {
            parse_css_color(&layer_style.hover_color, Color32::from_rgb(253, 224, 71))
        } else {
            parse_css_color(base_css, Color32::from_rgb(56, 189, 248))
        };
        let effective_line_type = if !layer_style.line_type.trim().is_empty() {
            Some(layer_style.line_type.as_str())
        } else {
            line.line_type.as_deref()
        };
        let pattern = if effective_line_type == Some("dashed")
            && matches!(line.pattern.as_deref(), None | Some("solid"))
        {
            "dashed"
        } else {
            line.pattern.as_deref().unwrap_or("solid")
        };
        let pattern_style = line.pattern_style.as_deref().unwrap_or("none").trim();
        let effective_pattern = match (pattern, pattern_style) {
            ("solid", "arrow1" | "arrow2" | "arrow3") => "arrow",
            _ => pattern,
        };
        let dash_len = if layer_style.dash_length > 0.5 {
            layer_style.dash_length.clamp(2.0, 60.0)
        } else {
            line.dash_length.unwrap_or(10.0).clamp(2.0, 48.0)
        };
        let dash_gap = if layer_style.dash_gap > 0.5 {
            layer_style.dash_gap.clamp(2.0, 60.0)
        } else {
            line.dash_gap.unwrap_or(15.0).clamp(2.0, 48.0)
        };
        let base_speed = f64::from(line.speed.unwrap_or(1.0).max(0.1));
        let line_phase = if layer_style.line_anim_enabled {
            ((elapsed_sec * 36.0 * f64::from(layer_style.line_anim_speed.max(0.1)))
                % f64::from(dash_len + dash_gap)) as f32
        } else {
            0.0
        };

        if pattern_style == "glow" {
            painter.add(Shape::Path(PathShape::line(
                pts.clone(),
                Stroke::new((width * 2.8).clamp(3.0, 28.0), col.gamma_multiply(0.28)),
            )));
        }
        match effective_pattern {
            "dashed" => {
                for seg in pts.windows(2) {
                    let v = seg[1] - seg[0];
                    let len = v.length();
                    if len < 1.0 {
                        continue;
                    }
                    let dir = v / len;
                    let mut d = line_phase;
                    while d < len {
                        let d_end = (d + dash_len).min(len);
                        painter.line_segment(
                            [seg[0] + dir * d, seg[0] + dir * d_end],
                            Stroke::new(width, col),
                        );
                        d += dash_len + dash_gap;
                    }
                }
            }
            "stripe" | "arrow" => {
                painter.add(Shape::Path(PathShape::line(
                    pts.clone(),
                    Stroke::new(width * 0.9, col.gamma_multiply(0.35)),
                )));
                let pat_speed = base_speed * f64::from(layer_style.pattern_anim_speed.max(0.1));
                let phase = if layer_style.pattern_anim_enabled {
                    ((elapsed_sec * 42.0 * pat_speed) % 24.0) as f32
                } else {
                    0.0
                };
                for seg in pts.windows(2) {
                    let v = seg[1] - seg[0];
                    let len = v.length();
                    if len < 1.0 {
                        continue;
                    }
                    let dir = v / len;
                    let perp = vec2(-dir.y, dir.x);
                    let mut d = phase;
                    while d < len {
                        let p = seg[0] + dir * d;
                        if effective_pattern == "arrow" {
                            let (tip_mul, wing_mul, spread_mul) = match pattern_style {
                                "arrow2" => (2.6, 1.2, 1.7),
                                "arrow3" => (1.7, 0.4, 1.1),
                                _ => (2.1, 0.8, 1.4),
                            };
                            let tip = p + dir * (width * tip_mul);
                            let left = p - dir * (width * wing_mul) + perp * (width * spread_mul);
                            let right = p - dir * (width * wing_mul) - perp * (width * spread_mul);
                            painter.line_segment([left, tip], Stroke::new(width * 0.85, col));
                            painter.line_segment([right, tip], Stroke::new(width * 0.85, col));
                        } else {
                            let end = seg[0] + dir * (d + 10.0).min(len);
                            painter.line_segment([p, end], Stroke::new(width * 1.15, col));
                        }
                        d += 24.0;
                    }
                }
            }
            _ => {
                painter.add(Shape::Path(PathShape::line(
                    pts.clone(),
                    Stroke::new(width, col),
                )));
                if layer_style.line_anim_enabled {
                    for seg in pts.windows(2) {
                        let v = seg[1] - seg[0];
                        let len = v.length();
                        if len < 2.0 {
                            continue;
                        }
                        let dir = v / len;
                        let t =
                            ((elapsed_sec * 0.45 * f64::from(layer_style.line_anim_speed.max(0.1)))
                                .fract()) as f32;
                        let p = seg[0] + dir * (len * t);
                        painter.circle_filled(p, (width * 1.3).max(2.5), Color32::WHITE);
                    }
                }
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_flylines(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    cfg: &WhaleMap2dConfig,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    icon_requests: &mut dyn FnMut(&str),
    elapsed_sec: f64,
    pointer: Option<Pos2>,
) -> Option<FloatingOverlayCard> {
    let layer_style = &cfg.flyline_layer_style;
    let mut hovered_tip: Option<FloatingOverlayCard> = None;
    for fl in &cfg.flylines {
        let p0 = camera.project(rect, fl.from[0], fl.from[1]);
        let p2 = camera.project(rect, fl.to[0], fl.to[1]);
        let delta = p2 - p0;
        let len = delta.length();
        if len < 4.0 {
            continue;
        }
        let is_straight = fl.line_style.as_deref() == Some("straight")
            || (fl.line_style.is_none() && layer_style.line_style == "straight");
        let curv = if is_straight {
            0.0
        } else {
            fl.curvature.unwrap_or(0.24).clamp(-0.8, 0.8)
        };
        let width = if layer_style.width > 0.05 {
            layer_style.width.clamp(0.6, 12.0)
        } else {
            fl.width.unwrap_or(1.8).clamp(0.6, 8.0)
        };
        let speed = f64::from(fl.speed.unwrap_or(1.0).max(0.1));
        let mid = (p0 + p2.to_vec2()) * 0.5;
        let ctrl = pos2(mid.x, mid.y - len * curv);

        let samples = 24usize;
        let arc_pts: Vec<Pos2> = (0..=samples)
            .map(|i| quad_bezier(p0, ctrl, p2, i as f32 / samples as f32))
            .collect();
        let pointer_hit = pointer.is_some_and(|pt| {
            rect.contains(pt)
                && arc_pts
                    .windows(2)
                    .any(|w| dist_to_segment(pt, w[0], w[1]) <= width + 6.0)
        });
        let is_hovered = layer_style.clickable && pointer_hit;
        if pointer_hit && let Some(raw_tip) = fl.tooltip.as_deref() {
            let body = sanitize_overlay_text(raw_tip);
            if !body.is_empty() {
                hovered_tip = Some(FloatingOverlayCard {
                    anchor: pointer.unwrap_or_else(|| quad_bezier(p0, ctrl, p2, 0.5)),
                    title: fl.name.trim().to_owned(),
                    value: None,
                    body,
                });
            }
        }
        let base_css = if !layer_style.color.trim().is_empty() {
            layer_style.color.as_str()
        } else {
            fl.color.as_deref().unwrap_or("#38bdf8")
        };
        let col = if is_hovered && !layer_style.hover_color.trim().is_empty() {
            parse_css_color(&layer_style.hover_color, Color32::from_rgb(253, 224, 71))
        } else {
            parse_css_color(base_css, Color32::from_rgb(56, 189, 248))
        };
        let is_dashed = fl.line_type.as_deref() == Some("dashed")
            || (fl.line_type.is_none() && layer_style.line_type == "dashed");

        if fl.trail_glow.unwrap_or(false) {
            painter.add(Shape::Path(PathShape::line(
                arc_pts.clone(),
                Stroke::new(width * 2.4, col.gamma_multiply(0.18)),
            )));
        }
        if is_dashed {
            let dash_stroke = Stroke::new(width * 0.9, col.gamma_multiply(0.68));
            for (idx, seg) in arc_pts.windows(2).enumerate() {
                if idx % 2 == 0 {
                    painter.line_segment([seg[0], seg[1]], dash_stroke);
                }
            }
        } else {
            painter.add(Shape::Path(PathShape::line(
                arc_pts,
                Stroke::new(width * 0.8, col.gamma_multiply(0.32)),
            )));
        }

        let animate_on = fl.animate.unwrap_or(layer_style.animate);
        if animate_on {
            let head_t = ((elapsed_sec * 0.42 * speed).fract()) as f32;
            let trail_len = if fl.trail_glow.unwrap_or(false) {
                0.42_f32
            } else {
                0.24_f32
            };
            let segs = 12usize;
            for s in 0..segs {
                let t0 = (head_t - trail_len * (s as f32 / segs as f32)).max(0.0);
                let t1 = (head_t - trail_len * ((s + 1) as f32 / segs as f32)).max(0.0);
                if (t0 - t1).abs() < 1e-4 {
                    continue;
                }
                let fade = 1.0 - (s as f32 / segs as f32);
                painter.line_segment(
                    [quad_bezier(p0, ctrl, p2, t1), quad_bezier(p0, ctrl, p2, t0)],
                    Stroke::new(width * (0.6 + fade * 1.1), col.gamma_multiply(fade)),
                );
            }
            if layer_style.show_fly_object {
                let head = quad_bezier(p0, ctrl, p2, head_t);
                let prev_pt = quad_bezier(p0, ctrl, p2, (head_t - 0.02).max(0.0));
                let dir_vec = head - prev_pt;
                let dir = if dir_vec.length_sq() > 1e-4 {
                    dir_vec.normalized()
                } else {
                    vec2(1.0, 0.0)
                };
                let perp = vec2(-dir.y, dir.x);
                match cfg.outline.flyline_symbol_style.as_str() {
                    "arrow" => {
                        let s = (width * 2.8).clamp(5.0, 14.0);
                        let tri = vec![
                            head + dir * s,
                            head - dir * (s * 0.65) + perp * (s * 0.6),
                            head - dir * (s * 0.65) - perp * (s * 0.6),
                        ];
                        painter.add(Shape::convex_polygon(
                            tri,
                            Color32::WHITE,
                            Stroke::new(1.0, col),
                        ));
                    }
                    "plane" => {
                        let s = (width * 3.2).clamp(6.0, 16.0);
                        let body = vec![
                            head + dir * s,
                            head + perp * (s * 0.85),
                            head - dir * (s * 0.7),
                            head - perp * (s * 0.85),
                        ];
                        painter.add(Shape::convex_polygon(
                            body,
                            Color32::WHITE,
                            Stroke::new(1.0, col),
                        ));
                    }
                    _ => {
                        painter.circle_filled(head, width * 1.9, Color32::WHITE);
                        painter.circle_stroke(head, width * 2.8, Stroke::new(1.0, col));
                    }
                }
            }
        }
        if fl.show_label.unwrap_or(false) && !fl.name.is_empty() {
            let label_pt = quad_bezier(p0, ctrl, p2, 0.5);
            painter.text(
                label_pt + vec2(0.0, -8.0),
                Align2::CENTER_BOTTOM,
                &fl.name,
                FontId::proportional(10.0),
                Color32::WHITE,
            );
        }
        let mut draw_endpoint =
            |center: Pos2, style: &EndpointStyleConfig, fallback_col: Color32| {
                if !style.visible {
                    return;
                }
                let r = (style.size * 0.5).clamp(1.5, 16.0);
                let img_url = style.image_url.trim();
                if style.mode == "image" && !img_url.is_empty() {
                    if let Some(&(tex_id, _)) = textures.get(img_url) {
                        let img_rect = Rect::from_center_size(center, vec2(r * 2.0, r * 2.0));
                        painter.image(
                            tex_id,
                            img_rect,
                            Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0)),
                            Color32::WHITE,
                        );
                        return;
                    }
                    icon_requests(img_url);
                }
                let ep_col = if !style.color.trim().is_empty() {
                    parse_css_color(&style.color, fallback_col)
                } else {
                    fallback_col
                };
                painter.circle_filled(center, r, ep_col);
            };
        draw_endpoint(p0, &layer_style.start, col.gamma_multiply(0.8));
        draw_endpoint(p2, &layer_style.end, col);
    }
    hovered_tip
}

fn paint_path_animations(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    cfg: &WhaleMap2dConfig,
    elapsed_sec: f64,
) {
    for anim in &cfg.path_animations {
        if anim.points.len() < 2 {
            continue;
        }
        let col = parse_css_color(
            anim.color.as_deref().unwrap_or("#facc15"),
            Color32::from_rgb(250, 204, 21),
        );
        let pts: Vec<Pos2> = anim
            .points
            .iter()
            .map(|&[lon, lat]| camera.project(rect, lon, lat))
            .collect();
        if anim.show_track {
            painter.add(Shape::Path(PathShape::line(
                pts.clone(),
                Stroke::new(2.0, col.gamma_multiply(0.5)),
            )));
        }
        let mut total_m = 0.0_f64;
        let mut seg_m = Vec::with_capacity(anim.points.len() - 1);
        for w in anim.points.windows(2) {
            let d = haversine_distance_m(w[0], w[1]).max(1.0);
            seg_m.push(d);
            total_m += d;
        }
        let raw_p = elapsed_sec * 0.14 * f64::from(anim.speed.max(0.1));
        let frac = if anim.loop_play {
            raw_p.fract()
        } else {
            raw_p.min(1.0)
        };
        let mut dist = frac * total_m;
        let mut cur_pos = pts[0];
        let mut heading = vec2(1.0, 0.0);
        for (i, &d) in seg_m.iter().enumerate() {
            if dist <= d || i == seg_m.len() - 1 {
                let t = (dist / d).clamp(0.0, 1.0) as f32;
                cur_pos = pts[i] + (pts[i + 1] - pts[i]) * t;
                let dir = pts[i + 1] - pts[i];
                if dir.length_sq() > 1e-3 {
                    heading = dir.normalized();
                }
                break;
            }
            dist -= d;
        }
        let perp = vec2(-heading.y, heading.x);
        let tri = vec![
            cur_pos + heading * 9.0,
            cur_pos - heading * 6.0 + perp * 5.0,
            cur_pos - heading * 6.0 - perp * 5.0,
        ];
        painter.add(Shape::convex_polygon(
            tri,
            col,
            Stroke::new(1.0, Color32::from_rgb(15, 23, 42)),
        ));
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_markers(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    cfg: &WhaleMap2dConfig,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    icon_requests: &mut dyn FnMut(&str),
    active_geo: Option<&GeoCollection>,
    elapsed_sec: f64,
    pointer: Option<Pos2>,
    clicked: bool,
    hovered_marker_id: &mut Option<String>,
    selected_marker_id: &Option<String>,
) -> MarkerPaintResult {
    let mut visible: Vec<(&MapMarker, Pos2)> = Vec::with_capacity(cfg.markers.len());
    for mk in &cfg.markers {
        if let Some(gid) = mk
            .group_id
            .as_deref()
            .map(str::trim)
            .filter(|g| !g.is_empty())
            && cfg.hidden_groups.iter().any(|h| h == gid)
        {
            continue;
        }
        if cfg.hide_markers_outside_region
            && cfg.active_adcode != "100000"
            && let Some(geo) = active_geo
            && geo.hit_test(mk.lon, mk.lat).is_none()
        {
            continue;
        }
        let p = camera.project(rect, mk.lon, mk.lat);
        if rect.expand(24.0).contains(p) {
            visible.push((mk, p));
        }
    }

    *hovered_marker_id = None;
    let mut out = MarkerPaintResult::default();
    let mut icon_key_buf = String::with_capacity(64);

    if cfg.cluster_enabled && visible.len() > 1 {
        let cell = cfg.cluster_distance_px.max(20.0);
        let mut buckets: FxHashMap<(i32, i32), Vec<(&MapMarker, Pos2)>> = FxHashMap::default();
        for item in visible {
            let key = (
                (item.1.x / cell).floor() as i32,
                (item.1.y / cell).floor() as i32,
            );
            buckets.entry(key).or_default().push(item);
        }
        let mut count_buf = String::with_capacity(12);
        for group in buckets.into_values() {
            if group.len() == 1 {
                let (mk, p) = group[0];
                let res = draw_single_marker(
                    painter,
                    rect,
                    mk,
                    p,
                    cfg,
                    textures,
                    icon_requests,
                    elapsed_sec,
                    pointer,
                    clicked,
                    hovered_marker_id,
                    selected_marker_id,
                    &mut icon_key_buf,
                );
                if res.clicked {
                    out.clicked = Some(HitMarker {
                        id: mk.id.clone(),
                        name: mk.name.clone(),
                        popup_layer_id: mk.popup_layer_id.clone(),
                    });
                }
                if let Some(tip) = res.hovered_tooltip {
                    out.hovered_tooltip = Some(tip);
                }
                if let Some(popup) = res.selected_popup {
                    out.selected_popup = Some(popup);
                }
            } else {
                let count = group.len() as u32;
                let cx = group.iter().map(|(_, p)| p.x).sum::<f32>() / group.len() as f32;
                let cy = group.iter().map(|(_, p)| p.y).sum::<f32>() / group.len() as f32;
                let center = pos2(cx, cy);
                let tier = cfg
                    .cluster_tiers
                    .iter()
                    .find(|t| count <= t.max_count)
                    .or_else(|| cfg.cluster_tiers.last());
                let fill = tier
                    .map(|t| parse_css_color(&t.color, Color32::from_rgb(56, 189, 248)))
                    .unwrap_or(Color32::from_rgb(56, 189, 248));
                let r = tier.map(|t| t.radius.clamp(11.0, 32.0)).unwrap_or(16.0);
                painter.circle_filled(center, r + 4.0, fill.gamma_multiply(0.26));
                painter.circle_filled(center, r, fill);
                painter.circle_stroke(center, r, Stroke::new(1.5, Color32::WHITE));
                let cluster_text_col =
                    parse_css_color(&cfg.marker_layer_style.cluster_text_color, Color32::WHITE);
                let cluster_font_sz = cfg.marker_layer_style.cluster_font_size.clamp(9.0, 24.0);
                count_buf.clear();
                let _ = write!(count_buf, "{count}");
                painter.text(
                    center,
                    Align2::CENTER_CENTER,
                    &count_buf,
                    FontId::proportional(cluster_font_sz),
                    cluster_text_col,
                );
            }
        }
        return out;
    }

    for (mk, p) in visible {
        let res = draw_single_marker(
            painter,
            rect,
            mk,
            p,
            cfg,
            textures,
            icon_requests,
            elapsed_sec,
            pointer,
            clicked,
            hovered_marker_id,
            selected_marker_id,
            &mut icon_key_buf,
        );
        if res.clicked {
            out.clicked = Some(HitMarker {
                id: mk.id.clone(),
                name: mk.name.clone(),
                popup_layer_id: mk.popup_layer_id.clone(),
            });
        }
        if let Some(tip) = res.hovered_tooltip {
            out.hovered_tooltip = Some(tip);
        }
        if let Some(popup) = res.selected_popup {
            out.selected_popup = Some(popup);
        }
    }
    out
}

struct SingleMarkerOutcome {
    clicked: bool,
    hovered_tooltip: Option<FloatingOverlayCard>,
    selected_popup: Option<FloatingOverlayCard>,
}

#[allow(clippy::too_many_arguments)]
fn draw_single_marker(
    painter: &Painter,
    rect: Rect,
    mk: &MapMarker,
    p: Pos2,
    cfg: &WhaleMap2dConfig,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    icon_requests: &mut dyn FnMut(&str),
    elapsed_sec: f64,
    pointer: Option<Pos2>,
    clicked: bool,
    hovered_marker_id: &mut Option<String>,
    selected_marker_id: &Option<String>,
    icon_key_buf: &mut String,
) -> SingleMarkerOutcome {
    let mk_style = &cfg.marker_layer_style;
    let opacity = mk_style.opacity.clamp(0.08, 1.0);
    let base_r = 5.5 * mk.size.unwrap_or(1.0).clamp(0.5, 2.6);
    let pointer_hit = pointer.is_some_and(|pt| rect.contains(pt) && pt.distance(p) <= base_r + 8.0);
    let is_hovered = mk_style.clickable && pointer_hit;
    if is_hovered {
        *hovered_marker_id = Some(mk.id.clone());
    }
    let is_selected = selected_marker_id.as_deref() == Some(mk.id.as_str())
        || cfg.focused_marker_id.as_deref() == Some(mk.id.as_str());

    let palette = crate::theme::ThemePalette::for_theme(cfg.theme);
    let is_default_mk_color = mk.color.as_deref().map(str::trim).is_none_or(|c| {
        c.is_empty() || c.eq_ignore_ascii_case("#6b9cf6") || c.eq_ignore_ascii_case("#38bdf8")
    });
    let raw_fill = if is_selected {
        let sel_css = mk
            .selected_color
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                (!mk_style.selected_color.trim().is_empty())
                    .then_some(mk_style.selected_color.as_str())
            })
            .unwrap_or("#f59e0b");
        parse_css_color(sel_css, Color32::from_rgb(245, 158, 11))
    } else if is_hovered {
        let hov_css = mk
            .hover_color
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                (!mk_style.hover_color.trim().is_empty()).then_some(mk_style.hover_color.as_str())
            })
            .unwrap_or("#22d3ee");
        parse_css_color(hov_css, Color32::from_rgb(34, 211, 238))
    } else if !mk_style.color.trim().is_empty() {
        parse_css_color(&mk_style.color, palette.default_marker)
    } else if is_default_mk_color {
        palette.default_marker
    } else {
        parse_css_color(
            mk.color.as_deref().unwrap_or("#38bdf8"),
            palette.default_marker,
        )
    };
    let fill = raw_fill.gamma_multiply(opacity);

    if is_selected || mk.shape.as_deref() == Some("pulse") {
        let phase = (elapsed_sec * 1.1).fract() as f32;
        painter.circle_stroke(
            p,
            base_r + phase * 18.0,
            Stroke::new(1.4, fill.gamma_multiply(1.0 - phase)),
        );
    }

    // Use the raster blue teardrop icon only when `fill` matches its native blue hue;
    // for warm-gold BlackGold, GrassGreen, or custom marker colors, render the crisp
    // theme-colored vector pin so the marker strictly reflects the theme & user color.
    let allow_default_blue_raster =
        raw_fill == Color32::from_rgb(0x6B, 0x9C, 0xF6) && !is_selected && !is_hovered;
    let mut drew_poi_tex = false;
    let effective_icon_url = mk
        .icon_url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .or_else(|| {
            let u = mk_style.icon_url.trim();
            (!u.is_empty()).then_some(u)
        });
    if let Some(url) = effective_icon_url.filter(|u| {
        is_safe_local_icon_url(u)
            && (*u != "/kits/map2d/icons/marker-default.webp" || allow_default_blue_raster)
    }) {
        write_plain_icon_cache_key(icon_key_buf, url);
        if let Some((tex_id, tex_size)) = textures.get(icon_key_buf.as_str()) {
            let aspect = if tex_size[1] > 1.0 {
                (tex_size[0] / tex_size[1]).clamp(0.55, 1.8)
            } else {
                1.0
            };
            let icon_h = if mk_style.height > 4.0 {
                mk_style.height.clamp(8.0, 128.0)
            } else {
                (base_r * 3.8).clamp(20.0, 42.0)
            };
            let icon_w = if mk_style.width > 4.0 {
                mk_style.width.clamp(8.0, 128.0)
            } else {
                icon_h * aspect
            };
            let icon_rect =
                Rect::from_min_size(pos2(p.x - icon_w * 0.5, p.y - icon_h), vec2(icon_w, icon_h));
            if is_selected || is_hovered {
                painter.rect_stroke(
                    icon_rect.expand(2.0),
                    4.0,
                    Stroke::new(1.4, fill),
                    egui::StrokeKind::Inside,
                );
            }
            painter.image(
                *tex_id,
                icon_rect,
                Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0)),
                Color32::WHITE.gamma_multiply(opacity),
            );
            drew_poi_tex = true;
        } else {
            icon_requests(url);
        }
    }

    if !drew_poi_tex {
        match mk.shape.as_deref().unwrap_or("pin") {
            "diamond" => {
                let pts = vec![
                    pos2(p.x, p.y - base_r * 1.3),
                    pos2(p.x + base_r, p.y),
                    pos2(p.x, p.y + base_r * 1.3),
                    pos2(p.x - base_r, p.y),
                ];
                painter.add(Shape::convex_polygon(
                    pts,
                    fill,
                    Stroke::new(1.2, Color32::WHITE),
                ));
            }
            "hex" => {
                let pts: Vec<Pos2> = (0..6)
                    .map(|i| {
                        let a =
                            std::f32::consts::TAU * (i as f32 / 6.0) - std::f32::consts::FRAC_PI_2;
                        pos2(p.x + a.cos() * base_r * 1.2, p.y + a.sin() * base_r * 1.2)
                    })
                    .collect();
                painter.add(Shape::convex_polygon(
                    pts,
                    fill,
                    Stroke::new(1.2, Color32::WHITE),
                ));
            }
            "pin" => {
                // ShanHaiBi teardrop blue pin with crisp white center circle
                let head = pos2(p.x, p.y - base_r * 1.65);
                let r_head = base_r * 1.25;
                let tri = vec![
                    pos2(p.x - r_head * 0.86, head.y + r_head * 0.42),
                    pos2(p.x + r_head * 0.86, head.y + r_head * 0.42),
                    p,
                ];
                painter.circle_filled(
                    p,
                    base_r * 0.85,
                    Color32::from_rgba_unmultiplied(15, 23, 42, 42),
                );
                painter.add(Shape::convex_polygon(tri, fill, Stroke::NONE));
                painter.circle_filled(head, r_head, fill);
                painter.circle_filled(head, r_head * 0.56, Color32::WHITE);
            }
            _ => {
                // ShanHaiBi glowing white-ringed circle marker (`基础标记组`)
                painter.circle_filled(p, base_r * 1.75, fill.gamma_multiply(0.24));
                painter.circle_filled(p, base_r * 1.08, Color32::WHITE);
                painter.circle_filled(p, base_r * 0.72, fill);
            }
        }
    }

    if mk_style.label.show
        && !mk.name.is_empty()
        && (is_selected || is_hovered || cfg.markers.len() <= 12)
    {
        let is_blackgold = cfg.theme == crate::config::MapTheme::BlackGold;
        let is_grassgreen = cfg.theme == crate::config::MapTheme::GrassGreen;
        let label_lift = if drew_poi_tex || mk.shape.as_deref().unwrap_or("pin") == "pin" {
            base_r * 3.8 + 5.0
        } else {
            base_r * 2.15 + 6.0
        };
        let anchor = pos2(
            p.x + mk_style.label.offset_x,
            p.y - label_lift + mk_style.label.offset_y,
        );
        let lbl_col = if !mk_style.label.color.trim().is_empty() {
            parse_css_color(&mk_style.label.color, Color32::WHITE)
        } else {
            Color32::WHITE
        };
        let lbl_font = FontId::proportional(mk_style.label.font_size.clamp(8.5, 20.0));
        let galley = painter.layout_no_wrap(mk.name.clone(), lbl_font, lbl_col);
        let pill = Rect::from_center_size(
            pos2(anchor.x, anchor.y - galley.size().y * 0.5),
            galley.size() + vec2(12.0, 5.0),
        );
        let pill_bg = if is_selected {
            Color32::from_rgba_unmultiplied(15, 23, 42, 232)
        } else if is_blackgold {
            Color32::from_rgba_unmultiplied(46, 36, 18, 224)
        } else if is_grassgreen {
            Color32::from_rgba_unmultiplied(12, 48, 42, 220)
        } else {
            Color32::from_rgba_unmultiplied(36, 98, 188, 220)
        };
        let pill_border = if is_selected || is_hovered {
            fill
        } else if is_blackgold {
            Color32::from_rgba_unmultiplied(232, 190, 96, 195)
        } else if is_grassgreen {
            Color32::from_rgba_unmultiplied(108, 242, 204, 185)
        } else {
            Color32::from_rgba_unmultiplied(166, 202, 250, 175)
        };
        painter.rect_filled(pill, 2.5, pill_bg);
        painter.rect_stroke(
            pill,
            2.5,
            Stroke::new(0.8, pill_border),
            egui::StrokeKind::Inside,
        );
        painter.galley(pill.left_top() + vec2(6.0, 2.5), galley, lbl_col);
    }

    let was_clicked = is_hovered && clicked;
    let hovered_tooltip = if pointer_hit && let Some(raw_tip) = mk.tooltip.as_deref() {
        let body = sanitize_overlay_text(raw_tip);
        (!body.is_empty()).then(|| FloatingOverlayCard {
            anchor: pointer.unwrap_or(p),
            title: mk.name.trim().to_owned(),
            value: mk.value,
            body,
        })
    } else {
        None
    };
    let selected_popup = if (is_selected || was_clicked)
        && let Some(raw_popup) = mk.popup_content.as_deref()
    {
        let body = sanitize_overlay_text(raw_popup);
        (!body.is_empty()).then(|| FloatingOverlayCard {
            anchor: p,
            title: mk.name.trim().to_owned(),
            value: mk.value,
            body,
        })
    } else {
        None
    };

    SingleMarkerOutcome {
        clicked: was_clicked,
        hovered_tooltip,
        selected_popup,
    }
}

/// Strips simple HTML markup (`<b>`, `<br/>`, `<div>`, entities) so data-bound marker/flyline
/// tooltips and popups render cleanly as plain multi-line text inside egui cards.
pub(crate) fn sanitize_overlay_text(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(trimmed.len());
    let mut rest = trimmed;
    while let Some(lt) = rest.find('<') {
        out.push_str(&rest[..lt]);
        let after_lt = &rest[lt + 1..];
        let looks_like_tag = matches!(
            after_lt.as_bytes().first().copied(),
            Some(b'a'..=b'z' | b'A'..=b'Z' | b'/' | b'!')
        );
        if !looks_like_tag {
            out.push('<');
            rest = after_lt;
            continue;
        }
        let Some(gt) = after_lt.find('>') else {
            out.push_str(&rest[lt..]);
            rest = "";
            break;
        };
        let tag = after_lt[..gt].trim().to_ascii_lowercase();
        let tag_name = tag.trim_end_matches('/').trim();
        if matches!(
            tag_name,
            "br" | "/p" | "/div" | "/li" | "/tr" | "/h1" | "/h2" | "/h3" | "/h4" | "/h5" | "/h6"
        ) || tag_name.starts_with("br ")
        {
            out.push('\n');
        }
        rest = &after_lt[gt + 1..];
    }
    out.push_str(rest);

    let decoded = out
        .replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&");

    let mut lines: Vec<&str> = Vec::new();
    for line in decoded.lines() {
        let l = line.trim();
        if l.is_empty() {
            if !lines.is_empty() && !lines.last().is_some_and(|prev| prev.is_empty()) {
                lines.push("");
            }
        } else {
            lines.push(l);
        }
    }
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    lines.join("\n")
}

fn write_card_value(out: &mut String, v: f64) {
    if (v - v.round()).abs() < 1e-6 {
        let _ = write!(out, "{v:.0}");
    } else {
        let _ = write!(out, "{v:.2}");
    }
}

fn format_card_value(v: f64) -> String {
    let mut out = String::with_capacity(16);
    write_card_value(&mut out, v);
    out
}

fn paint_plotting_tooltip_card(
    painter: &Painter,
    rect: Rect,
    card: &FloatingOverlayCard,
    is_dark: bool,
) {
    if rect.width() < 48.0 || rect.height() < 32.0 || card.body.is_empty() {
        return;
    }
    let pad_x = 10.0_f32;
    let pad_y = 6.0_f32;
    let max_text_w = (rect.width() * 0.42).clamp(110.0, 260.0);
    let title_col = if is_dark {
        Color32::from_rgb(241, 245, 249)
    } else {
        Color32::from_rgb(15, 23, 42)
    };
    let val_col = if is_dark {
        Color32::from_rgb(56, 189, 248)
    } else {
        Color32::from_rgb(2, 132, 199)
    };
    let body_col = if is_dark {
        Color32::from_rgb(203, 213, 225)
    } else {
        Color32::from_rgb(51, 65, 85)
    };
    let bg_col = if is_dark {
        Color32::from_rgba_unmultiplied(15, 23, 42, 236)
    } else {
        Color32::from_rgba_unmultiplied(255, 255, 255, 244)
    };
    let border_col = if is_dark {
        Color32::from_rgba_unmultiplied(56, 189, 248, 200)
    } else {
        Color32::from_rgba_unmultiplied(2, 132, 199, 180)
    };

    let title_galley = (!card.title.is_empty()).then(|| {
        let label = if card.value.is_some() {
            format!("{}: ", card.title)
        } else {
            card.title.clone()
        };
        painter.layout_no_wrap(label, FontId::proportional(11.0), title_col)
    });
    let val_galley = card
        .value
        .filter(|v| v.is_finite())
        .map(|v| painter.layout_no_wrap(format_card_value(v), FontId::proportional(11.0), val_col));
    let body_galley = painter.layout(
        card.body.clone(),
        FontId::proportional(10.5),
        body_col,
        max_text_w,
    );

    let header_w = title_galley.as_ref().map_or(0.0, |g| g.size().x)
        + val_galley.as_ref().map_or(0.0, |g| g.size().x);
    let header_h = title_galley
        .as_ref()
        .map_or(0.0, |g| g.size().y)
        .max(val_galley.as_ref().map_or(0.0, |g| g.size().y));
    let gap = if header_h > 0.0 { 3.0 } else { 0.0 };
    let box_size = vec2(
        header_w.max(body_galley.size().x) + pad_x * 2.0,
        header_h + gap + body_galley.size().y + pad_y * 2.0,
    );
    let min_x = rect.left() + 4.0;
    let max_x = (rect.right() - box_size.x - 4.0).max(min_x);
    let min_y = rect.top() + 4.0;
    let max_y = (rect.bottom() - box_size.y - 4.0).max(min_y);
    let tip_pos = pos2(
        (card.anchor.x + 12.0).clamp(min_x, max_x),
        (card.anchor.y - box_size.y - 10.0).clamp(min_y, max_y),
    );
    let box_rect = Rect::from_min_size(tip_pos, box_size);
    painter.rect_filled(box_rect, 4.0, bg_col);
    painter.rect_stroke(
        box_rect,
        4.0,
        Stroke::new(1.0, border_col),
        egui::StrokeKind::Inside,
    );

    let mut y = box_rect.top() + pad_y;
    if header_h > 0.0 {
        let mut x = box_rect.left() + pad_x;
        if let Some(tg) = title_galley {
            let tw = tg.size().x;
            painter.galley(pos2(x, y), tg, title_col);
            x += tw;
        }
        if let Some(vg) = val_galley {
            painter.galley(pos2(x, y), vg, val_col);
        }
        y += header_h + gap;
    }
    painter.galley(pos2(box_rect.left() + pad_x, y), body_galley, body_col);
}

fn paint_marker_popup_card(
    painter: &Painter,
    rect: Rect,
    card: &FloatingOverlayCard,
    is_dark: bool,
) {
    if rect.width() < 64.0 || rect.height() < 48.0 || card.body.is_empty() {
        return;
    }
    let pad_x = 12.0_f32;
    let pad_y = 8.0_f32;
    let max_text_w = (rect.width() * 0.46).clamp(132.0, 280.0);
    let title_col = if is_dark {
        Color32::from_rgb(248, 250, 252)
    } else {
        Color32::from_rgb(15, 23, 42)
    };
    let val_col = if is_dark {
        Color32::from_rgb(250, 204, 21)
    } else {
        Color32::from_rgb(217, 119, 6)
    };
    let body_col = if is_dark {
        Color32::from_rgb(226, 232, 240)
    } else {
        Color32::from_rgb(30, 41, 59)
    };
    let bg_col = if is_dark {
        Color32::from_rgba_unmultiplied(15, 23, 42, 244)
    } else {
        Color32::from_rgba_unmultiplied(255, 255, 255, 248)
    };
    let border_col = if is_dark {
        Color32::from_rgba_unmultiplied(245, 158, 11, 220)
    } else {
        Color32::from_rgba_unmultiplied(217, 119, 6, 200)
    };
    let divider_col = if is_dark {
        Color32::from_rgba_unmultiplied(148, 163, 184, 72)
    } else {
        Color32::from_rgba_unmultiplied(148, 163, 184, 110)
    };

    let title_galley = (!card.title.is_empty())
        .then(|| painter.layout_no_wrap(card.title.clone(), FontId::proportional(12.0), title_col));
    let val_galley = card.value.filter(|v| v.is_finite()).map(|v| {
        let mut buf = String::with_capacity(18);
        buf.push_str("  ");
        write_card_value(&mut buf, v);
        painter.layout_no_wrap(buf, FontId::proportional(11.0), val_col)
    });
    let body_galley = painter.layout(
        card.body.clone(),
        FontId::proportional(11.0),
        body_col,
        max_text_w,
    );

    let header_w = title_galley.as_ref().map_or(0.0, |g| g.size().x)
        + val_galley.as_ref().map_or(0.0, |g| g.size().x);
    let header_h = title_galley
        .as_ref()
        .map_or(0.0, |g| g.size().y)
        .max(val_galley.as_ref().map_or(0.0, |g| g.size().y));
    let divider_gap = if header_h > 0.0 { 9.0 } else { 0.0 };
    let box_size = vec2(
        header_w.max(body_galley.size().x).max(96.0) + pad_x * 2.0,
        header_h + divider_gap + body_galley.size().y + pad_y * 2.0,
    );

    let min_x = rect.left() + 6.0;
    let max_x = (rect.right() - box_size.x - 6.0).max(min_x);
    let min_y = rect.top() + 6.0;
    let max_y = (rect.bottom() - box_size.y - 6.0).max(min_y);
    let above_y = card.anchor.y - box_size.y - 26.0;
    let place_above = above_y >= min_y;
    let popup_y = if place_above {
        above_y.clamp(min_y, max_y)
    } else {
        (card.anchor.y + 18.0).clamp(min_y, max_y)
    };
    let popup_x = (card.anchor.x - box_size.x * 0.5).clamp(min_x, max_x);
    let box_rect = Rect::from_min_size(pos2(popup_x, popup_y), box_size);

    painter.rect_filled(box_rect, 5.0, bg_col);
    painter.rect_stroke(
        box_rect,
        5.0,
        Stroke::new(1.2, border_col),
        egui::StrokeKind::Inside,
    );
    let tail_x = card.anchor.x.clamp(
        box_rect.left() + 10.0,
        (box_rect.right() - 10.0).max(box_rect.left() + 10.0),
    );
    if place_above {
        let tail = vec![
            pos2(tail_x - 5.0, box_rect.bottom()),
            pos2(tail_x + 5.0, box_rect.bottom()),
            pos2(tail_x, (box_rect.bottom() + 6.0).min(rect.bottom() - 2.0)),
        ];
        painter.add(Shape::convex_polygon(
            tail,
            bg_col,
            Stroke::new(1.0, border_col),
        ));
    } else {
        let tail = vec![
            pos2(tail_x - 5.0, box_rect.top()),
            pos2(tail_x + 5.0, box_rect.top()),
            pos2(tail_x, (box_rect.top() - 6.0).max(rect.top() + 2.0)),
        ];
        painter.add(Shape::convex_polygon(
            tail,
            bg_col,
            Stroke::new(1.0, border_col),
        ));
    }

    let mut y = box_rect.top() + pad_y;
    if header_h > 0.0 {
        let mut x = box_rect.left() + pad_x;
        if let Some(tg) = title_galley {
            let tw = tg.size().x;
            painter.galley(pos2(x, y), tg, title_col);
            x += tw;
        }
        if let Some(vg) = val_galley {
            painter.galley(pos2(x, y), vg, val_col);
        }
        let div_y = y + header_h + 4.0;
        painter.line_segment(
            [
                pos2(box_rect.left() + pad_x, div_y),
                pos2(box_rect.right() - pad_x, div_y),
            ],
            Stroke::new(0.8, divider_col),
        );
        y += header_h + divider_gap;
    }
    painter.galley(pos2(box_rect.left() + pad_x, y), body_galley, body_col);
}

fn quad_bezier(p0: Pos2, ctrl: Pos2, p2: Pos2, t: f32) -> Pos2 {
    let inv = 1.0 - t;
    pos2(
        inv * inv * p0.x + 2.0 * inv * t * ctrl.x + t * t * p2.x,
        inv * inv * p0.y + 2.0 * inv * t * ctrl.y + t * t * p2.y,
    )
}
