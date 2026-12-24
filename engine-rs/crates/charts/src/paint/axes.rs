use std::{borrow::Cow, fmt::Write as _};

use egui::{Align2, FontId, Pos2, Rect, Shape, Stroke, pos2};

use crate::{AxisLabelPos, AxisValueFormat, ChartLayout, LineStyle, XAxisPosition};

use super::{Scale, View, short_cow, style};

pub(super) struct Axes {
    pub bounds: Rect,
    scale: Scale,
    horizontal: bool,
    inverted: bool,
    percent: bool,
    value_interval: Option<f64>,
    show_value_ticks: bool,
}

#[derive(Clone, Copy)]
pub(super) struct CategoryWindow {
    pub slots: usize,
    pub shift: f32,
    centered: bool,
}

impl CategoryWindow {
    pub fn new(count: usize, centered: bool) -> Self {
        Self {
            slots: count,
            shift: 0.0,
            centered,
        }
    }

    pub fn shifted(self, shift: f32) -> Self {
        Self { shift, ..self }
    }

    pub fn resized(self, slots: usize) -> Self {
        Self { slots, ..self }
    }

    pub fn fraction(self, index: usize) -> f32 {
        category(index, self.slots, self.centered) - self.shift * self.spacing()
    }

    pub fn spacing(self) -> f32 {
        let intervals = self.slots.saturating_sub(usize::from(!self.centered));
        1.0 / intervals.max(1) as f32
    }

    pub fn nearest(self, fraction: f32) -> usize {
        ((fraction - self.fraction(0)) / self.spacing()).round() as usize
    }
}

impl Axes {
    pub fn new(view: &View<'_>, scale: Scale, horizontal: bool, right: Option<Scale>) -> Self {
        let s = &view.chart.style;
        let factor = view.scale;
        let side = if horizontal {
            s.y_label_size * 3.8
        } else {
            s.y_label_size * 2.65
        };
        let left = if s.show_y {
            (if s.show_y_label {
                side + s.y_label_offset
            } else {
                0.0
            }) + if s.show_y_ticks { s.y_tick_length } else { 0.0 }
        } else {
            0.0
        };
        let x = if s.show_x {
            let label = if s.show_x_label {
                s.x_label_size * (1.25 + 3.0 * s.x_label_rotate.to_radians().sin().abs())
                    + s.x_label_offset
            } else {
                0.0
            };
            label + if s.show_x_ticks { s.x_tick_length } else { 0.0 }
        } else {
            0.0
        };
        let right = right.map_or(0.0, |_| {
            (if s.show_right_label {
                s.right_label_size * 2.7 + s.right_label_offset
            } else {
                0.0
            }) + if s.show_right_ticks {
                s.right_tick_length
            } else {
                0.0
            }
        });
        let (top, bottom) = if s.x_position == XAxisPosition::Top {
            (x, 0.0)
        } else {
            (0.0, x)
        };
        let defaults = [top, right, bottom, left];
        let top_legend = s.legend && super::legend::is_top(s.legend_position);
        let bottom_legend = s.legend && super::legend::is_bottom(s.legend_position);
        let horizontal_bubble_gutter = if view.chart.layout == ChartLayout::HorizontalBubbles {
            (s.x_label_size - 12.0).max(0.0) * 1.2 * factor
        } else {
            0.0
        };
        let bounds = style::inset(
            view.plot,
            std::array::from_fn(|i| {
                let margin = defaults[i] * factor
                    + if matches!(i, 0 | 2) && defaults[i] > 0.0 {
                        1.5
                    } else {
                        0.0
                    };
                let gutter = if i == 2 {
                    horizontal_bubble_gutter
                } else {
                    0.0
                };
                if s.padding[i].is_none() {
                    return margin + gutter;
                }
                // Explicit padding still has to leave enough room for its axis labels.
                let available = match i {
                    0 if !top_legend => view.plot.top() - view.rect.top(),
                    2 if !bottom_legend => view.rect.bottom() - view.plot.bottom(),
                    0 | 2 => 0.0,
                    _ => return 0.0,
                };
                (margin - available).max(0.0) + gutter
            }),
        );
        Self {
            bounds,
            scale,
            horizontal,
            inverted: s.inverted,
            percent: false,
            value_interval: None,
            show_value_ticks: true,
        }
    }

    pub fn percent(mut self, percent: bool) -> Self {
        self.percent = percent;
        self
    }

    pub fn value_ticks(mut self, interval: Option<f64>, visible: bool) -> Self {
        self.value_interval = interval;
        self.show_value_ticks = visible;
        self
    }

    pub fn position(&self, fraction: f32) -> f32 {
        self.coordinate(fraction, self.inverted)
    }

    pub fn right_position(&self, fraction: f32, view: &View<'_>) -> f32 {
        self.coordinate(fraction, view.chart.style.right_inverse)
    }

    fn coordinate(&self, fraction: f32, inverted: bool) -> f32 {
        let fraction = if inverted { 1.0 - fraction } else { fraction };
        if self.horizontal {
            self.bounds.left() + self.bounds.width() * fraction
        } else {
            self.bounds.bottom() - self.bounds.height() * fraction
        }
    }

