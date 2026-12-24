use std::collections::hash_map::Entry;

use rustc_hash::FxHashMap;

use egui::{Align2, Color32, Pos2, Rect, pos2, vec2};

use crate::Row;

use super::{Scale, View, axes::Axes, color, short, style};

pub(super) fn draw(view: &mut View<'_>) {
    let options = &view.chart.style;
    let mut periods = Vec::new();
    let mut period_index = FxHashMap::default();
    for row in view.chart.rows.iter().filter(|row| !row.label.is_empty()) {
        let index = match period_index.entry(row.period.as_str()) {
            Entry::Occupied(entry) => *entry.get(),
            Entry::Vacant(entry) => {
                let index = periods.len();
                entry.insert(index);
                periods.push((row.period.as_str(), Vec::new()));
                index
            }
        };
        periods[index].1.push(row);
    }
    if periods.is_empty() {
        view.text(view.rect.center(), Align2::CENTER_CENTER, "暂无数据");
        return;
    }
    let elapsed = if options.animate {
        ranking_position(
            view.elapsed,
            options.racing_delay,
            options.duration,
            periods.len(),
        )
    } else {
        0.0
    };
    let frame = elapsed.floor() as usize;
    let progress = elapsed.fract();
    let eased = progress * progress * (3.0 - 2.0 * progress);
    let value = |row: &Row| row.value(0).unwrap_or_default().max(0.0);
    let (caption, mut current) = std::mem::take(&mut periods[frame]);
    current.sort_by(|a, b| value(b).total_cmp(&value(a)));
    let mut upcoming = FxHashMap::default();
    if progress > 0.0 {
        let rows = &mut periods[frame + 1].1;
        rows.sort_by(|a, b| value(b).total_cmp(&value(a)));
        upcoming.extend(
            rows.iter()
                .enumerate()
                .map(|(rank, &row)| (row.label.as_str(), (value(row), rank))),
        );
    }
    let mut bars = current
        .into_iter()
        .enumerate()
        .map(|(rank, row)| {
            let (next_value, next_rank) = upcoming
                .get(row.label.as_str())
                .copied()
                .unwrap_or((value(row), rank));
            let value = egui::lerp(value(row)..=next_value, progress);
            let rank = egui::lerp(rank as f64..=next_rank as f64, eased) as f32;
            (row, value, rank)
        })
        .collect::<Vec<_>>();
    bars.sort_by(|a, b| a.2.total_cmp(&b.2).then_with(|| b.1.total_cmp(&a.1)));
    bars.truncate(options.visible_categories.unwrap_or(5));
    if bars.is_empty() {
        return;
    }
    let max = bars.iter().map(|bar| bar.1).fold(1.0_f64, f64::max);
    let scale = Scale { min: 0.0, max };
    let mut axes = Axes::new(view, scale, true, None);
    let defaults = [24.0, 52.0, 24.0, 60.0];
    axes.bounds = style::inset(
        view.rect,
        std::array::from_fn(|edge| options.padding[edge].unwrap_or(defaults[edge]) * view.scale),
    );
    let plot = axes.bounds;
    if !plot.is_positive() {
        return;
    }
    let ideal = max / 5.5;
    let magnitude = 10.0_f64.powf(ideal.log10().floor());
    let tick_step = [1.0, 2.0, 3.0, 5.0, 10.0]
        .into_iter()
        .map(|value| value * magnitude)
        .find(|&value| value >= ideal * (1.0 - 1.0e-7))
        .unwrap_or(ideal);
    let last_tick = ((max / tick_step + 1e-6).floor() as u32).min(12);
    let end_tick = (max - f64::from(last_tick) * tick_step >= tick_step * 0.5).then_some(max);
    for value in (0..=last_tick)
        .map(|tick| f64::from(tick) * tick_step)
        .chain(end_tick)
    {
        let x = plot.left() + plot.width() * scale.unit(value);
        if options.grid_x {
            axes.grid(view, x, true);
        }
        axes.x_mark(view, x, &style::number(value, 0, false));
    }
    let step = plot.height() / bars.len() as f32;
    let thickness = options
        .bar_width_px
        .map_or(step * 0.45, |width| (width * view.scale).min(step));
    let last_rank = bars.len().saturating_sub(1) as f32;
    for (row, value, rank) in bars {
        let y = plot.top() + (rank.clamp(0.0, last_rank) + 0.5) * step;
        let width = plot.width() * scale.unit(value);
        let rect = Rect::from_min_size(
            pos2(plot.left(), y - thickness * 0.5),
            vec2(width, thickness),
        );
        let row_idx = view
            .chart
            .rows
            .iter()
            .position(|candidate| std::ptr::eq(candidate, row))
            .unwrap_or(0);
        let fill = style::color_or(row.color, view.series_color(0));
        view.bar_with_condition(rect, fill, 0, row_idx, row, Some(value), true, None);
        if options.dynamic_bar_top_image_enabled
            && rect.is_positive()
            && let Some(&(tex_id, _)) = view
                .textures
                .and_then(|t| t.get(&options.dynamic_bar_top_image_key))
        {
            let w = options.dynamic_bar_top_image_width * view.scale;
            let h = options.dynamic_bar_top_image_height * view.scale;
            let center = rect.right_center()
                + vec2(
                    options.dynamic_bar_top_image_offset_x * view.scale,
                    options.dynamic_bar_top_image_offset_y * view.scale,
                );
            view.painter.image(
                tex_id,
                Rect::from_center_size(center, vec2(w, h)),
                Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0)),
                if options.ext().dynamic_bar_top_image_follow {
                    fill
                } else {
                    Color32::WHITE
                },
            );
        }
        if options.show_y && options.show_y_label {
            style::text(
                &view.painter,
                pos2(plot.left() - options.y_label_offset * view.scale, y),
                Align2::RIGHT_CENTER,
                &short(&row.label, 20),
                options.y_label_size * view.scale,
                style::color_or(options.y_label_color, view.foreground),
                0.0,
            );
        }
        let tip = rect.right_center();
        let hit = if options.dynamic_top_dot {
            let center = tip - vec2(5.0 * view.scale, 0.0);
            let glow = 8.0 * view.scale;
            for (scale, tint) in [
                (1.0, fill.gamma_multiply(0.24)),
                (0.72, color(0x36a9ff7a)),
                (0.50, color(0x78d6ffe6)),
                (0.34, Color32::WHITE),
            ] {
                view.painter.circle_filled(center, glow * scale, tint);
            }
            rect.union(Rect::from_center_size(center, vec2(glow * 2.0, glow * 2.0)))
        } else {
            rect
        };
        view.label(
            tip + vec2(options.label_spacing * view.scale, 0.0),
            Align2::LEFT_CENTER,
            row,
            value,
        );
        view.hit(hit, row, 0, value);
    }
    if options.racing_show_period {
        view.text(
            pos2(plot.right(), view.rect.top()),
            Align2::RIGHT_TOP,
            caption,
        );
    }
}

fn ranking_position(elapsed: f64, delay: f64, duration: f64, periods: usize) -> f64 {
    let max_idx = periods.saturating_sub(1) as f64;
    if !elapsed.is_finite() {
        return if !elapsed.is_nan() && elapsed.is_sign_positive() {
            max_idx
        } else {
            0.0
        };
    }
    if !delay.is_finite() || !duration.is_finite() || duration <= 0.0 {
        return 0.0;
    }
    let active = (elapsed - delay).max(0.0) / duration;
    active.min(max_idx)
}

#[cfg(test)]
#[test]
fn racing_bars_hold_the_final_ranking_until_the_next_play() {
    assert_eq!(ranking_position(0.0, 1.0, 1.0, 5), 0.0);
    assert_eq!(ranking_position(2.5, 1.0, 1.0, 5), 1.5);
    assert_eq!(ranking_position(5.0, 1.0, 1.0, 5), 4.0);
    assert_eq!(ranking_position(12.0, 1.0, 1.0, 5), 4.0);
    assert_eq!(ranking_position(12.0, 1.0, 1.0, 1), 0.0);
}
