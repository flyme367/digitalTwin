//! Bevy/egui painting for text, table, trend, cloud, and counter widgets.

use std::{
    collections::hash_map::DefaultHasher,
    hash::{Hash, Hasher},
    sync::Arc,
};

use bevy_egui::egui::{
    Align2, Color32, FontId, Id, Painter, Pos2, Rect, Stroke, StrokeKind, pos2, vec2,
};
use digitaltwin_scene::{LayerNode, TextAlign};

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

fn fill(painter: &Painter, rect: Rect, layer: &LayerNode, scale: f32, fallback: Color32) {
    let opacity = layer_opacity(layer);
    let radius = (layer.style.border_radius * scale)
        .clamp(0.0, (rect.width().min(rect.height()) * 0.5).max(0.0));
    let effective_fallback = if layer.style.panel_background_media_key.is_some() {
        Color32::TRANSPARENT
    } else {
        fallback
    };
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
    let width = (layer.style.border_width * scale).clamp(0.0, 24.0);
    if width > 0.0 {
        painter.rect_stroke(
            rect,
            radius,
            Stroke::new(
                width,
                layer
                    .style
                    .border_color
                    .map_or_else(|| accent(layer), |value| rgba(value, opacity)),
            ),
            StrokeKind::Inside,
        );
    }
}

fn horizontal(rect: Rect, align: TextAlign, padding: f32) -> (f32, Align2) {
    match align {
        TextAlign::Left => (rect.left() + padding, Align2::LEFT_CENTER),
        TextAlign::Center => (rect.center().x, Align2::CENTER_CENTER),
        TextAlign::Right => (rect.right() - padding, Align2::RIGHT_CENTER),
    }
}

fn body_below_title(painter: &Painter, layer: &LayerNode, rect: Rect, font: f32, pad: f32) -> Rect {
    let title = layer.widget_config.title.as_deref().unwrap_or("");
    if title.is_empty() {
        return rect;
    }
    let height = (font * 0.6 + pad * 2.0).min(rect.height() * 0.4);
    let (x, align) = horizontal(rect, layer.widget_config.text_align, pad);
    painter.text(
        pos2(x, rect.top() + height * 0.5),
        align,
        title,
        FontId::proportional((font * 0.6).min(height * 0.8).max(1.0)),
        accent(layer),
    );
    Rect::from_min_max(pos2(rect.left(), rect.top() + height), rect.max)
}