    pub fn categories_in_window(
        &self,
        view: &View<'_>,
        rows: &[usize],
        right: Option<Scale>,
        window: CategoryWindow,
    ) {
        self.frame(view, right);
        if rows.is_empty() {
            return;
        }
        let s = &view.chart.style;
        let span = if self.horizontal {
            self.bounds.height()
        } else {
            self.bounds.width()
        };
        let space = (if self.horizontal {
            s.y_label_size * 1.5
        } else {
            s.x_label_size * 3.4
        }) * view.scale;
        let visible = (span / space.max(1.0)).max(1.0) as usize;
        let show_all = (self.horizontal && s.ext().y_show_all_labels)
            || (!self.horizontal && s.ext().x_show_all_labels);
        let skip = if show_all {
            1
        } else {
            window.slots.div_ceil(visible).max(1)
        };
        let category_overflow = if self.horizontal {
            s.ext().y_label_overflow
        } else {
            s.ext().x_label_overflow
        };
        let boundary = window.centered && s.grid_boundary_x;
        let category_grid = if self.horizontal { s.grid_y } else { s.grid_x };
        let origin = if self.horizontal {
            self.bounds.top()
        } else {
            self.bounds.left()
        };
        if boundary && category_grid {
            for index in (0..=rows.len()).step_by(skip) {
                let fraction = (index as f32 - window.shift) / window.slots as f32;
                if (0.0..=1.0).contains(&fraction) {
                    self.grid(view, origin + span * fraction, !self.horizontal);
                }
            }
        }
        for (i, &index) in rows.iter().enumerate().step_by(skip) {
            let fraction = window.fraction(i);
            if window.shift > 0.0 && !(0.0..=1.0).contains(&fraction) {
                continue;
            }
            let label = format_axis_overflow(
                &view.chart.rows[index].label,
                if self.horizontal { 12 } else { 16 },
                category_overflow,
            );
            if self.horizontal {
                let y = self.bounds.top() + span * fraction;
                if s.grid_y && !boundary {
                    self.grid(view, y, false);
                }
                let above = s.y_label_pos == AxisLabelPos::Above;
                let row_top = (above && s.horizontal_nearest_ticks)
                    .then_some(y - span * window.spacing() * 0.5);
                self.side_mark_at(view, y, &label, false, above, row_top);
            } else {
                let x = self.bounds.left() + span * fraction;
                if s.grid_x && !boundary {
                    self.grid(view, x, true);
                }
                self.x_mark(view, x, &label);
            }
        }
    }

    pub fn histogram_categories(&self, view: &View<'_>, rows: &[usize]) -> bool {
        let Some(last) = rows.last().and_then(|&index| view.chart.rows[index].end) else {
            return false;
        };
        let Some(mut edges) = rows
            .iter()
            .map(|&index| view.chart.rows[index].start)
            .collect::<Option<Vec<_>>>()
        else {
            return false;
        };
        if edges.first() == Some(&last) {
            return false;
        }
        edges.push(last);
        self.frame(view, None);
        let space = (view.chart.style.x_label_size * 3.4 * view.scale).max(1.0);
        let capacity = (self.bounds.width() / space).max(2.0) as usize;
        let stride = rows.len().div_ceil(capacity - 1).max(1);
        let mut tick_buf = String::with_capacity(24);
        for (i, value) in edges.into_iter().enumerate() {
            let position = egui::lerp(
                self.bounds.left()..=self.bounds.right(),
                i as f32 / rows.len() as f32,
            );
            if view.chart.style.grid_x {
                self.grid(view, position, true);
            }
            if i % stride == 0 || i == rows.len() {
                tick_buf.clear();
                push_x_number(&mut tick_buf, view, value, 0);
                if tick_buf.len() > 12 {
                    tick_buf.clear();
                    let _ = write!(tick_buf, "{value:.3e}");
                }
                self.x_mark(view, position, &tick_buf);
            }
        }
        true
    }

