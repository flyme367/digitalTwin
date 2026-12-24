//! Pure-egui vector rendering for Shanhaibi dashboards, 6-layer compositing, widgets, and editor overlays.

pub mod artboard;
pub mod components;
pub mod hud3d;
pub mod overlay;

pub use hud3d::{
    Hud3DAction, Hud3DLayout, Hud3DState, camera_yaw_rad_from_pose, compute_runtime_compass_rect,
    draw_runtime_compass,
};
pub mod text;

use rustc_hash::FxHashMap;

use digitaltwin_charts::{Chart, paint::ChartInteraction};
use digitaltwin_controls::Control;
use digitaltwin_kits::KitVisual;
use digitaltwin_media::{Media, MediaRuntime};
use digitaltwin_scene::{
    ArtboardTransform, CanvasDocument, GizmoHandle, GizmoMode, GizmoSpace, Rect2D, ResizeHandle,
    SnapDistanceLine, SnapGuide,
};
use egui::{Pos2, Rect, TextureId};

/// Projected screen-space geometry for the active 3D transform gizmo overlay.
#[derive(Debug, Clone)]
pub struct Projected3DGizmo {
    /// Active tool mode (`Translate`, `Rotate`, or `Scale`).
    pub mode: GizmoMode,
    /// Active coordinate frame (`Global` or `Local`).
    pub space: GizmoSpace,
    /// Whether transform snapping is active.
    pub snap: bool,
    /// Projected gizmo origin in viewport pixels.
    pub origin: Pos2,
    /// Projected inner shaft start points `[X, Y, Z]` along camera-facing axes.
    pub axis_starts: [Option<Pos2>; 3],
    /// Projected positive axis tips `[+X, +Y, +Z]` along camera-facing axes.
    pub axis_tips: [Option<Pos2>; 3],
    /// Projected opposite axis tips `[-X, -Y, -Z]` (bidirectional Scale arrows).
    pub neg_tips: [Option<Pos2>; 3],
    /// Projected plane handle quads `[XY, XZ, YZ]`.
    pub planes: [Option<[Pos2; 4]>; 3],
    /// Projected camera-facing 90° curved arcs `[X, Y, Z]`.
    pub rotate_arcs: [Vec<Pos2>; 3],
    /// Projected full 3D rotation rings `[X, Y, Z]` shown during active drag.
    pub rotate_rings: [Vec<Pos2>; 3],
    /// Projected 8 radial 45° tick segments along the actively dragged rotation ring.
    pub rotate_ticks: Vec<[Pos2; 2]>,
    /// Currently hovered gizmo handle.
    pub hovered: Option<GizmoHandle>,
    /// Currently dragged gizmo handle.
    pub active: Option<GizmoHandle>,
    /// Swept angle sector points during an active `RotateY` drag.
    pub rotate_arc: Vec<Pos2>,
    /// Optional guide line along the actively dragged axis `[p0, p1]`.
    pub active_guide_line: Option<[Pos2; 2]>,
    /// Near-plane-clipped screen-space guide lines during active axis or plane drag:
    /// `([p0, p1], axis_idx)` where `axis_idx` is `0 = X`, `1 = Y`, `2 = Z`.
    pub active_guide_lines: Vec<([Pos2; 2], u8)>,
    /// Optional vertical ground-drop elevation guide `(segment_to_y0, ground_point)` when
    /// dragging a gizmo above or below the `Y = 0` plane.
    pub ground_drop_line: Option<([Pos2; 2], Pos2)>,
    /// Near-plane-clipped screen-space 3D object/ground magnetic snap guide lines:
    /// `([p0, p1], axis_idx, is_ground)`.
    pub snap_guide_lines: Vec<([Pos2; 2], u8, bool)>,
    /// Optional elevation label `(screen_pos, text)` rendered beside `ground_drop_line`.
    pub ground_drop_label: Option<(Pos2, String)>,
}

/// Ephemeral editor interaction visuals passed into the 2D overlay pass.
#[derive(Debug, Default)]
pub struct EditorOverlayState {
    /// Currently hovered unlocked layer ID.
    pub hovered_id: Option<String>,
    /// Currently hovered `whaletwin` top drag-handle bar layer ID.
    pub hovered_drag_bar_id: Option<String>,
    /// Active drag or resize snap alignment guides.
    pub snap_guides: Vec<SnapGuide>,
    /// Active gray dashed distance measurement lines (at most one per axis).
    pub snap_distance_lines: Vec<SnapDistanceLine>,
    /// Active marquee selection box in viewport coordinates.
    pub marquee_rect: Option<Rect>,
    /// Floating HUD text shown during drag/resize (`X:...,Y:...` or `W:...,H:...`).
    pub hud_text: Option<String>,
    /// Active dragged/resized widget rectangle in board design pixels for positioning `hud_text`.
    pub hud_rect: Option<Rect2D>,
    /// Active resize handle highlight.
    pub active_handle: Option<ResizeHandle>,
}

