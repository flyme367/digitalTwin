use std::ops::Range;

use egui::{
    Color32, FontId, Pos2, Rect, Stroke, StrokeKind, TextFormat, pos2, text::LayoutJob, vec2,
};

use crate::{ChartLayout, chart_generated::CategoryPlaybackMode, model::CategoryStyle};

use super::{
    View,
    axes::{CategoryWindow, formatted_axis_number},
    color, short, style,
};

pub(super) struct Playback {
    pub rows: Range<usize>,
    pub window: CategoryWindow,
    /// Absolute row index, including rows outside the visible window.
    pub active: Option<usize>,
    pub reveal: f64,
    pub carousel_highlight: Option<CarouselHighlight>,
    pub wrap_progress: Option<f32>,
}

#[derive(Clone, Debug, Default)]
pub(super) struct PauseClock {
    paused_at: Option<f64>,
    paused_duration: f64,
    last_elapsed: Option<f64>,
}

impl PauseClock {
    pub fn elapsed(&mut self, elapsed: f64, enabled: bool, hovered: bool) -> f64 {
        if !enabled || self.last_elapsed.is_some_and(|last| elapsed < last) {
            *self = Self::default();
        }
        self.last_elapsed = Some(elapsed);
        if !enabled {
            return elapsed;
        }
        if hovered {
            let paused_at = *self.paused_at.get_or_insert(elapsed);
            (paused_at - self.paused_duration).max(0.0)
        } else {
            if let Some(paused_at) = self.paused_at.take() {
                self.paused_duration += (elapsed - paused_at).max(0.0);
            }
            (elapsed - self.paused_duration).max(0.0)
        }
    }
}

pub(super) struct CarouselHighlight {
    active: usize,
    previous: Option<usize>,
    progress: f32,
}

impl CarouselHighlight {
    pub fn weight(&self, row: usize) -> f32 {
        if row == self.active {
            self.progress
        } else if self.previous == Some(row) {
            1.0 - self.progress
        } else {
            0.0
        }
    }
}

pub(super) fn highlight_progress(elapsed: f64) -> f32 {
    if !elapsed.is_finite() {
        return if elapsed.is_nan() || elapsed.is_sign_negative() {
            0.0
        } else {
            1.0
        };
    }
    let fraction = (elapsed / 0.2).clamp(0.0, 1.0) as f32;
    1.0 - (1.0 - fraction).powi(3)
}

/// Scatter charts scroll between overlapping windows instead of revealing rows.
pub(super) struct ScatterPlayback {
    pub current: usize,
    pub next: usize,
    pub visible: usize,
    pub progress: f32,
}

impl ScatterPlayback {
    pub fn new(
        options: Option<&CategoryStyle>,
        count: usize,
        visible: usize,
        elapsed: Option<f64>,
    ) -> Self {
        let visible = visible.min(count);
        let mut result = Self {
            current: 0,
            next: 0,
            visible,
            progress: 0.0,
        };
        let (Some(options), Some(elapsed)) = (options, elapsed) else {
            return result;
        };
        if visible == 0
            || count <= visible
            || options.playback != CategoryPlaybackMode::Scroll
            || !elapsed.is_finite()
            || !options.delay.is_finite()
            || !options.scroll_duration.is_finite()
            || options.scroll_duration <= 0.0
            || !options.scroll_hold.is_finite()
            || options.scroll_hold < 0.0
        {
            return result;
        }
        let elapsed = elapsed - options.delay;
        if elapsed <= 0.0 {
            return result;
        }
        let windows = count - visible + 1;
        let step = options.scroll_hold + options.scroll_duration;
        let duration = step * windows as f64;
        if !duration.is_finite() || duration <= 0.0 {
            return result;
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
        if phase >= duration {
            if !options.looping {
                result.current = windows - 1;
                result.next = result.current;
            }
            return result;
        }
        result.current = ((phase / step) as usize).min(windows - 1);
        result.next = if result.current + 1 < windows {
            result.current + 1
        } else if options.looping {
            0
        } else {
            result.current
        };
        if result.current != result.next {
            result.progress = ((phase - result.current as f64 * step - options.scroll_hold)
                / options.scroll_duration)
                .clamp(0.0, 1.0) as f32;
        }
        result
    }

    pub fn label_start(&self) -> usize {
        if self.progress > 0.0 {
            self.next
        } else {
            self.current
        }
    }

    /// Return the horizontal position and growth factor for an absolute row index.
    pub fn point(&self, index: usize) -> Option<(f32, f32)> {
        let slot = |start: usize| {
            (start..start + self.visible)
                .contains(&index)
                .then(|| (index - start) as f32 + 0.5)
        };
        let current = slot(self.current);
        let next = slot(self.next);
        let (x, growth) = match (current, next) {
            (Some(from), Some(to)) => (egui::lerp(from..=to, self.progress), 1.0),
            (Some(from), None) => (from, 1.0 - self.progress),
            (None, Some(to)) => (to, self.progress),
            (None, None) => return None,
        };
        (growth > 0.0).then_some((x / self.visible as f32, growth))
    }
}

impl Playback {
    pub fn offset_rows(mut self, offset: usize) -> Self {
        self.rows = self.rows.start + offset..self.rows.end + offset;
        self.active = self.active.map(|row| row + offset);
        if let Some(highlight) = &mut self.carousel_highlight {
            highlight.active += offset;
            highlight.previous = highlight.previous.map(|row| row + offset);
        }
        self
    }

