//! Editor canvas overlays: selection outlines, locked badges, 8 resize handles, snap guides, marquee & HUD.

use digitaltwin_scene::{
    ArtboardTransform, CanvasDocument, GizmoHandle, GizmoMode, Rect2D, ResizeHandle, SceneView,
    SnapAxis, layer_rect_on_board, rotate_point_around, whaletwin_drag_bar_rect_viewport,
};
use egui::{
    Align2, Color32, CornerRadius, FontId, LayerId, Painter, Pos2, Rect, Shape, Stroke, StrokeKind,
    epaint::PathShape, pos2, vec2,
};

use crate::{EditorOverlayState, Projected3DGizmo, RenderContextData};

const PRIMARY_BLUE: Color32 = Color32::from_rgb(0x00, 0x89, 0xff);
const LOCKED_AMBER: Color32 = Color32::from_rgb(0xf5, 0x9e, 0x0b);
const SNAP_GUIDE_RED: Color32 = Color32::from_rgb(0xff, 0x00, 0x00);
const DIST_LINE_GRAY: Color32 = Color32::from_rgb(0xad, 0xad, 0xad);
const DIST_BADGE_CORAL: Color32 = Color32::from_rgb(0xfb, 0x70, 0x55);
const GIZMO_BOX_AMBER: Color32 = Color32::from_rgb(0xe6, 0xb8, 0x6a);
const GIZMO_X_RED: Color32 = Color32::from_rgb(225, 48, 42);
const GIZMO_Y_GREEN: Color32 = Color32::from_rgb(30, 184, 64);
const GIZMO_Z_BLUE: Color32 = Color32::from_rgb(44, 88, 224);
const GIZMO_CENTER_YELLOW: Color32 = Color32::from_rgb(255, 226, 46);
const GIZMO_HIGHLIGHT: Color32 = Color32::from_rgb(0xfd, 0xe0, 0x47);

