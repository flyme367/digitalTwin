//! Bevy/egui painting for text, table, trend, cloud, and counter widgets.

use std::{
    collections::hash_map::DefaultHasher,
    hash::{Hash, Hasher},
    sync::Arc,
};

use rustc_hash::{FxHashMap, FxHashSet};

use bevy_egui::egui::{
    self, Align, Align2, Color32, FontFamily, FontId, Id, Painter, Pos2, Rect, Stroke, StrokeKind,
    TextFormat, pos2, text::LayoutJob, vec2,
};
use digitaltwin_scene::{LayerNode, TextAlign, WidgetBorderStyle, WidgetConfig};

/// Whether a preset belongs to the reference text catalog.
pub fn supports(preset: &str) -> bool {
    matches!(
        preset,
        "text-metric"
            | "text-table"
            | "text-report"
            | "text-table-index"
            | "text-change-flat"
            | "text-change-up"
            | "text-change-down"
            | "text-single"
            | "text-multiline"
            | "text-word-cloud"
            | "text-flip-counter"
    )
}

fn layer_opacity(layer: &LayerNode) -> f32 {
    if layer.style.opacity.is_finite() {
        layer.style.opacity.clamp(0.0, 1.0)
    } else {
        1.0
    }
}

fn accent(layer: &LayerNode) -> Color32 {
    let channel = |value: f32| (value.clamp(0.0, 1.0) * 255.0).round() as u8;
    let alpha = (layer_opacity(layer) * 255.0).round().clamp(0.0, 255.0) as u8;
    Color32::from_rgba_unmultiplied(
        channel(layer.color[0]),
        channel(layer.color[1]),
        channel(layer.color[2]),
        alpha,
    )
}

fn rgba(value: [u8; 4], opacity: f32) -> Color32 {
    let scale = if opacity.is_finite() {
        opacity.clamp(0.0, 1.0)
    } else {
        1.0
    };
    let alpha = (f32::from(value[3]) * scale).round().clamp(0.0, 255.0) as u8;
    Color32::from_rgba_unmultiplied(value[0], value[1], value[2], alpha)
}

fn primary_text_color(layer: &LayerNode) -> Color32 {
    layer
        .widget_config
        .text_color
        .map_or_else(|| accent(layer), |c| rgba(c, layer_opacity(layer)))
}

fn draw_dashed_rect(painter: &Painter, rect: Rect, stroke: Stroke, dash: f32, gap: f32) {
    let step = (dash + gap).max(1.0);
    let edges = [
        (rect.left_top(), rect.right_top()),
        (rect.right_top(), rect.right_bottom()),
        (rect.right_bottom(), rect.left_bottom()),
        (rect.left_bottom(), rect.left_top()),
    ];
    for (start, end) in edges {
        let delta = end - start;
        let len = delta.length();
        if len <= 0.1 {
            continue;
        }
        let dir = delta / len;
        let mut t = 0.0_f32;
        while t < len {
            let seg_end = (t + dash).min(len);
            painter.line_segment([start + dir * t, start + dir * seg_end], stroke);
            t += step;
        }
    }
}

fn fill(painter: &Painter, rect: Rect, layer: &LayerNode, scale: f32, fallback: Color32) {
    let opacity = layer_opacity(layer);
    let radius = (layer.style.border_radius * scale)
        .clamp(0.0, (rect.width().min(rect.height()) * 0.5).max(0.0));
    let effective_fallback = if layer.style.panel_background_media_key.is_some() {
        Color32::TRANSPARENT
    } else {
        fallback
    };
    let drew_grad = layer
        .style
        .panel_background_gradient_css
        .as_deref()
        .is_some_and(|css| {
            crate::artboard::draw_css_gradient_fill(painter, rect, radius, css, opacity)
        });
    if !drew_grad {
        let background = layer.style.panel_background.map_or_else(
            || {
                rgba(
                    [
                        effective_fallback.r(),
                        effective_fallback.g(),
                        effective_fallback.b(),
                        effective_fallback.a(),
                    ],
                    opacity,
                )
            },
            |value| rgba(value, opacity),
        );
        if background.a() > 0 {
            painter.rect_filled(rect, radius, background);
        }
    }
    let width = (layer.style.border_width * scale).clamp(0.0, 24.0);
    if width > 0.0 && layer.style.border_style != WidgetBorderStyle::None {
        let stroke = Stroke::new(
            width,
            layer
                .style
                .border_color
                .map_or_else(|| accent(layer), |value| rgba(value, opacity)),
        );
        match layer.style.border_style {
            WidgetBorderStyle::Solid => {
                painter.rect_stroke(rect, radius, stroke, StrokeKind::Inside);
            }
            WidgetBorderStyle::Dashed => {
                let inset = rect.shrink(width * 0.5);
                draw_dashed_rect(
                    painter,
                    inset,
                    stroke,
                    (6.0 * scale).max(2.0),
                    (4.0 * scale).max(2.0),
                );
            }
            WidgetBorderStyle::Dotted => {
                let inset = rect.shrink(width * 0.5);
                draw_dashed_rect(
                    painter,
                    inset,
                    stroke,
                    width.max(1.5),
                    (width * 1.8).max(2.0),
                );
            }
            WidgetBorderStyle::None => {}
        }
    }
}

fn horizontal(rect: Rect, align: TextAlign, padding: f32) -> (f32, Align2) {
    match align {
        TextAlign::Left => (rect.left() + padding, Align2::LEFT_CENTER),
        TextAlign::Center => (rect.center().x, Align2::CENTER_CENTER),
        TextAlign::Right => (rect.right() - padding, Align2::RIGHT_CENTER),
    }
}

fn egui_align(align: TextAlign) -> Align {
    match align {
        TextAlign::Left => Align::LEFT,
        TextAlign::Center => Align::Center,
        TextAlign::Right => Align::RIGHT,
    }
}

fn vertical_anchor(rect: Rect, content_h: f32, v_align: Option<&str>, pad: f32) -> f32 {
    match v_align.unwrap_or("middle") {
        "top" => rect.top() + pad + content_h * 0.5,
        "bottom" => rect.bottom() - pad - content_h * 0.5,
        _ => rect.center().y,
    }
}

fn vertical_top(rect: Rect, content_h: f32, v_align: Option<&str>, pad: f32) -> f32 {
    match v_align.unwrap_or("middle") {
        "top" => rect.top() + pad,
        "bottom" => (rect.bottom() - pad - content_h).max(rect.top()),
        _ => rect.center().y - content_h * 0.5,
    }
}

fn font_for_config(config: &WidgetConfig, size: f32) -> FontId {
    let family = config.font_family.as_deref().unwrap_or("").trim();
    if family.eq_ignore_ascii_case("monospace")
        || family.to_ascii_lowercase().contains("mono")
        || family.to_ascii_lowercase().contains("courier")
    {
        FontId::new(size.max(1.0), FontFamily::Monospace)
    } else {
        FontId::proportional(size.max(1.0))
    }
}

struct TextJobStyle {
    font_id: FontId,
    color: Color32,
    align: TextAlign,
    max_width: f32,
    italic: bool,
    line_height: f32,
    scale: f32,
}

fn build_text_job(text: &str, style: TextJobStyle) -> LayoutJob {
    let TextJobStyle {
        font_id,
        color,
        align,
        max_width,
        italic,
        line_height,
        scale,
    } = style;
    let mut job = LayoutJob {
        halign: egui_align(align),
        ..Default::default()
    };
    if max_width.is_finite() && max_width > 0.0 {
        job.wrap.max_width = max_width;
    }
    let mut format = TextFormat::simple(font_id.clone(), color);
    format.italics = italic;
    if line_height > 0.0 && line_height.is_finite() {
        format.line_height = Some((font_id.size * line_height).max(font_id.size * 0.8));
    } else if scale > 0.0 {
        format.line_height = None;
    }
    job.append(text, 0.0, format);
    job
}

fn apply_spacing(text: &str, spacing_px: f32) -> String {
    if spacing_px <= 0.5 || text.chars().count() <= 1 {
        return text.to_owned();
    }
    let extra_spaces = ((spacing_px / 4.0).round() as usize).clamp(1, 6);
    let sep = "\u{200A}".repeat(extra_spaces);
    let mut out = String::with_capacity(text.len() + text.len() * sep.len());
    for (idx, ch) in text.chars().enumerate() {
        if idx > 0 && ch != '\n' {
            out.push_str(&sep);
        }
        out.push(ch);
    }
    out
}

fn truncate_with_ellipsis(
    painter: &Painter,
    text: &str,
    font_id: &FontId,
    color: Color32,
    max_width: f32,
) -> String {
    if max_width <= 4.0 || text.is_empty() {
        return String::new();
    }
    let full = painter.layout_no_wrap(text.to_owned(), font_id.clone(), color);
    if full.size().x <= max_width {
        return text.to_owned();
    }
    let chars: Vec<char> = text.chars().collect();
    let mut lo = 0_usize;
    let mut hi = chars.len();
    while lo < hi {
        let mid = lo + (hi - lo).div_ceil(2);
        let mut cand: String = chars[..mid].iter().collect();
        cand.push('…');
        let w = painter
            .layout_no_wrap(cand, font_id.clone(), color)
            .size()
            .x;
        if w <= max_width {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    let mut result: String = chars[..lo].iter().collect();
    result.push('…');
    result
}

struct TextEffectStyle<'a> {
    font_id: &'a FontId,
    config: &'a WidgetConfig,
    opacity: f32,
    scale: f32,
}

fn paint_text_effects(
    painter: &Painter,
    pos: Pos2,
    align: Align2,
    text: &str,
    style: TextEffectStyle<'_>,
) {
    let TextEffectStyle {
        font_id,
        config,
        opacity,
        scale,
    } = style;
    if let Some(glow) = config.glow_color {
        let glow_c = rgba(glow, opacity * 0.55);
        if glow_c.a() > 0 {
            let blur = (config.glow_blur * scale).clamp(0.0, 24.0);
            let ox = config.glow_offset_x * scale;
            let oy = config.glow_offset_y * scale;
            let r = (blur * 0.35).max(0.5);
            for (dx, dy) in [(-r, 0.0), (r, 0.0), (0.0, -r), (0.0, r)] {
                painter.text(
                    pos2(pos.x + ox + dx, pos.y + oy + dy),
                    align,
                    text,
                    font_id.clone(),
                    glow_c,
                );
            }
        }
    }
    if let Some(shadow) = config.shadow_color {
        let shadow_c = rgba(shadow, opacity * 0.7);
        if shadow_c.a() > 0 {
            let ox = config.shadow_offset_x * scale;
            let oy = config.shadow_offset_y * scale;
            painter.text(
                pos2(pos.x + ox, pos.y + oy),
                align,
                text,
                font_id.clone(),
                shadow_c,
            );
        }
    }
}

struct StyledLineParams<'a> {
    font_id: FontId,
    color: Color32,
    layer: &'a LayerNode,
    scale: f32,
}

