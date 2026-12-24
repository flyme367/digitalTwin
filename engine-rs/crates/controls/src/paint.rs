//! Vector painting shared by the editor and the published viewer.
use bevy_egui::egui::{
    self, Align2, Color32, FontId, Painter, Pos2, Rect, Shape, Stroke, StrokeKind, pos2, vec2,
};

use crate::{Control, ControlKind as K};

fn color(value: u32) -> Color32 {
    let [r, g, b, a] = value.to_be_bytes();
    Color32::from_rgba_unmultiplied(r, g, b, a)
}

struct View<'a> {
    glow: Option<(Color32, f32, f32, f32)>,
    control: &'a Control,
    painter: Painter,
    rect: Rect,
    scale: f32,
    fg: Color32,
    accent: Color32,
    font: f32,
    corner: f32,
    default_border: bool,
}

impl View<'_> {
    fn text(&self, at: Pos2, align: Align2, value: impl ToString, size: f32, tint: Color32) {
        let font = FontId::proportional(size * self.font);
        if let Some((glow_color, blur, offset_x, offset_y)) = self.glow {
            // 发光：以偏移重复绘制文本模拟光晕（模糊由多次低透明叠加近似）
            let glow = Color32::from_rgba_unmultiplied(
                glow_color.r(),
                glow_color.g(),
                glow_color.b(),
                (glow_color.a() as f32 * 0.35) as u8,
            );
            for (dx, dy) in [
                (offset_x - blur * 0.5, offset_y),
                (offset_x + blur * 0.5, offset_y),
                (offset_x, offset_y - blur * 0.5),
                (offset_x, offset_y + blur * 0.5),
            ] {
                self.painter.text(
                    pos2(at.x + dx, at.y + dy),
                    align,
                    value.to_string(),
                    font.clone(),
                    glow,
                );
            }
        }
        self.painter.text(at, align, value.to_string(), font, tint);
    }
    fn panel(&self, rect: Rect, fill: Color32) {
        if fill.a() > 0 || self.default_border {
            self.painter.rect_filled(rect, self.corner, fill);
        }
        if self.default_border {
            self.painter.rect_stroke(
                rect,
                self.corner,
                Stroke::new(self.scale.max(0.5), self.accent.gamma_multiply(0.45)),
                StrokeKind::Inside,
            );
        }
    }
    fn header(&self, label: &str) -> f32 {
        let h =
            (36.0 / self.control.design_height * self.rect.height()).min(self.rect.height() * 0.3);
        self.text(
            pos2(
                self.rect.left() + 12.0 * self.scale,
                self.rect.top() + h * 0.5,
            ),
            Align2::LEFT_CENTER,
            label,
            1.0,
            self.fg,
        );
        self.painter.line_segment(
            [
                pos2(self.rect.left(), self.rect.top() + h),
                pos2(self.rect.right(), self.rect.top() + h),
            ],
            Stroke::new(self.scale.max(0.5), self.accent.gamma_multiply(0.35)),
        );
        h
    }
    fn rows(&self, header: f32, active: bool, indented: bool) {
        let count = self.control.items.len().max(1);
        let height = (self.rect.height() - header).max(0.0) / count as f32;
        for (i, item) in self.control.items.iter().enumerate() {
            let r = Rect::from_min_size(
                pos2(
                    self.rect.left(),
                    self.rect.top() + header + i as f32 * height,
                ),
                vec2(self.rect.width(), height),
            );
            if active && i == self.control.active {
                let row_r = r.shrink(self.scale);
                self.painter
                    .rect_filled(row_r, 2.0 * self.scale, self.accent.gamma_multiply(0.35));
                self.painter.rect_filled(
                    Rect::from_min_size(
                        row_r.min,
                        vec2((3.0 * self.scale).max(1.5), row_r.height()),
                    ),
                    0.0,
                    self.accent,
                );
            }
            let indent = if indented {
                f32::from(item.depth) * 18.0
            } else {
                0.0
            };
            self.text(
                pos2(r.left() + (12.0 + indent) * self.scale, r.center().y),
                Align2::LEFT_CENTER,
                &item.label,
                0.92,
                self.fg,
            );
        }
    }
    fn columns(&self, rect: Rect) {
        let count = self.control.items.len().max(1);
        let width = rect.width() / count as f32;
        for (i, item) in self.control.items.iter().enumerate() {
            let r = Rect::from_min_size(
                pos2(rect.left() + width * i as f32, rect.top()),
                vec2(width, rect.height()),
            )
            .shrink(self.scale);
            if i == self.control.active {
                self.painter
                    .rect_filled(r, 3.0 * self.scale, self.accent.gamma_multiply(0.75));
                let bar_h = (2.5 * self.scale).max(1.5);
                self.painter.rect_filled(
                    Rect::from_min_size(
                        pos2(r.left() + 4.0 * self.scale, r.bottom() - bar_h),
                        vec2((r.width() - 8.0 * self.scale).max(2.0), bar_h),
                    ),
                    bar_h * 0.5,
                    self.fg.gamma_multiply(0.9),
                );
            }
            self.text(
                r.center(),
                Align2::CENTER_CENTER,
                &item.label,
                0.92,
                self.fg,
            );
        }
    }
}

