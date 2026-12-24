use std::{collections::hash_map::DefaultHasher, hash::Hash, hash::Hasher};

use egui::{Color32, FontId, Pos2, Rect, Stroke, Vec2, pos2, vec2};

use crate::PointShape;

use super::{
    Scale, View,
    axes::{Axes, axis_line, category},
    gantt, lighter, style,
};

const DAY_MS: f64 = 86_400_000.0;

#[derive(Clone, Debug, Default)]
pub(super) struct Entrance {
    signature: Option<u64>,
    started_at: f64,
    active: bool,
}

impl Entrance {
    pub(super) fn is_animating(&self) -> bool {
        self.active
    }

    pub(super) fn advance(&mut self, view: &View<'_>) -> f32 {
        let signature = entrance_signature(view);
        if self.signature != Some(signature) {
            self.signature = Some(signature);
            self.started_at = view.unix_seconds;
            self.active = true;
        }
        if view.unix_seconds < self.started_at {
            self.active = false;
            return 1.0;
        }
        let elapsed = (view.unix_seconds - self.started_at).max(0.0) as f32;
        let progress = ((elapsed - 0.3) / 0.6).clamp(0.0, 1.0);
        if progress >= 1.0 {
            self.active = false;
        }
        if progress < 0.5 {
            4.0 * progress.powi(3)
        } else {
            1.0 - (-2.0 * progress + 2.0).powi(3) * 0.5
        }
    }
}

fn entrance_signature(view: &View<'_>) -> u64 {
    let mut hash = DefaultHasher::new();
    let style = &view.chart.style;
    for value in [
        style.bubble_min,
        style.bubble_max,
        style.point_stroke_width,
        style.point_glow_blur,
    ] {
        value.to_bits().hash(&mut hash);
    }
    style.point_stroke_color.hash(&mut hash);
    style.point_glow_color.hash(&mut hash);
    style.point_shape.0.hash(&mut hash);
    style.points.hash(&mut hash);
    view.chart.palette.hash(&mut hash);
    for row in &view.chart.rows[..view.row_count()] {
        row.x.map(f64::to_bits).hash(&mut hash);
        row.value(0).map(f64::to_bits).hash(&mut hash);
        row.color.hash(&mut hash);
    }
    hash.finish()
}

#[derive(Clone, Debug)]
struct TooltipContent {
    label: String,
    icon: Option<Color32>,
}

/// The reference fades a tooltip in and out, and moves it between adjacent points.
#[derive(Clone, Debug, Default)]
pub(super) struct TooltipTransition {
    content: Option<TooltipContent>,
    visible: bool,
    position: Pos2,
    from: Pos2,
    target: Pos2,
    move_started: Option<f64>,
    opacity: f32,
    opacity_from: f32,
    opacity_started: Option<f64>,
}

impl TooltipTransition {
    pub(super) fn is_animating(&self) -> bool {
        self.move_started.is_some() || self.opacity_started.is_some()
    }

    fn interpolate(&mut self, now: f64) {
        if let Some(started) = self.move_started {
            let progress = progress(now, started, 0.4);
            self.position = self.from + (self.target - self.from) * tooltip_ease(progress);
            if progress >= 1.0 {
                self.move_started = None;
            }
        }
        if let Some(started) = self.opacity_started {
            let progress = progress(now, started, 0.2);
            let target = if self.visible { 1.0 } else { 0.0 };
            self.opacity = egui::lerp(self.opacity_from..=target, tooltip_ease(progress));
            if progress >= 1.0 {
                self.opacity_started = None;
            }
        }
    }

    fn advance(&mut self, target: Option<Pos2>, now: f64) {
        self.interpolate(now);
        if let Some(target) = target {
            if !self.visible {
                self.visible = true;
                self.position = target;
                self.target = target;
                self.move_started = None;
                self.opacity_from = self.opacity;
                self.opacity_started = Some(now);
            } else if self.target != target {
                self.from = self.position;
                self.target = target;
                self.move_started = Some(now);
            }
        } else if self.visible {
            self.visible = false;
            self.move_started = None;
            self.opacity_from = self.opacity;
            self.opacity_started = Some(now);
        }
        self.interpolate(now);
        if !self.visible && self.opacity_started.is_none() {
            self.content = None;
        }
    }
}