    pub fn frame(&self, view: &View<'_>, right: Option<Scale>) {
        let s = &view.chart.style;
        let ext = s.ext();
        let b = self.bounds;
        let y = self.x_axis_y(view);
        if s.show_x && s.show_x_line {
            axis_line(
                view,
                [pos2(b.left(), y), pos2(b.right(), y)],
                s.x_line_width,
                s.x_line_color,
                s.x_line_style,
            );
        }
        if s.show_y && s.show_y_line {
            axis_line(
                view,
                [b.left_top(), b.left_bottom()],
                s.y_line_width,
                s.y_line_color,
                s.y_line_style,
            );
        }
        if right.is_some() && s.show_right_line {
            axis_line(
                view,
                [b.right_top(), b.right_bottom()],
                s.right_line_width,
                s.right_line_color,
                ext.right_line_style,
            );
        }
        let format = if self.percent {
            AxisValueFormat::Percent
        } else {
            s.format_y
        };
        let raw_values = matches!(
            view.chart.layout,
            ChartLayout::Scatter
                | ChartLayout::Bubbles
                | ChartLayout::ConnectedBubbles
                | ChartLayout::Columns3d
                | ChartLayout::StackedColumns3d
        ) && !s.axis_round_y;
        let thirds = s.axis_interval_y.is_none() && raw_values;
        let rain = view.chart.layout == ChartLayout::Rain && !s.rain_bars_mode;
        let left_interval = s
            .axis_interval_y
            .or(self.value_interval)
            .or_else(|| (rain && s.axis_round_y).then(|| tick_size_for_splits(self.scale, 7.0)));
        let y_log_base = (ext.y_log_base > 1.0).then_some(ext.y_log_base);
        let left_ticks = if !self.show_value_ticks {
            Vec::new()
        } else if let Some(base) = y_log_base {
            log_ticks(self.scale, base)
        } else if s.stream_gradient_demo
            && s.axis_interval_y.is_none()
            && self.value_interval.is_none()
        {
            (0..=5)
                .map(|i| self.scale.value(f64::from(i) / 5.0))
                .collect()
        } else if thirds {
            (0..=3)
                .map(|i| self.scale.value(f64::from(i) / 3.0))
                .collect()
        } else {
            ticks(self.scale, left_interval, s.axis_round_y)
        };
        let mut tick_buf = String::with_capacity(24);
        for value in left_ticks {
            let unit = y_log_base.map_or_else(
                || self.scale.unit(value),
                |base| log_unit(self.scale, value, base),
            );
            let position = self.position(unit);
            let display_value = if ext.y_value_scale.is_finite() && ext.y_value_scale > 0.0 {
                value * ext.y_value_scale
            } else {
                value
            };
            let decimals = s
                .y_decimals
                .or_else(|| (raw_values && !ext.y_pad_zeros).then_some(0))
                .or_else(|| ext.y_pad_zeros.then_some(2));
            tick_buf.clear();
            push_formatted_axis_number(
                &mut tick_buf,
                display_value,
                format,
                decimals,
                view.chart.dual_axis().is_some() || s.stream_gradient_demo,
                s.y_decimals.is_some() || ext.y_pad_zeros,
            );
            if s.stream_gradient_demo {
                group_axis_digits_in_place(&mut tick_buf);
            }
            if self.horizontal {
                if s.grid_x {
                    self.grid(view, position, true);
                }
                self.x_mark(view, position, &tick_buf);
            } else {
                if s.grid_y {
                    self.grid(view, position, false);
                }
                self.side_mark(view, position, &tick_buf, false, false);
            }
        }
        // Y 轴单位标题（如山海鲸「（辆）」），复用 bar_panel_title 字段传递（仅非气泡柱状图）。
        if !self.horizontal
            && s.show_y
            && s.show_y_label
            && !s.bar_panel_title.is_empty()
            && !matches!(
                view.chart.layout,
                ChartLayout::BarBubbles | ChartLayout::HorizontalBubbles
            )
        {
            let font_size = (s.y_label_size * view.scale).max(8.0);
            let unit_color = style::color_or(s.y_label_color, view.foreground);
            let unit_x = (self.bounds.left() - s.y_label_offset * view.scale)
                .max(view.rect.left() + font_size * 2.6);
            let unit_y = (self.bounds.top() - font_size * 0.75)
                .max(view.rect.top() + font_size + 2.0 * view.scale);
            view.painter.text(
                pos2(unit_x, unit_y),
                Align2::RIGHT_BOTTOM,
                super::short_cow(&s.bar_panel_title, 24),
                style::label_font(&view.painter, font_size, s.label_font),
                unit_color,
            );
        }
        // 山海鲸辅助线：值轴上的参考线（编辑器 辅助线 分组存储）。
        for (index, &value) in s.reference_values.iter().enumerate() {
            if !value.is_finite() || value < self.scale.min || value > self.scale.max {
                continue;
            }
            let at = self.position(self.scale.unit(value));
            if !at.is_finite() {
                continue;
            }
            let points = if self.horizontal {
                [pos2(at, self.bounds.top()), pos2(at, self.bounds.bottom())]
            } else {
                [pos2(self.bounds.left(), at), pos2(self.bounds.right(), at)]
            };
            let kind = match s.reference_styles.get(index).copied().unwrap_or(0) {
                1 => LineStyle::Dashed,
                2 => LineStyle::Dotted,
                _ => LineStyle::Solid,
            };
            let color = s
                .reference_colors
                .get(index)
                .copied()
                .filter(|packed| *packed != 0)
                .unwrap_or(0xea81_46ff);
            let width = s
                .reference_line_widths
                .get(index)
                .copied()
                .filter(|w| w.is_finite() && *w > 0.0)
                .unwrap_or(1.0);
            let stroke_color = super::color(color);
            style::path(
                &view.painter,
                vec![points[0], points[1]],
                Stroke::new(width * view.scale, stroke_color),
                kind,
                4.0 * view.scale,
            );
            if let Some(name) = s.reference_line_names.get(index).filter(|n| !n.is_empty()) {
                let (pos, align) = if self.horizontal {
                    (
                        pos2(at + 3.0 * view.scale, self.bounds.top() + 3.0 * view.scale),
                        Align2::LEFT_TOP,
                    )
                } else {
                    (
                        pos2(
                            self.bounds.right() - 4.0 * view.scale,
                            at - 3.0 * view.scale,
                        ),
                        Align2::RIGHT_BOTTOM,
                    )
                };
                view.painter.text(
                    pos,
                    align,
                    super::short_cow(name, 24),
                    FontId::proportional((view.font * 0.9).max(9.0)),
                    stroke_color,
                );
            }
        }
        if let Some(right) = right {
            let right_interval = s
                .right_interval
                .or_else(|| (rain && s.axis_round_y).then(|| tick_size_for_splits(right, 7.0)));
            let right_log_base = (ext.right_log_base > 1.0).then_some(ext.right_log_base);
            let right_ticks = if let Some(base) = right_log_base {
                log_ticks(right, base)
            } else {
                ticks(right, right_interval, s.axis_round_y)
            };
            let right_grid_w = if ext.right_grid_width > 0.0 {
                ext.right_grid_width
            } else {
                s.grid_width_y
            };
            let right_grid_dash = if ext.right_grid_dash > 0.0 {
                ext.right_grid_dash
            } else {
                s.grid_dash_y
            };
            for value in right_ticks {
                let unit = right_log_base
                    .map_or_else(|| right.unit(value), |base| log_unit(right, value, base));
                let ry = self.right_position(unit, view);
                if s.show_right_grid {
                    style::path(
                        &view.painter,
                        vec![pos2(b.left(), ry), pos2(b.right(), ry)],
                        Stroke::new(
                            right_grid_w * view.scale,
                            style::color_or(s.right_grid_color, super::color(s.grid)),
                        ),
                        s.right_grid_style,
                        right_grid_dash * view.scale,
                    );
                }
                let display_value =
                    if ext.right_value_scale.is_finite() && ext.right_value_scale > 0.0 {
                        value * ext.right_value_scale
                    } else {
                        value
                    };
                let decimals = s
                    .right_decimals
                    .or_else(|| ext.right_pad_zeros.then_some(2));
                tick_buf.clear();
                push_formatted_axis_number(
                    &mut tick_buf,
                    display_value,
                    s.format_right,
                    decimals,
                    view.chart.dual_axis().is_some(),
                    (s.right_decimals.is_some() && !rain) || ext.right_pad_zeros,
                );
                self.side_mark(view, ry, &tick_buf, true, false);
            }
        }
        if s.show_x && !ext.x_axis_name.is_empty() {
            let is_top = s.x_position == XAxisPosition::Top;
            let direction = if is_top { -1.0 } else { 1.0 };
            let tick_clear = if s.show_x_label {
                s.x_label_offset.max(if s.show_x_ticks {
                    s.x_tick_length + 2.0
                } else {
                    0.0
                }) + s.x_label_size * 1.15
            } else if s.show_x_ticks {
                s.x_tick_length + 2.0
            } else {
                2.0
            };
            let font_size = (ext.x_axis_name_size * view.scale).max(8.0);
            let name_y = (y + direction * (tick_clear + 4.0 + ext.x_axis_name_gap) * view.scale)
                .clamp(
                    view.rect.top() + font_size * 0.6,
                    view.rect.bottom() - font_size * 0.6,
                );
            let name_color = style::color_or(
                ext.x_axis_name_color,
                style::color_or(s.x_label_color, view.foreground),
            );
            style::text_decorated_with_shadow(
                &view.painter,
                pos2(b.center().x, name_y),
                if is_top {
                    Align2::CENTER_BOTTOM
                } else {
                    Align2::CENTER_TOP
                },
                &ext.x_axis_name,
                style::label_font(&view.painter, font_size, ext.x_axis_name_font),
                name_color,
                0.0,
                ext.x_axis_name_decorations,
                None,
                None,
                view.scale,
            );
        }
        if s.show_y && !ext.y_axis_name.is_empty() {
            let font_size = (ext.y_axis_name_size * view.scale).max(8.0);
            let name_color = style::color_or(
                ext.y_axis_name_color,
                style::color_or(s.y_label_color, view.foreground),
            );
            let name_x = (b.left() - ext.y_axis_name_gap * view.scale).clamp(
                view.rect.left() + 4.0 * view.scale,
                view.rect.right() - 4.0 * view.scale,
            );
            let name_y = (b.top() - font_size * 0.45 + ext.y_axis_name_offset * view.scale).clamp(
                view.rect.top() + font_size,
                view.rect.bottom() - 4.0 * view.scale,
            );
            style::text_decorated_with_shadow(
                &view.painter,
                pos2(name_x, name_y),
                Align2::LEFT_BOTTOM,
                &ext.y_axis_name,
                style::label_font(&view.painter, font_size, ext.y_axis_name_font),
                name_color,
                0.0,
                ext.y_axis_name_decorations,
                None,
                None,
                view.scale,
            );
        }
        if right.is_some() && !ext.right_axis_name.is_empty() {
            let font_size = (ext.right_axis_name_size * view.scale).max(8.0);
            let name_color = style::color_or(
                ext.right_axis_name_color,
                style::color_or(s.right_label_color, view.foreground),
            );
            let name_x = (b.right() + ext.right_axis_name_gap * view.scale).clamp(
                view.rect.left() + 4.0 * view.scale,
                view.rect.right() - 4.0 * view.scale,
            );
            let name_y = (b.top() - font_size * 0.45 + ext.right_axis_name_offset * view.scale)
                .clamp(
                    view.rect.top() + font_size,
                    view.rect.bottom() - 4.0 * view.scale,
                );
            style::text_decorated_with_shadow(
                &view.painter,
                pos2(name_x, name_y),
                Align2::RIGHT_BOTTOM,
                &ext.right_axis_name,
                style::label_font(&view.painter, font_size, ext.right_axis_name_font),
                name_color,
                0.0,
                ext.right_axis_name_decorations,
                None,
                None,
                view.scale,
            );
        }
    }

