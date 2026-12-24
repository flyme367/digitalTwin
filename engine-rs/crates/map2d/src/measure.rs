//! Distance, spherical area, and geographic coordinate measurement rendering.

use egui::{
    Align2, Color32, FontId, Painter, Pos2, Rect, Shape, Stroke, StrokeKind, epaint::PathShape,
    pos2, vec2,
};

use crate::{
    config::{MeasureConfig, MeasureMode},
    paint_gis::closed_ring_path_safe,
    proj::{
        Camera2d, format_area, format_distance, format_lon_lat, haversine_distance_m,
        spherical_polygon_area_m2,
    },
    theme::parse_css_color,
};

/// Paints active measurement geometry and formatted geodesic badges.
pub fn paint_measure(painter: &Painter, rect: Rect, camera: Camera2d, cfg: &MeasureConfig) {
    if !cfg.visible || cfg.points.is_empty() || cfg.mode == MeasureMode::None {
        return;
    }
    let line_col = parse_css_color(&cfg.line_color, Color32::from_rgb(56, 189, 248));
    let pt_col = parse_css_color(&cfg.point_color, Color32::from_rgb(250, 204, 21));
    let area_fill = parse_css_color(
        &cfg.area_fill_color,
        Color32::from_rgba_unmultiplied(56, 189, 248, 56),
    );
    let text_col = parse_css_color(&cfg.text_color, Color32::WHITE);
    let bg_col = parse_css_color(
        &cfg.bg_color,
        Color32::from_rgba_unmultiplied(15, 23, 42, 225),
    );
    let line_w = cfg.line_width.clamp(0.8, 10.0);
    let font_sz = cfg.font_size.clamp(9.0, 20.0);
    let offset = vec2(cfg.offset[0], cfg.offset[1]);

    let pts: Vec<Pos2> = cfg
        .points
        .iter()
        .map(|&[lon, lat]| camera.project(rect, lon, lat))
        .collect();

    match cfg.mode {
        MeasureMode::None => {}
        MeasureMode::Distance => {
            if pts.len() >= 2 {
                painter.add(Shape::Path(PathShape::line(
                    pts.clone(),
                    Stroke::new(line_w, line_col),
                )));
                let origin = cfg.points[0];
                let mut total = 0.0_f64;
                for i in 1..pts.len() {
                    total += haversine_distance_m(cfg.points[i - 1], cfg.points[i]);
                    let from_origin = haversine_distance_m(origin, cfg.points[i]);
                    let label = if i == pts.len() - 1 {
                        format!(
                            "总长 {} (距起点 {})",
                            format_distance(total),
                            format_distance(from_origin)
                        )
                    } else {
                        format!("距起点 {}", format_distance(from_origin))
                    };
                    draw_badge(
                        painter,
                        pts[i] + offset,
                        &label,
                        font_sz,
                        text_col,
                        bg_col,
                        line_col,
                    );
                }
            }
        }
        MeasureMode::Area => {
            if pts.len() >= 3 {
                let mut flat = Vec::with_capacity(pts.len() * 2);
                for p in &pts {
                    flat.push(f64::from(p.x));
                    flat.push(f64::from(p.y));
                }
                if let Ok(tris) = earcutr::earcut(&flat, &[], 2) {
                    let mut mesh = egui::Mesh::default();
                    for &p in &pts {
                        mesh.colored_vertex(p, area_fill);
                    }
                    mesh.indices
                        .extend(tris.into_iter().filter_map(|i| u32::try_from(i).ok()));
                    painter.add(Shape::mesh(mesh));
                }
                painter.add(Shape::Path(closed_ring_path_safe(
                    &pts,
                    Stroke::new(line_w, line_col),
                )));
                let area = spherical_polygon_area_m2(&cfg.points);
                let cx = pts.iter().map(|p| p.x).sum::<f32>() / pts.len() as f32;
                let cy = pts.iter().map(|p| p.y).sum::<f32>() / pts.len() as f32;
                draw_badge(
                    painter,
                    pos2(cx, cy),
                    &format_area(area),
                    font_sz,
                    text_col,
                    bg_col,
                    line_col,
                );
            } else if pts.len() == 2 {
                painter.add(Shape::Path(PathShape::line(
                    pts.clone(),
                    Stroke::new(line_w, line_col),
                )));
            }
        }
        MeasureMode::Coordinate => {
            if let (Some(&ll), Some(&sp)) = (cfg.points.last(), pts.last()) {
                draw_badge(
                    painter,
                    sp + offset,
                    &format_lon_lat(ll[0], ll[1]),
                    font_sz,
                    text_col,
                    bg_col,
                    pt_col,
                );
            }
        }
    }

    if cfg.show_points {
        let r = cfg.point_size.clamp(2.5, 12.0);
        for p in pts {
            painter.circle_filled(p, r, pt_col);
            painter.circle_stroke(p, r, Stroke::new(1.2, Color32::from_rgb(15, 23, 42)));
        }
    }
}

fn draw_badge(
    painter: &Painter,
    anchor: Pos2,
    text: &str,
    font_size: f32,
    fg: Color32,
    bg: Color32,
    border: Color32,
) {
    let galley = painter.layout_no_wrap(text.to_owned(), FontId::monospace(font_size), fg);
    let badge = Rect::from_center_size(
        pos2(anchor.x, anchor.y - galley.size().y * 0.5),
        galley.size() + vec2(10.0, 5.0),
    );
    painter.rect_filled(badge, 2.0, bg);
    painter.rect_stroke(
        badge,
        2.0,
        Stroke::new(1.0, border.gamma_multiply(0.75)),
        StrokeKind::Inside,
    );
    painter.text(
        badge.center(),
        Align2::CENTER_CENTER,
        text,
        FontId::monospace(font_size),
        fg,
    );
}