fn paint_styled_line(
    painter: &Painter,
    pos: Pos2,
    align: Align2,
    text: &str,
    params: StyledLineParams<'_>,
) {
    let StyledLineParams {
        font_id,
        color,
        layer,
        scale,
    } = params;
    let config = &layer.widget_config;
    let opacity = layer_opacity(layer);
    let spaced = apply_spacing(text, config.font_spacing * scale);
    paint_text_effects(
        painter,
        pos,
        align,
        &spaced,
        TextEffectStyle {
            font_id: &font_id,
            config,
            opacity,
            scale,
        },
    );
    if config.italic {
        let job = build_text_job(
            &spaced,
            TextJobStyle {
                font_id,
                color,
                align: TextAlign::Left,
                max_width: f32::INFINITY,
                italic: true,
                line_height: 0.0,
                scale,
            },
        );
        let galley = painter.layout_job(job);
        let top_left = align.anchor_size(pos, galley.size()).min;
        painter.galley(top_left, galley, color);
    } else {
        painter.text(pos, align, spaced, font_id, color);
    }
}

/// Format numeric text according to `number_grouping`, `number_decimals`, `number_prefix`, `number_suffix`.
pub fn format_metric_number(raw: &str, config: &WidgetConfig) -> String {
    let trimmed = raw.trim();
    let has_fmt = config.number_grouping
        || config.number_decimals >= 0
        || config.number_prefix.is_some()
        || config.number_suffix.is_some();
    if !has_fmt || trimmed.is_empty() {
        return raw.to_owned();
    }
    let cleaned: String = trimmed.chars().filter(|&c| c != ',').collect();
    let Ok(num) = cleaned.parse::<f64>() else {
        return raw.to_owned();
    };
    if !num.is_finite() {
        return raw.to_owned();
    }
    let formatted_core = if config.number_decimals >= 0 {
        let dec = (config.number_decimals as usize).min(8);
        format!("{num:.dec$}")
    } else {
        cleaned
    };
    let with_grouping = if config.number_grouping {
        add_thousands_separators(&formatted_core)
    } else {
        formatted_core
    };
    let prefix = config.number_prefix.as_deref().unwrap_or("");
    let suffix = config.number_suffix.as_deref().unwrap_or("");
    format!("{prefix}{with_grouping}{suffix}")
}

fn add_thousands_separators(num_str: &str) -> String {
    let (sign, rest) = if let Some(stripped) = num_str.strip_prefix('-') {
        ("-", stripped)
    } else if let Some(stripped) = num_str.strip_prefix('+') {
        ("+", stripped)
    } else {
        ("", num_str)
    };
    let (int_part, frac_part) = match rest.split_once('.') {
        Some((i, f)) => (i, Some(f)),
        None => (rest, None),
    };
    let mut grouped = String::with_capacity(int_part.len() + int_part.len() / 3);
    for (idx, ch) in int_part.chars().rev().enumerate() {
        if idx > 0 && idx % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(ch);
    }
    let int_out: String = grouped.chars().rev().collect();
    match frac_part {
        Some(f) => format!("{sign}{int_out}.{f}"),
        None => format!("{sign}{int_out}"),
    }
}

fn body_below_title(
    painter: &Painter,
    layer: &LayerNode,
    rect: Rect,
    font: f32,
    pad: f32,
    scale: f32,
) -> Rect {
    let title = layer.widget_config.title.as_deref().unwrap_or("");
    if title.is_empty() {
        return rect;
    }
    let title_size = if layer.widget_config.title_font_size > 0.0 {
        (layer.widget_config.title_font_size * scale).clamp(1.0, rect.height() * 0.4)
    } else {
        (font * 0.6).max(1.0)
    };
    let height = (title_size + pad * 2.0).min(rect.height() * 0.4);
    let (x, align) = horizontal(rect, layer.widget_config.text_align, pad);
    let title_color = layer
        .widget_config
        .title_color
        .map_or_else(|| accent(layer), |c| rgba(c, layer_opacity(layer)));
    painter.text(
        pos2(x, rect.top() + height * 0.5),
        align,
        title,
        font_for_config(&layer.widget_config, title_size.min(height * 0.85).max(1.0)),
        title_color,
    );
    Rect::from_min_max(pos2(rect.left(), rect.top() + height), rect.max)
}

/// Parse a trend string (`+50%`, `-12.3%`, `0%`) safely into `(sign_dir, display_text)`.
/// Returns `None` for non-numeric / NaN strings so they never render as `"—NaN"`.
fn parse_trend_value(raw: &str) -> Option<(i8, String)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let has_percent = trimmed.ends_with('%');
    let without_pct = trimmed.trim_end_matches('%').trim();
    let parsed = without_pct.parse::<f64>().ok()?;
    if !parsed.is_finite() {
        return None;
    }
    let dir = if parsed > 0.0 {
        1
    } else if parsed < 0.0 {
        -1
    } else {
        0
    };
    let abs_body = trimmed.trim_start_matches(['+', '-']).trim();
    let clean = if has_percent && !abs_body.ends_with('%') {
        format!("{abs_body}%")
    } else {
        abs_body.to_owned()
    };
    Some((dir, clean))
}