    pub fn new(
        options: &CategoryStyle,
        count: usize,
        window: CategoryWindow,
        elapsed: Option<f64>,
    ) -> Self {
        Self::with_window_cycle(options, count, window, elapsed, false)
    }

    /// Scroll through each complete visible window once before looping.
    pub fn windowed(
        options: &CategoryStyle,
        count: usize,
        window: CategoryWindow,
        elapsed: Option<f64>,
    ) -> Self {
        Self::with_window_cycle(options, count, window, elapsed, true)
    }

    fn with_window_cycle(
        options: &CategoryStyle,
        count: usize,
        window: CategoryWindow,
        elapsed: Option<f64>,
        window_cycle: bool,
    ) -> Self {
        let visible = window.slots;
        let mut playback = Self {
            rows: 0..visible,
            window,
            active: None,
            reveal: 1.0,
            carousel_highlight: None,
            wrap_progress: None,
        };
        let Some(elapsed) = elapsed.filter(|e| visible > 0 && e.is_finite()) else {
            return playback;
        };
        if !options.delay.is_finite() {
            playback.reveal = 0.0;
            return playback;
        }

        let scroll = options.playback == CategoryPlaybackMode::Scroll;
        let moves_window = options.playback != CategoryPlaybackMode::CarouselCurrent;
        let step = if scroll {
            if !options.scroll_hold.is_finite()
                || options.scroll_hold < 0.0
                || !options.scroll_duration.is_finite()
                || options.scroll_duration <= 0.0
            {
                return playback;
            }
            options.scroll_hold + options.scroll_duration
        } else {
            if !options.row_hold.is_finite() || options.row_hold <= 0.0 {
                return playback;
            }
            options.row_hold
        };
        let steps = if scroll && window_cycle && count > visible {
            count - visible + 1
        } else if moves_window {
            count
        } else {
            visible
        };
        let duration = step * steps as f64;
        if !duration.is_finite() || duration <= 0.0 {
            return playback;
        }
        let elapsed = elapsed - options.delay;
        if elapsed < 0.0 {
            playback.reveal = 0.0;
            return playback;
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
        if !(0.0..duration).contains(&phase) {
            if scroll && window_cycle && !options.looping && count > visible {
                playback.rows = count - visible..count;
            }
            return playback;
        }

        let active = ((phase / step) as usize).min(steps - 1);
        playback.active = Some(active);
        let step_elapsed = phase - active as f64 * step;
        if scroll {
            playback.reveal = (step_elapsed / options.scroll_duration).clamp(0.0, 1.0);
        } else {
            let previous = active.checked_sub(1).or_else(|| {
                (options.looping && options.loop_interval == 0.0 && elapsed >= duration)
                    .then_some(steps - 1)
            });
            playback.carousel_highlight = Some(CarouselHighlight {
                active,
                previous,
                progress: if previous == Some(active) {
                    1.0
                } else {
                    highlight_progress(step_elapsed)
                },
            });
        }
        if !moves_window || count <= visible {
            return playback;
        }

        let offset = if scroll {
            active.min(count - visible)
        } else {
            active / visible * visible
        };
        if scroll
            && window_cycle
            && options.looping
            && loop_interval == 0.0
            && offset + visible == count
            && step_elapsed > options.scroll_hold
        {
            playback.wrap_progress = Some(
                ((step_elapsed - options.scroll_hold) / options.scroll_duration).clamp(0.0, 1.0)
                    as f32,
            );
        }
        let shift = if scroll && offset + visible < count {
            ((step_elapsed - options.scroll_hold) / options.scroll_duration).clamp(0.0, 1.0) as f32
        } else {
            0.0
        };
        let end = (offset + visible + usize::from(shift > 0.0)).min(count);
        playback.rows = offset..end;
        playback.window = if scroll {
            playback.window.shifted(shift)
        } else {
            playback.window.resized(playback.rows.len())
        };
        playback
    }

    pub fn row_reveal(&self, row: usize) -> f64 {
        if let Some(active) = self.active {
            match row.cmp(&active) {
                std::cmp::Ordering::Less => 1.0,
                std::cmp::Ordering::Equal => self.reveal,
                std::cmp::Ordering::Greater => 0.0,
            }
        } else {
            self.reveal
        }
    }
}

pub(super) struct Focus {
    pub row: usize,
    pub band: Rect,
    center: f32,
    bounds: Rect,
    horizontal: bool,
}

fn stream_pointer_label(label: &str) -> String {
    let normalized = label.replace(['/', 'T', ' '], "-");
    let mut parts = normalized.splitn(4, '-');
    let Some((year, month, day)) = parts
        .next()
        .and_then(|value| value.parse::<u32>().ok())
        .zip(parts.next().and_then(|value| value.parse::<u32>().ok()))
        .zip(parts.next().and_then(|value| value.parse::<u32>().ok()))
        .map(|((year, month), day)| (year, month, day))
    else {
        return short(label, 24);
    };
    let time = parts.next().unwrap_or("00:00:00");
    format!("{year:04}-{month:02}-{day:02} {time}")
}

impl Focus {
    pub fn new(
        view: &View<'_>,
        bounds: Rect,
        playback: &Playback,
        options: &CategoryStyle,
        horizontal: bool,
    ) -> Option<Self> {
        if !view.chart.style.tooltip || playback.rows.is_empty() {
            return None;
        }
        let (start, span) = if horizontal {
            (bounds.top(), bounds.height())
        } else {
            (bounds.left(), bounds.width())
        };
        let row = if let Some(pointer) = view.pointer {
            if !options.axis_trigger || !bounds.contains(pointer) {
                return None;
            }
            let position = if horizontal { pointer.y } else { pointer.x };
            let relative = playback.window.nearest((position - start) / span);
            playback.rows.start + relative.min(playback.rows.len() - 1)
        } else {
            playback.active?
        };
        let center = start + span * playback.window.fraction(row - playback.rows.start);
        let half = span * playback.window.spacing() * 0.5;
        let band = if horizontal {
            Rect::from_min_max(
                pos2(bounds.left(), center - half),
                pos2(bounds.right(), center + half),
            )
        } else {
            Rect::from_min_max(
                pos2(center - half, bounds.top()),
                pos2(center + half, bounds.bottom()),
            )
        }
        .intersect(bounds);
        Some(Self {
            row,
            band,
            center,
            bounds,
            horizontal,
        })
    }

