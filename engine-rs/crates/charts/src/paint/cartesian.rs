use egui::{
    self, Align2, Color32, FontId, Pos2, Rect, Shape, Stroke, StrokeKind, Vec2, pos2, vec2,
};

use crate::{
    AxisLabelPos, ChartLayout as L, LabelPosition, LegendPosition, LineStyle, PointShape, Row,
    SymbolShape, TopShapeType,
};

use super::{
    Scale, View,
    axes::{
        Axes, CategoryWindow, area_tick_size, axis_line, category, nice_tick_size, rounded,
        rounded_rain,
    },
    bubbles::{Column, Effect},
    category::{Focus, PauseClock, Playback, ScatterPlayback, highlight_progress},
    color, lighter, polygon, quad, short, stream_hover, style,
};

#[derive(Clone, Copy)]
struct Bar {
    series: usize,
    base: f64,
    top: f64,
    label: f64,
}

fn horizontal_reference_scale(groups: &[Vec<Bar>]) -> (Scale, Option<f64>) {
    let values = groups.iter().flatten().flat_map(|bar| [bar.base, bar.top]);
    let raw = Scale::new(values, true, None, None);
    let interval = nice_tick_size(raw, 6.0);
    (rounded(raw, None, None, interval, true), interval)
}

#[derive(Clone, Copy)]
struct DualWindowWrap {
    previous_start: usize,
    progress: f32,
}

struct LinePlacement {
    window: CategoryWindow,
    right: bool,
    wrap: Option<DualWindowWrap>,
}

impl DualWindowWrap {
    fn fraction(self, row: usize, target_slot: usize, window: CategoryWindow) -> f32 {
        let target = window.fraction(target_slot);
        if row < self.previous_start {
            target
        } else {
            let previous = window.fraction(row - self.previous_start);
            egui::lerp(previous..=target, self.progress)
        }
    }
}

#[derive(Clone, Debug, Default)]
pub(super) struct BarHighlight {
    row: Option<usize>,
    previous: Option<usize>,
    changed_at: Option<f64>,
    progress: f32,
}

/// Replays the waterfall bars when the data series is restored from the legend.
#[derive(Clone, Debug, Default)]
pub(super) struct WaterfallLegendTransition {
    active: Option<bool>,
    started_at: Option<f64>,
}

impl WaterfallLegendTransition {
    pub(super) fn advance(&mut self, active: bool, now: f64) -> f32 {
        if self.active.replace(active) == Some(false) && active {
            self.started_at = Some(now);
        }
        if !active {
            self.started_at = None;
            return 0.0;
        }
        let Some(started_at) = self.started_at else {
            return 1.0;
        };
        let elapsed = (now - started_at).clamp(0.0, 1.0);
        if elapsed >= 1.0 {
            self.started_at = None;
            1.0
        } else {
            (1.0 - (1.0 - elapsed).powi(3)) as f32
        }
    }

    pub(super) fn is_animating(&self) -> bool {
        self.started_at.is_some()
    }
}

/// Tracks restored area series and retained series moving to a new value scale.
#[derive(Clone, Debug, Default)]
pub(super) struct AreaLegendTransition {
    hidden: Option<u32>,
    started: [Option<f64>; 32],
    fading: [Option<AreaMarkerFade>; 32],
    last_scale: Option<Scale>,
    scale_movement: Option<AreaScaleMovement>,
}

#[derive(Clone, Copy, Debug)]
struct AreaMarkerFade {
    scale: Scale,
    started_at: f64,
}

#[derive(Clone, Copy, Debug)]
struct AreaScaleMovement {
    from: Scale,
    target: Scale,
    retained: u32,
    previous_hidden: u32,
    started_at: f64,
}

impl AreaScaleMovement {
    fn fraction(self, now: f64) -> f64 {
        let t = ((now - self.started_at) / 0.6).clamp(0.0, 1.0);
        1.0 - (1.0 - t).powi(2)
    }

    fn current_scale(self, now: f64) -> Scale {
        let progress = self.fraction(now);
        let old_span = self.from.max - self.from.min;
        let new_span = self.target.max - self.target.min;
        let slope = (1.0 - progress) / old_span + progress / new_span;
        let offset =
            -(1.0 - progress) * self.from.min / old_span - progress * self.target.min / new_span;
        let min = -offset / slope;
        let max = (1.0 - offset) / slope;
        if min.is_finite() && max.is_finite() && min < max {
            Scale { min, max }
        } else {
            self.target
        }
    }
}

impl AreaLegendTransition {
    pub(super) fn is_animating(&self) -> bool {
        self.started.iter().any(Option::is_some)
            || self.fading.iter().any(Option::is_some)
            || self.scale_movement.is_some()
    }

    fn advance(&mut self, hidden: u32, scale: Option<Scale>, series: usize, now: f64) {
        self.advance_internal(hidden, scale, series, now, false);
    }

    fn advance_stacked(&mut self, hidden: u32, scale: Option<Scale>, series: usize, now: f64) {
        self.advance_internal(hidden, scale, series, now, true);
    }

    fn advance_internal(
        &mut self,
        hidden: u32,
        scale: Option<Scale>,
        series: usize,
        now: f64,
        stacked: bool,
    ) {
        if let Some(previous) = self.hidden {
            for (index, start) in self.started.iter_mut().enumerate() {
                let bit = 1_u32 << index;
                if hidden & bit != 0 {
                    *start = None;
                    if previous & bit == 0 {
                        let scale = self
                            .scale_movement
                            .filter(|movement| movement.retained & bit != 0)
                            .map(|movement| movement.current_scale(now))
                            .or(self.last_scale);
                        self.fading[index] = scale.map(|scale| AreaMarkerFade {
                            scale,
                            started_at: now,
                        });
                    } else if self.fading[index]
                        .is_some_and(|fade| now < fade.started_at || now - fade.started_at >= 0.5)
                    {
                        self.fading[index] = None;
                    }
                } else if previous & bit != 0 {
                    self.fading[index] = None;
                    *start = Some(now);
                } else if start.is_some_and(|at| now < at || now - at >= 1.0) {
                    *start = None;
                }
            }
            if previous != hidden {
                let mask = if series == 0 {
                    0
                } else {
                    u32::MAX >> (32 - series.min(32))
                };
                let retained = !previous & !hidden & mask;
                let from = self
                    .scale_movement
                    .map(|movement| movement.current_scale(now))
                    .or(self.last_scale);
                self.scale_movement = from.zip(scale).and_then(|(from, target)| {
                    (retained != 0 && (stacked || from != target)).then_some(AreaScaleMovement {
                        from,
                        target,
                        retained,
                        previous_hidden: previous,
                        started_at: now,
                    })
                });
            } else if self
                .scale_movement
                .is_some_and(|movement| Some(movement.target) != scale)
            {
                self.scale_movement = None;
            }
        }
        if self
            .scale_movement
            .is_some_and(|movement| now < movement.started_at || now - movement.started_at >= 0.6)
        {
            self.scale_movement = None;
        }
        self.hidden = Some(hidden);
        self.last_scale = scale;
    }

    fn progress(&self, index: usize, now: f64) -> f32 {
        self.started
            .get(index)
            .copied()
            .flatten()
            .map_or(1.0, |at| (now - at).clamp(0.0, 1.0) as f32)
    }

    fn unit(&self, index: usize, value: f64, target: Scale, now: f64) -> f32 {
        let Some(movement) = self.scale_movement.filter(|movement| {
            1_u32
                .checked_shl(index as u32)
                .is_some_and(|bit| movement.retained & bit != 0)
        }) else {
            return target.unit(value);
        };
        let fraction = movement.fraction(now) as f32;
        egui::lerp(movement.from.unit(value)..=target.unit(value), fraction)
    }

    fn stacked_unit(
        &self,
        index: usize,
        row: &Row,
        value: f64,
        base: f64,
        target: Scale,
        now: f64,
    ) -> f32 {
        let Some(movement) = self.scale_movement.filter(|movement| {
            1_u32
                .checked_shl(index as u32)
                .is_some_and(|bit| movement.retained & bit != 0)
        }) else {
            return target.unit(value);
        };
        let Some(own) = row.value(index) else {
            return target.unit(value);
        };
        let previous_base = (0..index)
            .filter(|&earlier| {
                1_u32
                    .checked_shl(earlier as u32)
                    .is_some_and(|bit| movement.previous_hidden & bit == 0)
            })
            .filter_map(|earlier| row.value(earlier))
            .filter(|&earlier| (earlier >= 0.0) == (own >= 0.0))
            .sum::<f64>();
        let old_value = value - base + previous_base;
        let fraction = movement.fraction(now) as f32;
        egui::lerp(movement.from.unit(old_value)..=target.unit(value), fraction)
    }

    fn marker_fade(&self, index: usize, now: f64) -> Option<(Scale, f32)> {
        let fade = self.fading.get(index).copied().flatten()?;
        let opacity = (1.0 - (now - fade.started_at) / 0.5).clamp(0.0, 1.0) as f32;
        (opacity > 0.0).then_some((fade.scale, opacity))
    }
}

#[cfg(test)]
#[test]
fn restored_area_series_reveals_independently_for_one_second() {
    let mut reveal = AreaLegendTransition::default();
    let scale = Some(Scale { min: 0.0, max: 1.0 });
    reveal.advance(0, scale, 1, 0.0);
    reveal.advance(1, None, 1, 1.0);
    assert_eq!(reveal.marker_fade(0, 1.25).unwrap().1, 0.5);
    reveal.advance(0, scale, 1, 2.0);
    assert!(reveal.is_animating());
    assert_eq!(reveal.progress(0, 2.0), 0.0);
    assert_eq!(reveal.progress(1, 2.0), 1.0);
    reveal.advance(0, scale, 1, 2.5);
    assert_eq!(reveal.progress(0, 2.5), 0.5);
    reveal.advance(0, scale, 1, 3.0);
    assert_eq!(reveal.progress(0, 3.0), 1.0);
    assert!(!reveal.is_animating());
    reveal.advance(1, None, 1, 4.0);
    reveal.advance(0, scale, 1, 4.1);
    reveal.advance(1, None, 1, 4.2);
    reveal.advance(1, None, 1, 4.8);
    assert!(!reveal.is_animating());
}

#[cfg(test)]
#[test]
fn retained_area_series_moves_with_the_rescaled_axis_without_jumping_on_reversal() {
    let small = Scale {
        min: 0.0,
        max: 700.0,
    };
    let large = Scale {
        min: 0.0,
        max: 1200.0,
    };
    let mut reveal = AreaLegendTransition::default();
    reveal.advance(1, Some(small), 3, 1.0);
    reveal.advance(0, Some(large), 3, 2.0);
    assert!((reveal.unit(1, 610.0, large, 2.0) - small.unit(610.0)).abs() < 1e-5);
    assert_eq!(reveal.unit(0, 610.0, large, 2.0), large.unit(610.0));
    reveal.advance(0, Some(large), 3, 2.3);
    let midway = reveal.unit(1, 610.0, large, 2.3);
    assert!(midway < small.unit(610.0) && midway > large.unit(610.0));
    reveal.advance(1, Some(small), 3, 2.3);
    assert!((reveal.unit(1, 610.0, small, 2.3) - midway).abs() < 1e-5);
    reveal.advance(1, Some(small), 3, 3.0);
    assert_eq!(reveal.unit(1, 610.0, small, 3.0), small.unit(610.0));
    assert!(!reveal.is_animating());
}

#[cfg(test)]
#[test]
fn retained_stacked_series_moves_from_its_previous_base_and_scale() {
    let row = Row {
        values: vec![Some(1048.0), Some(610.0)],
        ..Default::default()
    };
    let large = Scale {
        min: 0.0,
        max: 1800.0,
    };
    let small = Scale {
        min: 0.0,
        max: 700.0,
    };
    let mut reveal = AreaLegendTransition::default();
    reveal.advance_stacked(0, Some(large), 2, 0.0);
    reveal.advance_stacked(1, Some(small), 2, 1.0);
    assert!(
        (reveal.stacked_unit(1, &row, 610.0, 0.0, small, 1.0) - large.unit(1658.0)).abs() < 1e-5
    );
    let midway = reveal.stacked_unit(1, &row, 610.0, 0.0, small, 1.3);
    assert!(midway < large.unit(1658.0) && midway > small.unit(610.0));
    reveal.advance_stacked(1, Some(small), 2, 1.7);
    assert_eq!(
        reveal.stacked_unit(1, &row, 610.0, 0.0, small, 1.7),
        small.unit(610.0)
    );

    reveal.advance_stacked(0, Some(large), 2, 2.0);
    assert!(
        (reveal.stacked_unit(1, &row, 1658.0, 1048.0, large, 2.0) - small.unit(610.0)).abs() < 1e-5
    );
    assert_eq!(reveal.progress(0, 2.5), 0.5);
}

impl BarHighlight {
    fn advance(&mut self, row: Option<usize>, now: f64) {
        if self.row != row {
            self.previous = self.row;
            self.row = row;
            self.changed_at = self.changed_at.map(|_| now);
        }
        let elapsed = self.changed_at.map_or(0.2, |started| now - started);
        self.progress = highlight_progress(elapsed);
        self.changed_at.get_or_insert(now);
    }

    fn weight(&self, index: usize) -> f32 {
        if self.row == Some(index) {
            self.progress
        } else if self.previous == Some(index) {
            1.0 - self.progress
        } else {
            0.0
        }
    }

    pub(super) fn is_animating(&self) -> bool {
        self.progress < 1.0 && (self.row.is_some() || self.previous.is_some())
    }
}

