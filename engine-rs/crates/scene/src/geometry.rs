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
    /// Start coordinate along the perpendicular axis in board design pixels.
    pub start_px: f32,
    /// End coordinate along the perpendicular axis in board design pixels.
    pub end_px: f32,
}

/// Dashed distance measurement line from a dragged edge to its nearest target alignment line.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SnapDistanceLine {
    /// Orientation of the matched alignment guide (`X` = vertical guide, horizontal measurement;
    /// `Y` = horizontal guide, vertical measurement).
    pub axis: SnapAxis,
    /// Coordinate along the perpendicular axis in board design pixels.
    pub perp_px: f32,
    /// Start coordinate along the measured axis in board design pixels.
    pub start_px: f32,
    /// End coordinate along the measured axis in board design pixels.
    pub end_px: f32,
}

/// Complete output of a 2D smart snap and alignment guide calculation in board design pixels.
#[derive(Debug, Clone, PartialEq)]
pub struct SnapSolveOutput {
    /// Snapped rectangle in board design pixels.
    pub rect: Rect2D,
    /// Alignment guide segments to draw (nearest per axis plus exact matches).
    pub guides: Vec<SnapGuide>,
    /// Dashed distance measurement segments (at most one per axis).
    pub distance_lines: Vec<SnapDistanceLine>,
}

#[derive(Debug, Clone, Copy)]
struct TargetLine {
    pos: f32,
    start: f32,
    end: f32,
}

const GUIDE_MATCH_EPS_PX: f32 = 0.5;
const DIST_MIN_VISIBLE_PX: f32 = 1.0;

fn collect_snap_target_lines(
    layers: &[LayerNode],
    exclude_ids: &[String],
    board_w: f32,
    board_h: f32,
    custom_v: &[f32],
    custom_h: &[f32],
) -> (Vec<TargetLine>, Vec<TargetLine>) {
    let mut xs = vec![
        TargetLine {
            pos: 0.0,
            start: 0.0,
            end: board_h,
        },
        TargetLine {
            pos: board_w * 0.5,
            start: 0.0,
            end: board_h,
        },
        TargetLine {
            pos: board_w,
            start: 0.0,
            end: board_h,
        },
    ];
    let mut ys = vec![
        TargetLine {
            pos: 0.0,
            start: 0.0,
            end: board_w,
        },
        TargetLine {
            pos: board_h * 0.5,
            start: 0.0,
            end: board_w,
        },
        TargetLine {
            pos: board_h,
            start: 0.0,
            end: board_w,
        },
    ];
    for &px in custom_v {
        if px.is_finite() {
            xs.push(TargetLine {
                pos: px,
                start: 0.0,
                end: board_h,
            });
        }
    }
    for &px in custom_h {
        if px.is_finite() {
            ys.push(TargetLine {
                pos: px,
                start: 0.0,
                end: board_w,
            });
        }
    }
    for layer in layers {
        if crate::hit_test::is_layer_effectively_hidden(layer, layers)
            || exclude_ids.iter().any(|id| id == &layer.id)
        {
            continue;
        }
        let r = layer_rect_on_board(layer, board_w, board_h);
        let y0 = r.y;
        let y1 = r.bottom();
        let x0 = r.x;
        let x1 = r.right();
        xs.extend_from_slice(&[
            TargetLine {
                pos: r.x,
                start: y0,
                end: y1,
            },
            TargetLine {
                pos: r.center_x(),
                start: y0,
                end: y1,
            },
            TargetLine {
                pos: r.right(),
                start: y0,
                end: y1,
            },
        ]);
        ys.extend_from_slice(&[
            TargetLine {
                pos: r.y,
                start: x0,
                end: x1,
            },
            TargetLine {
                pos: r.center_y(),
                start: x0,
                end: x1,
            },
            TargetLine {
                pos: r.bottom(),
                start: x0,
                end: x1,
            },
        ]);
    }
    (xs, ys)
}