/// Interactive event emitted by a runtime widget during preview/published rendering.
#[derive(Debug, Clone, PartialEq)]
pub struct WidgetClickFeedback {
    /// Layer ID that triggered the interaction.
    pub layer_id: String,
    /// Interaction category (`"tab"`, `"button"`, `"switch"`, `"select"`).
    pub kind: String,
    /// Selected or toggled value.
    pub value: String,
}

/// External assets and caches provided by the Bevy render bridge.
pub struct RenderContextData<'a> {
    /// Decoded `DTCH` charts keyed by layer ID.
    pub charts: &'a FxHashMap<String, Chart>,
    /// Decoded `DTCT` controls keyed by layer ID.
    pub controls: &'a FxHashMap<String, Control>,
    /// Decoded `DTMD` media snapshots keyed by layer ID.
    pub media: &'a FxHashMap<String, Media>,
    /// Decoded `DTKT` kit snapshots keyed by layer ID.
    pub kits: &'a FxHashMap<String, KitVisual>,
    /// Live media runtime pushes keyed by layer ID.
    pub media_runtimes: &'a FxHashMap<String, MediaRuntime>,
    /// Per-layer media view state (image animation replay tracking).
    pub media_views: &'a mut FxHashMap<String, digitaltwin_media::paint::MediaViewState>,
    /// Registered background or media textures (`TextureId` + original dimensions).
    pub textures: &'a FxHashMap<String, (TextureId, [f32; 2])>,
    /// Persistent chart interaction state keyed by layer ID.
    pub chart_interactions: &'a mut FxHashMap<String, ChartInteraction>,
    /// Layer and pointer origin for the current runtime gesture.
    pub pointer_press: Option<(&'a str, Pos2)>,
    /// Current pointer position in viewport pixels.
    pub pointer: Option<Pos2>,
    /// Topmost editable layer under the pointer.
    pub editor_hovered_layer: Option<&'a str>,
    /// Whether a pointer click occurred this frame.
    pub clicked: bool,
    /// Whether the primary pointer button is currently held down (drag seek/volume).
    pub primary_down: bool,
    /// Whether a pointer double-click occurred this frame (used by 2D map drill-down).
    pub double_clicked: bool,
    /// Optional 2D GIS map layer ID currently open in interactive 鲸地图 edit mode.
    pub map2d_editing_layer_id: Option<&'a str>,
    /// Continuous animation clock in seconds.
    pub elapsed_sec: f64,
    /// Wall-clock unix seconds for real-time clock widgets.
    pub unix_time_sec: f64,
    /// Optional projected 3D wireframe bounding boxes for selected 3D entities.
    pub projected_3d_boxes: &'a [(String, [Pos2; 8], bool)],
    /// Optional projected 3D transform gizmo for the primary selected 3D entity.
    pub projected_3d_gizmo: Option<&'a Projected3DGizmo>,
    /// Optional 3D viewport HUD state (ProUI Foundry-style `bevy_egui` toolbar & orientation gizmo).
    pub hud_3d: Option<Hud3DState>,
    /// Accumulated runtime widget interaction events from this frame.
    pub widget_events: &'a mut Vec<WidgetClickFeedback>,
    /// Shared pure-Rust 2D GIS/outline map rendering & camera runtime.
    #[cfg(feature = "map2d")]
    pub map2d: Option<&'a mut digitaltwin_map2d::Map2dRuntime>,
}

/// Controls which compositing slice of the board stack [`draw_document_with_pass`] emits.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum BoardCompositeSlice {
    /// Paint the entire stack (`backboard` + `active_board` + `foreboard` + editor overlays)
    /// in a single `egui` pass (default path when GPU foreboard backdrop blur is inactive).
    #[default]
    Full,
    /// Paint only the underlying boards (`backboard` + `active_board`) into the offscreen
    /// composited texture consumed by the WebGPU foreboard backdrop-blur render pass.
    UnderlayOnly,
    /// Paint only the `foreboard` (and editor overlays) on top of the GPU-blurred composited
    /// underlay texture, skipping the opaque frosted-overlay fallback.
    ForeboardOnly,
}

/// Pass configuration controlling multi-pass WebGPU foreboard backdrop-blur compositing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct BoardPaintPass {
    /// Which compositing slice of the document stack to draw.
    pub slice: BoardCompositeSlice,
    /// Whether the WebGPU foreground backdrop-blur render pass is actively blurring the
    /// underlying composited texture behind the foreboard this frame.
    pub gpu_backdrop_blur_active: bool,
}

impl BoardPaintPass {
    /// Single-pass default covering all layers with frosted-overlay fallback if needed.
    pub const FULL: Self = Self {
        slice: BoardCompositeSlice::Full,
        gpu_backdrop_blur_active: false,
    };

    /// Underlay pass (`backboard` + `active_board`) rendered into the offscreen target.
    pub const UNDERLAY_ONLY: Self = Self {
        slice: BoardCompositeSlice::UnderlayOnly,
        gpu_backdrop_blur_active: false,
    };

    /// Foreboard pass rendered on top of the WebGPU-blurred composited underlay texture.
    pub const FOREBOARD_WITH_GPU_BLUR: Self = Self {
        slice: BoardCompositeSlice::ForeboardOnly,
        gpu_backdrop_blur_active: true,
    };
}

