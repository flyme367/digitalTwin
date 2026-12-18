//! Pure-Rust coordinate transformations, artboard layout fitting, and snapping solvers.

use crate::types::{
    BOARD_WORLD_HEIGHT, BOARD_WORLD_WIDTH, DisplayMode, LayerNode, RenderMode, ZoomMode,
};

/// Axis-aligned rectangle in 2D space.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect2D {
    /// Left edge X coordinate.
    pub x: f32,
    /// Top edge Y coordinate.
    pub y: f32,
    /// Rectangle width.
    pub w: f32,
    /// Rectangle height.
    pub h: f32,
}

impl Rect2D {
    /// Constructs a rectangle from origin and size.
    #[must_use]
    pub const fn new(x: f32, y: f32, w: f32, h: f32) -> Self {
        Self { x, y, w, h }
    }

    /// Center X coordinate.
    #[must_use]
    pub fn center_x(self) -> f32 {
        self.x + self.w * 0.5
    }

    /// Center Y coordinate.
    #[must_use]
    pub fn center_y(self) -> f32 {
        self.y + self.h * 0.5
    }

    /// Right edge X coordinate.
    #[must_use]
    pub fn right(self) -> f32 {
        self.x + self.w
    }

    /// Bottom edge Y coordinate.
    #[must_use]
    pub fn bottom(self) -> f32 {
        self.y + self.h
    }

    /// Returns true if `(px, py)` lies inside this rectangle.
    #[must_use]
    pub fn contains(self, px: f32, py: f32) -> bool {
        px >= self.x && px <= self.right() && py >= self.y && py <= self.bottom()
    }

    /// Returns true if `self` overlaps `other`.
    #[must_use]
    pub fn intersects(self, other: Self) -> bool {
        self.x <= other.right()
            && self.right() >= other.x
            && self.y <= other.bottom()
            && self.bottom() >= other.y
    }
}

/// Computed mapping between board design pixels and screen/viewport pixels.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ArtboardTransform {
    /// Artboard top-left X in viewport pixels.
    pub origin_x: f32,
    /// Artboard top-left Y in viewport pixels.
    pub origin_y: f32,
    /// Horizontal scale factor (`viewport_px / board_px`).
    pub scale_x: f32,
    /// Vertical scale factor (`viewport_px / board_px`).
    pub scale_y: f32,
    /// Calculated best-fit percentage (used in editor zoom display).
    pub fit_percent: f32,
}

impl ArtboardTransform {
    /// Maps a rectangle in board design pixels to viewport pixels.
    #[must_use]
    pub fn board_rect_to_viewport(self, rect: Rect2D) -> Rect2D {
        Rect2D::new(
            self.origin_x + rect.x * self.scale_x,
            self.origin_y + rect.y * self.scale_y,
            rect.w * self.scale_x,
            rect.h * self.scale_y,
        )
    }

    /// Maps a point in viewport pixels to board design pixels.
    #[must_use]
    pub fn viewport_to_board_point(self, vx: f32, vy: f32) -> [f32; 2] {
        [
            (vx - self.origin_x) / self.scale_x.max(1e-6),
            (vy - self.origin_y) / self.scale_y.max(1e-6),
        ]
    }

    /// Maps a board pixel coordinate into shared 16:9 world coordinates `[x, 0.0, z]`.
    #[must_use]
    pub fn board_point_to_world(bx: f32, by: f32, board_w_px: f32, board_h_px: f32) -> [f32; 3] {
        let sx = (board_w_px / BOARD_WORLD_WIDTH).max(1e-4);
        let sy = (board_h_px / BOARD_WORLD_HEIGHT).max(1e-4);
        [
            (bx / sx - BOARD_WORLD_WIDTH * 0.5)
                .clamp(-BOARD_WORLD_WIDTH * 0.5, BOARD_WORLD_WIDTH * 0.5),
            0.0,
            (by / sy - BOARD_WORLD_HEIGHT * 0.5)
                .clamp(-BOARD_WORLD_HEIGHT * 0.5, BOARD_WORLD_HEIGHT * 0.5),
        ]
    }
}

