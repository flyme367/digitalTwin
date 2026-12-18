mod lighting;

use egui::{self, Align2, Color32, Pos2, Rect, Shape, Stroke, Vec2, pos2, vec2};
use std::ops::Range;

use crate::{Bar3dShape, ChartLayout, LabelPosition, chart_generated::CategoryPlaybackMode};

use super::{
    Scale, View,
    axes::{Axes, CategoryWindow, rounded},
    category::{self, Playback},
    color, lighter, quad, short, style,
};

type Point = [f32; 3];

struct Face {
    center: Point,
    normal: Point,
}

#[derive(Clone, Copy, Debug, Default)]
pub(super) struct Interaction {
    selected: Option<usize>,
}

impl Interaction {
    fn focus(
        &mut self,
        hovered: Option<usize>,
        pressed: bool,
        featured: Option<usize>,
        shown: Range<usize>,
    ) -> Option<usize> {
        if pressed && let Some(row) = hovered {
            self.selected = Some(row);
        }
        hovered
            .or(featured)
            .or(self.selected.filter(|row| shown.contains(row)))
    }
}

#[derive(Clone, Copy)]
struct Palette {
    front: Color32,
    side: Color32,
    top: Color32,
    border: Stroke,
}

impl Palette {
    fn normal(view: &View<'_>, series: usize) -> Self {
        let options = &view.chart.style.bar3d;
        let series_style = view.chart.series.get(series);
        let fill = view.series_color(series);
        let side = style::mix(fill, Color32::from_black_alpha(fill.a()), 0.30);
        let top = lighter(fill, 0.32);
        let colors = if options.follow_palette {
            [fill, side, top]
        } else {
            let authored =
                series_style.map_or([0; 3], |s| [s.bar3d_front_color, s.side_color, s.top_color]);
            std::array::from_fn(|i| style::color_or(authored[i], [fill, side, top][i]))
        };
        Self {
            front: colors[0],
            side: colors[1],
            top: colors[2],
            border: Stroke::new(
                options.border_width * view.scale,
                color(series_style.map_or(0, |series| series.border_color)),
            ),
        }
    }

    fn highlighted(self, view: &View<'_>, series: usize) -> Self {
        let Some(options) = view
            .chart
            .series
            .get(series)
            .and_then(|s| s.bar3d_highlight.as_ref())
        else {
            return self;
        };
        Self {
            front: style::color_or(options.colors[0], lighter(self.front, 0.28)),
            side: style::color_or(options.colors[1], lighter(self.side, 0.24)),
            top: style::color_or(options.colors[2], lighter(self.top, 0.32)),
            border: Stroke::new(
                options
                    .border_width
                    .map_or(self.border.width, |width| width * view.scale),
                style::color_or(options.colors[3], self.border.color),
            ),
        }
    }
}

#[derive(Clone, Copy)]
struct Column {
    rect: Rect,
    depth: Vec2,
    row: usize,
    series: usize,
    value: f64,
}

#[derive(Clone, Copy)]
struct ColumnPaintOpts {
    shape: Bar3dShape,
    radius: f32,
    shape_mode: u8,
    focused: bool,
    opacity: f32,
    texture: Option<egui::TextureId>,
}

impl Column {
    fn bounds(self) -> Rect {
        self.rect.union(self.rect.translate(self.depth))
    }

