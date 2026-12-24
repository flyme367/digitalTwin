//! ProUI Foundry-inspired 3D viewport HUD rendered inside `bevy_egui`:
//! - Left floating transform tool strip (`Q` Orbit / `W` Move / `E` Rotate / `R` Scale)
//! - Top compact action bar (`Global/Local`, `Snap`, `Frame`, `Reset`)
//! - Top-right interactive 3D orientation axis gizmo (`X / Y / Z / Persp`, gated by `axis_helper`)
//! - Runtime 2D compass widget (`TwinCompassSettings` with custom dial/needle textures)
//! - Bottom-right live transform status pill

use rustc_hash::FxHashMap;

use digitaltwin_scene::{CameraPose, CameraViewPreset, GizmoMode, GizmoSpace, TwinCompassSettings};
use egui::{
    Align2, Color32, CornerRadius, FontId, Mesh, Painter, Pos2, Rect, Shape, Stroke, StrokeKind,
    TextureId,
    epaint::{PathShape, Vertex},
    pos2, vec2,
};

const PRO_BTN_IDLE: Color32 = Color32::from_rgb(0x42, 0x47, 0x4e);
const PRO_BTN_HOVER: Color32 = Color32::from_rgb(0x4e, 0x54, 0x5d);
const PRO_ACCENT: Color32 = Color32::from_rgb(0x0a, 0x84, 0xff);
const AXIS_RED: Color32 = Color32::from_rgb(0xef, 0x44, 0x44);
const AXIS_GREEN: Color32 = Color32::from_rgb(0x22, 0xc5, 0x5e);
const AXIS_BLUE: Color32 = Color32::from_rgb(0x3b, 0x82, 0xf6);

/// Clickable action produced by the `bevy_egui` 3D viewport HUD.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hud3DAction {
    /// Switch active 3D transform tool (`Orbit`, `Translate`, `Rotate`, `Scale`).
    SetMode(GizmoMode),
    /// Toggle between `Global` and `Local` transform coordinate frames.
    ToggleSpace,
    /// Toggle grid/angle transform snapping.
    ToggleSnap,
    /// Frame the currently selected 3D model(s).
    FrameSelected,
    /// Reset the selected 3D model's position (X/Z=0, grounded Y) and rotation (0°).
    ResetTransform,
    /// Align the 3D camera to a standard orientation preset.
    SetCameraView(CameraViewPreset),
}

/// Interactive state passed into the `bevy_egui` 3D HUD renderer.
#[derive(Debug, Clone, Copy)]
pub struct Hud3DState {
    /// Active gizmo tool mode.
    pub mode: GizmoMode,
    /// Active gizmo coordinate space.
    pub space: GizmoSpace,
    /// Whether snapping is enabled.
    pub snap: bool,
    /// Whether an unlocked 3D layer is currently selected (enables `Reset`).
    pub has_unlocked_selection: bool,
    /// Active 3D camera pose (drives the top-right orientation gizmo).
    pub camera: CameraPose,
    /// Currently hovered HUD control action.
    pub hovered: Option<Hud3DAction>,
    /// Selected model transform summary `[center, size, rotation_deg]` for bottom-right readout.
    pub selected_summary: Option<([f32; 3], [f32; 3], f32)>,
    /// Whether the top-right orientation axis helper (`mini-axis`) is visible.
    pub show_axis_helper: bool,
}

/// Projected orientation axis node inside the top-right 3D compass widget.
#[derive(Debug, Clone, Copy)]
pub struct OrientationAxisNode {
    /// Camera preset triggered when clicked.
    pub preset: CameraViewPreset,
    /// Short label (`"X"`, `"-X"`, `"Y"`, `"-Y"`, `"Z"`, `"-Z"`).
    pub label: &'static str,
    /// Whether this is a positive axis (draws spoke + filled badge).
    pub positive: bool,
    /// Axis color.
    pub color: Color32,
    /// Projected screen position in logical viewport pixels.
    pub pos: Pos2,
    /// Hit & draw radius in pixels.
    pub radius: f32,
    /// Depth along camera back vector (sorted back-to-front).
    pub depth: f32,
}

