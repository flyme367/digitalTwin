//! Native Bevy/egui vector, gradient, 9-slice texture, and interactive rendering for `DTKT` kits.

use rustc_hash::FxHashMap;
use std::borrow::Cow;
use std::f32::consts::FRAC_PI_2;
use std::fmt::Write as _;

use bevy_egui::egui::epaint::Mesh;
use bevy_egui::egui::epaint::Shape;
use bevy_egui::egui::epaint::Vertex;
use bevy_egui::egui::epaint::WHITE_UV;
use bevy_egui::egui::text::LayoutJob;
use bevy_egui::egui::text::TextFormat;
use bevy_egui::egui::{
    Align, Align2, Color32, FontId, Painter, Pos2, Rect, Stroke, StrokeKind, TextureId, pos2, vec2,
};

use crate::model::{
    KitAlign, KitBorderStyle, KitButtonStateStyle, KitFillStyle, KitGradientStop, KitImageFit,
    KitItem, KitKind, KitNinePatch, KitShapeKind, KitTabPosition, KitTextStyle, KitVAlign,
    KitVisual, is_radial_gradient_angle,
};

static EMPTY_FILL: KitFillStyle = KitFillStyle {
    bg_color: 0,
    gradient_angle_deg: 0.0,
    gradient_stops: Vec::new(),
    bg_image_key: String::new(),
    bg_fit: KitImageFit::Stretch,
    nine_patch: KitNinePatch {
        top: 0.0,
        right: 0.0,
        bottom: 0.0,
        left: 0.0,
    },
    border_color: 0,
    border_width: 0.0,
    border_style: KitBorderStyle::Solid,
    border_radius: 0.0,
};

static DEFAULT_TABLE_HEADER_FILL: KitFillStyle = KitFillStyle {
    bg_color: 0x2c6b_b266,
    gradient_angle_deg: 0.0,
    gradient_stops: Vec::new(),
    bg_image_key: String::new(),
    bg_fit: KitImageFit::Stretch,
    nine_patch: KitNinePatch {
        top: 0.0,
        right: 0.0,
        bottom: 0.0,
        left: 0.0,
    },
    border_color: 0,
    border_width: 0.0,
    border_style: KitBorderStyle::Solid,
    border_radius: 0.0,
};

/// Pointer coordinates and click trigger in the layer's local coordinate space.
#[derive(Debug, Clone, Copy, Default)]
pub struct KitPointer {
    /// Cursor position inside the kit's local unrotated space.
    pub position: Option<Pos2>,
    /// Whether a click occurred this frame.
    pub clicked: bool,
}

/// Paints a decoded [`KitVisual`] into `rect` at `elapsed_sec = 0.0` and returns an optional interaction command.
///
/// Commands emitted when `!kit.pass_through` and `pointer` is `Some`:
/// - `"tab:<idx>"` on `PanelTab` tab clicks
/// - `"item:<idx>"` on `ButtonGroup`, `List`, `Table`, or `MainVisual` item clicks
/// - `"page:<idx>"` on `Table` or `List` pager clicks
/// - `"toggle"` on selectable `Button` clicks (`show_selected`)
/// - `"click"` on general kit click targets (`Panel`, `Popup`, `Card`, `Button`, `Weather`, etc.)
#[must_use]
pub fn draw(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    pointer: Option<KitPointer>,
) -> Option<String> {
    draw_with_time(painter, kit, rect, scale, alpha, textures, pointer, 0.0)
}

/// Paints a decoded [`KitVisual`] into `rect` with animation clock `elapsed_sec` and returns an optional interaction command.
#[must_use]
#[allow(clippy::too_many_arguments)]
pub fn draw_with_time(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    pointer: Option<KitPointer>,
    elapsed_sec: f64,
) -> Option<String> {
    if !kit.visible || !rect.is_positive() {
        return None;
    }
    let scale = if scale.is_finite() {
        scale.clamp(0.05, 20.0)
    } else {
        1.0
    };
    let alpha = if alpha.is_finite() {
        alpha.clamp(0.0, 1.0)
    } else {
        1.0
    };
    let elapsed_sec = if elapsed_sec.is_finite() {
        elapsed_sec.max(0.0)
    } else {
        0.0
    };
    let clip_rect = if kit.kind == KitKind::Text
        && kit.single_line
        && kit.fill.bg_color == 0
        && kit.fill.gradient_stops.is_empty()
        && kit.fill.bg_image_key.is_empty()
        && kit.fill.border_width <= 0.0
    {
        let pad_x = (kit.text_style.size * scale * 1.5).max(16.0 * scale);
        Rect::from_min_max(
            pos2(rect.min.x - pad_x, rect.min.y - 2.0 * scale),
            pos2(rect.max.x + pad_x, rect.max.y + 2.0 * scale),
        )
    } else {
        rect
    };
    let painter = painter.with_clip_rect(painter.clip_rect().intersect(clip_rect));
    let interactive_ptr = (!kit.pass_through).then_some(pointer).flatten();
    let hovered_self = interactive_ptr
        .and_then(|p| p.position)
        .is_some_and(|pos| rect.contains(pos));
    let clicked_self = interactive_ptr.is_some_and(|p| p.clicked) && hovered_self;

    match kit.kind {
        KitKind::Panel => {
            draw_fill_style(&painter, &kit.fill, rect, scale, alpha, textures);
            if !kit.subtext.is_empty() {
                let inset = if kit.fill.border_width > 0.0 {
                    (kit.fill.border_width * scale + 2.0 * scale).min(rect.width() * 0.1)
                } else {
                    0.0
                };
                let guide = rect.shrink(inset);
                if guide.is_positive() {
                    let dash_col = unpack_color(0x1087_e4aa, alpha);
                    let stroke = Stroke::new((1.0 * scale).max(0.75), dash_col);
                    let dash = (6.0 * scale).max(3.0);
                    let gap = (4.0 * scale).max(2.0);
                    for (a, b) in [
                        (guide.left_top(), guide.right_top()),
                        (guide.right_top(), guide.right_bottom()),
                        (guide.right_bottom(), guide.left_bottom()),
                        (guide.left_bottom(), guide.left_top()),
                    ] {
                        let delta = b - a;
                        let len = delta.length();
                        if len > 1.0 {
                            let dir = delta / len;
                            let mut d = 0.0;
                            while d < len {
                                let end = (d + dash).min(len);
                                painter.line_segment([a + dir * d, a + dir * end], stroke);
                                d += dash + gap;
                            }
                        }
                    }
                    painter.text(
                        guide.center(),
                        Align2::CENTER_CENTER,
                        &kit.subtext,
                        FontId::proportional((12.0 * scale).max(8.0)),
                        unpack_color(0x94a3_b8e6, alpha),
                    );
                }
            }
            if !kit.text.is_empty() {
                draw_styled_text(&painter, &kit.text_style, rect, &kit.text, scale, alpha);
            }
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::Popup => {
            let mask = unpack_color(kit.mask_color, alpha);
            if mask.a() > 0 {
                painter.rect_filled(rect, 0.0, mask);
            }
            draw_fill_style(&painter, &kit.fill, rect, scale, alpha, textures);
            let header_h = (38.0 * scale).min(rect.height() * 0.28);
            let header_rect = Rect::from_min_size(rect.min, vec2(rect.width(), header_h));
            let has_child_header = (kit.control_flags & 8) != 0;
            if !has_child_header || !kit.text.is_empty() {
                let title_text = if kit.text.is_empty() {
                    "弹窗的标题"
                } else {
                    kit.text.as_str()
                };
                let title_rect = Rect::from_min_max(
                    pos2(header_rect.left() + 16.0 * scale, header_rect.top()),
                    pos2(
                        (header_rect.right() - 40.0 * scale).max(header_rect.left() + 24.0 * scale),
                        header_rect.bottom(),
                    ),
                );
                let mut title_style = kit.text_style;
                title_style.align = KitAlign::Left;
                if title_style.size <= 0.0 {
                    title_style.size = 15.0;
                }
                draw_styled_text(&painter, &title_style, title_rect, title_text, scale, alpha);
                let divider_col = unpack_color(
                    if kit.table_grid_color != 0 {
                        kit.table_grid_color
                    } else {
                        0x1087_e499
                    },
                    alpha,
                );
                painter.line_segment(
                    [
                        pos2(rect.left() + 12.0 * scale, header_rect.bottom()),
                        pos2(rect.right() - 12.0 * scale, header_rect.bottom()),
                    ],
                    Stroke::new((1.0 * scale).max(0.75), divider_col),
                );
            }
            let mut close_clicked = false;
            if (kit.control_flags & 4) != 0 {
                let close_sz = (kit.control_size * scale).clamp(8.0 * scale, 28.0 * scale);
                let cx = rect.right() - kit.control_offset_x.max(8.0) * scale - close_sz * 0.5;
                let cy = rect.top()
                    + (kit.control_offset_y.max(8.0) * scale + close_sz * 0.5)
                        .min(header_rect.center().y.max(rect.top() + close_sz * 0.5));
                let half = close_sz * 0.38;
                let close_col = unpack_color(
                    if kit.table_even_bg != 0 {
                        kit.table_even_bg
                    } else {
                        0xcbd5_e1ff
                    },
                    alpha,
                );
                let close_stroke = Stroke::new((1.5 * scale).max(1.0), close_col);
                painter.line_segment(
                    [pos2(cx - half, cy - half), pos2(cx + half, cy + half)],
                    close_stroke,
                );
                painter.line_segment(
                    [pos2(cx + half, cy - half), pos2(cx - half, cy + half)],
                    close_stroke,
                );
                let close_hit = Rect::from_center_size(
                    pos2(cx, cy),
                    vec2(
                        (close_sz + 8.0 * scale).max(18.0 * scale),
                        (close_sz + 8.0 * scale).max(18.0 * scale),
                    ),
                );
                close_clicked = interactive_ptr.is_some_and(|p| p.clicked)
                    && interactive_ptr
                        .and_then(|p| p.position)
                        .is_some_and(|pos| close_hit.contains(pos));
            }
            if close_clicked {
                Some("close".to_owned())
            } else {
                clicked_self.then(|| "click".to_owned())
            }
        }
        KitKind::Card => {
            draw_fill_style(&painter, &kit.fill, rect, scale, alpha, textures);
            draw_card(&painter, kit, rect, scale, alpha, textures);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::Button => {
            let active = kit.checked || kit.show_selected;
            let hovered = hovered_self || kit.show_hover;
            let fill = resolve_state_fill(
                &kit.fill,
                kit.hover_style.as_ref(),
                kit.active_style.as_ref(),
                hovered,
                active,
            );
            let text_style = resolve_state_text(
                &kit.text_style,
                kit.hover_style.as_ref(),
                kit.active_style.as_ref(),
                hovered,
                active,
            );
            draw_fill_style(&painter, &fill, rect, scale, alpha, textures);
            let label = if kit.text.is_empty() {
                kit.value.as_str()
            } else {
                kit.text.as_str()
            };
            draw_styled_text(&painter, &text_style, rect, label, scale, alpha);
            if clicked_self {
                Some(if kit.show_selected {
                    "toggle".to_owned()
                } else {
                    "click".to_owned()
                })
            } else {
                None
            }
        }
        KitKind::ButtonGroup => {
            draw_fill_style(&painter, &kit.fill, rect, scale, alpha, textures);
            draw_button_group(&painter, kit, rect, scale, alpha, textures, interactive_ptr)
        }
        KitKind::PanelTab => {
            draw_fill_style(&painter, &kit.fill, rect, scale, alpha, textures);
            draw_panel_tab(&painter, kit, rect, scale, alpha, textures, interactive_ptr)
        }
        KitKind::Weather => {
            draw_fill_style(&painter, &kit.fill, rect, scale, alpha, textures);
            draw_weather(&painter, kit, rect, scale, alpha, textures);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::Table => {
            draw_fill_style(&painter, &kit.fill, rect, scale, alpha, textures);
            draw_table(&painter, kit, rect, scale, alpha, textures, interactive_ptr)
        }
        KitKind::Text => {
            draw_fill_style(&painter, &kit.fill, rect, scale, alpha, textures);
            draw_text_widget(&painter, kit, rect, scale, alpha);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::Trend => {
            draw_fill_style(&painter, &kit.fill, rect, scale, alpha, textures);
            draw_trend(&painter, kit, rect, scale, alpha);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::List => {
            draw_fill_style(&painter, &kit.fill, rect, scale, alpha, textures);
            draw_list(&painter, kit, rect, scale, alpha, textures, interactive_ptr)
        }
        KitKind::Graphical => {
            draw_graphical(&painter, kit, rect, scale, alpha, textures, elapsed_sec);
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::Scene3D => {
            if let Some(scene3d) = kit.scene3d.as_ref() {
                if crate::scene3d_bridge::scene3d_should_load(scene3d) {
                    // Live Bevy Camera3d renders into the transparent viewport cutout underneath;
                    // draw only an optional outer border so the 3D scene is never occluded.
                    if kit.fill.border_width > 0.0 && kit.fill.border_color != 0 {
                        let border_only = KitFillStyle {
                            bg_color: 0,
                            gradient_stops: Vec::new(),
                            bg_image_key: String::new(),
                            ..kit.fill.clone()
                        };
                        draw_fill_style(&painter, &border_only, rect, scale, alpha, textures);
                    }
                } else {
                    if kit.fill.bg_image_key.is_empty()
                        && let Some(cover_url) = crate::scene3d_bridge::scene3d_cover_url(scene3d)
                        && textures.contains_key(&cover_url)
                    {
                        let cover_fill = KitFillStyle {
                            bg_image_key: cover_url,
                            bg_fit: KitImageFit::Cover,
                            ..kit.fill.clone()
                        };
                        draw_fill_style(&painter, &cover_fill, rect, scale, alpha, textures);
                    } else {
                        draw_fill_style(&painter, &kit.fill, rect, scale, alpha, textures);
                    }
                    draw_scene_3d(&painter, kit, rect, scale, alpha, true);
                }
            } else {
                draw_fill_style(&painter, &kit.fill, rect, scale, alpha, textures);
                draw_scene_3d(&painter, kit, rect, scale, alpha, false);
            }
            clicked_self.then(|| "click".to_owned())
        }
        KitKind::MainVisual => {
            draw_fill_style(&painter, &kit.fill, rect, scale, alpha, textures);
            draw_main_visual(
                &painter,
                kit,
                rect,
                scale,
                alpha,
                textures,
                interactive_ptr,
                elapsed_sec,
            )
        }
        KitKind::ProcessEquipment25d => crate::paint_wastewater::draw_process_equipment_25d(
            &painter,
            kit,
            rect,
            scale,
            alpha,
            textures,
            interactive_ptr,
            elapsed_sec,
            clicked_self,
        ),
        KitKind::ProcessChain25d => crate::paint_wastewater::draw_process_chain_25d(
            &painter,
            kit,
            rect,
            scale,
            alpha,
            textures,
            interactive_ptr,
            elapsed_sec,
        ),
        _ => crate::paint_controls::draw_control_kit(
            &painter,
            kit,
            rect,
            scale,
            alpha,
            textures,
            interactive_ptr,
            elapsed_sec,
            clicked_self,
        ),
    }
}

pub(crate) fn unpack_color(packed: u32, alpha: f32) -> Color32 {
    let [r, g, b, a] = packed.to_be_bytes();
    let scaled_a = (f32::from(a) * alpha.clamp(0.0, 1.0))
        .round()
        .clamp(0.0, 255.0) as u8;
    Color32::from_rgba_unmultiplied(r, g, b, scaled_a)
}

fn mix_color(a: Color32, b: Color32, t: f32) -> Color32 {
    let t = t.clamp(0.0, 1.0);
    let [ar, ag, ab, aa] = a.to_srgba_unmultiplied();
    let [br, bg, bb, ba] = b.to_srgba_unmultiplied();
    let lerp_u8 = |x: u8, y: u8| -> u8 {
        f32::from(x)
            .mul_add(1.0 - t, f32::from(y) * t)
            .round()
            .clamp(0.0, 255.0) as u8
    };
    Color32::from_rgba_unmultiplied(
        lerp_u8(ar, br),
        lerp_u8(ag, bg),
        lerp_u8(ab, bb),
        lerp_u8(aa, ba),
    )
}

fn merge_fill(base: &KitFillStyle, overlay: &KitFillStyle) -> KitFillStyle {
    KitFillStyle {
        bg_color: if overlay.bg_color != 0 {
            overlay.bg_color
        } else {
            base.bg_color
        },
        gradient_angle_deg: if overlay.gradient_stops.is_empty() {
            base.gradient_angle_deg
        } else {
            overlay.gradient_angle_deg
        },
        gradient_stops: if overlay.gradient_stops.is_empty() {
            base.gradient_stops.clone()
        } else {
            overlay.gradient_stops.clone()
        },
        bg_image_key: if overlay.bg_image_key.is_empty() {
            base.bg_image_key.clone()
        } else {
            overlay.bg_image_key.clone()
        },
        bg_fit: if overlay.bg_image_key.is_empty() {
            base.bg_fit
        } else {
            overlay.bg_fit
        },
        nine_patch: if overlay.bg_image_key.is_empty() {
            base.nine_patch
        } else {
            overlay.nine_patch
        },
        border_color: if overlay.border_color != 0 {
            overlay.border_color
        } else {
            base.border_color
        },
        border_width: if overlay.border_width > 0.0 {
            overlay.border_width
        } else {
            base.border_width
        },
        border_style: if overlay.border_width > 0.0 {
            overlay.border_style
        } else {
            base.border_style
        },
        border_radius: if overlay.border_radius > 0.0 {
            overlay.border_radius
        } else {
            base.border_radius
        },
    }
}

fn resolve_state_fill<'a>(
    base: &'a KitFillStyle,
    hover: Option<&'a KitButtonStateStyle>,
    active: Option<&'a KitButtonStateStyle>,
    is_hovered: bool,
    is_active: bool,
) -> Cow<'a, KitFillStyle> {
    let hover_fill = is_hovered
        .then(|| hover.and_then(|s| s.fill.as_ref()))
        .flatten();
    let active_fill = is_active
        .then(|| active.and_then(|s| s.fill.as_ref()))
        .flatten();
    match (hover_fill, active_fill) {
        (None, None) => Cow::Borrowed(base),
        (Some(hf), None) => Cow::Owned(merge_fill(base, hf)),
        (None, Some(af)) => Cow::Owned(merge_fill(base, af)),
        (Some(hf), Some(af)) => {
            let merged = merge_fill(base, hf);
            Cow::Owned(merge_fill(&merged, af))
        }
    }
}

fn resolve_state_text(
    base: &KitTextStyle,
    hover: Option<&KitButtonStateStyle>,
    active: Option<&KitButtonStateStyle>,
    is_hovered: bool,
    is_active: bool,
) -> KitTextStyle {
    let mut out = *base;
    if is_hovered && let Some(text) = hover.and_then(|s| s.text.as_ref()) {
        out = *text;
    }
    if is_active && let Some(text) = active.and_then(|s| s.text.as_ref()) {
        out = *text;
    }
    out
}

/// Draws background solid color, multi-stop linear gradient, texture/9-slice, and border.
pub fn draw_fill_style(
    painter: &Painter,
    fill: &KitFillStyle,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    if !rect.is_positive() {
        return;
    }
    let radius = (fill.border_radius * scale).clamp(0.0, rect.width().min(rect.height()) * 0.5);

    if fill.gradient_stops.is_empty() {
        let bg = unpack_color(fill.bg_color, alpha);
        if bg.a() > 0 {
            painter.rect_filled(rect, radius, bg);
        }
    } else if fill.gradient_stops.len() == 1 {
        let bg = unpack_color(fill.gradient_stops[0].color, alpha);
        if bg.a() > 0 {
            painter.rect_filled(rect, radius, bg);
        }
    } else if is_radial_gradient_angle(fill.gradient_angle_deg) {
        draw_radial_gradient(painter, rect, radius, &fill.gradient_stops, alpha);
    } else {
        draw_linear_gradient(
            painter,
            rect,
            radius,
            fill.gradient_angle_deg,
            &fill.gradient_stops,
            alpha,
        );
    }

    if !fill.bg_image_key.is_empty()
        && let Some(&(tex_id, [tex_w, tex_h])) = textures.get(&fill.bg_image_key)
        && tex_w > 0.0
        && tex_h > 0.0
    {
        let tint = Color32::from_rgba_unmultiplied(
            255,
            255,
            255,
            (255.0 * alpha).round().clamp(0.0, 255.0) as u8,
        );
        if tint.a() > 0 {
            let mut mesh = Mesh::with_texture(tex_id);
            let mut clipper = RoundedClipCache::new(rect, radius);
            match fill.bg_fit {
                KitImageFit::NinePatch => {
                    append_nine_patch_mesh(
                        &mut mesh,
                        &mut clipper,
                        rect,
                        [tex_w, tex_h],
                        fill.nine_patch,
                        scale,
                        tint,
                    );
                }
                KitImageFit::Contain => {
                    let s = (rect.width() / tex_w).min(rect.height() / tex_h);
                    let target = Rect::from_center_size(rect.center(), vec2(tex_w * s, tex_h * s));
                    let uv = Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0));
                    clipper.push(&mut mesh, target, uv, tint);
                }
                KitImageFit::Cover => {
                    let s = (rect.width() / tex_w).max(rect.height() / tex_h);
                    let target = Rect::from_center_size(rect.center(), vec2(tex_w * s, tex_h * s));
                    let uv = Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0));
                    clipper.push(&mut mesh, target, uv, tint);
                }
                KitImageFit::Tile => {
                    let tile_size = vec2(
                        (tex_w * scale.max(0.1)).max(4.0),
                        (tex_h * scale.max(0.1)).max(4.0),
                    );
                    let cols = ((rect.width() / tile_size.x).ceil() as usize).min(128);
                    let rows = ((rect.height() / tile_size.y).ceil() as usize).min(128);
                    let uv = Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0));
                    for row in 0..rows {
                        for col in 0..cols {
                            let origin =
                                rect.min + vec2(col as f32 * tile_size.x, row as f32 * tile_size.y);
                            let tile = Rect::from_min_size(origin, tile_size);
                            clipper.push(&mut mesh, tile, uv, tint);
                        }
                    }
                }
                _ => {
                    let uv = Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0));
                    clipper.push(&mut mesh, rect, uv, tint);
                }
            }
            if !mesh.vertices.is_empty() && !mesh.indices.is_empty() {
                painter.add(Shape::mesh(mesh));
            }
        }
    }

    let border_w = (fill.border_width * scale).clamp(0.0, 24.0);
    let border_col = unpack_color(fill.border_color, alpha);
    if border_w > 0.0 && border_col.a() > 0 {
        draw_kit_border(
            painter,
            rect,
            radius,
            border_w,
            border_col,
            fill.border_style,
        );
    }
}