    fn paint(self, painter: &egui::Painter, palette: Palette, opts: ColumnPaintOpts) {
        let fade = opts.opacity.clamp(0.0, 1.0).powi(2);
        let front = palette.front.gamma_multiply(fade);
        let side = palette.side.gamma_multiply(fade);
        let top = palette.top.gamma_multiply(fade);
        let border = Stroke::new(
            palette.border.width,
            palette.border.color.gamma_multiply(fade),
        );
        let r = self.rect;
        let depth = self.depth;
        if opts.shape == Bar3dShape::Cylinder {
            let rx = r.width() * 0.5;
            let ry = depth.y.abs().max(rx * 0.35);
            let eye = [0.0_f32, 0.55, 5.0];
            let ellipse_pts = |cy: f32, radius_x: f32| -> Vec<Pos2> {
                (0..=24)
                    .map(|i| {
                        let angle = std::f32::consts::TAU * i as f32 / 24.0;
                        pos2(r.center().x + angle.cos() * radius_x, cy + angle.sin() * ry)
                    })
                    .collect()
            };
            let top_rx = if opts.shape_mode == 2 { rx * 0.62 } else { rx };
            // Bottom ellipse cap
            let bottom_tint = lighting::shade(
                side,
                &Face {
                    center: [0.0, -0.5, 0.2],
                    normal: [0.0, -0.35, 0.9],
                },
                eye,
                opts.focused,
                fade,
            );
            painter.add(Shape::convex_polygon(
                ellipse_pts(r.bottom(), rx),
                bottom_tint,
                Stroke::NONE,
            ));
            // Multi-stop lit cylindrical lateral surface
            const SLICES: usize = 16;
            let mut mesh = egui::Mesh::default();
            for slice in 0..SLICES {
                let t0 = slice as f32 / SLICES as f32;
                let t1 = (slice + 1) as f32 / SLICES as f32;
                let a0 = std::f32::consts::PI * (1.0 - t0);
                let a1 = std::f32::consts::PI * (1.0 - t1);
                let x0_bot = r.center().x + a0.cos() * rx;
                let x1_bot = r.center().x + a1.cos() * rx;
                let x0_top = r.center().x + a0.cos() * top_rx;
                let x1_top = r.center().x + a1.cos() * top_rx;
                let y0_bot = r.bottom() + a0.sin() * ry * 0.65;
                let y1_bot = r.bottom() + a1.sin() * ry * 0.65;
                let y0_top = r.top() + a0.sin() * ry * 0.65;
                let y1_top = r.top() + a1.sin() * ry * 0.65;
                let shade_at = |a: f32| {
                    lighting::shade(
                        palette.front,
                        &Face {
                            center: [a.cos() * 0.35, 0.0, a.sin() * 0.35],
                            normal: [a.cos(), 0.14, a.sin().max(0.08)],
                        },
                        eye,
                        opts.focused,
                        fade,
                    )
                };
                let c0 = shade_at(a0);
                let c1 = shade_at(a1);
                quad(
                    &mut mesh,
                    [
                        pos2(x0_top, y0_top),
                        pos2(x1_top, y1_top),
                        pos2(x1_bot, y1_bot),
                        pos2(x0_bot, y0_bot),
                    ],
                    [c0, c1, c1, c0],
                );
            }
            painter.add(Shape::mesh(mesh));
            if let Some(tex) = opts.texture {
                let uv = Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0));
                painter.add(
                    egui::epaint::RectShape::filled(
                        r,
                        0.0,
                        Color32::from_white_alpha((150.0 * fade) as u8),
                    )
                    .with_texture(tex, uv),
                );
            }
            if opts.shape_mode == 1 && r.height() > 14.0 {
                let bands = ((r.height() / 10.0) as usize).clamp(2, 12);
                for b in 1..bands {
                    let frac = b as f32 / bands as f32;
                    let y = r.bottom() - r.height() * frac;
                    let seg_rx = rx + (top_rx - rx) * frac;
                    painter.line_segment(
                        [
                            pos2(r.center().x - seg_rx, y),
                            pos2(r.center().x + seg_rx, y),
                        ],
                        Stroke::new(1.0, Color32::from_black_alpha((75.0 * fade) as u8)),
                    );
                }
            }
            // Top ellipse cap
            let top_tint = lighting::shade(
                palette.top,
                &Face {
                    center: [0.0, 0.6, 0.0],
                    normal: [0.0, 0.96, 0.28],
                },
                eye,
                opts.focused,
                fade,
            );
            painter.add(Shape::convex_polygon(
                ellipse_pts(r.top(), top_rx),
                top_tint,
                border,
            ));
        } else {
            let eye = [0.4_f32, 0.6, 5.0];
            let lit_front = lighting::shade(
                palette.front,
                &Face {
                    center: [0.0, 0.0, 0.4],
                    normal: lighting::face_normal(
                        &[[-0.5, -0.5, 0.4], [0.5, -0.5, 0.4], [0.5, 0.5, 0.4]],
                        eye,
                    ),
                },
                eye,
                opts.focused,
                fade,
            );
            let lit_side = lighting::shade(
                palette.side,
                &Face {
                    center: [0.4, 0.0, 0.0],
                    normal: [0.96, 0.12, 0.25],
                },
                eye,
                opts.focused,
                fade,
            );
            let lit_top = lighting::shade(
                palette.top,
                &Face {
                    center: [0.0, 0.5, 0.0],
                    normal: [0.0, 0.98, 0.20],
                },
                eye,
                opts.focused,
                fade,
            );
            if opts.radius > 0.5 {
                let rad = opts.radius.min(r.width() * 0.45).min(r.height() * 0.45);
                painter.rect_filled(r, rad, lit_front);
            } else {
                let mut mesh = egui::Mesh::default();
                quad(
                    &mut mesh,
                    [
                        r.left_top(),
                        r.right_top(),
                        r.right_bottom(),
                        r.left_bottom(),
                    ],
                    [lit_front, lit_front, front, side],
                );
                painter.add(Shape::mesh(mesh));
            }
            if let Some(tex) = opts.texture {
                let uv = Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0));
                painter.add(
                    egui::epaint::RectShape::filled(
                        r,
                        opts.radius.min(r.width() * 0.45),
                        Color32::from_white_alpha((170.0 * fade) as u8),
                    )
                    .with_texture(tex, uv),
                );
            }
            if opts.shape_mode == 1 && r.height() > 14.0 {
                let bands = ((r.height() / 10.0) as usize).clamp(2, 12);
                for b in 1..bands {
                    let y = r.bottom() - r.height() * (b as f32 / bands as f32);
                    painter.line_segment(
                        [pos2(r.left(), y), pos2(r.right(), y)],
                        Stroke::new(1.0, Color32::from_black_alpha((75.0 * fade) as u8)),
                    );
                }
            }
            painter.add(Shape::convex_polygon(
                vec![
                    r.right_top(),
                    r.right_top() + depth,
                    r.right_bottom() + depth,
                    r.right_bottom(),
                ],
                if lit_side.a() > 0 { lit_side } else { side },
                border,
            ));
            painter.add(Shape::convex_polygon(
                vec![
                    r.left_top(),
                    r.left_top() + depth,
                    r.right_top() + depth,
                    r.right_top(),
                ],
                if lit_top.a() > 0 { lit_top } else { top },
                border,
            ));
        }
        if border.width > 0.0 && border.color.a() > 0 && opts.shape != Bar3dShape::Cylinder {
            painter.add(Shape::closed_line(
                vec![
                    r.left_top(),
                    r.right_top(),
                    r.right_bottom(),
                    r.left_bottom(),
                ],
                border,
            ));
        }
    }
}