/// Draws editor-only selection boxes, resize handles, snap guides, marquee box, HUD, and 3D bounding wireframe.
pub fn draw_editor_overlays(
    ctx: &egui::Context,
    doc: &CanvasDocument,
    viewport_rect: Rect,
    transform: ArtboardTransform,
    overlay: &EditorOverlayState,
    data: &RenderContextData<'_>,
) {
    let painter = ctx
        .layer_painter(LayerId::new(
            egui::Order::Middle,
            egui::Id::new("editor-overlay"),
        ))
        .with_clip_rect(viewport_rect);

    if doc.active_board.view == SceneView::Scene {
        draw_3d_overlays(&painter, viewport_rect, overlay, data);
        return;
    }
    if data.map2d_editing_layer_id.is_some() {
        return;
    }

    let settings = &doc.active_board.settings;
    let artboard_rect = Rect::from_min_size(
        pos2(
            viewport_rect.left() + transform.origin_x,
            viewport_rect.top() + transform.origin_y,
        ),
        vec2(
            settings.width_px * transform.scale_x,
            settings.height_px * transform.scale_y,
        ),
    );

    // 1. Hovered unlocked layer outline.
    if let Some(hovered_id) = &overlay.hovered_id
        && !doc.selected_ids.iter().any(|id| id == hovered_id)
        && let Some(layer) = doc.active_board.layers.iter().find(|l| &l.id == hovered_id)
        && !digitaltwin_scene::is_layer_effectively_hidden(layer, &doc.active_board.layers)
        && !layer.locked
    {
        let local = layer_rect_on_board(layer, settings.width_px, settings.height_px);
        let vp_rect = Rect::from_min_size(
            pos2(
                artboard_rect.left() + local.x * transform.scale_x,
                artboard_rect.top() + local.y * transform.scale_y,
            ),
            vec2(local.w * transform.scale_x, local.h * transform.scale_y),
        );
        let bar_rect_vp = whaletwin_drag_bar_rect_viewport(local, transform);
        let hovered_bar = overlay.hovered_drag_bar_id.as_deref() == Some(layer.id.as_str());
        if layer.is_whaletwin() && !layer.widget_config.mouse_through {
            draw_whaletwin_drag_bar(
                &painter,
                viewport_rect,
                vp_rect,
                bar_rect_vp,
                layer.style.rotation_deg,
                false,
                hovered_bar,
            );
        }
        draw_rotated_box(
            &painter,
            vp_rect,
            layer.style.rotation_deg,
            Stroke::new(1.0, PRIMARY_BLUE.gamma_multiply(0.55)),
        );
    }

    // 3. Selected layer outline(s) + 8 resize handles + HUD.
    let single_selection = doc.selected_ids.len() == 1;
    let mut hud_anchor: Option<Pos2> = None;

    for id in &doc.selected_ids {
        let Some(layer) = doc.active_board.layers.iter().find(|l| &l.id == id) else {
            continue;
        };
        if digitaltwin_scene::is_layer_effectively_hidden(layer, &doc.active_board.layers) {
            continue;
        }
        let local = layer_rect_on_board(layer, settings.width_px, settings.height_px);
        let vp_rect = Rect::from_min_size(
            pos2(
                artboard_rect.left() + local.x * transform.scale_x,
                artboard_rect.top() + local.y * transform.scale_y,
            ),
            vec2(local.w * transform.scale_x, local.h * transform.scale_y),
        );
        hud_anchor = Some(pos2(vp_rect.center().x, vp_rect.bottom()));

        let stroke_col = if layer.locked {
            LOCKED_AMBER
        } else {
            PRIMARY_BLUE
        };
        if !layer.locked && !layer.widget_config.mouse_through && layer.is_whaletwin() {
            let bar_rect_vp = whaletwin_drag_bar_rect_viewport(local, transform);
            let hovered_bar = overlay.hovered_drag_bar_id.as_deref() == Some(layer.id.as_str());
            draw_whaletwin_drag_bar(
                &painter,
                viewport_rect,
                vp_rect,
                bar_rect_vp,
                layer.style.rotation_deg,
                true,
                hovered_bar,
            );
        }
        draw_rotated_box(
            &painter,
            vp_rect,
            layer.style.rotation_deg,
            Stroke::new(1.5, stroke_col),
        );

        if layer.locked {
            let badge =
                Rect::from_min_size(pos2(vp_rect.left(), vp_rect.top() - 18.0), vec2(44.0, 16.0));
            painter.rect_filled(badge, 2.0, Color32::from_rgb(0x1e, 0x1e, 0x1e));
            painter.rect_stroke(
                badge,
                2.0,
                Stroke::new(1.0, LOCKED_AMBER),
                StrokeKind::Inside,
            );
            painter.text(
                badge.center(),
                Align2::CENTER_CENTER,
                "已锁定",
                FontId::proportional(10.0),
                LOCKED_AMBER,
            );
        } else if single_selection {
            let cx = vp_rect.center().x;
            let cy = vp_rect.center().y;
            let rad = layer.style.rotation_deg.to_radians();
            for handle in ResizeHandle::ALL {
                let [nx, ny] = handle.normalized_anchor();
                let lx = vp_rect.left() + vp_rect.width() * nx;
                let ly = vp_rect.top() + vp_rect.height() * ny;
                let [hx, hy] = rotate_point_around(lx, ly, cx, cy, rad);
                let h_rect = Rect::from_center_size(pos2(hx, hy), vec2(7.0, 7.0));
                let active = overlay.active_handle == Some(handle);
                painter.rect_filled(
                    h_rect,
                    CornerRadius::ZERO,
                    if active {
                        PRIMARY_BLUE
                    } else {
                        Color32::from_rgb(0x13, 0x14, 0x15)
                    },
                );
                painter.rect_stroke(
                    h_rect,
                    CornerRadius::ZERO,
                    Stroke::new(1.2, PRIMARY_BLUE),
                    StrokeKind::Outside,
                );
            }

            let has_children = doc
                .active_board
                .layers
                .iter()
                .any(|child| child.parent_id.as_deref() == Some(layer.id.as_str()));
            let is_dragging = overlay.hud_text.is_some()
                || overlay.active_handle.is_some()
                || overlay.marquee_rect.is_some();
            let is_board_group = layer.preset_id.as_deref() == Some("board-group-panel");
            if has_children && (is_board_group || vp_rect.width() >= 240.0) && !is_dragging {
                draw_container_drill_hint(&painter, viewport_rect, vp_rect, is_board_group);
            }
        }
    }

    // 4. Multi-selection marquee rectangle.
    if let Some(marquee) = overlay.marquee_rect {
        painter.rect_filled(
            marquee,
            CornerRadius::ZERO,
            PRIMARY_BLUE.gamma_multiply(0.14),
        );
        painter.rect_stroke(
            marquee,
            CornerRadius::ZERO,
            Stroke::new(1.0, PRIMARY_BLUE),
            StrokeKind::Inside,
        );
    }

    // 5. ShanHaiBi-style smart red alignment guides on top of outlines & handles.
    for guide in &overlay.snap_guides {
        let stroke = Stroke::new(1.0, SNAP_GUIDE_RED);
        match guide.axis {
            SnapAxis::X => {
                let x = artboard_rect.left() + guide.position_px * transform.scale_x;
                let y0 = artboard_rect.top() + guide.start_px * transform.scale_y;
                let y1 = artboard_rect.top() + guide.end_px * transform.scale_y;
                painter.line_segment([pos2(x, y0), pos2(x, y1)], stroke);
            }
            SnapAxis::Y => {
                let y = artboard_rect.top() + guide.position_px * transform.scale_y;
                let x0 = artboard_rect.left() + guide.start_px * transform.scale_x;
                let x1 = artboard_rect.left() + guide.end_px * transform.scale_x;
                painter.line_segment([pos2(x0, y), pos2(x1, y)], stroke);
            }
        }
    }

    // 6. Gray dashed distance measurement lines + coral distance pill badges.
    let mut dist_pill_rects: Vec<Rect> = Vec::new();
    for dist in &overlay.snap_distance_lines {
        let span_px = (dist.end_px - dist.start_px).abs();
        if span_px < 1.0 {
            continue;
        }
        let label = format!("{:.0}", span_px.round());
        let galley = painter.layout_no_wrap(label, FontId::proportional(10.5), Color32::WHITE);
        let pill_w = (galley.size().x + 10.0).max(18.0);
        let pill_h = 14.0;
        let dashed_stroke = Stroke::new(1.0, DIST_LINE_GRAY);

        let pill_center = match dist.axis {
            SnapAxis::X => {
                let x0 = artboard_rect.left() + dist.start_px * transform.scale_x;
                let x1 = artboard_rect.left() + dist.end_px * transform.scale_x;
                let y = artboard_rect.top() + dist.perp_px * transform.scale_y;
                draw_dashed_line(&painter, pos2(x0, y), pos2(x1, y), 3.0, 3.0, dashed_stroke);
                pos2((x0 + x1) * 0.5, y - 4.0 - pill_h * 0.5)
            }
            SnapAxis::Y => {
                let x = artboard_rect.left() + dist.perp_px * transform.scale_x;
                let y0 = artboard_rect.top() + dist.start_px * transform.scale_y;
                let y1 = artboard_rect.top() + dist.end_px * transform.scale_y;
                draw_dashed_line(&painter, pos2(x, y0), pos2(x, y1), 3.0, 3.0, dashed_stroke);
                pos2(x - 4.0 - pill_w * 0.5, (y0 + y1) * 0.5)
            }
        };
        let min_cx = viewport_rect.left() + pill_w * 0.5 + 2.0;
        let max_cx = (viewport_rect.right() - pill_w * 0.5 - 2.0).max(min_cx);
        let min_cy = viewport_rect.top() + pill_h * 0.5 + 2.0;
        let max_cy = (viewport_rect.bottom() - pill_h * 0.5 - 2.0).max(min_cy);
        let pill_rect = Rect::from_center_size(
            pos2(
                pill_center.x.clamp(min_cx, max_cx),
                pill_center.y.clamp(min_cy, max_cy),
            ),
            vec2(pill_w, pill_h),
        );
        painter.rect_filled(pill_rect, CornerRadius::same(7), DIST_BADGE_CORAL);
        dist_pill_rects.push(pill_rect);
        painter.galley(
            pos2(
                pill_rect.center().x - galley.size().x * 0.5,
                pill_rect.center().y - galley.size().y * 0.5,
            ),
            galley,
            Color32::WHITE,
        );
    }

    // 7. Coral coordinate/size drag HUD centered below the active widget.
    let resolved_hud_anchor = overlay
        .hud_rect
        .map(|r| {
            pos2(
                artboard_rect.left() + r.center_x() * transform.scale_x,
                artboard_rect.top() + r.bottom() * transform.scale_y,
            )
        })
        .or(hud_anchor);
    if let (Some(text), Some(anchor)) = (&overlay.hud_text, resolved_hud_anchor) {
        let galley =
            painter.layout_no_wrap(text.clone(), FontId::proportional(12.0), Color32::WHITE);
        let box_w = galley.size().x + 12.0;
        let box_h = 24.0;
        let min_x = viewport_rect.left() + 4.0;
        let max_x = (viewport_rect.right() - box_w - 4.0).max(min_x);
        let min_y = viewport_rect.top() + 4.0;
        let max_y = (viewport_rect.bottom() - box_h - 4.0).max(min_y);
        let default_x = (anchor.x - box_w * 0.5).clamp(min_x, max_x);
        let default_y = (anchor.y + 5.0).clamp(min_y, max_y);
        let mut box_rect = Rect::from_min_size(pos2(default_x, default_y), vec2(box_w, box_h));
        let colliding: Vec<Rect> = dist_pill_rects
            .iter()
            .copied()
            .filter(|pill| box_rect.intersects(pill.expand(2.0)))
            .collect();
        if !colliding.is_empty() {
            let max_bottom = colliding
                .iter()
                .map(Rect::bottom)
                .fold(f32::NEG_INFINITY, f32::max);
            let pushed_y = max_bottom + 4.0;
            if pushed_y + box_h <= viewport_rect.bottom() - 4.0 {
                box_rect = Rect::from_min_size(pos2(default_x, pushed_y), vec2(box_w, box_h));
            } else {
                let max_right = colliding
                    .iter()
                    .map(Rect::right)
                    .fold(f32::NEG_INFINITY, f32::max);
                let min_left = colliding
                    .iter()
                    .map(Rect::left)
                    .fold(f32::INFINITY, f32::min);
                let right_x = max_right + 6.0;
                let alt_x = if right_x + box_w <= viewport_rect.right() - 4.0 {
                    right_x
                } else {
                    (min_left - box_w - 6.0).clamp(min_x, max_x)
                };
                box_rect = Rect::from_min_size(pos2(alt_x, default_y), vec2(box_w, box_h));
            }
        }
        painter.rect_filled(box_rect, CornerRadius::same(3), DIST_BADGE_CORAL);
        painter.galley(
            pos2(
                box_rect.left() + 6.0,
                box_rect.center().y - galley.size().y * 0.5,
            ),
            galley,
            Color32::WHITE,
        );
    }
}