    pub fn grid(&self, view: &View<'_>, at: f32, vertical: bool) {
        let s = &view.chart.style;
        let b = self.bounds;
        let (points, width, color, kind, dash) = if vertical {
            (
                [pos2(at, b.top()), pos2(at, b.bottom())],
                s.grid_width_x,
                s.grid_color_x,
                s.grid_style_x,
                s.grid_dash_x,
            )
        } else {
            (
                [pos2(b.left(), at), pos2(b.right(), at)],
                s.grid_width_y,
                s.grid_color_y,
                s.grid_style_y,
                s.grid_dash_y,
            )
        };
        let stroke = Stroke::new(
            width * view.scale,
            style::color_or(color, super::color(s.grid)),
        );
        if matches!(
            view.chart.layout,
            ChartLayout::HorizontalBubbles
                | ChartLayout::Line
                | ChartLayout::Area
                | ChartLayout::Waterfall
                | ChartLayout::RangeColumns
                | ChartLayout::RangeArea
                | ChartLayout::StackedArea
        ) || view.chart.dual_axis().is_some() && kind == LineStyle::Dashed
        {
            match kind {
                LineStyle::Solid => {
                    view.painter.line_segment(points, stroke);
                    return;
                }
                LineStyle::Dotted | LineStyle::Dashed => {
                    let dash = (dash * view.scale).max(0.5);
                    let [start, end] = points;
                    let length = start.distance(end);
                    let mut offset = 0.0;
                    while offset < length {
                        view.painter.line_segment(
                            [
                                start.lerp(end, offset / length),
                                start.lerp(end, ((offset + dash) / length).min(1.0)),
                            ],
                            stroke,
                        );
                        offset += 2.0 * dash;
                    }
                    return;
                }
                _ => {}
            }
        }
        style::path(
            &view.painter,
            points.to_vec(),
            stroke,
            kind,
            dash * view.scale,
        );
    }