fn sample_gradient_stops(stops: &[KitGradientStop], t: f32, alpha: f32) -> Color32 {
    let t = t.clamp(0.0, 1.0);
    let Some(first) = stops.first() else {
        return Color32::TRANSPARENT;
    };
    if t <= first.position {
        return unpack_color(first.color, alpha);
    }
    for pair in stops.windows(2) {
        let a = pair[0];
        let b = pair[1];
        if t <= b.position {
            let span = (b.position - a.position).max(1e-5);
            let frac = ((t - a.position) / span).clamp(0.0, 1.0);
            return mix_color(
                unpack_color(a.color, alpha),
                unpack_color(b.color, alpha),
                frac,
            );
        }
    }
    stops
        .last()
        .map_or(Color32::TRANSPARENT, |s| unpack_color(s.color, alpha))
}

/// Renders a smooth multi-stop radial gradient inside a (possibly rounded) rectangle (`DEF-BOARD-24`).
fn draw_radial_gradient(
    painter: &Painter,
    rect: Rect,
    radius: f32,
    stops: &[KitGradientStop],
    alpha: f32,
) {
    if !rect.is_positive() || stops.is_empty() {
        return;
    }
    let center = rect.center();
    let max_r = (rect.width() * 0.5).hypot(rect.height() * 0.5).max(1.0);
    let outline = if radius > 0.5 {
        rounded_rect_polygon(rect, radius)
    } else {
        // Subdivide rectangle perimeter so radial falloff along edges interpolates accurately.
        let mut pts = Vec::with_capacity(32);
        let segs = 8_usize;
        for i in 0..segs {
            let u = i as f32 / segs as f32;
            pts.push(pos2(rect.left() + rect.width() * u, rect.top()));
        }
        for i in 0..segs {
            let u = i as f32 / segs as f32;
            pts.push(pos2(rect.right(), rect.top() + rect.height() * u));
        }
        for i in 0..segs {
            let u = i as f32 / segs as f32;
            pts.push(pos2(rect.right() - rect.width() * u, rect.bottom()));
        }
        for i in 0..segs {
            let u = i as f32 / segs as f32;
            pts.push(pos2(rect.left(), rect.bottom() - rect.height() * u));
        }
        pts
    };
    let n = outline.len();
    if n < 3 {
        return;
    }

    // Build concentric rings from center -> outline for accurate multi-stop color interpolation.
    let rings: usize = 10;
    let mut mesh = Mesh::default();
    let center_color = sample_gradient_stops(stops, 0.0, alpha);
    mesh.vertices.push(Vertex {
        pos: center,
        uv: WHITE_UV,
        color: center_color,
    });

    for ring in 1..=rings {
        let frac = ring as f32 / rings as f32;
        for &edge_pt in &outline {
            let pt = center + (edge_pt - center) * frac;
            let dist = (pt - center).length() / max_r;
            mesh.vertices.push(Vertex {
                pos: pt,
                uv: WHITE_UV,
                color: sample_gradient_stops(stops, dist, alpha),
            });
        }
    }

    let n_u32 = n as u32;
    // Inner fan (center -> ring 1)
    for i in 0..n_u32 {
        let next = (i + 1) % n_u32;
        mesh.indices.extend_from_slice(&[0, 1 + i, 1 + next]);
    }
    // Outer ring quads (ring r -> ring r+1)
    for ring in 1..rings {
        let base_a = 1 + ((ring - 1) as u32) * n_u32;
        let base_b = 1 + (ring as u32) * n_u32;
        for i in 0..n_u32 {
            let next = (i + 1) % n_u32;
            let a0 = base_a + i;
            let a1 = base_a + next;
            let b0 = base_b + i;
            let b1 = base_b + next;
            mesh.indices.extend_from_slice(&[a0, b0, b1, a0, b1, a1]);
        }
    }

    if !mesh.vertices.is_empty() && !mesh.indices.is_empty() {
        painter.add(Shape::mesh(mesh));
    }
}

fn draw_linear_gradient(
    painter: &Painter,
    rect: Rect,
    radius: f32,
    angle_deg: f32,
    stops: &[KitGradientStop],
    alpha: f32,
) {
    let rad = angle_deg.to_radians();
    let dir = vec2(rad.sin(), -rad.cos());
    let corners = [
        rect.left_top(),
        rect.right_top(),
        rect.right_bottom(),
        rect.left_bottom(),
    ];
    let proj = corners.map(|pt| (pt - rect.center()).dot(dir));
    let min_proj = proj.into_iter().fold(f32::INFINITY, f32::min);
    let span = -2.0 * min_proj;
    if span <= 1e-4 {
        return;
    }

    let outline = if radius > 0.5 {
        rounded_rect_polygon(rect, radius)
    } else {
        corners.to_vec()
    };
    let tagged: Vec<(Pos2, f32)> = outline
        .into_iter()
        .map(|pt| (pt, ((pt - rect.center()).dot(dir) - min_proj) / span))
        .collect();

    let mut mesh = Mesh::default();
    let first = stops[0];
    if first.position > 1e-4 {
        let c = unpack_color(first.color, alpha);
        append_gradient_band(&mut mesh, &tagged, -1.0, first.position, c, c);
    }
    for pair in stops.windows(2) {
        let a = pair[0];
        let b = pair[1];
        if (b.position - a.position) <= 1e-5 {
            continue;
        }
        append_gradient_band(
            &mut mesh,
            &tagged,
            a.position,
            b.position,
            unpack_color(a.color, alpha),
            unpack_color(b.color, alpha),
        );
    }
    if let Some(last) = stops.last()
        && last.position < 1.0 - 1e-4
    {
        let c = unpack_color(last.color, alpha);
        append_gradient_band(&mut mesh, &tagged, last.position, 2.0, c, c);
    }
    if !mesh.vertices.is_empty() && !mesh.indices.is_empty() {
        painter.add(Shape::mesh(mesh));
    }
}

fn append_gradient_band(
    mesh: &mut Mesh,
    poly: &[(Pos2, f32)],
    lo: f32,
    hi: f32,
    c0: Color32,
    c1: Color32,
) {
    let clipped = clip_band_lower(poly, lo);
    let clipped = clip_band_upper(&clipped, hi);
    if clipped.len() < 3 {
        return;
    }
    let span = (hi - lo).max(1e-5);
    let base = mesh.vertices.len() as u32;
    for &(pos, t) in &clipped {
        let frac = ((t - lo) / span).clamp(0.0, 1.0);
        mesh.vertices.push(Vertex {
            pos,
            uv: WHITE_UV,
            color: mix_color(c0, c1, frac),
        });
    }
    for i in 1..(clipped.len() as u32 - 1) {
        mesh.add_triangle(base, base + i, base + i + 1);
    }
}

fn clip_band_lower(poly: &[(Pos2, f32)], min_t: f32) -> Vec<(Pos2, f32)> {
    clip_scalar_half_plane(poly, min_t, true)
}

fn clip_band_upper(poly: &[(Pos2, f32)], max_t: f32) -> Vec<(Pos2, f32)> {
    clip_scalar_half_plane(poly, max_t, false)
}

fn clip_scalar_half_plane(poly: &[(Pos2, f32)], bound: f32, keep_above: bool) -> Vec<(Pos2, f32)> {
    if poly.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(poly.len() + 2);
    let inside = |t: f32| if keep_above { t >= bound } else { t <= bound };
    let mut prev = poly[poly.len() - 1];
    for &curr in poly {
        let prev_in = inside(prev.1);
        let curr_in = inside(curr.1);
        if prev_in != curr_in {
            let denom = curr.1 - prev.1;
            let frac = if denom.abs() > 1e-6 {
                ((bound - prev.1) / denom).clamp(0.0, 1.0)
            } else {
                0.0
            };
            out.push((prev.0.lerp(curr.0, frac), bound));
        }
        if curr_in {
            out.push(curr);
        }
        prev = curr;
    }
    out
}

fn append_nine_patch_mesh(
    mesh: &mut Mesh,
    clipper: &mut RoundedClipCache,
    rect: Rect,
    tex_size: [f32; 2],
    nine_patch: KitNinePatch,
    scale: f32,
    tint: Color32,
) {
    let tw = tex_size[0].max(1.0);
    let th = tex_size[1].max(1.0);
    // ShanhaiBi nine-patch margins are stored as percentages (0..100) of the source texture.
    let mut lp = nine_patch.left.clamp(0.0, 100.0);
    let mut rp = nine_patch.right.clamp(0.0, 100.0);
    if lp + rp > 100.0 {
        let f = 100.0 / (lp + rp);
        lp *= f;
        rp *= f;
    }
    let mut tp = nine_patch.top.clamp(0.0, 100.0);
    let mut bp = nine_patch.bottom.clamp(0.0, 100.0);
    if tp + bp > 100.0 {
        let f = 100.0 / (tp + bp);
        tp *= f;
        bp *= f;
    }
    let sl = (lp / 100.0) * tw;
    let sr = (rp / 100.0) * tw;
    let st = (tp / 100.0) * th;
    let sb = (bp / 100.0) * th;

    let s = scale.max(0.05);
    let cap_scale = s
        .min((rect.width() / tw).max(0.05))
        .min((rect.height() / th).max(0.05));
    let mut dl = sl * cap_scale;
    let mut dr = sr * cap_scale;
    if dl + dr > rect.width() && dl + dr > 0.0 {
        let f = rect.width() / (dl + dr);
        dl *= f;
        dr *= f;
    }
    let mut dt = st * cap_scale;
    let mut db = sb * cap_scale;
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

    for row in 0..3 {
        for col in 0..3 {
            let cell = Rect::from_min_max(pos2(xs[col], ys[row]), pos2(xs[col + 1], ys[row + 1]));
            let uv = Rect::from_min_max(pos2(us[col], vs[row]), pos2(us[col + 1], vs[row + 1]));
            if cell.is_positive() && uv.is_positive() {
                clipper.push(mesh, cell, uv, tint);
            }
        }
    }
}