fn draw_dashed_line(
    painter: &Painter,
    p0: Pos2,
    p1: Pos2,
    dash_len: f32,
    gap_len: f32,
    stroke: Stroke,
) {
    let delta = p1 - p0;
    let total_len = delta.length();
    if total_len < 0.5 {
        return;
    }
    let dir = delta / total_len;
    let step = (dash_len + gap_len).max(1.0);
    let mut dist = 0.0;
    while dist < total_len {
        let seg_end = (dist + dash_len).min(total_len);
        painter.line_segment([p0 + dir * dist, p0 + dir * seg_end], stroke);
        dist += step;
    }
}

fn draw_container_drill_hint(
    painter: &Painter,
    viewport_rect: Rect,
    vp_rect: Rect,
    is_board_group: bool,
) {
    let hint_text = if is_board_group {
        "双击/按住ctrl点击可选中分组内部组件"
    } else {
        "双击/按住Ctrl点击可选中分组内部组件"
    };
    let text_color = Color32::from_rgba_unmultiplied(235, 245, 255, 235);
    let galley =
        painter.layout_no_wrap(hint_text.to_owned(), FontId::proportional(11.0), text_color);
    let pill_size = galley.size() + vec2(16.0, 8.0);
    if (!is_board_group && pill_size.x > vp_rect.width() - 12.0)
        || viewport_rect.height() < pill_size.y + 8.0
    {
        return;
    }
    let min_y = viewport_rect.top() + 4.0;
    let max_y = (viewport_rect.bottom() - pill_size.y - 4.0).max(min_y);
    let above_y = vp_rect.top() - pill_size.y - 6.0;
    // Prefer sitting above the container; full-artboard containers lack top headroom, so use bottom margin instead of covering top headers.
    let pill_y = if above_y >= min_y {
        above_y.min(max_y)
    } else {
        (vp_rect.bottom() - pill_size.y - 8.0).clamp(min_y, max_y)
    };
    let min_x = viewport_rect.left() + 4.0;
    let max_x = (viewport_rect.right() - pill_size.x - 4.0).max(min_x);
    let pill_x = (vp_rect.center().x - pill_size.x * 0.5).clamp(min_x, max_x);
    let pill_rect = Rect::from_min_size(pos2(pill_x, pill_y), pill_size);
    painter.rect_filled(
        pill_rect,
        4.0,
        Color32::from_rgba_unmultiplied(15, 23, 38, 205),
    );
    painter.rect_stroke(
        pill_rect,
        4.0,
        Stroke::new(1.0, PRIMARY_BLUE.gamma_multiply(0.55)),
        StrokeKind::Inside,
    );
    painter.galley(pill_rect.min + vec2(8.0, 4.0), galley, text_color);
}

fn draw_rotated_box(painter: &Painter, rect: Rect, rotation_deg: f32, stroke: Stroke) {
    if rotation_deg.abs() <= 0.01 {
        painter.rect_stroke(rect, CornerRadius::ZERO, stroke, StrokeKind::Inside);
        return;
    }
    let rad = rotation_deg.to_radians();
    let c = rect.center();
    let corners = [
        rect.left_top(),
        rect.right_top(),
        rect.right_bottom(),
        rect.left_bottom(),
    ]
    .map(|p| {
        let [rx, ry] = rotate_point_around(p.x, p.y, c.x, c.y, rad);
        pos2(rx, ry)
    });
    painter.add(Shape::Path(PathShape::closed_line(
        corners.to_vec(),
        stroke,
    )));
}

/// Draws Shanhaibi's `.b2widget-drag > .drag-bar` directly above an embedded `whaletwin` layer.
fn draw_whaletwin_drag_bar(
    painter: &Painter,
    viewport_rect: Rect,
    vp_rect: Rect,
    bar_rect_vp: Rect2D,
    rotation_deg: f32,
    active: bool,
    hovered: bool,
) {
    let bar_rect = Rect::from_min_size(
        pos2(
            viewport_rect.left() + bar_rect_vp.x,
            viewport_rect.top() + bar_rect_vp.y,
        ),
        vec2(bar_rect_vp.w, bar_rect_vp.h),
    );
    if bar_rect.width() < 8.0 || bar_rect.height() < 4.0 {
        return;
    }
    let fill = if hovered {
        Color32::from_rgba_unmultiplied(52, 56, 68, 238)
    } else {
        Color32::from_rgba_unmultiplied(36, 39, 46, 185)
    };
    let border_col = if active || hovered {
        PRIMARY_BLUE.gamma_multiply(0.75)
    } else {
        Color32::from_rgba_unmultiplied(96, 102, 118, 175)
    };
    let border = Stroke::new(1.0, border_col);
    let dot_color = Color32::from_rgba_unmultiplied(226, 232, 240, if hovered { 235 } else { 195 });
    let rad = rotation_deg.to_radians();

    if rotation_deg.abs() <= 0.01 {
        let clipped = bar_rect.intersect(viewport_rect);
        if !clipped.is_positive() {
            return;
        }
        painter.rect_filled(bar_rect, CornerRadius::ZERO, fill);
        let stripe_painter = painter.with_clip_rect(clipped);
        let stripe_col =
            Color32::from_rgba_unmultiplied(255, 255, 255, if hovered { 28 } else { 18 });
        let stripe_stroke = Stroke::new(2.0, stripe_col);
        let h = bar_rect.height();
        let mut x = bar_rect.left() - h;
        while x < bar_rect.right() + h {
            stripe_painter.line_segment(
                [pos2(x, bar_rect.bottom()), pos2(x + h, bar_rect.top())],
                stripe_stroke,
            );
            x += 14.0;
        }
        painter.rect_stroke(bar_rect, CornerRadius::ZERO, border, StrokeKind::Inside);
    } else {
        let c = vp_rect.center();
        let corners = [
            bar_rect.left_top(),
            bar_rect.right_top(),
            bar_rect.right_bottom(),
            bar_rect.left_bottom(),
        ]
        .map(|p| {
            let [rx, ry] = rotate_point_around(p.x, p.y, c.x, c.y, rad);
            pos2(rx, ry)
        });
        painter.add(Shape::Path(PathShape::convex_polygon(
            corners.to_vec(),
            fill,
            border,
        )));
    }

    // Two 3x2 grip dot clusters centered in the bar (matching Shanhaibi's dual drag icons).
    if bar_rect.width() >= 48.0 {
        let vp_c = vp_rect.center();
        let bar_c = bar_rect.center();
        let cluster_offsets = [-10.0_f32, 10.0_f32];
        for cluster_dx in cluster_offsets {
            for row in [-2.2_f32, 2.2_f32] {
                for col in [-4.5_f32, 0.0_f32, 4.5_f32] {
                    let px = bar_c.x + cluster_dx + col;
                    let py = bar_c.y + row;
                    let pos = if rotation_deg.abs() <= 0.01 {
                        pos2(px, py)
                    } else {
                        let [rx, ry] = rotate_point_around(px, py, vp_c.x, vp_c.y, rad);
                        pos2(rx, ry)
                    };
                    if viewport_rect.contains(pos) {
                        painter.circle_filled(pos, 1.1, dot_color);
                    }
                }
            }
        }
    }
}

