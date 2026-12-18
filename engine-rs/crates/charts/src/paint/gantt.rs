use std::ops::Range;

use egui::{Pos2, Rect, pos2, vec2};

use crate::{CalendarPeriod, Chart, Style, Tick};

use super::{Scale, View, color, style};

const DAY_MS: i64 = 86_400_000;
const HOUR_MS: i64 = 3_600_000;

#[derive(Clone, Copy, Debug, Default)]
pub(super) struct ScrollState {
    offsets: [f32; 2],
    grab: Option<(usize, f32)>,
}

pub(super) fn bounds(s: &Style, rect: Rect, scale: f32) -> Rect {
    let legend_bottom = super::legend::is_bottom(s.legend_position);
    let legend_top = super::legend::is_top(s.legend_position);
    let top =
        (if s.legend && legend_top { 52.0 } else { 0.0 }) + if s.gantt_x_top { 24.0 } else { 16.0 };
    let bottom = (if s.legend && legend_bottom { 26.0 } else { 0.0 })
        + if s.gantt_scroll_x {
            44.0
        } else if s.gantt_x_top {
            10.0
        } else {
            27.0
        };
    let defaults = [
        top,
        if s.gantt_scroll_y { 36.0 } else { 28.0 },
        bottom,
        56.0,
    ];
    style::inset(
        rect,
        std::array::from_fn(|i| s.padding[i].unwrap_or(defaults[i]) * scale),
    )
}

fn tracks(plot: Rect, rect: Rect, scale: f32) -> [Rect; 2] {
    [
        Rect::from_min_max(
            pos2(plot.left(), rect.bottom() - 10.0 * scale),
            pos2(plot.right(), rect.bottom() - 4.0 * scale),
        ),
        Rect::from_min_max(
            pos2(plot.right() + 6.0 * scale, plot.top()),
            pos2(plot.right() + 12.0 * scale, plot.bottom()),
        ),
    ]
}

fn hit(track: Rect, axis: usize, scale: f32, point: Pos2) -> bool {
    let padding = if axis == 0 {
        vec2(2.0, 5.0)
    } else {
        vec2(5.0, 2.0)
    };
    track.expand2(padding * scale).contains(point)
}

pub(super) fn navigator_hit(chart: &Chart, rect: Rect, scale: f32, at: Pos2) -> bool {
    let s = &chart.style;
    let tracks = tracks(bounds(s, rect, scale), rect, scale);
    let time = s
        .minimum
        .zip(s.maximum)
        .map(|(min, max)| Scale { min, max });
    let overflow = time
        .and_then(|time| Calendar::new(s, time))
        .is_some_and(|calendar| calendar.total > calendar.visible);
    let rows = chart
        .rows
        .iter()
        .take(30)
        .filter(|row| row.start.zip(row.end).is_some_and(|(a, b)| b >= a))
        .count();
    (s.gantt_scroll_x && overflow && hit(tracks[0], 0, scale, at))
        || (s.gantt_scroll_y
            && rows > s.gantt_visible_rows.unwrap_or(rows)
            && hit(tracks[1], 1, scale, at))
}

pub(super) fn scroll(
    view: &mut View<'_>,
    plot: Rect,
    axis: usize,
    visible: usize,
    total: usize,
) -> usize {
    let s = &view.chart.style;
    let enabled = if axis == 0 {
        s.gantt_scroll_x
    } else {
        s.gantt_scroll_y
    };
    if !enabled || total <= visible {
        return 0;
    }
    let track = tracks(plot, view.rect, view.scale)[axis];
    let coordinate = |p: Pos2| if axis == 0 { p.x } else { p.y };
    let start = coordinate(track.min);
    let length = coordinate(track.max) - start;
    let thumb_length = (length * visible as f32 / total as f32)
        .max(6.0 * view.scale)
        .min(length);
    let travel = length - thumb_length;
    if travel <= 0.0 {
        return 0;
    }
    let state = &mut view.gantt_scroll;
    if !view.input.held {
        state.grab = None;
    }
    let mut thumb_offset = travel * state.offsets[axis];
    if view.input.pressed
        && view.input.held
        && let Some(origin) = view.input.origin
        && hit(track, axis, view.scale, origin)
    {
        let point = coordinate(origin) - start;
        let offset = if (thumb_offset..=thumb_offset + thumb_length).contains(&point) {
            point - thumb_offset
        } else {
            thumb_length * 0.5
        };
        state.grab = Some((axis, offset));
    }
    if let (Some((grabbed, offset)), Some(at)) = (state.grab, view.input.position)
        && grabbed == axis
    {
        state.offsets[axis] = ((coordinate(at) - start - offset) / travel).clamp(0.0, 1.0);
        thumb_offset = travel * state.offsets[axis];
    }
    let thumb = if axis == 0 {
        Rect::from_min_size(
            track.min + vec2(thumb_offset, 0.0),
            vec2(thumb_length, track.height()),
        )
    } else {
        Rect::from_min_size(
            track.min + vec2(0.0, thumb_offset),
            vec2(track.width(), thumb_length),
        )
    };
    view.painter.rect_filled(
        track,
        3,
        style::color_or(s.zoom_background, color(0x41618055)),
    );
    view.painter.rect_filled(
        thumb,
        3,
        style::color_or(s.zoom_foreground, color(0x5b8ff9ff)),
    );
    ((state.offsets[axis] * (total - visible) as f32).round() as usize).min(total - visible)
}

