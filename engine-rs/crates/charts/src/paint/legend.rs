use std::sync::Arc;

use egui::{Align2, Color32, Galley, Pos2, Rect, Stroke, StrokeKind, pos2, vec2};

use crate::{ChartLayout as L, LegendMarker, LegendPosition};

use super::{View, style};

struct Entry {
    index: usize,
    label: Arc<Galley>,
    tint: Color32,
    width: f32,
}

pub(super) fn filled_area_legend(view: &View<'_>) -> bool {
    view.chart.layout == L::Area
        && view.chart.style.category_options.is_some()
        && !view.chart.style.right_axis
        && view.chart.style.legend_marker == LegendMarker::LineCircle
}

pub(super) fn outlined_legend(view: &View<'_>) -> bool {
    !view.chart.style.smooth
        && view.chart.style.category_options.is_some()
        && !view.chart.style.right_axis
        && match view.chart.layout {
            L::Line => matches!(
                view.chart.style.legend_marker,
                LegendMarker::LineCircle | LegendMarker::LineSquareEmpty
            ),
            L::Area => view.chart.style.legend_marker == LegendMarker::LineSquareEmpty,
            _ => false,
        }
}

pub(super) fn stacked_area(view: &View<'_>) -> bool {
    view.chart.layout == L::StackedArea
        && view.chart.style.category_options.is_some()
        && !view.chart.style.stream_gradient_demo
}

pub(super) fn is_top(position: LegendPosition) -> bool {
    matches!(
        position,
        LegendPosition::TopLeft | LegendPosition::TopCenter | LegendPosition::TopRight
    )
}

pub(super) fn is_bottom(position: LegendPosition) -> bool {
    matches!(
        position,
        LegendPosition::BottomLeft | LegendPosition::BottomCenter | LegendPosition::BottomRight
    )
}

pub(super) fn is_left(position: LegendPosition) -> bool {
    matches!(
        position,
        LegendPosition::Left | LegendPosition::LeftTop | LegendPosition::LeftBottom
    )
}

pub(super) fn is_right(position: LegendPosition) -> bool {
    matches!(
        position,
        LegendPosition::Right | LegendPosition::RightTop | LegendPosition::RightBottom
    )
}

pub(super) fn is_vertical(position: LegendPosition) -> bool {
    is_left(position) || is_right(position)
}

pub(super) fn draw(view: &mut View<'_>, clicked: bool, area: Rect) {
    let options = &view.chart.style;
    let filled_area = filled_area_legend(view);
    let outlined = outlined_legend(view);
    let stacked_area = stacked_area(view);
    let waterfall =
        view.chart.layout == L::Waterfall && view.chart.rows.iter().any(|row| row.is_total);
    let position = options.legend_position;
    let vertical = is_vertical(position);
    let bounds = area.shrink(6.0 * view.scale);
    if !bounds.is_positive() {
        return;
    }
    let font = (options.legend_font_size * view.scale).max(1.0);
    let ink = style::color_or(options.legend_color, view.foreground);
    let marker_scale = if (options.grouped_column_layout
        || matches!(view.chart.layout, L::Jade | L::Gantt))
        && options.legend_marker == LegendMarker::Circle
    {
        0.75
    } else if view.chart.layout == L::Line && options.legend_marker == LegendMarker::Circle {
        2.0 / 3.0
    } else {
        1.0
    };
    let marker = (options.legend_marker_size * marker_scale * view.scale).max(1.0);
    let marker_width = if filled_area || outlined {
        marker
    } else if matches!(view.chart.layout, L::Columns3d | L::StackedColumns3d) {
        marker * 1.8
    } else if view.chart.layout == L::Path && options.legend_marker == LegendMarker::LineCircle {
        marker
    } else if matches!(
        options.legend_marker,
        LegendMarker::LineCircle | LegendMarker::LineSquareEmpty
    ) {
        marker * 1.45
    } else {
        marker
    };
    let padding = 4.0 * view.scale;
    let gap = options.legend_gap * view.scale;
    let marker_height = if filled_area || outlined {
        marker * 0.4
    } else if stacked_area && options.legend_marker == LegendMarker::LineCircle {
        marker * 0.6
    } else if (matches!(view.chart.layout, L::Waffle | L::Stream | L::Radar)
        || view.chart.layout == L::PercentColumns && options.grouped_column_layout)
        && options.legend_marker == LegendMarker::Rect
    {
        marker * 0.56
    } else {
        marker
    };
    let mut line_height = font.max(marker_height) + padding * 2.0;
    if vertical && view.chart.layout == L::Jade {
        line_height = font.max(marker_height * 0.72) + gap;
    } else if vertical && view.chart.layout == L::Waffle && options.waffle_auto_grid {
        line_height = font.max(marker_height) + gap;
    }
    let max_entry = if vertical {
        bounds.width() * 0.4
    } else {
        bounds.width() * 0.9
    };
    let categories = matches!(
        view.chart.layout,
        L::Pie
            | L::Donut
            | L::Rose
            | L::RoseDonut
            | L::Pie3d
            | L::Donut3d
            | L::Rose3d
            | L::RoseDonut3d
            | L::RadialBars
            | L::Waffle
            | L::Sunburst
            | L::Funnel
            | L::CompareFunnel
            | L::SymmetricFunnel
            | L::Jade
            | L::Gantt
    );
    let count = if view.chart.layout == L::Bullet {
        view.chart.series.len().min(2) + options.bullet_range_labels.len().min(8)
    } else if waterfall {
        2
    } else if categories {
        view.row_count()
    } else {
        view.chart.series.len()
    };
    if count == 0 || max_entry <= marker_width + padding {
        return;
    }
    let ext = options.ext();
    let entry_font = style::label_font(&view.painter, font, ext.legend_font);
    let text_gap = (4.0 + ext.legend_text_spacing) * view.scale;
    let is_pie_family = matches!(
        view.chart.layout,
        L::Pie
            | L::Donut
            | L::Rose
            | L::RoseDonut
            | L::Pie3d
            | L::Donut3d
            | L::Rose3d
            | L::RoseDonut3d
    );
    let pie_total: f64 = if is_pie_family && ext.pie_legend_value_visible {
        view.chart
            .rows
            .iter()
            .take(count.min(32))
            .map(|r| r.positive_total())
            .sum()
    } else {
        0.0
    };
    let mut entries = Vec::new();
    let mut numeric = String::new();
    let range_count = options.bullet_range_labels.len().min(8);
    for position in 0..count.min(32) {
        let (index, label, tint) = if view.chart.layout == L::Bullet {
            if position < range_count {
                (
                    position + 2,
                    options.bullet_range_labels[position].as_str(),
                    super::special::bullet_range_color(view, position),
                )
            } else {
                let index = position - range_count;
                let series = &view.chart.series[index];
                let ink = if index == 0 {
                    options.bullet_actual_color
                } else {
                    options.bullet_target_color
                };
                (
                    index,
                    series.label.as_str(),
                    style::color_or(ink, view.series_color(index)),
                )
            }
        } else if waterfall {
            if position == 1 {
                (1, "总计", view.waterfall_total_color())
            } else {
                let label = view
                    .chart
                    .series
                    .first()
                    .map_or("数值", |entry| entry.label.as_str());
                (0, label, view.series_color(0))
            }
        } else if categories {
            let index = position;
            let row = &view.chart.rows[index];
            (index, row.label.as_str(), view.row_color(row, index))
        } else {
            (
                position,
                view.chart.series[position].label.as_str(),
                view.series_color(position),
            )
        };
        if view.chart.layout == L::Bullet && label.is_empty() {
            continue;
        }
        let display_label = if options.legend_max_chars > 0 {
            super::short_cow(label, options.legend_max_chars)
        } else {
            std::borrow::Cow::Borrowed(label)
        };
        let wrap_width = if ext.legend_text_custom_width > 0.0 {
            (ext.legend_text_custom_width * view.scale).max(1.0)
        } else {
            (max_entry - marker_width - text_gap).max(1.0)
        };
        let mut job = egui::text::LayoutJob::default();
        job.wrap.max_width = wrap_width;
        job.append(
            &display_label,
            0.0,
            style::decorated_text_format(entry_font.clone(), ink, ext.legend_decorations),
        );
        if is_pie_family && ext.pie_legend_value_visible && categories {
            let raw_val = view.chart.rows[index].positive_total();
            numeric.clear();
            numeric.reserve(24);
            if ext.pie_legend_value_percent {
                let pct = if pie_total > 0.0 {
                    raw_val / pie_total * 100.0
                } else {
                    0.0
                };
                style::push_number(
                    &mut numeric,
                    pct,
                    ext.pie_legend_value_decimals,
                    ext.pie_legend_value_pad_zeros,
                );
                numeric.push('%');
            } else {
                style::push_number(
                    &mut numeric,
                    raw_val,
                    ext.pie_legend_value_decimals,
                    ext.pie_legend_value_pad_zeros,
                );
            }
            let val_font = style::label_font(
                &view.painter,
                (ext.pie_legend_value_size * view.scale).max(1.0),
                ext.pie_legend_value_font,
            );
            let val_col = style::color_or(ext.pie_legend_value_color, ink);
            job.append(
                &numeric,
                ext.pie_legend_value_padding * view.scale,
                style::decorated_text_format(val_font, val_col, ext.pie_legend_value_decorations),
            );
            let unit = ext.pie_legend_value_unit.trim();
            if !unit.is_empty() {
                let unit_font = style::label_font(
                    &view.painter,
                    (ext.pie_legend_unit_size * view.scale).max(1.0),
                    ext.pie_legend_unit_font,
                );
                let unit_col = style::color_or(ext.pie_legend_unit_color, val_col);
                job.append(
                    unit,
                    ext.pie_legend_unit_padding * view.scale,
                    style::decorated_text_format(
                        unit_font,
                        unit_col,
                        ext.pie_legend_unit_decorations,
                    ),
                );
            }
        }
        job.wrap.max_rows = 1;
        job.wrap.break_anywhere = true;
        let galley = view.painter.layout_job(job);
        let text_width = if ext.legend_text_custom_width > 0.0 {
            galley.size().x.max(wrap_width)
        } else {
            galley.size().x
        };
        let width = marker_width + text_gap + text_width;
        entries.push(Entry {
            index,
            label: galley,
            tint,
            width,
        });
    }

    if view.chart.layout == L::Bullet && !entries.is_empty() {
        let width = entries.iter().map(|entry| entry.width).sum::<f32>()
            + gap * entries.len().saturating_sub(1) as f32;
        let mut x = area.right() - width - 10.0 * view.scale;
        let y = area.top() + 14.0 * view.scale;
        for entry in &entries {
            let at = pos2(x, y);
            paint_entry(view, entry, at, marker, marker_width, line_height, clicked);
            x += entry.width + gap;
        }
        return;
    }

    if vertical {
        if options.legend_paginated {
            draw_vertical_paginated(
                view,
                &entries,
                position,
                bounds,
                line_height,
                marker,
                marker_width,
                padding,
                clicked,
            );
            return;
        }
        let count = ((bounds.height() / line_height).floor() as usize).min(entries.len());
        if count == 0 {
            return;
        }
        let width = entries[..count]
            .iter()
            .map(|entry| entry.width)
            .fold(0.0_f32, f32::max);
        let x = if is_right(position) {
            bounds.right() - width
        } else {
            bounds.left()
        };
        let total_height = line_height * count as f32;
        let top = match position {
            LegendPosition::LeftTop | LegendPosition::RightTop => bounds.top(),
            LegendPosition::LeftBottom | LegendPosition::RightBottom => {
                bounds.bottom() - total_height
            }
            _ => bounds.center().y - total_height * 0.5,
        };
        for (index, entry) in entries.iter().take(count).enumerate() {
            let at = pos2(x, top + line_height * (index as f32 + 0.5));
            paint_entry(view, entry, at, marker, marker_width, line_height, clicked);
        }
        if is_right(position) {
            view.plot.max.x = view.plot.max.x.min(x - padding * 2.0);
        } else {
            view.plot.min.x = view.plot.min.x.max(x + width + padding * 2.0);
        }
        return;
    }

    if options.legend_paginated {
        draw_horizontal_paginated(
            view,
            &entries,
            position,
            bounds,
            line_height,
            gap,
            marker,
            marker_width,
            padding,
            clicked,
        );
        return;
    }

    let mut rows = Vec::new();
    let mut start = 0;
    let mut width = 0.0;
    let max_rows = ((bounds.height() * 0.35 / line_height) as usize).clamp(1, 3);
    for (index, entry) in entries.iter().enumerate() {
        let width_with_gap = width + gap + entry.width;
        if index > start && width_with_gap > bounds.width() {
            rows.push((start..index, width));
            start = index;
            width = 0.0;
            if rows.len() == max_rows {
                break;
            }
        }
        width += entry.width + if index > start { gap } else { 0.0 };
    }
    if rows.len() < max_rows {
        rows.push((start..entries.len(), width));
    }
    let total_height = rows.len() as f32 * line_height;
    let bottom = is_bottom(position);
    let top = if bottom {
        bounds.bottom() - total_height
    } else {
        bounds.top()
    };
    for (index, (range, width)) in rows.into_iter().enumerate() {
        let mut x = match position {
            LegendPosition::TopRight | LegendPosition::BottomRight => bounds.right() - width,
            LegendPosition::TopLeft | LegendPosition::BottomLeft => bounds.left(),
            _ => bounds.center().x - width * 0.5,
        };
        let y = top + line_height * (index as f32 + 0.5);
        for entry in &entries[range] {
            paint_entry(
                view,
                entry,
                pos2(x, y),
                marker,
                marker_width,
                line_height,
                clicked,
            );
            x += entry.width + gap;
        }
    }
    if bottom {
        view.plot.max.y = view.plot.max.y.min(top - padding);
    } else {
        view.plot.min.y = view.plot.min.y.max(top + total_height + padding);
    }
}

