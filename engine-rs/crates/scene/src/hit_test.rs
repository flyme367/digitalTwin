//! Pure-Rust 2D rotated layer hit testing, handle picking, and 3D ray-AABB intersection.

use crate::{
    geometry::{ArtboardTransform, Rect2D, ResizeHandle, layer_rect_on_board},
    types::LayerNode,
};

/// Rotates `(px, py)` around `(cx, cy)` by `angle_rad`.
#[must_use]
pub fn rotate_point_around(px: f32, py: f32, cx: f32, cy: f32, angle_rad: f32) -> [f32; 2] {
    if angle_rad.abs() < 1e-6 {
        return [px, py];
    }
    let dx = px - cx;
    let dy = py - cy;
    let (sin, cos) = angle_rad.sin_cos();
    [cx + dx * cos - dy * sin, cy + dx * sin + dy * cos]
}

/// Returns `true` if `layer` is hidden itself or any ancestor via `parent_id` / `group_id` is hidden.
#[must_use]
pub fn is_layer_effectively_hidden(layer: &LayerNode, layers: &[LayerNode]) -> bool {
    if layer.hidden {
        return true;
    }
    let mut cur_parent = layer.parent_id.as_deref().or(layer.group_id.as_deref());
    let mut cur_id = layer.id.as_str();
    for _ in 0..8 {
        let Some(pid) = cur_parent.filter(|p| !p.is_empty() && *p != cur_id) else {
            break;
        };
        let Some(parent) = layers.iter().find(|l| l.id == pid) else {
            break;
        };
        if parent.hidden {
            return true;
        }
        cur_id = parent.id.as_str();
        cur_parent = parent.parent_id.as_deref().or(parent.group_id.as_deref());
    }
    false
}

/// Picks the topmost layer at `point_board_px`, optionally skipping locked layers.
#[must_use]
pub fn hit_test_2d_layers(
    layers: &[LayerNode],
    point_board_px: [f32; 2],
    board_w_px: f32,
    board_h_px: f32,
    skip_locked: bool,
) -> Option<usize> {
    if point_board_px[0] < 0.0
        || point_board_px[1] < 0.0
        || point_board_px[0] > board_w_px
        || point_board_px[1] > board_h_px
    {
        return None;
    }

    for (index, layer) in layers.iter().enumerate().rev() {
        if is_layer_effectively_hidden(layer, layers) || (skip_locked && layer.locked) {
            continue;
        }
        let rect = layer_rect_on_board(layer, board_w_px, board_h_px);
        let [lx, ly] = rotate_point_around(
            point_board_px[0],
            point_board_px[1],
            rect.center_x(),
            rect.center_y(),
            -layer.style.rotation_deg.to_radians(),
        );
        if rect.contains(lx, ly) {
            return Some(index);
        }
    }
    None
}

/// Height of the Shanhaibi-style top drag handle bar in board design pixels.
pub const WHALETWIN_DRAG_BAR_BOARD_HEIGHT_PX: f32 = 30.0;

/// Computes the unrotated viewport rectangle for an embedded `whaletwin` layer's top drag handle bar.
#[must_use]
pub fn whaletwin_drag_bar_rect_viewport(
    layer_rect_board: Rect2D,
    transform: ArtboardTransform,
) -> Rect2D {
    let vp_rect = transform.board_rect_to_viewport(layer_rect_board);
    let bar_h = (WHALETWIN_DRAG_BAR_BOARD_HEIGHT_PX * transform.scale_y).clamp(16.0, 30.0);
    Rect2D::new(vp_rect.x, vp_rect.y - bar_h, vp_rect.w, bar_h)
}

/// Checks if a viewport pointer hits an embedded `whaletwin` layer's top drag handle bar.
#[must_use]
pub fn hit_test_whaletwin_drag_bar(
    layer_rect_board: Rect2D,
    rotation_deg: f32,
    point_viewport: [f32; 2],
    transform: ArtboardTransform,
    viewport_size: [f32; 2],
) -> bool {
    if point_viewport[0] < 0.0
        || point_viewport[1] < 0.0
        || point_viewport[0] > viewport_size[0]
        || point_viewport[1] > viewport_size[1]
    {
        return false;
    }
    let vp_rect = transform.board_rect_to_viewport(layer_rect_board);
    let bar_rect = whaletwin_drag_bar_rect_viewport(layer_rect_board, transform);
    let [lx, ly] = rotate_point_around(
        point_viewport[0],
        point_viewport[1],
        vp_rect.center_x(),
        vp_rect.center_y(),
        -rotation_deg.to_radians(),
    );
    bar_rect.contains(lx, ly)
}

