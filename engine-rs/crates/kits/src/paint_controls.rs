//! Native Bevy/egui 1:1 Shanhaibi canvas painters for all 20 control `KitKind` variants.

use rustc_hash::FxHashMap;
use std::fmt::Write as _;

use bevy_egui::egui::{
    Align2, Color32, FontId, Painter, Pos2, Rect, Shape, Stroke, StrokeKind, TextureId, pos2, vec2,
};

use crate::model::{
    KitAlign, KitFillStyle, KitImageFit, KitKind, KitTextStyle, KitVAlign, KitVisual,
};
use crate::paint::{
    KitPointer, draw_fill_style, draw_icon, draw_styled_text, draw_styled_text_ex, unpack_color,
};

/// Dispatches painting for the 20 extended Shanhaibi control `KitKind` variants.
#[allow(clippy::too_many_arguments)]
pub(crate) fn draw_control_kit(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    pointer: Option<KitPointer>,
    elapsed_sec: f64,
    clicked_self: bool,
) -> Option<String> {
    match kit.kind {
        KitKind::Dropdown => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_dropdown(painter, kit, rect, scale, alpha, textures, pointer)
        }
        KitKind::Search => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_search(painter, kit, rect, scale, alpha, textures, pointer);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::ProgressBar => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_progress_bar(painter, kit, rect, scale, alpha, textures, elapsed_sec);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::Iframe => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_iframe(painter, kit, rect, scale, alpha);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::Clock => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_clock(painter, kit, rect, scale, alpha);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::Calendar => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_calendar(painter, kit, rect, scale, alpha);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::Timing => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_timing(painter, kit, rect, scale, alpha, textures, elapsed_sec);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::TimeScale => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_time_scale(painter, kit, rect, scale, alpha);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::TimeSelect => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_time_select(painter, kit, rect, scale, alpha, textures);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::TimeRange => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_time_range(painter, kit, rect, scale, alpha, textures);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::AiChat => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_ai_chat(painter, kit, rect, scale, alpha, textures);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::Gis2d => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_gis2d(painter, kit, rect, scale, alpha, textures);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::Checkbox => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_checkbox(painter, kit, rect, scale, alpha, textures);
            clicked_self.then(|| "toggle".to_owned())
        }
        KitKind::Input => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_input(painter, kit, rect, scale, alpha, textures);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::Switch => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_switch(painter, kit, rect, scale, alpha, textures);
            clicked_self.then(|| "toggle".to_owned())
        }
        KitKind::NumberSlider => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_number_slider(painter, kit, rect, scale, alpha, textures);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::TimeSlider => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_time_slider(painter, kit, rect, scale, alpha, textures, elapsed_sec);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::ColorPicker => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_color_picker(painter, kit, rect, scale, alpha, textures);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::Upload => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_upload(painter, kit, rect, scale, alpha, textures);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::Tree => {
            draw_fill_style(painter, &kit.fill, rect, scale, alpha, textures);
            draw_tree(painter, kit, rect, scale, alpha, textures, pointer)
        }
        _ => None,
    }
}

fn fill_or_default(kit_fill: Option<&KitFillStyle>, fallback_bg: u32, radius: f32) -> KitFillStyle {
    if let Some(fill) = kit_fill {
        fill.clone()
    } else {
        KitFillStyle {
            bg_color: fallback_bg,
            border_radius: radius,
            ..KitFillStyle::default()
        }
    }
}

fn draw_down_triangle(painter: &Painter, center: Pos2, size: f32, color: Color32) {
    let hw = size * 0.45;
    let hh = size * 0.30;
    painter.add(Shape::convex_polygon(
        vec![
            pos2(center.x - hw, center.y - hh),
            pos2(center.x + hw, center.y - hh),
            pos2(center.x, center.y + hh),
        ],
        color,
        Stroke::NONE,
    ));
}

fn draw_right_triangle(painter: &Painter, center: Pos2, size: f32, color: Color32) {
    let hw = size * 0.30;
    let hh = size * 0.42;
    painter.add(Shape::convex_polygon(
        vec![
            pos2(center.x - hw, center.y - hh),
            pos2(center.x + hw, center.y),
            pos2(center.x - hw, center.y + hh),
        ],
        color,
        Stroke::NONE,
    ));
}

fn draw_dropdown(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    pointer: Option<KitPointer>,
) -> Option<String> {
    let box_h = (kit.tab_height * scale).clamp(16.0 * scale, rect.height());
    let box_rect = Rect::from_min_size(rect.min, vec2(rect.width(), box_h));
    let mut box_fill = fill_or_default(kit.item_default_fill.as_ref(), 0x141c_28e6, 4.0);
    box_fill.border_radius = box_fill.border_radius.min(box_h * 0.5 / scale.max(0.01));
    draw_fill_style(painter, &box_fill, box_rect, scale, alpha, textures);

    let has_nine_patch = box_fill.nine_patch.left > 0.0 || box_fill.nine_patch.right > 0.0;
    let pad_l =
        ((14.0 + kit.control_pad_left).max(if has_nine_patch { 20.0 } else { 14.0 })) * scale;
    let icon_size = (box_h * 0.36).clamp(8.0 * scale, 18.0 * scale);
    let icon_margin = kit.control_offset_x.max(16.0) * scale;
    let icon_center = pos2(
        (box_rect.right() - icon_margin).max(box_rect.left() + icon_size),
        box_rect.center().y,
    );
    let icon_rect = Rect::from_center_size(icon_center, vec2(icon_size, icon_size));
    if !draw_icon(painter, &kit.menu_icon_key, icon_rect, alpha, textures) {
        draw_down_triangle(
            painter,
            icon_center,
            icon_size,
            unpack_color(0x389d_f8ff, alpha),
        );
    }

    let text_rect = Rect::from_min_max(
        pos2(box_rect.left() + pad_l, box_rect.top()),
        pos2(
            (icon_rect.left() - 6.0 * scale).max(box_rect.left() + pad_l + 4.0),
            box_rect.bottom(),
        ),
    );
    let display = if kit.text.is_empty() {
        kit.subtext.as_str()
    } else {
        kit.text.as_str()
    };
    draw_styled_text_ex(
        painter,
        &kit.text_style,
        text_rect,
        display,
        scale,
        alpha,
        true,
    );

    // Show interactive dropdown panel when pointer hovers inside the widget area in preview/publish
    let hovered = pointer
        .and_then(|p| p.position)
        .is_some_and(|pos| rect.contains(pos));
    let remaining_h = rect.bottom() - box_rect.bottom();
    if hovered && remaining_h > 14.0 * scale && !kit.items.is_empty() {
        let gap = 4.0 * scale;
        let list_rect = Rect::from_min_max(
            pos2(rect.left(), (box_rect.bottom() + gap).min(rect.bottom())),
            rect.max,
        );
        if let Some(drop_fill) = kit.hover_style.as_ref().and_then(|s| s.fill.as_ref()) {
            draw_fill_style(painter, drop_fill, list_rect, scale, alpha, textures);
        } else {
            let fallback = KitFillStyle {
                bg_color: 0x0e15_22eb,
                border_color: 0x4d81_b9ff,
                border_width: 1.0,
                border_radius: 4.0,
                ..KitFillStyle::default()
            };
            draw_fill_style(painter, &fallback, list_rect, scale, alpha, textures);
        }

        let row_h = (kit.table_row_height * scale).max(16.0 * scale);
        let max_rows = (list_rect.height() / row_h).floor().max(1.0) as usize;
        let visible_count = kit.items.len().min(max_rows.max(1));
        let item_font = kit.unit_style.unwrap_or(kit.text_style);
        let active_font = kit
            .active_style
            .as_ref()
            .and_then(|s| s.text)
            .unwrap_or(item_font);

        for (idx, item) in kit.items.iter().take(visible_count).enumerate() {
            let row_rect = Rect::from_min_size(
                pos2(list_rect.left(), list_rect.top() + idx as f32 * row_h),
                vec2(
                    list_rect.width(),
                    row_h.min(list_rect.bottom() - (list_rect.top() + idx as f32 * row_h)),
                ),
            );
            let row_hovered = pointer
                .and_then(|p| p.position)
                .is_some_and(|pos| row_rect.contains(pos));
            if item.selected || row_hovered {
                if let Some(af) = kit.active_style.as_ref().and_then(|s| s.fill.as_ref()) {
                    draw_fill_style(painter, af, row_rect, scale, alpha, textures);
                } else {
                    painter.rect_filled(row_rect, 2.0 * scale, unpack_color(0x1a48_8766, alpha));
                }
            }
            let r_text = Rect::from_min_max(
                pos2(row_rect.left() + pad_l, row_rect.top()),
                pos2(
                    (row_rect.right() - 8.0 * scale).max(row_rect.left() + pad_l),
                    row_rect.bottom(),
                ),
            );
            draw_styled_text_ex(
                painter,
                if item.selected || row_hovered {
                    &active_font
                } else {
                    &item_font
                },
                r_text,
                &item.label,
                scale,
                alpha,
                true,
            );
            if pointer.is_some_and(|p| p.clicked) && row_hovered {
                return Some(format!("item:{idx}"));
            }
        }
    }

    if pointer.is_some_and(|p| p.clicked)
        && pointer
            .and_then(|p| p.position)
            .is_some_and(|pos| box_rect.contains(pos))
    {
        return Some("click".to_owned());
    }
    None
}