/// Paint a text preset within the containing canvas layer's clip and opacity.
pub fn draw(painter: &Painter, layer: &LayerNode, rect: Rect, scale: f32) {
    if !rect.is_positive() {
        return;
    }
    let painter = painter.with_clip_rect(painter.clip_rect().intersect(rect));
    let preset = layer.preset_id.as_deref().unwrap_or("");
    let config = &layer.widget_config;
    let color = accent(layer);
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
            if preset == "text-multiline" {
                let galley = painter.layout(
                    content.to_owned(),
                    FontId::proportional(font),
                    color,
                    (rect.width() - pad * 2.0).max(1.0),
                );
                let width = galley.size().x;
                let x = match config.text_align {
                    TextAlign::Left => rect.left() + pad,
                    TextAlign::Center => rect.center().x - width * 0.5,
                    TextAlign::Right => rect.right() - pad - width,
                };
                painter.galley(
                    pos2(x, rect.center().y - galley.size().y * 0.5),
                    galley,
                    color,
                );
            } else {
                let (x, alignment) = horizontal(rect, config.text_align, pad);
                painter.text(
                    pos2(x, rect.center().y),
                    alignment,
                    content,
                    FontId::proportional(font),
                    color,
                );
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
            let body = body_below_title(&painter, layer, rect, font, pad);
            let (x, alignment) = horizontal(body, config.text_align, pad);
            let value = config.value.as_deref().unwrap_or("");
            let unit = config.unit.as_deref().unwrap_or("");
            let display = if unit.is_empty() {
                value.to_owned()
            } else {
                format!("{value} {unit}")
            };
            painter.text(
                pos2(x, body.center().y),
                alignment,
                display,
                FontId::proportional(font),
                color,
            );
        }
        "text-table" | "text-table-index" | "text-report" => {
            draw_table(&painter, layer, rect, scale, font)
        }
        "text-change-flat" | "text-change-up" | "text-change-down" => {
            fill(&painter, rect, layer, scale, Color32::TRANSPARENT);
            let rect = body_below_title(&painter, layer, rect, font, pad);
            let opacity = layer_opacity(layer);
            let trend = config.trend.as_deref().unwrap_or("0%").trim();
            let (mark, tint) = if trend.starts_with('-') {
                ("↓", rgba([248, 113, 113, 255], opacity))
            } else if trend.starts_with('+')
                || trend.trim_end_matches('%').parse::<f64>().unwrap_or(0.0) != 0.0
            {
                ("↑", rgba([52, 211, 153, 255], opacity))
            } else {
                ("—", rgba([177, 194, 212, 255], opacity))
            };
            let change = trend.trim_start_matches(['+', '-']);
            let center_y = if config.text_show_value {
                rect.top() + rect.height() * 0.65
            } else {
                rect.center().y
            };
            painter.text(
                pos2(rect.center().x, center_y),
                Align2::CENTER_CENTER,
                format!("{mark}{change}"),
                FontId::proportional(font.min(rect.height() * 0.6)),
                tint,
            );
            if config.text_show_value {
                let value = config.value.as_deref().unwrap_or("");
                let unit = config.unit.as_deref().unwrap_or("");
                painter.text(
                    pos2(rect.center().x, rect.top() + rect.height() * 0.25),
                    Align2::CENTER_CENTER,
                    format!("{value}{unit}"),
                    FontId::proportional((font * 0.65).min(rect.height() * 0.25)),
                    color,
                );
            }
        }
        "text-word-cloud" => {
            fill(&painter, rect, layer, scale, Color32::TRANSPARENT);
            let body = body_below_title(&painter, layer, rect, font, pad);
            draw_cloud(&painter, layer, body, scale, font);
        }
        "text-flip-counter" => {
            fill(&painter, rect, layer, scale, Color32::TRANSPARENT);
            let body = body_below_title(&painter, layer, rect, font, pad);
            draw_flip(&painter, layer, body, scale, font);
        }
        _ => {}
    }
}