fn draw_3d_overlays(
    painter: &Painter,
    viewport_rect: Rect,
    overlay: &EditorOverlayState,
    data: &RenderContextData<'_>,
) {
    // 1. Interactive 3D Transform Gizmo (Translate / Rotate / Scale).
    if let Some(gizmo) = data.projected_3d_gizmo {
        draw_3d_gizmo(painter, gizmo, data.pointer);
    }

    // 2. Top-right 3D Orientation Axis Gizmo (`显示小坐标`).
    if let Some(hud) = data.hud_3d {
        crate::hud3d::draw_3d_hud(painter, viewport_rect, &hud);
    }

    // 3. Live numeric transform HUD pill during active 3D drag/rotate/scale.
    if let Some(text) = &overlay.hud_text {
        let anchor = data
            .pointer
            .map(|p| pos2(p.x + 18.0, p.y + 20.0))
            .or_else(|| {
                data.projected_3d_gizmo
                    .map(|g| pos2(g.origin.x, g.origin.y + 28.0))
            })
            .unwrap_or_else(|| pos2(viewport_rect.center().x, viewport_rect.top() + 56.0));
        let galley = painter.layout_no_wrap(text.clone(), FontId::monospace(11.0), Color32::WHITE);
        let size = galley.size() + vec2(14.0, 8.0);
        let min_x = viewport_rect.left() + 12.0;
        let x = anchor
            .x
            .clamp(min_x, (viewport_rect.right() - size.x - 12.0).max(min_x));
        let min_y = viewport_rect.top() + 44.0;
        let y = anchor
            .y
            .clamp(min_y, (viewport_rect.bottom() - size.y - 36.0).max(min_y));
        let box_rect = Rect::from_min_size(pos2(x, y), size);
        let is_snapped = data
            .projected_3d_gizmo
            .is_some_and(|g| g.snap || !g.snap_guide_lines.is_empty());
        let border_col = if is_snapped {
            Color32::from_rgb(56, 189, 248)
        } else {
            GIZMO_BOX_AMBER.gamma_multiply(0.85)
        };
        painter.rect_filled(
            box_rect,
            4.0,
            Color32::from_rgba_unmultiplied(20, 24, 31, 240),
        );
        painter.rect_stroke(
            box_rect,
            4.0,
            Stroke::new(1.0, border_col),
            StrokeKind::Inside,
        );
        painter.galley(box_rect.min + vec2(7.0, 4.0), galley, Color32::WHITE);
    }
}