pub(super) fn draw(view: &mut View<'_>, interaction: &mut Interaction) {
    let s = &view.chart.style;
    let initial = CategoryWindow::new(view.row_count().min(30), true);
    if initial.slots == 0 {
        return;
    }
    let stack = view.chart.layout == ChartLayout::StackedColumns3d;
    let active_series = (0..view.series())
        .filter(|&index| view.active(index))
        .collect::<Vec<_>>();
    let scale = value_scale(view, &active_series, initial.slots, stack);
    let mut axes = Axes::new(view, scale, false, None);
    let defaults = [39.0, 16.0, 19.0, 34.0];
    axes.bounds = style::inset(
        view.rect,
        std::array::from_fn(|i| s.padding[i].unwrap_or(defaults[i]) * view.scale),
    );
    if axes.bounds.width() < 4.0 || axes.bounds.height() < 4.0 {
        return;
    }
    let options = s.category_options.as_ref();
    let playback = options.map(|options| {
        Playback::new(
            options,
            view.chart.rows.len(),
            initial,
            s.animate.then_some(view.elapsed),
        )
    });
    let window = playback.as_ref().map_or(initial, |p| p.window);
    let shown = playback
        .as_ref()
        .map_or(0..initial.slots, |p| p.rows.clone());
    let scrolling =
        s.animate && options.is_some_and(|o| o.playback == CategoryPlaybackMode::Scroll);
    let step = axes.bounds.width() * window.spacing();
    let available = step * (1.0 - s.bar3d_spacing * 0.01).max(0.08);
    let count = active_series.len().max(1);
    let automatic = if stack {
        available
    } else {
        available / count as f32
    };
    let width = s
        .bar_width_px
        .map_or(automatic, |width| width * view.scale)
        .min(automatic)
        .max(view.scale);
    let depth = vec2(width * 0.45, -width * 0.25);
    let gap = (width * s.bar3d_gap * 0.01).max(depth.x * 0.5);
    let group_width = if stack {
        width + depth.x
    } else {
        count as f32 * width + (count - 1) as f32 * gap + depth.x
    };
    let baseline = if s.bar3d.base_zero { 0.0 } else { scale.min };
    let mut columns = Vec::new();
    for row_index in shown.clone() {
        let Some(row) = view.chart.rows.get(row_index) else {
            continue;
        };
        let center =
            axes.bounds.left() + axes.bounds.width() * window.fraction(row_index - shown.start);
        let reveal = playback
            .as_ref()
            .filter(|_| scrolling)
            .map_or(1.0, |p| p.row_reveal(row_index) as f32);
        let mut positive = baseline;
        let mut negative = baseline;
        for (slot, &series) in active_series.iter().enumerate() {
            let Some(value) = row.value(series) else {
                continue;
            };
            if s.bar3d.zero_removal && value == 0.0 {
                continue;
            }
            let running = if value >= 0.0 {
                &mut positive
            } else {
                &mut negative
            };
            let from = if stack { *running } else { baseline };
            let to = if stack {
                *running += value;
                *running
            } else {
                value
            };
            let y = |value| {
                axes.position(scale.unit(baseline + (value - baseline) * f64::from(reveal)))
            };
            let (a, b) = (y(from), y(to));
            if (a - b).abs() < 0.25 * view.scale {
                continue;
            }
            let x = center - group_width * 0.5
                + if stack {
                    0.0
                } else {
                    slot as f32 * (width + gap)
                };
            columns.push(Column {
                rect: Rect::from_min_max(pos2(x, a.min(b)), pos2(x + width, a.max(b))),
                depth,
                row: row_index,
                series,
                value,
            });
        }
    }
    let hovered = view.pointer.and_then(|pointer| {
        columns
            .iter()
            .rev()
            .find(|c| c.bounds().contains(pointer))
            .copied()
    });
    let featured = if scrolling {
        None
    } else {
        playback.as_ref().and_then(|p| p.active)
    };
    let focus = interaction.focus(
        hovered.map(|column| column.row),
        view.input.pressed,
        featured,
        shown.clone(),
    );
    let axis_focus = playback
        .as_ref()
        .zip(options)
        .and_then(|(playback, options)| {
            category::Focus::new(view, axes.bounds, playback, options, false)
        });
    let palettes = (0..view.series())
        .map(|series| {
            let palette = Palette::normal(view, series);
            [palette, palette.highlighted(view, series)]
        })
        .collect::<Vec<_>>();
    let wall_depth = vec2(
        depth.x.max(10.0 * view.scale),
        depth.y.min(-6.0 * view.scale),
    );
    let bg_floor = color(s.bar3d.background[2]);
    if bg_floor.a() > 0 {
        view.painter.add(Shape::convex_polygon(
            vec![
                axes.bounds.left_bottom(),
                axes.bounds.right_bottom(),
                axes.bounds.right_bottom() + wall_depth,
                axes.bounds.left_bottom() + wall_depth,
            ],
            bg_floor,
            Stroke::NONE,
        ));
    }
    let bg_side = color(s.bar3d.background[1]);
    if bg_side.a() > 0 {
        view.painter.add(Shape::convex_polygon(
            vec![
                axes.bounds.left_top(),
                axes.bounds.left_top() + wall_depth,
                axes.bounds.left_bottom() + wall_depth,
                axes.bounds.left_bottom(),
            ],
            bg_side,
            Stroke::NONE,
        ));
    }
    let bg_front = color(s.bar3d.background[0]);
    if bg_front.a() > 0 {
        view.painter
            .rect_filled(axes.bounds.translate(wall_depth), 0, bg_front);
    }
    if let Some((focus, options)) = axis_focus.as_ref().zip(options) {
        focus.shade(view, options);
    }
    axes.categories_in_window(view, &shown.clone().collect::<Vec<_>>(), None, window);
    let painter = view.painter.with_clip_rect(view.rect);
    for column in columns {
        let focused = focus == Some(column.row);
        let opacity = if focus.is_some() && !focused {
            s.bar3d.unselected_opacity
        } else {
            1.0
        };
        let mut palette =
            palettes[column.series][usize::from(focused && s.bar3d.highlight_enabled)];
        let (cond_fill, cond_border) =
            view.evaluate_color_condition(column.row, column.series, column.value);
        if let Some(fill_override) = cond_fill {
            palette.front = fill_override;
            palette.side = style::mix(
                fill_override,
                Color32::from_black_alpha(fill_override.a()),
                0.30,
            );
            palette.top = lighter(fill_override, 0.32);
        }
        if let Some(border_override) = cond_border {
            palette.border =
                Stroke::new(palette.border.width.max(1.2 * view.scale), border_override);
        }
        column.paint(
            &painter,
            palette,
            ColumnPaintOpts {
                shape: s.bar3d_shape,
                radius: s.bar3d.radius * view.scale,
                shape_mode: s.bar3d.shape_mode,
                focused,
                opacity,
                texture: view.bar_texture,
            },
        );
        if s.dynamic_bar_top_image_enabled
            && let Some(&(tex_id, _)) = view
                .textures
                .and_then(|t| t.get(&s.dynamic_bar_top_image_key))
        {
            let w = s.dynamic_bar_top_image_width * view.scale;
            let h = s.dynamic_bar_top_image_height * view.scale;
            let center = column.rect.center_top()
                + vec2(
                    s.dynamic_bar_top_image_offset_x * view.scale,
                    s.dynamic_bar_top_image_offset_y * view.scale - h * 0.5,
                );
            painter.image(
                tex_id,
                Rect::from_center_size(center, vec2(w, h)),
                Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0)),
                if s.ext().dynamic_bar_top_image_follow {
                    palette.front.gamma_multiply(opacity)
                } else {
                    Color32::from_white_alpha((255.0 * opacity) as u8)
                },
            );
        }
        if s.labels {
            let inside = s.label_position == LabelPosition::Inside;
            let at = if inside {
                column.rect.center()
            } else {
                column.rect.center_top() - vec2(0.0, s.label_spacing * view.scale)
            };
            let pct_override = if s.label_format == crate::AxisValueFormat::Percent {
                let denom = if active_series.len() > 1 || stack {
                    active_series
                        .iter()
                        .filter_map(|&si| view.chart.rows[column.row].value(si))
                        .map(f64::abs)
                        .sum::<f64>()
                } else {
                    shown
                        .clone()
                        .filter_map(|ri| view.chart.rows.get(ri)?.value(column.series))
                        .map(f64::abs)
                        .sum::<f64>()
                };
                if denom > 0.0 {
                    Some(format!(
                        "{}%",
                        style::number(
                            (column.value / denom) * 100.0,
                            s.precision,
                            s.label_pad_zeros
                        )
                    ))
                } else {
                    Some("0%".to_owned())
                }
            } else {
                None
            };
            view.label_with_style_and_value_colored(
                at,
                if inside {
                    Align2::CENTER_CENTER
                } else {
                    Align2::CENTER_BOTTOM
                },
                &view.chart.rows[column.row],
                column.value,
                pct_override.as_deref(),
                focused,
                column.series,
                s.label_color_mode.then_some(palette.front),
            );
        }
    }
    if let Some(datum) = hovered {
        let row = &view.chart.rows[datum.row];
        view.hit_datum(datum.bounds(), datum.row, row, datum.series, datum.value);
        if s.tooltip
            && let Some(pointer) = view.pointer
            && let Some(options) = options
            && !options.axis_trigger
        {
            let values = active_series
                .iter()
                .filter_map(|&series| {
                    if !options.axis_trigger && series != datum.series {
                        return None;
                    }
                    Some((
                        short(&view.chart.series.get(series)?.label, 38),
                        view.value(row.value(series)?),
                        view.series_color(series),
                    ))
                })
                .collect();
            category::paint_tooltip(view, options, pointer, &row.label, values);
        }
    }
    if let Some((focus, options)) = axis_focus.as_ref().zip(options) {
        focus.guides(view, options);
        focus.tooltip(view, options, |_| false, None);
    }
}

