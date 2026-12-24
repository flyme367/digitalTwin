use std::{fmt::Write as _, sync::Arc};

use egui::{
    Align2, Color32, FontId, Galley, Mesh, Painter, Pos2, Rect, Shape, Stroke, StrokeKind, Vec2,
    epaint::{CornerRadiusF32, tessellator::path},
    vec2,
};

use crate::{LineStyle, PointShape, Series};

use super::color;

pub(super) fn label_font(
    painter: &Painter,
    size: f32,
    font: crate::chart_generated::ChartFont,
) -> FontId {
    use crate::chart_generated::ChartFont;
    if font == ChartFont::Monospace {
        return FontId::monospace(size);
    }
    if font == ChartFont::Cjk {
        let family = egui::FontFamily::Name(crate::CJK_FONT.into());
        if painter.fonts(|fonts| fonts.families().contains(&family)) {
            return FontId::new(size, family);
        }
    }
    FontId::proportional(size)
}

pub(super) fn color_or(packed: u32, fallback: Color32) -> Color32 {
    if packed == 0 { fallback } else { color(packed) }
}

pub(super) fn inset(rect: Rect, [top, right, bottom, left]: [f32; 4]) -> Rect {
    let x = rect.width() * 0.45;
    let y = rect.height() * 0.45;
    Rect::from_min_max(
        rect.min + vec2(left.clamp(0.0, x), top.clamp(0.0, y)),
        rect.max - vec2(right.clamp(0.0, x), bottom.clamp(0.0, y)),
    )
}

pub(super) fn push_number(out: &mut String, value: f64, precision: usize, pad: bool) {
    let start = out.len();
    if value.abs() >= 1.0e10 {
        let _ = write!(out, "{value:.2e}");
    } else {
        let _ = write!(out, "{value:.precision$}");
    }
    let written = &out[start..];
    if !pad && written.contains('.') && !written.contains('e') {
        let trimmed_len = written.trim_end_matches('0').trim_end_matches('.').len();
        out.truncate(start + trimmed_len);
    }
    if &out[start..] == "-0" {
        out.truncate(start);
        out.push('0');
    }
}

pub(super) fn number(value: f64, precision: usize, pad: bool) -> String {
    let mut text = String::with_capacity(24);
    push_number(&mut text, value, precision, pad);
    text
}

pub(super) fn path(
    painter: &Painter,
    points: Vec<Pos2>,
    stroke: Stroke,
    style: LineStyle,
    dash: f32,
) {
    if points.len() < 2 || stroke.width <= 0.0 || stroke.color == Color32::TRANSPARENT {
        return;
    }
    let dash = dash.max(1.0);
    match style {
        LineStyle::Dashed => painter.extend(Shape::dashed_line(&points, stroke, dash, dash * 0.8)),
        LineStyle::Dotted => painter.extend(Shape::dotted_line(
            &points,
            stroke.color,
            dash,
            stroke.width * 0.5,
        )),
        _ => {
            painter.add(Shape::line(points, stroke));
        }
    }
}