    fn x_axis_y(&self, view: &View<'_>) -> f32 {
        if view.chart.style.x_position == XAxisPosition::Top {
            self.bounds.top()
        } else {
            self.bounds.bottom()
        }
    }

    pub fn x_mark(&self, view: &View<'_>, x: f32, value: &str) {
        let s = &view.chart.style;
        if !s.show_x {
            return;
        }
        let y = self.x_axis_y(view);
        let is_top = s.x_position == XAxisPosition::Top;
        let direction = if is_top { -1.0 } else { 1.0 };
        if s.show_x_ticks {
            axis_line(
                view,
                [
                    pos2(x, y),
                    pos2(x, y + direction * s.x_tick_length * view.scale),
                ],
                s.x_tick_width,
                s.x_tick_color,
                LineStyle::Solid,
            );
        }
        if s.show_x_label {
            let offset = s.x_label_offset.max(if s.show_x_ticks {
                s.x_tick_length + 2.0
            } else {
                0.0
            }) * view.scale;
            let align = if matches!(
                view.chart.layout,
                ChartLayout::Columns3d | ChartLayout::StackedColumns3d
            ) {
                Align2::CENTER_CENTER
            } else if is_top {
                Align2::CENTER_BOTTOM
            } else {
                Align2::CENTER_TOP
            };
            #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
            let text_blending = view.chart.layout == ChartLayout::Line
                && crate::compositing::begin_text(&view.painter);
            let shadow = style::TextShadow::from_packed(
                s.x_label_shadow_color,
                s.x_label_shadow_blur,
                s.x_label_shadow_offset_x,
                s.x_label_shadow_offset_y,
                view.scale,
            );
            let ext = s.ext();
            let wrap_width = (ext.x_label_overflow == 1)
                .then(|| (s.x_label_size * 5.0 * view.scale).max(24.0 * view.scale));
            style::text_decorated_with_shadow(
                &view.painter,
                pos2(x, y + direction * offset),
                align,
                value,
                style::label_font(
                    &view.painter,
                    (s.x_label_size * view.scale).max(1.0),
                    ext.x_label_font,
                ),
                style::color_or(s.x_label_color, view.foreground),
                s.x_label_rotate.to_radians(),
                ext.x_label_decorations,
                wrap_width,
                shadow,
                view.scale,
            );
            #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
            if text_blending {
                crate::compositing::end_gamma(&view.painter);
            }
        }
    }