fn draw_3d_gizmo(painter: &Painter, gizmo: &Projected3DGizmo, pointer: Option<Pos2>) {
    const AXIS_COLORS: [Color32; 3] = [GIZMO_X_RED, GIZMO_Y_GREEN, GIZMO_Z_BLUE];
    const AXIS_HANDLES: [GizmoHandle; 3] =
        [GizmoHandle::AxisX, GizmoHandle::AxisY, GizmoHandle::AxisZ];
    const PLANE_HANDLES: [GizmoHandle; 3] = [
        GizmoHandle::PlaneXY,
        GizmoHandle::PlaneXZ,
        GizmoHandle::PlaneYZ,
    ];
    let plane_colors: [Color32; 3] = [GIZMO_Z_BLUE, GIZMO_Y_GREEN, GIZMO_X_RED];

    let active = gizmo.active;
    let hovered = gizmo.hovered;
    let origin = gizmo.origin;

    // Subtle clipped axis/plane helper lines during active axis or plane drag.
    if !gizmo.active_guide_lines.is_empty() {
        for &([g0, g1], axis_idx) in &gizmo.active_guide_lines {
            let guide_col = AXIS_COLORS
                .get(usize::from(axis_idx))
                .copied()
                .unwrap_or(GIZMO_HIGHLIGHT);
            painter.line_segment([g0, g1], Stroke::new(1.25, guide_col.gamma_multiply(0.62)));
        }
    } else if let Some([g0, g1]) = gizmo.active_guide_line {
        let guide_col = match active {
            Some(GizmoHandle::AxisX) => GIZMO_X_RED,
            Some(GizmoHandle::AxisY) => GIZMO_Y_GREEN,
            Some(GizmoHandle::AxisZ) => GIZMO_Z_BLUE,
            _ => GIZMO_HIGHLIGHT,
        };
        painter.line_segment([g0, g1], Stroke::new(1.25, guide_col.gamma_multiply(0.62)));
    }

    // Vertical ground-drop elevation guide line (Y -> 0) during elevated/submerged translate drag.
    if let Some(([d0, d1], ground_pt)) = gizmo.ground_drop_line {
        let drop_col = Color32::from_rgba_unmultiplied(77, 163, 255, 200);
        let delta = d1 - d0;
        let len = delta.length();
        if len > 2.0 {
            let dir = delta / len;
            let dash = 5.0_f32;
            let gap = 4.0_f32;
            let mut cur = 0.0_f32;
            while cur < len {
                let end = (cur + dash).min(len);
                painter.line_segment([d0 + dir * cur, d0 + dir * end], Stroke::new(1.2, drop_col));
                cur += dash + gap;
            }
        }
        let r = 4.0_f32;
        let cross_stroke = Stroke::new(1.2, drop_col);
        painter.line_segment(
            [
                pos2(ground_pt.x - r, ground_pt.y),
                pos2(ground_pt.x + r, ground_pt.y),
            ],
            cross_stroke,
        );
        painter.line_segment(
            [
                pos2(ground_pt.x, ground_pt.y - r),
                pos2(ground_pt.x, ground_pt.y + r),
            ],
            cross_stroke,
        );
        painter.circle_stroke(ground_pt, 3.0, Stroke::new(1.0, drop_col));
        if let Some((label_pos, ref label_text)) = gizmo.ground_drop_label {
            let galley =
                painter.layout_no_wrap(label_text.clone(), FontId::monospace(10.0), Color32::WHITE);
            let pill_size = galley.size() + vec2(8.0, 4.0);
            let pill_rect = Rect::from_min_size(label_pos, pill_size);
            painter.rect_filled(
                pill_rect,
                3.0,
                Color32::from_rgba_unmultiplied(15, 23, 42, 220),
            );
            painter.rect_stroke(
                pill_rect,
                3.0,
                Stroke::new(1.0, Color32::from_rgb(56, 189, 248)),
                StrokeKind::Inside,
            );
            painter.galley(pill_rect.min + vec2(4.0, 2.0), galley, Color32::WHITE);
        }
    }

    // 3D magnetic object/edge/center/ground alignment snap guide lines.
    for &([s0, s1], _axis_idx, is_ground) in &gizmo.snap_guide_lines {
        let snap_col = if is_ground {
            Color32::from_rgba_unmultiplied(52, 211, 153, 235)
        } else {
            Color32::from_rgba_unmultiplied(56, 232, 255, 235)
        };
        let delta = s1 - s0;
        let len = delta.length();
        if len > 2.0 {
            let dir = delta / len;
            let dash = 6.0_f32;
            let gap = 4.0_f32;
            let mut cur = 0.0_f32;
            while cur < len {
                let end = (cur + dash).min(len);
                painter.line_segment([s0 + dir * cur, s0 + dir * end], Stroke::new(1.5, snap_col));
                cur += dash + gap;
            }
        }
        for ep in [s0, s1] {
            if is_ground {
                let d = 3.5_f32;
                let diamond = vec![
                    pos2(ep.x, ep.y - d),
                    pos2(ep.x + d, ep.y),
                    pos2(ep.x, ep.y + d),
                    pos2(ep.x - d, ep.y),
                ];
                painter.add(Shape::Path(PathShape::convex_polygon(
                    diamond,
                    snap_col,
                    Stroke::NONE,
                )));
            } else {
                painter.circle_filled(ep, 3.0, snap_col);
            }
        }
    }

    match gizmo.mode {
        GizmoMode::Orbit => {}
        GizmoMode::Translate => {
            if active == Some(GizmoHandle::RotateY) {
                draw_active_rotate_ring(painter, gizmo, GizmoHandle::RotateY, &AXIS_COLORS);
            } else {
                // 1. Camera-facing translucent plane squares (Shanhaibi `Km0`).
                for (idx, handle) in PLANE_HANDLES.into_iter().enumerate() {
                    let Some(quad) = gizmo.planes[idx] else {
                        continue;
                    };
                    if quad_screen_area(&quad) < 16.0 {
                        continue;
                    }
                    let is_active = active == Some(handle);
                    let is_hovered = hovered == Some(handle);
                    let dimmed = active.is_some() && !is_active;
                    let base = plane_colors[idx];
                    let fill_alpha = if is_active || is_hovered {
                        225
                    } else if dimmed {
                        50
                    } else {
                        135
                    };
                    let fill =
                        Color32::from_rgba_unmultiplied(base.r(), base.g(), base.b(), fill_alpha);
                    let border = if is_active || is_hovered {
                        Stroke::new(1.4, GIZMO_HIGHLIGHT)
                    } else {
                        Stroke::NONE
                    };
                    painter.add(Shape::Path(PathShape::convex_polygon(
                        quad.to_vec(),
                        fill,
                        border,
                    )));
                }

                // 2. Embedded green Y-axis curved rotation arc (`Km0::circleGizmo`).
                let y_rot = &gizmo.rotate_arcs[1];
                if y_rot.len() >= 2 {
                    let is_hovered = hovered == Some(GizmoHandle::RotateY);
                    let dimmed = active.is_some();
                    let col = if is_hovered {
                        Color32::from_rgba_unmultiplied(
                            GIZMO_Y_GREEN.r(),
                            GIZMO_Y_GREEN.g(),
                            GIZMO_Y_GREEN.b(),
                            255,
                        )
                    } else if dimmed {
                        Color32::from_rgba_unmultiplied(
                            GIZMO_Y_GREEN.r(),
                            GIZMO_Y_GREEN.g(),
                            GIZMO_Y_GREEN.b(),
                            60,
                        )
                    } else {
                        Color32::from_rgba_unmultiplied(
                            GIZMO_Y_GREEN.r(),
                            GIZMO_Y_GREEN.g(),
                            GIZMO_Y_GREEN.b(),
                            185,
                        )
                    };
                    draw_curved_arc_with_arrows(
                        painter,
                        y_rot,
                        col,
                        if is_hovered { 5.0 } else { 3.8 },
                        if is_hovered { 11.5 } else { 9.5 },
                        if is_hovered { 11.5 } else { 9.5 },
                    );
                }

                // 3. Single-direction camera-facing flat arrows (`AxisX`, `AxisY`, `AxisZ`).
                for (idx, handle) in AXIS_HANDLES.into_iter().enumerate() {
                    let Some(tip) = gizmo.axis_tips[idx] else {
                        continue;
                    };
                    let start = gizmo.axis_starts[idx].unwrap_or_else(|| origin.lerp(tip, 0.28));
                    let is_active = active == Some(handle);
                    let is_hovered = hovered == Some(handle);
                    let dimmed = active.is_some() && !is_active;
                    draw_flat_axis_arrow(
                        painter,
                        origin,
                        start,
                        tip,
                        AXIS_COLORS[idx],
                        is_active || is_hovered,
                        dimmed,
                    );
                }

                // Yellow center point matching Shanhaibi `_createCenterPoint`.
                draw_center_dot(painter, origin, GIZMO_CENTER_YELLOW);
            }
        }
        GizmoMode::Rotate => {
            if let Some(active_handle) = active.filter(|h| h.rotate_axis().is_some()) {
                draw_active_rotate_ring(painter, gizmo, active_handle, &AXIS_COLORS);
            } else {
                const ROTATE_SPECS: [(usize, GizmoHandle); 3] = [
                    (0, GizmoHandle::RotateX),
                    (2, GizmoHandle::RotateZ),
                    (1, GizmoHandle::RotateY),
                ];
                for (idx, handle) in ROTATE_SPECS {
                    let arc = &gizmo.rotate_arcs[idx];
                    if arc.len() < 2 {
                        continue;
                    }
                    let is_hovered = hovered == Some(handle);
                    let base = AXIS_COLORS[idx];
                    let alpha = if is_hovered { 255 } else { 185 };
                    let col = Color32::from_rgba_unmultiplied(base.r(), base.g(), base.b(), alpha);
                    draw_curved_arc_with_arrows(
                        painter,
                        arc,
                        col,
                        if is_hovered { 5.2 } else { 4.0 },
                        if is_hovered { 12.0 } else { 10.0 },
                        if is_hovered { 12.0 } else { 10.0 },
                    );
                }
                draw_center_dot(painter, origin, GIZMO_CENTER_YELLOW);
            }
        }
        GizmoMode::Scale => {
            let single_axis_active = matches!(
                active,
                Some(GizmoHandle::AxisX | GizmoHandle::AxisY | GizmoHandle::AxisZ)
            );
            for (idx, handle) in AXIS_HANDLES.into_iter().enumerate() {
                if single_axis_active && active != Some(handle) {
                    continue;
                }
                let is_active = active == Some(handle) || active == Some(GizmoHandle::ScaleUniform);
                let is_hovered = hovered == Some(handle);
                if let Some(tip) = gizmo.axis_tips[idx] {
                    let start = gizmo.axis_starts[idx].unwrap_or_else(|| origin.lerp(tip, 0.28));
                    draw_flat_axis_arrow(
                        painter,
                        origin,
                        start,
                        tip,
                        AXIS_COLORS[idx],
                        is_active || is_hovered,
                        false,
                    );
                }
                if let Some(neg_tip) = gizmo.neg_tips[idx] {
                    let neg_start = origin.lerp(neg_tip, 0.35);
                    draw_flat_axis_arrow(
                        painter,
                        origin,
                        neg_start,
                        neg_tip,
                        AXIS_COLORS[idx],
                        is_active || is_hovered,
                        false,
                    );
                }
            }

            let center_hi = active == Some(GizmoHandle::ScaleUniform)
                || hovered == Some(GizmoHandle::ScaleUniform);
            draw_center_dot(
                painter,
                origin,
                if center_hi {
                    GIZMO_HIGHLIGHT
                } else {
                    GIZMO_CENTER_YELLOW
                },
            );
        }
    }

    // Hover handle tooltip when not actively dragging.
    if active.is_none()
        && let (Some(h), Some(ptr)) = (hovered, pointer)
    {
        let galley = painter.layout_no_wrap(
            h.label().to_owned(),
            FontId::proportional(10.5),
            Color32::WHITE,
        );
        let box_rect = Rect::from_min_size(
            pos2(ptr.x + 12.0, ptr.y - 22.0),
            galley.size() + vec2(10.0, 4.0),
        );
        painter.rect_filled(
            box_rect,
            3.0,
            Color32::from_rgba_unmultiplied(18, 22, 28, 225),
        );
        painter.rect_stroke(
            box_rect,
            3.0,
            Stroke::new(1.0, GIZMO_HIGHLIGHT.gamma_multiply(0.8)),
            StrokeKind::Inside,
        );
        painter.galley(box_rect.min + vec2(5.0, 2.0), galley, Color32::WHITE);
    }
}