pub(super) fn bars(
    view: &mut View<'_>,
    highlight: &mut BarHighlight,
    clock: &mut PauseClock,
    waterfall_reveal: f32,
) {
    let layout = view.chart.layout;
    let histogram = layout == L::Histogram;
    let horizontal = matches!(
        layout,
        L::Bars | L::StackedBars | L::PercentBars | L::RangeBars | L::HorizontalBubbles
    );
    let percent = matches!(layout, L::PercentColumns | L::PercentBars);
    let waterfall = layout == L::Waterfall;
    let stacked = percent || matches!(layout, L::StackedColumns | L::StackedBars | L::DualStacked);
    let range = matches!(layout, L::RangeBars | L::RangeColumns);
    let dual = matches!(layout, L::DualColumns | L::DualStacked | L::Rain);
    let line_series = dual.then(|| view.series().saturating_sub(1));
    let rows = &view.chart.rows;
    let available = view.zoom_rows.clone().unwrap_or(0..rows.len());
    let visible = view.row_count().min(available.len());
    let dual_window = view.chart.dual_axis().is_some();
    let category_options = view.chart.style.category_options.as_ref();
    let waterfall_carousel = waterfall
        && category_options.is_some_and(|options| {
            options.playback != crate::chart_generated::CategoryPlaybackMode::Scroll
        });
    let pause_on_hover = layout == L::Bars
        && view.chart.style.horizontal_nearest_ticks
        && view.chart.style.animate
        && category_options.is_some_and(|options| {
            options.playback == crate::chart_generated::CategoryPlaybackMode::Scroll
        })
        || (waterfall_carousel && (view.chart.style.animate || view.chart.style.row_carousel));
    let playback_elapsed = clock.elapsed(view.elapsed, pause_on_hover, view.pointer.is_some());
    let mut playback = category_options.map(|options| {
        let window = CategoryWindow::new(visible, true);
        let elapsed =
            (view.chart.style.animate || view.chart.style.row_carousel).then_some(playback_elapsed);
        if (matches!(layout, L::StackedColumns | L::PercentColumns)
            && view.chart.style.grouped_column_layout)
            || matches!(
                layout,
                L::Bars | L::StackedBars | L::PercentBars | L::RangeBars
            )
            || dual_window
        {
            Playback::windowed(options, available.len(), window, elapsed)
        } else {
            Playback::new(options, available.len(), window, elapsed)
        }
        .offset_rows(available.start)
    });
    let dual_wrap = playback
        .as_ref()
        .filter(|_| dual_window)
        .and_then(|playback| playback.wrap_progress)
        .map(|progress| DualWindowWrap {
            previous_start: available.end - visible,
            progress: 1.0 - (1.0 - progress).powi(3),
        });
    if dual_wrap.is_some()
        && let Some(playback) = playback.as_mut()
    {
        playback.rows = available.start..available.start + visible;
        playback.window = CategoryWindow::new(visible, true);
        playback.active = Some(available.start);
    }
    let shown: Vec<usize> = playback
        .as_ref()
        .map_or(available.start..available.start + visible, |playback| {
            playback.rows.clone()
        })
        .collect();
    if shown.is_empty() {
        return;
    }
    let mut running = 0.0;
    let series: Vec<usize> = (0..view.series())
        .filter(|&i| view.active(i) && Some(i) != line_series)
        .collect();
    let stable_scroll = view.chart.style.animate
        && category_options.is_some_and(|options| {
            options.playback == crate::chart_generated::CategoryPlaybackMode::Scroll
        })
        && available.len() > visible;
    let full_order = stable_scroll.then(|| available.clone().collect::<Vec<_>>());
    let group_rows = full_order.as_deref().unwrap_or(&shown);
    let groups = group_rows
        .iter()
        .map(|&index| {
            let row = &rows[index];
            if range {
                return row
                    .value(0)
                    .zip(row.value(1))
                    .filter(|_| view.active(0))
                    .map(|(base, top)| {
                        vec![Bar {
                            series: 0,
                            base,
                            top,
                            label: top - base,
                        }]
                    })
                    .unwrap_or_default();
            }
            if waterfall {
                let Some(delta) = row.value(0).or(row.waterfall_end) else {
                    return Vec::new();
                };
                let base = row
                    .waterfall_start
                    .unwrap_or(if row.is_total { 0.0 } else { running });
                let top =
                    row.waterfall_end
                        .unwrap_or(if row.is_total { delta } else { base + delta });
                running = top;
                return vec![Bar {
                    series: 0,
                    base,
                    top,
                    label: delta,
                }];
            }
            let total = if percent {
                super::percent_denominator(&view.chart.style, rows, index, &series)
            } else {
                1.0
            };
            let (mut positive, mut negative) = (0.0, 0.0);
            series
                .iter()
                .filter_map(|&i| {
                    let raw = row.value(i).or(row.waterfall_end)?;
                    let value = if percent { 100.0 * raw / total } else { raw };
                    let base = if stacked {
                        let sum = if value >= 0.0 {
                            &mut positive
                        } else {
                            &mut negative
                        };
                        let base = *sum;
                        *sum += value;
                        base
                    } else {
                        0.0
                    };
                    Some(Bar {
                        series: i,
                        base,
                        top: base + value,
                        label: raw,
                    })
                })
                .collect::<Vec<_>>()
        })
        .collect::<Vec<_>>();
    let scale_rows = if stable_scroll && dual_window {
        let moving = playback
            .as_ref()
            .is_some_and(|playback| playback.window.shift > 0.0);
        &shown[usize::from(moving)..]
    } else {
        group_rows
    };
    let scale_groups = if stable_scroll && dual_window {
        let start = scale_rows[0] - available.start;
        &groups[start..start + scale_rows.len()]
    } else {
        &groups
    };
    let values = scale_groups
        .iter()
        .flatten()
        .flat_map(|bar| [bar.base, bar.top]);
    let style = &view.chart.style;
    let mut reference_interval = None;
    let main = if dual && style.reverse_dual {
        rounded(
            Scale::new(values, true, style.right_minimum, style.right_maximum),
            style.right_minimum,
            style.right_maximum,
            style.right_interval,
            style.axis_round_y,
        )
    } else {
        let upper = if percent { Some(100.0) } else { style.maximum };
        let reference_auto = horizontal
            && style.horizontal_nearest_ticks
            && style.axis_round_y
            && style.axis_interval_y.is_none()
            && style.minimum.is_none()
            && upper.is_none();
        let stacked_reference_auto = layout == L::StackedColumns
            && style.grouped_column_layout
            && style.axis_round_y
            && style.axis_interval_y.is_none()
            && style.minimum.is_none()
            && upper.is_none();
        if reference_auto && stable_scroll {
            let start = shown[0] - available.start;
            let current = groups.get(start..start + visible).unwrap_or(scale_groups);
            let (from, from_interval) = horizontal_reference_scale(current);
            let transition = playback.as_ref().and_then(|playback| {
                if playback.window.shift > 0.0 {
                    Some((start + 1, playback.window.shift))
                } else {
                    playback.wrap_progress.map(|progress| (0, progress))
                }
            });
            if let Some((target, progress)) = transition
                && let Some(next) = groups.get(target..target + visible)
            {
                let (to, to_interval) = horizontal_reference_scale(next);
                let amount = f64::from(progress.clamp(0.0, 1.0));
                reference_interval = if amount < 0.5 {
                    from_interval
                } else {
                    to_interval
                };
                Scale {
                    min: from.min + (to.min - from.min) * amount,
                    max: from.max + (to.max - from.max) * amount,
                }
            } else {
                reference_interval = from_interval;
                from
            }
        } else {
            // The reference keeps an automatic axis based on the last series
            // when every stacked-column legend entry is hidden.
            let raw = if stacked_reference_auto && series.is_empty() {
                let last = view.series().saturating_sub(1);
                Scale::new(
                    scale_rows
                        .iter()
                        .filter_map(|&index| rows[index].value(last)),
                    true,
                    style.minimum,
                    upper,
                )
            } else {
                Scale::new(values, true, style.minimum, upper)
            };
            if reference_auto {
                reference_interval = nice_tick_size(raw, 6.0);
            } else if stacked_reference_auto {
                reference_interval = area_tick_size(raw);
            }
            rounded(
                raw,
                style.minimum,
                upper,
                style.axis_interval_y.or(reference_interval),
                style.axis_round_y,
            )
        }
    };
    let line = line_series.map(|series| {
        let (min, max) = if style.reverse_dual {
            (style.minimum, style.maximum)
        } else {
            (style.right_minimum, style.right_maximum)
        };
        let interval = if style.reverse_dual {
            style.axis_interval_y
        } else {
            style.right_interval
        };
        rounded(
            Scale::new(
                scale_rows
                    .iter()
                    .filter_map(|&index| rows[index].value(series)),
                true,
                min,
                max,
            ),
            min,
            max,
            interval,
            style.axis_round_y,
        )
    });
    let (left, right) = if style.reverse_dual {
        (line.unwrap_or(main), Some(main))
    } else {
        (main, line)
    };
    let mut axes = Axes::new(view, left, horizontal, right)
        .percent(percent)
        .value_ticks(reference_interval, true);
    if matches!(layout, L::RangeColumns | L::Waterfall | L::Histogram) {
        let mut defaults = match layout {
            L::Waterfall => [51.0, 31.0, 30.0, 12.0],
            L::Histogram => [51.0, 30.0, 32.0, 36.0],
            _ => [51.0, 28.0, 30.0, 12.0],
        };
        if style.show_y && style.show_y_label {
            defaults[3] += style.y_label_size * 2.65 + style.y_label_offset;
        }
        axes.bounds = style::inset(
            view.rect,
            std::array::from_fn(|i| style.padding[i].unwrap_or(defaults[i]) * view.scale),
        );
    } else if horizontal && style.horizontal_contain_labels {
        let scale = view.scale;
        let label_width = if style.show_y
            && style.show_y_label
            && style.y_label_pos != AxisLabelPos::Above
        {
            let font = FontId::proportional(style.y_label_size * scale);
            let width = shown
                .iter()
                .map(|&index| {
                    view.painter
                        .layout_no_wrap(rows[index].label.clone(), font.clone(), view.foreground)
                        .size()
                        .x
                })
                .fold(0.0_f32, f32::max);
            width + style.y_label_offset * scale
        } else {
            0.0
        };
        let value_width = if style.labels
            && !matches!(
                style.label_position,
                LabelPosition::Inside | LabelPosition::Center
            ) {
            let font = style::label_font(
                &view.painter,
                style.label_font_size * scale,
                style.label_font,
            );
            series.last().map_or(0.0, |&last| {
                shown
                    .iter()
                    .filter_map(|&index| rows[index].value(last))
                    .map(|value| {
                        view.painter
                            .layout_no_wrap(view.value(value), font.clone(), view.foreground)
                            .size()
                            .x
                    })
                    .fold(0.0_f32, f32::max)
            })
        } else {
            0.0
        };
        let legend_space = if style.legend {
            style.legend_font_size * 3.4 * scale
        } else {
            0.0
        };
        let legend_at_top = super::legend::is_top(style.legend_position);
        let top = style.padding[0].unwrap_or(10.0) * scale
            + if legend_at_top { legend_space } else { 0.0 };
        // Above-bar category labels do not need the full value-label gutter.
        let right_label_width = if style.y_label_pos == AxisLabelPos::Above {
            (value_width - style.label_font_size * scale * 0.5).max(0.0)
        } else {
            value_width
        };
        let right = style.padding[1].unwrap_or(10.0) * scale + right_label_width;
        let bottom = style.padding[2].unwrap_or(10.0) * scale
            + if style.show_x && style.show_x_label {
                (style.x_label_size + style.x_label_offset) * scale
            } else {
                0.0
            }
            + if super::legend::is_bottom(style.legend_position) {
                legend_space
            } else {
                0.0
            };
        let left = style.padding[3].unwrap_or(10.0) * scale + label_width;
        axes.bounds = style::inset(view.rect, [top, right, bottom, left]);
    } else if style.grouped_column_layout {
        let top = style.padding[0].unwrap_or(18.0)
            + if style.padding[0].is_some() { 6.0 } else { 0.0 }
            + if style.legend && super::legend::is_top(style.legend_position) {
                style.legend_font_size * 2.9
            } else {
                0.0
            };
        let right = style.padding[1].unwrap_or(6.0) + 18.0;
        let bottom = style.padding[2].unwrap_or(4.0)
            + if style.show_x && style.show_x_label {
                style.x_label_size
                    * if style.padding[2].is_some() {
                        0.75
                    } else {
                        1.0
                    }
                    + style.x_label_offset
                    + 3.0
            } else {
                0.0
            }
            + if style.legend && super::legend::is_bottom(style.legend_position) {
                style.legend_font_size * 2.9
            } else {
                0.0
            };
        let left = style.padding[3].unwrap_or(6.0)
            + if style.show_y && style.show_y_label {
                style.y_label_size * 2.4 + style.y_label_offset
            } else {
                0.0
            };
        axes.bounds = style::inset(
            view.rect,
            [top, right, bottom, left].map(|edge| edge * view.scale),
        );
    } else if matches!(layout, L::Rain | L::Pictorial)
        || view.chart.dual_axis().is_some()
        || (horizontal && layout != L::HorizontalBubbles)
    {
        let dual_columns = matches!(layout, L::DualColumns | L::DualStacked);
        let defaults = if dual_columns && !style.reverse_dual {
            [20.0, 20.0, 20.0, 40.0]
        } else if dual_columns {
            [18.0, 50.0, 19.0, 34.0]
        } else {
            [18.0, if right.is_some() { 50.0 } else { 10.0 }, 27.0, 34.0]
        };
        let label_space = if dual_columns {
            [
                if style.legend && super::legend::is_top(style.legend_position) {
                    style.legend_font_size * 2.4
                } else {
                    0.0
                },
                if style.padding[1].is_some() && right.is_some() && style.show_right_label {
                    style.right_label_size * 3.4
                } else {
                    0.0
                },
                if style.padding[2].is_some() && style.show_x && style.show_x_label {
                    style.x_label_size * 0.75
                } else {
                    0.0
                },
                if style.padding[3].is_some() && style.show_y && style.show_y_label {
                    style.y_label_size * 1.9
                } else {
                    0.0
                },
            ]
        } else {
            [0.0; 4]
        };
        axes.bounds = style::inset(
            view.rect,
            std::array::from_fn(|i| {
                (style.padding[i].unwrap_or(defaults[i]) + label_space[i]) * view.scale
            }),
        );
    }
    if axes.bounds.width() <= 4.0 || axes.bounds.height() <= 4.0 {
        return;
    }
    let window = playback.as_ref().map_or_else(
        || CategoryWindow::new(shown.len(), true),
        |playback| playback.window,
    );
    if !histogram || !axes.histogram_categories(view, &shown) {
        axes.categories_in_window(view, &shown, right, window);
    }
    let focus = playback
        .as_ref()
        .zip(category_options)
        .and_then(|(playback, options)| {
            let scroll_without_focus = matches!(
                layout,
                L::RangeColumns | L::Bars | L::StackedBars | L::PercentBars | L::RangeBars
            ) || view.chart.dual_axis().is_some()
                || (matches!(layout, L::StackedColumns | L::PercentColumns)
                    && style.grouped_column_layout);
            if scroll_without_focus
                && options.playback == crate::chart_generated::CategoryPlaybackMode::Scroll
                && view.pointer.is_none()
            {
                return None;
            }
            Focus::new(view, axes.bounds, playback, options, horizontal).filter(|focus| {
                !waterfall
                    || (view.active(0)
                        && (view.pointer.is_some() || !rows[focus.row].is_total || view.active(1)))
            })
        });
    if let Some((focus, options)) = focus.as_ref().zip(category_options)
        && (!waterfall || view.pointer.is_none())
    {
        focus.shade(view, options);
    }
    let animate_highlight = horizontal
        && (view
            .chart
            .series
            .iter()
            .any(|series| series.bar_emphasis_color != 0)
            || style
                .highlight_series_colors
                .iter()
                .any(|&color| color != 0));
    let automatic_highlight = playback
        .as_ref()
        .filter(|_| animate_highlight && view.pointer.is_none() && focus.is_some())
        .and_then(|playback| playback.carousel_highlight.as_ref());
    if animate_highlight {
        highlight.advance(focus.as_ref().map(|focus| focus.row), view.unix_seconds);
    } else {
        *highlight = BarHighlight::default();
    }
    let axis_span = if horizontal {
        axes.bounds.height()
    } else {
        axes.bounds.width()
    };
    let slot = axis_span / window.slots as f32;
    let bar_count = if stacked || range {
        1
    } else {
        series.len().max(1)
    };
    let gap = if style.rain_bars_mode {
        style.rain_bar_gap
    } else {
        style.bar_group_gap
    };
    let gap = if bar_count <= 1 {
        0.0
    } else {
        (gap * view.scale).min(slot * 0.35 / (bar_count - 1) as f32)
    };
    let gaps = gap * (bar_count - 1) as f32;
    let limit =
        (slot * if histogram || waterfall { 1.0 } else { 0.93 } - gaps).max(0.0) / bar_count as f32;
    let thickness = style
        .bar_width_px
        .map_or_else(
            || {
                if histogram {
                    limit
                } else {
                    (slot * style.bar_width - gaps) / bar_count as f32
                }
            },
            |width| width * view.scale,
        )
        .clamp(0.0, limit);
    let group = thickness * bar_count as f32 + gaps;
    let bubble = Effect::for_chart(view.chart);
    let right_side = style.reverse_dual;
    let unclipped = (window.shift > 0.0).then(|| {
        let mut clip = view.painter.clip_rect();
        if horizontal {
            clip.min.y = clip.min.y.max(axes.bounds.top());
            clip.max.y = clip.max.y.min(axes.bounds.bottom());
        } else {
            clip.min.x = clip.min.x.max(axes.bounds.left());
            clip.max.x = clip.max.x.min(axes.bounds.right());
        }
        let painter = view.painter.with_clip_rect(clip);
        std::mem::replace(&mut view.painter, painter)
    });
    let mut waterfall_anchor = None;
    let shown_groups = if stable_scroll {
        &groups[shown[0] - available.start..shown[0] - available.start + shown.len()]
    } else {
        &groups
    };
    let entrance = category_options.filter(|_| {
        style.animate
            && matches!(
                layout,
                L::Bars | L::StackedBars | L::PercentBars | L::RangeBars | L::Waterfall
            )
    });
    let outgoing = dual_wrap.into_iter().flat_map(|wrap| {
        (wrap.previous_start..available.end)
            .filter(|index| !shown.contains(index))
            .map(move |index| (index - wrap.previous_start, index, true))
    });
    let incoming = shown
        .iter()
        .enumerate()
        .map(|(slot, &index)| (slot, index, false));
    let ranks = if style.ext().show_ranking {
        let primary_series = *series.first().unwrap_or(&0);
        let mut order: Vec<usize> = (0..rows.len()).collect();
        order.sort_by(|&a, &b| {
            let score = |row_idx: usize| {
                if stacked {
                    series
                        .iter()
                        .filter_map(|&s| rows[row_idx].value(s))
                        .sum::<f64>()
                } else {
                    rows[row_idx]
                        .value(primary_series)
                        .unwrap_or(f64::NEG_INFINITY)
                }
            };
            score(b).total_cmp(&score(a)).then_with(|| a.cmp(&b))
        });
        let mut ranked = vec![0_usize; rows.len()];
        for (pos, row_idx) in order.into_iter().enumerate() {
            ranked[row_idx] = pos + 1;
        }
        ranked
    } else {
        Vec::new()
    };
    for (i, index, leaving) in outgoing.chain(incoming) {
        let bars = if leaving {
            &groups[index - available.start]
        } else {
            &shown_groups[i]
        };
        let row = &rows[index];
        // The total legend is informational; the data series controls every bar.
        if waterfall && !view.active(0) {
            continue;
        }
        let growth = dual_wrap.map_or_else(
            || {
                entrance.map_or(1.0, |options| {
                    staggered_bar_growth(view.elapsed, options.delay, i, shown.len())
                })
            },
            |wrap| {
                if !leaving && index < wrap.previous_start {
                    wrap.progress
                } else {
                    1.0
                }
            },
        ) * waterfall_reveal;
        let bar_total = bars.len();
        for (bar_idx, bar) in bars.iter().enumerate() {
            if !bar.base.is_finite() || !bar.top.is_finite() || !bar.label.is_finite() {
                continue;
            }
            let position = if stacked || range {
                0
            } else {
                series.iter().position(|s| *s == bar.series).unwrap_or(0)
            };
            let fraction = if leaving {
                window.fraction(i)
            } else {
                dual_wrap.map_or(window.fraction(i), |wrap| wrap.fraction(index, i, window))
            };
            let start = axis_span * fraction - group * 0.5 + (thickness + gap) * position as f32;
            let coordinate = |value| {
                if right_side {
                    axes.right_position(main.unit(value), view)
                } else {
                    axes.position(main.unit(value))
                }
            };
            let base = coordinate(bar.base);
            let top = coordinate(bar.top);
            let top = if style.animate && playback.is_none() {
                let dur = if style.duration.is_finite() && style.duration > 0.0 {
                    style.duration
                } else {
                    1.0
                };
                let progress = if view.elapsed.is_finite() {
                    (view.elapsed / dur).clamp(0.0, 1.0)
                } else if view.elapsed.is_nan() || view.elapsed.is_sign_negative() {
                    0.0
                } else {
                    1.0
                };
                base + (top - base) * (1.0 - (1.0 - progress).powi(3)) as f32
            } else {
                top
            };
            let toward = (top - base).signum();
            let stack_gap = if stacked && bar.base != 0.0 {
                (style.bar_stack_gap * view.scale).min((top - base).abs() * 0.9)
            } else {
                0.0
            };
            let origin = if stacked { coordinate(0.0) } else { base };
            let base = egui::lerp(origin..=base, growth);
            let top = egui::lerp(origin..=top, growth);
            let cross = if horizontal {
                axes.bounds.top()
            } else {
                axes.bounds.left()
            } + start;
            let rect = bar_rect(
                horizontal,
                cross,
                thickness,
                base + stack_gap * toward * growth,
                top,
            );
            if !base.is_finite() || !top.is_finite() || !rect.is_finite() {
                continue;
            }
            let fill = if waterfall && row.is_total {
                view.waterfall_total_color()
            } else if row.color != 0 || style.palette_cycle {
                view.row_color(row, index + bar.series)
            } else {
                view.series_color(bar.series)
            };
            let fill = if style.bar_texture_key.is_empty() {
                bubble.map_or(fill, |effect| effect.tint(fill))
            } else {
                fill
            };
            let fill = if leaving {
                fill.gamma_multiply(1.0 - dual_wrap.expect("outgoing rows need wrap").progress)
            } else {
                fill
            };
            let focused = if waterfall_carousel {
                view.active(0)
                    && playback
                        .as_ref()
                        .and_then(|state| state.active)
                        .is_some_and(|active| active == index)
            } else {
                focus.as_ref().is_some_and(|focus| focus.row == index)
                    || (focus.is_none()
                        && style.row_carousel
                        && !shown.is_empty()
                        && shown[(view.elapsed / 2.0).max(0.0) as usize % shown.len()] == index)
            };
            let weight = if animate_highlight {
                automatic_highlight
                    .map_or_else(|| highlight.weight(index), |state| state.weight(index))
            } else {
                f32::from(focused)
            };
            let emphasis = (weight > 0.0)
                .then(|| {
                    view.chart
                        .series
                        .get(bar.series)
                        .filter(|series| series.bar_emphasis_color != 0)
                        .map(|series| color(series.bar_emphasis_color))
                        .or_else(|| {
                            style
                                .highlight_series_colors
                                .get(bar.series)
                                .copied()
                                .filter(|c| *c != 0)
                                .map(color)
                        })
                })
                .flatten()
                .map(|ink| (ink, weight));
            let track_fill = color(style.bar_bg_color);
            if (!stacked || bar.base == 0.0)
                && (track_fill.a() > 0 || style.bar_bg_border_width > 0.0)
            {
                let start = if style.bar_bg_from_zero {
                    0.0
                } else {
                    main.min
                };
                let track = bar_rect(
                    horizontal,
                    cross,
                    thickness,
                    coordinate(start),
                    coordinate(main.max),
                );
                if track.is_positive() {
                    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
                    let canvas_track = horizontal
                        && style.horizontal_nearest_ticks
                        && style.bar_bg_border_width == 0.0
                        && track_fill.a() < 255;
                    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
                    let gamma = canvas_track && crate::compositing::begin_gamma(&view.painter);
                    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
                    let track_fill = if canvas_track && !gamma {
                        track_fill.gamma_multiply(crate::compositing::area_gradient_opacity_factor(
                            &view.painter,
                        ))
                    } else {
                        track_fill
                    };
                    let radius =
                        (style.bar_bg_radius * view.scale).min(track.size().min_elem() * 0.5);
                    let width = style.bar_bg_border_width * view.scale;
                    let border = style::color_or(style.bar_bg_border_color, fill);
                    if bubble.is_some() && width > 0.0 && border.a() > 0 {
                        view.painter.rect_filled(track, radius, track_fill);
                        if width >= track.size().min_elem() {
                            view.painter
                                .rect_filled(track.expand(width * 0.5), radius, border);
                        } else {
                            view.painter.rect_stroke(
                                track,
                                radius,
                                Stroke::new(width, border),
                                StrokeKind::Middle,
                            );
                        }
                    } else if width >= track.size().min_elem() * 0.5 && border.a() > 0 {
                        view.painter.rect_filled(track, radius, track_fill);
                        view.painter.rect_filled(track, radius, border);
                    } else {
                        view.painter.rect(
                            track,
                            radius,
                            track_fill,
                            Stroke::new(width, border),
                            StrokeKind::Inside,
                        );
                    }
                    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
                    if gamma {
                        crate::compositing::end_gamma(&view.painter);
                    }
                }
            }
            if layout == L::Pictorial {
                pictorial(view, rect, fill, axes.bounds, base, top);
            } else if let Some(effect) = bubble {
                effect.draw(
                    view,
                    Column::new(rect, axes.bounds, base, top, horizontal),
                    row,
                    index,
                    bar.series,
                    fill,
                );
            } else if style.bar_segments > 1 {
                let step = (top - base) / style.bar_segments as f32;
                for seg in 0..style.bar_segments {
                    let a = base + step * seg as f32;
                    view.bar_with_condition(
                        bar_rect(horizontal, cross, thickness, a, a + step * 0.78),
                        fill,
                        bar.series,
                        index,
                        row,
                        Some(bar.label),
                        horizontal,
                        emphasis,
                    );
                }
            } else {
                view.bar_with_condition(
                    rect,
                    fill,
                    bar.series,
                    index,
                    row,
                    Some(bar.label),
                    horizontal,
                    emphasis,
                );
            }
            if focused {
                let hi_border = style
                    .highlight_border_colors
                    .get(bar.series)
                    .copied()
                    .filter(|c| *c != 0)
                    .map(color);
                let hi_width = style
                    .highlight_border_widths
                    .get(bar.series)
                    .copied()
                    .filter(|w| *w > 0.0);
                if let Some(ink) = hi_border {
                    view.painter.rect_stroke(
                        rect,
                        view.bar_radius(rect),
                        Stroke::new(hi_width.unwrap_or(1.0) * view.scale, ink),
                        StrokeKind::Inside,
                    );
                }
            }
            bar_trim(view, rect, fill, base, top, horizontal, focused, bar.series);
            if style.dynamic_bar_top_image_enabled
                && rect.is_positive()
                && let Some(&(tex_id, _)) = view
                    .textures
                    .and_then(|t| t.get(&style.dynamic_bar_top_image_key))
            {
                let w = style.dynamic_bar_top_image_width * view.scale;
                let h = style.dynamic_bar_top_image_height * view.scale;
                let base_center = if horizontal {
                    pos2(top, rect.center().y)
                } else {
                    pos2(rect.center().x, top)
                };
                let img_center = base_center
                    + vec2(
                        style.dynamic_bar_top_image_offset_x * view.scale,
                        style.dynamic_bar_top_image_offset_y * view.scale,
                    );
                view.painter.image(
                    tex_id,
                    Rect::from_center_size(img_center, vec2(w, h)),
                    Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0)),
                    if style.ext().dynamic_bar_top_image_follow {
                        fill
                    } else {
                        Color32::WHITE
                    },
                );
            }
            if style.dynamic_top_dot && rect.is_positive() {
                let center = if horizontal {
                    pos2(top, rect.center().y)
                } else {
                    pos2(rect.center().x, top)
                };
                let period = if view.elapsed.is_finite()
                    && style.bar_bubble_period.is_finite()
                    && style.bar_bubble_period > 0.0
                {
                    let p = style.bar_bubble_period;
                    (view.elapsed.rem_euclid(p) / p).clamp(0.0, 1.0) as f32
                } else {
                    0.0
                };
                let pulse = if style.animate {
                    (period * std::f32::consts::TAU).sin() * 0.25
                } else {
                    0.0
                };
                let radius = (thickness * (0.44 + pulse))
                    .max(2.5 * view.scale)
                    .min(14.0 * view.scale);
                view.painter.circle_filled(
                    center,
                    radius + 2.5 * view.scale,
                    fill.gamma_multiply(0.25),
                );
                style::point(
                    &view.painter,
                    center,
                    radius,
                    lighter(fill, 0.31),
                    PointShape::GradientCircle,
                    Stroke::NONE,
                );
            }
            if waterfall && focused && view.pointer.is_none() {
                waterfall_anchor = Some(rect.center_top());
            }
            if growth >= 0.6 {
                let (point, align) = bar_label(view, rect, axes.bounds, base, top, horizontal);
                view.label_with_style(
                    point,
                    align,
                    row,
                    if percent {
                        bar.top - bar.base
                    } else {
                        bar.label
                    },
                    focused,
                    bar.series,
                );
                let rank_anchor =
                    (stacked && bar_idx + 1 == bar_total) || (!stacked && position == 0);
                if rank_anchor && !leaving && style.ext().show_ranking {
                    paint_ranking_badge(view, rect, horizontal, ranks[index], style);
                }
            }
            if growth > 0.0 && !leaving {
                view.hit_datum(rect.expand(3.0), index, row, bar.series, bar.label);
            }
        }
    }
    if let (Some(series), Some(scale)) = (line_series, line)
        && view.active(series)
    {
        series_line(
            view,
            &axes,
            &shown,
            series,
            scale,
            LinePlacement {
                window,
                right: !right_side,
                wrap: dual_wrap,
            },
        );
    }
    if let Some(painter) = unclipped {
        view.painter = painter;
    }
    if let Some((focus, options)) = focus.zip(category_options) {
        focus.guides(view, options);
        let automatic_anchor = if waterfall {
            waterfall_anchor
        } else if dual && view.pointer.is_none() {
            shown
                .iter()
                .position(|&index| index == focus.row)
                .and_then(|slot| {
                    let value = rows[focus.row].value(line_series?)?;
                    let scale = line?;
                    let y = if right_side {
                        axes.position(scale.unit(value))
                    } else {
                        axes.right_position(scale.unit(value), view)
                    };
                    Some(pos2(
                        axes.bounds.left() + axes.bounds.width() * window.fraction(slot),
                        y,
                    ))
                })
        } else if style.grouped_column_layout && view.pointer.is_none() {
            shown
                .iter()
                .position(|&index| index == focus.row)
                .and_then(|slot| {
                    let value = view.chart.rows.get(focus.row)?.value(*series.first()?)?;
                    Some(pos2(
                        axes.bounds.left() + axes.bounds.width() * window.fraction(slot),
                        axes.position(left.unit(value)),
                    ))
                })
        } else {
            None
        };
        focus.tooltip(
            view,
            options,
            |series| dual && (Some(series) == line_series) != right_side,
            automatic_anchor,
        );
    } else if histogram
        && style.tooltip
        && let Some(options) = category_options
        && let Some((pointer, hit)) = view.pointer.zip(view.last_hit.as_ref())
    {
        let row = &rows[hit.data_index];
        let tint = view.row_color(row, hit.data_index);
        let value = super::style::number(
            hit.value,
            options.tooltip_decimals.unwrap_or(style.precision),
            false,
        );
        super::category::paint_tooltip(
            view,
            options,
            pointer,
            &row.label,
            vec![(short(&row.label, 38), value, tint)],
        );
    }
}

