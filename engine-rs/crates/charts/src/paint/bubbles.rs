use std::f32::consts::TAU;

use egui::{
    Color32, Painter, Pos2, Rect, Shape, Stroke, TextureId, Vec2, epaint::RectShape, pos2, vec2,
};

use crate::{Chart, ChartLayout, Row};

use super::{View, lighter, style::Gradient};

#[derive(Clone, Copy)]
pub(super) enum Effect {
    Particles,
    BluePulse,
    BlueElectric,
    GoldGrain,
    GoldFilament,
    VioletRibbon,
    VioletSegments,
    SpringColumns,
    SpringBars,
}

impl Effect {
    pub fn for_chart(chart: &Chart) -> Option<Self> {
        if !matches!(
            chart.layout,
            ChartLayout::BarBubbles | ChartLayout::HorizontalBubbles
        ) {
            return None;
        }
        Some(match chart.style.bar_bubble_preset.as_str() {
            "pulse" => Self::BluePulse,
            "electric" => Self::BlueElectric,
            "glazedGold1" | "glazedGoldBar1" => Self::GoldGrain,
            "glazedGold2" => Self::GoldFilament,
            "violet1" => Self::VioletRibbon,
            "violet2" => Self::VioletSegments,
            "springBlue1" => Self::SpringColumns,
            "springBlueBar1" => Self::SpringBars,
            _ => Self::Particles,
        })
    }

    pub fn tint(self, fill: Color32) -> Color32 {
        if fill.a() > 0 {
            return fill;
        }
        match self {
            Self::GoldGrain | Self::GoldFilament => Color32::from_rgb(247, 167, 56),
            Self::VioletRibbon => Color32::from_rgb(150, 177, 207),
            Self::VioletSegments => Color32::from_rgb(101, 152, 213),
            Self::SpringColumns | Self::SpringBars => Color32::from_rgb(54, 190, 176),
            _ => Color32::from_rgb(58, 157, 240),
        }
    }

    pub fn draw(
        self,
        view: &View<'_>,
        bar: Column,
        row: &Row,
        row_index: usize,
        series: usize,
        fill: Color32,
    ) {
        if !bar.rect.is_positive() {
            return;
        }
        let s = &view.chart.style;
        let time = if s.bar_texture_key.is_empty() {
            view.elapsed
        } else {
            view.unix_seconds
        };
        let motion = if (s.bar_bubble_animation || s.bar_texture_animation)
            && time.is_finite()
            && s.bar_bubble_period.is_finite()
            && s.bar_bubble_period > 0.0
        {
            (time.rem_euclid(s.bar_bubble_period) / s.bar_bubble_period).clamp(0.0, 1.0) as f32
        } else {
            0.0
        };
        let (cond_fill, _) = row
            .value(series)
            .map(|v| view.evaluate_color_condition(row_index, series, v))
            .unwrap_or((None, None));
        let fill = cond_fill.unwrap_or(fill);
        if !s.bar_texture_key.is_empty() {
            for part in bar.segments(s.bar_segments.max(1), view.scale) {
                view.bar_fill(part, fill, series, row, bar.horizontal, None);
                if let Some(texture) = view.bar_texture {
                    draw_strip(
                        &view.painter,
                        texture,
                        bar,
                        part,
                        view.bar_radius(part),
                        motion,
                        s.bar_texture_key.starts_with("chart-case:"),
                    );
                }
                view.bar_border(part, fill, series, row);
            }
            return;
        }
        if bar.width() < 2.0 || bar.length() < 2.0 {
            view.bar(bar.rect, fill, series, row, bar.horizontal);
            return;
        }
        let painter = view.painter.with_clip_rect(bar.rect);
        let shared = !matches!(self, Self::Particles);
        let scroll = if shared {
            TextureScroll::for_plot(bar, motion)
        } else {
            TextureScroll::for_bar(bar, motion)
        };
        let mut effect = ColumnEffect {
            painter: &painter,
            bar,
            scale: view.scale,
            scroll,
            seed: if shared {
                0
            } else {
                (row_index as u32)
                    .wrapping_mul(263)
                    .wrapping_add(series as u32 * 39)
            },
            ink: fill.to_opaque(),
        };
        match self {
            Self::GoldGrain | Self::SpringColumns | Self::Particles => {
                view.bar(bar.rect, fill, series, row, bar.horizontal);
                let spacing = if matches!(self, Self::GoldGrain) {
                    5.0
                } else {
                    8.0
                };
                effect.grain(spacing, !shared);
            }
            Self::GoldFilament | Self::BlueElectric => {
                effect.filament();
                effect.ink = lighter(effect.ink, 0.5);
                effect.grain(9.5, false);
            }
            Self::VioletRibbon => effect.ribbon(),
            Self::VioletSegments => effect.segments(s.bar_segments.max(1)),
            Self::BluePulse | Self::SpringBars => {
                Gradient {
                    start: effect.ink.gamma_multiply(0.1),
                    end: effect.ink.gamma_multiply(0.87),
                    middle: Some((0.65, effect.ink.gamma_multiply(0.46))),
                    angle: bar.angle(),
                }
                .rectangle(&painter, bar.rect);
                let spacing = if matches!(self, Self::BluePulse) {
                    6.5
                } else {
                    9.5
                };
                effect.grain(spacing, false);
            }
        }
        if !matches!(
            self,
            Self::GoldGrain | Self::SpringColumns | Self::Particles
        ) {
            view.bar_border(bar.rect, fill, series, row);
        }
    }
}