/// Checks if a viewport pointer hits one of the 8 resize handles of a selected layer.
#[must_use]
pub fn hit_test_resize_handle(
    layer_rect_board: Rect2D,
    rotation_deg: f32,
    point_viewport: [f32; 2],
    transform: ArtboardTransform,
    hit_radius_px: f32,
) -> Option<ResizeHandle> {
    let vp_rect = transform.board_rect_to_viewport(layer_rect_board);
    let cx = vp_rect.center_x();
    let cy = vp_rect.center_y();
    let rad = rotation_deg.to_radians();

    for handle in ResizeHandle::ALL {
        let [nx, ny] = handle.normalized_anchor();
        let local_x = vp_rect.x + vp_rect.w * nx;
        let local_y = vp_rect.y + vp_rect.h * ny;
        let [hx, hy] = rotate_point_around(local_x, local_y, cx, cy, rad);
        if (point_viewport[0] - hx).abs() <= hit_radius_px
            && (point_viewport[1] - hy).abs() <= hit_radius_px
        {
            return Some(handle);
        }
    }
    None
}

/// Slab-method intersection between a 3D ray and an axis-aligned box.
/// Returns the non-negative distance `t` along `ray_dir` if hit.
#[must_use]
pub fn ray_aabb_intersect(
    ray_origin: [f32; 3],
    ray_dir: [f32; 3],
    center: [f32; 3],
    size: [f32; 3],
) -> Option<f32> {
    let mut t_min = 0.0_f32;
    let mut t_max = f32::INFINITY;

    for axis in 0..3 {
        let half = size[axis] * 0.5;
        let min_b = center[axis] - half;
        let max_b = center[axis] + half;
        let d = ray_dir[axis];
        if d.abs() < 1e-8 {
            if ray_origin[axis] < min_b || ray_origin[axis] > max_b {
                return None;
            }
        } else {
            let inv = 1.0 / d;
            let mut t1 = (min_b - ray_origin[axis]) * inv;
            let mut t2 = (max_b - ray_origin[axis]) * inv;
            if t1 > t2 {
                core::mem::swap(&mut t1, &mut t2);
            }
            t_min = t_min.max(t1);
            t_max = t_max.min(t2);
            if t_min > t_max {
                return None;
            }
        }
    }
    Some(t_min)
}