fn rounded_rect_polygon(rect: Rect, radius: f32) -> Vec<Pos2> {
    let r = radius
        .max(0.0)
        .min(rect.width() * 0.5)
        .min(rect.height() * 0.5);
    if r <= 0.5 {
        return vec![
            rect.left_top(),
            rect.right_top(),
            rect.right_bottom(),
            rect.left_bottom(),
        ];
    }
    const STEPS: usize = 6;
    let corners = [
        (pos2(rect.right() - r, rect.top() + r), -FRAC_PI_2, 0.0),
        (pos2(rect.right() - r, rect.bottom() - r), 0.0, FRAC_PI_2),
        (
            pos2(rect.left() + r, rect.bottom() - r),
            FRAC_PI_2,
            std::f32::consts::PI,
        ),
        (
            pos2(rect.left() + r, rect.top() + r),
            std::f32::consts::PI,
            3.0 * FRAC_PI_2,
        ),
    ];
    let mut pts = Vec::with_capacity(4 * (STEPS + 1));
    for (center, start_a, end_a) in corners {
        for step in 0..=STEPS {
            let a = start_a + (end_a - start_a) * (step as f32 / STEPS as f32);
            let (s, c) = a.sin_cos();
            pts.push(pos2(center.x + c * r, center.y + s * r));
        }
    }
    pts
}

fn clip_half_plane_into(poly: &[Pos2], out: &mut Vec<Pos2>, signed_dist: impl Fn(Pos2) -> f32) {
    out.clear();
    if poly.is_empty() {
        return;
    }
    let mut prev = poly[poly.len() - 1];
    let mut prev_d = signed_dist(prev);
    for &curr in poly {
        let curr_d = signed_dist(curr);
        if (prev_d >= 0.0) != (curr_d >= 0.0) {
            let denom = prev_d - curr_d;
            if denom.abs() > 1e-6 {
                out.push(prev.lerp(curr, (prev_d / denom).clamp(0.0, 1.0)));
            }
        }
        if curr_d >= 0.0 {
            out.push(curr);
        }
        prev = curr;
        prev_d = curr_d;
    }
}

struct RoundedClipCache {
    clip_rect: Rect,
    radius: f32,
    clip_poly: Vec<Pos2>,
    scratch_a: Vec<Pos2>,
    scratch_b: Vec<Pos2>,
}

impl RoundedClipCache {
    fn new(clip_rect: Rect, corner_radius: f32) -> Self {
        let radius = corner_radius
            .max(0.0)
            .min(clip_rect.width() * 0.5)
            .min(clip_rect.height() * 0.5);
        Self {
            clip_rect,
            radius,
            clip_poly: Vec::new(),
            scratch_a: Vec::new(),
            scratch_b: Vec::new(),
        }
    }

    fn push(&mut self, mesh: &mut Mesh, quad_rect: Rect, uv_rect: Rect, tint: Color32) {
        if !quad_rect.is_positive() || !self.clip_rect.is_positive() || tint.a() == 0 {
            return;
        }
        let inter = quad_rect.intersect(self.clip_rect);
        if !inter.is_positive() {
            return;
        }
        let qw = quad_rect.width().max(1e-5);
        let qh = quad_rect.height().max(1e-5);
        let r = self.radius;
        let touches_corner = r > 0.5
            && ((inter.min.x < self.clip_rect.min.x + r && inter.min.y < self.clip_rect.min.y + r)
                || (inter.max.x > self.clip_rect.max.x - r
                    && inter.min.y < self.clip_rect.min.y + r)
                || (inter.min.x < self.clip_rect.min.x + r
                    && inter.max.y > self.clip_rect.max.y - r)
                || (inter.max.x > self.clip_rect.max.x - r
                    && inter.max.y > self.clip_rect.max.y - r));
        if !touches_corner {
            let u0 = uv_rect.min.x + ((inter.min.x - quad_rect.min.x) / qw) * uv_rect.width();
            let v0 = uv_rect.min.y + ((inter.min.y - quad_rect.min.y) / qh) * uv_rect.height();
            let u1 = uv_rect.min.x + ((inter.max.x - quad_rect.min.x) / qw) * uv_rect.width();
            let v1 = uv_rect.min.y + ((inter.max.y - quad_rect.min.y) / qh) * uv_rect.height();
            mesh.add_rect_with_uv(inter, Rect::from_min_max(pos2(u0, v0), pos2(u1, v1)), tint);
            return;
        }

        if self.clip_poly.is_empty() {
            self.clip_poly = rounded_rect_polygon(self.clip_rect, r);
        }
        clip_half_plane_into(&self.clip_poly, &mut self.scratch_a, |pt| {
            pt.x - quad_rect.min.x
        });
        clip_half_plane_into(&self.scratch_a, &mut self.scratch_b, |pt| {
            quad_rect.max.x - pt.x
        });
        clip_half_plane_into(&self.scratch_b, &mut self.scratch_a, |pt| {
            pt.y - quad_rect.min.y
        });
        clip_half_plane_into(&self.scratch_a, &mut self.scratch_b, |pt| {
            quad_rect.max.y - pt.y
        });
        if self.scratch_b.len() < 3 {
            return;
        }
        let base = mesh.vertices.len() as u32;
        for &pt in &self.scratch_b {
            let u = uv_rect.min.x + ((pt.x - quad_rect.min.x) / qw) * uv_rect.width();
            let v = uv_rect.min.y + ((pt.y - quad_rect.min.y) / qh) * uv_rect.height();
            mesh.vertices.push(Vertex {
                pos: pt,
                uv: pos2(u, v),
                color: tint,
            });
        }
        for i in 1..(self.scratch_b.len() as u32 - 1) {
            mesh.add_triangle(base, base + i, base + i + 1);
        }
    }
}

fn draw_kit_border(
    painter: &Painter,
    rect: Rect,
    radius: f32,
    width: f32,
    color: Color32,
    style: KitBorderStyle,
) {
    match style {
        KitBorderStyle::Solid => {
            painter.rect_stroke(rect, radius, Stroke::new(width, color), StrokeKind::Inside);
        }
        KitBorderStyle::Dashed => {
            draw_dashed_border(painter, rect, radius, Stroke::new(width, color), false);
        }
        KitBorderStyle::Dotted => {
            draw_dashed_border(painter, rect, radius, Stroke::new(width, color), true);
        }
        _ => {}
    }
}

fn draw_dashed_border(painter: &Painter, rect: Rect, radius: f32, stroke: Stroke, dotted: bool) {
    let inner = rect.shrink(stroke.width * 0.5);
    if !inner.is_positive() {
        return;
    }
    let r = (radius - stroke.width * 0.5)
        .max(0.0)
        .min(inner.width() * 0.5)
        .min(inner.height() * 0.5);
    let mut points = rounded_rect_polygon(inner, r);
    if points.len() < 3 {
        return;
    }
    points.push(points[0]);

    let mut cum_len = Vec::with_capacity(points.len());
    cum_len.push(0.0_f32);
    let mut total = 0.0_f32;
    for pair in points.windows(2) {
        total += pair[0].distance(pair[1]);
        cum_len.push(total);
    }
    if total <= 0.5 {
        return;
    }

    let dash_len = if dotted {
        stroke.width.max(1.2)
    } else {
        7.0_f32.max(stroke.width * 2.2)
    };
    let gap_len = if dotted {
        (stroke.width * 1.8).max(4.0)
    } else {
        4.0_f32.max(stroke.width * 1.2)
    };
    let period = (dash_len + gap_len).max(1.0);
    let count = (total / period).round().max(1.0);
    let adjusted_period = total / count;
    let d_len = dash_len * (adjusted_period / period);

    let sample_at = |dist: f32| -> Pos2 {
        let d = dist.clamp(0.0, total);
        let idx = cum_len
            .partition_point(|&l| l < d)
            .saturating_sub(1)
            .min(points.len() - 2);
        let seg = (cum_len[idx + 1] - cum_len[idx]).max(1e-5);
        points[idx].lerp(points[idx + 1], ((d - cum_len[idx]) / seg).clamp(0.0, 1.0))
    };

    let mut cursor = 0.0_f32;
    let mut guard = 0_usize;
    let mut slice = Vec::with_capacity(8);
    while cursor < total - 1e-3 && guard < 2048 {
        guard += 1;
        let end = (cursor + d_len).min(total);
        if dotted && stroke.width >= 1.5 {
            painter.circle_filled(
                sample_at((cursor + end) * 0.5),
                stroke.width * 0.5,
                stroke.color,
            );
        } else {
            slice.clear();
            slice.push(sample_at(cursor));
            for i in 1..points.len() - 1 {
                if cum_len[i] > cursor + 1e-3 && cum_len[i] < end - 1e-3 {
                    slice.push(points[i]);
                }
            }
            let tail = sample_at(end);
            if slice
                .last()
                .is_none_or(|p: &Pos2| p.distance_sq(tail) > 1e-4)
            {
                slice.push(tail);
            }
            if slice.len() == 2 {
                painter.line_segment([slice[0], slice[1]], stroke);
            } else if slice.len() > 2 {
                painter.add(Shape::line(slice.clone(), stroke));
            }
        }
        cursor += adjusted_period;
    }
}

pub(crate) fn draw_styled_text(
    painter: &Painter,
    style: &KitTextStyle,
    rect: Rect,
    text: &str,
    scale: f32,
    alpha: f32,
) {
    draw_styled_text_ex(painter, style, rect, text, scale, alpha, false);
}

pub(crate) fn draw_styled_text_ex(
    painter: &Painter,
    style: &KitTextStyle,
    rect: Rect,
    text: &str,
    scale: f32,
    alpha: f32,
    single_line: bool,
) {
    if text.is_empty() || !rect.is_positive() {
        return;
    }
    let color = unpack_color(style.color, alpha);
    if color.a() == 0 {
        return;
    }
    let font_size = (style.size * scale).clamp(1.0, 512.0);
    let font_id = FontId::proportional(font_size);
    let align_h = match style.align {
        KitAlign::Left => Align::Min,
        KitAlign::Right => Align::Max,
        _ => Align::Center,
    };
    let anchor = match (style.align, style.v_align) {
        (KitAlign::Left, KitVAlign::Top) => Align2::LEFT_TOP,
        (KitAlign::Center, KitVAlign::Top) => Align2::CENTER_TOP,
        (KitAlign::Right, KitVAlign::Top) => Align2::RIGHT_TOP,
        (KitAlign::Left, KitVAlign::Bottom) => Align2::LEFT_BOTTOM,
        (KitAlign::Center, KitVAlign::Bottom) => Align2::CENTER_BOTTOM,
        (KitAlign::Right, KitVAlign::Bottom) => Align2::RIGHT_BOTTOM,
        (KitAlign::Left, _) => Align2::LEFT_CENTER,
        (KitAlign::Right, _) => Align2::RIGHT_CENTER,
        _ => Align2::CENTER_CENTER,
    };

    let build_job = |ink: Color32| {
        let mut job = LayoutJob {
            halign: align_h,
            ..Default::default()
        };
        job.wrap.max_width = if single_line {
            f32::INFINITY
        } else {
            (rect.width() - 4.0 * scale).max(1.0)
        };
        let underline = if style.underline {
            Stroke::new((font_size * 0.06).max(1.0), ink)
        } else {
            Stroke::NONE
        };
        let strike = if style.strike {
            Stroke::new((font_size * 0.06).max(1.0), ink)
        } else {
            Stroke::NONE
        };
        job.append(
            text,
            0.0,
            TextFormat {
                font_id: font_id.clone(),
                color: ink,
                italics: style.italic,
                underline,
                strikethrough: strike,
                extra_letter_spacing: style.letter_spacing * scale,
                line_height: if single_line {
                    None
                } else {
                    Some((font_size * style.line_height).max(font_size))
                },
                ..Default::default()
            },
        );
        job
    };

    let main_galley = painter.layout_job(build_job(color));
    let padded_rect = if single_line {
        let pad_x = (2.0 * scale).min(rect.width() * 0.04);
        let pad_y = if rect.height() <= font_size * 1.8 {
            0.0
        } else {
            (4.0 * scale).min(rect.height() * 0.15)
        };
        rect.shrink2(vec2(pad_x, pad_y))
    } else {
        rect.shrink((4.0 * scale).min(rect.width() * 0.15))
    };
    let at = anchor.pos_in_rect(&padded_rect);
    let target_rect = anchor.anchor_size(at, main_galley.size());
    // LayoutJob halign places glyphs inside galley.rect (negative min.x for Center/Max);
    // subtracting galley.rect.min prevents double-shifting left of target_rect.min.
    let origin = pos2(
        target_rect.min.x - main_galley.rect.min.x,
        target_rect.min.y - main_galley.rect.min.y,
    );

    let glow_col = unpack_color(style.glow_color, alpha);
    if glow_col.a() > 0 && (style.glow_blur > 0.0 || style.offset_x != 0.0 || style.offset_y != 0.0)
    {
        let ox = style.offset_x * scale;
        let oy = style.offset_y * scale;
        let blur = style.glow_blur * scale;
        let glow_alpha = if blur > 0.0 { 0.35 } else { 1.0 };
        let glow_tint = Color32::from_rgba_unmultiplied(
            glow_col.r(),
            glow_col.g(),
            glow_col.b(),
            (f32::from(glow_col.a()) * glow_alpha).round() as u8,
        );
        let glow_galley = painter.layout_job(build_job(glow_tint));
        let glow_origin = target_rect.min - glow_galley.rect.min.to_vec2();
        if blur > 0.0 {
            for (dx, dy) in [
                (ox - blur * 0.5, oy),
                (ox + blur * 0.5, oy),
                (ox, oy - blur * 0.5),
                (ox, oy + blur * 0.5),
            ] {
                painter.galley(glow_origin + vec2(dx, dy), glow_galley.clone(), glow_tint);
            }
        } else {
            painter.galley(glow_origin + vec2(ox, oy), glow_galley, glow_tint);
        }
    }

    painter.galley(origin, main_galley.clone(), color);
    if style.bold {
        painter.galley(
            pos2(origin.x + 0.8 * scale.max(0.5), origin.y),
            main_galley,
            color,
        );
    }
}

pub(crate) fn draw_icon(
    painter: &Painter,
    key: &str,
    rect: Rect,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) -> bool {
    if key.is_empty() || !rect.is_positive() {
        return false;
    }
    let Some(&(tex_id, [tw, th])) = textures.get(key) else {
        return false;
    };
    if tw <= 0.0 || th <= 0.0 {
        return false;
    }
    let s = (rect.width() / tw).min(rect.height() / th);
    let target = Rect::from_center_size(rect.center(), vec2(tw * s, th * s));
    let tint = Color32::from_rgba_unmultiplied(
        255,
        255,
        255,
        (255.0 * alpha).round().clamp(0.0, 255.0) as u8,
    );
    painter.image(
        tex_id,
        target,
        Rect::from_min_max(Pos2::ZERO, pos2(1.0, 1.0)),
        tint,
    );
    true
}