/// Deterministic layout rects for the `bevy_egui` 3D HUD shared by painting and hit-testing.
#[derive(Debug, Clone)]
pub struct Hud3DLayout {
    /// Container rect of the left vertical tool strip.
    pub tool_strip_rect: Rect,
    /// 4 tool buttons `[Orbit, Translate, Rotate, Scale]`.
    pub tool_buttons: [(GizmoMode, Rect); 4],
    /// Container rect of the top action bar.
    pub action_bar_rect: Rect,
    /// `Global / Local` toggle button rect.
    pub space_rect: Rect,
    /// `Snap` toggle button rect.
    pub snap_rect: Rect,
    /// `Frame selected` button rect.
    pub frame_rect: Rect,
    /// `Reset` button rect.
    pub reset_rect: Rect,
    /// Top-right orientation compass center.
    pub compass_center: Pos2,
    /// Top-right orientation compass radius.
    pub compass_radius: f32,
    /// Depth-sorted (back-to-front) axis nodes for the compass.
    pub axis_nodes: [OrientationAxisNode; 6],
    /// `Persp` reset button below the compass.
    pub persp_rect: Rect,
    /// Whether the top-right orientation axis gizmo is enabled.
    pub show_axis_helper: bool,
}

impl Hud3DLayout {
    /// Computes all 3D HUD rects for `viewport` and `camera` with `axis_helper = true`.
    #[must_use]
    pub fn compute(viewport: Rect, camera: CameraPose) -> Self {
        Self::compute_with_axis_helper(viewport, camera, true)
    }

    /// Computes all 3D HUD rects for `viewport`, `camera`, and explicit `show_axis_helper`.
    #[must_use]
    pub fn compute_with_axis_helper(
        viewport: Rect,
        camera: CameraPose,
        show_axis_helper: bool,
    ) -> Self {
        // Leave clear space below the 36px 3D-edit banner at the top of the viewport.
        let top_y = viewport.top() + 48.0;
        let left_x = viewport.left() + 12.0;

        // 1. Left vertical ProUI tool strip (Q Orbit/Hand, W Move, E Rotate, R Scale).
        let btn_size = 32.0;
        let pad = 4.0;
        let gap = 4.0;
        let strip_w = btn_size + pad * 2.0;
        let strip_h = btn_size * 4.0 + gap * 3.0 + pad * 2.0;
        let tool_strip_rect = Rect::from_min_size(pos2(left_x, top_y), vec2(strip_w, strip_h));
        let modes = [
            GizmoMode::Orbit,
            GizmoMode::Translate,
            GizmoMode::Rotate,
            GizmoMode::Scale,
        ];
        let mut tool_buttons = [(GizmoMode::Orbit, Rect::NOTHING); 4];
        for (i, mode) in modes.into_iter().enumerate() {
            let y = tool_strip_rect.top() + pad + (i as f32) * (btn_size + gap);
            tool_buttons[i] = (
                mode,
                Rect::from_min_size(
                    pos2(tool_strip_rect.left() + pad, y),
                    vec2(btn_size, btn_size),
                ),
            );
        }

        // 2. Top horizontal ProUI action bar next to the tool strip.
        let bar_x = tool_strip_rect.right() + 10.0;
        let bar_h = 28.0;
        let inner_h = 22.0;
        let inner_y = top_y + (bar_h - inner_h) * 0.5;
        let mut cx = bar_x + 3.0;
        let space_rect = Rect::from_min_size(pos2(cx, inner_y), vec2(56.0, inner_h));
        cx = space_rect.right() + 1.0;
        let snap_rect = Rect::from_min_size(pos2(cx, inner_y), vec2(48.0, inner_h));
        cx = snap_rect.right() + 6.0;
        let frame_rect = Rect::from_min_size(pos2(cx, inner_y), vec2(54.0, inner_h));
        cx = frame_rect.right() + 1.0;
        let reset_rect = Rect::from_min_size(pos2(cx, inner_y), vec2(48.0, inner_h));
        let action_bar_rect = Rect::from_min_max(
            pos2(bar_x, top_y),
            pos2(reset_rect.right() + 3.0, top_y + bar_h),
        );

        // 3. Bottom-left 3D Orientation Axis Gizmo (1:1 ShanHaiBi `显示小坐标` placement),
        // keeping the top-right shading toggle bar and top-left runtime compass completely clear.
        let compass_radius = 35.0;
        let compass_center = pos2(
            (viewport.left() + 18.0 + compass_radius).min(
                (viewport.right() - compass_radius - 8.0).max(viewport.left() + compass_radius),
            ),
            (viewport.bottom() - 32.0 - compass_radius).max(viewport.top() + compass_radius + 8.0),
        );
        let persp_rect = Rect::from_center_size(
            pos2(compass_center.x, compass_center.y + compass_radius + 13.0),
            vec2(58.0, 19.0),
        );

        let axis_nodes = compute_orientation_nodes(compass_center, 23.0, camera);

        Self {
            tool_strip_rect,
            tool_buttons,
            action_bar_rect,
            space_rect,
            snap_rect,
            frame_rect,
            reset_rect,
            compass_center,
            compass_radius,
            axis_nodes,
            persp_rect,
            show_axis_helper,
        }
    }