#[derive(Clone, Copy)]
pub(super) struct Column {
    rect: Rect,
    plot: Rect,
    origin: Pos2,
    axis: Vec2,
    cross: Vec2,
    horizontal: bool,
}

impl Column {
    pub fn new(rect: Rect, plot: Rect, base: f32, tip: f32, horizontal: bool) -> Self {
        let (origin, axis, cross) = if horizontal {
            (
                pos2(base, rect.center().y),
                vec2(tip - base, 0.0),
                vec2(0.0, rect.height()),
            )
        } else {
            (
                pos2(rect.center().x, base),
                vec2(0.0, tip - base),
                vec2(rect.width(), 0.0),
            )
        };
        Self {
            rect,
            plot,
            origin,
            axis,
            cross,
            horizontal,
        }
    }

    fn point(self, t: f32, across: f32) -> Pos2 {
        self.origin + self.axis * t + self.cross * across
    }

    fn length(self) -> f32 {
        self.axis.length()
    }

    fn width(self) -> f32 {
        self.cross.length()
    }

    fn angle(self) -> f32 {
        if self.horizontal {
            if self.axis.x >= 0.0 { 90.0 } else { 270.0 }
        } else if self.axis.y >= 0.0 {
            180.0
        } else {
            0.0
        }
    }

    fn segments(self, count: usize, scale: f32) -> impl Iterator<Item = Rect> {
        let length = if self.horizontal {
            self.rect.width()
        } else {
            self.rect.height()
        };
        let gap = if count > 1 {
            scale.min(length / count as f32)
        } else {
            0.0
        };
        let segment = (length - gap * (count - 1) as f32) / count as f32;
        (0..count).map(move |index| {
            let step = index as f32 * (segment + gap);
            if self.horizontal {
                let left = self.rect.left() + step;
                Rect::from_min_size(
                    pos2(left, self.rect.top()),
                    vec2(segment, self.rect.height()),
                )
            } else {
                let bottom = self.rect.bottom() - step;
                Rect::from_min_max(
                    pos2(self.rect.left(), bottom - segment),
                    pos2(self.rect.right(), bottom),
                )
            }
        })
    }
}

