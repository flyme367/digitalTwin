use egui::{Align2, Color32, FontId, Pos2, Rect, Stroke, pos2, vec2};

use crate::{LineStyle, Row};

use super::{Scale, View, short, style};

pub(super) const SMOOTH_SEGMENTS: usize = 12;

pub(super) fn eased_point(start: Pos2, end: Pos2, t: f32) -> Pos2 {
    let ease = t * t * (3.0 - 2.0 * t);
    pos2(start.lerp(end, t).x, start.lerp(end, ease).y)
}

#[derive(Clone, Copy)]
pub(super) struct Segment {
    pub row: usize,
    pointer: Pos2,
    start: f32,
    end: f32,
    smooth: bool,
}

impl Segment {
    pub fn at(pointer: Pos2, left: f32, right: f32, rows: usize, smooth: bool) -> Option<Self> {
        if rows < 2 || right <= left || !(left..=right).contains(&pointer.x) {
            return None;
        }
        let position = (pointer.x - left) / (right - left) * (rows - 1) as f32;
        let row = (position as usize).min(rows - 2);
        let pieces = if smooth { SMOOTH_SEGMENTS } else { 1 };
        let piece = (((position - row as f32) * pieces as f32) as usize).min(pieces - 1);
        Some(Self {
            row,
            pointer,
            start: piece as f32 / pieces as f32,
            end: (piece + 1) as f32 / pieces as f32,
            smooth,
        })
    }

    pub fn hit(self, corners: [Pos2; 4]) -> Option<[Pos2; 4]> {
        let [top_left, top_right, bottom_right, bottom_left] = corners;
        let piece = if self.smooth {
            [
                eased_point(top_left, top_right, self.start),
                eased_point(top_left, top_right, self.end),
                eased_point(bottom_left, bottom_right, self.end),
                eased_point(bottom_left, bottom_right, self.start),
            ]
        } else {
            corners
        };
        band_hit(self.pointer, piece)
    }
}

fn band_hit(
    pointer: Pos2,
    [top_left, top_right, bottom_right, bottom_left]: [Pos2; 4],
) -> Option<[Pos2; 4]> {
    let width = top_right.x - top_left.x;
    if width <= 0.0 {
        return None;
    }
    let unit = (pointer.x - top_left.x) / width;
    if !(0.0..=1.0).contains(&unit) {
        return None;
    }
    let top = top_left.lerp(top_right, unit).y;
    let bottom = bottom_left.lerp(bottom_right, unit).y;
    if top == bottom || !(top.min(bottom)..=top.max(bottom)).contains(&pointer.y) {
        return None;
    }

    // The reference highlights the half of the rendered band segment hit by the pointer.
    let middle_top = top_left.lerp(top_right, 0.5);
    let middle_bottom = bottom_left.lerp(bottom_right, 0.5);
    Some(if unit <= 0.5 {
        [top_left, middle_top, middle_bottom, bottom_left]
    } else {
        [middle_top, top_right, bottom_right, middle_bottom]
    })
}

pub(super) fn row_index(plot: Rect, rows: usize, slots: bool, pointer: Pos2) -> usize {
    let fraction = (pointer.x - plot.left()) / plot.width().max(1.0);
    let index = if slots {
        (fraction * rows as f32) as usize
    } else {
        (fraction * rows.saturating_sub(1) as f32).round() as usize
    };
    index.min(rows.saturating_sub(1))
}

