use std::ops::Range;

use egui::{Rect, Shape, Stroke, StrokeKind, pos2, vec2};

use crate::{Chart, ChartLayout as L, Style};

use super::{Scale, View, color, quad, style};

#[derive(Clone, Copy, Debug)]
enum Part {
    Start,
    End,
    Window,
}

#[derive(Clone, Copy, Debug)]
struct Drag {
    part: Part,
    origin: f32,
    range: [f32; 2],
}

#[derive(Clone, Copy, Debug, Default)]
pub(super) struct ZoomState {
    configured: Option<[f32; 2]>,
    range: [f32; 2],
    drag: Option<Drag>,
}

pub(super) fn track(rect: Rect, s: &Style, scale: f32) -> Option<Rect> {
    if !s.show_data_zoom {
        return None;
    }
    let height = s.zoom_height * scale;
    // The chart-body inset reserves space for the axes, but the zoom control sits
    // against the component edge and aligns with the plot's horizontal padding.
    let bottom = rect.bottom() + 12.0 * scale;
    let top = bottom - s.zoom_bottom * scale - height;
    if top - rect.top() < 55.0 * scale || rect.width() < 80.0 * scale {
        return None;
    }
    Some(Rect::from_min_size(
        pos2(rect.left() + s.padding[3].unwrap_or(45.0) * scale, top),
        vec2(
            (rect.width() - (s.padding[3].unwrap_or(45.0) + s.padding[1].unwrap_or(42.0)) * scale)
                .max(1.0),
            height,
        ),
    ))
}

pub(super) fn hit(track: Rect, scale: f32, handle_size: f32, point: egui::Pos2) -> bool {
    let vertical = ((handle_size * scale - track.height()) * 0.5).max(5.0 * scale);
    track.expand2(vec2(4.0 * scale, vertical)).contains(point)
}

pub(super) fn category_track(chart: &Chart, rect: Rect, scale: f32) -> Option<Rect> {
    let s = &chart.style;
    if !s.show_data_zoom
        || chart.rows.is_empty()
        || s.stream_gradient_demo
        || !matches!(
            chart.layout,
            L::Columns
                | L::StackedColumns
                | L::PercentColumns
                | L::RangeColumns
                | L::Waterfall
                | L::Histogram
                | L::Bars
                | L::StackedBars
                | L::PercentBars
                | L::RangeBars
                | L::DualColumns
                | L::DualStacked
                | L::Pictorial
                | L::Line
                | L::Area
                | L::StackedArea
                | L::RangeArea
                | L::Path
                | L::BoxPlot
        )
    {
        return None;
    }
    let bottom = rect.bottom() - s.zoom_bottom * scale;
    let top = bottom - s.zoom_height * scale;
    if top - rect.top() < 55.0 * scale || rect.width() < 80.0 * scale {
        return None;
    }
    Some(Rect::from_min_max(
        pos2(rect.left() + 34.0 * scale, top),
        pos2(rect.right() - 10.0 * scale, bottom),
    ))
}

pub(super) fn rain(view: &mut View<'_>, count: usize) -> Option<(Range<usize>, f32)> {
    let s = &view.chart.style;
    if !s.show_data_zoom || count == 0 {
        view.zoom = ZoomState::default();
        return None;
    }
    let track = track(view.rect, s, view.scale)?;
    Some(draw(view, track, count))
}