fn draw_card(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    let has_value = !kit.value.is_empty() || !kit.unit.is_empty();
    let has_sub = !kit.subtext.is_empty();
    let single_row = kit.text.is_empty() && !has_sub;
    let pad = if single_row {
        (4.0 * scale).min(rect.width().min(rect.height()) * 0.12)
    } else {
        (10.0 * scale).min(rect.width().min(rect.height()) * 0.15)
    };
    let inner = rect.shrink(pad);
    if !inner.is_positive() {
        return;
    }
    let content = if !kit.weather_icon_key.is_empty() && inner.width() > inner.height() {
        let icon_s = (kit.weather_icon_size * scale).min(inner.height() * 0.85);
        let icon_rect = Rect::from_min_size(
            pos2(inner.left(), inner.center().y - icon_s * 0.5),
            vec2(icon_s, icon_s),
        );
        draw_icon(painter, &kit.weather_icon_key, icon_rect, alpha, textures);
        Rect::from_min_max(pos2(icon_rect.right() + pad, inner.top()), inner.max)
    } else {
        inner
    };

    if !has_value && !has_sub {
        draw_styled_text_ex(
            painter,
            &kit.text_style,
            content,
            &kit.text,
            scale,
            alpha,
            kit.single_line,
        );
        return;
    }
    let safe_scale = scale.max(0.05);
    let top_h = if kit.text.is_empty() {
        0.0
    } else {
        content.height() * 0.32
    };
    if top_h > 0.0 {
        let mut title_style = kit.text_style;
        title_style.size = (title_style.size * 0.8)
            .min((top_h / safe_scale) * 0.85)
            .max(6.0);
        draw_styled_text_ex(
            painter,
            &title_style,
            Rect::from_min_size(content.min, vec2(content.width(), top_h)),
            &kit.text,
            scale,
            alpha,
            true,
        );
    }
    let body = Rect::from_min_max(pos2(content.left(), content.top() + top_h), content.max);
    if has_value {
        let val_rect = if has_sub {
            Rect::from_min_size(body.min, vec2(body.width(), body.height() * 0.65))
        } else {
            body
        };
        let mut val_style = kit.text_style;
        if !single_row {
            val_style.size = val_style
                .size
                .min((val_rect.height() / safe_scale) * 0.85)
                .max(6.0);
        }
        if kit.unit.is_empty() || kit.value.is_empty() {
            let display: &str = if kit.unit.is_empty() {
                &kit.value
            } else {
                &kit.unit
            };
            draw_styled_text_ex(
                painter,
                &val_style,
                val_rect,
                display,
                scale,
                alpha,
                single_row || kit.single_line,
            );
        } else {
            let u_style = kit.unit_style.unwrap_or(KitTextStyle {
                size: (val_style.size * 0.55).max(10.0),
                bold: false,
                ..val_style
            });
            let val_font_size = (val_style.size * scale).max(6.0);
            let unit_font_size = (u_style.size * scale).max(6.0);
            let val_color = unpack_color(val_style.color, alpha);
            let unit_color = unpack_color(u_style.color, alpha);

            let make_job = |s: &str, fsize: f32, col: Color32, italic: bool, spacing: f32| {
                let mut job = LayoutJob::default();
                job.wrap.max_width = f32::INFINITY;
                job.append(
                    s,
                    0.0,
                    TextFormat {
                        font_id: FontId::proportional(fsize),
                        color: col,
                        italics: italic,
                        extra_letter_spacing: spacing * scale,
                        ..Default::default()
                    },
                );
                job
            };

            let val_galley = painter.layout_job(make_job(
                &kit.value,
                val_font_size,
                val_color,
                val_style.italic,
                val_style.letter_spacing,
            ));
            let unit_galley = painter.layout_job(make_job(
                &kit.unit,
                unit_font_size,
                unit_color,
                u_style.italic,
                u_style.letter_spacing,
            ));

            let gap = kit.control_offset_x * scale;
            let total_w = val_galley.size().x + gap.max(0.0) + unit_galley.size().x;
            let pad_x = (2.0 * scale).min(val_rect.width() * 0.04);
            let start_x = match val_style.align {
                KitAlign::Left => val_rect.left() + pad_x,
                KitAlign::Right => val_rect.right() - pad_x - total_w,
                _ => val_rect.center().x - total_w * 0.5,
            };
            let val_top = val_rect.center().y - val_galley.size().y * 0.5;
            let unit_top = val_top
                + (val_galley.size().y - unit_galley.size().y) * 0.85
                + kit.control_offset_y * scale;
            let val_origin = pos2(
                start_x - val_galley.rect.min.x,
                val_top - val_galley.rect.min.y,
            );
            let unit_origin = pos2(
                start_x + val_galley.size().x + gap - unit_galley.rect.min.x,
                unit_top - unit_galley.rect.min.y,
            );

            let glow_col = unpack_color(val_style.glow_color, alpha);
            if glow_col.a() > 0 && val_style.glow_blur > 0.0 {
                let blur = val_style.glow_blur * scale;
                let glow_tint = Color32::from_rgba_unmultiplied(
                    glow_col.r(),
                    glow_col.g(),
                    glow_col.b(),
                    (f32::from(glow_col.a()) * 0.35).round() as u8,
                );
                let glow_galley = painter.layout_job(make_job(
                    &kit.value,
                    val_font_size,
                    glow_tint,
                    val_style.italic,
                    val_style.letter_spacing,
                ));
                for (dx, dy) in [
                    (-blur * 0.5, 0.0),
                    (blur * 0.5, 0.0),
                    (0.0, -blur * 0.5),
                    (0.0, blur * 0.5),
                ] {
                    painter.galley(val_origin + vec2(dx, dy), glow_galley.clone(), glow_tint);
                }
            }

            if val_color.a() > 0 {
                painter.galley(val_origin, val_galley.clone(), val_color);
                if val_style.bold {
                    painter.galley(
                        pos2(val_origin.x + 0.8 * scale.max(0.5), val_origin.y),
                        val_galley,
                        val_color,
                    );
                }
            }
            if unit_color.a() > 0 {
                painter.galley(unit_origin, unit_galley.clone(), unit_color);
                if u_style.bold {
                    painter.galley(
                        pos2(unit_origin.x + 0.8 * scale.max(0.5), unit_origin.y),
                        unit_galley,
                        unit_color,
                    );
                }
            }
        }
    }
    if has_sub {
        let sub_rect = Rect::from_min_max(
            pos2(body.left(), body.top() + body.height() * 0.65),
            body.max,
        );
        let mut sub_style = kit.unit_style.unwrap_or(kit.text_style);
        sub_style.size = (sub_style.size * 0.78)
            .min((sub_rect.height() / safe_scale) * 0.85)
            .max(6.0);
        draw_styled_text_ex(
            painter,
            &sub_style,
            sub_rect,
            &kit.subtext,
            scale,
            alpha,
            true,
        );
    }
}

fn draw_button_group(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    pointer: Option<KitPointer>,
) -> Option<String> {
    if kit.items.is_empty() {
        return None;
    }
    let cols = kit.cols_count.max(1);
    let rows = kit.rows_count.max(kit.items.len().div_ceil(cols)).max(1);
    let gx = ((if kit.item_gap_x > 0.0 {
        kit.item_gap_x
    } else if cols > 1 {
        8.0
    } else {
        0.0
    }) * scale)
        .min(rect.width() * 0.2);
    let gy = ((if kit.item_gap_y > 0.0 {
        kit.item_gap_y
    } else if rows > 1 {
        8.0
    } else {
        0.0
    }) * scale)
        .min(rect.height() * 0.2);
    let cell_w = ((rect.width() - gx * (cols.saturating_sub(1) as f32)) / cols as f32).max(1.0);
    let cell_h = ((rect.height() - gy * (rows.saturating_sub(1) as f32)) / rows as f32).max(1.0);

    let mut command = None;
    for (idx, item) in kit.items.iter().enumerate() {
        let col = idx % cols;
        let row = idx / cols;
        if row >= rows {
            break;
        }
        let item_rect = Rect::from_min_size(
            pos2(
                rect.left() + col as f32 * (cell_w + gx),
                rect.top() + row as f32 * (cell_h + gy),
            ),
            vec2(cell_w, cell_h),
        );
        let hovered = pointer
            .and_then(|p| p.position)
            .is_some_and(|pos| item_rect.contains(pos));
        let selected = item.selected || idx == kit.active_index;
        let base_fill = kit.item_default_fill.as_ref().unwrap_or(&EMPTY_FILL);
        let mut fill = resolve_state_fill(
            base_fill,
            kit.hover_style.as_ref(),
            kit.active_style.as_ref(),
            hovered,
            selected,
        );
        if kit.item_default_fill.is_none()
            && fill.bg_color == 0
            && fill.bg_image_key.is_empty()
            && fill.gradient_stops.is_empty()
        {
            fill.to_mut().bg_color = if selected {
                0x2b6c_b0cc
            } else if hovered {
                0x2b6c_b066
            } else {
                0x1424_3899
            };
        }
        draw_fill_style(painter, &fill, item_rect, scale, alpha, textures);
        let text_style = resolve_state_text(
            &kit.text_style,
            kit.hover_style.as_ref(),
            kit.active_style.as_ref(),
            hovered,
            selected,
        );
        draw_item_content(
            painter,
            item,
            &text_style,
            item_rect,
            scale,
            alpha,
            textures,
        );
        if hovered && pointer.is_some_and(|p| p.clicked) {
            command = Some(format!("item:{idx}"));
        }
    }
    command
}

fn draw_panel_tab(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    pointer: Option<KitPointer>,
) -> Option<String> {
    if kit.items.is_empty() {
        return None;
    }
    let count = kit.items.len();
    let gx = (kit.item_gap_x * scale).min(rect.width() * 0.15);
    let gy = (kit.item_gap_y * scale).min(rect.height() * 0.15);
    let vertical = matches!(
        kit.tab_position,
        KitTabPosition::Left | KitTabPosition::Right
    );

    let bar = match kit.tab_position {
        KitTabPosition::Bottom => {
            let h = (kit.tab_height.min(36.0) * scale).min(rect.height());
            Rect::from_min_size(pos2(rect.left(), rect.bottom() - h), vec2(rect.width(), h))
        }
        KitTabPosition::Left => {
            let w = (kit.tab_width * scale).min(rect.width());
            Rect::from_min_size(rect.min, vec2(w, rect.height()))
        }
        KitTabPosition::Right => {
            let w = (kit.tab_width * scale).min(rect.width());
            Rect::from_min_size(pos2(rect.right() - w, rect.top()), vec2(w, rect.height()))
        }
        _ => {
            let h = (kit.tab_height.min(36.0) * scale).min(rect.height());
            Rect::from_min_size(rect.min, vec2(rect.width(), h))
        }
    };

    let mut command = None;
    for (idx, item) in kit.items.iter().enumerate() {
        let raw_tab_rect = if vertical {
            let h =
                ((bar.height() - gy * (count.saturating_sub(1) as f32)) / count as f32).max(1.0);
            Rect::from_min_size(
                pos2(bar.left(), bar.top() + idx as f32 * (h + gy)),
                vec2(bar.width(), h),
            )
        } else {
            let w = ((bar.width() - gx * (count.saturating_sub(1) as f32)) / count as f32).max(1.0);
            Rect::from_min_size(
                pos2(bar.left() + idx as f32 * (w + gx), bar.top()),
                vec2(w, bar.height()),
            )
        };
        let tab_rect = raw_tab_rect.shrink2(vec2(2.0 * scale, 3.0 * scale));
        let hovered = pointer
            .and_then(|p| p.position)
            .is_some_and(|pos| tab_rect.contains(pos));
        let selected = item.selected || idx == kit.active_index;
        let mut fill = resolve_state_fill(
            &EMPTY_FILL,
            kit.hover_style.as_ref(),
            kit.active_style.as_ref(),
            hovered,
            selected,
        );
        if fill.bg_color == 0 && fill.bg_image_key.is_empty() && fill.gradient_stops.is_empty() {
            let fallback_color = if selected {
                0x2b6c_b0cc
            } else if hovered {
                0x2b6c_b055
            } else {
                0
            };
            if fallback_color != 0 {
                fill.to_mut().bg_color = fallback_color;
            }
        }
        draw_fill_style(painter, &fill, tab_rect, scale, alpha, textures);
        let text_style = resolve_state_text(
            &kit.text_style,
            kit.hover_style.as_ref(),
            kit.active_style.as_ref(),
            hovered,
            selected,
        );
        draw_item_content(painter, item, &text_style, tab_rect, scale, alpha, textures);
        if hovered && pointer.is_some_and(|p| p.clicked) {
            command = Some(format!("tab:{idx}"));
        }
    }
    command
}

fn draw_item_content(
    painter: &Painter,
    item: &KitItem,
    style: &KitTextStyle,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    let text_rect = if !item.icon_key.is_empty() && rect.width() > 24.0 * scale {
        let icon_s = (rect.height() * 0.65).min(rect.width() * 0.35);
        let icon_rect = Rect::from_min_size(
            pos2(rect.left() + 6.0 * scale, rect.center().y - icon_s * 0.5),
            vec2(icon_s, icon_s),
        );
        if draw_icon(painter, &item.icon_key, icon_rect, alpha, textures) {
            Rect::from_min_max(pos2(icon_rect.right() + 4.0 * scale, rect.top()), rect.max)
        } else {
            rect
        }
    } else {
        rect
    };
    draw_styled_text(painter, style, text_rect, &item.label, scale, alpha);
}

fn draw_weather(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    let pad = (4.0 * scale).min(rect.width().min(rect.height()) * 0.12);
    let inner = rect.shrink(pad);
    if !inner.is_positive() {
        return;
    }
    let icon_s = (kit.weather_icon_size * scale)
        .min(inner.width() * 0.45)
        .min(inner.height() * 0.85);
    let (icon_rect, text_rect) = if kit.weather_column {
        let (ir, tr) = if kit.weather_reverse {
            (
                Rect::from_center_size(
                    pos2(inner.center().x, inner.bottom() - icon_s * 0.5),
                    vec2(icon_s, icon_s),
                ),
                Rect::from_min_max(
                    inner.min,
                    pos2(inner.right(), inner.bottom() - icon_s - pad),
                ),
            )
        } else {
            (
                Rect::from_center_size(
                    pos2(inner.center().x, inner.top() + icon_s * 0.5),
                    vec2(icon_s, icon_s),
                ),
                Rect::from_min_max(pos2(inner.left(), inner.top() + icon_s + pad), inner.max),
            )
        };
        (ir, tr)
    } else if kit.weather_reverse {
        (
            Rect::from_center_size(
                pos2(inner.right() - icon_s * 0.5, inner.center().y),
                vec2(icon_s, icon_s),
            ),
            Rect::from_min_max(
                inner.min,
                pos2(inner.right() - icon_s - pad, inner.bottom()),
            ),
        )
    } else {
        (
            Rect::from_center_size(
                pos2(inner.left() + icon_s * 0.5, inner.center().y),
                vec2(icon_s, icon_s),
            ),
            Rect::from_min_max(pos2(inner.left() + icon_s + pad, inner.top()), inner.max),
        )
    };

    if !draw_icon(painter, &kit.weather_icon_key, icon_rect, alpha, textures) {
        let c = icon_rect.center();
        let sun_r = icon_rect.width().min(icon_rect.height()) * 0.28;
        let sun_c = c - vec2(sun_r * 0.25, sun_r * 0.2);
        painter.circle_filled(sun_c, sun_r, unpack_color(0xfbbf_24ff, alpha));
        let cloud_col = unpack_color(0xe2e8_f0ee, alpha);
        let cr = sun_r * 0.72;
        painter.circle_filled(c + vec2(cr * 0.35, cr * 0.35), cr, cloud_col);
        painter.circle_filled(c + vec2(-cr * 0.35, cr * 0.45), cr * 0.8, cloud_col);
    }

    let mut summary = String::new();
    for part in [
        kit.weather_city.as_str(),
        kit.weather_temp.as_str(),
        kit.weather_condition.as_str(),
        kit.weather_wind.as_str(),
    ] {
        if part.is_empty() {
            continue;
        }
        if !summary.is_empty() {
            summary.push_str("  ");
        }
        summary.push_str(part);
    }
    draw_styled_text_ex(
        painter,
        &kit.text_style,
        text_rect,
        &summary,
        scale,
        alpha,
        true,
    );
}