    pub fn shade(&self, view: &View<'_>, options: &CategoryStyle) {
        if self.band.is_positive() && options.shadow_color != 0 {
            #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
            let canvas_shadow = view.chart.style.grouped_column_layout
                || view.chart.layout == ChartLayout::StackedBars
                || matches!(
                    view.chart.layout,
                    ChartLayout::Columns3d | ChartLayout::StackedColumns3d
                );
            #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
            let gamma = canvas_shadow && crate::compositing::begin_gamma(&view.painter);
            #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
            let fill = if canvas_shadow {
                let opacity = if gamma {
                    0.55
                } else {
                    crate::compositing::area_gradient_opacity_factor(&view.painter)
                };
                color(options.shadow_color).gamma_multiply(opacity)
            } else {
                color(options.shadow_color)
            };
            #[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
            let fill = color(options.shadow_color);
            view.painter.rect_filled(self.band, 0, fill);
            #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
            if gamma {
                crate::compositing::end_gamma(&view.painter);
            }
        }
    }

    fn anchor(&self, view: &View<'_>) -> Pos2 {
        view.pointer
            .unwrap_or_else(|| {
                if self.horizontal {
                    pos2(self.bounds.center().x, self.center)
                } else {
                    pos2(self.center, self.bounds.top() + self.bounds.height() * 0.25)
                }
            })
            .clamp(self.bounds.min, self.bounds.max)
    }

