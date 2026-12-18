//! 3D transform gizmo frame construction, perspective projection, hit testing, and drag solvers.

use std::f32::consts::TAU;

use bevy::prelude::{EulerRot, Quat, Vec3};
use digitaltwin_scene::{
    CameraPose, CameraProjectionParams, GizmoHandle, GizmoMode, GizmoSpace, LayerNode,
    project_world_to_viewport,
};

/// Translation snap grid increment in meters when snap is enabled.
pub const TRANSLATE_SNAP_STEP: f32 = 0.5;
/// Rotation snap increment in degrees when snap is enabled.
pub const ROTATE_SNAP_STEP_DEG: f32 = 15.0;
/// Scale snap increment in meters when snap is enabled.
pub const SCALE_SNAP_STEP: f32 = 0.1;

/// Plane handle inner/outer offsets along camera-facing axes.
pub const PLANE_MIN_RATIO: f32 = 0.24;
pub const PLANE_MAX_RATIO: f32 = 0.42;
/// Inner shaft offset ratio matching Shanhaibi's thin inner white stem.
pub const AXIS_INNER_RATIO: f32 = 0.28;
/// Radius ratio for the embedded green Y-rotation arc inside Translate mode.
pub const TRANSLATE_ROTATE_Y_ARC_RATIO: f32 = 0.68;
/// Arm length ratio for bidirectional outward arrows in Scale mode.
pub const SCALE_ARROW_RATIO: f32 = 0.78;
/// Rotation ring radius ratio relative to gizmo axis length.
pub const ROTATE_RING_RATIO: f32 = 0.90;
/// Number of line segments around a 3D rotation gizmo ring.
pub const ROTATE_RING_SEGMENTS: usize = 48;

/// World-space coordinate frame of the active 3D transform gizmo.
#[derive(Debug, Clone, Copy)]
pub struct GizmoFrame {
    /// World-space gizmo origin (selected model center).
    pub origin: Vec3,
    /// Orthonormal right-handed basis `[x, y, z]` in world space.
    pub axes: [Vec3; 3],
    /// Camera-facing axis signs (`+1.0` or `-1.0`) matching Shanhaibi `followCamera`.
    pub axis_signs: [f32; 3],
    /// Visual arm length in world meters (constant apparent screen size).
    pub length: f32,
}

impl GizmoFrame {
    /// Computes a world-space gizmo frame for an arbitrary 3D center and Euler `[rx, ry, rz]` degrees.
    #[must_use]
    pub fn for_pose(
        origin_arr: [f32; 3],
        rot_xyz_deg: [f32; 3],
        is_twin_node: bool,
        camera: CameraPose,
        space: GizmoSpace,
    ) -> Self {
        let origin = Vec3::from_array(origin_arr);
        let cam_pos = Vec3::from_array(camera.position);
        let cam_dist = (cam_pos - origin).length().max(0.5);
        // Constant comfortable screen-space size matching Shanhaibi / Three.js TransformControls.
        let length = (cam_dist * 0.20).clamp(0.75, 16.0);

        let axes = match space {
            GizmoSpace::Global => [Vec3::X, Vec3::Y, Vec3::Z],
            GizmoSpace::Local => {
                let yaw_rad = if is_twin_node {
                    rot_xyz_deg[1].to_radians()
                } else {
                    -rot_xyz_deg[1].to_radians()
                };
                let rot = Quat::from_euler(
                    EulerRot::YXZ,
                    yaw_rad,
                    rot_xyz_deg[0].to_radians(),
                    rot_xyz_deg[2].to_radians(),
                );
                [rot * Vec3::X, rot * Vec3::Y, rot * Vec3::Z]
            }
        };

        let to_cam = (cam_pos - origin).normalize_or_zero();
        let sx = if to_cam.dot(axes[0]) >= -0.15 {
            1.0
        } else {
            -1.0
        };
        let sy = if to_cam.dot(axes[1]) >= -0.30 {
            1.0
        } else {
            -1.0
        };
        let sz = if to_cam.dot(axes[2]) >= -0.15 {
            1.0
        } else {
            -1.0
        };

        Self {
            origin,
            axes,
            axis_signs: [sx, sy, sz],
            length,
        }
    }

