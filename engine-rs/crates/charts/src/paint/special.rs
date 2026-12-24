use std::{
    collections::BTreeMap,
    f32::consts::{FRAC_PI_2, TAU},
};

use rustc_hash::FxHashMap;

use egui::{
    self, Align2, Color32, CornerRadius, FontId, Pos2, Rect, Shape, Stroke, StrokeKind, Vec2, pos2,
    vec2,
};

use crate::{AxisValueFormat, Chart, ChartLayout as L, LabelPosition, LegendPosition, Row, Style};

use super::{
    ChartPointer, Scale, View,
    axes::{
        Axes, CategoryWindow, formatted_axis_number, group_axis_digits, nice_tick_size, rounded,
    },
    category::{self, Focus, Playback},
    color, gantt as navigation, lighter, quad,
    radial::{Ring, polar, sector, sector_with_color, sweep},
    short, style,
};

pub fn draw(view: &mut View<'_>) {
    match view.chart.layout {
        L::Progress => progress(view),
        L::Heat | L::Calendar => heat(view, None),
        L::Waffle => waffle(view),
        L::Sankey => sankey(view),
        L::Gantt => gantt(view),
        L::BoxPlot => box_plot(view),
        _ => {}
    }
}

pub(super) fn color_blocks(view: &mut View<'_>, highlight: &mut CellHighlight) {
    heat(view, Some(highlight));
}

#[derive(Clone, Copy, Debug)]
pub(super) struct HeatSelection {
    range: [f32; 2],
    drag: Option<usize>,
}

impl Default for HeatSelection {
    fn default() -> Self {
        Self {
            range: [0.0, 1.0],
            drag: None,
        }
    }
}

impl HeatSelection {
    fn update(&mut self, track: Rect, vertical: bool, scale: f32, input: ChartPointer) {
        let length = if vertical {
            track.height()
        } else {
            track.width()
        };
        if length <= 0.0 {
            return;
        }
        let position = |point: Pos2| {
            if vertical {
                (track.bottom() - point.y) / length
            } else {
                (point.x - track.left()) / length
            }
        };
        if !input.held {
            self.drag = None;
        }
        if input.pressed
            && input.held
            && let Some(origin) = input.origin
            && track.expand(8.0 * scale).contains(origin)
        {
            let at = position(origin);
            let distance = [(at - self.range[0]).abs(), (at - self.range[1]).abs()];
            let handle = usize::from(distance[1] < distance[0]);
            if distance[handle] * length <= 10.0 * scale {
                self.drag = Some(handle);
            }
        }
        if let (Some(handle), Some(point)) = (self.drag, input.position) {
            let at = position(point).clamp(0.0, 1.0);
            self.range[handle] = if handle == 0 {
                at.min(self.range[1])
            } else {
                at.max(self.range[0])
            };
        }
    }
}

#[test]
fn heat_selection_tracks_handle_drag_and_keeps_its_range_on_release() {
    let track = Rect::from_min_size(pos2(10.0, 20.0), vec2(100.0, 20.0));
    let mut selection = HeatSelection::default();
    let origin = pos2(10.0, 30.0);
    selection.update(
        track,
        false,
        1.0,
        ChartPointer {
            position: Some(origin),
            origin: Some(origin),
            pressed: true,
            held: true,
        },
    );
    selection.update(
        track,
        false,
        1.0,
        ChartPointer {
            position: Some(pos2(50.0, 30.0)),
            origin: Some(origin),
            pressed: false,
            held: true,
        },
    );
    selection.update(track, false, 1.0, ChartPointer::default());
    assert!((selection.range[0] - 0.4).abs() < f32::EPSILON);
    assert_eq!(selection.range[1], 1.0);
    assert!(selection.drag.is_none());
}

fn progress(view: &mut View<'_>) {
    let row = &view.chart.rows[0];
    let s = &view.chart.style;
    let ext = s.ext();
    let raw = ext
        .progress_value
        .filter(|v| v.is_finite())
        .unwrap_or_else(|| row.value(0).unwrap_or_default());
    let value = if ext.progress_data_percent {
        raw.clamp(0.0, 1.0) as f32
    } else {
        let max = s.maximum.unwrap_or(if raw > 1.0 { 100.0 } else { 1.0 });
        let min = s.minimum.unwrap_or(0.0).min(max);
        ((raw - min) / (max - min).max(f64::MIN_POSITIVE)).clamp(0.0, 1.0) as f32
    };
    let fill = view.row_color(row, 0);
    let bg = style::color_or(s.progress_bg, fill.gamma_multiply(0.2));
    let center = view.plot.center();
    let gradient = view
        .chart
        .series
        .first()
        .and_then(style::Gradient::from_series);
    let segmented = s.progress_fill_mode == 1;
    let width_multiplier = if s.progress_fill_mode == 2 { 1.5 } else { 1.0 };
    let corner = s.progress_corner * view.scale;
    let (track, endpoint) = if s.progress_ring {
        let outer = (view.rect.size().min_elem() * 0.38).max(0.0);
        let width = outer * s.progress_ring_width * 0.01;
        let ring = Ring {
            center,
            outer,
            inner: (outer - width).max(0.0),
            aspect: 1.0,
            perspective: 0.0,
        };
        let (start, span) = sweep(s, -FRAC_PI_2, TAU);
        let gap = s.progress_burst_gap * 2.0 * view.scale / outer.max(1.0);
        if segmented && s.progress_burst_background {
            for (from, to) in progress_segments(span, s.progress_burst_count, gap, 1.0) {
                sector(view, ring, start + from, start + to, bg);
            }
        } else {
            sector(view, ring, start, start + span, bg);
        }
        let spacing_inset = (ext.progress_ring_spacing * view.scale).max(0.0);
        let active_outer = (outer - spacing_inset).max(0.0);
        let active = Ring {
            outer: active_outer,
            inner: (active_outer - width * width_multiplier).max(0.0),
            ..ring
        };
        let arcs = if segmented {
            progress_segments(span, s.progress_burst_count, gap, value)
        } else {
            vec![(0.0, span * value)]
        };
        let color_at = |point: Pos2| {
            gradient.map_or(fill, |gradient| {
                let (sin, cos) = gradient.angle.to_radians().sin_cos();
                gradient
                    .sample(0.5 + (point - center).dot(vec2(sin, -cos)) / (2.0 * outer).max(1.0))
            })
        };
        for (from, to) in arcs {
            if from >= to {
                continue;
            }
            sector_with_color(view, active, start + from, start + to, color_at);
            let cap = if ext.progress_ring_butt {
                0.0
            } else if ext.progress_ring_round {
                (active.outer - active.inner).max(0.0) * 0.5
            } else {
                corner.min((active.outer - active.inner).max(0.0) * 0.5)
            };
            if cap > 0.0 {
                let middle = (active.inner + active.outer) * 0.5;
                for angle in [start + from, start + to] {
                    let point = polar(center, middle, angle, 1.0);
                    view.painter.circle_filled(point, cap, color_at(point));
                }
            }
        }
        (
            Rect::from_center_size(center, Vec2::splat(outer * 2.0)),
            polar(
                center,
                (active.inner + active.outer) * 0.5,
                start + span * value,
                1.0,
            ),
        )
    } else {
        let vertical = s.progress_vertical;
        let center = if s.labels && s.progress_label_position == 2 {
            let inset = s.label_font_size * view.scale * 0.3;
            center
                + if vertical {
                    vec2(0.0, inset)
                } else {
                    vec2(-inset, 0.0)
                }
        } else {
            center
        };
        let is_slim_horizontal = !vertical && view.rect.height() <= 24.0 * view.scale;
        let size = if vertical {
            vec2(view.rect.width() * 0.4, view.rect.height() * 0.9)
        } else if is_slim_horizontal {
            let bar_h = if s.progress_ring_width > 0.0 {
                (s.progress_ring_width * view.scale).min(view.rect.height())
            } else {
                view.rect.height()
            };
            vec2(view.rect.width(), bar_h.max(1.0))
        } else {
            vec2(view.rect.width() * 0.9, view.rect.height() * 0.4)
        };
        let track = Rect::from_center_size(center, size);
        let length = if vertical {
            track.height()
        } else {
            track.width()
        };
        let active_size = if vertical {
            vec2(size.x * width_multiplier, size.y)
        } else {
            vec2(size.x, (size.y * width_multiplier).min(view.rect.height()))
        };
        let active_track = Rect::from_center_size(center, active_size);
        let track_corner = corner.min((if vertical { size.x } else { size.y }) * 0.5);
        let fill_corner = corner.min(
            (if vertical {
                active_size.x
            } else {
                active_size.y
            }) * 0.5,
        );
        let segment_rect = |rect: Rect, from: f32, to: f32| {
            if vertical {
                Rect::from_min_max(
                    pos2(rect.left(), rect.bottom() - to),
                    pos2(rect.right(), rect.bottom() - from),
                )
            } else {
                Rect::from_min_max(
                    pos2(rect.left() + from, rect.top()),
                    pos2(rect.left() + to, rect.bottom()),
                )
            }
        };
        let background = if segmented && s.progress_burst_background {
            progress_linear_segments(
                length,
                s.progress_burst_count,
                s.progress_burst_gap,
                view.scale,
                1.0,
            )
        } else {
            vec![(0.0, length)]
        };
        for (from, to) in background {
            view.painter
                .rect_filled(segment_rect(track, from, to), track_corner, bg);
        }
        let arcs = if segmented {
            progress_linear_segments(
                length,
                s.progress_burst_count,
                s.progress_burst_gap,
                view.scale,
                value,
            )
        } else {
            vec![(0.0, length * value)]
        };
        let full = segment_rect(active_track, 0.0, length * value);
        for (from, to) in arcs {
            let segment = segment_rect(active_track, from, to);
            if !segment.is_positive() {
                continue;
            }
            if let Some(gradient) = gradient {
                let painter = view
                    .painter
                    .with_clip_rect(view.painter.clip_rect().intersect(segment));
                gradient.rounded_rectangle(&painter, full, fill_corner);
            } else {
                view.painter.rect_filled(segment, fill_corner, fill);
            }
        }
        let endpoint = if vertical {
            pos2(center.x, track.bottom() - length * value)
        } else {
            pos2(track.left() + length * value, center.y)
        };
        (track, endpoint)
    };
    if let Some(&(tex_id, _)) = view
        .textures
        .and_then(|textures| textures.get(&s.progress_end_image_key))
    {
        let size = vec2(s.progress_end_image_width, s.progress_end_image_height) * view.scale;
        if size.x > 0.0 && size.y > 0.0 {
            view.painter.image(
                tex_id,
                Rect::from_center_size(endpoint, size),
                Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0)),
                Color32::WHITE,
            );
        }
    }
    if s.labels {
        let mut label = String::with_capacity(24);
        if s.progress_label_number {
            style::push_number(&mut label, raw, s.precision, s.label_pad_zeros);
            label.push_str(&s.unit);
        } else {
            style::push_number(
                &mut label,
                f64::from(value) * 100.0,
                s.precision,
                s.label_pad_zeros,
            );
            label.push('%');
        }
        let (position, align) = if s.progress_ring {
            (center, Align2::CENTER_CENTER)
        } else if s.progress_label_position == 1 {
            (
                endpoint
                    + if s.progress_vertical {
                        vec2(0.0, s.label_font_size * view.scale * 0.27)
                    } else {
                        Vec2::ZERO
                    },
                if s.progress_vertical {
                    Align2::CENTER_BOTTOM
                } else {
                    Align2::LEFT_CENTER
                },
            )
        } else if s.progress_label_position == 2 && s.progress_vertical {
            (
                pos2(
                    track.center().x,
                    track.top() + s.label_font_size * view.scale * 0.27,
                ),
                Align2::CENTER_BOTTOM,
            )
        } else if s.progress_label_position == 2 {
            (pos2(track.right(), track.center().y), Align2::LEFT_CENTER)
        } else {
            (track.center(), Align2::CENTER_CENTER)
        };
        style::text(
            &view.painter,
            position + vec2(s.label_offset_x, s.label_offset_y) * view.scale,
            align,
            &label,
            s.label_font_size * view.scale,
            if ext.progress_label_follow_color {
                fill
            } else {
                style::color_or(s.label_color, view.foreground)
            },
            0.0,
        );
    }
    view.hit(track, row, 0, raw);
    // The reference percentage chart reports hits without displaying a tooltip.
    view.hit = None;
}

fn progress_linear_segments(
    length: f32,
    count: usize,
    gap: f32,
    scale: f32,
    fraction: f32,
) -> Vec<(f32, f32)> {
    let gap = (gap * scale).max(0.0);
    let step = (length + gap) / count.max(1) as f32;
    let end = length * fraction.clamp(0.0, 1.0);
    (0..count)
        .filter_map(|index| {
            let from = index as f32 * step;
            let to = ((index + 1) as f32 * step - gap).min(end);
            (from < to).then_some((from, to))
        })
        .collect()
}

fn progress_segments(length: f32, count: usize, gap: f32, fraction: f32) -> Vec<(f32, f32)> {
    let step = length / count.max(1) as f32;
    let gap = gap.clamp(0.0, step);
    let end = length * fraction.clamp(0.0, 1.0);
    (0..count)
        .filter_map(|index| {
            let from = index as f32 * step;
            let to = ((index + 1) as f32 * step - gap).min(end);
            (from < to).then_some((from, to))
        })
        .collect()
}

#[cfg(test)]
#[test]
fn progress_segments_follow_full_track_when_value_changes() {
    let half = progress_segments(2000.0, 20, 10.0, 0.5);
    assert_eq!(half.len(), 10);
    assert_eq!(half[0], (0.0, 90.0));
    assert_eq!(half[9], (900.0, 990.0));
    assert!(progress_segments(2000.0, 20, 10.0, 0.0).is_empty());

    let reference = progress_linear_segments(260.0, 20, 5.0, 1.0, 0.5);
    assert_eq!(reference.len(), 10);
    assert_eq!(reference[0], (0.0, 8.25));
    assert_eq!(reference[1], (13.25, 21.5));
    let scaled = progress_linear_segments(520.0, 20, 5.0, 2.0, 0.5);
    assert_eq!(scaled[0], (0.0, 16.5));
    assert_eq!(scaled[1], (26.5, 43.0));
    let full = progress_linear_segments(260.0, 20, 5.0, 1.0, 1.0);
    assert_eq!(full.last(), Some(&(251.75, 260.0)));
    let partial = progress_linear_segments(260.0, 20, 5.0, 1.0, 0.53);
    assert_eq!(partial.len(), 11);
    assert!((partial[10].1 - 137.8).abs() < 0.001);
    assert_eq!(
        progress_linear_segments(260.0, 1, 20.0, 1.0, 1.0),
        [(0.0, 260.0)]
    );
    assert!(progress_linear_segments(260.0, 20, 20.0, 1.0, 0.5).is_empty());
    assert!(progress_segments(TAU, 20, 40.0 / 110.0, 0.5).is_empty());
}

#[derive(Clone, Copy, Debug)]
struct FunnelGeometry {
    corners: [Pos2; 4],
    opacity: f32,
}

#[derive(Clone, Debug, Default)]
pub(super) struct FunnelTransition {
    hidden: Option<u32>,
    started_at: Option<f64>,
    from: Vec<Option<FunnelGeometry>>,
    current: Vec<Option<FunnelGeometry>>,
}

impl FunnelTransition {
    pub fn is_animating(&self) -> bool {
        self.started_at.is_some()
    }