fn bar_rect(horizontal: bool, cross: f32, thickness: f32, base: f32, top: f32) -> Rect {
    let (a, b) = (base.min(top), base.max(top));
    if horizontal {
        Rect::from_min_max(pos2(a, cross), pos2(b, cross + thickness))
    } else {
        Rect::from_min_max(pos2(cross, a), pos2(cross + thickness, b))
    }
}

fn staggered_bar_growth(elapsed: f64, delay: f64, row: usize, count: usize) -> f32 {
    if !delay.is_finite() || delay <= 0.010 {
        return 1.0;
    }
    if !elapsed.is_finite() {
        return if elapsed.is_nan() || elapsed.is_sign_negative() {
            0.0
        } else {
            1.0
        };
    }
    let duration = delay.min(0.900);
    let preceding_rows = count.saturating_sub(1);
    let stagger = (duration * 0.35 / preceding_rows.max(1) as f64).min(0.070);
    let growth = (duration - stagger * preceding_rows as f64).max(0.180);
    let progress = ((elapsed - stagger * row as f64) / growth).clamp(0.0, 1.0) as f32;
    1.0 - (1.0 - progress).powi(3)
}

#[cfg(test)]
#[test]
fn bar_entrance_staggers_rows_and_finishes_before_the_next_animation() {
    assert_eq!(staggered_bar_growth(0.0, 1.0, 0, 6), 0.0);
    assert!(staggered_bar_growth(0.15, 1.0, 2, 6) > 0.0);
    assert_eq!(staggered_bar_growth(0.15, 1.0, 5, 6), 0.0);
    assert_eq!(staggered_bar_growth(1.0, 1.0, 5, 6), 1.0);
    assert_eq!(staggered_bar_growth(0.0, 0.0, 0, 6), 1.0);
}

#[cfg(test)]
#[test]
fn bar_highlight_eases_between_rows_and_clears_on_leave() {
    let mut highlight = BarHighlight::default();
    highlight.advance(None, 0.0);
    highlight.advance(Some(1), 0.1);
    assert!(highlight.is_animating());
    assert_eq!(highlight.weight(1), 0.0);
    highlight.advance(Some(1), 0.2);
    assert!((highlight.weight(1) - 0.875).abs() < f32::EPSILON);
    highlight.advance(Some(1), 0.31);
    assert_eq!(highlight.weight(1), 1.0);
    highlight.advance(Some(2), 0.5);
    highlight.advance(Some(2), 0.6);
    assert!((highlight.weight(2) - 0.875).abs() < f32::EPSILON);
    assert!((highlight.weight(1) - 0.125).abs() < f32::EPSILON);
    highlight.advance(None, 0.7);
    highlight.advance(None, 0.95);
    assert_eq!(highlight.weight(2), 0.0);
    assert!(!highlight.is_animating());
}

fn bar_label(
    view: &View<'_>,
    rect: Rect,
    bounds: Rect,
    base: f32,
    top: f32,
    horizontal: bool,
) -> (Pos2, Align2) {
    let s = &view.chart.style;
    let gap = s.label_spacing * view.scale;
    if s.label_position == LabelPosition::Center {
        return (rect.center(), Align2::CENTER_CENTER);
    }
    let inside = s.label_position == LabelPosition::Inside;
    let top_aligned = s.label_position == LabelPosition::TopAlign;
    let sign = (top - base).signum();
    if horizontal {
        if inside {
            return (rect.center(), Align2::CENTER_CENTER);
        }
        let face_right = sign >= 0.0;
        let tip = if !top_aligned {
            top
        } else if face_right {
            bounds.right()
        } else {
            bounds.left()
        };
        let x = tip + if face_right { gap } else { -gap };
        (
            pos2(x, rect.center().y),
            if face_right {
                Align2::LEFT_CENTER
            } else {
                Align2::RIGHT_CENTER
            },
        )
    } else {
        let tip = if top_aligned { bounds.top() } else { top };
        let y = tip + sign * gap * if inside || top_aligned { -1.0 } else { 1.0 };
        let face_down = (sign > 0.0) != (inside || top_aligned);
        (
            pos2(rect.center().x, y),
            if face_down {
                Align2::CENTER_TOP
            } else {
                Align2::CENTER_BOTTOM
            },
        )
    }
}

#[allow(clippy::too_many_arguments)]
fn bar_trim(
    view: &View<'_>,
    rect: Rect,
    fill: Color32,
    base: f32,
    top: f32,
    horizontal: bool,
    focused: bool,
    series: usize,
) {
    let s = &view.chart.style;
    let ext = s.ext();
    if !rect.is_positive() || !(s.bar_top_shape || s.bar_divider || s.interval_show_caps) {
        return;
    }
    let center = if horizontal {
        rect.center().y
    } else {
        rect.center().x
    };
    let at = |main, cross| {
        if horizontal {
            pos2(main, cross)
        } else {
            pos2(cross, main)
        }
    };
    let half = if horizontal {
        rect.height()
    } else {
        rect.width()
    } * 0.5;
    if s.bar_top_shape {
        let direction = (top - base).signum() * if s.bar_top_at_bottom { -1.0 } else { 1.0 };
        let inner = (if s.bar_top_at_bottom { base } else { top })
            + direction * s.bar_top_distance * view.scale;
        let outer = inner + direction * s.bar_top_height * view.scale;
        let series_key = if ext.bar_top_image_single {
            ext.bar_top_series_image_keys
                .get(series)
                .map(String::as_str)
                .filter(|k| !k.is_empty())
        } else {
            None
        };
        let key = if focused && !s.bar_top_shape_highlight_image_key.is_empty() {
            s.bar_top_shape_highlight_image_key.as_str()
        } else {
            series_key.unwrap_or(s.bar_top_shape_image_key.as_str())
        };
        if s.bar_top_shape_type == TopShapeType::Image
            && let Some(&(tex_id, _)) = view.textures.and_then(|t| t.get(key))
        {
            let w = s.bar_top_shape_image_width * view.scale;
            let h = s.bar_top_shape_image_height * view.scale;
            let alpha = ((s.bar_top_shape_image_opacity * 0.01).clamp(0.0, 1.0) * 255.0) as u8;
            let pos = at((inner + outer) * 0.5, center);
            view.painter.image(
                tex_id,
                Rect::from_center_size(pos, if horizontal { vec2(h, w) } else { vec2(w, h) }),
                Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0)),
                Color32::from_white_alpha(alpha),
            );
        } else if s.bar_top_shape_type == TopShapeType::Circle {
            let radius = s.bar_top_radius * view.scale;
            let ink = if s.bar_top_follow_color {
                fill
            } else {
                style::color_or(s.bar_top_color, fill)
            };
            let pos = at(inner + direction * radius, center);
            view.painter.circle_filled(pos, radius, ink);
        } else {
            let a = s.bar_top_bottom_width * view.scale * 0.5;
            let b = s.bar_top_width * view.scale * 0.5;
            let ink = if s.bar_top_follow_color {
                fill
            } else {
                style::color_or(s.bar_top_color, fill)
            };
            polygon(
                &view.painter,
                vec![
                    at(inner, center - a),
                    at(outer, center - b),
                    at(outer, center + b),
                    at(inner, center + a),
                ],
                ink,
            );
        }
    }
    if s.bar_divider {
        let main = if s.bar_divider_at_bottom { base } else { top };
        view.painter.line_segment(
            [at(main, center - half), at(main, center + half)],
            Stroke::new(
                s.bar_divider_width * view.scale,
                style::color_or(s.bar_divider_color, view.foreground),
            ),
        );
    }
    if s.interval_show_caps && matches!(view.chart.layout, L::RangeColumns | L::RangeBars) {
        let base_cap = style::color_or(s.interval_color, fill);
        let bottom_col = style::color_or(ext.interval_bottom_color, base_cap);
        let top_col = style::color_or(ext.interval_top_color, base_cap);
        let custom_cap = ext.interval_cap_width > 0.0
            || ext.interval_cap_height > 0.0
            || ext.interval_cap_radius > 0.0;
        let cap_w = if ext.interval_cap_width > 0.0 {
            ext.interval_cap_width * view.scale
        } else {
            half * 2.5
        };
        let cap_h = if ext.interval_cap_height > 0.0 {
            ext.interval_cap_height * view.scale
        } else {
            view.scale.max(1.5)
        };
        let cap_size = if horizontal {
            vec2(cap_h, cap_w)
        } else {
            vec2(cap_w, cap_h)
        };
        let radius = (ext.interval_cap_radius * view.scale).clamp(0.0, cap_size.min_elem() * 0.5);
        for (main, cap_col) in [(base, bottom_col), (top, top_col)] {
            if custom_cap {
                view.painter.rect_filled(
                    Rect::from_center_size(at(main, center), cap_size),
                    radius,
                    cap_col,
                );
            } else {
                view.painter.line_segment(
                    [
                        at(main, center - half * 1.25),
                        at(main, center + half * 1.25),
                    ],
                    Stroke::new(view.scale.max(0.5), cap_col),
                );
            }
        }
    }
}

fn pictorial(view: &View<'_>, rect: Rect, fill: Color32, plot: Rect, base: f32, top: f32) {
    if !base.is_finite() || !top.is_finite() || !rect.is_finite() || !plot.is_finite() {
        return;
    }
    let s = &view.chart.style;
    let direction = (top - base).signum();
    let available = if direction < 0.0 {
        base - plot.top()
    } else {
        plot.bottom() - base
    };
    let count = s.symbol_count.clamp(2, 60);
    let step = available.max(f32::EPSILON) / count as f32;
    let height = step * (1.0 - (s.symbol_gap * 0.01).min(0.9));
    let painter = view
        .painter
        .with_clip_rect(view.painter.clip_rect().intersect(plot));
    for i in 0..((top - base).abs() / step).ceil().min(count as f32) as usize {
        let center = pos2(rect.center().x, base + direction * (i as f32 + 0.5) * step);
        let block = Rect::from_center_size(center, vec2(rect.width(), height));
        match s.symbol_shape {
            SymbolShape::Slant => {
                let offset = vec2(block.width() * 0.33, 0.0);
                polygon(
                    &painter,
                    vec![
                        block.left_bottom(),
                        block.left_top() + offset,
                        block.right_top(),
                        block.right_bottom() - offset,
                    ],
                    fill,
                );
            }
            SymbolShape::Rect => {
                painter.rect_filled(block, 0, fill);
            }
            SymbolShape::Person => {
                painter.circle_filled(center - vec2(0.0, height * 0.26), height * 0.15, fill);
                painter.rect_filled(
                    Rect::from_center_size(
                        center + vec2(0.0, height * 0.16),
                        vec2(height * 0.67, height * 0.49),
                    ),
                    height * 0.16,
                    fill,
                );
            }
            _ => {
                painter.circle_filled(center, height.min(rect.width()) * 0.5, fill);
            }
        }
    }
}

fn paint_ranking_badge(
    view: &View<'_>,
    bar_rect: Rect,
    horizontal: bool,
    rank: usize,
    style: &crate::Style,
) {
    let ext = style.ext();
    if rank == 0 || (ext.ranking_top_only && rank > ext.ranking_count) {
        return;
    }
    let bg_w = (ext.ranking_bg_width * view.scale).max(4.0);
    let bg_h = (ext.ranking_bg_height * view.scale).max(4.0);
    let shift = (ext.ranking_distance + ext.ranking_offset) * view.scale;
    let center = if horizontal {
        pos2(bar_rect.right() + shift + bg_w * 0.5, bar_rect.center().y)
    } else {
        pos2(bar_rect.center().x, bar_rect.top() - shift - bg_h * 0.5)
    };
    let badge_rect = Rect::from_center_size(center, vec2(bg_w, bg_h));
    if !ext.ranking_bg_image_key.is_empty()
        && let Some(&(tex_id, _)) = view.textures.and_then(|t| t.get(&ext.ranking_bg_image_key))
    {
        view.painter.image(
            tex_id,
            badge_rect,
            Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0)),
            Color32::WHITE,
        );
    } else {
        let bg_col = color(ext.ranking_bg_color);
        if bg_col.a() > 0 {
            view.painter
                .rect_filled(badge_rect, 2.0 * view.scale, bg_col);
            if ext.ranking_bg_arrow {
                let tri = if horizontal {
                    let tip = pos2(badge_rect.left() - 4.0 * view.scale, center.y);
                    vec![
                        tip,
                        pos2(badge_rect.left(), center.y - 3.5 * view.scale),
                        pos2(badge_rect.left(), center.y + 3.5 * view.scale),
                    ]
                } else {
                    let tip = pos2(center.x, badge_rect.bottom() + 4.0 * view.scale);
                    vec![
                        tip,
                        pos2(center.x - 3.5 * view.scale, badge_rect.bottom()),
                        pos2(center.x + 3.5 * view.scale, badge_rect.bottom()),
                    ]
                };
                polygon(&view.painter, tri, bg_col);
            }
        }
    }
    let text = if ext.ranking_number_only {
        rank.to_string()
    } else {
        ext.ranking_template.replace("{}", &rank.to_string())
    };
    let font = style::label_font(
        &view.painter,
        (ext.ranking_font_size * view.scale).max(1.0),
        ext.ranking_font,
    );
    let ink = style::color_or(ext.ranking_color, view.foreground);
    style::text_decorated(
        &view.painter,
        center,
        Align2::CENTER_CENTER,
        &text,
        style::DecoratedTextStyle {
            font,
            ink,
            angle: 0.0,
            decorations: ext.ranking_decorations,
            scale: view.scale,
        },
    );
}