    /// Hit-tests `pointer` against enabled 3D HUD orientation compass controls.
    #[must_use]
    pub fn hit_test(&self, pointer: Pos2) -> Option<Hud3DAction> {
        if self.show_axis_helper {
            if self.persp_rect.contains(pointer) {
                return Some(Hud3DAction::SetCameraView(CameraViewPreset::Perspective));
            }
            // Check compass axes front-to-back so closer axis badges win.
            for node in self.axis_nodes.iter().rev() {
                if (pointer - node.pos).length() <= node.radius + 3.0 {
                    return Some(Hud3DAction::SetCameraView(node.preset));
                }
            }
        }
        None
    }

    /// Returns `true` if `pointer` falls inside an enabled HUD container (prevents accidental canvas orbit).
    #[must_use]
    pub fn contains_pointer(&self, pointer: Pos2) -> bool {
        self.show_axis_helper
            && (self.persp_rect.contains(pointer)
                || (pointer - self.compass_center).length() <= self.compass_radius + 2.0)
    }
}

/// Paints the 3D viewport orientation compass (when `axis_helper` is enabled) and transform readout.
pub fn draw_3d_hud(painter: &Painter, viewport: Rect, hud: &Hud3DState) {
    let layout = Hud3DLayout::compute_with_axis_helper(viewport, hud.camera, hud.show_axis_helper);

    // 3. Top-right 3D Orientation Axis Gizmo (gated by `axis_helper`).
    if hud.show_axis_helper {
        draw_orientation_compass(painter, &layout, hud.hovered);
    }

    // 4. Hover tooltip for orientation compass controls.
    if let Some(hovered_action) = hud.hovered
        && let Some((tip, anchor)) = tooltip_for_action(&layout, hovered_action)
    {
        let galley = painter.layout_no_wrap(tip.into(), FontId::proportional(10.5), Color32::WHITE);
        let box_size = galley.size() + vec2(12.0, 6.0);
        let min_tip_x = viewport.left() + 8.0;
        let min_tip_y = viewport.top() + 40.0;
        let tip_rect = Rect::from_min_size(
            pos2(
                anchor.x.clamp(
                    min_tip_x,
                    (viewport.right() - box_size.x - 8.0).max(min_tip_x),
                ),
                anchor.y.clamp(
                    min_tip_y,
                    (viewport.bottom() - box_size.y - 8.0).max(min_tip_y),
                ),
            ),
            box_size,
        );
        painter.rect_filled(
            tip_rect,
            4.0,
            Color32::from_rgba_unmultiplied(18, 21, 26, 238),
        );
        painter.rect_stroke(
            tip_rect,
            4.0,
            Stroke::new(1.0, Color32::from_rgba_unmultiplied(255, 255, 255, 36)),
            StrokeKind::Inside,
        );
        painter.galley(tip_rect.min + vec2(6.0, 3.0), galley, Color32::WHITE);
    }
}

fn draw_pro_button(
    painter: &Painter,
    rect: Rect,
    active: bool,
    hovered: bool,
    active_tint: Color32,
    disabled: bool,
) {
    let cr = CornerRadius::same(4);
    let fill = if disabled {
        Color32::from_rgba_unmultiplied(PRO_BTN_IDLE.r(), PRO_BTN_IDLE.g(), PRO_BTN_IDLE.b(), 95)
    } else if active {
        active_tint
    } else if hovered {
        PRO_BTN_HOVER
    } else {
        PRO_BTN_IDLE
    };
    painter.rect_filled(rect, cr, fill);
    // ProUI top inner highlight hairline.
    if !disabled {
        let hi_alpha = if active { 48 } else { 32 };
        painter.line_segment(
            [
                pos2(rect.left() + 3.0, rect.top() + 1.0),
                pos2(rect.right() - 3.0, rect.top() + 1.0),
            ],
            Stroke::new(
                1.0,
                Color32::from_rgba_unmultiplied(255, 255, 255, hi_alpha),
            ),
        );
    }
    painter.rect_stroke(
        rect,
        cr,
        Stroke::new(0.8, Color32::from_rgba_unmultiplied(0, 0, 0, 72)),
        StrokeKind::Inside,
    );
}