fn draw_search(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    pointer: Option<KitPointer>,
) {
    let show_btn = (kit.control_flags & 32) != 0;
    let btn_w = if show_btn {
        (kit.tab_width * scale).clamp(24.0 * scale, rect.width() * 0.4)
    } else {
        0.0
    };
    let mut box_fill = fill_or_default(kit.item_default_fill.as_ref(), 0x161b_26cc, 4.0);
    box_fill.border_radius = box_fill
        .border_radius
        .min(rect.height() * 0.5 / scale.max(0.01));
    draw_fill_style(painter, &box_fill, rect, scale, alpha, textures);

    let pad_l = kit.control_pad_left.max(16.0) * scale;
    let text_rect = Rect::from_min_max(
        pos2(rect.left() + pad_l, rect.top()),
        pos2(
            (rect.right() - btn_w - 6.0 * scale).max(rect.left() + pad_l + 4.0),
            rect.bottom(),
        ),
    );
    if kit.text.is_empty() {
        let ph_style = kit.unit_style.unwrap_or(kit.text_style);
        draw_styled_text_ex(
            painter,
            &ph_style,
            text_rect,
            &kit.subtext,
            scale,
            alpha,
            true,
        );
    } else {
        draw_styled_text_ex(
            painter,
            &kit.text_style,
            text_rect,
            &kit.text,
            scale,
            alpha,
            true,
        );
    }

    if show_btn && btn_w > 1.0 {
        let btn_rect = Rect::from_min_max(pos2(rect.right() - btn_w, rect.top()), rect.max);
        let btn_active = pointer
            .and_then(|p| p.position)
            .is_some_and(|pos| btn_rect.contains(pos));
        let btn_style = if btn_active {
            kit.active_style.as_ref().or(kit.hover_style.as_ref())
        } else {
            kit.hover_style.as_ref()
        };
        let has_btn_bg_img = btn_style
            .and_then(|s| s.fill.as_ref())
            .is_some_and(|f| !f.bg_image_key.is_empty());
        if let Some(bf) = btn_style.and_then(|s| s.fill.as_ref()) {
            draw_fill_style(painter, bf, btn_rect, scale, alpha, textures);
        }
        let icon_dim = (btn_rect.height() * 0.48).clamp(10.0 * scale, 22.0 * scale);
        let icon_rect = Rect::from_center_size(btn_rect.center(), vec2(icon_dim, icon_dim));
        if !kit.value.is_empty() {
            let b_font = btn_style.and_then(|s| s.text).unwrap_or(kit.text_style);
            draw_styled_text_ex(painter, &b_font, btn_rect, &kit.value, scale, alpha, true);
        } else if !draw_icon(painter, &kit.menu_icon_key, icon_rect, alpha, textures)
            && !has_btn_bg_img
        {
            let fg = unpack_color(kit.text_style.color, alpha);
            let r = (icon_dim * 0.34).max(3.0 * scale);
            let c = btn_rect.center() - vec2(r * 0.35, r * 0.35);
            painter.circle_stroke(c, r, Stroke::new((1.6 * scale).max(1.0), fg));
            painter.line_segment(
                [c + vec2(r * 0.7, r * 0.7), c + vec2(r * 1.45, r * 1.45)],
                Stroke::new((1.6 * scale).max(1.0), fg),
            );
        }
    }
}

fn draw_progress_bar(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    elapsed_sec: f64,
) {
    let pad_x = (kit.control_size.max(8.0) + 4.0) * scale;
    let track_h = (kit.tab_height * scale).clamp(2.0 * scale, rect.height() * 0.5);
    let track_left = rect.left() + pad_x;
    let track_right = (rect.right() - pad_x).max(track_left + 4.0);
    let cy = rect.center().y;
    let track_rect = Rect::from_min_max(
        pos2(track_left, cy - track_h * 0.5),
        pos2(track_right, cy + track_h * 0.5),
    );
    let track_radius = track_h * 0.5;
    let track_bg = unpack_color(
        if kit.table_odd_bg != 0 {
            kit.table_odd_bg
        } else {
            0x4f53_5477
        },
        alpha,
    );
    painter.rect_filled(track_rect, track_radius, track_bg);

    let ratio = if kit.checked && elapsed_sec > 0.0 {
        let speed = (f64::from(kit.animation_speed) / 100.0).clamp(0.02, 1.0);
        ((f64::from(kit.control_ratio) + elapsed_sec * speed) % 1.0) as f32
    } else {
        kit.control_ratio.clamp(0.0, 1.0)
    };
    let fill_w = (track_rect.width() * ratio).max(0.0);
    if fill_w > 0.5 {
        let fill_rect = Rect::from_min_size(track_rect.min, vec2(fill_w, track_rect.height()));
        let mut active_fill = kit
            .active_style
            .as_ref()
            .and_then(|s| s.fill.clone())
            .unwrap_or_else(|| KitFillStyle {
                bg_color: 0x1087_e4ff,
                ..KitFillStyle::default()
            });
        active_fill.border_radius = track_radius / scale.max(0.01);
        draw_fill_style(painter, &active_fill, fill_rect, scale, alpha, textures);
    }

    let accent = unpack_color(
        if kit.table_even_bg != 0 {
            kit.table_even_bg
        } else {
            0x1087_e4ff
        },
        alpha,
    );
    let white = unpack_color(0xffff_ffff, alpha);

    // Milestone nodes
    if (kit.control_flags & 2) != 0 {
        let node_r = (kit.control_size * 0.55 * scale).clamp(3.0 * scale, 10.0 * scale);
        for item in &kit.items {
            if item.ratio < 0.0 {
                continue;
            }
            let nx = track_left + track_rect.width() * item.ratio.clamp(0.0, 1.0);
            let center = pos2(nx, cy);
            let reached = item.ratio <= ratio;
            painter.circle_filled(
                center,
                node_r,
                if reached {
                    accent
                } else {
                    unpack_color(0x2d37_48ff, alpha)
                },
            );
            painter.circle_stroke(
                center,
                node_r,
                Stroke::new(
                    (1.5 * scale).max(1.0),
                    if reached {
                        white
                    } else {
                        unpack_color(0x6474_8bff, alpha)
                    },
                ),
            );
            if !item.label.is_empty() {
                let lbl_rect = Rect::from_center_size(
                    pos2(nx, cy + node_r + 14.0 * scale),
                    vec2(80.0 * scale, 18.0 * scale),
                );
                draw_styled_text_ex(
                    painter,
                    &kit.text_style,
                    lbl_rect,
                    &item.label,
                    scale,
                    alpha,
                    true,
                );
            }
        }
    }

    // Active glowing point knob
    let head_x = track_left + fill_w;
    let point_r = (kit.control_size * scale).clamp(4.0 * scale, 14.0 * scale);
    painter.circle_filled(pos2(head_x, cy), point_r, white);
    painter.circle_filled(pos2(head_x, cy), point_r * 0.52, accent);
}

fn draw_iframe(painter: &Painter, kit: &KitVisual, rect: Rect, scale: f32, alpha: f32) {
    if kit.fill.bg_color == 0 && kit.fill.bg_image_key.is_empty() {
        painter.rect_filled(rect, 4.0 * scale, unpack_color(0x0f17_2444, alpha));
    }
    if kit.fill.border_width <= 0.0 {
        painter.rect_stroke(
            rect,
            4.0 * scale,
            Stroke::new((1.0 * scale).max(0.75), unpack_color(0x6474_8b66, alpha)),
            StrokeKind::Inside,
        );
    }
    let badge = Rect::from_center_size(
        pos2(rect.center().x, rect.center().y - 10.0 * scale),
        vec2(42.0 * scale, 30.0 * scale),
    );
    painter.rect_filled(badge, 4.0 * scale, unpack_color(0x1e29_3bcc, alpha));
    painter.rect_stroke(
        badge,
        4.0 * scale,
        Stroke::new((1.0 * scale).max(0.75), unpack_color(0x94a3_b888, alpha)),
        StrokeKind::Inside,
    );
    painter.text(
        badge.center(),
        Align2::CENTER_CENTER,
        "</>",
        FontId::proportional((13.0 * scale).max(8.0)),
        unpack_color(0xe2e8_f0ff, alpha),
    );
    let url_label = if kit.value.is_empty() {
        "iframe"
    } else {
        kit.value.as_str()
    };
    painter.text(
        pos2(rect.center().x, badge.bottom() + 14.0 * scale),
        Align2::CENTER_CENTER,
        url_label,
        FontId::proportional((12.0 * scale).max(8.0)),
        unpack_color(0x94a3_b8ff, alpha),
    );
}

fn draw_clock(painter: &Painter, kit: &KitVisual, rect: Rect, scale: f32, alpha: f32) {
    let display = if kit.text.is_empty() {
        "2026-11-30 12:00:00"
    } else {
        kit.text.as_str()
    };
    draw_styled_text_ex(painter, &kit.text_style, rect, display, scale, alpha, true);
}

fn draw_calendar(painter: &Painter, kit: &KitVisual, rect: Rect, scale: f32, alpha: f32) {
    let header_h = (kit.table_header_height * scale).clamp(20.0 * scale, rect.height() * 0.25);
    let header_rect = Rect::from_min_size(rect.min, vec2(rect.width(), header_h));
    let header_font = kit.unit_style.unwrap_or(kit.text_style);
    let mut title = String::new();
    let _ = write!(&mut title, "{}年 {}月", kit.cal_year, kit.cal_month);
    draw_styled_text_ex(
        painter,
        &header_font,
        header_rect,
        &title,
        scale,
        alpha,
        true,
    );

    let arrow_pad = 14.0 * scale;
    let arrow_color = unpack_color(header_font.color, alpha);
    painter.text(
        pos2(header_rect.left() + arrow_pad, header_rect.center().y),
        Align2::CENTER_CENTER,
        "<",
        FontId::proportional((header_font.size * scale).max(8.0)),
        arrow_color,
    );
    painter.text(
        pos2(header_rect.right() - arrow_pad, header_rect.center().y),
        Align2::CENTER_CENTER,
        ">",
        FontId::proportional((header_font.size * scale).max(8.0)),
        arrow_color,
    );

    let div_color = unpack_color(
        if kit.table_grid_color != 0 {
            kit.table_grid_color
        } else {
            0x9297_c939
        },
        alpha,
    );
    painter.line_segment(
        [
            pos2(rect.left() + 6.0 * scale, header_rect.bottom()),
            pos2(rect.right() - 6.0 * scale, header_rect.bottom()),
        ],
        Stroke::new((1.0 * scale).max(0.5), div_color),
    );

    let body = Rect::from_min_max(
        pos2(
            rect.left() + 6.0 * scale,
            header_rect.bottom() + 4.0 * scale,
        ),
        pos2(rect.right() - 6.0 * scale, rect.bottom() - 6.0 * scale),
    );
    if !body.is_positive() {
        return;
    }
    let col_w = body.width() / 7.0;
    let row_h = body.height() / 7.0;
    for (i, wd) in ["日", "一", "二", "三", "四", "五", "六"]
        .iter()
        .enumerate()
    {
        let cell = Rect::from_min_size(
            pos2(body.left() + i as f32 * col_w, body.top()),
            vec2(col_w, row_h),
        );
        draw_styled_text_ex(painter, &header_font, cell, wd, scale, alpha, true);
    }

    let today_font = kit.kpi_title_style.unwrap_or(kit.text_style);
    let other_font = kit.kpi_value_style.unwrap_or(KitTextStyle {
        color: 0x8787_87ff,
        ..kit.text_style
    });
    let today_bg = unpack_color(
        if kit.table_odd_bg != 0 {
            kit.table_odd_bg
        } else {
            0x498d_ff2b
        },
        alpha,
    );

    let first_wd = usize::from(kit.cal_first_weekday);
    let days_cur = usize::from(kit.cal_days_in_month);
    let prev_days = 30usize;
    for slot in 0..42usize {
        let col = slot % 7;
        let row = 1 + slot / 7;
        let cell = Rect::from_min_size(
            pos2(
                body.left() + col as f32 * col_w,
                body.top() + row as f32 * row_h,
            ),
            vec2(col_w, row_h),
        );
        if slot < first_wd {
            let d = prev_days.saturating_sub(first_wd - 1 - slot);
            draw_styled_text_ex(
                painter,
                &other_font,
                cell,
                &d.to_string(),
                scale,
                alpha,
                true,
            );
        } else if slot < first_wd + days_cur {
            let day = (slot - first_wd + 1) as u8;
            let is_today = day == kit.cal_today;
            if is_today {
                let badge = cell.shrink((2.0 * scale).min(cell.width() * 0.15));
                painter.rect_filled(badge, 4.0 * scale, today_bg);
            }
            draw_styled_text_ex(
                painter,
                if is_today {
                    &today_font
                } else {
                    &kit.text_style
                },
                cell,
                &day.to_string(),
                scale,
                alpha,
                true,
            );
        } else {
            let d = slot - first_wd - days_cur + 1;
            draw_styled_text_ex(
                painter,
                &other_font,
                cell,
                &d.to_string(),
                scale,
                alpha,
                true,
            );
        }
    }
}