pub(super) fn paint(
    view: &View<'_>,
    plot: Rect,
    rows: &[Row],
    slots: bool,
    pointer: Pos2,
    band: Option<(usize, [Pos2; 4])>,
    scale: Scale,
) {
    if rows.is_empty() {
        return;
    }
    let options = &view.chart.style;
    let index = row_index(plot, rows.len(), slots, pointer);
    let row = &rows[index];
    let selected = if options.stream_tooltip_axis_trigger {
        (0..view.series())
            .filter(|&index| view.active(index))
            .collect::<Vec<_>>()
    } else {
        band.map(|(index, _)| index).into_iter().collect()
    };
    let values = selected
        .into_iter()
        .filter_map(|index| {
            Some((
                index,
                view.chart.series.get(index)?.label.as_str(),
                row.value(index)?,
            ))
        })
        .collect::<Vec<_>>();
    if values.is_empty() {
        return;
    }

    if options.stream_tooltip_axis_trigger {
        let x = if slots {
            plot.left() + plot.width() * (index as f32 + 0.5) / rows.len() as f32
        } else {
            plot.left() + plot.width() * index as f32 / rows.len().saturating_sub(1).max(1) as f32
        };
        let stroke = Stroke::new(view.scale, Color32::from_gray(130));
        for line in [
            vec![pos2(x, plot.top()), pos2(x, plot.bottom())],
            vec![pos2(plot.left(), pointer.y), pos2(plot.right(), pointer.y)],
        ] {
            style::path(
                &view.painter,
                line,
                stroke,
                LineStyle::Dashed,
                4.0 * view.scale,
            );
        }
        if let Some((series, _)) = band {
            let value = (0..=series)
                .filter(|&index| view.active(index))
                .filter_map(|index| row.value(index))
                .map(|value| value.max(0.0))
                .sum::<f64>();
            let point = pos2(x, plot.bottom() - scale.unit(value) * plot.height());
            view.painter
                .circle_filled(point, 3.0 * view.scale, view.series_color(series));
        }
        let small = FontId::proportional(12.0 * view.scale);
        let axis_fill = Color32::from_rgb(110, 112, 121);
        let label_size = vec2(
            (row.label.chars().count() as f32 * 7.0 + 12.0) * view.scale,
            22.0 * view.scale,
        );
        let label = Rect::from_center_size(pos2(x, plot.bottom() + 12.0 * view.scale), label_size);
        view.painter.rect_filled(label, 2.0 * view.scale, axis_fill);
        view.painter.text(
            label.center(),
            Align2::CENTER_CENTER,
            &row.label,
            small.clone(),
            Color32::WHITE,
        );
        let value = scale.max
            - f64::from((pointer.y - plot.top()) / plot.height()) * (scale.max - scale.min);
        let label = Rect::from_min_size(
            pos2(
                plot.left() - 52.0 * view.scale,
                pointer.y - 11.0 * view.scale,
            ),
            vec2(50.0, 22.0) * view.scale,
        );
        view.painter.rect_filled(label, 2.0 * view.scale, axis_fill);
        view.painter.text(
            label.center(),
            Align2::CENTER_CENTER,
            format!("{value:.2}"),
            small,
            Color32::WHITE,
        );
    }

    let ink = style::color_or(options.tooltip_foreground, Color32::from_gray(102));
    let font = FontId::proportional(14.0 * view.scale);
    let title = options.stream_tooltip_show_title && !row.label.is_empty();
    let name_width = values
        .iter()
        .map(|(_, name, _)| {
            view.painter
                .layout_no_wrap(short(name, 38), font.clone(), ink)
                .size()
                .x
        })
        .fold(0.0_f32, f32::max);
    let value_width = values
        .iter()
        .map(|(_, _, value)| {
            view.painter
                .layout_no_wrap(view.value(*value), font.clone(), ink)
                .size()
                .x
        })
        .fold(0.0_f32, f32::max);
    let width = (56.0 * view.scale + name_width + value_width).max(125.0 * view.scale);
    let row_height = 22.0 * view.scale;
    let height =
        (20.0 + if title { 27.0 } else { 0.0 }) * view.scale + row_height * values.len() as f32;
    let bounds = view.painter.clip_rect();
    let size = vec2(width, height).min(bounds.size());
    let offset = 20.0 * view.scale;
    let x = if pointer.x + offset + size.x > bounds.right() {
        pointer.x - offset - size.x
    } else {
        pointer.x + offset
    };
    let y = if pointer.y + offset + size.y > bounds.bottom() {
        pointer.y - offset - size.y
    } else {
        pointer.y + offset
    };
    let anchor = pos2(x, y).clamp(bounds.min, bounds.max - size);
    let rect = Rect::from_min_size(anchor, size);
    let fill = style::color_or(options.tooltip_background, Color32::WHITE);
    view.painter.rect_filled(rect, 4.0 * view.scale, fill);
    let mut y = rect.top() + 10.0 * view.scale;
    if title {
        view.painter.text(
            pos2(rect.left() + 10.0 * view.scale, y),
            Align2::LEFT_TOP,
            short(&row.label, 38),
            font.clone(),
            ink,
        );
        y += 27.0 * view.scale;
    }
    for (index, name, value) in values {
        let center_y = y + 7.0 * view.scale;
        view.painter.circle_filled(
            pos2(rect.left() + 15.0 * view.scale, center_y),
            5.0 * view.scale,
            view.series_color(index),
        );
        view.painter.text(
            pos2(rect.left() + 26.0 * view.scale, center_y),
            Align2::LEFT_CENTER,
            short(name, 38),
            font.clone(),
            ink,
        );
        view.painter.text(
            pos2(rect.right() - 10.0 * view.scale, center_y),
            Align2::RIGHT_CENTER,
            view.value(value),
            font.clone(),
            ink,
        );
        y += row_height;
    }
}