/// Paint a text preset within the containing canvas layer's clip and opacity.
pub fn draw(painter: &Painter, layer: &LayerNode, rect: Rect, scale: f32) {
    if !rect.is_positive() {
        return;
    }
    let painter = painter.with_clip_rect(painter.clip_rect().intersect(rect));
    let preset = layer.preset_id.as_deref().unwrap_or("");
    let config = &layer.widget_config;
    let color = primary_text_color(layer);
    let font = (layer.style.font_size * scale).clamp(1.0, rect.height().max(1.0));
    let pad = (8.0 * scale)
        .min(rect.width().min(rect.height()) * 0.2)
        .max(0.0);

    match preset {
        "text-single" | "text-multiline" => {
            fill(&painter, rect, layer, scale, Color32::TRANSPARENT);
            let text = config.content.as_deref().unwrap_or("");
            let content = if preset == "text-single" {
                text.lines().next().unwrap_or("")
            } else {
                text
            };
            let indent = (config.font_indent * scale).clamp(0.0, rect.width() * 0.5);
            let font_id = font_for_config(config, font);
            let anim_type = config.animation_type.as_deref().unwrap_or("scroll");
            let anim_active = config.play_animation && !content.is_empty();
            let anim_time = if anim_active {
                let t = painter.ctx().input(|i| i.time) as f32;
                painter.ctx().request_repaint();
                (t - config.animation_delay_sec.max(0.0)).max(0.0)
            } else {
                0.0
            };
            let cycle = config.animation_duration_sec.max(1.0);
            let blink_alpha = if anim_active && anim_type == "blink" {
                let phase = ((anim_time / cycle) * std::f32::consts::TAU).sin() * 0.5 + 0.5;
                0.25 + 0.75 * phase
            } else {
                1.0
            };
            let draw_color = if blink_alpha < 0.999 {
                Color32::from_rgba_unmultiplied(
                    color.r(),
                    color.g(),
                    color.b(),
                    ((f32::from(color.a())) * blink_alpha)
                        .round()
                        .clamp(0.0, 255.0) as u8,
                )
            } else {
                color
            };

            let overflow = config.text_overflow.as_deref().unwrap_or("truncate");
            let use_wrap = preset == "text-multiline" || overflow == "break";

            if use_wrap {
                let avail_w = (rect.width() - pad * 2.0 - indent).max(1.0);
                let spaced = apply_spacing(content, config.font_spacing * scale);
                let job = build_text_job(
                    &spaced,
                    TextJobStyle {
                        font_id,
                        color: draw_color,
                        align: config.text_align,
                        max_width: avail_w,
                        italic: config.italic,
                        line_height: config.line_height,
                        scale,
                    },
                );
                let galley = painter.layout_job(job);
                let g_size = galley.size();
                let x = match config.text_align {
                    TextAlign::Left => rect.left() + pad + indent,
                    TextAlign::Center => rect.center().x - g_size.x * 0.5,
                    TextAlign::Right => rect.right() - pad - g_size.x,
                };
                let base_y = vertical_top(rect, g_size.y, config.v_align.as_deref(), pad);
                let y = if anim_active && (anim_type == "scroll" || anim_type == "carousel") {
                    let travel = g_size.y + rect.height();
                    let progress = if config.animation_loop {
                        (anim_time / cycle) % 1.0
                    } else {
                        (anim_time / cycle).min(1.0)
                    };
                    rect.bottom() - progress * travel
                } else {
                    base_y
                };
                if let Some(shadow) = config.shadow_color {
                    let sc = rgba(shadow, layer_opacity(layer) * 0.7);
                    if sc.a() > 0 {
                        let s_job = build_text_job(
                            &spaced,
                            TextJobStyle {
                                font_id: font_for_config(config, font),
                                color: sc,
                                align: config.text_align,
                                max_width: avail_w,
                                italic: config.italic,
                                line_height: config.line_height,
                                scale,
                            },
                        );
                        let s_galley = painter.layout_job(s_job);
                        painter.galley(
                            pos2(
                                x + config.shadow_offset_x * scale,
                                y + config.shadow_offset_y * scale,
                            ),
                            s_galley,
                            sc,
                        );
                    }
                }
                painter.galley(pos2(x, y), galley, draw_color);
            } else {
                let avail_w = (rect.width() - pad * 2.0 - indent).max(1.0);
                let display = if overflow == "ellipsis" {
                    truncate_with_ellipsis(&painter, content, &font_id, draw_color, avail_w)
                } else {
                    content.to_owned()
                };
                let (mut x, alignment) = horizontal(rect, config.text_align, pad);
                if config.text_align == TextAlign::Left {
                    x += indent;
                }
                let y = vertical_anchor(rect, font, config.v_align.as_deref(), pad);
                if anim_active
                    && (anim_type == "scroll" || anim_type == "marquee" || anim_type == "carousel")
                {
                    let text_w = painter
                        .layout_no_wrap(display.clone(), font_id.clone(), draw_color)
                        .size()
                        .x;
                    let travel = rect.width() + text_w;
                    let progress = if config.animation_loop {
                        (anim_time / cycle) % 1.0
                    } else {
                        (anim_time / cycle).min(1.0)
                    };
                    let scroll_x = rect.right() - progress * travel;
                    paint_styled_line(
                        &painter,
                        pos2(scroll_x, y),
                        Align2::LEFT_CENTER,
                        &display,
                        StyledLineParams {
                            font_id,
                            color: draw_color,
                            layer,
                            scale,
                        },
                    );
                } else {
                    paint_styled_line(
                        &painter,
                        pos2(x, y),
                        alignment,
                        &display,
                        StyledLineParams {
                            font_id,
                            color: draw_color,
                            layer,
                            scale,
                        },
                    );
                }
            }
        }
        "text-metric" => {
            fill(
                &painter,
                rect,
                layer,
                scale,
                Color32::from_rgba_unmultiplied(20, 40, 61, 230),
            );
            let body = body_below_title(&painter, layer, rect, font, pad, scale);
            let raw_val = config.value.as_deref().unwrap_or("");
            let formatted_val = format_metric_number(raw_val, config);
            let unit = config.unit.as_deref().unwrap_or("");
            let has_custom_unit = !unit.is_empty()
                && (config.unit_color.is_some()
                    || config.unit_font_size > 0.0
                    || config
                        .unit_position
                        .as_deref()
                        .is_some_and(|p| p != "right"));

            let font_id = font_for_config(config, font);
            let y = vertical_anchor(body, font, config.v_align.as_deref(), pad);
            let (x, alignment) = horizontal(body, config.text_align, pad);

            if !has_custom_unit {
                let display = if unit.is_empty() {
                    formatted_val
                } else {
                    format!("{formatted_val} {unit}")
                };
                let display = if config.text_overflow.as_deref() == Some("ellipsis") {
                    truncate_with_ellipsis(
                        &painter,
                        &display,
                        &font_id,
                        color,
                        (body.width() - pad * 2.0).max(1.0),
                    )
                } else {
                    display
                };
                paint_styled_line(
                    &painter,
                    pos2(x, y),
                    alignment,
                    &display,
                    StyledLineParams {
                        font_id,
                        color,
                        layer,
                        scale,
                    },
                );
            } else {
                let unit_size = if config.unit_font_size > 0.0 {
                    (config.unit_font_size * scale).clamp(1.0, body.height().max(1.0))
                } else {
                    (font * 0.55).max(1.0)
                };
                let unit_font = font_for_config(config, unit_size);
                let unit_color = config
                    .unit_color
                    .map_or(color, |c| rgba(c, layer_opacity(layer)));
                let unit_pos = config.unit_position.as_deref().unwrap_or("right");
                let gap = (4.0 * scale).max(1.0);
                let val_size = painter
                    .layout_no_wrap(formatted_val.clone(), font_id.clone(), color)
                    .size();
                let u_size = painter
                    .layout_no_wrap(unit.to_owned(), unit_font.clone(), unit_color)
                    .size();

                match unit_pos {
                    "top" => {
                        let total_h = u_size.y + gap + val_size.y;
                        let top_y = vertical_top(body, total_h, config.v_align.as_deref(), pad);
                        paint_styled_line(
                            &painter,
                            pos2(x, top_y + u_size.y * 0.5),
                            alignment,
                            unit,
                            StyledLineParams {
                                font_id: unit_font,
                                color: unit_color,
                                layer,
                                scale,
                            },
                        );
                        paint_styled_line(
                            &painter,
                            pos2(x, top_y + u_size.y + gap + val_size.y * 0.5),
                            alignment,
                            &formatted_val,
                            StyledLineParams {
                                font_id,
                                color,
                                layer,
                                scale,
                            },
                        );
                    }
                    "bottom" => {
                        let total_h = val_size.y + gap + u_size.y;
                        let top_y = vertical_top(body, total_h, config.v_align.as_deref(), pad);
                        paint_styled_line(
                            &painter,
                            pos2(x, top_y + val_size.y * 0.5),
                            alignment,
                            &formatted_val,
                            StyledLineParams {
                                font_id,
                                color,
                                layer,
                                scale,
                            },
                        );
                        paint_styled_line(
                            &painter,
                            pos2(x, top_y + val_size.y + gap + u_size.y * 0.5),
                            alignment,
                            unit,
                            StyledLineParams {
                                font_id: unit_font,
                                color: unit_color,
                                layer,
                                scale,
                            },
                        );
                    }
                    "left" => {
                        let total_w = u_size.x + gap + val_size.x;
                        let start_x = match config.text_align {
                            TextAlign::Left => body.left() + pad,
                            TextAlign::Center => body.center().x - total_w * 0.5,
                            TextAlign::Right => body.right() - pad - total_w,
                        };
                        paint_styled_line(
                            &painter,
                            pos2(start_x, y),
                            Align2::LEFT_CENTER,
                            unit,
                            StyledLineParams {
                                font_id: unit_font,
                                color: unit_color,
                                layer,
                                scale,
                            },
                        );
                        paint_styled_line(
                            &painter,
                            pos2(start_x + u_size.x + gap, y),
                            Align2::LEFT_CENTER,
                            &formatted_val,
                            StyledLineParams {
                                font_id,
                                color,
                                layer,
                                scale,
                            },
                        );
                    }
                    _ => {
                        let total_w = val_size.x + gap + u_size.x;
                        let start_x = match config.text_align {
                            TextAlign::Left => body.left() + pad,
                            TextAlign::Center => body.center().x - total_w * 0.5,
                            TextAlign::Right => body.right() - pad - total_w,
                        };
                        paint_styled_line(
                            &painter,
                            pos2(start_x, y),
                            Align2::LEFT_CENTER,
                            &formatted_val,
                            StyledLineParams {
                                font_id,
                                color,
                                layer,
                                scale,
                            },
                        );
                        paint_styled_line(
                            &painter,
                            pos2(start_x + val_size.x + gap, y),
                            Align2::LEFT_CENTER,
                            unit,
                            StyledLineParams {
                                font_id: unit_font,
                                color: unit_color,
                                layer,
                                scale,
                            },
                        );
                    }
                }
            }
        }
        "text-table" | "text-table-index" | "text-report" => {
            draw_table(&painter, layer, rect, scale, font)
        }
        "text-change-flat" | "text-change-up" | "text-change-down" => {
            fill(&painter, rect, layer, scale, Color32::TRANSPARENT);
            let rect = body_below_title(&painter, layer, rect, font, pad, scale);
            let opacity = layer_opacity(layer);
            let trend_raw = config.trend.as_deref().unwrap_or("0%").trim();
            let up_icon = config.trend_up_icon.as_deref().unwrap_or("↑");
            let flat_icon = config.trend_flat_icon.as_deref().unwrap_or("—");
            let down_icon = config.trend_down_icon.as_deref().unwrap_or("↓");
            let up_color = config
                .trend_up_color
                .map_or_else(|| rgba([52, 211, 153, 255], opacity), |c| rgba(c, opacity));
            let flat_color = config
                .trend_flat_color
                .map_or_else(|| rgba([177, 194, 212, 255], opacity), |c| rgba(c, opacity));
            let down_color = config
                .trend_down_color
                .map_or_else(|| rgba([248, 113, 113, 255], opacity), |c| rgba(c, opacity));

            let (display_trend, tint) = match parse_trend_value(trend_raw) {
                Some((1, body)) => (format!("{up_icon}{body}"), up_color),
                Some((-1, body)) => (format!("{down_icon}{body}"), down_color),
                Some((_, body)) => (format!("{flat_icon}{body}"), flat_color),
                None => {
                    // Non-numeric / NaN fallback: show clean placeholder without prepending a bogus dash to "NaN"
                    let lower = trend_raw.to_ascii_lowercase();
                    let safe_label = if trend_raw.is_empty()
                        || lower == "nan"
                        || lower == "null"
                        || lower == "undefined"
                    {
                        "--".to_owned()
                    } else {
                        trend_raw.to_owned()
                    };
                    (safe_label, flat_color)
                }
            };
            let center_y = if config.text_show_value {
                rect.top() + rect.height() * 0.65
            } else {
                vertical_anchor(
                    rect,
                    font.min(rect.height() * 0.6),
                    config.v_align.as_deref(),
                    pad,
                )
            };
            let (x, alignment) = match config.text_align {
                TextAlign::Left => (rect.left() + pad, Align2::LEFT_CENTER),
                TextAlign::Center => (rect.center().x, Align2::CENTER_CENTER),
                TextAlign::Right => (rect.right() - pad, Align2::RIGHT_CENTER),
            };
            let trend_x = if config.text_align == TextAlign::Center {
                rect.center().x
            } else {
                x
            };
            paint_styled_line(
                &painter,
                pos2(trend_x, center_y),
                alignment,
                &display_trend,
                StyledLineParams {
                    font_id: font_for_config(config, font.min(rect.height() * 0.6)),
                    color: tint,
                    layer,
                    scale,
                },
            );
            if config.text_show_value {
                let value = format_metric_number(config.value.as_deref().unwrap_or(""), config);
                let unit = config.unit.as_deref().unwrap_or("");
                paint_styled_line(
                    &painter,
                    pos2(trend_x, rect.top() + rect.height() * 0.25),
                    alignment,
                    &format!("{value}{unit}"),
                    StyledLineParams {
                        font_id: font_for_config(
                            config,
                            (font * 0.65).min(rect.height() * 0.25).max(1.0),
                        ),
                        color,
                        layer,
                        scale,
                    },
                );
            }
        }
        "text-word-cloud" => {
            fill(&painter, rect, layer, scale, Color32::TRANSPARENT);
            let body = body_below_title(&painter, layer, rect, font, pad, scale);
            draw_cloud(&painter, layer, body, scale, font);
        }
        "text-flip-counter" => {
            fill(&painter, rect, layer, scale, Color32::TRANSPARENT);
            let body = body_below_title(&painter, layer, rect, font, pad, scale);
            draw_flip(&painter, layer, body, scale, font);
        }
        _ => {}
    }
}