    pub(super) fn side_mark(&self, view: &View<'_>, y: f32, value: &str, right: bool, above: bool) {
        self.side_mark_at(view, y, value, right, above, None);
    }

    fn side_mark_at(
        &self,
        view: &View<'_>,
        y: f32,
        value: &str,
        right: bool,
        above: bool,
        row_top: Option<f32>,
    ) {
        let s = &view.chart.style;
        if !right && !s.show_y {
            return;
        }
        let (x, direction, tick, tick_size, tick_width, tick_color, label, size, offset, color) =
            if right {
                (
                    self.bounds.right(),
                    1.0,
                    s.show_right_ticks,
                    s.right_tick_length,
                    s.right_tick_width,
                    s.right_tick_color,
                    s.show_right_label,
                    s.right_label_size,
                    s.right_label_offset,
                    s.right_label_color,
                )
            } else {
                (
                    self.bounds.left(),
                    -1.0,
                    s.show_y_ticks,
                    s.y_tick_length,
                    s.y_tick_width,
                    s.y_tick_color,
                    s.show_y_label,
                    s.y_label_size,
                    s.y_label_offset,
                    s.y_label_color,
                )
            };
        if tick {
            axis_line(
                view,
                [pos2(x, y), pos2(x + direction * tick_size * view.scale, y)],
                tick_width,
                tick_color,
                LineStyle::Solid,
            );
        }
        if label {
            let offset = offset.max(if tick { tick_size + 2.0 } else { 0.0 }) * view.scale;
            let (at, align) = if let Some(top) = row_top {
                (
                    pos2(x + offset.min(4.0 * view.scale), top),
                    Align2::LEFT_CENTER,
                )
            } else if above {
                (
                    pos2(
                        x + offset.min(4.0 * view.scale),
                        y - size * view.scale * 0.5,
                    ),
                    Align2::LEFT_BOTTOM,
                )
            } else {
                (
                    pos2(x + direction * offset, y),
                    if right {
                        Align2::LEFT_CENTER
                    } else {
                        Align2::RIGHT_CENTER
                    },
                )
            };
            #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
            let text_blending = view.chart.layout == ChartLayout::Line
                && crate::compositing::begin_text(&view.painter);
            let shadow = if right {
                style::TextShadow::from_packed(
                    s.right_label_shadow_color,
                    s.right_label_shadow_blur,
                    s.right_label_shadow_offset_x,
                    s.right_label_shadow_offset_y,
                    view.scale,
                )
            } else {
                style::TextShadow::from_packed(
                    s.y_label_shadow_color,
                    s.y_label_shadow_blur,
                    s.y_label_shadow_offset_x,
                    s.y_label_shadow_offset_y,
                    view.scale,
                )
            };
            let ext = s.ext();
            let (font_choice, decorations, overflow, angle) = if right {
                (
                    ext.right_label_font,
                    ext.right_label_decorations,
                    ext.right_label_overflow,
                    ext.right_label_rotate.to_radians(),
                )
            } else {
                (
                    ext.y_label_font,
                    ext.y_label_decorations,
                    ext.y_label_overflow,
                    ext.y_label_rotate.to_radians(),
                )
            };
            let wrap_width =
                (overflow == 1).then(|| (size * 5.0 * view.scale).max(24.0 * view.scale));
            style::text_decorated_with_shadow(
                &view.painter,
                at,
                align,
                value,
                style::label_font(&view.painter, (size * view.scale).max(1.0), font_choice),
                style::color_or(color, view.foreground),
                angle,
                decorations,
                wrap_width,
                shadow,
                view.scale,
            );
            #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
            if text_blending {
                crate::compositing::end_gamma(&view.painter);
            }
        }
    }
}

pub(super) fn axis_line(
    view: &View<'_>,
    points: [Pos2; 2],
    width: f32,
    color: u32,
    kind: LineStyle,
) {
    let color = style::color_or(color, view.foreground.gamma_multiply(0.64));
    let stroke = Stroke::new(width * view.scale, color);
    if view.chart.layout == ChartLayout::HorizontalBubbles {
        match kind {
            LineStyle::Solid => {
                view.painter.line_segment(points, stroke);
                return;
            }
            LineStyle::Dotted => {
                view.painter.extend(Shape::dashed_line(
                    &points,
                    stroke,
                    2.0 * view.scale,
                    5.0 * view.scale,
                ));
                return;
            }
            _ => {}
        }
    }
    style::path(
        &view.painter,
        points.to_vec(),
        stroke,
        kind,
        4.0 * view.scale,
    );
}

pub(super) fn category(index: usize, count: usize, slot: bool) -> f32 {
    if slot || count <= 1 {
        (index as f32 + 0.5) / count.max(1) as f32
    } else {
        index as f32 / (count - 1) as f32
    }
}

