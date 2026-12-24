//! Radial chart painters (pie/donut/rose, pizza, sunburst, radar, and gauges/meters).

use std::f32::consts::{FRAC_PI_2, PI, TAU};

use egui::{self, Align2, Color32, Pos2, Rect, Shape, Stroke, StrokeKind, Vec2, pos2, vec2};

use crate::{
    AxisValueFormat, ChartLayout as L, GaugeAxisShape, GaugePointerType, LabelPosition, LineStyle,
    PieDecorationType, RotationDirection, Row, WaterShape,
};

use super::{
    Scale, View,
    axes::{CategoryWindow, formatted_axis_number, rounded, ticks},
    category, color, lighter, quad, short, style,
    water_custom::CustomPath,
};

#[derive(Clone, Copy)]
pub(super) struct Ring {
    pub center: Pos2,
    pub inner: f32,
    pub outer: f32,
    pub aspect: f32,
    /// Perspective per unit of unprojected vertical distance; zero is orthographic.
    pub perspective: f32,
}

impl Ring {
    fn point(self, radius: f32, angle: f32) -> Pos2 {
        let (sin, cos) = angle.sin_cos();
        let denominator = (1.0 - self.perspective * radius * sin).max(0.1);
        self.center + vec2(radius * cos, radius * sin * self.aspect) / denominator
    }
}

// The rose-ring control changes both the hole and the outside edge. Its
// multiple scales the whole figure, independently of the data proportions.
fn rose_ring_dimensions(radius: f32, multiple: f32, ratio: f32) -> (f32, f32) {
    let ratio = ratio.clamp(0.0, 1.0);
    let outer = radius * 0.78 * (multiple / 6.0) * (1.0 + 0.45 * ratio) / 1.225;
    let inner = outer * 0.5 * (1.0 - ratio) / (1.0 + ratio);
    (outer, inner)
}

pub(super) fn sector(view: &View<'_>, ring: Ring, start: f32, end: f32, fill: Color32) {
    sector_with_steps(view, ring, start, end, false, |_| fill);
}

pub(super) fn sector_with_color(
    view: &View<'_>,
    ring: Ring,
    start: f32,
    end: f32,
    color_at: impl Fn(Pos2) -> Color32,
) {
    sector_with_steps(view, ring, start, end, false, color_at);
}

fn sector_with_steps(
    view: &View<'_>,
    ring: Ring,
    start: f32,
    end: f32,
    optimize: bool,
    color_at: impl Fn(Pos2) -> Color32,
) {
    if ring.outer <= ring.inner || start >= end {
        return;
    }
    let count = arc_steps(ring, start, end, optimize);
    let mut mesh = egui::Mesh::default();
    for i in 0..count {
        let a = start + (end - start) * i as f32 / count as f32;
        let b = start + (end - start) * (i + 1) as f32 / count as f32;
        let points = [
            ring.point(ring.inner, a),
            ring.point(ring.outer, a),
            ring.point(ring.outer, b),
            ring.point(ring.inner, b),
        ];
        quad(&mut mesh, points, points.map(&color_at));
    }
    view.painter.add(Shape::mesh(mesh));
}

fn arc_steps(ring: Ring, start: f32, end: f32, optimize: bool) -> usize {
    let divisor = if optimize { 14.0 } else { 5.0 };
    let cap = if optimize { 36.0 } else { 120.0 };
    ((end - start).abs() * ring.outer / divisor)
        .ceil()
        .clamp(2.0, cap) as usize
}

fn arc(ring: Ring, radius: f32, start: f32, end: f32) -> Vec<Pos2> {
    arc_opt(ring, radius, start, end, false)
}

fn arc_opt(ring: Ring, radius: f32, start: f32, end: f32, optimize: bool) -> Vec<Pos2> {
    let count = arc_steps(ring, start, end, optimize);
    (0..=count)
        .map(|i| ring.point(radius, start + (end - start) * i as f32 / count as f32))
        .collect()
}

pub(super) fn sweep(s: &crate::Style, default_start: f32, default_span: f32) -> (f32, f32) {
    let start = s.start_angle.map_or(default_start, f32::to_radians);
    let span = s.end_angle.map_or(default_span, |end| {
        let difference = end.to_radians() - start;
        let wrapped = difference.rem_euclid(TAU);
        if difference.abs() >= TAU - 0.0001 || wrapped < 0.0001 {
            TAU
        } else {
            wrapped
        }
    });
    (start, span)
}

pub(super) fn polar(center: Pos2, radius: f32, angle: f32, aspect: f32) -> Pos2 {
    center + vec2(angle.cos() * radius, angle.sin() * radius * aspect)
}

fn inside(pointer: Option<Pos2>, ring: Ring, start: f32, end: f32) -> bool {
    let Some(pointer) = pointer else { return false };
    let mut offset = pointer - ring.center;
    offset.y /= ring.aspect;
    let denominator = 1.0 + ring.perspective * offset.y;
    if denominator <= 0.0 {
        return false;
    }
    offset /= denominator;
    let angle = (offset.y.atan2(offset.x) - start).rem_euclid(TAU);
    (ring.inner..=ring.outer).contains(&offset.length()) && angle <= end - start
}

#[derive(Clone, Debug, Default)]
pub(super) struct Interaction {
    uplift: Vec<f32>,
    last_time: Option<f64>,
    moving: bool,
    selected_row: Option<usize>,
    active_row: Option<usize>,
}

impl Interaction {
    pub fn is_animating(&self) -> bool {
        self.moving
    }

    fn advance(&mut self, count: usize, hovered: Option<usize>, now: f64) {
        self.uplift.resize(count, 0.0);
        let elapsed = self
            .last_time
            .map_or(0.0, |previous| (now - previous).max(0.0));
        self.last_time = Some(now);
        let step = ((elapsed as f32) * 12.0).clamp(0.15, 1.0);
        self.moving = false;
        for (index, value) in self.uplift.iter_mut().enumerate() {
            let target = if hovered == Some(index) { 1.0 } else { 0.0 };
            *value += (target - *value) * step;
            if (*value - target).abs() < 0.002 {
                *value = target;
            } else {
                self.moving = true;
            }
        }
    }
}

#[cfg(test)]
#[test]
fn pie_hover_transitions_between_slices_and_settles_after_leaving() {
    let mut animation = Interaction::default();
    animation.advance(2, Some(0), 1.0);
    assert!(animation.is_animating());
    let first = animation.uplift[0];
    assert!(first > 0.0 && first < 1.0);

    animation.advance(2, Some(1), 1.016);
    assert!(animation.uplift[0] < first);
    assert!(animation.uplift[1] > 0.0);
    animation.advance(2, None, 2.0);
    assert_eq!(animation.uplift, [0.0, 0.0]);
    assert!(!animation.is_animating());
}

#[cfg(test)]
#[test]
fn perspective_hit_testing_tracks_the_projected_surface() {
    let ring = Ring {
        center: pos2(195.0, 140.0),
        inner: 20.0,
        outer: 108.0,
        aspect: 0.67,
        perspective: 0.19 / 108.0,
    };
    for angle in [-2.5_f32, -0.5, 0.5, 2.5] {
        assert!(inside(
            Some(ring.point(80.0, angle)),
            ring,
            angle - 0.1,
            angle + 0.1
        ));
        assert!(!inside(
            Some(ring.point(120.0, angle)),
            ring,
            angle - 0.1,
            angle + 0.1
        ));
    }
}

#[cfg(test)]
#[test]
fn rose_ring_controls_scale_the_figure_and_narrow_its_hole() {
    let (outer, inner) = rose_ring_dimensions(100.0, 6.0, 0.5);
    let (smaller, smaller_inner) = rose_ring_dimensions(100.0, 2.0, 0.5);
    let (wider, narrower_inner) = rose_ring_dimensions(100.0, 6.0, 0.75);
    assert!((smaller * 3.0 - outer).abs() < 0.001);
    assert!((smaller_inner * 3.0 - inner).abs() < 0.001);
    assert!(wider > outer);
    assert!(narrower_inner < inner);
}

#[cfg(test)]
#[test]
fn pie_playback_honors_delay_duration_and_loop_interval() {
    use crate::chart_generated::{CategoryOptions, CategoryOptionsArgs};

    let mut builder = flatbuffers::FlatBufferBuilder::new();
    let wire = CategoryOptions::create(
        &mut builder,
        &CategoryOptionsArgs {
            delay: 1.0,
            scroll_duration: 0.5,
            loop_: true,
            loop_interval: 0.5,
            ..Default::default()
        },
    );
    builder.finish(wire, None);
    let wire =
        flatbuffers::root::<CategoryOptions>(builder.finished_data()).expect("valid options");
    let mut options = crate::model::CategoryStyle::from_wire(wire);
    assert_eq!(pie_playback(&options, 3, 0.9, false), None);
    assert_eq!(pie_playback(&options, 3, 1.0, false), Some(0));
    assert_eq!(pie_playback(&options, 3, 2.0, false), Some(1));
    assert_eq!(pie_playback(&options, 3, 3.0, false), Some(2));
    assert_eq!(pie_playback(&options, 3, 4.0, false), None);
    assert_eq!(pie_playback(&options, 3, 4.5, false), Some(0));

    for duration in [0.2, 0.5, 1.0] {
        options.scroll_duration = duration;
        assert_eq!(pie_playback(&options, 3, 1.99, true), Some(0));
        assert_eq!(pie_playback(&options, 3, 2.0, true), Some(1));
        assert_eq!(pie_playback(&options, 3, 4.0, true), None);
        assert_eq!(pie_playback(&options, 3, 4.5, true), Some(0));
    }
    options.scroll_duration = 2.0;
    assert_eq!(pie_playback(&options, 3, 2.99, true), Some(0));
    assert_eq!(pie_playback(&options, 3, 3.0, true), Some(1));
    assert_eq!(pie_playback(&options, 3, 5.0, true), Some(2));
    assert_eq!(pie_playback(&options, 3, 7.0, true), None);
    assert_eq!(pie_playback(&options, 3, 7.5, true), Some(0));
}

#[cfg(test)]
#[test]
fn rose_ring_hit_testing_uses_value_angles_and_pixel_hole() {
    use crate::paint::{ChartInteraction, ChartPointer, ChartTime, draw_interactive};
    use crate::{Chart, Row, Series, Style};

    let chart = Chart {
        layout: L::RoseDonut,
        rows: vec![
            Row {
                label: "大".into(),
                values: vec![Some(3.0)],
                ..Row::default()
            },
            Row {
                label: "小".into(),
                values: vec![Some(1.0)],
                ..Row::default()
            },
        ],
        series: vec![Series::default()],
        palette: vec![0x1087_e4ff, 0x47c5_eeff],
        style: Style {
            labels: false,
            legend: false,
            tooltip: false,
            animate: false,
            ref_width: 400.0,
            ref_height: 300.0,
            inner_radius: 0.9,
            pie_inner_radius_px: 80.0,
            pie_size: 100.0,
            start_angle: Some(-90.0),
            end_angle: Some(270.0),
            ..Style::default()
        },
        ticks: Vec::new(),
    };
    let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 300.0));
    let hit = |angle: f32, radius: f32| {
        let context = egui::Context::default();
        context.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = context.layer_painter(egui::LayerId::background());
        let mut interaction = ChartInteraction::default();
        draw_interactive(
            &painter,
            &chart,
            rect,
            ChartPointer {
                position: Some(polar(rect.center(), radius, angle.to_radians(), 1.0)),
                ..Default::default()
            },
            &mut interaction,
            ChartTime {
                elapsed: 0.0,
                unix_seconds: 0.0,
            },
            None,
        );
        let mut frame = context.end_pass();
        frame.textures_delta.clear();
        interaction.last_hit().map(|hit| hit.data_index)
    };

    assert_eq!(hit(150.0, 95.0), Some(0));
    assert_eq!(hit(225.0, 85.0), Some(1));
    assert_eq!(hit(150.0, 75.0), None);
}

pub(super) fn polar_columns(view: &mut View<'_>) {
    let s = &view.chart.style;
    let rows = &view.chart.rows[..view.row_count()];
    let radius = view.rect.size().min_elem() * 0.5;
    let frame = Ring {
        center: view.rect.center(),
        inner: radius * s.polar_inner_radius * 0.01,
        outer: radius * s.polar_outer_radius * 0.01,
        aspect: 1.0,
        perspective: 0.0,
    };
    if rows.is_empty() || frame.outer <= frame.inner {
        return;
    }
    let scale = rounded(
        Scale::new(
            rows.iter().filter_map(|row| row.value(0)),
            true,
            s.minimum,
            s.maximum,
        ),
        s.minimum,
        s.maximum,
        s.axis_interval_y,
        s.axis_round_y,
    );
    let start = -s.start_angle.unwrap_or(90.0).to_radians();
    let step = TAU / rows.len() as f32;
    let band_radius = |value| egui::lerp(frame.inner..=frame.outer, scale.unit(value));
    let normal = Vec2::angled(start + FRAC_PI_2);
    let factor = view.scale;
    let grid_color = view.style_grid().color;
    let grid = |color, width| Stroke::new(width * factor, style::color_or(color, grid_color));
    if s.polar_show_radius_axis {
        let axis_point = |radius| frame.point(radius, start);
        if s.show_y_line {
            super::axes::axis_line(
                view,
                [axis_point(frame.inner), axis_point(frame.outer)],
                s.y_line_width,
                s.y_line_color,
                s.y_line_style,
            );
        }
        for value in ticks(scale, s.axis_interval_y, s.axis_round_y) {
            let radius = band_radius(value);
            if s.grid_y && radius > 0.0 {
                style::path(
                    &view.painter,
                    arc(frame, radius, start, start + TAU),
                    grid(s.grid_color_y, s.grid_width_y),
                    s.grid_style_y,
                    s.grid_dash_y * view.scale,
                );
            }
            let point = axis_point(radius);
            if s.show_y_ticks {
                view.painter.line_segment(
                    [point, point + normal * s.y_tick_length * view.scale],
                    grid(s.y_tick_color, s.y_tick_width),
                );
            }
            if s.show_y_label {
                let label = formatted_axis_number(
                    value,
                    s.format_y,
                    s.y_decimals,
                    false,
                    s.label_pad_zeros,
                );
                style::text(
                    &view.painter,
                    point + normal * s.y_label_offset * view.scale,
                    Align2::CENTER_CENTER,
                    &label,
                    s.y_label_size * view.scale,
                    style::color_or(s.y_label_color, view.foreground),
                    0.0,
                );
            }
        }
    }
    let gap = if s.segment_gap > 0.0 {
        (s.segment_gap.to_radians() * 0.5).min(step * 0.4)
    } else {
        step * 0.1
    };
    let zero = band_radius(0.0);
    let label_stride = rows
        .len()
        .div_ceil((frame.outer / (s.x_label_size * view.scale).max(1.0) * 1.6).max(1.0) as usize);
    let mut tooltip = None;
    for (index, row) in rows.iter().enumerate() {
        let angle = start + index as f32 * step;
        let middle = angle + step * 0.5;
        if s.polar_show_angle_axis && s.grid_x {
            style::path(
                &view.painter,
                vec![
                    frame.point(frame.inner, angle),
                    frame.point(frame.outer, angle),
                ],
                grid(s.grid_color_x, s.grid_width_x),
                s.grid_style_x,
                s.grid_dash_x * view.scale,
            );
        }
        if s.polar_show_angle_axis && s.show_x_label && index % label_stride == 0 {
            let at = frame.point(frame.outer + s.x_label_offset * view.scale, middle);
            style::text(
                &view.painter,
                at,
                Align2::CENTER_CENTER,
                &short(&row.label, 16),
                s.x_label_size * view.scale,
                style::color_or(s.x_label_color, view.foreground),
                s.x_label_rotate.to_radians(),
            );
        }
        let Some(value) = row.value(0).filter(|_| view.active(index)) else {
            continue;
        };
        let end_radius = band_radius(value);
        let ring = Ring {
            inner: zero.min(end_radius),
            outer: zero.max(end_radius),
            ..frame
        };
        if ring.outer <= ring.inner {
            continue;
        }
        let (from, to) = (angle + gap, angle + step - gap);
        let hovered = inside(view.pointer, ring, from, to);
        let (fill, _) = view.evaluate_color_condition(index, 0, value);
        let tint = fill.unwrap_or_else(|| view.row_color(row, index));
        let fill = if hovered {
            style::color_or(s.radial_selected_color, tint)
        } else {
            tint.gamma_multiply(s.opacity)
        };
        sector(view, ring, from, to, fill);
        if s.radial_point_enabled {
            view.painter.circle_filled(
                ring.point((ring.inner + ring.outer) * 0.5, to),
                s.radial_point_radius * view.scale,
                lighter(fill, 0.35),
            );
        }
        if s.labels {
            let normalized = if s.label_format == AxisValueFormat::Percent {
                value / scale.min.abs().max(scale.max.abs()).max(f64::MIN_POSITIVE)
            } else {
                value
            };
            let text = formatted_axis_number(
                normalized,
                s.label_format,
                Some(s.precision),
                true,
                s.label_pad_zeros,
            );
            let position = frame.point((ring.inner + ring.outer) * 0.5, middle);
            let rotation = middle.rem_euclid(PI) - FRAC_PI_2;
            style::text(
                &view.painter,
                position,
                Align2::CENTER_CENTER,
                &text,
                s.label_font_size * view.scale,
                style::color_or(s.label_color, view.foreground),
                rotation,
            );
        }
        if hovered {
            view.hit_datum(view.painter.clip_rect(), index, row, 0, value);
            if s.tooltip
                && let Some(options) = s.category_options.as_ref()
            {
                let number = style::number(
                    value,
                    options.tooltip_decimals.unwrap_or(s.precision),
                    s.label_pad_zeros,
                );
                tooltip = Some((&row.label, number, tint));
            }
        }
    }
    if let Some((title, number, tint)) = tooltip
        && let Some((anchor, options)) = view.pointer.zip(s.category_options.as_ref())
    {
        category::paint_tooltip(
            view,
            options,
            anchor,
            title,
            vec![(short(title, 38), number, tint)],
        );
    }
}

fn slice_fill(view: &View<'_>, row: &Row, index: usize, value: f64) -> Color32 {
    view.evaluate_color_condition(index, 0, value)
        .0
        .unwrap_or_else(|| view.row_color(row, index))
}

fn pie3d_slab_colors(fill: Color32, is_light: bool) -> (Color32, Color32, Color32) {
    let [r, g, b, a_u8] = fill.to_srgba_unmultiplied();
    if a_u8 == 0 {
        return (
            Color32::TRANSPARENT,
            Color32::TRANSPARENT,
            Color32::TRANSPARENT,
        );
    }
    if a_u8 == 255 {
        return (fill.gamma_multiply(0.62), fill, fill);
    }
    let a = f32::from(a_u8) / 255.0;
    let (exp, scale_r, boost_g, boost_b, bot_mul) = if is_light {
        (
            1.85_f32,
            0.45 * a + 0.25 * (1.0 - a),
            1.0 + (1.0 - a) * 0.56,
            1.0 + (1.0 - a) * 0.36,
            0.96_f32,
        )
    } else {
        let boost = 1.0 + (1.0 - a) * 0.14;
        (2.2_f32, 1.0 + (1.0 - a) * 0.04, boost, boost, 0.82_f32)
    };
    let a_surf = ((1.0 - (1.0 - a).powf(exp)) * 255.0)
        .round()
        .clamp(1.0, 254.0) as u8;
    let lit_r = (f32::from(r) * scale_r).round().clamp(0.0, 255.0) as u8;
    let lit_g = (f32::from(g) * boost_g).round().clamp(0.0, 255.0) as u8;
    let lit_b = (f32::from(b) * boost_b).round().clamp(0.0, 255.0) as u8;
    let (bot_r, bot_g, bot_b) = if is_light {
        (
            (f32::from(lit_r) * bot_mul).round() as u8,
            (f32::from(lit_g) * bot_mul).round() as u8,
            (f32::from(lit_b) * bot_mul).round() as u8,
        )
    } else {
        (
            (f32::from(r) * bot_mul).round() as u8,
            (f32::from(g) * bot_mul).round() as u8,
            (f32::from(b) * bot_mul).round() as u8,
        )
    };
    (
        Color32::from_rgba_unmultiplied(bot_r, bot_g, bot_b, a_surf),
        Color32::from_rgba_unmultiplied(r, g, b, a_surf),
        Color32::from_rgba_unmultiplied(lit_r, lit_g, lit_b, a_surf),
    )
}

fn pie3d_follow_color(raw: Color32) -> Color32 {
    if raw.a() == 255 {
        raw.gamma_multiply(0.5)
    } else {
        raw
    }
}