    /// Computes a world-space gizmo frame for `layer` relative to `camera`.
    #[must_use]
    pub fn for_layer(layer: &LayerNode, camera: CameraPose, space: GizmoSpace) -> Self {
        Self::for_pose(
            layer.center,
            [
                layer.style.rotate_x_deg,
                layer.style.rotation_deg,
                layer.style.rotate_y_deg,
            ],
            false,
            camera,
            space,
        )
    }

    /// Returns camera-facing unit axis direction for `axis` (`0 = X, 1 = Y, 2 = Z`).
    #[must_use]
    pub fn signed_axis(self, axis: usize) -> Vec3 {
        self.axes[axis] * self.axis_signs[axis]
    }

    /// Orthonormal tangent basis `(u, v)` and plane normal `n` for rotation ring `axis_idx` (`0 = X, 1 = Y, 2 = Z`).
    #[must_use]
    pub fn ring_basis(self, axis_idx: usize) -> (Vec3, Vec3, Vec3) {
        match axis_idx {
            0 => (self.axes[1], self.axes[2], self.axes[0]),
            1 => (self.axes[0], self.axes[2], self.axes[1]),
            _ => (self.axes[0], self.axes[1], self.axes[2]),
        }
    }

    /// World-space camera-facing tip for `axis` (`0 = X, 1 = Y, 2 = Z`).
    #[must_use]
    pub fn positive_tip(self, axis: usize) -> Vec3 {
        self.origin + self.signed_axis(axis) * self.length
    }

    /// World-space inner shaft start point along `signed_axis(axis)`.
    #[must_use]
    pub fn axis_inner_start(self, axis: usize) -> Vec3 {
        self.origin + self.signed_axis(axis) * (self.length * AXIS_INNER_RATIO)
    }

    /// World-space opposite tip used for bidirectional `Scale` arrows.
    #[must_use]
    pub fn negative_tip(self, axis: usize) -> Vec3 {
        self.origin - self.signed_axis(axis) * (self.length * SCALE_ARROW_RATIO)
    }

    /// World-space 4 corners of a camera-facing plane translation handle (`plane`: `0 = XY, 1 = XZ, 2 = YZ`).
    #[must_use]
    pub fn plane_quad(self, plane: usize) -> [Vec3; 4] {
        let (a, b) = match plane {
            0 => (self.signed_axis(0), self.signed_axis(1)), // XY (blue)
            1 => (self.signed_axis(0), self.signed_axis(2)), // XZ (green)
            _ => (self.signed_axis(1), self.signed_axis(2)), // YZ (red)
        };
        let min = self.length * PLANE_MIN_RATIO;
        let max = self.length * PLANE_MAX_RATIO;
        [
            self.origin + a * min + b * min,
            self.origin + a * max + b * min,
            self.origin + a * max + b * max,
            self.origin + a * min + b * max,
        ]
    }

    /// World-space camera-facing 90° quadrant arc around `axis_idx` (`0 = X, 1 = Y, 2 = Z`).
    #[must_use]
    pub fn arc_points(
        self,
        axis_idx: usize,
        radius_ratio: f32,
        segments: usize,
        inset_rad: f32,
    ) -> Vec<Vec3> {
        let (su, sv) = match axis_idx {
            0 => (self.signed_axis(1), self.signed_axis(2)),
            1 => (self.signed_axis(0), self.signed_axis(2)),
            _ => (self.signed_axis(0), self.signed_axis(1)),
        };
        let radius = self.length * radius_ratio;
        let start = inset_rad.clamp(0.0, std::f32::consts::FRAC_PI_4);
        let end = (std::f32::consts::FRAC_PI_2 - inset_rad).max(start);
        let n = segments.max(2);
        let mut pts = Vec::with_capacity(n + 1);
        for i in 0..=n {
            let theta = start + (end - start) * (i as f32 / n as f32);
            let (s, c) = theta.sin_cos();
            pts.push(self.origin + (su * c + sv * s) * radius);
        }
        pts
    }