pub(super) fn rounded(
    scale: Scale,
    fixed_min: Option<f64>,
    fixed_max: Option<f64>,
    interval: Option<f64>,
    round: bool,
) -> Scale {
    if !round {
        return scale;
    }
    let step = interval.unwrap_or_else(|| tick_size(scale));
    let min = fixed_min.map_or_else(|| (scale.min / step).floor() * step, |_| scale.min);
    let max = fixed_max.map_or_else(|| (scale.max / step).ceil() * step, |_| scale.max);
    if min.is_finite() && max.is_finite() && min < max {
        Scale { min, max }
    } else {
        scale
    }
}

fn tick_size(scale: Scale) -> f64 {
    tick_size_for_splits(scale, 6.0)
}

/// The reference area chart chooses a nearby interval for five target splits.
pub(super) fn area_tick_size(scale: Scale) -> Option<f64> {
    nice_tick_size(scale, 5.0)
}

pub(super) fn nice_tick_size(scale: Scale, splits: f64) -> Option<f64> {
    let span = (scale.max - scale.min) / splits;
    if !span.is_finite() || span <= 0.0 {
        return None;
    }
    let base = 10.0_f64.powf(span.log10().floor());
    if !base.is_normal() {
        return None;
    }
    let fraction = span / base;
    let multiple = if fraction < 1.5 {
        1.0
    } else if fraction < 2.5 {
        2.0
    } else if fraction < 4.0 {
        3.0
    } else if fraction < 7.0 {
        5.0
    } else {
        10.0
    };
    Some(multiple * base)
}

pub(super) fn rounded_rain(
    scale: Scale,
    fixed_min: Option<f64>,
    fixed_max: Option<f64>,
    interval: Option<f64>,
    round: bool,
) -> Scale {
    let interval = interval.or_else(|| round.then(|| tick_size_for_splits(scale, 7.0)));
    rounded(scale, fixed_min, fixed_max, interval, round)
}

fn tick_size_for_splits(scale: Scale, splits: f64) -> f64 {
    let span = (scale.max - scale.min) / splits;
    let base = 10.0_f64.powf(span.log10().floor());
    if !base.is_normal() {
        return (scale.max - scale.min).max(f64::MIN_POSITIVE);
    }
    let mantissa = span / base;
    let multiple = [1.0, 2.0, 2.5, 3.0, 5.0, 10.0]
        .into_iter()
        .find(|&value| value >= mantissa * (1.0 - 1.0e-12))
        .unwrap_or(10.0);
    multiple * base
}

pub(super) fn ticks(scale: Scale, interval: Option<f64>, round: bool) -> Vec<f64> {
    if interval.is_none() && !round {
        return (0..=5).map(|i| scale.value(f64::from(i) / 5.0)).collect();
    }
    let span = scale.max - scale.min;
    let step = interval
        .filter(|&step| span / step <= 32.0)
        .unwrap_or_else(|| tick_size(scale));
    let start = ((scale.min / step) - 1.0e-9).ceil() * step;
    if !start.is_finite() || start > scale.max {
        return vec![scale.min, scale.max];
    }
    (0..=32)
        .map(|i| start + f64::from(i) * step)
        .take_while(|&value| value <= scale.max + step * 1.0e-7)
        .collect()
}

fn format_axis_overflow(text: &str, max_chars: usize, overflow: u8) -> Cow<'_, str> {
    match overflow {
        1 => short_cow(text, max_chars.saturating_mul(2).max(1)),
        2 => {
            if max_chars <= 1 || text.len() <= max_chars {
                Cow::Borrowed(text)
            } else if let Some((byte_idx, _)) = text.char_indices().nth(max_chars) {
                let cut = text[..byte_idx]
                    .char_indices()
                    .next_back()
                    .map_or(byte_idx, |(i, _)| i);
                let mut out = String::with_capacity(cut + '…'.len_utf8());
                out.push_str(&text[..cut]);
                out.push('…');
                Cow::Owned(out)
            } else {
                Cow::Borrowed(text)
            }
        }
        _ => short_cow(text, max_chars),
    }
}

fn push_x_number(out: &mut String, view: &View<'_>, value: f64, default_precision: usize) {
    let ext = view.chart.style.ext();
    let scaled = if ext.x_value_scale.is_finite() && ext.x_value_scale > 0.0 {
        value * ext.x_value_scale
    } else {
        value
    };
    let precision = if ext.x_pad_zeros {
        default_precision.max(2)
    } else {
        default_precision
    };
    style::push_number(out, scaled, precision, ext.x_pad_zeros);
}

pub(super) fn format_x_number(view: &View<'_>, value: f64, default_precision: usize) -> String {
    let mut out = String::with_capacity(24);
    push_x_number(&mut out, view, value, default_precision);
    out
}

fn log_ticks(scale: Scale, base: f64) -> Vec<f64> {
    if !base.is_finite() || base <= 1.0 || !scale.max.is_finite() || scale.max <= 0.0 {
        return ticks(scale, None, true);
    }
    let lo = scale.min.max(1.0).log(base).floor() as i32;
    let hi = scale.max.max(base).log(base).ceil() as i32;
    let count = (hi - lo + 1).clamp(2, 12);
    (0..count).map(|i| base.powi(lo + i)).collect()
}