/// Paints pie, donut, rose and 3D-projected radial charts with slice interaction.
pub fn slices(view: &mut View<'_>, interaction: &mut Interaction) {
    let layout = view.chart.layout;
    let s = &view.chart.style;
    let perspective = matches!(layout, L::Pie3d | L::Donut3d | L::Rose3d | L::RoseDonut3d);
    let perspective_rose = matches!(layout, L::Rose3d | L::RoseDonut3d);
    let perspective_pie = matches!(layout, L::Pie3d | L::Donut3d | L::Rose3d);
    let flat_pie = matches!(layout, L::Pie | L::Donut | L::Rose | L::RoseDonut);
    let translated_slice = matches!(layout, L::Pie | L::Rose | L::RoseDonut);
    let hollow = matches!(
        layout,
        L::Donut | L::RoseDonut | L::Donut3d | L::RoseDonut3d
    );
    let equal = matches!(layout, L::Rose | L::RoseDonut | L::Rose3d | L::RoseDonut3d);
    let outside = s.labels
        && matches!(
            s.label_position,
            LabelPosition::Outside | LabelPosition::Right
        );
    let label_height = s.label_font_size * view.scale;
    let bounds = style::inset(
        view.rect,
        s.padding.map(|edge| edge.unwrap_or_default() * view.scale),
    );
    let size = bounds.size().min_elem();
    if size <= 0.0 {
        return;
    }
    let aspect = if perspective {
        (s.pie_3d_tilt.to_radians().sin() * if perspective_pie { 0.95 } else { 1.0 })
            .clamp(0.18, 0.96)
    } else {
        1.0
    };
    let projection = if perspective {
        let half_tan = 20.0_f32.to_radians().tan().max(0.15);
        let aspect = (bounds.width() / bounds.height()).max(0.4);
        let reference_span = 1.25 * 2.55;
        let vertical_distance = reference_span * 0.56 / half_tan;
        let horizontal_distance = reference_span * 0.62 / (half_tan * aspect);
        let distance = vertical_distance.max(horizontal_distance).clamp(2.5, 9.5);
        bounds.height() / (2.0 * half_tan * distance)
    } else {
        0.0
    };
    let depth = if perspective_rose {
        (s.pie_3d_depth.clamp(0.0, 50.0) / 100.0)
            * 1.15
            * projection
            * s.pie_3d_tilt.to_radians().cos()
    } else if perspective {
        s.pie_3d_depth * view.scale
    } else {
        0.0
    };
    // The reference rose charts raise and enlarge the top plane as thickness
    // grows, while the bottom plane remains fixed. The default depth is 10.
    let rose_depth_delta = if perspective_rose {
        depth - 0.115 * projection * s.pie_3d_tilt.to_radians().cos()
    } else {
        0.0
    };
    let rose_scale =
        (1.0 + rose_depth_delta / projection.max(f32::EPSILON) * 0.33).clamp(0.9, 1.15);
    let depth = if perspective_rose && s.pie_3d_depth > 10.0 {
        depth - rose_depth_delta * 0.3
    } else {
        depth
    };
    let rose_visible_depth_delta = if perspective_rose {
        depth - 0.115 * projection * s.pie_3d_tilt.to_radians().cos()
    } else {
        0.0
    };
    let side = s.legend && super::legend::is_vertical(s.legend_position);
    let mut radius = if perspective_rose {
        1.25 * (s.pie_size / 75.0).clamp(0.15, 1.8) * projection
    } else if layout == L::Donut3d {
        (size * 0.205 * (1.0 + s.inner_radius) * s.pie_size / 75.0).min(size * 0.47)
    } else if layout == L::Pie3d {
        // The reference measures the projected diameter against the layer,
        // including the body inset that reserves space for labels.
        let inset_x = (14.0 * view.scale).min(view.rect.width() / 6.0);
        let inset_y = (12.0 * view.scale).min(view.rect.height() / 6.0);
        let available = (bounds.width() + inset_x * 2.0).min(bounds.height() + inset_y * 2.0);
        let perspective_width = (1.0_f32 - 0.19_f32.powi(2)).sqrt();
        (available * s.pie_size * 0.005 * perspective_width).min(available * 0.47)
    } else if perspective {
        let base = (size * 0.30).clamp(28.0 * view.scale, 96.0 * view.scale);
        (base * s.pie_size / 75.0).min(size * 0.47)
    } else {
        let base = if s.legend && !side {
            size * 0.37
        } else {
            size * 0.42
        };
        base.min(bounds.width() * if side { 0.26 } else { 0.45 }) * s.pie_size * 0.01
    };
    if perspective_rose {
        radius *= rose_scale;
    }
    let rose_ring_inner = if layout == L::RoseDonut3d {
        let (outer, inner) = rose_ring_dimensions(radius, s.pie_3d_inner_multiple, s.inner_radius);
        radius = outer;
        Some(inner)
    } else {
        None
    };
    if radius < 3.0 {
        return;
    }
    let perspective_factor = if perspective { 0.19 / radius } else { 0.0 };
    let mut center = bounds.center();
    if side {
        center.x = if super::legend::is_left(s.legend_position) {
            bounds.right() - radius - 8.0 * view.scale
        } else {
            bounds.left() + radius + 8.0 * view.scale
        };
    }
    center.y += if perspective {
        (if layout == L::Pie3d { -3.0 } else { -5.0 }) * view.scale
    } else if s.legend && !side {
        (if super::legend::is_bottom(s.legend_position) {
            -8.0
        } else {
            8.0
        }) * view.scale
    } else {
        0.0
    };
    if layout == L::Pie3d {
        center.x += view.scale;
    }
    if perspective_rose {
        center.y -= rose_visible_depth_delta + radius * (1.0 - rose_scale.recip()) * aspect;
    }
    let rows = &view.chart.rows[..view.row_count()];
    let category = s.category_options.as_ref();
    let current = category
        .filter(|_| !perspective && s.animate && view.pointer.is_none())
        .and_then(|options| {
            if flat_pie {
                pie_playback(options, rows.len(), view.elapsed, false)
            } else {
                category::Playback::new(
                    options,
                    rows.len(),
                    CategoryWindow::new(rows.len(), true),
                    Some(view.elapsed),
                )
                .active
            }
        });
    let (start, span) = sweep(s, -FRAC_PI_2, TAU);
    let values = rows
        .iter()
        .enumerate()
        .filter(|(index, _)| view.active(*index))
        .map(|(index, row)| (index, row, row.positive_total()))
        .filter(|row| row.2 > 0.0)
        .collect::<Vec<_>>();
    let total = values.iter().map(|row| row.2).sum::<f64>();
    let max = values.iter().map(|row| row.2).fold(0.0_f64, f64::max);
    if total <= 0.0 {
        view.text(center, Align2::CENTER_CENTER, "暂无数据");
        return;
    }
    if perspective && s.pie3d_background_color != 0 {
        view.painter
            .rect_filled(bounds, 0.0, color(s.pie3d_background_color));
    }
    let inner = if let Some(inner) = rose_ring_inner {
        inner
    } else if layout == L::Donut3d {
        radius * (1.0 - s.inner_radius) / (1.0 + s.inner_radius)
    } else if hollow {
        if layout == L::RoseDonut && s.pie_inner_radius_px > 0.0 {
            (s.pie_inner_radius_px * view.scale).min(radius)
        } else if s.inner_radius > 0.001 {
            radius * s.inner_radius
        } else if s.pie_ring_ratio.is_finite() && s.pie_ring_ratio < 99.9 {
            radius * ((100.0 - s.pie_ring_ratio.clamp(5.0, 100.0)) * 0.01)
        } else {
            radius * s.inner_radius
        }
    } else {
        0.0
    };
    if !perspective && s.pie_ring_bg_color != 0 && s.pie_ring_bg_size > 0.0 && hollow {
        let bg_band = ((radius - inner) * (s.pie_ring_bg_size / 30.0).clamp(0.1, 2.5)).max(1.0);
        let bg_mid = (inner + radius) * 0.5;
        let bg_ring = Ring {
            center,
            inner: (bg_mid - bg_band * 0.5).max(0.0),
            outer: bg_mid + bg_band * 0.5,
            aspect,
            perspective: 0.0,
        };
        sector(
            view,
            bg_ring,
            start,
            start + span,
            color(s.pie_ring_bg_color),
        );
    }
    if matches!(layout, L::Rose | L::RoseDonut) && s.ext().pie_rose_bg_color != 0 {
        sector(
            view,
            Ring {
                center,
                inner,
                outer: radius,
                aspect: 1.0,
                perspective: 0.0,
            },
            0.0,
            TAU,
            color(s.ext().pie_rose_bg_color),
        );
    }
    let mut angle = start;
    let mut parts = Vec::with_capacity(values.len());
    for &(index, row, value) in &values {
        let width = if equal && !perspective_rose && layout != L::RoseDonut {
            span / values.len() as f32
        } else {
            span * (value / total) as f32
        };
        let gap = (if s.segment_gap > 0.0 {
            if layout == L::Donut {
                s.segment_gap * 0.01 * TAU * 0.5
            } else {
                s.segment_gap.to_radians() * 0.5
            }
        } else {
            0.0
        })
        .min(width * 0.33);
        let extent = if equal { (value / max) as f32 } else { 1.0 };
        let outer = if perspective && equal {
            let minimum = if layout == L::RoseDonut3d {
                0.10
            } else {
                (0.34 / (s.pie_3d_inner_multiple / 2.0).clamp(0.25, 4.0)).clamp(0.08, 0.72)
            };
            radius * (minimum + extent * (1.0 - minimum))
        } else if layout == L::Rose {
            radius * (0.30 + extent * 0.70)
        } else if layout == L::RoseDonut {
            inner + (radius - inner) * (0.12 + extent * 0.88)
        } else {
            inner + (radius - inner) * extent
        };
        let ring = Ring {
            center,
            inner: inner.min(
                outer
                    * if perspective && layout != L::Donut3d {
                        0.92
                    } else {
                        1.0
                    },
            ),
            outer,
            aspect,
            perspective: perspective_factor,
        };
        let from = angle + gap;
        let to = angle + width - gap;
        parts.push((index, row, value, ring, from, to, false));
        angle += width;
    }
    // The reference picks one slice on the original top plane before moving it.
    let hovered = parts
        .iter()
        .position(|(_, _, _, ring, from, to, _)| inside(view.pointer, *ring, *from, *to));
    let playback = if perspective && s.animate && view.pointer.is_none() {
        category.and_then(|options| pie_playback(options, parts.len(), view.elapsed, true))
    } else {
        None
    };
    let mut flat_selected = None;
    if perspective {
        if view.input.pressed
            && let Some(position) = hovered
        {
            let row = parts[position].0;
            interaction.selected_row = (interaction.selected_row != Some(row)).then_some(row);
        }
        let selected = if hovered.is_some() {
            hovered
        } else if s.animate && view.pointer.is_none() {
            // Once the pointer leaves, automatic playback takes over again.
            interaction.selected_row = None;
            playback
        } else {
            let paused_row = if s.animate && view.pointer.is_some() {
                interaction.active_row
            } else {
                None
            };
            interaction
                .selected_row
                .or(paused_row)
                .and_then(|row| parts.iter().position(|part| part.0 == row))
        };
        interaction.active_row = selected.map(|position| parts[position].0);
        interaction.advance(parts.len(), selected, view.unix_seconds);
    } else if flat_pie {
        if view.input.pressed
            && let Some(position) = hovered
        {
            let row = parts[position].0;
            interaction.selected_row = (interaction.selected_row != Some(row)).then_some(row);
            // A click on a currently playing slice replaces the automatic selection.
            interaction.active_row = interaction.selected_row;
        }
        flat_selected = if s.animate && view.pointer.is_none() {
            interaction.selected_row = None;
            current
        } else if s.animate {
            interaction.selected_row.or(interaction.active_row)
        } else {
            interaction.selected_row
        };
        interaction.active_row = flat_selected;
        if translated_slice {
            let selected =
                flat_selected.and_then(|row| parts.iter().position(|part| part.0 == row));
            interaction.advance(parts.len(), selected, view.unix_seconds);
        }
    }
    for (position, part) in parts.iter_mut().enumerate() {
        part.6 = hovered == Some(position);
        if translated_slice && interaction.uplift[position] > 0.0 {
            let middle = (part.4 + part.5) * 0.5;
            part.3.center += vec2(middle.cos(), middle.sin())
                * (8.0 * view.scale * interaction.uplift[position]);
        } else if perspective && interaction.uplift[position] > 0.0 {
            let progress = interaction.uplift[position];
            if perspective_pie {
                part.3.center.y -= s.pie_3d_uplift_height
                    * view.scale
                    * s.pie_3d_tilt.to_radians().cos()
                    * progress;
            } else {
                let mid = (part.4 + part.5) * 0.5;
                let (sin, cos) = s.pie_3d_uplift_angle.to_radians().sin_cos();
                let uplift = (s.pie_3d_uplift_height / 100.0).clamp(0.0, 2.0) * 0.55;
                let radial = cos.abs().max(0.25) * uplift * projection;
                let vertical = sin.abs().max(0.25) * uplift * 0.65 * projection;
                let pitch = s.pie_3d_tilt.to_radians();
                part.3.center += vec2(
                    mid.cos() * radial * progress,
                    (mid.sin() * radial * pitch.sin() - vertical * pitch.cos()) * progress,
                );
            }
        }
    }
    if translated_slice {
        parts.sort_by_key(|part| current == Some(part.0) || part.6);
    }
    let perspective_fills = perspective.then(|| {
        parts
            .iter()
            .map(|(index, row, value, ..)| slice_fill(view, row, *index, *value))
            .collect::<Vec<_>>()
    });
    if let Some(fills) = &perspective_fills {
        let is_light = view.backdrop_is_light();
        let opt = s.ext().pie3d_optimize_mesh;
        for (&(_, _, _, ring, start, end, _), &fill) in parts.iter().zip(fills) {
            if fill.a() > 0 && fill.a() < 255 {
                let (bottom_cap, _, _) = pie3d_slab_colors(fill, is_light);
                let bottom_ring = Ring {
                    center: ring.center + vec2(0.0, depth),
                    ..ring
                };
                sector_with_steps(view, bottom_ring, start, end, opt, |_| bottom_cap);
            }
        }
        for (&(_, _, _, ring, start, end, _), &fill) in parts.iter().zip(fills) {
            if fill.a() > 0 {
                let (_, wall_base, _) = pie3d_slab_colors(fill, is_light);
                extruded_sector(view, ring, start, end, depth, wall_base, opt);
            }
        }
        for (&(_, _, _, ring, start, end, _), &fill) in parts.iter().zip(fills) {
            if fill.a() > 0 {
                let lifted = perspective_pie && (center.y - ring.center.y) > 0.0;
                if !lifted {
                    let (_, _, top_cap) = pie3d_slab_colors(fill, is_light);
                    sector_with_steps(view, ring, start, end, opt, |_| top_cap);
                }
            }
        }
        if perspective_pie {
            for (&(_, _, _, ring, start, end, _), &fill) in parts.iter().zip(fills) {
                let lift = (center.y - ring.center.y).max(0.0);
                if lift > 0.0 && fill.a() > 0 {
                    let (_, wall_base, top_cap) = pie3d_slab_colors(fill, is_light);
                    raised_sector_walls(view, ring, start, end, lift + depth, wall_base, opt);
                    sector_with_steps(view, ring, start, end, opt, |_| top_cap);
                }
            }
        }
    }
    let center_slice = if !s.pie_show_center_sum && s.pie_center_sum_label == "__inside_max__" {
        parts.iter().max_by(|a, b| a.2.total_cmp(&b.2))
    } else if !s.pie_show_center_sum && s.pie_center_sum_label == "__inside_min__" {
        parts.iter().min_by(|a, b| a.2.total_cmp(&b.2))
    } else if layout == L::Donut {
        parts
            .iter()
            .find(|(index, ..)| flat_selected == Some(*index))
    } else {
        parts
            .iter()
            .find(|(_, _, _, _, _, _, hovered)| *hovered)
            .or_else(|| parts.iter().find(|(index, ..)| current == Some(*index)))
            .or_else(|| parts.first())
    }
    .map(|(_, row, value, ..)| (*row, *value));
    let mut outline = None;
    let mut tooltip = None;
    let mut projected_labels = Vec::new();
    let mut flat_labels = Vec::new();
    for (position, (index, row, value, ring, start, end, hovered)) in parts.into_iter().enumerate()
    {
        let focused = if flat_pie {
            flat_selected == Some(index)
        } else {
            current == Some(index) || hovered
        };
        let tooltip_focused = current == Some(index) || hovered;
        let fill = perspective_fills.as_ref().map_or_else(
            || slice_fill(view, row, index, value),
            |fills| fills[position],
        );
        if !perspective && (s.pie_glow_blur > 0.0 || s.pie_glow_color != 0) {
            let glow_col = if s.pie_glow_color != 0 {
                color(s.pie_glow_color)
            } else {
                fill
            };
            let expand =
                (s.pie_glow_blur * view.scale * 0.25).clamp(2.0 * view.scale, 24.0 * view.scale);
            let glow_ring = Ring {
                inner: (ring.inner - expand * 0.35).max(0.0),
                outer: ring.outer + expand,
                ..ring
            };
            sector(view, glow_ring, start, end, glow_col.gamma_multiply(0.18));
        }
        let highlight_fill = if !s.pie_highlight_follow_color && s.pie_highlight_color != 0 {
            color(s.pie_highlight_color)
        } else {
            lighter(fill, 0.22)
        };
        if !perspective {
            #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
            let pie_fill = if layout == L::Pie && fill.a() < 255 {
                fill.gamma_multiply(crate::compositing::area_gradient_opacity_factor(
                    &view.painter,
                ))
            } else {
                fill
            };
            #[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
            let pie_fill = fill;
            #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
            let gamma = layout == L::Pie
                && fill.a() < 255
                && crate::compositing::begin_gamma(&view.painter);
            sector(
                view,
                ring,
                start,
                end,
                if focused
                    && (category.is_none()
                        || (!s.pie_highlight_follow_color && s.pie_highlight_color != 0))
                    && s.pie_highlight_width == 0.0
                {
                    highlight_fill
                } else {
                    pie_fill
                },
            );
            #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
            if gamma {
                crate::compositing::end_gamma(&view.painter);
            }
            if s.pie_ring_round && hollow && ring.outer > ring.inner {
                let cap_r = (ring.outer - ring.inner) * 0.5;
                let mid_r = (ring.inner + ring.outer) * 0.5;
                let cap_col = if focused && category.is_none() && s.pie_highlight_width == 0.0 {
                    highlight_fill
                } else {
                    fill
                };
                view.painter.circle_filled(
                    polar(ring.center, mid_r, start, ring.aspect),
                    cap_r,
                    cap_col,
                );
                view.painter.circle_filled(
                    polar(ring.center, mid_r, end, ring.aspect),
                    cap_r,
                    cap_col,
                );
            }
        }
        if focused && s.pie_highlight_width > 0.0 {
            let edge = if s.ext().pie_highlight_outer {
                Ring {
                    inner: ring.outer,
                    outer: ring.outer + s.pie_highlight_width * view.scale,
                    ..ring
                }
            } else {
                Ring {
                    inner: (ring.inner - s.pie_highlight_width * view.scale).max(0.0),
                    outer: ring.inner,
                    ..ring
                }
            };
            let edge_col = if !s.pie_highlight_follow_color && s.pie_highlight_color != 0 {
                color(s.pie_highlight_color)
            } else {
                if layout == L::Donut {
                    fill
                } else {
                    fill.gamma_multiply(0.45)
                }
            };
            sector(view, edge, start, end, edge_col);
        }
        if s.pie_border_width > 0.0 {
            let ink = s
                .pie_border_colors
                .get(index % s.pie_border_colors.len().max(1))
                .copied()
                .unwrap_or(0);
            let stroke = Stroke::new(s.pie_border_width * view.scale, style::color_or(ink, fill));
            if layout == L::Pie {
                view.painter
                    .add(Shape::line(arc(ring, ring.outer, start, end), stroke));
            } else {
                view.painter
                    .add(Shape::closed_line(slice_contour(ring, start, end), stroke));
            }
        }
        let middle = (start + end) * 0.5;
        if hovered {
            view.hit_datum(view.painter.clip_rect(), index, row, 0, value);
        }
        if let Some(options) = category {
            if focused && !perspective && !translated_slice && s.pie_highlight_width == 0.0 {
                outline = Some(Shape::closed_line(
                    slice_contour(ring, start, end),
                    Stroke::new(
                        (s.pie_border_width * 0.8).max(1.0) * view.scale,
                        if !s.pie_highlight_follow_color && s.pie_highlight_color != 0 {
                            color(s.pie_highlight_color)
                        } else {
                            view.theme_focus_stroke()
                        },
                    ),
                ));
            }
            if s.tooltip && tooltip_focused {
                let anchor = view.pointer.unwrap_or_else(|| {
                    let radius = if hollow {
                        ring.outer
                    } else {
                        ring.outer * 0.66
                    };
                    polar(ring.center, radius, middle, ring.aspect)
                });
                let decimals = options.tooltip_decimals.unwrap_or(s.precision);
                let value = style::number(value, decimals, s.label_pad_zeros && !flat_pie);
                let dot = if perspective {
                    let c = view.series_color(0);
                    let [r, g, b, a] = c.to_srgba_unmultiplied();
                    if a > 0 { Color32::from_rgb(r, g, b) } else { c }
                } else {
                    fill
                };
                tooltip = Some((
                    anchor,
                    row.label.as_str(),
                    (short(&row.label, 38), value, dot),
                ));
            }
        }
        if s.labels && (flat_pie || perspective || (end - start) * ring.outer > label_height * 1.5)
        {
            if perspective && outside {
                let label_ring = if perspective_pie {
                    Ring { center, ..ring }
                } else {
                    ring
                };
                projected_labels.push(ProjectedLabel::new(view, label_ring, middle, index));
            } else if flat_pie && outside {
                flat_labels.push(FlatPieLabel::new(
                    view,
                    Ring { center, ..ring },
                    middle,
                    index,
                ));
            } else {
                pie_label(view, ring, middle, (index, row, value), outside, total);
            }
            if !hollow && outside && (s.pie_label_inside_name || s.pie_label_inside_value) {
                pie_inside_label(view, ring, middle, row, value, total);
            }
        }
    }
    draw_projected_labels(view, &mut projected_labels, total);
    draw_flat_pie_labels(view, &mut flat_labels);
    if s.pie_decoration_show {
        draw_pie_decoration(view, center);
    }
    if hollow && s.pie_show_center_sum {
        let value = view.value(total);
        let label = if s.pie_center_sum_label.is_empty() {
            value
        } else {
            format!("{}\n{value}", s.pie_center_sum_label)
        };
        style::text(
            &view.painter,
            center,
            Align2::CENTER_CENTER,
            &label,
            (label_height * 1.45).min(inner),
            view.foreground,
            0.0,
        );
    } else if hollow
        && outside
        && (s.pie_label_inside_name || s.pie_label_inside_value)
        && let Some((row, value)) = center_slice
    {
        donut_center_item_label(view, center, inner, row, value, total);
    }
    if let Some(outline) = outline {
        view.painter.add(outline);
    }
    if let Some((options, (anchor, title, entry))) = category.zip(tooltip) {
        category::paint_tooltip(view, options, anchor, title, vec![entry]);
    }
}

fn pie_playback(
    options: &crate::model::CategoryStyle,
    count: usize,
    elapsed: f64,
    perspective: bool,
) -> Option<usize> {
    if count == 0 || !elapsed.is_finite() || !options.delay.is_finite() {
        return None;
    }
    let elapsed = elapsed - options.delay;
    if elapsed < 0.0 {
        return None;
    }
    let raw_scroll = if options.scroll_duration.is_finite() && options.scroll_duration > 0.0 {
        options.scroll_duration
    } else {
        0.5
    };
    let step = if perspective {
        // The reference's 3D charts use at least one second per slice.
        raw_scroll.max(1.0)
    } else {
        raw_scroll * 2.0
    };
    let duration = step * count as f64;
    if !duration.is_finite() || duration <= 0.0 {
        return None;
    }
    let loop_interval = if options.loop_interval.is_finite() && options.loop_interval >= 0.0 {
        options.loop_interval
    } else {
        0.0
    };
    let phase = if options.looping {
        elapsed.rem_euclid(duration + loop_interval)
    } else {
        elapsed
    };
    (phase < duration).then(|| (phase / step) as usize)
}

pub(super) fn slice_contour(ring: Ring, start: f32, end: f32) -> Vec<Pos2> {
    let mut contour = arc(ring, ring.outer, start, end);
    if ring.inner > 0.0 {
        contour.extend(arc(ring, ring.inner, end, start));
    } else if end - start < TAU - 0.001 {
        contour.push(ring.center);
    }
    contour
}

fn extruded_sector(
    view: &View<'_>,
    ring: Ring,
    start: f32,
    end: f32,
    depth: f32,
    fill: Color32,
    optimize: bool,
) {
    let offset = vec2(0.0, depth);
    let inner = (ring.inner > 0.0).then(|| arc_opt(ring, ring.inner, start, end, optimize));
    let outer = arc_opt(ring, ring.outer, start, end, optimize);
    let mut mesh = egui::Mesh::default();
    for (points, inner_wall) in
        std::iter::once((outer.as_slice(), false)).chain(inner.as_deref().map(|p| (p, true)))
    {
        for points in points.windows(2) {
            let visible = (points[0].lerp(points[1], 0.5).y >= ring.center.y) != inner_wall;
            if visible {
                quad(
                    &mut mesh,
                    [points[0], points[1], points[1] + offset, points[0] + offset],
                    [
                        fill.gamma_multiply(0.79),
                        fill.gamma_multiply(0.79),
                        fill.gamma_multiply(0.5),
                        fill.gamma_multiply(0.5),
                    ],
                );
            }
        }
    }
    if !mesh.is_empty() {
        view.painter.add(Shape::mesh(mesh));
    }
}

fn raised_sector_walls(
    view: &View<'_>,
    ring: Ring,
    start: f32,
    end: f32,
    depth: f32,
    fill: Color32,
    optimize: bool,
) {
    let offset = vec2(0.0, depth);
    let mut mesh = egui::Mesh::default();
    let top = fill.gamma_multiply(0.73);
    let bottom = fill.gamma_multiply(0.54);
    let mut wall = |a: Pos2, b: Pos2| {
        quad(
            &mut mesh,
            [a, b, b + offset, a + offset],
            [top, top, bottom, bottom],
        );
    };
    if end - start < TAU - 0.001 {
        for (angle, visible) in [(start, start.cos() < 0.0), (end, end.cos() > 0.0)] {
            if visible {
                wall(ring.point(ring.inner, angle), ring.point(ring.outer, angle));
            }
        }
    }
    for points in arc_opt(ring, ring.outer, start, end, optimize).windows(2) {
        if points[0].lerp(points[1], 0.5).y >= ring.center.y {
            wall(points[0], points[1]);
        }
    }
    if !mesh.is_empty() {
        view.painter.add(Shape::mesh(mesh));
    }
}

fn pie3d_percent_override(view: &View<'_>, value: f64, total: f64) -> Option<String> {
    let s = &view.chart.style;
    let is_3d = matches!(
        view.chart.layout,
        L::Pie3d | L::Donut3d | L::Rose3d | L::RoseDonut3d
    );
    if is_3d && s.pie3d_label_format == crate::AxisValueFormat::Percent {
        let pct = if total > 0.0 {
            (value / total) * 100.0
        } else {
            0.0
        };
        Some(format!(
            "{}%",
            style::number(pct, s.precision, s.label_pad_zeros)
        ))
    } else {
        None
    }
}

fn pie_label(
    view: &View<'_>,
    ring: Ring,
    angle: f32,
    (index, row, value): (usize, &Row, f64),
    outside: bool,
    total: f64,
) {
    let pct_override = pie3d_percent_override(view, value, total);
    if !outside {
        let radius = if ring.inner == 0.0 {
            ring.outer * 0.62
        } else {
            (ring.inner + ring.outer) * 0.5
        };
        let position = polar(ring.center, radius, angle, ring.aspect);
        if matches!(
            view.chart.layout,
            L::Pie3d | L::Donut3d | L::Rose3d | L::RoseDonut3d
        ) && view.chart.style.pie3d_label_name_size > 0.0
        {
            projected_label_text(
                view,
                position,
                Align2::CENTER_CENTER,
                row,
                index,
                value,
                pct_override.as_deref(),
            );
        } else {
            view.label_with_style_and_value(
                position,
                Align2::CENTER_CENTER,
                row,
                value,
                pct_override.as_deref(),
                false,
                0,
            );
        }
        return;
    }
    let s = &view.chart.style;
    let anchor = polar(ring.center, ring.outer, angle, ring.aspect);
    let first = s.label_spacing * view.scale;
    let second = 12.0 * view.scale;
    let elbow = polar(ring.center, ring.outer + first, angle, ring.aspect);
    let side = if angle.cos() >= 0.0 { 1.0 } else { -1.0 };
    let align = if side > 0.0 {
        Align2::LEFT_CENTER
    } else {
        Align2::RIGHT_CENTER
    };
    let label_font = style::label_font(
        &view.painter,
        (s.label_font_size * view.scale).max(1.0),
        s.label_font,
    );
    let name_width = if s.label_show_name {
        view.painter
            .layout_no_wrap(short(&row.label, 24), label_font.clone(), view.foreground)
            .size()
            .x
    } else {
        0.0
    };
    let value_width = if s.label_show_value {
        let val_text = pct_override.clone().unwrap_or_else(|| view.value(value));
        view.painter
            .layout_no_wrap(val_text, label_font, view.foreground)
            .size()
            .x
    } else {
        0.0
    };
    let text_width = if s.label_multiline {
        name_width.max(value_width)
    } else {
        name_width + value_width + 6.0 * view.scale
    };
    let max_x = if side > 0.0 {
        (view.rect.right() - text_width - 5.0 * view.scale).max(view.rect.center().x)
    } else {
        (view.rect.left() + text_width + 5.0 * view.scale).min(view.rect.center().x)
    };
    let tip = pos2(
        if side > 0.0 {
            (elbow.x + second).min(max_x)
        } else {
            (elbow.x - second).max(max_x)
        },
        elbow.y,
    );
    let ink = s
        .pie_3d_label_line_colors
        .get(index % s.pie_3d_label_line_colors.len().max(1))
        .copied()
        .filter(|c| *c != 0)
        .unwrap_or(s.pie3d_label_line_color);
    let color = style::color_or(ink, view.row_color(row, index).gamma_multiply(0.72));
    style::path(
        &view.painter,
        vec![anchor, elbow, tip],
        Stroke::new(view.scale, color),
        LineStyle::Solid,
        0.0,
    );
    let max_len = s.pie3d_label_name_max_len;
    if max_len > 0 && row.label.chars().count() > max_len {
        let mut clipped_row = row.clone();
        clipped_row.label = short(&row.label, max_len);
        view.label_with_style_and_value(
            tip + vec2(side * 3.0 * view.scale, 0.0),
            align,
            &clipped_row,
            value,
            pct_override.as_deref(),
            false,
            0,
        );
    } else {
        view.label_with_style_and_value(
            tip + vec2(side * 3.0 * view.scale, 0.0),
            align,
            row,
            value,
            pct_override.as_deref(),
            false,
            0,
        );
    }
}