    pub fn guides(&self, view: &View<'_>, options: &CategoryStyle) {
        let bounds = self.bounds;
        let anchor = self.anchor(view);
        let clipped = view.painter.with_clip_rect(bounds);
        let stroke = Stroke::new(
            options.pointer_width * view.scale,
            color(options.pointer_color),
        );
        let x = if self.horizontal {
            anchor.x
        } else {
            self.center
        };
        let y = if self.horizontal {
            self.center
        } else {
            anchor.y
        };
        for (enabled, path) in [
            (
                options.vertical_pointer,
                [pos2(x, bounds.top()), pos2(x, bounds.bottom())],
            ),
            (
                options.horizontal_pointer,
                [pos2(bounds.left(), y), pos2(bounds.right(), y)],
            ),
        ] {
            if enabled {
                style::path(
                    &clipped,
                    path.to_vec(),
                    stroke,
                    options.pointer_style,
                    4.0 * view.scale,
                );
            }
        }
        let s = &view.chart.style;
        if s.tooltip_pointer_label {
            let ext = s.ext();
            let decor = ext.tooltip_pointer_label_decorations;
            let label_font = style::label_font(
                &view.painter,
                (s.tooltip_pointer_label_size * view.scale).max(8.0),
                ext.tooltip_pointer_label_font,
            );
            let label_ink = style::color_or(s.tooltip_pointer_label_color, view.theme_ink());
            let label_bg = style::color_or(
                s.tooltip_pointer_label_bg,
                style::color_or(options.pointer_color, Color32::from_rgb(38, 52, 72)),
            );
            let pad = vec2(6.0, 2.5) * view.scale;
            if options.vertical_pointer
                && let Some(row) = view.chart.rows.get(self.row)
            {
                let pill_text = if view.chart.layout == ChartLayout::Stream {
                    stream_pointer_label(&row.label)
                } else {
                    short(&row.label, 24)
                };
                let mut job = egui::text::LayoutJob::default();
                job.append(
                    &pill_text,
                    0.0,
                    style::decorated_text_format(label_font.clone(), label_ink, decor),
                );
                let galley = view.painter.layout_job(job);
                let pill_size = galley.size() + pad * 2.0;
                let px = (x - pill_size.x * 0.5).clamp(
                    bounds.left(),
                    (bounds.right() - pill_size.x).max(bounds.left()),
                );
                let y = if view.chart.layout == ChartLayout::Stream {
                    bounds.bottom()
                } else {
                    bounds.bottom() - pill_size.y
                };
                let pill = Rect::from_min_size(pos2(px, y), pill_size);
                view.painter.rect_filled(pill, 3.0 * view.scale, label_bg);
                view.painter
                    .galley(pill.min + pad, galley.clone(), label_ink);
                if (decor & 1) != 0 {
                    view.painter.galley(
                        pill.min + pad + vec2(0.45 * view.scale, 0.0),
                        galley,
                        label_ink,
                    );
                }
            }
            if options.horizontal_pointer
                && let Some(val) = view.chart.rows.get(self.row).and_then(|r| r.value(0))
            {
                let text = formatted_axis_number(
                    val,
                    options.tooltip_formats[0],
                    options.tooltip_decimals.or(Some(s.precision)),
                    true,
                    s.label_pad_zeros,
                );
                let mut job = egui::text::LayoutJob::default();
                job.append(
                    &text,
                    0.0,
                    style::decorated_text_format(label_font, label_ink, decor),
                );
                let galley = view.painter.layout_job(job);
                let pill_size = galley.size() + pad * 2.0;
                let py = (y - pill_size.y * 0.5).clamp(
                    bounds.top(),
                    (bounds.bottom() - pill_size.y).max(bounds.top()),
                );
                let pill = Rect::from_min_size(pos2(bounds.left(), py), pill_size);
                view.painter.rect_filled(pill, 3.0 * view.scale, label_bg);
                view.painter
                    .galley(pill.min + pad, galley.clone(), label_ink);
                if (decor & 1) != 0 {
                    view.painter.galley(
                        pill.min + pad + vec2(0.45 * view.scale, 0.0),
                        galley,
                        label_ink,
                    );
                }
            }
        }
    }