fn draw_active_rotate_ring(
    painter: &Painter,
    gizmo: &Projected3DGizmo,
    handle: GizmoHandle,
    axis_colors: &[Color32; 3],
) {
    let axis_idx = handle.rotate_axis().unwrap_or(1);
    let base_col = axis_colors[axis_idx];
    let origin = gizmo.origin;

    if gizmo.rotate_arc.len() >= 3 {
        let mut wedge = Vec::with_capacity(gizmo.rotate_arc.len() + 1);
        wedge.push(origin);
        wedge.extend_from_slice(&gizmo.rotate_arc);
        painter.add(Shape::Path(PathShape::convex_polygon(
            wedge,
            GIZMO_HIGHLIGHT.gamma_multiply(0.24),
            Stroke::NONE,
        )));
        painter.line_segment(
            [origin, gizmo.rotate_arc[0]],
            Stroke::new(1.4, base_col.gamma_multiply(0.85)),
        );
        if let Some(&last) = gizmo.rotate_arc.last() {
            painter.line_segment([origin, last], Stroke::new(1.8, GIZMO_HIGHLIGHT));
        }
    }

    let ring = &gizmo.rotate_rings[axis_idx];
    if ring.len() >= 8 {
        let ring_col =
            Color32::from_rgba_unmultiplied(base_col.r(), base_col.g(), base_col.b(), 150);
        painter.add(Shape::Path(PathShape::closed_line(
            ring.clone(),
            Stroke::new(4.8, ring_col),
        )));
    }
    let tick_col = Color32::from_rgba_unmultiplied(255, 255, 255, 230);
    for &[a, b] in &gizmo.rotate_ticks {
        painter.line_segment([a, b], Stroke::new(1.8, tick_col));
    }
    draw_center_dot(painter, origin, GIZMO_CENTER_YELLOW);
}

fn draw_center_dot(painter: &Painter, origin: Pos2, fill: Color32) {
    painter.circle_filled(origin, 3.4, fill);
    painter.circle_stroke(origin, 3.4, Stroke::new(1.0, Color32::from_rgb(20, 22, 26)));
}

fn draw_flat_axis_arrow(
    painter: &Painter,
    origin: Pos2,
    start: Pos2,
    tip: Pos2,
    color: Color32,
    hi: bool,
    dimmed: bool,
) {
    let white_alpha = if dimmed { 70 } else { 235 };
    painter.line_segment(
        [origin, start],
        Stroke::new(
            1.4,
            Color32::from_rgba_unmultiplied(248, 250, 252, white_alpha),
        ),
    );
    let dir = tip - start;
    let dist = dir.length();
    if dist < 2.0 {
        return;
    }
    let u = dir / dist;
    let head_len = (if hi { 17.5_f32 } else { 16.0_f32 }).min(dist * 0.65);
    let head_w = if hi { 18.5 } else { 16.5 };
    let shaft_w = if hi { 7.6 } else { 6.4 };
    let alpha = if hi {
        255
    } else if dimmed {
        65
    } else {
        225
    };
    let col = Color32::from_rgba_unmultiplied(color.r(), color.g(), color.b(), alpha);
    let base = tip - u * head_len;
    if (base - start).length() > 0.5 {
        painter.line_segment([start, base], Stroke::new(shaft_w, col));
    }
    draw_arrowhead(painter, start, tip, col, head_len, head_w);
}

fn draw_curved_arc_with_arrows(
    painter: &Painter,
    pts: &[Pos2],
    color: Color32,
    width: f32,
    arrow_len: f32,
    arrow_w: f32,
) {
    if pts.len() < 2 {
        return;
    }
    painter.add(Shape::Path(PathShape::line(
        pts.to_vec(),
        Stroke::new(width, color),
    )));
    draw_arrowhead(painter, pts[1], pts[0], color, arrow_len, arrow_w);
    draw_arrowhead(
        painter,
        pts[pts.len() - 2],
        pts[pts.len() - 1],
        color,
        arrow_len,
        arrow_w,
    );
}

fn draw_arrowhead(
    painter: &Painter,
    from: Pos2,
    tip: Pos2,
    color: Color32,
    length: f32,
    width: f32,
) {
    let dir = tip - from;
    let dist = dir.length();
    if dist < 2.0 {
        painter.circle_filled(tip, width * 0.42, color);
        return;
    }
    let u = dir / dist;
    let perp = vec2(-u.y, u.x);
    let base = tip - u * length;
    let half_w = width * 0.5;
    let tri = vec![tip, base + perp * half_w, base - perp * half_w];
    painter.add(Shape::Path(PathShape::convex_polygon(
        tri,
        color,
        Stroke::NONE,
    )));
}

fn quad_screen_area(q: &[Pos2; 4]) -> f32 {
    let mut sum = 0.0_f32;
    for i in 0..4 {
        let a = q[i];
        let b = q[(i + 1) % 4];
        sum += a.x * b.y - b.x * a.y;
    }
    0.5 * sum.abs()
}

#[cfg(test)]
mod tests {
    use rustc_hash::FxHashMap;

    use digitaltwin_scene::{
        ActiveRole, BoardLayerStack, BoardSettings, CameraPose, CanvasDocument, LayerNode,
        RenderMode, SceneView, WidgetCategory, WidgetConfig, WidgetStyle, ZoomMode,
        compute_artboard_viewport,
    };

    use super::*;

    fn test_layer(id: &str, parent_id: Option<&str>, size_w_world: f32) -> LayerNode {
        LayerNode {
            id: id.into(),
            name: id.into(),
            group_id: Some("grp".into()),
            parent_id: parent_id.map(str::to_owned),
            category: WidgetCategory::Suite,
            preset_id: Some("kit-panel".into()),
            center: [0.0, 0.0, 0.0],
            size: [size_w_world, 1.0, 6.0],
            color: [0.0, 0.5, 1.0],
            hidden: false,
            locked: false,
            style: WidgetStyle::default(),
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        }
    }