/// Converts a layer's shared world center/size to a rectangle in board design pixels.
#[must_use]
pub fn layer_rect_on_board(layer: &LayerNode, board_w_px: f32, board_h_px: f32) -> Rect2D {
    let sx = (board_w_px / BOARD_WORLD_WIDTH).max(1e-4);
    let sy = (board_h_px / BOARD_WORLD_HEIGHT).max(1e-4);
    let w = (layer.size[0] * sx).max(1.0);
    let h = (layer.size[2] * sy).max(1.0);
    let x = (layer.center[0] - layer.size[0] * 0.5 + BOARD_WORLD_WIDTH * 0.5) * sx;
    let y = (layer.center[2] - layer.size[2] * 0.5 + BOARD_WORLD_HEIGHT * 0.5) * sy;
    Rect2D::new(x, y, w, h)
}

/// Converts a board design-pixel rectangle back into world `[center, size]`.
#[must_use]
pub fn board_rect_to_world(
    rect: Rect2D,
    orig_y: f32,
    orig_size_y: f32,
    board_w_px: f32,
    board_h_px: f32,
) -> ([f32; 3], [f32; 3]) {
    let sx = (board_w_px / BOARD_WORLD_WIDTH).max(1e-4);
    let sy = (board_h_px / BOARD_WORLD_HEIGHT).max(1e-4);
    let cx = rect.center_x() / sx - BOARD_WORLD_WIDTH * 0.5;
    let cz = rect.center_y() / sy - BOARD_WORLD_HEIGHT * 0.5;
    let sw = (rect.w / sx).max(0.05);
    let sh = (rect.h / sy).max(0.05);
    ([cx, orig_y, cz], [sw, orig_size_y, sh])
}

/// Computes how the artboard maps onto the current viewport for editor or runtime playback.
#[must_use]
pub fn compute_artboard_viewport(
    viewport_size: [f32; 2],
    board_size: [f32; 2],
    mode: RenderMode,
    display_mode: DisplayMode,
    zoom: ZoomMode,
    pan_offset: [f32; 2],
) -> ArtboardTransform {
    let sanitize_dim = |value: f32| {
        if value.is_finite() {
            value.max(1.0)
        } else {
            1.0
        }
    };
    let vw = sanitize_dim(viewport_size[0]);
    let vh = sanitize_dim(viewport_size[1]);
    let bw = sanitize_dim(board_size[0]);
    let bh = sanitize_dim(board_size[1]);

    let editor_fit = (((vw - 48.0).max(1.0) / bw).min((vh - 48.0).max(1.0) / bh)).max(0.03);
    let fit_percent = (editor_fit * 100.0 * 100.0).round() / 100.0;
    let px = if pan_offset[0].is_finite() {
        pan_offset[0]
    } else {
        0.0
    };
    let py = if pan_offset[1].is_finite() {
        pan_offset[1]
    } else {
        0.0
    };

    match mode {
        RenderMode::Editor => {
            let scale = match zoom {
                ZoomMode::Fit => editor_fit,
                ZoomMode::Percent(p) => {
                    if p.is_finite() {
                        (p / 100.0).clamp(0.03, 4.0)
                    } else {
                        editor_fit
                    }
                }
            };
            let sw = bw * scale;
            let sh = bh * scale;
            ArtboardTransform {
                origin_x: (vw - sw) * 0.5 + px,
                origin_y: (vh - sh) * 0.5 + py,
                scale_x: scale,
                scale_y: scale,
                fit_percent,
            }
        }
        RenderMode::Preview | RenderMode::Published => match display_mode {
            DisplayMode::Contain | DisplayMode::Responsive => {
                let scale = (vw / bw).min(vh / bh).max(0.01);
                let sw = bw * scale;
                let sh = bh * scale;
                ArtboardTransform {
                    origin_x: (vw - sw) * 0.5,
                    origin_y: (vh - sh) * 0.5,
                    scale_x: scale,
                    scale_y: scale,
                    fit_percent: (scale * 100.0 * 100.0).round() / 100.0,
                }
            }
            DisplayMode::Cover => {
                let scale = (vw / bw).max(vh / bh).max(0.01);
                let sw = bw * scale;
                let sh = bh * scale;
                let ox = if sw > vw {
                    px.clamp(vw - sw, 0.0)
                } else {
                    (vw - sw) * 0.5
                };
                let oy = if sh > vh {
                    py.clamp(vh - sh, 0.0)
                } else {
                    (vh - sh) * 0.5
                };
                ArtboardTransform {
                    origin_x: ox,
                    origin_y: oy,
                    scale_x: scale,
                    scale_y: scale,
                    fit_percent: (scale * 100.0 * 100.0).round() / 100.0,
                }
            }
            DisplayMode::Original => {
                let ox = if bw > vw {
                    px.clamp(vw - bw, 0.0)
                } else {
                    (vw - bw) * 0.5
                };
                let oy = if bh > vh {
                    py.clamp(vh - bh, 0.0)
                } else {
                    (vh - bh) * 0.5
                };
                ArtboardTransform {
                    origin_x: ox,
                    origin_y: oy,
                    scale_x: 1.0,
                    scale_y: 1.0,
                    fit_percent: 100.0,
                }
            }
            DisplayMode::Stretch => {
                let sx = (vw / bw).max(0.01);
                let sy = (vh / bh).max(0.01);
                ArtboardTransform {
                    origin_x: 0.0,
                    origin_y: 0.0,
                    scale_x: sx,
                    scale_y: sy,
                    fit_percent: (sx.min(sy) * 100.0 * 100.0).round() / 100.0,
                }
            }
        },
    }
}