fn pie_inside_formatted(view: &View<'_>, value: f64, total: f64) -> String {
    let s = &view.chart.style;
    let ext = s.ext();
    let custom = ext.pie_label_inside_percent
        || ext.pie_label_inside_decimals.is_some()
        || ext.pie_label_inside_pad_zeros;
    if !custom {
        return view.value(value);
    }
    let dec = ext.pie_label_inside_decimals.unwrap_or(s.precision);
    let pad = ext.pie_label_inside_pad_zeros;
    if ext.pie_label_inside_percent {
        let pct = if total > 0.0 {
            value / total * 100.0
        } else {
            0.0
        };
        let mut out = style::number(pct, dec, pad);
        out.push('%');
        out
    } else {
        let mut out = style::number(value, dec, pad);
        out.push_str(&s.unit);
        out
    }
}

fn pie_inside_label(view: &View<'_>, ring: Ring, angle: f32, row: &Row, value: f64, total: f64) {
    let s = &view.chart.style;
    let radius = if ring.inner == 0.0 {
        ring.outer * 0.62
    } else {
        (ring.inner + ring.outer) * 0.5
    };
    let ink = style::color_or(s.pie_label_inside_color, view.theme_ink());
    let base_size = (s.pie_label_inside_size * view.scale).max(6.0);
    let font = style::label_font(&view.painter, base_size, s.label_font);
    let unit = s.unit.trim();
    let ext = s.ext();
    if ext.pie_label_inside_unit_size > 0.0
        && !unit.is_empty()
        && s.pie_label_inside_value
        && !ext.pie_label_inside_percent
        && ext.pie_label_inside_decimals.is_some()
    {
        let mut prefix = String::with_capacity(36);
        if s.pie_label_inside_name {
            super::push_short(&mut prefix, &row.label, 18);
            prefix.push_str("  ");
        }
        style::push_number(
            &mut prefix,
            value,
            ext.pie_label_inside_decimals.unwrap_or(s.precision),
            ext.pie_label_inside_pad_zeros,
        );
        let mut job = egui::text::LayoutJob::default();
        job.append(&prefix, 0.0, egui::TextFormat::simple(font, ink));
        let ufont = style::label_font(
            &view.painter,
            (ext.pie_label_inside_unit_size * view.scale).max(6.0),
            s.label_font,
        );
        job.append(unit, 0.0, egui::TextFormat::simple(ufont, ink));
        let galley = view.painter.layout_job(job);
        let at = polar(ring.center, radius, angle, ring.aspect);
        view.painter.galley(
            Align2::CENTER_CENTER.anchor_size(at, galley.size()).min,
            galley,
            ink,
        );
        return;
    }
    if !s.pie_label_inside_name && !s.pie_label_inside_value {
        return;
    }
    let pos = polar(ring.center, radius, angle, ring.aspect);
    if s.pie_label_inside_name && !s.pie_label_inside_value {
        let only_name = super::short_cow(&row.label, 18);
        style::text(
            &view.painter,
            pos,
            Align2::CENTER_CENTER,
            &only_name,
            base_size,
            ink,
            0.0,
        );
        return;
    }
    let val_str = pie_inside_formatted(view, value, total);
    if s.pie_label_inside_name {
        let mut text = String::with_capacity(24 + val_str.len());
        super::push_short(&mut text, &row.label, 18);
        text.push_str("  ");
        text.push_str(&val_str);
        style::text(
            &view.painter,
            pos,
            Align2::CENTER_CENTER,
            &text,
            base_size,
            ink,
            0.0,
        );
    } else {
        style::text(
            &view.painter,
            pos,
            Align2::CENTER_CENTER,
            &val_str,
            base_size,
            ink,
            0.0,
        );
    }
}

fn donut_center_item_label(
    view: &View<'_>,
    center: Pos2,
    inner_radius: f32,
    row: &Row,
    value: f64,
    total: f64,
) {
    let s = &view.chart.style;
    let ext = s.ext();
    let max_fit = (inner_radius * 0.72).max(6.0);
    let font_size = (s.pie_label_inside_size * view.scale).min(max_fit).max(6.0);
    let ink = style::color_or(s.pie_label_inside_color, view.theme_ink());
    let name = s.pie_label_inside_name.then(|| short(&row.label, 18));
    let custom = ext.pie_label_inside_percent
        || ext.pie_label_inside_decimals.is_some()
        || ext.pie_label_inside_pad_zeros;
    let val = s.pie_label_inside_value.then(|| {
        if custom {
            pie_inside_formatted(view, value, total)
        } else if value.is_finite() && value.fract().abs() < 1e-6 {
            let integer = if value.abs() < 1e-6 { 0.0 } else { value };
            let mut formatted = format!("{integer:.0}");
            formatted.push_str(&s.unit);
            formatted
        } else {
            view.value(value)
        }
    });
    match (name, val) {
        (Some(n), Some(v)) => {
            let gap = font_size * 1.2;
            style::text(
                &view.painter,
                center - vec2(0.0, gap),
                Align2::CENTER_CENTER,
                &n,
                font_size,
                ink,
                0.0,
            );
            style::text(
                &view.painter,
                center + vec2(0.0, gap),
                Align2::CENTER_CENTER,
                &v,
                font_size,
                ink,
                0.0,
            );
        }
        (Some(single), None) | (None, Some(single)) => {
            style::text(
                &view.painter,
                center,
                Align2::CENTER_CENTER,
                &single,
                font_size,
                ink,
                0.0,
            );
        }
        (None, None) => {}
    }
}

#[cfg(test)]
#[test]
fn donut_center_displays_the_selected_item_until_it_is_deselected() {
    use crate::paint::{ChartInteraction, ChartPointer, ChartTime, draw_interactive};
    use crate::{Chart, ChartLayout, LabelPosition, Row, Series, Style};

    let style = Style {
        labels: true,
        animate: false,
        label_position: LabelPosition::Outside,
        legend: false,
        tooltip: false,
        inner_radius: 0.65,
        pie_show_center_sum: false,
        pie_label_inside_name: true,
        pie_label_inside_value: true,
        pie_label_inside_size: 20.0,
        pie_label_inside_color: 0x12ab_cdff,
        precision: 2,
        label_pad_zeros: true,
        ..Style::default()
    };

    let s0 = Series {
        color: 0x38a2_f4ff,
        ..Series::default()
    };
    let chart = Chart {
        layout: ChartLayout::Donut,
        rows: vec![
            Row {
                label: "零值".into(),
                values: vec![Some(0.0)],
                ..Row::default()
            },
            Row {
                label: "锌".into(),
                values: vec![Some(25.0)],
                ..Row::default()
            },
            Row {
                label: "铜".into(),
                values: vec![Some(130.0)],
                ..Row::default()
            },
        ],
        series: vec![s0],
        palette: vec![0x38a2_f4ff, 0x22c5_5eff, 0xf59e_0bff],
        style,
        ticks: Vec::new(),
    };

    let ctx = egui::Context::default();
    let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 300.0));
    let expected_ink = Color32::from_rgb(0x12, 0xab, 0xcd);
    let render = |interaction: &mut ChartInteraction, ptr: Option<Pos2>, pressed, time| {
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        draw_interactive(
            &painter,
            &chart,
            rect,
            ChartPointer {
                position: ptr,
                pressed,
                ..Default::default()
            },
            interaction,
            ChartTime {
                elapsed: time,
                unix_seconds: time,
            },
            None,
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        frame.shapes
    };

    let center_texts = |shapes: &[egui::epaint::ClippedShape]| {
        shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) if t.galley.job.sections[0].format.color == expected_ink => {
                    Some((t.galley.job.text.clone(), t.visual_bounding_rect().center()))
                }
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    let mut interaction = ChartInteraction::default();
    assert!(center_texts(&render(&mut interaction, None, false, 0.0)).is_empty());
    let pointer = Some(pos2(105.0, 150.0));
    assert!(center_texts(&render(&mut interaction, pointer, false, 1.0)).is_empty());
    let selected = render(&mut interaction, pointer, true, 1.1);
    let center_texts_selected = center_texts(&selected);
    assert_eq!(center_texts_selected.len(), 2);
    assert_eq!(center_texts_selected[0].0, "铜");
    assert_eq!(center_texts_selected[1].0, "130");
    for (_, pt) in &center_texts_selected {
        assert!(
            (pt.x - rect.center().x).abs() < 4.0 && (pt.y - rect.center().y).abs() < 30.0,
            "center label {pt:?} not centered in donut hole near {:?}",
            rect.center()
        );
    }

    let left = render(&mut interaction, None, false, 2.0);
    assert_eq!(center_texts(&left), center_texts_selected);
    let deselected = render(&mut interaction, pointer, true, 2.1);
    assert!(center_texts(&deselected).is_empty());
}

#[cfg(test)]
#[test]
fn flat_pie_hover_tooltips_are_independent_of_the_clicked_slice() {
    use crate::model::CategoryStyle;
    use crate::paint::{ChartInteraction, ChartPointer, ChartTime, draw_interactive};
    use crate::{Chart, ChartLayout, Row, Series, Style};

    for layout in [ChartLayout::Pie, ChartLayout::Rose, ChartLayout::RoseDonut] {
        let mut style = Style {
            animate: false,
            labels: false,
            legend: false,
            tooltip: true,
            inner_radius: if layout == ChartLayout::RoseDonut {
                0.4
            } else {
                0.0
            },
            ..Style::default()
        };
        style.category_options = Some(CategoryStyle::radar_tooltip(&style));
        let chart = Chart {
            layout,
            rows: vec![
                Row {
                    label: "A".into(),
                    values: vec![Some(50.0)],
                    ..Row::default()
                },
                Row {
                    label: "B".into(),
                    values: vec![Some(50.0)],
                    ..Row::default()
                },
            ],
            series: vec![Series::default()],
            palette: vec![0x1087_e4ff, 0xb4cb_ebff],
            style,
            ticks: Vec::new(),
        };
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 300.0));
        let render = |interaction: &mut ChartInteraction, point, pressed, time| {
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            draw_interactive(
                &ctx.layer_painter(egui::LayerId::background()),
                &chart,
                rect,
                ChartPointer {
                    position: point,
                    pressed,
                    ..Default::default()
                },
                interaction,
                ChartTime {
                    elapsed: time,
                    unix_seconds: time,
                },
                None,
            );
            let mut frame = ctx.end_pass();
            frame.textures_delta.clear();
            frame.shapes
        };
        let mut interaction = ChartInteraction::default();
        let a = Some(pos2(260.0, 120.0));
        let b = Some(pos2(140.0, 180.0));
        let hover = render(&mut interaction, a, false, 1.0);
        assert_eq!(
            interaction.last_hit().map(|hit| hit.category.as_str()),
            Some("A")
        );
        assert_eq!(interaction.pie3d.selected_row, None);
        assert_eq!(interaction.pie3d.uplift, [0.0, 0.0]);
        assert!(hover.iter().any(
            |shape| matches!(&shape.shape, Shape::Text(text) if text.galley.job.text.contains('A'))
        ));

        render(&mut interaction, a, true, 1.1);
        assert_eq!(interaction.pie3d.selected_row, Some(0));
        render(&mut interaction, None, false, 1.5);
        assert_eq!(interaction.pie3d.selected_row, Some(0));
        assert!(interaction.pie3d.uplift[0] > 0.99);
        let other_hover = render(&mut interaction, b, false, 2.0);
        assert_eq!(
            interaction.last_hit().map(|hit| hit.category.as_str()),
            Some("B")
        );
        assert_eq!(interaction.pie3d.selected_row, Some(0));
        assert_eq!(interaction.pie3d.uplift[1], 0.0);
        assert!(other_hover.iter().any(
            |shape| matches!(&shape.shape, Shape::Text(text) if text.galley.job.text.contains('B'))
        ));

        render(&mut interaction, a, true, 2.1);
        assert_eq!(interaction.pie3d.selected_row, None);
        render(&mut interaction, None, false, 2.5);
        assert_eq!(interaction.pie3d.uplift, [0.0, 0.0]);
    }
}

#[cfg(test)]
#[test]
fn flat_pie_carousel_keeps_its_active_slice_while_the_pointer_is_inside() {
    use crate::model::CategoryStyle;
    use crate::paint::{ChartInteraction, ChartPointer, ChartTime, draw_interactive};
    use crate::{Chart, ChartLayout, Row, Style};

    let mut style = Style {
        animate: true,
        labels: false,
        legend: false,
        tooltip: true,
        ..Style::default()
    };
    let mut options = CategoryStyle::radar_tooltip(&style);
    options.delay = 0.0;
    options.looping = true;
    style.category_options = Some(options);
    let chart = Chart {
        layout: ChartLayout::Pie,
        rows: vec![
            Row {
                label: "A".into(),
                values: vec![Some(50.0)],
                ..Row::default()
            },
            Row {
                label: "B".into(),
                values: vec![Some(50.0)],
                ..Row::default()
            },
        ],
        series: Vec::new(),
        palette: vec![0x1087_e4ff, 0xb4cb_ebff],
        style,
        ticks: Vec::new(),
    };
    let ctx = egui::Context::default();
    let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 300.0));
    let render = |interaction: &mut ChartInteraction, point, pressed, time| {
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        draw_interactive(
            &ctx.layer_painter(egui::LayerId::background()),
            &chart,
            rect,
            ChartPointer {
                position: point,
                pressed,
                ..Default::default()
            },
            interaction,
            ChartTime {
                elapsed: time,
                unix_seconds: time,
            },
            None,
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
    };
    let mut interaction = ChartInteraction::default();
    render(&mut interaction, None, false, 0.1);
    assert_eq!(interaction.pie3d.active_row, Some(0));
    render(&mut interaction, Some(pos2(140.0, 180.0)), false, 1.1);
    assert_eq!(
        interaction.last_hit().map(|hit| hit.category.as_str()),
        Some("B")
    );
    assert_eq!(interaction.pie3d.active_row, Some(0));
    render(&mut interaction, None, false, 1.2);
    assert_eq!(interaction.pie3d.active_row, Some(1));
    render(&mut interaction, Some(pos2(260.0, 120.0)), true, 1.3);
    assert_eq!(interaction.pie3d.active_row, Some(0));
    render(&mut interaction, None, false, 1.4);
    assert_eq!(interaction.pie3d.selected_row, None);
    assert_eq!(interaction.pie3d.active_row, Some(1));
}

fn draw_pie_decoration(view: &View<'_>, center: Pos2) {
    let s = &view.chart.style;
    let dir = match s.pie_decoration_direction {
        RotationDirection::Ccw => -1.0_f32,
        _ => 1.0_f32,
    };
    let angle = if view.unix_seconds.is_finite()
        && s.pie_decoration_speed.is_finite()
        && s.pie_decoration_speed > 0.0
    {
        let speed = f64::from(s.pie_decoration_speed);
        let period = 360.0 / speed;
        let deg = view.unix_seconds.rem_euclid(period) * speed;
        (deg as f32).to_radians() * dir
    } else {
        0.0
    };
    let alpha = (s.pie_decoration_opacity * 0.01).clamp(0.0, 1.0);
    let inner_r = s.pie_decoration_inner_radius * view.scale;
    let outer_r = s.pie_decoration_outer_radius * view.scale;
    if outer_r > inner_r && outer_r > 1.0 {
        let dec_ring = Ring {
            center,
            inner: inner_r,
            outer: outer_r,
            aspect: 1.0,
            perspective: 0.0,
        };
        let col = view.theme_ink().gamma_multiply(0.18 * alpha);
        for seg in 0..4 {
            let a0 = angle + seg as f32 * FRAC_PI_2 + 0.14;
            let a1 = angle + (seg + 1) as f32 * FRAC_PI_2 - 0.14;
            sector(view, dec_ring, a0, a1, col);
        }
    }
    if s.pie_decoration_type == PieDecorationType::Image
        && let Some(&(tex_id, _)) = view
            .textures
            .and_then(|t| t.get(&s.pie_decoration_image_key))
    {
        draw_rotated_image(
            &view.painter,
            tex_id,
            center,
            vec2(
                s.pie_decoration_width * view.scale,
                s.pie_decoration_height * view.scale,
            ),
            angle,
            Color32::from_white_alpha((255.0 * alpha) as u8),
        );
    } else if !s.pie_decoration_text.is_empty() {
        style::text(
            &view.painter,
            center,
            Align2::CENTER_CENTER,
            &s.pie_decoration_text,
            (s.pie_label_inside_size * view.scale).max(8.0),
            view.theme_ink().gamma_multiply(alpha),
            0.0,
        );
    }
}

fn draw_rotated_image(
    painter: &egui::Painter,
    tex_id: egui::TextureId,
    center: Pos2,
    size: Vec2,
    angle: f32,
    tint: Color32,
) {
    let half = size * 0.5;
    let (sin, cos) = angle.sin_cos();
    let rot = |dx: f32, dy: f32| {
        pos2(
            center.x + dx * cos - dy * sin,
            center.y + dx * sin + dy * cos,
        )
    };
    let mut mesh = egui::Mesh::with_texture(tex_id);
    let corners = [
        (rot(-half.x, -half.y), pos2(0.0, 0.0)),
        (rot(half.x, -half.y), pos2(1.0, 0.0)),
        (rot(half.x, half.y), pos2(1.0, 1.0)),
        (rot(-half.x, half.y), pos2(0.0, 1.0)),
    ];
    for (p, uv) in corners {
        mesh.vertices.push(egui::epaint::Vertex {
            pos: p,
            uv,
            color: tint,
        });
    }
    mesh.add_triangle(0, 1, 2);
    mesh.add_triangle(0, 2, 3);
    painter.add(Shape::mesh(mesh));
}

struct FlatPieLabel {
    index: usize,
    edge: Pos2,
    elbow: Pos2,
    right: bool,
}

impl FlatPieLabel {
    fn new(view: &View<'_>, ring: Ring, angle: f32, index: usize) -> Self {
        Self {
            index,
            edge: ring.point(ring.outer, angle),
            elbow: ring.point(
                ring.outer + view.chart.style.label_spacing * view.scale,
                angle,
            ),
            right: angle.cos() >= 0.0,
        }
    }
}

fn draw_flat_pie_labels(view: &View<'_>, labels: &mut [FlatPieLabel]) {
    let s = &view.chart.style;
    let rows = if s.label_multiline && s.label_show_name && s.label_show_value {
        2.0
    } else {
        1.0
    };
    let text_height = s.label_font_size * rows * view.scale;
    labels.sort_by(|a, b| a.right.cmp(&b.right).then(a.elbow.y.total_cmp(&b.elbow.y)));
    let left = labels.partition_point(|label| !label.right);
    let (left, right) = labels.split_at_mut(left);
    for group in [left, right] {
        let spacing =
            (text_height + 3.0 * view.scale).min(view.rect.height() / group.len().max(1) as f32);
        let mut next = view.rect.top() + text_height * 0.5;
        for label in group.iter_mut() {
            label.elbow.y = label.elbow.y.max(next);
            next = label.elbow.y + spacing;
        }
        next = view.rect.bottom() - text_height * 0.5;
        for label in group.iter_mut().rev() {
            label.elbow.y = label.elbow.y.min(next);
            next = label.elbow.y - spacing;
        }
        for label in group {
            let row = &view.chart.rows[label.index];
            let name = if s.label_show_name {
                short(&row.label, 24)
            } else {
                String::new()
            };
            let value = if s.label_show_value {
                view.value(row.positive_total())
            } else {
                String::new()
            };
            let font = style::label_font(
                &view.painter,
                (s.label_font_size * view.scale).max(1.0),
                s.label_font,
            );
            let name_color = if s.pie_label_name_follow_color {
                view.row_color(row, label.index)
            } else {
                style::color_or(s.label_color, view.foreground)
            };
            let value_color = style::color_or(s.pie_label_value_color, name_color);
            let value_size = if s.ext().pie_label_value_size_outside > 0.0 {
                s.ext().pie_label_value_size_outside
            } else {
                s.label_font_size
            };
            let val_font = style::label_font(
                &view.painter,
                (value_size * view.scale).max(1.0),
                s.label_font,
            );
            let mut text = egui::text::LayoutJob::default();
            let name_format = egui::TextFormat::simple(font.clone(), name_color);
            if !name.is_empty() {
                text.append(&name, 0.0, name_format.clone());
            }
            if !name.is_empty() && !value.is_empty() {
                text.append(
                    if s.label_multiline { "\n" } else { "  " },
                    0.0,
                    name_format,
                );
            }
            if !value.is_empty() {
                text.append(&value, 0.0, egui::TextFormat::simple(val_font, value_color));
            }
            let text = view.painter.layout_job(text);
            let text_width = text.size().x;
            let margin = if !label.right && matches!(view.chart.layout, L::Rose | L::RoseDonut) {
                18.0
            } else {
                10.0
            } * view.scale;
            let (text_x, tip_x, align) = if label.right {
                let x = view.rect.right() - margin;
                (x, x - text_width - 3.0 * view.scale, Align2::RIGHT_CENTER)
            } else {
                let x = view.rect.left() + margin;
                (x, x + text_width + 3.0 * view.scale, Align2::LEFT_CENTER)
            };
            let tint = view.row_color(row, label.index).gamma_multiply(0.72);
            view.painter.add(Shape::line(
                vec![label.edge, label.elbow, pos2(tip_x, label.elbow.y)],
                Stroke::new(view.scale, tint),
            ));
            let position =
                pos2(text_x, label.elbow.y) + vec2(s.label_offset_x, s.label_offset_y) * view.scale;
            view.painter.galley(
                align.anchor_size(position, text.size()).min,
                text,
                Color32::PLACEHOLDER,
            );
        }
    }
}

struct ProjectedLabel {
    index: usize,
    edge: Pos2,
    raw_elbow: Pos2,
    elbow: Pos2,
    tip_x: f32,
    right: bool,
}

impl ProjectedLabel {
    fn new(view: &View<'_>, ring: Ring, angle: f32, index: usize) -> Self {
        let options = &view.chart.style;
        let right = angle.cos() >= 0.0;
        let side = if right { 1.0 } else { -1.0 };
        let projected_edge = ring.point(ring.outer, angle);
        let pie_or_donut = matches!(view.chart.layout, L::Pie3d | L::Donut3d);
        let edge = if view.chart.layout == L::Donut3d {
            // Ring labels use a percentage of the layer's short side, not
            // the ring's outer radius. Their projection is orthographic.
            let bounds = style::inset(
                view.rect,
                options
                    .padding
                    .map(|edge| edge.unwrap_or_default() * view.scale),
            );
            let inset_x = (14.0 * view.scale).min(view.rect.width() / 6.0);
            let inset_y = (12.0 * view.scale).min(view.rect.height() / 6.0);
            let size = (bounds.width() + inset_x * 2.0).min(bounds.height() + inset_y * 2.0);
            let radius = size * options.pie_3d_center_dist / 200.0;
            let center = ring.center + vec2(0.0, 5.0 * view.scale);
            center
                + vec2(
                    radius * angle.cos(),
                    radius * angle.sin() * options.pie_3d_tilt.to_radians().sin(),
                )
        } else if view.chart.layout == L::Pie3d {
            // The reference uses the unprojected horizontal position for
            // labels while retaining the depth projection vertically.
            pos2(ring.center.x + ring.outer * angle.cos(), projected_edge.y)
        } else {
            projected_edge
        };
        let mut elbow = if pie_or_donut {
            edge + vec2(side * 0.5, angle.sin().signum() * 0.866_025_4)
                * options.pie_3d_label_line_1
                * view.scale
        } else {
            ring.point(ring.outer + options.pie_3d_label_line_1 * view.scale, angle)
        };
        elbow.y += options.label_offset_y * view.scale;
        let default_distance = if view.chart.layout == L::Pie3d {
            73.0
        } else {
            50.0
        };
        let tip_x = if pie_or_donut {
            elbow.x + side * (options.pie_3d_label_line_2 + options.label_spacing) * view.scale
        } else {
            edge.x
                + side
                    * (options.pie_3d_center_dist - default_distance + options.pie_3d_label_line_2)
                    * view.scale
        };
        Self {
            index,
            edge,
            raw_elbow: elbow,
            elbow,
            tip_x,
            right,
        }
    }
}