    pub fn tooltip(
        &self,
        view: &mut View<'_>,
        options: &CategoryStyle,
        on_right: impl Fn(usize) -> bool,
        automatic_anchor: Option<Pos2>,
    ) {
        let row = &view.chart.rows[self.row];
        let s = &view.chart.style;
        let range = matches!(
            view.chart.layout,
            ChartLayout::RangeArea | ChartLayout::RangeBars | ChartLayout::RangeColumns
        );
        let decimals = options.tooltip_decimals.unwrap_or(s.precision);
        let number = |value, right| {
            let digits = if right {
                options.tooltip_right_decimals
            } else {
                decimals
            };
            formatted_axis_number(
                value,
                options.tooltip_formats[usize::from(right)],
                Some(digits),
                true,
                s.label_pad_zeros,
            )
        };
        let mut entries_with_axes = if view.chart.layout == ChartLayout::RangeArea {
            let mut list = Vec::new();
            if view.active(0) {
                if let Some((low, high)) = row.value(0).zip(row.value(1)) {
                    list.push((
                        (
                            "区间".to_owned(),
                            format!("{}-{}", number(low, false), number(high, false)),
                            super::style::color_or(s.interval_color, view.series_color(0)),
                        ),
                        false,
                    ));
                }
                if s.range_area_center_value
                    && let Some(value) = row.value(2)
                {
                    let name = view
                        .chart
                        .series
                        .first()
                        .map_or("实际值", |series| series.label.as_str());
                    list.push((
                        (short(name, 38), number(value, false), view.series_color(0)),
                        false,
                    ));
                }
            }
            list
        } else if range {
            row.value(0)
                .zip(row.value(1))
                .filter(|_| view.active(0))
                .map(|(low, high)| {
                    (
                        (
                            short(&row.label, 38),
                            format!("{}-{}", number(low, false), number(high, false)),
                            if s.palette_cycle || row.color != 0 {
                                view.row_color(row, self.row)
                            } else {
                                view.series_color(0)
                            },
                        ),
                        false,
                    )
                })
                .into_iter()
                .collect()
        } else if view.chart.layout == ChartLayout::Waterfall {
            row.value(0)
                .filter(|_| view.active(0))
                .map(|value| {
                    let tint = if row.is_total {
                        view.waterfall_total_color()
                    } else if s.palette_cycle || row.color != 0 {
                        view.row_color(row, self.row)
                    } else {
                        view.series_color(0)
                    };
                    ((short(&row.label, 38), number(value, false), tint), false)
                })
                .into_iter()
                .collect()
        } else {
            (0..view.series())
                .filter(|&series| view.active(series))
                .filter_map(|series| {
                    let value = row.value(series)?;
                    let normalized = view.chart.layout == ChartLayout::PercentBars
                        || view.chart.layout == ChartLayout::PercentColumns
                            && s.grouped_column_layout;
                    let value = if normalized {
                        let active_series = (0..view.series())
                            .filter(|&index| view.active(index))
                            .collect::<Vec<_>>();
                        let total = super::percent_denominator(
                            s,
                            &view.chart.rows[..view.row_count()],
                            self.row,
                            &active_series,
                        );
                        value / total
                    } else {
                        value
                    };
                    let name = view
                        .chart
                        .series
                        .get(series)
                        .map_or("", |entry| entry.label.as_str());
                    let is_right = on_right(series);
                    Some((
                        (
                            short(name, 38),
                            number(value, is_right),
                            view.series_color(series),
                        ),
                        is_right,
                    ))
                })
                .collect::<Vec<_>>()
        };
        if matches!(
            view.chart.layout,
            ChartLayout::StackedBars | ChartLayout::StackedColumns | ChartLayout::DualStacked
        ) || view.chart.layout == ChartLayout::StackedArea && !s.stream_gradient_demo
        {
            entries_with_axes.reverse();
        }
        let mut entries = Vec::with_capacity(entries_with_axes.len());
        let mut right_flags = Vec::with_capacity(entries_with_axes.len());
        for (entry, is_right) in entries_with_axes {
            entries.push(entry);
            right_flags.push(is_right);
        }
        let anchor = if view.pointer.is_some() {
            self.anchor(view)
        } else {
            automatic_anchor.unwrap_or_else(|| self.anchor(view))
        };
        paint_tooltip_with_axes(view, options, anchor, &row.label, entries, &right_flags);
    }
}

pub(super) fn paint_tooltip(
    view: &mut View<'_>,
    options: &CategoryStyle,
    anchor: Pos2,
    title: &str,
    entries: Vec<(String, String, Color32)>,
) {
    paint_tooltip_with_axes(view, options, anchor, title, entries, &[]);
}

pub(super) fn paint_tooltip_with_axes(
    view: &mut View<'_>,
    options: &CategoryStyle,
    anchor: Pos2,
    title: &str,
    entries: Vec<(String, String, Color32)>,
    right_flags: &[bool],
) {
    if entries.is_empty() {
        return;
    }
    let s = &view.chart.style;
    let cartesian_tooltip = matches!(
        view.chart.layout,
        ChartLayout::Line
            | ChartLayout::Area
            | ChartLayout::Rain
            | ChartLayout::Pictorial
            | ChartLayout::Bars
            | ChartLayout::StackedBars
            | ChartLayout::PercentBars
            | ChartLayout::RangeBars
            | ChartLayout::DualColumns
            | ChartLayout::DualStacked
            | ChartLayout::Columns3d
            | ChartLayout::StackedColumns3d
            | ChartLayout::RangeColumns
            | ChartLayout::Waterfall
            | ChartLayout::Histogram
            | ChartLayout::RadialBars
            | ChartLayout::RangeArea
            | ChartLayout::Stream
            | ChartLayout::Pie
            | ChartLayout::Donut
            | ChartLayout::Rose
            | ChartLayout::RoseDonut
            | ChartLayout::Jade
            | ChartLayout::Gantt
            | ChartLayout::Path
            | ChartLayout::BoxPlot
            | ChartLayout::Radar
            | ChartLayout::Funnel
            | ChartLayout::CompareFunnel
            | ChartLayout::SymmetricFunnel
            | ChartLayout::Waffle
            | ChartLayout::Treemap
    ) || view.chart.layout == ChartLayout::StackedArea
        && !s.stream_gradient_demo
        || s.grouped_column_layout;
    let font = FontId::proportional(options.tooltip_font_size * view.scale);
    let name_font = if matches!(
        view.chart.layout,
        ChartLayout::Funnel
            | ChartLayout::CompareFunnel
            | ChartLayout::SymmetricFunnel
            | ChartLayout::Waffle
            | ChartLayout::Treemap
    ) {
        FontId::proportional(s.tooltip_field_name_size * view.scale)
    } else {
        font.clone()
    };
    let (ink, fill) = view.theme_tooltip_colors();
    let name_color = if options.tooltip_name_color == 0 {
        view.theme_muted_ink()
    } else {
        color(options.tooltip_name_color)
    };
    let ext = s.ext();
    let mut rendered_unit = false;
    let unit_font = FontId::proportional((ext.tooltip_unit_size * view.scale).max(1.0));
    let unit_color = super::style::color_or(ext.tooltip_unit_color, name_color);
    let mut scratch = String::with_capacity(48);
    let entries: Vec<_> = entries
        .into_iter()
        .enumerate()
        .map(|(idx, (mut name, value, tint))| {
            let mut job = LayoutJob::default();
            if !name.is_empty() {
                name.push('：');
                job.append(
                    &name,
                    0.0,
                    TextFormat::simple(name_font.clone(), name_color),
                );
            }
            let value_gap = if cartesian_tooltip {
                4.5 * view.scale
            } else {
                0.0
            };
            job.append(&value, value_gap, TextFormat::simple(font.clone(), ink));
            if ext.tooltip_show_unit {
                let is_right = right_flags.get(idx).copied().unwrap_or(false);
                let unit = if is_right && !ext.tooltip_right_unit.is_empty() {
                    ext.tooltip_right_unit.as_str()
                } else {
                    ext.tooltip_unit.as_str()
                };
                if !unit.is_empty() {
                    rendered_unit = true;
                    scratch.clear();
                    scratch.push(' ');
                    scratch.push_str(unit);
                    job.append(
                        &scratch,
                        0.0,
                        TextFormat::simple(unit_font.clone(), unit_color),
                    );
                }
            }
            (view.painter.layout_job(job), tint)
        })
        .collect();
    view.hit = None;
    let title = options
        .tooltip_title
        .then(|| view.painter.layout_no_wrap(short(title, 38), font, ink));
    let pad = vec2(options.tooltip_padding[0], options.tooltip_padding[1]) * view.scale;
    // Path tooltips contain field names and values, even when the reference's
    // generic "show icon" switch is enabled.
    let show_icon = options.tooltip_icon && view.chart.layout != ChartLayout::Path;
    let icon = if show_icon {
        (if cartesian_tooltip { 14.0 } else { 10.0 }) * view.scale
    } else {
        0.0
    };
    let gap = if cartesian_tooltip {
        0.0
    } else {
        3.0 * view.scale
    };
    let title_width = title.as_ref().map_or(0.0, |title| title.size().x);
    let title_height = title
        .as_ref()
        .map_or(0.0, |title| title.size().y + 7.0 * view.scale);
    // The reference keeps space for a hidden unit, even when no unit is shown.
    let unit_space = if !rendered_unit
        && cartesian_tooltip
        && !matches!(
            view.chart.layout,
            ChartLayout::RangeBars
                | ChartLayout::RangeColumns
                | ChartLayout::Waterfall
                | ChartLayout::Histogram
                | ChartLayout::RadialBars
                | ChartLayout::RangeArea
                | ChartLayout::Columns3d
                | ChartLayout::StackedColumns3d
                | ChartLayout::Pie
                | ChartLayout::Donut
                | ChartLayout::Rose
                | ChartLayout::RoseDonut
                | ChartLayout::Jade
                | ChartLayout::Gantt
                | ChartLayout::Path
                | ChartLayout::BoxPlot
                | ChartLayout::Funnel
                | ChartLayout::CompareFunnel
                | ChartLayout::SymmetricFunnel
                | ChartLayout::Waffle
                | ChartLayout::Treemap
        ) {
        options.tooltip_font_size * 1.45 * view.scale
    } else {
        0.0
    };
    let row_height = |text: &egui::Galley| {
        if cartesian_tooltip {
            text.size()
                .y
                .max(options.tooltip_font_size * 1.5 * view.scale)
        } else {
            text.size().y
        }
    };
    let widths = entries
        .iter()
        .map(|(text, _)| text.size().x + icon + unit_space);
    let height: f32 = entries.iter().map(|(text, _)| row_height(text)).sum();
    let size = (vec2(
        widths.fold(title_width, f32::max),
        title_height + height + gap * entries.len().saturating_sub(1) as f32,
    ) + 2.0 * pad)
        .min(view.rect.size());
    let offset = if cartesian_tooltip { 20.0 } else { 12.0 };
    let flip_at_edge = view.chart.dual_axis().is_some()
        || matches!(
            view.chart.layout,
            ChartLayout::Line
                | ChartLayout::Area
                | ChartLayout::RangeArea
                | ChartLayout::RangeColumns
                | ChartLayout::Bars
                | ChartLayout::StackedBars
                | ChartLayout::PercentBars
                | ChartLayout::RangeBars
                | ChartLayout::Path
                | ChartLayout::Treemap
                | ChartLayout::Columns3d
                | ChartLayout::StackedColumns3d
        )
        || s.grouped_column_layout
        || view.chart.layout == ChartLayout::StackedArea && !s.stream_gradient_demo;
    let mut horizontal_offset = offset * view.scale;
    if flip_at_edge && anchor.x + horizontal_offset + size.x > view.rect.right() {
        horizontal_offset = -size.x - horizontal_offset;
    }
    let vertical_offset =
        if flip_at_edge && anchor.y + offset * view.scale + size.y > view.rect.bottom() {
            -size.y - offset * view.scale
        } else {
            offset * view.scale
        };
    let origin = if ext.tooltip_position_center {
        anchor - size * 0.5
    } else {
        match (view.chart.layout, view.pointer.is_none()) {
            (ChartLayout::Jade, true) => anchor + vec2(-size.x * 0.5, 10.0 * view.scale),
            (ChartLayout::Waterfall, true) => {
                anchor + vec2(offset * view.scale, -size.y - 4.0 * view.scale)
            }
            _ => anchor + vec2(horizontal_offset, vertical_offset),
        }
    }
    .clamp(view.rect.min, (view.rect.max - size).max(view.rect.min));
    let rect = Rect::from_min_size(origin, size);
    let radius = options.tooltip_radius * view.scale;
    style::paint_tooltip_backdrop_and_shadow(
        &view.painter,
        rect,
        radius,
        s,
        view.backdrop_is_light(),
        view.scale,
    );
    let border_col = if view.is_light() {
        Color32::from_rgb(203, 213, 225)
    } else {
        Color32::from_rgb(76, 113, 146)
    };
    view.painter.rect_filled(rect, radius, fill);
    style::paint_tooltip_frost_overlay(
        &view.painter,
        rect,
        radius,
        s,
        view.backdrop_is_light(),
        view.scale,
    );
    if !cartesian_tooltip {
        view.painter.rect_stroke(
            rect,
            radius,
            Stroke::new(view.scale, border_col),
            StrokeKind::Inside,
        );
    }
    let text = view.painter.with_clip_rect(rect);
    if let Some(title) = title {
        text.galley(origin + pad, title, ink);
    }
    let mut cursor = origin + pad + vec2(0.0, title_height);
    for (detail, dot_color) in entries {
        let height = row_height(&detail);
        if show_icon {
            let radius = (if cartesian_tooltip { 5.0 } else { 3.0 }) * view.scale;
            text.circle_filled(cursor + vec2(radius, height / 2.0), radius, dot_color);
        }
        let top = (height - detail.size().y) * 0.5;
        text.galley(cursor + vec2(icon, top), detail, ink);
        cursor.y += height + gap;
    }
}

#[cfg(test)]
mod tests {
    use crate::chart_generated::{CategoryOptions, CategoryOptionsArgs};