    /// World-space 8 radial tick segments every 45° matching Shanhaibi `hF1::_carveCircle`.
    #[must_use]
    pub fn ring_tick_segments(self, axis_idx: usize) -> Vec<(Vec3, Vec3)> {
        let (u, v, _) = self.ring_basis(axis_idx);
        let radius = self.length * ROTATE_RING_RATIO;
        let mut out = Vec::with_capacity(8);
        for i in 0..8 {
            let theta = (i as f32 / 8.0) * TAU;
            let (s, c) = theta.sin_cos();
            let dir = u * c + v * s;
            out.push((
                self.origin + dir * (radius * 0.90),
                self.origin + dir * (radius * 1.06),
            ));
        }
        out
    }

    /// World-space ring sample points around `axis_idx` (`0 = X, 1 = Y, 2 = Z`).
    #[must_use]
    pub fn ring_points(self, axis_idx: usize) -> Vec<Vec3> {
        let (u, v, _) = self.ring_basis(axis_idx);
        let radius = self.length * ROTATE_RING_RATIO;
        let mut pts = Vec::with_capacity(ROTATE_RING_SEGMENTS);
        for i in 0..ROTATE_RING_SEGMENTS {
            let theta = (i as f32 / ROTATE_RING_SEGMENTS as f32) * TAU;
            let (s, c) = theta.sin_cos();
            pts.push(self.origin + (u * c + v * s) * radius);
        }
        pts
    }
}

/// Projects a 3D world point into logical viewport coordinates matching `projection`.
#[must_use]
pub fn project_world_point(
    world: Vec3,
    camera: CameraPose,
    projection: &CameraProjectionParams,
    viewport_size: [f32; 2],
) -> Option<[f32; 2]> {
    project_world_to_viewport(world.to_array(), camera, projection, viewport_size)
}

/// Hit-tests `pointer` in logical viewport pixels against the active 3D gizmo handles.
#[must_use]
pub fn hit_test_gizmo(
    pointer: [f32; 2],
    frame: GizmoFrame,
    mode: GizmoMode,
    camera: CameraPose,
    projection: &CameraProjectionParams,
    viewport_size: [f32; 2],
) -> Option<GizmoHandle> {
    if mode == GizmoMode::Orbit {
        return None;
    }

    let origin_2d = project_world_point(frame.origin, camera, projection, viewport_size)?;

    match mode {
        GizmoMode::Orbit => None,
        GizmoMode::Translate => {
            // 1. Check camera-facing plane squares first when they have clear projected area.
            const PLANE_HANDLES: [GizmoHandle; 3] = [
                GizmoHandle::PlaneXY,
                GizmoHandle::PlaneXZ,
                GizmoHandle::PlaneYZ,
            ];
            for (idx, handle) in PLANE_HANDLES.into_iter().enumerate() {
                let quad_w = frame.plane_quad(idx);
                let mut quad_2d = [[0.0_f32; 2]; 4];
                let mut ok = true;
                for (i, corner) in quad_w.iter().enumerate() {
                    if let Some(p) = project_world_point(*corner, camera, projection, viewport_size)
                    {
                        quad_2d[i] = p;
                    } else {
                        ok = false;
                        break;
                    }
                }
                if ok && quad_area_2d(&quad_2d) > 20.0 && point_in_quad_2d(pointer, &quad_2d) {
                    return Some(handle);
                }
            }

            // 2. Check embedded green Y-axis rotation arc matching Shanhaibi `Km0`.
            let arc_w = frame.arc_points(1, TRANSLATE_ROTATE_Y_ARC_RATIO, 16, 0.04);
            let arc_2d: Vec<[f32; 2]> = arc_w
                .iter()
                .filter_map(|p| project_world_point(*p, camera, projection, viewport_size))
                .collect();
            if arc_2d.len() >= 2
                && let Some(min_d) = min_polyline_dist(pointer, &arc_2d)
                && min_d <= 12.0
            {
                return Some(GizmoHandle::RotateY);
            }

            // 3. Check single-direction camera-facing axis shafts + arrowheads.
            const AXIS_HANDLES: [GizmoHandle; 3] =
                [GizmoHandle::AxisX, GizmoHandle::AxisY, GizmoHandle::AxisZ];
            let mut best: Option<(GizmoHandle, f32)> = None;
            for (idx, handle) in AXIS_HANDLES.into_iter().enumerate() {
                if let Some(tip) =
                    project_world_point(frame.positive_tip(idx), camera, projection, viewport_size)
                {
                    let seg_dist = point_to_segment_dist(pointer, origin_2d, tip);
                    let tip_dist = dist_2d(pointer, tip);
                    let score = seg_dist.min(tip_dist * 0.8);
                    if (seg_dist <= 12.0 || tip_dist <= 16.0) && best.is_none_or(|(_, d)| score < d)
                    {
                        best = Some((handle, score));
                    }
                }
            }
            best.map(|(h, _)| h)
        }
        GizmoMode::Rotate => {
            const ROTATE_HANDLES: [(usize, GizmoHandle); 3] = [
                (1, GizmoHandle::RotateY),
                (0, GizmoHandle::RotateX),
                (2, GizmoHandle::RotateZ),
            ];
            let mut best: Option<(GizmoHandle, f32)> = None;
            for (axis_idx, handle) in ROTATE_HANDLES {
                let pts_w = frame.arc_points(axis_idx, ROTATE_RING_RATIO, 18, 0.0);
                let pts_2d: Vec<[f32; 2]> = pts_w
                    .iter()
                    .filter_map(|p| project_world_point(*p, camera, projection, viewport_size))
                    .collect();
                if let Some(min_d) = min_polyline_dist(pointer, &pts_2d)
                    && min_d <= 13.0
                    && best.is_none_or(|(_, best_d)| min_d + 0.25 < best_d)
                {
                    best = Some((handle, min_d));
                }
            }
            best.map(|(h, _)| h)
        }
        GizmoMode::Scale => {
            if dist_2d(pointer, origin_2d) <= 13.0 {
                return Some(GizmoHandle::ScaleUniform);
            }
            const AXIS_HANDLES: [GizmoHandle; 3] =
                [GizmoHandle::AxisX, GizmoHandle::AxisY, GizmoHandle::AxisZ];
            let mut best: Option<(GizmoHandle, f32)> = None;
            for (idx, handle) in AXIS_HANDLES.into_iter().enumerate() {
                for tip_w in [frame.positive_tip(idx), frame.negative_tip(idx)] {
                    if let Some(tip) = project_world_point(tip_w, camera, projection, viewport_size)
                    {
                        let seg_dist = point_to_segment_dist(pointer, origin_2d, tip);
                        let tip_dist = dist_2d(pointer, tip);
                        let score = seg_dist.min(tip_dist * 0.8);
                        if (seg_dist <= 12.0 || tip_dist <= 15.0)
                            && best.is_none_or(|(_, d)| score < d)
                        {
                            best = Some((handle, score));
                        }
                    }
                }
            }
            best.map(|(h, _)| h)
        }
    }
}