    fn advance(&mut self, hidden: u32, now: f64, target: &[Option<FunnelGeometry>]) {
        if self.hidden.is_none() {
            self.hidden = Some(hidden);
        } else if self.hidden != Some(hidden) {
            self.hidden = Some(hidden);
            self.from.clone_from(&self.current);
            self.started_at = Some(now);
        }
        let Some(started_at) = self.started_at else {
            self.current = target.to_vec();
            return;
        };
        let progress = ((now - started_at) / 0.5).clamp(0.0, 1.0) as f32;
        if progress >= 1.0 {
            self.started_at = None;
            self.from.clear();
            self.current = target.to_vec();
            return;
        }
        let eased = if progress < 0.5 {
            4.0 * progress.powi(3)
        } else {
            1.0 - (-2.0 * progress + 2.0).powi(3) / 2.0
        };
        self.current = target
            .iter()
            .enumerate()
            .map(|(index, target)| {
                let old = self.from.get(index).copied().flatten();
                match (old, *target) {
                    (Some(old), Some(next)) => Some(FunnelGeometry {
                        corners: std::array::from_fn(|corner| {
                            old.corners[corner]
                                + (next.corners[corner] - old.corners[corner]) * eased
                        }),
                        opacity: old.opacity + (1.0 - old.opacity) * eased,
                    }),
                    (Some(old), None) => Some(FunnelGeometry {
                        opacity: old.opacity * (1.0 - eased),
                        ..old
                    }),
                    (None, Some(next)) => Some(next),
                    (None, None) => None,
                }
            })
            .collect();
    }
}

#[cfg(test)]
#[test]
fn funnel_legend_transition_interpolates_and_survives_a_reversal() {
    let geometry = |y| FunnelGeometry {
        corners: [
            pos2(0.0, y),
            pos2(10.0, y),
            pos2(10.0, y + 10.0),
            pos2(0.0, y + 10.0),
        ],
        opacity: 1.0,
    };
    let mut transition = FunnelTransition::default();
    let full = [Some(geometry(0.0)), Some(geometry(10.0))];
    let hidden = [None, Some(geometry(0.0))];
    transition.advance(0, 0.0, &full);
    transition.advance(1, 1.0, &hidden);
    assert!(transition.is_animating());
    transition.advance(1, 1.25, &hidden);
    let first = transition.current[0].expect("removed segment fades");
    let second = transition.current[1].expect("retained segment moves");
    assert!((first.opacity - 0.5).abs() < 1e-6);
    assert!((second.corners[0].y - 5.0).abs() < 1e-6);
    transition.advance(0, 1.25, &full);
    assert_eq!(transition.current[0].unwrap().opacity, first.opacity);
    assert_eq!(transition.current[1].unwrap().corners, second.corners);
    transition.advance(0, 1.75, &full);
    assert!(!transition.is_animating());
    assert_eq!(transition.current[0].unwrap().opacity, 1.0);
    assert_eq!(
        transition.current[1].unwrap().corners,
        full[1].unwrap().corners
    );
}

pub(super) fn funnel(view: &mut View<'_>, transition: &mut FunnelTransition) {
    let options = &view.chart.style;
    let layout = view.chart.layout;
    let compare = layout == L::CompareFunnel;
    let symmetric = layout == L::SymmetricFunnel;
    let count = if compare || symmetric { 2 } else { 1 };
    let rows = view
        .chart
        .rows
        .iter()
        .take(view.row_count())
        .enumerate()
        .filter(|(index, _)| view.active(*index))
        .collect::<Vec<_>>();
    let (top_inset, bottom_inset) = if symmetric {
        (view.rect.height() * 0.21, view.rect.height() * 0.28)
    } else {
        let inset = view.rect.height() * 0.18;
        (inset, inset)
    };
    let mut bounds = option_inset(view, [top_inset, 0.0, bottom_inset, 0.0]);
    if symmetric {
        // Custom horizontal padding is measured from the component's edges.
        let outer_inset = 14.0 * view.scale;
        if options.padding[3].is_some() {
            bounds.min.x -= outer_inset;
        }
        if options.padding[1].is_some() {
            bounds.max.x += outer_inset;
        }
    }
    if options.legend {
        let reserve = (options.legend_font_size + 14.0) * view.scale;
        match options.legend_position {
            LegendPosition::BottomCenter => bounds.max.y -= reserve,
            LegendPosition::Left => bounds.min.x += 80.0 * view.scale,
            LegendPosition::Right => bounds.max.x -= 80.0 * view.scale,
            _ if !symmetric => bounds.min.y = bounds.min.y.max(view.rect.top() + reserve),
            _ => bounds.min.y += reserve,
        }
    }
    if !bounds.is_positive() {
        return;
    }
    let center = bounds.center().x;
    let split = (options.funnel_margin * view.scale).min(bounds.width() * 0.25) * 0.5;
    if symmetric && view.chart.series.len() >= 2 {
        let y = bounds.top() + 12.0 * view.scale;
        for (series, x, align) in [
            (0, center - split - 6.0 * view.scale, Align2::RIGHT_BOTTOM),
            (1, center + split + 6.0 * view.scale, Align2::LEFT_BOTTOM),
        ] {
            style::text(
                &view.painter,
                pos2(x, y),
                align,
                &view.chart.series[series].label,
                options.label_font_size * view.scale,
                style::color_or(options.label_color, view.foreground),
                0.0,
            );
        }
        bounds.min.y += 18.0 * view.scale;
    }
    if !bounds.is_positive() {
        return;
    }
    let max = std::array::from_fn::<_, 2, _>(|series| {
        view.chart
            .rows
            .iter()
            .take(view.row_count())
            .flat_map(|row| {
                row.values
                    .iter()
                    .take(count)
                    .enumerate()
                    .filter_map(move |(index, value)| {
                        (!symmetric || index == series)
                            .then_some(value.as_ref())
                            .flatten()
                    })
            })
            .copied()
            .filter(|v| v.is_finite())
            .fold(1.0_f64, f64::max)
    });
    let extent = if symmetric {
        bounds.width() * 0.5 - split
    } else {
        bounds.width() * 0.425
    };
    let height = bounds.height() / rows.len().max(1) as f32;
    let gap = (options.funnel_gap * view.scale).min(height * 0.5);
    let border = Stroke::new(
        options.funnel_border_width * view.scale,
        style::color_or(options.funnel_border_color, Color32::WHITE),
    );
    let ink = style::color_or(options.label_color, view.foreground);
    let outside = matches!(
        options.label_position,
        LabelPosition::Outside | LabelPosition::Right
    );
    let mut target = vec![None; view.row_count() * 2];
    for (rank, &(index, row)) in rows.iter().enumerate() {
        let top = bounds.top() + rank as f32 * height;
        let bottom = top + height - gap;
        for (series, maximum) in max.iter().copied().enumerate().take(count) {
            let raw_value = row.value(series);
            if raw_value.is_some_and(|v| !v.is_finite()) {
                continue;
            }
            let value = raw_value.unwrap_or_default().max(0.0);
            let next = rows
                .get(rank + 1)
                .and_then(|(_, row)| row.value(series))
                .filter(|v| v.is_finite())
                .unwrap_or(if options.funnel_pyramid || symmetric {
                    0.0
                } else {
                    value * 0.7
                })
                .max(0.0);
            let width = |value| (value / maximum) as f32 * extent;
            let (upper, mut lower) = if options.funnel_reverse {
                (width(next), width(value))
            } else {
                (width(value), width(next))
            };
            if options.funnel_rectangle {
                lower = upper;
            }
            if !upper.is_finite() || !lower.is_finite() || (upper <= 0.0 && lower <= 0.0) {
                continue;
            }
            let (left, right, next_right, next_left) = if symmetric {
                if series == 0 {
                    let inner = center - split;
                    (inner - upper, inner, inner, inner - lower)
                } else {
                    let inner = center + split;
                    (inner, inner + upper, inner + lower, inner)
                }
            } else {
                (
                    center - upper,
                    center + upper,
                    center + lower,
                    center - lower,
                )
            };
            let corners = [
                pos2(left, top),
                pos2(right, top),
                pos2(next_right, bottom),
                pos2(next_left, bottom),
            ];
            if !corners.iter().all(|p| p.is_finite()) {
                continue;
            }
            target[index * 2 + series] = Some(FunnelGeometry {
                corners,
                opacity: 1.0,
            });
        }
    }
    transition.advance(view.hidden, view.elapsed, &target);
    let mut tooltip_hit = None;
    // Removed pieces are behind retained ones; newly restored pieces are on top.
    for phase in 0..3 {
        for (index, row) in view.chart.rows.iter().take(view.row_count()).enumerate() {
            let slot = index * 2;
            let wanted = target[slot..slot + count].iter().any(Option::is_some);
            let was_present = transition
                .from
                .get(slot..slot + count)
                .is_some_and(|pieces| pieces.iter().any(Option::is_some));
            let row_phase = if !wanted {
                0
            } else if !was_present && transition.is_animating() {
                2
            } else {
                1
            };
            if row_phase != phase {
                continue;
            }
            let fill = view.row_color(row, index);
            let mut segments = Vec::with_capacity(count);
            for series in 0..count {
                if let Some(geometry) = transition.current[slot + series] {
                    let corners = geometry.corners;
                    let rect = Rect::from_points(&corners);
                    let value = row.value(series).unwrap_or_default().max(0.0);
                    segments.push((series, value, corners, rect, geometry.opacity));
                }
            }
            if segments.is_empty() {
                continue;
            }
            // Comparison funnels overlap: ECharts emphasizes only the topmost segment.
            let hovered_segment = view.pointer.and_then(|point| {
                segments.iter().rposition(|segment| {
                    wanted && segment.3.contains(point) && inside_quad(segment.2, point)
                })
            });
            let original_painter = view.painter.clone();
            let mut label_edge = center;
            let mut middle = bounds.center().y;
            for (segment_index, &(series, value, corners, rect, opacity)) in
                segments.iter().enumerate()
            {
                view.painter = original_painter.clone();
                view.painter.multiply_opacity(opacity);
                middle = (corners[0].y + corners[3].y) * 0.5;
                let hovered = hovered_segment == Some(segment_index);
                let body = if hovered && (compare || symmetric) {
                    funnel_emphasis_color(fill)
                } else {
                    fill
                };
                if options.funnel_rectangle {
                    view.painter.rect(
                        rect,
                        options.funnel_border_radius * view.scale,
                        body,
                        border,
                        StrokeKind::Inside,
                    );
                } else {
                    view.painter
                        .add(Shape::convex_polygon(corners.to_vec(), body, border));
                }
                if hovered {
                    view.hit(rect, row, series, value);
                    tooltip_hit = Some((index, series, fill));
                }
                if symmetric {
                    let width =
                        ((corners[1].x - corners[0].x) + (corners[2].x - corners[3].x)) * 0.5;
                    let inset = if width < 26.0 * view.scale { 3.0 } else { 6.0 } * view.scale;
                    let (direction, align) = if series == 0 {
                        (-1.0, Align2::RIGHT_CENTER)
                    } else {
                        (1.0, Align2::LEFT_CENTER)
                    };
                    let edge = center + direction * (split + if outside { width } else { 0.0 });
                    if outside && options.labels {
                        view.painter.line_segment(
                            [
                                pos2(edge, middle),
                                pos2(edge + direction * 8.0 * view.scale, middle),
                            ],
                            Stroke::new(view.scale, ink),
                        );
                    }
                    view.label(
                        pos2(
                            edge + direction * if outside { 12.0 * view.scale } else { inset },
                            middle,
                        ),
                        align,
                        row,
                        value,
                    );
                } else if series == 0 {
                    label_edge = (corners[1].x + corners[2].x) * 0.5;
                }
            }
            if !symmetric
                && options.labels
                && let Some(value) = row
                    .value(usize::from(compare))
                    .map_or(Some(0.0), |v| v.is_finite().then_some(v))
            {
                if outside {
                    view.painter.line_segment(
                        [
                            pos2(label_edge, middle),
                            pos2(label_edge + 20.0 * view.scale, middle),
                        ],
                        Stroke::new(view.scale, ink),
                    );
                    view.label(
                        pos2(label_edge + 25.0 * view.scale, middle),
                        Align2::LEFT_CENTER,
                        row,
                        value,
                    );
                } else {
                    view.label(pos2(center, middle), Align2::CENTER_CENTER, row, value);
                }
            }
            view.painter = original_painter;
        }
    }
    if options.tooltip
        && let (Some((row_index, selected_series, tint)), Some(pointer)) =
            (tooltip_hit, view.pointer)
    {
        let row = &view.chart.rows[row_index];
        let fallback = crate::model::CategoryStyle::radar_tooltip(options);
        let tooltip = options.category_options.as_ref().unwrap_or(&fallback);
        let number = |value, series| {
            let denominator = if compare || symmetric {
                view.chart
                    .rows
                    .iter()
                    .take(view.row_count())
                    .filter_map(|row| row.value(series))
                    .filter(|value| value.is_finite())
                    .map(|value| value.max(0.0))
                    .sum()
            } else {
                view.chart
                    .rows
                    .iter()
                    .take(view.row_count())
                    .filter_map(|row| row.value(series))
                    .filter(|value| value.is_finite())
                    .fold(0.0_f64, f64::max)
            };
            special_tooltip_number(
                special_tooltip_fraction(value, denominator, tooltip, false),
                tooltip,
                options,
            )
        };
        let series_name = |index: usize| {
            view.chart
                .series
                .get(index)
                .map_or("", |item| item.label.as_str())
        };
        let entries = if compare {
            (0..count)
                .filter_map(|series| {
                    row.value(series).map(|value| {
                        (
                            format!(
                                "{}： {}",
                                short(series_name(series), 38),
                                short(&row.label, 38)
                            ),
                            number(value, series),
                            tint,
                        )
                    })
                })
                .collect()
        } else if symmetric {
            row.value(selected_series)
                .map(|value| {
                    (
                        format!(
                            "{}： {}",
                            short(&row.label, 38),
                            short(series_name(selected_series), 38)
                        ),
                        number(value, selected_series),
                        tint,
                    )
                })
                .into_iter()
                .collect()
        } else {
            row.value(0)
                .map(|value| (short(&row.label, 38), number(value, 0), tint))
                .into_iter()
                .collect()
        };
        category::paint_tooltip(view, tooltip, pointer, &row.label, entries);
    }
}

fn special_tooltip_fraction(
    value: f64,
    total: f64,
    tooltip: &crate::model::CategoryStyle,
    whole_percent: bool,
) -> f64 {
    if tooltip.tooltip_formats[0] != AxisValueFormat::Percent {
        return value;
    }
    if total <= 0.0 || !total.is_finite() {
        return 0.0;
    }
    let fraction = value / total;
    if whole_percent {
        (fraction * 100.0).floor() / 100.0
    } else {
        fraction
    }
}

pub(super) fn special_tooltip_number(
    value: f64,
    tooltip: &crate::model::CategoryStyle,
    style: &Style,
) -> String {
    let formatted = formatted_axis_number(
        value,
        tooltip.tooltip_formats[0],
        Some(tooltip.tooltip_decimals.unwrap_or(style.precision)),
        true,
        tooltip.tooltip_pad_zeros,
    );
    if tooltip.tooltip_comma {
        group_axis_digits(formatted)
    } else {
        formatted
    }
}

fn funnel_emphasis_color(color: Color32) -> Color32 {
    let [r, g, b, alpha] = color.to_srgba_unmultiplied();
    let lift = |value: u8| (f32::from(value) * 1.1).min(255.0) as u8;
    Color32::from_rgba_unmultiplied(lift(r), lift(g), lift(b), alpha)
}