    use super::{CategoryPlaybackMode, CategoryStyle, CategoryWindow, Playback, ScatterPlayback};

    #[test]
    fn category_timeline_covers_delay_loop_gap_and_sliding_window() {
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let options = CategoryOptions::create(
            &mut builder,
            &CategoryOptionsArgs {
                loop_: true,
                loop_interval: 2.0,
                ..Default::default()
            },
        );
        builder.finish(options, None);
        let options = flatbuffers::root::<CategoryOptions<'_>>(builder.finished_data())
            .expect("valid playback options");
        let mut style = CategoryStyle::from_wire(options);
        for (elapsed, expected) in [
            (None, None),
            (Some(0.8), None),
            (Some(1.0), Some(0)),
            (Some(3.0), Some(1)),
            (Some(9.0), Some(4)),
            (Some(11.0), None),
            (Some(13.0), Some(0)),
        ] {
            let playback = Playback::new(&style, 5, CategoryWindow::new(5, true), elapsed);
            assert_eq!(playback.active, expected);
            assert_eq!(playback.rows, 0..5);
        }
        let highlight = Playback::new(&style, 5, CategoryWindow::new(5, true), Some(3.1))
            .carousel_highlight
            .expect("second carousel row");
        assert!((highlight.weight(0) - 0.125).abs() < f32::EPSILON);
        assert!((highlight.weight(1) - 0.875).abs() < f32::EPSILON);
        let settled = Playback::new(&style, 5, CategoryWindow::new(5, true), Some(3.4))
            .carousel_highlight
            .expect("settled carousel row");
        assert_eq!(settled.weight(0), 0.0);
        assert_eq!(settled.weight(1), 1.0);
        style.playback = CategoryPlaybackMode::CarouselAll;
        let playback = Playback::new(&style, 5, CategoryWindow::new(2, true), Some(9.0));
        assert_eq!(playback.active, Some(4));
        assert_eq!(playback.rows, 4..5);

        style.playback = CategoryPlaybackMode::Scroll;
        let playback = Playback::new(&style, 5, CategoryWindow::new(3, true), Some(3.25));
        assert_eq!(playback.rows, 0..4);
        assert_eq!(playback.window.slots, 3);
        assert!((playback.window.shift - 0.5).abs() < f32::EPSILON);
        let playback = Playback::new(&style, 5, CategoryWindow::new(3, true), Some(3.5));
        assert_eq!(playback.rows, 1..4);
        assert_eq!(playback.active, Some(1));
        assert!((playback.reveal).abs() < f64::EPSILON);
        assert!((playback.row_reveal(0) - 1.0).abs() < f64::EPSILON);
        assert!((playback.row_reveal(2)).abs() < f64::EPSILON);

        let playback = Playback::new(&style, 5, CategoryWindow::new(3, false), Some(3.25));
        assert_eq!(playback.rows, 0..4);
        assert!((playback.window.fraction(1) - 0.25).abs() < f32::EPSILON);
        assert_eq!(playback.window.nearest(0.26), 1);
    }