/// Computes formatted timer text honoring `timing-mode` (`clockwise` vs countdown/`anticlockwise`)
/// and `timing-unit` (`seconds` / `minutes` / `hours` / `hh:mm:ss`).
pub(crate) fn format_timing_display(kit: &KitVisual, elapsed_sec: f64) -> String {
    let mode = kit.subtext.trim().to_ascii_lowercase();
    let is_countdown = matches!(
        mode.as_str(),
        "anticlockwise" | "countdown" | "down" | "reverse" | "倒计时"
    );
    let secs = if is_countdown {
        let initial = if kit.control_max > 0.0 {
            kit.control_max
        } else if kit.control_value > 0.0 {
            kit.control_value
        } else {
            60.0
        };
        (initial - elapsed_sec.max(0.0)).max(0.0).ceil() as u64
    } else {
        let base = kit.control_value.max(0.0);
        (base + elapsed_sec.max(0.0)).floor() as u64
    };
    let h = (secs / 3600) % 100;
    let m = (secs % 3600) / 60;
    let s = secs % 60;
    let mut formatted = String::new();
    match kit.unit.as_str() {
        "seconds" | "秒" => {
            let _ = write!(&mut formatted, "{secs}");
        }
        "minutes" => {
            let _ = write!(&mut formatted, "{m:02}:{s:02}");
        }
        "hours" => {
            let _ = write!(&mut formatted, "{h:02}");
        }
        _ => {
            let _ = write!(&mut formatted, "{h:02}:{m:02}:{s:02}");
        }
    }
    formatted
}

fn draw_timing(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    elapsed_sec: f64,
) {
    let formatted = format_timing_display(kit, elapsed_sec);
    let display = formatted.as_str();

    if kit.flip_digits {
        let chars: Vec<char> = display.chars().collect();
        let count = chars.len().max(1);
        let gap = 4.0 * scale;
        let tile_w =
            ((rect.width() - gap * (count.saturating_sub(1) as f32)) / count as f32).max(8.0);
        let card_fill = fill_or_default(kit.item_default_fill.as_ref(), 0x1c26_36ff, 4.0);
        for (i, ch) in chars.iter().enumerate() {
            let tile = Rect::from_min_size(
                pos2(rect.left() + i as f32 * (tile_w + gap), rect.top()),
                vec2(tile_w, rect.height()),
            );
            if *ch != ':' {
                draw_fill_style(painter, &card_fill, tile, scale, alpha, textures);
            }
            draw_styled_text_ex(
                painter,
                &kit.text_style,
                tile,
                &ch.to_string(),
                scale,
                alpha,
                true,
            );
        }
    } else {
        draw_styled_text_ex(painter, &kit.text_style, rect, display, scale, alpha, true);
    }
}

fn draw_time_scale(painter: &Painter, kit: &KitVisual, rect: Rect, scale: f32, alpha: f32) {
    let pad = (kit.control_pad_left * scale).clamp(8.0 * scale, rect.width() * 0.25);
    let left = rect.left() + pad;
    let right = (rect.right() - pad).max(left + 10.0);
    let span = right - left;
    let tick_h = (kit.tab_height * scale).clamp(8.0 * scale, rect.height() * 0.45);
    let base_y = rect.center().y + tick_h * 0.15;
    let line_w = (kit.control_border_width * scale).max(1.0);
    let line_color = unpack_color(
        if kit.table_grid_color != 0 {
            kit.table_grid_color
        } else {
            0xd0d0_d0ff
        },
        alpha,
    );
    let tick_color = unpack_color(
        if kit.table_odd_bg != 0 {
            kit.table_odd_bg
        } else {
            0xd0d0_d0ff
        },
        alpha,
    );

    let band_rect = Rect::from_min_max(pos2(left, base_y - tick_h), pos2(right, base_y));
    painter.rect_filled(band_rect, 0.0, unpack_color(0x0b12_1ea8, alpha));
    let hatch_step = (8.0 * scale).max(4.0);
    let hatch_stroke = Stroke::new((1.0 * scale).max(0.75), unpack_color(0xffff_ff22, alpha));
    let mut hx = left;
    while hx < right + tick_h {
        let x0 = hx.clamp(left, right);
        let y0 = base_y - (hx - x0).min(tick_h);
        let x1 = (hx - tick_h).clamp(left, right);
        let y1 = base_y - (hx - x1).min(tick_h);
        if (x0 - x1).abs() > 0.5 || (y0 - y1).abs() > 0.5 {
            painter.line_segment([pos2(x0, y0), pos2(x1, y1)], hatch_stroke);
        }
        hx += hatch_step;
    }

    painter.line_segment(
        [pos2(left, base_y), pos2(right, base_y)],
        Stroke::new(line_w, line_color),
    );

    for hour in 0..=24usize {
        let x = left + span * (hour as f32 / 24.0);
        let major = hour % 4 == 0;
        let h = if major { tick_h * 0.55 } else { tick_h * 0.28 };
        painter.line_segment(
            [pos2(x, base_y - h), pos2(x, base_y)],
            Stroke::new(
                (line_w * if major { 1.0 } else { 0.65 }).max(0.75),
                tick_color,
            ),
        );
        if major {
            let lbl = format!("{hour:02}:00");
            let lbl_rect = Rect::from_center_size(
                pos2(
                    x,
                    base_y + 14.0 * scale - kit.control_offset_x * 0.25 * scale,
                ),
                vec2(48.0 * scale, 18.0 * scale),
            );
            draw_styled_text_ex(painter, &kit.text_style, lbl_rect, &lbl, scale, alpha, true);
        }
    }

    // T-shaped cyan playhead needle
    let cur_x = left + span * kit.control_ratio.clamp(0.0, 1.0);
    let cur_size = (kit.control_size * scale).clamp(16.0 * scale, 48.0 * scale);
    let cur_top = base_y - tick_h - 4.0 * scale + kit.control_offset_y * scale;
    let cur_color = unpack_color(
        if kit.table_even_bg != 0 {
            kit.table_even_bg
        } else {
            0x40df_ffff
        },
        alpha,
    );
    let cap_w = (12.0 * scale).max(6.0);
    let cap_h = (4.0 * scale).max(2.0);
    painter.rect_filled(
        Rect::from_center_size(pos2(cur_x, cur_top), vec2(cap_w, cap_h)),
        1.0 * scale,
        cur_color,
    );
    painter.line_segment(
        [
            pos2(cur_x, cur_top),
            pos2(cur_x, (cur_top + cur_size).min(rect.bottom())),
        ],
        Stroke::new((2.0 * scale).max(1.2), cur_color),
    );
}

fn draw_time_select(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    if kit.fill.bg_color == 0 && kit.fill.border_width <= 0.0 {
        painter.rect_filled(rect, 4.0 * scale, unpack_color(0x141c_28cc, alpha));
        painter.rect_stroke(
            rect,
            4.0 * scale,
            Stroke::new((1.0 * scale).max(0.75), unpack_color(0x3b82_f644, alpha)),
            StrokeKind::Inside,
        );
    }
    let icon_dim = (rect.height() * 0.45).clamp(10.0 * scale, 20.0 * scale);
    let icon_rect = Rect::from_center_size(
        pos2(rect.right() - icon_dim - 6.0 * scale, rect.center().y),
        vec2(icon_dim, icon_dim),
    );
    let has_icon = draw_icon(painter, &kit.menu_icon_key, icon_rect, alpha, textures);
    let text_rect = if has_icon {
        Rect::from_min_max(
            rect.min,
            pos2(icon_rect.left() - 4.0 * scale, rect.bottom()),
        )
    } else {
        rect
    };
    let label = if kit.text.is_empty() {
        "选择时间"
    } else {
        kit.text.as_str()
    };
    draw_styled_text_ex(
        painter,
        &kit.text_style,
        text_rect,
        label,
        scale,
        alpha,
        true,
    );
}