pub(super) fn point(
    painter: &Painter,
    center: Pos2,
    radius: f32,
    fill: Color32,
    shape: PointShape,
    stroke: Stroke,
) {
    let outline = if stroke.width > 0.0 {
        stroke
    } else {
        Stroke::new((radius * 0.3).max(0.5), fill)
    };
    match shape {
        PointShape::None => {}
        PointShape::EmptyCircle => {
            painter.circle_stroke(center, radius, outline);
        }
        PointShape::SquareEmpty => {
            painter.rect_stroke(
                Rect::from_center_size(center, vec2(radius * 2.0, radius * 2.0)),
                0,
                outline,
                StrokeKind::Inside,
            );
        }
        PointShape::Diamond => {
            painter.add(Shape::convex_polygon(
                vec![
                    center - vec2(radius, 0.0),
                    center - vec2(0.0, radius),
                    center + vec2(radius, 0.0),
                    center + vec2(0.0, radius),
                ],
                fill,
                stroke,
            ));
        }
        PointShape::GradientCircle => {
            painter.circle(center, radius, fill, stroke);
            painter.circle_filled(
                center - vec2(radius * 0.25, radius * 0.25),
                radius * 0.47,
                mix(fill, Color32::WHITE, 0.48),
            );
        }
        PointShape::Rect => {
            painter.rect(
                Rect::from_center_size(center, vec2(radius * 2.0, radius * 2.0)),
                0,
                fill,
                stroke,
                StrokeKind::Inside,
            );
        }
        PointShape::Triangle => {
            painter.add(Shape::convex_polygon(
                vec![
                    center - vec2(0.0, radius),
                    center + vec2(radius, radius),
                    center + vec2(-radius, radius),
                ],
                fill,
                stroke,
            ));
        }
        PointShape::Pin => {
            let head = center - vec2(0.0, radius * 0.45);
            painter.add(Shape::convex_polygon(
                vec![
                    head - vec2(radius * 0.65, 0.0),
                    head + vec2(radius * 0.65, 0.0),
                    center + vec2(0.0, radius),
                ],
                fill,
                Stroke::NONE,
            ));
            painter.circle(head, radius * 0.72, fill, stroke);
        }
        PointShape::Arrow => {
            painter.add(Shape::convex_polygon(
                vec![
                    center - vec2(0.0, radius),
                    center + vec2(radius * 0.85, radius),
                    center + vec2(0.0, radius * 0.35),
                    center + vec2(-radius * 0.85, radius),
                ],
                fill,
                stroke,
            ));
        }
        _ => {
            painter.circle(center, radius, fill, stroke);
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) struct TextShadow {
    pub color: Color32,
    pub blur: f32,
    pub offset: Vec2,
}

impl TextShadow {
    pub(super) fn from_packed(
        packed_color: u32,
        blur: f32,
        offset_x: f32,
        offset_y: f32,
        scale: f32,
    ) -> Option<Self> {
        if packed_color == 0 {
            return None;
        }
        let col = color(packed_color);
        let scaled_blur = (blur * scale).max(0.0);
        let scaled_offset = vec2(offset_x * scale, offset_y * scale);
        if col.a() == 0 || (scaled_blur <= 0.01 && scaled_offset.length_sq() <= 0.0001) {
            return None;
        }
        Some(Self {
            color: col,
            blur: scaled_blur,
            offset: scaled_offset,
        })
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn paint_galley_with_shadow(
    painter: &Painter,
    origin: Pos2,
    galley: Arc<Galley>,
    fallback_color: Color32,
    override_color: Option<Color32>,
    shadow: Option<TextShadow>,
    angle: f32,
    align: Align2,
) {
    if let Some(sh) = shadow {
        if sh.blur <= 0.5 {
            let mut glow =
                egui::epaint::TextShape::new(origin + sh.offset, galley.clone(), fallback_color);
            if angle != 0.0 {
                glow = glow.with_angle_and_anchor(angle, align);
            }
            glow.override_text_color = Some(sh.color.gamma_multiply(0.75));
            painter.add(glow);
        } else {
            let inner_r = sh.blur * 0.45;
            let inner_col = sh.color.gamma_multiply(0.24);
            for i in 0..8 {
                let theta = std::f32::consts::TAU * (i as f32) / 8.0;
                let delta = sh.offset + vec2(theta.cos() * inner_r, theta.sin() * inner_r);
                let mut glow =
                    egui::epaint::TextShape::new(origin + delta, galley.clone(), fallback_color);
                if angle != 0.0 {
                    glow = glow.with_angle_and_anchor(angle, align);
                }
                glow.override_text_color = Some(inner_col);
                painter.add(glow);
            }
            let outer_r = sh.blur * 0.9;
            let outer_col = sh.color.gamma_multiply(0.14);
            for i in 0..4 {
                let theta = std::f32::consts::FRAC_PI_2 * (i as f32);
                let delta = sh.offset + vec2(theta.cos() * outer_r, theta.sin() * outer_r);
                let mut glow =
                    egui::epaint::TextShape::new(origin + delta, galley.clone(), fallback_color);
                if angle != 0.0 {
                    glow = glow.with_angle_and_anchor(angle, align);
                }
                glow.override_text_color = Some(outer_col);
                painter.add(glow);
            }
        }
    }
    let mut main = egui::epaint::TextShape::new(origin, galley, fallback_color);
    if angle != 0.0 {
        main = main.with_angle_and_anchor(angle, align);
    }
    if let Some(ov) = override_color {
        main.override_text_color = Some(ov);
    }
    painter.add(main);
}

#[allow(clippy::too_many_arguments)]
pub(super) fn text_with_shadow(
    painter: &Painter,
    at: Pos2,
    align: Align2,
    label: &str,
    font: FontId,
    ink: Color32,
    angle: f32,
    shadow: Option<TextShadow>,
) {
    if label.is_empty() {
        return;
    }
    let galley = painter.layout_no_wrap(label.to_owned(), font, ink);
    let origin = align.anchor_size(at, galley.size()).min;
    paint_galley_with_shadow(painter, origin, galley, ink, None, shadow, angle, align);
}

pub(super) fn decorated_text_format(
    font_id: FontId,
    ink: Color32,
    decorations: u8,
) -> egui::TextFormat {
    egui::TextFormat {
        font_id,
        color: ink,
        italics: (decorations & 2) != 0,
        underline: if (decorations & 4) != 0 {
            Stroke::new(1.0, ink)
        } else {
            Stroke::NONE
        },
        strikethrough: if (decorations & 8) != 0 {
            Stroke::new(1.0, ink)
        } else {
            Stroke::NONE
        },
        ..Default::default()
    }
}

pub(super) struct DecoratedTextStyle {
    pub(super) font: FontId,
    pub(super) ink: Color32,
    pub(super) angle: f32,
    pub(super) decorations: u8,
    pub(super) scale: f32,
}

pub(super) fn text_decorated(
    painter: &Painter,
    at: Pos2,
    align: Align2,
    label: &str,
    style: DecoratedTextStyle,
) {
    if label.is_empty() {
        return;
    }
    let DecoratedTextStyle {
        font,
        ink,
        angle,
        decorations,
        scale,
    } = style;
    let mut job = egui::text::LayoutJob::default();
    job.append(label, 0.0, decorated_text_format(font, ink, decorations));
    let galley = painter.layout_job(job);
    let origin = align.anchor_size(at, galley.size()).min;
    painter.add(
        egui::epaint::TextShape::new(origin, galley.clone(), ink)
            .with_angle_and_anchor(angle, align),
    );
    if (decorations & 1) != 0 {
        painter.add(
            egui::epaint::TextShape::new(origin + vec2(0.45 * scale, 0.0), galley, ink)
                .with_angle_and_anchor(angle, align),
        );
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn text_decorated_with_shadow(
    painter: &Painter,
    at: Pos2,
    align: Align2,
    label: &str,
    font: FontId,
    ink: Color32,
    angle: f32,
    decorations: u8,
    wrap_width: Option<f32>,
    shadow: Option<TextShadow>,
    scale: f32,
) {
    if label.is_empty() {
        return;
    }
    if decorations == 0 && wrap_width.is_none() {
        text_with_shadow(painter, at, align, label, font, ink, angle, shadow);
        return;
    }
    let mut job = egui::text::LayoutJob::default();
    if let Some(width) = wrap_width.filter(|w| w.is_finite() && *w > 1.0) {
        job.wrap.max_width = width;
        job.wrap.max_rows = 2;
        job.wrap.break_anywhere = true;
    }
    job.append(label, 0.0, decorated_text_format(font, ink, decorations));
    let galley = painter.layout_job(job);
    let origin = align.anchor_size(at, galley.size()).min;
    paint_galley_with_shadow(
        painter,
        origin,
        galley.clone(),
        ink,
        None,
        shadow,
        angle,
        align,
    );
    if (decorations & 1) != 0 {
        paint_galley_with_shadow(
            painter,
            origin + vec2(0.45 * scale, 0.0),
            galley,
            ink,
            None,
            None,
            angle,
            align,
        );
    }
}

pub(super) fn text(
    painter: &Painter,
    at: Pos2,
    align: Align2,
    label: &str,
    size: f32,
    ink: Color32,
    angle: f32,
) {
    if label.is_empty() {
        return;
    }
    let galley = painter.layout_no_wrap(label.to_owned(), FontId::proportional(size.max(1.0)), ink);
    let origin = align.anchor_size(at, galley.size()).min;
    painter
        .add(egui::epaint::TextShape::new(origin, galley, ink).with_angle_and_anchor(angle, align));
}

pub(super) fn paint_tooltip_backdrop_and_shadow(
    painter: &Painter,
    rect: Rect,
    radius: f32,
    s: &crate::Style,
    is_light: bool,
    scale: f32,
) {
    if s.tooltip_pointer_shadow_blur > 0.0 {
        let shadow_col = if s.tooltip_pointer_shadow_color != 0 {
            color(s.tooltip_pointer_shadow_color)
        } else if s.tooltip_shadow_color != 0 {
            color(s.tooltip_shadow_color)
        } else {
            Color32::from_black_alpha(72)
        };
        let expand = (s.tooltip_pointer_shadow_blur * scale * 0.35).clamp(1.0, 18.0);
        let offset = if s.tooltip_pointer_shadow_offset_x != 0.0
            || s.tooltip_pointer_shadow_offset_y != 0.0
        {
            vec2(
                s.tooltip_pointer_shadow_offset_x,
                s.tooltip_pointer_shadow_offset_y,
            ) * scale
        } else {
            vec2(0.0, 2.0 * scale)
        };
        for step in [1.0_f32, 0.55] {
            painter.rect_filled(
                rect.expand(expand * step).translate(offset),
                radius + expand * step * 0.5,
                shadow_col.gamma_multiply(0.28 / step),
            );
        }
    } else if s.tooltip_shadow_color != 0 {
        let sc = color(s.tooltip_shadow_color);
        if sc.a() > 0 {
            let expand = 3.5 * scale;
            let offset = vec2(1.0 * scale, 2.0 * scale);
            for step in [1.0_f32, 0.55] {
                painter.rect_filled(
                    rect.expand(expand * step).translate(offset),
                    radius + expand * step * 0.5,
                    sc.gamma_multiply(0.32 / step),
                );
            }
        }
    }
    if s.tooltip_background_blur > 0.0 {
        let blur_alpha =
            ((s.tooltip_background_blur / 40.0).clamp(0.1, 0.75) * 255.0).round() as u8;
        let frost = if is_light {
            Color32::from_rgba_unmultiplied(241, 245, 249, blur_alpha)
        } else {
            Color32::from_rgba_unmultiplied(15, 20, 30, blur_alpha)
        };
        painter.rect_filled(rect, radius, frost);
    }
}

pub(super) fn paint_tooltip_frost_overlay(
    painter: &Painter,
    rect: Rect,
    radius: f32,
    s: &crate::Style,
    backdrop_is_light: bool,
    scale: f32,
) {
    if s.tooltip_background_blur <= 0.0 {
        return;
    }
    let ratio = (s.tooltip_background_blur / 60.0).clamp(0.0, 1.0);
    let sheen_alpha = (6.0 + 18.0 * ratio).round() as u8;
    let rim_alpha = (28.0 + 64.0 * ratio).round() as u8;
    let (sheen, rim) = if backdrop_is_light {
        (
            Color32::from_rgba_unmultiplied(255, 255, 255, sheen_alpha),
            Color32::from_rgba_unmultiplied(15, 23, 42, rim_alpha / 2),
        )
    } else {
        (
            Color32::from_rgba_unmultiplied(248, 250, 252, sheen_alpha),
            Color32::from_rgba_unmultiplied(226, 232, 240, rim_alpha),
        )
    };
    painter.rect_filled(rect, radius, sheen);
    painter.rect_stroke(
        rect,
        radius,
        Stroke::new(scale.max(0.8), rim),
        StrokeKind::Inside,
    );
}

pub(super) fn mix(a: Color32, b: Color32, t: f32) -> Color32 {
    let a = a.to_array();
    let b = b.to_array();
    let [r, g, b, alpha] = std::array::from_fn(|index| {
        f32::from(a[index])
            .mul_add(1.0 - t, f32::from(b[index]) * t)
            .round() as u8
    });
    Color32::from_rgba_premultiplied(r, g, b, alpha)
}

#[derive(Clone, Copy)]
pub(super) struct Gradient {
    pub start: Color32,
    pub end: Color32,
    pub middle: Option<(f32, Color32)>,
    pub angle: f32,
}

impl Gradient {
    pub fn from_series(series: &Series) -> Option<Self> {
        if series.gradient_angle.is_none() && series.gradient_start == 0 && series.gradient_end == 0
        {
            return None;
        }
        Some(Self {
            start: color(series.gradient_start),
            end: color(series.gradient_end),
            middle: (series.gradient_mid != 0).then(|| {
                (
                    series.gradient_mid_pos.clamp(0.001, 0.999),
                    color(series.gradient_mid),
                )
            }),
            angle: series.gradient_angle.unwrap_or(180.0),
        })
    }

    pub fn sample(self, t: f32) -> Color32 {
        let t = t.clamp(0.0, 1.0);
        match self.middle {
            Some((offset, color)) if t <= offset => mix(self.start, color, t / offset),
            Some((offset, color)) => mix(color, self.end, (t - offset) / (1.0 - offset)),
            None => mix(self.start, self.end, t),
        }
    }

    pub fn rectangle(self, painter: &Painter, rect: Rect) {
        self.rounded_rectangle(painter, rect, 0.0);
    }

    pub fn rounded_rectangle(self, painter: &Painter, rect: Rect, radius: f32) {
        if !rect.is_positive() {
            return;
        }
        let angle = self.angle.to_radians();
        let direction = vec2(angle.sin(), -angle.cos());
        let corners = [
            rect.left_top(),
            rect.right_top(),
            rect.right_bottom(),
            rect.left_bottom(),
        ];
        let projected = corners.map(|at| (at - rect.center()).dot(direction));
        let min = projected.into_iter().fold(f32::INFINITY, f32::min);
        let span = -2.0 * min;
        if span <= 0.0 {
            return;
        }
        let outline = if radius > 0.0 {
            let mut outline = Vec::new();
            path::rounded_rectangle(&mut outline, rect, CornerRadiusF32::same(radius));
            outline
        } else {
            corners.into()
        };
        let outline: Vec<_> = outline
            .into_iter()
            .map(|at| (at, ((at - rect.center()).dot(direction) - min) / span))
            .collect();
        let mut mesh = Mesh::default();
        if let Some((offset, _)) = self.middle {
            self.append_face(&mut mesh, clip_stops(&outline, offset, false));
            self.append_face(&mut mesh, clip_stops(&outline, offset, true));
        } else {
            self.append_face(&mut mesh, outline);
        }
        painter.add(Shape::mesh(mesh));
    }

    fn append_face(self, mesh: &mut Mesh, points: Vec<(Pos2, f32)>) {
        let first = mesh.vertices.len() as u32;
        let count = points.len() as u32;
        for (at, t) in points {
            mesh.colored_vertex(at, self.sample(t));
        }
        for index in 2..count {
            mesh.add_triangle(first, first + index - 1, first + index);
        }
    }
}

fn clip_stops(points: &[(Pos2, f32)], offset: f32, above: bool) -> Vec<(Pos2, f32)> {
    let mut face = Vec::with_capacity(5);
    let inside = |t: f32| if above { t >= offset } else { t <= offset };
    for (&(a, x), &(b, y)) in points.iter().zip(points.iter().cycle().skip(1)) {
        if inside(x) {
            face.push((a, x));
        }
        if inside(x) != inside(y) {
            face.push((a.lerp(b, (offset - x) / (y - x)), offset));
        }
    }
    face
}