    #[test]
    fn windowed_scroll_loops_after_the_last_full_window() {
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let options = CategoryOptions::create(
            &mut builder,
            &CategoryOptionsArgs {
                playback: CategoryPlaybackMode::Scroll,
                delay: 1.0,
                scroll_hold: 2.0,
                scroll_duration: 0.5,
                loop_: true,
                ..Default::default()
            },
        );
        builder.finish(options, None);
        let wire = flatbuffers::root::<CategoryOptions<'_>>(builder.finished_data())
            .expect("valid playback options");
        let mut style = CategoryStyle::from_wire(wire);
        for (elapsed, rows) in [(1.0, 0..6), (3.5, 1..7), (6.0, 2..8), (8.5, 0..6)] {
            let playback =
                Playback::windowed(&style, 8, CategoryWindow::new(6, true), Some(elapsed));
            assert_eq!(playback.rows, rows);
        }
        let before_wrap = Playback::windowed(&style, 8, CategoryWindow::new(6, true), Some(8.0));
        assert!(before_wrap.wrap_progress.is_none());
        let during_wrap = Playback::windowed(&style, 8, CategoryWindow::new(6, true), Some(8.25));
        assert_eq!(during_wrap.wrap_progress, Some(0.5));
        style.looping = false;
        let finished = Playback::windowed(&style, 8, CategoryWindow::new(6, true), Some(12.0));
        assert_eq!(finished.rows, 2..8);
        assert!(finished.wrap_progress.is_none());
    }

