//! Native egui vector rendering for all Shanhaibi dashboard widget presets and interactive controls.

use std::f32::consts::TAU;

use rustc_hash::FxHashMap;

use digitaltwin_media::BorderStyle as MediaBorderStyle;
use digitaltwin_scene::{
    BackgroundFillMode, LayerNode, TextAlign, WidgetBorderStyle, WidgetCategory,
};
use egui::{
    Align2, Color32, FontId, Painter, Pos2, Rect, Shape, Stroke, StrokeKind, TextureId, Vec2,
    epaint::CubicBezierShape, pos2, vec2,
};

use crate::{
    RenderContextData, WidgetClickFeedback,
    artboard::{rgba_to_color32, unit_rgb_to_color32},
};

/// Draws a single layer's widget content inside `rect`.
#[allow(clippy::too_many_arguments)]
pub fn draw_layer_widget(
    painter: &Painter,
    unclipped: &Painter,
    layer: &LayerNode,
    rect: Rect,
    scale: f32,
    alpha: f32,
    allow_interact: bool,
    data: &mut RenderContextData<'_>,
) {
    draw_layer_widget_with_blur_mode(
        painter,
        unclipped,
        layer,
        rect,
        scale,
        alpha,
        allow_interact,
        false,
        data,
    );
}

/// Draws a single layer's widget content inside `rect`, optionally skipping the opaque
/// frosted-overlay fallback when the WebGPU foreground backdrop-blur render pass already
/// blurred the real underlying composited texture behind this layer.
#[allow(clippy::too_many_arguments)]
pub fn draw_layer_widget_with_blur_mode(
    painter: &Painter,
    unclipped: &Painter,
    layer: &LayerNode,
    rect: Rect,
    scale: f32,
    alpha: f32,
    allow_interact: bool,
    skip_panel_blur_fallback: bool,
    data: &mut RenderContextData<'_>,
) {
    let accent = unit_rgb_to_color32(layer.color, alpha);
    let corner = (layer.style.border_radius * scale)
        .clamp(0.0, (rect.width().min(rect.height()) * 0.5).max(0.0));
    let border_w = (layer.style.border_width * scale).clamp(0.0, 24.0);
    let border_col = layer
        .style
        .border_color
        .map(|rgba| rgba_to_color32(rgba, alpha))
        .unwrap_or_else(|| Color32::from_rgba_unmultiplied(255, 255, 255, (30.0 * alpha) as u8));

    if layer.has_chart {
        let chart_border = layer.style.border_color.map_or_else(
            || Color32::from_white_alpha(30),
            |rgba| rgba_to_color32(rgba, 1.0),
        );
        if let Some(chart) = data.charts.get(&layer.id) {
            draw_widget_panel_bg_ex(
                painter,
                rect,
                corner,
                scale,
                1.0,
                layer,
                data.textures,
                skip_panel_blur_fallback,
            );
            let hover = allow_interact || data.editor_hovered_layer == Some(layer.id.as_str());
            let press = data
                .pointer_press
                .filter(|(id, _)| allow_interact && *id == layer.id);
            let interaction = data.chart_interactions.entry(layer.id.clone()).or_default();
            let elapsed = interaction.animation_elapsed(chart, data.elapsed_sec);
            let rotation = egui::emath::Rot2::from_angle(-layer.style.rotation_deg.to_radians());
            let local = |point| rect.center() + rotation * (point - rect.center());
            digitaltwin_charts::paint::draw_interactive(
                painter,
                chart,
                rect,
                digitaltwin_charts::paint::ChartPointer {
                    position: if hover { data.pointer.map(local) } else { None },
                    origin: press.map(|(_, origin)| local(origin)),
                    pressed: allow_interact && data.clicked,
                    held: press.is_some(),
                },
                interaction,
                digitaltwin_charts::paint::ChartTime {
                    elapsed,
                    unix_seconds: data.unix_time_sec,
                },
                Some(data.textures),
            );
        } else {
            let accent = unit_rgb_to_color32(layer.color, 1.0);
            draw_panel_chrome(
                painter,
                rect,
                corner,
                scale,
                border_w.max(1.0),
                chart_border,
                accent,
                1.0,
                layer,
                data.textures,
            );
            draw_bar_preview(painter, rect.shrink((8.0 * scale).max(4.0)), accent, 1.0);
        }
        if border_w > 0.0 {
            draw_widget_border(
                painter,
                rect,
                corner,
                border_w,
                chart_border,
                layer.style.border_style,
            );
        }
        return;
    }

    // Typed `DTMD` media widgets (image / video / carousel / carousel-video / audio).
    if let Some(media) = data.media.get(&layer.id) {
        let draw_rect =
            foreshorten_3d_rect(rect, layer.style.rotate_x_deg, layer.style.rotate_y_deg);
        let draw_corner = corner.min((draw_rect.width().min(draw_rect.height()) * 0.5).max(0.0));
        if media.show_background {
            draw_panel_fill(painter, draw_rect, draw_corner, alpha, layer, None);
        }
        let default_runtime = digitaltwin_media::MediaRuntime::default();
        let mut runtime = data
            .media_runtimes
            .get(&layer.id)
            .copied()
            .unwrap_or(default_runtime);
        // 预览态滚轮缩放/拖拽漫游：媒体视图状态覆盖运行时缩放/平移
        let view = data.media_views.get(&layer.id).copied().unwrap_or_default();
        if media.allow_zoom {
            runtime.zoom = view.zoom.max(1.0);
            runtime.pan_x = view.pan_x;
            runtime.pan_y = view.pan_y;
        }
        let effective_border_w = if media.show_border { border_w } else { 0.0 };
        let clip_r = draw_rect.shrink(effective_border_w);
        let clip_radius = (draw_corner - effective_border_w).max(0.0);
        let interactive = allow_interact && !layer.widget_config.mouse_through;
        let rotation = egui::emath::Rot2::from_angle(-layer.style.rotation_deg.to_radians());
        let local = |point: Pos2| draw_rect.center() + rotation * (point - draw_rect.center());
        let local_pointer = data.pointer.map(local);
        let hovered = !layer.widget_config.mouse_through
            && local_pointer.is_some_and(|p| {
                draw_rect.contains(p)
                    || digitaltwin_media::paint::hit_test_outside_controls(
                        media, draw_rect, scale, p,
                    )
            });
        let command = digitaltwin_media::paint::draw(
            painter,
            unclipped,
            &layer.id,
            media,
            &runtime,
            data.media_views.entry(layer.id.clone()).or_default(),
            draw_rect,
            clip_r,
            clip_radius,
            scale,
            alpha,
            allow_interact,
            hovered,
            data.textures,
            digitaltwin_media::paint::MediaPointer {
                position: local_pointer,
                clicked: interactive && data.clicked,
                primary_down: interactive && data.primary_down,
            },
            data.elapsed_sec * 1000.0,
        );
        if let Some(cmd) = command {
            data.widget_events.push(WidgetClickFeedback {
                layer_id: layer.id.clone(),
                kind: "media".into(),
                value: cmd.to_value(),
            });
        }
        let buttons_painter = if media.kind == digitaltwin_media::MediaKind::Carousel
            && media.button_position == digitaltwin_media::ButtonPosition::Outside
        {
            unclipped
        } else {
            painter
        };
        digitaltwin_media::paint::draw_buttons(
            buttons_painter,
            &layer.id,
            media,
            &runtime,
            draw_rect,
            scale,
            alpha,
            hovered,
            data.textures,
        );
        if media.show_border && border_w > 0.0 {
            digitaltwin_media::paint::draw_media_border(
                painter,
                draw_rect,
                draw_corner,
                border_w,
                border_col,
                media.border_style,
            );
        }
        if !data.kits.contains_key(&layer.id) {
            return;
        }
    }

    // Typed `DTKT` kit widgets (panels / popups / cards / buttons / tables / weather / lists / main visual).
    if let Some(kit) = data.kits.get(&layer.id) {
        let is_scene3d_kit = kit.kind == digitaltwin_kits::KitKind::Scene3D;
        let rotation = egui::emath::Rot2::from_angle(-layer.style.rotation_deg.to_radians());
        let local = |point: Pos2| rect.center() + rotation * (point - rect.center());
        let pointer = allow_interact.then(|| digitaltwin_kits::paint::KitPointer {
            position: data.pointer.map(local),
            clicked: data.clicked,
        });
        if let Some(value) = digitaltwin_kits::paint::draw_with_time(
            unclipped,
            kit,
            rect,
            scale,
            alpha,
            data.textures,
            pointer,
            data.elapsed_sec,
        ) {
            data.widget_events.push(WidgetClickFeedback {
                layer_id: layer.id.clone(),
                kind: "kit".into(),
                value,
            });
        }
        if is_scene3d_kit && layer.widget_config.should_load {
            let font_base = (layer.style.font_size * scale).clamp(8.0, 72.0);
            draw_whaletwin_overlay(
                unclipped,
                rect,
                scale,
                alpha,
                accent,
                corner,
                border_w,
                border_col,
                font_base,
                !allow_interact,
                layer,
                data.textures,
            );
        }
        return;
    }

    if layer.is_whaletwin() {
        let font_base = (layer.style.font_size * scale).clamp(8.0, 72.0);
        draw_whaletwin_overlay(
            painter,
            rect,
            scale,
            alpha,
            accent,
            corner,
            border_w,
            border_col,
            font_base,
            !allow_interact,
            layer,
            data.textures,
        );
        return;
    }

    // Plain uncategorized shape/rectangle (legacy templates).
    if layer.category == WidgetCategory::Shape && layer.preset_id.is_none() {
        draw_panel_fill(painter, rect, corner, alpha, layer, Some(accent));
        draw_widget_panel_media_bg(
            painter,
            rect,
            corner,
            scale,
            alpha,
            layer,
            data.textures,
            skip_panel_blur_fallback,
        );
        if border_w > 0.0 {
            draw_widget_border(
                painter,
                rect,
                corner,
                border_w,
                border_col,
                layer.style.border_style,
            );
        }
        return;
    }

    let preset = layer.preset_id.as_deref().unwrap_or("");
    let font_base = (layer.style.font_size * scale).clamp(8.0, 72.0);
    let time = if layer.widget_config.animate {
        data.elapsed_sec as f32
    } else {
        0.0
    };

    match (layer.category, preset) {
        (WidgetCategory::Text, text_preset) if crate::text::supports(text_preset) => {
            draw_widget_panel_media_bg(
                painter,
                rect,
                corner,
                scale,
                alpha,
                layer,
                data.textures,
                skip_panel_blur_fallback,
            );
            crate::text::draw(painter, layer, rect, scale);
        }
        (WidgetCategory::Text, "text-title") => {
            draw_title_widget(
                painter,
                rect,
                scale,
                alpha,
                accent,
                font_base,
                layer,
                data.textures,
                skip_panel_blur_fallback,
            );
        }
        (WidgetCategory::Text, "text-kpi") => {
            draw_kpi_widget(
                painter,
                rect,
                scale,
                alpha,
                accent,
                corner,
                border_w,
                border_col,
                font_base,
                layer,
                data.textures,
            );
        }
        (WidgetCategory::Text, "text-marquee") => {
            draw_marquee_widget(
                painter, rect, scale, alpha, accent, corner, font_base, time, layer,
            );
        }
        (WidgetCategory::Text, "text-clock") => {
            draw_clock_widget(
                painter,
                rect,
                scale,
                alpha,
                accent,
                corner,
                font_base,
                data.unix_time_sec,
                layer,
            );
        }
        (WidgetCategory::Text, _) => {
            draw_kpi_widget(
                painter,
                rect,
                scale,
                alpha,
                accent,
                corner,
                border_w,
                border_col,
                font_base,
                layer,
                data.textures,
            );
        }

        (WidgetCategory::Media, "media-video") => {
            draw_video_widget(
                painter, rect, scale, alpha, accent, corner, font_base, time, layer,
            );
        }
        (WidgetCategory::Media, "media-border") => {
            draw_tech_border(painter, rect, scale, alpha, accent, corner, layer, false);
        }
        (WidgetCategory::Media, "media-corner-header") => {
            draw_tech_border(painter, rect, scale, alpha, accent, corner, layer, true);
        }
        (WidgetCategory::Media, _) => {
            draw_image_widget(
                painter, rect, scale, alpha, accent, corner, border_w, border_col, layer, data,
            );
        }

        (WidgetCategory::Control, _) => {
            if let Some(control) = data.controls.get(&layer.id) {
                let drew_grad = layer
                    .style
                    .panel_background_gradient_css
                    .as_deref()
                    .is_some_and(|css| {
                        crate::artboard::draw_css_gradient_fill(painter, rect, corner, css, alpha)
                    });
                draw_widget_panel_media_bg(
                    painter,
                    rect,
                    corner,
                    scale,
                    alpha,
                    layer,
                    data.textures,
                    skip_panel_blur_fallback,
                );
                digitaltwin_controls::paint::draw_styled(
                    painter,
                    control,
                    rect,
                    Some(&digitaltwin_controls::paint::ControlPaintStyle {
                        background: if drew_grad {
                            Some(Color32::TRANSPARENT)
                        } else {
                            layer
                                .style
                                .panel_background
                                .map(|rgba| rgba_to_color32(rgba, alpha))
                        },
                        border_color: layer
                            .style
                            .border_color
                            .map(|rgba| rgba_to_color32(rgba, 1.0))
                            .unwrap_or_else(|| unit_rgb_to_color32(layer.color, 1.0)),
                        border_width: border_w,
                        corner_radius: corner,
                        font_size: layer.style.font_size,
                    }),
                );
            } else {
                match preset {
                    "control-select" => draw_select_control(
                        painter,
                        rect,
                        scale,
                        alpha,
                        accent,
                        corner,
                        font_base,
                        allow_interact,
                        layer,
                        data,
                    ),
                    "control-button" => draw_button_control(
                        painter,
                        rect,
                        scale,
                        alpha,
                        accent,
                        corner,
                        font_base,
                        allow_interact,
                        layer,
                        data,
                    ),
                    "control-switch" => draw_switch_control(
                        painter,
                        rect,
                        scale,
                        alpha,
                        accent,
                        allow_interact,
                        layer,
                        data,
                    ),
                    _ => draw_tabs_control(
                        painter,
                        rect,
                        scale,
                        alpha,
                        accent,
                        corner,
                        font_base,
                        allow_interact,
                        layer,
                        data,
                    ),
                }
            }
        }

        (WidgetCategory::Map, _) => {
            let is_world_relief = layer
                .preset_id
                .as_deref()
                .is_some_and(|p| p.starts_with("map-world-1") || p.starts_with("map-world-2"));
            if !is_world_relief {
                draw_panel_fill(painter, rect, corner, alpha, layer, None);
                draw_widget_panel_media_bg(
                    painter,
                    rect,
                    corner,
                    scale,
                    alpha,
                    layer,
                    data.textures,
                    skip_panel_blur_fallback,
                );
                if border_w > 0.0 {
                    draw_widget_border(
                        painter,
                        rect,
                        corner,
                        border_w,
                        border_col,
                        layer.style.border_style,
                    );
                }
            }
            let body = if is_world_relief {
                rect
            } else {
                rect.shrink((border_w.max(0.0)).min(rect.width().min(rect.height()) * 0.1))
            };
            #[cfg(feature = "map2d")]
            if let Some(map2d_rt) = data.map2d.as_deref_mut() {
                digitaltwin_map2d::paint_map2d_widget_interactive(
                    map2d_rt,
                    painter,
                    body,
                    layer,
                    data.textures,
                    data.elapsed_sec,
                    data.pointer,
                    data.clicked,
                    data.double_clicked,
                    allow_interact,
                );
            } else {
                let mut local_rt = digitaltwin_map2d::Map2dRuntime::new();
                digitaltwin_map2d::paint_map2d_widget_interactive(
                    &mut local_rt,
                    painter,
                    body,
                    layer,
                    data.textures,
                    data.elapsed_sec,
                    data.pointer,
                    data.clicked,
                    data.double_clicked,
                    allow_interact,
                );
            }
            #[cfg(not(feature = "map2d"))]
            {
                let _ = allow_interact;
                painter.rect_filled(
                    body,
                    4.0,
                    Color32::from_rgba_unmultiplied(12, 24, 44, (215.0 * alpha) as u8),
                );
                painter.text(
                    body.center(),
                    Align2::CENTER_CENTER,
                    "2D 地图模块未在此构建中启用",
                    FontId::proportional((13.0 * scale).clamp(9.0, 22.0)),
                    Color32::from_rgba_unmultiplied(148, 163, 184, (220.0 * alpha) as u8),
                );
            }
        }

        (WidgetCategory::ThreeD, _) if layer.is_whaletwin() => {
            draw_whaletwin_overlay(
                painter,
                rect,
                scale,
                alpha,
                accent,
                corner,
                border_w,
                border_col,
                font_base,
                !allow_interact,
                layer,
                data.textures,
            );
        }
        (WidgetCategory::ThreeD, _) => {
            draw_panel_chrome(
                painter,
                rect,
                corner,
                scale,
                border_w.max(1.0),
                border_col,
                accent,
                alpha,
                layer,
                data.textures,
            );
            draw_isometric_3d_card(painter, rect, scale, alpha, accent, font_base, time, layer);
        }

        (WidgetCategory::Topology, "topology-pipeline") => {
            draw_panel_chrome(
                painter,
                rect,
                corner,
                scale,
                border_w.max(1.0),
                border_col,
                accent,
                alpha,
                layer,
                data.textures,
            );
            draw_topology_pipeline(painter, rect, scale, alpha, accent, font_base, time, layer);
        }
        (WidgetCategory::Topology, "topology-power") => {
            draw_panel_chrome(
                painter,
                rect,
                corner,
                scale,
                border_w.max(1.0),
                border_col,
                accent,
                alpha,
                layer,
                data.textures,
            );
            draw_topology_power(painter, rect, scale, alpha, accent, font_base, time, layer);
        }
        (WidgetCategory::Topology, _) => {
            draw_panel_chrome(
                painter,
                rect,
                corner,
                scale,
                border_w.max(1.0),
                border_col,
                accent,
                alpha,
                layer,
                data.textures,
            );
            draw_topology_network(painter, rect, scale, alpha, accent, font_base, time, layer);
        }

        (WidgetCategory::Suite, "suite-alarm-list") => {
            draw_panel_chrome(
                painter,
                rect,
                corner,
                scale,
                border_w.max(1.0),
                border_col,
                accent,
                alpha,
                layer,
                data.textures,
            );
            draw_suite_alarm_list(painter, rect, scale, alpha, accent, font_base, layer);
        }
        (WidgetCategory::Suite, "suite-device-card") => {
            draw_panel_chrome(
                painter,
                rect,
                corner,
                scale,
                border_w.max(1.0),
                border_col,
                accent,
                alpha,
                layer,
                data.textures,
            );
            draw_suite_device_card(painter, rect, scale, alpha, accent, font_base, time, layer);
        }
        (WidgetCategory::Suite, "kit-panel" | "kit-popup" | "kit-group") => {
            draw_widget_panel_bg_ex(
                painter,
                rect,
                corner,
                scale,
                alpha,
                layer,
                data.textures,
                skip_panel_blur_fallback,
            );
            if border_w > 0.0 {
                draw_widget_border(
                    painter,
                    rect,
                    corner,
                    border_w,
                    border_col,
                    layer.style.border_style,
                );
            }
        }
        (WidgetCategory::Suite, _) => {
            draw_panel_chrome(
                painter,
                rect,
                corner,
                scale,
                border_w.max(1.0),
                border_col,
                accent,
                alpha,
                layer,
                data.textures,
            );
            draw_suite_kpi_panel(painter, rect, scale, alpha, accent, font_base, time, layer);
        }

        (WidgetCategory::Chart, _) => {
            draw_panel_chrome(
                painter,
                rect,
                corner,
                scale,
                border_w.max(1.0),
                border_col,
                accent,
                alpha,
                layer,
                data.textures,
            );
            draw_bar_preview(painter, rect.shrink((10.0 * scale).max(6.0)), accent, alpha);
        }

        (WidgetCategory::Shape, _) => {
            let drew_grad = layer
                .style
                .panel_background_gradient_css
                .as_deref()
                .is_some_and(|css| {
                    crate::artboard::draw_css_gradient_fill(painter, rect, corner, css, alpha)
                });
            if !drew_grad {
                let fill = layer
                    .style
                    .panel_background
                    .map(|rgba| rgba_to_color32(rgba, alpha))
                    .unwrap_or(accent);
                painter.rect_filled(rect, corner, fill);
            }
            draw_widget_panel_media_bg(
                painter,
                rect,
                corner,
                scale,
                alpha,
                layer,
                data.textures,
                skip_panel_blur_fallback,
            );
            if border_w > 0.0 {
                draw_widget_border(
                    painter,
                    rect,
                    corner,
                    border_w,
                    border_col,
                    layer.style.border_style,
                );
            }
        }
    }
}