fn min_polyline_dist(pointer: [f32; 2], pts: &[[f32; 2]]) -> Option<f32> {
    if pts.len() < 2 {
        return None;
    }
    let mut min_d = f32::INFINITY;
    for pair in pts.windows(2) {
        min_d = min_d.min(point_to_segment_dist(pointer, pair[0], pair[1]));
    }
    Some(min_d)
}

/// Solves parameter `t` for the closest point `axis_origin + axis_dir * t` to a 3D ray.
#[must_use]
pub fn closest_axis_param(
    ray_origin: Vec3,
    ray_dir: Vec3,
    axis_origin: Vec3,
    axis_dir: Vec3,
) -> Option<f32> {
    let d_a = axis_dir.normalize_or_zero();
    let d_r = ray_dir.normalize_or_zero();
    if d_a.length_squared() < 1e-6 || d_r.length_squared() < 1e-6 {
        return None;
    }
    let w0 = axis_origin - ray_origin;
    let b = d_a.dot(d_r);
    let denom = 1.0 - b * b;
    if denom.abs() < 1e-4 {
        return None;
    }
    let d = d_a.dot(w0);
    let e = d_r.dot(w0);
    let t = (b * e - d) / denom;
    t.is_finite().then_some(t)
}

/// Intersects a 3D ray with an arbitrary plane `(plane_origin, plane_normal)`.
#[must_use]
pub fn ray_plane_intersect(
    ray_origin: Vec3,
    ray_dir: Vec3,
    plane_origin: Vec3,
    plane_normal: Vec3,
) -> Option<Vec3> {
    let n = plane_normal.normalize_or_zero();
    let denom = ray_dir.dot(n);
    if denom.abs() < 1e-5 {
        return None;
    }
    let t = (plane_origin - ray_origin).dot(n) / denom;
    if t < 0.0 || !t.is_finite() {
        return None;
    }
    Some(ray_origin + ray_dir * t)
}