fn progress(now: f64, started: f64, duration: f64) -> f32 {
    if now < started {
        return 1.0;
    }
    ((now - started) / duration).clamp(0.0, 1.0) as f32
}

// CSS cubic-bezier(0.23, 1, 0.32, 1), used by the reference tooltip.
fn tooltip_ease(progress: f32) -> f32 {
    if progress <= 0.0 {
        return 0.0;
    }
    if progress >= 1.0 {
        return 1.0;
    }
    let mut low = 0.0_f32;
    let mut high = 1.0_f32;
    for _ in 0..16 {
        let t = (low + high) * 0.5;
        let x = 3.0 * (1.0 - t).powi(2) * t * 0.23 + 3.0 * (1.0 - t) * t * t * 0.32 + t.powi(3);
        if x < progress {
            low = t;
        } else {
            high = t;
        }
    }
    let t = (low + high) * 0.5;
    1.0 - (1.0 - t).powi(3)
}

fn tooltip_origin(pointer: Pos2, size: Vec2, bounds: Rect, scale: f32) -> Pos2 {
    let offset = 20.0 * scale;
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
    pos2(x, y).clamp(bounds.min, (bounds.max - size).max(bounds.min))
}

pub(super) fn tooltip(view: &View<'_>, bounds: Rect, transition: &mut TooltipTransition) {
    let requested = view.pointer.zip(view.hit.as_ref());
    if let Some((_, label)) = requested {
        transition.content = Some(TooltipContent {
            label: label.clone(),
            icon: view.tooltip_icon_color,
        });
    }
    let Some(content) = transition.content.as_ref() else {
        transition.advance(None, view.unix_seconds);
        return;
    };
    let options = &view.chart.style;
    let (ink, fill) = view.theme_tooltip_colors();
    let name_color = style::color_or(options.tooltip_field_name_color, ink);
    let name_font = FontId::proportional((options.tooltip_field_name_size * view.scale).max(1.0));
    let value_font = FontId::proportional((options.tooltip_field_value_size * view.scale).max(1.0));
    let row_height = name_font.size.max(value_font.size) * 1.5;
    let format = |font, color| {
        let mut format = egui::TextFormat::simple(font, color);
        format.line_height = Some(row_height);
        format
    };
    let mut job = egui::text::LayoutJob::default();
    if let Some((name, value)) = content.label.split_once('：') {
        let mut prefix = String::with_capacity(name.len() + '：'.len_utf8());
        prefix.push_str(name);
        prefix.push('：');
        job.append(&prefix, 0.0, format(name_font, name_color));
        job.append(value, 4.5 * view.scale, format(value_font, ink));
    } else {
        job.append(&content.label, 0.0, format(value_font, ink));
    }
    let galley = view.painter.layout_job(job);
    let icon_width = if content.icon.is_some() {
        14.5 * view.scale
    } else {
        0.0
    };
    let icon = content.icon;
    let padding = vec2(
        options.tooltip_box_padding[0],
        options.tooltip_box_padding[1],
    ) * view.scale;
    let size = vec2(
        galley.size().x + icon_width,
        galley.size().y.max(row_height),
    ) + 2.0 * padding;
    let target = requested.map(|(pointer, _)| tooltip_origin(pointer, size, bounds, view.scale));
    transition.advance(target, view.unix_seconds);
    if transition.opacity <= 0.0 {
        return;
    }
    let mut painter = view.painter.clone();
    painter.multiply_opacity(transition.opacity);
    let origin = transition.position;
    let rect = Rect::from_min_size(origin, size);
    painter.rect_filled(rect, options.tooltip_box_radius * view.scale, fill);
    if let Some(icon) = icon {
        painter.circle_filled(
            origin + padding + vec2(5.0 * view.scale, row_height * 0.5),
            5.0 * view.scale,
            icon,
        );
    }
    painter.galley(origin + padding + vec2(icon_width, 0.0), galley, ink);
}