fn log_unit(scale: Scale, value: f64, base: f64) -> f32 {
    if !base.is_finite() || base <= 1.0 || !scale.max.is_finite() || scale.max <= 0.0 {
        return scale.unit(value);
    }
    let lo_exp = scale.min.max(1.0).log(base).floor();
    let hi_exp = scale.max.max(base).log(base).ceil();
    let span = (hi_exp - lo_exp).max(1.0e-6);
    ((value.max(1.0e-6).log(base) - lo_exp) / span).clamp(0.0, 1.0) as f32
}

fn push_formatted_axis_number(
    out: &mut String,
    value: f64,
    format: AxisValueFormat,
    decimals: Option<usize>,
    percent_as_fraction: bool,
    pad_zeros: bool,
) {
    let value = if percent_as_fraction && format == AxisValueFormat::Percent {
        value * 100.0
    } else {
        value
    };
    style::push_number(out, value, decimals.unwrap_or(4), pad_zeros);
    if format == AxisValueFormat::Percent {
        out.push('%');
    }
}

pub(super) fn formatted_axis_number(
    value: f64,
    format: AxisValueFormat,
    decimals: Option<usize>,
    percent_as_fraction: bool,
    pad_zeros: bool,
) -> String {
    let mut out = String::with_capacity(24);
    push_formatted_axis_number(
        &mut out,
        value,
        format,
        decimals,
        percent_as_fraction,
        pad_zeros,
    );
    out
}

pub(super) fn group_axis_digits_in_place(label: &mut String) {
    let prefix = usize::from(label.starts_with('-'));
    let unsigned = &label[prefix..];
    let digits = unsigned.bytes().take_while(u8::is_ascii_digit).count();
    if digits <= 3 || unsigned.contains('e') {
        return;
    }
    let commas = (digits - 1) / 3;
    label.reserve(commas);
    let mut rem = digits - 3;
    loop {
        label.insert(prefix + rem, ',');
        if rem <= 3 {
            break;
        }
        rem -= 3;
    }
}

pub(super) fn group_axis_digits(mut label: String) -> String {
    group_axis_digits_in_place(&mut label);
    label
}

#[cfg(test)]
#[test]
fn area_axis_intervals_match_reference_after_legend_filtering() {
    for (maximum, step, upper) in [
        (500.0, 100.0, 500.0),
        (650.0, 100.0, 700.0),
        (750.0, 200.0, 800.0),
        (800.0, 200.0, 800.0),
        (1048.0, 200.0, 1200.0),
    ] {
        let raw = Scale {
            min: 0.0,
            max: maximum,
        };
        let interval = area_tick_size(raw);
        assert_eq!(interval, Some(step));
        let scale = rounded(raw, None, None, interval, true);
        assert_eq!(scale.max, upper);
        let values = ticks(scale, interval, true);
        assert_eq!(values.last(), Some(&upper));
        assert!(values.windows(2).all(|pair| pair[1] - pair[0] == step));
    }
}

#[cfg(test)]
#[test]
fn rounded_scale_uses_three_hundred_steps_for_stacked_columns() {
    let scale = rounded(
        Scale {
            min: 0.0,
            max: 1698.0,
        },
        None,
        None,
        None,
        true,
    );
    assert_eq!(scale.max, 1800.0);
    assert_eq!(
        ticks(scale, None, true),
        vec![0.0, 300.0, 600.0, 900.0, 1200.0, 1500.0, 1800.0]
    );
}

#[cfg(test)]
#[test]
fn rain_axes_choose_reference_steps_from_the_data() {
    let flow = rounded_rain(
        Scale {
            min: 0.0,
            max: 325.0,
        },
        None,
        None,
        None,
        true,
    );
    let rainfall = rounded_rain(Scale { min: 0.0, max: 3.2 }, None, None, None, true);
    assert_eq!((flow.min, flow.max), (0.0, 350.0));
    assert_eq!((rainfall.min, rainfall.max), (0.0, 3.5));
    assert_eq!(
        ticks(flow, Some(tick_size_for_splits(flow, 7.0)), true),
        vec![0.0, 50.0, 100.0, 150.0, 200.0, 250.0, 300.0, 350.0]
    );
    let changed = rounded_rain(
        Scale {
            min: 0.0,
            max: 12.0,
        },
        None,
        None,
        None,
        true,
    );
    assert_eq!(changed.max, 12.0);
}

#[cfg(test)]
#[test]
fn group_axis_digits_in_place_reuses_capacity_across_formats() {
    let mut buf = String::with_capacity(32);
    let ptr = buf.as_ptr();
    let cap = buf.capacity();
    for (raw, expected) in [
        ("0", "0"),
        ("-999", "-999"),
        ("1000", "1,000"),
        ("999999", "999,999"),
        ("1000000", "1,000,000"),
        ("-1234567.89%", "-1,234,567.89%"),
        ("1.23e10", "1.23e10"),
    ] {
        buf.clear();
        buf.push_str(raw);
        group_axis_digits_in_place(&mut buf);
        assert_eq!(buf, expected);
        assert_eq!(buf.as_ptr(), ptr);
        assert_eq!(buf.capacity(), cap);
    }
}