fn draw_table(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    pointer: Option<KitPointer>,
) -> Option<String> {
    let col_count = kit.table_columns.len() + usize::from(kit.table_show_index);
    if col_count == 0 {
        return None;
    }
    let pager_h = if kit.show_pager && kit.page_count > 1 {
        (26.0 * scale).min(rect.height() * 0.25)
    } else {
        0.0
    };
    let body = Rect::from_min_max(rect.min, pos2(rect.right(), rect.bottom() - pager_h));
    if !body.is_positive() {
        return None;
    }

    let col_w = body.width() / col_count as f32;
    let header_h = (kit.table_header_height * scale).min(body.height() * 0.4);
    let header_rect = Rect::from_min_size(body.min, vec2(body.width(), header_h));
    let header_fill = kit
        .table_header_fill
        .as_ref()
        .unwrap_or(&DEFAULT_TABLE_HEADER_FILL);
    draw_fill_style(painter, header_fill, header_rect, scale, alpha, textures);
    let header_text = kit.table_header_text.unwrap_or(kit.text_style);

    for col_idx in 0..col_count {
        let cell = Rect::from_min_size(
            pos2(
                header_rect.left() + col_idx as f32 * col_w,
                header_rect.top(),
            ),
            vec2(col_w, header_h),
        );
        let label = if kit.table_show_index && col_idx == 0 {
            if kit.table_index_title.is_empty() {
                "#"
            } else {
                kit.table_index_title.as_str()
            }
        } else {
            kit.table_columns
                .get(col_idx - usize::from(kit.table_show_index))
                .map_or("", String::as_str)
        };
        draw_styled_text(painter, &header_text, cell, label, scale, alpha);
    }

    let row_h = (kit.table_row_height * scale).max(4.0);
    let gap = (kit.table_row_gap * scale).max(0.0);
    let grid_col = unpack_color(kit.table_grid_color, alpha);
    let odd_col = unpack_color(kit.table_odd_bg, alpha);
    let even_col = unpack_color(kit.table_even_bg, alpha);

    let mut command = None;
    let mut index_buf = String::new();
    for (row_idx, row) in kit.table_rows.iter().enumerate() {
        let y = header_rect.bottom() + gap + row_idx as f32 * (row_h + gap);
        if y >= body.bottom() {
            break;
        }
        let row_rect =
            Rect::from_min_size(pos2(body.left(), y), vec2(body.width(), row_h)).intersect(body);
        if !row_rect.is_positive() {
            continue;
        }
        let row_selected = row_idx == kit.active_index
            && (kit.show_selected
                || kit
                    .active_style
                    .as_ref()
                    .and_then(|s| s.fill.as_ref())
                    .is_some_and(|f| f.bg_color != 0));
        if row_selected {
            let packed = kit
                .active_style
                .as_ref()
                .and_then(|s| s.fill.as_ref())
                .map(|f| f.bg_color)
                .filter(|&c| c != 0)
                .unwrap_or(0x38bd_f8ff);
            let accent = unpack_color(packed, alpha);
            let fill_alpha = ((f32::from(accent.a()) / 255.0) * 96.0)
                .round()
                .clamp(16.0, 220.0) as u8;
            painter.rect_filled(
                row_rect,
                0.0,
                Color32::from_rgba_unmultiplied(accent.r(), accent.g(), accent.b(), fill_alpha),
            );
            let accent_bar = Rect::from_min_size(
                row_rect.left_top(),
                vec2((3.0 * scale).max(2.0), row_rect.height()),
            );
            painter.rect_filled(accent_bar, 0.0, accent);
        } else {
            let row_bg = if row_idx % 2 == 0 { even_col } else { odd_col };
            if row_bg.a() > 0 {
                painter.rect_filled(row_rect, 0.0, row_bg);
            }
        }
        for col_idx in 0..col_count {
            let cell = Rect::from_min_size(
                pos2(row_rect.left() + col_idx as f32 * col_w, row_rect.top()),
                vec2(col_w, row_rect.height()),
            );
            let value = if kit.table_show_index && col_idx == 0 {
                index_buf.clear();
                let _ = write!(&mut index_buf, "{}", row_idx + 1);
                index_buf.as_str()
            } else {
                row.cells
                    .get(col_idx - usize::from(kit.table_show_index))
                    .map_or("", String::as_str)
            };
            draw_styled_text(painter, &kit.text_style, cell, value, scale, alpha);
        }
        if grid_col.a() > 0 {
            painter.line_segment(
                [row_rect.left_bottom(), row_rect.right_bottom()],
                Stroke::new((0.8 * scale).max(0.5), grid_col),
            );
        }
        if let Some(ptr) = pointer
            && ptr.clicked
            && ptr.position.is_some_and(|p| row_rect.contains(p))
        {
            command = Some(format!("item:{row_idx}"));
        }
    }

    if pager_h > 0.0 {
        if kit.items.is_empty() {
            let dot_count = kit.page_count.clamp(2, 8);
            let dot_r = (3.0 * scale).max(2.0);
            let dot_gap = (10.0 * scale).max(6.0);
            let total_h = (dot_count - 1) as f32 * dot_gap;
            let start_y = rect.center().y - total_h * 0.5;
            let dot_x = rect.right() - 12.0 * scale;
            for i in 0..dot_count {
                let active = i == kit.page_index;
                let col = unpack_color(if active { 0x1087_e4ff } else { 0xffff_ff4d }, alpha);
                painter.circle_filled(pos2(dot_x, start_y + i as f32 * dot_gap), dot_r, col);
            }
        } else {
            let pager_rect = Rect::from_min_max(pos2(rect.left(), body.bottom()), rect.max);
            if let Some(page_cmd) = draw_pager(painter, kit, pager_rect, scale, alpha, pointer) {
                command = Some(page_cmd);
            }
        }
    }
    command
}

fn draw_pager(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    pointer: Option<KitPointer>,
) -> Option<String> {
    let btn_w = (28.0 * scale).min(rect.width() * 0.25);
    let prev = Rect::from_min_size(rect.min, vec2(btn_w, rect.height()));
    let next = Rect::from_min_size(
        pos2(rect.right() - btn_w, rect.top()),
        vec2(btn_w, rect.height()),
    );
    let label = format!("{} / {}", kit.page_index + 1, kit.page_count);
    let mut text_style = kit.text_style;
    text_style.size = (text_style.size * 0.85).max(8.0);
    draw_styled_text(painter, &text_style, prev, "<", scale, alpha);
    draw_styled_text(painter, &text_style, rect, &label, scale, alpha);
    draw_styled_text(painter, &text_style, next, ">", scale, alpha);

    let ptr = pointer?;
    if !ptr.clicked {
        return None;
    }
    let pos = ptr.position?;
    if prev.contains(pos) && kit.page_index > 0 {
        return Some(format!("page:{}", kit.page_index - 1));
    }
    if next.contains(pos) && kit.page_index + 1 < kit.page_count {
        return Some(format!("page:{}", kit.page_index + 1));
    }
    None
}

fn draw_text_widget(painter: &Painter, kit: &KitVisual, rect: Rect, scale: f32, alpha: f32) {
    let primary = if kit.text.is_empty() {
        kit.value.as_str()
    } else {
        kit.text.as_str()
    };
    if kit.flip_digits {
        let char_count = primary.chars().take(64).count();
        if char_count == 0 {
            return;
        }
        let gap = (3.0 * scale).max(1.0);
        let unit_w = if kit.unit.is_empty() {
            0.0
        } else {
            (kit.unit.chars().count() as f32 * kit.text_style.size * 0.55 * scale)
                .min(rect.width() * 0.25)
        };
        let avail_w = (rect.width() - unit_w - gap * (char_count as f32)).max(1.0);
        let tile_w = (avail_w / char_count as f32).min(rect.height() * 0.72);
        let tile_h = (rect.height() * 0.8).max(4.0);
        let start_x = rect.center().x - (char_count as f32 * (tile_w + gap) + unit_w) * 0.5;
        let tile_bg = Color32::from_rgba_unmultiplied(31, 51, 70, (235.0 * alpha).round() as u8);
        let mut utf8_buf = [0_u8; 4];
        for (i, ch) in primary.chars().take(64).enumerate() {
            let tile = Rect::from_center_size(
                pos2(
                    start_x + i as f32 * (tile_w + gap) + tile_w * 0.5,
                    rect.center().y,
                ),
                vec2(tile_w, tile_h),
            );
            if ch.is_ascii_digit() {
                painter.rect_filled(tile, (3.0 * scale).max(1.0), tile_bg);
            }
            let glyph = ch.encode_utf8(&mut utf8_buf);
            draw_styled_text(painter, &kit.text_style, tile, glyph, scale, alpha);
        }
        if !kit.unit.is_empty() {
            let unit_left = start_x + char_count as f32 * (tile_w + gap);
            let unit_rect = Rect::from_min_max(
                pos2(unit_left, rect.top()),
                pos2((unit_left + unit_w).min(rect.right()), rect.bottom()),
            );
            let unit_style = kit.unit_style.unwrap_or(kit.text_style);
            draw_styled_text(painter, &unit_style, unit_rect, &kit.unit, scale, alpha);
        }
        return;
    }

    if kit.unit.is_empty() && kit.subtext.is_empty() {
        draw_styled_text_ex(
            painter,
            &kit.text_style,
            rect,
            primary,
            scale,
            alpha,
            kit.single_line,
        );
        return;
    }
    let display: Cow<'_, str> = if kit.unit.is_empty() {
        Cow::Borrowed(primary)
    } else {
        Cow::Owned(format!("{primary} {}", kit.unit))
    };
    if kit.subtext.is_empty() {
        draw_styled_text_ex(
            painter,
            &kit.text_style,
            rect,
            &display,
            scale,
            alpha,
            kit.single_line,
        );
    } else {
        let top = Rect::from_min_size(rect.min, vec2(rect.width(), rect.height() * 0.65));
        let bot = Rect::from_min_max(pos2(rect.left(), top.bottom()), rect.max);
        draw_styled_text_ex(
            painter,
            &kit.text_style,
            top,
            &display,
            scale,
            alpha,
            kit.single_line,
        );
        let sub_style = kit.unit_style.unwrap_or(kit.text_style);
        draw_styled_text_ex(
            painter,
            &sub_style,
            bot,
            &kit.subtext,
            scale,
            alpha,
            kit.single_line,
        );
    }
}

fn draw_trend(painter: &Painter, kit: &KitVisual, rect: Rect, scale: f32, alpha: f32) {
    let (mark, tint) = if kit.trend_direction < 0 {
        ("↓", unpack_color(0xf871_71ff, alpha))
    } else if kit.trend_direction > 0 {
        ("↑", unpack_color(0x34d3_99ff, alpha))
    } else {
        ("—", unpack_color(0xb1c2_d4ff, alpha))
    };
    let mut style = kit.text_style;
    style.color = u32::from_be_bytes([tint.r(), tint.g(), tint.b(), tint.a()]);
    let label = if kit.value.is_empty() {
        format!("{mark} {}", kit.text)
    } else {
        format!("{mark} {}{}", kit.value, kit.unit)
    };
    draw_styled_text(painter, &style, rect, label.trim(), scale, 1.0);
}

fn draw_list(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    pointer: Option<KitPointer>,
) -> Option<String> {
    let pager_h = if kit.show_pager && kit.page_count > 1 {
        (26.0 * scale).min(rect.height() * 0.25)
    } else {
        0.0
    };
    let body = Rect::from_min_max(rect.min, pos2(rect.right(), rect.bottom() - pager_h));
    if !body.is_positive() {
        return None;
    }
    let mut command = None;
    if !kit.items.is_empty() {
        let count = kit.items.len();
        let gap = (kit.item_gap_y * scale).max(0.0);
        let row_h = ((body.height() - gap * (count.saturating_sub(1) as f32)) / count as f32)
            .max(12.0 * scale);
        for (idx, item) in kit.items.iter().enumerate() {
            let y = body.top() + idx as f32 * (row_h + gap);
            if y >= body.bottom() {
                break;
            }
            let row_rect = Rect::from_min_size(pos2(body.left(), y), vec2(body.width(), row_h))
                .intersect(body);
            let hovered = pointer
                .and_then(|p| p.position)
                .is_some_and(|pos| row_rect.contains(pos));
            let selected = item.selected || idx == kit.active_index;
            if selected {
                let custom_packed = kit
                    .active_style
                    .as_ref()
                    .and_then(|s| s.fill.as_ref())
                    .map(|f| f.bg_color)
                    .filter(|&c| c != 0);
                if let Some(packed) = custom_packed {
                    let accent = unpack_color(packed, alpha);
                    let fill_alpha = ((f32::from(accent.a()) / 255.0) * 110.0)
                        .round()
                        .clamp(18.0, 220.0) as u8;
                    painter.rect_filled(
                        row_rect,
                        2.0 * scale,
                        Color32::from_rgba_unmultiplied(
                            accent.r(),
                            accent.g(),
                            accent.b(),
                            fill_alpha,
                        ),
                    );
                    let accent_bar = Rect::from_min_size(
                        row_rect.left_top(),
                        vec2((3.0 * scale).max(2.0), row_rect.height()),
                    );
                    painter.rect_filled(accent_bar, 0.0, accent);
                } else {
                    let bg = Color32::from_rgba_unmultiplied(
                        44,
                        107,
                        178,
                        (110.0 * alpha).round() as u8,
                    );
                    painter.rect_filled(row_rect, 2.0 * scale, bg);
                }
            } else if hovered {
                let bg =
                    Color32::from_rgba_unmultiplied(44, 107, 178, (55.0 * alpha).round() as u8);
                painter.rect_filled(row_rect, 2.0 * scale, bg);
            }
            let label_rect = if item.ratio >= 0.0 {
                Rect::from_min_size(
                    row_rect.min,
                    vec2(row_rect.width() * 0.65, row_rect.height()),
                )
            } else {
                row_rect
            };
            draw_item_content(
                painter,
                item,
                &kit.text_style,
                label_rect,
                scale,
                alpha,
                textures,
            );
            if item.ratio >= 0.0 {
                let bar_bg = Rect::from_center_size(
                    pos2(
                        row_rect.left() + row_rect.width() * 0.82,
                        row_rect.center().y,
                    ),
                    vec2(row_rect.width() * 0.3, (row_rect.height() * 0.3).max(4.0)),
                );
                painter.rect_filled(
                    bar_bg,
                    2.0 * scale,
                    Color32::from_rgba_unmultiplied(255, 255, 255, (32.0 * alpha).round() as u8),
                );
                let fill_col = if item.color != 0 {
                    unpack_color(item.color, alpha)
                } else {
                    unpack_color(0x38bd_f8ff, alpha)
                };
                painter.rect_filled(
                    Rect::from_min_size(
                        bar_bg.min,
                        vec2(bar_bg.width() * item.ratio.clamp(0.0, 1.0), bar_bg.height()),
                    ),
                    2.0 * scale,
                    fill_col,
                );
            }
            if hovered && pointer.is_some_and(|p| p.clicked) {
                command = Some(format!("item:{idx}"));
            }
        }
    }
    if pager_h > 0.0 {
        if kit.items.is_empty() {
            let dot_count = kit.page_count.clamp(2, 8);
            let dot_r = (3.0 * scale).max(2.0);
            let dot_gap = (10.0 * scale).max(6.0);
            let total_h = (dot_count - 1) as f32 * dot_gap;
            let start_y = rect.center().y - total_h * 0.5;
            let dot_x = rect.right() - 12.0 * scale;
            for i in 0..dot_count {
                let active = i == kit.page_index;
                let col = unpack_color(if active { 0x1087_e4ff } else { 0xffff_ff4d }, alpha);
                painter.circle_filled(pos2(dot_x, start_y + i as f32 * dot_gap), dot_r, col);
            }
        } else {
            let pager_rect = Rect::from_min_max(pos2(rect.left(), body.bottom()), rect.max);
            if let Some(page_cmd) = draw_pager(painter, kit, pager_rect, scale, alpha, pointer) {
                command = Some(page_cmd);
            }
        }
    }
    command
}