fn series_line(
    view: &mut View<'_>,
    axes: &Axes,
    rows: &[usize],
    series: usize,
    scale: Scale,
    placement: LinePlacement,
) {
    let points = rows
        .iter()
        .enumerate()
        .map(|(i, &index)| {
            let value = view.chart.rows[index].value(series)?;
            let x = placement.wrap.map_or(placement.window.fraction(i), |wrap| {
                wrap.fraction(index, i, placement.window)
            });
            let y = if placement.right {
                axes.right_position(scale.unit(value), view)
            } else {
                axes.position(scale.unit(value))
            };
            Some(pos2(axes.bounds.left() + axes.bounds.width() * x, y))
        })
        .collect::<Vec<_>>();
    draw_line(
        view,
        &points,
        series,
        view.series_color(series),
        axes.bounds,
    );
    let ext = view.chart.style.ext();
    let show_labels =
        view.chart.style.show_line_labels || (placement.right && ext.has_line_label_right);
    let mut num_buf = String::new();
    for (&i, point) in rows.iter().zip(points) {
        if let (Some(point), Some(value)) = (point, view.chart.rows[i].value(series)) {
            marker(view, point, &view.chart.rows[i], series, value);
            if show_labels {
                let style = &view.chart.style;
                let use_right = placement.right && ext.has_line_label_right;
                let (
                    pos_mode,
                    size,
                    font_choice,
                    decor,
                    raw_col,
                    follow_col,
                    off_x,
                    off_y,
                    tilt,
                    percent,
                    decimals,
                    pad_zeros,
                    unit,
                    unit_size,
                    unit_font,
                    unit_decor,
                    unit_col,
                ) = if use_right {
                    (
                        ext.line_label_right_position,
                        if ext.line_label_right_size > 0.0 {
                            ext.line_label_right_size
                        } else {
                            style.line_label_size
                        },
                        ext.line_label_right_font,
                        ext.line_label_right_decorations,
                        ext.line_label_right_color,
                        ext.line_label_right_follow_color,
                        ext.line_label_right_offset_x,
                        ext.line_label_right_offset_y,
                        ext.line_label_right_tilt,
                        ext.line_label_right_percent,
                        ext.line_label_right_decimals.unwrap_or(style.precision),
                        ext.line_label_right_pad_zeros,
                        ext.line_label_right_unit.as_str(),
                        ext.line_label_right_unit_size,
                        ext.line_label_right_unit_font,
                        ext.line_label_right_unit_decorations,
                        ext.line_label_unit_color,
                    )
                } else {
                    (
                        style.line_label_position,
                        style.line_label_size,
                        ext.line_label_font,
                        ext.line_label_decorations,
                        style.line_label_color,
                        ext.line_label_follow_color,
                        ext.line_label_offset_x,
                        ext.line_label_offset_y,
                        style.line_label_tilt,
                        ext.line_label_percent,
                        style.line_label_decimals.unwrap_or(style.precision),
                        ext.line_label_pad_zeros || style.label_pad_zeros,
                        ext.line_label_unit.as_str(),
                        ext.line_label_unit_size,
                        ext.line_label_unit_font,
                        ext.line_label_unit_decorations,
                        ext.line_label_unit_color,
                    )
                };
                let below = pos_mode == LabelPosition::Inside;
                let direction = if below { 1.0 } else { -1.0 };
                let at = point
                    + vec2(
                        off_x * view.scale,
                        direction * (style.marker + 3.0) * view.scale + off_y * view.scale,
                    );
                let align = if below {
                    Align2::CENTER_TOP
                } else {
                    Align2::CENTER_BOTTOM
                };
                num_buf.clear();
                if percent {
                    style::push_number(&mut num_buf, value * 100.0, decimals, pad_zeros);
                    num_buf.push('%');
                } else {
                    style::push_number(&mut num_buf, value, decimals, pad_zeros);
                }
                let ink = if follow_col {
                    view.series_color(series)
                } else {
                    style::color_or(raw_col, view.foreground)
                };
                let font =
                    style::label_font(&view.painter, (size * view.scale).max(1.0), font_choice);
                let unit_trimmed = unit.trim();
                let mut job = egui::text::LayoutJob::default();
                job.append(
                    &num_buf,
                    0.0,
                    style::decorated_text_format(font, ink, decor),
                );
                if !unit_trimmed.is_empty() {
                    let ufont = style::label_font(
                        &view.painter,
                        ((if unit_size > 0.0 { unit_size } else { size }) * view.scale).max(1.0),
                        unit_font,
                    );
                    let unit_ink = style::color_or(unit_col, ink);
                    job.append(
                        unit_trimmed,
                        0.0,
                        style::decorated_text_format(ufont, unit_ink, unit_decor),
                    );
                }
                let galley = view.painter.layout_job(job);
                let origin = align.anchor_size(at, galley.size()).min;
                style::paint_galley_with_shadow(
                    &view.painter,
                    origin,
                    galley.clone(),
                    ink,
                    None,
                    None,
                    tilt.to_radians(),
                    align,
                );
                if ((decor | unit_decor) & 1) != 0 {
                    style::paint_galley_with_shadow(
                        &view.painter,
                        origin + vec2(0.45 * view.scale, 0.0),
                        galley,
                        ink,
                        None,
                        None,
                        tilt.to_radians(),
                        align,
                    );
                }
            }
        }
    }
}

pub fn rain_relation(view: &mut View<'_>) {
    let s = &view.chart.style;
    let count = view.row_count();
    let mut panel = view.rect;
    let mut range = 0..count;
    if let Some((selected, bottom)) = super::zoom::rain(view, count) {
        range = selected;
        panel.max.y = bottom;
    }
    let rows = &view.chart.rows[range.clone()];
    let series = view.series();
    let first_right = s.right_axis_start.unwrap_or(2).saturating_sub(1).max(1);
    let values = |range: std::ops::Range<usize>| {
        rows.iter()
            .flat_map(move |row| range.clone().filter_map(|index| row.value(index)))
    };
    let left = rounded_rain(
        Scale::new(
            values(0..first_right.min(series)),
            true,
            s.minimum,
            s.maximum,
        ),
        s.minimum,
        s.maximum,
        s.axis_interval_y,
        s.axis_round_y,
    );
    let right = if s.right_axis && first_right < series {
        Some(rounded_rain(
            Scale::new(
                values(first_right..series),
                true,
                s.right_minimum,
                s.right_maximum,
            ),
            s.right_minimum,
            s.right_maximum,
            s.right_interval,
            s.axis_round_y,
        ))
    } else {
        None
    };
    let time_axis = rows.len() > 1 && rows.iter().all(|row| row.x.is_some_and(f64::is_finite));
    let time = Scale::new(
        rows.iter()
            .filter_map(|row| row.x.filter(|v| v.is_finite())),
        false,
        None,
        None,
    );
    let mut axes = Axes::new(view, left, false, right);
    let defaults = [
        if s.legend {
            s.legend_font_size + 16.0
        } else {
            12.0
        },
        42.0,
        32.0,
        45.0,
    ];
    axes.bounds = style::inset(
        panel,
        std::array::from_fn(|edge| s.padding[edge].unwrap_or(defaults[edge]) * view.scale),
    );
    let bounds = axes.bounds;
    if !bounds.is_positive() {
        return;
    }
    let fraction = |index: usize, row: &Row| {
        if time_axis {
            time.unit(row.x.filter(|v| v.is_finite()).unwrap_or_default())
        } else {
            category(index, rows.len(), s.boundary_gap)
        }
    };
    let x_at = |i, row: &Row| bounds.left() + bounds.width() * fraction(i, row);
    axes.frame(view, right);
    let mut right_edge = f32::NEG_INFINITY;
    let mut marks = if time_axis {
        view.chart
            .ticks
            .iter()
            .filter(|tick| (time.min..=time.max).contains(&tick.position))
            .map(|tick| {
                (
                    bounds.left() + bounds.width() * time.unit(tick.position),
                    tick.label.as_str(),
                )
            })
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };
    if marks.is_empty() {
        marks.extend(rows.iter().enumerate().map(|(i, row)| {
            let name = if row.column.is_empty() {
                row.label.as_str()
            } else {
                row.column.as_str()
            };
            (x_at(i, row), name)
        }));
    }
    for (x, name) in marks {
        let measuring = view.painter.layout_no_wrap(
            name.to_owned(),
            egui::FontId::proportional(s.x_label_size * view.scale),
            view.foreground,
        );
        let angle = s.x_label_rotate.to_radians();
        let half_width =
            (measuring.size().x * angle.cos().abs() + measuring.size().y * angle.sin().abs()) * 0.5;
        if x - half_width >= right_edge + 60.0 * view.scale {
            if s.grid_x {
                axes.grid(view, x, true);
            }
            axes.x_mark(view, x, name);
            right_edge = x + half_width;
        }
    }
    let painter = view
        .painter
        .with_clip_rect(view.painter.clip_rect().intersect(bounds));
    for series in (0..series)
        .filter(|&index| view.active(index))
        .collect::<Vec<_>>()
    {
        let position = |value| {
            if let Some(scale) = right.filter(|_| series >= first_right) {
                axes.right_position(scale.unit(value), view)
            } else {
                axes.position(left.unit(value))
            }
        };
        let points = rows
            .iter()
            .enumerate()
            .map(|(i, row)| Some(pos2(x_at(i, row), position(row.value(series)?))))
            .collect::<Vec<_>>();
        let ink = view.series_color(series);
        let zero = position(0.0);
        let area_colors = view.chart.series.get(series).and_then(|data| {
            (data.area_top_color != 0 || data.area_bottom_color != 0).then(|| {
                (
                    data.area_top_color.to_be_bytes(),
                    data.area_bottom_color.to_be_bytes(),
                )
            })
        });
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        let area_opacity =
            s.opacity * crate::compositing::area_gradient_opacity_factor(&view.painter);
        #[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
        let area_opacity = s.opacity;
        let shade = |point: Pos2| {
            let progress = ((point.y - bounds.top()) / bounds.height()).clamp(0.0, 1.0);
            if let Some((top, bottom)) = area_colors {
                area_gradient_color(top, bottom, progress, area_opacity)
            } else {
                ink.gamma_multiply(s.opacity * (1.0 - 0.88 * progress))
            }
        };
        let mut mesh = egui::Mesh::default();
        for segment in points
            .split(Option::is_none)
            .filter(|segment| segment.len() > 1)
        {
            let path = segment.iter().flatten().copied().collect::<Vec<_>>();
            let path = if s.smooth { interpolate(&path) } else { path };
            for pair in path.windows(2) {
                let [a, b] = [pair[0], pair[1]];
                let baseline = [pos2(a.x, zero), pos2(b.x, zero)];
                let slices = if area_colors.is_some() { 8 } else { 1 };
                for slice in 0..slices {
                    let start = slice as f32 / slices as f32;
                    let end = (slice + 1) as f32 / slices as f32;
                    let corners = [
                        a.lerp(baseline[0], start),
                        b.lerp(baseline[1], start),
                        b.lerp(baseline[1], end),
                        a.lerp(baseline[0], end),
                    ];
                    quad(&mut mesh, corners, corners.map(shade));
                }
            }
        }
        if !mesh.is_empty() {
            #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
            let gamma = area_colors.is_some() && crate::compositing::begin_gamma(&view.painter);
            painter.add(Shape::mesh(mesh));
            #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
            if gamma {
                crate::compositing::end_gamma(&view.painter);
            }
        }
        draw_line(view, &points, series, ink, bounds);
        for (row, mark) in rows.iter().zip(points) {
            if let (Some(point), Some(value)) = (mark, row.value(series)) {
                marker(view, point, row, series, value);
            }
        }
    }
    if !time_axis && let Some(options) = &s.category_options {
        let playback = Playback {
            rows: range,
            window: CategoryWindow::new(rows.len(), s.boundary_gap),
            active: None,
            reveal: 1.0,
            carousel_highlight: None,
            wrap_progress: None,
        };
        if let Some(focus) = Focus::new(view, bounds, &playback, options, false) {
            focus.guides(view, options);
            if let Some((series, value)) = (0..view.series())
                .filter(|&index| view.active(index))
                .find_map(|index| view.chart.rows[focus.row].value(index).map(|v| (index, v)))
            {
                view.hit_datum(
                    bounds,
                    focus.row,
                    &view.chart.rows[focus.row],
                    series,
                    value,
                );
            }
            focus.tooltip(view, options, |index| index >= first_right, None);
        }
    }
}

const GRADIENT_DEMO_TITLE: &str = "Gradient Stacked Area Chart";

pub(super) fn gradient_demo_title_rect(view: &View<'_>) -> Rect {
    let at = view.rect.left_top() - vec2(9.0, 5.0) * view.scale;
    let galley = view.painter.layout_no_wrap(
        GRADIENT_DEMO_TITLE.to_owned(),
        FontId::proportional(18.0 * view.scale),
        Color32::from_rgb(51, 51, 51),
    );
    Rect::from_min_size(at, galley.size())
}