fn draw_strip(
    painter: &Painter,
    texture: TextureId,
    bar: Column,
    part: Rect,
    radius: f32,
    phase: f32,
    shared: bool,
) {
    let area = part.intersect(bar.plot);
    if !area.is_positive() {
        return;
    }
    // Put the direction of motion first so both orientations share the clipping and UV math.
    let along = |point: Pos2| {
        if bar.horizontal {
            point
        } else {
            pos2(point.y, point.x)
        }
    };
    let source = if shared { bar.plot } else { bar.rect };
    let repeats = if shared { 2.0 } else { 1.0 };
    let origin = along(source.min).x;
    let span = (along(source.max).x - origin) * repeats;
    let cycle = phase / repeats;
    let (wrap, offsets) = if bar.horizontal {
        (cycle, [1.0 - cycle, -cycle])
    } else {
        (1.0 - cycle, [cycle, cycle - 1.0])
    };
    let split = origin + span * wrap;
    let from = along(area.min);
    let to = along(area.max);
    let bar_min = along(bar.rect.min).y;
    let bar_width = along(bar.rect.max).y - bar_min;
    for (start, end, offset) in [
        (from.x, to.x.min(split), offsets[0]),
        (from.x.max(split), to.x, offsets[1]),
    ] {
        if start >= end {
            continue;
        }
        let clip = Rect::from_min_max(along(pos2(start, from.y)), along(pos2(end, to.y)));
        let uv = |point: Pos2| {
            let p = along(point);
            along(pos2(
                (p.x - origin) / span + offset,
                (p.y - bar_min) / bar_width,
            ))
        };
        if radius > 0.0 {
            let uvs = Rect::from_min_max(uv(part.min), uv(part.max));
            painter
                .with_clip_rect(clip)
                .add(RectShape::filled(part, radius, Color32::WHITE).with_texture(texture, uvs));
        } else {
            let uvs = Rect::from_min_max(
                uv(clip.min).clamp(Pos2::ZERO, pos2(1.0, 1.0)),
                uv(clip.max).clamp(Pos2::ZERO, pos2(1.0, 1.0)),
            );
            painter.image(texture, clip, uvs, Color32::WHITE);
        }
    }
}

#[derive(Clone, Copy)]
struct TextureScroll {
    length: f32,
    start: f32,
    extent: f32,
    phase: f32,
}

impl TextureScroll {
    // Texture coordinates increase toward the top or right of the plot. Each column
    // shows only the part of that shared texture covered by its data value.
    fn for_plot(bar: Column, phase: f32) -> Self {
        let (length, start, extent) = if bar.horizontal {
            (bar.plot.width(), bar.origin.x - bar.plot.left(), bar.axis.x)
        } else {
            (
                bar.plot.height(),
                bar.plot.bottom() - bar.origin.y,
                -bar.axis.y,
            )
        };
        Self {
            length,
            start: start / length,
            extent: extent / length,
            phase,
        }
    }

    fn for_bar(bar: Column, phase: f32) -> Self {
        Self {
            length: bar.length(),
            start: 0.0,
            extent: 1.0,
            phase,
        }
    }

    fn sample_at(self, bar_position: f32) -> f32 {
        (self.extent.mul_add(bar_position, self.start) - self.phase).rem_euclid(1.0)
    }

    fn position_of(self, texture_position: f32) -> Option<f32> {
        let position = (texture_position + self.phase).rem_euclid(1.0);
        let on_bar = (position - self.start) / self.extent;
        (0.0..=1.0).contains(&on_bar).then_some(on_bar)
    }
}

struct ColumnEffect<'a> {
    painter: &'a Painter,
    bar: Column,
    scale: f32,
    scroll: TextureScroll,
    seed: u32,
    ink: Color32,
}