fn draw_graphical(
    painter: &Painter,
    kit: &KitVisual,
    raw_rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    elapsed_sec: f64,
) {
    let phase = (elapsed_sec as f32 * std::f32::consts::TAU * 0.5).max(0.0);
    let (rect, eff_alpha, rot_angle, dash_offset) = match kit.shape_anim_kind {
        1 => {
            let s = 1.0 + 0.06 * phase.sin();
            (
                Rect::from_center_size(raw_rect.center(), raw_rect.size() * s),
                alpha,
                0.0_f32,
                0.0_f32,
            )
        }
        2 => (
            raw_rect,
            (alpha * (0.6 + 0.4 * (0.5 + 0.5 * phase.sin()))).clamp(0.0, 1.0),
            0.0,
            0.0,
        ),
        3 => (
            raw_rect,
            if phase.sin() >= 0.0 {
                alpha
            } else {
                alpha * 0.25
            },
            0.0,
            0.0,
        ),
        4 => (
            raw_rect,
            alpha,
            (elapsed_sec as f32 * 0.8) % std::f32::consts::TAU,
            0.0,
        ),
        5 => (raw_rect, alpha, 0.0, (elapsed_sec as f32 * 24.0 * scale)),
        _ => (raw_rect, alpha, 0.0, 0.0),
    };
    let rotate_pt = |pt: Pos2| -> Pos2 {
        if rot_angle.abs() <= 1e-4 {
            return pt;
        }
        let d = pt - rect.center();
        let (s, c) = rot_angle.sin_cos();
        rect.center() + vec2(d.x * c - d.y * s, d.x * s + d.y * c)
    };
    let mut fill_col = unpack_color(kit.fill.bg_color, eff_alpha);
    if fill_col.a() == 0
        && let Some(first_stop) = kit.fill.gradient_stops.first()
    {
        fill_col = unpack_color(first_stop.color, eff_alpha);
    }
    let border_col = unpack_color(kit.fill.border_color, eff_alpha);
    let border_w = (kit.fill.border_width * scale).clamp(0.0, 24.0);
    let stroke =
        if border_w > 0.0 && border_col.a() > 0 && kit.fill.border_style != KitBorderStyle::None {
            Stroke::new(border_w, border_col)
        } else {
            Stroke::NONE
        };
    let draw_styled_polyline = |pts: &[Pos2], closed: bool, st: Stroke| {
        if st == Stroke::NONE || pts.len() < 2 {
            return;
        }
        let transformed: Vec<Pos2> = pts.iter().copied().map(rotate_pt).collect();
        match kit.fill.border_style {
            KitBorderStyle::Dashed | KitBorderStyle::Dotted => {
                let dash = if kit.fill.border_style == KitBorderStyle::Dotted {
                    (st.width * 1.5).max(2.0 * scale)
                } else {
                    (st.width * 3.5).max(6.0 * scale)
                };
                let gap = (dash * 0.7).max(2.0 * scale);
                let period = dash + gap;
                let seg_count = if closed {
                    transformed.len()
                } else {
                    transformed.len() - 1
                };
                let mut dist_acc = dash_offset;
                for i in 0..seg_count {
                    let a = transformed[i];
                    let b = transformed[(i + 1) % transformed.len()];
                    let delta = b - a;
                    let len = delta.length();
                    if len <= 1e-3 {
                        continue;
                    }
                    let dir = delta / len;
                    let mut pos = 0.0_f32;
                    while pos < len {
                        let phase_d = (dist_acc + pos).rem_euclid(period);
                        if phase_d < dash {
                            let end = (pos + (dash - phase_d)).min(len);
                            painter.line_segment([a + dir * pos, a + dir * end], st);
                            pos = end;
                        } else {
                            pos += period - phase_d;
                        }
                    }
                    dist_acc += len;
                }
            }
            _ => {
                if closed {
                    painter.add(Shape::closed_line(transformed, st));
                } else {
                    painter.add(Shape::line(transformed, st));
                }
            }
        }
    };
    // Optional texture fill behind shape geometry
    if !kit.fill.bg_image_key.is_empty()
        && let Some((tex_id, _)) = textures.get(&kit.fill.bg_image_key)
    {
        painter.image(
            *tex_id,
            rect,
            Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0)),
            Color32::from_rgba_unmultiplied(255, 255, 255, (255.0 * eff_alpha).round() as u8),
        );
    }
    match kit.shape_kind {
        KitShapeKind::Circle => {
            let r = rect.width().min(rect.height()) * 0.5;
            if fill_col.a() > 0 {
                painter.circle_filled(rect.center(), r, fill_col);
            }
            if stroke != Stroke::NONE {
                painter.circle_stroke(rect.center(), r, stroke);
            }
        }
        KitShapeKind::Ellipse => {
            let rx = rect.width() * 0.5;
            let ry = rect.height() * 0.5;
            let pts: Vec<Pos2> = (0..32)
                .map(|i| {
                    let a = (i as f32 / 32.0) * std::f32::consts::TAU;
                    let (s, c) = a.sin_cos();
                    rotate_pt(pos2(rect.center().x + c * rx, rect.center().y + s * ry))
                })
                .collect();
            painter.add(Shape::convex_polygon(pts.clone(), fill_col, Stroke::NONE));
            draw_styled_polyline(&pts, true, stroke);
        }
        KitShapeKind::Diamond => {
            let pts = vec![
                pos2(rect.center().x, rect.top()),
                pos2(rect.right(), rect.center().y),
                pos2(rect.center().x, rect.bottom()),
                pos2(rect.left(), rect.center().y),
            ];
            let rpts: Vec<Pos2> = pts.iter().copied().map(rotate_pt).collect();
            painter.add(Shape::convex_polygon(rpts, fill_col, Stroke::NONE));
            draw_styled_polyline(&pts, true, stroke);
        }
        KitShapeKind::Triangle => {
            let pts = vec![
                pos2(rect.center().x, rect.top()),
                rect.right_bottom(),
                rect.left_bottom(),
            ];
            let rpts: Vec<Pos2> = pts.iter().copied().map(rotate_pt).collect();
            painter.add(Shape::convex_polygon(rpts, fill_col, Stroke::NONE));
            draw_styled_polyline(&pts, true, stroke);
        }
        KitShapeKind::Trapezoid => {
            let inset = rect.width() * 0.18;
            let pts = vec![
                pos2(rect.left() + inset, rect.top()),
                pos2(rect.right() - inset, rect.top()),
                rect.right_bottom(),
                rect.left_bottom(),
            ];
            let rpts: Vec<Pos2> = pts.iter().copied().map(rotate_pt).collect();
            painter.add(Shape::convex_polygon(rpts, fill_col, Stroke::NONE));
            draw_styled_polyline(&pts, true, stroke);
        }
        KitShapeKind::Parallelogram => {
            let skew = rect.width() * 0.2;
            let pts = vec![
                pos2(rect.left() + skew, rect.top()),
                pos2(rect.right(), rect.top()),
                pos2(rect.right() - skew, rect.bottom()),
                pos2(rect.left(), rect.bottom()),
            ];
            let rpts: Vec<Pos2> = pts.iter().copied().map(rotate_pt).collect();
            painter.add(Shape::convex_polygon(rpts, fill_col, Stroke::NONE));
            draw_styled_polyline(&pts, true, stroke);
        }
        KitShapeKind::Svg => {
            let subpaths = parse_svg_path_subpaths(&kit.shape_svg_path);
            if subpaths.is_empty() {
                draw_fill_style(painter, &kit.fill, rect, scale, eff_alpha, textures);
            } else {
                let mut min_x = f32::INFINITY;
                let mut min_y = f32::INFINITY;
                let mut max_x = f32::NEG_INFINITY;
                let mut max_y = f32::NEG_INFINITY;
                for (pts, _) in &subpaths {
                    for p in pts {
                        min_x = min_x.min(p.x);
                        min_y = min_y.min(p.y);
                        max_x = max_x.max(p.x);
                        max_y = max_y.max(p.y);
                    }
                }
                let span_x = (max_x - min_x).max(1.0);
                let span_y = (max_y - min_y).max(1.0);
                let pad = border_w.max(2.0 * scale);
                let inner = rect.shrink(pad).intersect(rect);
                let s_fit = (inner.width() / span_x)
                    .min(inner.height() / span_y)
                    .max(1e-3);
                let ox = inner.center().x - (min_x + span_x * 0.5) * s_fit;
                let oy = inner.center().y - (min_y + span_y * 0.5) * s_fit;
                let line_col = if border_col.a() > 0 {
                    border_col
                } else {
                    fill_col
                };
                let svg_stroke = Stroke::new(border_w.max(1.5 * scale), line_col);
                for (pts, closed) in subpaths {
                    let mapped: Vec<Pos2> = pts
                        .into_iter()
                        .map(|p| pos2(ox + p.x * s_fit, oy + p.y * s_fit))
                        .collect();
                    if closed && mapped.len() >= 3 && fill_col.a() > 0 {
                        let rpts: Vec<Pos2> = mapped.iter().copied().map(rotate_pt).collect();
                        painter.add(Shape::convex_polygon(rpts, fill_col, Stroke::NONE));
                    }
                    draw_styled_polyline(&mapped, closed, svg_stroke);
                }
            }
        }
        KitShapeKind::Line => {
            let line_col = if border_col.a() > 0 {
                border_col
            } else {
                fill_col
            };
            let line_w = border_w.max(1.5 * scale);
            if line_col.a() > 0 {
                let st = Stroke::new(line_w, line_col);
                let p0 = rect.left_center();
                let p1 = rect.right_center();
                draw_styled_polyline(&[p0, p1], false, st);
                let head = (line_w * 3.5).clamp(6.0 * scale, 18.0 * scale);
                if kit.shape_line_arrow_end {
                    let tip = rotate_pt(p1);
                    let base_l = rotate_pt(pos2(p1.x - head, p1.y - head * 0.55));
                    let base_r = rotate_pt(pos2(p1.x - head, p1.y + head * 0.55));
                    painter.add(Shape::convex_polygon(
                        vec![tip, base_l, base_r],
                        line_col,
                        Stroke::NONE,
                    ));
                }
                if kit.shape_line_arrow_start {
                    let tip = rotate_pt(p0);
                    let base_l = rotate_pt(pos2(p0.x + head, p0.y - head * 0.55));
                    let base_r = rotate_pt(pos2(p0.x + head, p0.y + head * 0.55));
                    painter.add(Shape::convex_polygon(
                        vec![tip, base_l, base_r],
                        line_col,
                        Stroke::NONE,
                    ));
                }
            }
        }
        _ => draw_fill_style(painter, &kit.fill, rect, scale, eff_alpha, textures),
    }
}

/// Parses SVG path `d` commands (`M/m/L/l/H/h/V/v/C/c/Q/q/Z/z`) into polylines (`DEF-SHAPE-01`).
pub(crate) fn parse_svg_path_subpaths(d: &str) -> Vec<(Vec<Pos2>, bool)> {
    let mut tokens: Vec<&str> = Vec::new();
    let bytes = d.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let ch = bytes[i] as char;
        if ch.is_ascii_whitespace() || ch == ',' {
            i += 1;
            continue;
        }
        if ch.is_ascii_alphabetic() {
            tokens.push(&d[i..=i]);
            i += 1;
            continue;
        }
        let start = i;
        if ch == '-' || ch == '+' {
            i += 1;
        }
        let mut saw_dot = false;
        while i < bytes.len() {
            let b = bytes[i] as char;
            if b.is_ascii_digit() {
                i += 1;
            } else if b == '.' && !saw_dot {
                saw_dot = true;
                i += 1;
            } else if (b == 'e' || b == 'E') && i > start {
                i += 1;
                if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
                    i += 1;
                }
            } else {
                break;
            }
        }
        if i > start {
            tokens.push(&d[start..i]);
        } else {
            i += 1;
        }
    }

    let mut out: Vec<(Vec<Pos2>, bool)> = Vec::new();
    let mut cur_pts: Vec<Pos2> = Vec::new();
    let mut cur = Pos2::ZERO;
    let mut start_pt = Pos2::ZERO;
    let mut cmd = 'M';
    let mut idx = 0;
    let next_f = |k: &mut usize| -> Option<f32> {
        let tok = tokens.get(*k)?;
        let val = tok.parse::<f32>().ok()?;
        *k += 1;
        val.is_finite().then_some(val)
    };
    while idx < tokens.len() {
        let tok = tokens[idx];
        if tok.len() == 1 && tok.as_bytes()[0].is_ascii_alphabetic() {
            cmd = tok.as_bytes()[0] as char;
            idx += 1;
            if matches!(cmd, 'Z' | 'z') {
                if !cur_pts.is_empty() {
                    out.push((std::mem::take(&mut cur_pts), true));
                }
                cur = start_pt;
                continue;
            }
        }
        match cmd {
            'M' | 'm' => {
                let (Some(x), Some(y)) = (next_f(&mut idx), next_f(&mut idx)) else {
                    break;
                };
                if !cur_pts.is_empty() {
                    out.push((std::mem::take(&mut cur_pts), false));
                }
                cur = if cmd == 'm' {
                    pos2(cur.x + x, cur.y + y)
                } else {
                    pos2(x, y)
                };
                start_pt = cur;
                cur_pts.push(cur);
                cmd = if cmd == 'm' { 'l' } else { 'L' };
            }
            'L' | 'l' => {
                let (Some(x), Some(y)) = (next_f(&mut idx), next_f(&mut idx)) else {
                    break;
                };
                cur = if cmd == 'l' {
                    pos2(cur.x + x, cur.y + y)
                } else {
                    pos2(x, y)
                };
                cur_pts.push(cur);
            }
            'H' | 'h' => {
                let Some(x) = next_f(&mut idx) else { break };
                cur.x = if cmd == 'h' { cur.x + x } else { x };
                cur_pts.push(cur);
            }
            'V' | 'v' => {
                let Some(y) = next_f(&mut idx) else { break };
                cur.y = if cmd == 'v' { cur.y + y } else { y };
                cur_pts.push(cur);
            }
            'Q' | 'q' => {
                let (Some(x1), Some(y1), Some(x), Some(y)) = (
                    next_f(&mut idx),
                    next_f(&mut idx),
                    next_f(&mut idx),
                    next_f(&mut idx),
                ) else {
                    break;
                };
                let p0 = cur;
                let p1 = if cmd == 'q' {
                    pos2(p0.x + x1, p0.y + y1)
                } else {
                    pos2(x1, y1)
                };
                let p2 = if cmd == 'q' {
                    pos2(p0.x + x, p0.y + y)
                } else {
                    pos2(x, y)
                };
                for s in 1..=8 {
                    let t = s as f32 / 8.0;
                    let mt = 1.0 - t;
                    cur_pts.push(pos2(
                        mt * mt * p0.x + 2.0 * mt * t * p1.x + t * t * p2.x,
                        mt * mt * p0.y + 2.0 * mt * t * p1.y + t * t * p2.y,
                    ));
                }
                cur = p2;
            }
            'C' | 'c' => {
                let (Some(x1), Some(y1), Some(x2), Some(y2), Some(x), Some(y)) = (
                    next_f(&mut idx),
                    next_f(&mut idx),
                    next_f(&mut idx),
                    next_f(&mut idx),
                    next_f(&mut idx),
                    next_f(&mut idx),
                ) else {
                    break;
                };
                let p0 = cur;
                let p1 = if cmd == 'c' {
                    pos2(p0.x + x1, p0.y + y1)
                } else {
                    pos2(x1, y1)
                };
                let p2 = if cmd == 'c' {
                    pos2(p0.x + x2, p0.y + y2)
                } else {
                    pos2(x2, y2)
                };
                let p3 = if cmd == 'c' {
                    pos2(p0.x + x, p0.y + y)
                } else {
                    pos2(x, y)
                };
                for s in 1..=10 {
                    let t = s as f32 / 10.0;
                    let mt = 1.0 - t;
                    cur_pts.push(pos2(
                        mt * mt * mt * p0.x
                            + 3.0 * mt * mt * t * p1.x
                            + 3.0 * mt * t * t * p2.x
                            + t * t * t * p3.x,
                        mt * mt * mt * p0.y
                            + 3.0 * mt * mt * t * p1.y
                            + 3.0 * mt * t * t * p2.y
                            + t * t * t * p3.y,
                    ));
                }
                cur = p3;
            }
            _ => break,
        }
    }
    if !cur_pts.is_empty() {
        out.push((cur_pts, false));
    }
    out
}

fn draw_scene_3d(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    is_unloaded_fallback: bool,
) {
    let label = if !kit.text.is_empty() {
        kit.text.as_str()
    } else if is_unloaded_fallback {
        "3D 场景未加载"
    } else {
        "3D Scene"
    };
    draw_styled_text(painter, &kit.text_style, rect, label, scale, alpha);
}