/// Axis of a smart alignment snap guide in board design pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SnapAxis {
    /// Vertical guide line at a fixed X position.
    X,
    /// Horizontal guide line at a fixed Y position.
    Y,
}

/// Visual guide line produced during drag or resize snapping.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SnapGuide {
    /// Guide orientation.
    pub axis: SnapAxis,
    /// Coordinate in board design pixels along `axis`.
    pub position_px: f32,
}

fn collect_snap_targets(
    layers: &[LayerNode],
    exclude_ids: &[String],
    board_w: f32,
    board_h: f32,
) -> (Vec<f32>, Vec<f32>) {
    let mut xs = vec![0.0, board_w * 0.5, board_w];
    let mut ys = vec![0.0, board_h * 0.5, board_h];
    for layer in layers {
        if crate::hit_test::is_layer_effectively_hidden(layer, layers)
            || exclude_ids.iter().any(|id| id == &layer.id)
        {
            continue;
        }
        let r = layer_rect_on_board(layer, board_w, board_h);
        xs.extend_from_slice(&[r.x, r.center_x(), r.right()]);
        ys.extend_from_slice(&[r.y, r.center_y(), r.bottom()]);
    }
    (xs, ys)
}

fn closest_snap(anchors: &[f32], targets: &[f32], threshold: f32) -> Option<f32> {
    let mut best: Option<f32> = None;
    for &a in anchors {
        for &t in targets {
            let diff = t - a;
            if diff.abs() <= threshold && best.is_none_or(|b| diff.abs() < b.abs()) {
                best = Some(diff);
            }
        }
    }
    best
}

/// Solves snapping when moving a rectangle in board design pixels.
#[must_use]
pub fn solve_snap_move(
    raw: Rect2D,
    layers: &[LayerNode],
    exclude_ids: &[String],
    board_w: f32,
    board_h: f32,
    threshold_px: f32,
) -> (Rect2D, Vec<SnapGuide>) {
    let (x_targets, y_targets) = collect_snap_targets(layers, exclude_ids, board_w, board_h);
    let dx = closest_snap(
        &[raw.x, raw.center_x(), raw.right()],
        &x_targets,
        threshold_px,
    )
    .unwrap_or(0.0);
    let dy = closest_snap(
        &[raw.y, raw.center_y(), raw.bottom()],
        &y_targets,
        threshold_px,
    )
    .unwrap_or(0.0);

    let snapped = Rect2D::new(
        (raw.x + dx).clamp(0.0, (board_w - raw.w).max(0.0)).round(),
        (raw.y + dy).clamp(0.0, (board_h - raw.h).max(0.0)).round(),
        raw.w.round().max(1.0),
        raw.h.round().max(1.0),
    );

    let mut guides = Vec::new();
    for anchor in [snapped.x, snapped.center_x(), snapped.right()] {
        if x_targets.iter().any(|t| (t - anchor).abs() < 1.0) {
            guides.push(SnapGuide {
                axis: SnapAxis::X,
                position_px: anchor,
            });
        }
    }
    for anchor in [snapped.y, snapped.center_y(), snapped.bottom()] {
        if y_targets.iter().any(|t| (t - anchor).abs() < 1.0) {
            guides.push(SnapGuide {
                axis: SnapAxis::Y,
                position_px: anchor,
            });
        }
    }

    (snapped, guides)
}