fn inside_quad(corners: [Pos2; 4], point: Pos2) -> bool {
    corners
        .iter()
        .zip(corners.iter().cycle().skip(1))
        .all(|(&from, &to)| {
            let a = to - from;
            let b = point - from;
            a.x * b.y >= a.y * b.x
        })
}

fn heat(view: &mut View<'_>, mut highlight: Option<&mut CellHighlight>) {
    let options = &view.chart.style;
    let rows = &view.chart.rows;
    let scale = Scale::new(
        rows.iter().filter_map(|row| row.value(0)),
        false,
        options.minimum,
        options.maximum,
    );
    let layout = view.chart.layout;
    if layout == L::Calendar {
        calendar(view, scale);
        return;
    }
    let mut columns = Vec::new();
    let mut labels = Vec::new();
    let mut column_index = FxHashMap::default();
    let mut label_index = FxHashMap::default();
    for row in rows {
        column_index.entry(row.column.as_str()).or_insert_with(|| {
            columns.push(row.column.as_str());
            columns.len() - 1
        });
        label_index.entry(row.label.as_str()).or_insert_with(|| {
            labels.push(row.label.as_str());
            labels.len() - 1
        });
    }
    let cells = rows.iter().map(|row| {
        (
            column_index[row.column.as_str()],
            label_index[row.label.as_str()],
        )
    });
    if layout == L::RadialHeat {
        if let Some(highlight) = highlight {
            radial_heat(view, scale, &columns, &labels, cells, highlight);
        }
        return;
    }
    let smooth = layout == L::Heat && options.heatmap_smooth;
    let (x_labels, y_labels) = if smooth {
        (&labels, &columns)
    } else {
        (&columns, &labels)
    };
    let matrix_blocks = layout == L::ColorBlocks && rows.iter().any(|row| !row.column.is_empty());
    let legacy_blocks = layout == L::ColorBlocks && !matrix_blocks;
    let count_x = if legacy_blocks {
        options.heatmap_cols.max(1)
    } else {
        x_labels.len().max(options.heatmap_cols).max(1)
    };
    let count_y = if legacy_blocks {
        rows.len().div_ceil(count_x).max(1)
    } else {
        y_labels.len().max(options.heatmap_rows).max(1)
    };
    let show_x = !legacy_blocks && options.show_x && options.show_x_label;
    let show_y = !legacy_blocks && options.show_y && options.show_y_label;
    let x_size = options.x_label_size * view.scale;
    let y_size = options.y_label_size * view.scale;
    let x_color = style::color_or(options.x_label_color, view.foreground);
    let y_color = style::color_or(options.y_label_color, view.foreground);
    let x_offset = if matrix_blocks {
        options.x_label_offset
    } else {
        6.0
    } * view.scale;
    let y_offset = if matrix_blocks {
        options.y_label_offset
    } else {
        7.0
    } * view.scale;
    let left = if !show_y {
        8.0 * view.scale
    } else if matrix_blocks {
        let max_width = y_labels
            .iter()
            .map(|&name| {
                view.painter
                    .layout_no_wrap(name.to_owned(), FontId::proportional(y_size), y_color)
                    .size()
                    .x
            })
            .fold(0.0_f32, f32::max);
        (max_width + y_offset.max(4.0 * view.scale)).min(view.rect.width() * 0.42)
    } else {
        62.0 * view.scale
    };
    let bottom = if show_x && matrix_blocks {
        (x_size + x_offset - 4.0 * view.scale).max(8.0 * view.scale)
    } else if show_x {
        (x_size + x_offset + 8.0 * view.scale).min(view.rect.height() * 0.35)
    } else {
        8.0 * view.scale
    };
    let bounds = if layout == L::Heat {
        heat_bounds(view.rect, options, view.scale)
    } else if matrix_blocks {
        option_inset(
            view,
            [view.rect.height() * 0.16, 14.0 * view.scale, bottom, left],
        )
    } else {
        option_inset(view, [8.0 * view.scale, 8.0 * view.scale, bottom, left])
    };
    let legend = options
        .legend
        .then(|| heat_legend_track(options, view.rect, bounds, view.scale, layout == L::Heat))
        .flatten();
    let mut plot = bounds;
    let mut selected = [0.0, 1.0];
    if let Some((track, vertical)) = legend {
        if layout == L::Heat {
            view.heat_selection
                .update(track, vertical, view.scale, view.input);
            selected = view.heat_selection.range;
        }
        plot = heat_plot_bounds(bounds, track, vertical, options, view.scale);
    }
    let cell = vec2(
        plot.width() / count_x as f32,
        plot.height() / count_y as f32,
    );
    if cell.x <= 0.0 || cell.y <= 0.0 {
        return;
    }
    let gap = (options.cell_gap * view.scale).min(cell.min_elem() * 0.45);
    let row_slot = |y: usize| {
        if smooth || matrix_blocks {
            count_y - y - 1
        } else {
            y
        }
    };
    // The reference heatmap places category along the horizontal axis and date from bottom to top.
    let cells = cells.enumerate().map(|(index, (column, label))| {
        if legacy_blocks {
            (index % count_x, index / count_x)
        } else if smooth {
            (label, row_slot(column))
        } else {
            (column, row_slot(label))
        }
    });
    let hovered = if layout == L::ColorBlocks {
        view.pointer.and_then(|pointer| {
            cells
                .clone()
                .zip(rows)
                .enumerate()
                .filter_map(|(index, ((x, y), row))| {
                    let value = row.value(0)?;
                    let fraction = scale.unit(value);
                    if !(selected[0]..=selected[1]).contains(&fraction) {
                        return None;
                    }
                    let rect = Rect::from_min_size(
                        plot.min + vec2(x as f32 * cell.x, y as f32 * cell.y),
                        cell,
                    )
                    .shrink(gap);
                    rect.contains(pointer).then_some(index)
                })
                .next_back()
        })
    } else {
        None
    };
    if let Some(highlight) = highlight.as_deref_mut() {
        highlight.advance(rows.len(), hovered, view.elapsed);
    }
    if smooth {
        let values = cells
            .clone()
            .zip(rows)
            .filter_map(|(index, row)| row.value(0).map(|value| (index, value)))
            .collect::<FxHashMap<_, _>>();
        smooth_heat_field(view, plot, [count_x, count_y], &values, scale, selected);
    }
    let mut hovered_value = None;
    for (index, ((x, y), row)) in cells.zip(rows).enumerate() {
        let Some(value) = row.value(0) else { continue };
        let fraction = scale.unit(value);
        if !(selected[0]..=selected[1]).contains(&fraction) {
            continue;
        }
        let rect = Rect::from_min_size(plot.min + vec2(x as f32 * cell.x, y as f32 * cell.y), cell)
            .shrink(if smooth { 0.0 } else { gap });
        if !smooth {
            let fill = if legacy_blocks {
                view.row_color(row, index)
            } else {
                heat_color(view, fraction)
            };
            let fill = highlight.as_ref().map_or(fill, |highlight| {
                emphasized_color(fill, highlight.weights[index])
            });
            let border = Stroke::new(
                options.cell_border_width * view.scale,
                style::color_or(options.cell_border_color, color(options.grid)),
            );
            view.painter.rect(
                rect,
                if matrix_blocks { 0.0 } else { 2.0 * view.scale },
                fill,
                border,
                StrokeKind::Inside,
            );
        }
        if cell.x >= view.font * 2.0 && cell.y >= view.font * 1.3 {
            view.label(rect.center(), Align2::CENTER_CENTER, row, value);
        }
        view.hit_datum(rect, index, row, 0, value);
        if smooth && view.pointer.is_some_and(|pointer| rect.contains(pointer)) {
            hovered_value = Some(fraction);
            view.painter.rect_stroke(
                rect,
                0,
                Stroke::new(view.scale, Color32::from_black_alpha(95)),
                StrokeKind::Inside,
            );
            if options
                .category_options
                .as_ref()
                .is_none_or(|style| style.tooltip_icon)
            {
                view.tooltip_icon_color = Some(heat_color(view, fraction));
            }
        }
    }
    if let Some((track, vertical)) = legend {
        paint_heat_legend(view, scale, track, vertical, selected, hovered_value);
    }
    if show_y {
        for (index, &label) in y_labels
            .iter()
            .enumerate()
            .step_by((y_size / cell.y).ceil().max(1.0) as usize)
        {
            let at = pos2(
                plot.left() - y_offset,
                plot.top() + (row_slot(index) as f32 + 0.5) * cell.y,
            );
            style::text(
                &view.painter,
                at,
                Align2::RIGHT_CENTER,
                label,
                y_size,
                y_color,
                0.0,
            );
        }
    }
    if show_x {
        for (index, &label) in x_labels
            .iter()
            .enumerate()
            .step_by(x_labels.len().div_ceil(16).max(1))
        {
            let at = pos2(
                plot.left() + (index as f32 + 0.5) * cell.x,
                plot.bottom() + x_offset,
            );
            style::text(
                &view.painter,
                at,
                Align2::CENTER_TOP,
                label,
                x_size,
                x_color,
                options.x_label_rotate.to_radians(),
            );
        }
    }
}

fn heat_bounds(rect: Rect, options: &Style, scale: f32) -> Rect {
    if options.heatmap_smooth {
        let grid = [45.0, 35.0, 45.0, 35.0];
        return style::inset(
            rect,
            std::array::from_fn(|edge| {
                (grid[edge] + options.padding[edge].unwrap_or_default()) * scale
            }),
        );
    }
    let bottom = if options.show_x && options.show_x_label {
        ((options.x_label_size + 14.0) * scale).min(rect.height() * 0.35)
    } else {
        8.0 * scale
    };
    let left = if options.show_y && options.show_y_label {
        62.0 * scale
    } else {
        8.0 * scale
    };
    let defaults = [8.0 * scale, 8.0 * scale, bottom, left];
    let mut bounds = style::inset(
        rect,
        std::array::from_fn(|edge| {
            options.padding[edge].map_or(defaults[edge], |value| value * scale)
        }),
    );
    let horizontal = (rect.width() * 0.05).min(bounds.width() * 0.45);
    bounds.min.x += horizontal;
    bounds.max.x -= horizontal;
    if options.padding[2].is_none() {
        bounds.max.y -= (rect.height() * 0.1).min(bounds.height() * 0.45);
    }
    bounds
}

fn option_inset(view: &View<'_>, defaults: [f32; 4]) -> Rect {
    style::inset(
        view.rect,
        std::array::from_fn(|edge| {
            view.chart.style.padding[edge].map_or(defaults[edge], |edge| edge * view.scale)
        }),
    )
}

fn smooth_heat_field(
    view: &View<'_>,
    bounds: Rect,
    [columns, rows]: [usize; 2],
    values: &FxHashMap<(usize, usize), f64>,
    scale: Scale,
    selected: [f32; 2],
) {
    let resolution = |cells: usize, minimum: usize, maximum: usize| {
        let target = (cells * 10).clamp(minimum, maximum);
        if cells > target {
            target
        } else {
            target / cells * cells
        }
    };
    let width = resolution(columns, 24, 96);
    let height = resolution(rows, 20, 72);
    let sample = |t: f32, count: usize| {
        let index = (t * count as f32 - 0.5).clamp(0.0, (count - 1) as f32);
        let low = index.floor() as usize;
        let f = index.fract();
        (
            low,
            (low + 1).min(count - 1),
            f64::from(f * f * (3.0 - 2.0 * f)),
        )
    };
    let mut mesh = egui::Mesh::default();
    mesh.vertices.reserve((width + 1) * (height + 1));
    mesh.indices.reserve(width * height * 6);
    let at = |x, y| values.get(&(x, y)).copied().unwrap_or(scale.min);
    for y in 0..=height {
        let v = y as f32 / height as f32;
        let (top, bottom, fy) = sample(v, rows);
        for x in 0..=width {
            let u = x as f32 / width as f32;
            let (left, right, fx) = sample(u, columns);
            let first = egui::lerp(at(left, top)..=at(right, top), fx);
            let last = egui::lerp(at(left, bottom)..=at(right, bottom), fx);
            let value = egui::lerp(first..=last, fy);
            mesh.colored_vertex(
                bounds.min + vec2(u * bounds.width(), v * bounds.height()),
                heat_color(view, scale.unit(value)),
            );
        }
    }
    let stride = (width + 1) as u32;
    let masked = selected != [0.0, 1.0] || values.len() != columns * rows;
    for y in 0..height as u32 {
        for x in 0..width as u32 {
            if masked {
                let column = ((x as f32 + 0.5) * columns as f32 / width as f32) as usize;
                let row = ((y as f32 + 0.5) * rows as f32 / height as f32) as usize;
                if !values
                    .get(&(column, row))
                    .is_some_and(|value| (selected[0]..=selected[1]).contains(&scale.unit(*value)))
                {
                    continue;
                }
            }
            let index = y * stride + x;
            mesh.add_triangle(index, index + 1, index + stride + 1);
            mesh.add_triangle(index, index + stride + 1, index + stride);
        }
    }
    view.painter.add(Shape::mesh(mesh));
}

fn calendar_date(label: &str) -> Option<(i64, i64)> {
    let mut parts = label.split('-');
    let year: i64 = parts.next()?.parse().ok()?;
    let month: i64 = parts.next()?.parse().ok()?;
    let day: i64 = match parts.next() {
        Some(part) => {
            let end = part
                .find(|ch: char| !ch.is_ascii_digit())
                .unwrap_or(part.len());
            part.get(..end)?.parse().ok()?
        }
        None => 1,
    };
    if !(1..=9999).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let epoch_day = navigation::days_from_civil(year, month) + day - 1;
    (navigation::civil_from_days(epoch_day) == (year, month, day)).then_some((year, epoch_day))
}