/// Parse an Excel-style cell coordinate like `A1` -> `(0, 0)` (zero-based body row, col).
fn parse_cell_ref(token: &str) -> Option<(usize, usize)> {
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return None;
    }
    let split_idx = trimmed.find(|c: char| c.is_ascii_digit())?;
    if split_idx == 0 {
        return None;
    }
    let col_part = &trimmed[..split_idx];
    let row_part = &trimmed[split_idx..];
    if !col_part.chars().all(|c| c.is_ascii_alphabetic())
        || !row_part.chars().all(|c| c.is_ascii_digit())
    {
        return None;
    }
    let mut col = 0_usize;
    for b in col_part.bytes() {
        let idx = (b.to_ascii_uppercase() - b'A') as usize + 1;
        col = col.checked_mul(26)?.checked_add(idx)?;
    }
    let row_one = row_part.parse::<usize>().ok()?;
    if col == 0 || row_one == 0 {
        return None;
    }
    Some((row_one - 1, col - 1))
}

fn eval_report_cell_numeric(
    rows: &[Vec<String>],
    row: usize,
    col: usize,
    visiting: &mut FxHashSet<(usize, usize)>,
) -> Option<f64> {
    let raw = rows.get(row)?.get(col)?.trim();
    if raw.is_empty() {
        return None;
    }
    if let Some(expr) = raw.strip_prefix('=') {
        if !visiting.insert((row, col)) {
            return None;
        }
        let val = eval_report_formula_num(rows, expr, visiting);
        visiting.remove(&(row, col));
        return val;
    }
    raw.replace(',', "")
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite())
}

fn collect_range_numbers(
    rows: &[Vec<String>],
    arg: &str,
    visiting: &mut FxHashSet<(usize, usize)>,
) -> Vec<f64> {
    let mut nums = Vec::new();
    for part in arg.split(',') {
        let p = part.trim();
        if let Some((a, b)) = p.split_once(':') {
            if let (Some((r1, c1)), Some((r2, c2))) = (parse_cell_ref(a), parse_cell_ref(b)) {
                let r_lo = r1.min(r2);
                let r_hi = r1.max(r2).min(rows.len().saturating_sub(1));
                let c_lo = c1.min(c2);
                let c_hi = c1.max(c2).min(31);
                for r in r_lo..=r_hi {
                    for c in c_lo..=c_hi {
                        if let Some(v) = eval_report_cell_numeric(rows, r, c, visiting) {
                            nums.push(v);
                        }
                    }
                }
            }
        } else if let Some((r, c)) = parse_cell_ref(p) {
            if let Some(v) = eval_report_cell_numeric(rows, r, c, visiting) {
                nums.push(v);
            }
        } else if let Ok(v) = p.parse::<f64>()
            && v.is_finite()
        {
            nums.push(v);
        }
    }
    nums
}

fn eval_report_formula_num(
    rows: &[Vec<String>],
    expr: &str,
    visiting: &mut FxHashSet<(usize, usize)>,
) -> Option<f64> {
    let trimmed = expr.trim();
    if let Some(open) = trimmed.find('(')
        && trimmed.ends_with(')')
    {
        let func = trimmed[..open].trim().to_ascii_uppercase();
        let arg = &trimmed[open + 1..trimmed.len() - 1];
        let vals = collect_range_numbers(rows, arg, visiting);
        return match func.as_str() {
            "SUM" => Some(vals.iter().sum()),
            "AVG" | "AVERAGE" => {
                if vals.is_empty() {
                    Some(0.0)
                } else {
                    Some(vals.iter().sum::<f64>() / vals.len() as f64)
                }
            }
            "COUNT" => Some(vals.len() as f64),
            "MIN" => vals.into_iter().reduce(f64::min),
            "MAX" => vals.into_iter().reduce(f64::max),
            _ => None,
        };
    }
    // Simple binary arithmetic: A1+B1, A1-B1, A1*B1, A1/B1
    for op in ['+', '-', '*', '/'] {
        if let Some(pos) = trimmed.rfind(op)
            && pos > 0
        {
            let lhs_str = trimmed[..pos].trim();
            let rhs_str = trimmed[pos + 1..].trim();
            let resolve_atom = |s: &str, vis: &mut FxHashSet<(usize, usize)>| -> Option<f64> {
                if let Some((r, c)) = parse_cell_ref(s) {
                    eval_report_cell_numeric(rows, r, c, vis)
                } else {
                    s.parse::<f64>().ok().filter(|n| n.is_finite())
                }
            };
            if let (Some(a), Some(b)) = (
                resolve_atom(lhs_str, visiting),
                resolve_atom(rhs_str, visiting),
            ) {
                let res = match op {
                    '+' => a + b,
                    '-' => a - b,
                    '*' => a * b,
                    '/' => {
                        if b.abs() < 1e-12 {
                            return None;
                        }
                        a / b
                    }
                    _ => return None,
                };
                return res.is_finite().then_some(res);
            }
        }
    }
    if let Some((r, c)) = parse_cell_ref(trimmed) {
        return eval_report_cell_numeric(rows, r, c, visiting);
    }
    None
}

/// Evaluates a cell display string for `text-report` (computing `=SUM(...)`, `=AVG(...)`, etc.).
pub fn resolve_report_cell_display(rows: &[Vec<String>], row: usize, col: usize) -> String {
    let raw = rows
        .get(row)
        .and_then(|r| r.get(col))
        .map(String::as_str)
        .unwrap_or("");
    let trimmed = raw.trim();
    if let Some(expr) = trimmed.strip_prefix('=') {
        let mut visiting = FxHashSet::default();
        visiting.insert((row, col));
        if let Some(val) = eval_report_formula_num(rows, expr, &mut visiting) {
            if (val.fract()).abs() < 1e-9 {
                return format!("{:.0}", val);
            }
            return format!("{val:.2}");
        }
        return "#ERR".to_owned();
    }
    raw.to_owned()
}