pub(super) fn lines(view: &mut View<'_>, area_reveal: &mut AreaLegendTransition) {
    let style = &view.chart.style;
    let layout = view.chart.layout;
    let range = layout == L::RangeArea;
    let river = layout == L::Stream;
    let gradient_demo = style.stream_gradient_demo;
    if gradient_demo {
        view.painter.text(
            gradient_demo_title_rect(view).min,
            Align2::LEFT_TOP,
            GRADIENT_DEMO_TITLE,
            FontId::proportional(18.0 * view.scale),
            Color32::from_rgb(51, 51, 51),
        );
    }
    let slots = !river && style.boundary_gap;
    let rows = &view.chart.rows;
    let available = view.zoom_rows.clone().unwrap_or(0..rows.len());
    let initial = CategoryWindow::new(view.row_count().min(available.len()), slots);
    let options = style.category_options.as_ref();
    let category_line = layout == L::Line && options.is_some() && !style.right_axis;
    let category_area =
        matches!(layout, L::Area | L::StackedArea) && options.is_some() && !gradient_demo;
    let category_stacked = category_area && layout == L::StackedArea;
    let playback = options.map(|options| {
        Playback::new(
            options,
            available.len(),
            initial,
            (style.animate || style.row_carousel).then_some(view.elapsed),
        )
        .offset_rows(available.start)
    });
    let shown = playback.as_ref().map_or(
        available.start..available.start + initial.slots,
        |playback| playback.rows.clone(),
    );
    if shown.is_empty() {
        return;
    }
    let window = playback
        .as_ref()
        .map_or(initial, |playback| playback.window);
    let stable_scroll = style.animate
        && available.len() > initial.slots
        && options.is_some_and(|options| {
            options.playback == crate::chart_generated::CategoryPlaybackMode::Scroll
        });
    let scale_range = if stable_scroll {
        available
    } else {
        shown.clone()
    };
    let geometry_range = shown.start - scale_range.start..shown.end - scale_range.start;
    let display_rows = &rows[shown.clone()];
    let stacked = layout == L::StackedArea || river;
    let series = if range { 1 } else { view.series() };
    let order = if river && style.river_top_down {
        (0..series).rev().collect::<Vec<_>>()
    } else {
        (0..series).collect::<Vec<_>>()
    };
    let value = |row: &Row, index| {
        if river || gradient_demo {
            Some(row.value(index).unwrap_or_default().max(0.0))
        } else {
            row.value(index)
        }
    };
    let mut river_max = 1.0_f64;
    let mut bands = vec![Vec::with_capacity(scale_range.len()); series];
    for row in &rows[scale_range.clone()] {
        let total = if river {
            (0..series)
                .filter(|&s| view.active(s))
                .filter_map(|s| value(row, s))
                .sum::<f64>()
        } else {
            0.0
        };
        river_max = river_max.max(total);
        let (mut positive, mut negative) = (-total * 0.5, -total * 0.5);
        for &index in &order {
            let entry = if !view.active(index) {
                None
            } else if range {
                row.value(0)
                    .zip(row.value(1))
                    .map(|(low, high)| (low, high, high - low))
            } else {
                value(row, index).map(|value| {
                    let current = if value >= 0.0 {
                        &mut positive
                    } else {
                        &mut negative
                    };
                    let base = if stacked { *current } else { 0.0 };
                    if stacked {
                        *current += value;
                    }
                    (base, base + value, value)
                })
            };
            bands[index].push(entry);
        }
    }
    let right_series = (layout == L::Line && style.right_axis && series > 1).then(|| {
        style.right_axis_start.map_or(series - 1, |start| {
            start.saturating_sub(1).clamp(1, series - 1)
        })
    });
    let on_right = |index| right_series.is_some_and(|start| index >= start);
    let values = bands
        .iter()
        .enumerate()
        .filter(|(index, _)| !on_right(*index))
        .flat_map(|(_, band)| band.iter().flatten())
        .flat_map(|&(low, high, _)| [if layout == L::Line { high } else { low }, high]);
    let mut area_interval = None;
    let scale = if river {
        Scale {
            min: -river_max * 0.5,
            max: river_max * 0.5,
        }
    } else {
        let raw = Scale::new(
            values,
            options.is_some() || !range && layout != L::Line,
            style.minimum,
            style.maximum,
        );
        if (gradient_demo || category_area || category_line)
            && style.axis_round_y
            && style.axis_interval_y.is_none()
            && style.minimum.is_none()
            && style.maximum.is_none()
        {
            area_interval = area_tick_size(raw);
        }
        rounded(
            raw,
            style.minimum,
            style.maximum,
            style.axis_interval_y.or(area_interval),
            style.axis_round_y,
        )
    };
    let has_area_values = bands.iter().any(|band| band.iter().any(Option::is_some));
    if category_stacked {
        area_reveal.advance_stacked(
            view.hidden,
            has_area_values.then_some(scale),
            series,
            view.unix_seconds,
        );
    } else if category_area || category_line {
        area_reveal.advance(
            view.hidden,
            has_area_values.then_some(scale),
            series,
            view.unix_seconds,
        );
    }
    let right = right_series.map(|s| {
        rounded(
            Scale::new(
                rows[scale_range]
                    .iter()
                    .flat_map(|row| (s..series).filter_map(move |index| row.value(index))),
                options.is_some(),
                style.right_minimum,
                style.right_maximum,
            ),
            style.right_minimum,
            style.right_maximum,
            style.right_interval,
            style.axis_round_y,
        )
    });
    let show_value_ticks = !category_area && !category_line
        || options.is_none()
        || has_area_values
        || style.minimum.is_some()
        || style.maximum.is_some()
        || style.axis_interval_y.is_some();
    let mut axes =
        Axes::new(view, scale, false, right).value_ticks(area_interval, show_value_ticks);
    if river || gradient_demo || options.is_some() {
        let defaults = if river {
            [18.0, 10.0, 27.0, 34.0]
        } else if gradient_demo {
            [49.0, 17.0, 25.0, 45.0]
        } else if matches!(layout, L::Area | L::StackedArea) {
            [
                38.0,
                if right.is_some() { 50.0 } else { 16.0 },
                18.0,
                if style.show_y {
                    if show_value_ticks { 32.0 } else { 7.0 }
                } else {
                    0.0
                },
            ]
        } else if layout == L::RangeArea {
            [38.0, 16.0, 18.0, 21.0]
        } else if layout == L::Line {
            [
                38.0,
                if right.is_some() { 50.0 } else { 10.0 },
                16.0,
                if category_line && !show_value_ticks {
                    7.0
                } else {
                    34.0
                },
            ]
        } else {
            [18.0, if right.is_some() { 50.0 } else { 10.0 }, 27.0, 34.0]
        };
        axes.bounds = style::inset(
            view.rect,
            std::array::from_fn(|edge| {
                let axis_space = if river && style.show_x && style.show_x_label {
                    [0.0, 21.0, 28.0, 21.0][edge]
                } else {
                    0.0
                };
                (style.padding[edge].unwrap_or(defaults[edge]) + axis_space) * view.scale
            }),
        );
        if matches!(layout, L::Area | L::StackedArea)
            && !style.show_y
            && style.padding[3].is_none()
            && !gradient_demo
        {
            axes.bounds.min.x =
                (view.rect.left() - 4.0 * view.scale).max(view.painter.clip_rect().left());
        }
    }
    let bounds = if river {
        style::inset(
            axes.bounds,
            [
                axes.bounds.height() * style.river_top * 0.01,
                0.0,
                axes.bounds.height() * style.river_bottom * 0.01,
                0.0,
            ],
        )
    } else {
        axes.bounds
    };
    if axes.bounds.width() < 4.0 || axes.bounds.height() < 4.0 {
        return;
    }
    let focus = playback
        .as_ref()
        .zip(options)
        .and_then(|(playback, options)| {
            if matches!(layout, L::Area | L::RangeArea | L::StackedArea | L::Stream)
                && !gradient_demo
                && view.pointer.is_none()
                && options.playback == crate::chart_generated::CategoryPlaybackMode::Scroll
            {
                return None;
            }
            Focus::new(
                view,
                if river { axes.bounds } else { bounds },
                playback,
                options,
                false,
            )
        });
    let x_at = |index| axes.bounds.left() + axes.bounds.width() * window.fraction(index);
    let hover = view.pointer.filter(|&pointer| {
        gradient_demo && view.hovered_legend_series.is_none() && bounds.contains(pointer)
    });
    let hovered_band = hover
        .filter(|_| style.opacity > 0.0)
        .and_then(|pointer| {
            stream_hover::Segment::at(
                pointer,
                x_at(0),
                x_at(display_rows.len() - 1),
                display_rows.len(),
                style.smooth,
            )
        })
        .and_then(|segment| {
            let left = x_at(segment.row);
            let right = x_at(segment.row + 1);
            let y = |value| axes.position(scale.unit(value));
            order.iter().rev().find_map(|&index| {
                let (low_left, high_left, _) = bands[index][geometry_range.start + segment.row]?;
                let (low_right, high_right, _) =
                    bands[index][geometry_range.start + segment.row + 1]?;
                let outline = segment.hit([
                    pos2(left, y(high_left)),
                    pos2(right, y(high_right)),
                    pos2(right, y(low_right)),
                    pos2(left, y(low_left)),
                ])?;
                Some((index, outline))
            })
        });
    let focused_series = view
        .hovered_legend_series
        .filter(|&index| view.active(index))
        .or(hovered_band.map(|(index, _)| index));
    if river {
        for (index, row) in display_rows.iter().enumerate() {
            let x = x_at(index);
            if style.grid_x {
                axes.grid(view, x, true);
            }
            axes.x_mark(view, x, &row.label);
        }
        if style.show_x && style.show_x_line {
            axis_line(
                view,
                [axes.bounds.left_bottom(), axes.bounds.right_bottom()],
                style.x_line_width,
                style.x_line_color,
                style.x_line_style,
            );
        }
    } else {
        axes.categories_in_window(view, &shown.clone().collect::<Vec<_>>(), right, window);
    }
    if let Some((focus, options)) = focus.as_ref().zip(options) {
        focus.shade(view, options);
    }
    let reveal = river.then(|| {
        if view.elapsed.is_finite() {
            view.elapsed.clamp(0.0, 1.0) as f32
        } else if view.elapsed.is_nan() || view.elapsed.is_sign_negative() {
            0.0
        } else {
            1.0
        }
    });
    let unclipped =
        (window.shift > 0.0 || reveal.is_some_and(|progress| progress < 1.0)).then(|| {
            let mut clip = Rect::from_min_max(
                pos2(bounds.left(), view.painter.clip_rect().top()),
                pos2(bounds.right(), view.painter.clip_rect().bottom()),
            );
            if let Some(progress) = reveal {
                clip.max.x = egui::lerp(bounds.left()..=bounds.right(), progress);
            }
            let painter = view.painter.with_clip_rect(clip);
            std::mem::replace(&mut view.painter, painter)
        });
    let range_center = range && style.range_area_center_value;
    for index in order {
        let reveal = if category_area || category_line {
            area_reveal.progress(index, view.unix_seconds)
        } else {
            1.0
        };
        let previous_painter = (reveal < 1.0).then(|| {
            let mut clip = view.painter.clip_rect();
            clip.max.x = clip
                .max
                .x
                .min(egui::lerp(bounds.left()..=bounds.right(), reveal));
            let painter = view.painter.with_clip_rect(clip);
            std::mem::replace(&mut view.painter, painter)
        });
        let dimmed = focused_series.is_some_and(|focused| index != focused);
        let band = &bands[index][geometry_range.clone()];
        let position = |value, base, row: &Row| {
            if river {
                bounds.bottom() - bounds.height() * scale.unit(value)
            } else if let Some(right) = right.filter(|_| on_right(index)) {
                axes.right_position(right.unit(value), view)
            } else if category_stacked {
                axes.position(area_reveal.stacked_unit(
                    index,
                    row,
                    value,
                    base,
                    scale,
                    view.unix_seconds,
                ))
            } else if category_area || category_line {
                axes.position(area_reveal.unit(index, value, scale, view.unix_seconds))
            } else {
                axes.position(scale.unit(value))
            }
        };
        let pairs = band
            .iter()
            .enumerate()
            .map(|(i, values)| {
                let (low, high, _) = (*values)?;
                let x = x_at(i);
                let row = &display_rows[i];
                Some((
                    pos2(x, position(low, low, row)),
                    pos2(x, position(high, low, row)),
                ))
            })
            .collect::<Vec<_>>();
        let fill = view.series_color(index);
        if layout != L::Line {
            area_band(
                view,
                &pairs,
                index,
                fill,
                bounds,
                if dimmed { 0.1 } else { 1.0 },
            );
        }
        if range
            && let Some(pointer) = view.pointer
            && let Some(hit_offset) = range_band_hit(&pairs, pointer, style.smooth, view.scale)
        {
            let value = band[hit_offset].map_or(0.0, |(_, _, span)| span);
            view.hit_datum(
                bounds,
                shown.start + hit_offset,
                &display_rows[hit_offset],
                0,
                value,
            );
        }
        if dimmed {
            if let Some(painter) = previous_painter {
                view.painter = painter;
            }
            continue;
        }
        let points = pairs
            .iter()
            .map(|pair| pair.map(|(_, top)| top))
            .collect::<Vec<_>>();
        if river {
            if style.river_border > 0.0 {
                let ink = style::color_or(style.river_border_color, fill);
                for upper in [false, true] {
                    let line = pairs
                        .iter()
                        .flatten()
                        .map(|&(a, b)| if upper { b } else { a })
                        .collect::<Vec<_>>();
                    let line = if style.smooth && line.len() > 1 {
                        legacy_interpolate(&line)
                    } else {
                        line
                    };
                    style::path(
                        &view.painter,
                        line,
                        Stroke::new(style.river_border * view.scale, ink),
                        LineStyle::Solid,
                        0.0,
                    );
                }
            }
        } else if !range {
            draw_line(view, &points, index, fill, axes.bounds);
        }
        if range && style.interval_show_caps {
            let ext = style.ext();
            let base_cap = style::color_or(style.interval_color, fill);
            let bottom_col = style::color_or(ext.interval_bottom_color, base_cap);
            let top_col = style::color_or(ext.interval_top_color, base_cap);
            let connector_stroke = Stroke::new(style.stroke * view.scale, base_cap);
            let custom_cap = ext.interval_cap_width > 0.0
                || ext.interval_cap_height > 0.0
                || ext.interval_cap_radius > 0.0;
            let cap_w = if ext.interval_cap_width > 0.0 {
                ext.interval_cap_width * view.scale
            } else {
                6.0 * view.scale
            };
            let cap_h = if ext.interval_cap_height > 0.0 {
                ext.interval_cap_height * view.scale
            } else {
                (style.stroke * view.scale).max(1.5)
            };
            let cap_size = vec2(cap_w, cap_h);
            let radius =
                (ext.interval_cap_radius * view.scale).clamp(0.0, cap_size.min_elem() * 0.5);
            for &(bottom, top) in pairs.iter().flatten() {
                view.painter.line_segment([bottom, top], connector_stroke);
                for (point, cap_col) in [(bottom, bottom_col), (top, top_col)] {
                    if custom_cap {
                        view.painter.rect_filled(
                            Rect::from_center_size(point, cap_size),
                            radius,
                            cap_col,
                        );
                    } else {
                        view.painter.line_segment(
                            [
                                point - vec2(3.0 * view.scale, 0.0),
                                point + vec2(3.0 * view.scale, 0.0),
                            ],
                            Stroke::new(style.stroke * view.scale, cap_col),
                        );
                    }
                }
            }
        }
        if !range && (!gradient_demo || style.points || style.labels) {
            for ((row, &point), &values) in display_rows.iter().zip(&points).zip(band) {
                if let (Some(point), Some((_, _, value))) = (point, values) {
                    marker(view, point, row, index, value);
                }
            }
        }
        if (!matches!(
            layout,
            L::Line | L::Area | L::RangeArea | L::StackedArea | L::Stream
        ) || gradient_demo && layout == L::StackedArea)
            && let Some(focus) = &focus
        {
            let index = focus.row - shown.start;
            if points.get(index).is_some_and(Option::is_some) {
                area_focus(view, &pairs, index, focus.band);
            }
        }
        if let Some(painter) = previous_painter {
            view.painter = painter;
        }
    }
    if layout == L::Area && options.is_some() && style.points {
        let pointer = view.pointer.take();
        for index in 0..series {
            let Some((old_scale, opacity)) = area_reveal.marker_fade(index, view.unix_seconds)
            else {
                continue;
            };
            let mut faded = view.painter.clone();
            faded.multiply_opacity(opacity);
            let previous_painter = std::mem::replace(&mut view.painter, faded);
            for (offset, row) in display_rows.iter().enumerate() {
                if let Some(value) = row.value(index) {
                    let point = pos2(x_at(offset), axes.position(old_scale.unit(value)));
                    marker(view, point, row, index, value);
                }
            }
            view.painter = previous_painter;
        }
        view.pointer = pointer;
    }
    if range_center && view.active(0) {
        let points = display_rows
            .iter()
            .enumerate()
            .map(|(index, row)| {
                row.value(2)
                    .map(|value| pos2(x_at(index), axes.position(scale.unit(value))))
            })
            .collect::<Vec<_>>();
        let fill = view.series_color(0);
        draw_line(view, &points, 0, fill, axes.bounds);
        for (row, point) in display_rows.iter().zip(points) {
            if let Some((point, value)) = point.zip(row.value(2)) {
                marker(view, point, row, 0, value);
            }
        }
    }
    if let Some(painter) = unclipped {
        view.painter = painter;
    }
    if let Some((focus, options)) = focus.zip(options) {
        focus.guides(view, options);
        let automatic_anchor = if layout == L::Line && view.pointer.is_none() {
            (0..series)
                .filter(|&series| view.active(series))
                .find_map(|series| {
                    let value = rows.get(focus.row)?.value(series)?;
                    let y = if on_right(series) {
                        axes.right_position(right?.unit(value), view)
                    } else {
                        axes.position(scale.unit(value))
                    };
                    Some(pos2(x_at(focus.row.checked_sub(shown.start)?), y))
                })
        } else {
            None
        };
        focus.tooltip(view, options, on_right, automatic_anchor);
    }
    if let Some(pointer) = hover
        && !display_rows.is_empty()
    {
        let row_offset = stream_hover::row_index(bounds, display_rows.len(), slots, pointer);
        let row = &display_rows[row_offset];
        let hit_series = hovered_band.map(|(s, _)| s).or_else(|| {
            style
                .stream_tooltip_axis_trigger
                .then(|| (0..series).find(|&s| view.active(s) && row.value(s).is_some()))
                .flatten()
        });
        if let Some(series_idx) = hit_series
            && view.last_hit.is_none()
        {
            let value = row.value(series_idx).unwrap_or_default();
            view.hit_datum(bounds, shown.start + row_offset, row, series_idx, value);
        }
    }
    if let Some(pointer) = hover.filter(|_| style.tooltip) {
        view.hit = None;
        stream_hover::paint(
            view,
            bounds,
            display_rows,
            slots,
            pointer,
            hovered_band,
            scale,
        );
    }
}

fn range_band_hit(
    pairs: &[Option<(Pos2, Pos2)>],
    pointer: Pos2,
    smooth: bool,
    scale: f32,
) -> Option<usize> {
    if pairs.is_empty() {
        return None;
    }
    let pad_x = 4.0 * scale;
    let pad_y = 3.0 * scale;
    let mut cursor = 0;
    while cursor < pairs.len() {
        if pairs[cursor].is_none() {
            cursor += 1;
            continue;
        }
        let run_start = cursor;
        while cursor < pairs.len() && pairs[cursor].is_some() {
            cursor += 1;
        }
        let run_len = cursor - run_start;
        if run_len == 1 {
            if let Some((low, high)) = pairs[run_start]
                && (low.x - pad_x..=low.x + pad_x).contains(&pointer.x)
                && (low.y.min(high.y) - pad_y..=low.y.max(high.y) + pad_y).contains(&pointer.y)
            {
                return Some(run_start);
            }
            continue;
        }
        let (mut lower, mut upper): (Vec<_>, Vec<_>) =
            pairs[run_start..cursor].iter().flatten().copied().unzip();
        let sub_per_pair = if smooth {
            lower = interpolate(&lower);
            upper = interpolate(&upper);
            SMOOTH_SEGMENTS
        } else {
            1
        };
        let seg_count = lower.len().saturating_sub(1);
        for (seg_idx, (low_seg, high_seg)) in lower.windows(2).zip(upper.windows(2)).enumerate() {
            let x0 = high_seg[0].x;
            let x1 = high_seg[1].x;
            let min_x = if seg_idx == 0 { x0 - pad_x } else { x0 };
            let max_x = if seg_idx + 1 == seg_count {
                x1 + pad_x
            } else {
                x1
            };
            if x1 <= x0 || !(min_x..=max_x).contains(&pointer.x) {
                continue;
            }
            let local_t = ((pointer.x - x0) / (x1 - x0)).clamp(0.0, 1.0);
            let y_low = low_seg[0].y + (low_seg[1].y - low_seg[0].y) * local_t;
            let y_high = high_seg[0].y + (high_seg[1].y - high_seg[0].y) * local_t;
            if (y_low.min(y_high) - pad_y..=y_low.max(y_high) + pad_y).contains(&pointer.y) {
                let left_offset = run_start + seg_idx / sub_per_pair;
                let t = ((seg_idx % sub_per_pair) as f32 + local_t) / sub_per_pair as f32;
                let hit_offset = if t <= 0.5 {
                    left_offset
                } else {
                    (left_offset + 1).min(pairs.len() - 1)
                };
                return Some(hit_offset);
            }
        }
    }
    None
}

fn area_focus(view: &View<'_>, pairs: &[Option<(Pos2, Pos2)>], index: usize, band: Rect) {
    let lower = index.saturating_sub(2);
    let upper = (index + 3).min(pairs.len());
    let start = pairs[lower..index]
        .iter()
        .rposition(Option::is_none)
        .map_or(lower, |i| lower + i + 1);
    let end = pairs[index..upper]
        .iter()
        .position(Option::is_none)
        .map_or(upper, |i| index + i);
    let segment = &pairs[start..end];
    if segment.len() < 2 {
        return;
    }
    let edge = |upper: bool| {
        let points = segment
            .iter()
            .flatten()
            .map(|&(low, high)| if upper { high } else { low })
            .collect::<Vec<_>>();
        let path = if view.chart.style.smooth {
            if view.chart.style.stream_gradient_demo {
                legacy_interpolate(&points)
            } else {
                interpolate(&points)
            }
        } else {
            points
        };
        let mut clipped = Vec::new();
        for points in path.windows(2) {
            let [a, b] = [points[0], points[1]];
            if b.x < band.left() || a.x > band.right() || b.x <= a.x {
                continue;
            }
            let at = |x: f32| a.lerp(b, ((x - a.x) / (b.x - a.x)).clamp(0.0, 1.0));
            if clipped.is_empty() {
                clipped.push(at(band.left()));
            }
            clipped.push(at(band.right()));
        }
        clipped
    };
    let mut outline = edge(true);
    outline.extend(edge(false).into_iter().rev());
    if outline.len() >= 4 {
        view.painter.add(Shape::closed_line(
            outline,
            Stroke::new(view.scale, view.theme_focus_stroke()),
        ));
    }
}