fn closest_snap_lines(anchors: &[f32], targets: &[TargetLine], threshold: f32) -> Option<f32> {
    let mut best: Option<f32> = None;
    for &a in anchors {
        for t in targets {
            let diff = t.pos - a;
            if diff.abs() <= threshold && best.is_none_or(|b| diff.abs() < b.abs()) {
                best = Some(diff);
            }
        }
    }
    best
}

fn equal_spacing_snap_axis(
    raw_span: (f32, f32, f32),
    layers: &[LayerNode],
    exclude_ids: &[String],
    board_size: [f32; 2],
    threshold_px: f32,
    horizontal: bool,
) -> Option<f32> {
    let (raw_start, raw_len, raw_perp_mid) = raw_span;
    let [board_w, board_h] = board_size;
    let mut intervals: Vec<(f32, f32, bool)> = Vec::new();
    for layer in layers {
        if crate::hit_test::is_layer_effectively_hidden(layer, layers)
            || exclude_ids.iter().any(|id| id == &layer.id)
        {
            continue;
        }
        let r = layer_rect_on_board(layer, board_w, board_h);
        if horizontal {
            if r.y < raw_perp_mid && r.bottom() > raw_perp_mid {
                intervals.push((r.x, r.right(), false));
            }
        } else if r.x < raw_perp_mid && r.right() > raw_perp_mid {
            intervals.push((r.y, r.bottom(), false));
        }
    }
    if intervals.len() < 2 {
        return None;
    }
    intervals.push((raw_start, raw_start + raw_len, true));
    intervals.sort_by(|a, b| {
        a.0.partial_cmp(&b.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))
    });
    let d_idx = intervals.iter().position(|item| item.2)?;

    let mut best: Option<f32> = None;
    let mut consider = |target_start: f32| {
        let delta = target_start - raw_start;
        if delta.abs() <= threshold_px && best.is_none_or(|b| delta.abs() < b.abs()) {
            best = Some(delta);
        }
    };

    // Match spacing to the two preceding siblings.
    if d_idx >= 2 {
        let prev_gap = intervals[d_idx - 1].0 - intervals[d_idx - 2].1;
        if prev_gap > 0.0 && intervals[d_idx - 1].1 <= raw_start + threshold_px {
            consider(intervals[d_idx - 1].1 + prev_gap);
        }
    }
    // Match spacing to the two following siblings.
    if d_idx + 2 < intervals.len() {
        let next_gap = intervals[d_idx + 2].0 - intervals[d_idx + 1].1;
        if next_gap > 0.0 && raw_start + raw_len <= intervals[d_idx + 1].0 + threshold_px {
            consider(intervals[d_idx + 1].0 - next_gap - raw_len);
        }
    }
    // Center evenly between the immediate preceding and following siblings.
    if d_idx >= 1 && d_idx + 1 < intervals.len() {
        let left_end = intervals[d_idx - 1].1;
        let right_start = intervals[d_idx + 1].0;
        if right_start - left_end >= raw_len {
            consider((left_end + right_start - raw_len) * 0.5);
        }
    }
    best
}