fn draw_time_range(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    if kit.fill.bg_color == 0 && kit.fill.border_width <= 0.0 {
        painter.rect_filled(rect, 4.0 * scale, unpack_color(0x141c_28cc, alpha));
        painter.rect_stroke(
            rect,
            4.0 * scale,
            Stroke::new((1.0 * scale).max(0.75), unpack_color(0x3b82_f644, alpha)),
            StrokeKind::Inside,
        );
    }
    let icon_dim = (rect.height() * 0.42).clamp(10.0 * scale, 18.0 * scale);
    let icon_rect = Rect::from_center_size(
        pos2(rect.right() - icon_dim - 6.0 * scale, rect.center().y),
        vec2(icon_dim, icon_dim),
    );
    let has_icon = draw_icon(painter, &kit.menu_icon_key, icon_rect, alpha, textures);
    let content_max_x = if has_icon {
        icon_rect.left() - 4.0 * scale
    } else {
        rect.right() - 8.0 * scale
    };
    let content = Rect::from_min_max(
        pos2(rect.left() + 8.0 * scale, rect.top()),
        pos2(content_max_x, rect.bottom()),
    );
    if !content.is_positive() {
        return;
    }
    let sep_w = 22.0 * scale;
    let half_w = ((content.width() - sep_w) * 0.5).max(8.0);
    let left_rect = Rect::from_min_size(content.min, vec2(half_w, content.height()));
    let sep_rect = Rect::from_min_size(
        pos2(left_rect.right(), content.top()),
        vec2(sep_w, content.height()),
    );
    let right_rect = Rect::from_min_size(
        pos2(sep_rect.right(), content.top()),
        vec2(half_w, content.height()),
    );

    let start = if kit.subtext.is_empty() {
        "选择起始时间"
    } else {
        kit.subtext.as_str()
    };
    let end = if kit.value.is_empty() {
        "选择结束时间"
    } else {
        kit.value.as_str()
    };
    let sep = if kit.unit.is_empty() {
        "-"
    } else {
        kit.unit.as_str()
    };
    let sep_style = kit.unit_style.unwrap_or(kit.text_style);

    draw_styled_text_ex(
        painter,
        &kit.text_style,
        left_rect,
        start,
        scale,
        alpha,
        true,
    );
    draw_styled_text_ex(painter, &sep_style, sep_rect, sep, scale, alpha, true);
    draw_styled_text_ex(
        painter,
        &kit.text_style,
        right_rect,
        end,
        scale,
        alpha,
        true,
    );
}

fn draw_ai_chat(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    if !kit.checked {
        // Floating AI whale orb icon anchored at bottom-right inside full 400x600 frame
        let orb_dim = (kit.control_size.max(48.0) * scale)
            .min(rect.width())
            .min(rect.height());
        let orb_r = orb_dim * 0.5;
        let orb_center = pos2(
            (rect.right() - orb_r - 12.0 * scale).max(rect.left() + orb_r),
            (rect.bottom() - orb_r - 12.0 * scale).max(rect.top() + orb_r),
        );
        let orb_rect = Rect::from_center_size(orb_center, vec2(orb_dim, orb_dim));
        if !draw_icon(
            painter,
            &kit.main_element_image_key,
            orb_rect,
            alpha,
            textures,
        ) {
            let r = orb_r * 0.88;
            painter.circle_filled(orb_center, r, unpack_color(0x1e6b_f2ff, alpha));
            painter.circle_stroke(
                orb_center,
                r,
                Stroke::new((2.0 * scale).max(1.0), unpack_color(0x7cc4_ffff, alpha)),
            );
            painter.text(
                orb_center,
                Align2::CENTER_CENTER,
                "AI",
                FontId::proportional((r * 0.85).max(10.0)),
                unpack_color(0xffff_ffff, alpha),
            );
        }
        return;
    }

    // Expanded chat window
    painter.rect_filled(rect, 10.0 * scale, unpack_color(0x1218_26f0, alpha));
    painter.rect_stroke(
        rect,
        10.0 * scale,
        Stroke::new((1.0 * scale).max(0.75), unpack_color(0x3b82_f688, alpha)),
        StrokeKind::Inside,
    );
    let header_h = (36.0 * scale).min(rect.height() * 0.28);
    let header = Rect::from_min_size(rect.min, vec2(rect.width(), header_h));
    painter.rect_filled(header, 10.0 * scale, unpack_color(0x1b27_40ff, alpha));
    let title = if kit.text.is_empty() {
        "鲸AI助手"
    } else {
        kit.text.as_str()
    };
    draw_styled_text_ex(painter, &kit.text_style, header, title, scale, alpha, true);
}

fn draw_gis2d(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    if !kit.main_element_image_key.is_empty() {
        let img_fill = KitFillStyle {
            bg_color: 0x0b12_1eff,
            bg_image_key: kit.main_element_image_key.clone(),
            bg_fit: KitImageFit::Contain,
            ..KitFillStyle::default()
        };
        draw_fill_style(painter, &img_fill, rect, scale, alpha, textures);
    } else {
        painter.rect_filled(rect, 0.0, unpack_color(0x0b12_1eff, alpha));
        let grid_col = unpack_color(0x1e3a_5f66, alpha);
        let step = (48.0 * scale).max(12.0);
        let mut x = rect.left();
        while x < rect.right() {
            painter.line_segment(
                [pos2(x, rect.top()), pos2(x, rect.bottom())],
                Stroke::new(0.75, grid_col),
            );
            x += step;
        }
        let mut y = rect.top();
        while y < rect.bottom() {
            painter.line_segment(
                [pos2(rect.left(), y), pos2(rect.right(), y)],
                Stroke::new(0.75, grid_col),
            );
            y += step;
        }
        draw_styled_text(painter, &kit.text_style, rect, "二维孪生", scale, alpha);
    }

    if (kit.control_flags & 512) != 0 {
        let bar_w = (72.0 * scale).min(rect.width() * 0.25);
        let base_y = rect.bottom() - 16.0 * scale;
        let x0 = rect.left() + 16.0 * scale;
        let stroke = Stroke::new((1.5 * scale).max(1.0), unpack_color(0xe2e8_f0cc, alpha));
        painter.line_segment([pos2(x0, base_y), pos2(x0 + bar_w, base_y)], stroke);
        painter.line_segment([pos2(x0, base_y - 5.0 * scale), pos2(x0, base_y)], stroke);
        painter.line_segment(
            [
                pos2(x0 + bar_w, base_y - 5.0 * scale),
                pos2(x0 + bar_w, base_y),
            ],
            stroke,
        );
        painter.text(
            pos2(x0 + bar_w * 0.5, base_y - 8.0 * scale),
            Align2::CENTER_BOTTOM,
            "100 m",
            FontId::proportional((11.0 * scale).max(8.0)),
            unpack_color(0xe2e8_f0dd, alpha),
        );
    }
}

fn draw_checkbox(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    let text_right = (kit.control_flags & 1) != 0;
    let has_label = (kit.control_flags & 2) != 0 && !kit.text.is_empty();
    let disabled_alpha = if (kit.control_flags & 16) != 0 {
        alpha * 0.65
    } else {
        alpha
    };
    let pad_l = kit.control_offset_x * scale;
    let pad_r = kit.control_offset_y * scale;
    let gap = kit.item_gap_x * scale;
    let box_sz = (kit.control_size * scale).clamp(10.0 * scale, rect.height().min(rect.width()));

    let inner = Rect::from_min_max(
        pos2(rect.left() + pad_l, rect.top()),
        pos2(
            (rect.right() - pad_r).max(rect.left() + pad_l + box_sz),
            rect.bottom(),
        ),
    );

    let (box_rect, label_rect) = if !has_label {
        (
            Rect::from_center_size(inner.center(), vec2(box_sz, box_sz)),
            None,
        )
    } else if text_right {
        let bx = Rect::from_min_size(
            pos2(inner.left(), inner.center().y - box_sz * 0.5),
            vec2(box_sz, box_sz),
        );
        let lbl = Rect::from_min_max(
            pos2((bx.right() + gap).min(inner.right()), inner.top()),
            inner.max,
        );
        (bx, Some(lbl))
    } else {
        let bx = Rect::from_min_size(
            pos2(
                (inner.right() - box_sz).max(inner.left()),
                inner.center().y - box_sz * 0.5,
            ),
            vec2(box_sz, box_sz),
        );
        let lbl = Rect::from_min_max(
            inner.min,
            pos2((bx.left() - gap).max(inner.left()), inner.bottom()),
        );
        (bx, Some(lbl))
    };

    if kit.checked {
        let checked_fill = kit
            .active_style
            .as_ref()
            .and_then(|s| s.fill.as_ref())
            .cloned()
            .unwrap_or_else(|| KitFillStyle {
                bg_color: 0x2492_f7ff,
                border_color: 0x2492_f7ff,
                border_width: kit.control_border_width,
                border_radius: kit.control_radius,
                ..KitFillStyle::default()
            });
        draw_fill_style(
            painter,
            &checked_fill,
            box_rect,
            scale,
            disabled_alpha,
            textures,
        );
        let check_col = unpack_color(
            if kit.table_even_bg != 0 {
                kit.table_even_bg
            } else {
                0xffff_ffff
            },
            disabled_alpha,
        );
        painter.line(
            vec![
                pos2(
                    box_rect.left() + box_sz * 0.22,
                    box_rect.center().y + box_sz * 0.02,
                ),
                pos2(
                    box_rect.left() + box_sz * 0.44,
                    box_rect.bottom() - box_sz * 0.24,
                ),
                pos2(
                    box_rect.right() - box_sz * 0.20,
                    box_rect.top() + box_sz * 0.26,
                ),
            ],
            Stroke::new((2.0 * scale).max(1.2), check_col),
        );
    } else {
        let unchecked_fill = fill_or_default(
            kit.item_default_fill.as_ref(),
            0xffff_ffff,
            kit.control_radius,
        );
        draw_fill_style(
            painter,
            &unchecked_fill,
            box_rect,
            scale,
            disabled_alpha,
            textures,
        );
    }

    if let Some(lbl_rect) = label_rect {
        draw_styled_text_ex(
            painter,
            &kit.text_style,
            lbl_rect,
            &kit.text,
            scale,
            disabled_alpha,
            true,
        );
    }
}