fn area_band(
    view: &View<'_>,
    points: &[Option<(Pos2, Pos2)>],
    series: usize,
    fill: Color32,
    bounds: Rect,
    emphasis: f32,
) {
    let s = &view.chart.style;
    let clip = (view.chart.layout == L::Stream || s.stream_gradient_demo).then_some(bounds);
    let data = view.chart.series.get(series);
    let fill = style::color_or(s.interval_color, fill);
    let top_ink = data.map_or(0, |data| data.area_top_color);
    let bottom_ink = data.map_or(0, |data| data.area_bottom_color);
    let ranged = view.chart.layout == L::RangeArea && s.interval_color != 0;
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    let emphasis = if s.stream_gradient_demo && emphasis < 1.0 {
        emphasis * crate::compositing::area_gradient_opacity_factor(&view.painter)
    } else {
        emphasis
    };
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    let river = view.chart.layout == L::Stream && fill.a() < 255;
    let plot_gradient = (!s.stream_gradient_demo
        && matches!(view.chart.layout, L::Area | L::StackedArea)
        && (top_ink != 0 || bottom_ink != 0))
        .then_some((top_ink.to_be_bytes(), bottom_ink.to_be_bytes()));
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    let gradient_opacity =
        s.opacity * crate::compositing::area_gradient_opacity_factor(&view.painter);
    #[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
    let gradient_opacity = s.opacity;
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    let fill = if ranged || river {
        fill.gamma_multiply(crate::compositing::area_gradient_opacity_factor(
            &view.painter,
        ))
    } else {
        fill
    };
    let top = if ranged {
        fill
    } else if s.stream_gradient_demo {
        style::color_or(top_ink, fill).gamma_multiply(s.opacity)
    } else {
        style::color_or(top_ink, fill.gamma_multiply(s.opacity))
    };
    let bottom = if ranged {
        fill
    } else if s.stream_gradient_demo {
        style::color_or(bottom_ink, fill).gamma_multiply(s.opacity)
    } else {
        style::color_or(
            bottom_ink,
            fill.gamma_multiply(s.opacity * if s.gradient { 0.32 } else { 1.0 }),
        )
    };
    // ECharts applies this gradient over the series' whole area, so two points
    // at the same height have the same color even if the band has different
    // thicknesses at those points.
    let demo_span = s.stream_gradient_demo.then(|| {
        points.iter().flatten().fold(
            (f32::INFINITY, f32::NEG_INFINITY),
            |(minimum, maximum), (low, high)| {
                (
                    minimum.min(high.y).min(low.y),
                    maximum.max(high.y).max(low.y),
                )
            },
        )
    });
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    let export_white = s.background == 0 && crate::compositing::export_white(&view.painter);
    #[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
    let export_white = false;
    let mut mesh = egui::Mesh::default();
    for segment in points.split(Option::is_none) {
        let (mut lower, mut upper): (Vec<_>, Vec<_>) = segment.iter().flatten().copied().unzip();
        if upper.len() < 2 {
            continue;
        }
        if series_smooth(view, series) {
            if clip.is_some() {
                let slices = if s.stream_gradient_demo {
                    stream_hover::SMOOTH_SEGMENTS
                } else {
                    16
                };
                let eased = |line: &[Pos2]| {
                    let mut path = vec![line[0]];
                    path.reserve((line.len() - 1) * slices);
                    for pair in line.windows(2) {
                        for i in 1..=slices {
                            let t = i as f32 / slices as f32;
                            path.push(stream_hover::eased_point(pair[0], pair[1], t));
                        }
                    }
                    path
                };
                lower = eased(&lower);
                upper = eased(&upper);
            } else {
                lower = interpolate(&lower);
                upper = interpolate(&upper);
            }
        }
        for (high, low) in upper.windows(2).zip(lower.windows(2)) {
            if let Some((from, to)) = plot_gradient {
                // Straight RGBA interpolation preserves the RGB of transparent stops.
                // Subdividing limits the error from interpolating premultiplied vertices.
                let sample = |point: Pos2| {
                    let fraction = ((point.y - bounds.top()) / bounds.height()).clamp(0.0, 1.0);
                    area_gradient_color(from, to, fraction, gradient_opacity * emphasis)
                };
                for slice in 0..8 {
                    let start = slice as f32 / 8.0;
                    let end = (slice + 1) as f32 / 8.0;
                    let corners = [
                        high[0].lerp(low[0], start),
                        high[1].lerp(low[1], start),
                        high[1].lerp(low[1], end),
                        high[0].lerp(low[0], end),
                    ];
                    quad(&mut mesh, corners, corners.map(sample));
                }
            } else if let Some((minimum, maximum)) = demo_span {
                let corners = [high[0], high[1], low[1], low[0]];
                let first = top.gamma_multiply(emphasis);
                let last = bottom.gamma_multiply(emphasis);
                let colors = corners.map(|point| {
                    let color = demo_gradient_color(first, last, point.y, minimum, maximum);
                    if export_white {
                        demo_color_on_white(color)
                    } else {
                        color
                    }
                });
                quad(&mut mesh, corners, colors);
            } else {
                let corners = [high[0], high[1], low[1], low[0]];
                let colors = [top, top, bottom, bottom].map(|color| color.gamma_multiply(emphasis));
                quad(&mut mesh, corners, colors);
            }
        }
    }
    if !mesh.is_empty() {
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        let gamma = (plot_gradient.is_some() || ranged || river)
            && crate::compositing::begin_gamma(&view.painter);
        if let Some(rect) = clip {
            view.painter
                .with_clip_rect(view.painter.clip_rect().intersect(rect))
                .add(Shape::mesh(mesh));
        } else {
            view.painter.add(Shape::mesh(mesh));
        }
        #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
        if gamma {
            crate::compositing::end_gamma(&view.painter);
        }
    }
}

fn demo_color_on_white(color: Color32) -> Color32 {
    let [red, green, blue, alpha] = color.to_array();
    let white = 255 - alpha;
    Color32::from_rgb(
        red.saturating_add(white),
        green.saturating_add(white),
        blue.saturating_add(white),
    )
}

fn demo_gradient_color(top: Color32, bottom: Color32, y: f32, min: f32, max: f32) -> Color32 {
    let fraction = ((y - min) / (max - min).max(f32::EPSILON)).clamp(0.0, 1.0);
    let first = top.to_array();
    let last = bottom.to_array();
    let channel = |index| {
        (f32::from(first[index]) * (1.0 - fraction) + f32::from(last[index]) * fraction).round()
            as u8
    };
    Color32::from_rgba_premultiplied(channel(0), channel(1), channel(2), channel(3))
}

#[cfg(test)]
#[test]
fn demo_gradient_uses_series_height_and_keeps_opacity() {
    let top = Color32::from_rgb(128, 255, 165).gamma_multiply(0.8);
    let bottom = Color32::from_rgb(1, 191, 236).gamma_multiply(0.8);
    let at_height = demo_gradient_color(top, bottom, 450.0, 379.0, 482.0);
    let [red, green, blue, _] = demo_color_on_white(at_height).to_array();
    let on_white = [red, green, blue];

    // Sampled from the reference PNG at the same height in the green series.
    for (actual, expected) in on_white.into_iter().zip([83u8, 219, 222]) {
        assert!(
            actual.abs_diff(expected) <= 3,
            "{actual} differs from {expected}"
        );
    }
    assert_eq!(at_height.a(), top.a());
    assert_eq!(demo_gradient_color(top, bottom, 300.0, 379.0, 482.0), top);
    assert_eq!(
        demo_gradient_color(top, bottom, 500.0, 379.0, 482.0),
        bottom
    );
}

fn area_gradient_color(from: [u8; 4], to: [u8; 4], fraction: f32, opacity: f32) -> Color32 {
    let channel = |index| {
        (f32::from(from[index]) * (1.0 - fraction) + f32::from(to[index]) * fraction).round() as u8
    };
    Color32::from_rgba_unmultiplied(channel(0), channel(1), channel(2), channel(3))
        .gamma_multiply(opacity)
}

#[cfg(test)]
#[test]
fn area_gradient_keeps_the_color_of_a_transparent_stop() {
    let midpoint = area_gradient_color([16, 135, 228, 128], [71, 197, 238, 0], 0.5, 0.8);
    let [red, green, blue, alpha] = midpoint.to_srgba_unmultiplied();
    assert_eq!(alpha, 51);
    // Premultiplication and unpremultiplication can round a channel by several units.
    assert!((39..=49).contains(&red));
    assert!((160..=172).contains(&green));
    assert!((226..=238).contains(&blue));
}

fn series_smooth(view: &View<'_>, series: usize) -> bool {
    view.chart
        .series
        .get(series)
        .and_then(|entry| entry.smooth_override)
        .unwrap_or(view.chart.style.smooth)
}

fn draw_line(view: &View<'_>, points: &[Option<Pos2>], series: usize, fill: Color32, bounds: Rect) {
    let s = &view.chart.style;
    let series_entry = view.chart.series.get(series);
    let stroke = series_entry
        .and_then(|entry| entry.line_width_override)
        .unwrap_or(s.stroke)
        * view.scale;
    if stroke == 0.0 {
        return;
    }
    let kind = series_entry.map_or(s.line_style, |entry| entry.line_style);
    let smooth = series_smooth(view, series);
    let gradient = series_entry.and_then(style::Gradient::from_series);
    for segment in points.split(Option::is_none) {
        let segment = segment.iter().flatten().copied().collect::<Vec<_>>();
        if segment.len() < 2 {
            continue;
        }
        let path = if smooth {
            interpolate(&segment)
        } else {
            segment
        };
        if s.line_shadow_blur > 0.0 && s.line_shadow_color != 0 {
            let shadow = color(s.line_shadow_color).gamma_multiply(0.44);
            style::path(
                &view.painter,
                path.clone(),
                Stroke::new(stroke + s.line_shadow_blur * view.scale, shadow),
                kind,
                5.0 * view.scale,
            );
        }
        if let Some(gradient) = gradient.filter(|_| kind == LineStyle::Solid) {
            let axis = gradient.angle.to_radians();
            let along = vec2(axis.sin(), -axis.cos());
            let span = bounds.width() * along.x.abs() + bounds.height() * along.y.abs();
            for segment in path.windows(2) {
                let center = segment[0].lerp(segment[1], 0.5);
                let ink =
                    gradient.sample((center - bounds.center()).dot(along) / span.max(1.0) + 0.5);
                view.painter
                    .line_segment([segment[0], segment[1]], Stroke::new(stroke, ink));
            }
        } else {
            style::path(
                &view.painter,
                path.clone(),
                Stroke::new(stroke, fill),
                kind,
                5.0 * view.scale,
            );
        }
        if s.flow_enabled && path.len() >= 2 {
            let mut lens = Vec::with_capacity(path.len());
            lens.push(0.0_f32);
            for pair in path.windows(2) {
                lens.push(lens.last().copied().unwrap_or(0.0) + pair[0].distance(pair[1]));
            }
            let total_len = lens.last().copied().unwrap_or(0.0);
            if total_len > f32::EPSILON {
                let flow_col = style::color_or(s.flow_color, lighter(fill, 0.55));
                let rate = f64::from(s.flow_speed) * 0.35;
                let phase = if view.unix_seconds.is_finite()
                    && rate.is_finite()
                    && rate.abs() > f64::EPSILON
                {
                    let period = (1.0 / rate).abs();
                    (view.unix_seconds.rem_euclid(period) * rate).rem_euclid(1.0) as f32
                } else {
                    0.0
                };
                let head = phase * total_len;
                let tail = (head - total_len * 0.16).max(0.0);
                let mut pulse_pts = Vec::new();
                for (i, pair) in lens.windows(2).enumerate() {
                    let (a, b) = (pair[0], pair[1]);
                    if b < tail || a > head || b <= a {
                        continue;
                    }
                    let lerp_pt = |dist: f32| {
                        let t = ((dist - a) / (b - a)).clamp(0.0, 1.0);
                        path[i].lerp(path[i + 1], t)
                    };
                    if pulse_pts.is_empty() {
                        pulse_pts.push(lerp_pt(a.max(tail)));
                    }
                    pulse_pts.push(lerp_pt(b.min(head)));
                }
                if pulse_pts.len() >= 2 {
                    view.painter.add(Shape::line(
                        pulse_pts,
                        Stroke::new((stroke * 1.75).max(2.0 * view.scale), flow_col),
                    ));
                }
                let head_idx = lens.partition_point(|d| *d < head).clamp(1, path.len() - 1);
                let seg_span = (lens[head_idx] - lens[head_idx - 1]).max(f32::EPSILON);
                let head_pt = path[head_idx - 1].lerp(
                    path[head_idx],
                    ((head - lens[head_idx - 1]) / seg_span).clamp(0.0, 1.0),
                );
                view.painter
                    .circle_filled(head_pt, (stroke * 1.6).max(2.5 * view.scale), flow_col);
            }
        }
    }
}

const SMOOTH_SEGMENTS: usize = 16;

// Keep adjacent area edges on the same x samples so their fills and hit tests
// share a vertical boundary even when their Bézier control points differ.
fn interpolate(path: &[Pos2]) -> Vec<Pos2> {
    if path.len() < 2 {
        return path.to_vec();
    }

    let mut controls = Vec::with_capacity(path.len());
    controls.push((path[0], path[0]));
    for points in path.windows(3) {
        let [previous, current, next] = [points[0], points[1], points[2]];
        let previous_length = previous.distance(current);
        let next_length = current.distance(next);
        if previous_length <= f32::EPSILON || next_length <= f32::EPSILON {
            controls.push((current, current));
            continue;
        }

        let constrain = |point: Pos2, a: Pos2, b: Pos2| {
            pos2(
                point.x.clamp(a.x.min(b.x), a.x.max(b.x)),
                point.y.clamp(a.y.min(b.y), a.y.max(b.y)),
            )
        };
        let tangent = (next - previous) * 0.5;
        let outgoing = constrain(
            current + tangent * (next_length / (previous_length + next_length)),
            current,
            next,
        );
        let incoming = constrain(
            current - (outgoing - current) * (previous_length / next_length),
            previous,
            current,
        );
        let outgoing = current + (current - incoming) * (next_length / previous_length);
        controls.push((incoming, outgoing));
    }
    let last = path[path.len() - 1];
    controls.push((last, last));

    let mut result = Vec::with_capacity((path.len() - 1) * SMOOTH_SEGMENTS + 1);
    result.push(path[0]);
    for (index, pair) in path.windows(2).enumerate() {
        let [start, end] = [pair[0], pair[1]];
        let [control_1, control_2] = [controls[index].1, controls[index + 1].0];
        let at = |t: f32| {
            let u = 1.0 - t;
            let weights = [u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t];
            pos2(
                start.x * weights[0]
                    + control_1.x * weights[1]
                    + control_2.x * weights[2]
                    + end.x * weights[3],
                start.y * weights[0]
                    + control_1.y * weights[1]
                    + control_2.y * weights[2]
                    + end.y * weights[3],
            )
        };
        for step in 1..SMOOTH_SEGMENTS {
            let fraction = step as f32 / SMOOTH_SEGMENTS as f32;
            let x = egui::lerp(start.x..=end.x, fraction);
            let t = if start.x == end.x {
                fraction
            } else {
                let ascending = start.x < end.x;
                let (mut low, mut high) = (0.0, 1.0);
                for _ in 0..16 {
                    let middle = (low + high) * 0.5;
                    if (at(middle).x < x) == ascending {
                        low = middle;
                    } else {
                        high = middle;
                    }
                }
                (low + high) * 0.5
            };
            result.push(pos2(x, at(t).y));
        }
        result.push(end);
    }
    result
}

#[cfg(test)]
#[test]
fn smooth_curve_matches_reference_at_peaks_and_valleys() {
    let path = [
        pos2(812.0, 556.0),
        pos2(890.0, 611.0),
        pos2(968.0, 637.0),
        pos2(1046.0, 564.0),
        pos2(1124.0, 617.0),
    ];
    let curve = interpolate(&path);
    for (segment, step, expected_y) in [
        (0, 4, 572.381),
        (1, 8, 630.709),
        (2, 4, 630.661),
        (2, 8, 602.551),
        (2, 12, 571.334),
        (3, 8, 579.499),
    ] {
        let actual = curve[segment * SMOOTH_SEGMENTS + step].y;
        assert!(
            (actual - expected_y).abs() < 0.02,
            "{actual} != {expected_y}"
        );
    }
    for (index, point) in path.into_iter().enumerate() {
        assert_eq!(curve[index * SMOOTH_SEGMENTS], point);
    }
}

#[cfg(test)]
#[test]
fn smooth_area_edges_share_x_samples_and_handle_repeated_points() {
    let lower = interpolate(&[pos2(0.0, 0.0), pos2(40.0, 5.0), pos2(80.0, 0.0)]);
    let upper = interpolate(&[pos2(0.0, 10.0), pos2(40.0, 30.0), pos2(80.0, 11.0)]);
    assert_eq!(lower.len(), upper.len());
    assert!(lower.iter().zip(upper).all(|(low, high)| low.x == high.x));

    let repeated = interpolate(&[pos2(0.0, 1.0), pos2(0.0, 1.0), pos2(20.0, 3.0)]);
    assert!(
        repeated
            .iter()
            .all(|point| point.x.is_finite() && point.y.is_finite())
    );
}

fn legacy_interpolate(path: &[Pos2]) -> Vec<Pos2> {
    let mut points = Vec::with_capacity(path.len() * 6);
    points.push(path[0]);
    for (i, pair) in path.windows(2).enumerate() {
        let [a, b] = [pair[0], pair[1]];
        let before = path[i.saturating_sub(1)];
        let after = path[(i + 2).min(path.len() - 1)];
        let slope_a = (b.y - before.y) * 0.5;
        let slope_b = (after.y - a.y) * 0.5;
        for j in 1..=6 {
            let t = j as f32 / 6.0;
            let (square, cube) = (t * t, t * t * t);
            let y = (2.0 * cube - 3.0 * square + 1.0) * a.y
                + (cube - 2.0 * square + t) * slope_a
                + (-2.0 * cube + 3.0 * square) * b.y
                + (cube - square) * slope_b;
            points.push(pos2(
                a.x + (b.x - a.x) * t,
                y.clamp(a.y.min(b.y), a.y.max(b.y)),
            ));
        }
    }
    points
}

fn marker(view: &mut View<'_>, point: Pos2, row: &Row, series: usize, value: f64) {
    let s = &view.chart.style;
    let series_entry = view.chart.series.get(series);
    let shape = series_entry
        .and_then(|entry| entry.point_shape_override)
        .unwrap_or(s.point_shape);
    let radius = series_entry
        .and_then(|entry| entry.point_radius_override)
        .unwrap_or(s.marker)
        * view.scale;
    let show_points = s.points
        || series_entry
            .and_then(|entry| entry.point_shape_override)
            .is_some_and(|override_shape| override_shape != PointShape::None);
    if show_points && shape != PointShape::None && radius > 0.0 {
        let fill = view.series_color(series);
        if s.point_glow_blur > 0.0 && s.point_glow_color != 0 {
            view.painter.circle_filled(
                point,
                radius + s.point_glow_blur * view.scale,
                color(s.point_glow_color).gamma_multiply(0.4),
            );
        }
        if view.chart.style.category_options.is_some() {
            let bg = view.theme_surface_bg();
            match shape {
                PointShape::SquareEmpty => {
                    view.painter.rect_filled(
                        Rect::from_center_size(point, Vec2::splat(radius * 2.0)),
                        0,
                        if view.chart.dual_axis().is_some()
                            || matches!(view.chart.layout, L::Line | L::Area)
                        {
                            Color32::WHITE
                        } else {
                            bg
                        },
                    );
                }
                PointShape::EmptyCircle => {
                    view.painter.circle_filled(point, radius, bg);
                }
                _ => {}
            }
        }
        style::point(
            &view.painter,
            point,
            radius,
            fill,
            shape,
            Stroke::new(
                s.point_stroke_width * view.scale,
                style::color_or(s.point_stroke_color, fill),
            ),
        );
    }
    view.label(
        point - vec2(0.0, radius + s.label_spacing * view.scale),
        Align2::CENTER_BOTTOM,
        row,
        value,
    );
    view.hit(
        Rect::from_center_size(point, Vec2::splat((radius * 2.0).max(15.0))),
        row,
        series,
        value,
    );
}