fn draw_pro_text_button(
    painter: &Painter,
    rect: Rect,
    label: &str,
    active: bool,
    hovered: bool,
    active_tint: Color32,
    disabled: bool,
) {
    draw_pro_button(painter, rect, active, hovered, active_tint, disabled);
    let text_col = if disabled {
        Color32::from_rgba_unmultiplied(200, 206, 214, 110)
    } else if active {
        Color32::WHITE
    } else {
        Color32::from_rgb(232, 236, 242)
    };
    painter.text(
        rect.center(),
        Align2::CENTER_CENTER,
        label,
        FontId::proportional(11.0),
        text_col,
    );
}

fn draw_orientation_compass(painter: &Painter, layout: &Hud3DLayout, hovered: Option<Hud3DAction>) {
    let c = layout.compass_center;
    let r = layout.compass_radius;

    // Translucent dark sphere backdrop.
    painter.circle_filled(c, r, Color32::from_rgba_unmultiplied(24, 27, 33, 210));
    painter.circle_stroke(
        c,
        r,
        Stroke::new(1.0, Color32::from_rgba_unmultiplied(255, 255, 255, 26)),
    );

    for node in &layout.axis_nodes {
        let is_hovered = hovered == Some(Hud3DAction::SetCameraView(node.preset));
        let alpha = if node.depth < -0.25 && !is_hovered {
            0.55
        } else {
            1.0
        };
        let col = node.color.gamma_multiply(alpha);

        if node.positive {
            painter.line_segment([c, node.pos], Stroke::new(2.2, col));
            painter.circle_filled(node.pos, node.radius, col);
            if is_hovered {
                painter.circle_stroke(
                    node.pos,
                    node.radius + 1.5,
                    Stroke::new(1.5, Color32::WHITE),
                );
            }
            painter.text(
                node.pos,
                Align2::CENTER_CENTER,
                node.label,
                FontId::proportional(9.5),
                Color32::WHITE,
            );
        } else {
            painter.circle_filled(
                node.pos,
                node.radius,
                Color32::from_rgba_unmultiplied(24, 27, 33, 235),
            );
            painter.circle_stroke(
                node.pos,
                node.radius,
                Stroke::new(
                    if is_hovered { 2.0 } else { 1.4 },
                    if is_hovered { Color32::WHITE } else { col },
                ),
            );
        }
    }
    painter.circle_filled(c, 2.4, Color32::from_rgb(225, 230, 238));

    // Persp pill button beneath the compass.
    let persp_hovered = hovered == Some(Hud3DAction::SetCameraView(CameraViewPreset::Perspective));
    draw_pro_text_button(
        painter,
        layout.persp_rect,
        "透视",
        false,
        persp_hovered,
        PRO_ACCENT,
        false,
    );
}

fn tooltip_for_action(layout: &Hud3DLayout, action: Hud3DAction) -> Option<(&'static str, Pos2)> {
    let Hud3DAction::SetCameraView(preset) = action else {
        return None;
    };
    let text = match preset {
        CameraViewPreset::Perspective => "恢复默认透视视角",
        CameraViewPreset::Right => "右视图 (+X)",
        CameraViewPreset::Left => "左视图 (-X)",
        CameraViewPreset::Top => "顶视图 (+Y)",
        CameraViewPreset::Bottom => "底视图 (-Y)",
        CameraViewPreset::Front => "前视图 (+Z)",
        CameraViewPreset::Back => "后视图 (-Z)",
    };
    Some((
        text,
        pos2(
            (layout.compass_center.x - 16.0).max(8.0),
            (layout.compass_center.y - layout.compass_radius - 28.0).max(8.0),
        ),
    ))
}