fn draw_input(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    let text_right = (kit.control_flags & 1) != 0;
    let has_label = (kit.control_flags & 2) != 0 && !kit.text.is_empty();
    let disabled_alpha = if (kit.control_flags & 16) != 0 {
        alpha * 0.65
    } else {
        alpha
    };
    let pad_l = kit.control_offset_x * scale;
    let pad_r = kit.control_offset_y * scale;
    let gap = kit.item_gap_x * scale;
    let box_h = (kit.tab_height * scale).clamp(18.0 * scale, rect.height());

    let inner = Rect::from_min_max(
        pos2(rect.left() + pad_l, rect.center().y - box_h * 0.5),
        pos2(
            (rect.right() - pad_r).max(rect.left() + pad_l + 20.0),
            rect.center().y + box_h * 0.5,
        ),
    );

    let (input_rect, label_rect) = if !has_label {
        (inner, None)
    } else {
        let lw = if kit.tab_width > 0.0 {
            (kit.tab_width * scale).min(inner.width() * 0.5)
        } else {
            (inner.width() * 0.32).min(80.0 * scale)
        };
        if text_right {
            let inp = Rect::from_min_max(
                inner.min,
                pos2(
                    (inner.right() - lw - gap).max(inner.left() + 20.0),
                    inner.bottom(),
                ),
            );
            let lbl = Rect::from_min_max(pos2(inp.right() + gap, inner.top()), inner.max);
            (inp, Some(lbl))
        } else {
            let lbl = Rect::from_min_size(inner.min, vec2(lw, inner.height()));
            let inp = Rect::from_min_max(
                pos2((lbl.right() + gap).min(inner.right()), inner.top()),
                inner.max,
            );
            (inp, Some(lbl))
        }
    };

    let box_fill = fill_or_default(kit.item_default_fill.as_ref(), 0x1e1e_1eff, 4.0);
    draw_fill_style(
        painter,
        &box_fill,
        input_rect,
        scale,
        disabled_alpha,
        textures,
    );

    let text_pad = kit.control_pad_left.max(8.0) * scale;
    let text_rect = Rect::from_min_max(
        pos2(input_rect.left() + text_pad, input_rect.top()),
        pos2(
            (input_rect.right() - text_pad).max(input_rect.left() + text_pad + 4.0),
            input_rect.bottom(),
        ),
    );
    if kit.value.is_empty() {
        let ph_style = kit.unit_style.unwrap_or(kit.text_style);
        draw_styled_text_ex(
            painter,
            &ph_style,
            text_rect,
            &kit.subtext,
            scale,
            disabled_alpha,
            true,
        );
    } else {
        draw_styled_text_ex(
            painter,
            &kit.text_style,
            text_rect,
            &kit.value,
            scale,
            disabled_alpha,
            true,
        );
    }

    if let Some(lbl_rect) = label_rect {
        let lbl_style = kit.kpi_title_style.unwrap_or(kit.text_style);
        draw_styled_text_ex(
            painter,
            &lbl_style,
            lbl_rect,
            &kit.text,
            scale,
            disabled_alpha,
            true,
        );
    }
}

fn draw_switch(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    let text_right = (kit.control_flags & 1) != 0;
    let has_label = (kit.control_flags & 2) != 0 && !kit.text.is_empty();
    let disabled_alpha = if (kit.control_flags & 16) != 0 {
        alpha * 0.65
    } else {
        alpha
    };
    let sw_w = (kit.tab_width * scale).clamp(24.0 * scale, rect.width());
    let sw_h = (kit.tab_height * scale).clamp(14.0 * scale, rect.height());
    let gap = kit.item_gap_x * scale;

    let (track_rect, label_rect) = if !has_label {
        (
            Rect::from_center_size(rect.center(), vec2(sw_w, sw_h)),
            None,
        )
    } else if text_right {
        let tr = Rect::from_min_size(
            pos2(
                rect.left() + kit.control_offset_x * scale,
                rect.center().y - sw_h * 0.5,
            ),
            vec2(sw_w, sw_h),
        );
        let lbl = Rect::from_min_max(
            pos2((tr.right() + gap).min(rect.right()), rect.top()),
            rect.max,
        );
        (tr, Some(lbl))
    } else {
        let tr = Rect::from_min_size(
            pos2(
                (rect.right() - kit.control_offset_y * scale - sw_w).max(rect.left()),
                rect.center().y - sw_h * 0.5,
            ),
            vec2(sw_w, sw_h),
        );
        let lbl = Rect::from_min_max(
            rect.min,
            pos2((tr.left() - gap).max(rect.left()), rect.bottom()),
        );
        (tr, Some(lbl))
    };

    if kit.checked {
        let on_fill = kit
            .active_style
            .as_ref()
            .and_then(|s| s.fill.as_ref())
            .cloned()
            .unwrap_or_else(|| KitFillStyle {
                bg_color: 0x2492_f7ff,
                border_color: 0x2492_f7ff,
                border_width: kit.control_border_width,
                border_radius: kit.control_radius,
                ..KitFillStyle::default()
            });
        draw_fill_style(
            painter,
            &on_fill,
            track_rect,
            scale,
            disabled_alpha,
            textures,
        );
    } else {
        let off_fill = fill_or_default(
            kit.item_default_fill.as_ref(),
            0xffff_ff2e,
            kit.control_radius,
        );
        draw_fill_style(
            painter,
            &off_fill,
            track_rect,
            scale,
            disabled_alpha,
            textures,
        );
    }

    let border_inset = (kit.control_border_width * scale).max(1.0 * scale);
    let thumb_sz =
        (kit.control_size * scale).min((sw_h - 2.0 * border_inset - 2.0 * scale).max(8.0 * scale));
    let thumb_x = if kit.checked {
        track_rect.right() - border_inset - 1.5 * scale - thumb_sz * 0.5
    } else {
        track_rect.left() + border_inset + 1.5 * scale + thumb_sz * 0.5
    };
    let thumb_center = pos2(thumb_x, track_rect.center().y);
    let thumb_rect = Rect::from_center_size(thumb_center, vec2(thumb_sz, thumb_sz));
    let thumb_r = (kit.table_row_gap * scale).min(thumb_sz * 0.5);
    if kit.table_odd_bg != 0 {
        painter.rect_filled(
            thumb_rect.translate(vec2(0.0, 1.5 * scale)),
            thumb_r,
            unpack_color(kit.table_odd_bg, disabled_alpha),
        );
    }
    let thumb_col = unpack_color(
        if kit.table_even_bg != 0 {
            kit.table_even_bg
        } else {
            0xffff_ffff
        },
        disabled_alpha,
    );
    painter.rect_filled(thumb_rect, thumb_r, thumb_col);

    if let Some(lbl_rect) = label_rect {
        draw_styled_text_ex(
            painter,
            &kit.text_style,
            lbl_rect,
            &kit.text,
            scale,
            disabled_alpha,
            true,
        );
    }
}

fn draw_number_slider(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    let show_val = (kit.control_flags & 4) != 0;
    let gap = kit.item_gap_x.max(8.0) * scale;
    let val_w = if show_val {
        (kit.tab_width * scale).clamp(32.0 * scale, rect.width() * 0.35)
    } else {
        0.0
    };
    let val_h = (kit.table_row_height * scale).clamp(18.0 * scale, rect.height());

    let track_h = (kit.tab_height * scale).clamp(2.0 * scale, 16.0 * scale);
    let thumb_sz = (kit.control_size * scale).clamp(8.0 * scale, 28.0 * scale);
    let track_left = rect.left() + thumb_sz * 0.5 + 2.0 * scale;
    let track_right = if show_val {
        (rect.right() - val_w - gap - thumb_sz * 0.5).max(track_left + 12.0)
    } else {
        (rect.right() - thumb_sz * 0.5 - 2.0 * scale).max(track_left + 12.0)
    };
    let cy = rect.center().y;
    let track_rect = Rect::from_min_max(
        pos2(track_left, cy - track_h * 0.5),
        pos2(track_right, cy + track_h * 0.5),
    );
    let track_r = (kit.control_radius * scale).max(track_h * 0.5);
    painter.rect_filled(
        track_rect,
        track_r,
        unpack_color(
            if kit.table_odd_bg != 0 {
                kit.table_odd_bg
            } else {
                0xffff_ff2e
            },
            alpha,
        ),
    );

    let fill_w = track_rect.width() * kit.control_ratio.clamp(0.0, 1.0);
    if fill_w > 0.5 {
        let fill_rect = Rect::from_min_size(track_rect.min, vec2(fill_w, track_rect.height()));
        let mut active_fill = kit
            .active_style
            .as_ref()
            .and_then(|s| s.fill.clone())
            .unwrap_or_else(|| KitFillStyle {
                bg_color: 0x2492_f7ff,
                ..KitFillStyle::default()
            });
        active_fill.border_radius = track_r / scale.max(0.01);
        draw_fill_style(painter, &active_fill, fill_rect, scale, alpha, textures);
    }

    let thumb_center = pos2(track_left + fill_w, cy);
    let thumb_col = unpack_color(
        if kit.table_even_bg != 0 {
            kit.table_even_bg
        } else {
            0xffff_ffff
        },
        alpha,
    );
    painter.circle_filled(thumb_center, thumb_sz * 0.5, thumb_col);
    if kit.control_border_width > 0.0 {
        painter.circle_stroke(
            thumb_center,
            thumb_sz * 0.5,
            Stroke::new(
                (kit.control_border_width * scale).max(1.0),
                unpack_color(kit.table_grid_color, alpha),
            ),
        );
    }

    if show_val && val_w > 4.0 {
        let box_rect = Rect::from_min_size(
            pos2(rect.right() - val_w, cy - val_h * 0.5),
            vec2(val_w, val_h),
        );
        let box_fill = kit
            .hover_style
            .as_ref()
            .and_then(|s| s.fill.as_ref())
            .cloned()
            .unwrap_or_else(|| KitFillStyle {
                bg_color: 0x1e1e_1eff,
                border_color: 0xa2b1_bf80,
                border_width: 1.0,
                border_radius: 4.0,
                ..KitFillStyle::default()
            });
        draw_fill_style(painter, &box_fill, box_rect, scale, alpha, textures);
        let v_font = kit.unit_style.unwrap_or(kit.text_style);
        draw_styled_text_ex(painter, &v_font, box_rect, &kit.value, scale, alpha, true);
    }
}

