use egui::{Color32, FontId, Painter, Rect, Stroke, pos2, vec2};

use super::ChartPointer;

pub(super) fn bounds(rect: Rect, scale: f32) -> Rect {
    let size = 18.0 * scale;
    Rect::from_min_size(
        pos2(rect.right() - 8.0 * scale - size, rect.top() + 7.0 * scale),
        vec2(size, size),
    )
}

pub(super) fn draw(painter: &Painter, rect: Rect, scale: f32, pointer: ChartPointer) -> bool {
    let button = bounds(rect, scale);
    let hovered = pointer.position.is_some_and(|point| button.contains(point));
    let color = if hovered {
        Color32::from_gray(165)
    } else {
        Color32::from_gray(95)
    };
    let stroke = Stroke::new((1.2 * scale).max(0.5), color);
    let center = button.center().x;
    let top = button.top();
    let point = |x: f32, y: f32| pos2(center + x * scale, top + y * scale);
    painter.line_segment([point(0.0, 1.5), point(0.0, 10.0)], stroke);
    painter.line_segment([point(-3.5, 6.5), point(0.0, 10.0)], stroke);
    painter.line_segment([point(0.0, 10.0), point(3.5, 6.5)], stroke);
    painter.line_segment([point(-6.0, 10.5), point(-6.0, 14.5)], stroke);
    painter.line_segment([point(-6.0, 14.5), point(6.0, 14.5)], stroke);
    painter.line_segment([point(6.0, 14.5), point(6.0, 10.5)], stroke);

    if hovered {
        let label = painter.layout_no_wrap(
            "保存为图片".into(),
            FontId::proportional((12.0 * scale).max(1.0)),
            Color32::WHITE,
        );
        let padding = vec2(5.0, 3.0) * scale;
        let size = label.size() + 2.0 * padding;
        let left = (button.center().x - size.x * 0.5)
            .min(rect.right() - size.x)
            .max(rect.left());
        let tooltip = Rect::from_min_size(pos2(left, button.bottom() + 4.0 * scale), size);
        painter.rect_filled(tooltip, 3.0 * scale, Color32::from_gray(55));
        painter.galley(tooltip.min + padding, label, Color32::WHITE);
    }
    hovered && pointer.pressed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn button_stays_inside_chart_at_multiple_sizes() {
        for (width, height) in [(751.0, 518.0), (375.0, 260.0), (250.0, 518.0)] {
            let rect = Rect::from_min_size(egui::Pos2::ZERO, vec2(width, height));
            let scale = (width / 751.0_f32).min(height / 518.0_f32);
            let button = bounds(rect, scale);
            assert!(rect.contains_rect(button));
            assert!(button.center().x > rect.center().x);
        }
    }
}