/// Snaps `value` to multiples of `step` when `enabled` is true.
#[must_use]
pub fn snap_step(value: f32, step: f32, enabled: bool) -> f32 {
    if !enabled || step <= 0.0 {
        return value;
    }
    (value / step).round() * step
}

/// Normalizes an angle in degrees into `(-180.0, 180.0]`.
#[must_use]
pub fn normalize_angle_deg(mut deg: f32) -> f32 {
    if !deg.is_finite() {
        return 0.0;
    }
    deg %= 360.0;
    if deg > 180.0 {
        deg -= 360.0;
    } else if deg <= -180.0 {
        deg += 360.0;
    }
    deg
}

fn dist_2d(a: [f32; 2], b: [f32; 2]) -> f32 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

fn point_to_segment_dist(p: [f32; 2], a: [f32; 2], b: [f32; 2]) -> f32 {
    let ab_x = b[0] - a[0];
    let ab_y = b[1] - a[1];
    let len_sq = ab_x * ab_x + ab_y * ab_y;
    if len_sq < 1e-6 {
        return dist_2d(p, a);
    }
    let t = (((p[0] - a[0]) * ab_x + (p[1] - a[1]) * ab_y) / len_sq).clamp(0.0, 1.0);
    let proj = [a[0] + ab_x * t, a[1] + ab_y * t];
    dist_2d(p, proj)
}

fn quad_area_2d(q: &[[f32; 2]; 4]) -> f32 {
    let mut sum = 0.0_f32;
    for i in 0..4 {
        let a = q[i];
        let b = q[(i + 1) % 4];
        sum += a[0] * b[1] - b[0] * a[1];
    }
    0.5 * sum.abs()
}