fn compute_orientation_nodes(
    center: Pos2,
    arm: f32,
    camera: CameraPose,
) -> [OrientationAxisNode; 6] {
    let pos = camera.position;
    let target = camera.target;
    let forward = normalize3([target[0] - pos[0], target[1] - pos[1], target[2] - pos[2]]);
    let raw_right = cross3(forward, [0.0, 1.0, 0.0]);
    let right_len =
        (raw_right[0] * raw_right[0] + raw_right[1] * raw_right[1] + raw_right[2] * raw_right[2])
            .sqrt();
    let right = if right_len.is_finite() && right_len > 1e-4 {
        [
            raw_right[0] / right_len,
            raw_right[1] / right_len,
            raw_right[2] / right_len,
        ]
    } else {
        [1.0, 0.0, 0.0]
    };
    let up = normalize3(cross3(right, forward));
    let back = [-forward[0], -forward[1], -forward[2]];

    let specs: [(CameraViewPreset, &str, bool, [f32; 3], Color32); 6] = [
        (
            CameraViewPreset::Right,
            "X",
            true,
            [1.0, 0.0, 0.0],
            AXIS_RED,
        ),
        (
            CameraViewPreset::Left,
            "-X",
            false,
            [-1.0, 0.0, 0.0],
            AXIS_RED,
        ),
        (
            CameraViewPreset::Top,
            "Y",
            true,
            [0.0, 1.0, 0.0],
            AXIS_GREEN,
        ),
        (
            CameraViewPreset::Bottom,
            "-Y",
            false,
            [0.0, -1.0, 0.0],
            AXIS_GREEN,
        ),
        (
            CameraViewPreset::Front,
            "Z",
            true,
            [0.0, 0.0, 1.0],
            AXIS_BLUE,
        ),
        (
            CameraViewPreset::Back,
            "-Z",
            false,
            [0.0, 0.0, -1.0],
            AXIS_BLUE,
        ),
    ];

    let mut nodes = specs.map(|(preset, label, positive, vec, color)| {
        let sx = dot3(vec, right);
        let sy = dot3(vec, up);
        let depth = dot3(vec, back);
        OrientationAxisNode {
            preset,
            label,
            positive,
            color,
            pos: pos2(center.x + sx * arm, center.y - sy * arm),
            radius: if positive { 8.5 } else { 5.2 },
            depth,
        }
    });
    nodes.sort_by(|a, b| a.depth.total_cmp(&b.depth));
    nodes
}

fn normalize3(v: [f32; 3]) -> [f32; 3] {
    let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if len < 1e-6 {
        [0.0, 0.0, 1.0]
    } else {
        [v[0] / len, v[1] / len, v[2] / len]
    }
}