#[allow(clippy::too_many_arguments)]
fn draw_main_visual(
    painter: &Painter,
    kit: &KitVisual,
    rect: Rect,
    scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
    pointer: Option<KitPointer>,
    elapsed_sec: f64,
) -> Option<String> {
    let w = rect.width();
    let h = rect.height();

    // `widget.basic.main-video2`: center hero element (50%, 36%) + 6 fixed hexagonal pedestal icons.
    if (kit.control_flags & 1) != 0 {
        let hero_center = pos2(
            rect.left() + w * 0.50 + kit.main_element_offset_x * scale,
            rect.top() + h * 0.36 + kit.main_element_offset_y * scale,
        );
        let hero_rect = Rect::from_center_size(
            hero_center,
            vec2(
                kit.main_element_width * scale,
                kit.main_element_height * scale,
            ),
        );
        draw_icon(
            painter,
            &kit.main_element_image_key,
            hero_rect,
            alpha,
            textures,
        );

        const SLOTS: [(f32, f32); 6] = [
            (0.400, 0.340),
            (0.615, 0.330),
            (0.655, 0.520),
            (0.615, 0.720),
            (0.395, 0.700),
            (0.350, 0.510),
        ];
        let title_bg_w = kit.tab_width.max(24.0) * scale;
        let title_bg_h = kit.tab_height.max(12.0) * scale;
        let icon_s = kit.control_size.max(16.0) * scale;
        let box_h = title_bg_h + icon_s;
        let mut command = None;

        for (idx, item) in kit.items.iter().take(SLOTS.len()).enumerate() {
            let (sx, sy) = SLOTS[idx];
            let anchor = pos2(rect.left() + w * sx, rect.top() + h * sy);
            let container_min = pos2(anchor.x - title_bg_w * 0.5, anchor.y - box_h * 0.8);
            let (dx, dy) = item
                .value
                .split_once(',')
                .map_or((0.0_f32, 0.0_f32), |(a, b)| {
                    (
                        a.trim().parse::<f32>().unwrap_or(0.0),
                        b.trim().parse::<f32>().unwrap_or(0.0),
                    )
                });

            let title_rect = Rect::from_min_size(container_min, vec2(title_bg_w, title_bg_h));
            let icon_min = pos2(
                container_min.x + (title_bg_w - icon_s) * 0.5 + dx * scale,
                container_min.y + title_bg_h + dy * scale,
            );
            let icon_rect = Rect::from_min_size(icon_min, vec2(icon_s, icon_s));

            let selected = item.selected || idx == kit.active_index;
            let label_style = if selected {
                kit.active_style
                    .as_ref()
                    .and_then(|s| s.text)
                    .unwrap_or(kit.text_style)
            } else {
                kit.text_style
            };
            let label_visible = unpack_color(label_style.color, alpha).a() > 0;
            if !kit.menu_bg_image_key.is_empty() {
                draw_icon(painter, &kit.menu_bg_image_key, title_rect, alpha, textures);
            }
            if label_visible && !item.label.is_empty() {
                draw_styled_text_ex(
                    painter,
                    &label_style,
                    title_rect,
                    &item.label,
                    scale,
                    alpha,
                    true,
                );
            }

            let icon_key = if !item.icon_key.is_empty() {
                item.icon_key.as_str()
            } else {
                kit.menu_icon_key.as_str()
            };
            draw_icon(painter, icon_key, icon_rect, alpha, textures);

            let hit_rect = if label_visible || !kit.menu_bg_image_key.is_empty() {
                icon_rect.union(title_rect)
            } else {
                icon_rect
            };
            if pointer
                .is_some_and(|p| p.clicked && p.position.is_some_and(|pos| hit_rect.contains(pos)))
            {
                command = Some(format!("item:{idx}"));
            }
        }
        return command;
    }

    // 1. Center floating brain / hero element over the video pedestal.
    let bob = if kit.animate_enabled {
        (elapsed_sec as f32 * 1.4).sin() * 5.0 * scale
    } else {
        0.0
    };
    let brain_center = pos2(
        rect.center().x + kit.main_element_offset_x * scale,
        rect.top() + h * 0.375 + kit.main_element_offset_y * scale + bob,
    );
    let brain_rect = Rect::from_center_size(
        brain_center,
        vec2(
            kit.main_element_width * scale,
            kit.main_element_height * scale,
        ),
    );
    draw_icon(
        painter,
        &kit.main_element_image_key,
        brain_rect,
        alpha,
        textures,
    );

    // 2. Up to 4 floating KPI callouts around the center element (2x2 symmetry).
    const KPI_SLOTS: [(f32, f32, bool); 4] = [
        (0.405, 0.285, true),
        (0.595, 0.305, false),
        (0.400, 0.415, true),
        (0.585, 0.415, false),
    ];
    let default_val_style = KitTextStyle {
        size: 32.0,
        color: 0x86d0_ffff,
        bold: true,
        glow_color: 0x009c_ffff,
        glow_blur: 6.0,
        ..KitTextStyle::default()
    };
    let default_title_style = KitTextStyle {
        size: 16.0,
        color: 0xffff_ffff,
        ..KitTextStyle::default()
    };
    let base_val_style = kit.kpi_value_style.unwrap_or(default_val_style);
    let base_title_style = kit.kpi_title_style.unwrap_or(default_title_style);
    let line_col = unpack_color(0x38bd_f8d8, alpha);
    let glow_col = unpack_color(0x38bd_f844, alpha);
    let dot_col = unpack_color(0x86e8_ffff, alpha);

    for (idx, item) in kit.kpi_items.iter().take(4).enumerate() {
        let (ax, ay, is_left) = KPI_SLOTS[idx];
        let anchor = pos2(rect.left() + w * ax, rect.top() + h * ay);
        let box_w = (150.0 * scale).min(w * 0.16).max(48.0 * scale);
        let (box_left, box_right, inner_x, dir) = if is_left {
            let right = anchor.x + box_w * 0.06;
            (right - box_w, right, right, 1.0_f32)
        } else {
            let left = anchor.x - box_w * 0.06;
            (left, left + box_w, left, -1.0_f32)
        };

        let mut val_style = base_val_style;
        val_style.align = if is_left {
            KitAlign::Right
        } else {
            KitAlign::Left
        };
        val_style.v_align = KitVAlign::Bottom;
        let mut title_style = base_title_style;
        title_style.align = val_style.align;
        title_style.v_align = KitVAlign::Top;

        let val_h = (val_style.size * 1.2 * scale).max(12.0 * scale);
        let title_h = (title_style.size * 1.25 * scale).max(10.0 * scale);
        let val_rect = Rect::from_min_size(
            pos2(box_left, anchor.y - val_h - 2.0 * scale),
            vec2(box_w, val_h),
        );
        let title_rect =
            Rect::from_min_size(pos2(box_left, anchor.y + 3.0 * scale), vec2(box_w, title_h));

        let val_text = if item.value.is_empty() {
            item.label.as_str()
        } else {
            item.value.as_str()
        };
        draw_styled_text_ex(painter, &val_style, val_rect, val_text, scale, alpha, true);
        if !item.label.is_empty() && !item.value.is_empty() {
            draw_styled_text_ex(
                painter,
                &title_style,
                title_rect,
                &item.label,
                scale,
                alpha,
                true,
            );
        }

        // Thin cyan underline + subtle angled leader line + glowing dot toward the center brain.
        let stroke = Stroke::new((1.2 * scale).max(0.8), line_col);
        painter.line_segment(
            [pos2(box_left, anchor.y), pos2(box_right, anchor.y)],
            stroke,
        );
        let elbow = pos2(
            inner_x + dir * (16.0 * scale),
            anchor.y + (brain_center.y - anchor.y) * 0.30,
        );
        let tip = pos2(
            elbow.x + dir * (14.0 * scale),
            elbow.y + (brain_center.y - anchor.y) * 0.25,
        );
        painter.add(Shape::line(
            vec![pos2(inner_x, anchor.y), elbow, tip],
            stroke,
        ));
        painter.circle_filled(tip, (5.0 * scale).max(2.0), glow_col);
        painter.circle_filled(tip, (2.2 * scale).max(1.2), dot_col);
    }

    // 3. Elliptical rotating carousel menu cards.
    if kit.items.is_empty() {
        return None;
    }
    let orbit_center = pos2(rect.left() + w * 0.50, rect.top() + h * 0.59);
    let rx = w * 0.195;
    let ry = h * 0.055;
    let count = kit.items.len();
    let angle_offset = if kit.animate_enabled {
        elapsed_sec as f32 * kit.animation_speed.max(1.0) * 0.015
    } else {
        0.0
    };

    let mut orbit_cards: Vec<(usize, &KitItem, f32, Pos2)> = kit
        .items
        .iter()
        .enumerate()
        .map(|(idx, item)| {
            let angle = (idx as f32) * std::f32::consts::TAU / (count as f32) + angle_offset;
            let (sin_a, cos_a) = angle.sin_cos();
            let pos = pos2(orbit_center.x + rx * cos_a, orbit_center.y + ry * sin_a);
            (idx, item, sin_a, pos)
        })
        .collect();
    // Depth-sort back-to-front so foreground cards (`sin(angle) == 1`) draw last and win clicks.
    orbit_cards.sort_by(|a, b| a.2.total_cmp(&b.2).then_with(|| a.0.cmp(&b.0)));

    let mut command = None;
    for (idx, item, sin_a, card_center) in orbit_cards {
        let depth_t = ((sin_a + 1.0) * 0.5).clamp(0.0, 1.0);
        let depth_scale = 0.68 + (1.05 - 0.68) * depth_t;
        let depth_alpha = alpha * (0.40 + (1.0 - 0.40) * depth_t);
        let card_scale = scale * depth_scale;

        let pill_w = (128.0 * card_scale).min(w * 0.12).max(28.0 * scale);
        let pill_h = (34.0 * card_scale).max(16.0 * scale);
        let pill_rect = Rect::from_center_size(
            pos2(card_center.x, card_center.y - 10.0 * card_scale),
            vec2(pill_w, pill_h),
        );
        let icon_s = (46.0 * card_scale).min(h * 0.09).max(12.0 * scale);
        let icon_rect = Rect::from_center_size(
            pos2(card_center.x, pill_rect.bottom() + icon_s * 0.55),
            vec2(icon_s, icon_s),
        );
        let hit_rect = pill_rect.union(icon_rect);

        let hovered = pointer
            .and_then(|p| p.position)
            .is_some_and(|pos| hit_rect.contains(pos));
        let selected = item.selected || idx == kit.active_index;

        if !kit.menu_bg_image_key.is_empty() {
            let bg_rect = Rect::from_center_size(
                hit_rect.center(),
                vec2(pill_w * 1.1, (pill_h + icon_s) * 1.15),
            );
            draw_icon(
                painter,
                &kit.menu_bg_image_key,
                bg_rect,
                depth_alpha * 0.85,
                textures,
            );
        }

        let fill_alpha = if selected {
            195.0
        } else if hovered {
            170.0
        } else {
            135.0
        };
        let pill_bg = Color32::from_rgba_unmultiplied(
            12,
            46,
            86,
            (fill_alpha * depth_alpha).round().clamp(0.0, 255.0) as u8,
        );
        let border_col = unpack_color(
            if selected || hovered {
                0x67e8_f9ff
            } else {
                0x38bd_f8cc
            },
            depth_alpha,
        );
        let radius = (6.0 * card_scale).min(pill_h * 0.45);
        painter.rect_filled(pill_rect, radius, pill_bg);
        painter.rect_stroke(
            pill_rect,
            radius,
            Stroke::new((1.2 * card_scale).max(0.8), border_col),
            StrokeKind::Inside,
        );

        let mut label_style = if selected {
            kit.active_style
                .as_ref()
                .and_then(|s| s.text)
                .unwrap_or(KitTextStyle {
                    bold: true,
                    ..kit.text_style
                })
        } else {
            kit.text_style
        };
        label_style.align = KitAlign::Center;
        label_style.v_align = KitVAlign::Middle;
        draw_styled_text_ex(
            painter,
            &label_style,
            pill_rect,
            &item.label,
            card_scale,
            depth_alpha,
            true,
        );

        let icon_key = if item.icon_key.is_empty() {
            kit.menu_icon_key.as_str()
        } else {
            item.icon_key.as_str()
        };
        draw_icon(painter, icon_key, icon_rect, depth_alpha, textures);

        if hovered && pointer.is_some_and(|p| p.clicked) {
            command = Some(format!("item:{idx}"));
        }
    }
    command
}

#[cfg(test)]
mod tests {
    use rustc_hash::FxHashMap;

    use bevy_egui::egui::{
        self, Color32, ColorImage, LayerId, Pos2, Rect, Shape, TextureOptions, pos2, vec2,
    };

    use crate::model::{
        KitBorderStyle, KitButtonStateStyle, KitFillStyle, KitGradientStop, KitImageFit, KitItem,
        KitKind, KitNinePatch, KitShapeKind, KitTabPosition, KitTableRow, KitTextStyle, KitVisual,
    };
    use crate::paint::{KitPointer, draw, draw_with_time};