#[cfg(test)]
mod tests {
    use egui::{Color32, Context, Pos2, RawInput, Rect, Shape, pos2, vec2};

    use crate::chart_generated::{
        ChartLayout, ChartRow, ChartRowArgs, ChartSeries, ChartSeriesArgs, ChartSnapshot,
        ChartSnapshotArgs, ChartStyle, ChartStyleArgs, finish_chart_snapshot_buffer,
    };
    use crate::decode_chart;

    use super::band_hit;

    #[test]
    fn hit_highlights_the_matching_half_of_a_sloped_band() {
        let quad = [
            pos2(0.0, 10.0),
            pos2(10.0, 20.0),
            pos2(10.0, 30.0),
            pos2(0.0, 30.0),
        ];
        assert_eq!(
            band_hit(pos2(2.0, 20.0), quad),
            Some([quad[0], pos2(5.0, 15.0), pos2(5.0, 30.0), quad[3]]),
        );
        assert_eq!(
            band_hit(pos2(8.0, 20.0), quad),
            Some([pos2(5.0, 15.0), quad[1], quad[2], pos2(5.0, 30.0)]),
        );
        assert_eq!(band_hit(pos2(8.0, 16.0), quad), None);
        assert_eq!(band_hit(pos2(12.0, 25.0), quad), None);
    }

    #[test]
    fn hovering_dims_other_bands_and_keeps_the_focused_band_in_place() {
        const COLORS: [u32; 2] = [0x1273_7aff, 0xa842_7dff];
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let values = builder.create_vector(&[25.0, 25.0]);
        let row = ChartRow::create(
            &mut builder,
            &ChartRowArgs {
                values: Some(values),
                ..Default::default()
            },
        );
        let rows = builder.create_vector(&[row; 3]);
        let series = COLORS.map(|color| {
            ChartSeries::create(
                &mut builder,
                &ChartSeriesArgs {
                    color,
                    ..Default::default()
                },
            )
        });
        let series = builder.create_vector(&series);
        let style = ChartStyle::create(
            &mut builder,
            &ChartStyleArgs {
                stream_gradient_demo: true,
                boundary_gap: false,
                smooth: true,
                opacity: 1.0,
                tooltip: false,
                ..Default::default()
            },
        );
        let snapshot = ChartSnapshot::create(
            &mut builder,
            &ChartSnapshotArgs {
                rows: Some(rows),
                series: Some(series),
                style: Some(style),
                layout: ChartLayout::StackedArea,
                ..Default::default()
            },
        );
        finish_chart_snapshot_buffer(&mut builder, snapshot);
        let chart = decode_chart(builder.finished_data()).expect("valid stacked area chart");
        let ctx = Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(420.0, 260.0));
        let mut hidden = 0;
        let mut render = |pointer| {
            let mut output = ctx.run_ui(
                RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                },
                |_| super::super::draw(&ctx, &chart, rect, pointer, false, &mut hidden, 0.0),
            );
            output.textures_delta.clear();
            output
                .shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Mesh(mesh) => Some(mesh.clone()),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let all = render(None);
        let lower = render(Some(pos2(215.0, 182.0)));
        let upper = render(Some(pos2(215.0, 84.0)));
        let after_leave = render(None);

