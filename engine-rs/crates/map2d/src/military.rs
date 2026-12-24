//! 9 tactical 2D military plotting symbologies ported from `render/src/plotting/military_plot.rs`.

use std::f32::consts::PI;

use egui::{Color32, Mesh, Painter, Pos2, Rect, Shape, Stroke, pos2, vec2};

use crate::{
    config::{MilitaryPlotItem, MilitaryPlotKind},
    paint_gis::closed_ring_path_safe,
    proj::Camera2d,
    theme::parse_css_color,
};

/// Paints all tactical military plotting symbols on the map canvas.
pub fn paint_military_plots(
    painter: &Painter,
    rect: Rect,
    camera: Camera2d,
    plots: &[MilitaryPlotItem],
    elapsed_sec: f64,
) {
    for item in plots {
        let pts: Vec<Pos2> = item
            .points
            .iter()
            .map(|&[lon, lat]| camera.project(rect, lon, lat))
            .collect();
        let contour = build_symbol_contour(item.kind, &pts);
        if contour.len() < 3 {
            continue;
        }
        let pulse = if item.animate {
            0.75 + 0.25 * (elapsed_sec * 3.0).sin() as f32
        } else {
            1.0
        };
        let fill = parse_css_color(
            item.fill_color.as_deref().unwrap_or("#ef444455"),
            Color32::from_rgba_unmultiplied(239, 68, 68, 85),
        )
        .gamma_multiply(pulse);
        let stroke = parse_css_color(
            item.stroke_color.as_deref().unwrap_or("#f87171"),
            Color32::from_rgb(248, 113, 113),
        );
        let stroke_w = item.stroke_width.unwrap_or(1.8).clamp(0.6, 8.0);

        let mut flat = Vec::with_capacity(contour.len() * 2);
        for p in &contour {
            flat.push(f64::from(p.x));
            flat.push(f64::from(p.y));
        }
        if let Ok(tris) = earcutr::earcut(&flat, &[], 2) {
            let mut mesh = Mesh::default();
            for &p in &contour {
                mesh.colored_vertex(p, fill);
            }
            mesh.indices
                .extend(tris.into_iter().filter_map(|i| u32::try_from(i).ok()));
            painter.add(Shape::mesh(mesh));
        }
        painter.add(Shape::Path(closed_ring_path_safe(
            &contour,
            Stroke::new(stroke_w, stroke),
        )));
    }
}

/// Computes the 2D screen-space outline polygon for one of the 9 military plot kinds.
#[must_use]
pub fn build_symbol_contour(kind: MilitaryPlotKind, pts: &[Pos2]) -> Vec<Pos2> {
    if pts.len() < 2 {
        return Vec::new();
    }
    match kind {
        MilitaryPlotKind::StraightArrow => {
            arrow_contour(pts, 0.08, 0.08, 0.22, PI / 6.0, PI / 18.0, false)
        }
        MilitaryPlotKind::AssaultDirection => {
            arrow_contour(pts, 0.14, 0.14, 0.28, PI / 5.5, PI / 14.0, false)
        }
        MilitaryPlotKind::AttackArrow => {
            arrow_contour(pts, 0.10, 0.15, 0.30, PI / 7.5, PI / 11.0, false)
        }
        MilitaryPlotKind::AttackArrowSwallow => {
            arrow_contour(pts, 0.10, 0.15, 0.30, PI / 7.5, PI / 11.0, true)
        }
        MilitaryPlotKind::DiagonalArrow => diagonal_arrow_contour(pts),
        MilitaryPlotKind::SquadCombat => {
            arrow_contour(pts, 0.12, 0.11, 0.24, PI / 6.0, PI / 12.0, true)
        }
        MilitaryPlotKind::DoubleArrow => double_arrow_contour(pts),
        MilitaryPlotKind::Sector => sector_contour(pts),
        MilitaryPlotKind::GatheringPlace => gathering_place_contour(pts),
    }
}

fn dir_and_perp(a: Pos2, b: Pos2) -> (egui::Vec2, egui::Vec2) {
    let v = b - a;
    let d = if v.length_sq() > 1e-4 {
        v.normalized()
    } else {
        vec2(1.0, 0.0)
    };
    (d, vec2(-d.y, d.x))
}

fn third_point(start: Pos2, end: Pos2, angle: f32, dist: f32, cw: bool) -> Pos2 {
    let (d, _) = dir_and_perp(start, end);
    let signed = if cw { -angle } else { angle };
    let (s, c) = signed.sin_cos();
    let rot = vec2(d.x * c - d.y * s, d.x * s + d.y * c);
    end + rot * dist
}