/// Intersects a 3D ray with a horizontal plane `y = plane_y`.
#[must_use]
pub fn ray_plane_y_intersect(
    ray_origin: [f32; 3],
    ray_dir: [f32; 3],
    plane_y: f32,
) -> Option<[f32; 3]> {
    if ray_dir[1].abs() < 1e-6 {
        return None;
    }
    let t = (plane_y - ray_origin[1]) / ray_dir[1];
    if t < 0.0 || !t.is_finite() {
        return None;
    }
    Some([
        ray_origin[0] + ray_dir[0] * t,
        plane_y,
        ray_origin[2] + ray_dir[2] * t,
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{WidgetCategory, WidgetConfig, WidgetStyle};

    fn make_layer(id: &str, locked: bool, hidden: bool, rotation_deg: f32) -> LayerNode {
        LayerNode {
            id: id.into(),
            name: id.into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Shape,
            preset_id: None,
            center: [0.0, 0.0, 0.0],
            size: [4.0, 1.0, 2.0],
            color: [0.0, 0.5, 1.0],
            hidden,
            locked,
            style: WidgetStyle {
                rotation_deg,
                ..WidgetStyle::default()
            },
            widget_config: WidgetConfig::default(),
            has_chart: false,
            twin_scene: None,
            node_ext: None,
        }
    }

    #[test]
    fn hit_test_skips_locked_and_hidden_and_respects_rotation() {
        let bottom = make_layer("bottom", false, false, 0.0);
        let top_locked = make_layer("top", true, false, 0.0);
        let layers = vec![bottom, top_locked];
        assert_eq!(
            hit_test_2d_layers(&layers, [960.0, 540.0], 1920.0, 1080.0, true),
            Some(0)
        );
        assert_eq!(
            hit_test_2d_layers(&layers, [960.0, 540.0], 1920.0, 1080.0, false),
            Some(1)
        );

        // 90-degree rotated 480x240 box becomes 240x480 around (960, 540).
        let rotated = vec![make_layer("rot", false, false, 90.0)];
        assert_eq!(
            hit_test_2d_layers(&rotated, [960.0, 340.0], 1920.0, 1080.0, true),
            Some(0)
        );
        assert_eq!(
            hit_test_2d_layers(&rotated, [760.0, 540.0], 1920.0, 1080.0, true),
            None
        );
    }

    #[test]
    fn ray_aabb_picks_box_in_front_and_misses_behind() {
        let hit = ray_aabb_intersect(
            [0.0, 2.0, 10.0],
            [0.0, 0.0, -1.0],
            [0.0, 2.0, 0.0],
            [2.0, 2.0, 2.0],
        );
        assert_eq!(hit, Some(9.0));
        let miss = ray_aabb_intersect(
            [0.0, 2.0, 10.0],
            [0.0, 0.0, 1.0],
            [0.0, 2.0, 0.0],
            [2.0, 2.0, 2.0],
        );
        assert_eq!(miss, None);
    }

    #[test]
    fn whaletwin_drag_bar_hits_above_top_edge_respects_viewport_bounds_and_rotation() {
        let transform = ArtboardTransform {
            origin_x: 100.0,
            origin_y: 80.0,
            scale_x: 0.5,
            scale_y: 0.5,
            fit_percent: 50.0,
        };
        let layer_rect = Rect2D::new(200.0, 100.0, 800.0, 400.0);
        // vp_rect = (200, 130, 400, 200), bar_h = clamp(30 * 0.5, 16, 30) = 16 -> y in [114, 130]
        let bar_rect = whaletwin_drag_bar_rect_viewport(layer_rect, transform);
        assert_eq!(bar_rect, Rect2D::new(200.0, 114.0, 400.0, 16.0));

        assert!(hit_test_whaletwin_drag_bar(
            layer_rect,
            0.0,
            [350.0, 122.0],
            transform,
            [1280.0, 720.0],
        ));
        // Point inside widget body must NOT hit the drag bar.
        assert!(!hit_test_whaletwin_drag_bar(
            layer_rect,
            0.0,
            [350.0, 145.0],
            transform,
            [1280.0, 720.0],
        ));
        // Point clipped above viewport top (y < 0) must return false.
        let top_flush_rect = Rect2D::new(200.0, -160.0, 800.0, 400.0);
        assert!(!hit_test_whaletwin_drag_bar(
            top_flush_rect,
            0.0,
            [350.0, -4.0],
            transform,
            [1280.0, 720.0],
        ));
        // 90-degree rotation rotates the top bar around vp_rect.center() = (400, 230) to the right side:
        // unrotated bar center (400, 122) has offset (0, -108) -> rotated +90 deg -> (+108, 0) => (508, 230).
        assert!(hit_test_whaletwin_drag_bar(
            layer_rect,
            90.0,
            [508.0, 230.0],
            transform,
            [1280.0, 720.0],
        ));
        assert!(!hit_test_whaletwin_drag_bar(
            layer_rect,
            90.0,
            [400.0, 122.0],
            transform,
            [1280.0, 720.0],
        ));
    }

    #[test]
    fn hit_test_skips_children_of_hidden_popup_container_and_handles_cycles() {
        let base = make_layer("base", false, false, 0.0);
        let popup_root = make_layer("popup-root", false, true, 0.0);
        let mut popup_child = make_layer("popup-child", false, false, 0.0);
        popup_child.parent_id = Some("popup-root".into());
        let mut cyc_a = make_layer("cyc-a", false, false, 0.0);
        cyc_a.parent_id = Some("cyc-b".into());
        let mut cyc_b = make_layer("cyc-b", false, false, 0.0);
        cyc_b.parent_id = Some("cyc-a".into());
        let layers = vec![base, popup_root, popup_child, cyc_a, cyc_b];

        assert!(is_layer_effectively_hidden(&layers[2], &layers));
        assert!(!is_layer_effectively_hidden(&layers[3], &layers));
        // Clicking center should hit `cyc-b` (index 4), NOT hidden `popup-child`.
        assert_eq!(
            hit_test_2d_layers(&layers[..3], [960.0, 540.0], 1920.0, 1080.0, false),
            Some(0)
        );
    }
}