fn draw_table(painter: &Painter, layer: &LayerNode, rect: Rect, scale: f32, font: f32) {
    let config = &layer.widget_config;
    let report = layer.preset_id.as_deref() == Some("text-report");
    let indexed = report || layer.preset_id.as_deref() == Some("text-table-index");
    let show_checkbox = !report && config.table_show_checkbox;
    let action_label = if !report {
        config
            .table_action_label
            .as_deref()
            .filter(|s| !s.trim().is_empty())
    } else {
        None
    };
    let headings = &config.text_columns;
    let all_rows = &config.text_rows;
    let data_cols = headings.len().min(32);
    let total_cols = usize::from(show_checkbox)
        + usize::from(indexed)
        + data_cols
        + usize::from(action_label.is_some());
    if total_cols == 0 {
        return;
    }

    let opacity = layer_opacity(layer);
    let transparent_panel = matches!(layer.style.panel_background, Some([_, _, _, 0]))
        || (layer.style.panel_background.is_none()
            && layer.style.panel_background_media_key.is_some());
    let background = if report {
        Color32::from_rgb(253, 253, 251)
    } else {
        Color32::from_rgb(20, 40, 61)
    };
    fill(painter, rect, layer, scale, background);

    let header = config.table_header_bg.map_or_else(
        || {
            if report {
                if transparent_panel {
                    rgba([230, 244, 224, 90], opacity)
                } else {
                    rgba([230, 244, 224, 255], opacity)
                }
            } else if transparent_panel {
                rgba([44, 107, 178, 64], opacity)
            } else {
                rgba([44, 107, 178, 255], opacity)
            }
        },
        |c| rgba(c, opacity),
    );
    let even_row_fill = config.table_row_bg.map_or_else(
        || {
            if transparent_panel {
                rgba([44, 107, 178, 24], opacity)
            } else {
                rgba([25, 47, 69, 255], opacity)
            }
        },
        |c| rgba(c, opacity),
    );
    let odd_row_fill = config.table_odd_row_bg.map(|c| rgba(c, opacity));
    let foreground = config.table_row_color.map_or_else(
        || {
            if report {
                rgba([50, 60, 63, 255], opacity)
            } else {
                rgba([226, 239, 251, 255], opacity)
            }
        },
        |c| rgba(c, opacity),
    );
    let header_text = config.table_header_color.map_or_else(
        || {
            if report {
                foreground
            } else {
                rgba([255, 255, 255, 255], opacity)
            }
        },
        |c| rgba(c, opacity),
    );
    let grid = config.table_border_color.map_or_else(
        || {
            if report {
                if transparent_panel {
                    rgba([195, 201, 194, 128], opacity)
                } else {
                    rgba([195, 201, 194, 255], opacity)
                }
            } else if transparent_panel {
                rgba([148, 196, 240, 64], opacity)
            } else {
                rgba([58, 83, 109, 255], opacity)
            }
        },
        |c| rgba(c, opacity),
    );

    let padding = vec2(
        (14.0 * scale).min(rect.width() / 8.0),
        (12.0 * scale).min(rect.height() / 8.0),
    );
    let body = rect.shrink2(padding);
    let body = body_below_title(painter, layer, body, font, (3.0 * scale).max(0.0), scale);
    if !body.is_positive() {
        return;
    }

    // Pagination slicing for tables
    let capped_rows = all_rows.len().min(512);
    let (page_start, page_end, total_pages, active_page) = if !report && config.table_page_size > 0
    {
        let page_size = config.table_page_size.max(1);
        let pages = capped_rows.div_ceil(page_size).max(1);
        let page = config.table_current_page.min(pages - 1);
        let start = page * page_size;
        let end = (start + page_size).min(capped_rows);
        (start, end, pages, page)
    } else {
        (0, capped_rows, 1, 0)
    };
    let visible_rows = &all_rows[page_start..page_end];
    let has_footer = !report && config.table_page_size > 0 && total_pages > 1;
    let footer_h = if has_footer {
        (24.0 * scale).min(body.height() * 0.25)
    } else {
        0.0
    };
    let table_body = Rect::from_min_max(
        body.min,
        pos2(body.max.x, (body.max.y - footer_h).max(body.min.y)),
    );
    if !table_body.is_positive() {
        return;
    }

    let show_summary = !report && config.table_show_summary && !visible_rows.is_empty();
    let row_height = if report {
        let natural = table_body.height() / (visible_rows.len().min(128) + 1) as f32;
        natural.max((22.0 * scale).min(table_body.height() * 0.45))
    } else {
        (30.0 * scale).max(1.0)
    };

    // Compute per-column widths (compact narrow checkbox & index columns instead of 1/N)
    let mut col_widths = Vec::with_capacity(total_cols);
    let mut fixed_w = 0.0_f32;
    let cb_w = if show_checkbox {
        (34.0 * scale).min(table_body.width() * 0.12)
    } else {
        0.0
    };
    let idx_w = if indexed {
        if config.table_index_width > 0.0 {
            (config.table_index_width * scale).min(table_body.width() * 0.35)
        } else if report {
            (38.0 * scale).min(table_body.width() * 0.12)
        } else {
            (52.0 * scale).min(table_body.width() * 0.18)
        }
    } else {
        0.0
    };
    let act_w = if action_label.is_some() {
        (72.0 * scale).min(table_body.width() * 0.22)
    } else {
        0.0
    };
    fixed_w += cb_w + idx_w + act_w;
    let rem_w = (table_body.width() - fixed_w).max(1.0);
    let data_col_w = if data_cols > 0 {
        rem_w / data_cols as f32
    } else {
        0.0
    };
    if show_checkbox {
        col_widths.push(cb_w);
    }
    if indexed {
        col_widths.push(idx_w);
    }
    for _ in 0..data_cols {
        col_widths.push(data_col_w);
    }
    if action_label.is_some() {
        col_widths.push(act_w);
    }
    let mut col_x = Vec::with_capacity(total_cols + 1);
    let mut cursor_x = table_body.left();
    for w in &col_widths {
        col_x.push(cursor_x);
        cursor_x += *w;
    }
    col_x.push(cursor_x);

    let text_size = if report {
        font * 0.7
    } else {
        font * (13.0 / 18.0)
    }
    .min(row_height * 0.8)
    .max(1.0);
    let stroke = Stroke::new((0.8 * scale).max(0.5), grid);
    let show_full_grid = report || config.table_show_grid;
    let pointer_pos = painter.ctx().input(|i| i.pointer.hover_pos());

    // Build report merge & style lookup maps
    let mut merge_origin: FxHashMap<(usize, usize), (usize, usize)> = FxHashMap::default();
    let mut merge_covered: FxHashSet<(usize, usize)> = FxHashSet::default();
    if report {
        for m in &config.report_merges {
            let rs = m.row_span.max(1);
            let cs = m.col_span.max(1);
            if rs == 1 && cs == 1 {
                continue;
            }
            merge_origin.insert((m.row, m.col), (rs, cs));
            for dr in 0..rs {
                for dc in 0..cs {
                    if dr != 0 || dc != 0 {
                        merge_covered.insert((m.row + dr, m.col + dc));
                    }
                }
            }
        }
    }
    let mut cell_styles: FxHashMap<(usize, usize), &digitaltwin_scene::TextReportCellStyle> =
        FxHashMap::default();
    if report {
        for st in &config.report_cell_styles {
            cell_styles.insert((st.row, st.col), st);
        }
    }

    let leading_cols = usize::from(show_checkbox) + usize::from(indexed);
    let total_display_rows = 1 + visible_rows.len() + usize::from(show_summary);

    for row_index in 0..total_display_rows {
        let row_top = table_body.top() + row_index as f32 * row_height;
        if row_top >= table_body.bottom() {
            break;
        }
        let is_header = row_index == 0;
        let is_summary = show_summary && row_index == total_display_rows - 1;
        let body_row_idx = row_index.saturating_sub(1);
        let row_rect = Rect::from_min_size(
            pos2(table_body.left(), row_top),
            vec2(table_body.width(), row_height),
        );
        let row_hovered =
            !is_header && !is_summary && pointer_pos.is_some_and(|p| row_rect.contains(p));
        let abs_row_idx = page_start + body_row_idx;
        let row_selected = !is_header
            && !is_summary
            && config.table_active_row >= 0
            && usize::try_from(config.table_active_row).ok() == Some(abs_row_idx);

        for column_index in 0..total_cols {
            let is_cb_col = show_checkbox && column_index == 0;
            let is_idx_col = indexed && column_index == usize::from(show_checkbox);
            let is_act_col = action_label.is_some() && column_index == total_cols - 1;
            let data_col = if !is_cb_col && !is_idx_col && !is_act_col {
                Some(column_index - leading_cols)
            } else {
                None
            };

            if report
                && !is_header
                && let Some(dc) = data_col
                && merge_covered.contains(&(body_row_idx, dc))
            {
                continue;
            }

            let (span_rows, span_cols) = if report
                && !is_header
                && let Some(dc) = data_col
                && let Some(&(rs, cs)) = merge_origin.get(&(body_row_idx, dc))
            {
                (
                    rs.min(visible_rows.len().saturating_sub(body_row_idx))
                        .max(1),
                    cs.min(data_cols.saturating_sub(dc)).max(1),
                )
            } else {
                (1, 1)
            };

            let x0 = col_x[column_index];
            let x1 = col_x[(column_index + span_cols).min(total_cols)];
            let cell = Rect::from_min_max(
                pos2(x0, row_top),
                pos2(x1, row_top + row_height * span_rows as f32),
            );
            let visible_cell = cell.intersect(table_body).intersect(painter.clip_rect());
            if !visible_cell.is_positive() {
                continue;
            }
            let cell_painter = painter.with_clip_rect(visible_cell);

            let custom_cell_style = if report && !is_header {
                data_col.and_then(|dc| cell_styles.get(&(body_row_idx, dc)).copied())
            } else {
                None
            };

            if let Some(bg) = custom_cell_style.and_then(|s| s.bg) {
                cell_painter.rect_filled(cell, 0.0, rgba(bg, opacity));
            } else if is_header || (report && is_idx_col) {
                cell_painter.rect_filled(cell, 0.0, header);
            } else if is_summary {
                cell_painter.rect_filled(cell, 0.0, rgba([44, 107, 178, 80], opacity));
            } else if row_selected {
                let [hr, hg, hb, ha] = config
                    .selection_highlight_color
                    .unwrap_or([56, 189, 248, 255]);
                let fill_alpha = ((f32::from(ha) / 255.0) * 96.0).round().clamp(16.0, 220.0) as u8;
                cell_painter.rect_filled(cell, 0.0, rgba([hr, hg, hb, fill_alpha], opacity));
                if column_index == 0 {
                    let accent_bar = Rect::from_min_size(
                        cell.left_top(),
                        vec2((3.0 * scale).max(2.0), cell.height()),
                    );
                    cell_painter.rect_filled(accent_bar, 0.0, rgba([hr, hg, hb, ha], opacity));
                }
            } else if row_hovered {
                cell_painter.rect_filled(cell, 0.0, rgba([75, 158, 255, 42], opacity));
            } else if !report && row_index % 2 == 0 {
                cell_painter.rect_filled(cell, 0.0, even_row_fill);
            } else if let Some(odd_fill) = odd_row_fill
                && !report
            {
                cell_painter.rect_filled(cell, 0.0, odd_fill);
            }

            if show_full_grid {
                cell_painter.rect_stroke(cell, 0.0, stroke, StrokeKind::Inside);
            } else {
                cell_painter.line_segment([cell.left_bottom(), cell.right_bottom()], stroke);
            }

            if is_cb_col {
                let box_sz = (12.0 * scale)
                    .min(cell.width() * 0.5)
                    .min(cell.height() * 0.5)
                    .max(4.0);
                let cb_rect = Rect::from_center_size(cell.center(), vec2(box_sz, box_sz));
                cell_painter.rect_stroke(
                    cb_rect,
                    (2.0 * scale).max(1.0),
                    Stroke::new(
                        (1.0 * scale).max(0.75),
                        if is_header { header_text } else { foreground },
                    ),
                    StrokeKind::Inside,
                );
                continue;
            }

            let value = if is_idx_col {
                if is_header {
                    if report {
                        String::new()
                    } else {
                        config
                            .table_index_header
                            .as_deref()
                            .unwrap_or("序号")
                            .to_owned()
                    }
                } else if is_summary {
                    config
                        .table_summary_label
                        .as_deref()
                        .unwrap_or("合计")
                        .to_owned()
                } else {
                    let ord = config
                        .table_index_start
                        .saturating_add((page_start + body_row_idx) as i32);
                    ord.to_string()
                }
            } else if is_act_col {
                if is_header {
                    "操作".to_owned()
                } else if is_summary {
                    String::new()
                } else {
                    action_label.unwrap_or("详情").to_owned()
                }
            } else if let Some(col) = data_col {
                if is_header {
                    headings.get(col).cloned().unwrap_or_default()
                } else if is_summary {
                    if col == 0 && !indexed {
                        config
                            .table_summary_label
                            .as_deref()
                            .unwrap_or("合计")
                            .to_owned()
                    } else {
                        let mut sum = 0.0_f64;
                        let mut found_num = false;
                        for r in visible_rows {
                            if let Some(cell_str) = r.get(col)
                                && let Ok(v) = cell_str.trim().replace(',', "").parse::<f64>()
                                && v.is_finite()
                            {
                                sum += v;
                                found_num = true;
                            }
                        }
                        if found_num {
                            if sum.fract().abs() < 1e-9 {
                                format!("{sum:.0}")
                            } else {
                                format!("{sum:.2}")
                            }
                        } else {
                            String::new()
                        }
                    }
                } else if report {
                    resolve_report_cell_display(all_rows, page_start + body_row_idx, col)
                } else {
                    visible_rows
                        .get(body_row_idx)
                        .and_then(|row| row.get(col))
                        .cloned()
                        .unwrap_or_default()
                }
            } else {
                String::new()
            };

            let cell_align = if is_idx_col || is_act_col {
                TextAlign::Center
            } else if let Some(st) = custom_cell_style {
                st.text_align
            } else if report {
                TextAlign::Center
            } else if let Some(col) = data_col
                && let Some(&explicit) = config.table_col_aligns.get(col)
            {
                explicit
            } else {
                TextAlign::Left
            };

            let cell_pad = (8.0 * scale).min(cell.width() * 0.1);
            let (position, alignment) = match cell_align {
                TextAlign::Left => (
                    pos2(cell.left() + cell_pad, cell.center().y),
                    Align2::LEFT_CENTER,
                ),
                TextAlign::Center => (cell.center(), Align2::CENTER_CENTER),
                TextAlign::Right => (
                    pos2(cell.right() - cell_pad, cell.center().y),
                    Align2::RIGHT_CENTER,
                ),
            };
            let cell_fg = if let Some(c) = custom_cell_style.and_then(|s| s.color) {
                rgba(c, opacity)
            } else if is_act_col && !is_header {
                rgba([75, 158, 255, 255], opacity)
            } else if !report && is_header {
                header_text
            } else {
                foreground
            };
            cell_painter.text(
                position,
                alignment,
                value,
                font_for_config(config, text_size),
                cell_fg,
            );
        }
    }

    if has_footer {
        let footer_rect = Rect::from_min_max(pos2(body.min.x, table_body.max.y), body.max);
        painter.text(
            pos2(footer_rect.right() - (6.0 * scale), footer_rect.center().y),
            Align2::RIGHT_CENTER,
            format!(
                "第 {} / {} 页（共 {} 条）",
                active_page + 1,
                total_pages,
                capped_rows
            ),
            FontId::proportional((11.0 * scale).min(footer_h * 0.7).max(1.0)),
            rgba([177, 194, 212, 255], opacity),
        );
    }
}