fn draw_time_slider(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    elapsed_sec: f64,
) {
    let pad = 12.0 * scale;
    let picker_h = (kit.table_row_height * scale).clamp(20.0 * scale, rect.height() * 0.28);
    let top_y = rect.top() + pad;
    let picker_fill = fill_or_default(kit.item_default_fill.as_ref(), 0x1e1e_1eff, 4.0);
    let lbl_font = FontId::proportional((12.0 * scale).max(8.0));
    let lbl_col = unpack_color(kit.text_style.color, alpha);
    let picker_font = KitTextStyle {
        size: (kit.text_style.size * 0.9).max(10.0),
        align: KitAlign::Left,
        v_align: KitVAlign::Middle,
        ..kit.text_style
    };

    // Top control bar: 日期 [date]  开始时间 [00:00 ▾]  跨度（小时） [16h ▾]  (▶)   ...   [current]
    let mut cursor_x = rect.left() + pad;
    let start_h = kit.control_min.round().clamp(0.0, 23.0) as u32;
    let span_h = kit.control_max.round().clamp(1.0, 24.0) as u32;
    let date_text = if kit.subtext.is_empty() {
        "2026-06-18"
    } else {
        kit.subtext.as_str()
    };
    let start_text = format!("{start_h:02}:00");
    let span_text = if kit.unit.is_empty() {
        format!("{span_h}h")
    } else {
        kit.unit.clone()
    };

    let segments = [
        ("日期", date_text, 108.0),
        ("开始时间", start_text.as_str(), 72.0),
        ("跨度（小时）", span_text.as_str(), 68.0),
    ];
    for (prefix, val, box_w_design) in segments {
        if cursor_x + (box_w_design + 40.0) * scale > rect.right() - 120.0 * scale {
            break;
        }
        let text_w = (prefix.chars().count() as f32 * 12.0 + 6.0) * scale;
        painter.text(
            pos2(cursor_x, top_y + picker_h * 0.5),
            Align2::LEFT_CENTER,
            prefix,
            lbl_font.clone(),
            lbl_col,
        );
        cursor_x += text_w;
        let p_rect =
            Rect::from_min_size(pos2(cursor_x, top_y), vec2(box_w_design * scale, picker_h));
        draw_fill_style(painter, &picker_fill, p_rect, scale, alpha, textures);
        let p_txt = Rect::from_min_max(
            pos2(p_rect.left() + 8.0 * scale, p_rect.top()),
            pos2(p_rect.right() - 16.0 * scale, p_rect.bottom()),
        );
        draw_styled_text_ex(painter, &picker_font, p_txt, val, scale, alpha, true);
        draw_down_triangle(
            painter,
            pos2(p_rect.right() - 9.0 * scale, p_rect.center().y),
            6.0 * scale,
            unpack_color(0x94a3_b8ff, alpha),
        );
        cursor_x = p_rect.right() + 14.0 * scale;
    }

    // Play/Pause circular button
    let play_r = (picker_h * 0.46).clamp(8.0 * scale, 16.0 * scale);
    let play_center = pos2(
        (cursor_x + play_r).min(rect.right() - pad - play_r),
        top_y + picker_h * 0.5,
    );
    let btn_bg = unpack_color(
        if kit.table_even_bg != 0 {
            kit.table_even_bg
        } else {
            0x2492_f7ff
        },
        alpha,
    );
    painter.circle_filled(play_center, play_r, btn_bg);
    if kit.checked {
        let bw = (2.2 * scale).max(1.5);
        let bh = play_r * 0.85;
        let white = unpack_color(0xffff_ffff, alpha);
        painter.rect_filled(
            Rect::from_center_size(play_center - vec2(play_r * 0.25, 0.0), vec2(bw, bh)),
            1.0,
            white,
        );
        painter.rect_filled(
            Rect::from_center_size(play_center + vec2(play_r * 0.25, 0.0), vec2(bw, bh)),
            1.0,
            white,
        );
    } else {
        draw_right_triangle(
            painter,
            play_center + vec2(1.0 * scale, 0.0),
            play_r * 0.95,
            unpack_color(0xffff_ffff, alpha),
        );
    }

    // Right-aligned live timestamp
    let ratio = if kit.checked && elapsed_sec > 0.0 {
        ((f64::from(kit.control_ratio) + elapsed_sec * 0.04) % 1.0) as f32
    } else {
        kit.control_ratio.clamp(0.0, 1.0)
    };
    let cur_total_mins = (start_h * 60) + (ratio * (span_h as f32 * 60.0)).round() as u32;
    let disp_h = (cur_total_mins / 60) % 24;
    let disp_m = cur_total_mins % 60;
    let live_stamp = format!("{date_text} {disp_h:02}:{disp_m:02}");
    let stamp = if kit.checked && elapsed_sec > 0.0 || kit.value.is_empty() {
        live_stamp.as_str()
    } else {
        kit.value.as_str()
    };
    painter.text(
        pos2(rect.right() - pad, top_y + picker_h * 0.5),
        Align2::RIGHT_CENTER,
        stamp,
        FontId::proportional((kit.text_style.size * scale).max(9.0)),
        lbl_col,
    );

    // Bottom timeline track + tooltip pill + hour ticks
    let track_y = rect.bottom() - 36.0 * scale;
    let track_h = (kit.tab_height * scale).clamp(3.0 * scale, 12.0 * scale);
    let track_left = rect.left() + pad + 8.0 * scale;
    let track_right = (rect.right() - pad - 8.0 * scale).max(track_left + 20.0);
    let track_rect = Rect::from_min_max(
        pos2(track_left, track_y - track_h * 0.5),
        pos2(track_right, track_y + track_h * 0.5),
    );
    painter.rect_filled(
        track_rect,
        track_h * 0.5,
        unpack_color(
            if kit.table_odd_bg != 0 {
                kit.table_odd_bg
            } else {
                0xffff_ff2e
            },
            alpha,
        ),
    );
    let fill_w = track_rect.width() * ratio;
    if fill_w > 0.5 {
        let fill_rect = Rect::from_min_size(track_rect.min, vec2(fill_w, track_rect.height()));
        let mut af = kit
            .active_style
            .as_ref()
            .and_then(|s| s.fill.clone())
            .unwrap_or_else(|| KitFillStyle {
                bg_color: 0x2492_f7ff,
                ..KitFillStyle::default()
            });
        af.border_radius = (track_h * 0.5) / scale.max(0.01);
        draw_fill_style(painter, &af, fill_rect, scale, alpha, textures);
    }

    let handle_x = track_left + fill_w;
    let handle_r = (kit.control_size * 0.5 * scale).clamp(4.0 * scale, 12.0 * scale);
    painter.circle_filled(
        pos2(handle_x, track_y),
        handle_r,
        unpack_color(0xffff_ffff, alpha),
    );

    // Floating tooltip pill above handle
    let tip_w = 128.0 * scale;
    let tip_h = 22.0 * scale;
    let tip_x = handle_x.clamp(track_left + tip_w * 0.5, track_right - tip_w * 0.5);
    let tip_rect = Rect::from_center_size(
        pos2(tip_x, track_y - handle_r - tip_h * 0.75),
        vec2(tip_w, tip_h),
    );
    let tip_bg = unpack_color(
        if kit.table_grid_color != 0 {
            kit.table_grid_color
        } else {
            0x2492_f7ff
        },
        alpha,
    );
    painter.rect_filled(tip_rect, 4.0 * scale, tip_bg);
    draw_down_triangle(
        painter,
        pos2(handle_x, tip_rect.bottom() + 2.5 * scale),
        6.0 * scale,
        tip_bg,
    );
    let tip_font = kit.kpi_title_style.unwrap_or(kit.text_style);
    draw_styled_text_ex(painter, &tip_font, tip_rect, stamp, scale, alpha, true);

    // Date subtitle on left above track
    painter.text(
        pos2(track_left, track_y - 16.0 * scale),
        Align2::LEFT_CENTER,
        date_text,
        FontId::proportional((11.0 * scale).max(8.0)),
        unpack_color(0x94a3_b8ff, alpha),
    );

    // Hour tick labels below track
    let steps = 4u32;
    let hour_font = kit.unit_style.unwrap_or(kit.text_style);
    for i in 0..=steps {
        let t = i as f32 / steps as f32;
        let x = track_left + track_rect.width() * t;
        let h_val = (start_h + (span_h * i / steps)) % 24;
        let tick_lbl = format!("{h_val:02}:00");
        painter.line_segment(
            [
                pos2(x, track_y + track_h * 0.5 + 2.0 * scale),
                pos2(x, track_y + track_h * 0.5 + 7.0 * scale),
            ],
            Stroke::new((1.0 * scale).max(0.75), unpack_color(0x6474_8baa, alpha)),
        );
        let align = if i == 0 {
            Align2::LEFT_TOP
        } else if i == steps {
            Align2::RIGHT_TOP
        } else {
            Align2::CENTER_TOP
        };
        painter.text(
            pos2(x, track_y + track_h * 0.5 + 9.0 * scale),
            align,
            tick_lbl,
            FontId::proportional((hour_font.size * scale).max(8.0)),
            unpack_color(hour_font.color, alpha),
        );
    }
}

fn draw_color_picker(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    let show_label = (kit.control_flags & 2) != 0 && !kit.text.is_empty();
    let show_value = (kit.control_flags & 4) != 0;
    let is_circle = (kit.control_flags & 8) != 0;
    let text_right = (kit.control_flags & 1) != 0;
    let gap = kit.item_gap_x * scale;

    let (box_rect, label_rect) = if !show_label {
        (rect, None)
    } else {
        let lw = (rect.width() * 0.34).min(64.0 * scale);
        if text_right {
            let b = Rect::from_min_max(
                rect.min,
                pos2(
                    (rect.right() - lw - gap).max(rect.left() + 30.0),
                    rect.bottom(),
                ),
            );
            let l = Rect::from_min_max(pos2(b.right() + gap, rect.top()), rect.max);
            (b, Some(l))
        } else {
            let l = Rect::from_min_size(rect.min, vec2(lw, rect.height()));
            let b = Rect::from_min_max(
                pos2((l.right() + gap).min(rect.right()), rect.top()),
                rect.max,
            );
            (b, Some(l))
        }
    };

    let box_fill = fill_or_default(kit.item_default_fill.as_ref(), 0x1e24_30ff, 4.0);
    draw_fill_style(painter, &box_fill, box_rect, scale, alpha, textures);

    let sw_sz = (kit.control_size * scale).clamp(10.0 * scale, box_rect.height() - 6.0 * scale);
    let sw_x = box_rect.left() + kit.control_offset_x.max(6.0) * scale;
    let sw_y = box_rect.center().y - sw_sz * 0.5 + kit.control_offset_y * scale;
    let sw_rect = Rect::from_min_size(pos2(sw_x, sw_y), vec2(sw_sz, sw_sz));
    let sw_col = unpack_color(
        if kit.table_even_bg != 0 {
            kit.table_even_bg
        } else {
            0x498d_ffff
        },
        alpha,
    );
    let sw_r = if is_circle {
        sw_sz * 0.5
    } else {
        (kit.control_radius * scale).min(sw_sz * 0.5)
    };
    painter.rect_filled(sw_rect, sw_r, sw_col);
    if kit.control_border_width > 0.0 {
        painter.rect_stroke(
            sw_rect,
            sw_r,
            Stroke::new(
                (kit.control_border_width * scale).max(0.75),
                unpack_color(kit.table_odd_bg, alpha),
            ),
            StrokeKind::Inside,
        );
    }

    if show_value {
        let val_rect = Rect::from_min_max(
            pos2(
                (sw_rect.right() + kit.control_pad_left.max(8.0) * scale).min(box_rect.right()),
                box_rect.top(),
            ),
            pos2(
                (box_rect.right() - 6.0 * scale).max(sw_rect.right()),
                box_rect.bottom(),
            ),
        );
        draw_styled_text_ex(
            painter,
            &kit.text_style,
            val_rect,
            &kit.value,
            scale,
            alpha,
            true,
        );
    }

    if let Some(lbl_rect) = label_rect {
        let lbl_style = kit.kpi_title_style.unwrap_or(kit.text_style);
        draw_styled_text_ex(painter, &lbl_style, lbl_rect, &kit.text, scale, alpha, true);
    }
}