fn paint_entry(
    view: &mut View<'_>,
    entry: &Entry,
    at: Pos2,
    size: f32,
    marker_width: f32,
    line_height: f32,
    clicked: bool,
) {
    let bounds = Rect::from_min_size(
        at - vec2(0.0, line_height * 0.5),
        vec2(entry.width, line_height),
    );
    if view.pointer.is_some_and(|pointer| bounds.contains(pointer)) {
        if view.chart.style.stream_gradient_demo {
            view.hovered_legend_series = Some(entry.index);
        }
        // The reference auto-grid waffle legend is informational rather than selectable.
        if clicked
            && view.chart.style.ext().legend_interactive
            && !(view.chart.layout == L::Waffle && view.chart.style.waffle_auto_grid)
        {
            view.hidden ^= 1 << entry.index;
        }
    }
    let active = view.active(entry.index);
    let funnel = matches!(
        view.chart.layout,
        L::Funnel | L::CompareFunnel | L::SymmetricFunnel
    );
    let category_line = view.chart.layout == L::Line
        && view.chart.style.category_options.is_some()
        && !view.chart.style.right_axis;
    let filled_area = filled_area_legend(view);
    let outlined = outlined_legend(view);
    let stacked_area = stacked_area(view);
    let fill = if active {
        entry.tint
    } else if funnel
        || matches!(view.chart.layout, L::Bullet | L::Waterfall)
        || category_line
        || filled_area
        || outlined
        || stacked_area
    {
        Color32::from_gray(204)
    } else {
        entry.tint.gamma_multiply(0.32)
    };
    let center = at + vec2(marker_width * 0.5, 0.0);
    let rect = Rect::from_center_size(
        center,
        if (matches!(
            view.chart.layout,
            L::Waffle | L::Stream | L::Bullet | L::Radar
        ) || view.chart.layout == L::PercentColumns && view.chart.style.grouped_column_layout)
            && view.chart.style.legend_marker == LegendMarker::Rect
        {
            vec2(size, size * 0.56)
        } else {
            vec2(size, size)
        },
    );
    let stroke = Stroke::new((size * if outlined { 0.08 } else { 0.12 }).max(0.6), fill);
    if matches!(view.chart.layout, L::Columns3d | L::StackedColumns3d) {
        let bar = Rect::from_center_size(center, vec2(marker_width, size * 0.7));
        let mut mesh = egui::Mesh::default();
        super::quad(
            &mut mesh,
            [
                bar.left_top(),
                bar.right_top(),
                bar.right_bottom(),
                bar.left_bottom(),
            ],
            [
                super::lighter(fill, 0.2),
                super::lighter(fill, 0.2),
                fill.gamma_multiply(0.65),
                fill.gamma_multiply(0.65),
            ],
        );
        view.painter.add(egui::Shape::mesh(mesh));
    } else if (view.chart.layout == L::Scatter
        || view.chart.layout == L::Bubbles && !view.chart.style.bubble_time_calendar)
        && view.chart.style.legend_marker == LegendMarker::Circle
    {
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        let gamma = fill.a() < 255 && crate::compositing::begin_gamma(&view.painter);
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        let body = fill.gamma_multiply(crate::compositing::area_gradient_opacity_factor(
            &view.painter,
        ));
        #[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
        let body = fill;
        view.painter.circle_filled(center, size * 0.5, body);
        let border = style::color_or(view.chart.style.point_stroke_color, fill);
        view.painter.circle_stroke(
            center,
            size * 0.5,
            Stroke::new(view.chart.style.point_stroke_width * view.scale, border),
        );
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        if gamma {
            crate::compositing::end_gamma(&view.painter);
        }
    } else if funnel && view.chart.style.legend_marker == LegendMarker::Circle {
        view.painter.circle_filled(center, size * 0.5, fill);
        if active && view.chart.style.funnel_border_width > 0.0 {
            view.painter.circle_stroke(
                center,
                size * 0.5,
                Stroke::new(
                    view.chart.style.funnel_border_width * view.scale,
                    style::color_or(view.chart.style.funnel_border_color, Color32::WHITE),
                ),
            );
        }
    } else if !active && category_line && view.chart.style.legend_marker == LegendMarker::Circle {
        view.painter.hline(
            center.x - size * 0.75..=center.x + size * 0.75,
            center.y,
            stroke,
        );
        view.painter.circle_filled(center, size * 0.36, fill);
    } else if view.chart.style.stream_gradient_demo {
        view.painter.circle_filled(center, size * 0.45, fill);
        view.painter
            .circle_filled(center, size * 0.28, Color32::WHITE);
    } else {
        match view.chart.style.legend_marker {
            LegendMarker::CircleEmpty => {
                view.painter.circle_stroke(center, size * 0.36, stroke);
            }
            LegendMarker::Rect => {
                #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
                let gamma = view.chart.layout == L::Stream
                    && fill.a() < 255
                    && crate::compositing::begin_gamma(&view.painter);
                #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
                let fill = if view.chart.layout == L::Stream {
                    fill.gamma_multiply(crate::compositing::area_gradient_opacity_factor(
                        &view.painter,
                    ))
                } else {
                    fill
                };
                if view.chart.layout == L::PercentColumns
                    && view.chart.style.grouped_column_layout
                    && let Some(mut gradient) = view
                        .chart
                        .series
                        .get(entry.index)
                        .and_then(style::Gradient::from_series)
                {
                    if !active {
                        gradient.start = gradient.start.gamma_multiply(0.32);
                        gradient.end = gradient.end.gamma_multiply(0.32);
                        gradient.middle = gradient
                            .middle
                            .map(|(at, color)| (at, color.gamma_multiply(0.32)));
                    }
                    gradient.rectangle(&view.painter, rect);
                } else {
                    view.painter.rect_filled(rect, 0, fill);
                }
                #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
                if gamma {
                    crate::compositing::end_gamma(&view.painter);
                }
            }
            LegendMarker::RoundSquare => {
                view.painter.rect_filled(rect, size * 0.2, fill);
            }
            LegendMarker::Triangle => {
                super::polygon(
                    &view.painter,
                    vec![
                        pos2(center.x, rect.top()),
                        rect.right_bottom(),
                        rect.left_bottom(),
                    ],
                    fill,
                );
            }
            LegendMarker::Diamond => {
                super::polygon(
                    &view.painter,
                    vec![
                        pos2(center.x, rect.top()),
                        pos2(rect.right(), center.y),
                        pos2(center.x, rect.bottom()),
                        pos2(rect.left(), center.y),
                    ],
                    fill,
                );
            }
            LegendMarker::LineCircle | LegendMarker::LineSquareEmpty => {
                view.painter.hline(at.x..=at.x + marker_width, at.y, stroke);
                if view.chart.style.legend_marker == LegendMarker::LineCircle {
                    if outlined {
                        let radius = size * 0.25;
                        view.painter.circle_filled(center, radius, Color32::WHITE);
                        view.painter.circle_stroke(center, radius, stroke);
                    } else {
                        let radius = if filled_area { 0.2 } else { 0.3 };
                        view.painter.circle_filled(center, size * radius, fill);
                    }
                } else {
                    if outlined {
                        view.painter
                            .rect_filled(rect.shrink(size * 0.23), 0, Color32::WHITE);
                    }
                    view.painter.rect_stroke(
                        rect.shrink(size * 0.23),
                        0,
                        stroke,
                        StrokeKind::Inside,
                    );
                }
            }
            _ => {
                view.painter.circle_filled(center, size * 0.36, fill);
            }
        }
    }
    let origin = pos2(
        at.x + marker_width + (4.0 + view.chart.style.ext().legend_text_spacing) * view.scale,
        at.y - entry.label.size().y * 0.5,
    );
    let shadow = style::TextShadow::from_packed(
        view.chart.style.legend_shadow_color,
        view.chart.style.legend_shadow_blur,
        view.chart.style.legend_shadow_offset_x,
        view.chart.style.legend_shadow_offset_y,
        view.scale,
    );
    let override_color =
        if active || funnel || category_line || filled_area || outlined || stacked_area {
            None
        } else {
            Some(view.foreground.gamma_multiply(0.5))
        };
    style::paint_galley_with_shadow(
        &view.painter,
        origin,
        entry.label.clone(),
        Color32::PLACEHOLDER,
        override_color,
        shadow,
        0.0,
        Align2::LEFT_TOP,
    );
    if (view.chart.style.ext().legend_decorations & 1) != 0 {
        style::paint_galley_with_shadow(
            &view.painter,
            origin + vec2(0.45 * view.scale, 0.0),
            entry.label.clone(),
            Color32::PLACEHOLDER,
            override_color,
            None,
            0.0,
            Align2::LEFT_TOP,
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_horizontal_paginated(
    view: &mut View<'_>,
    entries: &[Entry],
    position: LegendPosition,
    bounds: Rect,
    line_height: f32,
    gap: f32,
    marker: f32,
    marker_width: f32,
    padding: f32,
    clicked: bool,
) {
    if entries.is_empty() {
        return;
    }
    let options = &view.chart.style;
    let icon_size = (options.legend_page_icon_size * view.scale).max(6.0);
    let text_size = (options.legend_page_text_size * view.scale).max(8.0);
    let item_gap = (options.legend_page_item_gap * view.scale).max(2.0);
    let page_gap = (options.legend_page_gap * view.scale).max(2.0);
    let active_col = style::color_or(options.legend_page_icon_color, super::color(0x5b9f_e9ff));
    let inactive_col = style::color_or(
        options.legend_page_inactive_color,
        super::color(0x4448_54ff),
    );
    let text_col = style::color_or(options.legend_page_text_color, super::color(0xa9b1_c9ff));

    let est_controls_w = icon_size + item_gap + text_size * 2.6 + item_gap + icon_size + page_gap;
    let avail_w = (bounds.width() - est_controls_w).max(40.0 * view.scale);
    let mut pages = Vec::new();
    let mut start = 0;
    let mut width = 0.0_f32;
    for (index, entry) in entries.iter().enumerate() {
        let next_w = if index > start {
            width + gap + entry.width
        } else {
            entry.width
        };
        if index > start && next_w > avail_w {
            pages.push((start..index, width));
            start = index;
            width = entry.width;
        } else {
            width = next_w;
        }
    }
    if start < entries.len() {
        pages.push((start..entries.len(), width));
    }
    let page_count = pages.len().max(1);
    view.legend_page = view.legend_page.min(page_count - 1);
    let page = view.legend_page;
    let (range, entries_w) = pages[page].clone();

    let page_str = format!("{}/{}", page + 1, page_count);
    let page_decor = options.ext().legend_page_decorations;
    let mut page_job = egui::text::LayoutJob::default();
    page_job.append(
        &page_str,
        0.0,
        style::decorated_text_format(
            style::label_font(&view.painter, text_size, options.ext().legend_page_font),
            text_col,
            page_decor,
        ),
    );
    let page_galley = view.painter.layout_job(page_job);
    let page_text_w = page_galley.size().x;
    let controls_w = icon_size + item_gap + page_text_w + item_gap + icon_size;
    let total_w = entries_w + page_gap + controls_w;

    let bottom = is_bottom(position);
    let top = if bottom {
        bounds.bottom() - line_height
    } else {
        bounds.top()
    };
    let y = top + line_height * 0.5;
    let start_x = match position {
        LegendPosition::TopRight | LegendPosition::BottomRight => bounds.right() - total_w,
        LegendPosition::TopLeft | LegendPosition::BottomLeft => bounds.left(),
        _ => (bounds.center().x - total_w * 0.5).max(bounds.left()),
    };

    let mut x = start_x;
    for entry in &entries[range] {
        paint_entry(
            view,
            entry,
            pos2(x, y),
            marker,
            marker_width,
            line_height,
            clicked,
        );
        x += entry.width + gap;
    }

    let ctrl_x = start_x + entries_w + page_gap;
    let prev_center = pos2(ctrl_x + icon_size * 0.5, y);
    let text_pos = pos2(
        ctrl_x + icon_size + item_gap,
        y - page_galley.size().y * 0.5,
    );
    let next_center = pos2(
        ctrl_x + icon_size + item_gap + page_text_w + item_gap + icon_size * 0.5,
        y,
    );

    let r = icon_size * 0.42;
    paint_pager_icon(
        view,
        prev_center,
        icon_size,
        &options.legend_page_left_image_key,
        page > 0,
        vec![
            pos2(prev_center.x - r * 0.8, y),
            pos2(prev_center.x + r * 0.6, y - r * 0.85),
            pos2(prev_center.x + r * 0.6, y + r * 0.85),
        ],
        active_col,
        inactive_col,
    );
    view.painter.galley(text_pos, page_galley.clone(), text_col);
    if (page_decor & 1) != 0 {
        view.painter.galley(
            text_pos + vec2(0.45 * view.scale, 0.0),
            page_galley,
            text_col,
        );
    }
    paint_pager_icon(
        view,
        next_center,
        icon_size,
        &options.legend_page_right_image_key,
        page + 1 < page_count,
        vec![
            pos2(next_center.x + r * 0.8, y),
            pos2(next_center.x - r * 0.6, y - r * 0.85),
            pos2(next_center.x - r * 0.6, y + r * 0.85),
        ],
        active_col,
        inactive_col,
    );

    if clicked && page_count > 1 {
        let hit_w = icon_size.max(14.0 * view.scale);
        let prev_hit = Rect::from_center_size(prev_center, vec2(hit_w, line_height));
        let next_hit = Rect::from_center_size(next_center, vec2(hit_w, line_height));
        if view.pointer.is_some_and(|pt| prev_hit.contains(pt)) && view.legend_page > 0 {
            view.legend_page -= 1;
        } else if view.pointer.is_some_and(|pt| next_hit.contains(pt))
            && view.legend_page + 1 < page_count
        {
            view.legend_page += 1;
        }
    }

    if bottom {
        view.plot.max.y = view.plot.max.y.min(top - padding);
    } else {
        view.plot.min.y = view.plot.min.y.max(top + line_height + padding);
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_vertical_paginated(
    view: &mut View<'_>,
    entries: &[Entry],
    position: LegendPosition,
    bounds: Rect,
    line_height: f32,
    marker: f32,
    marker_width: f32,
    padding: f32,
    clicked: bool,
) {
    if entries.is_empty() {
        return;
    }
    let options = &view.chart.style;
    let icon_size = (options.legend_page_icon_size * view.scale).max(6.0);
    let text_size = (options.legend_page_text_size * view.scale).max(8.0);
    let item_gap = (options.legend_page_item_gap * view.scale).max(2.0);
    let page_gap = (options.legend_page_gap * view.scale).max(2.0);
    let active_col = style::color_or(options.legend_page_icon_color, super::color(0x5b9f_e9ff));
    let inactive_col = style::color_or(
        options.legend_page_inactive_color,
        super::color(0x4448_54ff),
    );
    let text_col = style::color_or(options.legend_page_text_color, super::color(0xa9b1_c9ff));

    let ctrl_row_h = icon_size.max(text_size) + 4.0 * view.scale;
    let controls_h = ctrl_row_h + page_gap;
    let per_page = (((bounds.height() - controls_h) / line_height).floor() as usize).max(1);
    let page_count = entries.len().div_ceil(per_page).max(1);
    view.legend_page = view.legend_page.min(page_count - 1);
    let page = view.legend_page;
    let start = page * per_page;
    let end = (start + per_page).min(entries.len());

    let page_str = format!("{}/{}", page + 1, page_count);
    let page_decor = options.ext().legend_page_decorations;
    let mut page_job = egui::text::LayoutJob::default();
    page_job.append(
        &page_str,
        0.0,
        style::decorated_text_format(
            style::label_font(&view.painter, text_size, options.ext().legend_page_font),
            text_col,
            page_decor,
        ),
    );
    let page_galley = view.painter.layout_job(page_job);
    let page_text_w = page_galley.size().x;
    let controls_w = icon_size + item_gap + page_text_w + item_gap + icon_size;
    let entries_w = entries[start..end]
        .iter()
        .map(|entry| entry.width)
        .fold(0.0_f32, f32::max);
    let width = entries_w.max(controls_w);
    let x = if is_right(position) {
        bounds.right() - width
    } else {
        bounds.left()
    };
    let count = end - start;
    let total_height = line_height * count as f32 + controls_h;
    let top = match position {
        LegendPosition::LeftTop | LegendPosition::RightTop => bounds.top(),
        LegendPosition::LeftBottom | LegendPosition::RightBottom => bounds.bottom() - total_height,
        _ => bounds.center().y - total_height * 0.5,
    };

    for (index, entry) in entries[start..end].iter().enumerate() {
        let at = pos2(x, top + line_height * (index as f32 + 0.5));
        paint_entry(view, entry, at, marker, marker_width, line_height, clicked);
    }

    let ctrl_y = top + line_height * count as f32 + page_gap + ctrl_row_h * 0.5;
    let ctrl_x = if is_right(position) {
        bounds.right() - controls_w
    } else {
        x
    };
    let prev_center = pos2(ctrl_x + icon_size * 0.5, ctrl_y);
    let text_pos = pos2(
        ctrl_x + icon_size + item_gap,
        ctrl_y - page_galley.size().y * 0.5,
    );
    let next_center = pos2(
        ctrl_x + icon_size + item_gap + page_text_w + item_gap + icon_size * 0.5,
        ctrl_y,
    );

    let r = icon_size * 0.42;
    paint_pager_icon(
        view,
        prev_center,
        icon_size,
        &options.legend_page_left_image_key,
        page > 0,
        vec![
            pos2(prev_center.x, ctrl_y - r * 0.75),
            pos2(prev_center.x + r * 0.8, ctrl_y + r * 0.65),
            pos2(prev_center.x - r * 0.8, ctrl_y + r * 0.65),
        ],
        active_col,
        inactive_col,
    );
    view.painter.galley(text_pos, page_galley.clone(), text_col);
    if (page_decor & 1) != 0 {
        view.painter.galley(
            text_pos + vec2(0.45 * view.scale, 0.0),
            page_galley,
            text_col,
        );
    }
    paint_pager_icon(
        view,
        next_center,
        icon_size,
        &options.legend_page_right_image_key,
        page + 1 < page_count,
        vec![
            pos2(next_center.x, ctrl_y + r * 0.75),
            pos2(next_center.x + r * 0.8, ctrl_y - r * 0.65),
            pos2(next_center.x - r * 0.8, ctrl_y - r * 0.65),
        ],
        active_col,
        inactive_col,
    );

    if clicked && page_count > 1 {
        let hit_w = icon_size.max(14.0 * view.scale);
        let prev_hit = Rect::from_center_size(prev_center, vec2(hit_w, ctrl_row_h));
        let next_hit = Rect::from_center_size(next_center, vec2(hit_w, ctrl_row_h));
        if view.pointer.is_some_and(|pt| prev_hit.contains(pt)) && view.legend_page > 0 {
            view.legend_page -= 1;
        } else if view.pointer.is_some_and(|pt| next_hit.contains(pt))
            && view.legend_page + 1 < page_count
        {
            view.legend_page += 1;
        }
    }

    if is_right(position) {
        view.plot.max.x = view.plot.max.x.min(x - padding * 2.0);
    } else {
        view.plot.min.x = view.plot.min.x.max(x + width + padding * 2.0);
    }
}

#[allow(clippy::too_many_arguments)]
fn paint_pager_icon(
    view: &View<'_>,
    center: Pos2,
    icon_size: f32,
    image_key: &str,
    active: bool,
    fallback_triangle: Vec<Pos2>,
    active_col: Color32,
    inactive_col: Color32,
) {
    if !image_key.is_empty()
        && let Some(&(tex_id, _)) = view.textures.and_then(|t| t.get(image_key))
    {
        let tint = if active {
            Color32::WHITE
        } else {
            Color32::from_white_alpha(110)
        };
        view.painter.image(
            tex_id,
            Rect::from_center_size(center, vec2(icon_size, icon_size)),
            Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0)),
            tint,
        );
    } else {
        let col = if active { active_col } else { inactive_col };
        super::polygon(&view.painter, fallback_triangle, col);
    }
}

#[cfg(test)]
mod tests {
    use egui::{Color32, Context, Pos2, RawInput, Rect, Shape, vec2};

    use crate::chart_generated::{
        ChartLayout, ChartRow, ChartRowArgs, ChartSeries, ChartSeriesArgs, ChartSnapshot,
        ChartSnapshotArgs, ChartStyle, ChartStyleArgs, LegendPosition,
        finish_chart_snapshot_buffer,
    };
    use crate::decode_chart;

    #[test]
    fn gradient_demo_title_and_legend_do_not_overlap_and_legend_remains_clickable() {
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let values = builder.create_vector(&[232.0, 282.0, 132.0, 402.0, 302.0]);
        let row = ChartRow::create(
            &mut builder,
            &ChartRowArgs {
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
                legend: true,
                ref_width: 751.0,
                ref_height: 518.0,
                ..Default::default()
            },
        );
        let snapshot = ChartSnapshot::create(
            &mut builder,
            &ChartSnapshotArgs {
                layout: ChartLayout::StackedArea,
                rows: Some(rows),
                series: Some(series),
                style: Some(style),
                ..Default::default()
            },
        );
        finish_chart_snapshot_buffer(&mut builder, snapshot);
        let mut chart = decode_chart(builder.finished_data()).expect("valid stacked area chart");
        for (size, ref_width, position) in [
            (vec2(751.0, 518.0), 751.0, LegendPosition::TopCenter),
            (vec2(375.0, 260.0), 751.0, LegendPosition::TopLeft),
            (vec2(900.0, 180.0), 751.0, LegendPosition::TopRight),
            (vec2(250.0, 518.0), 250.0, LegendPosition::TopCenter),
            (vec2(375.0, 260.0), 751.0, LegendPosition::Left),
        ] {
            chart.style.ref_width = ref_width;
            chart.style.legend_position = position;
            let ctx = Context::default();
            let rect = Rect::from_min_size(Pos2::ZERO, size);
            let mut hidden = 0;
            let mut output = ctx.run_ui(
                RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                },
                |_| super::super::draw(&ctx, &chart, rect, None, false, &mut hidden, 0.0),
            );
            output.textures_delta.clear();
            let text_rect = |label: &str| {
                output.shapes.iter().find_map(|shape| match &shape.shape {
                    Shape::Text(text) if text.galley.job.text == label => {
                        Some(Rect::from_min_size(text.pos, text.galley.size()))
                    }
                    _ => None,
                })
            };
            let title = text_rect("Gradient Stacked Area Chart").expect("chart title");
            let first = text_rect("Line 1").expect("first legend entry");
            assert!(rect.contains_rect(title), "title is clipped at {size:?}");
            for index in 1..=5 {
                let label = text_rect(&format!("Line {index}")).expect("legend entry");
                assert!(
                    !title.intersects(label),
                    "title overlaps legend at {size:?}"
                );
            }
            for marker in output.shapes.iter().filter_map(|shape| match &shape.shape {
                Shape::Circle(circle) if circle.fill == Color32::from_rgb(64, 160, 224) => {
                    Some(Rect::from_center_size(
                        circle.center,
                        vec2(circle.radius * 2.0, circle.radius * 2.0),
                    ))
                }
                _ => None,
            }) {
                assert!(
                    !title.intersects(marker),
                    "title overlaps marker at {size:?}"
                );
            }
            let mut clicked = ctx.run_ui(
                RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                },
                |_| {
                    super::super::draw(
                        &ctx,
                        &chart,
                        rect,
                        Some(first.center()),
                        true,
                        &mut hidden,
                        0.0,
                    )
                },
            );
            clicked.textures_delta.clear();
            assert_eq!(hidden & 1, 1, "legend should remain clickable at {size:?}");
        }
    }

    #[test]
    fn twelve_legend_positions_and_triangle_diamond_markers_render_distinctly() {
        let mut chart = crate::Chart {
            layout: crate::ChartLayout::Columns,
            rows: vec![crate::Row {
                label: "Q1".to_owned(),
                values: vec![Some(10.0), Some(20.0)],
                ..Default::default()
            }],
            series: vec![
                crate::Series {
                    label: "S1".to_owned(),
                    color: 0x38a2_f4ff,
                    ..Default::default()
                },
                crate::Series {
                    label: "S2".to_owned(),
                    color: 0x42d3_c1ff,
                    ..Default::default()
                },
            ],
            style: crate::Style {
                legend: true,
                ..Default::default()
            },
            ..Default::default()
        };
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        let entry_pos = |chart: &crate::Chart| {
            let ctx = Context::default();
            let mut hidden = 0;
            let mut out = ctx.run_ui(
                RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                },
                |_| super::super::draw(&ctx, chart, rect, None, false, &mut hidden, 0.0),
            );
            out.textures_delta.clear();
            let pos = out
                .shapes
                .iter()
                .find_map(|shape| match &shape.shape {
                    Shape::Text(text) if text.galley.job.text == "S1" => Some(text.pos),
                    _ => None,
                })
                .expect("S1 legend label");
            (pos, out.shapes)
        };

        chart.style.legend_position = LegendPosition::LeftTop;
        let (left_top, _) = entry_pos(&chart);
        chart.style.legend_position = LegendPosition::LeftBottom;
        let (left_bottom, _) = entry_pos(&chart);
        assert!(left_top.x < 100.0 && left_bottom.x < 100.0);
        assert!(left_top.y < left_bottom.y - 100.0);

        chart.style.legend_position = LegendPosition::RightTop;
        let (right_top, _) = entry_pos(&chart);
        chart.style.legend_position = LegendPosition::RightBottom;
        let (right_bottom, _) = entry_pos(&chart);
        assert!(right_top.x > 300.0 && right_bottom.x > 300.0);
        assert!(right_top.y < right_bottom.y - 100.0);

        chart.style.legend_position = LegendPosition::BottomLeft;
        let (bottom_left, _) = entry_pos(&chart);
        chart.style.legend_position = LegendPosition::BottomRight;
        let (bottom_right, _) = entry_pos(&chart);
        assert!(bottom_left.y > 200.0 && bottom_right.y > 200.0);
        assert!(bottom_left.x < bottom_right.x - 100.0);

        chart.style.legend_position = LegendPosition::TopRight;
        chart.style.legend_marker = crate::LegendMarker::Triangle;
        let (_, tri_shapes) = entry_pos(&chart);
        assert!(tri_shapes.iter().any(|s| match &s.shape {
            Shape::Path(path) => path.points.len() == 3 && path.closed,
            _ => false,
        }));

        chart.style.legend_marker = crate::LegendMarker::Diamond;
        let (_, dia_shapes) = entry_pos(&chart);
        assert!(dia_shapes.iter().any(|s| match &s.shape {
            Shape::Path(path) => path.points.len() == 4 && path.closed,
            _ => false,
        }));
    }

    #[test]
    fn paginated_legend_slices_entries_and_advances_on_click() {
        let series: Vec<_> = (1..=6)
            .map(|i| crate::Series {
                label: format!("Series Alpha {i}"),
                color: 0x38a2_f4ff,
                ..Default::default()
            })
            .collect();
        let chart = crate::Chart {
            layout: crate::ChartLayout::Columns,
            rows: vec![crate::Row {
                label: "Q1".to_owned(),
                values: vec![Some(10.0); 6],
                ..Default::default()
            }],
            series,
            style: crate::Style {
                legend: true,
                legend_paginated: true,
                legend_position: LegendPosition::TopRight,
                legend_marker: crate::LegendMarker::Rect,
                ref_width: 260.0,
                ref_height: 200.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(260.0, 200.0));
        let run_frame = |pointer: Option<Pos2>,
                         pressed: bool,
                         interaction: &mut super::super::ChartInteraction| {
            let ctx = Context::default();
            let mut out = ctx.run_ui(
                RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                },
                |_| {
                    let painter = ctx.layer_painter(egui::LayerId::background());
                    super::super::draw_interactive(
                        &painter,
                        &chart,
                        rect,
                        super::super::ChartPointer {
                            position: pointer,
                            pressed,
                            origin: pointer,
                            held: false,
                        },
                        interaction,
                        super::super::ChartTime {
                            elapsed: 0.0,
                            unix_seconds: 0.0,
                        },
                        None,
                    );
                },
            );
            out.textures_delta.clear();
            out.shapes
        };

        let mut interaction = super::super::ChartInteraction::default();
        let shapes = run_frame(None, false, &mut interaction);
        assert_eq!(interaction.legend_page(), 0);
        let texts: Vec<_> = shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) => Some(t.galley.job.text.clone()),
                _ => None,
            })
            .collect();
        assert!(texts.iter().any(|t| t.starts_with("1/") && t != "1/1"));
        assert!(texts.iter().any(|t| t == "Series Alpha 1"));
        assert!(!texts.iter().any(|t| t == "Series Alpha 6"));

        let mut triangles: Vec<Pos2> = shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Path(p) if p.closed && p.points.len() == 3 => {
                    let sum = p
                        .points
                        .iter()
                        .fold(Pos2::ZERO, |acc, pt| acc + pt.to_vec2());
                    Some(egui::pos2(sum.x / 3.0, sum.y / 3.0))
                }
                _ => None,
            })
            .collect();
        triangles.sort_by(|a, b| a.x.total_cmp(&b.x));
        let prev_center = triangles[0];
        let next_center = *triangles.last().expect("next arrow triangle");

        let _ = run_frame(Some(next_center), true, &mut interaction);
        assert_eq!(interaction.legend_page(), 1);

        let page2_shapes = run_frame(None, false, &mut interaction);
        let page2_texts: Vec<_> = page2_shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) => Some(t.galley.job.text.clone()),
                _ => None,
            })
            .collect();
        assert!(page2_texts.iter().any(|t| t.starts_with("2/")));
        assert!(!page2_texts.iter().any(|t| t == "Series Alpha 1"));

        let _ = run_frame(Some(prev_center), true, &mut interaction);
        assert_eq!(interaction.legend_page(), 0);
    }

    #[test]
    fn text_outer_glow_emits_halo_shapes_for_legend_axes_and_labels() {
        let make_chart = |glow: bool| crate::Chart {
            layout: crate::ChartLayout::Columns,
            rows: vec![crate::Row {
                label: "Q1".to_owned(),
                values: vec![Some(42.0)],
                ..Default::default()
            }],
            series: vec![crate::Series {
                label: "Series 1".to_owned(),
                color: 0x38a2_f4ff,
                ..Default::default()
            }],
            style: crate::Style {
                legend: true,
                labels: true,
                show_x: true,
                show_y: true,
                show_x_label: true,
                show_y_label: true,
                legend_shadow_color: if glow { 0x00ff_ffff } else { 0 },
                legend_shadow_blur: if glow { 8.0 } else { 0.0 },
                label_shadow_color: if glow { 0xffff_00ff } else { 0 },
                label_shadow_blur: if glow { 6.0 } else { 0.0 },
                x_label_shadow_color: if glow { 0xff00_ffff } else { 0 },
                x_label_shadow_blur: if glow { 6.0 } else { 0.0 },
                y_label_shadow_color: if glow { 0x00ff_00ff } else { 0 },
                y_label_shadow_blur: if glow { 6.0 } else { 0.0 },
                ..Default::default()
            },
            ..Default::default()
        };
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        let count_text_shapes = |chart: &crate::Chart| {
            let ctx = Context::default();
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
                .iter()
                .filter(|s| matches!(&s.shape, Shape::Text(_)))
                .count()
        };

        let plain_count = count_text_shapes(&make_chart(false));
        let glow_count = count_text_shapes(&make_chart(true));
        assert!(plain_count >= 4);
        assert!(
            glow_count >= plain_count * 10,
            "expected outer glow halos across legend/axes/data labels (plain={plain_count}, glow={glow_count})"
        );
    }

    #[test]
    fn secondary_styles_truncate_legend_rotate_labels_glow_right_axis_and_page_textures() {
        let ctx = Context::default();
        let left_tex = ctx.load_texture(
            "pager-left",
            egui::ColorImage::filled([16, 16], Color32::WHITE),
            egui::TextureOptions::LINEAR,
        );
        let right_tex = ctx.load_texture(
            "pager-right",
            egui::ColorImage::filled([16, 16], Color32::WHITE),
            egui::TextureOptions::LINEAR,
        );
        let left_id = left_tex.id();
        let right_id = right_tex.id();
        let textures = rustc_hash::FxHashMap::from_iter([
            ("pager-left".to_owned(), (left_id, [16.0, 16.0])),
            ("pager-right".to_owned(), (right_id, [16.0, 16.0])),
        ]);
        let series: Vec<_> = (1..=5)
            .map(|i| crate::Series {
                label: format!("VeryLongAlpha{i}"),
                color: 0x38a2_f4ff,
                ..Default::default()
            })
            .collect();
        let mut chart = crate::Chart {
            layout: crate::ChartLayout::DualColumns,
            rows: vec![
                crate::Row {
                    label: "CatA".to_owned(),
                    values: vec![Some(10.0), Some(20.0), Some(30.0), Some(40.0), Some(50.0)],
                    ..Default::default()
                },
                crate::Row {
                    label: "CatB".to_owned(),
                    values: vec![Some(15.0), Some(25.0), Some(35.0), Some(45.0), Some(55.0)],
                    ..Default::default()
                },
            ],
            series,
            style: crate::Style {
                legend: true,
                legend_paginated: true,
                legend_max_chars: 4,
                legend_page_left_image_key: "pager-left".to_owned(),
                legend_page_right_image_key: "pager-right".to_owned(),
                labels: true,
                label_tilt: 30.0,
                show_line_labels: true,
                line_label_tilt: -20.0,
                show_x: true,
                show_y: true,
                show_right_label: true,
                right_axis_start: Some(1),
                right_label_shadow_color: 0xff00_ffff,
                right_label_shadow_blur: 6.0,
                right_label_shadow_offset_x: 2.0,
                right_label_shadow_offset_y: 1.0,
                ref_width: 260.0,
                ref_height: 200.0,
                ..Default::default()
            },
            ..Default::default()
        };

        let rect = Rect::from_min_size(Pos2::ZERO, vec2(260.0, 200.0));
        let render = |chart: &crate::Chart| {
            let mut interaction = super::super::ChartInteraction::default();
            let mut out = ctx.run_ui(
                RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                },
                |_| {
                    let painter = ctx.layer_painter(egui::LayerId::background());
                    super::super::draw_interactive(
                        &painter,
                        chart,
                        rect,
                        super::super::ChartPointer::default(),
                        &mut interaction,
                        super::super::ChartTime {
                            elapsed: 0.0,
                            unix_seconds: 0.0,
                        },
                        Some(&textures),
                    );
                },
            );
            out.textures_delta.clear();
            out.shapes
        };

        let shapes = render(&chart);
        let texts: Vec<_> = shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) => Some((t.galley.job.text.clone(), t.angle)),
                _ => None,
            })
            .collect();
        assert!(
            texts.iter().any(|(text, _)| text == "Very…")
                && texts.iter().all(|(text, _)| !text.contains("VeryLong")),
            "expected truncated legend text with legend_max_chars=4, got {texts:?}"
        );
        assert!(
            texts.iter().any(|(_, angle)| *angle > 0.1),
            "expected positive bar label_tilt rotation"
        );
        assert!(
            texts.iter().any(|(_, angle)| *angle < -0.1),
            "expected negative line_label_tilt rotation"
        );
        let has_texture = |tid| {
            shapes.iter().any(|s| match &s.shape {
                Shape::Rect(r) => r.brush.as_ref().is_some_and(|b| b.fill_texture_id == tid),
                Shape::Mesh(m) => m.texture_id == tid,
                _ => false,
            })
        };
        assert!(
            has_texture(left_id),
            "expected left custom pager image texture"
        );
        assert!(
            has_texture(right_id),
            "expected right custom pager image texture"
        );

        chart.style.right_label_shadow_blur = 0.0;
        chart.style.right_label_shadow_color = 0;
        let unlit_shapes = render(&chart);
        let text_count = |list: &[egui::epaint::ClippedShape]| {
            list.iter()
                .filter(|s| matches!(&s.shape, Shape::Text(_)))
                .count()
        };
        assert!(
            text_count(&shapes) > text_count(&unlit_shapes),
            "expected right-axis shadow halos to emit additional text shapes"
        );
    }

    #[test]
    fn tooltip_shadow_blur_offset_and_background_blur_paint_backdrop_layers() {
        let ctx = Context::default();
        let bounds = Rect::from_min_size(egui::pos2(40.0, 50.0), vec2(120.0, 40.0));
        let paint_case = |style: &crate::Style| {
            let mut out = ctx.run_ui(
                RawInput {
                    screen_rect: Some(bounds.expand(80.0)),
                    ..Default::default()
                },
                |_| {
                    let painter = ctx.layer_painter(egui::LayerId::background());
                    super::super::style::paint_tooltip_backdrop_and_shadow(
                        &painter, bounds, 6.0, style, false, 1.0,
                    );
                },
            );
            out.textures_delta.clear();
            out.shapes
                .into_iter()
                .filter_map(|s| match s.shape {
                    Shape::Rect(r) => Some(r.rect),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };

        let pointer_rects = paint_case(&crate::Style {
            tooltip_pointer_shadow_blur: 12.0,
            tooltip_pointer_shadow_color: 0xff33_66ff,
            tooltip_pointer_shadow_offset_x: 9.0,
            tooltip_pointer_shadow_offset_y: -5.0,
            tooltip_background_blur: 24.0,
            ..Default::default()
        });
        assert_eq!(pointer_rects.len(), 3);
        let shadow_delta = pointer_rects[0].center() - bounds.center();
        assert!(
            (shadow_delta.x - 9.0).abs() < 0.5 && (shadow_delta.y + 5.0).abs() < 0.5,
            "expected pointer shadow offset (9, -5), got {shadow_delta:?}"
        );
        assert_eq!(pointer_rects[2], bounds);

        let fallback_rects = paint_case(&crate::Style {
            tooltip_pointer_shadow_blur: 0.0,
            tooltip_shadow_color: 0x11aa_ffff,
            tooltip_background_blur: 16.0,
            ..Default::default()
        });
        assert_eq!(fallback_rects.len(), 3);
        assert_eq!(fallback_rects[2], bounds);
    }

    #[test]
    fn legend_interactive_false_blocks_click_toggle_and_pie_legend_value_renders() {
        let ctx = Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(420.0, 260.0));
        let chart_base = |interactive: bool| crate::Chart {
            layout: ChartLayout::Pie,
            rows: vec![
                crate::Row {
                    label: "华东".into(),
                    values: vec![Some(60.0)],
                    ..Default::default()
                },
                crate::Row {
                    label: "华南".into(),
                    values: vec![Some(40.0)],
                    ..Default::default()
                },
            ],
            series: vec![crate::Series::default()],
            palette: vec![0x1087_e4ff, 0xb4cb_ebff],
            style: crate::Style {
                legend: true,
                ref_width: 420.0,
                ref_height: 260.0,
                extended: Some(Box::new(crate::model::ExtendedStyle {
                    legend_interactive: interactive,
                    pie_legend_value_visible: true,
                    pie_legend_value_percent: true,
                    pie_legend_value_unit: "万".into(),
                    pie_legend_value_size: 13.0,
                    pie_legend_unit_size: 12.0,
                    ..Default::default()
                })),
                ..Default::default()
            },
            ticks: Vec::new(),
        };

        let disabled_chart = chart_base(false);
        let mut hidden_disabled = 0;
        let mut out = ctx.run_ui(
            RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            },
            |_| {
                super::super::draw(
                    &ctx,
                    &disabled_chart,
                    rect,
                    None,
                    false,
                    &mut hidden_disabled,
                    0.0,
                )
            },
        );
        out.textures_delta.clear();
        let legend_hit = out
            .shapes
            .iter()
            .find_map(|s| match &s.shape {
                Shape::Text(t) if t.galley.job.text.starts_with("华东") => {
                    Some(Rect::from_min_size(t.pos, t.galley.size()).center())
                }
                _ => None,
            })
            .expect("pie legend entry 华东");
        assert!(
            out.shapes.iter().any(|s| match &s.shape {
                Shape::Text(t) => {
                    t.galley.job.text.starts_with("华东")
                        && t.galley.job.text.contains('%')
                        && t.galley.job.text.contains("万")
                }
                _ => false,
            }),
            "expected pie legend percent and unit text"
        );

        let mut click_off = ctx.run_ui(
            RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            },
            |_| {
                super::super::draw(
                    &ctx,
                    &disabled_chart,
                    rect,
                    Some(legend_hit),
                    true,
                    &mut hidden_disabled,
                    0.0,
                )
            },
        );
        click_off.textures_delta.clear();
        assert_eq!(
            hidden_disabled, 0,
            "legend_interactive=false should ignore clicks"
        );

        let enabled_chart = chart_base(true);
        let mut hidden_enabled = 0;
        let mut click_on = ctx.run_ui(
            RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            },
            |_| {
                super::super::draw(
                    &ctx,
                    &enabled_chart,
                    rect,
                    Some(legend_hit),
                    true,
                    &mut hidden_enabled,
                    0.0,
                )
            },
        );
        click_on.textures_delta.clear();
        assert_eq!(
            hidden_enabled & 1,
            1,
            "legend_interactive=true should toggle legend visibility"
        );
    }

    #[test]
    fn ranking_badge_y_scale_pad_zeros_rotate_and_right_line_labels() {
        let ctx = Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(460.0, 280.0));
        let col_chart = crate::Chart {
            layout: ChartLayout::Columns,
            rows: vec![
                crate::Row {
                    label: "甲".into(),
                    values: vec![Some(1000.0)],
                    ..Default::default()
                },
                crate::Row {
                    label: "乙".into(),
                    values: vec![Some(2000.0)],
                    ..Default::default()
                },
            ],
            series: vec![crate::Series {
                label: "系列一".into(),
                color: 0x1087_e4ff,
                ..Default::default()
            }],
            style: crate::Style {
                show_y: true,
                show_y_label: true,
                y_decimals: Some(2),
                ref_width: 460.0,
                ref_height: 280.0,
                extended: Some(Box::new(crate::model::ExtendedStyle {
                    show_ranking: true,
                    ranking_template: "TOP{}".into(),
                    ranking_bg_arrow: true,
                    ranking_bg_color: 0x1087_e4ff,
                    y_value_scale: 0.01,
                    y_pad_zeros: true,
                    y_label_rotate: 30.0,
                    ..Default::default()
                })),
                ..Default::default()
            },
            ..Default::default()
        };
        let mut inter = super::super::ChartInteraction::default();
        let mut col_out = ctx.run_ui(
            RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            },
            |_| {
                let painter = ctx.layer_painter(egui::LayerId::background());
                super::super::draw_interactive(
                    &painter,
                    &col_chart,
                    rect,
                    super::super::ChartPointer::default(),
                    &mut inter,
                    super::super::ChartTime {
                        elapsed: 0.0,
                        unix_seconds: 0.0,
                    },
                    None,
                );
            },
        );
        col_out.textures_delta.clear();
        assert!(
            col_out.shapes.iter().any(|s| match &s.shape {
                Shape::Text(t) => t.galley.job.text == "TOP1",
                _ => false,
            }),
            "expected TOP1 ranking badge"
        );
        assert!(
            col_out.shapes.iter().any(|s| match &s.shape {
                Shape::Text(t) => t.galley.job.text.ends_with(".00") && t.angle.abs() > 0.1,
                _ => false,
            }),
            "expected rotated zero-padded Y tick label scaled by 0.01"
        );
        assert!(
            col_out
                .shapes
                .iter()
                .any(|s| matches!(s.shape, Shape::Path(_))),
            "expected arrow polygon path beneath ranking badge"
        );

        let dual_chart = crate::Chart {
            layout: ChartLayout::DualColumns,
            rows: vec![
                crate::Row {
                    label: "Q1".into(),
                    values: vec![Some(50.0), Some(0.45)],
                    ..Default::default()
                },
                crate::Row {
                    label: "Q2".into(),
                    values: vec![Some(80.0), Some(0.8)],
                    ..Default::default()
                },
            ],
            series: vec![
                crate::Series {
                    label: "柱".into(),
                    color: 0x1087_e4ff,
                    ..Default::default()
                },
                crate::Series {
                    label: "线".into(),
                    color: 0x33dd_88ff,
                    ..Default::default()
                },
            ],
            style: crate::Style {
                show_line_labels: false,
                right_axis_start: Some(1),
                ref_width: 460.0,
                ref_height: 280.0,
                extended: Some(Box::new(crate::model::ExtendedStyle {
                    has_line_label_right: true,
                    line_label_right_percent: true,
                    line_label_right_unit: "pt".into(),
                    line_label_right_follow_color: true,
                    line_label_right_tilt: 15.0,
                    ..Default::default()
                })),
                ..Default::default()
            },
            ..Default::default()
        };
        let mut dual_inter = super::super::ChartInteraction::default();
        let mut dual_out = ctx.run_ui(
            RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            },
            |_| {
                let painter = ctx.layer_painter(egui::LayerId::background());
                super::super::draw_interactive(
                    &painter,
                    &dual_chart,
                    rect,
                    super::super::ChartPointer::default(),
                    &mut dual_inter,
                    super::super::ChartTime {
                        elapsed: 0.0,
                        unix_seconds: 0.0,
                    },
                    None,
                );
            },
        );
        dual_out.textures_delta.clear();
        assert!(
            dual_out.shapes.iter().any(|s| match &s.shape {
                Shape::Text(t) => t.galley.job.text.contains("%pt") && t.angle.abs() > 0.1,
                _ => false,
            }),
            "expected tilted right-axis line labels formatted with %pt"
        );
    }

    #[test]
    fn extended_bar_border_follow_top_series_images_dynamic_tint_and_interval_caps() {
        use crate::chart_generated::TopShapeType;

        let ctx = Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(420.0, 260.0));
        let tex_a = ctx.load_texture(
            "cap-a",
            egui::ColorImage::filled([8, 8], Color32::WHITE),
            egui::TextureOptions::LINEAR,
        );
        let tex_b = ctx.load_texture(
            "cap-b",
            egui::ColorImage::filled([8, 8], Color32::WHITE),
            egui::TextureOptions::LINEAR,
        );
        let tex_dyn = ctx.load_texture(
            "dyn-top",
            egui::ColorImage::filled([8, 8], Color32::WHITE),
            egui::TextureOptions::LINEAR,
        );
        let (id_a, id_b, id_dyn) = (tex_a.id(), tex_b.id(), tex_dyn.id());
        let textures = rustc_hash::FxHashMap::from_iter([
            ("cap-a".to_owned(), (id_a, [8.0, 8.0])),
            ("cap-b".to_owned(), (id_b, [8.0, 8.0])),
            ("dyn-top".to_owned(), (id_dyn, [8.0, 8.0])),
        ]);

        let bar_chart = crate::Chart {
            layout: ChartLayout::Columns,
            rows: vec![crate::Row {
                label: "Q1".to_owned(),
                values: vec![Some(50.0), Some(70.0)],
                ..Default::default()
            }],
            series: vec![
                crate::Series {
                    label: "S1".to_owned(),
                    color: 0x1087_e4ff,
                    ..Default::default()
                },
                crate::Series {
                    label: "S2".to_owned(),
                    color: 0x33dd_88ff,
                    ..Default::default()
                },
            ],
            style: crate::Style {
                animate: false,
                bar_border_width: 2.0,
                bar_border_color: 0xff00_00ff,
                bar_top_shape: true,
                bar_top_shape_type: TopShapeType::Image,
                bar_top_shape_image_width: 14.0,
                bar_top_shape_image_height: 10.0,
                dynamic_bar_top_image_enabled: true,
                dynamic_bar_top_image_key: "dyn-top".to_owned(),
                dynamic_bar_top_image_width: 12.0,
                dynamic_bar_top_image_height: 12.0,
                ref_width: 420.0,
                ref_height: 260.0,
                extended: Some(Box::new(crate::model::ExtendedStyle {
                    bar_border_follow_color: true,
                    bar_top_image_single: true,
                    bar_top_series_image_keys: vec!["cap-a".to_owned(), "cap-b".to_owned()],
                    dynamic_bar_top_image_follow: true,
                    ..Default::default()
                })),
                ..Default::default()
            },
            ..Default::default()
        };
        let mut inter = super::super::ChartInteraction::default();
        let mut out = ctx.run_ui(
            RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            },
            |_| {
                let painter = ctx.layer_painter(egui::LayerId::background());
                super::super::draw_interactive(
                    &painter,
                    &bar_chart,
                    rect,
                    super::super::ChartPointer::default(),
                    &mut inter,
                    super::super::ChartTime {
                        elapsed: 1.0,
                        unix_seconds: 1.0,
                    },
                    Some(&textures),
                );
            },
        );
        out.textures_delta.clear();

        let s1_color = Color32::from_rgb(0x10, 0x87, 0xe4);
        assert!(
            out.shapes.iter().any(|s| match &s.shape {
                Shape::Rect(r) => r.stroke.width > 0.0 && r.stroke.color == s1_color,
                _ => false,
            }),
            "bar_border_follow_color must override bar_border_color with series fill"
        );
        let uses_tex = |tid| {
            out.shapes.iter().any(|s| match &s.shape {
                Shape::Mesh(m) => m.texture_id == tid,
                _ => false,
            })
        };
        assert!(
            uses_tex(id_a) && uses_tex(id_b),
            "per-series bar top images must render"
        );
        assert!(
            out.shapes.iter().any(|s| match &s.shape {
                Shape::Mesh(m) =>
                    m.texture_id == id_dyn && m.vertices.iter().all(|v| v.color == s1_color),
                _ => false,
            }),
            "dynamic_bar_top_image_follow must tint dynamic top image with series fill"
        );

        let range_chart = crate::Chart {
            layout: ChartLayout::RangeColumns,
            rows: vec![crate::Row {
                label: "Band".to_owned(),
                values: vec![Some(20.0), Some(80.0)],
                ..Default::default()
            }],
            series: vec![crate::Series {
                label: "R".to_owned(),
                color: 0x38a2_f4ff,
                ..Default::default()
            }],
            style: crate::Style {
                animate: false,
                interval_show_caps: true,
                ref_width: 420.0,
                ref_height: 260.0,
                extended: Some(Box::new(crate::model::ExtendedStyle {
                    interval_top_color: 0xff33_44ff,
                    interval_bottom_color: 0x22dd_88ff,
                    interval_cap_width: 14.0,
                    interval_cap_height: 6.0,
                    interval_cap_radius: 2.0,
                    ..Default::default()
                })),
                ..Default::default()
            },
            ..Default::default()
        };
        let mut range_inter = super::super::ChartInteraction::default();
        let mut range_out = ctx.run_ui(
            RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            },
            |_| {
                let painter = ctx.layer_painter(egui::LayerId::background());
                super::super::draw_interactive(
                    &painter,
                    &range_chart,
                    rect,
                    super::super::ChartPointer::default(),
                    &mut range_inter,
                    super::super::ChartTime {
                        elapsed: 1.0,
                        unix_seconds: 1.0,
                    },
                    None,
                );
            },
        );
        range_out.textures_delta.clear();
        assert!(
            range_out.shapes.iter().any(|s| match &s.shape {
                Shape::Rect(r) => r.fill == Color32::from_rgb(0xff, 0x33, 0x44),
                _ => false,
            }) && range_out.shapes.iter().any(|s| match &s.shape {
                Shape::Rect(r) => r.fill == Color32::from_rgb(0x22, 0xdd, 0x88),
                _ => false,
            }),
            "interval_top_color and interval_bottom_color must paint distinct cap colors"
        );
    }

    #[test]
    fn tooltip_center_position_and_dual_axis_units() {
        let ctx = Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(420.0, 260.0));
        let mut fbb = flatbuffers::FlatBufferBuilder::new();
        let cat_opts = crate::chart_generated::CategoryOptions::create(
            &mut fbb,
            &crate::chart_generated::CategoryOptionsArgs::default(),
        );
        fbb.finish(cat_opts, None);
        let cat = crate::model::CategoryStyle::from_wire(
            flatbuffers::root::<crate::chart_generated::CategoryOptions>(fbb.finished_data())
                .expect("valid category options"),
        );
        let chart = crate::Chart {
            layout: ChartLayout::DualColumns,
            rows: vec![
                crate::Row {
                    label: "Q1".to_owned(),
                    values: vec![Some(50.0), Some(0.5)],
                    ..Default::default()
                },
                crate::Row {
                    label: "Q2".to_owned(),
                    values: vec![Some(80.0), Some(0.8)],
                    ..Default::default()
                },
            ],
            series: vec![
                crate::Series {
                    label: "柱".to_owned(),
                    color: 0x1087_e4ff,
                    ..Default::default()
                },
                crate::Series {
                    label: "线".to_owned(),
                    color: 0x33dd_88ff,
                    ..Default::default()
                },
            ],
            style: crate::Style {
                animate: false,
                tooltip: true,
                right_axis_start: Some(1),
                category_options: Some(cat),
                ref_width: 420.0,
                ref_height: 260.0,
                extended: Some(Box::new(crate::model::ExtendedStyle {
                    tooltip_position_center: true,
                    tooltip_show_unit: true,
                    tooltip_unit: "°C".to_owned(),
                    tooltip_right_unit: "%".to_owned(),
                    tooltip_unit_color: 0xffcc_22ff,
                    tooltip_unit_size: 16.0,
                    ..Default::default()
                })),
                ..Default::default()
            },
            ..Default::default()
        };
        let mut inter = super::super::ChartInteraction::default();
        let mut base = ctx.run_ui(
            RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            },
            |_| {
                let painter = ctx.layer_painter(egui::LayerId::background());
                super::super::draw_interactive(
                    &painter,
                    &chart,
                    rect,
                    super::super::ChartPointer::default(),
                    &mut inter,
                    super::super::ChartTime {
                        elapsed: 1.0,
                        unix_seconds: 1.0,
                    },
                    None,
                );
            },
        );
        base.textures_delta.clear();
        let bar_center = base
            .shapes
            .iter()
            .find_map(|s| match &s.shape {
                Shape::Rect(r) if r.fill == Color32::from_rgb(0x10, 0x87, 0xe4) => {
                    Some(r.rect.center())
                }
                _ => None,
            })
            .expect("primary series column rect");

        let mut hovered = ctx.run_ui(
            RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            },
            |_| {
                let painter = ctx.layer_painter(egui::LayerId::background());
                super::super::draw_interactive(
                    &painter,
                    &chart,
                    rect,
                    super::super::ChartPointer {
                        position: Some(bar_center),
                        ..Default::default()
                    },
                    &mut inter,
                    super::super::ChartTime {
                        elapsed: 1.0,
                        unix_seconds: 1.0,
                    },
                    None,
                );
            },
        );
        hovered.textures_delta.clear();
        let texts: Vec<_> = hovered
            .shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) => Some(t.galley.job.text.clone()),
                _ => None,
            })
            .collect();
        assert!(
            texts.iter().any(|t| t.contains("°C")) && texts.iter().any(|t| t.contains('%')),
            "expected primary and right-axis tooltip units, got {texts:?}"
        );
        assert!(
            hovered.shapes.iter().any(|s| match &s.shape {
                Shape::Rect(r) if r.rect.width() > 40.0 && r.rect.height() > 25.0 => {
                    (r.rect.center().x - bar_center.x).abs() < 40.0
                }
                _ => false,
            }),
            "tooltip_position_center must align tooltip near anchor"
        );
    }

    #[test]
    fn progress_value_percent_water_number_backdrop_light_pie_inside_and_sunburst_template() {
        let ctx = Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 260.0));
        let render = |chart: &crate::Chart, ptr: Option<Pos2>| {
            let mut inter = super::super::ChartInteraction::default();
            let mut out = ctx.run_ui(
                RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                },
                |_| {
                    let painter = ctx.layer_painter(egui::LayerId::background());
                    super::super::draw_interactive(
                        &painter,
                        chart,
                        rect,
                        super::super::ChartPointer {
                            position: ptr,
                            ..Default::default()
                        },
                        &mut inter,
                        super::super::ChartTime {
                            elapsed: 1.0,
                            unix_seconds: 1.0,
                        },
                        None,
                    );
                },
            );
            out.textures_delta.clear();
            out.shapes
        };

        let prog_override = crate::Chart {
            layout: ChartLayout::Progress,
            rows: vec![crate::Row {
                label: "P".to_owned(),
                values: vec![Some(10.0)],
                ..Default::default()
            }],
            style: crate::Style {
                labels: true,
                ref_width: 400.0,
                ref_height: 260.0,
                extended: Some(Box::new(crate::model::ExtendedStyle {
                    progress_value: Some(80.0),
                    ..Default::default()
                })),
                ..Default::default()
            },
            ..Default::default()
        };
        assert!(render(&prog_override, None).iter().any(|s| match &s.shape {
            Shape::Text(t) => t.galley.job.text == "80%",
            _ => false,
        }));

        let prog_pct = crate::Chart {
            layout: ChartLayout::Progress,
            rows: vec![crate::Row {
                label: "P".to_owned(),
                values: vec![Some(0.65)],
                ..Default::default()
            }],
            style: crate::Style {
                labels: true,
                maximum: Some(200.0),
                ref_width: 400.0,
                ref_height: 260.0,
                extended: Some(Box::new(crate::model::ExtendedStyle {
                    progress_data_percent: true,
                    ..Default::default()
                })),
                ..Default::default()
            },
            ..Default::default()
        };
        assert!(render(&prog_pct, None).iter().any(|s| match &s.shape {
            Shape::Text(t) => t.galley.job.text == "65%",
            _ => false,
        }));

        let water_num = crate::Chart {
            layout: ChartLayout::Waterball,
            rows: vec![crate::Row {
                label: "W".to_owned(),
                values: vec![Some(0.8)],
                ..Default::default()
            }],
            style: crate::Style {
                animate: false,
                labels: true,
                precision: 1,
                ref_width: 400.0,
                ref_height: 260.0,
                extended: Some(Box::new(crate::model::ExtendedStyle {
                    water_data_number: true,
                    ..Default::default()
                })),
                ..Default::default()
            },
            ..Default::default()
        };
        assert!(render(&water_num, None).iter().any(|s| match &s.shape {
            Shape::Text(t) => t.galley.job.text == "0.8%",
            _ => false,
        }));

        let pie3d_with_backdrop = |light_backdrop: bool| crate::Chart {
            layout: ChartLayout::Pie3d,
            rows: vec![crate::Row {
                label: "S".to_owned(),
                values: vec![Some(100.0)],
                ..Default::default()
            }],
            palette: vec![0x1087_e480],
            style: crate::Style {
                animate: false,
                theme: crate::chart_generated::ChartTheme::Dark,
                ref_width: 400.0,
                ref_height: 260.0,
                extended: Some(Box::new(crate::model::ExtendedStyle {
                    backdrop_is_light: Some(light_backdrop),
                    ..Default::default()
                })),
                ..Default::default()
            },
            ..Default::default()
        };
        let min_alpha = |shapes: Vec<egui::epaint::ClippedShape>| {
            shapes
                .iter()
                .filter_map(|s| match &s.shape {
                    Shape::Mesh(m) => Some(&m.vertices),
                    _ => None,
                })
                .flatten()
                .map(|v| v.color.a())
                .min()
                .unwrap_or(255)
        };
        assert!(
            min_alpha(render(&pie3d_with_backdrop(true), None))
                < min_alpha(render(&pie3d_with_backdrop(false), None)),
            "backdrop_is_light=Some(true) must apply softer light-calibrated slab alpha even on dark-theme pie3d"
        );

        let donut_with_mode = |mode: &str| crate::Chart {
            layout: ChartLayout::Donut,
            rows: vec![
                crate::Row {
                    label: "MinSlice".to_owned(),
                    values: vec![Some(15.0)],
                    ..Default::default()
                },
                crate::Row {
                    label: "MaxSlice".to_owned(),
                    values: vec![Some(85.0)],
                    ..Default::default()
                },
            ],
            style: crate::Style {
                animate: false,
                labels: true,
                label_position: crate::LabelPosition::Outside,
                inner_radius: 0.4,
                pie_show_center_sum: false,
                pie_center_sum_label: mode.to_owned(),
                pie_label_inside_name: true,
                pie_label_inside_value: true,
                ref_width: 400.0,
                ref_height: 260.0,
                ..Default::default()
            },
            ..Default::default()
        };
        assert!(
            render(&donut_with_mode("__inside_max__"), None)
                .iter()
                .any(|s| match &s.shape {
                    Shape::Text(t) => t.galley.job.text.contains("MaxSlice"),
                    _ => false,
                })
        );
        assert!(
            render(&donut_with_mode("__inside_min__"), None)
                .iter()
                .any(|s| match &s.shape {
                    Shape::Text(t) => t.galley.job.text.contains("MinSlice"),
                    _ => false,
                })
        );

        let sunburst_chart = crate::Chart {
            layout: ChartLayout::Sunburst,
            rows: vec![crate::Row {
                label: "Root".to_owned(),
                values: vec![Some(88.0)],
                period: "CustomRoot=>88".to_owned(),
                ..Default::default()
            }],
            style: crate::Style {
                animate: false,
                tooltip: true,
                pie_size: 80.0,
                ref_width: 400.0,
                ref_height: 260.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let sunburst_shapes = render(&sunburst_chart, Some(egui::pos2(275.0, 130.0)));
        assert!(
            sunburst_shapes.iter().any(|s| match &s.shape {
                Shape::Text(t) => t.galley.job.text == "CustomRoot=>88",
                _ => false,
            }),
            "sunburstTooltipTemplate encoded into row.period must paint on hover"
        );
    }

    #[test]
    fn path_scroll_carousel_all_and_data_zoom_work_out_of_window() {
        use crate::chart_generated::{CategoryOptionsArgs, CategoryPlaybackMode};

        let ctx = Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(440.0, 260.0));
        let build_path = |playback: CategoryPlaybackMode, show_zoom: bool| {
            let mut fbb = flatbuffers::FlatBufferBuilder::new();
            let opts = crate::chart_generated::CategoryOptions::create(
                &mut fbb,
                &CategoryOptionsArgs {
                    playback,
                    delay: 0.0,
                    scroll_hold: 0.5,
                    scroll_duration: 0.5,
                    row_hold: 1.0,
                    loop_: true,
                    ..Default::default()
                },
            );
            fbb.finish(opts, None);
            let cat = crate::model::CategoryStyle::from_wire(
                flatbuffers::root::<crate::chart_generated::CategoryOptions>(fbb.finished_data())
                    .expect("valid category options"),
            );
            let rows = (1..=8)
                .map(|i| crate::Row {
                    label: format!("P{i}"),
                    x: Some((i * 10) as f64),
                    values: vec![Some((i * 12) as f64)],
                    ..Default::default()
                })
                .collect();
            crate::Chart {
                layout: ChartLayout::Path,
                rows,
                series: vec![crate::Series {
                    label: "S".to_owned(),
                    color: 0x38a2_f4ff,
                    ..Default::default()
                }],
                style: crate::Style {
                    animate: true,
                    visible_categories: Some(4),
                    points: true,
                    tooltip: true,
                    labels: true,
                    path_label_name: true,
                    show_data_zoom: show_zoom,
                    category_options: Some(cat),
                    ref_width: 440.0,
                    ref_height: 260.0,
                    ..Default::default()
                },
                ..Default::default()
            }
        };
        let run_at = |chart: &crate::Chart, elapsed: f64| {
            let mut inter = super::super::ChartInteraction::default();
            let mut out = ctx.run_ui(
                RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                },
                |_| {
                    let painter = ctx.layer_painter(egui::LayerId::background());
                    super::super::draw_interactive(
                        &painter,
                        chart,
                        rect,
                        super::super::ChartPointer::default(),
                        &mut inter,
                        super::super::ChartTime {
                            elapsed,
                            unix_seconds: elapsed,
                        },
                        None,
                    );
                },
            );
            out.textures_delta.clear();
            out.shapes
                .iter()
                .filter_map(|s| match &s.shape {
                    Shape::Text(t) => Some(t.galley.job.text.clone()),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };

        let scroll_path = build_path(CategoryPlaybackMode::Scroll, false);
        let t0 = run_at(&scroll_path, 0.1);
        let t_later = run_at(&scroll_path, 4.1);
        assert!(t0.contains(&"P1".to_owned()) && !t0.contains(&"P8".to_owned()));
        assert!(t_later.contains(&"P8".to_owned()) && !t_later.contains(&"P1".to_owned()));
        assert!(!t_later.iter().any(|t| t.starts_with("分类：")));

        let carousel_all = build_path(CategoryPlaybackMode::CarouselAll, false);
        let carousel_cur = build_path(CategoryPlaybackMode::CarouselCurrent, false);
        let all_later = run_at(&carousel_all, 4.5);
        let cur_later = run_at(&carousel_cur, 4.5);
        assert!(all_later.iter().any(|t| t == "分类：P5" || t == "分类：P6"));
        assert!(cur_later.iter().any(|t| t == "分类：P1" || t == "分类：P2"));

        let zoom_path = build_path(CategoryPlaybackMode::CarouselCurrent, true);
        let mut inter = super::super::ChartInteraction::default();
        let mut out = ctx.run_ui(
            RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            },
            |_| {
                let painter = ctx.layer_painter(egui::LayerId::background());
                super::super::draw_interactive(
                    &painter,
                    &zoom_path,
                    rect,
                    super::super::ChartPointer::default(),
                    &mut inter,
                    super::super::ChartTime {
                        elapsed: 0.1,
                        unix_seconds: 0.1,
                    },
                    None,
                );
            },
        );
        out.textures_delta.clear();
        assert!(
            out.shapes.iter().any(
                |s| matches!(&s.shape, Shape::Rect(r) if r.rect.bottom() >= rect.bottom() - 35.0)
            ),
            "show_data_zoom must render a zoom track at the bottom of L::Path"
        );
    }

    #[test]
    fn multi_frame_monotonicity_and_hover_pause_for_stacked_area_waterfall_and_pie3d() {
        let ctx = Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(420.0, 260.0));

        // 1. StackedArea series restore reveals monotonically rightward
        let mut area_fbb = flatbuffers::FlatBufferBuilder::new();
        let area_opts = crate::chart_generated::CategoryOptions::create(
            &mut area_fbb,
            &crate::chart_generated::CategoryOptionsArgs::default(),
        );
        area_fbb.finish(area_opts, None);
        let area_cat = crate::model::CategoryStyle::from_wire(
            flatbuffers::root::<crate::chart_generated::CategoryOptions>(area_fbb.finished_data())
                .expect("valid category options"),
        );
        let area_chart = crate::Chart {
            layout: ChartLayout::StackedArea,
            rows: vec![
                crate::Row {
                    label: "Mon".to_owned(),
                    values: vec![Some(30.0), Some(40.0)],
                    ..Default::default()
                },
                crate::Row {
                    label: "Tue".to_owned(),
                    values: vec![Some(45.0), Some(55.0)],
                    ..Default::default()
                },
                crate::Row {
                    label: "Wed".to_owned(),
                    values: vec![Some(35.0), Some(60.0)],
                    ..Default::default()
                },
            ],
            series: vec![
                crate::Series {
                    label: "A".to_owned(),
                    color: 0x1087_e4ff,
                    ..Default::default()
                },
                crate::Series {
                    label: "B".to_owned(),
                    color: 0xff66_33ff,
                    ..Default::default()
                },
            ],
            style: crate::Style {
                animate: false,
                category_options: Some(area_cat),
                ref_width: 420.0,
                ref_height: 260.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut area_inter = super::super::ChartInteraction {
            hidden: 2,
            ..Default::default()
        };
        let mut step_area = |hidden: u32, t: f64| {
            area_inter.hidden = hidden;
            let mut out = ctx.run_ui(
                RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                },
                |_| {
                    let painter = ctx.layer_painter(egui::LayerId::background());
                    super::super::draw_interactive(
                        &painter,
                        &area_chart,
                        rect,
                        super::super::ChartPointer::default(),
                        &mut area_inter,
                        super::super::ChartTime {
                            elapsed: t,
                            unix_seconds: t,
                        },
                        None,
                    );
                },
            );
            out.textures_delta.clear();
            let b_color = Color32::from_rgb(0xff, 0x66, 0x33);
            out.shapes
                .iter()
                .filter_map(|s| match &s.shape {
                    Shape::Path(p) if p.stroke.color == egui::epaint::ColorMode::Solid(b_color) => {
                        Some(s.clip_rect.max.x)
                    }
                    _ => None,
                })
                .fold(f32::NEG_INFINITY, f32::max)
        };
        let _ = step_area(2, 2.0);
        let x1 = step_area(0, 2.15);
        let x2 = step_area(0, 2.5);
        let x3 = step_area(0, 3.1);
        assert!(
            x1 < x2 && x2 <= x3,
            "StackedArea restore must reveal monotonically: {x1} < {x2} <= {x3}"
        );

        // 2. Waterfall carousel advances, freezes under hover, and resumes after pointer exits
        let mut wf_fbb = flatbuffers::FlatBufferBuilder::new();
        let wf_opts = crate::chart_generated::CategoryOptions::create(
            &mut wf_fbb,
            &crate::chart_generated::CategoryOptionsArgs {
                delay: 1.0,
                row_hold: 1.0,
                loop_: true,
                ..Default::default()
            },
        );
        wf_fbb.finish(wf_opts, None);
        let wf_cat = crate::model::CategoryStyle::from_wire(
            flatbuffers::root::<crate::chart_generated::CategoryOptions>(wf_fbb.finished_data())
                .expect("valid category options"),
        );
        let mut wf_chart = crate::Chart {
            layout: ChartLayout::Waterfall,
            rows: vec![
                crate::Row {
                    label: "A".to_owned(),
                    values: vec![Some(30.0)],
                    ..Default::default()
                },
                crate::Row {
                    label: "B".to_owned(),
                    values: vec![Some(45.0)],
                    ..Default::default()
                },
                crate::Row {
                    label: "C".to_owned(),
                    values: vec![Some(75.0)],
                    is_total: true,
                    waterfall_start: Some(0.0),
                    waterfall_end: Some(75.0),
                    ..Default::default()
                },
            ],
            series: vec![crate::Series {
                label: "Val".to_owned(),
                color: 0x38a2_f4ff,
                ..Default::default()
            }],
            style: crate::Style {
                animate: true,
                row_carousel: true,
                waterfall_total_color: 0x47c5_eeff,
                highlight_border_colors: vec![0xffaa_00ff],
                highlight_border_widths: vec![2.5],
                category_options: Some(wf_cat),
                ref_width: 420.0,
                ref_height: 260.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let _ = &mut wf_chart;
        let mut wf_inter = super::super::ChartInteraction::default();
        let hi_col = Color32::from_rgb(0xff, 0xaa, 0x00);
        let mut step_wf = |ptr: Option<Pos2>, t: f64| {
            let mut out = ctx.run_ui(
                RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                },
                |_| {
                    let painter = ctx.layer_painter(egui::LayerId::background());
                    super::super::draw_interactive(
                        &painter,
                        &wf_chart,
                        rect,
                        super::super::ChartPointer {
                            position: ptr,
                            ..Default::default()
                        },
                        &mut wf_inter,
                        super::super::ChartTime {
                            elapsed: t,
                            unix_seconds: t,
                        },
                        None,
                    );
                },
            );
            out.textures_delta.clear();
            out.shapes.iter().find_map(|s| match &s.shape {
                Shape::Rect(r) if r.stroke.color == hi_col && r.stroke.width > 0.0 => {
                    Some(r.rect.center().x)
                }
                _ => None,
            })
        };
        let wf_at_15 = step_wf(None, 1.2).expect("carousel highlight at 1.2s");
        let wf_paused_22 = step_wf(Some(egui::pos2(10.0, 10.0)), 2.5);
        let wf_paused_45 = step_wf(Some(egui::pos2(10.0, 10.0)), 4.5);
        assert!(wf_paused_22.is_some());
        assert_eq!(wf_paused_45, wf_paused_22);
        let _ = step_wf(None, 6.2);
        let wf_resumed = step_wf(None, 7.6).expect("carousel resumed");
        assert!(
            (wf_resumed - wf_paused_22.unwrap()).abs() > 20.0
                && (wf_resumed - wf_at_15).abs() > 20.0,
            "expected Waterfall carousel to advance after leaving hover"
        );

        // 3. Pie3d lift transitions smoothly, freezes on blank hover, and advances after exit
        let mut pie_fbb = flatbuffers::FlatBufferBuilder::new();
        let pie_opts = crate::chart_generated::CategoryOptions::create(
            &mut pie_fbb,
            &crate::chart_generated::CategoryOptionsArgs {
                delay: 1.0,
                scroll_duration: 2.0,
                row_hold: 2.0,
                loop_: true,
                ..Default::default()
            },
        );
        pie_fbb.finish(pie_opts, None);
        let pie_cat = crate::model::CategoryStyle::from_wire(
            flatbuffers::root::<crate::chart_generated::CategoryOptions>(pie_fbb.finished_data())
                .expect("valid category options"),
        );
        let pie_chart = crate::Chart {
            layout: ChartLayout::Pie3d,
            rows: vec![
                crate::Row {
                    label: "A".to_owned(),
                    values: vec![Some(120.0)],
                    ..Default::default()
                },
                crate::Row {
                    label: "B".to_owned(),
                    values: vec![Some(80.0)],
                    ..Default::default()
                },
            ],
            palette: vec![0x1087_e4ff, 0xea81_46ff],
            style: crate::Style {
                animate: true,
                pie_size: 75.0,
                pie_3d_tilt: 45.0,
                pie_3d_uplift_height: 30.0,
                category_options: Some(pie_cat),
                ref_width: 420.0,
                ref_height: 260.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut pie_inter = super::super::ChartInteraction::default();
        let mut step_pie = |ptr: Option<Pos2>, t: f64| {
            let mut out = ctx.run_ui(
                RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                },
                |_| {
                    let painter = ctx.layer_painter(egui::LayerId::background());
                    super::super::draw_interactive(
                        &painter,
                        &pie_chart,
                        rect,
                        super::super::ChartPointer {
                            position: ptr,
                            ..Default::default()
                        },
                        &mut pie_inter,
                        super::super::ChartTime {
                            elapsed: t,
                            unix_seconds: t,
                        },
                        None,
                    );
                },
            );
            out.textures_delta.clear();
            out.shapes
                .iter()
                .filter_map(|s| match &s.shape {
                    Shape::Mesh(m) => Some(&m.vertices),
                    _ => None,
                })
                .flatten()
                .filter(|v| v.color == Color32::from_rgb(0x10, 0x87, 0xe4))
                .map(|v| v.pos.y)
                .fold(f32::INFINITY, f32::min)
        };
        let y_base = step_pie(None, 0.2);
        let y_lift_1 = step_pie(None, 1.2);
        let y_lift_paused = step_pie(Some(egui::pos2(12.0, 12.0)), 2.2);
        let _ = step_pie(None, 3.2);
        let y_lift_after = step_pie(None, 4.0);
        assert!(y_lift_1 < y_base - 3.0);
        assert!((y_lift_paused - y_lift_1).abs() < 0.1);
        assert!((y_lift_after - y_base).abs() < 0.1);
    }

    #[test]
    fn extreme_and_reversed_calendar_and_gantt_boundaries_never_overflow() {
        use crate::chart_generated::CalendarPeriod;

        let ctx = Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(440.0, 260.0));
        let draw_finite = |chart: &crate::Chart| {
            let mut inter = super::super::ChartInteraction::default();
            let mut out = ctx.run_ui(
                RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                },
                |_| {
                    let painter = ctx.layer_painter(egui::LayerId::background());
                    super::super::draw_interactive(
                        &painter,
                        chart,
                        rect,
                        super::super::ChartPointer::default(),
                        &mut inter,
                        super::super::ChartTime {
                            elapsed: 0.0,
                            unix_seconds: 0.0,
                        },
                        None,
                    );
                },
            );
            out.textures_delta.clear();
            for item in &out.shapes {
                if let Shape::Mesh(m) = &item.shape {
                    assert!(m.vertices.iter().all(|v| v.pos.is_finite()));
                } else if let Shape::Rect(r) = &item.shape {
                    assert!(r.rect.is_finite());
                }
            }
            out.shapes
        };

        let max_cal = crate::Chart {
            layout: ChartLayout::Calendar,
            rows: vec![
                crate::Row {
                    label: "0001-01-01".to_owned(),
                    values: vec![Some(10.0)],
                    ..Default::default()
                },
                crate::Row {
                    label: "9999-12-31".to_owned(),
                    values: vec![Some(90.0)],
                    ..Default::default()
                },
            ],
            style: crate::Style {
                calendar_show_year: true,
                ref_width: 440.0,
                ref_height: 260.0,
                ..Default::default()
            },
            ..Default::default()
        };
        assert!(!draw_finite(&max_cal).is_empty());

        let rev_gantt = crate::Chart {
            layout: ChartLayout::Gantt,
            rows: vec![crate::Row {
                label: "RevTask".to_owned(),
                start: Some(2_000_000_000_000.0),
                end: Some(1_700_000_000_000.0),
                values: vec![Some(0.6)],
                color: 0x38a2_f4ff,
                ..Default::default()
            }],
            style: crate::Style {
                animate: false,
                gantt_calendar_period: CalendarPeriod::Hour,
                gantt_visible_periods: 0,
                gantt_window_roll: true,
                ref_width: 440.0,
                ref_height: 260.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let gantt_shapes = draw_finite(&rev_gantt);
        assert!(
            gantt_shapes.iter().any(|s| matches!(&s.shape, Shape::Rect(r) if r.fill == Color32::from_rgb(0x38, 0xa2, 0xf4) && r.rect.width() > 2.0)),
            "reversed & multi-century Gantt task must clamp safely and still draw a task bar"
        );
    }

    #[test]
    fn axis_names_ticks_overflow_show_all_log_scale_and_right_axis_styles_render() {
        use crate::chart_generated::ChartFont;

        let ctx = Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(480.0, 300.0));
        let draw_texts = |chart: &crate::Chart| {
            let mut inter = super::super::ChartInteraction::default();
            let mut out = ctx.run_ui(
                RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                },
                |_| {
                    let painter = ctx.layer_painter(egui::LayerId::background());
                    super::super::draw_interactive(
                        &painter,
                        chart,
                        rect,
                        super::super::ChartPointer::default(),
                        &mut inter,
                        super::super::ChartTime {
                            elapsed: 10.0,
                            unix_seconds: 10.0,
                        },
                        None,
                    );
                },
            );
            out.textures_delta.clear();
            let texts = out
                .shapes
                .iter()
                .filter_map(|s| match &s.shape {
                    Shape::Text(t) => Some(t.galley.text().to_owned()),
                    _ => None,
                })
                .collect::<Vec<_>>();
            (texts, out.shapes)
        };

        let make_row = |label: &str, v1: f64, v2: f64| crate::Row {
            label: label.to_owned(),
            values: vec![Some(v1), Some(v2)],
            ..Default::default()
        };
        let rows: Vec<_> = (1..=12)
            .map(|i| {
                make_row(
                    &format!("VeryLongCategoryLabelItem_{i:02}"),
                    10.0_f64.powi((i % 3) + 1),
                    f64::from(i) * 5.0,
                )
            })
            .collect();
        let series = vec![
            crate::Series {
                label: "左轴柱".to_owned(),
                color: 0x38a2_f4ff,
                ..Default::default()
            },
            crate::Series {
                label: "右轴线".to_owned(),
                color: 0x42d3_c1ff,
                ..Default::default()
            },
        ];

        let mut auto_skip_chart = crate::Chart {
            layout: ChartLayout::DualColumns,
            rows: rows.clone(),
            series: series.clone(),
            style: crate::Style {
                right_axis: true,
                show_right_line: true,
                show_right_grid: true,
                ref_width: 480.0,
                ref_height: 300.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let (skip_texts, _) = draw_texts(&auto_skip_chart);
        let skip_cats = skip_texts
            .iter()
            .filter(|t| t.contains("VeryLongCategory"))
            .count();
        assert!(
            skip_cats < 12,
            "default narrow width should skip some category labels, got {skip_cats}"
        );

        auto_skip_chart.style.extended = Some(Box::new(crate::model::ExtendedStyle {
            x_show_all_labels: true,
            x_label_overflow: 2,
            y_label_overflow: 1,
            x_label_font: ChartFont::Monospace,
            y_label_font: ChartFont::Monospace,
            right_label_font: ChartFont::Monospace,
            y_log_base: 10.0,
            right_line_style: crate::LineStyle::Dashed,
            right_label_rotate: 20.0,
            right_value_scale: 0.1,
            right_pad_zeros: true,
            right_grid_width: 2.0,
            right_grid_dash: 5.0,
            x_axis_name: "时间周期".to_owned(),
            y_axis_name: "对数产量".to_owned(),
            right_axis_name: "右轴趋势".to_owned(),
            x_axis_name_color: 0xffaa_00ff,
            y_axis_name_color: 0x00ff_aaff,
            right_axis_name_color: 0xaa88_ffff,
            x_axis_name_decorations: 1,
            y_axis_name_decorations: 2,
            right_axis_name_decorations: 4,
            ..Default::default()
        }));
        let (full_texts, full_shapes) = draw_texts(&auto_skip_chart);
        let ellipsis_cats = full_texts.iter().filter(|t| t.ends_with('…')).count();
        assert_eq!(
            ellipsis_cats, 12,
            "x_show_all_labels + ellipsis overflow should emit all 12 ellipsized categories, got {full_texts:?}"
        );
        assert!(
            full_texts.iter().any(|t| t == "时间周期"),
            "missing X axis name: {full_texts:?}"
        );
        assert!(
            full_texts.iter().any(|t| t == "对数产量"),
            "missing Y axis name: {full_texts:?}"
        );
        assert!(
            full_texts.iter().any(|t| t == "右轴趋势"),
            "missing Right axis name: {full_texts:?}"
        );
        assert!(
            full_texts
                .iter()
                .any(|t| t == "10" || t == "100" || t == "1000"),
            "missing log ticks: {full_texts:?}"
        );
        assert!(
            full_shapes.iter().any(|s| matches!(&s.shape, Shape::Text(t) if (t.angle - 20.0_f32.to_radians()).abs() < 0.01)),
            "expected rotated right-axis label"
        );
    }

    #[test]
    fn text_decoration_bitmasks_apply_to_labels_legend_pager_line_and_pointer() {
        use crate::chart_generated::{CategoryOptions, CategoryOptionsArgs};

        let mut fbb = flatbuffers::FlatBufferBuilder::new();
        let cat_opts = CategoryOptions::create(
            &mut fbb,
            &CategoryOptionsArgs {
                vertical_pointer: true,
                horizontal_pointer: true,
                ..Default::default()
            },
        );
        fbb.finish(cat_opts, None);
        let cat_wire = flatbuffers::root::<CategoryOptions<'_>>(fbb.finished_data())
            .expect("valid CategoryOptions");
        let cat_style = crate::model::CategoryStyle::from_wire(cat_wire);

        let ctx = Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(460.0, 280.0));
        let chart = crate::Chart {
            layout: ChartLayout::DualColumns,
            rows: vec![
                crate::Row {
                    label: "第一期".to_owned(),
                    values: vec![Some(80.0), Some(40.0)],
                    ..Default::default()
                },
                crate::Row {
                    label: "第二期".to_owned(),
                    values: vec![Some(120.0), Some(65.0)],
                    ..Default::default()
                },
            ],
            series: vec![
                crate::Series {
                    label: "系列一".to_owned(),
                    color: 0x38a2_f4ff,
                    ..Default::default()
                },
                crate::Series {
                    label: "系列二很长的图例名称用来触发分页显示".to_owned(),
                    color: 0x42d3_c1ff,
                    ..Default::default()
                },
            ],
            style: crate::Style {
                right_axis: true,
                legend: true,
                legend_paginated: true,
                labels: true,
                unit: "台".to_owned(),
                label_unit_color: 0xffaa_00ff,
                show_line_labels: true,
                tooltip: true,
                tooltip_pointer_label: true,
                category_options: Some(cat_style),
                ref_width: 460.0,
                ref_height: 280.0,
                extended: Some(Box::new(crate::model::ExtendedStyle {
                    label_decorations: 1 | 2 | 4,
                    label_unit_decorations: 8,
                    legend_decorations: 1 | 4,
                    legend_page_decorations: 2 | 8,
                    line_label_decorations: 1 | 2,
                    line_label_unit_decorations: 4,
                    has_line_label_right: true,
                    line_label_right_unit: "件".to_owned(),
                    line_label_right_decorations: 1 | 8,
                    line_label_right_unit_decorations: 2,
                    tooltip_pointer_label_decorations: 1 | 4,
                    ..Default::default()
                })),
                ..Default::default()
            },
            ..Default::default()
        };
        let mut inter = super::super::ChartInteraction::default();
        let mut out = ctx.run_ui(
            RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            },
            |_| {
                let painter = ctx.layer_painter(egui::LayerId::background());
                super::super::draw_interactive(
                    &painter,
                    &chart,
                    rect,
                    super::super::ChartPointer {
                        position: Some(egui::pos2(230.0, 140.0)),
                        ..Default::default()
                    },
                    &mut inter,
                    super::super::ChartTime {
                        elapsed: 10.0,
                        unix_seconds: 10.0,
                    },
                    None,
                );
            },
        );
        out.textures_delta.clear();
        let has_decorated_sections = out.shapes.iter().any(|s| {
            matches!(&s.shape, Shape::Text(t) if t.galley.job.sections.iter().any(|sec| sec.format.underline != egui::Stroke::NONE && sec.format.italics))
        });
        let has_strikethrough = out.shapes.iter().any(|s| {
            matches!(&s.shape, Shape::Text(t) if t.galley.job.sections.iter().any(|sec| sec.format.strikethrough != egui::Stroke::NONE))
        });
        assert!(
            has_decorated_sections,
            "expected italic+underline decorated text sections"
        );
        assert!(
            has_strikethrough,
            "expected strikethrough decorated text sections across labels/legend/right line"
        );
    }

    #[test]
    fn boxplot_and_rain_data_zoom_drag_and_tooltip_frost_light_dark_backdrops() {
        let ctx = Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(440.0, 260.0));
        let box_chart = crate::Chart {
            layout: ChartLayout::BoxPlot,
            rows: (1..=8)
                .map(|i| crate::Row {
                    label: format!("B{i}"),
                    values: vec![
                        Some(f64::from(i) * 5.0),
                        Some(f64::from(i) * 10.0),
                        Some(f64::from(i) * 15.0),
                        Some(f64::from(i) * 20.0),
                        Some(f64::from(i) * 25.0),
                    ],
                    color: 0x38a2_f4ff,
                    ..Default::default()
                })
                .collect(),
            style: crate::Style {
                show_data_zoom: true,
                zoom_start: 0.25,
                zoom_end: 0.75,
                ref_width: 440.0,
                ref_height: 260.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let track = super::super::zoom::category_track(&box_chart, rect, 1.0)
            .expect("BoxPlot should expose DataZoom track");
        assert!(super::super::navigator_hit(
            &box_chart,
            rect,
            track.center()
        ));

        let mut box_inter = super::super::ChartInteraction::default();
        let draw_box = |inter: &mut super::super::ChartInteraction,
                        ptr: super::super::ChartPointer| {
            let mut out = ctx.run_ui(
                RawInput {
                    screen_rect: Some(rect),
                    ..Default::default()
                },
                |_| {
                    let painter = ctx.layer_painter(egui::LayerId::background());
                    super::super::draw_interactive(
                        &painter,
                        &box_chart,
                        rect,
                        ptr,
                        inter,
                        super::super::ChartTime {
                            elapsed: 0.0,
                            unix_seconds: 0.0,
                        },
                        None,
                    );
                },
            );
            out.textures_delta.clear();
            out.shapes
                .iter()
                .filter_map(|s| match &s.shape {
                    Shape::Text(t) if t.galley.text().starts_with('B') => {
                        Some(t.galley.text().to_owned())
                    }
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let zoomed_labels = draw_box(&mut box_inter, super::super::ChartPointer::default());
        assert_eq!(
            zoomed_labels,
            vec!["B3", "B4", "B5", "B6"],
            "25%..75% of 8 boxes must render B3..B6"
        );

        // Drag right handle to end of track -> expands to B3..B8
        let right_handle = egui::pos2(track.left() + track.width() * 0.75, track.center().y);
        let _ = draw_box(
            &mut box_inter,
            super::super::ChartPointer {
                position: Some(right_handle),
                origin: Some(right_handle),
                pressed: true,
                held: true,
            },
        );
        let _ = draw_box(
            &mut box_inter,
            super::super::ChartPointer {
                position: Some(egui::pos2(track.right(), track.center().y)),
                origin: Some(right_handle),
                pressed: false,
                held: true,
            },
        );
        let expanded_labels = draw_box(&mut box_inter, super::super::ChartPointer::default());
        assert_eq!(expanded_labels, vec!["B3", "B4", "B5", "B6", "B7", "B8"]);

        // Rain chart time-axis + DataZoom handle drag
        let rain_chart = crate::Chart {
            layout: ChartLayout::Rain,
            rows: (0..6)
                .map(|i| crate::Row {
                    label: format!("T{i}"),
                    x: Some(1_700_000_000_000.0 + f64::from(i) * 3_600_000.0),
                    values: vec![
                        Some(10.0 + f64::from(i) * 5.0),
                        Some(1.0 + f64::from(i) * 0.4),
                    ],
                    ..Default::default()
                })
                .collect(),
            ticks: (0..6)
                .map(|i| crate::Tick {
                    position: 1_700_000_000_000.0 + f64::from(i) * 3_600_000.0,
                    label: format!("0{i}:00"),
                })
                .collect(),
            style: crate::Style {
                show_data_zoom: true,
                zoom_start: 0.0,
                zoom_end: 0.5,
                right_axis: true,
                ref_width: 440.0,
                ref_height: 260.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut rain_inter = super::super::ChartInteraction::default();
        let mut rain_out = ctx.run_ui(
            RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            },
            |_| {
                let painter = ctx.layer_painter(egui::LayerId::background());
                super::super::draw_interactive(
                    &painter,
                    &rain_chart,
                    rect,
                    super::super::ChartPointer::default(),
                    &mut rain_inter,
                    super::super::ChartTime {
                        elapsed: 0.0,
                        unix_seconds: 0.0,
                    },
                    None,
                );
            },
        );
        rain_out.textures_delta.clear();
        assert!(!rain_out.shapes.is_empty());

        // Tooltip frost overlay distinguishes light vs dark backdrops
        let frost_style = crate::Style {
            tooltip_background_blur: 30.0,
            ..Default::default()
        };
        let tip_rect = Rect::from_min_size(egui::pos2(20.0, 20.0), vec2(100.0, 36.0));
        let paint_frost = |light: bool| {
            let mut out = ctx.run_ui(
                RawInput {
                    screen_rect: Some(tip_rect.expand(20.0)),
                    ..Default::default()
                },
                |_| {
                    let painter = ctx.layer_painter(egui::LayerId::background());
                    super::super::style::paint_tooltip_frost_overlay(
                        &painter,
                        tip_rect,
                        4.0,
                        &frost_style,
                        light,
                        1.0,
                    );
                },
            );
            out.textures_delta.clear();
            out.shapes
                .into_iter()
                .filter_map(|s| match s.shape {
                    Shape::Rect(r) => Some((r.fill, r.stroke.color)),
                    _ => None,
                })
                .collect::<Vec<_>>()
        };
        let light_frost = paint_frost(true);
        let dark_frost = paint_frost(false);
        assert_eq!(light_frost.len(), 2);
        assert_eq!(dark_frost.len(), 2);
        assert_ne!(light_frost, dark_frost);
    }
}