fn point_in_quad_2d(p: [f32; 2], q: &[[f32; 2]; 4]) -> bool {
    let mut pos = 0_u8;
    let mut neg = 0_u8;
    for i in 0..4 {
        let a = q[i];
        let b = q[(i + 1) % 4];
        let cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
        if cross > 1e-3 {
            pos += 1;
        } else if cross < -1e-3 {
            neg += 1;
        }
    }
    pos == 0 || neg == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use digitaltwin_scene::{WidgetCategory, WidgetConfig, WidgetStyle};

    fn sample_layer() -> LayerNode {
        LayerNode {
            id: "rover".into(),
            name: "巡检车".into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::ThreeD,
            preset_id: Some("3d-equipment".into()),
            center: [0.0, 0.5, 0.0],
            size: [2.0, 1.0, 2.0],
            color: [0.8, 0.75, 0.65],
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
    fn hits_translate_axes_and_plane_handles() {
        let layer = sample_layer();
        let cam = CameraPose {
            position: [8.0, 6.0, 10.0],
            target: [0.0, 0.5, 0.0],
        };
        let vp = [1280.0, 720.0];
        let proj = CameraProjectionParams::default();
        let frame = GizmoFrame::for_layer(&layer, cam, GizmoSpace::Global);

        // Positive Y arrow tip should resolve to AxisY.
        let y_tip = project_world_point(frame.positive_tip(1), cam, &proj, vp).unwrap();
        assert_eq!(
            hit_test_gizmo(y_tip, frame, GizmoMode::Translate, cam, &proj, vp),
            Some(GizmoHandle::AxisY)
        );

        // Positive X arrow tip should resolve to AxisX.
        let x_tip = project_world_point(frame.positive_tip(0), cam, &proj, vp).unwrap();
        assert_eq!(
            hit_test_gizmo(x_tip, frame, GizmoMode::Translate, cam, &proj, vp),
            Some(GizmoHandle::AxisX)
        );

        // Embedded green Y-rotation arc inside Translate mode should resolve to RotateY.
        let y_arc_mid = project_world_point(
            frame.arc_points(1, TRANSLATE_ROTATE_Y_ARC_RATIO, 16, 0.04)[8],
            cam,
            &proj,
            vp,
        )
        .unwrap();
        assert_eq!(
            hit_test_gizmo(y_arc_mid, frame, GizmoMode::Translate, cam, &proj, vp),
            Some(GizmoHandle::RotateY)
        );

        // Single-direction Translate does not hit negative tips; Scale hits both positive and negative arrows.
        let neg_x = project_world_point(frame.negative_tip(0), cam, &proj, vp).unwrap();
        assert_eq!(
            hit_test_gizmo(neg_x, frame, GizmoMode::Translate, cam, &proj, vp),
            None
        );
        assert_eq!(
            hit_test_gizmo(neg_x, frame, GizmoMode::Scale, cam, &proj, vp),
            Some(GizmoHandle::AxisX)
        );

        // Center of XY plane quad should resolve to PlaneXY.
        let xy_quad = frame.plane_quad(0);
        let xy_mid = (xy_quad[0] + xy_quad[1] + xy_quad[2] + xy_quad[3]) * 0.25;
        let xy_2d = project_world_point(xy_mid, cam, &proj, vp).unwrap();
        assert_eq!(
            hit_test_gizmo(xy_2d, frame, GizmoMode::Translate, cam, &proj, vp),
            Some(GizmoHandle::PlaneXY)
        );
    }

    #[test]
    fn axis_signs_flip_when_camera_orbits_behind() {
        let layer = sample_layer();
        let front_frame = GizmoFrame::for_layer(
            &layer,
            CameraPose {
                position: [8.0, 6.0, 10.0],
                target: [0.0, 0.5, 0.0],
            },
            GizmoSpace::Global,
        );
        assert_eq!(front_frame.axis_signs, [1.0, 1.0, 1.0]);

        let back_frame = GizmoFrame::for_layer(
            &layer,
            CameraPose {
                position: [-8.0, 6.0, -10.0],
                target: [0.0, 0.5, 0.0],
            },
            GizmoSpace::Global,
        );
        assert_eq!(back_frame.axis_signs, [-1.0, 1.0, -1.0]);
    }

    #[test]
    fn hits_rotate_ring_and_scale_uniform_cube() {
        let layer = sample_layer();
        let cam = CameraPose {
            position: [8.0, 6.0, 10.0],
            target: [0.0, 0.5, 0.0],
        };
        let vp = [1280.0, 720.0];
        let proj = CameraProjectionParams::default();
        let frame = GizmoFrame::for_layer(&layer, cam, GizmoSpace::Global);

        let ring_pt = project_world_point(frame.ring_points(1)[0], cam, &proj, vp).unwrap();
        assert_eq!(
            hit_test_gizmo(ring_pt, frame, GizmoMode::Rotate, cam, &proj, vp),
            Some(GizmoHandle::RotateY)
        );

        let ring_x_pt = project_world_point(frame.ring_points(0)[6], cam, &proj, vp).unwrap();
        assert_eq!(
            hit_test_gizmo(ring_x_pt, frame, GizmoMode::Rotate, cam, &proj, vp),
            Some(GizmoHandle::RotateX)
        );

        let ring_z_pt = project_world_point(frame.ring_points(2)[6], cam, &proj, vp).unwrap();
        assert_eq!(
            hit_test_gizmo(ring_z_pt, frame, GizmoMode::Rotate, cam, &proj, vp),
            Some(GizmoHandle::RotateZ)
        );

        let origin_2d = project_world_point(frame.origin, cam, &proj, vp).unwrap();
        assert_eq!(
            hit_test_gizmo(origin_2d, frame, GizmoMode::Scale, cam, &proj, vp),
            Some(GizmoHandle::ScaleUniform)
        );
    }

    #[test]
    fn closest_axis_param_solves_exact_offset() {
        let ray_origin = Vec3::new(3.0, 0.0, 10.0);
        let ray_dir = Vec3::new(0.0, 0.0, -1.0);
        let t = closest_axis_param(ray_origin, ray_dir, Vec3::ZERO, Vec3::X).unwrap();
        assert!((t - 3.0).abs() < 1e-4);
    }

    #[test]
    fn snaps_and_normalizes_angles() {
        assert!((snap_step(1.26, 0.5, true) - 1.5).abs() < 1e-5);
        assert!((snap_step(1.26, 0.5, false) - 1.26).abs() < 1e-5);
        assert!((normalize_angle_deg(270.0) - (-90.0)).abs() < 1e-4);
        assert!((normalize_angle_deg(-270.0) - 90.0).abs() < 1e-4);
    }
}