pub fn path_animation(view: &mut View<'_>) {
    let s = &view.chart.style;
    let frame = if s.path_fit_square || s.path_svg_viewbox {
        Rect::from_center_size(view.rect.center(), Vec2::splat(view.rect.size().min_elem()))
    } else {
        view.rect
    };
    let mut marks = Vec::new();
    let svg_pts = if !s.svg_path_d.is_empty() {
        parse_svg_path_d(&s.svg_path_d)
    } else {
        Vec::new()
    };
    let path = if svg_pts.len() >= 2 && s.path_svg_viewbox {
        svg_pts
            .into_iter()
            .map(|p| frame.min + p.to_vec2() * (frame.width() / 500.0))
            .collect::<Vec<_>>()
    } else if svg_pts.len() >= 2 {
        let mut min_p = svg_pts[0];
        let mut max_p = svg_pts[0];
        for &p in &svg_pts {
            min_p.x = min_p.x.min(p.x);
            min_p.y = min_p.y.min(p.y);
            max_p.x = max_p.x.max(p.x);
            max_p.y = max_p.y.max(p.y);
        }
        let span_x = (max_p.x - min_p.x).max(1.0);
        let span_y = (max_p.y - min_p.y).max(1.0);
        let pad = 8.0 * view.scale;
        let inner = frame.shrink(pad.min(frame.width() * 0.25).min(frame.height() * 0.25));
        let fit = (inner.width() / span_x).min(inner.height() / span_y);
        let mapped_w = span_x * fit;
        let mapped_h = span_y * fit;
        let ox = inner.center().x - mapped_w * 0.5;
        let oy = inner.center().y - mapped_h * 0.5;
        svg_pts
            .into_iter()
            .map(|p| pos2(ox + (p.x - min_p.x) * fit, oy + (p.y - min_p.y) * fit))
            .collect::<Vec<_>>()
    } else {
        marks = view
            .chart
            .rows
            .iter()
            .take(100)
            .filter_map(|row| {
                let (x, y) = (row.x?, row.value(0)?);
                Some((
                    row,
                    pos2(
                        frame.left() + frame.width() * x.clamp(0.0, 1.0) as f32,
                        frame.top() + frame.height() * y.clamp(0.0, 1.0) as f32,
                    ),
                ))
            })
            .collect::<Vec<_>>();
        if marks.len() < 2 {
            return;
        }
        if s.path_closed && marks.first().map(|mark| mark.1) != marks.last().map(|mark| mark.1) {
            marks.push(marks[0]);
        }
        let points = marks.iter().map(|mark| mark.1).collect::<Vec<_>>();
        if s.smooth {
            legacy_interpolate(&points)
        } else {
            points
        }
    };
    if path.len() < 2 {
        return;
    }
    let ink = style::color_or(s.path_line_color, view.series_color(0));
    let path_scale = if s.path_svg_viewbox {
        frame.width() / 500.0
    } else {
        view.scale
    };
    let line_width = if s.path_line_width > 0.0 {
        s.path_line_width
    } else {
        s.stroke
    };
    if s.graph_fill != 0 && path.len() >= 3 {
        let fill_col = color(s.graph_fill);
        let centroid = path.iter().fold(Vec2::ZERO, |acc, p| acc + p.to_vec2()) / path.len() as f32;
        let center_pt = centroid.to_pos2();
        let mut mesh = egui::Mesh::default();
        for pair in path.windows(2) {
            let base = mesh.vertices.len() as u32;
            for pt in [center_pt, pair[0], pair[1]] {
                mesh.colored_vertex(pt, fill_col);
            }
            mesh.add_triangle(base, base + 1, base + 2);
        }
        if s.path_closed
            && let (Some(&first), Some(&last)) = (path.first(), path.last())
            && first != last
        {
            let base = mesh.vertices.len() as u32;
            for pt in [center_pt, last, first] {
                mesh.colored_vertex(pt, fill_col);
            }
            mesh.add_triangle(base, base + 1, base + 2);
        }
        if !mesh.is_empty() {
            view.painter.add(Shape::mesh(mesh));
        }
    }
    view.painter.add(Shape::line(
        path.clone(),
        Stroke::new(line_width * path_scale, ink),
    ));
    let hit_width = (line_width * 0.5).max(4.0) * view.scale;
    if let Some(pointer) = view.pointer {
        let on_path = path.windows(2).any(|pair| {
            let delta = pair[1] - pair[0];
            let offset = pointer - pair[0];
            let t = (offset.dot(delta) / delta.length_sq().max(f32::EPSILON)).clamp(0.0, 1.0);
            (offset - t * delta).length_sq() <= hit_width * hit_width
        });
        if on_path {
            if let Some(&(row, _)) = marks.iter().min_by(|a, b| {
                a.1.distance_sq(pointer)
                    .total_cmp(&b.1.distance_sq(pointer))
            }) {
                view.hit(view.rect, row, 0, row.value(0).unwrap_or_default());
            } else if let Some(row) = view.chart.rows.first() {
                view.hit_datum(view.rect, 0, row, 0, row.value(0).unwrap_or_default());
            }
        }
    }
    if !s.path_show_marker {
        return;
    }
    let mut lengths = Vec::with_capacity(path.len());
    lengths.push(0.0);
    for pair in path.windows(2) {
        lengths.push(lengths.last().copied().unwrap_or_default() + pair[0].distance(pair[1]));
    }
    let total = lengths.last().copied().unwrap_or_default();
    let delay = if s.path_animation_delay.is_finite() {
        s.path_animation_delay
    } else {
        0.0
    };
    let dur = if s.duration.is_finite() && s.duration > 0.0 {
        s.duration
    } else {
        1.0
    };
    let raw_elapsed = if s.animate && view.elapsed.is_finite() {
        (view.elapsed - delay).max(0.0)
    } else {
        0.0
    };
    let phase = if s.path_loop {
        (raw_elapsed.rem_euclid(dur) / dur).clamp(0.0, 1.0)
    } else if s.animate && view.elapsed.is_infinite() && view.elapsed.is_sign_positive() {
        1.0
    } else {
        (raw_elapsed / dur).clamp(0.0, 1.0)
    };
    let distance = total * phase as f32;
    let index = lengths
        .partition_point(|length| *length < distance)
        .clamp(1, path.len() - 1);
    let segment_length = lengths[index] - lengths[index - 1];
    let marker = path[index - 1].lerp(
        path[index],
        (distance - lengths[index - 1]) / segment_length.max(f32::EPSILON),
    );
    let marker_ink = style::color_or(s.path_marker_color, ink);
    let width = s.path_trail_width * path_scale;
    let radius = if s.path_trail && total > f32::EPSILON {
        let trail_length = (s.path_trail_length * path_scale).min(total);
        let spans = if s.path_svg_viewbox {
            let end = distance + trail_length;
            let closed = path.first() == path.last();
            let wrapped = if s.path_loop && closed {
                (end - total).max(0.0)
            } else {
                0.0
            };
            [(distance, end.min(total)), (0.0, wrapped)]
        } else {
            let from = distance - trail_length;
            [
                (from.max(0.0), distance),
                if s.path_loop && s.path_closed && from < 0.0 {
                    (total + from, total)
                } else {
                    (0.0, 0.0)
                },
            ]
        };
        for (start, end) in spans {
            for (i, seg_marks) in lengths.windows(2).enumerate() {
                let (a, b) = (seg_marks[0].max(start), seg_marks[1].min(end));
                if b <= a {
                    continue;
                }
                let point = |position| {
                    path[i].lerp(
                        path[i + 1],
                        (position - seg_marks[0]) / (seg_marks[1] - seg_marks[0]),
                    )
                };
                view.painter
                    .line_segment([point(a), point(b)], Stroke::new(width, marker_ink));
            }
        }
        width * 0.5
    } else {
        s.marker * path_scale
    };
    if s.path_svg_viewbox {
        if !s.path_trail {
            if s.path_marker_square {
                let dir = if s.graph_auto_rotation {
                    (path[index] - path[index - 1]).normalized()
                } else {
                    Vec2::X
                };
                let perp = vec2(-dir.y, dir.x);
                polygon(
                    &view.painter,
                    vec![
                        marker + (dir + perp) * radius,
                        marker + (-dir + perp) * radius,
                        marker + (-dir - perp) * radius,
                        marker + (dir - perp) * radius,
                    ],
                    marker_ink,
                );
            } else {
                view.painter.circle_filled(marker, radius, marker_ink);
            }
        }
        return;
    }
    if s.graph_auto_rotation {
        let dir = (path[index] - path[index - 1]).normalized();
        let perp = vec2(-dir.y, dir.x);
        let r = radius.max(4.0 * view.scale);
        let tip = marker + dir * r * 1.6;
        let left = marker - dir * r * 0.9 + perp * r;
        let right = marker - dir * r * 0.9 - perp * r;
        polygon(&view.painter, vec![tip, left, right], marker_ink);
    } else {
        view.painter.circle_filled(marker, radius, marker_ink);
    }
}

pub(crate) fn parse_svg_path_d(d: &str) -> Vec<Pos2> {
    parse_svg_subpaths(d).into_iter().flatten().collect()
}

pub(super) fn parse_svg_subpaths(d: &str) -> Vec<Vec<Pos2>> {
    let tokens = tokenize_svg_path(d);
    let mut out = Vec::new();
    let mut paths = Vec::new();
    let mut i = 0;
    let mut cmd = b'\0';
    let mut cur = Pos2::ZERO;
    let mut start = Pos2::ZERO;
    let mut last_ctrl: Option<Pos2> = None;
    let mut prev_cmd = b'\0';

    let next_num = |idx: &mut usize| -> Option<f32> {
        if let Some(SvgTok::Num(v)) = tokens.get(*idx) {
            *idx += 1;
            Some(*v)
        } else {
            None
        }
    };

    while i < tokens.len() {
        if let SvgTok::Cmd(c) = tokens[i] {
            cmd = c;
            i += 1;
            if matches!(cmd, b'Z' | b'z') {
                if cur != start {
                    out.push(start);
                }
                cur = start;
                last_ctrl = None;
                prev_cmd = cmd;
                continue;
            }
        } else if matches!(cmd, b'\0' | b'Z' | b'z') {
            i += 1;
            continue;
        }

        let rel = cmd.is_ascii_lowercase();
        let abs_pt = |x: f32, y: f32, cur: Pos2| {
            if rel {
                pos2(cur.x + x, cur.y + y)
            } else {
                pos2(x, y)
            }
        };

        match cmd {
            b'M' | b'm' => {
                if let (Some(x), Some(y)) = (next_num(&mut i), next_num(&mut i)) {
                    if !out.is_empty() {
                        paths.push(std::mem::take(&mut out));
                    }
                    cur = abs_pt(x, y, cur);
                    start = cur;
                    out.push(cur);
                    last_ctrl = None;
                    prev_cmd = cmd;
                    cmd = if rel { b'l' } else { b'L' };
                } else {
                    break;
                }
            }
            b'L' | b'l' => {
                if let (Some(x), Some(y)) = (next_num(&mut i), next_num(&mut i)) {
                    cur = abs_pt(x, y, cur);
                    out.push(cur);
                    last_ctrl = None;
                    prev_cmd = cmd;
                } else {
                    break;
                }
            }
            b'H' | b'h' => {
                if let Some(x) = next_num(&mut i) {
                    cur = pos2(if rel { cur.x + x } else { x }, cur.y);
                    out.push(cur);
                    last_ctrl = None;
                    prev_cmd = cmd;
                } else {
                    break;
                }
            }
            b'V' | b'v' => {
                if let Some(y) = next_num(&mut i) {
                    cur = pos2(cur.x, if rel { cur.y + y } else { y });
                    out.push(cur);
                    last_ctrl = None;
                    prev_cmd = cmd;
                } else {
                    break;
                }
            }
            b'C' | b'c' => {
                if let (Some(x1), Some(y1), Some(x2), Some(y2), Some(x), Some(y)) = (
                    next_num(&mut i),
                    next_num(&mut i),
                    next_num(&mut i),
                    next_num(&mut i),
                    next_num(&mut i),
                    next_num(&mut i),
                ) {
                    let c1 = abs_pt(x1, y1, cur);
                    let c2 = abs_pt(x2, y2, cur);
                    let end = abs_pt(x, y, cur);
                    flatten_cubic(cur, c1, c2, end, &mut out);
                    cur = end;
                    last_ctrl = Some(c2);
                    prev_cmd = cmd;
                } else {
                    break;
                }
            }
            b'S' | b's' => {
                if let (Some(x2), Some(y2), Some(x), Some(y)) = (
                    next_num(&mut i),
                    next_num(&mut i),
                    next_num(&mut i),
                    next_num(&mut i),
                ) {
                    let c1 = if matches!(prev_cmd, b'C' | b'c' | b'S' | b's') {
                        last_ctrl.map_or(cur, |lc| pos2(2.0 * cur.x - lc.x, 2.0 * cur.y - lc.y))
                    } else {
                        cur
                    };
                    let c2 = abs_pt(x2, y2, cur);
                    let end = abs_pt(x, y, cur);
                    flatten_cubic(cur, c1, c2, end, &mut out);
                    cur = end;
                    last_ctrl = Some(c2);
                    prev_cmd = cmd;
                } else {
                    break;
                }
            }
            b'Q' | b'q' => {
                if let (Some(x1), Some(y1), Some(x), Some(y)) = (
                    next_num(&mut i),
                    next_num(&mut i),
                    next_num(&mut i),
                    next_num(&mut i),
                ) {
                    let c1 = abs_pt(x1, y1, cur);
                    let end = abs_pt(x, y, cur);
                    flatten_quad(cur, c1, end, &mut out);
                    cur = end;
                    last_ctrl = Some(c1);
                    prev_cmd = cmd;
                } else {
                    break;
                }
            }
            b'T' | b't' => {
                if let (Some(x), Some(y)) = (next_num(&mut i), next_num(&mut i)) {
                    let c1 = if matches!(prev_cmd, b'Q' | b'q' | b'T' | b't') {
                        last_ctrl.map_or(cur, |lc| pos2(2.0 * cur.x - lc.x, 2.0 * cur.y - lc.y))
                    } else {
                        cur
                    };
                    let end = abs_pt(x, y, cur);
                    flatten_quad(cur, c1, end, &mut out);
                    cur = end;
                    last_ctrl = Some(c1);
                    prev_cmd = cmd;
                } else {
                    break;
                }
            }
            b'A' | b'a' => {
                if let (
                    Some(rx),
                    Some(ry),
                    Some(rot),
                    Some(large_arc),
                    Some(sweep_flag),
                    Some(x),
                    Some(y),
                ) = (
                    next_num(&mut i),
                    next_num(&mut i),
                    next_num(&mut i),
                    next_num(&mut i),
                    next_num(&mut i),
                    next_num(&mut i),
                    next_num(&mut i),
                ) {
                    let end = abs_pt(x, y, cur);
                    flatten_arc(
                        cur,
                        end,
                        rx,
                        ry,
                        rot,
                        large_arc != 0.0,
                        sweep_flag != 0.0,
                        &mut out,
                    );
                    cur = end;
                    last_ctrl = None;
                    prev_cmd = cmd;
                } else {
                    break;
                }
            }
            _ => break,
        }
    }
    if !out.is_empty() {
        paths.push(out);
    }
    paths
}

enum SvgTok {
    Cmd(u8),
    Num(f32),
}

fn tokenize_svg_path(d: &str) -> Vec<SvgTok> {
    let bytes = d.as_bytes();
    let mut tokens = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_whitespace() || b == b',' {
            i += 1;
            continue;
        }
        if b.is_ascii_alphabetic() {
            tokens.push(SvgTok::Cmd(b));
            i += 1;
            continue;
        }
        let start = i;
        if matches!(b, b'+' | b'-') {
            i += 1;
        }
        let mut seen_dot = false;
        let mut seen_exp = false;
        while i < bytes.len() {
            let c = bytes[i];
            if c.is_ascii_digit() {
                i += 1;
            } else if c == b'.' && !seen_dot && !seen_exp {
                seen_dot = true;
                i += 1;
            } else if matches!(c, b'e' | b'E') && !seen_exp {
                seen_exp = true;
                i += 1;
                if bytes.get(i).is_some_and(|n| matches!(*n, b'+' | b'-')) {
                    i += 1;
                }
            } else {
                break;
            }
        }
        if i > start
            && let Ok(val) = d[start..i].parse::<f32>()
            && val.is_finite()
        {
            tokens.push(SvgTok::Num(val));
        } else {
            i += 1;
        }
    }
    tokens
}

fn flatten_cubic(p0: Pos2, c1: Pos2, c2: Pos2, p1: Pos2, out: &mut Vec<Pos2>) {
    const STEPS: usize = 12;
    for step in 1..=STEPS {
        let t = step as f32 / STEPS as f32;
        let mt = 1.0 - t;
        let w0 = mt * mt * mt;
        let w1 = 3.0 * mt * mt * t;
        let w2 = 3.0 * mt * t * t;
        let w3 = t * t * t;
        out.push(pos2(
            w0 * p0.x + w1 * c1.x + w2 * c2.x + w3 * p1.x,
            w0 * p0.y + w1 * c1.y + w2 * c2.y + w3 * p1.y,
        ));
    }
}

fn flatten_quad(p0: Pos2, c1: Pos2, p1: Pos2, out: &mut Vec<Pos2>) {
    const STEPS: usize = 10;
    for step in 1..=STEPS {
        let t = step as f32 / STEPS as f32;
        let mt = 1.0 - t;
        out.push(pos2(
            mt * mt * p0.x + 2.0 * mt * t * c1.x + t * t * p1.x,
            mt * mt * p0.y + 2.0 * mt * t * c1.y + t * t * p1.y,
        ));
    }
}

#[allow(clippy::too_many_arguments)]
fn flatten_arc(
    p0: Pos2,
    p1: Pos2,
    rx_in: f32,
    ry_in: f32,
    x_rot_deg: f32,
    large_arc: bool,
    sweep: bool,
    out: &mut Vec<Pos2>,
) {
    let mut rx = rx_in.abs();
    let mut ry = ry_in.abs();
    if rx <= 1.0e-4 || ry <= 1.0e-4 || (p0.x - p1.x).abs() + (p0.y - p1.y).abs() <= 1.0e-4 {
        out.push(p1);
        return;
    }
    let phi = x_rot_deg.to_radians();
    let (sin_phi, cos_phi) = phi.sin_cos();
    let dx2 = (p0.x - p1.x) * 0.5;
    let dy2 = (p0.y - p1.y) * 0.5;
    let x1p = cos_phi * dx2 + sin_phi * dy2;
    let y1p = -sin_phi * dx2 + cos_phi * dy2;
    let lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
    if lambda > 1.0 {
        let s = lambda.sqrt();
        rx *= s;
        ry *= s;
    }
    let rx2 = rx * rx;
    let ry2 = ry * ry;
    let num = (rx2 * ry2 - rx2 * y1p * y1p - ry2 * x1p * x1p).max(0.0);
    let den = (rx2 * y1p * y1p + ry2 * x1p * x1p).max(1.0e-6);
    let sign = if large_arc == sweep { -1.0 } else { 1.0 };
    let coef = sign * (num / den).sqrt();
    let cxp = coef * (rx * y1p) / ry;
    let cyp = coef * -(ry * x1p) / rx;
    let cx = cos_phi * cxp - sin_phi * cyp + (p0.x + p1.x) * 0.5;
    let cy = sin_phi * cxp + cos_phi * cyp + (p0.y + p1.y) * 0.5;
    let angle_between = |ux: f32, uy: f32, vx: f32, vy: f32| -> f32 {
        let dot = ux * vx + uy * vy;
        let len = ((ux * ux + uy * uy) * (vx * vx + vy * vy))
            .sqrt()
            .max(1.0e-6);
        let a = (dot / len).clamp(-1.0, 1.0).acos();
        if ux * vy - uy * vx < 0.0 { -a } else { a }
    };
    let ux = (x1p - cxp) / rx;
    let uy = (y1p - cyp) / ry;
    let vx = (-x1p - cxp) / rx;
    let vy = (-y1p - cyp) / ry;
    let theta1 = angle_between(1.0, 0.0, ux, uy);
    let mut dtheta = angle_between(ux, uy, vx, vy);
    if !sweep && dtheta > 0.0 {
        dtheta -= std::f32::consts::TAU;
    } else if sweep && dtheta < 0.0 {
        dtheta += std::f32::consts::TAU;
    }
    const STEPS: usize = 16;
    for step in 1..=STEPS {
        let theta = theta1 + dtheta * (step as f32 / STEPS as f32);
        let (st, ct) = theta.sin_cos();
        let x = cos_phi * rx * ct - sin_phi * ry * st + cx;
        let y = sin_phi * rx * ct + cos_phi * ry * st + cy;
        out.push(pos2(x, y));
    }
}