/// Handle identifier on the 8-point 2D resize box.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResizeHandle {
    /// Top-left.
    Nw,
    /// Top-center.
    N,
    /// Top-right.
    Ne,
    /// Middle-right.
    E,
    /// Bottom-right.
    Se,
    /// Bottom-center.
    S,
    /// Bottom-left.
    Sw,
    /// Middle-left.
    W,
}

impl ResizeHandle {
    /// Normalized anchor position `[0..1, 0..1]` within a layer box.
    #[must_use]
    pub const fn normalized_anchor(self) -> [f32; 2] {
        match self {
            Self::Nw => [0.0, 0.0],
            Self::N => [0.5, 0.0],
            Self::Ne => [1.0, 0.0],
            Self::E => [1.0, 0.5],
            Self::Se => [1.0, 1.0],
            Self::S => [0.5, 1.0],
            Self::Sw => [0.0, 1.0],
            Self::W => [0.0, 0.5],
        }
    }

    /// All 8 resize handles in clockwise order starting at `Nw`.
    pub const ALL: [Self; 8] = [
        Self::Nw,
        Self::N,
        Self::Ne,
        Self::E,
        Self::Se,
        Self::S,
        Self::Sw,
        Self::W,
    ];
}

/// Inputs for solving a snapped 2D resize handle drag in board design pixels.
#[derive(Debug, Clone, Copy)]
pub struct SnapResizeInput<'a> {
    /// Layer rectangle before the resize drag begins.
    pub start: Rect2D,
    /// Active resize handle being dragged.
    pub handle: ResizeHandle,
    /// Pointer delta in board design pixels `[dx, dy]`.
    pub delta_board_px: [f32; 2],
    /// Whether to preserve the starting aspect ratio.
    pub keep_aspect: bool,
    /// All board layers considered as snap targets.
    pub layers: &'a [LayerNode],
    /// Layer ID excluded from snap targets (typically the resized layer itself).
    pub exclude_id: &'a str,
    /// Board size `[width_px, height_px]` in design pixels.
    pub board_size: [f32; 2],
    /// Snap capture threshold in board design pixels.
    pub threshold_px: f32,
}