#[test]
fn calendar_dates_follow_real_weekdays_and_validate_leap_days() {
    let (year, first) = calendar_date("2022-01").expect("valid month");
    let (_, february) = calendar_date("2022-02").expect("valid month");
    assert_eq!((first + 4).rem_euclid(7), 6);
    assert_eq!((february - first + 6) % 7, 2);
    assert_eq!(year, 2022);
    assert!(calendar_date("2024-02-29").is_some());
    assert!(calendar_date("2023-02-29").is_none());
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct CalendarSpan {
    start: i64,
    end: i64,
    first_weekday: usize,
    weeks: usize,
}

impl CalendarSpan {
    fn new(start: i64, end: i64) -> Option<Self> {
        if start > end {
            return None;
        }
        // Bound the per-day mesh even when a snapshot contains an extreme range.
        let end = end.min(start.saturating_add(36_599));
        let first_weekday = (start + 4).rem_euclid(7) as usize;
        let days = (end - start + 1) as usize;
        Some(Self {
            start,
            end,
            first_weekday,
            weeks: (first_weekday + days).div_ceil(7),
        })
    }

    fn contains(self, day: i64) -> bool {
        (self.start..=self.end).contains(&day)
    }

    fn slot(self, day: i64) -> usize {
        (day - self.start) as usize + self.first_weekday
    }
}

fn calendar_span(rows: &[Row], options: &Style) -> Option<CalendarSpan> {
    if let (Some((_, start)), Some((_, end))) = (
        calendar_date(&options.calendar_start),
        calendar_date(&options.calendar_end),
    ) {
        return CalendarSpan::new(start.min(end), start.max(end));
    }
    let mut days = rows
        .iter()
        .filter_map(|row| calendar_date(&row.label).map(|(_, day)| day));
    let first = days.next()?;
    let (mut start, mut end) = days.fold((first, first), |(min, max), day| {
        (min.min(day), max.max(day))
    });
    if options.calendar_show_year {
        let (first_year, _, _) = navigation::civil_from_days(start);
        let (last_year, _, _) = navigation::civil_from_days(end);
        start = navigation::days_from_civil(first_year.max(1), 1);
        let end_year = last_year.min(9999);
        end = if end_year < 9999 {
            navigation::days_from_civil(end_year.saturating_add(1), 1) - 1
        } else {
            navigation::days_from_civil(9999, 12) + 30
        };
    }
    CalendarSpan::new(start, end)
}

fn calendar_month(day: i64) -> (i64, i64) {
    let (year, month, _) = navigation::civil_from_days(day);
    (year, month)
}

#[test]
fn calendar_spans_keep_inclusive_endpoints_and_real_weekdays() {
    let (_, start) = calendar_date("2022-04-01").expect("valid start");
    let (_, end) = calendar_date("2022-06-30").expect("valid end");
    let span = CalendarSpan::new(start, end).expect("ordered range");
    assert_eq!(span.first_weekday, 5);
    assert_eq!(span.slot(start), 5);
    assert_eq!(span.slot(end), 95);
    assert_eq!(span.weeks, 14);
    assert!(span.contains(end));
    assert!(!span.contains(end + 1));
    assert!(CalendarSpan::new(end, start).is_none());
    assert_eq!(
        CalendarSpan::new(start, start + 5_000).unwrap().end,
        start + 5_000
    );
    assert_eq!(
        CalendarSpan::new(start, start + 50_000).unwrap().end,
        start + 36_599
    );
}

fn calendar(view: &mut View<'_>, scale: Scale) {
    let options = &view.chart.style;
    let rows = &view.chart.rows;
    let show_months = options.calendar_axes && options.show_x && options.show_x_label;
    let show_days = options.calendar_axes && options.show_y && options.show_y_label;
    let axis_font = options.x_label_size * view.scale;
    let scale_factor = view.scale;
    let span = calendar_span(rows, options);
    let bounds = option_inset(
        view,
        [
            if show_months {
                axis_font + (if span.is_some() { 6.0 } else { 10.0 }) * scale_factor
            } else {
                8.0 * scale_factor
            },
            if span.is_some() { 16.0 } else { 8.0 } * scale_factor,
            if span.is_some() { 18.0 } else { 8.0 } * scale_factor,
            if show_days {
                (if span.is_some() { 46.0 } else { 44.0 }) * scale_factor
            } else {
                8.0 * scale_factor
            },
        ],
    );
    let date_slots = span.map_or(0..rows.len(), |span| {
        span.first_weekday..span.slot(span.end) + 1
    });
    let weeks = span.map_or_else(|| date_slots.end.div_ceil(7).max(1), |span| span.weeks);
    let cell = vec2(bounds.width() / weeks as f32, bounds.height() / 7.0);
    if cell.x <= 0.0 || cell.y <= 0.0 {
        return;
    }
    let gap = (options.cell_gap * scale_factor).min(cell.min_elem() * 0.35);
    let cell_rect = |index: usize| {
        Rect::from_min_size(
            bounds.min + vec2((index / 7) as f32 * cell.x, (index % 7) as f32 * cell.y),
            cell,
        )
        .shrink(gap)
    };
    if span.is_some() {
        let fill = heat_color(view, 0.0);
        for index in date_slots.clone() {
            view.painter.rect_filled(cell_rect(index), 0.0, fill);
        }
    }
    for (row_index, row) in rows.iter().enumerate() {
        let Some(value) = row.value(0) else { continue };
        let slot = if let Some(span) = span {
            let Some((_, day)) = calendar_date(&row.label) else {
                continue;
            };
            if !span.contains(day) {
                continue;
            }
            span.slot(day)
        } else {
            row_index
        };
        let rect = cell_rect(slot);
        view.painter.rect_filled(
            rect,
            if span.is_some() {
                0.0
            } else {
                1.5 * scale_factor
            },
            heat_color(view, scale.unit(value)),
        );
        view.hit_datum(rect, row_index, row, 0, value);
    }
    if let Some(span) = span {
        let grid = Stroke::new(scale_factor, color(0x00000033));
        for week in 1..weeks {
            let x = bounds.left() + week as f32 * cell.x;
            view.painter
                .line_segment([pos2(x, bounds.top()), pos2(x, bounds.bottom())], grid);
        }
        let last_week_days = (date_slots.end - 1) % 7 + 1;
        for day in (1..7).step_by(2) {
            let y = bounds.top() + day as f32 * cell.y;
            let left = bounds.left()
                + if day < span.first_weekday {
                    cell.x
                } else {
                    0.0
                };
            let right = bounds.right() - if day > last_week_days { cell.x } else { 0.0 };
            view.painter
                .line_segment([pos2(left, y), pos2(right, y)], grid);
        }
        let cell_border = Stroke::new(
            options.cell_border_width * scale_factor,
            style::color_or(options.cell_border_color, Color32::WHITE),
        );
        if cell_border.width > 0.0 {
            for index in date_slots.clone() {
                let day = span.start + (index - span.first_weekday) as i64;
                let rect = cell_rect(index);
                view.painter
                    .line_segment([rect.left_top(), rect.left_bottom()], cell_border);
                view.painter
                    .line_segment([rect.left_top(), rect.right_top()], cell_border);
                if gap > 0.0 || !span.contains(day + 7) {
                    view.painter
                        .line_segment([rect.right_top(), rect.right_bottom()], cell_border);
                }
                if gap > 0.0 || index % 7 == 6 || !span.contains(day + 1) {
                    view.painter
                        .line_segment([rect.left_bottom(), rect.right_bottom()], cell_border);
                }
            }
        }
        let separator = Stroke::new(
            options.calendar_separator_width * scale_factor,
            color(options.calendar_separator_color),
        );
        if separator.width > 0.0 {
            for day in span.start..=span.end {
                let slot = span.slot(day);
                let rect = Rect::from_min_size(
                    bounds.min + vec2((slot / 7) as f32 * cell.x, (slot % 7) as f32 * cell.y),
                    cell,
                );
                let same_month =
                    |other| span.contains(other) && calendar_month(other) == calendar_month(day);
                if !same_month(day - 7) {
                    view.painter
                        .line_segment([rect.left_top(), rect.left_bottom()], separator);
                }
                if !span.contains(day + 7) {
                    view.painter
                        .line_segment([rect.right_top(), rect.right_bottom()], separator);
                }
                if slot % 7 == 0 || !same_month(day - 1) {
                    view.painter
                        .line_segment([rect.left_top(), rect.right_top()], separator);
                }
                if slot % 7 == 6 || !span.contains(day + 1) {
                    view.painter
                        .line_segment([rect.left_bottom(), rect.right_bottom()], separator);
                }
            }
        }
    }
    if show_days {
        let weekdays = [
            "星期日",
            "星期一",
            "星期二",
            "星期三",
            "星期四",
            "星期五",
            "星期六",
        ];
        for (index, name) in weekdays.into_iter().enumerate() {
            view.painter.text(
                pos2(
                    bounds.left() - 6.0 * scale_factor,
                    bounds.top() + (index as f32 + 0.5) * cell.y,
                ),
                Align2::RIGHT_CENTER,
                name,
                FontId::proportional(
                    (options.y_label_size * scale_factor)
                        .min((cell.y * 0.85).max(8.0 * scale_factor)),
                ),
                style::color_or(options.y_label_color, view.foreground),
            );
        }
    }
    if show_months {
        let mut months = Vec::new();
        if let Some(span) = span {
            let (mut year, mut month) = calendar_month(span.start);
            loop {
                let first = navigation::days_from_civil(year, month);
                let (next_year, next_month) = if month == 12 {
                    (year + 1, 1)
                } else {
                    (year, month + 1)
                };
                let next = navigation::days_from_civil(next_year, next_month);
                let from = span.slot(first.max(span.start)) / 7;
                let to = span.slot((next - 1).min(span.end)) / 7 + 1;
                months.push((
                    month,
                    bounds.left() + (from + to) as f32 * 0.5 * cell.x,
                    Align2::CENTER_BOTTOM,
                ));
                if next > span.end {
                    break;
                }
                (year, month) = (next_year, next_month);
            }
        } else {
            for month in 1..=12 {
                months.push((
                    month,
                    bounds.left() + bounds.width() * (month - 1) as f32 / 12.0,
                    Align2::LEFT_BOTTOM,
                ));
            }
        }
        for (month, x, align) in months {
            view.painter.text(
                pos2(x, bounds.top() - 5.0 * scale_factor),
                align,
                format!("{month}月"),
                FontId::proportional(axis_font),
                style::color_or(options.x_label_color, view.foreground),
            );
        }
    }
}

fn radial_heat(
    view: &mut View<'_>,
    scale: Scale,
    columns: &[&str],
    labels: &[&str],
    cells: impl Iterator<Item = (usize, usize)>,
    highlight: &mut CellHighlight,
) {
    let options = &view.chart.style;
    let bounds = option_inset(view, [0.0; 4]);
    let center = bounds.center();
    let outer = bounds.size().min_elem() * 0.005 * options.polar_outer_radius;
    let inner = outer * options.polar_inner_radius * 0.01;
    let radial_step = (outer - inner) / labels.len().max(1) as f32;
    let (start, span) = sweep(options, -FRAC_PI_2, TAU);
    let angle_step = span / columns.len().max(1) as f32;
    let border = Stroke::new(
        options.cell_border_width * view.scale,
        style::color_or(options.cell_border_color, color(options.grid)),
    );
    let geometry = cells
        .zip(&view.chart.rows)
        .enumerate()
        .filter_map(|(index, ((x, y), row))| {
            let value = row.value(0)?;
            let from = start + x as f32 * angle_step;
            let to = from + angle_step;
            let radius = inner + y as f32 * radial_step;
            let ring = Ring {
                center,
                inner: radius,
                outer: radius + radial_step,
                aspect: 1.0,
                perspective: 0.0,
            };
            Some((index, row, value, from, to, radius, ring))
        })
        .collect::<Vec<_>>();
    let hovered = view.pointer.and_then(|pointer| {
        let delta = pointer - center;
        geometry
            .iter()
            .rev()
            .find_map(|(index, _, _, from, to, _, ring)| {
                ((ring.inner..=ring.outer).contains(&delta.length())
                    && (delta.y.atan2(delta.x) - from).rem_euclid(TAU) < to - from)
                    .then_some(*index)
            })
    });
    highlight.advance(view.chart.rows.len(), hovered, view.elapsed);
    for (index, row, value, from, to, radius, ring) in geometry {
        let fill = emphasized_color(
            heat_color(view, scale.unit(value)),
            highlight.weights[index],
        );
        sector(view, ring, from, to, fill);
        if border.width > 0.0 && border.color.a() > 0 {
            view.painter.add(Shape::closed_line(
                super::radial::slice_contour(ring, from, to),
                border,
            ));
        }
        if hovered == Some(index) {
            view.hit_datum(view.painter.clip_rect(), index, row, 0, value);
        }
        if options.labels {
            view.label(
                polar(center, radius + radial_step * 0.5, (from + to) * 0.5, 1.0),
                Align2::CENTER_CENTER,
                row,
                value,
            );
        }
    }
    if options.show_x && options.polar_show_angle_axis {
        let font = options.x_label_size * view.scale;
        for (index, label) in columns
            .iter()
            .enumerate()
            .step_by(columns.len().div_ceil(18).max(1))
        {
            let angle = start + (index as f32 + 0.5) * angle_step;
            let at = polar(
                center,
                outer + options.polar_angle_offset * view.scale + font * 0.5,
                angle,
                1.0,
            );
            let align = if angle.cos() > 0.25 {
                Align2::LEFT_CENTER
            } else if angle.cos() < -0.25 {
                Align2::RIGHT_CENTER
            } else if angle.sin() < 0.0 {
                Align2::CENTER_BOTTOM
            } else {
                Align2::CENTER_TOP
            };
            view.painter.text(
                at,
                align,
                *label,
                FontId::proportional(font),
                style::color_or(options.x_label_color, view.foreground),
            );
        }
    }
    if options.show_y && options.polar_show_radius_axis {
        for (index, label) in labels
            .iter()
            .enumerate()
            .step_by(labels.len().div_ceil(10).max(1))
        {
            let radius = inner
                + (index as f32 + 0.5) * radial_step
                + options.polar_radius_offset * view.scale;
            view.painter.text(
                polar(center, radius, start, 1.0),
                Align2::CENTER_CENTER,
                *label,
                FontId::proportional(options.y_label_size * view.scale),
                style::color_or(options.y_label_color, view.foreground),
            );
        }
    }
}

fn emphasized_color(color: Color32, weight: f32) -> Color32 {
    let [r, g, b, alpha] = color.to_srgba_unmultiplied();
    let lift = |value: u8| (f32::from(value) * (1.0 + 0.1 * weight)).min(255.0) as u8;
    Color32::from_rgba_unmultiplied(lift(r), lift(g), lift(b), alpha)
}

fn heat_color(view: &View<'_>, amount: f32) -> Color32 {
    let count = view.chart.palette.len();
    if count < 2 {
        return style::mix(Color32::from_rgb(29, 55, 96), view.palette(0), amount);
    }
    let step = amount.clamp(0.0, 1.0) * (count - 1) as f32;
    let index = step.floor() as usize;
    style::mix(
        view.palette(index),
        view.palette((index + 1).min(count - 1)),
        step.fract(),
    )
}

fn heat_legend_track(
    s: &Style,
    content: Rect,
    bounds: Rect,
    scale: f32,
    heat: bool,
) -> Option<(Rect, bool)> {
    let font = s.legend_font_size * scale;
    let pad = 5.0 * scale;
    let vertical = !s.heat_legend_horizontal && super::legend::is_vertical(s.legend_position);
    let length = (s.heat_legend_length * scale).min(
        if vertical {
            bounds.height()
        } else {
            bounds.width()
        } * 0.85,
    );
    let thickness = (s.legend_marker_size * scale).min(bounds.size().min_elem() * 0.12);
    if length <= 0.0 || thickness <= 0.0 {
        return None;
    }
    let offset = vec2(
        s.heatmap_legend_offset_x * scale,
        s.heatmap_legend_offset_y * scale,
    );
    let rect = if vertical {
        let left = super::legend::is_left(s.legend_position);
        let label_space = font * 2.0 + pad;
        let x = if left {
            bounds.left() + label_space
        } else {
            bounds.right() - label_space - thickness
        };
        let y = match s.legend_position {
            LegendPosition::LeftTop | LegendPosition::RightTop => bounds.top(),
            LegendPosition::LeftBottom | LegendPosition::RightBottom => bounds.bottom() - length,
            _ => bounds.center().y - length * 0.5,
        };
        Rect::from_min_size(pos2(x, y), vec2(thickness, length))
    } else {
        let bottom = super::legend::is_bottom(s.legend_position);
        let y = if bottom {
            content.bottom() - thickness - font - pad * 2.0
        } else if heat && s.heatmap_smooth {
            content.top() + 4.0 * scale
        } else if heat {
            content.top() - 8.0 * scale
        } else {
            content.top() + 2.0 * scale
        };
        let x = match s.legend_position {
            LegendPosition::TopLeft | LegendPosition::BottomLeft => bounds.left(),
            LegendPosition::TopRight | LegendPosition::BottomRight => bounds.right() - length,
            _ => bounds.center().x - length * 0.5,
        };
        Rect::from_min_size(pos2(x, y), vec2(length, thickness))
    };
    Some((rect.translate(offset), vertical))
}

pub(super) fn heat_legend_hit(chart: &Chart, rect: Rect, scale: f32, point: Pos2) -> bool {
    let bounds = heat_bounds(rect, &chart.style, scale);
    heat_legend_track(&chart.style, rect, bounds, scale, true)
        .is_some_and(|(track, _)| track.expand(8.0 * scale).contains(point))
}

fn heat_plot_bounds(bounds: Rect, track: Rect, vertical: bool, s: &Style, scale: f32) -> Rect {
    let font = s.legend_font_size * scale;
    let pad = 5.0 * scale;
    if vertical {
        let left = super::legend::is_left(s.legend_position);
        let margin = font * 2.0 + track.width() + pad * 3.0;
        style::inset(
            bounds,
            [
                0.0,
                if left { 0.0 } else { margin },
                0.0,
                if left { margin } else { 0.0 },
            ],
        )
    } else {
        let mut plot = bounds;
        if super::legend::is_bottom(s.legend_position) {
            plot.max.y = plot.bottom().min(track.top() - pad);
        } else {
            let caption_gap = (s.legend_gap * 0.5 * scale).min(pad);
            plot.min.y = plot.top().max(track.bottom() + caption_gap + font * 1.2);
        }
        plot
    }
}

fn paint_heat_legend(
    view: &View<'_>,
    scale: Scale,
    rect: Rect,
    vertical: bool,
    selected: [f32; 2],
    hovered_value: Option<f32>,
) {
    let s = &view.chart.style;
    let font = s.legend_font_size * view.scale;
    let ink = style::color_or(s.legend_color, view.foreground);
    let pad = 5.0 * view.scale;
    let is_heat = view.chart.layout == L::Heat;
    let (a, b) = if vertical {
        let left = super::legend::is_left(s.legend_position);
        let (x, align) = if left {
            (rect.left() - pad, Align2::RIGHT_CENTER)
        } else {
            (rect.right() + pad, Align2::LEFT_CENTER)
        };
        (
            (pos2(x, rect.bottom()), align),
            (pos2(x, rect.top()), align),
        )
    } else {
        let text_y = rect.bottom() + (s.legend_gap * 0.5 * view.scale).min(pad);
        (
            (pos2(rect.left(), text_y), Align2::CENTER_TOP),
            (pos2(rect.right(), text_y), Align2::CENTER_TOP),
        )
    };
    const STEPS: usize = 32;
    let thickness = if vertical {
        rect.width()
    } else {
        rect.height()
    };
    for index in 0..STEPS {
        let t = index as f32 / STEPS as f32;
        let step = 1.0 / STEPS as f32;
        let cell = if vertical {
            Rect::from_min_size(
                pos2(rect.left(), rect.bottom() - rect.height() * (t + step)),
                vec2(thickness, rect.height() * step + 0.25),
            )
        } else {
            Rect::from_min_size(
                pos2(rect.left() + rect.width() * t, rect.top()),
                vec2(rect.width() * step + 0.25, thickness),
            )
        };
        let value = index as f32 / (STEPS - 1) as f32;
        let fill = if (selected[0]..=selected[1]).contains(&value) {
            heat_color(view, value)
        } else {
            Color32::from_gray(176)
        };
        view.painter.rect_filled(cell, 0, fill);
    }
    view.painter.rect_stroke(
        rect,
        view.scale,
        Stroke::new(view.scale, view.theme_grid()),
        StrokeKind::Inside,
    );
    if is_heat {
        let size = (s.heatmap_legend_handle_size * 0.01).clamp(0.16, 10.0);
        for value in selected {
            let center = if vertical {
                pos2(
                    rect.center().x,
                    egui::lerp(rect.bottom()..=rect.top(), value),
                )
            } else {
                pos2(
                    egui::lerp(rect.left()..=rect.right(), value),
                    rect.center().y,
                )
            };
            let dimensions = if vertical {
                vec2(rect.width() * size, 6.0 * view.scale)
            } else {
                vec2(6.0 * view.scale, rect.height() * size)
            };
            view.painter.rect(
                Rect::from_center_size(center, dimensions),
                3.0 * view.scale,
                heat_color(view, value),
                Stroke::new(view.scale, Color32::WHITE),
                StrokeKind::Inside,
            );
        }
    }
    if let Some(value) = hovered_value {
        let center = if vertical {
            pos2(
                rect.center().x,
                egui::lerp(rect.bottom()..=rect.top(), value),
            )
        } else {
            pos2(
                egui::lerp(rect.left()..=rect.right(), value),
                rect.center().y,
            )
        };
        view.painter.circle(
            center,
            5.0 * view.scale,
            heat_color(view, value),
            Stroke::new(2.0 * view.scale, Color32::WHITE),
        );
    }
    let labels = hovered_value.map_or(selected.map(Some), |value| [Some(value), None]);
    for ((point, align), fraction) in [a, b].into_iter().zip(labels) {
        let Some(fraction) = fraction else { continue };
        let point = if !is_heat {
            point
        } else if vertical {
            pos2(point.x, egui::lerp(rect.bottom()..=rect.top(), fraction))
        } else {
            pos2(egui::lerp(rect.left()..=rect.right(), fraction), point.y)
        };
        let value = scale.value(f64::from(fraction));
        let text = if is_heat && s.heatmap_smooth {
            view.value(value)
        } else {
            style::number(value, 3, false)
        };
        style::text(&view.painter, point, align, &text, font, ink, 0.0);
    }
}

fn waffle(view: &mut View<'_>) {
    let s = &view.chart.style;
    let rows = &view.chart.rows;
    let total = rows
        .iter()
        .enumerate()
        .filter(|(i, _)| view.active(*i))
        .map(|(_, r)| r.positive_total())
        .sum::<f64>();
    if total == 0.0 {
        return;
    }
    if s.waffle_auto_grid {
        waffle_auto_grid(view, total);
        waffle_tooltip(view, total);
        return;
    }
    let columns = if s.heatmap_cols > 0 {
        s.heatmap_cols.min(100)
    } else {
        10
    };
    let lines = if s.heatmap_rows > 0 {
        s.heatmap_rows.min(100)
    } else {
        10
    };
    let capacity = columns * lines;
    let counts = rows
        .iter()
        .enumerate()
        .filter(|(index, _)| view.active(*index))
        .map(|(index, row)| {
            let value = row.positive_total();
            (index, row, waffle_count(value, total, capacity))
        })
        .collect::<Vec<_>>();
    let used: usize = counts.iter().map(|(_, _, count)| count).sum();
    let drawn_columns = if s.waffle_column_major {
        used.div_ceil(lines).max(1)
    } else {
        columns
    };
    let drawn_lines = if s.waffle_column_major {
        lines
    } else {
        used.div_ceil(columns).max(1)
    };
    let width =
        (view.plot.width() / drawn_columns as f32).min(view.plot.height() / drawn_lines as f32);
    let gap = (s.waffle_item_gap * view.scale).min(width * 0.65);
    let (cell_w, cell_h) = if s.ext().waffle_non_square {
        (
            (view.plot.width() / drawn_columns as f32 - gap).max(1.0),
            (view.plot.height() / drawn_lines as f32 - gap).max(1.0),
        )
    } else {
        let size = (s.waffle_size * view.scale).min(width - gap);
        (size, size)
    };
    if cell_w <= 0.0 || cell_h <= 0.0 {
        return;
    }
    let step_x = cell_w + gap;
    let step_y = cell_h + gap;
    let origin = view.plot.center()
        - vec2(
            step_x * drawn_columns as f32 - gap,
            step_y * drawn_lines as f32 - gap,
        ) * 0.5;
    let mut used = 0;
    for (i, row, count) in counts {
        let value = row.positive_total();
        let end = used + count;
        for index in used..end {
            let (x, y) = if s.waffle_column_major {
                (index / lines, index % lines)
            } else {
                (index % columns, index / columns)
            };
            let point = origin + vec2(x as f32 * step_x, y as f32 * step_y);
            let cell = Rect::from_min_size(point, vec2(cell_w, cell_h));
            let radius = (s.waffle_corner_radius * view.scale).min(cell_w.min(cell_h) * 0.5);
            view.painter
                .rect_filled(cell, radius, view.row_color(row, i));
            view.painter.rect_stroke(
                cell,
                radius,
                Stroke::new(view.scale, Color32::from_rgb(169, 177, 201)),
                StrokeKind::Middle,
            );
            view.hit_datum(cell, i, row, 0, value);
        }
        used = end;
    }
    waffle_tooltip(view, total);
}

fn waffle_auto_grid(view: &mut View<'_>, total: f64) {
    let options = &view.chart.style;
    let scale = view.scale;
    let mut area = option_inset(view, [40.0, 50.0, 40.0, 50.0].map(|edge| edge * scale));
    if options.legend {
        if super::legend::is_bottom(options.legend_position) {
            area.max.y -= 20.0 * scale;
        } else if super::legend::is_left(options.legend_position) {
            area.min.x += 60.0 * scale;
        } else if super::legend::is_right(options.legend_position) {
            area.max.x -= 60.0 * scale;
        } else {
            area.min.y += 20.0 * scale;
        }
    }
    let size = options.waffle_size * scale;
    let gap = options.waffle_item_gap * scale;
    let step = size + gap;
    if !area.is_positive() || size <= 0.0 || step <= 0.0 {
        return;
    }
    // Bound the amount of geometry generated for extreme canvas sizes or data.
    let columns = (area.width() / step).floor().clamp(0.0, 256.0) as usize;
    let lines = (area.height() / step).floor().clamp(0.0, 256.0) as usize;
    if columns == 0 || lines == 0 {
        return;
    }
    let capacity = columns * lines;
    let origin = area.center() - vec2(step * columns as f32 - gap, step * lines as f32 - gap) * 0.5;
    let mut used = 0;
    for (index, row) in view.chart.rows.iter().enumerate() {
        if !view.active(index) {
            continue;
        }
        let value = row.positive_total();
        let count = waffle_auto_count(value, total, capacity);
        let end = (used + count).min(capacity);
        for cell_index in used..end {
            let (x, y) = if options.waffle_column_major {
                (cell_index / lines, cell_index % lines)
            } else {
                (cell_index % columns, cell_index / columns)
            };
            let cell =
                Rect::from_min_size(origin + vec2(x as f32, y as f32) * step, Vec2::splat(size));
            let radius = (options.waffle_corner_radius * scale).min(size * 0.5);
            view.painter
                .rect_filled(cell, radius, view.row_color(row, index));
            view.painter.rect_stroke(
                cell,
                radius,
                Stroke::new(scale, Color32::from_rgb(169, 177, 201)),
                StrokeKind::Middle,
            );
            view.hit_datum(cell, index, row, 0, value);
        }
        used = end;
    }
}

fn waffle_tooltip(view: &mut View<'_>, total: f64) {
    if !view.chart.style.tooltip {
        return;
    }
    let (Some(pointer), Some(hit)) = (view.pointer, view.last_hit.as_ref()) else {
        return;
    };
    let row = &view.chart.rows[hit.data_index];
    let style = &view.chart.style;
    let fallback = crate::model::CategoryStyle::radar_tooltip(style);
    let tooltip = style.category_options.as_ref().unwrap_or(&fallback);
    let value = special_tooltip_number(
        special_tooltip_fraction(hit.value, total, tooltip, false),
        tooltip,
        style,
    );
    let tint = view.row_color(row, hit.data_index);
    let entries = vec![(short(&row.label, 38), value, tint)];
    category::paint_tooltip(view, tooltip, pointer, &row.label, entries);
}

fn waffle_auto_count(value: f64, total: f64, capacity: usize) -> usize {
    if value <= 0.0 || total <= 0.0 {
        return 0;
    }
    ((value / total) * capacity as f64).floor() as usize
}

fn waffle_count(value: f64, total: f64, capacity: usize) -> usize {
    if value <= 0.0 || total <= 0.0 {
        return 0;
    }
    ((value / total) * capacity as f64).ceil() as usize
}

#[test]
fn waffle_rounds_each_category_up_without_losing_overflow_cells() {
    let values = [859.0, 652.0, 222.0, 435.0, 789.0, 789.0];
    let total = values.iter().sum();
    let counts = values.map(|value| waffle_count(value, total, 50));
    assert_eq!(counts, [12, 9, 3, 6, 11, 11]);
    assert_eq!(waffle_count(0.0, total, 50), 0);
}

#[test]
fn waffle_auto_grid_rounds_down_each_reference_category() {
    let values = [859.0, 652.0, 222.0, 435.0, 789.0, 789.0];
    let total = values.iter().sum();
    assert_eq!(
        values.map(|value| waffle_auto_count(value, total, 55)),
        [12, 9, 3, 6, 11, 11]
    );
    assert_eq!(
        values.map(|value| waffle_auto_count(value, total, 36)),
        [8, 6, 2, 4, 7, 7]
    );
    assert_eq!(
        values.map(|value| waffle_auto_count(value, total, 21)),
        [4, 3, 1, 2, 4, 4]
    );
    assert_eq!(waffle_auto_count(0.0, total, 55), 0);
    assert_eq!(waffle_auto_count(859.0, 859.0, 55), 55);
}

#[derive(Clone, Debug, Default)]
pub(super) struct CellHighlight {
    target: Option<usize>,
    started_at: Option<f64>,
    from: Vec<f32>,
    weights: Vec<f32>,
}

impl CellHighlight {
    pub fn is_animating(&self) -> bool {
        self.started_at.is_some()
    }

    fn advance(&mut self, count: usize, hovered: Option<usize>, now: f64) {
        self.weights.resize(count, 0.0);
        if self.target != hovered {
            self.target = hovered;
            self.from.clone_from(&self.weights);
            self.started_at = Some(now);
        }
        let Some(started) = self.started_at else {
            return;
        };
        let progress = ((now - started) / 0.3).clamp(0.0, 1.0) as f32;
        let eased = 1.0 - (1.0 - progress).powi(3);
        for (index, weight) in self.weights.iter_mut().enumerate() {
            let from = self.from.get(index).copied().unwrap_or(0.0);
            let target = f32::from(hovered == Some(index));
            *weight = from + (target - from) * eased;
        }
        if progress >= 1.0 {
            self.started_at = None;
        }
    }
}

#[cfg(test)]
#[test]
fn treemap_highlight_eases_for_three_hundred_milliseconds_and_reverses_smoothly() {
    let mut highlight = CellHighlight::default();
    highlight.advance(2, None, 0.0);
    highlight.advance(2, Some(0), 1.0);
    assert!(highlight.is_animating());
    highlight.advance(2, Some(0), 1.15);
    assert!((highlight.weights[0] - 0.875).abs() < 1e-5);
    let previous = highlight.weights[0];
    highlight.advance(2, Some(1), 1.15);
    assert_eq!(highlight.weights, [previous, 0.0]);
    highlight.advance(2, Some(1), 1.45);
    assert!(!highlight.is_animating());
    assert_eq!(highlight.weights, [0.0, 1.0]);
}

pub(super) fn treemap(view: &mut View<'_>, highlight: &mut CellHighlight) {
    let mut cells: Vec<_> = view
        .chart
        .rows
        .iter()
        .enumerate()
        .filter(|(_, row)| row.positive_total() > 0.0)
        .collect();
    cells.sort_by(|(_, a), (_, b)| b.positive_total().total_cmp(&a.positive_total()));
    let total = cells.iter().map(|(_, row)| row.positive_total()).sum();
    let area = option_inset(view, [8.0, 18.0, 8.0, 18.0].map(|inset| inset * view.scale));
    let mut geometry = Vec::with_capacity(cells.len());
    tiles(area, &cells, &mut geometry);
    let s = &view.chart.style;
    let ext = s.ext();
    let half_spacing = s.treemap_spacing * view.scale * 0.5;
    let spacing = |bounds: Rect| bounds.shrink(half_spacing.min(bounds.size().min_elem() * 0.38));
    let hovered = view.pointer.and_then(|point| {
        geometry
            .iter()
            .rev()
            .find_map(|(index, bounds)| spacing(*bounds).contains(point).then_some(*index))
    });
    highlight.advance(view.chart.rows.len(), hovered, view.elapsed);
    for (index, bounds) in geometry {
        let row = &view.chart.rows[index];
        let rect = spacing(bounds);
        let base = view.row_color(row, index);
        let fill = emphasized_color(base, highlight.weights[index]);
        let radius = s.treemap_border_radius * view.scale;
        if ext.treemap_shadow_blur > 0.0 {
            let sh_col = if ext.treemap_shadow_follows {
                base
            } else {
                style::color_or(
                    ext.treemap_shadow_colors
                        .get(index % ext.treemap_shadow_colors.len().max(1))
                        .copied()
                        .unwrap_or(0),
                    Color32::from_black_alpha(96),
                )
            };
            let expand = (ext.treemap_shadow_blur * view.scale * 0.35).clamp(1.0, 18.0);
            let offset =
                vec2(ext.treemap_shadow_offset_x, ext.treemap_shadow_offset_y) * view.scale;
            for step in [1.0_f32, 0.55] {
                view.painter.rect_filled(
                    rect.expand(expand * step).translate(offset),
                    radius + expand * step * 0.5,
                    sh_col.gamma_multiply(0.28 / step),
                );
            }
        }
        let border_col = if ext.treemap_border_follows {
            base
        } else {
            style::color_or(
                ext.treemap_border_colors
                    .get(index % ext.treemap_border_colors.len().max(1))
                    .copied()
                    .unwrap_or(0),
                style::color_or(row.border_color, lighter(base, 0.3)),
            )
        };
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        let gamma = fill.a() < 255 && crate::compositing::begin_gamma(&view.painter);
        view.painter.rect(
            rect,
            radius,
            fill,
            Stroke::new(s.treemap_border_width * view.scale, border_col),
            StrokeKind::Inside,
        );
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        if gamma {
            crate::compositing::end_gamma(&view.painter);
        }
        if rect.width() > view.font * 2.8 && rect.height() > view.font * 1.3 && s.labels {
            let painter = view
                .painter
                .with_clip_rect(view.painter.clip_rect().intersect(rect));
            let label = short(&row.label, (rect.width() / view.font) as usize);
            let value = if s.label_show_value {
                format!("{label}\n{}", view.value(row.positive_total()))
            } else {
                label
            };
            style::text(
                &painter,
                rect.center(),
                Align2::CENTER_CENTER,
                &value,
                s.label_font_size * view.scale,
                style::color_or(s.label_color, view.foreground),
                0.0,
            );
        }
        view.hit_datum(rect, index, row, 0, row.positive_total());
    }
    if s.tooltip
        && let (Some(index), Some(pointer)) = (hovered, view.pointer)
    {
        let row = &view.chart.rows[index];
        let fallback = crate::model::CategoryStyle::radar_tooltip(s);
        let tooltip = s.category_options.as_ref().unwrap_or(&fallback);
        let entries = vec![(
            short(&row.label, 38),
            special_tooltip_number(
                special_tooltip_fraction(row.positive_total(), total, tooltip, true),
                tooltip,
                s,
            ),
            view.series_color(0),
        )];
        category::paint_tooltip(view, tooltip, pointer, &row.label, entries);
    }
}

fn tiles(bounds: Rect, rows: &[(usize, &Row)], output: &mut Vec<(usize, Rect)>) {
    if bounds.width() < 1.0 || bounds.height() < 1.0 {
        return;
    }
    match rows {
        [] => {}
        &[(index, _)] => output.push((index, bounds)),
        _ => {
            let total = rows
                .iter()
                .map(|(_, row)| row.positive_total())
                .sum::<f64>();
            let mut used = 0.0;
            let mut stop = 0;
            for (_, row) in &rows[..rows.len() - 1] {
                used += row.positive_total();
                stop += 1;
                if used >= total * 0.5 {
                    break;
                }
            }
            let ratio = (used / total) as f32;
            let (mut a, mut b) = (bounds, bounds);
            if bounds.width() >= bounds.height() {
                a.max.x -= bounds.width() * (1.0 - ratio);
                b.min.x = a.max.x;
            } else {
                a.max.y -= bounds.height() * (1.0 - ratio);
                b.min.y = a.max.y;
            }
            tiles(a, &rows[..stop], output);
            tiles(b, &rows[stop..], output);
        }
    }
}

fn gantt(view: &mut View<'_>) {
    let s = &view.chart.style;
    let rows = view
        .chart
        .rows
        .iter()
        .take(view.row_count().min(30))
        .enumerate()
        .filter_map(|(index, row)| {
            let (start, end) = (row.start?, row.end?);
            if !start.is_finite() || !end.is_finite() {
                return None;
            }
            let (lo, hi) = if start <= end {
                (start, end)
            } else {
                (end, start)
            };
            Some((index, row, lo, hi))
        })
        .collect::<Vec<_>>();
    let time = Scale::new(
        view.chart
            .rows
            .iter()
            .take(30)
            .flat_map(|row| [row.start, row.end])
            .flatten(),
        false,
        s.minimum,
        s.maximum,
    );
    let bounds = navigation::bounds(s, view.rect, view.scale);
    if !bounds.is_positive() || rows.is_empty() {
        return;
    }
    let visible_rows = s.gantt_visible_rows.unwrap_or(rows.len()).min(rows.len());
    let first_row = navigation::scroll(view, bounds, 1, visible_rows, rows.len());
    let step = bounds.height() / visible_rows as f32;
    let calendar = navigation::Calendar::new(s, time).map(|calendar| {
        let first = navigation::scroll(view, bounds, 0, calendar.visible, calendar.total);
        calendar.frame(s, time, first)
    });
    let (time, ticks, tick_offset) = match &calendar {
        Some((time, ticks, offset)) => (*time, ticks.as_slice(), *offset),
        None => (time, view.chart.ticks.as_slice(), s.gantt_tick_offset),
    };
    let project = |time_ms| {
        bounds.left() + bounds.width() * ((time_ms - time.min) / (time.max - time.min)) as f32
    };
    let mut axes = Axes::new(view, time, false, None);
    axes.bounds = bounds;
    let axis_y = if s.gantt_x_top {
        bounds.top()
    } else {
        bounds.bottom()
    };
    if s.show_x && s.show_x_line {
        super::axes::axis_line(
            view,
            [pos2(bounds.left(), axis_y), pos2(bounds.right(), axis_y)],
            s.x_line_width,
            s.x_line_color,
            s.x_line_style,
        );
    }
    if s.show_y && s.show_y_line {
        super::axes::axis_line(
            view,
            [bounds.left_top(), bounds.left_bottom()],
            s.y_line_width,
            s.y_line_color,
            s.y_line_style,
        );
    }
    for tick in ticks
        .iter()
        .filter(|tick| (time.min..=time.max).contains(&tick.position))
    {
        let x = project(tick.position);
        if s.grid_x {
            axes.grid(view, x, true);
        }
        if s.show_x && s.show_x_ticks {
            let offset = s.x_tick_length * view.scale * if s.gantt_x_top { -1.0 } else { 1.0 };
            super::axes::axis_line(
                view,
                [pos2(x, axis_y), pos2(x, axis_y + offset)],
                s.x_tick_width,
                s.x_tick_color,
                crate::LineStyle::Solid,
            );
        }
        if s.show_x && s.show_x_label {
            let y = if s.gantt_x_top {
                bounds.top() - s.x_label_offset * view.scale
            } else {
                bounds.bottom() + s.x_label_offset * view.scale
            };
            let align = if s.gantt_x_top {
                Align2::CENTER_BOTTOM
            } else {
                Align2::CENTER_TOP
            };
            style::text(
                &view.painter,
                pos2(project(tick.position + tick_offset), y),
                align,
                &tick.label,
                s.x_label_size * view.scale,
                style::color_or(s.x_label_color, view.foreground),
                s.x_label_rotate.to_radians(),
            );
        }
    }
    let painter = view
        .painter
        .with_clip_rect(view.painter.clip_rect().intersect(bounds));
    for (slot, (i, row, start, end)) in rows
        .into_iter()
        .skip(first_row)
        .take(visible_rows)
        .enumerate()
    {
        let y = bounds.top() + (slot as f32 + 0.5) * step;
        let ext = s.ext();
        if s.grid_y && slot % ext.gantt_y_tick_interval.max(1) == 0 {
            axes.grid(view, y, false);
        }
        if slot % ext.gantt_y_label_interval.max(1) == 0 {
            axes.side_mark(view, y, &row.label, false, false);
        }
        if !view.active(i)
            || end < time.min
            || start > time.max
            || s.gantt_scroll_x && start == time.max
        {
            continue;
        }
        let fill = view.row_color(row, i);
        let left = project(start);
        let width = (project(end) - left).max(1.0);
        let height = if s.gantt_custom_height || s.gantt_height > 0.0 {
            s.gantt_height * view.scale
        } else {
            step * 0.55
        };
        if height <= 0.0 {
            continue;
        }
        let track = Rect::from_min_size(pos2(left, y - height * 0.5), vec2(width, height));
        let progress_value = row.value(0).unwrap_or(0.0).clamp(0.0, 1.0);
        let progress = progress_value as f32;
        let radius = (s.corner * view.scale).min(height * 0.5);
        painter.rect_filled(
            track,
            radius,
            style::color_or(row.plan_color, fill.gamma_multiply(0.38)),
        );
        let finished = gantt_finished(track, progress);
        if row.gradient_end != 0 && progress < 1.0 {
            style::Gradient {
                start: fill,
                end: color(row.gradient_end),
                middle: None,
                angle: 270.0,
            }
            .rectangle(&painter, finished);
        } else if progress < 1.0 {
            painter.rect_filled(finished, radius, fill);
        }
        if let Some(pointer) = view
            .pointer
            .filter(|pointer| track.intersect(bounds).contains(*pointer))
        {
            let hovered = if finished.contains(pointer) {
                finished
            } else {
                Rect::from_min_max(track.min, pos2(finished.left(), track.bottom()))
            };
            painter.rect_stroke(
                hovered,
                radius,
                Stroke::new(view.scale, Color32::WHITE),
                StrokeKind::Inside,
            );
            view.hit(track.intersect(bounds), row, 0, progress_value);
            if s.tooltip
                && let Some(options) = s.category_options.as_ref()
            {
                let fields = &s.tooltip_field_names;
                let name = if fields[1].is_empty() {
                    "name"
                } else {
                    &fields[1]
                };
                let start_name = if fields[0].is_empty() {
                    "startTime"
                } else {
                    &fields[0]
                };
                let value_name = if fields[2].is_empty() {
                    "value"
                } else {
                    &fields[2]
                };
                let end_name = if fields[3].is_empty() {
                    "endTime"
                } else {
                    &fields[3]
                };
                let decimals = options.tooltip_decimals.unwrap_or(s.precision);
                let power = 10_f64.powi(decimals as i32);
                let value = style::number(
                    (progress_value * power).round() / power,
                    decimals,
                    s.label_pad_zeros,
                );
                let entries = vec![
                    (short(name, 38), short(&row.label, 38), fill),
                    (short(start_name, 38), gantt_date(start), fill),
                    (short(end_name, 38), gantt_date(end), fill),
                    (short(value_name, 38), value, fill),
                ];
                super::category::paint_tooltip(view, options, pointer, "", entries);
            }
        }
    }
}

fn gantt_date(milliseconds: f64) -> String {
    let day = (milliseconds.clamp(-8.64e15, 8.64e15).floor() as i64).div_euclid(86_400_000);
    let (year, month, day) = navigation::civil_from_days(day);
    format!("{year:04}-{month:02}-{day:02}")
}

fn gantt_finished(track: Rect, progress: f32) -> Rect {
    Rect::from_min_max(
        pos2(
            track.left() + track.width() * progress.clamp(0.0, 1.0),
            track.top(),
        ),
        track.max,
    )
}

#[cfg(test)]
#[test]
fn gantt_progress_places_the_colored_part_after_the_planned_part() {
    let track = Rect::from_min_max(pos2(0.0, 0.0), pos2(300.0, 20.0));
    let finished = gantt_finished(track, 0.3);
    assert!((finished.left() - 90.0).abs() < 0.001);
    assert_eq!(finished.right(), track.right());

    let visible = finished.intersect(Rect::from_min_max(pos2(0.0, 0.0), pos2(100.0, 20.0)));
    assert!((visible.width() - 10.0).abs() < 0.001);
    assert_eq!(gantt_finished(track, 1.0).width(), 0.0);
}

fn box_plot(view: &mut View<'_>) {
    let mut plot_rect = view.rect;
    let zoom = super::zoom::category_track(view.chart, view.rect, view.scale)
        .map(|track| super::zoom::draw(view, track, view.row_count()));
    let available = zoom
        .as_ref()
        .map_or(0..view.row_count(), |(range, _)| range.clone());
    if let Some((_, bottom)) = zoom {
        plot_rect.max.y = bottom;
    }
    let s = &view.chart.style;
    let rows = &view.chart.rows;
    let initial = CategoryWindow::new(available.len(), true);
    let options = s.category_options.as_ref();
    let playback = options.map(|options| {
        Playback::new(
            options,
            available.len(),
            initial,
            s.animate.then_some(view.elapsed),
        )
        .offset_rows(available.start)
    });
    let shown = playback
        .as_ref()
        .map_or(available, |state| state.rows.clone());
    if shown.is_empty() {
        return;
    }
    let window = playback.as_ref().map_or(initial, |state| state.window);
    let scale = rounded(
        Scale::new(
            rows.iter()
                .flat_map(|row| row.values.iter().flatten())
                .copied(),
            true,
            s.minimum,
            s.maximum,
        ),
        s.minimum,
        s.maximum,
        s.axis_interval_y,
        s.axis_round_y,
    );
    let mut axes = Axes::new(view, scale, false, None);
    let defaults = [44.0, 12.0, 14.0, 36.0];
    axes.bounds = style::inset(
        plot_rect,
        std::array::from_fn(|i| s.padding[i].unwrap_or(defaults[i]) * view.scale),
    );
    let bounds = axes.bounds;
    let slot = bounds.width() / window.slots.max(1) as f32;
    if slot <= 0.0 {
        return;
    }
    let at = |v| bounds.bottom() - bounds.height() * scale.unit(v);
    axes.categories_in_window(view, &shown.clone().collect::<Vec<_>>(), None, window);
    let focus = playback
        .as_ref()
        .zip(options)
        .and_then(|(playback, options)| {
            if view.pointer.is_none()
                && options.playback == crate::chart_generated::CategoryPlaybackMode::Scroll
            {
                return None;
            }
            Focus::new(view, bounds, playback, options, false)
        });
    if let Some((focus, options)) = focus.as_ref().zip(options) {
        focus.shade(view, options);
    }
    for (position, i) in shown.clone().enumerate() {
        let row = &rows[i];
        let mut quartiles =
            std::array::from_fn::<_, 5, _>(|index| row.value(index).unwrap_or_default());
        quartiles.sort_by(f64::total_cmp);
        let [min, q1, median, q3, max] = quartiles;
        let x = bounds.left() + bounds.width() * window.fraction(position);
        let width = s.box_width.map_or(slot * 0.225, |width| {
            (width * view.scale * 0.5).min(slot * 0.4)
        });
        let fill = view.row_color(row, i);
        let stroke = Stroke::new(
            s.box_border * view.scale,
            style::color_or(row.border_color, fill),
        );
        view.painter
            .line_segment([pos2(x, at(min)), pos2(x, at(max))], stroke);
        for v in [min, max] {
            view.painter.hline(x - width..=x + width, at(v), stroke);
        }
        let rect = Rect::from_two_pos(pos2(x - width, at(q1)), pos2(x + width, at(q3)));
        view.painter.rect(
            rect,
            CornerRadius::same(1),
            style::color_or(row.plan_color, fill),
            stroke,
            StrokeKind::Inside,
        );
        view.painter.hline(rect.x_range(), at(median), stroke);
        view.hit(rect, row, 0, median);
        view.label(
            pos2(x, at(max) - 9.0 * view.scale),
            Align2::CENTER_CENTER,
            row,
            max,
        );
    }
    if let Some((focus, options)) = focus.as_ref().zip(options) {
        focus.guides(view, options);
        let row = &rows[focus.row];
        let mut values =
            std::array::from_fn::<_, 5, _>(|index| row.value(index).unwrap_or_default());
        values.sort_by(f64::total_cmp);
        if view.pointer.is_some() {
            view.hit_datum(focus.band, focus.row, row, 0, values[2]);
        }
        let tint = view.row_color(row, focus.row);
        let entries = [
            ("最大值", values[4]),
            ("上四分位数", values[3]),
            ("中位数", values[2]),
            ("下四分位数", values[1]),
            ("最小值", values[0]),
        ]
        .into_iter()
        .map(|(name, value)| (name.to_owned(), view.value(value), tint))
        .collect();
        let x = bounds.left() + bounds.width() * window.fraction(focus.row - shown.start);
        let anchor = view
            .pointer
            .unwrap_or_else(|| pos2(x, bounds.top() + bounds.height() * 0.25));
        category::paint_tooltip(view, options, anchor, "", entries);
    }
}

pub(super) fn bullet_bounds(view: &View<'_>) -> Rect {
    let s = &view.chart.style;
    let left = (view.rect.width() * 0.2).clamp(55.0 * view.scale, 150.0 * view.scale);
    let defaults = [
        if s.legend {
            13.0 * view.scale
        } else {
            8.0 * view.scale
        },
        (view.rect.width() * 0.1).max(12.0 * view.scale),
        7.0 * view.scale,
        left,
    ];
    style::inset(
        view.rect,
        std::array::from_fn(|index| {
            s.padding[index].map_or(defaults[index], |padding| padding * view.scale)
        }),
    )
}

pub(super) fn bullet_range_color(view: &View<'_>, index: usize) -> Color32 {
    let defaults = [0x496579ff, 0x344e62ff, 0x23384bff];
    color(
        view.chart
            .style
            .bullet_range_colors
            .get(index)
            .copied()
            .unwrap_or(defaults[index.min(2)]),
    )
}

#[derive(Clone, Copy, Debug)]
struct BulletMark {
    from: f32,
    to: f32,
    opacity: f32,
}

#[derive(Clone, Debug, Default)]
struct BulletGeometry {
    ranges: Vec<Option<BulletMark>>,
    actual: Option<BulletMark>,
    target: Option<BulletMark>,
}

#[derive(Clone, Debug, Default)]
pub(super) struct BulletTransition {
    hidden: Option<u32>,
    started_at: Option<f64>,
    from: Vec<BulletGeometry>,
    current: Vec<BulletGeometry>,
}

impl BulletTransition {
    pub(super) fn is_animating(&self) -> bool {
        self.started_at.is_some()
    }

    fn advance(&mut self, hidden: u32, now: f64, target: &[BulletGeometry]) {
        if self.hidden.is_none() {
            self.hidden = Some(hidden);
        } else if self.hidden != Some(hidden) {
            self.hidden = Some(hidden);
            self.from.clone_from(&self.current);
            self.started_at = Some(now);
        }
        let Some(started_at) = self.started_at else {
            self.current = target.to_vec();
            return;
        };
        let progress = if now < started_at {
            1.0
        } else {
            ((now - started_at) / 0.5).clamp(0.0, 1.0) as f32
        };
        if progress >= 1.0 {
            self.started_at = None;
            self.from.clear();
            self.current = target.to_vec();
            return;
        }
        let eased = if progress < 0.5 {
            4.0 * progress.powi(3)
        } else {
            1.0 - (-2.0 * progress + 2.0).powi(3) / 2.0
        };
        self.current = target
            .iter()
            .enumerate()
            .map(|(index, next)| {
                let old = self.from.get(index);
                BulletGeometry {
                    ranges: (0..next.ranges.len())
                        .map(|range| {
                            blend_bullet_mark(
                                old.and_then(|item| item.ranges.get(range).copied().flatten()),
                                next.ranges[range],
                                eased,
                            )
                        })
                        .collect(),
                    actual: blend_bullet_mark(old.and_then(|item| item.actual), next.actual, eased),
                    target: blend_bullet_mark(old.and_then(|item| item.target), next.target, eased),
                }
            })
            .collect();
    }
}

fn blend_bullet_mark(
    old: Option<BulletMark>,
    next: Option<BulletMark>,
    t: f32,
) -> Option<BulletMark> {
    let collapse = |mark: BulletMark| BulletMark {
        to: mark.from,
        opacity: 0.0,
        ..mark
    };
    let (old, next) = match (old, next) {
        (Some(old), Some(next)) => (old, next),
        (Some(old), None) => (old, collapse(old)),
        (None, Some(next)) => (collapse(next), next),
        (None, None) => return None,
    };
    Some(BulletMark {
        from: egui::lerp(old.from..=next.from, t),
        to: egui::lerp(old.to..=next.to, t),
        opacity: egui::lerp(old.opacity..=next.opacity, t),
    })
}

struct BulletRow {
    geometry: BulletGeometry,
    minimum: f64,
    maximum: f64,
    interval: f64,
    has_data: bool,
}

fn bullet_row(view: &View<'_>, row: &Row) -> BulletRow {
    let s = &view.chart.style;
    let actual = row.value(0);
    let target = row.value(1);
    let mut limits = row
        .values
        .iter()
        .skip(2)
        .flatten()
        .copied()
        .filter(|value| value.is_finite() && *value > 0.0)
        .collect::<Vec<_>>();
    limits.sort_by(f64::total_cmp);
    limits.dedup();
    if limits.is_empty() {
        let end = actual
            .unwrap_or_default()
            .max(target.unwrap_or_default())
            .max(1.0);
        limits = vec![end * 0.4, end * 0.7, end];
    }
    let minimum = s.minimum.unwrap_or(0.0);
    let mut previous = minimum;
    let mut total = minimum;
    let mut segments = Vec::with_capacity(limits.len());
    let mut has_data = false;
    for (index, limit) in limits.into_iter().enumerate() {
        let width = (limit - previous).max(0.0);
        if view.active(index + 2) {
            let from = total;
            total += width;
            segments.push(Some((from, total)));
            has_data = true;
        } else {
            segments.push(None);
        }
        previous = limit;
    }
    let actual = actual.filter(|_| view.active(0));
    let target = target.filter(|_| view.active(1));
    has_data |= actual.is_some() || target.is_some();
    let raw_maximum = s
        .maximum
        .unwrap_or(
            total
                .max(actual.unwrap_or(minimum))
                .max(target.unwrap_or(minimum)),
        )
        .max(minimum);
    let span = (raw_maximum - minimum).max(1e-12);
    let interval = s.bullet_axis_divisions.map_or(span / 2.0, |divisions| {
        nice_tick_size(
            Scale {
                min: minimum,
                max: raw_maximum,
            },
            f64::from((divisions - 1.0).max(1.0)),
        )
        .unwrap_or(span / 2.0)
    });
    let maximum = if s.maximum.is_none() && s.bullet_axis_divisions.is_some() {
        minimum + (span / interval).ceil() * interval
    } else {
        raw_maximum
    };
    let span = (maximum - minimum).max(f64::MIN_POSITIVE);
    let fraction = |value: f64| ((value - minimum) / span).clamp(0.0, 1.0) as f32;
    let mark = |from, to| BulletMark {
        from: fraction(from),
        to: fraction(to),
        opacity: 1.0,
    };
    BulletRow {
        geometry: BulletGeometry {
            ranges: segments
                .into_iter()
                .map(|segment| segment.map(|(from, to)| mark(from, to)))
                .collect(),
            actual: actual.map(|value| mark(minimum, value)),
            target: target.map(|value| mark(value, value)),
        },
        minimum,
        maximum,
        interval,
        has_data,
    }
}

pub(super) fn bullet(view: &mut View<'_>, transition: &mut BulletTransition) {
    let s = &view.chart.style;
    let rows = &view.chart.rows[..view.row_count()];
    let plot = bullet_bounds(view);
    let slot = plot.height() / rows.len().max(1) as f32;
    if !plot.is_positive() {
        return;
    }
    let slot_height = slot * (1.0 - s.bullet_calibration_space / 180.0 * 0.4);
    let band_height = (s.bullet_band_height * view.scale).min(slot_height * 0.82);
    let calculated = rows
        .iter()
        .map(|row| bullet_row(view, row))
        .collect::<Vec<_>>();
    let target = calculated
        .iter()
        .map(|row| row.geometry.clone())
        .collect::<Vec<_>>();
    transition.advance(view.hidden, view.unix_seconds, &target);
    let mut bullet_label_buf = String::new();
    for (index, row) in rows.iter().enumerate() {
        let center_y = plot.top() + (index as f32 + 0.5) * slot;
        let actual = row.value(0).unwrap_or_default();
        let target = row.value(1).unwrap_or_default();
        let values = &calculated[index];
        let geometry = &transition.current[index];
        let span = (values.maximum - values.minimum).max(f64::MIN_POSITIVE);
        let step =
            |value: f64| ((value - values.minimum) / span).clamp(0.0, 1.0) as f32 * plot.width();
        let rect = |mark: BulletMark, height| {
            Rect::from_min_size(
                pos2(
                    plot.left() + plot.width() * mark.from,
                    center_y - height * 0.5,
                ),
                vec2((mark.to - mark.from).max(0.0) * plot.width(), height),
            )
        };
        for (i, mark) in geometry.ranges.iter().enumerate() {
            let Some(mark) = *mark else { continue };
            let range = rect(mark, band_height);
            let end = range.right();
            if range.is_positive() && mark.opacity > 0.0 {
                view.painter.rect_filled(
                    range,
                    1,
                    bullet_range_color(view, i).gamma_multiply(mark.opacity),
                );
                if s.bullet_show_range_labels
                    && let Some(label) = s.bullet_range_labels.get(i)
                {
                    style::text(
                        &view.painter,
                        range.center() - vec2(0.0, band_height * 0.24),
                        Align2::CENTER_CENTER,
                        label,
                        view.font.min(band_height * 0.3),
                        view.foreground,
                        0.0,
                    );
                }
            }
            if s.grid_y && range.is_positive() && mark.opacity > 0.0 {
                view.painter.vline(
                    end,
                    range.y_range(),
                    Stroke::new(view.scale, color(0xffffff38)),
                );
            }
        }
        if let Some(mark) = geometry.actual {
            let actual_rect = rect(mark, (s.bullet_actual_width * view.scale).min(slot_height));
            if actual_rect.is_positive() && mark.opacity > 0.0 {
                let actual_fill = style::color_or(s.bullet_actual_color, view.series_color(0))
                    .gamma_multiply(mark.opacity);
                view.painter.rect_filled(actual_rect, 1, actual_fill);
                if s.ext().bullet_actual_text_visible {
                    bullet_label_buf.clear();
                    bullet_label_buf.reserve(24);
                    style::push_number(
                        &mut bullet_label_buf,
                        actual,
                        s.precision,
                        s.label_pad_zeros,
                    );
                    bullet_label_buf.push_str(s.ext().bullet_actual_unit.trim());
                    style::text(
                        &view.painter,
                        pos2(actual_rect.right() + 4.0 * view.scale, center_y),
                        Align2::LEFT_CENTER,
                        &bullet_label_buf,
                        s.ext().bullet_actual_font_size * view.scale,
                        style::color_or(s.ext().bullet_actual_font_color, view.foreground),
                        0.0,
                    );
                }
                if view.active(0) {
                    view.hit(actual_rect.expand(2.0 * view.scale), row, 0, actual);
                }
            }
        }
        if let Some(mark) = geometry.target {
            let limit = if s.bullet_axis_divisions.is_some() {
                slot_height * 0.72
            } else {
                band_height
            };
            let height = (s.bullet_target_width * view.scale).min(limit) * 0.5;
            let x = plot.left() + plot.width() * mark.from;
            let target_col = style::color_or(s.bullet_target_color, view.series_color(1))
                .gamma_multiply(mark.opacity);
            view.painter.line_segment(
                [pos2(x, center_y - height), pos2(x, center_y + height)],
                Stroke::new(s.bullet_target_stroke * view.scale, target_col),
            );
            if s.ext().bullet_target_text_visible {
                bullet_label_buf.clear();
                bullet_label_buf.reserve(24);
                style::push_number(
                    &mut bullet_label_buf,
                    target,
                    s.precision,
                    s.label_pad_zeros,
                );
                bullet_label_buf.push_str(s.ext().bullet_target_unit.trim());
                style::text(
                    &view.painter,
                    pos2(x, center_y - height - 2.0 * view.scale),
                    Align2::CENTER_BOTTOM,
                    &bullet_label_buf,
                    s.ext().bullet_target_font_size * view.scale,
                    style::color_or(s.ext().bullet_target_font_color, view.foreground),
                    0.0,
                );
            }
            let hit =
                Rect::from_center_size(pos2(x, center_y), vec2(6.0 * view.scale, height * 2.0));
            if view.active(1) {
                view.hit(hit, row, 1, target);
            }
        }
        if s.show_x && s.show_x_label && values.has_data && values.maximum > values.minimum {
            let label_size = s.x_label_size.min(12.0) * view.scale;
            let label_y = (center_y + slot_height * 0.5).min(view.rect.bottom() - label_size * 1.2);
            for tick in 0..=(span / values.interval + 0.0001).min(10.0) as usize {
                let value = values.minimum + tick as f64 * values.interval;
                style::text(
                    &view.painter,
                    pos2(plot.left() + step(value), label_y),
                    Align2::CENTER_TOP,
                    &group_axis_digits(style::number(value, s.precision.max(2), false)),
                    label_size,
                    style::color_or(s.x_label_color, view.foreground),
                    0.0,
                );
            }
        }
        style::text(
            &view.painter,
            pos2(plot.left() - 8.0 * view.scale, center_y),
            Align2::RIGHT_CENTER,
            &row.label,
            s.bullet_category_size.min(48.0) * view.scale,
            style::color_or(s.bullet_category_color, view.foreground),
            0.0,
        );
    }
}

fn sankey(view: &mut View<'_>) {
    let s = &view.chart.style;
    let rows = &view.chart.rows;
    let mut names = BTreeMap::new();
    let mut edges = Vec::new();
    for row in rows
        .iter()
        .filter(|row| !row.from.is_empty() && !row.to.is_empty())
        .take(1000)
    {
        let value = row.positive_total();
        if value == 0.0 {
            continue;
        }
        let id = names.len();
        let source = *names.entry(row.from.as_str()).or_insert(id);
        let id = names.len();
        let target = *names.entry(row.to.as_str()).or_insert(id);
        if source != target {
            edges.push((source, target, value, row));
        }
    }
    if edges.is_empty() {
        return;
    }
    let count = names.len();
    let mut layers = vec![0_usize; count];
    let mut inbound = vec![0_usize; count];
    let mut outgoing = vec![Vec::new(); count];
    let mut weights = vec![(0.0_f64, 0.0_f64); count];
    for &(from, to, value, _) in &edges {
        inbound[to] += 1;
        outgoing[from].push(to);
        weights[from].0 += value;
        weights[to].1 += value;
    }
    let mut ready: Vec<_> = (0..count).filter(|&i| inbound[i] == 0).collect();
    while let Some(from) = ready.pop() {
        for &to in &outgoing[from] {
            layers[to] = layers[to].max(layers[from] + 1);
            inbound[to] -= 1;
            if inbound[to] == 0 {
                ready.push(to);
            }
        }
    }
    let depth = layers.iter().copied().max().unwrap_or(0).max(1);
    if layers.iter().all(|&step| step == 0) {
        for &(_, to, _, _) in &edges {
            layers[to] = to % 2;
        }
    }
    let side = if s.labels { 45.0 } else { 10.0 };
    let defaults = [12.0, side, 12.0, side];
    let bounds = style::inset(
        view.rect,
        std::array::from_fn(|edge| s.padding[edge].unwrap_or(defaults[edge]) * view.scale),
    );
    let unclipped = if s.animate && view.elapsed < 1.0 {
        let mut clip = view.painter.clip_rect();
        let progress = view.elapsed.clamp(0.0, 1.0) as f32;
        clip.max.x = clip
            .max
            .x
            .min(egui::lerp(bounds.left()..=bounds.right(), progress));
        let painter = view.painter.with_clip_rect(clip);
        let previous = std::mem::replace(&mut view.painter, painter);
        let pointer = view.pointer;
        view.pointer = pointer.filter(|point| clip.contains(*point));
        Some((previous, pointer))
    } else {
        None
    };
    let node_width =
        (s.sankey_node_width * view.scale).min(bounds.width() / (depth + 1) as f32 * 0.8);
    let nodes_on_layer = (0..=depth)
        .map(|level| layers.iter().filter(|&&step| step == level).count())
        .max()
        .unwrap_or(1);
    let gap =
        (s.sankey_node_gap * view.scale).min(bounds.height() * 0.35 / nodes_on_layer.max(1) as f32);
    let mut layer_sizes = vec![0_usize; depth + 1];
    let mut layer_totals = vec![0.0_f64; depth + 1];
    for (index, &layer) in layers.iter().enumerate() {
        layer_sizes[layer] += 1;
        layer_totals[layer] += weights[index].0.max(weights[index].1);
    }
    let flow_scale = layer_sizes
        .iter()
        .zip(&layer_totals)
        .filter(|&(_, total)| *total > 0.0)
        .map(|(&size, &total)| {
            f64::from((bounds.height() - gap * size.saturating_sub(1) as f32).max(1.0)) / total
        })
        .fold(f64::INFINITY, f64::min);
    let mut positions = vec![Rect::NOTHING; count];
    let mut palette_indices = vec![0_usize; count];
    let mut palette_index = 0;
    for depth_index in 0..=depth {
        let x = bounds.left() + (bounds.width() - node_width) * depth_index as f32 / depth as f32;
        let height = (layer_totals[depth_index] * flow_scale) as f32
            + gap * layer_sizes[depth_index].saturating_sub(1) as f32;
        let mut y = bounds.top() + (bounds.height() - height).max(0.0) * 0.5;
        let mut nodes = (0..count)
            .filter(|&i| layers[i] == depth_index)
            .collect::<Vec<_>>();
        nodes.sort_by(|&a, &b| {
            weights[b]
                .0
                .max(weights[b].1)
                .total_cmp(&weights[a].0.max(weights[a].1))
                .then_with(|| a.cmp(&b))
        });
        for i in nodes {
            let height = (weights[i].0.max(weights[i].1) * flow_scale) as f32;
            positions[i] = Rect::from_min_size(pos2(x, y), vec2(node_width, height));
            palette_indices[i] = palette_index;
            palette_index += 1;
            y += height + gap;
        }
    }
    edges.sort_by(|a, b| {
        layers[a.0]
            .cmp(&layers[b.0])
            .then_with(|| positions[a.0].top().total_cmp(&positions[b.0].top()))
            .then_with(|| positions[a.1].top().total_cmp(&positions[b.1].top()))
    });
    let mut used_from = vec![0.0; count];
    let mut used_to = vec![0.0; count];
    for (from, to, value, row) in edges {
        let a = positions[from].right_top() + vec2(0.0, used_from[from]);
        let b = positions[to].left_top() + vec2(0.0, used_to[to]);
        let width = (value * flow_scale) as f32;
        used_from[from] += width;
        used_to[to] += width;
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        let opacity =
            s.sankey_link_opacity * crate::compositing::area_gradient_opacity_factor(&view.painter);
        #[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
        let opacity = s.sankey_link_opacity;
        let fill = view.palette(palette_indices[from]).gamma_multiply(opacity);
        let end = if s.sankey_gradient {
            view.palette(palette_indices[to]).gamma_multiply(opacity)
        } else {
            fill
        };
        let mut mesh = egui::Mesh::default();
        let at = |t: f32| {
            pos2(
                a.x + (b.x - a.x) * t,
                a.y + (b.y - a.y) * t * t * (3.0 - 2.0 * t),
            )
        };
        for i in 0..20 {
            let t = i as f32 / 20.0;
            let next = (i + 1) as f32 / 20.0;
            let (a, b) = (at(t), at(next));
            let (ca, cb) = (style::mix(fill, end, t), style::mix(fill, end, next));
            quad(
                &mut mesh,
                [a, b, b + vec2(0.0, width), a + vec2(0.0, width)],
                [ca, cb, cb, ca],
            );
        }
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        let gamma = crate::compositing::begin_gamma(&view.painter);
        view.painter.add(Shape::mesh(mesh));
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        if gamma {
            crate::compositing::end_gamma(&view.painter);
        }
        let is_hovered = view.pointer.is_some_and(|point| {
            let t = (point.x - a.x) / (b.x - a.x);
            (0.0..=1.0).contains(&t) && (0.0..=width).contains(&(point.y - at(t).y))
        });
        if s.sankey_link_opacity > 0.0 && is_hovered {
            let data_index = view
                .chart
                .rows
                .iter()
                .position(|candidate| std::ptr::eq(candidate, row))
                .unwrap_or(0);
            view.last_hit = Some(super::ChartElementHit {
                series_index: 0,
                data_index,
                category: format!("{} -> {}", row.from, row.to),
                value,
            });
            if s.tooltip {
                view.tooltip_icon_color = Some(view.palette(palette_indices[from]));
                view.hit = Some(format!(
                    "{} to {} : {}",
                    short(&row.from, 24),
                    short(&row.to, 24),
                    view.value(value)
                ));
            }
        }
    }
    for (name, id) in names {
        let rect = positions[id];
        view.painter
            .rect_filled(rect, 0, view.palette(palette_indices[id]));
        let hovered = view.pointer.is_some_and(|point| rect.contains(point));
        if hovered {
            let val = weights[id].0.max(weights[id].1);
            view.last_hit = Some(super::ChartElementHit {
                series_index: 0,
                data_index: id,
                category: (*name).to_owned(),
                value: val,
            });
            if s.tooltip {
                view.tooltip_icon_color = Some(view.palette(palette_indices[id]));
                view.hit = Some(format!("{name} : {}", view.value(val)));
            }
        }
        let (point, align) = if hovered && !s.labels && layers[id] == depth {
            (rect.left_center() - vec2(3.0, 0.0), Align2::RIGHT_CENTER)
        } else if (hovered && !s.labels) || layers[id] == depth {
            (rect.right_center() + vec2(3.0, 0.0), Align2::LEFT_CENTER)
        } else {
            (rect.left_center() - vec2(3.0, 0.0), Align2::RIGHT_CENTER)
        };
        if s.labels || hovered {
            style::text(
                &view.painter,
                point,
                align,
                name,
                s.label_font_size * view.scale,
                style::color_or(s.label_color, view.theme_ink()),
                0.0,
            );
        }
    }
    if let Some((painter, pointer)) = unclipped {
        view.painter = painter;
        view.pointer = pointer;
    }
}

#[cfg(test)]
mod extended_tests {
    use egui::{Color32, Context, Pos2, RawInput, Rect, Shape, vec2};

    use crate::{Chart, ChartLayout, Row, Series, Style, model::ExtendedStyle};

    fn render_special(chart: &Chart, size: egui::Vec2) -> Vec<egui::epaint::ClippedShape> {
        let ctx = Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, size);
        let mut hidden = 0;
        let mut out = ctx.run_ui(
            RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            },
            |_| super::super::draw(&ctx, chart, rect, None, false, &mut hidden, 0.0),
        );
        out.textures_delta.clear();
        out.shapes
    }

    #[test]
    fn treemap_extended_shadow_and_border_follows() {
        let make = |shadow_blur: f32| Chart {
            layout: ChartLayout::Treemap,
            rows: vec![
                Row {
                    label: "A".into(),
                    values: vec![Some(50.0)],
                    ..Row::default()
                },
                Row {
                    label: "B".into(),
                    values: vec![Some(30.0)],
                    ..Row::default()
                },
            ],
            series: vec![Series::default()],
            palette: vec![0x1087_e4ff, 0xb4cb_ebff],
            style: Style {
                treemap_border_width: 2.0,
                extended: Some(Box::new(ExtendedStyle {
                    treemap_shadow_blur: shadow_blur,
                    treemap_shadow_colors: vec![0x0000_0088],
                    treemap_border_follows: true,
                    ..Default::default()
                })),
                ..Style::default()
            },
            ..Default::default()
        };
        let plain = render_special(&make(0.0), vec2(400.0, 260.0));
        let shadowed = render_special(&make(8.0), vec2(400.0, 260.0));
        let rect_count = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .filter(|s| matches!(s.shape, Shape::Rect(_)))
                .count()
        };
        assert!(
            rect_count(&shadowed) > rect_count(&plain),
            "expected treemap shadow rects to increase rect count ({} > {})",
            rect_count(&shadowed),
            rect_count(&plain)
        );
    }

    #[test]
    fn bullet_extended_actual_and_target_text() {
        let chart = Chart {
            layout: ChartLayout::Bullet,
            rows: vec![Row {
                label: "指标一".into(),
                values: vec![Some(80.0), Some(90.0), Some(100.0)],
                ..Row::default()
            }],
            series: vec![Series::default()],
            style: Style {
                precision: 0,
                extended: Some(Box::new(ExtendedStyle {
                    bullet_actual_text_visible: true,
                    bullet_actual_unit: "件".into(),
                    bullet_target_text_visible: true,
                    bullet_target_unit: "件".into(),
                    ..Default::default()
                })),
                ..Style::default()
            },
            ..Default::default()
        };
        let shapes = render_special(&chart, vec2(460.0, 240.0));
        let texts: Vec<_> = shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) => Some(t.galley.job.text.clone()),
                _ => None,
            })
            .collect();
        assert!(
            texts.iter().any(|t| t == "80件") && texts.iter().any(|t| t == "90件"),
            "expected bullet actual 80件 and target 90件 labels, got {texts:?}"
        );
    }

    #[test]
    fn gantt_extended_y_label_and_tick_intervals() {
        let rows: Vec<_> = (1..=4)
            .map(|i| Row {
                label: format!("任务{i}"),
                start: Some(f64::from(i) * 10.0),
                end: Some(f64::from(i) * 10.0 + 20.0),
                ..Row::default()
            })
            .collect();
        let make = |interval: usize| Chart {
            layout: ChartLayout::Gantt,
            rows: rows.clone(),
            style: Style {
                show_y: true,
                show_y_label: true,
                grid_y: true,
                extended: Some(Box::new(ExtendedStyle {
                    gantt_y_label_interval: interval,
                    gantt_y_tick_interval: interval,
                    ..Default::default()
                })),
                ..Style::default()
            },
            ..Default::default()
        };
        let every = render_special(&make(1), vec2(460.0, 260.0));
        let skipped = render_special(&make(2), vec2(460.0, 260.0));
        let task_labels = |shapes: &[egui::epaint::ClippedShape]| {
            shapes
                .iter()
                .filter(
                    |s| matches!(&s.shape, Shape::Text(t) if t.galley.job.text.starts_with("任务")),
                )
                .count()
        };
        assert_eq!(task_labels(&every), 4);
        assert_eq!(task_labels(&skipped), 2);
    }

    #[test]
    fn progress_extended_ring_round_and_follow_color() {
        let fill_color = 0x1087_e4ff;
        let chart = Chart {
            layout: ChartLayout::Progress,
            rows: vec![Row {
                label: "完成率".into(),
                values: vec![Some(72.0)],
                ..Row::default()
            }],
            series: vec![Series::default()],
            palette: vec![fill_color],
            style: Style {
                labels: true,
                progress_ring: true,
                progress_label_position: 1,
                extended: Some(Box::new(ExtendedStyle {
                    progress_ring_round: true,
                    progress_ring_spacing: 6.0,
                    progress_label_follow_color: true,
                    ..Default::default()
                })),
                ..Style::default()
            },
            ..Default::default()
        };
        let shapes = render_special(&chart, vec2(260.0, 260.0));
        let expected = Color32::from_rgba_unmultiplied(0x10, 0x87, 0xe4, 0xff);
        assert!(
            shapes.iter().any(|s| match &s.shape {
                Shape::Text(t) => t
                    .galley
                    .job
                    .sections
                    .iter()
                    .any(|sec| sec.format.color == expected),
                _ => false,
            }),
            "expected progress ring label color to follow series color"
        );
        assert!(
            shapes.iter().any(|s| matches!(s.shape, Shape::Circle(_))),
            "expected rounded progress ring end cap circles"
        );
    }

    #[test]
    fn waffle_extended_non_square_cells() {
        let chart = Chart {
            layout: ChartLayout::Waffle,
            rows: vec![
                Row {
                    label: "A".into(),
                    values: vec![Some(40.0)],
                    ..Row::default()
                },
                Row {
                    label: "B".into(),
                    values: vec![Some(60.0)],
                    ..Row::default()
                },
            ],
            palette: vec![0x1087_e4ff, 0xb4cb_ebff],
            style: Style {
                waffle_auto_grid: false,
                extended: Some(Box::new(ExtendedStyle {
                    waffle_non_square: true,
                    ..Default::default()
                })),
                ..Style::default()
            },
            ..Default::default()
        };
        let shapes = render_special(&chart, vec2(480.0, 220.0));
        assert!(
            shapes.iter().any(|s| match &s.shape {
                Shape::Rect(r) => (r.rect.width() - r.rect.height()).abs() > 0.5,
                _ => false,
            }),
            "expected non-square waffle cells when waffle_non_square=true"
        );
    }
}