/// Paint a control into the supplied surface. Interactive state is provided by
/// the host through subsequent snapshots, so the same painter is used for all views.
pub fn draw(context: &egui::Context, control: &Control, rect: Rect) {
    let painter = context.layer_painter(egui::LayerId::background());
    draw_with_painter(&painter, control, rect);
}

/// Paint into an existing layer, preserving its clip rectangle and opacity.
pub fn draw_with_painter(painter: &Painter, control: &Control, rect: Rect) {
    let style = control.style.as_ref().map(|style| ControlPaintStyle {
        background: (style.bg_color != 0).then(|| color(style.bg_color)),
        border_color: color(style.line_color),
        border_width: style.line_width,
        corner_radius: style.radius,
        font_size: style.font_size,
    });
    draw_styled(painter, control, rect, style.as_ref());
}

/// Appearance supplied by a containing canvas layer. Border dimensions use
/// screen pixels; font size uses the control's design-pixel scale.
pub struct ControlPaintStyle {
    pub background: Option<Color32>,
    pub border_color: Color32,
    pub border_width: f32,
    pub corner_radius: f32,
    pub font_size: f32,
}

/// Paint a control with its containing layer's appearance overrides.
pub fn draw_styled(
    painter: &Painter,
    control: &Control,
    rect: Rect,
    style: Option<&ControlPaintStyle>,
) {
    if !control.visible || !rect.is_positive() {
        return;
    }
    let scale = (rect.width() / control.design_width)
        .min(rect.height() / control.design_height)
        .clamp(0.05, 20.0);
    let glow = control
        .style
        .as_ref()
        .filter(|value| value.glow_color != 0 && value.glow_blur > 0.0)
        .map(|value| {
            (
                color(value.glow_color),
                value.glow_blur,
                value.glow_offset_x,
                value.glow_offset_y,
            )
        });
    let v = View {
        glow,
        control,
        painter: painter.with_clip_rect(painter.clip_rect().intersect(rect)),
        rect,
        scale,
        fg: control
            .style
            .as_ref()
            .filter(|style| style.text_color != 0)
            .map_or_else(
                || color(control.foreground),
                |style| color(style.text_color),
            ),
        accent: color(control.accent),
        font: style.map_or(14.0, |value| value.font_size) * scale,
        corner: style.map_or(4.0 * scale, |value| value.corner_radius),
        default_border: style.is_none(),
    };
    let bg = style
        .and_then(|value| value.background)
        .unwrap_or_else(|| color(control.background));
    let selected = control
        .items
        .get(control.active)
        .map_or(control.value.as_str(), |item| item.label.as_str());
    let pad = 12.0 * scale;
    match control.kind {
        K::Dropdown | K::TimePicker => {
            v.panel(rect, bg);
            v.text(
                pos2(rect.left() + pad, rect.center().y),
                Align2::LEFT_CENTER,
                selected,
                1.0,
                v.fg,
            );
            let c = pos2(rect.right() - pad, rect.center().y);
            v.painter.line(
                vec![
                    c + vec2(-4.0, -2.0) * scale,
                    c + vec2(0.0, 2.0) * scale,
                    c + vec2(4.0, -2.0) * scale,
                ],
                Stroke::new(scale.max(0.5), v.fg),
            );
        }
        K::TimeRange => {
            v.panel(rect, bg);
            let a = control
                .items
                .first()
                .map_or("08:00", |item| item.label.as_str());
            let b = control
                .items
                .get(1)
                .map_or("20:00", |item| item.label.as_str());
            v.text(
                pos2(rect.left() + rect.width() * 0.25, rect.center().y),
                Align2::CENTER_CENTER,
                a,
                1.0,
                v.fg,
            );
            v.text(rect.center(), Align2::CENTER_CENTER, "~", 1.0, v.fg);
            v.text(
                pos2(rect.left() + rect.width() * 0.75, rect.center().y),
                Align2::CENTER_CENTER,
                b,
                1.0,
                v.fg,
            );
        }
        K::Button => {
            let base_fill = style.and_then(|value| value.background).unwrap_or(v.accent);
            let fill = if control.checked && base_fill.a() > 0 {
                Color32::from_rgba_unmultiplied(
                    base_fill.r().saturating_add(24),
                    base_fill.g().saturating_add(24),
                    base_fill.b().saturating_add(24),
                    base_fill.a(),
                )
            } else {
                base_fill
            };
            v.panel(rect, fill);
            if control.checked {
                v.painter.rect_stroke(
                    rect.shrink(scale * 0.5),
                    v.corner,
                    Stroke::new((1.5 * scale).max(1.0), v.fg.gamma_multiply(0.85)),
                    StrokeKind::Inside,
                );
            }
            v.text(
                rect.center(),
                Align2::CENTER_CENTER,
                &control.label,
                1.0,
                v.fg,
            );
        }
        K::GroupPanel | K::List | K::Tree => {
            v.panel(rect, bg);
            let h = v.header(&control.label);
            v.rows(
                h,
                control.kind == K::List || control.kind == K::Tree,
                control.kind == K::Tree,
            );
        }
        K::Dialog => {
            v.panel(rect, bg);
            let h = v.header(&control.label);
            v.text(
                pos2(rect.left() + pad, rect.top() + h + pad),
                Align2::LEFT_TOP,
                &control.value,
                0.95,
                v.fg,
            );
            let button = Rect::from_min_size(
                pos2(rect.right() - 86.0 * scale, rect.bottom() - 38.0 * scale),
                vec2(70.0 * scale, 26.0 * scale),
            );
            v.painter.rect_filled(button, 3.0 * scale, v.accent);
            v.text(button.center(), Align2::CENTER_CENTER, "确定", 0.9, v.fg);
        }
        K::Tabs => {
            v.panel(rect, bg);
            let h = (40.0 / control.design_height * rect.height()).min(rect.height() * 0.3);
            let header = Rect::from_min_size(rect.min, vec2(rect.width(), h));
            v.columns(header);
            v.text(
                rect.center() + vec2(0.0, h * 0.5),
                Align2::CENTER_CENTER,
                selected,
                1.0,
                v.fg,
            );
        }
        K::MenuHorizontal => {
            v.panel(rect, bg);
            v.columns(rect);
        }
        K::MenuVertical => {
            v.panel(rect, bg);
            v.rows(0.0, true, false);
        }
        K::Search | K::Input => {
            v.panel(rect, bg);
            let value = if control.value.is_empty() {
                &control.label
            } else {
                &control.value
            };
            let tint = if control.value.is_empty() {
                v.fg.gamma_multiply(0.5)
            } else {
                v.fg
            };
            v.text(
                pos2(rect.left() + pad, rect.center().y),
                Align2::LEFT_CENTER,
                value,
                1.0,
                tint,
            );
            if control.kind == K::Search {
                let c = pos2(rect.right() - pad * 1.5, rect.center().y - scale);
                v.painter
                    .circle_stroke(c, 5.0 * scale, Stroke::new(1.4 * scale, v.fg));
                v.painter.line_segment(
                    [c + vec2(3.5, 3.5) * scale, c + vec2(7.0, 7.0) * scale],
                    Stroke::new(1.4 * scale, v.fg),
                );
            }
        }
        K::Progress => {
            v.panel(rect, bg);
            v.text(
                pos2(rect.left() + pad, rect.top() + rect.height() * 0.32),
                Align2::LEFT_CENTER,
                &control.label,
                1.0,
                v.fg,
            );
            let ratio = if control.max > control.min {
                ((control.number - control.min) / (control.max - control.min)).clamp(0.0, 1.0)
                    as f32
            } else {
                0.0
            };
            v.text(
                pos2(rect.right() - pad, rect.top() + rect.height() * 0.32),
                Align2::RIGHT_CENTER,
                format!("{:.0}%", ratio * 100.0),
                1.0,
                v.fg,
            );
            let bar = Rect::from_min_size(
                pos2(rect.left() + pad, rect.top() + rect.height() * 0.65),
                vec2((rect.width() - 2.0 * pad).max(0.0), 8.0 * scale),
            );
            v.painter
                .rect_filled(bar, 4.0 * scale, v.fg.gamma_multiply(0.2));
            v.painter.rect_filled(
                Rect::from_min_size(bar.min, vec2(bar.width() * ratio, bar.height())),
                4.0 * scale,
                v.accent,
            );
        }
        K::Iframe => {
            v.panel(rect, bg);
            v.text(rect.center(), Align2::CENTER_CENTER, "网页", 1.2, v.fg);
        }
        K::Weather => {
            v.panel(rect, bg);
            v.text(
                pos2(rect.left() + pad, rect.top() + rect.height() * 0.24),
                Align2::LEFT_CENTER,
                &control.label,
                1.0,
                v.fg,
            );
            let display_val = if control.unit.is_empty()
                || control.unit.contains(':')
                || control.value.ends_with(&control.unit)
            {
                control.value.clone()
            } else {
                format!("{}{}", control.value, control.unit)
            };
            v.text(
                pos2(rect.left() + pad, rect.top() + rect.height() * 0.65),
                Align2::LEFT_CENTER,
                display_val,
                1.6,
                v.fg,
            );
            // Vector sun + cloud weather badge instead of a plain circle.
            let icon_center = pos2(rect.right() - rect.width() * 0.18, rect.center().y);
            let sun_r = (rect.height() * 0.14).clamp(4.0, 22.0 * scale);
            let unit_lower = control.unit.to_ascii_lowercase();
            let sun_col = Color32::from_rgb(251, 191, 36);
            if unit_lower.contains("rain")
                || unit_lower.contains("storm")
                || unit_lower.contains("thunder")
            {
                let cloud_col = Color32::from_rgba_unmultiplied(203, 213, 225, 235);
                v.painter.circle_filled(
                    icon_center + vec2(-sun_r * 0.4, -sun_r * 0.1),
                    sun_r * 0.65,
                    cloud_col,
                );
                v.painter.circle_filled(
                    icon_center + vec2(sun_r * 0.3, -sun_r * 0.15),
                    sun_r * 0.75,
                    cloud_col,
                );
                for dx in [-0.45_f32, 0.0, 0.45] {
                    let top = icon_center + vec2(dx * sun_r, sun_r * 0.45);
                    v.painter.line_segment(
                        [top, top + vec2(-sun_r * 0.15, sun_r * 0.45)],
                        Stroke::new((1.5 * scale).max(1.0), v.accent),
                    );
                }
            } else if unit_lower.contains("cloud") || unit_lower.contains("overcast") {
                v.painter.circle_filled(
                    icon_center + vec2(-sun_r * 0.35, -sun_r * 0.35),
                    sun_r * 0.62,
                    sun_col,
                );
                let cloud_col = Color32::from_rgba_unmultiplied(226, 232, 240, 238);
                v.painter.circle_filled(
                    icon_center + vec2(-sun_r * 0.25, sun_r * 0.2),
                    sun_r * 0.6,
                    cloud_col,
                );
                v.painter.circle_filled(
                    icon_center + vec2(sun_r * 0.35, sun_r * 0.18),
                    sun_r * 0.72,
                    cloud_col,
                );
            } else {
                v.painter.circle_filled(icon_center, sun_r * 0.78, sun_col);
                for step in 0..8 {
                    let ang = (step as f32) * std::f32::consts::FRAC_PI_4;
                    let dir = vec2(ang.cos(), ang.sin());
                    v.painter.line_segment(
                        [
                            icon_center + dir * (sun_r * 0.98),
                            icon_center + dir * (sun_r * 1.32),
                        ],
                        Stroke::new((1.5 * scale).max(1.0), sun_col),
                    );
                }
            }
        }
        K::Clock | K::Timer => {
            v.panel(rect, bg);
            if control.kind == K::Timer {
                v.text(
                    pos2(rect.left() + pad, rect.top() + rect.height() * 0.25),
                    Align2::LEFT_CENTER,
                    &control.label,
                    0.9,
                    v.fg,
                );
            }
            v.text(
                pos2(
                    rect.center().x,
                    rect.center().y
                        + if control.kind == K::Timer {
                            rect.height() * 0.13
                        } else {
                            0.0
                        },
                ),
                Align2::CENTER_CENTER,
                &control.value,
                1.45,
                v.fg,
            );
        }
        K::Calendar => {
            v.panel(rect, bg);
            let h = v.header(&format!("{}年 {}月", control.year, control.month));
            let row_h = (rect.height() - h) / 7.0;
            for (i, day) in ["日", "一", "二", "三", "四", "五", "六"]
                .iter()
                .enumerate()
            {
                let x = rect.left() + (i as f32 + 0.5) * rect.width() / 7.0;
                v.text(
                    pos2(x, rect.top() + h + row_h * 0.5),
                    Align2::CENTER_CENTER,
                    day,
                    0.85,
                    v.accent,
                );
            }
            for day in 1..=control.days_in_month {
                let index = usize::from(day - 1 + control.first_weekday);
                let p = pos2(
                    rect.left() + (index % 7) as f32 * rect.width() / 7.0 + rect.width() / 14.0,
                    rect.top() + h + (1 + index / 7) as f32 * row_h + row_h * 0.5,
                );
                if day == control.today {
                    v.painter
                        .circle_filled(p, (row_h * 0.37).min(12.0 * scale), v.accent);
                }
                v.text(p, Align2::CENTER_CENTER, day, 0.85, v.fg);
            }
        }
        K::Timeline => {
            v.panel(rect, bg);
            let h = v.header(&control.label);
            let count = control.items.len().max(1);
            let y = rect.top() + h + (rect.height() - h) * 0.38;
            v.painter.line_segment(
                [pos2(rect.left() + pad, y), pos2(rect.right() - pad, y)],
                Stroke::new(2.0 * scale, v.accent.gamma_multiply(0.5)),
            );
            for (i, item) in control.items.iter().enumerate() {
                let x = rect.left() + (i as f32 + 0.5) * rect.width() / count as f32;
                v.painter.circle_filled(
                    pos2(x, y),
                    5.0 * scale,
                    if i <= control.active {
                        v.accent
                    } else {
                        v.fg.gamma_multiply(0.4)
                    },
                );
                v.text(
                    pos2(x, y + 14.0 * scale),
                    Align2::CENTER_TOP,
                    &item.label,
                    0.75,
                    v.fg,
                );
            }
        }
        K::Shape => {
            let r = rect.shrink(scale);
            match control.value.as_str() {
                "rectangle" => {
                    v.painter.rect_filled(r, 2.0 * scale, v.accent);
                }
                "triangle" => {
                    v.painter.add(Shape::convex_polygon(
                        vec![
                            pos2(r.center().x, r.top()),
                            r.right_bottom(),
                            r.left_bottom(),
                        ],
                        v.accent,
                        Stroke::NONE,
                    ));
                }
                _ => {
                    v.painter
                        .circle_filled(r.center(), r.width().min(r.height()) * 0.5, v.accent);
                }
            }
        }
        K::Twin2d => {
            v.panel(rect, bg);
            for (index, item) in control.items.iter().enumerate() {
                let x = (item.x / 600.0).clamp(0.0, 1.0);
                let y = (item.y / 360.0).clamp(0.0, 1.0);
                let w = (item.width / 600.0).clamp(0.0, 1.0 - x);
                let h = (item.height / 360.0).clamp(0.0, 1.0 - y);
                let r = Rect::from_min_size(
                    rect.min + vec2(rect.width() * x, rect.height() * y),
                    vec2(rect.width() * w, rect.height() * h),
                );
                let tint = if item.color == 0 {
                    v.accent
                } else {
                    color(item.color)
                };
                v.painter.rect_filled(
                    r,
                    3.0 * scale,
                    tint.gamma_multiply(if index == control.active { 0.65 } else { 0.4 }),
                );
                v.painter.rect_stroke(
                    r,
                    3.0 * scale,
                    Stroke::new(scale.max(0.5), tint),
                    StrokeKind::Inside,
                );
                v.text(r.center(), Align2::CENTER_CENTER, &item.label, 1.0, v.fg);
            }
        }
        K::Checkbox | K::Switch => {
            let h = rect.height().min(24.0 * scale);
            let w = if control.kind == K::Switch {
                h * 1.8
            } else {
                h
            };
            let r = Rect::from_min_size(
                pos2(rect.left() + pad * 0.3, rect.center().y - h / 2.0),
                vec2(w, h),
            );
            v.painter.rect_filled(
                r,
                if control.kind == K::Switch {
                    h / 2.0
                } else {
                    3.0 * scale
                },
                if control.checked {
                    v.accent
                } else {
                    v.fg.gamma_multiply(0.25)
                },
            );
            if control.kind == K::Switch {
                v.painter.circle_filled(
                    pos2(
                        if control.checked {
                            r.right() - h * 0.5
                        } else {
                            r.left() + h * 0.5
                        },
                        r.center().y,
                    ),
                    h * 0.35,
                    v.fg,
                );
            } else if control.checked {
                v.painter.line(
                    vec![
                        r.left_center() + vec2(h * 0.18, 0.0),
                        r.center() + vec2(-h * 0.08, h * 0.25),
                        r.right_top() + vec2(-h * 0.16, h * 0.25),
                    ],
                    Stroke::new(2.0 * scale, v.fg),
                );
            }
            v.text(
                pos2(r.right() + pad, rect.center().y),
                Align2::LEFT_CENTER,
                &control.label,
                1.0,
                v.fg,
            );
        }
        K::Slider | K::TimeProgress => {
            let ratio = if control.max > control.min {
                ((control.number - control.min) / (control.max - control.min)).clamp(0.0, 1.0)
                    as f32
            } else {
                0.0
            };
            let left = rect.left() + rect.width() * 0.05;
            let right = rect.left() + rect.width() * 0.72;
            let y = rect.center().y;
            v.painter.line_segment(
                [pos2(left, y), pos2(right, y)],
                Stroke::new(4.0 * scale, v.fg.gamma_multiply(0.25)),
            );
            v.painter.line_segment(
                [pos2(left, y), pos2(left + (right - left) * ratio, y)],
                Stroke::new(4.0 * scale, v.accent),
            );
            v.painter.circle_filled(
                pos2(left + (right - left) * ratio, y),
                6.0 * scale,
                v.accent,
            );
            v.text(
                pos2(rect.right() - pad * 0.3, y),
                Align2::RIGHT_CENTER,
                &control.value,
                0.9,
                v.fg,
            );
        }
        K::ColorPicker => {
            v.panel(rect, bg);
            let s = rect.height() * 0.55;
            v.painter.rect_filled(
                Rect::from_center_size(
                    pos2(rect.left() + pad + s * 0.5, rect.center().y),
                    vec2(s, s),
                ),
                2.0 * scale,
                v.accent,
            );
            v.text(
                pos2(rect.left() + pad * 2.0 + s, rect.center().y),
                Align2::LEFT_CENTER,
                &control.value,
                1.0,
                v.fg,
            );
        }
        K::Upload => {
            v.panel(rect, bg);
            v.text(
                pos2(rect.left() + pad, rect.center().y),
                Align2::LEFT_CENTER,
                format!("↑ {}", control.label),
                1.0,
                v.fg,
            );
            if !control.value.is_empty() {
                v.text(
                    pos2(rect.right() - pad, rect.center().y),
                    Align2::RIGHT_CENTER,
                    &control.value,
                    0.8,
                    v.fg,
                );
            }
        }
        K::AiChat => {
            let r = rect.width().min(rect.height()) * 0.44;
            v.painter.circle_filled(rect.center(), r, v.accent);
            v.text(rect.center(), Align2::CENTER_CENTER, "AI", 1.1, v.fg);
        }
        _ => {}
    }
    if let Some(style) = style.filter(|value| value.border_width > 0.0) {
        v.painter.rect_stroke(
            rect,
            v.corner,
            Stroke::new(style.border_width, style.border_color),
            StrokeKind::Inside,
        );
    }
}