pub(super) fn draw(view: &mut View<'_>, track: Rect, count: usize) -> (Range<usize>, f32) {
    let s = &view.chart.style;
    let scale = view.scale;
    let min_span = 1.0 / count as f32;
    let start = s.zoom_start.clamp(0.0, 1.0 - min_span);
    let configured = [start, s.zoom_end.clamp((start + min_span).min(1.0), 1.0)];
    let zoom = &mut view.zoom;
    if zoom.configured != Some(configured) {
        *zoom = ZoomState {
            configured: Some(configured),
            range: configured,
            drag: None,
        };
    }
    if !view.input.held {
        zoom.drag = None;
    }
    if view.input.pressed
        && view.input.held
        && let Some(point) = view.input.origin
        && hit(track, scale, s.zoom_handle_size, point)
    {
        let x = (point.x - track.left()) / track.width();
        let [start, end] = zoom.range;
        let tolerance = 5.0 * scale / track.width();
        let part = if (x - start).abs() <= tolerance {
            Part::Start
        } else if (x - end).abs() <= tolerance {
            Part::End
        } else if (start..=end).contains(&x) {
            Part::Window
        } else if x < start {
            Part::Start
        } else {
            Part::End
        };
        zoom.drag = Some(Drag {
            part,
            origin: x,
            range: zoom.range,
        });
    }
    if let (Some(drag), Some(point)) = (zoom.drag, view.input.position) {
        let delta = (point.x - track.left()) / track.width() - drag.origin;
        let [start, end] = drag.range;
        zoom.range = match drag.part {
            Part::Start => [(start + delta).clamp(0.0, (end - min_span).max(0.0)), end],
            Part::End => [start, (end + delta).clamp((start + min_span).min(1.0), 1.0)],
            Part::Window => {
                let span = end - start;
                let start = (start + delta).clamp(0.0, 1.0 - span);
                [start, (start + span).min(1.0)]
            }
        };
    }
    let [start, end] = zoom.range;
    let first = ((start * count as f32 + 0.00001).floor() as usize).min(count - 1);
    let last = ((end * count as f32 - 0.00001).ceil() as usize).clamp(first + 1, count);
    let selection = Rect::from_min_max(
        pos2(track.left() + track.width() * start, track.top()),
        pos2(track.left() + track.width() * end, track.bottom()),
    );
    let painter = &view.painter;
    let ink = |value, fallback| style::color_or(value, color(fallback));
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    let gamma = crate::compositing::begin_gamma(painter);
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    let opacity = crate::compositing::area_gradient_opacity_factor(painter);
    #[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
    let opacity = 1.0;
    let translucent = |value, fallback| {
        let color = ink(value, fallback);
        if color.a() < 255 {
            color.gamma_multiply(opacity)
        } else {
            color
        }
    };
    painter.rect_filled(track, 0, translucent(s.zoom_background, 0x4161800d));
    let rows = &view.chart.rows[..count];
    let domain = Scale::new(rows.iter().filter_map(|row| row.value(0)), true, None, None);
    let points = rows
        .iter()
        .enumerate()
        .map(|(i, row)| {
            pos2(
                track.left() + track.width() * i as f32 / count.saturating_sub(1).max(1) as f32,
                track.bottom() - track.height() * domain.unit(row.value(0).unwrap_or_default()),
            )
        })
        .collect::<Vec<_>>();
    let left_unselected = Rect::from_min_max(track.min, pos2(selection.left(), track.bottom()));
    let right_unselected = Rect::from_min_max(pos2(selection.right(), track.top()), track.max);
    for (rect, area, line) in [
        (
            left_unselected,
            translucent(s.zoom_data_area_color, 0x1890ff55),
            ink(s.zoom_data_line_color, 0x1890ffff),
        ),
        (
            right_unselected,
            translucent(s.zoom_data_area_color, 0x1890ff55),
            ink(s.zoom_data_line_color, 0x1890ffff),
        ),
        (
            selection,
            translucent(s.zoom_selected_area_color, 0x1c6cb855),
            ink(s.zoom_selected_line_color, 0x1c6cb8ff),
        ),
    ] {
        if !rect.is_positive() {
            continue;
        }
        let clip = painter.with_clip_rect(painter.clip_rect().intersect(rect));
        let mut mesh = egui::Mesh::default();
        for pair in points.windows(2) {
            let [a, b] = [pair[0], pair[1]];
            quad(
                &mut mesh,
                [a, b, pos2(b.x, track.bottom()), pos2(a.x, track.bottom())],
                [area; 4],
            );
        }
        if !mesh.is_empty() {
            clip.add(Shape::mesh(mesh));
            clip.add(Shape::line(
                points.clone(),
                Stroke::new(s.zoom_data_line_width * scale, line),
            ));
        }
    }
    painter.rect_filled(selection, 0, translucent(s.zoom_foreground, 0x5b8ff926));
    painter.rect_stroke(
        track,
        0,
        Stroke::new(scale, ink(s.zoom_border_color, 0xccccccff)),
        StrokeKind::Inside,
    );
    let slider = Rect::from_min_size(
        selection.min,
        vec2(
            selection.width(),
            (s.zoom_slider_height * scale).min(track.height()),
        ),
    );
    painter.rect_filled(slider, 0, translucent(s.zoom_slider_color, 0x5b8ff926));
    for (x, index) in [(selection.left(), first), (selection.right(), last - 1)] {
        let handle = Rect::from_center_size(
            pos2(x, track.center().y),
            vec2(4.0, s.zoom_handle_size) * scale,
        );
        painter.rect_filled(
            handle,
            1,
            ink(
                s.zoom_handle_color,
                if view.is_light() {
                    0x94a3b8ff
                } else {
                    0xf7f7f7ff
                },
            ),
        );
        if view
            .pointer
            .is_some_and(|point| handle.expand(3.0 * scale).contains(point))
        {
            let at = pos2(
                x.clamp(
                    track.left() + track.width() * 0.23,
                    track.right() - track.width() * 0.23,
                ),
                track.top() - 7.0 * scale,
            );
            painter.text(
                at,
                egui::Align2::CENTER_BOTTOM,
                &rows[index].label,
                egui::FontId::proportional(view.font),
                style::color_or(s.zoom_text_color, view.theme_ink()),
            );
        }
    }
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    if gamma {
        crate::compositing::end_gamma(painter);
    }
    (first..last, track.top() - 4.0 * scale)
}