#[derive(Clone)]
struct CloudGlyph {
    position: Pos2,
    bounds: Rect,
    text: String,
    weight: f64,
    size: f32,
    color: Color32,
    vertical: bool,
}

impl CloudGlyph {
    fn paint(&self, painter: &Painter) {
        let galley = painter.layout_no_wrap(
            self.text.clone(),
            FontId::proportional(self.size),
            self.color,
        );
        if self.vertical {
            painter.add(
                egui::epaint::TextShape::new(self.position, galley, self.color)
                    .with_angle(-std::f32::consts::FRAC_PI_2),
            );
        } else {
            painter.galley(self.position, galley, self.color);
        }
    }
}

#[derive(Clone)]
struct CloudCache {
    key: u64,
    glyphs: Arc<Vec<CloudGlyph>>,
}

fn cloud_cache_key(painter: &Painter, layer: &LayerNode, rect: Rect, scale: f32, font: f32) -> u64 {
    let mut hash = DefaultHasher::new();
    let cfg = &layer.widget_config;
    for value in [
        rect.min.x,
        rect.min.y,
        rect.max.x,
        rect.max.y,
        scale,
        font,
        layer_opacity(layer),
        cfg.cloud_padding,
    ] {
        value.to_bits().hash(&mut hash);
    }
    cfg.cloud_shape.hash(&mut hash);
    cfg.cloud_angle_mode.hash(&mut hash);
    cfg.cloud_colors.hash(&mut hash);
    painter.ctx().pixels_per_point().to_bits().hash(&mut hash);
    for word in cfg.text_words.iter().take(128) {
        word.label.hash(&mut hash);
        word.weight.to_bits().hash(&mut hash);
    }
    painter.ctx().fonts(|fonts| {
        let definitions = fonts.definitions();
        for (family, names) in &definitions.families {
            family.hash(&mut hash);
            names.hash(&mut hash);
        }
        for (name, data) in &definitions.font_data {
            name.hash(&mut hash);
            Arc::as_ptr(data).hash(&mut hash);
        }
    });
    hash.finish()
}

fn point_inside_cloud_shape(nx: f32, ny: f32, shape: &str) -> bool {
    match shape {
        "circle" => nx * nx + ny * ny <= 1.0,
        "diamond" => nx.abs() + ny.abs() <= 1.05,
        "triangle" => {
            let y01 = (ny + 1.0) * 0.5; // 0 at top, 1 at bottom
            (0.0..=1.0).contains(&y01) && nx.abs() <= y01.max(0.15)
        }
        "star" => {
            let r = (nx * nx + ny * ny).sqrt();
            let theta = ny.atan2(nx);
            let limit = 0.62 + 0.38 * (5.0 * theta).cos();
            r <= limit
        }
        "rect" => nx.abs() <= 1.0 && ny.abs() <= 1.0,
        _ => nx.abs() <= 1.0 && ny.abs() <= 1.0, // default ellipse / full box packing
    }
}

fn draw_cloud(painter: &Painter, layer: &LayerNode, rect: Rect, scale: f32, font: f32) {
    let opacity = layer_opacity(layer);
    let cfg = &layer.widget_config;
    let default_colors = [
        rgba([75, 158, 255, 255], opacity),
        rgba([61, 219, 181, 255], opacity),
        rgba([232, 176, 75, 255], opacity),
        rgba([167, 139, 250, 255], opacity),
        rgba([244, 114, 182, 255], opacity),
        rgba([103, 224, 255, 255], opacity),
        rgba([251, 146, 60, 255], opacity),
    ];
    let custom_colors: Vec<Color32> = cfg.cloud_colors.iter().map(|c| rgba(*c, opacity)).collect();
    let colors: &[Color32] = if custom_colors.is_empty() {
        &default_colors
    } else {
        &custom_colors
    };

    let pad_base = if cfg.cloud_padding > 0.0 {
        cfg.cloud_padding * scale
    } else {
        4.0 * scale
    };
    let pad = pad_base.min(rect.width().min(rect.height()) * 0.25);
    let content = rect.shrink(pad.max(0.0));
    if !content.is_positive() {
        return;
    }
    let painter = painter.with_clip_rect(painter.clip_rect().intersect(content));
    let cache_id = Id::new(("digitaltwin-text-cloud", &layer.id));
    let cache_key = cloud_cache_key(&painter, layer, content, scale, font);
    let glyphs = if let Some(cache) = painter
        .ctx()
        .data(|data| data.get_temp::<CloudCache>(cache_id))
        && cache.key == cache_key
    {
        cache.glyphs
    } else {
        let mut words: Vec<_> = cfg
            .text_words
            .iter()
            .take(128)
            .enumerate()
            .filter(|(_, word)| {
                !word.label.is_empty() && word.weight.is_finite() && word.weight > 0.0
            })
            .collect();
        words.sort_by(|(left_index, left), (right_index, right)| {
            right
                .weight
                .total_cmp(&left.weight)
                .then_with(|| left_index.cmp(right_index))
        });
        if words.is_empty() {
            painter.text(
                content.center(),
                Align2::CENTER_CENTER,
                "暂无数据",
                FontId::proportional((13.0 * scale).max(1.0)),
                rgba([144, 172, 193, 255], opacity),
            );
            return;
        }
        let maximum = words[0].1.weight;
        let max_size = (font * 1.65)
            .min(content.height() * 0.24)
            .min(40.0 * scale)
            .max(8.0 * scale);
        let min_size = (font * 0.42)
            .min(10.5 * scale)
            .max(6.5 * scale)
            .min(max_size);
        let spacing = (2.5 * scale).max(1.0);
        let center = content.center();
        let radius_x = (content.width() * 0.50).max(1.0);
        let radius_y = (content.height() * 0.50).max(1.0);
        let shape = cfg.cloud_shape.as_deref().unwrap_or("ellipse");
        let angle_mode = cfg.cloud_angle_mode.as_deref().unwrap_or("mixed");
        let mut placed = Vec::with_capacity(words.len());
        let mut built = Vec::with_capacity(words.len());
        let offsets: Vec<_> = (0..4_000)
            .filter_map(|attempt| {
                let angle = attempt as f32 * 2.399_963_1;
                let radius = (attempt as f32 / 4_000.0).sqrt() * 1.415;
                let offset = vec2(
                    radius_x * radius * angle.cos(),
                    radius_y * radius * angle.sin(),
                );
                let nx = offset.x / radius_x;
                let ny = offset.y / radius_y;
                (offset.x.abs() <= radius_x
                    && offset.y.abs() <= radius_y
                    && point_inside_cloud_shape(nx, ny, shape))
                .then_some(offset)
            })
            .collect();
        for (index, (source_index, word)) in words.into_iter().enumerate() {
            let weight = (word.weight / maximum).clamp(0.0, 1.0).powi(2) as f32;
            let size = min_size + (max_size - min_size) * weight;
            let color = colors[source_index % colors.len()];
            let mut painted = false;
            let mut previous_size = 0.0_f32;
            let vertical_first = index < 2 || index % 3 == 1;
            let orientations: &[bool] = match angle_mode {
                "horizontal" => &[false],
                _ => {
                    if vertical_first {
                        &[true, false]
                    } else {
                        &[false, true]
                    }
                }
            };
            'size_loop: for candidate_size in [
                size,
                (size * 0.72).max(min_size),
                (size * 0.48).max(min_size),
                min_size,
            ] {
                if (candidate_size - previous_size).abs() < 0.01 {
                    continue;
                }
                previous_size = candidate_size;
                let galley = painter.layout_no_wrap(
                    word.label.clone(),
                    FontId::proportional(candidate_size),
                    color,
                );
                let raw_size = galley.size();
                for &vertical in orientations {
                    let box_size = if vertical {
                        vec2(raw_size.y, raw_size.x)
                    } else {
                        raw_size
                    };
                    for offset in &offsets {
                        let candidate = Rect::from_center_size(center + *offset, box_size);
                        if !content.contains_rect(candidate) {
                            continue;
                        }
                        let expanded = candidate.expand(spacing * 0.5);
                        if placed.iter().any(|other| expanded.intersects(*other)) {
                            continue;
                        }
                        placed.push(expanded);
                        let position = if vertical {
                            pos2(candidate.min.x, candidate.max.y)
                        } else {
                            candidate.min
                        };
                        built.push(CloudGlyph {
                            position,
                            bounds: candidate,
                            text: word.label.clone(),
                            weight: word.weight,
                            size: candidate_size,
                            color,
                            vertical,
                        });
                        painted = true;
                        break 'size_loop;
                    }
                }
            }
            if !painted && index == 0 {
                let fallback_size = min_size.min(content.height() * 0.4).max(1.0);
                let fallback = painter.layout_no_wrap(
                    word.label.clone(),
                    FontId::proportional(fallback_size),
                    color,
                );
                let bounds = Rect::from_center_size(center, fallback.size());
                built.push(CloudGlyph {
                    position: bounds.min,
                    bounds,
                    text: word.label.clone(),
                    weight: word.weight,
                    size: fallback_size,
                    color,
                    vertical: false,
                });
            }
        }
        let glyphs = Arc::new(built);
        painter.ctx().data_mut(|data| {
            data.insert_temp(
                cache_id,
                CloudCache {
                    key: cache_key,
                    glyphs: Arc::clone(&glyphs),
                },
            );
        });
        glyphs
    };

    for glyph in glyphs.iter() {
        glyph.paint(&painter);
    }

    // Hover tooltip showing word & weight
    if cfg.cloud_show_tooltip
        && let Some(hover) = painter.ctx().input(|i| i.pointer.hover_pos())
        && let Some(hit) = glyphs.iter().find(|g| g.bounds.contains(hover))
    {
        let label = if hit.weight.fract().abs() < 1e-6 {
            format!("{}: {:.0}", hit.text, hit.weight)
        } else {
            format!("{}: {:.2}", hit.text, hit.weight)
        };
        let tip_font = FontId::proportional((12.0 * scale).max(9.0));
        let tip_galley = painter.layout_no_wrap(label, tip_font, Color32::WHITE);
        let tip_pad = vec2(6.0 * scale, 4.0 * scale);
        let tip_size = tip_galley.size() + tip_pad * 2.0;
        let tip_x = (hover.x + 10.0 * scale)
            .min(content.right() - tip_size.x)
            .max(content.left());
        let tip_y = (hover.y - tip_size.y - 6.0 * scale)
            .max(content.top())
            .min(content.bottom() - tip_size.y);
        let tip_rect = Rect::from_min_size(pos2(tip_x, tip_y), tip_size);
        painter.rect_filled(
            tip_rect,
            3.0 * scale,
            Color32::from_rgba_unmultiplied(15, 23, 42, 235),
        );
        painter.rect_stroke(
            tip_rect,
            3.0 * scale,
            Stroke::new(1.0, hit.color),
            StrokeKind::Inside,
        );
        painter.galley(tip_rect.min + tip_pad, tip_galley, Color32::WHITE);
    }
}