fn value_scale(view: &View<'_>, series: &[usize], count: usize, stack: bool) -> Scale {
    let values = view.chart.rows.iter().take(count).flat_map(|row| {
        let mut sum = 0.0;
        series.iter().filter_map(move |&i| {
            let value = row.value(i)?;
            sum += value;
            Some(if stack { sum } else { value })
        })
    });
    let s = &view.chart.style;
    rounded(
        Scale::new(values, true, s.minimum, s.maximum),
        s.minimum,
        s.maximum,
        s.axis_interval_y,
        s.axis_round_y,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Chart, Row, Series, Style};
    use crate::paint::{ChartInteraction, ChartPointer, ChartTime, draw_interactive};

    #[test]
    fn cuboid_bounds_keep_the_column_vertical_and_include_the_side_face() {
        let column = Column {
            rect: Rect::from_min_max(pos2(20.0, 30.0), pos2(30.0, 90.0)),
            depth: vec2(4.5, -2.5),
            row: 0,
            series: 0,
            value: 42.0,
        };
        assert_eq!(column.rect.left_top().x, column.rect.left_bottom().x);
        assert!(column.bounds().contains(pos2(33.0, 60.0)));
        assert!(!column.bounds().contains(pos2(35.0, 60.0)));
    }

    #[test]
    fn column_focus_survives_blank_clicks_and_pointer_exit() {
        let mut interaction = Interaction::default();
        assert_eq!(interaction.focus(None, false, None, 0..5), None);
        assert_eq!(interaction.focus(Some(1), true, None, 0..5), Some(1));
        assert_eq!(interaction.focus(None, true, None, 0..5), Some(1));
        assert_eq!(interaction.focus(None, false, None, 0..5), Some(1));
        assert_eq!(interaction.focus(Some(1), true, None, 0..5), Some(1));
        assert_eq!(interaction.focus(Some(2), true, None, 0..5), Some(2));
        assert_eq!(interaction.focus(None, false, Some(4), 0..5), Some(4));
        assert_eq!(interaction.focus(None, false, None, 3..5), None);
    }

    #[test]
    fn stacked_column_axis_tooltip_does_not_replace_the_clicked_highlight() {
        let mut style = Style {
            animate: false,
            tooltip: true,
            legend: false,
            bar_width_px: Some(10.0),
            ..Style::default()
        };
        style.category_options = Some(crate::model::CategoryStyle::radar_tooltip(&style));
        let chart = Chart {
            layout: ChartLayout::StackedColumns3d,
            rows: [1048.0, 735.0, 580.0, 1020.0, 700.0]
                .into_iter()
                .enumerate()
                .map(|(index, value)| Row {
                    label: format!("示例{}", index + 1),
                    values: vec![Some(value), Some(650.0)],
                    ..Row::default()
                })
                .collect(),
            series: vec![
                Series {
                    label: "值1".into(),
                    ..Series::default()
                },
                Series {
                    label: "值2".into(),
                    ..Series::default()
                },
            ],
            palette: vec![0x1087_e4ff, 0x47c5_eeff],
            style,
            ticks: vec![],
        };
        let context = egui::Context::default();
        let bounds = Rect::from_min_size(Pos2::ZERO, vec2(466.0, 290.0));
        let mut interaction = ChartInteraction::default();
        let frame = |interaction: &mut ChartInteraction, position, pressed| {
            context.begin_pass(egui::RawInput {
                screen_rect: Some(bounds),
                ..Default::default()
            });
            let painter = context.layer_painter(egui::LayerId::background());
            draw_interactive(
                &painter,
                &chart,
                bounds,
                ChartPointer {
                    position,
                    pressed,
                    ..ChartPointer::default()
                },
                interaction,
                ChartTime {
                    elapsed: 0.0,
                    unix_seconds: 0.0,
                },
                None,
            );
            let mut output = context.end_pass();
            output.textures_delta.clear();
            output.shapes
        };
        frame(&mut interaction, Some(pos2(160.0, 180.0)), true);
        assert_eq!(interaction.last_hit().map(|hit| hit.data_index), Some(1));
        assert_eq!(interaction.columns3d.selected, Some(1));

        let blank = frame(&mut interaction, Some(pos2(425.0, 100.0)), true);
        assert!(interaction.last_hit().is_none());
        assert_eq!(interaction.columns3d.selected, Some(1));
        let labels: Vec<_> = blank
            .iter()
            .filter_map(|shape| match &shape.shape {
                Shape::Text(text) => Some(text.galley.job.text.as_str()),
                _ => None,
            })
            .collect();
        assert!(labels.iter().any(|text| text.contains("值1：700")));
        assert!(labels.iter().any(|text| text.contains("值2：650")));
        frame(&mut interaction, None, false);
        assert_eq!(interaction.columns3d.selected, Some(1));
    }

    #[test]
    fn columns3d_label_color_mode_follows_bar_series_fill_color() {
        let render_label_colors = |label_color_mode: bool| -> Vec<(String, Color32)> {
            let chart = Chart {
                layout: ChartLayout::Columns3d,
                rows: vec![Row {
                    label: "Q1".into(),
                    values: vec![Some(42.0), Some(18.0)],
                    ..Row::default()
                }],
                series: vec![
                    Series {
                        label: "S1".into(),
                        color: 0x1087_e4ff,
                        bar3d_front_color: 0x22c5_5eff,
                        ..Series::default()
                    },
                    Series {
                        label: "S2".into(),
                        color: 0xf973_16ff,
                        ..Series::default()
                    },
                ],
                palette: vec![0x1087_e4ff, 0xf973_16ff],
                style: Style {
                    labels: true,
                    label_show_name: false,
                    label_show_value: true,
                    precision: 0,
                    label_color: 0xff00_00ff,
                    label_color_mode,
                    ..Style::default()
                },
                ticks: Vec::new(),
            };
            let ctx = egui::Context::default();
            let rect = Rect::from_min_size(Pos2::ZERO, vec2(480.0, 320.0));
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            let painter = ctx.layer_painter(egui::LayerId::background());
            let mut interaction = ChartInteraction::default();
            draw_interactive(
                &painter,
                &chart,
                rect,
                ChartPointer::default(),
                &mut interaction,
                ChartTime {
                    elapsed: 0.0,
                    unix_seconds: 0.0,
                },
                None,
            );
            let mut frame = ctx.end_pass();
            frame.textures_delta.clear();
            frame
                .shapes
                .into_iter()
                .filter_map(|s| match s.shape {
                    Shape::Text(t) => Some((
                        t.galley.job.text.clone(),
                        t.galley.job.sections[0].format.color,
                    )),
                    _ => None,
                })
                .collect()
        };

        let static_labels = render_label_colors(false);
        let static_42 = static_labels
            .iter()
            .find(|(txt, _)| txt == "42")
            .expect("static label 42");
        assert_eq!(static_42.1, Color32::from_rgb(0xff, 0x00, 0x00));

        let follow_labels = render_label_colors(true);
        let follow_42 = follow_labels
            .iter()
            .find(|(txt, _)| txt == "42")
            .expect("follow label 42");
        let follow_18 = follow_labels
            .iter()
            .find(|(txt, _)| txt == "18")
            .expect("follow label 18");
        assert_eq!(
            follow_42.1,
            Color32::from_rgb(0x22, 0xc5, 0x5e),
            "bar 1 label must follow bar3d_front_color"
        );
        assert_eq!(
            follow_18.1,
            Color32::from_rgb(0xf9, 0x73, 0x16),
            "bar 2 label must follow series color"
        );
    }
}