        assert_eq!(all.len(), 2);
        for (index, focused) in [lower, upper].iter().enumerate() {
            assert_eq!(focused.len(), 2);
            assert_eq!(focused[index].vertices, all[index].vertices);
            let [r, g, b, _] = COLORS[index].to_be_bytes();
            assert_eq!(focused[index].vertices[0].color, Color32::from_rgb(r, g, b));
            let other = 1 - index;
            assert_eq!(
                focused[other].vertices[0].color,
                all[other].vertices[0].color.gamma_multiply(0.1)
            );
        }
        assert_eq!(after_leave, all);
        assert_eq!(hidden, 0);
    }

    #[test]
    fn gradient_demo_axes_follow_reference_after_legend_filtering() {
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let mut rows = Vec::new();
        for values in [
            [140.0, 120.0, 320.0, 220.0, 220.0],
            [232.0, 282.0, 132.0, 402.0, 302.0],
            [101.0, 111.0, 201.0, 231.0, 181.0],
            [264.0, 234.0, 334.0, 134.0, 234.0],
            [90.0, 220.0, 190.0, 190.0, 210.0],
            [340.0, 340.0, 130.0, 230.0, 290.0],
            [250.0, 310.0, 220.0, 120.0, 150.0],
        ] {
            let values = builder.create_vector(&values);
            rows.push(ChartRow::create(
                &mut builder,
                &ChartRowArgs {
                    values: Some(values),
                    ..Default::default()
                },
            ));
        }
        let rows = builder.create_vector(&rows);
        let mut series = Vec::new();
        for index in 1..=5 {
            let name = builder.create_string(&format!("Line {index}"));
            series.push(ChartSeries::create(
                &mut builder,
                &ChartSeriesArgs {
                    label: Some(name),
                    ..Default::default()
                },
            ));
        }
        let series = builder.create_vector(&series);
        let style = ChartStyle::create(
            &mut builder,
            &ChartStyleArgs {
                stream_gradient_demo: true,
                boundary_gap: false,
                ref_width: 751.0,
                ref_height: 518.0,
                ..Default::default()
            },
        );
        let snapshot = ChartSnapshot::create(
            &mut builder,
            &ChartSnapshotArgs {
                rows: Some(rows),
                series: Some(series),
                style: Some(style),
                layout: ChartLayout::StackedArea,
                ..Default::default()
            },
        );
        finish_chart_snapshot_buffer(&mut builder, snapshot);
        let mut chart = decode_chart(builder.finished_data()).expect("valid gradient chart");
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(751.0, 518.0));
        for (mut hidden, expected_max, expected_step, interval) in [
            (0, "1,500", "300", None),
            (4, "1,400", "200", None),
            (5, "1,000", "200", None),
            (0, "1,500", "250", Some(250.0)),
        ] {
            chart.style.axis_interval_y = interval;
            let ctx = Context::default();
            let mut output = ctx.run_ui(
                RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                },
                |_| super::super::draw(&ctx, &chart, rect, None, false, &mut hidden, 0.0),
            );
            output.textures_delta.clear();
            let labels = output
                .shapes
                .iter()
                .filter_map(|shape| match &shape.shape {
                    Shape::Text(text) => Some(text.galley.job.text.as_str()),
                    _ => None,
                })
                .collect::<Vec<_>>();
            assert!(
                labels.contains(&expected_max),
                "missing maximum: {labels:?}"
            );
            assert!(labels.contains(&expected_step), "missing step: {labels:?}");
        }
    }

    #[test]
    fn axis_tooltip_includes_all_five_visible_series() {
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let name = builder.create_string("Wed");
        let values = builder.create_vector(&[101.0, 111.0, 201.0, 231.0, 181.0]);
        let row = ChartRow::create(
            &mut builder,
            &ChartRowArgs {
                label: Some(name),
                values: Some(values),
                ..Default::default()
            },
        );
        let rows = builder.create_vector(&[row; 3]);
        let mut series = Vec::new();
        for index in 1..=5 {
            let name = builder.create_string(&format!("Line {index}"));
            series.push(ChartSeries::create(
                &mut builder,
                &ChartSeriesArgs {
                    label: Some(name),
                    color: 0x40a0_e0ff,
                    ..Default::default()
                },
            ));
        }
        let series = builder.create_vector(&series);
        let style = ChartStyle::create(
            &mut builder,
            &ChartStyleArgs {
                stream_gradient_demo: true,
                stream_tooltip_axis_trigger: true,
                stream_tooltip_show_title: true,
                boundary_gap: false,
                opacity: 1.0,
                tooltip: true,
                ..Default::default()
            },
        );
        let snapshot = ChartSnapshot::create(
            &mut builder,
            &ChartSnapshotArgs {
                rows: Some(rows),
                series: Some(series),
                style: Some(style),
                layout: ChartLayout::StackedArea,
                ..Default::default()
            },
        );
        finish_chart_snapshot_buffer(&mut builder, snapshot);
        let mut chart = decode_chart(builder.finished_data()).expect("valid stacked area chart");
        let ctx = Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(751.0, 518.0));
        let mut hidden = 0;
        let mut output = ctx.run_ui(
            RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            },
            |_| {
                super::super::draw(
                    &ctx,
                    &chart,
                    rect,
                    Some(pos2(360.0, 340.0)),
                    false,
                    &mut hidden,
                    0.0,
                )
            },
        );
        output.textures_delta.clear();
        let text = output
            .shapes
            .iter()
            .filter_map(|shape| match &shape.shape {
                Shape::Text(text) => Some(text.galley.job.text.as_str()),
                _ => None,
            })
            .collect::<Vec<_>>();
        for name in ["Line 1", "Line 2", "Line 3", "Line 4", "Line 5"] {
            assert!(text.contains(&name), "missing tooltip entry {name}");
        }
        assert!(text.contains(&"Wed"));
        for value in ["101", "111", "201", "231", "181"] {
            assert!(text.contains(&value), "missing tooltip value {value}");
        }
        let tooltip = output
            .shapes
            .iter()
            .find_map(|shape| match &shape.shape {
                Shape::Rect(rect) if rect.fill == Color32::WHITE => Some(rect.rect),
                _ => None,
            })
            .expect("axis tooltip background should be visible");
        let font_size = output
            .shapes
            .iter()
            .find_map(|shape| match &shape.shape {
                Shape::Text(text) if text.galley.job.text == "Line 1" => {
                    Some(text.galley.job.sections[0].format.font_id.size)
                }
                _ => None,
            })
            .expect("tooltip text should be visible");
        let scale = font_size / 14.0;
        assert!((tooltip.width() - 125.0 * scale).abs() < 0.1);
        assert!((tooltip.height() - 157.0 * scale).abs() < 0.1);

        chart.series[0].label = "A substantially longer series".to_owned();
        let mut output = ctx.run_ui(
            RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            },
            |_| {
                super::super::draw(
                    &ctx,
                    &chart,
                    rect,
                    Some(pos2(360.0, 340.0)),
                    false,
                    &mut hidden,
                    0.0,
                )
            },
        );
        let find_text = |label: &str| {
            output.shapes.iter().find_map(|shape| match &shape.shape {
                Shape::Text(text) if text.galley.job.text == label => Some(text),
                _ => None,
            })
        };
        let name = find_text("A substantially longer series").expect("long series name");
        let value = find_text("101").expect("series value");
        assert!(
            name.pos.x + name.galley.size().x + 10.0 * scale <= value.pos.x,
            "long names should not overlap values"
        );
        output.textures_delta.clear();

        let pointer = pos2(700.0, 450.0);
        let mut output = ctx.run_ui(
            RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            },
            |_| super::super::draw(&ctx, &chart, rect, Some(pointer), false, &mut hidden, 0.0),
        );
        let tooltip = output
            .shapes
            .iter()
            .find_map(|shape| match &shape.shape {
                Shape::Rect(rect) if rect.fill == Color32::WHITE => Some(rect.rect),
                _ => None,
            })
            .expect("edge tooltip should be visible");
        output.textures_delta.clear();
        assert!(tooltip.right() <= pointer.x - 19.0 * scale);
        assert!(tooltip.bottom() <= pointer.y - 19.0 * scale);
    }
}