fn draw_upload(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    if let Some(ctrl_fill) = kit.item_default_fill.as_ref() {
        draw_fill_style(painter, ctrl_fill, rect, scale, alpha, textures);
    }
    let display = if !kit.value.is_empty() {
        kit.value.as_str()
    } else if !kit.text.is_empty() {
        kit.text.as_str()
    } else {
        "点击选择文件"
    };
    let text_rect = Rect::from_min_max(
        pos2(rect.left() + kit.control_pad_left * scale, rect.top()),
        pos2(
            (rect.right() - 8.0 * scale).max(rect.left() + kit.control_pad_left * scale),
            rect.bottom(),
        ),
    );
    draw_styled_text_ex(
        painter,
        &kit.text_style,
        text_rect,
        display,
        scale,
        alpha,
        true,
    );
}

fn draw_tree(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    pointer: Option<KitPointer>,
) -> Option<String> {
    let inner = Rect::from_min_max(
        pos2(
            rect.left() + kit.control_pad_left * scale,
            rect.top() + kit.control_pad_top * scale,
        ),
        pos2(
            (rect.right() - kit.control_pad_right * scale).max(rect.left() + 8.0),
            (rect.bottom() - kit.control_pad_bottom * scale).max(rect.top() + 8.0),
        ),
    );
    let row_h = (kit.table_row_height * scale).clamp(16.0 * scale, 80.0 * scale);
    let indent_step = (kit.item_gap_x * scale).clamp(8.0 * scale, 64.0 * scale);
    let icon_sz = (kit.control_size * 0.55 * scale).clamp(6.0 * scale, 14.0 * scale);
    let icon_col = unpack_color(
        if kit.table_even_bg != 0 {
            kit.table_even_bg
        } else {
            0xffff_ffff
        },
        alpha,
    );
    let show_check = (kit.control_flags & 64) != 0;
    let sel_font = kit.kpi_title_style.unwrap_or(kit.text_style);

    let mut visible_row = 0usize;
    let mut collapsed_depth: Option<u8> = None;

    for (idx, item) in kit.items.iter().enumerate() {
        // Parse "depth|hasChildren|expanded" before laying out so collapsed subtrees are hidden.
        let mut parts = item.value.split('|');
        let depth = parts.next().and_then(|s| s.parse::<u8>().ok()).unwrap_or(0);
        let has_children = parts.next().is_some_and(|s| s == "1");
        let expanded = parts.next().is_none_or(|s| s == "1");

        if collapsed_depth.is_some_and(|d| depth > d) {
            continue;
        }
        collapsed_depth = if has_children && !expanded {
            Some(depth)
        } else {
            None
        };

        let y = inner.top() + visible_row as f32 * row_h;
        if y >= inner.bottom() {
            break;
        }
        visible_row += 1;
        let row_rect = Rect::from_min_size(
            pos2(inner.left(), y),
            vec2(inner.width(), row_h.min(inner.bottom() - y)),
        );
        let row_hovered = pointer
            .and_then(|p| p.position)
            .is_some_and(|pos| row_rect.contains(pos));

        if item.selected {
            if let Some(af) = kit.active_style.as_ref().and_then(|s| s.fill.as_ref()) {
                draw_fill_style(painter, af, row_rect, scale, alpha, textures);
            } else {
                painter.rect_filled(row_rect, 2.0 * scale, unpack_color(0x1e7e_fc38, alpha));
                painter.rect_filled(
                    Rect::from_min_size(row_rect.min, vec2(2.5 * scale, row_rect.height())),
                    0.0,
                    unpack_color(0x389d_f8ff, alpha),
                );
            }
        } else if row_hovered {
            if let Some(hf) = kit.hover_style.as_ref().and_then(|s| s.fill.as_ref()) {
                draw_fill_style(painter, hf, row_rect, scale, alpha, textures);
            }
        } else if let Some(df) = kit.item_default_fill.as_ref() {
            draw_fill_style(painter, df, row_rect, scale, alpha, textures);
        }

        let mut x = row_rect.left() + 8.0 * scale + f32::from(depth) * indent_step;
        let mut arrow_hit: Option<Rect> = None;
        if has_children {
            let arrow_c = pos2(x + icon_sz * 0.5, row_rect.center().y);
            arrow_hit = Some(Rect::from_center_size(
                arrow_c,
                vec2((icon_sz + 10.0 * scale).max(16.0 * scale), row_h),
            ));
            if expanded {
                draw_down_triangle(painter, arrow_c, icon_sz, icon_col);
            } else {
                draw_right_triangle(painter, arrow_c, icon_sz, icon_col);
            }
        }
        x += icon_sz + 8.0 * scale;

        if show_check {
            let cb_sz = (14.0 * scale).min(row_h * 0.65);
            let cb_rect = Rect::from_min_size(
                pos2(x, row_rect.center().y - cb_sz * 0.5),
                vec2(cb_sz, cb_sz),
            );
            if item.selected {
                painter.rect_filled(cb_rect, 2.5 * scale, unpack_color(kit.table_odd_bg, alpha));
            } else {
                painter.rect_stroke(
                    cb_rect,
                    2.5 * scale,
                    Stroke::new((1.0 * scale).max(0.75), unpack_color(0x94a3_b8aa, alpha)),
                    StrokeKind::Inside,
                );
            }
            x += cb_sz + 6.0 * scale;
        }

        let lbl_rect = Rect::from_min_max(
            pos2(x.min(row_rect.right()), row_rect.top()),
            pos2((row_rect.right() - 6.0 * scale).max(x), row_rect.bottom()),
        );
        draw_styled_text_ex(
            painter,
            if item.selected {
                &sel_font
            } else {
                &kit.text_style
            },
            lbl_rect,
            &item.label,
            scale,
            alpha,
            true,
        );

        if pointer.is_some_and(|p| p.clicked) && row_hovered {
            if let Some(hit) = arrow_hit
                && pointer
                    .and_then(|p| p.position)
                    .is_some_and(|pos| hit.contains(pos))
            {
                return Some(format!("expand:{idx}"));
            }
            return Some(format!("item:{idx}"));
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use rustc_hash::FxHashMap;

    use bevy_egui::egui::{Context, LayerId, RawInput, Rect, pos2, vec2};

    use crate::model::{KitItem, KitKind, KitVisual};
    use crate::paint::{KitPointer, draw_with_time};

    fn paint_shapes(
        kit: &KitVisual,
        pointer: Option<KitPointer>,
        time_secs: f64,
    ) -> (usize, Option<String>) {
        let ctx = Context::default();
        let rect = Rect::from_min_size(
            pos2(0.0, 0.0),
            vec2(kit.design_width.max(120.0), kit.design_height.max(48.0)),
        );
        let textures = FxHashMap::default();
        ctx.begin_pass(RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        let command = draw_with_time(&painter, kit, rect, 1.0, 1.0, &textures, pointer, time_secs);
        let mut frame = ctx.end_pass();
        let shapes = frame.shapes.len();
        frame.textures_delta.clear();
        (shapes, command)
    }

    #[test]
    fn renders_all_twenty_control_kit_kinds_cleanly() {
        let kinds = [
            KitKind::Dropdown,
            KitKind::Search,
            KitKind::ProgressBar,
            KitKind::Iframe,
            KitKind::Clock,
            KitKind::Calendar,
            KitKind::Timing,
            KitKind::TimeScale,
            KitKind::TimeSelect,
            KitKind::TimeRange,
            KitKind::AiChat,
            KitKind::Gis2d,
            KitKind::Checkbox,
            KitKind::Input,
            KitKind::Switch,
            KitKind::NumberSlider,
            KitKind::TimeSlider,
            KitKind::ColorPicker,
            KitKind::Upload,
            KitKind::Tree,
        ];

        for kind in kinds {
            let kit = KitVisual {
                kind,
                design_width: 360.0,
                design_height: 220.0,
                text: "示例控件".to_owned(),
                subtext: "请选择".to_owned(),
                value: "50".to_owned(),
                unit: "%".to_owned(),
                control_min: 0.0,
                control_max: 100.0,
                control_value: 50.0,
                control_ratio: 0.5,
                control_flags: 0b1111,
                control_size: 24.0,
                control_radius: 6.0,
                control_border_width: 1.0,
                table_row_height: 28.0,
                table_header_height: 36.0,
                tab_height: 36.0,
                cal_year: 2026,
                cal_month: 11,
                cal_first_weekday: 0,
                cal_days_in_month: 30,
                cal_today: 30,
                items: vec![
                    KitItem {
                        label: "一级节点".to_owned(),
                        value: "0|1|1".to_owned(),
                        selected: true,
                        ..KitItem::default()
                    },
                    KitItem {
                        label: "二级节点".to_owned(),
                        value: "1|0|1".to_owned(),
                        selected: false,
                        ..KitItem::default()
                    },
                ],
                ..KitVisual::default()
            };

            let (shapes, _) = paint_shapes(&kit, None, 12.5);
            assert!(shapes > 0, "expected non-empty egui shapes for {kind:?}");
        }
    }

    #[test]
    fn interactive_clicks_emit_commands_for_controls() {
        let sw = KitVisual {
            kind: KitKind::Switch,
            design_width: 120.0,
            design_height: 48.0,
            control_size: 24.0,
            ..KitVisual::default()
        };
        let (_, cmd) = paint_shapes(
            &sw,
            Some(KitPointer {
                position: Some(pos2(60.0, 24.0)),
                clicked: true,
            }),
            0.0,
        );
        assert_eq!(cmd.as_deref(), Some("toggle"));

        let cb = KitVisual {
            kind: KitKind::Checkbox,
            design_width: 120.0,
            design_height: 48.0,
            control_size: 18.0,
            ..KitVisual::default()
        };
        let (_, cb_cmd) = paint_shapes(
            &cb,
            Some(KitPointer {
                position: Some(pos2(24.0, 24.0)),
                clicked: true,
            }),
            0.0,
        );
        assert_eq!(cb_cmd.as_deref(), Some("toggle"));

        let dd = KitVisual {
            kind: KitKind::Dropdown,
            design_width: 220.0,
            design_height: 160.0,
            tab_height: 36.0,
            table_row_height: 28.0,
            items: vec![
                KitItem {
                    label: "选项1".to_owned(),
                    selected: true,
                    ..KitItem::default()
                },
                KitItem {
                    label: "选项2".to_owned(),
                    selected: false,
                    ..KitItem::default()
                },
            ],
            ..KitVisual::default()
        };
        // Hover & click second dropdown row (box=36, gap=4, row0=40..68, row1=68..96)
        let (_, dd_cmd) = paint_shapes(
            &dd,
            Some(KitPointer {
                position: Some(pos2(60.0, 78.0)),
                clicked: true,
            }),
            0.0,
        );
        assert_eq!(dd_cmd.as_deref(), Some("item:1"));

        let tree = KitVisual {
            kind: KitKind::Tree,
            design_width: 220.0,
            design_height: 160.0,
            table_row_height: 30.0,
            items: vec![
                KitItem {
                    label: "根节点".to_owned(),
                    value: "0|1|1".to_owned(),
                    selected: true,
                    ..KitItem::default()
                },
                KitItem {
                    label: "子节点".to_owned(),
                    value: "1|0|1".to_owned(),
                    selected: false,
                    ..KitItem::default()
                },
            ],
            ..KitVisual::default()
        };
        let (_, tree_cmd) = paint_shapes(
            &tree,
            Some(KitPointer {
                position: Some(pos2(60.0, 42.0)),
                clicked: true,
            }),
            0.0,
        );
        assert_eq!(tree_cmd.as_deref(), Some("item:1"));
    }

    #[test]
    fn search_button_hover_uses_active_style_with_nine_patch() {
        use crate::model::{KitButtonStateStyle, KitFillStyle, KitImageFit, KitNinePatch};
        use bevy_egui::egui::{Shape, TextureId};

        let tex_default = TextureId::Managed(1);
        let tex_active = TextureId::Managed(2);
        let mut textures = FxHashMap::default();
        textures.insert("btn-default".to_owned(), (tex_default, [64.0, 64.0]));
        textures.insert("btn-active".to_owned(), (tex_active, [64.0, 64.0]));

        let kit = KitVisual {
            kind: KitKind::Search,
            design_width: 300.0,
            design_height: 56.0,
            tab_width: 56.0,
            control_flags: 32 | 8,
            hover_style: Some(KitButtonStateStyle {
                fill: Some(KitFillStyle {
                    bg_color: 0x2233_44ff,
                    bg_image_key: "btn-default".to_owned(),
                    bg_fit: KitImageFit::NinePatch,
                    nine_patch: KitNinePatch {
                        top: 10.0,
                        right: 10.0,
                        bottom: 10.0,
                        left: 10.0,
                    },
                    ..KitFillStyle::default()
                }),
                text: None,
            }),
            active_style: Some(KitButtonStateStyle {
                fill: Some(KitFillStyle {
                    bg_color: 0xff55_00ff,
                    bg_image_key: "btn-active".to_owned(),
                    bg_fit: KitImageFit::NinePatch,
                    nine_patch: KitNinePatch {
                        top: 10.0,
                        right: 20.0,
                        bottom: 10.0,
                        left: 20.0,
                    },
                    ..KitFillStyle::default()
                }),
                text: None,
            }),
            ..KitVisual::default()
        };

        let paint_textures = |pointer: Option<KitPointer>| -> (Vec<TextureId>, Vec<u32>) {
            let ctx = Context::default();
            let rect = Rect::from_min_size(pos2(0.0, 0.0), vec2(300.0, 56.0));
            ctx.begin_pass(RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            let painter = ctx.layer_painter(LayerId::background());
            let _ = draw_with_time(&painter, &kit, rect, 1.0, 1.0, &textures, pointer, 0.0);
            let mut frame = ctx.end_pass();
            let mut tex_ids = Vec::new();
            let mut fill_colors = Vec::new();
            for clipped in &frame.shapes {
                match &clipped.shape {
                    Shape::Mesh(m) => tex_ids.push(m.texture_id),
                    Shape::Rect(r) => {
                        let [red, g, b, a] = r.fill.to_srgba_unmultiplied();
                        fill_colors.push(u32::from_be_bytes([red, g, b, a]));
                    }
                    _ => {}
                }
            }
            frame.textures_delta.clear();
            (tex_ids, fill_colors)
        };

        // Outside btn_rect (244..300): uses hover_style (default button style).
        let (idle_tex, idle_colors) = paint_textures(Some(KitPointer {
            position: Some(pos2(40.0, 28.0)),
            clicked: false,
        }));
        assert!(
            idle_tex.contains(&tex_default),
            "idle search button should draw default nine-patch texture"
        );
        assert!(
            !idle_tex.contains(&tex_active),
            "idle search button must not draw active texture"
        );
        assert!(idle_colors.contains(&0x2233_44ff));

        // Inside btn_rect (244..300): swaps to active_style (hover/click nine-patch style).
        let (hover_tex, hover_colors) = paint_textures(Some(KitPointer {
            position: Some(pos2(272.0, 28.0)),
            clicked: false,
        }));
        assert!(
            hover_tex.contains(&tex_active),
            "hovered search button should draw active nine-patch texture"
        );
        assert!(
            !hover_tex.contains(&tex_default),
            "hovered search button must not draw default texture"
        );
        assert!(hover_colors.contains(&0xff55_00ff));
    }

    #[test]
    fn timing_countdown_honors_anticlockwise_and_clamps_to_zero() {
        let mut kit = KitVisual {
            kind: KitKind::Timing,
            unit: "seconds".to_owned(),
            subtext: "anticlockwise".to_owned(),
            control_max: 90.0,
            ..KitVisual::default()
        };
        assert_eq!(super::format_timing_display(&kit, 0.0), "90");
        assert_eq!(super::format_timing_display(&kit, 15.0), "75");
        assert_eq!(super::format_timing_display(&kit, 120.0), "0");

        kit.unit = "minutes".to_owned();
        assert_eq!(super::format_timing_display(&kit, 25.0), "01:05");

        kit.subtext = "clockwise".to_owned();
        kit.control_value = 10.0;
        kit.unit = "seconds".to_owned();
        assert_eq!(super::format_timing_display(&kit, 5.0), "15");
    }

    #[test]
    fn tree_collapsed_node_hides_descendants_and_chevron_emits_expand() {
        let kit = KitVisual {
            kind: KitKind::Tree,
            design_width: 240.0,
            design_height: 200.0,
            table_row_height: 32.0,
            item_gap_x: 24.0,
            control_size: 16.0,
            control_pad_top: 8.0,
            control_pad_left: 8.0,
            control_pad_right: 8.0,
            control_pad_bottom: 8.0,
            items: vec![
                KitItem {
                    label: "RootA".to_owned(),
                    value: "0|1|0".to_owned(),
                    icon_key: String::new(),
                    selected: false,
                    ratio: -1.0,
                    color: 0,
                },
                KitItem {
                    label: "HiddenChild".to_owned(),
                    value: "1|0|1".to_owned(),
                    icon_key: String::new(),
                    selected: false,
                    ratio: -1.0,
                    color: 0,
                },
                KitItem {
                    label: "RootB".to_owned(),
                    value: "0|0|1".to_owned(),
                    icon_key: String::new(),
                    selected: false,
                    ratio: -1.0,
                    color: 0,
                },
            ],
            ..KitVisual::default()
        };
        let ctx = Context::default();
        let rect = Rect::from_min_size(pos2(0.0, 0.0), vec2(240.0, 200.0));
        let textures = FxHashMap::default();
        ctx.begin_pass(RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        // Click chevron of RootA at row 0 (x ≈ 8 + 8 + 4 = 20, y ≈ 8 + 16 = 24)
        let cmd = draw_with_time(
            &painter,
            &kit,
            rect,
            1.0,
            1.0,
            &textures,
            Some(KitPointer {
                position: Some(pos2(20.0, 24.0)),
                clicked: true,
            }),
            0.0,
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        assert_eq!(cmd.as_deref(), Some("expand:0"));

        // Click second visible row (which must be RootB at idx 2 since HiddenChild at idx 1 is collapsed)
        ctx.begin_pass(RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter2 = ctx.layer_painter(LayerId::background());
        let cmd2 = draw_with_time(
            &painter2,
            &kit,
            rect,
            1.0,
            1.0,
            &textures,
            Some(KitPointer {
                position: Some(pos2(120.0, 8.0 + 32.0 + 16.0)),
                clicked: true,
            }),
            0.0,
        );
        let mut frame2 = ctx.end_pass();
        frame2.textures_delta.clear();
        assert_eq!(cmd2.as_deref(), Some("item:2"));
    }

    #[test]
    fn popup_with_child_header_skips_duplicate_title_and_honors_close_btn_color() {
        let kit = KitVisual {
            kind: KitKind::Popup,
            design_width: 430.0,
            design_height: 266.0,
            text: String::new(),
            control_flags: 4 | 8,
            control_size: 16.0,
            control_offset_x: 12.0,
            control_offset_y: 12.0,
            table_even_bg: 0x1818_18ff,
            ..KitVisual::default()
        };
        let ctx = Context::default();
        let rect = Rect::from_min_size(pos2(0.0, 0.0), vec2(430.0, 266.0));
        let textures = FxHashMap::default();
        ctx.begin_pass(RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        let cmd = draw_with_time(
            &painter,
            &kit,
            rect,
            1.0,
            1.0,
            &textures,
            Some(KitPointer {
                position: Some(pos2(430.0 - 20.0, 19.0)),
                clicked: true,
            }),
            0.0,
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        assert_eq!(cmd.as_deref(), Some("close"));
        let has_text = frame
            .shapes
            .iter()
            .any(|s| matches!(&s.shape, bevy_egui::egui::Shape::Text(_)));
        assert!(
            !has_text,
            "popup with child header flag (8) and empty text must not paint fallback title"
        );
    }
}