fn projected_label_text(
    view: &View<'_>,
    at: Pos2,
    align: Align2,
    row: &Row,
    index: usize,
    value: f64,
    formatted_value: Option<&str>,
) {
    let s = &view.chart.style;
    if s.pie3d_label_name_size <= 0.0 {
        view.label_with_style_and_value(at, align, row, value, formatted_value, false, 0);
        return;
    }
    if !s.labels || (s.hide_zero_labels && value == 0.0) {
        return;
    }

    let name_color = if s.pie3d_label_name_color & 0xff == 0 {
        pie3d_follow_color(view.row_color(row, index))
    } else {
        color(s.pie3d_label_name_color)
    };
    let value_color = style::color_or(s.label_color, view.foreground);
    let name_font = style::label_font(
        &view.painter,
        (s.pie3d_label_name_size * view.scale).max(1.0),
        s.pie3d_label_name_font,
    );
    let value_font = style::label_font(
        &view.painter,
        (s.label_font_size * view.scale).max(1.0),
        s.label_font,
    );
    let mut job = egui::text::LayoutJob {
        halign: if align == Align2::RIGHT_CENTER {
            egui::Align::RIGHT
        } else if align == Align2::CENTER_CENTER {
            egui::Align::Center
        } else {
            egui::Align::LEFT
        },
        ..Default::default()
    };
    if s.label_show_name {
        let max_len = if s.pie3d_label_name_max_len == 0 {
            24
        } else {
            s.pie3d_label_name_max_len.min(24)
        };
        job.append(
            &short(&row.label, max_len),
            0.0,
            egui::TextFormat {
                font_id: name_font.clone(),
                color: name_color,
                ..Default::default()
            },
        );
    }
    if s.label_show_value {
        if s.label_show_name {
            job.append(
                if s.label_multiline { "\n" } else { "  " },
                0.0,
                egui::TextFormat {
                    font_id: name_font,
                    color: name_color,
                    ..Default::default()
                },
            );
        }
        let value_text = formatted_value.map_or_else(
            || style::number(value, s.precision, s.label_pad_zeros),
            str::to_owned,
        );
        job.append(
            &value_text,
            0.0,
            egui::TextFormat {
                font_id: value_font.clone(),
                color: value_color,
                ..Default::default()
            },
        );
        if formatted_value.is_none() && !s.unit.is_empty() {
            job.append(
                &s.unit,
                0.0,
                egui::TextFormat {
                    font_id: value_font,
                    color: style::color_or(s.label_unit_color, value_color),
                    ..Default::default()
                },
            );
        }
    }
    if job.text.is_empty() {
        return;
    }
    let mut position = at + vec2(s.label_offset_x, s.label_offset_y) * view.scale;
    if align != Align2::CENTER_CENTER
        && s.label_show_name
        && s.label_show_value
        && s.label_multiline
    {
        // In the reference, the leader meets the name line; the value sits below it.
        position.y += s.label_font_size * view.scale * 0.5;
    }
    let galley = view.painter.layout_job(job);
    let origin = align.anchor_size(position, galley.size()).min - galley.rect.min.to_vec2();
    view.painter.galley(origin, galley, value_color);
}

fn draw_projected_labels(view: &View<'_>, labels: &mut [ProjectedLabel], total: f64) {
    if labels.is_empty() {
        return;
    }
    let s = &view.chart.style;
    let line_height = if s.label_show_name && s.label_show_value && s.label_multiline {
        2.3
    } else {
        1.0
    };
    let spacing = (s.label_font_size * line_height + 4.0) * view.scale;
    labels.sort_by(|a, b| a.right.cmp(&b.right).then(a.elbow.y.total_cmp(&b.elbow.y)));
    let left = labels.partition_point(|entry| !entry.right);
    let (left, right) = labels.split_at_mut(left);
    for group in [left, right] {
        if group.is_empty() {
            continue;
        }
        let perspective_pie = matches!(view.chart.layout, L::Pie3d | L::Donut3d | L::Rose3d);
        if !perspective_pie || s.pie3d_label_auto_align {
            let extra_v = if s.pie3d_label_auto_align {
                s.pie3d_label_auto_vertical_distance * view.scale
            } else {
                0.0
            };
            let min_step = (spacing * 0.25).max(1.0);
            let step = (spacing + extra_v)
                .min(view.rect.height() * 0.92 / group.len().max(1) as f32)
                .max(min_step);
            let mut next_y = view.rect.top() + step * 0.45;
            for label in group.iter_mut() {
                label.elbow.y = label.elbow.y.max(next_y);
                next_y = label.elbow.y + step;
            }
            next_y = view.rect.bottom() - step * 0.45;
            for label in group.iter_mut().rev() {
                label.elbow.y = label.elbow.y.min(next_y);
                next_y = label.elbow.y - step;
            }
        }
        let text_margin =
            (s.label_font_size * if perspective_pie { 2.0 } else { 3.0 } + 5.0) * view.scale;
        let is_right_group = group[0].right;
        let center_x = view.rect.center().x;
        let aligned_tip_x = if s.pie3d_label_auto_align {
            let h_dist = s.pie3d_label_auto_horizontal_distance * view.scale;
            if is_right_group {
                let raw_max = group
                    .iter()
                    .map(|l| l.tip_x)
                    .fold(f32::NEG_INFINITY, f32::max);
                let max_x = (view.rect.right() - text_margin).max(center_x);
                (raw_max + h_dist).clamp(center_x, max_x)
            } else {
                let raw_min = group.iter().map(|l| l.tip_x).fold(f32::INFINITY, f32::min);
                let min_x = (view.rect.left() + text_margin).min(center_x);
                (raw_min - h_dist).clamp(min_x, center_x)
            }
        } else {
            0.0
        };
        for label in group {
            let row = &view.chart.rows[label.index];
            let radial_tip_x = if matches!(view.chart.layout, L::Pie3d | L::Donut3d) {
                label.tip_x
            } else if label.right {
                label.tip_x.min(view.rect.right() - text_margin)
            } else {
                label.tip_x.max(view.rect.left() + text_margin)
            };
            let text_tip_x = if s.pie3d_label_auto_align {
                aligned_tip_x
            } else {
                radial_tip_x
            };
            let text_tip = pos2(text_tip_x, label.elbow.y);
            let ink = s
                .pie_3d_label_line_colors
                .get(label.index)
                .copied()
                .filter(|c| *c != 0)
                .unwrap_or(s.pie3d_label_line_color);
            let stroke = Stroke::new(
                s.pie_3d_label_line_width * view.scale,
                style::color_or(ink, pie3d_follow_color(view.row_color(row, label.index))),
            );
            if !s.pie3d_label_auto_align || s.pie3d_label_auto_line {
                view.painter.line_segment([label.edge, label.elbow], stroke);
                view.painter.line_segment([label.elbow, text_tip], stroke);
            } else {
                let radial_tip = pos2(radial_tip_x, label.raw_elbow.y);
                view.painter
                    .line_segment([label.edge, label.raw_elbow], stroke);
                view.painter
                    .line_segment([label.raw_elbow, radial_tip], stroke);
            }
            let align = if label.right {
                Align2::LEFT_CENTER
            } else {
                Align2::RIGHT_CENTER
            };
            let val = row.positive_total();
            let pct_override = pie3d_percent_override(view, val, total);
            if s.pie3d_label_name_size > 0.0 {
                projected_label_text(
                    view,
                    text_tip - vec2(0.0, s.label_offset_y * view.scale),
                    align,
                    row,
                    label.index,
                    val,
                    pct_override.as_deref(),
                );
                continue;
            }
            let max_len = s.pie3d_label_name_max_len;
            if max_len > 0 && row.label.chars().count() > max_len {
                let mut clipped_row = row.clone();
                clipped_row.label = short(&row.label, max_len);
                view.label_with_style_and_value(
                    text_tip - vec2(0.0, s.label_offset_y * view.scale),
                    align,
                    &clipped_row,
                    val,
                    pct_override.as_deref(),
                    false,
                    0,
                );
            } else {
                view.label_with_style_and_value(
                    text_tip - vec2(0.0, s.label_offset_y * view.scale),
                    align,
                    row,
                    val,
                    pct_override.as_deref(),
                    false,
                    0,
                );
            }
        }
    }
}

/// Paints a polar pizza/coxcomb chart using concentric grid rings and radial spokes.
pub fn pizza(view: &mut View<'_>, seed: u64) {
    let s = &view.chart.style;
    let rows = &view.chart.rows[..view.row_count()];
    let bounds = style::inset(
        view.rect,
        s.padding.map(|edge| edge.unwrap_or(0.0) * view.scale),
    );
    let center = bounds.center();
    let radius = bounds.size().min_elem() * 0.38;
    let step = TAU / rows.len().max(3) as f32;
    let axis = Stroke::new(
        s.pizza_axis_width * view.scale,
        style::color_or(s.pizza_axis_color, view.theme_ink()),
    );
    if s.pizza_slice_mode || s.radar_levels == 1 {
        if axis.width > 0.0 {
            view.painter.circle_stroke(center, radius, axis);
            for level in 1..5 {
                let y = center.y - radius * level as f32 / 5.0;
                view.painter.line_segment(
                    [
                        pos2(center.x - 2.0 * view.scale, y),
                        pos2(center.x + 2.0 * view.scale, y),
                    ],
                    axis,
                );
            }
        }
    } else {
        for level in 1..=s.radar_levels {
            view.painter.circle_stroke(
                center,
                radius * level as f32 / s.radar_levels as f32,
                Stroke::new(view.scale, color(0x6cbcff30)),
            );
        }
    }
    let max = rows
        .iter()
        .filter_map(|row| row.value(0))
        .fold(1.0_f64, f64::max);
    let seed = rows
        .iter()
        .flat_map(|row| row.label.bytes())
        .fold(seed, |hash, byte| {
            (hash ^ u64::from(byte)).wrapping_mul(0x100000001b3)
        });
    for (index, row) in rows.iter().enumerate() {
        let angle = step * index as f32 - FRAC_PI_2;
        view.painter
            .line_segment([center, polar(center, radius, angle, 1.0)], axis);
        let source_value = row.value(0);
        let value = source_value.unwrap_or_default();
        let unit = (value / max) as f32;
        let (label_angle, dot_angle, dot_radius, value) =
            if s.pizza_slice_mode && source_value.is_none() {
                let fraction = pizza_random(seed, index, 1);
                (
                    angle + step * 0.5,
                    angle + step * (0.05 + 0.90 * pizza_random(seed, index, 0)),
                    radius * fraction,
                    f64::from(fraction),
                )
            } else if s.pizza_slice_mode {
                let middle = angle + step * 0.5;
                (
                    middle,
                    middle + (index as f32 * 1.7 + 0.5).sin() * step * 0.14,
                    radius * (0.28 + 0.56 * unit.clamp(0.0, 1.0)),
                    value,
                )
            } else {
                (angle, angle, radius * unit, value)
            };
        if s.pizza_axis_label {
            let size = s.pizza_label_size * view.scale;
            let at = polar(
                center,
                radius + s.pizza_label_offset * view.scale + size * 0.5,
                label_angle,
                1.0,
            );
            let align = match label_angle.cos() {
                x if x > 0.25 => Align2::LEFT_CENTER,
                x if x < -0.25 => Align2::RIGHT_CENTER,
                _ => Align2::CENTER_CENTER,
            };
            let decorations = u8::from(s.pizza_label_bold) | (u8::from(s.pizza_label_italic) << 1);
            style::text_decorated(
                &view.painter,
                at,
                align,
                &row.label,
                style::DecoratedTextStyle {
                    font: style::label_font(&view.painter, size, s.pizza_label_font),
                    ink: style::color_or(s.pizza_label_color, view.theme_ink()),
                    angle: 0.0,
                    decorations,
                    scale: view.scale,
                },
            );
        }
        let at = polar(center, dot_radius, dot_angle, 1.0);
        let size = s.marker * view.scale;
        view.painter
            .circle_filled(at, size, view.row_color(row, index));
        view.painter.circle_stroke(
            at,
            size,
            Stroke::new(view.scale, Color32::from_white_alpha(170)),
        );
        let hit = Rect::from_center_size(at, Vec2::splat(size * 2.0));
        view.hit(hit, row, 0, value);
        if s.tooltip && view.pointer.is_some_and(|pointer| hit.contains(pointer)) {
            let formatted = s.category_options.as_ref().map_or_else(
                || view.value(value),
                |options| super::special::special_tooltip_number(value, options, s),
            );
            view.hit = Some(format!("{}：{formatted}", short(&row.label, 38)));
            if s.category_options
                .as_ref()
                .is_none_or(|options| options.tooltip_icon)
            {
                view.tooltip_icon_color = Some(if s.pizza_slice_mode && source_value.is_none() {
                    view.series_color(0)
                } else {
                    view.row_color(row, index)
                });
            }
        }
        view.label(
            at - vec2(0.0, size + 8.0 * view.scale),
            Align2::CENTER_CENTER,
            row,
            value,
        );
    }
}