fn widget_border_to_media(style: WidgetBorderStyle) -> MediaBorderStyle {
    match style {
        WidgetBorderStyle::Solid => MediaBorderStyle::Solid,
        WidgetBorderStyle::Dashed => MediaBorderStyle::Dashed,
        WidgetBorderStyle::Dotted => MediaBorderStyle::Dotted,
        WidgetBorderStyle::None => MediaBorderStyle::None,
    }
}

fn draw_widget_border(
    painter: &Painter,
    rect: Rect,
    corner: f32,
    border_w: f32,
    border_col: Color32,
    style: WidgetBorderStyle,
) {
    if border_w <= 0.0 || matches!(style, WidgetBorderStyle::None) {
        return;
    }
    digitaltwin_media::paint::draw_media_border(
        painter,
        rect,
        corner,
        border_w,
        border_col,
        widget_border_to_media(style),
    );
}

#[cfg(test)]
fn draw_widget_panel_bg(
    painter: &Painter,
    rect: Rect,
    corner: f32,
    scale: f32,
    alpha: f32,
    layer: &LayerNode,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    draw_widget_panel_bg_ex(painter, rect, corner, scale, alpha, layer, textures, false);
}

/// Paints `layer.style.panel_background_gradient_css` when present and valid,
/// otherwise falls back to `layer.style.panel_background` or `default_bg`.
fn draw_panel_fill(
    painter: &Painter,
    rect: Rect,
    corner: f32,
    alpha: f32,
    layer: &LayerNode,
    default_bg: Option<Color32>,
) {
    let drew_grad = layer
        .style
        .panel_background_gradient_css
        .as_deref()
        .is_some_and(|css| {
            crate::artboard::draw_css_gradient_fill(painter, rect, corner, css, alpha)
        });
    if !drew_grad {
        let fill = layer
            .style
            .panel_background
            .map(|rgba| rgba_to_color32(rgba, alpha))
            .or(default_bg);
        if let Some(color) = fill
            && color.a() > 0
        {
            painter.rect_filled(rect, corner, color);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_widget_panel_bg_ex(
    painter: &Painter,
    rect: Rect,
    corner: f32,
    scale: f32,
    alpha: f32,
    layer: &LayerNode,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    skip_panel_blur_fallback: bool,
) {
    draw_panel_fill(painter, rect, corner, alpha, layer, None);
    draw_widget_panel_media_bg(
        painter,
        rect,
        corner,
        scale,
        alpha,
        layer,
        textures,
        skip_panel_blur_fallback,
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_widget_panel_media_bg(
    painter: &Painter,
    rect: Rect,
    corner: f32,
    scale: f32,
    alpha: f32,
    layer: &LayerNode,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    skip_panel_blur_fallback: bool,
) {
    if !rect.is_positive() {
        return;
    }
    let clipped = painter.with_clip_rect(rect);
    if let Some(key) = layer.style.panel_background_media_key.as_deref()
        && let Some(&(tex_id, [tex_w, tex_h])) = textures.get(key)
        && tex_w > 0.0
        && tex_h > 0.0
    {
        let tint = Color32::from_rgba_unmultiplied(255, 255, 255, (255.0 * alpha) as u8);
        let uv_full = Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0));
        match layer.style.panel_background_fill_mode {
            BackgroundFillMode::Stretch => {
                if let Some(insets) = layer.style.panel_background_nine_patch {
                    clipped.add(Shape::mesh(build_nine_patch_mesh(
                        tex_id,
                        rect,
                        [tex_w, tex_h],
                        insets,
                        scale,
                        tint,
                    )));
                } else {
                    clipped.image(tex_id, rect, uv_full, tint);
                }
            }
            BackgroundFillMode::Tile => {
                let s = scale.max(0.1);
                let tile_w = (tex_w * s).max(16.0);
                let tile_h = (tex_h * s).max(16.0);
                let mut y = rect.top();
                while y < rect.bottom() {
                    let mut x = rect.left();
                    while x < rect.right() {
                        clipped.image(
                            tex_id,
                            Rect::from_min_size(pos2(x, y), vec2(tile_w, tile_h)),
                            uv_full,
                            tint,
                        );
                        x += tile_w;
                    }
                    y += tile_h;
                }
            }
            BackgroundFillMode::None => {
                let s = scale.max(0.1);
                let target = Rect::from_center_size(rect.center(), vec2(tex_w * s, tex_h * s));
                clipped.image(tex_id, target, uv_full, tint);
            }
        }
    }
    if layer.style.panel_background_blur_px > 0.0 && !skip_panel_blur_fallback {
        let blur_alpha =
            ((layer.style.panel_background_blur_px / 40.0).clamp(0.05, 0.65) * 255.0 * alpha) as u8;
        clipped.rect_filled(
            rect,
            corner,
            Color32::from_rgba_unmultiplied(12, 16, 22, blur_alpha),
        );
    }
}

/// Builds a 3x3 textured nine-patch mesh preserving corner/edge insets under stretch mode.
fn build_nine_patch_mesh(
    tex_id: egui::TextureId,
    rect: Rect,
    tex_size: [f32; 2],
    insets: [f32; 4],
    scale: f32,
    tint: Color32,
) -> egui::Mesh {
    let tw = tex_size[0].max(1.0);
    let th = tex_size[1].max(1.0);
    let mut sl = insets[3].max(0.0);
    let mut sr = insets[1].max(0.0);
    if sl + sr > tw && sl + sr > 0.0 {
        let f = tw / (sl + sr);
        sl *= f;
        sr *= f;
    }
    let mut st = insets[0].max(0.0);
    let mut sb = insets[2].max(0.0);
    if st + sb > th && st + sb > 0.0 {
        let f = th / (st + sb);
        st *= f;
        sb *= f;
    }

    let s = scale.max(0.05);
    let mut dl = sl * s;
    let mut dr = sr * s;
    if dl + dr > rect.width() && dl + dr > 0.0 {
        let f = rect.width() / (dl + dr);
        dl *= f;
        dr *= f;
    }
    let mut dt = st * s;
    let mut db = sb * s;
    if dt + db > rect.height() && dt + db > 0.0 {
        let f = rect.height() / (dt + db);
        dt *= f;
        db *= f;
    }

    let xs = [
        rect.left(),
        rect.left() + dl,
        rect.right() - dr,
        rect.right(),
    ];
    let ys = [
        rect.top(),
        rect.top() + dt,
        rect.bottom() - db,
        rect.bottom(),
    ];
    let us = [0.0, sl / tw, (tw - sr) / tw, 1.0];
    let vs = [0.0, st / th, (th - sb) / th, 1.0];

    let mut mesh = egui::Mesh::with_texture(tex_id);
    for row in 0..3 {
        for col in 0..3 {
            let cell = Rect::from_min_max(pos2(xs[col], ys[row]), pos2(xs[col + 1], ys[row + 1]));
            let uv = Rect::from_min_max(pos2(us[col], vs[row]), pos2(us[col + 1], vs[row + 1]));
            if cell.is_positive() && uv.is_positive() {
                mesh.add_rect_with_uv(cell, uv, tint);
            }
        }
    }
    mesh
}

#[allow(clippy::too_many_arguments)]
fn draw_panel_chrome(
    painter: &Painter,
    rect: Rect,
    corner: f32,
    scale: f32,
    border_w: f32,
    border_col: Color32,
    accent: Color32,
    alpha: f32,
    layer: &LayerNode,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    let has_media_tex = layer
        .style
        .panel_background_media_key
        .as_deref()
        .is_some_and(|key| textures.contains_key(key));
    if layer.style.panel_background_gradient_css.is_some()
        || layer.style.panel_background.is_some()
        || !has_media_tex
    {
        let drew_grad = layer
            .style
            .panel_background_gradient_css
            .as_deref()
            .is_some_and(|css| {
                crate::artboard::draw_css_gradient_fill(painter, rect, corner, css, alpha)
            });
        if !drew_grad {
            let panel_bg = layer
                .style
                .panel_background
                .map(|rgba| rgba_to_color32(rgba, alpha))
                .unwrap_or_else(|| {
                    Color32::from_rgba_unmultiplied(18, 24, 34, (218.0 * alpha) as u8)
                });
            painter.rect_filled(rect, corner, panel_bg);
        }
    }
    draw_widget_panel_media_bg(painter, rect, corner, scale, alpha, layer, textures, false);
    if border_w > 0.0 {
        draw_widget_border(
            painter,
            rect,
            corner,
            border_w,
            border_col,
            layer.style.border_style,
        );
    }
    let glow_bar = Rect::from_min_size(rect.min, vec2(rect.width().min(48.0), 2.0));
    painter.rect_filled(glow_bar, 0, accent);
}

fn draw_widget_header(
    painter: &Painter,
    rect: Rect,
    scale: f32,
    alpha: f32,
    accent: Color32,
    font_base: f32,
    title: &str,
) -> Rect {
    let pad = (10.0 * scale).clamp(4.0, 18.0);
    let header_h = (font_base * 1.4 + pad).min(rect.height() * 0.35);
    let cy = rect.top() + header_h * 0.5 + 1.0;
    painter.circle_filled(
        pos2(rect.left() + pad, cy),
        (3.0 * scale).clamp(2.0, 4.5),
        accent,
    );
    let text_col = Color32::from_rgba_unmultiplied(232, 238, 246, (240.0 * alpha) as u8);
    painter.text(
        pos2(rect.left() + pad + (8.0 * scale).clamp(5.0, 14.0), cy),
        Align2::LEFT_CENTER,
        title,
        FontId::proportional((font_base * 0.85).clamp(8.5, 22.0)),
        text_col,
    );
    Rect::from_min_max(
        pos2(rect.left() + pad, rect.top() + header_h),
        pos2(rect.right() - pad, rect.bottom() - pad * 0.7),
    )
}

#[allow(clippy::too_many_arguments)]
fn draw_title_widget(
    painter: &Painter,
    rect: Rect,
    scale: f32,
    alpha: f32,
    accent: Color32,
    font_base: f32,
    layer: &LayerNode,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    skip_panel_blur_fallback: bool,
) {
    let radius = (layer.style.border_radius * scale).clamp(0.0, 12.0);
    draw_panel_fill(
        painter,
        rect,
        radius,
        alpha,
        layer,
        Some(Color32::from_rgba_unmultiplied(
            12,
            22,
            38,
            (185.0 * alpha) as u8,
        )),
    );
    draw_widget_panel_media_bg(
        painter,
        rect,
        radius,
        scale,
        alpha,
        layer,
        textures,
        skip_panel_blur_fallback,
    );

    // Cyber tapered header wings + bottom accent bar.
    let wing = (rect.width() * 0.24).clamp(16.0, 220.0);
    let cy = rect.center().y;
    let stroke = Stroke::new((1.5 * scale).clamp(1.0, 3.0), accent.gamma_multiply(0.75));
    painter.line_segment(
        [pos2(rect.left() + 10.0, cy), pos2(rect.left() + wing, cy)],
        stroke,
    );
    painter.line_segment(
        [pos2(rect.right() - wing, cy), pos2(rect.right() - 10.0, cy)],
        stroke,
    );

    let bar_w = (rect.width() * 0.42).clamp(36.0, 480.0);
    let bar_y = rect.bottom() - (4.0 * scale).clamp(2.0, 6.0);
    painter.line_segment(
        [
            pos2(rect.center().x - bar_w * 0.5, bar_y),
            pos2(rect.center().x + bar_w * 0.5, bar_y),
        ],
        Stroke::new((2.2 * scale).clamp(1.2, 4.0), accent),
    );

    let title = layer
        .widget_config
        .title
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or(&layer.name);
    let (align, tx) = match layer.widget_config.text_align {
        TextAlign::Left => (Align2::LEFT_CENTER, rect.left() + 18.0 * scale),
        TextAlign::Center => (Align2::CENTER_CENTER, rect.center().x),
        TextAlign::Right => (Align2::RIGHT_CENTER, rect.right() - 18.0 * scale),
    };
    let title_size = (font_base * 1.45).clamp(11.0, (rect.height() * 0.52).max(11.0));
    painter.text(
        pos2(
            tx,
            cy - layer
                .widget_config
                .subtitle
                .as_ref()
                .map_or(0.0, |_| title_size * 0.25),
        ),
        align,
        title,
        FontId::proportional(title_size),
        Color32::from_rgba_unmultiplied(245, 249, 255, (255.0 * alpha) as u8),
    );
    if let Some(sub) = layer
        .widget_config
        .subtitle
        .as_deref()
        .filter(|s| !s.is_empty())
    {
        painter.text(
            pos2(tx, cy + title_size * 0.55),
            align,
            sub,
            FontId::proportional((title_size * 0.48).clamp(8.0, 18.0)),
            accent.gamma_multiply(0.9),
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_kpi_widget(
    painter: &Painter,
    rect: Rect,
    scale: f32,
    alpha: f32,
    accent: Color32,
    corner: f32,
    border_w: f32,
    border_col: Color32,
    font_base: f32,
    layer: &LayerNode,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    draw_panel_chrome(
        painter,
        rect,
        corner,
        scale,
        border_w.max(1.0),
        border_col,
        accent,
        alpha,
        layer,
        textures,
    );
    let pad = (12.0 * scale).clamp(5.0, 20.0);
    let title = layer
        .widget_config
        .title
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or(&layer.name);
    let value = layer
        .widget_config
        .value
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or("12,840");
    let unit = layer.widget_config.unit.as_deref().unwrap_or("");
    let trend = layer
        .widget_config
        .trend
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or("+8.4% 较昨日");

    painter.text(
        pos2(rect.left() + pad, rect.top() + pad),
        Align2::LEFT_TOP,
        title,
        FontId::proportional((font_base * 0.85).clamp(8.5, 20.0)),
        Color32::from_rgba_unmultiplied(178, 190, 205, (235.0 * alpha) as u8),
    );

    let val_text = if unit.is_empty() {
        value.to_owned()
    } else {
        format!("{value} {unit}")
    };
    let val_size = (font_base * 1.85).clamp(12.0, (rect.height() * 0.42).max(12.0));
    painter.text(
        pos2(rect.left() + pad, rect.center().y + val_size * 0.12),
        Align2::LEFT_CENTER,
        val_text,
        FontId::monospace(val_size),
        accent,
    );

    let trend_col = if trend.trim_start().starts_with('-') {
        Color32::from_rgba_unmultiplied(248, 113, 113, (235.0 * alpha) as u8)
    } else {
        Color32::from_rgba_unmultiplied(52, 211, 153, (235.0 * alpha) as u8)
    };
    painter.text(
        pos2(rect.left() + pad, rect.bottom() - pad * 0.7),
        Align2::LEFT_BOTTOM,
        trend,
        FontId::proportional((font_base * 0.78).clamp(8.0, 16.0)),
        trend_col,
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_marquee_widget(
    painter: &Painter,
    rect: Rect,
    scale: f32,
    alpha: f32,
    accent: Color32,
    corner: f32,
    font_base: f32,
    time: f32,
    layer: &LayerNode,
) {
    draw_panel_fill(
        painter,
        rect,
        corner,
        alpha,
        layer,
        Some(Color32::from_rgba_unmultiplied(
            20,
            28,
            38,
            (220.0 * alpha) as u8,
        )),
    );
    painter.rect_stroke(
        rect,
        corner,
        Stroke::new(1.0, accent.gamma_multiply(0.45)),
        StrokeKind::Inside,
    );
    let pad = (10.0 * scale).clamp(4.0, 16.0);
    let dot_pos = pos2(rect.left() + pad, rect.center().y);
    let pulse = 0.65 + 0.35 * (time * 3.5).sin();
    painter.circle_filled(
        dot_pos,
        (4.0 * scale).clamp(2.5, 6.0),
        accent.gamma_multiply(pulse),
    );

    let msg = layer
        .widget_config
        .content
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or("实时运行正常 · 园区网关全部在线 · 能耗指标处于最优区间");
    let text_area = Rect::from_min_max(
        pos2(rect.left() + pad * 2.2, rect.top()),
        pos2(rect.right() - pad, rect.bottom()),
    );
    let p = painter.with_clip_rect(text_area);
    let travel = (text_area.width() + 260.0).max(120.0);
    let shift = if time > 0.0 {
        (time * 42.0 * scale.max(0.4)) % travel
    } else {
        0.0
    };
    let x = text_area.left()
        + (if time > 0.0 {
            text_area.width() - shift
        } else {
            0.0
        });
    p.text(
        pos2(x, rect.center().y),
        Align2::LEFT_CENTER,
        msg,
        FontId::proportional((font_base * 0.95).clamp(9.0, 22.0)),
        Color32::from_rgba_unmultiplied(230, 238, 248, (245.0 * alpha) as u8),
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_clock_widget(
    painter: &Painter,
    rect: Rect,
    _scale: f32,
    alpha: f32,
    accent: Color32,
    corner: f32,
    font_base: f32,
    unix_sec: f64,
    layer: &LayerNode,
) {
    draw_panel_fill(
        painter,
        rect,
        corner,
        alpha,
        layer,
        Some(Color32::from_rgba_unmultiplied(
            16,
            22,
            32,
            (205.0 * alpha) as u8,
        )),
    );
    painter.rect_stroke(
        rect,
        corner,
        Stroke::new(1.0, accent.gamma_multiply(0.35)),
        StrokeKind::Inside,
    );

    let total_secs = unix_sec.max(0.0) as u64;
    let sec = total_secs % 60;
    let min = (total_secs / 60) % 60;
    let hour = ((total_secs / 3600) + 8) % 24;
    let days = (total_secs + 8 * 3600) / 86_400;
    let (year, month, day) = civil_from_days(days as i64);
    let label = match layer.widget_config.time_format.as_deref() {
        Some("time") => format!("{hour:02}:{min:02}:{sec:02}"),
        Some("date") => format!("{year:04}-{month:02}-{day:02}"),
        _ => format!("{year:04}-{month:02}-{day:02}  {hour:02}:{min:02}:{sec:02}"),
    };
    let max_by_height = (rect.height() * 0.62).max(4.0);
    let max_by_width = (rect.width() * 0.90 / (label.len().max(1) as f32 * 0.62)).max(4.0);
    let max_size = max_by_height.min(max_by_width);
    let size = (font_base * 1.1).clamp(4.0_f32.min(max_size), max_size);
    painter.text(
        rect.center(),
        Align2::CENTER_CENTER,
        label,
        FontId::monospace(size),
        accent,
    );
}

fn civil_from_days(days_since_unix_epoch: i64) -> (i64, u32, u32) {
    let z = days_since_unix_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let year = y + i64::from(m <= 2);
    (year, m, d)
}

#[allow(clippy::too_many_arguments)]
fn draw_video_widget(
    painter: &Painter,
    rect: Rect,
    scale: f32,
    alpha: f32,
    accent: Color32,
    corner: f32,
    font_base: f32,
    time: f32,
    layer: &LayerNode,
) {
    let bg = Color32::from_rgba_unmultiplied(12, 16, 22, (235.0 * alpha) as u8);
    painter.rect_filled(rect, corner, bg);
    painter.rect_stroke(
        rect,
        corner,
        Stroke::new(1.0, accent.gamma_multiply(0.55)),
        StrokeKind::Inside,
    );

    // Subtle scanlines.
    let step = (6.0 * scale).max(4.0);
    let mut y = rect.top() + step;
    while y < rect.bottom() {
        painter.hline(
            rect.x_range(),
            y,
            Stroke::new(
                0.6,
                Color32::from_rgba_unmultiplied(255, 255, 255, (10.0 * alpha) as u8),
            ),
        );
        y += step;
    }

    // Center camera reticle + play triangle.
    let c = rect.center();
    let r = (rect.height() * 0.18).clamp(8.0, 26.0);
    painter.circle_stroke(c, r, Stroke::new(1.2, accent.gamma_multiply(0.65)));
    painter.add(Shape::convex_polygon(
        vec![
            pos2(c.x - r * 0.3, c.y - r * 0.42),
            pos2(c.x + r * 0.48, c.y),
            pos2(c.x - r * 0.3, c.y + r * 0.42),
        ],
        accent,
        Stroke::NONE,
    ));

    // LIVE badge.
    let pad = (8.0 * scale).clamp(4.0, 14.0);
    let blink = if (time * 2.0).sin() >= -0.3 {
        1.0
    } else {
        0.35
    };
    painter.circle_filled(
        pos2(rect.left() + pad, rect.top() + pad + 4.0),
        (3.5 * scale).clamp(2.0, 5.0),
        Color32::from_rgba_unmultiplied(239, 68, 68, (255.0 * alpha * blink) as u8),
    );
    painter.text(
        pos2(
            rect.left() + pad + 10.0 * scale.max(0.5),
            rect.top() + pad + 4.0,
        ),
        Align2::LEFT_CENTER,
        format!("LIVE · {}", layer.name),
        FontId::proportional((font_base * 0.78).clamp(8.0, 16.0)),
        Color32::from_rgba_unmultiplied(235, 240, 245, (230.0 * alpha) as u8),
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_tech_border(
    painter: &Painter,
    rect: Rect,
    scale: f32,
    alpha: f32,
    accent: Color32,
    corner: f32,
    layer: &LayerNode,
    with_header: bool,
) {
    draw_panel_fill(
        painter,
        rect,
        corner,
        alpha,
        layer,
        Some(Color32::from_rgba_unmultiplied(
            15,
            23,
            36,
            (165.0 * alpha) as u8,
        )),
    );
    painter.rect_stroke(
        rect,
        corner,
        Stroke::new(1.0, accent.gamma_multiply(0.32)),
        StrokeKind::Inside,
    );

    let arm = (rect.width().min(rect.height()) * 0.16).clamp(8.0, 26.0);
    let stroke = Stroke::new((2.2 * scale).clamp(1.4, 3.5), accent);
    let (l, t, r, b) = (rect.left(), rect.top(), rect.right(), rect.bottom());
    painter.line(vec![pos2(l, t + arm), pos2(l, t), pos2(l + arm, t)], stroke);
    painter.line(vec![pos2(r - arm, t), pos2(r, t), pos2(r, t + arm)], stroke);
    painter.line(vec![pos2(l, b - arm), pos2(l, b), pos2(l + arm, b)], stroke);
    painter.line(vec![pos2(r - arm, b), pos2(r, b), pos2(r, b - arm)], stroke);

    if with_header {
        let title = layer
            .widget_config
            .title
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or(&layer.name);
        let h_bar = Rect::from_min_size(
            pos2(l + 10.0 * scale.max(0.5), t + 8.0 * scale.max(0.5)),
            vec2(4.0, 14.0),
        );
        painter.rect_filled(h_bar, 1, accent);
        painter.text(
            pos2(h_bar.right() + 6.0, h_bar.center().y),
            Align2::LEFT_CENTER,
            title,
            FontId::proportional((layer.style.font_size * scale).clamp(9.0, 20.0)),
            Color32::from_rgba_unmultiplied(238, 244, 252, (240.0 * alpha) as u8),
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_image_widget(
    painter: &Painter,
    rect: Rect,
    scale: f32,
    alpha: f32,
    accent: Color32,
    corner: f32,
    border_w: f32,
    border_col: Color32,
    layer: &LayerNode,
    data: &RenderContextData<'_>,
) {
    if let Some(media_key) = layer.style.panel_background_media_key.as_deref()
        && let Some(&(tex_id, _)) = data.textures.get(media_key)
    {
        let tint = Color32::from_rgba_unmultiplied(255, 255, 255, (255.0 * alpha) as u8);
        painter.image(
            tex_id,
            rect,
            Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0)),
            tint,
        );
        if digitaltwin_media::world_relief::is_world_relief_source(media_key) {
            digitaltwin_media::world_relief::paint_world_relief_overlay(
                painter,
                rect,
                rect,
                alpha,
                digitaltwin_media::world_relief::is_world_relief_light_source(media_key),
                false,
                &digitaltwin_media::PostProcess::default(),
                (data.elapsed_sec % 10_000.0) as f32,
                data.textures,
            );
        }
        if border_w > 0.0 {
            draw_widget_border(
                painter,
                rect,
                corner,
                border_w,
                border_col,
                layer.style.border_style,
            );
        }
        return;
    }
    draw_panel_chrome(
        painter,
        rect,
        corner,
        scale,
        border_w.max(1.0),
        border_col,
        accent,
        alpha,
        layer,
        data.textures,
    );
    if let Some(&(tex_id, _)) = data.textures.get(&layer.id) {
        let tint = Color32::from_rgba_unmultiplied(255, 255, 255, (255.0 * alpha) as u8);
        painter.image(
            tex_id,
            rect.shrink(2.0),
            Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0)),
            tint,
        );
        return;
    }
    let inner = rect.shrink((12.0 * scale).clamp(6.0, 20.0));
    if inner.is_positive() {
        painter.circle_filled(
            pos2(
                inner.left() + inner.width() * 0.28,
                inner.top() + inner.height() * 0.32,
            ),
            (inner.height() * 0.11).clamp(3.0, 12.0),
            accent,
        );
        painter.add(Shape::convex_polygon(
            vec![
                pos2(inner.left() + inner.width() * 0.1, inner.bottom()),
                pos2(
                    inner.left() + inner.width() * 0.42,
                    inner.top() + inner.height() * 0.42,
                ),
                pos2(inner.left() + inner.width() * 0.65, inner.bottom()),
            ],
            accent.gamma_multiply(0.55),
            Stroke::NONE,
        ));
        painter.add(Shape::convex_polygon(
            vec![
                pos2(inner.left() + inner.width() * 0.45, inner.bottom()),
                pos2(
                    inner.left() + inner.width() * 0.72,
                    inner.top() + inner.height() * 0.28,
                ),
                pos2(inner.left() + inner.width() * 0.92, inner.bottom()),
            ],
            accent.gamma_multiply(0.35),
            Stroke::NONE,
        ));
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_tabs_control(
    painter: &Painter,
    rect: Rect,
    _scale: f32,
    alpha: f32,
    accent: Color32,
    corner: f32,
    font_base: f32,
    allow_interact: bool,
    layer: &LayerNode,
    data: &mut RenderContextData<'_>,
) {
    let default_opts = ["总览".to_owned(), "能耗".to_owned(), "安防".to_owned()];
    let opts = if layer.widget_config.options.is_empty() {
        &default_opts[..]
    } else {
        &layer.widget_config.options[..]
    };
    draw_panel_fill(
        painter,
        rect,
        corner,
        alpha,
        layer,
        Some(Color32::from_rgba_unmultiplied(
            22,
            28,
            38,
            (230.0 * alpha) as u8,
        )),
    );
    painter.rect_stroke(
        rect,
        corner,
        Stroke::new(
            1.0,
            Color32::from_rgba_unmultiplied(70, 86, 108, (180.0 * alpha) as u8),
        ),
        StrokeKind::Inside,
    );

    let count = opts.len().max(1);
    let slot_w = rect.width() / count as f32;
    let active = layer.widget_config.active_option.min(count - 1);

    for (idx, label) in opts.iter().enumerate() {
        let tab_rect = Rect::from_min_size(
            pos2(rect.left() + slot_w * idx as f32, rect.top()),
            vec2(slot_w, rect.height()),
        )
        .shrink(2.0);
        let hovered = allow_interact && data.pointer.is_some_and(|p| tab_rect.contains(p));
        if hovered && data.clicked {
            data.widget_events.push(WidgetClickFeedback {
                layer_id: layer.id.clone(),
                kind: "tab".into(),
                value: idx.to_string(),
            });
        }
        if idx == active {
            painter.rect_filled(tab_rect, (corner - 1.0).max(1.0), accent);
        } else if hovered {
            painter.rect_filled(
                tab_rect,
                (corner - 1.0).max(1.0),
                Color32::from_rgba_unmultiplied(255, 255, 255, 20),
            );
        }
        let text_col = if idx == active {
            Color32::from_rgba_unmultiplied(255, 255, 255, (255.0 * alpha) as u8)
        } else {
            Color32::from_rgba_unmultiplied(180, 192, 208, (235.0 * alpha) as u8)
        };
        painter.text(
            tab_rect.center(),
            Align2::CENTER_CENTER,
            label,
            FontId::proportional((font_base * 0.85).clamp(8.5, 18.0)),
            text_col,
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_select_control(
    painter: &Painter,
    rect: Rect,
    scale: f32,
    alpha: f32,
    accent: Color32,
    corner: f32,
    font_base: f32,
    allow_interact: bool,
    layer: &LayerNode,
    data: &mut RenderContextData<'_>,
) {
    let default_opts = [
        "全部区域".to_owned(),
        "A区厂房".to_owned(),
        "B区研发".to_owned(),
    ];
    let opts = if layer.widget_config.options.is_empty() {
        &default_opts[..]
    } else {
        &layer.widget_config.options[..]
    };
    let active = layer.widget_config.active_option.min(opts.len() - 1);
    let hovered = allow_interact && data.pointer.is_some_and(|p| rect.contains(p));
    if hovered && data.clicked {
        let next = (active + 1) % opts.len();
        data.widget_events.push(WidgetClickFeedback {
            layer_id: layer.id.clone(),
            kind: "select".into(),
            value: next.to_string(),
        });
    }

    let bg = Color32::from_rgba_unmultiplied(24, 31, 42, (235.0 * alpha) as u8);
    painter.rect_filled(rect, corner, bg);
    painter.rect_stroke(
        rect,
        corner,
        Stroke::new(
            1.0,
            if hovered {
                accent
            } else {
                accent.gamma_multiply(0.55)
            },
        ),
        StrokeKind::Inside,
    );
    let pad = (10.0 * scale).clamp(5.0, 16.0);
    painter.text(
        pos2(rect.left() + pad, rect.center().y),
        Align2::LEFT_CENTER,
        &opts[active],
        FontId::proportional((font_base * 0.88).clamp(8.5, 18.0)),
        Color32::from_rgba_unmultiplied(235, 242, 250, (245.0 * alpha) as u8),
    );
    let cx = rect.right() - pad;
    let cy = rect.center().y;
    painter.line(
        vec![
            pos2(cx - 4.0, cy - 2.0),
            pos2(cx, cy + 2.5),
            pos2(cx + 4.0, cy - 2.0),
        ],
        Stroke::new(1.4, accent),
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_button_control(
    painter: &Painter,
    rect: Rect,
    _scale: f32,
    alpha: f32,
    accent: Color32,
    corner: f32,
    font_base: f32,
    allow_interact: bool,
    layer: &LayerNode,
    data: &mut RenderContextData<'_>,
) {
    let hovered = allow_interact && data.pointer.is_some_and(|p| rect.contains(p));
    if hovered && data.clicked {
        data.widget_events.push(WidgetClickFeedback {
            layer_id: layer.id.clone(),
            kind: "button".into(),
            value: layer.name.clone(),
        });
    }
    let fill = if hovered {
        accent.gamma_multiply(1.15)
    } else {
        accent
    };
    painter.rect_filled(rect, corner.max(3.0), fill);
    let label = layer
        .widget_config
        .button_text
        .as_deref()
        .filter(|s| !s.is_empty())
        .unwrap_or(&layer.name);
    painter.text(
        rect.center(),
        Align2::CENTER_CENTER,
        label,
        FontId::proportional((font_base * 0.92).clamp(9.0, 20.0)),
        Color32::from_rgba_unmultiplied(255, 255, 255, (255.0 * alpha) as u8),
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_switch_control(
    painter: &Painter,
    rect: Rect,
    _scale: f32,
    alpha: f32,
    accent: Color32,
    allow_interact: bool,
    layer: &LayerNode,
    data: &mut RenderContextData<'_>,
) {
    let checked = layer.widget_config.checked;
    let pill_h = (rect.height() * 0.7).clamp(14.0, 34.0);
    let pill_w = (pill_h * 2.05).min(rect.width() * 0.92);
    let pill = Rect::from_center_size(rect.center(), vec2(pill_w, pill_h));
    let hovered = allow_interact && data.pointer.is_some_and(|p| pill.contains(p));
    if hovered && data.clicked {
        data.widget_events.push(WidgetClickFeedback {
            layer_id: layer.id.clone(),
            kind: "switch".into(),
            value: if checked { "false" } else { "true" }.into(),
        });
    }
    let track_col = if checked {
        accent
    } else {
        Color32::from_rgba_unmultiplied(68, 76, 88, (235.0 * alpha) as u8)
    };
    painter.rect_filled(pill, pill_h * 0.5, track_col);
    let knob_r = pill_h * 0.39;
    let knob_x = if checked {
        pill.right() - pill_h * 0.5
    } else {
        pill.left() + pill_h * 0.5
    };
    painter.circle_filled(
        pos2(knob_x, pill.center().y),
        knob_r,
        Color32::from_rgba_unmultiplied(255, 255, 255, (255.0 * alpha) as u8),
    );
}

/// Computes the center-anchored foreshortened rectangle for 3D X/Y rotation angles.
#[must_use]
pub fn foreshorten_3d_rect(rect: Rect, rotate_x_deg: f32, rotate_y_deg: f32) -> Rect {
    if rotate_x_deg.abs() <= 0.01 && rotate_y_deg.abs() <= 0.01 {
        return rect;
    }
    let sx = rotate_y_deg.to_radians().cos().abs().clamp(0.1, 1.0);
    let sy = rotate_x_deg.to_radians().cos().abs().clamp(0.1, 1.0);
    Rect::from_center_size(
        rect.center(),
        vec2((rect.width() * sx).max(4.0), (rect.height() * sy).max(4.0)),
    )
}

#[allow(clippy::too_many_arguments)]
fn draw_whaletwin_overlay(
    painter: &Painter,
    rect: Rect,
    scale: f32,
    alpha: f32,
    accent: Color32,
    corner: f32,
    border_w: f32,
    border_col: Color32,
    font_base: f32,
    is_editor: bool,
    layer: &LayerNode,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    let draw_rect = foreshorten_3d_rect(rect, layer.style.rotate_x_deg, layer.style.rotate_y_deg);

    if !layer.widget_config.should_load {
        let placeholder_bg = Color32::from_rgba_unmultiplied(15, 23, 42, (240.0 * alpha) as u8);
        painter.rect_filled(draw_rect, corner, placeholder_bg);
        if let Some(cover_key) = layer.widget_config.cover_media_key.as_deref()
            && let Some(&(tex_id, [tw, th])) = textures.get(cover_key)
            && tw > 0.0
            && th > 0.0
        {
            let clipped = painter.with_clip_rect(draw_rect);
            let tint = Color32::from_rgba_unmultiplied(255, 255, 255, (255.0 * alpha) as u8);
            let uv_full = Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0));
            clipped.image(tex_id, draw_rect, uv_full, tint);
        }
    }

    if border_w > 0.0 {
        draw_widget_border(
            painter,
            draw_rect,
            corner,
            border_w,
            border_col,
            layer.style.border_style,
        );
    } else if is_editor {
        painter.rect_stroke(
            draw_rect,
            corner,
            Stroke::new(1.0, accent.gamma_multiply(0.45 * alpha)),
            StrokeKind::Inside,
        );
    }

    if layer.widget_config.should_load
        && let Some(twin) = layer.twin_scene.as_deref()
        && let Some(twin_doc) = twin.twin_scene_doc.as_ref()
        && twin_doc.scene_settings.compass.visible
    {
        let yaw = crate::hud3d::camera_yaw_rad_from_pose(twin.camera);
        crate::hud3d::draw_runtime_compass(
            painter,
            draw_rect,
            &twin_doc.scene_settings.compass,
            yaw,
            scale,
            alpha,
            textures,
        );
    }

    if !is_editor {
        if !layer.widget_config.should_load
            && layer.widget_config.cover_media_key.is_none()
            && draw_rect.width() >= 120.0
            && draw_rect.height() >= 48.0
        {
            painter.text(
                draw_rect.center(),
                Align2::CENTER_CENTER,
                "3D 场景未加载",
                FontId::proportional((font_base * 0.9).clamp(11.0, 16.0)),
                Color32::from_rgba_unmultiplied(185, 205, 225, (210.0 * alpha) as u8),
            );
        }
        return;
    }

    // Subtle corner markers so users recognize the 2D WhaleTwin component frame on the 2D artboard.
    let corner_len = (14.0 * scale)
        .clamp(8.0, 22.0)
        .min(draw_rect.width() * 0.25)
        .min(draw_rect.height() * 0.25);
    let corner_stroke = Stroke::new(1.8, accent.gamma_multiply(0.85 * alpha));
    let (l, r, t, b) = (
        draw_rect.left(),
        draw_rect.right(),
        draw_rect.top(),
        draw_rect.bottom(),
    );
    painter.line_segment([pos2(l, t + corner_len), pos2(l, t)], corner_stroke);
    painter.line_segment([pos2(l, t), pos2(l + corner_len, t)], corner_stroke);
    painter.line_segment([pos2(r - corner_len, t), pos2(r, t)], corner_stroke);
    painter.line_segment([pos2(r, t), pos2(r, t + corner_len)], corner_stroke);
    painter.line_segment([pos2(l, b - corner_len), pos2(l, b)], corner_stroke);
    painter.line_segment([pos2(l, b), pos2(l + corner_len, b)], corner_stroke);
    painter.line_segment([pos2(r - corner_len, b), pos2(r, b)], corner_stroke);
    painter.line_segment([pos2(r, b), pos2(r, b - corner_len)], corner_stroke);

    let model_count = layer
        .twin_scene
        .as_deref()
        .map_or(0, |s| s.layers.iter().filter(|m| !m.hidden).count());

    if draw_rect.width() >= 110.0 && draw_rect.height() >= 34.0 {
        let label = if !layer.widget_config.should_load {
            "鲸孪生 3D · 未加载 · 双击进入 3D 模型图层".to_owned()
        } else if model_count > 0 {
            format!("鲸孪生 3D · {model_count} 个模型 · 双击进入 3D 模型图层")
        } else {
            "鲸孪生 3D · 空场景 · 双击进入 3D 模型图层".to_owned()
        };
        let pill_font = FontId::proportional((font_base * 0.78).clamp(10.0, 12.5));
        let galley = painter.layout_no_wrap(label, pill_font, Color32::from_rgb(235, 244, 255));
        let pad_x = 8.0;
        let pad_y = 4.0;
        let pill_w = (galley.size().x + pad_x * 2.0).min(draw_rect.width() - 16.0);
        let pill_h = galley.size().y + pad_y * 2.0;
        let pill_rect = Rect::from_min_size(pos2(l + 8.0, t + 8.0), vec2(pill_w, pill_h));
        painter.rect_filled(
            pill_rect,
            3.0,
            Color32::from_rgba_unmultiplied(12, 18, 28, (205.0 * alpha) as u8),
        );
        painter.rect_stroke(
            pill_rect,
            3.0,
            Stroke::new(1.0, accent.gamma_multiply(0.65 * alpha)),
            StrokeKind::Inside,
        );
        painter.galley(
            pos2(pill_rect.left() + pad_x, pill_rect.top() + pad_y),
            galley,
            Color32::WHITE,
        );
    }

    if model_count == 0 && draw_rect.width() >= 160.0 && draw_rect.height() >= 80.0 {
        painter.text(
            draw_rect.center(),
            Align2::CENTER_CENTER,
            if layer.widget_config.should_load {
                "双击进入 3D 模型图层添加模型"
            } else {
                "3D 场景已关闭自动加载"
            },
            FontId::proportional((font_base * 0.9).clamp(11.0, 16.0)),
            Color32::from_rgba_unmultiplied(185, 205, 225, (190.0 * alpha) as u8),
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_isometric_3d_card(
    painter: &Painter,
    rect: Rect,
    scale: f32,
    alpha: f32,
    accent: Color32,
    font_base: f32,
    time: f32,
    layer: &LayerNode,
) {
    let body = draw_widget_header(painter, rect, scale, alpha, accent, font_base, &layer.name);
    if !body.is_positive() {
        return;
    }
    let c = body.center();
    let r = body.width().min(body.height()) * 0.28;
    let h = r * 0.95;
    let angle = time * 0.65;
    let top_y = c.y - h * 0.45;
    let bot_y = c.y + h * 0.55;

    let corners = [0_usize, 1, 2, 3].map(|i| {
        let a = angle + i as f32 * (TAU / 4.0) + 0.5;
        vec2(a.cos() * r, a.sin() * r * 0.48)
    });
    let top_pts: Vec<Pos2> = corners
        .iter()
        .map(|d| pos2(c.x + d.x, top_y + d.y))
        .collect();
    let bot_pts: Vec<Pos2> = corners
        .iter()
        .map(|d| pos2(c.x + d.x, bot_y + d.y))
        .collect();

    // Draw visible side faces sorted by average Y (painter's algorithm).
    let mut sides: Vec<(f32, [Pos2; 4], Color32)> = (0..4)
        .map(|i| {
            let j = (i + 1) % 4;
            let avg_y = (bot_pts[i].y + bot_pts[j].y) * 0.5;
            let shade = 0.42 + ((i as f32) * 0.16);
            (
                avg_y,
                [top_pts[i], top_pts[j], bot_pts[j], bot_pts[i]],
                accent.gamma_multiply(shade),
            )
        })
        .collect();
    sides.sort_by(|a, b| a.0.total_cmp(&b.0));
    for (_, quad, col) in sides {
        painter.add(Shape::convex_polygon(
            quad.to_vec(),
            col,
            Stroke::new(0.8, accent),
        ));
    }
    painter.add(Shape::convex_polygon(
        top_pts,
        accent.gamma_multiply(0.95),
        Stroke::new(1.0, Color32::WHITE.gamma_multiply(0.45 * alpha)),
    ));
}

#[allow(clippy::too_many_arguments)]
fn draw_topology_network(
    painter: &Painter,
    rect: Rect,
    scale: f32,
    alpha: f32,
    accent: Color32,
    font_base: f32,
    time: f32,
    layer: &LayerNode,
) {
    let body = draw_widget_header(painter, rect, scale, alpha, accent, font_base, &layer.name);
    if !body.is_positive() {
        return;
    }
    let hub = body.center();
    let peers = [
        (0.18, 0.25),
        (0.82, 0.25),
        (0.18, 0.78),
        (0.82, 0.78),
        (0.5, 0.14),
    ]
    .map(|(u, v)| {
        pos2(
            body.left() + body.width() * u,
            body.top() + body.height() * v,
        )
    });
    for (i, dst) in peers.iter().enumerate() {
        painter.line_segment([hub, *dst], Stroke::new(1.3, accent.gamma_multiply(0.55)));
        let t = (time * 0.7 + i as f32 * 0.19).fract();
        let pkt = hub.lerp(*dst, t);
        painter.circle_filled(pkt, 2.8 * scale.clamp(0.6, 1.4), Color32::WHITE);
        painter.circle_filled(
            *dst,
            6.0 * scale.clamp(0.6, 1.4),
            Color32::from_rgb(24, 34, 48),
        );
        painter.circle_stroke(*dst, 6.0 * scale.clamp(0.6, 1.4), Stroke::new(1.5, accent));
    }
    painter.circle_filled(hub, 9.5 * scale.clamp(0.6, 1.4), accent);
}

#[allow(clippy::too_many_arguments)]
fn draw_topology_pipeline(
    painter: &Painter,
    rect: Rect,
    scale: f32,
    alpha: f32,
    accent: Color32,
    font_base: f32,
    time: f32,
    layer: &LayerNode,
) {
    let body = draw_widget_header(painter, rect, scale, alpha, accent, font_base, &layer.name);
    if !body.is_positive() {
        return;
    }
    let p0 = pos2(
        body.left() + body.width() * 0.1,
        body.top() + body.height() * 0.32,
    );
    let p1 = pos2(body.left() + body.width() * 0.48, p0.y);
    let p2 = pos2(p1.x, body.top() + body.height() * 0.72);
    let p3 = pos2(body.left() + body.width() * 0.9, p2.y);
    painter.line(
        vec![p0, p1, p2, p3],
        Stroke::new(4.5 * scale.clamp(0.5, 1.6), accent.gamma_multiply(0.35)),
    );
    painter.line(vec![p0, p1, p2, p3], Stroke::new(1.6, accent));
    let segs = [(p0, p1), (p1, p2), (p2, p3)];
    let phase = (time * 0.6).fract();
    let idx = ((phase * 3.0) as usize).min(2);
    let local_t = (phase * 3.0).fract();
    let flow_pos = segs[idx].0.lerp(segs[idx].1, local_t);
    painter.circle_filled(flow_pos, 4.0 * scale.clamp(0.6, 1.5), Color32::WHITE);
    let valve = Rect::from_center_size(p0.lerp(p1, 0.5), Vec2::splat(14.0 * scale.clamp(0.6, 1.4)));
    painter.rect_filled(valve, 2.0, Color32::from_rgb(20, 30, 42));
    painter.rect_stroke(valve, 2.0, Stroke::new(1.5, accent), StrokeKind::Inside);
}

#[allow(clippy::too_many_arguments)]
fn draw_topology_power(
    painter: &Painter,
    rect: Rect,
    scale: f32,
    alpha: f32,
    accent: Color32,
    font_base: f32,
    _time: f32,
    layer: &LayerNode,
) {
    let body = draw_widget_header(painter, rect, scale, alpha, accent, font_base, &layer.name);
    if !body.is_positive() {
        return;
    }
    let bus_y = body.top() + body.height() * 0.25;
    painter.hline(
        (body.left() + body.width() * 0.1)..=(body.right() - body.width() * 0.1),
        bus_y,
        Stroke::new(3.0, accent),
    );
    for u in [0.28, 0.5, 0.72] {
        let x = body.left() + body.width() * u;
        let top = pos2(x, bus_y);
        let mid = pos2(x, body.top() + body.height() * 0.62);
        painter.line_segment([top, mid], Stroke::new(1.5, accent.gamma_multiply(0.75)));
        painter.circle_stroke(mid, 9.0 * scale.clamp(0.5, 1.3), Stroke::new(1.6, accent));
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_suite_kpi_panel(
    painter: &Painter,
    rect: Rect,
    scale: f32,
    alpha: f32,
    accent: Color32,
    font_base: f32,
    _time: f32,
    layer: &LayerNode,
) {
    let body = draw_widget_header(painter, rect, scale, alpha, accent, font_base, &layer.name);
    if !body.is_positive() {
        return;
    }
    let top_rect = Rect::from_min_size(body.min, vec2(body.width(), body.height() * 0.45));
    let half_w = (top_rect.width() - 8.0) * 0.5;
    for (i, (label, val)) in [("日发电量", "4,820 kWh"), ("运行效率", "96.8 %")]
        .iter()
        .enumerate()
    {
        let card = Rect::from_min_size(
            pos2(top_rect.left() + i as f32 * (half_w + 8.0), top_rect.top()),
            vec2(half_w, top_rect.height()),
        );
        painter.rect_filled(
            card,
            3.0,
            Color32::from_rgba_unmultiplied(28, 40, 58, (210.0 * alpha) as u8),
        );
        painter.text(
            pos2(card.left() + 8.0, card.top() + 6.0),
            Align2::LEFT_TOP,
            label,
            FontId::proportional((font_base * 0.74).clamp(8.0, 15.0)),
            Color32::from_rgba_unmultiplied(175, 188, 204, (230.0 * alpha) as u8),
        );
        painter.text(
            pos2(card.left() + 8.0, card.bottom() - 6.0),
            Align2::LEFT_BOTTOM,
            val,
            FontId::monospace((font_base * 0.95).clamp(9.0, 18.0)),
            accent,
        );
    }
    let chart_rect = Rect::from_min_max(pos2(body.left(), top_rect.bottom() + 6.0), body.max);
    if chart_rect.is_positive() {
        let pts: Vec<Pos2> = [0.22, 0.52, 0.38, 0.72, 0.64, 0.88]
            .iter()
            .enumerate()
            .map(|(i, v)| {
                pos2(
                    chart_rect.left() + chart_rect.width() * (i as f32 / 5.0),
                    chart_rect.bottom() - chart_rect.height() * v,
                )
            })
            .collect();
        painter.add(Shape::CubicBezier(CubicBezierShape::from_points_stroke(
            [pts[0], pts[1], pts[3], pts[5]],
            false,
            Color32::TRANSPARENT,
            Stroke::new(2.0, accent),
        )));
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_suite_alarm_list(
    painter: &Painter,
    rect: Rect,
    scale: f32,
    alpha: f32,
    accent: Color32,
    font_base: f32,
    layer: &LayerNode,
) {
    let body = draw_widget_header(painter, rect, scale, alpha, accent, font_base, &layer.name);
    if !body.is_positive() {
        return;
    }
    let rows = [
        (
            "严重",
            Color32::from_rgb(239, 68, 68),
            "2#变电站温度超限 · 14:22",
        ),
        (
            "告警",
            Color32::from_rgb(245, 158, 11),
            "A3通道网关延迟偏高 · 14:18",
        ),
        (
            "提示",
            Color32::from_rgb(56, 189, 248),
            "例行巡检任务已完成 · 14:05",
        ),
    ];
    let row_h = (body.height() / 3.2).clamp(16.0, 44.0);
    for (i, (level, badge_col, msg)) in rows.iter().enumerate() {
        let row_rect = Rect::from_min_size(
            pos2(body.left(), body.top() + i as f32 * (row_h + 4.0)),
            vec2(body.width(), row_h),
        );
        if row_rect.bottom() > body.bottom() + 2.0 {
            break;
        }
        painter.rect_filled(
            row_rect,
            2.0,
            Color32::from_rgba_unmultiplied(28, 36, 48, (190.0 * alpha) as u8),
        );
        let badge = Rect::from_min_size(
            pos2(row_rect.left() + 6.0, row_rect.center().y - 8.0),
            vec2(32.0 * scale.clamp(0.7, 1.3), 16.0),
        );
        painter.rect_filled(badge, 2.0, badge_col.gamma_multiply(0.25));
        painter.text(
            badge.center(),
            Align2::CENTER_CENTER,
            level,
            FontId::proportional((font_base * 0.7).clamp(7.5, 13.0)),
            *badge_col,
        );
        painter.text(
            pos2(badge.right() + 6.0, row_rect.center().y),
            Align2::LEFT_CENTER,
            msg,
            FontId::proportional((font_base * 0.78).clamp(8.0, 15.0)),
            Color32::from_rgba_unmultiplied(220, 228, 238, (235.0 * alpha) as u8),
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_suite_device_card(
    painter: &Painter,
    rect: Rect,
    scale: f32,
    alpha: f32,
    accent: Color32,
    font_base: f32,
    _time: f32,
    layer: &LayerNode,
) {
    let body = draw_widget_header(painter, rect, scale, alpha, accent, font_base, &layer.name);
    if !body.is_positive() {
        return;
    }
    let metrics = [("CPU 负载", 0.62), ("设备温度", 0.44), ("带宽占用", 0.78)];
    let row_h = (body.height() / 3.3).clamp(16.0, 40.0);
    for (i, (label, frac)) in metrics.iter().enumerate() {
        let y = body.top() + i as f32 * (row_h + 3.0);
        painter.text(
            pos2(body.left(), y),
            Align2::LEFT_TOP,
            format!("{label}  {:.0}%", frac * 100.0),
            FontId::proportional((font_base * 0.75).clamp(8.0, 14.0)),
            Color32::from_rgba_unmultiplied(195, 206, 220, (235.0 * alpha) as u8),
        );
        let bar = Rect::from_min_size(pos2(body.left(), y + 14.0), vec2(body.width(), 5.0));
        painter.rect_filled(bar, 2.5, Color32::from_rgba_unmultiplied(255, 255, 255, 22));
        painter.rect_filled(
            Rect::from_min_size(bar.min, vec2(bar.width() * frac, bar.height())),
            2.5,
            accent,
        );
    }
}

fn draw_bar_preview(painter: &Painter, rect: Rect, accent: Color32, alpha: f32) {
    if !rect.is_positive() {
        return;
    }
    let bars = [0.48, 0.76, 0.36, 0.92, 0.64];
    let step = rect.width() / bars.len() as f32;
    let w = (step * 0.56).max(3.0);
    for (i, frac) in bars.iter().enumerate() {
        let h = rect.height() * frac;
        let x = rect.left() + step * (i as f32 + 0.5) - w * 0.5;
        let r = Rect::from_min_size(pos2(x, rect.bottom() - h), vec2(w, h));
        painter.rect_filled(
            r,
            1.5,
            accent.gamma_multiply((0.65 + i as f32 * 0.08) * alpha),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use digitaltwin_scene::{WidgetConfig, WidgetStyle};
    use egui::{ColorImage, LayerId, TextureOptions};

    fn sample_panel_layer(border_style: WidgetBorderStyle) -> LayerNode {
        LayerNode {
            id: "panel-1".into(),
            name: "Panel".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Shape,
            preset_id: None,
            center: [0.0, 0.0, 0.0],
            size: [200.0, 120.0, 1.0],
            color: [0.2, 0.5, 0.9],
            hidden: false,
            locked: false,
            style: WidgetStyle {
                border_width: 2.0,
                border_radius: 4.0,
                border_style,
                border_color: Some([255, 102, 51, 255]),
                panel_background: Some([26, 51, 77, 230]),
                ..WidgetStyle::default()
            },
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        }
    }

    #[test]
    fn draws_widget_borders_for_all_border_styles() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(200.0, 120.0));
        let mut frames = Vec::new();
        for style in [
            WidgetBorderStyle::Solid,
            WidgetBorderStyle::Dashed,
            WidgetBorderStyle::Dotted,
            WidgetBorderStyle::None,
        ] {
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            let painter = ctx.layer_painter(LayerId::background());
            draw_widget_border(&painter, rect, 4.0, 2.0, Color32::WHITE, style);
            let mut frame = ctx.end_pass();
            frame.textures_delta.clear();
            frames.push(frame.shapes);
        }
        // Solid: stroke rect/path inside rect with non-zero white stroke.
        assert!(
            frames[0].iter().any(|s| match &s.shape {
                Shape::Rect(r) =>
                    r.rect == rect && r.stroke.color == Color32::WHITE && r.stroke.width > 0.0,
                Shape::Path(p) =>
                    p.stroke.color == egui::epaint::ColorMode::Solid(Color32::WHITE)
                        && p.points.iter().all(|pt| rect.expand(2.0).contains(*pt)),
                _ => false,
            }),
            "solid border must emit stroked rect/path inside bounds"
        );
        // Dashed: multiple LineSegment/Path segments inside rect.
        let dash_count = frames[1]
            .iter()
            .filter(|s| match &s.shape {
                Shape::LineSegment { points, stroke } => {
                    stroke.color == Color32::WHITE
                        && points.iter().all(|pt| rect.expand(2.0).contains(*pt))
                }
                Shape::Path(p) => {
                    p.stroke.color == egui::epaint::ColorMode::Solid(Color32::WHITE)
                        && p.points.iter().all(|pt| rect.expand(2.0).contains(*pt))
                }
                _ => false,
            })
            .count();
        assert!(
            dash_count >= 4,
            "dashed border must emit multiple segments inside rect, got {dash_count}"
        );
        // Dotted: multiple Circle/Rect dots inside rect.
        let dot_count = frames[2]
            .iter()
            .filter(|s| match &s.shape {
                Shape::Circle(c) => c.fill == Color32::WHITE && rect.expand(2.0).contains(c.center),
                Shape::Rect(r) => {
                    r.fill == Color32::WHITE && rect.expand(2.0).contains(r.rect.center())
                }
                Shape::Path(p) => p.points.iter().all(|pt| rect.expand(2.0).contains(*pt)),
                _ => false,
            })
            .count();
        assert!(
            dot_count >= 4,
            "dotted border must emit multiple dots inside rect, got {dot_count}"
        );
        assert_eq!(frames[3].len(), 0, "none border must not emit shapes");
    }

    #[test]
    fn draws_panel_background_media_with_fill_modes_and_blur() {
        let ctx = egui::Context::default();
        let tex = ctx.load_texture(
            "panel-bg",
            ColorImage::filled([32, 32], Color32::LIGHT_BLUE),
            TextureOptions::default(),
        );
        let tex_id = tex.id();
        let mut textures = FxHashMap::default();
        textures.insert("bg-key".to_owned(), (tex_id, [32.0, 32.0]));
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(128.0, 96.0));
        let uv_tl = pos2(0.0, 0.0);
        let uv_br = pos2(1.0, 1.0);
        for mode in [
            BackgroundFillMode::Stretch,
            BackgroundFillMode::Tile,
            BackgroundFillMode::None,
        ] {
            let mut layer = sample_panel_layer(WidgetBorderStyle::Dashed);
            layer.style.panel_background_media_key = Some("bg-key".into());
            layer.style.panel_background_fill_mode = mode;
            layer.style.panel_background_blur_px = 16.0;
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            let painter = ctx.layer_painter(LayerId::background());
            draw_widget_panel_bg(&painter, rect, 4.0, 1.0, 1.0, &layer, &textures);
            let mut frame = ctx.end_pass();
            frame.textures_delta.clear();

            let meshes: Vec<(&Rect, &egui::Mesh)> = frame
                .shapes
                .iter()
                .filter_map(|s| match &s.shape {
                    Shape::Mesh(m) if m.texture_id == tex_id => Some((&s.clip_rect, m.as_ref())),
                    _ => None,
                })
                .collect();
            match mode {
                BackgroundFillMode::Stretch => {
                    assert_eq!(meshes.len(), 1);
                    assert_eq!(meshes[0].1.calc_bounds(), rect);
                    assert!(meshes[0].1.vertices.iter().any(|v| v.uv == uv_tl));
                    assert!(meshes[0].1.vertices.iter().any(|v| v.uv == uv_br));
                }
                BackgroundFillMode::Tile => {
                    assert!(
                        meshes.len() >= 12,
                        "expected >=12 tile meshes (4x3), got {}",
                        meshes.len()
                    );
                    assert!(meshes.iter().all(|(clip, _)| **clip == rect));
                }
                BackgroundFillMode::None => {
                    assert_eq!(meshes.len(), 1);
                    let expected = Rect::from_center_size(rect.center(), vec2(32.0, 32.0));
                    assert_eq!(meshes[0].1.calc_bounds(), expected);
                    assert_eq!(*meshes[0].0, rect);
                }
            }
            let last_mesh_idx = frame
                .shapes
                .iter()
                .rposition(|s| matches!(s.shape, Shape::Mesh(_)))
                .expect("expected mesh");
            let has_blur_after = frame.shapes[last_mesh_idx + 1..]
                .iter()
                .any(|s| match &s.shape {
                    Shape::Rect(r) => r.rect == rect && r.fill.a() > 0,
                    _ => false,
                });
            assert!(
                has_blur_after,
                "expected blur overlay Rect after textured mesh for {mode:?}"
            );
        }
    }

    #[test]
    fn draws_panel_chrome_media_background_across_non_chart_and_placeholder_chart_widgets() {
        let ctx = egui::Context::default();
        let tex = ctx.load_texture(
            "chrome-bg",
            ColorImage::filled([32, 32], Color32::LIGHT_BLUE),
            TextureOptions::default(),
        );
        let tex_id = tex.id();
        let mut textures = FxHashMap::default();
        textures.insert("bg-key".to_owned(), (tex_id, [32.0, 32.0]));
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(200.0, 120.0));
        let cases = [
            (WidgetCategory::Suite, Some("suite-device-card"), false),
            (WidgetCategory::Text, Some("text-kpi"), false),
            (WidgetCategory::Map, Some("map-flyline"), false),
            (WidgetCategory::Chart, None, false),
        ];
        for (category, preset_id, has_chart) in cases {
            let mut layer = sample_panel_layer(WidgetBorderStyle::Solid);
            layer.category = category;
            layer.preset_id = preset_id.map(str::to_owned);
            layer.has_chart = has_chart;
            layer.style.panel_background = None;
            layer.style.panel_background_media_key = Some("bg-key".into());
            layer.style.panel_background_fill_mode = BackgroundFillMode::Stretch;

            let charts = FxHashMap::default();
            let controls = FxHashMap::default();
            let media = FxHashMap::default();
            let kits = FxHashMap::default();
            let media_runtimes = FxHashMap::default();
            let mut media_views = FxHashMap::default();
            let mut chart_interactions = FxHashMap::default();
            let mut widget_events = Vec::new();
            let mut data = RenderContextData {
                charts: &charts,
                controls: &controls,
                media: &media,
                kits: &kits,
                media_runtimes: &media_runtimes,
                media_views: &mut media_views,
                textures: &textures,
                chart_interactions: &mut chart_interactions,
                pointer_press: None,
                pointer: None,
                editor_hovered_layer: None,
                clicked: false,
                primary_down: false,
                double_clicked: false,
                map2d_editing_layer_id: None,
                elapsed_sec: 0.0,
                unix_time_sec: 0.0,
                projected_3d_boxes: &[],
                projected_3d_gizmo: None,
                hud_3d: None,
                widget_events: &mut widget_events,
                #[cfg(feature = "map2d")]
                map2d: None,
            };

            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            let painter = ctx.layer_painter(LayerId::background());
            draw_layer_widget(&painter, &painter, &layer, rect, 1.0, 1.0, false, &mut data);
            let mut frame = ctx.end_pass();
            frame.textures_delta.clear();

            let mesh = frame
                .shapes
                .iter()
                .find_map(|s| match &s.shape {
                    Shape::Mesh(m) if m.texture_id == tex_id => Some(m),
                    _ => None,
                })
                .unwrap_or_else(|| {
                    panic!("expected panel background media mesh for {category:?} / {preset_id:?}")
                });
            assert_eq!(mesh.calc_bounds(), rect);
            assert!(mesh.vertices.iter().any(|v| v.uv == pos2(0.0, 0.0)));
            assert!(mesh.vertices.iter().any(|v| v.uv == pos2(1.0, 1.0)));
        }
    }

    fn run_layer_widget_pass(
        ctx: &egui::Context,
        rect: Rect,
        layer: &LayerNode,
        controls: &FxHashMap<String, digitaltwin_controls::Control>,
        textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    ) -> Vec<egui::epaint::ClippedShape> {
        let charts = FxHashMap::default();
        let media = FxHashMap::default();
        let kits = FxHashMap::default();
        let media_runtimes = FxHashMap::default();
        let mut media_views = FxHashMap::default();
        let mut chart_interactions = FxHashMap::default();
        let mut widget_events = Vec::new();
        let mut data = RenderContextData {
            charts: &charts,
            controls,
            media: &media,
            kits: &kits,
            media_runtimes: &media_runtimes,
            media_views: &mut media_views,
            textures,
            chart_interactions: &mut chart_interactions,
            pointer_press: None,
            pointer: None,
            editor_hovered_layer: None,
            clicked: false,
            primary_down: false,
            double_clicked: false,
            map2d_editing_layer_id: None,
            elapsed_sec: 0.0,
            unix_time_sec: 0.0,
            projected_3d_boxes: &[],
            projected_3d_gizmo: None,
            hud_3d: None,
            widget_events: &mut widget_events,
            #[cfg(feature = "map2d")]
            map2d: None,
        };
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        draw_layer_widget(&painter, &painter, layer, rect, 1.0, 1.0, false, &mut data);
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        frame.shapes
    }

    #[test]
    fn kit_panel_renders_transparent_and_textured_without_legacy_kpi_chrome() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(220.0, 140.0));
        let controls = FxHashMap::default();
        let empty_textures = FxHashMap::default();

        for preset in ["kit-panel", "kit-popup", "kit-group"] {
            let mut transparent_layer = sample_panel_layer(WidgetBorderStyle::Solid);
            transparent_layer.category = WidgetCategory::Suite;
            transparent_layer.preset_id = Some(preset.into());
            transparent_layer.style.border_width = 0.0;
            transparent_layer.style.panel_background = Some([0, 0, 0, 0]);
            transparent_layer.style.panel_background_media_key = None;

            let shapes =
                run_layer_widget_pass(&ctx, rect, &transparent_layer, &controls, &empty_textures);
            assert!(
                shapes.is_empty(),
                "transparent {preset} with zero border must emit no shapes"
            );
        }

        let tex = ctx.load_texture(
            "kit-panel-bg",
            ColorImage::filled([32, 32], Color32::LIGHT_BLUE),
            TextureOptions::default(),
        );
        let tex_id = tex.id();
        let mut textures = FxHashMap::default();
        textures.insert("kit-bg".to_owned(), (tex_id, [32.0, 32.0]));

        let mut textured_layer = sample_panel_layer(WidgetBorderStyle::Solid);
        textured_layer.category = WidgetCategory::Suite;
        textured_layer.preset_id = Some("kit-panel".into());
        textured_layer.style.border_width = 2.0;
        textured_layer.style.panel_background = Some([20, 40, 60, 180]);
        textured_layer.style.panel_background_media_key = Some("kit-bg".into());
        textured_layer.style.panel_background_fill_mode = BackgroundFillMode::Stretch;

        let shapes = run_layer_widget_pass(&ctx, rect, &textured_layer, &controls, &textures);
        assert!(shapes.iter().any(|s| matches!(
            &s.shape,
            Shape::Rect(r) if r.rect == rect && r.fill == Color32::from_rgba_unmultiplied(20, 40, 60, 180)
        )));
        assert!(shapes.iter().any(|s| matches!(
            &s.shape,
            Shape::Mesh(m) if m.texture_id == tex_id && m.calc_bounds() == rect
        )));
        assert!(shapes.iter().any(|s| matches!(
            &s.shape,
            Shape::Rect(r) if r.rect == rect && r.stroke.width == 2.0
        )));
        assert!(
            !shapes.iter().any(|s| matches!(&s.shape, Shape::Text(_))),
            "kit-panel must not draw legacy suite-kpi-panel text"
        );
    }

    #[test]
    fn text_and_control_widgets_paint_panel_media_background_before_transparent_foreground() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(200.0, 80.0));
        let tex = ctx.load_texture(
            "widget-media-bg",
            ColorImage::filled([32, 32], Color32::LIGHT_BLUE),
            TextureOptions::default(),
        );
        let tex_id = tex.id();
        let mut textures = FxHashMap::default();
        textures.insert("bg-key".to_owned(), (tex_id, [32.0, 32.0]));
        let empty_controls = FxHashMap::default();

        let mut metric = sample_panel_layer(WidgetBorderStyle::Solid);
        metric.category = WidgetCategory::Text;
        metric.preset_id = Some("text-metric".into());
        metric.style.border_width = 0.0;
        metric.style.panel_background = Some([0, 0, 0, 0]);
        metric.style.panel_background_media_key = Some("bg-key".into());
        metric.style.panel_background_fill_mode = BackgroundFillMode::Stretch;
        metric.widget_config.value = Some("42".into());

        let metric_shapes = run_layer_widget_pass(&ctx, rect, &metric, &empty_controls, &textures);
        let mesh_idx = metric_shapes
            .iter()
            .position(|s| matches!(&s.shape, Shape::Mesh(m) if m.texture_id == tex_id))
            .expect("text-metric must emit background media mesh");
        let text_idx = metric_shapes
            .iter()
            .position(|s| matches!(&s.shape, Shape::Text(_)))
            .expect("text-metric must emit value text");
        assert!(mesh_idx < text_idx);
        assert!(
            !metric_shapes
                .iter()
                .any(|s| matches!(&s.shape, Shape::Rect(r) if r.fill.a() > 0)),
            "transparent text-metric must not cover background media with filled rect"
        );

        let mut control_layer = sample_panel_layer(WidgetBorderStyle::Solid);
        control_layer.id = "ctrl-kit".into();
        control_layer.category = WidgetCategory::Control;
        control_layer.preset_id = Some("control-button".into());
        control_layer.style.border_width = 0.0;
        control_layer.style.panel_background = Some([0, 0, 0, 0]);
        control_layer.style.panel_background_media_key = Some("bg-key".into());
        control_layer.style.panel_background_fill_mode = BackgroundFillMode::Stretch;

        let mut controls = FxHashMap::default();
        controls.insert(
            "ctrl-kit".to_owned(),
            digitaltwin_controls::Control {
                kind: digitaltwin_controls::ControlKind::Button,
                label: "启动".into(),
                value: String::new(),
                unit: String::new(),
                items: Vec::new(),
                active: 0,
                checked: false,
                min: 0.0,
                max: 100.0,
                number: 0.0,
                foreground: 0xFFFF_FFFF,
                background: 0x1122_33FF,
                accent: 0x0088_FFFF,
                design_width: 200.0,
                design_height: 80.0,
                year: 2026,
                month: 11,
                first_weekday: 0,
                days_in_month: 30,
                today: 1,
                visible: true,
                style: None,
            },
        );
        let control_shapes =
            run_layer_widget_pass(&ctx, rect, &control_layer, &controls, &textures);
        let ctrl_mesh_idx = control_shapes
            .iter()
            .position(|s| matches!(&s.shape, Shape::Mesh(m) if m.texture_id == tex_id))
            .expect("control must emit background media mesh");
        let ctrl_text_idx = control_shapes
            .iter()
            .position(|s| matches!(&s.shape, Shape::Text(_)))
            .expect("control must emit label text");
        assert!(ctrl_mesh_idx < ctrl_text_idx);
        assert!(
            !control_shapes
                .iter()
                .any(|s| matches!(&s.shape, Shape::Rect(r) if r.fill.a() > 0)),
            "transparent control must not cover background media with panel fill"
        );
    }

    #[test]
    fn dtkt_kit_snapshot_renders_and_emits_widget_feedback() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(240.0, 80.0));
        let mut layer = sample_panel_layer(WidgetBorderStyle::Solid);
        layer.id = "kit-tabs-1".into();
        layer.category = WidgetCategory::Suite;
        layer.preset_id = Some("kit-panel".into());

        let mut kits = FxHashMap::default();
        kits.insert(
            "kit-tabs-1".to_owned(),
            digitaltwin_kits::KitVisual {
                kind: digitaltwin_kits::KitKind::PanelTab,
                tab_height: 32.0,
                items: vec![
                    digitaltwin_kits::KitItem {
                        label: "总览".into(),
                        ..digitaltwin_kits::KitItem::default()
                    },
                    digitaltwin_kits::KitItem {
                        label: "详情".into(),
                        ..digitaltwin_kits::KitItem::default()
                    },
                ],
                ..digitaltwin_kits::KitVisual::default()
            },
        );

        let charts = FxHashMap::default();
        let controls = FxHashMap::default();
        let media = FxHashMap::default();
        let textures = FxHashMap::default();
        let media_runtimes = FxHashMap::default();
        let mut media_views = FxHashMap::default();
        let mut chart_interactions = FxHashMap::default();
        let mut widget_events = Vec::new();
        let mut data = RenderContextData {
            charts: &charts,
            controls: &controls,
            media: &media,
            kits: &kits,
            media_runtimes: &media_runtimes,
            media_views: &mut media_views,
            textures: &textures,
            chart_interactions: &mut chart_interactions,
            pointer_press: None,
            pointer: Some(pos2(180.0, 16.0)),
            editor_hovered_layer: None,
            clicked: true,
            primary_down: false,
            double_clicked: false,
            map2d_editing_layer_id: None,
            elapsed_sec: 0.0,
            unix_time_sec: 0.0,
            projected_3d_boxes: &[],
            projected_3d_gizmo: None,
            hud_3d: None,
            widget_events: &mut widget_events,
            #[cfg(feature = "map2d")]
            map2d: None,
        };
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        draw_layer_widget(&painter, &painter, &layer, rect, 1.0, 1.0, true, &mut data);
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();

        assert!(!frame.shapes.is_empty());
        assert_eq!(
            widget_events,
            vec![WidgetClickFeedback {
                layer_id: "kit-tabs-1".into(),
                kind: "kit".into(),
                value: "tab:1".into(),
            }]
        );
    }

    #[test]
    fn hybrid_media_and_kit_layer_draws_media_pedestal_under_main_visual() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(960.0, 540.0));
        let mut layer = sample_panel_layer(WidgetBorderStyle::None);
        layer.id = "main-vis-1".into();
        layer.category = WidgetCategory::Suite;
        layer.preset_id = Some("kit-panel".into());
        layer.style.border_width = 0.0;

        let tex = ctx.load_texture(
            "video-poster",
            ColorImage::filled([16, 16], Color32::WHITE),
            TextureOptions::default(),
        );
        let tex_id = tex.id();
        let mut textures = FxHashMap::default();
        textures.insert("main-vis-1".to_owned(), (tex_id, [16.0, 16.0]));

        let mut media = FxHashMap::default();
        media.insert(
            "main-vis-1".to_owned(),
            digitaltwin_media::Media {
                kind: digitaltwin_media::MediaKind::Video,
                src_urls: vec!["/kits/assets/pedestal.mp4".into()],
                ..digitaltwin_media::Media::default()
            },
        );
        let mut kits = FxHashMap::default();
        kits.insert(
            "main-vis-1".to_owned(),
            digitaltwin_kits::KitVisual {
                kind: digitaltwin_kits::KitKind::MainVisual,
                kpi_items: vec![digitaltwin_kits::KitItem {
                    label: "在途订单".into(),
                    value: "53699".into(),
                    ..digitaltwin_kits::KitItem::default()
                }],
                items: vec![digitaltwin_kits::KitItem {
                    label: "服装".into(),
                    ..digitaltwin_kits::KitItem::default()
                }],
                ..digitaltwin_kits::KitVisual::default()
            },
        );

        let charts = FxHashMap::default();
        let controls = FxHashMap::default();
        let media_runtimes = FxHashMap::default();
        let mut media_views = FxHashMap::default();
        let mut chart_interactions = FxHashMap::default();
        let mut widget_events = Vec::new();
        let mut data = RenderContextData {
            charts: &charts,
            controls: &controls,
            media: &media,
            kits: &kits,
            media_runtimes: &media_runtimes,
            media_views: &mut media_views,
            textures: &textures,
            chart_interactions: &mut chart_interactions,
            pointer_press: None,
            pointer: None,
            editor_hovered_layer: None,
            clicked: false,
            primary_down: false,
            double_clicked: false,
            map2d_editing_layer_id: None,
            elapsed_sec: 1.0,
            unix_time_sec: 0.0,
            projected_3d_boxes: &[],
            projected_3d_gizmo: None,
            hud_3d: None,
            widget_events: &mut widget_events,
            #[cfg(feature = "map2d")]
            map2d: None,
        };

        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        draw_layer_widget(&painter, &painter, &layer, rect, 0.5, 1.0, false, &mut data);
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();

        let mesh_idx = frame
            .shapes
            .iter()
            .position(|s| matches!(&s.shape, Shape::Mesh(m) if m.texture_id == tex_id))
            .expect("hybrid DTMD media pedestal must render");
        let text_idx = frame
            .shapes
            .iter()
            .position(|s| matches!(&s.shape, Shape::Text(t) if t.galley.job.text == "53699"))
            .expect("hybrid DTKT MainVisual overlay must render on top of media");
        assert!(
            mesh_idx < text_idx,
            "media pedestal must paint beneath MainVisual overlay"
        );
    }

    #[test]
    fn draw_layer_widget_never_panics_on_tiny_rects() {
        let ctx = egui::Context::default();
        let tiny_rect = Rect::from_min_size(pos2(0.0, 0.0), vec2(4.0, 4.0));
        let presets: &[Option<&str>] = &[
            Some("text-title"),
            Some("text-kpi"),
            Some("text-clock"),
            Some("text-marquee"),
            Some("ui-title"),
            None,
        ];
        for preset in presets {
            let mut layer = sample_panel_layer(WidgetBorderStyle::Solid);
            layer.id = "tiny-header".into();
            layer.name = "标题".into();
            layer.category = WidgetCategory::Text;
            layer.preset_id = preset.map(str::to_owned);
            layer.style.border_radius = 12.0;
            layer.style.font_size = 22.0;
            layer.widget_config.title = Some("数字孪生区域综合态势大屏".to_owned());
            layer.widget_config.subtitle = Some("2D↔3D 双向联动".to_owned());

            let charts = FxHashMap::default();
            let controls = FxHashMap::default();
            let media = FxHashMap::default();
            let kits = FxHashMap::default();
            let media_runtimes = FxHashMap::default();
            let textures = FxHashMap::default();
            let mut media_views = FxHashMap::default();
            let mut chart_interactions = FxHashMap::default();
            let mut widget_events = Vec::new();
            let mut data = RenderContextData {
                charts: &charts,
                controls: &controls,
                media: &media,
                kits: &kits,
                media_runtimes: &media_runtimes,
                media_views: &mut media_views,
                textures: &textures,
                chart_interactions: &mut chart_interactions,
                pointer_press: None,
                pointer: None,
                editor_hovered_layer: None,
                clicked: false,
                primary_down: false,
                double_clicked: false,
                map2d_editing_layer_id: None,
                elapsed_sec: 1.0,
                unix_time_sec: 1_700_000_000.0,
                projected_3d_boxes: &[],
                projected_3d_gizmo: None,
                hud_3d: None,
                widget_events: &mut widget_events,
                #[cfg(feature = "map2d")]
                map2d: None,
            };

            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), vec2(100.0, 100.0))),
                ..Default::default()
            });
            let painter = ctx.layer_painter(LayerId::background());
            draw_layer_widget(
                &painter, &painter, &layer, tiny_rect, 0.5, 1.0, false, &mut data,
            );
            let mut frame = ctx.end_pass();
            frame.textures_delta.clear();
        }
    }

    #[test]
    fn build_nine_patch_mesh_tessellates_grid_and_clamps_insets() {
        let tex_id = egui::TextureId::Managed(42);
        let rect = Rect::from_min_size(pos2(0.0, 0.0), vec2(200.0, 120.0));
        let full = build_nine_patch_mesh(
            tex_id,
            rect,
            [64.0, 64.0],
            [10.0, 12.0, 14.0, 16.0],
            1.0,
            Color32::WHITE,
        );
        assert_eq!(full.vertices.len(), 36);
        assert_eq!(full.indices.len(), 54);

        let zero = build_nine_patch_mesh(
            tex_id,
            rect,
            [64.0, 64.0],
            [0.0, 0.0, 0.0, 0.0],
            1.0,
            Color32::WHITE,
        );
        assert_eq!(zero.vertices.len(), 4);
        assert_eq!(zero.indices.len(), 6);

        let oversized = build_nine_patch_mesh(
            tex_id,
            rect,
            [32.0, 32.0],
            [40.0, 40.0, 40.0, 40.0],
            2.0,
            Color32::WHITE,
        );
        assert!(
            oversized
                .vertices
                .iter()
                .all(|v| v.pos.x.is_finite() && v.pos.y.is_finite())
        );
        assert!(!oversized.indices.is_empty());
    }

    #[test]
    fn media_widget_applies_rotate_x_and_rotate_y_foreshortening_and_bg_blur() {
        let mut layer = sample_panel_layer(WidgetBorderStyle::None);
        layer.id = "media-rot-1".into();
        layer.name = "旋转图片".into();
        layer.category = WidgetCategory::Media;
        layer.preset_id = Some("media-image".into());
        layer.style.border_width = 0.0;
        layer.style.rotate_x_deg = 60.0;
        layer.style.rotate_y_deg = 60.0;
        layer.style.panel_background = Some([20, 30, 40, 200]);

        let mut media = FxHashMap::default();
        media.insert(
            layer.id.clone(),
            digitaltwin_media::Media {
                kind: digitaltwin_media::MediaKind::Image,
                src_urls: vec!["https://example.com/a.png".into()],
                show_background: true,
                background_url: "https://example.com/bg.png".into(),
                background_fit: 0,
                background_blur: 20.0,
                ..digitaltwin_media::Media::default()
            },
        );
        let fg_tex = egui::TextureId::Managed(11);
        let bg_tex = egui::TextureId::Managed(12);
        let mut textures = FxHashMap::default();
        textures.insert(layer.id.clone(), (fg_tex, [200.0, 200.0]));
        textures.insert(format!("{}::bg", layer.id), (bg_tex, [200.0, 200.0]));

        let charts = FxHashMap::default();
        let controls = FxHashMap::default();
        let kits = FxHashMap::default();
        let media_runtimes = FxHashMap::default();
        let mut media_views = FxHashMap::default();
        let mut chart_interactions = FxHashMap::default();
        let mut widget_events = Vec::new();
        let mut data = RenderContextData {
            charts: &charts,
            controls: &controls,
            media: &media,
            kits: &kits,
            media_runtimes: &media_runtimes,
            media_views: &mut media_views,
            textures: &textures,
            chart_interactions: &mut chart_interactions,
            pointer_press: None,
            pointer: None,
            editor_hovered_layer: None,
            clicked: false,
            primary_down: false,
            double_clicked: false,
            map2d_editing_layer_id: None,
            elapsed_sec: 0.0,
            unix_time_sec: 0.0,
            projected_3d_boxes: &[],
            projected_3d_gizmo: None,
            hud_3d: None,
            widget_events: &mut widget_events,
            #[cfg(feature = "map2d")]
            map2d: None,
        };

        let ctx = egui::Context::default();
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), vec2(600.0, 400.0))),
            ..Default::default()
        });
        let rect = Rect::from_min_size(pos2(100.0, 100.0), vec2(200.0, 200.0));
        let painter = ctx.layer_painter(LayerId::background());
        draw_layer_widget(&painter, &painter, &layer, rect, 1.0, 1.0, false, &mut data);
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();

        let fg_mesh = frame
            .shapes
            .iter()
            .find_map(|s| match &s.shape {
                Shape::Mesh(m) if m.texture_id == fg_tex => Some(m),
                _ => None,
            })
            .expect("expected foreground media mesh");
        let bg_mesh = frame
            .shapes
            .iter()
            .find_map(|s| match &s.shape {
                Shape::Mesh(m) if m.texture_id == bg_tex => Some(m),
                _ => None,
            })
            .expect("expected background media mesh");
        let bounds = fg_mesh.calc_bounds();
        assert!(
            (bounds.width() - 100.0).abs() < 1.5,
            "cos(60°)*200 ≈ 100, got {}",
            bounds.width()
        );
        assert!(
            (bounds.height() - 100.0).abs() < 1.5,
            "cos(60°)*200 ≈ 100, got {}",
            bounds.height()
        );
        assert!((bounds.center().x - 200.0).abs() < 1.0);
        assert!((bounds.center().y - 200.0).abs() < 1.0);
        assert!((bg_mesh.calc_bounds().width() - 100.0).abs() < 1.5);
    }

    #[test]
    fn media_widget_mouse_through_blocks_clicks_and_carousel_distinguishes_arrow_vs_image() {
        let mut carousel_layer = sample_panel_layer(WidgetBorderStyle::None);
        carousel_layer.id = "car-route-1".into();
        carousel_layer.category = WidgetCategory::Media;
        carousel_layer.preset_id = Some("media-carousel".into());

        let mut media = FxHashMap::default();
        media.insert(
            carousel_layer.id.clone(),
            digitaltwin_media::Media {
                kind: digitaltwin_media::MediaKind::Carousel,
                src_urls: vec!["a.png".into(), "b.png".into()],
                arrows: digitaltwin_media::Arrows::Always,
                indicator_enabled: true,
                ..digitaltwin_media::Media::default()
            },
        );
        let charts = FxHashMap::default();
        let controls = FxHashMap::default();
        let kits = FxHashMap::default();
        let media_runtimes = FxHashMap::default();
        let textures = FxHashMap::default();
        let rect = Rect::from_min_size(pos2(100.0, 100.0), vec2(200.0, 120.0));

        let run_click = |layer: &LayerNode, pt: Pos2| -> Vec<WidgetClickFeedback> {
            let mut media_views = FxHashMap::default();
            let mut chart_interactions = FxHashMap::default();
            let mut widget_events = Vec::new();
            let mut data = RenderContextData {
                charts: &charts,
                controls: &controls,
                media: &media,
                kits: &kits,
                media_runtimes: &media_runtimes,
                media_views: &mut media_views,
                textures: &textures,
                chart_interactions: &mut chart_interactions,
                pointer_press: None,
                pointer: Some(pt),
                editor_hovered_layer: None,
                clicked: true,
                primary_down: false,
                double_clicked: false,
                map2d_editing_layer_id: None,
                elapsed_sec: 0.0,
                unix_time_sec: 0.0,
                projected_3d_boxes: &[],
                projected_3d_gizmo: None,
                hud_3d: None,
                widget_events: &mut widget_events,
                #[cfg(feature = "map2d")]
                map2d: None,
            };
            let ctx = egui::Context::default();
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), vec2(600.0, 400.0))),
                ..Default::default()
            });
            let painter = ctx.layer_painter(LayerId::background());
            draw_layer_widget(&painter, &painter, layer, rect, 1.0, 1.0, true, &mut data);
            let mut frame = ctx.end_pass();
            frame.textures_delta.clear();
            widget_events
        };

        // Clicking center emits imageClick
        let center_ev = run_click(&carousel_layer, rect.center());
        assert_eq!(center_ev.len(), 1);
        assert_eq!(center_ev[0].value, "{\"cmd\":\"imageClick\"}");

        // Clicking right arrow emits step +1 (never imageClick)
        let right_arrow_pt = pos2(rect.max.x - 16.0, rect.center().y);
        let arrow_ev = run_click(&carousel_layer, right_arrow_pt);
        assert_eq!(arrow_ev.len(), 1);
        assert_eq!(arrow_ev[0].value, "{\"cmd\":\"step\",\"delta\":1}");

        // mouse_through suppresses all media clicks
        carousel_layer.widget_config.mouse_through = true;
        assert!(run_click(&carousel_layer, rect.center()).is_empty());
    }

    #[test]
    fn text_title_renders_panel_background_gradient_css() {
        let mut layer = sample_panel_layer(WidgetBorderStyle::None);
        layer.id = "title-grad".into();
        layer.name = "渐变标题".into();
        layer.category = WidgetCategory::Text;
        layer.preset_id = Some("text-title".into());
        layer.style.panel_background = Some([255, 0, 0, 255]);
        layer.style.panel_background_gradient_css =
            Some("linear-gradient(90deg, #ff0000ff 0%, #0000ffff 100%)".into());

        let ctx = egui::Context::default();
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(Rect::from_min_size(pos2(0.0, 0.0), vec2(400.0, 200.0))),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        draw_title_widget(
            &painter,
            Rect::from_min_size(pos2(20.0, 20.0), vec2(300.0, 120.0)),
            1.0,
            1.0,
            Color32::WHITE,
            14.0,
            &layer,
            &FxHashMap::default(),
            false,
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        let has_red_and_blue_mesh = frame.shapes.iter().any(|cs| {
            if let Shape::Mesh(mesh) = &cs.shape {
                let has_red = mesh
                    .vertices
                    .iter()
                    .any(|v| v.color.r() > 200 && v.color.b() < 40);
                let has_blue = mesh
                    .vertices
                    .iter()
                    .any(|v| v.color.b() > 200 && v.color.r() < 40);
                has_red && has_blue
            } else {
                false
            }
        });
        assert!(
            has_red_and_blue_mesh,
            "draw_title_widget must paint gradient mesh vertices from panel_background_gradient_css"
        );
    }
}