    #[test]
    fn scatter_scroll_moves_overlapping_windows_and_wraps() {
        let mut builder = flatbuffers::FlatBufferBuilder::new();
        let options = CategoryOptions::create(
            &mut builder,
            &CategoryOptionsArgs {
                playback: CategoryPlaybackMode::Scroll,
                delay: 1.0,
                scroll_hold: 2.0,
                scroll_duration: 0.5,
                loop_: true,
                loop_interval: 1.0,
                ..Default::default()
            },
        );
        builder.finish(options, None);
        let wire = flatbuffers::root::<CategoryOptions<'_>>(builder.finished_data())
            .expect("valid playback options");
        let mut style = CategoryStyle::from_wire(wire);

        let before = ScatterPlayback::new(Some(&style), 5, 3, Some(0.5));
        assert_eq!((before.current, before.next), (0, 0));
        assert!(before.point(3).is_none());

        let moving = ScatterPlayback::new(Some(&style), 5, 3, Some(3.25));
        assert_eq!((moving.current, moving.next), (0, 1));
        assert!((moving.progress - 0.5).abs() < f32::EPSILON);
        assert!((moving.point(1).expect("shared").0 - 1.0 / 3.0).abs() < 1e-6);
        assert!((moving.point(0).expect("outgoing").1 - 0.5).abs() < f32::EPSILON);
        assert!((moving.point(3).expect("incoming").1 - 0.5).abs() < f32::EPSILON);

        let wrap = ScatterPlayback::new(Some(&style), 5, 3, Some(8.25));
        assert_eq!((wrap.current, wrap.next), (2, 0));
        assert!((wrap.point(2).expect("shared on wrap").0 - 0.5).abs() < 1e-6);
        let gap = ScatterPlayback::new(Some(&style), 5, 3, Some(8.75));
        assert_eq!((gap.current, gap.next), (0, 0));

        style.looping = false;
        let last = ScatterPlayback::new(Some(&style), 5, 3, Some(20.0));
        assert_eq!((last.current, last.next), (2, 2));
        let disabled = ScatterPlayback::new(Some(&style), 5, 3, None);
        assert_eq!((disabled.current, disabled.next), (0, 0));
        let fits = ScatterPlayback::new(Some(&style), 3, 3, Some(3.25));
        assert_eq!((fits.current, fits.next), (0, 0));
    }
}