// A data-only reference pizza places each item within its category's sector.
// The seed is retained by the chart interaction state, so pointer redraws do not move points.
fn pizza_random(seed: u64, index: usize, stream: u64) -> f32 {
    let mut value = seed
        .wrapping_add((index as u64).wrapping_mul(0x9e3779b97f4a7c15))
        .wrapping_add(stream.wrapping_mul(0xd1b54a32d192ed03));
    value = (value ^ (value >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
    value = (value ^ (value >> 27)).wrapping_mul(0x94d049bb133111eb);
    value ^= value >> 31;
    (value >> 40) as f32 / (1_u32 << 24) as f32
}

fn tree_depth(row: &Row) -> usize {
    1 + row.children.iter().map(tree_depth).max().unwrap_or(0)
}

/// Paints a hierarchical sunburst chart from nested [`Row::children`] trees.
pub fn draw_sunburst(view: &mut View<'_>) {
    let s = &view.chart.style;
    let rows = &view.chart.rows[..view.row_count()];
    let depth = rows
        .iter()
        .map(tree_depth)
        .max()
        .unwrap_or(1)
        .min(s.sunburst_depth);
    let radius = view.rect.size().min_elem() * 0.005 * s.pie_size;
    let inner = radius * s.inner_radius;
    let (start, span) = sweep(s, -FRAC_PI_2, TAU);
    let progress = sunburst_reveal(view.elapsed, s.duration, s.animate);
    let sunburst = Sunburst {
        center: view.rect.center(),
        inner,
        band: (radius - inner) / depth as f32,
        depth,
        progress,
        gap: s.segment_gap * view.scale * 0.5,
        stroke: Stroke::new(
            s.pie_border_width * view.scale,
            style::color_or(
                s.pie_border_colors.first().copied().unwrap_or_default(),
                view.theme_focus_stroke(),
            ),
        ),
    };
    let mut labels = Vec::new();
    sunburst.draw(view, rows, start..start + span, 0, None, &mut labels);
    // A label may extend across several rings; later sectors must not cover it.
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    let text_blending = crate::compositing::begin_text(&view.painter);
    view.painter.extend(labels);
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    if text_blending {
        crate::compositing::end_gamma(&view.painter);
    }
}

fn sunburst_reveal(elapsed: f64, duration: f64, animate: bool) -> f32 {
    if !animate {
        return 1.0;
    }
    if !elapsed.is_finite() {
        return if elapsed.is_nan() || elapsed.is_sign_negative() {
            0.0
        } else {
            1.0
        };
    }
    let dur = if duration.is_finite() && duration > 0.0 {
        duration.max(0.001)
    } else {
        0.001
    };
    let t = (elapsed / dur).clamp(0.0, 1.0) as f32;
    1.0 - (1.0 - t).powi(3)
}

fn sunburst_outline_is_drawable(points: &[Pos2]) -> bool {
    let count = points.len();
    count >= 3
        && (0..count).all(|index| {
            let incoming = (points[index] - points[(index + count - 1) % count]).normalized();
            let outgoing = (points[(index + 1) % count] - points[index]).normalized();
            incoming != Vec2::ZERO
                && outgoing != Vec2::ZERO
                && (incoming + outgoing).length_sq() > 1.0e-8
        })
}

struct Sunburst {
    center: Pos2,
    inner: f32,
    band: f32,
    depth: usize,
    progress: f32,
    gap: f32,
    stroke: Stroke,
}

impl Sunburst {
    fn draw(
        &self,
        view: &mut View<'_>,
        rows: &[Row],
        angles: std::ops::Range<f32>,
        level: usize,
        parent: Option<(Color32, f64, usize)>,
        labels: &mut Vec<Shape>,
    ) {
        if level >= self.depth {
            return;
        }
        let active = |(index, _): &(usize, &Row)| level > 0 || view.active(*index);
        let visible = rows.iter().enumerate().filter(active).collect::<Vec<_>>();
        let weight = visible
            .iter()
            .map(|(_, row)| row.positive_total())
            .sum::<f64>();
        let total = parent.map_or(weight, |(_, weight_limit, _)| weight.max(weight_limit));
        if total <= 0.0 || !total.is_finite() {
            return;
        }
        let inner = self.inner + self.band * level as f32;
        let ring = Ring {
            center: self.center,
            inner,
            outer: inner + self.band * self.progress,
            aspect: 1.0,
            perspective: 0.0,
        };
        let mut angle = angles.start;
        for (index, row) in visible {
            let value = row.positive_total();
            if value <= 0.0 {
                continue;
            }
            let width = (angles.end - angles.start) * (value / total) as f32;
            let gap = (self.gap / ring.outer.max(1.0)).min(width * 0.48);
            let (start, end) = (angle + gap, angle + width - gap);
            angle += width;
            let fallback_index = parent.map_or(index, |(_, _, source_index)| source_index);
            let source_index = row
                .source_indices
                .first()
                .copied()
                .flatten()
                .unwrap_or(fallback_index);
            let base = parent.map_or_else(|| view.row_color(row, index), |(ink, _, _)| ink);
            let mut ink = if level == 0 {
                base
            } else {
                base.lerp_to_gamma(
                    Color32::WHITE,
                    (level as f32 * 0.1 + (index % 3) as f32 * 0.04).min(0.55),
                )
            };
            if inside(view.pointer, ring, start, end) {
                view.hit_datum(view.rect, fallback_index, row, 0, value);
                if view.chart.style.tooltip {
                    view.hit = Some(if !row.period.is_empty() {
                        row.period.clone()
                    } else {
                        format!("{}: {}", short(&row.label, 38), view.value(value))
                    });
                }
                ink = style::color_or(view.chart.style.pie_highlight_color, Color32::BLUE);
            }
            sector(view, ring, start, end, ink);
            // A subpixel-thin contour can round to a zero-length path, producing
            // non-finite joins when egui tessellates its outline.
            if self.stroke.width > 0.0 && ring.outer - ring.inner >= 0.01 {
                let mut contour = arc(ring, ring.outer, start, end);
                if ring.inner > 0.0 {
                    contour.extend(arc(ring, ring.inner, end, start));
                } else if end - start < TAU - 0.001 {
                    contour.push(ring.center);
                }
                contour.dedup();
                if contour.len() > 1 && contour.first() == contour.last() {
                    contour.pop();
                }
                if sunburst_outline_is_drawable(&contour) {
                    view.painter.add(Shape::closed_line(contour, self.stroke));
                }
            }
            if let Some(label) = self.label(
                view,
                row,
                Ring {
                    outer: inner + self.band,
                    ..ring
                },
                start,
                end,
                width,
            ) {
                labels.push(label);
            }
            self.draw(
                view,
                &row.children,
                start..end,
                level + 1,
                Some((base, value, source_index)),
                labels,
            );
        }
    }

    fn label(
        &self,
        view: &View<'_>,
        row: &Row,
        ring: Ring,
        start: f32,
        end: f32,
        width: f32,
    ) -> Option<Shape> {
        let style = &view.chart.style;
        let label = row.render_label.as_deref().unwrap_or(&row.label);
        if !style.labels
            || label.is_empty()
            || width.to_degrees() + 0.0001 < style.sunburst_min_label_angle
        {
            return None;
        }
        let angle = (start + end) * 0.5;
        let radius = (ring.inner + ring.outer) * 0.5;
        let min = 6.0 * view.scale;
        let radial = self.band - 3.0 * view.scale;
        let tangent = radius * (end - start) * 0.92;
        if radial < min || tangent < min {
            return None;
        }
        let rotation = if style.sunburst_radial_labels {
            (angle + FRAC_PI_2).rem_euclid(PI) - FRAC_PI_2
        } else if style.sunburst_tangent_labels {
            (angle + PI).rem_euclid(PI) - FRAC_PI_2
        } else {
            0.0
        };
        let size = style.label_font_size * view.scale;
        let progress = if self.progress.is_finite() {
            self.progress.clamp(0.0, 1.0)
        } else {
            0.0
        };
        let ink = style::color_or(style.label_color, color(0xcde3f7ff)).gamma_multiply(progress);
        let font = style::label_font(&view.painter, size.max(1.0), style.label_font);
        let galley = view.painter.layout_no_wrap(label.to_owned(), font, ink);
        let origin = Align2::CENTER_CENTER
            .anchor_size(polar(ring.center, radius, angle, 1.0), galley.size())
            .min;
        Some(Shape::Text(
            egui::epaint::TextShape::new(origin, galley, ink)
                .with_angle_and_anchor(rotation, Align2::CENTER_CENTER),
        ))
    }
}

#[derive(Clone, Debug, Default)]
pub(super) struct RadarPointTransition {
    dimensions: (usize, usize),
    started_at: Option<f64>,
    from: Vec<Vec2>,
    target: Vec<Vec2>,
    current: Vec<Vec2>,
}

impl RadarPointTransition {
    pub(super) fn is_animating(&self) -> bool {
        self.started_at.is_some()
    }

    fn interpolate(&mut self, now: f64) {
        let Some(started) = self.started_at else {
            return;
        };
        let progress = ((now - started) / 0.3).clamp(0.0, 1.0) as f32;
        let eased = 1.0 - (1.0 - progress).powi(3);
        for ((current, from), target) in self.current.iter_mut().zip(&self.from).zip(&self.target) {
            *current = *from + (*target - *from) * eased;
        }
        if progress >= 1.0 {
            self.started_at = None;
            self.from.clear();
        }
    }

    fn advance(&mut self, dimensions: (usize, usize), target: &[Vec2], now: f64) {
        let now = if now.is_finite() { now } else { 0.0 };
        if self.dimensions != dimensions || self.target.len() != target.len() {
            self.dimensions = dimensions;
            self.started_at = None;
            self.from.clear();
            self.target = target.to_vec();
            self.current = target.to_vec();
            return;
        }
        self.interpolate(now);
        if self.target != target {
            self.from.clone_from(&self.current);
            self.target = target.to_vec();
            self.started_at = Some(now);
        }
        self.interpolate(now);
    }
}

#[cfg(test)]
#[test]
fn radar_point_transition_eases_and_reverses_without_jumping() {
    let mut transition = RadarPointTransition::default();
    let left = [vec2(-1.0, 0.0), vec2(0.0, 1.0)];
    let right = [vec2(1.0, 0.0), vec2(0.0, 1.0)];
    transition.advance((1, 2), &left, 10.0);
    assert!(!transition.is_animating());
    transition.advance((1, 2), &right, 11.0);
    assert_eq!(transition.current, left);
    assert!(transition.is_animating());
    transition.advance((1, 2), &right, 11.15);
    assert!((transition.current[0].x - 0.75).abs() < 1e-5);
    let halfway = transition.current.clone();
    transition.advance((1, 2), &left, 11.15);
    assert_eq!(transition.current, halfway);
    transition.advance((1, 2), &left, 11.5);
    assert!(!transition.is_animating());
    assert_eq!(transition.current, left);
    transition.advance((1, 1), &right[..1], 12.0);
    assert!(!transition.is_animating());
    assert_eq!(transition.current, right[..1]);
}

/// Paints a multi-series radar (spider) chart when at least three rows are present.
pub(super) fn radar(view: &mut View<'_>, transition: &mut RadarPointTransition) {
    let s = &view.chart.style;
    let rows = &view.chart.rows[..view.row_count()];
    let count = rows.len();
    if count < 3 {
        *transition = RadarPointTransition::default();
        return;
    }
    let rect = style::inset(
        view.rect,
        s.padding.map(|edge| edge.unwrap_or_default() * view.scale),
    );
    let ext = s.ext();
    let center = rect.center();
    let outer_ratio = s.radar_outer_radius * 0.005;
    let inner_ratio = outer_ratio * (ext.radar_inner_radius.clamp(0.0, 90.0) * 0.01);
    let radius = rect.size().min_elem() * outer_ratio;
    let inner_r = rect.size().min_elem() * inner_ratio;
    let at = |index: usize, radius| {
        polar(
            center,
            radius,
            -s.radar_start_angle.to_radians()
                + if s.radar_ccw { -TAU } else { TAU } * index as f32 / count as f32,
            1.0,
        )
    };
    let mut scale = Scale::new(
        rows.iter()
            .flat_map(|row| row.values.iter().flatten().copied())
            .filter(|v| v.is_finite()),
        true,
        s.minimum,
        s.maximum,
    );
    if s.maximum.is_none() && scale.max > 0.0 {
        scale.max *= 1.1;
        scale = rounded(scale, s.minimum, None, None, true);
    }
    let levels = if ext.radar_range_interval > 0.0 && scale.max > scale.min {
        (((scale.max - scale.min) / ext.radar_range_interval).round() as usize).clamp(1, 20)
    } else {
        s.radar_levels.max(1)
    };
    let r_at = |frac: f32| inner_r + (radius - inner_r) * frac;
    // Keep the transition independent of viewport position and zoom.
    let size = rect.size().min_elem();
    let series = view.series();
    let target = (0..series)
        .flat_map(|series| {
            rows.iter().enumerate().map(move |(index, row)| {
                let angle = -s.radar_start_angle.to_radians()
                    + if s.radar_ccw { -TAU } else { TAU } * index as f32 / count as f32;
                let (sin, cos) = angle.sin_cos();
                let radial = inner_ratio
                    + (outer_ratio - inner_ratio) * scale.unit(row.value(series).unwrap_or(0.0));
                vec2(cos, sin) * radial
            })
        })
        .collect::<Vec<_>>();
    transition.advance((series, count), &target, view.unix_seconds);
    if ext.radar_bg_color != 0 {
        let bg_col = color(ext.radar_bg_color);
        if s.radar_circle {
            sector(
                view,
                Ring {
                    center,
                    inner: inner_r,
                    outer: radius,
                    aspect: 1.0,
                    perspective: 0.0,
                },
                0.0,
                TAU,
                bg_col,
            );
        } else {
            let mut bg_mesh = egui::Mesh::default();
            for i in 0..count {
                let a0 = at(i, radius);
                let a1 = at((i + 1) % count, radius);
                if inner_r > 0.0 {
                    quad(
                        &mut bg_mesh,
                        [at(i, inner_r), a0, a1, at((i + 1) % count, inner_r)],
                        [bg_col; 4],
                    );
                } else {
                    let base = bg_mesh.vertices.len() as u32;
                    for pt in [center, a0, a1] {
                        bg_mesh.colored_vertex(pt, bg_col);
                    }
                    bg_mesh.add_triangle(base, base + 1, base + 2);
                }
            }
            view.painter.add(Shape::mesh(bg_mesh));
        }
    }
    let grid = Stroke::new(
        ext.radar_grid_width * view.scale,
        style::color_or(s.radar_grid_color, color(s.grid)),
    );
    let grid_dash = ext.radar_grid_dash * view.scale;
    for level in 1..=levels {
        let prev_r = r_at((level - 1) as f32 / levels as f32);
        let level_r = r_at(level as f32 / levels as f32);
        if let Some(fill_packed) = (!ext.radar_grid_fills.is_empty())
            .then(|| ext.radar_grid_fills[(level - 1) % ext.radar_grid_fills.len()])
            .filter(|c| *c != 0)
        {
            let band_col = color(fill_packed);
            if s.radar_circle {
                sector(
                    view,
                    Ring {
                        center,
                        inner: prev_r,
                        outer: level_r,
                        aspect: 1.0,
                        perspective: 0.0,
                    },
                    0.0,
                    TAU,
                    band_col,
                );
            } else {
                let mut band_mesh = egui::Mesh::default();
                for i in 0..count {
                    let i1 = (i + 1) % count;
                    if prev_r > 0.0 {
                        quad(
                            &mut band_mesh,
                            [
                                at(i, prev_r),
                                at(i, level_r),
                                at(i1, level_r),
                                at(i1, prev_r),
                            ],
                            [band_col; 4],
                        );
                    } else {
                        let base = band_mesh.vertices.len() as u32;
                        for pt in [center, at(i, level_r), at(i1, level_r)] {
                            band_mesh.colored_vertex(pt, band_col);
                        }
                        band_mesh.add_triangle(base, base + 1, base + 2);
                    }
                }
                view.painter.add(Shape::mesh(band_mesh));
            }
        }
        let points = if s.radar_circle {
            let ring = Ring {
                center,
                inner: 0.0,
                outer: level_r,
                aspect: 1.0,
                perspective: 0.0,
            };
            arc(ring, level_r, 0.0, TAU)
        } else {
            (0..=count).map(|i| at(i, level_r)).collect()
        };
        let level_col = ext
            .radar_grid_colors
            .get((level - 1) % ext.radar_grid_colors.len().max(1))
            .copied()
            .filter(|c| *c != 0)
            .map(color)
            .unwrap_or(grid.color);
        if grid.width > 0.0 {
            style::path(
                &view.painter,
                points,
                Stroke::new(grid.width, level_col),
                s.radar_grid_style,
                grid_dash,
            );
        }
    }
    for (i, row) in rows.iter().enumerate() {
        if s.show_x_label {
            let direction = at(i, 1.0).x - center.x;
            let align = if direction < -0.1 {
                Align2::RIGHT_CENTER
            } else if direction > 0.1 {
                Align2::LEFT_CENTER
            } else {
                Align2::CENTER_CENTER
            };
            style::text(
                &view.painter,
                at(i, radius + s.x_label_offset * view.scale),
                align,
                &row.label,
                s.x_label_size * view.scale,
                style::color_or(s.x_label_color, view.foreground),
                s.x_label_rotate.to_radians(),
            );
        }
    }
    // Older snapshots have no radar axis settings; their default radial axis is hidden.
    if s.show_y && s.category_options.is_some() {
        let axis = (at(0, radius) - center).normalized();
        let normal = vec2(-axis.y, axis.x);
        if s.show_y_line {
            style::path(
                &view.painter,
                vec![center + axis * inner_r, at(0, radius)],
                Stroke::new(
                    s.y_line_width * view.scale,
                    style::color_or(s.y_line_color, grid.color),
                ),
                s.y_line_style,
                grid_dash,
            );
        }
        for level in 0..=levels {
            let fraction = level as f32 / levels as f32;
            let point = center + axis * r_at(fraction);
            if s.show_y_ticks {
                view.painter.line_segment(
                    [point, point - normal * s.y_tick_length * view.scale],
                    Stroke::new(
                        s.y_tick_width * view.scale,
                        style::color_or(s.y_tick_color, grid.color),
                    ),
                );
            }
            if s.show_y_label {
                let value = formatted_axis_number(
                    scale.value(f64::from(fraction)),
                    s.format_y,
                    s.y_decimals,
                    false,
                    false,
                );
                let dir = if ext.radar_radius_label_inside {
                    1.0
                } else {
                    -1.0
                };
                let align = if ext.radar_radius_label_inside {
                    Align2::LEFT_CENTER
                } else {
                    Align2::RIGHT_CENTER
                };
                style::text(
                    &view.painter,
                    point + normal * (dir * s.y_label_offset * view.scale),
                    align,
                    &value,
                    s.y_label_size * view.scale,
                    style::color_or(s.y_label_color, view.foreground),
                    ext.y_label_rotate.to_radians(),
                );
            }
        }
    }
    for index in 0..series {
        if !view.active(index) {
            continue;
        }
        let fill = view.series_color(index);
        let area = style::color_or(
            s.radar_area_colors.get(index).copied().unwrap_or(0),
            fill.gamma_multiply(s.opacity),
        );
        let start = index * count;
        let points = target[start..start + count]
            .iter()
            .map(|point| center + *point * size)
            .collect::<Vec<_>>();
        let mut mesh = egui::Mesh::default();
        for i in 0..count {
            let i1 = (i + 1) % count;
            if inner_r > 0.0 {
                quad(
                    &mut mesh,
                    [at(i, inner_r), points[i], points[i1], at(i1, inner_r)],
                    [area; 4],
                );
            } else {
                let base = mesh.vertices.len() as u32;
                for point in [center, points[i], points[i1]] {
                    mesh.colored_vertex(point, area);
                }
                mesh.add_triangle(base, base + 1, base + 2);
            }
        }
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        let gamma = area.a() < 255 && crate::compositing::begin_gamma(&view.painter);
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        if area.a() < 255 {
            let factor = crate::compositing::area_gradient_opacity_factor(&view.painter);
            for vertex in &mut mesh.vertices {
                vertex.color = vertex.color.gamma_multiply(factor);
            }
        }
        view.painter.add(Shape::mesh(mesh));
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        if gamma {
            crate::compositing::end_gamma(&view.painter);
        }
        let closed = points
            .iter()
            .copied()
            .chain(points.first().copied())
            .collect();
        style::path(
            &view.painter,
            closed,
            Stroke::new(s.stroke * view.scale, fill),
            s.line_style,
            4.0 * view.scale,
        );
        for (row, point) in rows.iter().zip(&transition.current[start..start + count]) {
            let point = center + *point * size;
            let radius = s.radar_symbol_size * view.scale * 0.5;
            style::point(
                &view.painter,
                point,
                radius,
                fill,
                s.radar_symbol,
                Stroke::NONE,
            );
            if s.radar_symbol == crate::PointShape::EmptyCircle {
                view.painter
                    .circle_filled(point, radius * 0.68, Color32::WHITE);
            }
            if let Some(value) = row.value(index) {
                view.hit(
                    Rect::from_center_size(point, Vec2::splat(16.0)),
                    row,
                    index,
                    value,
                );
            }
        }
    }
    if !s.tooltip {
        return;
    }
    let Some(pointer) = view.pointer else { return };
    let delta = pointer - center;
    let distance = delta.length();
    if distance < radius / s.radar_levels as f32 || distance > radius {
        return;
    }
    let start = -s.radar_start_angle.to_radians();
    let direction = if s.radar_ccw { -1.0 } else { 1.0 };
    let angle = ((delta.y.atan2(delta.x) - start) * direction).rem_euclid(TAU);
    let index = ((angle / TAU * count as f32).round() as usize) % count;
    let row = &rows[index];
    let fallback = crate::model::CategoryStyle::radar_tooltip(s);
    let options = s.category_options.as_ref().unwrap_or(&fallback);
    if !options.axis_trigger {
        return;
    }
    let entries = (0..view.series())
        .filter(|&series| view.active(series))
        .filter_map(|series| {
            let value = row.value(series)?;
            let name = view
                .chart
                .series
                .get(series)
                .map_or("", |item| item.label.as_str());
            let formatted = formatted_axis_number(
                value,
                options.tooltip_formats[0],
                Some(options.tooltip_decimals.unwrap_or(s.precision)),
                true,
                s.label_pad_zeros,
            );
            Some((short(name, 38), formatted, view.series_color(series)))
        })
        .collect::<Vec<_>>();
    if !entries.is_empty() {
        style::path(
            &view.painter,
            vec![center, at(index, radius)],
            Stroke::new(view.scale, color(options.pointer_color)),
            LineStyle::Dashed,
            4.0 * view.scale,
        );
        category::paint_tooltip(view, options, pointer, &row.label, entries);
    }
}

/// Pointer and value move independently of the immediately updated gauge track.
#[derive(Clone, Debug, Default)]
pub(super) struct GaugeTransition {
    initialized: bool,
    skip_entrance: bool,
    started_at: Option<f64>,
    entrance: bool,
    from_value: f64,
    target_value: f64,
    current_value: f64,
    from_fraction: f32,
    target_fraction: f32,
    current_fraction: f32,
}

impl GaugeTransition {
    pub(super) fn settled() -> Self {
        Self {
            skip_entrance: true,
            ..Self::default()
        }
    }

    pub(super) fn is_animating(&self) -> bool {
        self.started_at.is_some()
    }

    fn value_precision(&self, limit: usize, pad_zeros: bool) -> usize {
        if pad_zeros || !self.is_animating() {
            return limit;
        }
        let decimals = |value| {
            let text = style::number(value, limit, false);
            if text.contains('e') {
                limit
            } else {
                text.split_once('.')
                    .map_or(0, |(_, fraction)| fraction.len())
            }
        };
        decimals(self.from_value).max(decimals(self.target_value))
    }

    fn interpolate(&mut self, now: f64) {
        let Some(started) = self.started_at else {
            return;
        };
        let duration = if self.entrance { 0.6 } else { 0.3 };
        let progress = if now < started {
            1.0
        } else {
            ((now - started) / duration).clamp(0.0, 1.0) as f32
        };
        let eased = if self.entrance {
            progress * progress * (3.0 - 2.0 * progress)
        } else {
            1.0 - (1.0 - progress).powi(3)
        };
        self.current_value =
            self.from_value * f64::from(1.0 - eased) + self.target_value * f64::from(eased);
        self.current_fraction =
            self.from_fraction + (self.target_fraction - self.from_fraction) * eased;
        if progress >= 1.0 {
            self.current_value = self.target_value;
            self.current_fraction = self.target_fraction;
            self.started_at = None;
        }
    }

    fn advance(&mut self, value: f64, fraction: f32, now: f64) -> (f64, f32) {
        let now = if now.is_finite() { now } else { 0.0 };
        if !self.initialized {
            self.initialized = true;
            self.target_value = value;
            self.target_fraction = fraction;
            if self.skip_entrance || (value == 0.0 && fraction == 0.0) {
                self.current_value = value;
                self.current_fraction = fraction;
            } else {
                self.entrance = true;
                self.started_at = Some(now);
            }
        } else {
            self.interpolate(now);
            if self.target_value != value || self.target_fraction != fraction {
                self.from_value = self.current_value;
                self.from_fraction = self.current_fraction;
                self.target_value = value;
                self.target_fraction = fraction;
                self.entrance = false;
                self.started_at = Some(now);
            }
        }
        self.interpolate(now);
        (self.current_value, self.current_fraction)
    }
}

#[cfg(test)]
#[test]
fn gauge_transition_animates_entrance_and_retargets_without_a_jump() {
    let mut transition = GaugeTransition::default();
    assert_eq!(transition.advance(22.0, 1.0, 1.0), (0.0, 0.0));
    assert!(transition.is_animating());
    let (value, pointer) = transition.advance(22.0, 1.0, 1.3);
    assert!((value - 11.0).abs() < 1e-4);
    assert!((pointer - 0.5).abs() < 1e-4);
    assert_eq!(transition.advance(22.0, 1.0, 1.61), (22.0, 1.0));
    assert!(!transition.is_animating());

    let old = transition.advance(3.0, 0.3, 2.0);
    assert_eq!(old, (22.0, 1.0));
    let midway = transition.advance(3.0, 0.3, 2.15);
    assert!((midway.0 - 5.375).abs() < 1e-4);
    assert!((midway.1 - 0.3875).abs() < 1e-4);
    assert_eq!(transition.advance(22.0, 1.0, 2.15), midway);
    assert_eq!(transition.advance(22.0, 1.0, 2.46), (22.0, 1.0));
    assert!(!transition.is_animating());

    let mut instant = GaugeTransition::settled();
    assert_eq!(instant.advance(22.0, 1.0, 3.0), (22.0, 1.0));
    assert!(!instant.is_animating());
}

/// Paints circular gauge and waterball layouts from the first data row.
pub(super) fn meters(view: &mut View<'_>, transition: &mut GaugeTransition) {
    let s = &view.chart.style;
    let rows = &view.chart.rows;
    let row = &rows[0];
    let bounds = style::inset(
        view.rect,
        s.padding.map(|edge| edge.unwrap_or_default() * view.scale),
    );
    let mut center = bounds.center();
    let limit = bounds.size().min_elem() * 0.5;
    if limit < 3.0 {
        return;
    }
    let layout = view.chart.layout;
    if layout == L::Gauge {
        center.y += bounds.height() * 0.05;
    }
    let scale = Scale::new(
        rows.iter()
            .filter_map(|row| row.value(0))
            .filter(|v| v.is_finite()),
        true,
        s.minimum,
        s.maximum.or((layout == L::Waterball).then_some(100.0)),
    );
    let raw = row.value(0).filter(|v| v.is_finite()).unwrap_or_default();
    let fill = view.row_color(row, 0);
    let (hit_rect, value) = match layout {
        L::Waterball => {
            let outline_rect = if s.water_shape == WaterShape::Container {
                bounds
            } else {
                Rect::from_center_size(center, Vec2::splat(limit * 1.8))
            };
            let outline_dist = if s.water_outline_distance.is_finite() {
                s.water_outline_distance.max(0.0)
            } else {
                0.0
            };
            let outline_width = if s.water_outline_width.is_finite() {
                s.water_outline_width.max(0.0)
            } else {
                0.0
            };
            let inset = ((outline_dist + outline_width * 0.5) * view.scale)
                .min(outline_rect.size().min_elem() * 0.5);
            let shape_rect = outline_rect.shrink(inset);
            if !shape_rect.is_positive() {
                return;
            }
            let ext = s.ext();
            let value = s.water_value.filter(|v| v.is_finite()).unwrap_or(raw);
            let fraction = if !ext.water_data_number
                && s.water_value.is_none()
                && raw.abs() <= 1.0
                && s.maximum.is_none()
            {
                raw as f32
            } else {
                scale.unit(value)
            };
            water(view, row, shape_rect, outline_rect, fill, fraction);
            let hit_rect = if s.water_shape == WaterShape::Arrow {
                Rect::from_center_size(
                    shape_rect.center(),
                    vec2(shape_rect.width() * 4.0 / 3.0, shape_rect.height()),
                )
            } else {
                shape_rect
            };
            (hit_rect, value)
        }
        _ => {
            let radius = limit * s.gauge_size * 0.01;
            if !radius.is_finite() || radius <= 0.0 {
                return;
            }
            let value = if s.gauge_summary == "sum" {
                rows.iter()
                    .filter_map(|row| row.value(0))
                    .filter(|v| v.is_finite())
                    .sum()
            } else {
                raw
            };
            if !value.is_finite() {
                return;
            }
            let (display_value, pointer_fraction) =
                transition.advance(value, scale.unit(value), view.unix_seconds);
            gauge(
                view,
                row,
                center,
                radius,
                fill,
                scale,
                GaugeReading {
                    value,
                    display_value,
                    pointer_fraction,
                    display_precision: transition.value_precision(s.precision, s.label_pad_zeros),
                },
            );
            (
                Rect::from_center_size(center, Vec2::splat(radius * 2.0)),
                value,
            )
        }
    };
    if hit_rect.is_positive() {
        view.hit(hit_rect, row, 0, value);
        // The reference waterball does not show a tooltip on hover.
        if layout == L::Waterball {
            view.hit = None;
        }
    }
}

fn water_wave_phase(elapsed: f64, moves_left: bool) -> f32 {
    if !elapsed.is_finite() {
        return 0.0;
    }
    let movement = if moves_left { 1.0 } else { -1.0 };
    (elapsed.rem_euclid(5.0) * (f64::from(TAU) / 5.0)) as f32 * movement
}

#[cfg(test)]
#[test]
fn water_wave_moves_in_the_selected_direction_and_repeats_after_five_seconds() {
    assert!(water_wave_phase(1.0, false) < 0.0);
    assert!(water_wave_phase(1.0, true) > 0.0);
    assert!(water_wave_phase(5.0, false).abs() < 0.0001);
    assert_eq!(water_wave_phase(f64::NAN, true), 0.0);
    assert_eq!(water_wave_phase(f64::INFINITY, false), 0.0);
    assert_eq!(water_wave_phase(f64::NEG_INFINITY, true), 0.0);
    assert!(water_wave_phase(1e308, true).is_finite());
}

fn water_polygon(shape: WaterShape, rect: Rect) -> Vec<Pos2> {
    let center = rect.center();
    match shape {
        WaterShape::Triangle => vec![
            pos2(center.x, rect.top()),
            rect.right_bottom(),
            rect.left_bottom(),
        ],
        WaterShape::Diamond => vec![
            pos2(center.x, rect.top()),
            pos2(rect.right(), center.y),
            pos2(center.x, rect.bottom()),
            pos2(rect.left(), center.y),
        ],
        WaterShape::Arrow => vec![
            pos2(center.x, rect.top()),
            pos2(center.x + rect.width() * 2.0 / 3.0, rect.bottom()),
            pos2(center.x, rect.top() + rect.height() * 0.75),
            pos2(center.x - rect.width() * 2.0 / 3.0, rect.bottom()),
        ],
        WaterShape::Pin if rect.is_positive() => {
            // The circular head transitions into a tapered, curved tip.
            let radius = rect.width() * 0.3;
            let height = rect.height().max(radius * 2.0);
            let offset = radius * radius / (height - radius);
            let head_y = rect.bottom() - height + radius + offset;
            let angle = (offset / radius).clamp(-1.0, 1.0).asin();
            let (sine, cosine) = angle.sin_cos();
            let mut points = Vec::with_capacity(97);
            for index in 0..=64 {
                let angle = PI - angle + (PI + 2.0 * angle) * index as f32 / 64.0;
                points.push(pos2(
                    center.x + radius * angle.cos(),
                    head_y + radius * angle.sin(),
                ));
            }
            let tip = pos2(center.x, rect.bottom());
            let right = pos2(center.x + cosine * radius, head_y + offset);
            let left = pos2(center.x - cosine * radius, head_y + offset);
            let middle = pos2(center.x, rect.bottom() - radius * 0.7);
            let right_control = right + vec2(-sine, cosine) * radius * 0.6;
            let left_control = left + vec2(sine, cosine) * radius * 0.6;
            let lerp = |a: Pos2, b: Pos2, t: f32| a + (b - a) * t;
            let cubic = |a: Pos2, b: Pos2, c: Pos2, d: Pos2, t: f32| {
                let ab = lerp(a, b, t);
                let bc = lerp(b, c, t);
                let cd = lerp(c, d, t);
                lerp(lerp(ab, bc, t), lerp(bc, cd, t), t)
            };
            for index in 1..=16 {
                points.push(cubic(
                    right,
                    right_control,
                    middle,
                    tip,
                    index as f32 / 16.0,
                ));
            }
            for index in 1..=16 {
                points.push(cubic(tip, middle, left_control, left, index as f32 / 16.0));
            }
            points
        }
        _ => Vec::new(),
    }
}

fn water_shape_fill(
    painter: &egui::Painter,
    shape: WaterShape,
    rect: Rect,
    fill: Color32,
    spans: &[(f32, f32, f32)],
) {
    match shape {
        WaterShape::Rectangle | WaterShape::Container => {
            painter.rect_filled(rect, 0, fill);
        }
        WaterShape::RoundRect => {
            painter.rect_filled(rect, rect.size().min_elem() * 0.25, fill);
        }
        WaterShape::Triangle | WaterShape::Diamond => {
            painter.add(Shape::convex_polygon(
                water_polygon(shape, rect),
                fill,
                Stroke::NONE,
            ));
        }
        WaterShape::Pin | WaterShape::Arrow => {
            let mut mesh = egui::Mesh::default();
            for pair in spans.windows(2) {
                let [(x0, top0, bottom0), (x1, top1, bottom1)] = [pair[0], pair[1]];
                quad(
                    &mut mesh,
                    [
                        pos2(x0, top0),
                        pos2(x1, top1),
                        pos2(x1, bottom1),
                        pos2(x0, bottom0),
                    ],
                    [fill; 4],
                );
            }
            painter.add(Shape::mesh(mesh));
        }
        _ => {
            painter.circle_filled(rect.center(), rect.width() * 0.5, fill);
        }
    }
}

fn water_shape_stroke(painter: &egui::Painter, shape: WaterShape, rect: Rect, stroke: Stroke) {
    match shape {
        WaterShape::Rectangle | WaterShape::Container => {
            painter.rect_stroke(rect, 0, stroke, StrokeKind::Middle);
        }
        WaterShape::RoundRect => {
            painter.rect_stroke(
                rect,
                rect.size().min_elem() * 0.25,
                stroke,
                StrokeKind::Middle,
            );
        }
        WaterShape::Triangle | WaterShape::Diamond | WaterShape::Arrow => {
            painter.add(Shape::closed_line(water_polygon(shape, rect), stroke));
        }
        WaterShape::Pin => {
            // Limit the miter at the pointed end to the canvas stroke's extent.
            let clip = Rect::from_min_max(
                rect.min - Vec2::splat(stroke.width),
                rect.max + vec2(stroke.width, stroke.width * 0.5),
            );
            painter
                .with_clip_rect(clip)
                .add(Shape::closed_line(water_polygon(shape, rect), stroke));
        }
        _ => {
            painter.circle_stroke(rect.center(), rect.width() * 0.5, stroke);
        }
    }
}

fn water_vertical_bounds(shape: WaterShape, rect: Rect, polygon: &[Pos2], x: f32) -> (f32, f32) {
    let center = rect.center();
    let half_width = rect.width() * 0.5;
    let half_height = rect.height() * 0.5;
    let distance = (x - center.x).abs().min(half_width);
    let ratio = if half_width > 0.0 {
        distance / half_width
    } else {
        1.0
    };
    match shape {
        WaterShape::Rectangle | WaterShape::Container => (rect.top(), rect.bottom()),
        WaterShape::Arrow => {
            let half_span = rect.width() * 2.0 / 3.0;
            let ratio = if half_span > 0.0 {
                ((x - center.x).abs() / half_span).clamp(0.0, 1.0)
            } else {
                1.0
            };
            (
                rect.top() + ratio * rect.height(),
                rect.top() + (0.75 + ratio * 0.25) * rect.height(),
            )
        }
        WaterShape::Pin => {
            let mut top = f32::INFINITY;
            let mut bottom = f32::NEG_INFINITY;
            for (a, b) in polygon
                .iter()
                .zip(polygon.iter().cycle().skip(1))
                .take(polygon.len())
            {
                if x < a.x.min(b.x) || x > a.x.max(b.x) {
                    continue;
                }
                if (a.x - b.x).abs() < f32::EPSILON {
                    top = top.min(a.y.min(b.y));
                    bottom = bottom.max(a.y.max(b.y));
                } else {
                    let y = a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x);
                    top = top.min(y);
                    bottom = bottom.max(y);
                }
            }
            if top.is_finite() {
                (top, bottom)
            } else {
                (rect.bottom(), rect.bottom())
            }
        }
        WaterShape::Triangle => (rect.top() + ratio * rect.height(), rect.bottom()),
        WaterShape::Diamond => {
            let extent = half_height * (1.0 - ratio);
            (center.y - extent, center.y + extent)
        }
        WaterShape::RoundRect => {
            let corner = rect.size().min_elem() * 0.25;
            let offset = (distance - (half_width - corner)).max(0.0);
            let extent = half_height - corner + (corner * corner - offset * offset).max(0.0).sqrt();
            (center.y - extent, center.y + extent)
        }
        _ => {
            let extent = half_height * (1.0 - ratio * ratio).max(0.0).sqrt();
            (center.y - extent, center.y + extent)
        }
    }
}

fn water(
    view: &View<'_>,
    row: &Row,
    shape_rect: Rect,
    outline_rect: Rect,
    fill: Color32,
    fraction: f32,
) {
    let s = &view.chart.style;
    let center = shape_rect.center();
    let fraction = if fraction.is_finite() {
        fraction.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let level = shape_rect.bottom() - fraction * shape_rect.height();
    let custom_handle = (s.water_shape == WaterShape::Custom)
        .then(|| CustomPath::cached(view.painter.ctx(), &s.svg_path_d));
    let custom = custom_handle.as_deref().and_then(Option::as_ref);
    let polygon = water_polygon(s.water_shape, shape_rect);
    let (left, right) = match s.water_shape {
        WaterShape::Arrow => (
            center.x - shape_rect.width() * 2.0 / 3.0,
            center.x + shape_rect.width() * 2.0 / 3.0,
        ),
        WaterShape::Pin if !polygon.is_empty() => polygon.iter().fold(
            (f32::INFINITY, f32::NEG_INFINITY),
            |(left, right), point| (left.min(point.x), right.max(point.x)),
        ),
        _ => (shape_rect.left(), shape_rect.right()),
    };
    let divisions = ((right - left) / (view.scale * 1.25))
        .ceil()
        .clamp(32.0, 256.0) as usize;
    let divisions = if matches!(s.water_shape, WaterShape::Pin | WaterShape::Arrow) {
        (divisions + 1) & !1
    } else {
        divisions
    };
    let width = (right - left) / divisions as f32;
    let spans = (0..=divisions)
        .map(|i| {
            let x = if i == divisions {
                right
            } else {
                left + width * i as f32
            };
            let (top, bottom) = water_vertical_bounds(s.water_shape, shape_rect, &polygon, x);
            (x, top, bottom)
        })
        .collect::<Vec<_>>();
    let background = color(s.water_background_color);
    if shape_rect.is_positive() && background.a() > 0 {
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        let gamma = background.a() < 255 && crate::compositing::begin_gamma(&view.painter);
        if let Some(path) = custom {
            path.fill(&view.painter, shape_rect, background);
        } else {
            water_shape_fill(&view.painter, s.water_shape, shape_rect, background, &spans);
        }
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        if gamma {
            crate::compositing::end_gamma(&view.painter);
        }
    }
    let ink = style::color_or(s.water_outline_color, fill);
    let top = style::color_or(s.water_gradient_top, lighter(fill, 0.24));
    let bottom = style::color_or(s.water_gradient_bottom, fill);
    let gradient = |y: f32| {
        style::mix(
            top,
            bottom,
            ((y - level) / (shape_rect.bottom() - level).max(1.0)).clamp(0.0, 1.0),
        )
    };
    let mut mesh = egui::Mesh::default();
    let phase = if s.animate {
        let p = water_wave_phase(view.elapsed, s.water_moves_left);
        if p.is_finite() { p } else { 0.0 }
    } else {
        0.0
    };
    let raw_amplitude = if s.water_amplitude.is_finite() {
        s.water_amplitude.max(0.0)
    } else {
        0.0
    };
    let amplitude_calc = (raw_amplitude * view.scale).min(shape_rect.height() * 0.175)
        * (fraction.min(1.0 - fraction) * 10.0).min(1.0);
    let amplitude = if amplitude_calc.is_finite() {
        amplitude_calc
    } else {
        0.0
    };
    let raw_wavelength = if s.water_wavelength.is_finite() {
        s.water_wavelength
    } else {
        100.0
    };
    let wavelength = (raw_wavelength * 0.01 * shape_rect.width()).max(1.0);
    let raw_wave = |x: f32| {
        let y = level + ((x - shape_rect.left()) / wavelength * TAU + phase).sin() * amplitude;
        if y.is_finite() { y } else { level }
    };
    let wave_at = |x: f32, top: f32, bottom: f32| {
        let (lo, hi) = if top <= bottom {
            (top, bottom)
        } else {
            (bottom, top)
        };
        raw_wave(x).clamp(lo, hi)
    };
    let wave = |x: f32| {
        let (top, bottom) = water_vertical_bounds(s.water_shape, shape_rect, &polygon, x);
        wave_at(x, top, bottom)
    };
    if let Some(path) = custom {
        path.wave(
            &view.painter,
            shape_rect,
            view.scale * 1.25,
            raw_wave,
            gradient,
        );
    } else {
        for pair in spans.windows(2) {
            let [(x0, top0, b0), (x1, top1, b1)] = [pair[0], pair[1]];
            let y0 = wave_at(x0, top0, b0);
            let y1 = wave_at(x1, top1, b1);
            quad(
                &mut mesh,
                [pos2(x0, y0), pos2(x1, y1), pos2(x1, b1), pos2(x0, b0)],
                [gradient(y0), gradient(y1), gradient(b1), gradient(b0)],
            );
        }
        view.painter.add(Shape::mesh(mesh));
    }
    let border = color(s.water_border_color);
    if shape_rect.is_positive() && s.water_border_width > 0.0 && border.a() > 0 {
        let stroke = Stroke::new(s.water_border_width * view.scale, border);
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        let gamma = border.a() < 255 && crate::compositing::begin_gamma(&view.painter);
        if let Some(path) = custom {
            path.stroke(&view.painter, shape_rect, stroke);
        } else {
            water_shape_stroke(&view.painter, s.water_shape, shape_rect, stroke);
        }
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        if gamma {
            crate::compositing::end_gamma(&view.painter);
        }
    }
    if s.water_outline_width > 0.0 {
        let stroke = Stroke::new(s.water_outline_width * view.scale, ink);
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        let gamma = ink.a() < 255 && crate::compositing::begin_gamma(&view.painter);
        if let Some(path) = custom {
            path.stroke(&view.painter, outline_rect, stroke);
        } else {
            water_shape_stroke(&view.painter, s.water_shape, outline_rect, stroke);
        }
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        if gamma {
            crate::compositing::end_gamma(&view.painter);
        }
    }
    if !s.labels {
        return;
    }
    let ext = s.ext();
    let mut value = String::with_capacity(32);
    if ext.water_show_name && !row.label.is_empty() {
        super::push_short(&mut value, &row.label, 18);
        value.push('\n');
    }
    if s.water_label_number {
        style::push_number(
            &mut value,
            f64::from(fraction),
            s.precision,
            s.label_pad_zeros,
        );
    } else {
        style::push_number(
            &mut value,
            f64::from(fraction) * 100.0,
            s.precision,
            s.label_pad_zeros,
        );
        value.push('%');
    }
    let font = style::label_font(
        &view.painter,
        (s.water_label_font_size * view.scale).max(1.0),
        ext.water_label_font,
    );
    let above = style::color_or(s.water_label_color, view.foreground);
    let inside = style::color_or(s.water_label_inside_color, above);
    let decorations = ext.water_label_decorations;
    let mut job = egui::text::LayoutJob::default();
    job.append(
        &value,
        0.0,
        style::decorated_text_format(font.clone(), above, decorations),
    );
    let galley = view.painter.layout_job(job);
    // The reference's full-container shape offsets its label by the outline inset.
    let label_center = if s.water_shape == WaterShape::Container {
        center - (shape_rect.min - outline_rect.min)
    } else {
        center
    };
    let rect = Rect::from_center_size(label_center, galley.size());
    view.painter.galley(rect.min, galley.clone(), above);
    if (decorations & 1) != 0 {
        view.painter
            .galley(rect.min + vec2(0.45 * view.scale, 0.0), galley, above);
    }
    if inside != above {
        let mut inner_job = egui::text::LayoutJob::default();
        inner_job.append(
            &value,
            0.0,
            style::decorated_text_format(font, inside, decorations),
        );
        let tint = view.painter.layout_job(inner_job);
        let count = (rect.width() / (2.0 * view.scale)).ceil().clamp(4.0, 48.0) as usize;
        let cell = rect.width() / count as f32;
        for i in 0..count {
            let start = rect.left() + cell * i as f32;
            let x = start + cell * 0.5;
            if let Some(path) = custom {
                for (top, bottom) in path.intervals(shape_rect, x) {
                    let y = raw_wave(x).clamp(top.min(bottom), top.max(bottom));
                    let clip = Rect::from_min_max(pos2(start, y), pos2(start + cell, bottom))
                        .intersect(rect);
                    if clip.is_positive() {
                        let clipped = view.painter.with_clip_rect(clip);
                        clipped.galley(rect.min, tint.clone(), inside);
                        if (decorations & 1) != 0 {
                            clipped.galley(
                                rect.min + vec2(0.45 * view.scale, 0.0),
                                tint.clone(),
                                inside,
                            );
                        }
                    }
                }
            } else {
                let y = wave(x);
                let clip = Rect::from_min_max(pos2(start, y), pos2(start + cell, rect.bottom()))
                    .intersect(rect);
                if clip.is_positive() {
                    let clipped = view.painter.with_clip_rect(clip);
                    clipped.galley(rect.min, tint.clone(), inside);
                    if (decorations & 1) != 0 {
                        clipped.galley(
                            rect.min + vec2(0.45 * view.scale, 0.0),
                            tint.clone(),
                            inside,
                        );
                    }
                }
            }
        }
    }
}

pub(super) fn jade_frame(view: &View<'_>) -> (Pos2, f32, f32) {
    let s = &view.chart.style;
    let [top, right, bottom, left] = s.padding.map(|edge| edge.unwrap_or(10.0));
    let center = view.rect.center() + vec2(left - right, top - bottom) * view.scale;
    let base = view.rect.size().min_elem() * 0.5;
    let radius = base * s.jade_outer_radius * 0.01;
    (
        center,
        radius,
        (base * s.jade_inner_radius * 0.01).min(radius),
    )
}

#[derive(Clone, Debug)]
struct JadeDatum {
    label: String,
    value: Option<u64>,
}

#[derive(Clone, Debug, Default)]
pub(super) struct JadeTransition {
    hidden: Option<u32>,
    playback: Option<bool>,
    started: [Option<f64>; 24],
    initially_settled: bool,
    data: Option<Vec<JadeDatum>>,
    held_focus: Option<usize>,
    pause_started: Option<f64>,
    paused_duration: f64,
    last_elapsed: Option<f64>,
    focus_target: Option<usize>,
    focus_started: Option<f64>,
    focus_from: [f32; 24],
    focus_weights: [f32; 24],
}

impl JadeTransition {
    pub(super) fn settled() -> Self {
        Self {
            initially_settled: true,
            ..Default::default()
        }
    }

    pub(super) fn is_animating(&self) -> bool {
        self.started.iter().any(Option::is_some) || self.focus_started.is_some()
    }

    fn advance(&mut self, hidden: u32, playback: bool, count: usize, now: f64) {
        let restart = (self.hidden.is_none() && !self.initially_settled)
            || self.playback.is_some_and(|previous| previous != playback);
        for (index, started) in self.started.iter_mut().enumerate() {
            let bit = 1_u32 << index;
            if index >= count || hidden & bit != 0 {
                *started = None;
            } else if restart || self.hidden.is_some_and(|previous| previous & bit != 0) {
                *started = Some(now);
            } else if started.is_some_and(|at| now < at || now - at >= 1.0) {
                *started = None;
            }
        }
        self.hidden = Some(hidden);
        self.playback = Some(playback);
        self.initially_settled = false;
    }

    fn progress(&self, index: usize, now: f64) -> f32 {
        let Some(started) = self.started.get(index).copied().flatten() else {
            return 1.0;
        };
        let time = (now - started).clamp(0.0, 1.0) as f32;
        if time < 0.5 {
            4.0 * time.powi(3)
        } else {
            1.0 - (-2.0 * time + 2.0).powi(3) / 2.0
        }
    }

    fn update_data(&mut self, rows: &[Row], hidden: u32, now: f64) {
        let rows = &rows[..rows.len().min(self.started.len())];
        let changed = self.data.as_ref().is_some_and(|previous| {
            previous.len() != rows.len()
                || previous.iter().zip(rows).any(|(before, row)| {
                    before.label != row.label || before.value != row.value(0).map(f64::to_bits)
                })
        });
        if self.data.is_none() || changed {
            self.data = Some(
                rows.iter()
                    .map(|row| JadeDatum {
                        label: row.label.clone(),
                        value: row.value(0).map(f64::to_bits),
                    })
                    .collect(),
            );
        }
        if changed {
            for (index, started) in self.started.iter_mut().enumerate() {
                *started = (index < rows.len() && hidden & (1_u32 << index) == 0).then_some(now);
            }
        }
    }

    fn playback_elapsed(&mut self, elapsed: f64, enabled: bool, pointer_inside: bool) -> f64 {
        if !enabled || self.last_elapsed.is_some_and(|previous| elapsed < previous) {
            self.pause_started = None;
            self.paused_duration = 0.0;
            self.held_focus = None;
        }
        self.last_elapsed = Some(elapsed);
        if !enabled {
            return elapsed;
        }
        if pointer_inside {
            let paused_at = *self.pause_started.get_or_insert(elapsed);
            (paused_at - self.paused_duration).max(0.0)
        } else {
            if let Some(paused_at) = self.pause_started.take() {
                self.paused_duration += (elapsed - paused_at).max(0.0);
            }
            (elapsed - self.paused_duration).max(0.0)
        }
    }

    fn focus(
        &mut self,
        enabled: bool,
        pointer_inside: bool,
        playback: Option<usize>,
        hovered: Option<usize>,
        hidden: u32,
        count: usize,
    ) -> Option<usize> {
        if !enabled {
            self.held_focus = None;
            return hovered;
        }
        if self
            .held_focus
            .is_some_and(|index| index >= count || (1_u32 << index) & hidden != 0)
        {
            self.held_focus = None;
        }
        if pointer_inside {
            if let Some(index) = hovered.or(self.held_focus).or(playback) {
                self.held_focus = Some(index);
            }
        } else {
            self.held_focus = playback;
        }
        self.held_focus
    }

    fn advance_focus(&mut self, target: Option<usize>, now: f64) {
        self.update_focus(now);
        if self.focus_target != target {
            self.focus_target = target;
            self.focus_from = self.focus_weights;
            self.focus_started = Some(now);
        }
    }

    fn update_focus(&mut self, now: f64) {
        let Some(started) = self.focus_started else {
            return;
        };
        let progress = if now < started {
            1.0
        } else {
            category::highlight_progress(now - started)
        };
        for (index, weight) in self.focus_weights.iter_mut().enumerate() {
            let target = if self.focus_target == Some(index) {
                1.0
            } else {
                0.0
            };
            *weight = egui::lerp(self.focus_from[index]..=target, progress);
        }
        if now < started || now - started >= 0.2 {
            self.focus_started = None;
        }
    }
}

#[cfg(test)]
#[test]
fn jade_transition_reveals_each_restored_ring_independently() {
    let mut transition = JadeTransition::default();
    transition.advance(0, false, 2, 0.0);
    assert_eq!(transition.progress(0, 0.0), 0.0);
    assert!((transition.progress(0, 0.5) - 0.5).abs() < 1e-6);
    transition.advance(0, false, 2, 1.0);
    assert!(!transition.is_animating());

    transition.advance(1, false, 2, 2.0);
    transition.advance(0, false, 2, 3.0);
    assert_eq!(transition.progress(0, 3.0), 0.0);
    assert_eq!(transition.progress(1, 3.0), 1.0);
    assert!((transition.progress(0, 3.5) - 0.5).abs() < 1e-6);
    transition.advance(0, false, 2, 4.0);
    assert!(!transition.is_animating());

    transition.advance(0, true, 2, 5.0);
    assert_eq!(transition.progress(0, 5.0), 0.0);
    assert_eq!(transition.progress(1, 5.0), 0.0);
}

#[cfg(test)]
#[test]
fn jade_carousel_holds_the_last_focus_and_pauses_its_clock() {
    let mut transition = JadeTransition::default();
    assert_eq!(transition.playback_elapsed(3.0, true, false), 3.0);
    assert_eq!(transition.focus(true, false, Some(1), None, 0, 4), Some(1));
    assert_eq!(transition.playback_elapsed(3.5, true, true), 3.5);
    assert_eq!(transition.focus(true, true, Some(1), None, 0, 4), Some(1));
    assert_eq!(transition.playback_elapsed(9.0, true, true), 3.5);
    assert_eq!(
        transition.focus(true, true, Some(1), Some(2), 0, 4),
        Some(2)
    );
    assert_eq!(transition.focus(true, true, Some(1), None, 0, 4), Some(2));
    assert_eq!(transition.playback_elapsed(10.0, true, false), 3.5);
    assert_eq!(transition.playback_elapsed(11.0, true, false), 4.5);
    assert_eq!(transition.focus(true, false, Some(1), None, 0, 4), Some(1));
    assert_eq!(transition.focus(false, true, None, None, 0, 4), None);
}

#[cfg(test)]
#[test]
fn jade_highlight_changes_smoothly_and_can_reverse() {
    let mut transition = JadeTransition::default();
    transition.advance_focus(Some(1), 0.0);
    transition.advance_focus(Some(1), 0.1);
    let midway = transition.focus_weights[1];
    assert!(midway > 0.0 && midway < 1.0);
    transition.advance_focus(Some(2), 0.1);
    assert_eq!(transition.focus_weights[1], midway);
    transition.advance_focus(Some(2), 0.31);
    assert_eq!(transition.focus_weights[1], 0.0);
    assert_eq!(transition.focus_weights[2], 1.0);
    assert!(!transition.is_animating());
}

pub(super) fn jade(view: &mut View<'_>, transition: &mut JadeTransition) {
    let s = &view.chart.style;
    let count = view.row_count().min(24);
    if count == 0 {
        return;
    }
    transition.advance(view.hidden, s.animate, count, view.unix_seconds);
    transition.update_data(&view.chart.rows, view.hidden, view.unix_seconds);
    let (start, span) = sweep(s, -PI * 1.25, PI * 1.5);
    let (center, outer, inner) = jade_frame(view);
    let available = (outer - inner) / count as f32;
    let width = if s.jade_column_width > 0.0 {
        (s.jade_column_width * view.scale).min(available)
    } else {
        available
    };
    let segment_gap = (s.segment_gap * view.scale).min(width * 0.5);
    let pointer_inside = view
        .pointer
        .is_some_and(|pointer| view.rect.contains(pointer));
    let playback_enabled = s.animate && s.category_options.is_some();
    let playback_elapsed =
        transition.playback_elapsed(view.elapsed, playback_enabled, pointer_inside);
    let playback = s
        .category_options
        .as_ref()
        .filter(|_| playback_enabled)
        .and_then(|options| {
            category::Playback::new(
                options,
                count,
                CategoryWindow::new(count, true),
                Some(playback_elapsed),
            )
            .active
        });
    let max = view
        .chart
        .rows
        .iter()
        .take(count)
        .filter_map(|row| row.value(0))
        .filter(|v| v.is_finite())
        .fold(
            s.jade_max_value.or(s.maximum).unwrap_or_default().max(1.0),
            f64::max,
        );
    let arcs = view
        .chart
        .rows
        .iter()
        .take(count)
        .enumerate()
        .map(|(i, row)| {
            let index = if s.jade_inner_to_outer {
                i
            } else {
                count - 1 - i
            };
            let track_center = inner + (index as f32 + 0.5) * available;
            let track_start = track_center - width * 0.5;
            let ring = Ring {
                center,
                inner: track_start,
                outer: (track_start + (width - segment_gap).max(2.0 * view.scale)).min(outer),
                aspect: 1.0,
                perspective: 0.0,
            };
            let value = row.value(0).filter(|v| v.is_finite()).unwrap_or_default();
            let end = start
                + span
                    * (value / max).clamp(0.0, 1.0) as f32
                    * transition.progress(i, view.unix_seconds);
            (i, row, ring, value, end, view.row_color(row, i))
        })
        .collect::<Vec<_>>();
    let hovered = arcs.iter().find_map(|(i, _, ring, _, end, _)| {
        (view.active(*i) && inside(view.pointer, *ring, start, *end)).then_some(*i)
    });
    let focused = transition.focus(
        playback_enabled,
        pointer_inside,
        playback,
        hovered,
        view.hidden,
        count,
    );
    transition.advance_focus(focused, view.unix_seconds);
    let mut tooltip = None;
    for (i, row, ring, value, end, fill) in arcs {
        if s.jade_show_track {
            let track_col = if view.is_light() {
                color(0x0f172a22)
            } else {
                color(0x29405aff)
            };
            sector(view, ring, start, start + span, track_col);
        }
        if !view.active(i) {
            continue;
        }
        let paint = if s.radial_selected_color != 0 {
            style::mix(
                fill,
                color(s.radial_selected_color),
                transition.focus_weights[i],
            )
        } else {
            fill
        };
        sector(view, ring, start, end, paint);
        if hovered == Some(i) {
            view.hit(view.painter.clip_rect(), row, 0, value);
            tooltip = view.pointer.map(|pointer| (pointer, row, value, fill));
        } else if !pointer_inside && playback == Some(i) {
            let anchor = polar(center, (ring.inner + ring.outer) * 0.5, end, 1.0);
            tooltip = Some((anchor, row, value, fill));
        }
        view.label(
            polar(center, (ring.inner + ring.outer) * 0.5, end, 1.0),
            Align2::CENTER_CENTER,
            row,
            value,
        );
    }
    if s.tooltip
        && let (Some(options), Some((anchor, row, value, fill))) =
            (s.category_options.as_ref(), tooltip)
    {
        let entry = (short(&row.label, 38), view.value(value), fill);
        category::paint_tooltip(view, options, anchor, "", vec![entry]);
    }
}

struct GaugeReading {
    value: f64,
    display_value: f64,
    pointer_fraction: f32,
    display_precision: usize,
}

fn gauge(
    view: &View<'_>,
    row: &Row,
    center: Pos2,
    radius: f32,
    fill: Color32,
    scale: Scale,
    reading: GaugeReading,
) {
    let GaugeReading {
        value,
        display_value,
        pointer_fraction,
        display_precision,
    } = reading;
    if !value.is_finite()
        || !scale.min.is_finite()
        || !scale.max.is_finite()
        || !radius.is_finite()
        || radius <= 0.0
        || !center.is_finite()
    {
        return;
    }
    let s = &view.chart.style;
    let (start, span) = sweep(s, PI * 0.75, PI * 1.5);
    let width = (s.gauge_width * view.scale).min(radius);
    let ring = Ring {
        center,
        inner: radius - width,
        outer: radius,
        aspect: 1.0,
        perspective: 0.0,
    };
    let unit = scale.unit(value);
    let active_frac = if unit.is_finite() {
        unit.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let active_end = start + span * active_frac;
    let reference_track = s
        .gauge_sections
        .is_empty()
        .then(|| view.chart.palette.get(1).copied().map(color))
        .flatten();
    let section_color_at = |t: f32| -> Color32 {
        if s.gauge_sections.is_empty() {
            return fill;
        }
        if s.gauge_gradual {
            let mut prev_t = 0.0_f32;
            let mut prev_col = color(s.gauge_sections[0].color);
            for sec in &s.gauge_sections {
                if t <= sec.stop {
                    let denom = (sec.stop - prev_t).max(1.0e-4);
                    let mix_t = ((t - prev_t) / denom).clamp(0.0, 1.0);
                    return style::mix(prev_col, color(sec.color), mix_t);
                }
                prev_t = sec.stop;
                prev_col = color(sec.color);
            }
            prev_col
        } else {
            s.gauge_sections
                .iter()
                .find(|sec| t <= sec.stop)
                .or_else(|| s.gauge_sections.last())
                .map_or(fill, |sec| color(sec.color))
        }
    };
    if let Some(track) = reference_track {
        sector(view, ring, start, start + span, track);
        if active_frac > 0.0 {
            sector(view, ring, start, active_end, fill);
        }
    } else if s.gauge_fill_by_value {
        sector(view, ring, start, start + span, fill.gamma_multiply(0.24));
        if !s.gauge_sections.is_empty() {
            let steps = if s.gauge_gradual { 32 } else { 16 };
            let draw_end = active_frac.max(0.001);
            for step in 0..steps {
                let t0 = draw_end * step as f32 / steps as f32;
                let t1 = draw_end * (step + 1) as f32 / steps as f32;
                sector(
                    view,
                    ring,
                    start + span * t0,
                    start + span * t1,
                    section_color_at((t0 + t1) * 0.5),
                );
            }
        } else {
            sector(view, ring, start, active_end, fill);
        }
    } else if !s.gauge_sections.is_empty() {
        if s.gauge_gradual {
            let steps = 32;
            for step in 0..steps {
                let t0 = step as f32 / steps as f32;
                let t1 = (step + 1) as f32 / steps as f32;
                sector(
                    view,
                    ring,
                    start + span * t0,
                    start + span * t1,
                    section_color_at((t0 + t1) * 0.5),
                );
            }
        } else {
            let mut prev = 0.0_f32;
            for sec in &s.gauge_sections {
                let stop = sec.stop.clamp(prev, 1.0);
                if stop > prev {
                    sector(
                        view,
                        ring,
                        start + span * prev,
                        start + span * stop,
                        color(sec.color),
                    );
                    prev = stop;
                }
            }
        }
    } else {
        sector(view, ring, start, start + span, fill);
    }
    if s.gauge_axis_shape == GaugeAxisShape::Round && width > 0.0 {
        let cap_r = width * 0.5;
        let mid_r = (ring.inner + ring.outer) * 0.5;
        let end_cap_angle = if s.gauge_fill_by_value && reference_track.is_none() {
            active_end
        } else {
            start + span
        };
        let end_cap_col = if s.gauge_sections.is_empty() {
            reference_track
                .filter(|_| active_frac < 1.0)
                .unwrap_or(fill)
        } else {
            section_color_at(if s.gauge_fill_by_value {
                active_frac
            } else {
                1.0
            })
        };
        let start_cap_col = if s.gauge_sections.is_empty() {
            reference_track
                .filter(|_| active_frac <= 0.0)
                .unwrap_or(fill)
        } else {
            section_color_at(0.0)
        };
        view.painter
            .circle_filled(polar(center, mid_r, start, 1.0), cap_r, start_cap_col);
        view.painter
            .circle_filled(polar(center, mid_r, end_cap_angle, 1.0), cap_r, end_cap_col);
    }
    if s.gauge_ticks || s.gauge_show_scale {
        let span_values = scale.max - scale.min;
        let step = f64::from(s.gauge_scale_step);
        let intervals = span_values / step;
        // The wire format stores an interval width as f32, so suppress rounding
        // noise before rounding up to the requested number of divisions.
        let count = (intervals - intervals.abs() * 1.0e-6)
            .ceil()
            .clamp(1.0, 100.0) as usize;
        let tick = Stroke::new(
            s.gauge_tick_width * view.scale,
            style::color_or(s.gauge_tick_color, view.foreground),
        );
        let length = (s.gauge_tick_length * view.scale).min(radius * 0.45);
        let ext = s.ext();
        if s.gauge_ticks && width > 0.0 {
            let burst_w = if ext.gauge_burst_width > 0.0 {
                ext.gauge_burst_width * view.scale
            } else {
                tick.width
            };
            let burst_len = if ext.gauge_burst_length > 0.0 {
                (ext.gauge_burst_length * view.scale).min(radius * 0.45)
            } else {
                width
            };
            let burst_tick = Stroke::new(burst_w, tick.color);
            for index in 1..count * 5 {
                if index % 5 == 0 {
                    continue;
                }
                let angle = start + span * index as f32 / (count * 5) as f32;
                view.painter.line_segment(
                    [
                        polar(center, (radius - view.scale).max(0.0), angle, 1.0),
                        polar(center, (radius - burst_len).max(0.0), angle, 1.0),
                    ],
                    burst_tick,
                );
            }
        }
        let mut scale_buf = String::with_capacity(24);
        for i in 0..=count {
            let fraction = i as f64 / count as f64;
            let angle = start + fraction as f32 * span;
            if s.gauge_ticks {
                view.painter.line_segment(
                    [
                        polar(center, (radius - view.scale).max(0.0), angle, 1.0),
                        polar(center, radius - length, angle, 1.0),
                    ],
                    tick,
                );
            }
            if s.gauge_show_scale {
                let label_radius = (radius - length - s.gauge_scale_offset * view.scale).max(0.0);
                scale_buf.clear();
                if s.gauge_scale_percent {
                    style::push_number(
                        &mut scale_buf,
                        fraction * 100.0,
                        s.gauge_scale_decimals,
                        ext.gauge_scale_pad_zeros,
                    );
                    scale_buf.push('%');
                } else {
                    style::push_number(
                        &mut scale_buf,
                        scale.value(fraction),
                        s.gauge_scale_decimals,
                        ext.gauge_scale_pad_zeros,
                    );
                }
                let scale_ink = if ext.gauge_scale_color_follow {
                    section_color_at(fraction as f32)
                } else {
                    style::color_or(s.gauge_scale_font_color, view.foreground)
                };
                style::text(
                    &view.painter,
                    polar(center, label_radius, angle, 1.0),
                    Align2::CENTER_CENTER,
                    &scale_buf,
                    s.gauge_scale_font_size * view.scale,
                    scale_ink,
                    0.0,
                );
            }
        }
    }
    if s.gauge_show_pointer {
        let angle = start + span * pointer_fraction;
        let ptr_len = radius * s.gauge_pointer_length * 0.01;
        let tip = polar(center, ptr_len, angle, 1.0);
        let width = s.gauge_pointer_width * view.scale;
        let ink = style::color_or(s.gauge_pointer_color, fill);
        match s.gauge_pointer_type {
            GaugePointerType::Image => {
                if let Some(&(tex_id, _)) = view
                    .textures
                    .and_then(|t| t.get(&s.gauge_pointer_image_key))
                {
                    let img_center = polar(center, ptr_len * 0.45, angle, 1.0);
                    draw_rotated_image(
                        &view.painter,
                        tex_id,
                        img_center,
                        vec2(ptr_len, width.max(6.0 * view.scale)),
                        angle,
                        Color32::WHITE,
                    );
                } else {
                    view.painter
                        .line_segment([center, tip], Stroke::new(width, ink));
                }
            }
            GaugePointerType::Line => {
                view.painter
                    .line_segment([center, tip], Stroke::new(width, ink));
            }
            _ => {
                let base_r = (width * 0.75).max(2.0 * view.scale);
                let tail = polar(center, base_r * 1.4, angle + PI, 1.0);
                let left = polar(center, base_r, angle + FRAC_PI_2, 1.0);
                let right = polar(center, base_r, angle - FRAC_PI_2, 1.0);
                view.painter.add(Shape::convex_polygon(
                    vec![tip, left, tail, right],
                    ink,
                    Stroke::NONE,
                ));
            }
        }
        if s.gauge_pointer_cap {
            view.painter.circle_filled(
                center,
                s.gauge_pointer_radius * view.scale * 0.5,
                style::color_or(s.gauge_pointer_cap_color, fill),
            );
        }
    }
    let ext = s.ext();
    let mut gauge_buf = String::with_capacity(32);
    if s.gauge_show_percent {
        let pct_dec = ext.gauge_percent_decimals.unwrap_or(s.gauge_scale_decimals);
        gauge_buf.clear();
        style::push_number(
            &mut gauge_buf,
            f64::from(scale.unit(value) * 100.0),
            pct_dec,
            ext.gauge_percent_pad_zeros,
        );
        gauge_buf.push('%');
        style::text(
            &view.painter,
            center + vec2(0.0, radius * 0.34),
            Align2::CENTER_CENTER,
            &gauge_buf,
            s.gauge_percent_font_size * view.scale,
            style::color_or(
                ext.gauge_percent_color,
                style::color_or(s.gauge_value_color, view.foreground),
            ),
            0.0,
        );
    }
    if s.gauge_show_name {
        let y = radius * if s.gauge_name_above { 0.30 } else { 0.55 }
            + s.gauge_name_offset * view.scale;
        let name = if ext.gauge_custom_name.is_empty() {
            super::short_cow(&row.label, 20)
        } else {
            super::short_cow(&ext.gauge_custom_name, 24)
        };
        style::text(
            &view.painter,
            center + vec2(0.0, y),
            Align2::CENTER_CENTER,
            &name,
            s.gauge_name_size * view.scale,
            style::color_or(s.gauge_name_color, view.foreground),
            0.0,
        );
    }
    if s.gauge_show_value {
        let y = s.gauge_value_offset.map_or_else(
            || {
                if s.gauge_name_above {
                    radius * 0.60
                } else {
                    20.0 * view.scale
                }
            },
            |offset| offset * view.scale,
        );
        gauge_buf.clear();
        gauge_buf.push_str(&ext.gauge_value_prefix);
        style::push_number(
            &mut gauge_buf,
            display_value,
            display_precision,
            s.label_pad_zeros,
        );
        gauge_buf.push_str(&s.unit);
        let ink = style::color_or(s.gauge_value_color, view.foreground);
        let font = s.gauge_value_font_size * view.scale;
        style::text(
            &view.painter,
            center + vec2(0.0, y),
            Align2::CENTER_CENTER,
            &gauge_buf,
            font,
            ink,
            0.0,
        );
        if s.gauge_value_bold {
            style::text(
                &view.painter,
                center + vec2(0.45 * view.scale, y),
                Align2::CENTER_CENTER,
                &gauge_buf,
                font,
                ink,
                0.0,
            );
        }
    }
}

#[cfg(test)]
mod chart3d_tests {
    use crate::chart_generated::ChartFont;
    use crate::model::ColorCondition;
    use crate::paint::{ChartInteraction, ChartPointer, ChartTime, draw_interactive};
    use crate::{
        AxisValueFormat, Chart, ChartLayout, ColorConditionOp, LabelPosition, Row, Series, Style,
    };
    use egui::{Color32, Pos2, Rect, Shape, vec2};

    fn render_with_interaction(
        chart: &Chart,
        interaction: &mut ChartInteraction,
    ) -> Vec<egui::epaint::ClippedShape> {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(480.0, 320.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        draw_interactive(
            &painter,
            chart,
            rect,
            ChartPointer::default(),
            interaction,
            ChartTime {
                elapsed: 0.0,
                unix_seconds: 0.0,
            },
            None,
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        frame.shapes
    }

    fn render_chart(chart: &Chart) -> Vec<egui::epaint::ClippedShape> {
        render_with_interaction(chart, &mut ChartInteraction::default())
    }

    fn sample_rows() -> Vec<Row> {
        vec![
            Row {
                label: "第一季度".into(),
                values: vec![Some(30.0), Some(10.0)],
                ..Row::default()
            },
            Row {
                label: "第二季度".into(),
                values: vec![Some(50.0), Some(20.0)],
                ..Row::default()
            },
            Row {
                label: "第三季度".into(),
                values: vec![Some(20.0), Some(30.0)],
                ..Row::default()
            },
        ]
    }

    #[test]
    fn sunburst_labels_respect_template_angle_and_font_without_changing_categories() {
        use crate::chart_generated::ChartFont;

        let mut chart = Chart {
            layout: ChartLayout::Sunburst,
            rows: vec![
                Row {
                    label: "Wide".into(),
                    render_label: Some("Wide=3".into()),
                    values: vec![Some(3.0)],
                    ..Row::default()
                },
                Row {
                    label: "Narrow".into(),
                    values: vec![Some(1.0)],
                    ..Row::default()
                },
            ],
            style: Style {
                labels: true,
                animate: false,
                label_font: ChartFont::Monospace,
                sunburst_min_label_angle: 100.0,
                ..Style::default()
            },
            ..Chart::default()
        };
        let text = |chart: &Chart| {
            render_chart(chart)
                .into_iter()
                .filter_map(|shape| match shape.shape {
                    Shape::Text(text) => Some((
                        text.galley.job.text.clone(),
                        text.galley.job.sections[0].format.font_id.family.clone(),
                    )),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let visible = text(&chart);
        assert!(visible.iter().any(|(value, family)| {
            value == "Wide=3" && *family == egui::FontFamily::Monospace
        }));
        assert!(!visible.iter().any(|(value, _)| value == "Narrow"));
        assert_eq!(chart.rows[0].label, "Wide");

        chart.style.sunburst_min_label_angle = 90.0;
        assert!(text(&chart).iter().any(|(value, _)| value == "Narrow"));
        chart.rows[0].render_label = Some(String::new());
        assert!(!text(&chart).iter().any(|(value, _)| value == "Wide"));
        chart.rows[0].render_label = None;
        assert!(text(&chart).iter().any(|(value, _)| value == "Wide"));
    }

    #[test]
    fn sunburst_labels_are_drawn_after_all_sectors() {
        let chart = Chart {
            layout: ChartLayout::Sunburst,
            rows: vec![
                Row {
                    label: "A long parent label".into(),
                    children: vec![Row {
                        label: "A child label".into(),
                        values: vec![Some(2.0)],
                        ..Row::default()
                    }],
                    ..Row::default()
                },
                Row {
                    label: "A second root".into(),
                    values: vec![Some(1.0)],
                    ..Row::default()
                },
            ],
            style: Style {
                labels: true,
                legend: false,
                animate: false,
                ..Style::default()
            },
            ..Chart::default()
        };
        let shapes = render_chart(&chart);
        let first_label = shapes
            .iter()
            .position(|shape| matches!(shape.shape, Shape::Text(_)))
            .expect("sunburst labels should be visible");
        let sectors = shapes
            .iter()
            .enumerate()
            .filter(|(_, shape)| matches!(shape.shape, Shape::Mesh(_)))
            .map(|(index, _)| index)
            .collect::<Vec<_>>();
        assert!(
            sectors.len() >= 3,
            "the nested chart should draw its sectors"
        );
        assert!(sectors.into_iter().all(|index| index < first_label));
    }

    #[test]
    fn rose_3d_thickness_raises_and_enlarges_the_top_without_moving_the_base() {
        for layout in [ChartLayout::Rose3d, ChartLayout::RoseDonut3d] {
            let mut chart = Chart {
                layout,
                rows: sample_rows(),
                style: Style {
                    labels: false,
                    animate: false,
                    pie_3d_depth: 10.0,
                    pie_3d_tilt: 45.0,
                    pie_size: 96.0,
                    inner_radius: 0.5,
                    pie_3d_inner_multiple: 6.0,
                    ..Style::default()
                },
                ..Chart::default()
            };
            let mesh_bounds = |chart: &Chart| {
                let mut bounds = Rect::NOTHING;
                for shape in render_chart(chart) {
                    if let Shape::Mesh(mesh) = shape.shape {
                        for vertex in &mesh.vertices {
                            bounds.extend_with(vertex.pos);
                        }
                    }
                }
                bounds
            };
            let normal = mesh_bounds(&chart);
            chart.style.pie_3d_depth = 0.0;
            let flat = mesh_bounds(&chart);
            chart.style.pie_3d_depth = 50.0;
            let thick = mesh_bounds(&chart);
            chart.style.pie_3d_depth = 100.0;
            let beyond_limit = mesh_bounds(&chart);
            assert!(
                flat.top() > normal.top(),
                "zero depth should lower the top: {layout:?}"
            );
            assert!(
                thick.top() < normal.top(),
                "top plane should rise: {layout:?}"
            );
            assert!(
                thick.width() > normal.width(),
                "top plane should grow: {layout:?}"
            );
            assert!(
                (thick.bottom() - normal.bottom()).abs() < 5.0,
                "base moved for {layout:?}: {normal:?} -> {thick:?}"
            );
            assert_eq!(
                thick, beyond_limit,
                "reference thickness saturates: {layout:?}"
            );
        }
    }

    #[test]
    fn all_six_3d_chart_presets_render_geometry_and_labels() {
        for layout in [
            ChartLayout::Columns3d,
            ChartLayout::StackedColumns3d,
            ChartLayout::Pie3d,
            ChartLayout::Donut3d,
            ChartLayout::Rose3d,
            ChartLayout::RoseDonut3d,
        ] {
            let chart = Chart {
                layout,
                rows: sample_rows(),
                series: vec![
                    Series {
                        label: "系列1".into(),
                        color: 0x1087_e4ff,
                        ..Series::default()
                    },
                    Series {
                        label: "系列2".into(),
                        color: 0xb4cb_ebff,
                        ..Series::default()
                    },
                ],
                palette: vec![0x1087_e4ff, 0xb4cb_ebff, 0xbbf4_83ff],
                style: Style {
                    labels: true,
                    label_show_name: true,
                    label_show_value: true,
                    label_position: LabelPosition::Outside,
                    ..Style::default()
                },
                ticks: Vec::new(),
            };
            let shapes = render_chart(&chart);
            assert!(
                !shapes.is_empty(),
                "expected rendered shapes for 3D preset {layout:?}"
            );
            assert!(
                shapes.iter().any(|s| matches!(s.shape, Shape::Text(_))),
                "expected label text shapes for 3D preset {layout:?}"
            );
        }
    }

    #[test]
    fn projected_slices_apply_matched_color_conditions() {
        for layout in [
            ChartLayout::Pie3d,
            ChartLayout::Donut3d,
            ChartLayout::Rose3d,
            ChartLayout::RoseDonut3d,
        ] {
            let mut chart = Chart {
                layout,
                rows: sample_rows(),
                series: vec![Series::default()],
                palette: vec![0x1087_e4ff, 0xb4cb_ebff, 0xbbf4_83ff],
                style: Style {
                    color_conditions: vec![ColorCondition {
                        series: 0,
                        op: ColorConditionOp::Gt,
                        value: 40.0,
                        max_value: 0.0,
                        color: 0xf020_30ff,
                        border_color: 0,
                        matched_rows: Vec::new(),
                    }],
                    ..Style::default()
                },
                ticks: Vec::new(),
            };
            let shapes = render_chart(&chart);
            let colors = shapes.iter().filter_map(|item| match &item.shape {
                Shape::Mesh(mesh) => Some(mesh.vertices.iter().map(|vertex| vertex.color)),
                _ => None,
            });
            let colors: Vec<Color32> = colors.flatten().collect();
            assert!(
                colors.contains(&Color32::from_rgb(0xf0, 0x20, 0x30)),
                "matched slice did not use its condition color for {layout:?}"
            );
            assert!(
                colors.contains(&Color32::from_rgb(0x10, 0x87, 0xe4)),
                "unmatched slice lost its palette color for {layout:?}"
            );
            assert!(
                !colors.contains(&Color32::from_rgb(0xb4, 0xcb, 0xeb)),
                "matched slice retained its original palette color for {layout:?}"
            );
            assert!(
                colors.contains(&Color32::from_rgb(0xf0, 0x20, 0x30).gamma_multiply(0.79)),
                "matched slice side did not use its condition color for {layout:?}"
            );

            chart.style.color_conditions[0].matched_rows = vec![0];
            let shapes = render_chart(&chart);
            let colors: Vec<_> = shapes
                .iter()
                .filter_map(|item| match &item.shape {
                    Shape::Mesh(mesh) => Some(mesh.vertices.iter().map(|vertex| vertex.color)),
                    _ => None,
                })
                .flatten()
                .collect();
            assert!(
                !colors.contains(&Color32::from_rgb(0x10, 0x87, 0xe4))
                    && colors.contains(&Color32::from_rgb(0xb4, 0xcb, 0xeb)),
                "row-index matching did not select only the first slice for {layout:?}"
            );

            let mut interaction = ChartInteraction::default();
            interaction.pie3d.selected_row = Some(0);
            interaction.pie3d.uplift = vec![1.0, 0.0, 0.0];
            let shapes = render_with_interaction(&chart, &mut interaction);
            let red = Color32::from_rgb(0xf0, 0x20, 0x30);
            assert_eq!(interaction.pie3d.selected_row, Some(0));
            assert_eq!(interaction.pie3d.uplift[0], 1.0);
            assert!(
                shapes.iter().any(|item| matches!(
                    &item.shape,
                    Shape::Mesh(mesh) if mesh.vertices.iter().any(|vertex| vertex.color == red)
                )),
                "lifted slice lost its condition color for {layout:?}"
            );
            if layout != ChartLayout::RoseDonut3d {
                assert!(
                    shapes.iter().any(|item| matches!(
                        &item.shape,
                        Shape::Mesh(mesh) if mesh.vertices.iter().any(|vertex|
                            vertex.color == red.gamma_multiply(0.73))
                    )),
                    "lifted slice wall lost its condition color for {layout:?}"
                );
            }
        }
    }

    #[test]
    fn projected_labels_keep_name_and_value_styles_independent() {
        let mut chart = Chart {
            layout: ChartLayout::Rose3d,
            rows: vec![Row {
                label: "Copper".into(),
                values: vec![Some(60.0)],
                ..Row::default()
            }],
            series: vec![Series::default()],
            palette: vec![0x1087_e4ff],
            style: Style {
                labels: true,
                label_show_name: true,
                label_show_value: true,
                label_multiline: true,
                label_position: LabelPosition::Outside,
                label_font_size: 16.0,
                label_color: 0xa9b1_c9ff,
                pie3d_label_name_size: 12.0,
                pie3d_label_name_color: 0xff00_00ff,
                pie3d_label_name_font: ChartFont::Monospace,
                ..Style::default()
            },
            ticks: Vec::new(),
        };
        let shapes = render_chart(&chart);
        let leader_color = egui::Color32::from_rgb(16, 135, 228).gamma_multiply(0.5);
        assert!(shapes.iter().any(|shape| matches!(
            &shape.shape,
            Shape::LineSegment { stroke, .. } if stroke.color == leader_color
        )));
        let label = shapes
            .iter()
            .find_map(|shape| match &shape.shape {
                Shape::Text(text) if text.galley.job.text == "Copper\n60" => Some(text),
                _ => None,
            })
            .expect("3D rose name and value label");
        let sections = &label.galley.job.sections;
        assert_eq!(sections[0].format.color, egui::Color32::RED);
        assert_eq!(
            sections[0].format.font_id.family,
            egui::FontFamily::Monospace
        );
        let value = sections.last().expect("value style");
        assert_eq!(value.format.font_id.family, egui::FontFamily::Proportional);
        assert!(
            (sections[0].format.font_id.size / value.format.font_id.size - 12.0 / 16.0).abs()
                < 0.001
        );
        assert_eq!(value.format.color, egui::Color32::from_rgb(169, 177, 201));

        chart.style.label_position = LabelPosition::Inside;
        let inside_shapes = render_chart(&chart);
        let inside_label = inside_shapes
            .iter()
            .find_map(|shape| match &shape.shape {
                Shape::Text(text) if text.galley.job.text == "Copper\n60" => Some(text),
                _ => None,
            })
            .expect("3D rose inside label");
        assert_eq!(
            inside_label.galley.job.sections[0].format.font_id.family,
            egui::FontFamily::Monospace
        );
        assert_eq!(
            inside_label
                .galley
                .job
                .sections
                .last()
                .expect("value style")
                .format
                .font_id
                .family,
            egui::FontFamily::Proportional
        );
    }

    #[test]
    fn pie3d_outside_label_honors_leader_lengths_and_shape_spacing() {
        let mut chart = Chart {
            layout: ChartLayout::Pie3d,
            rows: vec![
                Row {
                    label: "A".into(),
                    values: vec![Some(130.0)],
                    ..Row::default()
                },
                Row {
                    label: "B".into(),
                    values: vec![Some(298.0)],
                    ..Row::default()
                },
            ],
            series: vec![Series::default()],
            palette: vec![0x1087_e4ff, 0x47c5_eeff],
            style: Style {
                ref_width: 480.0,
                ref_height: 320.0,
                pie_size: 75.0,
                pie_3d_tilt: 45.0,
                labels: true,
                label_show_name: true,
                label_show_value: true,
                label_multiline: true,
                label_position: LabelPosition::Outside,
                label_font_size: 16.0,
                pie3d_label_name_size: 12.0,
                pie_3d_label_line_1: 0.0,
                pie_3d_label_line_2: 0.0,
                label_spacing: 0.0,
                ..Style::default()
            },
            ticks: Vec::new(),
        };
        let label_position = |chart: &Chart, text: &str| {
            render_chart(chart)
                .into_iter()
                .find_map(|shape| match shape.shape {
                    Shape::Text(label) if label.galley.job.text == text => Some(label.pos),
                    _ => None,
                })
                .expect("expected 3D pie label")
        };
        let right = label_position(&chart, "A\n130");
        let left = label_position(&chart, "B\n298");
        chart.style.label_spacing = 10.0;
        let spaced_right = label_position(&chart, "A\n130");
        let spaced_left = label_position(&chart, "B\n298");
        assert!((spaced_right.x - right.x - 10.0).abs() < 0.01);
        assert!((spaced_left.x - left.x + 10.0).abs() < 0.01);

        chart.style.pie_3d_label_line_2 = 50.0;
        let extended_right = label_position(&chart, "A\n130");
        assert!((extended_right.x - spaced_right.x - 50.0).abs() < 0.01);

        chart.style.pie_3d_label_line_1 = 10.0;
        let first_segment_right = label_position(&chart, "A\n130");
        assert!((first_segment_right.x - extended_right.x - 5.0).abs() < 0.01);
        assert!((first_segment_right.y - extended_right.y + 8.660_254).abs() < 0.01);

        let shapes = render_chart(&chart);
        let label = shapes
            .iter()
            .find_map(|shape| match &shape.shape {
                Shape::Text(label) if label.galley.job.text == "B\n298" => Some(label),
                _ => None,
            })
            .expect("left-side 3D pie label");
        let line_color = egui::Color32::from_rgb(71, 197, 238).gamma_multiply(0.5);
        let tip_x = shapes
            .iter()
            .filter_map(|shape| match &shape.shape {
                Shape::LineSegment { points, stroke }
                    if stroke.color == line_color && (points[0].y - points[1].y).abs() < 0.01 =>
                {
                    Some(points[0].x.min(points[1].x))
                }
                _ => None,
            })
            .next()
            .expect("left-side leader line");
        assert!((label.pos.x + label.galley.rect.max.x - tip_x).abs() < 0.01);
    }

    #[test]
    fn donut3d_label_distance_scales_both_axes_and_leader_lengths() {
        let mut chart = Chart {
            layout: ChartLayout::Donut3d,
            rows: vec![
                Row {
                    label: "A".into(),
                    values: vec![Some(130.0)],
                    ..Row::default()
                },
                Row {
                    label: "B".into(),
                    values: vec![Some(298.0)],
                    ..Row::default()
                },
            ],
            series: vec![Series::default()],
            palette: vec![0x1087_e4ff, 0x47c5_eeff],
            style: Style {
                ref_width: 480.0,
                ref_height: 320.0,
                pie_size: 75.0,
                inner_radius: 0.3,
                pie_3d_tilt: 45.0,
                labels: true,
                label_show_name: true,
                label_show_value: true,
                label_multiline: true,
                label_position: LabelPosition::Outside,
                label_font_size: 16.0,
                pie3d_label_name_size: 12.0,
                pie_3d_center_dist: 0.0,
                pie_3d_label_line_1: 0.0,
                pie_3d_label_line_2: 0.0,
                label_spacing: 0.0,
                ..Style::default()
            },
            ticks: Vec::new(),
        };
        let position = |chart: &Chart| {
            render_chart(chart)
                .into_iter()
                .find_map(|shape| match shape.shape {
                    Shape::Text(label) if label.galley.job.text == "A\n130" => Some(label.pos),
                    _ => None,
                })
                .expect("expected 3D donut label")
        };

        let center = position(&chart);
        chart.style.pie_3d_center_dist = 50.0;
        let edge = position(&chart);
        chart.style.pie_3d_center_dist = 100.0;
        let outside = position(&chart);
        assert!((outside.x - center.x - 2.0 * (edge.x - center.x)).abs() < 0.01);
        assert!((outside.y - center.y - 2.0 * (edge.y - center.y)).abs() < 0.01);
        assert!((edge.x - center.x).abs() > 1.0 && (edge.y - center.y).abs() > 1.0);
        let middle = -std::f32::consts::FRAC_PI_2 + std::f32::consts::PI * 130.0 / 428.0;
        assert!((outside.x - center.x - 160.0 * middle.cos()).abs() < 0.01);
        assert!(
            (outside.y - center.y - 160.0 * middle.sin() * 45.0_f32.to_radians().sin()).abs()
                < 0.01
        );

        chart.style.pie_3d_center_dist = 50.0;
        chart.style.inner_radius = 0.6;
        let wider_ring = position(&chart);
        assert!((wider_ring.x - edge.x).abs() < 0.01 && (wider_ring.y - edge.y).abs() < 0.01);
        chart.style.pie_3d_tilt = 30.0;
        let tilted = position(&chart);
        assert!((tilted.x - edge.x).abs() < 0.01);
        assert!(
            (tilted.y
                - center.y
                - (edge.y - center.y) * 30.0_f32.to_radians().sin() / 45.0_f32.to_radians().sin())
            .abs()
                < 0.01
        );
        chart.style.pie_3d_tilt = 45.0;
        chart.style.pie_3d_label_line_1 = 10.0;
        let first_segment = position(&chart);
        assert!((first_segment.x - edge.x - 5.0).abs() < 0.01);
        assert!((first_segment.y - edge.y + 8.660_254).abs() < 0.01);
        chart.style.pie_3d_label_line_2 = 50.0;
        chart.style.label_spacing = 10.0;
        let extended = position(&chart);
        assert!((extended.x - first_segment.x - 60.0).abs() < 0.01);
    }

    #[test]
    fn three_dimensional_pie_clicks_keep_switch_and_clear_the_raised_slice() {
        for (layout, distance) in [
            (ChartLayout::Pie3d, 60.0),
            (ChartLayout::Donut3d, 60.0),
            (ChartLayout::Rose3d, 60.0),
            (ChartLayout::RoseDonut3d, 45.0),
        ] {
            let chart = Chart {
                layout,
                rows: vec![
                    Row {
                        label: "A".into(),
                        values: vec![Some(130.0)],
                        ..Row::default()
                    },
                    Row {
                        label: "B".into(),
                        values: vec![Some(95.0)],
                        ..Row::default()
                    },
                ],
                series: vec![Series::default()],
                palette: vec![0x1087_e4ff, 0xea81_46ff],
                style: Style {
                    ref_width: 480.0,
                    ref_height: 320.0,
                    pie_size: 75.0,
                    inner_radius: 0.3,
                    pie_3d_tilt: 45.0,
                    pie_3d_uplift_angle: 45.0,
                    pie_3d_uplift_height: 30.0,
                    pie_3d_inner_multiple: 6.0,
                    labels: false,
                    legend: false,
                    tooltip: false,
                    animate: false,
                    ..Style::default()
                },
                ticks: Vec::new(),
            };
            let ctx = egui::Context::default();
            let rect = Rect::from_min_size(Pos2::ZERO, vec2(480.0, 320.0));
            let mut interaction = ChartInteraction::default();
            let mut render = |pointer, pressed, time| {
                ctx.begin_pass(egui::RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                });
                draw_interactive(
                    &ctx.layer_painter(egui::LayerId::background()),
                    &chart,
                    rect,
                    ChartPointer {
                        position: pointer,
                        pressed,
                        ..Default::default()
                    },
                    &mut interaction,
                    ChartTime {
                        elapsed: time,
                        unix_seconds: time,
                    },
                    None,
                );
                let mut frame = ctx.end_pass();
                frame.textures_delta.clear();
                [
                    egui::Color32::from_rgb(16, 135, 228),
                    egui::Color32::from_rgb(234, 129, 70),
                ]
                .map(|fill| {
                    frame
                        .shapes
                        .iter()
                        .filter_map(|shape| match &shape.shape {
                            Shape::Mesh(mesh) => Some(mesh),
                            _ => None,
                        })
                        .flat_map(|mesh| mesh.vertices.iter())
                        .filter(|vertex| vertex.color == fill)
                        .map(|vertex| vertex.pos.y)
                        .fold(f32::INFINITY, f32::min)
                })
            };
            let baseline = render(None, false, 0.0);
            let first = Some(egui::pos2(240.0 + distance, 155.0));
            let second = Some(egui::pos2(240.0 - distance, 155.0));
            let blank = Some(egui::pos2(20.0, 20.0));
            render(first, true, 1.0);
            let retained = render(blank, false, 2.0);
            assert!(
                retained[0] < baseline[0] - 1.0,
                "{layout:?}: first click, baseline={baseline:?}, retained={retained:?}"
            );
            assert!((retained[1] - baseline[1]).abs() < 0.1);
            render(second, true, 3.0);
            let switched = render(blank, false, 4.0);
            assert!((switched[0] - baseline[0]).abs() < 0.1);
            assert!(
                switched[1] < baseline[1] - 1.0,
                "{layout:?}: second click, baseline={baseline:?}, switched={switched:?}"
            );
            render(second, true, 5.0);
            let cleared = render(blank, false, 6.0);
            assert!((cleared[0] - baseline[0]).abs() < 0.1);
            assert!((cleared[1] - baseline[1]).abs() < 0.1, "{layout:?}: clear");
        }
    }

    #[test]
    fn animated_donut_holds_its_slice_over_blank_space_and_resumes_after_leaving() {
        use crate::chart_generated::{CategoryOptions, CategoryOptionsArgs};

        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let options = CategoryOptions::create(
            &mut builder,
            &CategoryOptionsArgs {
                delay: 1.0,
                scroll_duration: 2.0,
                ..Default::default()
            },
        );
        builder.finish(options, None);
        let options = flatbuffers::root::<CategoryOptions>(builder.finished_data())
            .expect("valid category options");
        let chart = Chart {
            layout: ChartLayout::Donut3d,
            rows: vec![
                Row {
                    label: "A".into(),
                    values: vec![Some(130.0)],
                    ..Row::default()
                },
                Row {
                    label: "B".into(),
                    values: vec![Some(95.0)],
                    ..Row::default()
                },
            ],
            series: vec![Series::default()],
            palette: vec![0x1087_e4ff, 0xea81_46ff],
            style: Style {
                ref_width: 400.0,
                ref_height: 260.0,
                pie_size: 75.0,
                inner_radius: 0.3,
                pie_3d_tilt: 45.0,
                pie_3d_uplift_height: 30.0,
                animate: true,
                category_options: Some(crate::model::CategoryStyle::from_wire(options)),
                ..Style::default()
            },
            ticks: Vec::new(),
        };
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        let mut interaction = ChartInteraction::default();
        let mut render = |pointer, elapsed, now| {
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            draw_interactive(
                &ctx.layer_painter(egui::LayerId::background()),
                &chart,
                rect,
                ChartPointer {
                    position: pointer,
                    ..Default::default()
                },
                &mut interaction,
                ChartTime {
                    elapsed,
                    unix_seconds: now,
                },
                None,
            );
            let mut frame = ctx.end_pass();
            frame.textures_delta.clear();
            frame
                .shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Mesh(mesh) => Some(mesh),
                    _ => None,
                })
                .flat_map(|mesh| mesh.vertices.iter())
                .filter(|vertex| vertex.color == egui::Color32::from_rgb(16, 135, 228))
                .map(|vertex| vertex.pos.y)
                .fold(f32::INFINITY, f32::min)
        };
        let baseline = render(None, 0.0, 0.0);
        let raised = render(None, 1.2, 1.0);
        assert!(raised < baseline - 5.0);
        let paused = render(Some(egui::pos2(20.0, 20.0)), 3.2, 2.0);
        assert!((paused - raised).abs() < 0.1);
        let resumed = render(None, 3.2, 3.0);
        assert!((resumed - baseline).abs() < 0.1);
    }

    #[test]
    fn pie3d_auto_align_line_spacing_percent_and_font_apply_deterministically() {
        let make_style = |auto_align: bool| Style {
            labels: true,
            label_show_name: false,
            label_show_value: true,
            label_position: LabelPosition::Outside,
            precision: 1,
            label_pad_zeros: true,
            pie3d_label_format: AxisValueFormat::Percent,
            label_font: ChartFont::Monospace,
            pie3d_label_auto_align: auto_align,
            pie3d_label_auto_line: auto_align,
            pie3d_label_auto_vertical_distance: if auto_align { 18.0 } else { 0.0 },
            pie3d_label_auto_horizontal_distance: if auto_align { 20.0 } else { 0.0 },
            ..Style::default()
        };
        let rows = vec![
            Row {
                label: "A".into(),
                values: vec![Some(25.0)],
                ..Row::default()
            },
            Row {
                label: "B".into(),
                values: vec![Some(25.0)],
                ..Row::default()
            },
            Row {
                label: "C".into(),
                values: vec![Some(50.0)],
                ..Row::default()
            },
        ];

        let unaligned_shapes = render_chart(&Chart {
            layout: ChartLayout::Pie3d,
            rows: rows.clone(),
            series: vec![Series::default()],
            palette: vec![0x1087_e4ff, 0xb4cb_ebff, 0xbbf4_83ff],
            style: make_style(false),
            ticks: Vec::new(),
        });

        let texts: Vec<_> = unaligned_shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) => Some((
                    t.galley.job.text.clone(),
                    t.galley.job.sections[0].format.font_id.family.clone(),
                )),
                _ => None,
            })
            .collect();
        assert!(texts.iter().any(|(txt, _)| txt == "25.0%"));
        assert!(texts.iter().any(|(txt, _)| txt == "50.0%"));
        assert!(
            texts
                .iter()
                .all(|(_, fam)| *fam == egui::FontFamily::Monospace),
            "expected Monospace font family, got {texts:?}"
        );

        let aligned_shapes = render_chart(&Chart {
            layout: ChartLayout::Pie3d,
            rows,
            series: vec![Series::default()],
            palette: vec![0x1087_e4ff, 0xb4cb_ebff, 0xbbf4_83ff],
            style: make_style(true),
            ticks: Vec::new(),
        });
        let right_xs: Vec<f32> = aligned_shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) if t.pos.x > 240.0 => Some(t.pos.x),
                _ => None,
            })
            .collect();
        assert!(
            right_xs.len() >= 2 && right_xs.windows(2).all(|w| (w[0] - w[1]).abs() < 0.5),
            "auto-aligned right-side labels should share x column: {right_xs:?}"
        );

        // Columns3d percent formatting
        let bar_shapes = render_chart(&Chart {
            layout: ChartLayout::Columns3d,
            rows: vec![
                Row {
                    label: "R1".into(),
                    values: vec![Some(25.0)],
                    ..Row::default()
                },
                Row {
                    label: "R2".into(),
                    values: vec![Some(75.0)],
                    ..Row::default()
                },
            ],
            series: vec![Series::default()],
            palette: vec![0x1087_e4ff],
            style: Style {
                labels: true,
                label_show_name: false,
                label_show_value: true,
                precision: 0,
                label_format: AxisValueFormat::Percent,
                ..Style::default()
            },
            ticks: Vec::new(),
        });
        let bar_texts: Vec<String> = bar_shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) => Some(t.galley.job.text.clone()),
                _ => None,
            })
            .collect();
        assert!(bar_texts.contains(&"25%".to_owned()));
        assert!(bar_texts.contains(&"75%".to_owned()));
    }

    #[test]
    fn pie3d_negative_auto_distances_stay_ordered_and_on_own_side() {
        let rows = vec![
            Row {
                label: "A".into(),
                values: vec![Some(10.0)],
                ..Row::default()
            },
            Row {
                label: "B".into(),
                values: vec![Some(10.0)],
                ..Row::default()
            },
            Row {
                label: "C".into(),
                values: vec![Some(80.0)],
                ..Row::default()
            },
        ];
        let shapes = render_chart(&Chart {
            layout: ChartLayout::Pie3d,
            rows,
            series: vec![Series::default()],
            palette: vec![0x1087_e4ff, 0xb4cb_ebff, 0xbbf4_83ff],
            style: Style {
                labels: true,
                label_show_name: true,
                label_show_value: true,
                label_multiline: false,
                label_position: LabelPosition::Outside,
                precision: 0,
                pie3d_label_auto_align: true,
                pie3d_label_auto_line: true,
                pie3d_label_auto_vertical_distance: -200.0,
                pie3d_label_auto_horizontal_distance: -200.0,
                ..Style::default()
            },
            ticks: Vec::new(),
        });
        let center_x = 240.0_f32;
        let labels: Vec<(String, Pos2)> = shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) => Some((t.galley.job.text.clone(), t.pos)),
                _ => None,
            })
            .collect();
        let a = labels
            .iter()
            .find(|(txt, _)| txt.starts_with('A'))
            .expect("right label A");
        let b = labels
            .iter()
            .find(|(txt, _)| txt.starts_with('B'))
            .expect("right label B");
        let c = labels
            .iter()
            .find(|(txt, _)| txt.starts_with('C'))
            .expect("left label C");

        assert!(
            a.1.x >= center_x && b.1.x >= center_x,
            "right-side labels must stay >= center_x ({center_x}): A={a:?}, B={b:?}"
        );
        assert!(
            c.1.x <= center_x,
            "left-side label must stay <= center_x ({center_x}): C={c:?}"
        );
        let mut right_ys = [a.1.y, b.1.y];
        right_ys.sort_by(f32::total_cmp);
        assert!(
            right_ys[1] - right_ys[0] >= 3.0,
            "negative vertical distance must still preserve positive label separation: {right_ys:?}"
        );
    }

    #[test]
    fn pie3d_translucent_slab_calibrates_transmittance_skips_zero_alpha_and_preserves_follow_color()
    {
        assert_eq!(
            super::pie3d_slab_colors(Color32::TRANSPARENT, false),
            (
                Color32::TRANSPARENT,
                Color32::TRANSPARENT,
                Color32::TRANSPARENT
            )
        );
        let half_blue = Color32::from_rgba_unmultiplied(0x10, 0x87, 0xe4, 0x80);
        let (bot, side, top) = super::pie3d_slab_colors(half_blue, false);
        let a_surf = top.a();
        assert!(
            a_surf > 0x80 && a_surf < 255,
            "expected calibrated two-face surface alpha in (128, 255), got {a_surf}"
        );
        assert_eq!(bot.a(), a_surf);
        assert_eq!(side.a(), a_surf);

        let opaque_blue = Color32::from_rgb(0x10, 0x87, 0xe4);
        assert_eq!(super::pie3d_slab_colors(opaque_blue, false).2, opaque_blue);
        assert_eq!(super::pie3d_follow_color(half_blue), half_blue);
        assert_ne!(super::pie3d_follow_color(opaque_blue), opaque_blue);

        let build = |palette| Chart {
            layout: ChartLayout::Pie3d,
            rows: sample_rows(),
            series: vec![Series::default()],
            palette,
            style: Style::default(),
            ticks: Vec::new(),
        };
        let zero_shapes = render_chart(&build(vec![0x1087_e400, 0xb4cb_eb00, 0xbbf4_8300]));
        assert_eq!(
            zero_shapes
                .iter()
                .filter(|s| matches!(s.shape, Shape::Mesh(_)))
                .count(),
            0,
            "zero-alpha 3D pie slices should emit no meshes"
        );

        let half_shapes = render_chart(&build(vec![0x1087_e480, 0xb4cb_eb80, 0xbbf4_8380]));
        let opaque_shapes = render_chart(&build(vec![0x1087_e4ff, 0xb4cb_ebff, 0xbbf4_83ff]));
        let half_meshes: Vec<_> = half_shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Mesh(m) => Some(m),
                _ => None,
            })
            .collect();
        let opaque_mesh_count = opaque_shapes
            .iter()
            .filter(|s| matches!(s.shape, Shape::Mesh(_)))
            .count();
        assert!(
            half_meshes.len() > opaque_mesh_count,
            "expected translucent bottom+wall+top slabs ({}) > opaque slabs ({opaque_mesh_count})",
            half_meshes.len()
        );
        assert!(
            half_meshes
                .iter()
                .flat_map(|m| m.vertices.iter())
                .all(|v| v.color.a() > 0 && v.color.a() <= a_surf),
            "expected all translucent 3D pie vertices to have alpha in (0, {a_surf}]"
        );
        let calibrated_caps = half_meshes
            .iter()
            .filter(|m| !m.vertices.is_empty() && m.vertices.iter().all(|v| v.color.a() == a_surf))
            .count();
        assert!(
            calibrated_caps >= 6,
            "expected 3 bottom + 3 top cap meshes at calibrated a_surf={a_surf}, got {calibrated_caps}"
        );
    }

    #[test]
    fn pie3d_light_slab_and_optimize_mesh() {
        let half_blue = Color32::from_rgba_unmultiplied(0x10, 0x87, 0xe4, 0x80);
        let (_, _, dark_top) = super::pie3d_slab_colors(half_blue, false);
        let (_, _, light_top) = super::pie3d_slab_colors(half_blue, true);
        let [_, dg, db, da] = dark_top.to_srgba_unmultiplied();
        let [_, lg, lb, la] = light_top.to_srgba_unmultiplied();
        assert!(
            la < 200 && la < da,
            "expected softer light-bg slab alpha than dark ({da}), got {la}"
        );
        assert!(
            lg > dg && lb > db,
            "expected lifted light-bg transmittance G/B ([{lg},{lb}] vs [{dg},{db}])"
        );

        let build = |optimize: bool| Chart {
            layout: ChartLayout::Pie3d,
            rows: sample_rows(),
            series: vec![Series::default()],
            palette: vec![0x1087_e4ff, 0xb4cb_ebff, 0xbbf4_83ff],
            style: Style {
                theme: crate::chart_generated::ChartTheme::Light,
                extended: Some(Box::new(crate::model::ExtendedStyle {
                    pie3d_optimize_mesh: optimize,
                    ..Default::default()
                })),
                ..Style::default()
            },
            ticks: Vec::new(),
        };
        let mesh_verts = |shapes: &[egui::epaint::ClippedShape]| -> usize {
            shapes
                .iter()
                .filter_map(|s| match &s.shape {
                    Shape::Mesh(m) => Some(m.vertices.len()),
                    _ => None,
                })
                .sum()
        };
        let base_verts = mesh_verts(&render_chart(&build(false)));
        let opt_verts = mesh_verts(&render_chart(&build(true)));
        assert!(
            opt_verts > 0 && opt_verts * 100 < base_verts * 65,
            "expected pie3d_optimize_mesh to reduce vertices by >35%: opt={opt_verts}, base={base_verts}"
        );
    }

    #[test]
    fn pizza_extended_font_bold_and_italic_render() {
        let make = |bold: bool, italic: bool, font: crate::chart_generated::ChartFont| Chart {
            layout: ChartLayout::Pizza,
            rows: sample_rows(),
            series: vec![Series::default()],
            palette: vec![0x1087_e4ff, 0xb4cb_ebff, 0xbbf4_83ff],
            style: Style {
                pizza_axis_label: true,
                pizza_label_font: font,
                pizza_label_bold: bold,
                pizza_label_italic: italic,
                ..Style::default()
            },
            ticks: Vec::new(),
        };
        let plain_shapes = render_chart(&make(
            false,
            false,
            crate::chart_generated::ChartFont::default(),
        ));
        let styled_shapes = render_chart(&make(
            true,
            true,
            crate::chart_generated::ChartFont::Monospace,
        ));
        let texts: Vec<_> = styled_shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) => Some(t),
                _ => None,
            })
            .collect();
        assert!(
            texts.iter().any(|t| {
                t.galley.job.text == "第一季度"
                    && t.galley.job.sections.iter().all(|sec| {
                        sec.format.font_id.family == egui::FontFamily::Monospace
                            && sec.format.italics
                    })
            }),
            "expected Monospace italic pizza label for 第一季度"
        );
        let plain_count = plain_shapes
            .iter()
            .filter(|s| matches!(s.shape, Shape::Text(_)))
            .count();
        assert!(
            texts.len() > plain_count,
            "expected bold stroke duplication on pizza labels ({} > {plain_count})",
            texts.len()
        );
    }

    #[test]
    fn pie_rose_bg_inside_percent_and_highlight_outer_render() {
        let chart = Chart {
            layout: ChartLayout::Rose,
            rows: sample_rows(),
            series: vec![Series::default()],
            palette: vec![0x1087_e4ff, 0xb4cb_ebff, 0xbbf4_83ff],
            style: Style {
                labels: true,
                precision: 0,
                pie_label_inside_name: true,
                pie_label_inside_value: true,
                pie_highlight_width: 4.0,
                extended: Some(Box::new(crate::model::ExtendedStyle {
                    pie_rose_bg_color: 0x2244_66ff,
                    pie_highlight_outer: true,
                    pie_label_inside_percent: true,
                    pie_label_inside_decimals: Some(1),
                    pie_label_inside_pad_zeros: true,
                    pie_label_value_size_outside: 19.0,
                    ..Default::default()
                })),
                ..Style::default()
            },
            ticks: Vec::new(),
        };
        let shapes = render_chart(&chart);
        let bg_color = Color32::from_rgba_unmultiplied(0x22, 0x44, 0x66, 0xff);
        assert!(
            shapes.iter().any(|s| match &s.shape {
                Shape::Mesh(m) => m.vertices.iter().any(|v| v.color == bg_color),
                Shape::Circle(c) => c.fill == bg_color,
                _ => false,
            }),
            "expected rose background color mesh"
        );
        assert!(
            shapes.iter().any(|s| match &s.shape {
                Shape::Text(t) =>
                    t.galley.job.text.contains('%') && t.galley.job.text.contains('.'),
                _ => false,
            }),
            "expected decimal percentage text inside rose slice"
        );
    }

    #[test]
    fn radar_extended_bg_inner_radius_grid_fills_and_range_interval_render() {
        let chart = Chart {
            layout: ChartLayout::Radar,
            rows: sample_rows(),
            series: vec![Series::default(), Series::default()],
            palette: vec![0x1087_e4ff, 0xbbf4_83ff],
            style: Style {
                radar_circle: true,
                extended: Some(Box::new(crate::model::ExtendedStyle {
                    radar_bg_color: 0x1122_3388,
                    radar_inner_radius: 0.25,
                    radar_grid_width: 2.0,
                    radar_grid_dash: 4.0,
                    radar_grid_colors: vec![0x3366_99ff, 0x5588_bbff],
                    radar_grid_fills: vec![0x1133_5522, 0x2244_6633],
                    radar_radius_label_inside: true,
                    radar_range_interval: 25.0,
                    ..Default::default()
                })),
                ..Style::default()
            },
            ticks: Vec::new(),
        };
        let shapes = render_chart(&chart);
        let bg_col = Color32::from_rgba_unmultiplied(0x11, 0x22, 0x33, 0x88);
        assert!(
            shapes.iter().any(|s| match &s.shape {
                Shape::Mesh(m) => m.vertices.iter().any(|v| v.color == bg_col),
                Shape::Circle(c) => c.fill == bg_col,
                _ => false,
            }),
            "expected radar_bg_color shape"
        );
        assert!(
            shapes.iter().any(|s| matches!(s.shape, Shape::Text(_))),
            "expected radar axis/radius labels"
        );
    }

    #[test]
    fn gauge_extended_prefix_custom_name_scale_follow_and_percent_color() {
        let pct_color = 0x33dd_88ff;
        let chart = Chart {
            layout: ChartLayout::Gauge,
            rows: vec![Row {
                label: "CPU".into(),
                values: vec![Some(65.0)],
                ..Row::default()
            }],
            series: vec![Series::default()],
            palette: vec![0x1087_e4ff],
            style: Style {
                gauge_ticks: true,
                gauge_show_scale: true,
                gauge_show_percent: true,
                gauge_show_name: true,
                gauge_show_value: true,
                extended: Some(Box::new(crate::model::ExtendedStyle {
                    gauge_burst_length: 12.0,
                    gauge_burst_width: 2.5,
                    gauge_scale_color_follow: true,
                    gauge_scale_pad_zeros: true,
                    gauge_percent_color: pct_color,
                    gauge_percent_decimals: Some(1),
                    gauge_percent_pad_zeros: true,
                    gauge_value_prefix: "¥".into(),
                    gauge_custom_name: "核心负载".into(),
                    ..Default::default()
                })),
                ..Style::default()
            },
            ticks: Vec::new(),
        };
        let shapes = render_chart(&chart);
        let texts: Vec<_> = shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) => Some((
                    t.galley.job.text.clone(),
                    t.galley.job.sections[0].format.color,
                )),
                _ => None,
            })
            .collect();
        assert!(
            texts.iter().any(|(t, _)| t == "核心负载"),
            "expected gauge_custom_name 核心负载, got {texts:?}"
        );
        assert!(
            texts.iter().any(|(t, _)| t.starts_with('¥')),
            "expected gauge_value_prefix ¥, got {texts:?}"
        );
        let expected_pct_col = Color32::from_rgba_unmultiplied(0x33, 0xdd, 0x88, 0xff);
        assert!(
            texts
                .iter()
                .any(|(t, col)| t.ends_with('%') && *col == expected_pct_col),
            "expected gauge_percent_color, got {texts:?}"
        );
    }

    #[test]
    fn water_extended_show_name_font_and_decorations() {
        let chart = Chart {
            layout: ChartLayout::Waterball,
            rows: vec![Row {
                label: "水位".into(),
                values: vec![Some(0.62)],
                ..Row::default()
            }],
            series: vec![Series::default()],
            palette: vec![0x1087_e4ff],
            style: Style {
                labels: true,
                water_label_font_size: 16.0,
                water_value: Some(0.62),
                extended: Some(Box::new(crate::model::ExtendedStyle {
                    water_show_name: true,
                    water_label_font: crate::chart_generated::ChartFont::Monospace,
                    water_label_decorations: 0b1111,
                    ..Default::default()
                })),
                ..Style::default()
            },
            ticks: Vec::new(),
        };
        let shapes = render_chart(&chart);
        assert!(
            shapes.iter().any(|s| match &s.shape {
                Shape::Text(t) =>
                    t.galley.job.text.contains("水位")
                        && t.galley.job.sections.iter().any(|sec| {
                            sec.format.font_id.family == egui::FontFamily::Monospace
                                && sec.format.italics
                                && sec.format.underline != egui::Stroke::NONE
                        }),
                _ => false,
            }),
            "expected waterball name + Monospace italic underline label"
        );
    }
}