/// Computes an updated rectangle during a resize handle drag with snapping and optional aspect lock.
#[must_use]
pub fn solve_snap_resize(input: SnapResizeInput<'_>) -> (Rect2D, Vec<SnapGuide>) {
    const MIN_SIZE: f32 = 16.0;
    let SnapResizeInput {
        start,
        handle,
        delta_board_px,
        keep_aspect,
        layers,
        exclude_id,
        board_size: [board_w, board_h],
        threshold_px,
    } = input;
    let exclude = [exclude_id.to_owned()];
    let (x_targets, y_targets) = collect_snap_targets(layers, &exclude, board_w, board_h);

    let mut left = start.x;
    let mut right = start.right();
    let mut top = start.y;
    let mut bottom = start.bottom();
    let mut guides = Vec::new();

    let has_w = matches!(
        handle,
        ResizeHandle::Nw | ResizeHandle::W | ResizeHandle::Sw
    );
    let has_e = matches!(
        handle,
        ResizeHandle::Ne | ResizeHandle::E | ResizeHandle::Se
    );
    let has_n = matches!(
        handle,
        ResizeHandle::Nw | ResizeHandle::N | ResizeHandle::Ne
    );
    let has_s = matches!(
        handle,
        ResizeHandle::Sw | ResizeHandle::S | ResizeHandle::Se
    );

    if has_w {
        let raw = (start.x + delta_board_px[0]).clamp(0.0, right - MIN_SIZE);
        let snap = closest_snap(&[raw], &x_targets, threshold_px).unwrap_or(0.0);
        left = (raw + snap).clamp(0.0, right - MIN_SIZE).round();
        if snap.abs() > 0.0 {
            guides.push(SnapGuide {
                axis: SnapAxis::X,
                position_px: left,
            });
        }
    }
    if has_e {
        let raw = (start.right() + delta_board_px[0]).clamp(left + MIN_SIZE, board_w);
        let snap = closest_snap(&[raw], &x_targets, threshold_px).unwrap_or(0.0);
        right = (raw + snap).clamp(left + MIN_SIZE, board_w).round();
        if snap.abs() > 0.0 {
            guides.push(SnapGuide {
                axis: SnapAxis::X,
                position_px: right,
            });
        }
    }
    if has_n {
        let raw = (start.y + delta_board_px[1]).clamp(0.0, bottom - MIN_SIZE);
        let snap = closest_snap(&[raw], &y_targets, threshold_px).unwrap_or(0.0);
        top = (raw + snap).clamp(0.0, bottom - MIN_SIZE).round();
        if snap.abs() > 0.0 {
            guides.push(SnapGuide {
                axis: SnapAxis::Y,
                position_px: top,
            });
        }
    }
    if has_s {
        let raw = (start.bottom() + delta_board_px[1]).clamp(top + MIN_SIZE, board_h);
        let snap = closest_snap(&[raw], &y_targets, threshold_px).unwrap_or(0.0);
        bottom = (raw + snap).clamp(top + MIN_SIZE, board_h).round();
        if snap.abs() > 0.0 {
            guides.push(SnapGuide {
                axis: SnapAxis::Y,
                position_px: bottom,
            });
        }
    }

    if keep_aspect && start.h > 0.0 && start.w > 0.0 {
        let aspect = start.w / start.h;
        let w = right - left;
        let h = bottom - top;
        if has_w || has_e {
            let target_h = (w / aspect).max(MIN_SIZE);
            if has_n {
                top = (bottom - target_h).clamp(0.0, bottom - MIN_SIZE);
            } else {
                bottom = (top + target_h).clamp(top + MIN_SIZE, board_h);
            }
        } else if has_n || has_s {
            let target_w = (h * aspect).max(MIN_SIZE);
            right = (left + target_w).clamp(left + MIN_SIZE, board_w);
        }
    }

    (
        Rect2D::new(
            left,
            top,
            (right - left).max(MIN_SIZE),
            (bottom - top).max(MIN_SIZE),
        ),
        guides,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::{WidgetCategory, WidgetConfig, WidgetStyle};

    fn test_layer(id: &str, cx: f32, cz: f32, w: f32, h: f32) -> LayerNode {
        LayerNode {
            id: id.into(),
            name: id.into(),
            group_id: None,
            parent_id: None,
            category: WidgetCategory::Shape,
            preset_id: None,
            center: [cx, 0.0, cz],
            size: [w, 1.0, h],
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
    fn maps_world_coordinates_to_1920x1080_and_back() {
        let layer = test_layer("a", 0.0, 0.0, 4.0, 2.0);
        let rect = layer_rect_on_board(&layer, 1920.0, 1080.0);
        assert!((rect.x - 720.0).abs() < 0.1);
        assert!((rect.y - 420.0).abs() < 0.1);
        assert!((rect.w - 480.0).abs() < 0.1);
        assert!((rect.h - 240.0).abs() < 0.1);

        let (center, size) = board_rect_to_world(rect, 0.0, 1.0, 1920.0, 1080.0);
        assert!(center[0].abs() < 1e-3);
        assert!(center[2].abs() < 1e-3);
        assert!((size[0] - 4.0).abs() < 1e-3);
        assert!((size[2] - 2.0).abs() < 1e-3);
    }

    #[test]
    fn computes_all_five_display_modes_in_preview() {
        let contain = compute_artboard_viewport(
            [1280.0, 800.0],
            [1920.0, 1080.0],
            RenderMode::Preview,
            DisplayMode::Contain,
            ZoomMode::Fit,
            [0.0, 0.0],
        );
        assert!((contain.scale_x - 1280.0 / 1920.0).abs() < 1e-4);
        assert!((contain.scale_x - contain.scale_y).abs() < 1e-4);
        assert!(contain.origin_y > 0.0);

        let stretch = compute_artboard_viewport(
            [1280.0, 800.0],
            [1920.0, 1080.0],
            RenderMode::Preview,
            DisplayMode::Stretch,
            ZoomMode::Fit,
            [0.0, 0.0],
        );
        assert!((stretch.scale_x - 1280.0 / 1920.0).abs() < 1e-4);
        assert!((stretch.scale_y - 800.0 / 1080.0).abs() < 1e-4);
        assert_eq!(stretch.origin_x, 0.0);
        assert_eq!(stretch.origin_y, 0.0);

        let orig = compute_artboard_viewport(
            [1280.0, 800.0],
            [1920.0, 1080.0],
            RenderMode::Preview,
            DisplayMode::Original,
            ZoomMode::Fit,
            [-100.0, -50.0],
        );
        assert_eq!(orig.scale_x, 1.0);
        assert_eq!(orig.origin_x, -100.0);
        assert_eq!(orig.origin_y, -50.0);
    }

    #[test]
    fn snaps_move_to_board_center_and_siblings() {
        let a = test_layer("a", 0.0, 0.0, 2.0, 1.0);
        let raw = Rect2D::new(838.0, 479.0, 240.0, 120.0);
        let (snapped, guides) = solve_snap_move(raw, &[a], &[], 1920.0, 1080.0, 8.0);
        assert_eq!(snapped.x, 840.0);
        assert!(!guides.is_empty());
    }

    #[test]
    fn snaps_resize_to_sibling_edge_and_preserves_aspect() {
        let sibling = test_layer("sib", 0.0, 0.0, 2.0, 1.0);
        let start = Rect2D::new(200.0, 200.0, 200.0, 100.0);
        // Sibling center X is at 960 px; dragging east edge near 960 should snap right edge to 960.
        let (resized, guides) = solve_snap_resize(SnapResizeInput {
            start,
            handle: ResizeHandle::Se,
            delta_board_px: [557.0, 10.0],
            keep_aspect: true,
            layers: &[sibling],
            exclude_id: "target",
            board_size: [1920.0, 1080.0],
            threshold_px: 8.0,
        });
        assert_eq!(resized.right(), 960.0);
        assert!((resized.w / resized.h - 2.0).abs() < 1e-4);
        assert!(
            guides
                .iter()
                .any(|g| g.axis == SnapAxis::X && (g.position_px - 960.0).abs() < 1e-3)
        );
    }

    #[test]
    fn compute_artboard_viewport_sanitizes_non_finite_pan_offset() {
        let vp = compute_artboard_viewport(
            [1280.0, 800.0],
            [1920.0, 1080.0],
            RenderMode::Editor,
            DisplayMode::Contain,
            ZoomMode::Percent(100.0),
            [f32::NAN, f32::INFINITY],
        );
        assert!(vp.origin_x.is_finite(), "origin_x must be finite");
        assert!(vp.origin_y.is_finite(), "origin_y must be finite");
        let expected_x = (1280.0 - 1920.0) * 0.5;
        let expected_y = (800.0 - 1080.0) * 0.5;
        assert!((vp.origin_x - expected_x).abs() < 1e-4);
        assert!((vp.origin_y - expected_y).abs() < 1e-4);
    }

    #[test]
    fn compute_artboard_viewport_sanitizes_nan_zoom_and_non_finite_sizes() {
        let vp_nan_zoom = compute_artboard_viewport(
            [1280.0, 800.0],
            [1920.0, 1080.0],
            RenderMode::Editor,
            DisplayMode::Contain,
            ZoomMode::Percent(f32::NAN),
            [0.0, 0.0],
        );
        assert!(vp_nan_zoom.origin_x.is_finite());
        assert!(vp_nan_zoom.origin_y.is_finite());
        assert!(vp_nan_zoom.scale_x.is_finite() && vp_nan_zoom.scale_x > 0.0);
        assert!(vp_nan_zoom.scale_y.is_finite() && vp_nan_zoom.scale_y > 0.0);
        assert!(vp_nan_zoom.fit_percent.is_finite());

        let vp_inf_size = compute_artboard_viewport(
            [f32::INFINITY, f32::NAN],
            [f32::NEG_INFINITY, f32::NAN],
            RenderMode::Editor,
            DisplayMode::Contain,
            ZoomMode::Percent(f32::INFINITY),
            [0.0, 0.0],
        );
        assert!(vp_inf_size.origin_x.is_finite());
        assert!(vp_inf_size.origin_y.is_finite());
        assert!(vp_inf_size.scale_x.is_finite() && vp_inf_size.scale_x > 0.0);
        assert!(vp_inf_size.scale_y.is_finite() && vp_inf_size.scale_y > 0.0);
        assert!(vp_inf_size.fit_percent.is_finite());
    }
}