pub(super) struct Calendar {
    period: CalendarPeriod,
    start: i64,
    pub total: usize,
    pub visible: usize,
}

impl Calendar {
    pub fn new(s: &Style, time: Scale) -> Option<Self> {
        let period = s.gantt_calendar_period;
        if !matches!(
            period,
            CalendarPeriod::Hour
                | CalendarPeriod::Day
                | CalendarPeriod::Week
                | CalendarPeriod::Month
        ) {
            return None;
        }
        let index = |time: f64| {
            let milliseconds = time.clamp(-8.64e15, 8.64e15).floor() as i64;
            let day = milliseconds.div_euclid(DAY_MS);
            match period {
                CalendarPeriod::Hour => milliseconds.div_euclid(HOUR_MS),
                CalendarPeriod::Week => (day + 3).div_euclid(7),
                CalendarPeriod::Month => {
                    let (year, month, _) = civil_from_days(day);
                    year * 12 + month - 1
                }
                _ => day,
            }
        };
        let start = index(time.min);
        let span_slots = index(time.max)
            .saturating_sub(start)
            .saturating_add(1)
            .clamp(1, 100_000);
        let total = span_slots as usize;
        let visible_limit = s.gantt_visible_periods.max(1);
        let visible = if s.gantt_scroll_x || s.gantt_window_roll {
            total.min(visible_limit)
        } else {
            total
        };
        Some(Self {
            period,
            start,
            total,
            visible,
        })
    }

    fn boundary(&self, slot: i64) -> i64 {
        match self.period {
            CalendarPeriod::Hour => slot.saturating_mul(HOUR_MS),
            CalendarPeriod::Week => slot
                .saturating_mul(7)
                .saturating_sub(3)
                .saturating_mul(DAY_MS),
            CalendarPeriod::Month => {
                days_from_civil(slot.div_euclid(12), slot.rem_euclid(12) + 1).saturating_mul(DAY_MS)
            }
            _ => slot.saturating_mul(DAY_MS),
        }
    }

    pub fn frame(&self, s: &Style, time: Scale, first: usize) -> (Scale, Vec<Tick>, f64) {
        let start = self.start.saturating_add(first as i64);
        let end = start.saturating_add(self.visible as i64);
        let time = if s.gantt_window_roll || s.gantt_scroll_x {
            Scale {
                min: self.boundary(start) as f64,
                max: self.boundary(end) as f64,
            }
        } else {
            time
        };
        let centered = s.gantt_x_top && s.gantt_window_roll && !s.gantt_scroll_x;
        let slots: Range<i64> = start..end.saturating_add(i64::from(!centered));
        let step = self.visible.div_ceil(s.gantt_visible_periods.max(1)).max(1);
        let ticks = slots
            .step_by(step)
            .filter_map(|slot| {
                let millis = self.boundary(slot);
                let position = millis as f64;
                if !(time.min..=time.max).contains(&position) {
                    return None;
                }
                let (year, month, day) = civil_from_days(millis.div_euclid(DAY_MS));
                let label = match self.period {
                    CalendarPeriod::Month => format!("{year:04}-{month:02}"),
                    CalendarPeriod::Hour => {
                        let hour = millis.rem_euclid(DAY_MS) / HOUR_MS;
                        format!("{year:04}-{month:02}-{day:02} {hour:02}:00")
                    }
                    _ => format!("{year:04}-{month:02}-{day:02}"),
                };
                Some(Tick { label, position })
            })
            .collect();
        let offset = if centered {
            (time.max - time.min) / self.visible as f64 * 0.5
        } else {
            0.0
        };
        (time, ticks, offset)
    }
}

// Convert between UTC epoch days and the proleptic Gregorian calendar.
pub(super) fn days_from_civil(year: i64, month: i64) -> i64 {
    let year = year - i64::from(month <= 2);
    let era = year.div_euclid(400);
    let year_of_era = year.rem_euclid(400);
    let month = month + if month > 2 { -3 } else { 9 };
    let day_of_era =
        year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + (153 * month + 2) / 5;
    era * 146_097 + day_of_era - 719_468
}

pub(super) fn civil_from_days(days: i64) -> (i64, i64, i64) {
    let adjusted = days + 719_468;
    let era = adjusted.div_euclid(146_097);
    let day_of_era = adjusted.rem_euclid(146_097);
    let year_of_era =
        (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let year = year_of_era + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_prime + 2) / 5 + 1;
    let month = month_prime + if month_prime < 10 { 3 } else { -9 };
    (year + i64::from(month <= 2), month, day)
}