impl ColumnEffect<'_> {
    fn grain(&self, spacing: f32, fade_at_edges: bool) {
        let bar = self.bar;
        let count = (self.scroll.length / (spacing * self.scale).max(1.5))
            .round()
            .clamp(3.0, 48.0) as u32;
        let radius = (bar.width() * 0.065).min(1.6 * self.scale).max(0.35);
        let light = lighter(self.ink, 0.62);
        for index in 0..count {
            let seed = self.seed + index * 13;
            let texture_position = index as f32 / count as f32 + sample(seed) * 0.17;
            let Some(t) = self.scroll.position_of(texture_position) else {
                continue;
            };
            let across = (sample(seed + 1) - 0.5) * 0.78;
            let edge = if fade_at_edges {
                (t.min(1.0 - t) * 18.0).min(1.0)
            } else {
                1.0
            };
            let strength = (0.24 + 0.67 * sample(seed + 2)) * edge;
            let at = bar.point(t, across);
            let size = radius * (0.55 + sample(seed + 3) * 0.65);
            if index % 7 == 1 {
                self.painter.circle_filled(
                    at,
                    size * 1.8,
                    self.ink.gamma_multiply(strength * 0.22),
                );
            }
            self.painter
                .circle_filled(at, size, light.gamma_multiply(strength));
        }
    }

    fn filament(&self) {
        let bar = self.bar;
        let detail = (bar.length() / (3.5 * self.scale).max(1.25))
            .ceil()
            .clamp(7.0, 96.0) as usize;
        let bands = (self.scroll.length / (5.5 * self.scale).max(1.0))
            .round()
            .clamp(8.0, 70.0) as u32;
        let path = (0..=detail)
            .map(|index| {
                let t = index as f32 / detail as f32;
                let texture = self.scroll.sample_at(t);
                let ripple = texture_noise(texture, bands, 811) * 0.19;
                let drift = texture_noise(texture, (bands / 4).max(2), 47) * 0.11;
                bar.point(t, ripple + drift)
            })
            .collect::<Vec<_>>();
        for (width, color) in [
            (0.53, self.ink.gamma_multiply(0.22)),
            (0.26, self.ink.gamma_multiply(0.58)),
            (0.10, lighter(self.ink, 0.68).gamma_multiply(0.98)),
        ] {
            self.painter.add(Shape::line(
                path.clone(),
                Stroke::new((bar.width() * width).max(0.45), color),
            ));
        }
    }

    fn ribbon(&self) {
        let bar = self.bar;
        let wavelength = (bar.width() * 1.23).max(11.0 * self.scale);
        let turns = (self.scroll.length / wavelength).round().max(1.0);
        let count = (bar.length() / wavelength * 12.0).ceil().clamp(8.0, 112.0) as usize;
        for (sign, alpha, stroke) in [(1.0, 0.9, 0.075), (-1.0, 0.50, 0.055)] {
            let points = (0..=count)
                .map(|index| {
                    let t = index as f32 / count as f32;
                    let texture = self.scroll.sample_at(t);
                    let turn = texture * TAU;
                    let lane = (turn * turns).sin() * (0.26 * sign)
                        + (turn * (turns / 2.0).ceil()).sin() * 0.08;
                    bar.point(t, lane)
                })
                .collect();
            self.painter.add(Shape::line(
                points,
                Stroke::new(
                    (bar.width() * stroke).max(0.5),
                    self.ink.gamma_multiply(alpha),
                ),
            ));
        }
    }

    fn segments(&self, segments: usize) {
        let bar = self.bar;
        let count = segments.min((bar.length() / 0.8).max(1.0) as usize);
        let step = 1.0 / count as f32;
        let gap = (1.25 * self.scale / bar.length()).min(step * 0.35);
        for index in 0..count {
            let start = index as f32 * step;
            let end = if index == count - 1 {
                1.0
            } else {
                start + step - gap
            };
            let rect = Rect::from_two_pos(bar.point(start, -0.42), bar.point(end, 0.42));
            let shade = |t| {
                let texture = self.scroll.sample_at(t);
                let light = texture_noise(texture, 9, 41).mul_add(0.23, 0.77);
                self.ink.gamma_multiply((0.22 + 0.7 * t) * light)
            };
            Gradient {
                start: shade(start),
                end: shade(end),
                middle: None,
                angle: bar.angle(),
            }
            .rectangle(self.painter, rect);
        }
    }
}

fn sample(seed: u32) -> f32 {
    let mixed = (seed ^ (seed >> 5)).wrapping_mul(0x9e37_79b9);
    let bits = (mixed ^ (mixed >> 12)) & 0xffff;
    bits as f32 / 65536.0
}

fn texture_noise(position: f32, count: u32, seed: u32) -> f32 {
    let offset = position * count as f32;
    let index = offset.floor() as u32;
    let t = offset.fract();
    let blend = t * t * (3.0 - 2.0 * t);
    let a = sample(seed + (index % count) * 13);
    let b = sample(seed + ((index + 1) % count) * 13);
    (b - a).mul_add(blend, a) * 2.0 - 1.0
}

#[cfg(test)]
mod tests {
    use egui::{Context, LayerId, RawInput, Rect, Shape, TextureId, pos2};

    use super::{Column, TextureScroll, draw_strip};