    #[test]
    fn draws_container_drill_hint_only_when_single_parent_wide_enough_and_not_dragging() {
        let ctx = egui::Context::default();
        let vp = Rect::from_min_size(Pos2::ZERO, vec2(1280.0, 720.0));
        let mut doc = CanvasDocument {
            mode: RenderMode::Editor,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b1".into(),
                name: "Board".into(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![
                    test_layer("root", None, 12.0),
                    test_layer("child", Some("root"), 2.0),
                ],
                twin_scene_doc: None,
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: vec!["root".into()],
            show_grid: true,
            show_rulers: true,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };
        let transform = compute_artboard_viewport(
            [vp.width(), vp.height()],
            [
                doc.active_board.settings.width_px,
                doc.active_board.settings.height_px,
            ],
            doc.mode,
            doc.active_board.settings.display_mode,
            doc.zoom,
            doc.pan_offset,
        );
        let charts = FxHashMap::default();
        let controls = FxHashMap::default();
        let media = FxHashMap::default();
        let kits = FxHashMap::default();
        let media_runtimes = FxHashMap::default();
        let mut media_views = FxHashMap::default();
        let textures = FxHashMap::default();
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

        let find_hint_y = |doc: &CanvasDocument,
                           overlay: &EditorOverlayState,
                           data: &mut RenderContextData<'_>| {
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(vp),
                ..Default::default()
            });
            draw_editor_overlays(&ctx, doc, vp, transform, overlay, data);
            let mut out = ctx.end_pass();
            out.textures_delta.clear();
            out.shapes.iter().find_map(|s| match &s.shape {
                Shape::Text(t)
                    if t.galley.job.text == "双击/按住Ctrl点击可选中分组内部组件"
                        || t.galley.job.text == "双击/按住ctrl点击可选中分组内部组件" =>
                {
                    Some(t.visual_bounding_rect().center().y)
                }
                _ => None,
            })
        };

        // Sub-container with headroom places the pill above the container box.
        let sub_hint_y = find_hint_y(&doc, &EditorOverlayState::default(), &mut data)
            .expect("sub-container hint must render");
        assert!(sub_hint_y < vp.center().y - 100.0);

        // Full-artboard root lacks top headroom, so the pill falls back to the bottom margin
        // rather than overlapping the top header.
        let mut full_doc = doc.clone();
        full_doc.active_board.layers[0].size = [19.2, 1.0, 10.8];
        let full_hint_y = find_hint_y(&full_doc, &EditorOverlayState::default(), &mut data)
            .expect("full-artboard hint must render");
        assert!(
            full_hint_y > vp.bottom() - 40.0,
            "full-artboard hint y={full_hint_y} should sit near bottom margin of vp={vp:?}"
        );

        let dragging_overlay = EditorOverlayState {
            hud_text: Some("X: 100 Y: 50 px".into()),
            ..EditorOverlayState::default()
        };
        assert!(find_hint_y(&doc, &dragging_overlay, &mut data).is_none());

        doc.selected_ids = vec!["child".into()];
        assert!(find_hint_y(&doc, &EditorOverlayState::default(), &mut data).is_none());

        doc.selected_ids = vec!["root".into()];
        doc.active_board.layers[0].size[0] = 1.0;
        assert!(find_hint_y(&doc, &EditorOverlayState::default(), &mut data).is_none());

        // A real group panel displays the reference hint even at small canvas zoom.
        doc.active_board.layers[0].preset_id = Some("board-group-panel".into());
        assert!(find_hint_y(&doc, &EditorOverlayState::default(), &mut data).is_some());
    }

    #[test]
    fn draws_3d_gizmo_snap_guides_and_ground_drop_label_hud() {
        let ctx = egui::Context::default();
        let vp = Rect::from_min_size(Pos2::ZERO, vec2(1280.0, 720.0));
        let gizmo = Projected3DGizmo {
            mode: GizmoMode::Translate,
            space: digitaltwin_scene::GizmoSpace::Global,
            snap: true,
            origin: pos2(640.0, 300.0),
            axis_starts: [Some(pos2(660.0, 300.0)), Some(pos2(640.0, 280.0)), None],
            axis_tips: [Some(pos2(720.0, 300.0)), Some(pos2(640.0, 220.0)), None],
            neg_tips: [None, None, None],
            planes: [None, None, None],
            rotate_arcs: [Vec::new(), Vec::new(), Vec::new()],
            rotate_rings: [Vec::new(), Vec::new(), Vec::new()],
            rotate_ticks: Vec::new(),
            hovered: None,
            active: Some(GizmoHandle::AxisY),
            rotate_arc: Vec::new(),
            active_guide_line: None,
            active_guide_lines: Vec::new(),
            ground_drop_line: Some(([pos2(640.0, 300.0), pos2(640.0, 420.0)], pos2(640.0, 420.0))),
            snap_guide_lines: vec![
                ([pos2(500.0, 420.0), pos2(640.0, 420.0)], 0, false),
                ([pos2(600.0, 420.0), pos2(680.0, 420.0)], 1, true),
            ],
            ground_drop_label: Some((pos2(648.0, 353.0), "Y +2.40m".into())),
        };
        let doc = CanvasDocument {
            mode: RenderMode::Editor,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b1".into(),
                name: "3D".into(),
                view: SceneView::Scene,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: Vec::new(),
                twin_scene_doc: None,
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: false,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };
        let charts = FxHashMap::default();
        let controls = FxHashMap::default();
        let media = FxHashMap::default();
        let kits = FxHashMap::default();
        let runtimes = FxHashMap::default();
        let mut media_views = FxHashMap::default();
        let textures = FxHashMap::default();
        let mut chart_interactions = FxHashMap::default();
        let mut widget_events = Vec::new();
        let data = RenderContextData {
            charts: &charts,
            controls: &controls,
            media: &media,
            kits: &kits,
            media_runtimes: &runtimes,
            media_views: &mut media_views,
            textures: &textures,
            chart_interactions: &mut chart_interactions,
            pointer_press: None,
            pointer: Some(pos2(650.0, 310.0)),
            editor_hovered_layer: None,
            clicked: false,
            primary_down: false,
            double_clicked: false,
            map2d_editing_layer_id: None,
            elapsed_sec: 0.0,
            unix_time_sec: 0.0,
            projected_3d_boxes: &[],
            projected_3d_gizmo: Some(&gizmo),
            hud_3d: None,
            widget_events: &mut widget_events,
            #[cfg(feature = "map2d")]
            map2d: None,
        };
        let overlay = EditorOverlayState {
            hud_text: Some("Y 轴  ΔY +2.40m · (0.00, 2.40, 0.00) · 离地 2.40m [对齐]".into()),
            ..EditorOverlayState::default()
        };
        let transform = compute_artboard_viewport(
            [vp.width(), vp.height()],
            [
                doc.active_board.settings.width_px,
                doc.active_board.settings.height_px,
            ],
            doc.mode,
            doc.active_board.settings.display_mode,
            doc.zoom,
            doc.pan_offset,
        );
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(vp),
            ..Default::default()
        });
        draw_editor_overlays(&ctx, &doc, vp, transform, &overlay, &data);
        let mut out = ctx.end_pass();
        out.textures_delta.clear();
        let texts: Vec<&str> = out
            .shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) => Some(t.galley.job.text.as_str()),
                _ => None,
            })
            .collect();
        assert!(texts.contains(&"Y +2.40m"));
        assert!(texts.iter().any(|t| t.contains("ΔY +2.40m")));
    }

    #[test]
    fn draws_shanhaibi_red_guides_distance_pills_and_coral_hud_only_in_board_view() {
        use digitaltwin_scene::{SnapDistanceLine, SnapGuide};

        let ctx = egui::Context::default();
        let vp = Rect::from_min_size(Pos2::ZERO, vec2(1280.0, 720.0));
        let mut board_doc = CanvasDocument {
            mode: RenderMode::Editor,
            active_role: digitaltwin_scene::ActiveRole::Board,
            active_board: digitaltwin_scene::BoardLayerStack {
                id: "b1".into(),
                name: "Board".into(),
                view: SceneView::Board,
                ..digitaltwin_scene::BoardLayerStack::default()
            },
            foreboard: None,
            backboard: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: true,
            zoom: digitaltwin_scene::ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
            transition: None,
        };
        let overlay = EditorOverlayState {
            snap_guides: vec![
                SnapGuide {
                    axis: SnapAxis::X,
                    position_px: 960.0,
                    start_px: 0.0,
                    end_px: 1080.0,
                },
                SnapGuide {
                    axis: SnapAxis::Y,
                    position_px: 540.0,
                    start_px: 0.0,
                    end_px: 1920.0,
                },
            ],
            snap_distance_lines: vec![SnapDistanceLine {
                axis: SnapAxis::X,
                perp_px: 300.0,
                start_px: 700.0,
                end_px: 960.0,
            }],
            hud_text: Some("X:400,Y:200".into()),
            hud_rect: Some(Rect2D::new(400.0, 200.0, 300.0, 200.0)),
            ..EditorOverlayState::default()
        };

        let run_pass = |doc: &CanvasDocument| {
            let charts = FxHashMap::default();
            let controls = FxHashMap::default();
            let media = FxHashMap::default();
            let kits = FxHashMap::default();
            let media_runtimes = FxHashMap::default();
            let mut media_views = FxHashMap::default();
            let textures = FxHashMap::default();
            let mut chart_interactions = FxHashMap::default();
            let mut widget_events = Vec::new();
            let data = RenderContextData {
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
            let transform = compute_artboard_viewport(
                [vp.width(), vp.height()],
                [
                    doc.active_board.settings.width_px,
                    doc.active_board.settings.height_px,
                ],
                doc.mode,
                doc.active_board.settings.display_mode,
                doc.zoom,
                doc.pan_offset,
            );
            ctx.begin_pass(egui::RawInput {
                screen_rect: Some(vp),
                ..Default::default()
            });
            draw_editor_overlays(&ctx, doc, vp, transform, &overlay, &data);
            let mut out = ctx.end_pass();
            out.textures_delta.clear();
            out.shapes
        };

        let board_shapes = run_pass(&board_doc);
        let red_lines = board_shapes
            .iter()
            .filter(|s| matches!(&s.shape, Shape::LineSegment { stroke, .. } if stroke.color == SNAP_GUIDE_RED))
            .count();
        let gray_dashes = board_shapes
            .iter()
            .filter(|s| matches!(&s.shape, Shape::LineSegment { stroke, .. } if stroke.color == DIST_LINE_GRAY))
            .count();
        let coral_rects = board_shapes
            .iter()
            .filter(|s| matches!(&s.shape, Shape::Rect(r) if r.fill == DIST_BADGE_CORAL))
            .count();
        let texts: Vec<&str> = board_shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Text(t) => Some(t.galley.job.text.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(red_lines, 2);
        assert!(gray_dashes > 0);
        assert_eq!(coral_rects, 2);
        assert!(texts.contains(&"260"));
        assert!(texts.contains(&"X:400,Y:200"));

        // 3D editing mode (`SceneView::Scene`) must never render 2D red guides or distance pills.
        board_doc.active_board.view = SceneView::Scene;
        let scene_shapes = run_pass(&board_doc);
        assert!(
            scene_shapes
                .iter()
                .all(|s| !matches!(&s.shape, Shape::LineSegment { stroke, .. } if stroke.color == SNAP_GUIDE_RED || stroke.color == DIST_LINE_GRAY))
        );
        assert!(
            scene_shapes
                .iter()
                .all(|s| !matches!(&s.shape, Shape::Rect(r) if r.fill == DIST_BADGE_CORAL))
        );
    }

    #[test]
    fn hud_avoids_overlapping_nearby_bottom_distance_pill() {
        use digitaltwin_scene::SnapDistanceLine;

        let ctx = egui::Context::default();
        let vp = Rect::from_min_size(Pos2::ZERO, vec2(1280.0, 720.0));
        let board_doc = CanvasDocument {
            mode: RenderMode::Editor,
            active_role: digitaltwin_scene::ActiveRole::Board,
            active_board: digitaltwin_scene::BoardLayerStack {
                id: "b-hud".into(),
                name: "Board".into(),
                view: SceneView::Board,
                ..digitaltwin_scene::BoardLayerStack::default()
            },
            foreboard: None,
            backboard: None,
            selected_ids: Vec::new(),
            show_grid: false,
            show_rulers: true,
            zoom: digitaltwin_scene::ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
            transition: None,
        };
        let overlay = EditorOverlayState {
            snap_distance_lines: vec![SnapDistanceLine {
                axis: SnapAxis::Y,
                perp_px: 550.0,
                start_px: 400.0,
                end_px: 413.0,
            }],
            hud_text: Some("X:400,Y:200".into()),
            hud_rect: Some(Rect2D::new(400.0, 200.0, 300.0, 200.0)),
            ..EditorOverlayState::default()
        };
        let charts = FxHashMap::default();
        let controls = FxHashMap::default();
        let media = FxHashMap::default();
        let kits = FxHashMap::default();
        let media_runtimes = FxHashMap::default();
        let mut media_views = FxHashMap::default();
        let textures = FxHashMap::default();
        let mut chart_interactions = FxHashMap::default();
        let mut widget_events = Vec::new();
        let data = RenderContextData {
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
        let transform = compute_artboard_viewport(
            [vp.width(), vp.height()],
            [
                board_doc.active_board.settings.width_px,
                board_doc.active_board.settings.height_px,
            ],
            board_doc.mode,
            board_doc.active_board.settings.display_mode,
            board_doc.zoom,
            board_doc.pan_offset,
        );
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(vp),
            ..Default::default()
        });
        draw_editor_overlays(&ctx, &board_doc, vp, transform, &overlay, &data);
        let mut out = ctx.end_pass();
        out.textures_delta.clear();
        let coral_rects: Vec<Rect> = out
            .shapes
            .iter()
            .filter_map(|s| match &s.shape {
                Shape::Rect(r) if r.fill == DIST_BADGE_CORAL => Some(r.rect),
                _ => None,
            })
            .collect();
        assert_eq!(coral_rects.len(), 2);
        assert!(
            !coral_rects[0].intersects(coral_rects[1]),
            "HUD rect {:?} must not overlap distance pill {:?}",
            coral_rects[1],
            coral_rects[0]
        );
    }
}