#[derive(Clone)]
struct FlipAnimState {
    prev_value: String,
    curr_value: String,
    started_at: f64,
}

fn draw_flip(painter: &Painter, layer: &LayerNode, rect: Rect, scale: f32, font: f32) {
    let opacity = layer_opacity(layer);
    let config = &layer.widget_config;
    let raw_val = config.value.as_deref().unwrap_or("");
    let formatted = format_metric_number(raw_val, config);
    let chars: Vec<char> = formatted.chars().take(64).collect();
    if chars.is_empty() {
        return;
    }

    // Track value changes for animated flip transition
    let now = painter.ctx().input(|i| i.time);
    let anim_id = Id::new(("digitaltwin-flip-anim", &layer.id));
    let dur_sec = f64::from(config.flip_anim_duration_ms.max(80)) / 1000.0;
    let (prev_chars, flip_progress): (Vec<char>, f32) =
        if config.animate && config.flip_anim_duration_ms > 0 {
            let state = painter.ctx().data_mut(|data| {
                let existing = data.get_temp::<FlipAnimState>(anim_id);
                let next = match existing {
                    Some(s) if s.curr_value == formatted => s,
                    Some(s) => FlipAnimState {
                        prev_value: s.curr_value,
                        curr_value: formatted.clone(),
                        started_at: now,
                    },
                    None => FlipAnimState {
                        prev_value: formatted.clone(),
                        curr_value: formatted.clone(),
                        started_at: now - dur_sec,
                    },
                };
                data.insert_temp(anim_id, next.clone());
                next
            });
            let elapsed = (now - state.started_at).max(0.0);
            let t = (elapsed / dur_sec).clamp(0.0, 1.0) as f32;
            if t < 1.0 {
                painter.ctx().request_repaint();
            }
            (state.prev_value.chars().take(64).collect(), t)
        } else {
            (chars.clone(), 1.0)
        };

    let height = (font * 1.3).min(rect.height() * 0.8);
    let gap = if config.flip_card_gap > 0.0 {
        (config.flip_card_gap * scale).max(0.5)
    } else {
        (2.0 * scale).max(0.5)
    };
    let unit = config.unit.as_deref().unwrap_or("");
    let unit_size = if config.unit_font_size > 0.0 {
        (config.unit_font_size * scale).clamp(1.0, height)
    } else {
        (height * 0.38).max(1.0)
    };
    let unit_font = font_for_config(config, unit_size);
    let unit_color = config
        .unit_color
        .map_or_else(|| primary_text_color(layer), |c| rgba(c, opacity));
    let unit_width = if unit.is_empty() {
        0.0
    } else {
        painter
            .layout_no_wrap(unit.to_owned(), unit_font.clone(), unit_color)
            .size()
            .x
            + gap
    };

    // Punctuation takes compact width instead of full digit card width
    let is_compact = |ch: char| matches!(ch, '.' | ',' | ':' | ' ');
    let weight_sum: f32 = chars
        .iter()
        .map(|&ch| if is_compact(ch) { 0.38 } else { 1.0 })
        .sum::<f32>()
        .max(1.0);
    let digit_space =
        (rect.width() - unit_width - gap * chars.len().saturating_sub(1) as f32).max(1.0);
    let digit_width = (height * 0.63).min((digit_space / weight_sum).max(1.0));
    let total = weight_sum * digit_width + gap * chars.len().saturating_sub(1) as f32 + unit_width;

    let mut x = match config.text_align {
        TextAlign::Left => rect.left() + (8.0 * scale).min((rect.width() - total).max(0.0)),
        TextAlign::Center => rect.center().x - total * 0.5,
        TextAlign::Right => rect.right() - total,
    };
    let card_bg = config
        .flip_card_bg
        .map_or_else(|| rgba([31, 51, 70, 255], opacity), |c| rgba(c, opacity));
    let card_border = config.flip_card_border.map(|c| rgba(c, opacity));
    let card_radius = if config.flip_card_radius > 0.0 {
        (config.flip_card_radius * scale).clamp(0.0, height * 0.5)
    } else {
        (3.0 * scale).max(1.0)
    };
    let text_color = primary_text_color(layer);
    let cy = vertical_anchor(rect, height, config.v_align.as_deref(), 0.0);

    for (idx, ch) in chars.iter().copied().enumerate() {
        let w = if is_compact(ch) {
            (digit_width * 0.38).max(1.0)
        } else {
            digit_width
        };
        let cell = Rect::from_center_size(Pos2::new(x + w * 0.5, cy), vec2(w, height));
        let changed = prev_chars.get(idx).copied() != Some(ch) && flip_progress < 1.0;

        if ch.is_ascii_digit() && config.flip_show_card {
            painter.rect_filled(cell, card_radius, card_bg);
            if let Some(border_c) = card_border {
                painter.rect_stroke(
                    cell,
                    card_radius,
                    Stroke::new((1.0 * scale).max(0.5), border_c),
                    StrokeKind::Inside,
                );
            }
            painter.line_segment(
                [
                    pos2(cell.left(), cell.center().y),
                    pos2(cell.right(), cell.center().y),
                ],
                Stroke::new((0.8 * scale).max(0.5), rgba([17, 30, 44, 255], opacity)),
            );
            // Animated mid-fold shading during flip transition
            if changed {
                let fold_t = (1.0 - (flip_progress * 2.0 - 1.0).abs()).clamp(0.0, 1.0);
                let flap_h = (cell.height() * 0.5 * (1.0 - fold_t)).max(1.0);
                let flap = if flip_progress < 0.5 {
                    Rect::from_min_max(
                        pos2(cell.left(), cell.center().y - flap_h),
                        pos2(cell.right(), cell.center().y),
                    )
                } else {
                    Rect::from_min_max(
                        pos2(cell.left(), cell.center().y),
                        pos2(cell.right(), cell.center().y + flap_h),
                    )
                };
                painter.rect_filled(
                    flap,
                    card_radius * 0.5,
                    Color32::from_rgba_unmultiplied(0, 0, 0, (fold_t * 90.0).round() as u8),
                );
            }
        }
        let shown_char = if changed && flip_progress < 0.5 {
            prev_chars.get(idx).copied().unwrap_or(ch)
        } else {
            ch
        };
        let y_offset = if changed {
            (1.0 - flip_progress) * height * 0.12 * if flip_progress < 0.5 { 1.0 } else { -1.0 }
        } else {
            0.0
        };
        painter.text(
            pos2(cell.center().x, cell.center().y + y_offset),
            Align2::CENTER_CENTER,
            shown_char,
            FontId::monospace((height * 0.72).max(1.0)),
            text_color,
        );
        x += w + gap;
    }
    if !unit.is_empty() {
        painter.text(
            pos2(x, cy),
            Align2::LEFT_CENTER,
            unit,
            unit_font,
            unit_color,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bevy_egui::egui::{self, LayerId, Shape};
    use digitaltwin_scene::{TextWord, WidgetCategory, WidgetConfig, WidgetStyle};

    fn sample(preset: &str) -> LayerNode {
        LayerNode {
            id: "text-test".into(),
            name: "测试".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Text,
            preset_id: Some(preset.into()),
            center: [0.0, 0.0, 0.0],
            size: [2.0, 1.0, 1.0],
            color: [0.4, 0.7, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle {
                font_size: 24.0,
                ..WidgetStyle::default()
            },
            widget_config: WidgetConfig {
                content: Some("中文文本\n第二行".into()),
                value: Some("123.45".into()),
                trend: Some("+50%".into()),
                text_columns: vec!["姓名".into(), "数值".into()],
                text_rows: vec![vec!["小刘".into(), "98".into()]],
                text_words: vec![TextWord {
                    label: "China".into(),
                    weight: 88.0,
                }],
                ..WidgetConfig::default()
            },
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        }
    }

    #[test]
    fn draws_every_reference_text_preset_with_the_parent_clip() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(420.0, 240.0));
        let clip = Rect::from_min_size(pos2(20.0, 20.0), vec2(180.0, 120.0));
        for preset in [
            "text-metric",
            "text-table",
            "text-report",
            "text-table-index",
            "text-change-flat",
            "text-change-up",
            "text-change-down",
            "text-single",
            "text-multiline",
            "text-word-cloud",
            "text-flip-counter",
        ] {
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            let painter = ctx
                .layer_painter(LayerId::background())
                .with_clip_rect(clip);
            draw(&painter, &sample(preset), rect, 1.0);
            let mut frame = ctx.end_pass();
            let has_text = frame
                .shapes
                .iter()
                .any(|shape| matches!(shape.shape, Shape::Text(_)));
            let is_clipped = frame
                .shapes
                .iter()
                .all(|shape| clip.contains_rect(shape.clip_rect));
            frame.textures_delta.clear();
            assert!(has_text, "{preset}");
            assert!(is_clipped, "{preset}");
        }
    }

    #[test]
    fn paints_text_at_tiny_zoom_and_includes_counter_unit() {
        let ctx = egui::Context::default();
        let screen = Rect::from_min_size(Pos2::ZERO, vec2(400.0, 240.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(screen),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        for preset in [
            "text-single",
            "text-metric",
            "text-table",
            "text-change-up",
            "text-word-cloud",
            "text-flip-counter",
        ] {
            draw(
                &painter,
                &sample(preset),
                Rect::from_min_size(Pos2::ZERO, vec2(1.0, 1.0)),
                0.01,
            );
        }
        let mut counter = sample("text-flip-counter");
        counter.widget_config.unit = Some("台".into());
        draw(&painter, &counter, screen, 1.0);
        let mut frame = ctx.end_pass();
        let has_unit = frame.shapes.iter().any(|shape| match &shape.shape {
            Shape::Text(text) => text.galley.job.text == "台",
            _ => false,
        });
        frame.textures_delta.clear();
        assert!(has_unit);
    }

    #[test]
    fn cloud_prioritizes_weight_and_avoids_overlapping_words() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(420.0, 240.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let mut layer = sample("text-word-cloud");
        layer.widget_config.title = Some(String::new());
        layer.widget_config.text_words = vec![
            TextWord {
                label: "small".into(),
                weight: 1.0,
            },
            TextWord {
                label: "large".into(),
                weight: 100.0,
            },
            TextWord {
                label: "medium".into(),
                weight: 25.0,
            },
            TextWord {
                label: "hidden".into(),
                weight: 0.0,
            },
        ];
        draw(&ctx.layer_painter(LayerId::background()), &layer, rect, 1.0);
        let mut frame = ctx.end_pass();
        let labels: Vec<_> = frame
            .shapes
            .iter()
            .filter_map(|shape| match &shape.shape {
                Shape::Text(text) => Some((&text.galley.job.text, text.visual_bounding_rect())),
                _ => None,
            })
            .collect();
        assert_eq!(
            labels
                .iter()
                .map(|(label, _)| label.as_str())
                .collect::<Vec<_>>(),
            ["large", "medium", "small"]
        );
        for (index, (_, bounds)) in labels.iter().enumerate() {
            assert!(rect.contains_rect(*bounds));
            assert!(
                labels[index + 1..]
                    .iter()
                    .all(|(_, other)| !bounds.intersects(*other))
            );
        }
        frame.textures_delta.clear();
    }

    #[test]
    fn cloud_uses_the_available_width_for_many_words() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(420.0, 260.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let mut layer = sample("text-word-cloud");
        layer.widget_config.text_words = [
            "India",
            "China",
            "United States",
            "Indonesia",
            "Brazil",
            "Nigeria",
            "Pakistan",
            "Bangladesh",
            "Russia",
            "Mexico",
            "Japan",
            "Ethiopia",
            "Philippines",
            "Egypt",
            "Vietnam",
            "Germany",
            "Turkey",
            "Iran",
            "Thailand",
            "France",
        ]
        .iter()
        .enumerate()
        .map(|(index, label)| TextWord {
            label: (*label).into(),
            weight: (100 - index * 4) as f64,
        })
        .collect();
        draw(&ctx.layer_painter(LayerId::background()), &layer, rect, 1.0);
        let mut frame = ctx.end_pass();
        let count = frame
            .shapes
            .iter()
            .filter(|shape| matches!(shape.shape, Shape::Text(_)))
            .count();
        frame.textures_delta.clear();
        assert!(count >= 8, "only {count} words fit in the cloud");
    }

    #[test]
    fn cloud_packs_thirty_plus_mixed_horizontal_and_vertical_words_in_452x203() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(452.0, 203.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let mut layer = sample("text-word-cloud");
        layer.widget_config.title = Some(String::new());
        layer.widget_config.text_words = (0..45)
            .map(|i| TextWord {
                label: format!("词条{i}"),
                weight: 100.0 - (i as f64) * 1.8,
            })
            .collect();
        draw(&ctx.layer_painter(LayerId::background()), &layer, rect, 1.0);
        let mut frame = ctx.end_pass();
        let shapes: Vec<_> = frame
            .shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) => Some((t.angle, t.visual_bounding_rect())),
                _ => None,
            })
            .collect();
        frame.textures_delta.clear();

        assert!(
            shapes.len() >= 30,
            "expected at least 30 packed words in 452x203, got {}",
            shapes.len()
        );
        assert!(
            shapes.iter().any(|(a, _)| a.abs() > 0.5),
            "expected vertical rotated words"
        );
        assert!(
            shapes.iter().any(|(a, _)| a.abs() < 0.01),
            "expected horizontal words"
        );
        for (idx, (_, bounds)) in shapes.iter().enumerate() {
            assert!(
                rect.contains_rect(*bounds),
                "word {idx} bounds {bounds:?} escaped {rect:?}"
            );
            assert!(
                shapes[idx + 1..]
                    .iter()
                    .all(|(_, other)| !bounds.intersects(*other)),
                "word {idx} overlapped another word"
            );
        }
    }

    #[test]
    fn cloud_reuses_layout_until_its_data_or_size_changes() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(420.0, 260.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        let mut layer = sample("text-word-cloud");
        let id = Id::new(("digitaltwin-text-cloud", &layer.id));
        draw(&painter, &layer, rect, 1.0);
        let first = ctx
            .data(|data| data.get_temp::<CloudCache>(id))
            .expect("cloud cache");
        draw(&painter, &layer, rect, 1.0);
        let reused = ctx
            .data(|data| data.get_temp::<CloudCache>(id))
            .expect("reused cache");
        layer.widget_config.text_words[0].label = "新词".into();
        draw(&painter, &layer, rect, 1.0);
        let changed = ctx
            .data(|data| data.get_temp::<CloudCache>(id))
            .expect("updated cache");
        draw(&painter, &layer, rect.shrink(10.0), 1.0);
        let resized = ctx
            .data(|data| data.get_temp::<CloudCache>(id))
            .expect("resized cache");
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        assert!(Arc::ptr_eq(&first.glyphs, &reused.glyphs));
        assert!(!Arc::ptr_eq(&first.glyphs, &changed.glyphs));
        assert!(!Arc::ptr_eq(&changed.glyphs, &resized.glyphs));
    }

    #[test]
    fn table_title_and_rows_use_reference_spacing() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(420.0, 240.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let mut layer = sample("text-table");
        layer.widget_config.title = Some("测试标题".into());
        draw(&ctx.layer_painter(LayerId::background()), &layer, rect, 1.0);
        let mut frame = ctx.end_pass();
        let text_y = |label: &str| {
            frame.shapes.iter().find_map(|shape| match &shape.shape {
                Shape::Text(text) if text.galley.job.text == label => Some(text.pos.y),
                _ => None,
            })
        };
        let title = text_y("测试标题").expect("table title");
        let heading = text_y("姓名").expect("table heading");
        let row = text_y("小刘").expect("table row");
        assert!(title < heading);
        assert!((row - heading - 30.0).abs() < 0.1);
        frame.textures_delta.clear();
    }

    #[test]
    fn text_metric_respects_transparent_panel_and_opacity() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(240.0, 120.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let mut layer = sample("text-metric");
        layer.widget_config.title = Some("负载".into());
        layer.style.opacity = 0.5;
        layer.style.panel_background = Some([0, 0, 0, 0]);
        layer.style.border_width = 2.0;
        layer.style.border_color = Some([100, 200, 255, 200]);

        draw(&ctx.layer_painter(LayerId::background()), &layer, rect, 1.0);
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();

        assert!(
            !frame
                .shapes
                .iter()
                .any(|s| matches!(&s.shape, Shape::Rect(r) if r.fill.a() > 0)),
            "transparent text-metric must not paint a background fill"
        );
        assert!(frame.shapes.iter().any(|s| matches!(
            &s.shape,
            Shape::Rect(r) if r.stroke.width == 2.0 && r.stroke.color.a() == 100
        )));
        let text_alphas: Vec<u8> = frame
            .shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) => Some(t.galley.job.sections[0].format.color.a()),
                _ => None,
            })
            .collect();
        assert_eq!(text_alphas.len(), 2);
        assert!(text_alphas.iter().all(|&a| a == 128));
    }

    #[test]
    fn transparent_table_renders_subtle_header_and_grid_tints_with_opacity() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(420.0, 240.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let mut layer = sample("text-table");
        layer.style.opacity = 0.5;
        layer.style.panel_background = Some([0, 0, 0, 0]);
        layer.widget_config.text_rows = vec![
            vec!["小刘".into(), "98".into()],
            vec!["小张".into(), "92".into()],
        ];

        draw(&ctx.layer_painter(LayerId::background()), &layer, rect, 1.0);
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();

        assert!(
            !frame
                .shapes
                .iter()
                .any(|s| matches!(&s.shape, Shape::Rect(r) if r.rect == rect && r.fill.a() > 0)),
            "transparent table must not paint full-panel background fill"
        );
        let header_fills: Vec<u8> = frame
            .shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Rect(r) if r.fill.a() > 0 => Some(r.fill.a()),
                _ => None,
            })
            .collect();
        assert!(!header_fills.is_empty());
        assert!(header_fills.iter().all(|&a| a < 128));

        let grid_alphas: Vec<u8> = frame
            .shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::LineSegment { stroke, .. } => Some(stroke.color.a()),
                _ => None,
            })
            .collect();
        assert!(!grid_alphas.is_empty());
        assert!(grid_alphas.iter().all(|&a| a > 0 && a < 128));

        assert!(frame.shapes.iter().any(|s| matches!(
            &s.shape,
            Shape::Text(t) if t.galley.job.sections[0].format.color.a() == 128
        )));
    }

    #[test]
    fn table_active_row_uses_custom_selection_highlight_color() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(pos2(0.0, 0.0), vec2(400.0, 200.0));
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let mut layer = sample("text-table");
        layer.widget_config.text_columns = vec!["姓名".into(), "数值".into()];
        layer.widget_config.text_rows = vec![
            vec!["小刘".into(), "98".into()],
            vec!["小张".into(), "92".into()],
        ];
        layer.widget_config.table_active_row = 1;
        layer.widget_config.selection_highlight_color = Some([244, 63, 94, 255]);

        draw(&ctx.layer_painter(LayerId::background()), &layer, rect, 1.0);
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();

        let has_custom_accent = frame.shapes.iter().any(|s| {
            matches!(
                &s.shape,
                Shape::Rect(r) if r.fill == Color32::from_rgba_unmultiplied(244, 63, 94, 255)
            )
        });
        let has_custom_row_fill = frame.shapes.iter().any(|s| {
            matches!(
                &s.shape,
                Shape::Rect(r) if r.fill == Color32::from_rgba_unmultiplied(244, 63, 94, 96)
            )
        });
        assert!(
            has_custom_accent,
            "active row accent bar must use custom selection_highlight_color"
        );
        assert!(
            has_custom_row_fill,
            "active row fill must use custom selection_highlight_color"
        );
    }
}