fn compute_axis_guides_and_distance(
    axis: SnapAxis,
    active_edges: &[TargetLine],
    targets: &[TargetLine],
    perp_px: f32,
) -> (Vec<SnapGuide>, Option<SnapDistanceLine>) {
    if active_edges.is_empty() || targets.is_empty() {
        return (Vec::new(), None);
    }

    struct EdgeMatch {
        diff_abs: f32,
        edge_pos: f32,
        edge_start: f32,
        edge_end: f32,
        target_pos: f32,
        target_start: f32,
        target_end: f32,
    }

    let mut matches: Vec<EdgeMatch> = Vec::with_capacity(active_edges.len());
    for edge in active_edges {
        let Some(best_target) = targets.iter().min_by(|a, b| {
            (a.pos - edge.pos)
                .abs()
                .partial_cmp(&(b.pos - edge.pos).abs())
                .unwrap_or(std::cmp::Ordering::Equal)
        }) else {
            continue;
        };
        let target_pos = best_target.pos;
        let mut union_start = best_target.start;
        let mut union_end = best_target.end;
        for t in targets {
            if (t.pos - target_pos).abs() < GUIDE_MATCH_EPS_PX {
                union_start = union_start.min(t.start);
                union_end = union_end.max(t.end);
            }
        }
        matches.push(EdgeMatch {
            diff_abs: (target_pos - edge.pos).abs(),
            edge_pos: edge.pos,
            edge_start: edge.start,
            edge_end: edge.end,
            target_pos,
            target_start: union_start,
            target_end: union_end,
        });
    }
    if matches.is_empty() {
        return (Vec::new(), None);
    }

    matches.sort_by(|a, b| {
        a.diff_abs
            .partial_cmp(&b.diff_abs)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let distance = (matches[0].diff_abs >= DIST_MIN_VISIBLE_PX).then(|| SnapDistanceLine {
        axis,
        perp_px,
        start_px: matches[0].edge_pos.min(matches[0].target_pos),
        end_px: matches[0].edge_pos.max(matches[0].target_pos),
    });

    let mut guides: Vec<SnapGuide> = Vec::new();
    for (idx, m) in matches.iter().enumerate() {
        if idx > 0 && m.diff_abs >= GUIDE_MATCH_EPS_PX {
            continue;
        }
        let seg_start = m.edge_start.min(m.target_start);
        let seg_end = m.edge_end.max(m.target_end);
        if let Some(existing) = guides
            .iter_mut()
            .find(|g| (g.position_px - m.target_pos).abs() < GUIDE_MATCH_EPS_PX)
        {
            existing.start_px = existing.start_px.min(seg_start);
            existing.end_px = existing.end_px.max(seg_end);
        } else {
            guides.push(SnapGuide {
                axis,
                position_px: m.target_pos,
                start_px: seg_start,
                end_px: seg_end,
            });
        }
    }

    (guides, distance)
}

/// Solves ShanHaiBi-style snapping, clamped red alignment guides, and dashed distance lines when
/// moving a rectangle in board design pixels.
#[allow(clippy::too_many_arguments)]
#[must_use]
pub fn solve_snap_move_ex(
    raw: Rect2D,
    layers: &[LayerNode],
    exclude_ids: &[String],
    board_w: f32,
    board_h: f32,
    threshold_px: f32,
    custom_v: &[f32],
    custom_h: &[f32],
) -> SnapSolveOutput {
    let (x_targets, y_targets) =
        collect_snap_target_lines(layers, exclude_ids, board_w, board_h, custom_v, custom_h);

    // Equal-spacing snap runs first, then edge/center alignment snap refines within threshold.
    let eq_dx = equal_spacing_snap_axis(
        (raw.x, raw.w, raw.center_y()),
        layers,
        exclude_ids,
        [board_w, board_h],
        threshold_px,
        true,
    );
    let eq_dy = equal_spacing_snap_axis(
        (raw.y, raw.h, raw.center_x()),
        layers,
        exclude_ids,
        [board_w, board_h],
        threshold_px,
        false,
    );

    let after_eq_x = raw.x + eq_dx.unwrap_or(0.0);
    let after_eq_y = raw.y + eq_dy.unwrap_or(0.0);
    let align_dx = closest_snap_lines(
        &[after_eq_x, after_eq_x + raw.w * 0.5, after_eq_x + raw.w],
        &x_targets,
        threshold_px,
    )
    .unwrap_or(0.0);
    let align_dy = closest_snap_lines(
        &[after_eq_y, after_eq_y + raw.h * 0.5, after_eq_y + raw.h],
        &y_targets,
        threshold_px,
    )
    .unwrap_or(0.0);

    let next_x = if raw.w < board_w {
        (after_eq_x + align_dx)
            .clamp(0.0, (board_w - raw.w).max(0.0))
            .round()
    } else {
        (after_eq_x + align_dx).round()
    };
    let next_y = if raw.h < board_h {
        (after_eq_y + align_dy)
            .clamp(0.0, (board_h - raw.h).max(0.0))
            .round()
    } else {
        (after_eq_y + align_dy).round()
    };

    let snapped = Rect2D::new(
        next_x,
        next_y,
        raw.w.round().max(1.0),
        raw.h.round().max(1.0),
    );

    let active_x = [
        TargetLine {
            pos: snapped.x,
            start: snapped.y,
            end: snapped.bottom(),
        },
        TargetLine {
            pos: snapped.center_x(),
            start: snapped.y,
            end: snapped.bottom(),
        },
        TargetLine {
            pos: snapped.right(),
            start: snapped.y,
            end: snapped.bottom(),
        },
    ];
    let active_y = [
        TargetLine {
            pos: snapped.y,
            start: snapped.x,
            end: snapped.right(),
        },
        TargetLine {
            pos: snapped.center_y(),
            start: snapped.x,
            end: snapped.right(),
        },
        TargetLine {
            pos: snapped.bottom(),
            start: snapped.x,
            end: snapped.right(),
        },
    ];

    let (mut guides, dist_x) =
        compute_axis_guides_and_distance(SnapAxis::X, &active_x, &x_targets, snapped.center_y());
    let (guides_y, dist_y) =
        compute_axis_guides_and_distance(SnapAxis::Y, &active_y, &y_targets, snapped.center_x());
    guides.extend(guides_y);

    let mut distance_lines = Vec::new();
    if let Some(d) = dist_x {
        distance_lines.push(d);
    }
    if let Some(d) = dist_y {
        distance_lines.push(d);
    }

    SnapSolveOutput {
        rect: snapped,
        guides,
        distance_lines,
    }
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
    let out = solve_snap_move_ex(
        raw,
        layers,
        exclude_ids,
        board_w,
        board_h,
        threshold_px,
        &[],
        &[],
    );
    (out.rect, out.guides)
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

/// Computes an updated rectangle during a resize handle drag with snapping, optional aspect lock,
/// custom ruler guides, clamped alignment guides, and dashed distance measurement lines.
#[must_use]
pub fn solve_snap_resize_ex(
    input: SnapResizeInput<'_>,
    custom_v: &[f32],
    custom_h: &[f32],
) -> SnapSolveOutput {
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
    let (x_targets, y_targets) =
        collect_snap_target_lines(layers, &exclude, board_w, board_h, custom_v, custom_h);

    let mut left = start.x;
    let mut right = start.right();
    let mut top = start.y;
    let mut bottom = start.bottom();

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
        let snap = closest_snap_lines(&[raw], &x_targets, threshold_px).unwrap_or(0.0);
        left = (raw + snap).clamp(0.0, right - MIN_SIZE).round();
    }
    if has_e {
        let raw = (start.right() + delta_board_px[0]).clamp(left + MIN_SIZE, board_w);
        let snap = closest_snap_lines(&[raw], &x_targets, threshold_px).unwrap_or(0.0);
        right = (raw + snap).clamp(left + MIN_SIZE, board_w).round();
    }
    if has_n {
        let raw = (start.y + delta_board_px[1]).clamp(0.0, bottom - MIN_SIZE);
        let snap = closest_snap_lines(&[raw], &y_targets, threshold_px).unwrap_or(0.0);
        top = (raw + snap).clamp(0.0, bottom - MIN_SIZE).round();
    }
    if has_s {
        let raw = (start.bottom() + delta_board_px[1]).clamp(top + MIN_SIZE, board_h);
        let snap = closest_snap_lines(&[raw], &y_targets, threshold_px).unwrap_or(0.0);
        bottom = (raw + snap).clamp(top + MIN_SIZE, board_h).round();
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

    let rect = Rect2D::new(
        left,
        top,
        (right - left).max(MIN_SIZE),
        (bottom - top).max(MIN_SIZE),
    );

    let mut active_x = Vec::new();
    if has_w {
        active_x.push(TargetLine {
            pos: rect.x,
            start: rect.y,
            end: rect.bottom(),
        });
    }
    if has_e {
        active_x.push(TargetLine {
            pos: rect.right(),
            start: rect.y,
            end: rect.bottom(),
        });
    }
    let mut active_y = Vec::new();
    if has_n {
        active_y.push(TargetLine {
            pos: rect.y,
            start: rect.x,
            end: rect.right(),
        });
    }
    if has_s {
        active_y.push(TargetLine {
            pos: rect.bottom(),
            start: rect.x,
            end: rect.right(),
        });
    }

    let (mut guides, dist_x) =
        compute_axis_guides_and_distance(SnapAxis::X, &active_x, &x_targets, rect.center_y());
    let (guides_y, dist_y) =
        compute_axis_guides_and_distance(SnapAxis::Y, &active_y, &y_targets, rect.center_x());
    guides.extend(guides_y);

    let mut distance_lines = Vec::new();
    if let Some(d) = dist_x {
        distance_lines.push(d);
    }
    if let Some(d) = dist_y {
        distance_lines.push(d);
    }

    SnapSolveOutput {
        rect,
        guides,
        distance_lines,
    }
}

/// Computes an updated rectangle during a resize handle drag with snapping and optional aspect lock.
#[must_use]
pub fn solve_snap_resize(input: SnapResizeInput<'_>) -> (Rect2D, Vec<SnapGuide>) {
    let out = solve_snap_resize_ex(input, &[], &[]);
    (out.rect, out.guides)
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

    #[test]
    fn always_shows_nearest_guides_and_distance_lines_on_blank_board() {
        // Widget at (200, 150, 300, 200): right=500 (460px from center 960), left=200 (200px from 0).
        // top=150 (150px from 0), bottom=350 (190px from center 540).
        let raw = Rect2D::new(200.0, 150.0, 300.0, 200.0);
        let out = solve_snap_move_ex(raw, &[], &[], 1920.0, 1080.0, 6.0, &[], &[]);
        assert_eq!(out.rect, raw);

        let gx = out
            .guides
            .iter()
            .find(|g| g.axis == SnapAxis::X)
            .expect("nearest vertical guide must always appear");
        let gy = out
            .guides
            .iter()
            .find(|g| g.axis == SnapAxis::Y)
            .expect("nearest horizontal guide must always appear");
        assert_eq!(gx.position_px, 0.0);
        assert_eq!((gx.start_px, gx.end_px), (0.0, 1080.0));
        assert_eq!(gy.position_px, 0.0);
        assert_eq!((gy.start_px, gy.end_px), (0.0, 1920.0));

        let dx = out
            .distance_lines
            .iter()
            .find(|d| d.axis == SnapAxis::X)
            .expect("horizontal distance line must appear");
        let dy = out
            .distance_lines
            .iter()
            .find(|d| d.axis == SnapAxis::Y)
            .expect("vertical distance line must appear");
        assert_eq!((dx.start_px, dx.end_px, dx.perp_px), (0.0, 200.0, 250.0));
        assert_eq!((dy.start_px, dy.end_px, dy.perp_px), (0.0, 150.0, 350.0));
    }

    #[test]
    fn clamps_sibling_guide_spans_and_supports_dual_exact_alignment_and_custom_guides() {
        // Sibling at board px: x=[100..300], y=[100..250].
        // world center_x = (200 - 960)/120 = -760/120, center_z = (175 - 540)/120 = -365/120.
        let sib = test_layer(
            "sib",
            -760.0 / 120.0,
            -365.0 / 120.0,
            200.0 / 120.0,
            150.0 / 120.0,
        );
        // Dragged rect shares exact left (100) and right (300) with sib, shifted below at y=[400..500].
        let raw = Rect2D::new(100.0, 400.0, 200.0, 100.0);
        let out = solve_snap_move_ex(raw, &[sib], &[], 1920.0, 1080.0, 6.0, &[650.0], &[420.0]);
        let x_guides: Vec<SnapGuide> = out
            .guides
            .iter()
            .copied()
            .filter(|g| g.axis == SnapAxis::X)
            .collect();
        // Left (100), center (200), right (300) all exact-aligned to sib, clamped to [100, 500].
        assert_eq!(x_guides.len(), 3);
        for g in &x_guides {
            assert!((g.start_px - 100.0).abs() < 0.5);
            assert!((g.end_px - 500.0).abs() < 0.5);
        }
        // Horizontal distance line vanishes because X is exact aligned (diff=0).
        assert!(out.distance_lines.iter().all(|d| d.axis != SnapAxis::X));
        // Nearest Y target should be custom guide at 420? Wait: raw.y=400 vs 420 is 20px > 6px,
        // so let's verify snapping directly to custom guide within threshold.
        let near_custom = Rect2D::new(646.0, 424.0, 120.0, 80.0);
        let out_custom = solve_snap_move_ex(
            near_custom,
            &[],
            &[],
            1920.0,
            1080.0,
            6.0,
            &[650.0],
            &[420.0],
        );
        assert_eq!(out_custom.rect.x, 650.0);
        assert_eq!(out_custom.rect.y, 420.0);
    }

    #[test]
    fn snaps_to_equal_spacing_between_siblings() {
        // Two siblings on the same horizontal band (y=[100..200]):
        // sib1: x=[100..200], sib2: x=[260..360] (gap = 60px).
        let sib1 = test_layer(
            "s1",
            (150.0 - 960.0) / 120.0,
            (150.0 - 540.0) / 120.0,
            100.0 / 120.0,
            100.0 / 120.0,
        );
        let sib2 = test_layer(
            "s2",
            (310.0 - 960.0) / 120.0,
            (150.0 - 540.0) / 120.0,
            100.0 / 120.0,
            100.0 / 120.0,
        );
        // Dragged rect near x=420 (424 is within 6px threshold -> should snap to 420 for 60px gap).
        let raw = Rect2D::new(424.0, 100.0, 100.0, 100.0);
        let out = solve_snap_move_ex(raw, &[sib1, sib2], &[], 1920.0, 1080.0, 6.0, &[], &[]);
        assert_eq!(out.rect.x, 420.0);
    }

    #[test]
    fn resize_emits_guides_only_for_active_edges_and_allows_full_board_move() {
        let out_resize = solve_snap_resize_ex(
            SnapResizeInput {
                start: Rect2D::new(200.0, 200.0, 300.0, 150.0),
                handle: ResizeHandle::E,
                delta_board_px: [50.0, 0.0],
                keep_aspect: false,
                layers: &[],
                exclude_id: "target",
                board_size: [1920.0, 1080.0],
                threshold_px: 6.0,
            },
            &[],
            &[],
        );
        assert!(out_resize.guides.iter().any(|g| g.axis == SnapAxis::X));
        assert!(out_resize.guides.iter().all(|g| g.axis != SnapAxis::Y));
        assert!(
            out_resize
                .distance_lines
                .iter()
                .any(|d| d.axis == SnapAxis::X)
        );
        assert!(
            out_resize
                .distance_lines
                .iter()
                .all(|d| d.axis != SnapAxis::Y)
        );

        // Full-board layer (e.g. 3D空场景) must NOT bypass solve_snap_move_ex or get clamped to 0.
        let full_raw = Rect2D::new(120.0, -40.0, 1920.0, 1080.0);
        let out_full = solve_snap_move_ex(full_raw, &[], &[], 1920.0, 1080.0, 6.0, &[], &[]);
        assert_eq!(out_full.rect.x, 120.0);
        assert_eq!(out_full.rect.y, -40.0);
        assert!(!out_full.guides.is_empty());
        assert!(!out_full.distance_lines.is_empty());
    }
}
