use egui::{Align2, Color32, FontId, Pos2, Rect, TextFormat, epaint::RectShape, pos2, vec2};

use crate::ChartLayout;

use super::{View, style};

const BACKGROUND: &str = "chart-case:violet-background";
const FRAME: &str = "chart-case:violet-frame";
const ICON: &str = "chart-case:violet-icon";
const DIVIDER: &str = "chart-case:violet-divider";

pub(super) fn draw(view: &mut View<'_>) {
    if view.chart.layout != ChartLayout::BarBubbles {
        return;
    }
    // violet-104 and violet-105 have the same panel and different child chart frames.
    let child = match view.chart.style.bar_bubble_preset.as_str() {
        "violet1" => [-1.0, 22.0, 390.0, 209.0],
        "violet2" => [9.0, 34.0, 390.0, 198.0],
        _ => return,
    };
    let scale = view.rect.size() / vec2(396.0, 248.0);
    let place = |[x, y, w, h]: [f32; 4]| {
        Rect::from_min_size(view.rect.min + vec2(x, y) * scale, vec2(w, h) * scale)
    };
    let radius = 8.0 * scale.min_elem();
    style::Gradient {
        start: Color32::from_rgba_unmultiplied(32, 41, 56, 204),
        middle: Some((0.455, Color32::from_rgba_unmultiplied(20, 26, 37, 204))),
        end: Color32::from_rgba_unmultiplied(11, 16, 24, 230),
        angle: 135.0,
    }
    .rounded_rectangle(&view.painter, view.rect, radius);
    if let Some(textures) = view.textures {
        let uv = Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0));
        if let Some(&(tex_id, _)) = textures.get(BACKGROUND) {
            // The template's background image is uniformly translucent. Its nine-slice
            // layout and a rounded stretch produce the same pixels.
            view.painter
                .add(RectShape::filled(view.rect, radius, Color32::WHITE).with_texture(tex_id, uv));
        }
        for (key, rect) in [
            (FRAME, view.rect),
            (ICON, place([24.0, 16.0, 25.0, 25.0])),
            (DIVIDER, place([23.0, 43.0, 351.0, 1.0])),
        ] {
            if let Some(&(tex_id, _)) = textures.get(key) {
                view.painter.image(tex_id, rect, uv, Color32::WHITE);
            }
        }
    }
    let title = &view.chart.style.bar_panel_title;
    if !title.is_empty() {
        let bounds = place([61.0, 8.0, 300.0, 30.0]);
        let painter = view.painter.with_clip_rect(bounds);
        let ink = Color32::from_rgb(202, 223, 242);
        let mut job = egui::text::LayoutJob::default();
        job.append(
            title,
            0.0,
            TextFormat {
                font_id: FontId::proportional((15.0 * scale.min_elem()).max(1.0)),
                color: ink,
                extra_letter_spacing: scale.x,
                ..Default::default()
            },
        );
        let galley = painter.layout_job(job);
        let position = Align2::LEFT_CENTER
            .anchor_size(bounds.left_center(), galley.size())
            .min;
        painter.galley(position, galley, ink);
    }
    view.rect = place(child);
    view.plot = style::inset(
        view.rect,
        view.chart
            .style
            .padding
            .map(|edge| edge.unwrap_or(6.0) * view.scale),
    );
    view.painter = view.painter.with_clip_rect(view.rect);
}