fn draw_table(painter: &Painter, layer: &LayerNode, rect: Rect, scale: f32, font: f32) {
    let config = &layer.widget_config;
    let report = layer.preset_id.as_deref() == Some("text-report");
    let indexed = report || layer.preset_id.as_deref() == Some("text-table-index");
    let headings = &config.text_columns;
    let rows = &config.text_rows;
    let count = headings.len().min(32) + usize::from(indexed);
    if count == 0 {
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
    let header = if report {
        if transparent_panel {
            rgba([230, 244, 224, 90], opacity)
        } else {
            rgba([230, 244, 224, 255], opacity)
        }
    } else if transparent_panel {
        rgba([44, 107, 178, 64], opacity)
    } else {
        rgba([44, 107, 178, 255], opacity)
    };
    let even_row_fill = if transparent_panel {
        rgba([44, 107, 178, 24], opacity)
    } else {
        rgba([25, 47, 69, 255], opacity)
    };
    let foreground = if report {
        rgba([50, 60, 63, 255], opacity)
    } else {
        rgba([226, 239, 251, 255], opacity)
    };
    let header_text = rgba([255, 255, 255, 255], opacity);
    let grid = if report {
        if transparent_panel {
            rgba([195, 201, 194, 128], opacity)
        } else {
            rgba([195, 201, 194, 255], opacity)
        }
    } else if transparent_panel {
        rgba([148, 196, 240, 64], opacity)
    } else {
        rgba([58, 83, 109, 255], opacity)
    };
    let padding = vec2(
        (14.0 * scale).min(rect.width() / 8.0),
        (12.0 * scale).min(rect.height() / 8.0),
    );
    let body = rect.shrink2(padding);
    let body = if report {
        body
    } else {
        body_below_title(painter, layer, body, font, (3.0 * scale).max(0.0))
    };
    if !body.is_positive() {
        return;
    }
    let height = if report {
        body.height() / (rows.len().min(128) + 1) as f32
    } else {
        (30.0 * scale).max(1.0)
    };
    let width = body.width() / count as f32;
    let text_size = if report {
        font * 0.7
    } else {
        font * (13.0 / 18.0)
    }
    .min(height * 0.8)
    .max(1.0);
    let stroke = Stroke::new((0.8 * scale).max(0.5), grid);
    for row_index in 0..=rows.len().min(128) {
        if body.top() + row_index as f32 * height >= body.bottom() {
            break;
        }
        for column_index in 0..count {
            let cell = Rect::from_min_size(
                pos2(
                    body.left() + column_index as f32 * width,
                    body.top() + row_index as f32 * height,
                ),
                vec2(width, height),
            );
            let visible_cell = cell.intersect(body).intersect(painter.clip_rect());
            if !visible_cell.is_positive() {
                continue;
            }
            let cell_painter = painter.with_clip_rect(visible_cell);
            if row_index == 0 || report && column_index == 0 {
                cell_painter.rect_filled(cell, 0.0, header);
            } else if !report && row_index % 2 == 0 {
                cell_painter.rect_filled(cell, 0.0, even_row_fill);
            }
            if report {
                cell_painter.rect_stroke(cell, 0.0, stroke, StrokeKind::Inside);
            } else {
                cell_painter.line_segment([cell.left_bottom(), cell.right_bottom()], stroke);
            }
            let value = if indexed && column_index == 0 {
                if row_index == 0 {
                    if report {
                        String::new()
                    } else {
                        "序号".to_owned()
                    }
                } else {
                    row_index.to_string()
                }
            } else {
                let col = column_index - usize::from(indexed);
                if row_index == 0 {
                    headings.get(col).cloned().unwrap_or_default()
                } else {
                    rows.get(row_index - 1)
                        .and_then(|row| row.get(col))
                        .cloned()
                        .unwrap_or_default()
                }
            };
            let (position, alignment) = if report {
                (cell.center(), Align2::CENTER_CENTER)
            } else {
                (
                    pos2(
                        cell.left() + (8.0 * scale).min(width * 0.1),
                        cell.center().y,
                    ),
                    Align2::LEFT_CENTER,
                )
            };
            cell_painter.text(
                position,
                alignment,
                value,
                FontId::proportional(text_size),
                if !report && row_index == 0 {
                    header_text
                } else {
                    foreground
                },
            );
        }
    }
}

#[derive(Clone)]
struct CloudGlyph {
    position: Pos2,
    text: String,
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
    for value in [
        rect.min.x,
        rect.min.y,
        rect.max.x,
        rect.max.y,
        scale,
        font,
        layer_opacity(layer),
    ] {
        value.to_bits().hash(&mut hash);
    }
    painter.ctx().pixels_per_point().to_bits().hash(&mut hash);
    for word in layer.widget_config.text_words.iter().take(128) {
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

fn draw_cloud(painter: &Painter, layer: &LayerNode, rect: Rect, scale: f32, font: f32) {
    let opacity = layer_opacity(layer);
    let colors = [
        rgba([75, 158, 255, 255], opacity),
        rgba([61, 219, 181, 255], opacity),
        rgba([232, 176, 75, 255], opacity),
        rgba([167, 139, 250, 255], opacity),
        rgba([244, 114, 182, 255], opacity),
        rgba([103, 224, 255, 255], opacity),
        rgba([251, 146, 60, 255], opacity),
    ];
    let pad = (4.0 * scale).min(rect.width().min(rect.height()) * 0.1);
    let content = rect.shrink(pad.max(0.0));
    if !content.is_positive() {
        return;
    }
    let painter = painter.with_clip_rect(painter.clip_rect().intersect(content));
    let cache_id = Id::new(("digitaltwin-text-cloud", &layer.id));
    let cache_key = cloud_cache_key(&painter, layer, content, scale, font);
    if let Some(cache) = painter
        .ctx()
        .data(|data| data.get_temp::<CloudCache>(cache_id))
        && cache.key == cache_key
    {
        for glyph in cache.glyphs.iter() {
            glyph.paint(&painter);
        }
        return;
    }
    let mut words: Vec<_> = layer
        .widget_config
        .text_words
        .iter()
        .take(128)
        .enumerate()
        .filter(|(_, word)| !word.label.is_empty() && word.weight.is_finite() && word.weight > 0.0)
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
    let mut placed = Vec::with_capacity(words.len());
    let mut glyphs = Vec::with_capacity(words.len());
    let offsets: Vec<_> = (0..4_000)
        .filter_map(|attempt| {
            let angle = attempt as f32 * 2.399_963_1;
            let radius = (attempt as f32 / 4_000.0).sqrt() * 1.415;
            let offset = vec2(
                radius_x * radius * angle.cos(),
                radius_y * radius * angle.sin(),
            );
            (offset.x.abs() <= radius_x && offset.y.abs() <= radius_y).then_some(offset)
        })
        .collect();
    for (index, (source_index, word)) in words.into_iter().enumerate() {
        let weight = (word.weight / maximum).clamp(0.0, 1.0).powi(2) as f32;
        let size = min_size + (max_size - min_size) * weight;
        let color = colors[source_index % colors.len()];
        let mut painted = false;
        let mut previous_size = 0.0_f32;
        let vertical_first = index < 2 || index % 3 == 1;
        let orientations = [vertical_first, !vertical_first];
        // Prefer the weight-derived size and primary orientation, trying alternate orientation before shrinking.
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
            for vertical in orientations {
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
                    // Rotating a (w, h) galley by -PI/2 around (min.x, max.y) maps it inside candidate (width=h, height=w).
                    let position = if vertical {
                        pos2(candidate.min.x, candidate.max.y)
                    } else {
                        candidate.min
                    };
                    glyphs.push(CloudGlyph {
                        position,
                        text: word.label.clone(),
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
            glyphs.push(CloudGlyph {
                position: Rect::from_center_size(center, fallback.size()).min,
                text: word.label.clone(),
                size: fallback_size,
                color,
                vertical: false,
            });
        }
    }
    let glyphs = Arc::new(glyphs);
    for glyph in glyphs.iter() {
        glyph.paint(&painter);
    }
    painter.ctx().data_mut(|data| {
        data.insert_temp(
            cache_id,
            CloudCache {
                key: cache_key,
                glyphs,
            },
        );
    });
}

fn draw_flip(painter: &Painter, layer: &LayerNode, rect: Rect, scale: f32, font: f32) {
    let opacity = layer_opacity(layer);
    let value = layer.widget_config.value.as_deref().unwrap_or("");
    let chars: Vec<char> = value.chars().take(64).collect();
    if chars.is_empty() {
        return;
    }
    let height = (font * 1.3).min(rect.height() * 0.8);
    let gap = (2.0 * scale).max(0.5);
    let unit = layer.widget_config.unit.as_deref().unwrap_or("");
    let unit_font = FontId::proportional((height * 0.38).max(1.0));
    let unit_width = if unit.is_empty() {
        0.0
    } else {
        painter
            .layout_no_wrap(unit.to_owned(), unit_font.clone(), accent(layer))
            .size()
            .x
            + gap
    };
    let digit_space = (rect.width() - unit_width).max(1.0);
    let width = (height * 0.63).min((digit_space / chars.len() as f32 - gap).max(1.0));
    let total = chars.len() as f32 * (width + gap) - gap + unit_width;
    let mut x = match layer.widget_config.text_align {
        TextAlign::Left => rect.left() + (8.0 * scale).min((rect.width() - total).max(0.0)),
        TextAlign::Center => rect.center().x - total * 0.5,
        TextAlign::Right => rect.right() - total,
    };
    for ch in chars {
        let cell = Rect::from_center_size(
            Pos2::new(x + width * 0.5, rect.center().y),
            vec2(width, height),
        );
        if ch.is_ascii_digit() {
            painter.rect_filled(
                cell,
                (3.0 * scale).max(1.0),
                rgba([31, 51, 70, 255], opacity),
            );
            painter.line_segment(
                [
                    pos2(cell.left(), cell.center().y),
                    pos2(cell.right(), cell.center().y),
                ],
                Stroke::new((0.8 * scale).max(0.5), rgba([17, 30, 44, 255], opacity)),
            );
        }
        painter.text(
            cell.center(),
            Align2::CENTER_CENTER,
            ch,
            FontId::monospace((height * 0.72).max(1.0)),
            accent(layer),
        );
        x += width + gap;
    }
    if !unit.is_empty() {
        painter.text(
            pos2(x, rect.center().y),
            Align2::LEFT_CENTER,
            unit,
            unit_font,
            accent(layer),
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
}