pub fn path(view: &mut View<'_>) {
    let s = &view.chart.style;
    let total_rows = view.chart.rows.len().min(30);
    let available = view
        .zoom_rows
        .clone()
        .map(|range| range.start.min(total_rows)..range.end.min(total_rows))
        .unwrap_or(0..total_rows);
    if available.is_empty() {
        return;
    }
    let visible = view.row_count().min(available.len());
    let playback = s.category_options.as_ref().map(|options| {
        Playback::new(
            options,
            available.len(),
            CategoryWindow::new(visible, true),
            (s.animate || s.row_carousel).then_some(view.elapsed),
        )
        .offset_rows(available.start)
    });
    let shown_range = playback
        .as_ref()
        .map_or(available.start..available.start + visible, |playback| {
            playback.rows.clone()
        });
    let shown_start = shown_range.start.min(total_rows);
    let shown_end = shown_range.end.min(total_rows);
    let rows = &view.chart.rows[shown_start..shown_end];
    if rows.is_empty() {
        return;
    }
    let xs = rows.iter().enumerate().map(|(offset, row)| {
        row.x
            .filter(|v| v.is_finite())
            .unwrap_or((shown_start + offset) as f64)
    });
    let x = rounded(
        Scale::new(xs.clone(), s.path_nice_axes, None, None),
        None,
        None,
        None,
        s.path_nice_axes,
    );
    let y = rounded(
        Scale::new(
            rows.iter().map(|row| row.value(0).unwrap_or_default()),
            true,
            s.minimum,
            s.maximum,
        ),
        s.minimum,
        s.maximum,
        s.axis_interval_y,
        s.path_nice_axes,
    );
    let mut axes = Axes::new(view, y, false, None);
    if s.path_nice_axes {
        let bottom = s.legend && s.legend_position == LegendPosition::BottomCenter;
        let left = s.legend && s.legend_position == LegendPosition::Left;
        let defaults = [
            if s.legend && !bottom { 50.0 } else { 18.0 },
            30.0,
            if bottom { 40.0 } else { 31.0 },
            if left { 84.0 } else { 38.0 },
        ];
        axes.bounds = style::inset(
            view.rect,
            std::array::from_fn(|i| s.padding[i].unwrap_or(defaults[i]) * view.scale),
        );
    }
    axes.frame(view, None);
    let bounds = axes.bounds;
    let x_at = |value| bounds.left() + x.unit(value) * bounds.width();
    if s.path_category_x {
        for (i, (row, value)) in rows
            .iter()
            .zip(xs.clone())
            .enumerate()
            .step_by(rows.len().div_ceil(8).max(1))
        {
            let name = if row.column.is_empty() {
                (shown_start + i + 1).to_string()
            } else {
                row.column.clone()
            };
            axes.x_mark(view, x_at(value), &name);
        }
    } else {
        for tick in 0..=5 {
            let value = x.value(f64::from(tick) / 5.0);
            let at = x_at(value);
            if s.grid_x {
                axes.grid(view, at, true);
            }
            axes.x_mark(view, at, &super::axes::format_x_number(view, value, 0));
        }
    }
    if !view.active(0) {
        return;
    }
    let points = rows
        .iter()
        .zip(xs)
        .map(|(row, value)| {
            Some(pos2(
                x_at(value),
                axes.position(y.unit(row.value(0).unwrap_or_default())),
            ))
        })
        .collect::<Vec<_>>();
    let fill = view.series_color(0);
    let marker = if view
        .chart
        .series
        .first()
        .is_some_and(|series| series.gradient_start != 0)
    {
        color(0x47c5eeff)
    } else {
        fill
    };
    let automatic_row = s
        .category_options
        .as_ref()
        .filter(|options| options.playback != crate::chart_generated::CategoryPlaybackMode::Scroll)
        .and_then(|_| playback.as_ref()?.active)
        .and_then(|index| index.checked_sub(shown_start))
        .filter(|&index| index < rows.len());
    let radius = s.marker * view.scale;
    let focused = if s.points && s.tooltip {
        points
            .iter()
            .enumerate()
            .filter_map(|(index, point)| {
                let point = (*point)?;
                let hit =
                    Rect::from_center_size(point, Vec2::splat(radius.max(4.0 * view.scale) * 2.0));
                let anchor = view.pointer.filter(|p| hit.contains(*p)).or_else(|| {
                    (view.pointer.is_none() && automatic_row == Some(index)).then_some(point)
                })?;
                Some((index, point, anchor))
            })
            .next_back()
    } else {
        None
    };
    if let (Some((_, point, _)), Some(options)) = (focused, s.category_options.as_ref()) {
        let clipped = view.painter.with_clip_rect(bounds);
        let stroke = Stroke::new(
            options.pointer_width * view.scale,
            color(options.pointer_color),
        );
        for (enabled, line) in [
            (
                options.vertical_pointer,
                [pos2(point.x, bounds.top()), pos2(point.x, bounds.bottom())],
            ),
            (
                options.horizontal_pointer,
                [pos2(bounds.left(), point.y), pos2(bounds.right(), point.y)],
            ),
        ] {
            if enabled {
                style::path(
                    &clipped,
                    line.to_vec(),
                    stroke,
                    options.pointer_style,
                    4.0 * view.scale,
                );
            }
        }
    }
    draw_line(view, &points, 0, fill, bounds);
    for (row, point) in rows.iter().zip(points.into_iter().flatten()) {
        if s.points {
            style::point(
                &view.painter,
                point,
                radius,
                marker,
                s.point_shape,
                Stroke::NONE,
            );
            let hit =
                Rect::from_center_size(point, Vec2::splat(radius.max(4.0 * view.scale) * 2.0));
            let value = row.value(0).unwrap_or_default();
            view.hit(hit, row, 0, value);
        }
        if s.labels {
            let text = if s.path_label_name {
                row.label.clone()
            } else {
                view.value(row.value(0).unwrap_or_default())
            };
            style::text(
                &view.painter,
                point - vec2(0.0, 12.0 * view.scale),
                Align2::CENTER_CENTER,
                &text,
                s.label_font_size * view.scale,
                style::color_or(s.label_color, view.foreground),
                0.0,
            );
        }
    }
    if let (Some((index, _, anchor)), Some(options)) = (focused, s.category_options.as_ref()) {
        let row = &rows[index];
        let fields = &s.tooltip_field_names;
        let category_name = if fields[1].is_empty() {
            "分类"
        } else {
            &fields[1]
        };
        let x_name = if fields[0].is_empty() {
            "x轴"
        } else {
            &fields[0]
        };
        let y_name = if fields[2].is_empty() {
            "y轴"
        } else {
            &fields[2]
        };
        let decimals = options.tooltip_decimals.unwrap_or(s.precision);
        let entries = vec![
            (short(category_name, 38), short(&row.label, 38), marker),
            (
                short(x_name, 38),
                style::number(row.x.unwrap_or_default(), decimals, s.label_pad_zeros),
                marker,
            ),
            (
                short(y_name, 38),
                style::number(
                    row.value(0).unwrap_or_default(),
                    decimals,
                    s.label_pad_zeros,
                ),
                marker,
            ),
        ];
        super::category::paint_tooltip(view, options, anchor, "", entries);
    }
}

fn point_glow(view: &View<'_>, center: Pos2, radius: f32, spread: f32, tint: Color32) {
    let mut mesh = egui::Mesh::default();
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    let gamma = crate::compositing::begin_gamma(&view.painter);
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    let opacity = 0.2 * crate::compositing::area_gradient_opacity_factor(&view.painter);
    #[cfg(not(all(target_arch = "wasm32", target_os = "unknown")))]
    let opacity = 0.2;
    let inner = tint.gamma_multiply(opacity);
    for i in 0..16 {
        let angle = std::f32::consts::TAU * i as f32 / 16.0;
        let next = std::f32::consts::TAU * (i + 1) as f32 / 16.0;
        let unit = vec2(angle.cos(), angle.sin());
        let following = vec2(next.cos(), next.sin());
        quad(
            &mut mesh,
            [
                center + unit * radius,
                center + following * radius,
                center + following * (radius + spread),
                center + unit * (radius + spread),
            ],
            [inner, inner, Color32::TRANSPARENT, Color32::TRANSPARENT],
        );
    }
    view.painter.add(Shape::mesh(mesh));
    #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
    if gamma {
        crate::compositing::end_gamma(&view.painter);
    }
}

pub fn points(view: &mut View<'_>) {
    let style = &view.chart.style;
    let bubble = view.chart.layout != L::Scatter;
    let visible = view.row_count();
    let category_points = !view.chart.rows.iter().all(|row| row.x.is_some());
    let rows = if category_points {
        &view.chart.rows[..]
    } else {
        &view.chart.rows[..visible]
    };
    if rows.is_empty() || visible == 0 {
        return;
    }
    let playback = category_points.then(|| {
        ScatterPlayback::new(
            style.category_options.as_ref(),
            rows.len(),
            visible,
            style.animate.then_some(view.elapsed),
        )
    });
    let auto_point = if matches!(view.chart.layout, L::Bubbles | L::ConnectedBubbles) {
        style.category_options.as_ref().and_then(|options| {
            (options.playback != crate::chart_generated::CategoryPlaybackMode::Scroll)
                .then(|| {
                    Playback::new(
                        options,
                        rows.len(),
                        CategoryWindow::new(visible, true),
                        style.animate.then_some(view.elapsed),
                    )
                    .active
                })
                .flatten()
        })
    } else {
        None
    };
    let scale = rounded(
        Scale::new(
            rows.iter().filter_map(|row| row.value(0)),
            true,
            style.minimum,
            style.maximum,
        ),
        style.minimum,
        style.maximum,
        style.axis_interval_y,
        style.axis_round_y,
    );
    let mut axes = Axes::new(view, scale, false, None);
    let defaults = if !bubble {
        [38.0, 17.0, 20.0, 33.0]
    } else if view.chart.layout == L::Bubbles && category_points {
        [38.0, 15.0, 21.0, 33.0]
    } else if category_points {
        [38.0, 10.0, 16.0, 34.0]
    } else {
        [18.0, 10.0, 27.0, 34.0]
    };
    axes.bounds = style::inset(
        view.rect,
        std::array::from_fn(|edge| style.padding[edge].unwrap_or(defaults[edge]) * view.scale),
    );
    let bounds = axes.bounds;
    if !bounds.is_positive() {
        return;
    }
    axes.frame(view, None);
    let numeric_x = rows.iter().all(|row| row.x.is_some_and(f64::is_finite));
    let ext = view.chart.style.ext();
    let x_log_base =
        (numeric_x && ext.x_log_base > 1.0 && ext.x_log_base.is_finite()).then_some(ext.x_log_base);
    let mut x_scale = Scale::new(
        rows.iter()
            .filter_map(|row| row.x.filter(|v| v.is_finite())),
        false,
        None,
        None,
    );
    if x_log_base.is_none() {
        let padding = (x_scale.max - x_scale.min) * 0.06;
        x_scale.min -= padding;
        x_scale.max += padding;
    }
    let map_x_unit = |val: f64| -> f32 {
        if let Some(base) = x_log_base {
            if !val.is_finite() || val <= 0.0 || !x_scale.max.is_finite() || x_scale.max <= 0.0 {
                return x_scale.unit(val);
            }
            let lo_exp = x_scale.min.max(1.0).log(base).floor();
            let hi_exp = x_scale.max.max(base).log(base).ceil();
            let span = (hi_exp - lo_exp).max(1.0e-6);
            ((val.max(1.0e-6).log(base) - lo_exp) / span).clamp(0.0, 1.0) as f32
        } else {
            x_scale.unit(val)
        }
    };
    let x_at = |index: usize, row: &Row| {
        let fraction = if numeric_x {
            map_x_unit(row.x.filter(|v| v.is_finite()).unwrap_or_default())
        } else {
            category(index, rows.len(), true)
        };
        bounds.left() + bounds.width() * fraction
    };
    let max_labels =
        (bounds.width() / (style.x_label_size * view.scale * 6.0).max(1.0)).max(1.0) as usize;
    if let Some(playback) = &playback {
        if style.grid_x {
            for index in 0..=playback.visible {
                let x = bounds.left() + bounds.width() * index as f32 / playback.visible as f32;
                axes.grid(view, x, true);
            }
        }
        let skip = playback.visible.div_ceil(max_labels).max(1);
        for slot in (0..playback.visible).step_by(skip) {
            let index = playback.label_start() + slot;
            let row = &rows[index];
            let x = bounds.left() + bounds.width() * category(slot, playback.visible, true);
            let value = if row.label.is_empty() {
                view.value(row.x.filter(|v| v.is_finite()).unwrap_or(index as f64))
            } else {
                short(&row.label, 12)
            };
            axes.x_mark(view, x, &value);
        }
    } else if let Some(base) = x_log_base {
        let lo = x_scale.min.max(1.0).log(base).floor() as i32;
        let hi = x_scale.max.max(base).log(base).ceil() as i32;
        let count = (hi - lo + 1).clamp(2, 12);
        let skip = (count as usize).div_ceil(max_labels).max(1);
        for i in 0..count {
            let tick_val = base.powi(lo + i);
            let x = bounds.left() + bounds.width() * map_x_unit(tick_val);
            if style.grid_x {
                axes.grid(view, x, true);
            }
            let lbl = if (i as usize).is_multiple_of(skip) {
                view.value(tick_val)
            } else {
                String::new()
            };
            axes.x_mark(view, x, &lbl);
        }
    } else if numeric_x && !view.chart.ticks.is_empty() {
        let ticks = &view.chart.ticks;
        let skip = ticks.len().div_ceil(max_labels).max(1);
        for (i, tick) in ticks.iter().enumerate() {
            if !(x_scale.min..=x_scale.max).contains(&tick.position) {
                continue;
            }
            let x = bounds.left() + bounds.width() * map_x_unit(tick.position);
            if style.grid_x {
                axes.grid(view, x, true);
            }
            axes.x_mark(view, x, if i % skip == 0 { &tick.label } else { "" });
        }
    } else {
        for (index, row) in rows
            .iter()
            .enumerate()
            .step_by(rows.len().div_ceil(max_labels).max(1))
        {
            let x = x_at(index, row);
            let value = if row.label.is_empty() {
                view.value(row.x.filter(|v| v.is_finite()).unwrap_or(index as f64))
            } else {
                short(&row.label, 12)
            };
            if style.grid_x {
                axes.grid(view, x, true);
            }
            axes.x_mark(view, x, &value);
        }
    }
    if !view.active(0) {
        return;
    }
    let size = rows
        .iter()
        .filter_map(|row| row.value(1))
        .fold(None, |range, size| {
            let (min, max): (f64, f64) = range.unwrap_or((size, size));
            Some((min.min(size), max.max(size)))
        });
    let connected = view.chart.layout == L::ConnectedBubbles;
    for (index, row) in rows.iter().enumerate() {
        let Some(value) = row.value(0) else { continue };
        let (x, growth) = if let Some(playback) = &playback {
            let Some((fraction, growth)) = playback.point(index) else {
                continue;
            };
            (bounds.left() + bounds.width() * fraction, growth)
        } else {
            (x_at(index, row), 1.0)
        };
        let point = pos2(x, axes.position(scale.unit(value)));
        let radius = if bubble {
            let data = row.value(1).unwrap_or_default();
            if let Some((min, max)) = size.filter(|_| style.bubble_size_data) {
                let fraction = if max > min {
                    ((data - min) / (max - min)).clamp(0.0, 1.0)
                } else {
                    0.5
                };
                egui::lerp(
                    style.bubble_min..=style.bubble_max.max(style.bubble_min),
                    fraction as f32,
                )
            } else {
                let raw_r =
                    (4.0 + (data as f32).clamp(-1.0e12, 1.0e12) / 10.0) * style.bubble_scale;
                if raw_r.is_finite() {
                    raw_r.clamp(0.0, 150.0)
                } else {
                    0.0
                }
            }
        } else {
            style.marker
        } * view.scale
            * growth;
        let (cond_fill, cond_border) = view.evaluate_color_condition(index, 0, value);
        let fill = cond_fill.unwrap_or_else(|| style::color_or(row.color, view.series_color(0)));
        if style.show_stem_lines {
            let start = pos2(point.x, (point.y + radius).min(bounds.bottom()));
            style::path(
                &view.painter,
                vec![start, pos2(point.x, bounds.bottom())],
                Stroke::new(
                    style.stroke * view.scale,
                    style::color_or(style.stem_line_color, fill.gamma_multiply(0.5)),
                ),
                style.line_style,
                3.0 * view.scale,
            );
        }
        if style.points && style.point_shape != PointShape::None && radius > 0.0 {
            let glow = color(style.point_glow_color);
            if glow.a() > 0 && style.point_glow_blur > 0.0 {
                point_glow(
                    view,
                    point,
                    radius,
                    style.point_glow_blur * view.scale,
                    glow,
                );
            }
            let tint = if bubble && fill.a() == 255 {
                fill.gamma_multiply(0.75)
            } else {
                fill
            };
            let border =
                cond_border.unwrap_or_else(|| style::color_or(style.point_stroke_color, fill));
            let hovered = view
                .pointer
                .is_some_and(|pointer| point.distance_sq(pointer) <= radius * radius);
            #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
            let gamma = tint.a() < 255 && crate::compositing::begin_gamma(&view.painter);
            #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
            let tint = if tint.a() < 255 {
                tint.gamma_multiply(crate::compositing::area_gradient_opacity_factor(
                    &view.painter,
                ))
            } else {
                tint
            };
            style::point(
                &view.painter,
                point,
                radius,
                tint,
                style.point_shape,
                Stroke::new(
                    style.point_stroke_width * view.scale,
                    if hovered && style.tooltip && connected {
                        lighter(border, 0.6)
                    } else {
                        border
                    },
                ),
            );
            #[cfg(all(target_arch = "wasm32", target_os = "unknown"))]
            if gamma {
                crate::compositing::end_gamma(&view.painter);
            }
            if connected
                && !row.image_key.is_empty()
                && let Some(&(tex_id, _)) = view.textures.and_then(|t| t.get(&row.image_key))
            {
                let img_rect = Rect::from_center_size(point, Vec2::splat((radius * 1.35).max(8.0)));
                view.painter.image(
                    tex_id,
                    img_rect,
                    Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0)),
                    Color32::WHITE,
                );
            }
            if hovered {
                view.hit_datum(
                    Rect::from_center_size(point, Vec2::splat(radius * 2.0)),
                    index,
                    row,
                    0,
                    value,
                );
            } else if auto_point == Some(index) {
                view.auto_point_tooltip(point, value);
            }
        }
        view.label(
            point - vec2(0.0, radius + style.label_spacing * view.scale),
            Align2::CENTER_BOTTOM,
            row,
            value,
        );
    }
}