/// Draws a complete Shanhaibi document (editor stage or finished preview/published frame).
/// Returns the computed [`ArtboardTransform`] for ruler and input synchronization.
pub fn draw_document(
    ctx: &egui::Context,
    doc: &CanvasDocument,
    viewport_rect: Rect,
    overlay: &EditorOverlayState,
    data: &mut RenderContextData<'_>,
) -> ArtboardTransform {
    draw_document_with_pass(ctx, doc, viewport_rect, overlay, data, BoardPaintPass::FULL)
}

/// Draws a selected compositing slice of a Shanhaibi document for single-pass or multi-pass
/// WebGPU foreground backdrop-blur rendering.
pub fn draw_document_with_pass(
    ctx: &egui::Context,
    doc: &CanvasDocument,
    viewport_rect: Rect,
    overlay: &EditorOverlayState,
    data: &mut RenderContextData<'_>,
    pass: BoardPaintPass,
) -> ArtboardTransform {
    let transform = artboard::draw_stage_and_boards_with_pass(ctx, doc, viewport_rect, data, pass);
    if doc.mode == digitaltwin_scene::RenderMode::Editor
        && pass.slice != BoardCompositeSlice::UnderlayOnly
    {
        overlay::draw_editor_overlays(ctx, doc, viewport_rect, transform, overlay, data);
    }
    transform
}

#[cfg(test)]
mod tests {
    use super::*;
    use digitaltwin_scene::{
        ActiveRole, BoardLayerStack, BoardSettings, CameraPose, LayerNode, RenderMode, SceneView,
        WidgetCategory, WidgetConfig, WidgetStyle, ZoomMode,
    };

    #[test]
    fn draws_editor_and_preview_boards_without_panics() {
        let ctx = egui::Context::default();
        let doc = CanvasDocument {
            mode: RenderMode::Editor,
            active_role: ActiveRole::Board,
            active_board: BoardLayerStack {
                id: "b1".into(),
                name: "看板1".into(),
                view: SceneView::Board,
                camera: CameraPose::default(),
                settings: BoardSettings::default(),
                layers: vec![
                    LayerNode {
                        id: "title".into(),
                        name: "主标题".into(),
                        group_id: None,
                        parent_id: None,
                        category: WidgetCategory::Text,
                        preset_id: Some("text-title".into()),
                        center: [0.0, 0.0, -3.5],
                        size: [8.0, 1.0, 0.8],
                        color: [0.2, 0.7, 1.0],
                        hidden: false,
                        locked: false,
                        style: WidgetStyle {
                            rotation_deg: 12.0,
                            ..WidgetStyle::default()
                        },
                        widget_config: WidgetConfig::default(),
                        has_chart: false,
                        twin_scene: None,
                        node_ext: None,
                    },
                    LayerNode {
                        id: "ctrl".into(),
                        name: "开关".into(),
                        group_id: None,
                        parent_id: None,
                        category: WidgetCategory::Control,
                        preset_id: Some("control-switch".into()),
                        center: [2.0, 0.0, 1.0],
                        size: [1.2, 1.0, 0.5],
                        color: [0.0, 0.54, 1.0],
                        hidden: false,
                        locked: true,
                        style: WidgetStyle::default(),
                        widget_config: WidgetConfig::default(),
                        has_chart: false,
                        twin_scene: None,
                        node_ext: None,
                    },
                ],
                twin_scene_doc: None,
            },
            foreboard: None,
            backboard: None,
            transition: None,
            selected_ids: vec!["title".into()],
            show_grid: true,
            show_rulers: true,
            zoom: ZoomMode::Fit,
            pan_offset: [0.0, 0.0],
        };

        let charts = FxHashMap::default();
        let controls = FxHashMap::default();
        let textures = FxHashMap::default();
        let mut chart_interactions = FxHashMap::default();
        let mut events = Vec::new();
        let media = FxHashMap::default();
        let kits = FxHashMap::default();
        let media_runtimes = FxHashMap::default();
        let mut media_views = FxHashMap::default();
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
            pointer: Some(egui::pos2(300.0, 200.0)),
            editor_hovered_layer: None,
            clicked: false,
            primary_down: false,
            double_clicked: false,
            map2d_editing_layer_id: None,
            elapsed_sec: 1.5,
            unix_time_sec: 1_764_200_000.0,
            projected_3d_boxes: &[],
            projected_3d_gizmo: None,
            hud_3d: None,
            widget_events: &mut events,
            #[cfg(feature = "map2d")]
            map2d: None,
        };

        let viewport = Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(1280.0, 720.0));
        let input = egui::RawInput {
            screen_rect: Some(viewport),
            ..Default::default()
        };
        ctx.begin_pass(input);
        let t = draw_document(
            &ctx,
            &doc,
            viewport,
            &EditorOverlayState::default(),
            &mut data,
        );
        let mut out = ctx.end_pass();
        out.textures_delta.clear();
        assert!(t.scale_x > 0.0);
        assert!(!out.shapes.is_empty());
    }
}