#[cfg(test)]
mod tests {
    use bevy_egui::egui::{self, Color32, LayerId, Pos2, Rect, Shape, vec2};

    use crate::{Control, ControlKind};

    use super::{ControlPaintStyle, draw_styled};

    fn sample_button() -> Control {
        Control {
            kind: ControlKind::Button,
            label: "提交".into(),
            value: String::new(),
            unit: String::new(),
            items: Vec::new(),
            active: 0,
            checked: false,
            min: 0.0,
            max: 100.0,
            number: 0.0,
            foreground: 0xFFFF_FFFF,
            background: 0x1A2B_3CFF,
            accent: 0x0088_FFFF,
            design_width: 160.0,
            design_height: 44.0,
            year: 2026,
            month: 11,
            first_weekday: 0,
            days_in_month: 30,
            today: 1,
            visible: true,
            style: None,
        }
    }

    #[test]
    fn styled_transparent_background_skips_panel_fill_and_default_border() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(160.0, 44.0));
        let control = sample_button();

        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        draw_styled(
            &painter,
            &control,
            rect,
            Some(&ControlPaintStyle {
                background: Some(Color32::TRANSPARENT),
                border_color: Color32::WHITE,
                border_width: 0.0,
                corner_radius: 4.0,
                font_size: 14.0,
            }),
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();

        assert!(
            !frame
                .shapes
                .iter()
                .any(|s| matches!(&s.shape, Shape::Rect(_))),
            "transparent styled control with zero border must not emit panel rect or border"
        );
        assert!(
            frame
                .shapes
                .iter()
                .any(|s| matches!(&s.shape, Shape::Text(_))),
            "control label must still be painted"
        );
    }

    #[test]
    fn styled_transparent_background_strokes_only_explicit_border() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(160.0, 44.0));
        let control = sample_button();
        let border_color = Color32::from_rgb(80, 180, 255);

        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        draw_styled(
            &painter,
            &control,
            rect,
            Some(&ControlPaintStyle {
                background: Some(Color32::TRANSPARENT),
                border_color,
                border_width: 2.0,
                corner_radius: 6.0,
                font_size: 14.0,
            }),
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();

        let rects: Vec<_> = frame
            .shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Rect(r) => Some(r),
                _ => None,
            })
            .collect();
        assert_eq!(rects.len(), 1);
        assert_eq!(rects[0].fill, Color32::TRANSPARENT);
        assert_eq!(rects[0].stroke.width, 2.0);
        assert_eq!(rects[0].stroke.color, border_color);
    }

    #[test]
    fn progress_clamps_ratio_within_bounds_and_weather_skips_internal_colon_unit() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(240.0, 80.0));
        let mut prog = sample_button();
        prog.kind = ControlKind::Progress;
        prog.min = 0.0;
        prog.max = 100.0;
        prog.number = 180.0;

        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        super::draw_with_painter(&painter, &prog, rect);
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        for s in &frame.shapes {
            if let Shape::Rect(r) = &s.shape {
                assert!(
                    r.rect.right() <= rect.right() + 0.5,
                    "clamped progress fill must never overflow control rect"
                );
            }
        }

        let mut weather = sample_button();
        weather.kind = ControlKind::Weather;
        weather.label = "宁波市".to_owned();
        weather.value = "⛅ 多云 17~25℃".to_owned();
        weather.unit = "cloudy:cloudy".to_owned();
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter2 = ctx.layer_painter(LayerId::background());
        super::draw_with_painter(&painter2, &weather, rect);
        let mut frame2 = ctx.end_pass();
        frame2.textures_delta.clear();
        let rendered_texts: Vec<String> = frame2
            .shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) => Some(t.galley.text().to_owned()),
                _ => None,
            })
            .collect();
        assert!(
            rendered_texts.iter().all(|t| !t.contains("cloudy:cloudy")),
            "weather painter must not append internal condKey:iconKey unit metadata: {rendered_texts:?}"
        );
    }
}