/// Sunday-based week number and weekday for the date supplied by the chart data.
fn week_and_weekday(milliseconds: f64) -> Option<(i64, usize)> {
    let days = (milliseconds / DAY_MS).floor();
    if !(-719_162.0..=2_932_896.0).contains(&days) {
        return None;
    }
    let days = days as i64;
    let (year, _, _) = gantt::civil_from_days(days);
    let year_start = gantt::days_from_civil(year, 1);
    let first_weekday = (year_start + 4).rem_euclid(7);
    let weekday = (days + 4).rem_euclid(7) as usize;
    Some(((days - year_start + first_weekday) / 7 + 1, weekday))
}

pub(super) fn draw(view: &mut View<'_>, entrance: f32) {
    let style = &view.chart.style;
    let rows = &view.chart.rows[..view.row_count()];
    let mut weeks = Vec::new();
    let mut weekdays = Vec::new();
    let points: Vec<_> = rows
        .iter()
        .enumerate()
        .filter_map(|(index, row)| {
            let (week, weekday) = week_and_weekday(row.x?)?;
            let value = row.value(0)?;
            let week_index = weeks
                .iter()
                .position(|&item| item == week)
                .unwrap_or_else(|| {
                    weeks.push(week);
                    weeks.len() - 1
                });
            let color_index = weekdays
                .iter()
                .position(|&item| item == weekday)
                .unwrap_or_else(|| {
                    weekdays.push(weekday);
                    weekdays.len() - 1
                });
            Some((index, row, value, week_index, weekday, color_index))
        })
        .collect();
    if points.is_empty() {
        return;
    }
    let scale = Scale::new(points.iter().map(|point| point.2), true, None, None);
    let mut axes = Axes::new(view, scale, false, None);
    let defaults = [40.0, 16.0, 16.0, 32.0];
    axes.bounds = style::inset(
        view.rect,
        std::array::from_fn(|edge| style.padding[edge].unwrap_or(defaults[edge]) * view.scale),
    );
    let bounds = axes.bounds;
    if !bounds.is_positive() {
        return;
    }
    if style.show_x && style.show_x_line {
        axis_line(
            view,
            [bounds.left_bottom(), bounds.right_bottom()],
            style.x_line_width,
            style.x_line_color,
            style.x_line_style,
        );
    }
    if style.show_y && style.show_y_line {
        axis_line(
            view,
            [bounds.left_top(), bounds.left_bottom()],
            style.y_line_width,
            style.y_line_color,
            style.y_line_style,
        );
    }
    let x = |index| bounds.left() + bounds.width() * category(index, weeks.len(), true);
    let y = |weekday| bounds.bottom() - bounds.height() * category(weekday, 7, true);
    for (index, week) in weeks.iter().enumerate() {
        let at = x(index);
        if style.grid_x {
            axes.grid(view, at, true);
        }
        axes.x_mark(view, at, &week.to_string());
    }
    for (weekday, label) in ["周日", "周一", "周二", "周三", "周四", "周五", "周六"]
        .into_iter()
        .enumerate()
    {
        let at = y(weekday);
        if style.grid_y {
            axes.grid(view, at, false);
        }
        axes.side_mark(view, at, label, false, false);
    }
    if !view.active(0) || !style.points || style.point_shape == PointShape::None {
        return;
    }
    if entrance <= 0.0 {
        return;
    }
    let mut painter = view.painter.clone();
    painter.multiply_opacity(entrance);
    let (minimum, maximum) = points
        .iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |range, point| {
            (range.0.min(point.2), range.1.max(point.2))
        });
    for (index, row, value, week_index, weekday, color_index) in points {
        let fraction = if maximum > minimum {
            ((value - minimum) / (maximum - minimum)).clamp(0.0, 1.0) as f32
        } else {
            0.5
        };
        let radius = egui::lerp(
            style.bubble_min..=style.bubble_max.max(style.bubble_min),
            fraction,
        ) * view.scale
            * entrance;
        let center = pos2(x(week_index), y(weekday));
        let (conditional_fill, conditional_border) = view.evaluate_color_condition(index, 0, value);
        let fill = conditional_fill
            .unwrap_or_else(|| style::color_or(row.color, view.palette(color_index)));
        let hovered = view
            .pointer
            .is_some_and(|pointer| center.distance_sq(pointer) <= radius * radius);
        let border =
            conditional_border.unwrap_or_else(|| style::color_or(style.point_stroke_color, fill));
        let glow = super::color(style.point_glow_color);
        if glow.a() > 0 && style.point_glow_blur > 0.0 {
            for layer in (0..=3).rev() {
                let spread = style.point_glow_blur * view.scale * layer as f32 / 3.0;
                let opacity = if layer == 0 { 0.4 } else { 0.1 };
                painter.circle_filled(center, radius + spread, glow.gamma_multiply(opacity));
            }
        }
        style::point(
            &painter,
            center,
            radius,
            fill.gamma_multiply(0.8),
            style.point_shape,
            Stroke::new(
                style.point_stroke_width * view.scale,
                if hovered && style.tooltip {
                    lighter(border, 0.6)
                } else {
                    border
                },
            ),
        );
        if hovered {
            view.hit_datum(
                Rect::from_center_size(center, Vec2::splat(radius * 2.0)),
                index,
                row,
                0,
                value,
            );
            if style.tooltip
                && style
                    .category_options
                    .as_ref()
                    .is_some_and(|options| options.tooltip_icon)
            {
                view.tooltip_icon_color = Some(fill);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use egui::{Rect, pos2, vec2};

    use super::{TooltipTransition, tooltip_origin, week_and_weekday};

    #[test]
    fn reference_dates_map_to_sunday_based_week_and_weekday() {
        assert_eq!(week_and_weekday(1_641_772_800_000.0), Some((3, 1))); // 2022-01-10
        assert_eq!(week_and_weekday(1_647_734_400_000.0), Some((13, 0))); // 2022-03-20
        assert_eq!(week_and_weekday(1_654_992_000_000.0), Some((25, 0))); // 2022-06-12
        assert_eq!(week_and_weekday(f64::NAN), None);
    }

    #[test]
    fn tooltip_flips_at_the_chart_edges() {
        let bounds = Rect::from_min_size(pos2(0.0, 0.0), vec2(466.0, 290.0));
        let size = vec2(154.0, 31.0);
        assert_eq!(
            tooltip_origin(pos2(65.0, 213.0), size, bounds, 1.0),
            pos2(85.0, 233.0)
        );
        assert_eq!(
            tooltip_origin(pos2(327.0, 243.0), size, bounds, 1.0),
            pos2(153.0, 192.0)
        );
    }

    #[test]
    fn tooltip_fades_and_moves_without_jumping() {
        let mut transition = TooltipTransition::default();
        let first = pos2(10.0, 20.0);
        let second = pos2(200.0, 100.0);
        transition.advance(Some(first), 1.0);
        assert_eq!(transition.position, first);
        assert_eq!(transition.opacity, 0.0);
        transition.advance(Some(first), 1.1);
        assert!(transition.opacity > 0.8 && transition.opacity < 1.0);
        transition.advance(Some(first), 1.21);
        assert_eq!(transition.opacity, 1.0);
        assert!(!transition.is_animating());

        transition.advance(Some(second), 2.0);
        assert_eq!(transition.position, first);
        transition.advance(Some(second), 2.1);
        assert!(transition.position.x > first.x && transition.position.x < second.x);
        let midway = transition.position;
        transition.advance(Some(first), 2.1);
        assert_eq!(transition.position, midway);
        transition.advance(Some(first), 2.5);
        assert_eq!(transition.position, first);
        assert!(!transition.is_animating());

        transition.advance(None, 3.0);
        transition.advance(None, 3.1);
        assert!(transition.opacity > 0.0 && transition.opacity < 0.2);
        transition.advance(None, 3.21);
        assert_eq!(transition.opacity, 0.0);
        assert!(!transition.is_animating());
        transition.advance(Some(second), 4.0);
        assert_eq!(transition.position, second);
        assert_eq!(transition.opacity, 0.0);
    }
}