    #[test]
    fn nine_patch_and_gradient_and_dashed_border_tessellate_cleanly() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(240.0, 120.0));
        let tex = ctx.load_texture(
            "np",
            ColorImage::filled([64, 64], Color32::WHITE),
            TextureOptions::default(),
        );
        let tex_id = tex.id();
        let mut textures = FxHashMap::default();
        textures.insert("np-bg".to_owned(), (tex_id, [64.0, 64.0]));

        let kit = KitVisual {
            kind: KitKind::Panel,
            fill: KitFillStyle {
                gradient_angle_deg: 90.0,
                gradient_stops: vec![
                    KitGradientStop {
                        color: 0x1020_30ff,
                        position: 0.0,
                    },
                    KitGradientStop {
                        color: 0x2040_60ff,
                        position: 0.5,
                    },
                    KitGradientStop {
                        color: 0x3060_90ff,
                        position: 1.0,
                    },
                ],
                bg_image_key: "np-bg".into(),
                bg_fit: KitImageFit::NinePatch,
                nine_patch: KitNinePatch {
                    top: 12.0,
                    right: 12.0,
                    bottom: 12.0,
                    left: 12.0,
                },
                border_color: 0x38bd_f8ff,
                border_width: 2.0,
                border_style: KitBorderStyle::Dashed,
                border_radius: 6.0,
                ..KitFillStyle::default()
            },
            text: "总览".into(),
            text_style: KitTextStyle {
                glow_color: 0x0088_ffff,
                glow_blur: 4.0,
                bold: true,
                underline: true,
                ..KitTextStyle::default()
            },
            ..KitVisual::default()
        };

        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        let cmd = draw(&painter, &kit, rect, 1.0, 1.0, &textures, None);
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();

        assert_eq!(cmd, None);
        assert!(frame.shapes.iter().any(|s| matches!(
            &s.shape,
            Shape::Mesh(m) if m.texture_id == tex_id && m.vertices.len() >= 36
        )));
        assert!(frame.shapes.iter().any(|s| matches!(
            &s.shape,
            Shape::Mesh(m) if m.texture_id == egui::TextureId::Managed(0) && !m.indices.is_empty()
        )));
        assert!(
            frame
                .shapes
                .iter()
                .any(|s| matches!(&s.shape, Shape::Path(_)))
        );
        assert!(
            frame
                .shapes
                .iter()
                .any(|s| matches!(&s.shape, Shape::Text(_)))
        );

        let mut flat_np = kit;
        flat_np.fill.border_radius = 0.0;
        flat_np.fill.gradient_stops.clear();
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        let _ = draw(&painter, &flat_np, rect, 1.0, 1.0, &textures, None);
        let mut flat_frame = ctx.end_pass();
        flat_frame.textures_delta.clear();
        assert!(flat_frame.shapes.iter().any(|s| matches!(
            &s.shape,
            Shape::Mesh(m) if m.texture_id == tex_id && m.vertices.len() == 36 && m.indices.len() == 54
        )));
    }

    #[test]
    fn interactive_hit_testing_emits_commands_and_respects_pass_through() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(300.0, 100.0));
        let textures = FxHashMap::default();

        let tab_kit = KitVisual {
            kind: KitKind::PanelTab,
            tab_position: KitTabPosition::Top,
            tab_height: 32.0,
            items: vec![
                KitItem {
                    label: "A".into(),
                    ..KitItem::default()
                },
                KitItem {
                    label: "B".into(),
                    ..KitItem::default()
                },
            ],
            hover_style: Some(KitButtonStateStyle {
                fill: Some(KitFillStyle {
                    bg_color: 0x2244_66cc,
                    ..KitFillStyle::default()
                }),
                text: None,
            }),
            ..KitVisual::default()
        };

        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        let cmd = draw(
            &painter,
            &tab_kit,
            rect,
            1.0,
            1.0,
            &textures,
            Some(KitPointer {
                position: Some(pos2(220.0, 16.0)),
                clicked: true,
            }),
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        assert_eq!(cmd.as_deref(), Some("tab:1"));

        let mut pass_through_kit = tab_kit;
        pass_through_kit.pass_through = true;
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        let blocked = draw(
            &painter,
            &pass_through_kit,
            rect,
            1.0,
            1.0,
            &textures,
            Some(KitPointer {
                position: Some(pos2(220.0, 16.0)),
                clicked: true,
            }),
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        assert_eq!(blocked, None);
    }

    #[test]
    fn renders_all_thirteen_kit_kinds_and_pager_and_button_toggle() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(320.0, 180.0));
        let textures = FxHashMap::default();

        let kinds = [
            KitKind::Panel,
            KitKind::Popup,
            KitKind::Card,
            KitKind::Button,
            KitKind::ButtonGroup,
            KitKind::PanelTab,
            KitKind::Weather,
            KitKind::Table,
            KitKind::Text,
            KitKind::Trend,
            KitKind::List,
            KitKind::Graphical,
            KitKind::Scene3D,
            KitKind::MainVisual,
            KitKind::ProcessEquipment25d,
            KitKind::ProcessChain25d,
        ];
        for kind in kinds {
            let kit = KitVisual {
                kind,
                text: "测试".into(),
                subtext: "副标题".into(),
                value: "128".into(),
                unit: "%".into(),
                flip_digits: kind == KitKind::Text,
                trend_direction: 1,
                shape_kind: KitShapeKind::Diamond,
                items: vec![KitItem {
                    label: "项1".into(),
                    ratio: 0.5,
                    ..KitItem::default()
                }],
                table_columns: vec!["列1".into()],
                table_rows: vec![KitTableRow {
                    cells: vec!["值1".into()],
                }],
                show_pager: true,
                page_index: 0,
                page_count: 3,
                fill: KitFillStyle {
                    bg_color: 0x1020_30ff,
                    border_color: 0x38bd_f8ff,
                    border_width: 1.0,
                    ..KitFillStyle::default()
                },
                ..KitVisual::default()
            };
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(rect),
                ..Default::default()
            });
            let painter = ctx.layer_painter(LayerId::background());
            let _ = draw(&painter, &kit, rect, 1.0, 1.0, &textures, None);
            let mut frame = ctx.end_pass();
            assert!(!frame.shapes.is_empty(), "{kind:?} produced no shapes");
            frame.textures_delta.clear();
        }

        let toggle_btn = KitVisual {
            kind: KitKind::Button,
            show_selected: true,
            text: "切换".into(),
            ..KitVisual::default()
        };
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        let cmd = draw(
            &painter,
            &toggle_btn,
            rect,
            1.0,
            1.0,
            &textures,
            Some(KitPointer {
                position: Some(rect.center()),
                clicked: true,
            }),
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        assert_eq!(cmd.as_deref(), Some("toggle"));

        let paged_list = KitVisual {
            kind: KitKind::List,
            items: vec![KitItem {
                label: "行1".into(),
                ..KitItem::default()
            }],
            show_pager: true,
            page_index: 0,
            page_count: 2,
            ..KitVisual::default()
        };
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        let page_cmd = draw(
            &painter,
            &paged_list,
            rect,
            1.0,
            1.0,
            &textures,
            Some(KitPointer {
                position: Some(pos2(rect.right() - 8.0, rect.bottom() - 8.0)),
                clicked: true,
            }),
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        assert_eq!(page_cmd.as_deref(), Some("page:1"));
    }

    #[test]
    fn single_line_text_prevents_wrapping_and_top_clipping_in_tight_subtitle_rect() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(pos2(31.0, 1.0), vec2(127.0, 19.0));
        let textures = FxHashMap::default();
        let subtitle = KitVisual {
            kind: KitKind::Text,
            text: "这是一个小标题".into(),
            single_line: true,
            text_style: KitTextStyle {
                size: 15.0,
                letter_spacing: 4.0,
                align: crate::model::KitAlign::Left,
                v_align: crate::model::KitVAlign::Middle,
                ..KitTextStyle::default()
            },
            ..KitVisual::default()
        };

        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(400.0, 100.0))),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        let _ = draw(&painter, &subtitle, rect, 1.0, 1.0, &textures, None);
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();

        let text_shape = frame
            .shapes
            .iter()
            .find_map(|s| match &s.shape {
                Shape::Text(t) => Some(t),
                _ => None,
            })
            .expect("single_line subtitle must emit TextShape");
        assert_eq!(
            text_shape.galley.rows.len(),
            1,
            "single_line subtitle must not wrap onto 2 lines"
        );
        assert!(
            text_shape.pos.y >= rect.top(),
            "single_line subtitle top {} must not clip above rect.top() {}",
            text_shape.pos.y,
            rect.top()
        );
    }

    #[test]
    fn button_group_honors_item_default_fill_without_synthetic_blue_fallback() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(240.0, 40.0));
        let textures = FxHashMap::default();

        let transparent_pill_group = KitVisual {
            kind: KitKind::ButtonGroup,
            cols_count: 2,
            rows_count: 1,
            active_index: 0,
            items: vec![
                KitItem {
                    label: "菜单1".into(),
                    selected: true,
                    ..KitItem::default()
                },
                KitItem {
                    label: "菜单2".into(),
                    selected: false,
                    ..KitItem::default()
                },
            ],
            item_default_fill: Some(KitFillStyle {
                bg_color: 0,
                ..KitFillStyle::default()
            }),
            active_style: Some(KitButtonStateStyle {
                fill: Some(KitFillStyle {
                    bg_color: 0x0089_ffff,
                    ..KitFillStyle::default()
                }),
                text: None,
            }),
            ..KitVisual::default()
        };

        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        let _ = draw(
            &painter,
            &transparent_pill_group,
            rect,
            1.0,
            1.0,
            &textures,
            None,
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();

        let rect_fills: Vec<Color32> = frame
            .shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Rect(r) if r.fill.a() > 0 => Some(r.fill),
                _ => None,
            })
            .collect();
        assert_eq!(
            rect_fills.len(),
            1,
            "only selected item should have a fill; idle item with transparent item_default_fill must not get synthetic blue"
        );
    }

    #[test]
    fn main_visual_draws_brain_kpis_rotating_orbit_and_handles_card_click() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(1920.0, 1080.0));
        let tex = ctx.load_texture(
            "brain",
            ColorImage::filled([64, 64], Color32::WHITE),
            TextureOptions::default(),
        );
        let tex_id = tex.id();
        let mut textures = FxHashMap::default();
        textures.insert("brain".to_owned(), (tex_id, [64.0, 64.0]));
        textures.insert("menu-bg".to_owned(), (tex_id, [64.0, 64.0]));
        textures.insert("menu-icon".to_owned(), (tex_id, [64.0, 64.0]));

        let kit = KitVisual {
            kind: KitKind::MainVisual,
            main_element_image_key: "brain".into(),
            menu_bg_image_key: "menu-bg".into(),
            menu_icon_key: "menu-icon".into(),
            kpi_items: vec![
                KitItem {
                    label: "在途订单".into(),
                    value: "53699".into(),
                    ..KitItem::default()
                },
                KitItem {
                    label: "年度订单".into(),
                    value: "56660".into(),
                    ..KitItem::default()
                },
                KitItem {
                    label: "月度订单".into(),
                    value: "15333".into(),
                    ..KitItem::default()
                },
                KitItem {
                    label: "较上月增长".into(),
                    value: "0.85".into(),
                    ..KitItem::default()
                },
            ],
            items: ["服装", "食品", "玩具", "数码产品", "生鲜"]
                .into_iter()
                .map(|lbl| KitItem {
                    label: lbl.into(),
                    ..KitItem::default()
                })
                .collect(),
            animation_speed: 20.0,
            animate_enabled: true,
            ..KitVisual::default()
        };

        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        // Card 0 at t=0 sits at angle 0 -> (0.50*1920 + 0.195*1920, 0.59*1080) = (1334.4, 637.2), pill y = 627.2.
        let click_cmd = draw_with_time(
            &painter,
            &kit,
            rect,
            1.0,
            1.0,
            &textures,
            Some(KitPointer {
                position: Some(pos2(1334.4, 627.0)),
                clicked: true,
            }),
            0.0,
        );
        let mut frame0 = ctx.end_pass();
        frame0.textures_delta.clear();
        assert_eq!(click_cmd.as_deref(), Some("item:0"));

        let text_labels: Vec<String> = frame0
            .shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) => Some(t.galley.job.text.clone()),
                _ => None,
            })
            .collect();
        for expected in ["53699", "在途订单", "服装", "生鲜"] {
            assert!(
                text_labels.iter().any(|t| t == expected),
                "missing MainVisual text '{expected}' in {text_labels:?}"
            );
        }

        // Verify elapsed_sec animates card positions.
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        let _ = draw_with_time(&painter, &kit, rect, 1.0, 1.0, &textures, None, 4.0);
        let mut frame1 = ctx.end_pass();
        frame1.textures_delta.clear();
        let pos0 = frame0
            .shapes
            .iter()
            .find_map(|s| match &s.shape {
                Shape::Text(t) if t.galley.job.text == "服装" => Some(t.pos),
                _ => None,
            })
            .expect("card 0 at t=0");
        let pos1 = frame1
            .shapes
            .iter()
            .find_map(|s| match &s.shape {
                Shape::Text(t) if t.galley.job.text == "服装" => Some(t.pos),
                _ => None,
            })
            .expect("card 0 at t=4");
        assert!(
            pos0.distance(pos1) > 10.0,
            "orbit card must animate over time"
        );
    }

    #[test]
    fn centered_single_line_text_matches_rect_center_without_double_shift() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(pos2(50.0, 20.0), vec2(260.0, 32.0));
        let textures = FxHashMap::default();
        let centered = KitVisual {
            kind: KitKind::Text,
            text: "见化信息平台".into(),
            single_line: true,
            text_style: KitTextStyle {
                size: 16.0,
                align: crate::model::KitAlign::Center,
                v_align: crate::model::KitVAlign::Middle,
                glow_color: 0x00e5_ffff,
                glow_blur: 4.0,
                ..KitTextStyle::default()
            },
            ..KitVisual::default()
        };

        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(400.0, 120.0))),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        let _ = draw(&painter, &centered, rect, 1.0, 1.0, &textures, None);
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();

        let text_shapes: Vec<_> = frame
            .shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) => Some(t),
                _ => None,
            })
            .collect();
        let main = text_shapes
            .last()
            .expect("centered single_line text must emit TextShape");
        let rendered_center_x = main.pos.x + main.galley.rect.center().x;
        assert!(
            (rendered_center_x - rect.center().x).abs() <= 1.0,
            "rendered visual x-center {rendered_center_x} must match rect.center().x {}",
            rect.center().x
        );
    }

    #[test]
    fn scene3d_cuts_transparent_hole_when_should_load_true_and_paints_cover_when_false() {
        use crate::model::{KitOptValue, KitScene3d};
        use std::collections::BTreeMap;

        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(Pos2::ZERO, vec2(640.0, 360.0));
        let textures = FxHashMap::default();

        // 1. Live 3D active (`shouldLoad = true`, no border): transparent cutout emits 0 shapes.
        let live_kit = KitVisual {
            kind: KitKind::Scene3D,
            fill: KitFillStyle {
                bg_color: 0x1020_30ff,
                border_width: 0.0,
                ..KitFillStyle::default()
            },
            scene3d: Some(KitScene3d {
                widget_type: "widget.3d.city-builder".to_owned(),
                base_assets_url: Some("/kits/assets/".to_owned()),
                options: BTreeMap::from([("shouldLoad".to_owned(), KitOptValue::Bool(true))]),
                pieces: Vec::new(),
            }),
            ..KitVisual::default()
        };
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        let _ = draw(&painter, &live_kit, rect, 1.0, 1.0, &textures, None);
        let mut live_frame = ctx.end_pass();
        live_frame.textures_delta.clear();
        assert!(
            live_frame.shapes.is_empty(),
            "live Scene3D kit without border must leave viewport transparent"
        );

        // 2. Unloaded cover fallback (`shouldLoad = false`): emits opaque backdrop + label.
        let cover_kit = KitVisual {
            kind: KitKind::Scene3D,
            fill: KitFillStyle {
                bg_color: 0x1020_30ff,
                border_color: 0x38bd_f8ff,
                border_width: 1.0,
                ..KitFillStyle::default()
            },
            scene3d: Some(KitScene3d {
                widget_type: "widget.3d.city-builder".to_owned(),
                base_assets_url: Some("/kits/assets/".to_owned()),
                options: BTreeMap::from([("shouldLoad".to_owned(), KitOptValue::Bool(false))]),
                pieces: Vec::new(),
            }),
            ..KitVisual::default()
        };
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        let _ = draw(&painter, &cover_kit, rect, 1.0, 1.0, &textures, None);
        let mut cover_frame = ctx.end_pass();
        cover_frame.textures_delta.clear();
        assert!(
            !cover_frame.shapes.is_empty(),
            "unloaded Scene3D kit must render cover fallback"
        );

        // 3. Unloaded cover-path texture fallback when bg_image_key is empty.
        let cover_tex = ctx.load_texture(
            "scene3d-cover",
            ColorImage::filled([16, 16], Color32::LIGHT_BLUE),
            TextureOptions::default(),
        );
        let cover_tex_id = cover_tex.id();
        let mut cover_textures = FxHashMap::default();
        cover_textures.insert(
            "/kits/assets/cover.webp".to_owned(),
            (cover_tex_id, [16.0, 16.0]),
        );
        let cover_url_kit = KitVisual {
            kind: KitKind::Scene3D,
            fill: KitFillStyle::default(),
            scene3d: Some(KitScene3d {
                widget_type: "widget.3d.city-builder".to_owned(),
                base_assets_url: Some("/kits/assets/".to_owned()),
                options: BTreeMap::from([
                    ("shouldLoad".to_owned(), KitOptValue::Bool(false)),
                    (
                        "cover-path".to_owned(),
                        KitOptValue::Str("./kits/assets/cover.webp".to_owned()),
                    ),
                ]),
                pieces: Vec::new(),
            }),
            ..KitVisual::default()
        };
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        let _ = draw(
            &painter,
            &cover_url_kit,
            rect,
            1.0,
            1.0,
            &cover_textures,
            None,
        );
        let mut cover_tex_frame = ctx.end_pass();
        cover_tex_frame.textures_delta.clear();
        assert!(cover_tex_frame.shapes.iter().any(|s| matches!(
            &s.shape,
            Shape::Mesh(m) if m.texture_id == cover_tex_id && !m.indices.is_empty()
        )));
    }

    #[test]
    fn nine_patch_slices_use_percentage_margins_without_clamping_capsule_caps() {
        let mut mesh = egui::Mesh::default();
        let rect = Rect::from_min_size(pos2(0.0, 0.0), vec2(184.0, 36.0));
        let nine_patch = KitNinePatch {
            top: 20.0,
            right: 80.0,
            bottom: 20.0,
            left: 16.0,
        };
        let mut clipper = super::RoundedClipCache::new(rect, 0.0);
        super::append_nine_patch_mesh(
            &mut mesh,
            &mut clipper,
            rect,
            [546.0, 108.0],
            nine_patch,
            1.0,
            Color32::WHITE,
        );
        // 3x3 grid with non-zero margins produces 9 quads (36 vertices, 54 indices)
        assert_eq!(mesh.vertices.len(), 36);
        assert_eq!(mesh.indices.len(), 54);
        // Left cap width = 0.16 * 546 * (36 / 108) = 29.12px (not clamped to 184 * 87/524)
        let left_cap_max_x = mesh.vertices[1].pos.x;
        assert!(
            (left_cap_max_x - 29.12).abs() < 0.05,
            "left_cap_max_x={left_cap_max_x}"
        );
    }

    #[test]
    fn radial_gradient_fill_tessellates_concentric_rings_cleanly() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(pos2(0.0, 0.0), vec2(200.0, 120.0));
        let fill = KitFillStyle {
            gradient_angle_deg: crate::model::RADIAL_GRADIENT_ANGLE_SENTINEL,
            gradient_stops: vec![
                KitGradientStop {
                    color: 0xff00_00ff,
                    position: 0.0,
                },
                KitGradientStop {
                    color: 0x0000_ffff,
                    position: 1.0,
                },
            ],
            border_radius: 12.0,
            ..KitFillStyle::default()
        };
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        super::draw_fill_style(&painter, &fill, rect, 1.0, 1.0, &FxHashMap::default());
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        let mesh_count = frame
            .shapes
            .iter()
            .filter(|s| matches!(&s.shape, Shape::Mesh(m) if !m.vertices.is_empty() && !m.indices.is_empty()))
            .count();
        assert!(mesh_count >= 1, "radial gradient must emit non-empty mesh");
    }

    #[test]
    fn kit_table_and_list_use_custom_active_style_selection_highlight_color() {
        let ctx = egui::Context::default();
        let rect = Rect::from_min_size(pos2(0.0, 0.0), vec2(320.0, 180.0));
        let custom_style = KitButtonStateStyle {
            fill: Some(KitFillStyle {
                bg_color: 0xf43f_5eff,
                ..KitFillStyle::default()
            }),
            ..KitButtonStateStyle::default()
        };

        let table_kit = KitVisual {
            kind: KitKind::Table,
            show_selected: true,
            active_index: 1,
            active_style: Some(custom_style.clone()),
            table_columns: vec!["城市".into(), "值".into()],
            table_rows: vec![
                crate::model::KitTableRow {
                    cells: vec!["北京".into(), "10".into()],
                },
                crate::model::KitTableRow {
                    cells: vec!["上海".into(), "20".into()],
                },
            ],
            ..KitVisual::default()
        };
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        let _ = super::draw(
            &painter,
            &table_kit,
            rect,
            1.0,
            1.0,
            &FxHashMap::default(),
            None,
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        let has_rose_table_accent = frame.shapes.iter().any(|cs| {
            matches!(
                &cs.shape,
                Shape::Rect(r) if r.fill.r() == 0xf4 && r.fill.g() == 0x3f && r.fill.b() == 0x5e
            )
        });
        assert!(
            has_rose_table_accent,
            "KitKind::Table must highlight active row with custom active_style color"
        );

        let list_kit = KitVisual {
            kind: KitKind::List,
            show_selected: true,
            active_index: 1,
            active_style: Some(custom_style),
            items: vec![
                KitItem {
                    label: "北京".into(),
                    ..KitItem::default()
                },
                KitItem {
                    label: "上海".into(),
                    ..KitItem::default()
                },
            ],
            ..KitVisual::default()
        };
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(rect),
            ..Default::default()
        });
        let painter = ctx.layer_painter(LayerId::background());
        let _ = super::draw(
            &painter,
            &list_kit,
            rect,
            1.0,
            1.0,
            &FxHashMap::default(),
            None,
        );
        let mut frame = ctx.end_pass();
        frame.textures_delta.clear();
        let has_rose_list_accent = frame.shapes.iter().any(|cs| {
            matches!(
                &cs.shape,
                Shape::Rect(r) if r.fill.r() == 0xf4 && r.fill.g() == 0x3f && r.fill.b() == 0x5e
            )
        });
        assert!(
            has_rose_list_accent,
            "KitKind::List must highlight active row with custom active_style color"
        );
    }
}