    #[test]
    fn original_horizontal_strip_keeps_data_clip_and_wraps_uv() {
        let context = Context::default();
        let plot = Rect::from_min_max(pos2(0.0, 0.0), pos2(200.0, 40.0));
        let rect = Rect::from_min_max(pos2(0.0, 10.0), pos2(150.0, 30.0));
        let bar = Column::new(rect, plot, 0.0, 150.0, true);
        let part = Rect::from_min_max(pos2(0.0, 15.0), pos2(120.0, 25.0));
        let texture = TextureId::User(1);
        let mut frame = context.run_ui(
            RawInput {
                screen_rect: Some(plot),
                ..Default::default()
            },
            |ui| {
                draw_strip(
                    &ui.ctx().layer_painter(LayerId::background()),
                    texture,
                    bar,
                    part,
                    0.0,
                    0.4,
                    true,
                )
            },
        );

        frame.textures_delta.clear();
        let meshes: Vec<_> = frame
            .shapes
            .into_iter()
            .filter_map(|item| match item.shape {
                Shape::Mesh(mesh) if mesh.texture_id == texture => Some(mesh),
                _ => None,
            })
            .collect();
        assert_eq!(meshes.len(), 2);
        assert_eq!(
            meshes[0].calc_bounds(),
            Rect::from_min_max(pos2(0.0, 15.0), pos2(80.0, 25.0))
        );
        assert_eq!(
            meshes[1].calc_bounds(),
            Rect::from_min_max(pos2(80.0, 15.0), pos2(120.0, 25.0))
        );
        assert_eq!(meshes[0].vertices[0].uv, pos2(0.8, 0.25));
        assert_eq!(meshes[1].vertices[0].uv, pos2(0.0, 0.25));
        let end = meshes[1]
            .vertices
            .iter()
            .find(|vertex| vertex.pos == part.right_bottom())
            .expect("right edge of the cropped strip");
        assert!((end.uv.x - 0.10).abs() < 1.0e-6);
        assert_eq!(end.uv.y, 0.75);
    }

    #[test]
    fn tall_and_short_columns_show_the_same_moving_texture() {
        let plot = Rect::from_min_max(pos2(0.0, 0.0), pos2(120.0, 100.0));
        let tall = Column::new(
            Rect::from_min_max(pos2(20.0, 20.0), pos2(30.0, 100.0)),
            plot,
            100.0,
            20.0,
            false,
        );
        let short = Column::new(
            Rect::from_min_max(pos2(50.0, 60.0), pos2(60.0, 100.0)),
            plot,
            100.0,
            60.0,
            false,
        );

        for (phase, y) in [(0.1, 80.0), (0.2, 70.0)] {
            for column in [tall, short] {
                let scroll = TextureScroll::for_plot(column, phase);
                let position = scroll
                    .position_of(0.1)
                    .expect("the feature is inside both columns");
                assert!((column.point(position, 0.0).y - y).abs() < 1.0e-4);
                assert!((scroll.sample_at(position) - 0.1).abs() < 1.0e-5);
            }
        }
        assert!(
            TextureScroll::for_plot(tall, 0.5)
                .position_of(0.1)
                .is_some()
        );
        assert!(
            TextureScroll::for_plot(short, 0.5)
                .position_of(0.1)
                .is_none()
        );
    }

    #[test]
    fn horizontal_texture_moves_right_and_wraps_at_the_plot_edge() {
        let plot = Rect::from_min_max(pos2(0.0, 0.0), pos2(200.0, 40.0));
        let reversed = Column::new(plot, plot, 200.0, 0.0, true);

        for (phase, x) in [(0.1, 40.0), (0.3, 80.0), (0.95, 10.0)] {
            let scroll = TextureScroll::for_plot(reversed, phase);
            let position = scroll
                .position_of(0.1)
                .expect("the bar covers the whole plot");
            assert!((reversed.point(position, 0.0).x - x).abs() < 1.0e-4);
            assert!((scroll.sample_at(position) - 0.1).abs() < 1.0e-5);
        }
        assert!(
            (super::texture_noise(0.0, 12, 47) - super::texture_noise(1.0, 12, 47)).abs() < 1.0e-5
        );
    }
}