fn cross3(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn dot3(a: [f32; 3], b: [f32; 3]) -> f32 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// Computes the camera horizontal yaw in radians from a [`CameraPose`] (`0.0` = looking North `-Z`).
#[must_use]
pub fn camera_yaw_rad_from_pose(camera: CameraPose) -> f32 {
    let dx = camera.position[0] - camera.target[0];
    let dz = camera.position[2] - camera.target[2];
    let horiz_sq = dx * dx + dz * dz;
    if !horiz_sq.is_finite() || horiz_sq < 1e-8 {
        0.0
    } else {
        dx.atan2(dz)
    }
}

/// Computes the screen-space bounding rect for [`TwinCompassSettings`] inside `viewport`.
#[must_use]
pub fn compute_runtime_compass_rect(
    viewport: Rect,
    compass: &TwinCompassSettings,
    artboard_scale: f32,
) -> Rect {
    let scale_mul = if compass.scale_compensation {
        1.0
    } else {
        artboard_scale.clamp(0.25, 4.0)
    };
    let w = (compass.size[0].abs() * scale_mul).clamp(16.0, viewport.width().max(16.0));
    let h = (compass.size[1].abs() * scale_mul).clamp(16.0, viewport.height().max(16.0));
    let ox = compass.offset[0] * scale_mul;
    let oy = compass.offset[1] * scale_mul;
    // 1:1 ShanHaiBi `指北针`: anchored to the top-left corner of the 3D viewport (`offset = [left, top]`).
    let min_x =
        (viewport.left() + ox).clamp(viewport.left(), (viewport.right() - w).max(viewport.left()));
    let min_y =
        (viewport.top() + oy).clamp(viewport.top(), (viewport.bottom() - h).max(viewport.top()));
    Rect::from_min_size(pos2(min_x, min_y), vec2(w, h))
}

/// Draws the runtime 3D compass (`TwinCompassSettings`) in standalone 3D scenes and embedded `twin_scene` viewports.
pub fn draw_runtime_compass(
    painter: &Painter,
    viewport: Rect,
    compass: &TwinCompassSettings,
    camera_yaw_rad: f32,
    artboard_scale: f32,
    alpha: f32,
    textures: &FxHashMap<String, (TextureId, [f32; 2])>,
) {
    if !compass.visible || !viewport.is_positive() || alpha <= 0.005 {
        return;
    }

    let rect = compute_runtime_compass_rect(viewport, compass, artboard_scale);
    let center = rect.center();
    let radius = rect.width().min(rect.height()) * 0.5;
    let alpha_clamped = alpha.clamp(0.0, 1.0);
    let alpha_u8 = (255.0 * alpha_clamped).round() as u8;
    let tint = Color32::from_rgba_unmultiplied(255, 255, 255, alpha_u8);
    let uv_full = Rect::from_min_max(pos2(0.0, 0.0), pos2(1.0, 1.0));

    // 1. Dial background: custom texture if loaded, otherwise crisp vector dial.
    if let Some(bg_key) = compass.background_image.as_deref()
        && let Some(&(tex_id, [tw, th])) = textures.get(bg_key)
        && tw > 0.0
        && th > 0.0
    {
        painter.image(tex_id, rect, uv_full, tint);
    } else {
        painter.circle_filled(
            center,
            radius,
            Color32::from_rgba_unmultiplied(18, 24, 34, (215.0 * alpha_clamped) as u8),
        );
        painter.circle_stroke(
            center,
            radius,
            Stroke::new(
                1.2,
                Color32::from_rgba_unmultiplied(148, 178, 212, (140.0 * alpha_clamped) as u8),
            ),
        );
        // Cardinal tick marks & 'N' marker.
        for (i, label) in [(0, "N"), (1, "E"), (2, "S"), (3, "W")] {
            let ang = (i as f32) * std::f32::consts::FRAC_PI_2 - std::f32::consts::FRAC_PI_2;
            let dir = vec2(ang.cos(), ang.sin());
            let inner = center + dir * (radius * 0.76);
            let outer = center + dir * (radius * 0.94);
            painter.line_segment(
                [inner, outer],
                Stroke::new(
                    if i == 0 { 1.6 } else { 1.0 },
                    if i == 0 {
                        AXIS_RED.gamma_multiply(alpha_clamped)
                    } else {
                        Color32::from_rgba_unmultiplied(
                            180,
                            198,
                            218,
                            (150.0 * alpha_clamped) as u8,
                        )
                    },
                ),
            );
            if radius >= 18.0 {
                let text_pos = center + dir * (radius * 0.58);
                painter.text(
                    text_pos,
                    Align2::CENTER_CENTER,
                    label,
                    FontId::proportional((radius * 0.32).clamp(7.5, 11.0)),
                    if i == 0 {
                        AXIS_RED.gamma_multiply(alpha_clamped)
                    } else {
                        Color32::from_rgba_unmultiplied(
                            195,
                            208,
                            224,
                            (170.0 * alpha_clamped) as u8,
                        )
                    },
                );
            }
        }
    }

    // 2. Rotated needle (`-camera_yaw_rad`): custom needle texture or vector diamond needle.
    let needle_angle = -camera_yaw_rad;
    let (sin_a, cos_a) = needle_angle.sin_cos();
    let rotate_offset = |v: egui::Vec2| {
        pos2(
            center.x + v.x * cos_a - v.y * sin_a,
            center.y + v.x * sin_a + v.y * cos_a,
        )
    };

    if let Some(needle_key) = compass.needle_image.as_deref()
        && let Some(&(tex_id, [tw, th])) = textures.get(needle_key)
        && tw > 0.0
        && th > 0.0
    {
        let hw = rect.width() * 0.5;
        let hh = rect.height() * 0.5;
        let corners = [
            (rotate_offset(vec2(-hw, -hh)), pos2(0.0, 0.0)),
            (rotate_offset(vec2(hw, -hh)), pos2(1.0, 0.0)),
            (rotate_offset(vec2(hw, hh)), pos2(1.0, 1.0)),
            (rotate_offset(vec2(-hw, hh)), pos2(0.0, 1.0)),
        ];
        let mut mesh = Mesh::with_texture(tex_id);
        for (pos, uv) in corners {
            mesh.vertices.push(Vertex {
                pos,
                uv,
                color: tint,
            });
        }
        mesh.indices.extend_from_slice(&[0, 1, 2, 0, 2, 3]);
        painter.add(Shape::mesh(mesh));
    } else {
        let tip_len = radius * 0.68;
        let side_w = (radius * 0.19).max(3.0);
        let north_tip = rotate_offset(vec2(0.0, -tip_len));
        let south_tip = rotate_offset(vec2(0.0, tip_len));
        let east_wing = rotate_offset(vec2(side_w, 0.0));
        let west_wing = rotate_offset(vec2(-side_w, 0.0));

        painter.add(Shape::Path(PathShape::convex_polygon(
            vec![north_tip, east_wing, west_wing],
            AXIS_RED.gamma_multiply(alpha_clamped),
            Stroke::NONE,
        )));
        painter.add(Shape::Path(PathShape::convex_polygon(
            vec![south_tip, west_wing, east_wing],
            Color32::from_rgba_unmultiplied(210, 222, 236, (220.0 * alpha_clamped) as u8),
            Stroke::NONE,
        )));
        painter.circle_filled(
            center,
            (radius * 0.1).clamp(1.8, 3.5),
            Color32::from_rgba_unmultiplied(245, 248, 255, alpha_u8),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hit_tests_tool_strip_action_bar_and_compass() {
        let vp = Rect::from_min_size(Pos2::ZERO, vec2(1280.0, 720.0));
        let layout = Hud3DLayout::compute(vp, CameraPose::default());

        // Bottom-left placement (1:1 ShanHaiBi `显示小坐标`).
        assert!(
            layout.compass_center.x < vp.center().x && layout.compass_center.y > vp.center().y,
            "axis helper should sit in bottom-left quadrant, got {:?}",
            layout.compass_center
        );
        assert_eq!(layout.hit_test(layout.tool_buttons[1].1.center()), None);
        assert_eq!(layout.hit_test(layout.space_rect.center()), None);
        assert_eq!(layout.hit_test(layout.snap_rect.center()), None);
        assert_eq!(
            layout.hit_test(layout.persp_rect.center()),
            Some(Hud3DAction::SetCameraView(CameraViewPreset::Perspective))
        );
        let front_node = layout.axis_nodes.last().unwrap();
        assert_eq!(
            layout.hit_test(front_node.pos),
            Some(Hud3DAction::SetCameraView(front_node.preset))
        );

        let hidden_axis = Hud3DLayout::compute_with_axis_helper(vp, CameraPose::default(), false);
        assert_eq!(hidden_axis.hit_test(hidden_axis.persp_rect.center()), None);
        assert!(!hidden_axis.contains_pointer(hidden_axis.compass_center));
    }

    #[test]
    fn runtime_compass_honors_offset_size_scale_compensation_and_yaw() {
        let vp = Rect::from_min_size(Pos2::ZERO, vec2(1280.0, 720.0));
        let mut compass = TwinCompassSettings {
            visible: true,
            offset: [20.0, 24.0],
            size: [48.0, 48.0],
            background_image: None,
            needle_image: None,
            scale_compensation: true,
        };
        let r_comp = compute_runtime_compass_rect(vp, &compass, 0.5);
        assert_eq!(r_comp.size(), vec2(48.0, 48.0));
        assert!((r_comp.left() - 20.0).abs() < 1e-3);
        assert!((r_comp.top() - 24.0).abs() < 1e-3);

        compass.scale_compensation = false;
        let r_scaled = compute_runtime_compass_rect(vp, &compass, 0.5);
        assert_eq!(r_scaled.size(), vec2(24.0, 24.0));

        let ctx = egui::Context::default();
        ctx.begin_pass(egui::RawInput {
            screen_rect: Some(vp),
            ..Default::default()
        });
        let painter = ctx.layer_painter(egui::LayerId::background());
        let textures = FxHashMap::default();
        draw_runtime_compass(&painter, vp, &compass, 0.75, 1.0, 1.0, &textures);
        let mut out = ctx.end_pass();
        out.textures_delta.clear();
        assert!(
            !out.shapes.is_empty(),
            "visible runtime compass must emit shapes"
        );

        let yaw = camera_yaw_rad_from_pose(CameraPose {
            position: [10.0, 5.0, 0.0],
            target: [0.0, 0.0, 0.0],
        });
        assert!((yaw - std::f32::consts::FRAC_PI_2).abs() < 1e-4);
    }
}