fn arrow_contour(
    pts: &[Pos2],
    tail_f: f32,
    neck_f: f32,
    head_f: f32,
    head_angle: f32,
    neck_angle: f32,
    swallow: bool,
) -> Vec<Pos2> {
    let p0 = pts[0];
    let p1 = pts[pts.len() - 1];
    let len = (p1 - p0).length().max(12.0);
    let tail_r = third_point(p1, p0, PI * 0.5, len * tail_f, true);
    let tail_l = third_point(p1, p0, PI * 0.5, len * tail_f, false);
    let head_r = third_point(p0, p1, head_angle, len * head_f, false);
    let head_l = third_point(p0, p1, head_angle, len * head_f, true);
    let neck_r = third_point(p0, p1, neck_angle, len * neck_f, false);
    let neck_l = third_point(p0, p1, neck_angle, len * neck_f, true);
    if swallow {
        let (dir, _) = dir_and_perp(p0, p1);
        let notch = p0 + dir * (len * tail_f * 1.1);
        vec![tail_r, neck_r, head_r, p1, head_l, neck_l, tail_l, notch]
    } else {
        vec![tail_r, neck_r, head_r, p1, head_l, neck_l, tail_l]
    }
}

fn diagonal_arrow_contour(pts: &[Pos2]) -> Vec<Pos2> {
    if pts.len() < 3 {
        return arrow_contour(pts, 0.08, 0.12, 0.25, PI / 6.5, PI / 12.0, false);
    }
    let last = pts[pts.len() - 1];
    let prev = pts[pts.len() - 2];
    let len = (last - prev).length().max(12.0);
    let mut left_side = Vec::with_capacity(pts.len() + 2);
    let mut right_side = Vec::with_capacity(pts.len() + 2);
    for i in 0..pts.len() - 1 {
        let (_, perp) = dir_and_perp(pts[i], pts[i + 1]);
        let w = len * (0.14 - 0.05 * (i as f32 / pts.len() as f32));
        left_side.push(pts[i] + perp * w);
        right_side.push(pts[i] - perp * w);
    }
    let head_l = third_point(prev, last, PI / 6.0, len * 0.28, true);
    let head_r = third_point(prev, last, PI / 6.0, len * 0.28, false);
    let mut out = left_side;
    out.push(head_l);
    out.push(last);
    out.push(head_r);
    right_side.reverse();
    out.extend(right_side);
    out
}

fn double_arrow_contour(pts: &[Pos2]) -> Vec<Pos2> {
    if pts.len() < 3 {
        return arrow_contour(pts, 0.12, 0.14, 0.28, PI / 6.5, PI / 12.0, true);
    }
    let base_l = pts[0];
    let base_r = pts[1];
    let tip_l = pts[2];
    let tip_r = pts.get(3).copied().unwrap_or_else(|| {
        let mid = pos2((base_l.x + base_r.x) * 0.5, (base_l.y + base_r.y) * 0.5);
        pos2(mid.x + (mid.x - tip_l.x) * 0.65, tip_l.y)
    });
    let mid_base = pos2((base_l.x + base_r.x) * 0.5, (base_l.y + base_r.y) * 0.5);
    let mut left_arm = arrow_contour(
        &[base_l, tip_l],
        0.06,
        0.10,
        0.24,
        PI / 6.5,
        PI / 12.0,
        false,
    );
    let right_arm = arrow_contour(
        &[base_r, tip_r],
        0.06,
        0.10,
        0.24,
        PI / 6.5,
        PI / 12.0,
        false,
    );
    left_arm.push(mid_base);
    left_arm.extend(right_arm);
    left_arm
}

fn sector_contour(pts: &[Pos2]) -> Vec<Pos2> {
    if pts.len() < 3 {
        return Vec::new();
    }
    let center = pts[0];
    let r1 = pts[1] - center;
    let r2 = pts[2] - center;
    let radius = r1.length().max(r2.length()).max(8.0);
    let a1 = r1.y.atan2(r1.x);
    let mut a2 = r2.y.atan2(r2.x);
    while a2 < a1 {
        a2 += std::f32::consts::TAU;
    }
    let steps = 20usize;
    let mut out = Vec::with_capacity(steps + 2);
    out.push(center);
    for i in 0..=steps {
        let a = a1 + (a2 - a1) * (i as f32 / steps as f32);
        out.push(pos2(
            center.x + a.cos() * radius,
            center.y + a.sin() * radius,
        ));
    }
    out
}

fn gathering_place_contour(pts: &[Pos2]) -> Vec<Pos2> {
    if pts.len() < 3 {
        return Vec::new();
    }
    let n = pts.len();
    let mut out = Vec::with_capacity(n * 8);
    for i in 0..n {
        let p0 = pts[(i + n - 1) % n];
        let p1 = pts[i];
        let p2 = pts[(i + 1) % n];
        let p3 = pts[(i + 2) % n];
        for s in 0..8 {
            let t = s as f32 / 8.0;
            let t2 = t * t;
            let t3 = t2 * t;
            let x = 0.5
                * ((2.0 * p1.x)
                    + (-p0.x + p2.x) * t
                    + (2.0 * p0.x - 5.0 * p1.x + 4.0 * p2.x - p3.x) * t2
                    + (-p0.x + 3.0 * p1.x - 3.0 * p2.x + p3.x) * t3);
            let y = 0.5
                * ((2.0 * p1.y)
                    + (-p0.y + p2.y) * t
                    + (2.0 * p0.y - 5.0 * p1.y + 4.0 * p2.y - p3.y) * t2
                    + (-p0.y + 3.0 * p1.y - 3.0 * p2.y + p3.y) * t3);
            out.push(pos2(x, y));
        }
    }
    out
}
